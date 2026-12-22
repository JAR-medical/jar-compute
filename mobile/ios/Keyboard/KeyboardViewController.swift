import AVFAudio
import UIKit

/// The J.A.R. keyboard: dictates in any app, plus numbers and punctuation. ABC goes to the next keyboard.
final class KeyboardViewController: UIInputViewController, UIInputViewAudioFeedback {
    private let keys = KeyboardView()
    private var core: Core?
    private var microphone: WebMicrophone?
    private let haptics = UIImpactFeedbackGenerator(style: .medium)

    private var phase = "idle"
    private var viaApp = false // the app records, because iOS didn't let the keyboard do it
    private var settings: [String: Any] = [:]
    private var notice: [String: Any]?
    private var noticeTimer: Timer?
    private var inserted = "" // for Undo
    private var visible = false
    private var onVisible: [() -> Void] = []
    /// When recording inside the keyboard failed in a row. After two failures the app does it for a day, then the
    /// keyboard tries again, because a phone call can be the reason, too.
    private var failures: [Date] {
        get { UserDefaults.standard.array(forKey: "failures") as? [Date] ?? [] }
        set { UserDefaults.standard.set(newValue, forKey: "failures") }
    }
    private var useApp: Bool { failures.count >= 2 && failures.last!.timeIntervalSinceNow > -86_400 }

    var enableInputClicksWhenVisible: Bool { true }

    override func viewDidLoad() {
        super.viewDidLoad()
        keys.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(keys)
        let height = view.heightAnchor.constraint(equalToConstant: 268)
        height.priority = .defaultHigh
        NSLayoutConstraint.activate([
            keys.topAnchor.constraint(equalTo: view.topAnchor), keys.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            keys.leadingAnchor.constraint(equalTo: view.leadingAnchor), keys.trailingAnchor.constraint(equalTo: view.trailingAnchor), height,
        ])
        keys.letters.addTarget(self, action: #selector(handleInputModeList(from:with:)), for: .allTouchEvents)
        keys.letters.accessibilityLabel = "Next keyboard"
        keys.onKey = { [weak self] in self?.type($0) }
        keys.onDictate = { [weak self] in self?.dictate() }
        keys.onCancel = { [weak self] in self?.cancel() }
        keys.onFinish = { [weak self] in self?.finish() }
        keys.onUndo = { [weak self] in self?.undo() }
        keys.onAction = { [weak self] in self?.act() }
        keys.onStyle = { [weak self] in self?.core?.run("style", ["style": $0]) }
    }

    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        if hasFullAccess { connect() }
        draw()
    }
    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        visible = true
        if core != nil, microphone == nil, !useApp, allowed { microphone = makeMicrophone() } // now, so that it is ready when needed
        onVisible.forEach { $0() }
        onVisible = []
        followApp()
    }
    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        visible = false
        if phase == "recording", !viaApp { core?.run("dictate", ["action": "finish"]) } // the text ends up in the history
    }
    override func textDidChange(_ textInput: UITextInput?) {
        super.textDidChange(textInput)
        keys.returnTitle = switch textDocumentProxy.returnKeyType {
        case .send: "send"
        case .search, .google, .yahoo: "search"
        case .go: "go"
        case .next: "next"
        case .done: "done"
        default: "return"
        }
        keys.canUndo = !inserted.isEmpty && textDocumentProxy.documentContextBeforeInput?.hasSuffix(inserted.suffix(20)) == true
        // The colors follow the window. keyboardAppearance says “dark” in a light app after coming back from ours.
    }

    private var allowed: Bool { AVAudioApplication.shared.recordPermission == .granted }

    private func connect() {
        if core == nil {
            try? Data().write(to: Shared.keyboardSeen)
            core = Core(role: "keyboard", changed: .keyboardChanged, ask: { [weak self] in self?.answer($0, $1, $2) }, emit: { [weak self] in self?.emit($0, $1) })
            Signal.appChanged.listen { [weak self] in self?.core?.run("reload") }
            Signal.session.listen { [weak self] in self?.followApp() }
            Signal.keyboardChanged.post() // Full Access is on
        } else { core?.run("reload") }
    }

    private func makeMicrophone() -> WebMicrophone {
        let microphone = WebMicrophone(in: view)
        microphone.onLevel = { [weak self] in self?.keys.push($0) }
        microphone.onInterruption = { [weak self] in self?.core?.run("dictate", ["action": "finish"]) }
        return microphone
    }

    // MARK: Bar

    private func draw() {
        guard hasFullAccess else { return keys.bar = .message("To dictate, allow Full Access in Settings, Apps, J.A.R. Voice, Keyboards.", action: nil) }
        if phase == "recording" { return keys.bar = .recording }
        if phase == "processing" { return keys.bar = .processing }
        if let notice, let text = notice["text"] as? String {
            let actions = ["retry": "Retry", "undo": "Undo", "account": "Sign in", "microphone": "Open app"]
            return keys.bar = .message(text, action: actions[notice["action"] as? String ?? ""])
        }
        keys.bar = .idle(settings["signedIn"] as? Bool != true ? "Sign in" : !allowed ? "Allow microphone" : useApp ? "Start" : "Dictate")
    }

    private func dictate() {
        guard settings["signedIn"] as? Bool == true else { return openApp("settings") }
        guard allowed else { return openApp("home") }
        if useApp { return openApp("dictate") }
        core?.run("dictate", ["action": "toggle"])
    }
    private func finish() {
        if viaApp { Signal.finish.post(); expectApp() } else { core?.run("dictate", ["action": "finish"]) }
    }
    private func cancel() {
        if notice != nil, phase == "idle" { return dismiss() }
        if viaApp { Signal.cancel.post(); expectApp() } else { core?.run("dictate", ["action": "cancel"]) }
    }
    private func act() {
        guard let notice else { return }
        dismiss()
        switch notice["action"] as? String {
        case "account": openApp("settings")
        case "microphone": openApp("home")
        case let action?: core?.run("dictate", ["action": action, "id": notice["id"] ?? NSNull()])
        case nil: break
        }
    }
    private func dismiss() {
        notice = nil
        draw()
    }

    private func emit(_ name: String, _ json: String) {
        let value = Core.parse(json)
        switch name {
        case "settings":
            settings = value
            keys.style = value["style"] as? String ?? "formal"
            draw()
        case "dictation":
            guard !viaApp, let next = value["phase"] as? String, next != phase else { return }
            setPhase(next)
        case "notice":
            notice = value
            noticeTimer?.invalidate()
            noticeTimer = Timer.scheduledTimer(withTimeInterval: (value["ttl"] as? Double ?? 4000) / 1000, repeats: false) { [weak self] _ in self?.dismiss() }
            draw()
        default: break
        }
    }

    private func setPhase(_ next: String) {
        if next != "idle", phase == "idle" { notice = nil } // it was about the dictation before
        phase = next
        if next != "idle", settings["haptics"] as? Bool ?? true { haptics.impactOccurred() }
        draw()
        if next == "processing" { stayAwake() }
    }

    /// Finishes the request even if the user closes the keyboard now.
    private func stayAwake() {
        ProcessInfo.processInfo.performExpiringActivity(withReason: "Dictation") { [weak self] expired in
            while !expired, DispatchQueue.main.sync(execute: { self?.phase == "processing" }) { Thread.sleep(forTimeInterval: 0.2) }
        }
    }

    // MARK: Recording by the app

    private func openApp(_ page: String) {
        let url = URL(string: "jarvoice://\(page)")!
        var responder: UIResponder? = self
        while let current = responder {
            if let application = current as? UIApplication { return application.open(url) }
            responder = current.next
        }
        extensionContext?.open(url)
    }

    /// Shows what the app is doing for the keyboard, and inserts the text once it is there.
    private func followApp() {
        guard core != nil else { return }
        if visible, let data = try? Data(contentsOf: Shared.handoff) {
            try? FileManager.default.removeItem(at: Shared.handoff)
            let text = Core.parse(String(decoding: data, as: UTF8.self))
            if Date().timeIntervalSince1970 - (text["at"] as? Double ?? 0) < 60 {
                let before = textDocumentProxy.documentContextBeforeInput?.last
                let gap = before.map { !$0.isWhitespace && !"([{\"'„“/@#-".contains($0) } ?? false
                insert((gap ? " " : "") + (text["text"] as? String ?? ""), enter: text["pressEnter"] as? Bool ?? false)
            }
        }
        let state = (try? String(contentsOf: Shared.session, encoding: .utf8)) ?? "idle"
        guard viaApp || state != "idle" else { return }
        viaApp = state != "idle"
        if state != phase { setPhase(state) }
    }

    /// The app may have been closed meanwhile.
    private func expectApp() {
        let before = phase
        DispatchQueue.main.asyncAfter(deadline: .now() + 2) { [weak self] in
            guard let self, viaApp, phase == before else { return }
            try? Data("idle".utf8).write(to: Shared.session)
            followApp()
            notice = ["text": "J.A.R. Voice was closed. Please try again."]
            draw()
        }
    }

    // MARK: Text

    private func type(_ key: KeyboardView.Key) {
        switch key {
        case .text(let text): textDocumentProxy.insertText(text)
        case .space: textDocumentProxy.insertText(" ")
        case .enter: textDocumentProxy.insertText("\n")
        case .delete: textDocumentProxy.deleteBackward()
        case .symbols, .letters: break
        }
        inserted = ""
        keys.canUndo = false
    }
    private func insert(_ text: String, enter: Bool) {
        textDocumentProxy.insertText(text)
        inserted = enter ? "" : text
        if enter { textDocumentProxy.insertText("\n") }
        keys.canUndo = !inserted.isEmpty
        UIAccessibility.post(notification: .announcement, argument: text)
    }
    private func undo() {
        for _ in inserted { textDocumentProxy.deleteBackward() }
        inserted = ""
        keys.canUndo = false
    }

    private func answer(_ name: String, _ arg: [String: Any], _ reply: @escaping Core.Reply) {
        switch name {
        case "record":
            #if DEBUG
            if Testing.noWebMicrophone { return failed(reply) }
            #endif
            if microphone == nil { microphone = makeMicrophone() }
            microphone?.start(Shared.url(arg["file"] as! String)) { [weak self] error in
                if let error { NSLog("Recording in the keyboard failed: %@", error.localizedDescription); self?.failed(reply) } else {
                    self?.failures = []
                    reply(.success(nil))
                }
            }
        case "record-stop": // a moment later, so the last syllable isn't cut off
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) { [microphone] in reply(.success(microphone?.stop() ?? ["durationMs": 0, "peak": 0])) }
        case "app": reply(.success(nil))
        case "cursor":
            whenVisible { [textDocumentProxy] _ in
                reply(.success(["before": String(textDocumentProxy.documentContextBeforeInput?.suffix(20) ?? ""), "after": String(textDocumentProxy.documentContextAfterInput?.prefix(1) ?? "")]))
            }
        case "insert":
            guard visible else { return reply(.success(["pasted": false])) }
            insert(arg["text"] as? String ?? "", enter: arg["pressEnter"] as? Bool ?? false)
            reply(.success(["pasted": true]))
        case "copy":
            UIPasteboard.general.string = arg["text"] as? String
            reply(.success(nil))
        default: reply(.failure(Problem("Only available in the app")))
        }
    }

    /// The user may have looked at another keyboard for a moment.
    private func whenVisible(_ run: @escaping (Bool) -> Void) {
        if visible { return run(true) }
        var waiting = true
        let once = { [weak self] in
            guard waiting else { return }
            waiting = false
            run(self?.visible ?? false)
        }
        onVisible.append(once)
        DispatchQueue.main.asyncAfter(deadline: .now() + 3, execute: once)
    }

    private func failed(_ reply: Core.Reply) {
        failures = failures.suffix(1) + [Date()]
        reply(.failure(Problem("Recording continues in the J.A.R. app.")))
        openApp("dictate")
    }
}
