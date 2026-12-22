import AVFAudio
import UIKit
import WebKit

/// Shows the pages and records the dictations that are started in the app.
final class PagesViewController: UIViewController {
    private(set) lazy var core = Core(role: "app", changed: .appChanged, ask: { [weak self] in self?.answer($0, $1, $2) }, emit: { [weak self] in self?.emit($0, $1) })
    private let recorder = Recorder()
    private lazy var web: WKWebView = {
        let settings = WKWebViewConfiguration()
        settings.userContentController.add(self, name: "jar")
        settings.suppressesIncrementalRendering = true
        let web = WKWebView(frame: .zero, configuration: settings)
        web.navigationDelegate = self
        web.isOpaque = false
        web.backgroundColor = UIColor(named: "Paper")
        web.scrollView.isScrollEnabled = false // the pages scroll inside
        web.scrollView.contentInsetAdjustmentBehavior = .never
        #if DEBUG
        web.isInspectable = true
        #endif
        return web
    }()
    private let haptics = UIImpactFeedbackGenerator(style: .medium)
    private var phase = "idle"
    private var useHaptics = true
    private var forKeyboard = false // the keyboard asked the app to record
    private var textForKeyboard = false // stays until the text is there, which is after the dictation has ended
    private var exported: Core.Reply?
    private var background = UIBackgroundTaskIdentifier.invalid

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UIColor(named: "Paper")
        web.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(web)
        view.keyboardLayoutGuide.usesBottomSafeArea = false
        NSLayoutConstraint.activate([
            web.topAnchor.constraint(equalTo: view.topAnchor), web.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            web.trailingAnchor.constraint(equalTo: view.trailingAnchor), web.bottomAnchor.constraint(equalTo: view.keyboardLayoutGuide.topAnchor),
        ])
        try? Data("idle".utf8).write(to: Shared.session)
        recorder.onLevel = { [weak self] in self?.show("event", Core.json(["event": "level", "value": $0])) }
        recorder.onInterruption = { [weak self] in self?.core.run("dictate", ["action": "finish"]) }
        Signal.keyboardChanged.listen { [weak self] in self?.core.run("reload"); self?.sendPermissions() }
        Signal.finish.listen { [weak self] in self?.core.run("dictate", ["action": "finish"]) }
        Signal.cancel.listen { [weak self] in self?.core.run("dictate", ["action": "cancel"]) }
        sendPermissions()
        load()
    }

    private func load() {
        let www = Bundle.main.url(forResource: "www", withExtension: nil)!
        web.loadFileURL(www.appending(path: "index.html"), allowingReadAccessTo: www)
    }

    /// The keyboard may have dictated, and permissions change outside the app.
    func refresh() {
        core.run("reload")
        core.run("prune")
        sendPermissions()
    }

    func dictateForKeyboard() {
        guard phase != "recording" else { return }
        forKeyboard = true
        core.run("open", ["page": "session"])
        core.run("dictate", ["action": "toggle"])
    }

    private func sendPermissions() {
        let microphone = switch AVAudioApplication.shared.recordPermission {
        case .granted: "granted"
        case .denied: "denied"
        default: "not-determined"
        }
        let keyboards = UserDefaults.standard.stringArray(forKey: "AppleKeyboards") ?? []
        let added = keyboards.contains("\(Bundle.main.bundleIdentifier!).keyboard")
        core.run("permissions", ["microphone": microphone, "keyboard": added, "keyboardSeen": FileManager.default.fileExists(atPath: Shared.keyboardSeen.path)])
    }

    // MARK: Shared code

    private func show(_ function: String, _ json: String) {
        web.evaluateJavaScript("JarPage.\(function)(\(json)); 0")
    }

    private func emit(_ name: String, _ json: String) {
        switch name {
        case "page": show("event", json)
        case "page-reply": show("reply", json)
        case "settings": useHaptics = Core.parse(json)["haptics"] as? Bool ?? true
        case "dictation":
            let next = Core.parse(json)["phase"] as? String ?? "idle"
            guard next != phase else { return }
            phase = next
            UIApplication.shared.isIdleTimerDisabled = phase == "recording"
            if useHaptics, phase != "idle" { haptics.impactOccurred() }
            if phase == "recording" { textForKeyboard = forKeyboard }
            if forKeyboard {
                try? Data(phase.utf8).write(to: Shared.session)
                Signal.session.post()
            }
            if phase == "idle" { forKeyboard = false }
            keepRunning(phase == "processing")
        default: break
        }
    }

    /// Recording keeps the app awake by itself, waiting for the text doesn't.
    private func keepRunning(_ on: Bool) {
        if on, background == .invalid {
            background = UIApplication.shared.beginBackgroundTask { [weak self] in self?.core.run("dictate", ["action": "cancel"]); self?.keepRunning(false) }
        } else if !on, background != .invalid {
            UIApplication.shared.endBackgroundTask(background)
            background = .invalid
        }
    }

    private func answer(_ name: String, _ arg: [String: Any], _ reply: @escaping Core.Reply) {
        switch name {
        case "record":
            Task { @MainActor in
                do {
                    guard await AVAudioApplication.requestRecordPermission() else { throw Problem("Microphone access is off.") }
                    try recorder.start(Shared.url(arg["file"] as! String))
                    reply(.success(nil))
                } catch {
                    if forKeyboard {
                        forKeyboard = false
                        try? Data("idle".utf8).write(to: Shared.session)
                        Signal.session.post()
                    }
                    reply(.failure(error))
                }
                sendPermissions()
            }
        case "record-stop": // a moment later, so the last syllable isn't cut off
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) { [recorder] in reply(.success(recorder.stop())) }
        case "cursor", "app": reply(.success(nil))
        case "insert":
            guard textForKeyboard else { return reply(.success(["pasted": false])) }
            textForKeyboard = false
            try? Data(Core.json(arg.merging(["at": Date().timeIntervalSince1970]) { $1 }).utf8).write(to: Shared.handoff, options: .atomic)
            Signal.session.post()
            reply(.success(["pasted": true]))
        case "copy":
            UIPasteboard.general.string = arg["text"] as? String
            reply(.success(nil))
        case "refresh": sendPermissions(); reply(.success(nil))
        case "permission":
            if arg["kind"] as? String == "microphone", AVAudioApplication.shared.recordPermission == .undetermined {
                AVAudioApplication.requestRecordPermission { _ in DispatchQueue.main.async { self.sendPermissions(); reply(.success(nil)) } }
            } else {
                UIApplication.shared.open(URL(string: UIApplication.openSettingsURLString)!)
                reply(.success(nil))
            }
        case "open-url":
            if let url = URL(string: arg["url"] as? String ?? ""), url.scheme == "https" { UIApplication.shared.open(url) }
            reply(.success(nil))
        case "save-file":
            let file = FileManager.default.temporaryDirectory.appending(path: arg["name"] as? String ?? "export")
            do { try Data((arg["text"] as? String ?? "").utf8).write(to: file) } catch { return reply(.failure(error)) }
            exported = reply
            let picker = UIDocumentPickerViewController(forExporting: [file])
            picker.delegate = self
            present(picker, animated: true)
        default: reply(.failure(Problem("Not available on iPhone")))
        }
    }
}

extension PagesViewController: WKScriptMessageHandler, WKNavigationDelegate, UIDocumentPickerDelegate {
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let body = message.body as? [String: Any], let id = body["id"] as? Int, let name = body["name"] as? String else { return }
        core.page(id: id, name: name, json: body["json"] as? String ?? "{}")
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        decisionHandler(action.request.url?.isFileURL == true ? .allow : .cancel)
    }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        core.run("pages-closed")
        load()
    }

    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        exported?(.success(urls.first?.lastPathComponent))
        exported = nil
    }
    func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
        exported?(.success(nil))
        exported = nil
    }
}
