import UIKit
import WebKit

/// iOS doesn't let a keyboard record with its audio functions, but a web page inside the keyboard may use the
/// microphone. Apple doesn't document this, so KeyboardViewController falls back to the app if it stops working.
/// Learned from https://github.com/stephancill/ios-keyboard-dictation (MIT, © 2026 Stephan Cilliers).
final class WebMicrophone: NSObject {
    var onLevel: (Float) -> Void = { _ in }
    var onInterruption: () -> Void = {}
    private let web: WKWebView
    private var ready = false
    private var waiting: String? // run once the page is ready
    private var id = 0
    private var file: WavFile?
    private var last: [String: Any] = ["durationMs": 0, "peak": 0]
    private var started: ((Error?) -> Void)?
    private var heartbeat: Timer?

    /// The page has to be part of the visible keyboard.
    init(in view: UIView) {
        let settings = WKWebViewConfiguration()
        settings.allowsInlineMediaPlayback = true
        settings.mediaTypesRequiringUserActionForPlayback = []
        settings.websiteDataStore = .nonPersistent()
        #if DEBUG
        if Testing.voice { settings.preferences.setValue(true, forKey: "mockCaptureDevicesEnabled") }
        #endif
        web = WKWebView(frame: CGRect(x: 0, y: 0, width: 1, height: 1), configuration: settings)
        super.init()
        settings.userContentController.add(Relay(self), name: "microphone")
        web.uiDelegate = self
        web.navigationDelegate = self
        web.alpha = 0.01
        web.isUserInteractionEnabled = false
        web.accessibilityElementsHidden = true
        view.insertSubview(web, at: 0)
        load()
    }

    private func load() {
        ready = false
        let page = try! String(contentsOf: Bundle.main.url(forResource: "microphone", withExtension: "html")!, encoding: .utf8)
        web.loadHTMLString(page, baseURL: URL(string: "https://keyboard.invalid/")!) // pages need https for the microphone
    }

    func start(_ url: URL, _ done: @escaping (Error?) -> Void) {
        do { file = try WavFile(url) } catch { return done(error) }
        id += 1
        started = done
        run("start(\(id))")
        let attempt = id
        DispatchQueue.main.asyncAfter(deadline: .now() + 5) { [weak self] in
            guard let self, attempt == id, started != nil else { return }
            fail("The microphone didn’t answer.")
        }
        heartbeat = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in self?.web.evaluateJavaScript("alive(); 0") }
    }

    func stop() -> [String: Any] {
        run("stop()")
        heartbeat?.invalidate()
        heartbeat = nil
        started = nil
        if let file { last = file.close() }
        file = nil
        return last
    }

    private func run(_ code: String) {
        if ready { web.evaluateJavaScript("\(code); 0") } else { waiting = code }
    }

    private func fail(_ reason: String) {
        let done = started
        _ = stop()
        if let done { done(Problem(reason)) } else { onInterruption() }
    }

    fileprivate func receive(_ message: [String: Any]) {
        if message["ready"] != nil {
            ready = true
            if let waiting { run(waiting) }
            waiting = nil
        }
        guard message["id"] as? Int == id, let file else { return }
        if message["started"] != nil {
            started?(nil)
            started = nil
        } else if let text = message["audio"] as? String, let samples = Data(base64Encoded: text) {
            onLevel(file.append(samples))
        } else if let reason = message["ended"] as? String {
            // While running, what was said so far is kept.
            if started != nil { fail(reason) } else { onInterruption() }
        }
    }
}

extension WebMicrophone: WKUIDelegate, WKNavigationDelegate {
    func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin, initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType,
                 decisionHandler: @escaping (WKPermissionDecision) -> Void) {
        decisionHandler(type == .microphone ? .grant : .deny)
    }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        if file != nil { started == nil ? onInterruption() : fail("The microphone page was closed.") }
        load()
    }
}

/// WebKit keeps its handler alive, which would keep the keyboard alive too.
private final class Relay: NSObject, WKScriptMessageHandler {
    weak var target: WebMicrophone?
    init(_ target: WebMicrophone) { self.target = target }
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        if let body = message.body as? [String: Any] { target?.receive(body) }
    }
}
