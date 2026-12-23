import JavaScriptCore
import UIKit

/// Runs the shared dictation code (core.js) and gives it what mobile/core/host.mjs describes. Used on the main thread only.
final class Core {
    /// Things that take time and differ between app and keyboard. Reply once, with a value or an error.
    typealias Reply = (Result<Any?, Error>) -> Void
    private let ask: (_ name: String, _ arg: [String: Any], _ reply: @escaping Reply) -> Void
    private let emit: (_ name: String, _ json: String) -> Void
    private let web = Web()
    private let context = JSContext()!
    private var core: JSValue { context.objectForKeyedSubscript("JarCore") }

    init(role: String, changed: Signal, ask: @escaping (String, [String: Any], @escaping Reply) -> Void, emit: @escaping (String, String) -> Void) {
        self.ask = ask
        self.emit = emit
        #if DEBUG
        _ = Testing.server // before anything is read
        #endif
        context.exceptionHandler = { _, error in NSLog("core.js: %@", error?.toString() ?? "unknown error") }
        context.setObject(host(changed), forKeyedSubscript: "JarHost" as NSString)
        context.evaluateScript(try! String(contentsOf: Bundle.main.url(forResource: "core", withExtension: "js")!, encoding: .utf8))
        var start: [String: Any] = [
            "role": role, "platform": "ios", "device": UIDeviceName.current,
            "version": Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as! String,
        ]
        #if DEBUG
        if let server = Testing.server { start["baseUrl"] = server; start["accountUrl"] = server }
        #endif
        core.invokeMethod("start", withArguments: [Core.json(start)])
    }

    func run(_ command: String, _ arg: [String: Any] = [:]) {
        core.invokeMethod("run", withArguments: [command, Core.json(arg)])
    }
    func page(id: Int, name: String, json: String) {
        core.invokeMethod("page", withArguments: [id, name, json])
    }

    static func json(_ value: Any?) -> String {
        guard let value, let data = try? JSONSerialization.data(withJSONObject: value, options: [.fragmentsAllowed, .withoutEscapingSlashes]) else { return "null" }
        return String(decoding: data, as: UTF8.self)
    }
    static func parse(_ json: String) -> [String: Any] {
        (try? JSONSerialization.jsonObject(with: Data(json.utf8))) as? [String: Any] ?? [:]
    }

    private func host(_ changed: Signal) -> [String: Any] {
        let files = FileManager.default
        let read: @convention(block) (String) -> Any = { (try? String(contentsOf: Shared.url($0), encoding: .utf8)) ?? NSNull() }
        let write: @convention(block) (String, String) -> Bool = { path, text in
            let ok = (try? Data(text.utf8).write(to: Shared.url(path))) != nil
            if path.hasPrefix("voice/inbox/") { changed.post() }
            return ok
        }
        let move: @convention(block) (String, String) -> Bool = { from, to in
            let ok = rename(Shared.url(from).path, Shared.url(to).path) == 0
            if to == "voice/voice.json" { changed.post() }
            return ok
        }
        let remove: @convention(block) (String) -> Void = { try? files.removeItem(at: Shared.url($0)) }
        let exists: @convention(block) (String) -> Bool = { files.fileExists(atPath: Shared.url($0).path) }
        let list: @convention(block) (String) -> String = { Core.json((try? files.contentsOfDirectory(atPath: Shared.url($0).path)) ?? []) }
        let makeFolder: @convention(block) (String) -> Void = { try? files.createDirectory(at: Shared.url($0), withIntermediateDirectories: true) }
        let uuid: @convention(block) () -> String = { UUID().uuidString.lowercased() }
        let getKey: @convention(block) () -> String = { Shared.key }
        let setKey: @convention(block) (String) -> Void = { Shared.key = $0 }
        let timer: @convention(block) (Int, Double) -> Void = { [weak self] id, ms in
            DispatchQueue.main.asyncAfter(deadline: .now() + ms / 1000) { self?.core.invokeMethod("timer", withArguments: [id]) }
        }
        let ask: @convention(block) (Int, String, String) -> Void = { [weak self] id, name, json in self?.start(id, name, Core.parse(json)) }
        let emit: @convention(block) (String, String) -> Void = { [weak self] name, json in self?.emit(name, json) }
        return ["read": read, "write": write, "move": move, "remove": remove, "exists": exists, "list": list, "makeFolder": makeFolder,
                "uuid": uuid, "getKey": getKey, "setKey": setKey, "timer": timer, "ask": ask, "emit": emit]
    }

    private func start(_ id: Int, _ name: String, _ arg: [String: Any]) {
        let reply: Reply = { [weak self] result in
            // Never within the call itself, so the shared code sees the same order as on Android.
            DispatchQueue.main.async {
                guard let core = self?.core else { return }
                switch result {
                case .success(let value): core.invokeMethod("answer", withArguments: [id, NSNull(), Core.json(value)])
                case .failure(let error): core.invokeMethod("answer", withArguments: [id, error.localizedDescription, NSNull()])
                }
            }
        }
        switch name {
        case "http": web.send(id, arg, reply)
        case "http-abort": web.abort(arg["id"] as? Int ?? 0); reply(.success(nil))
        default: ask(name, arg, reply)
        }
    }
}

enum UIDeviceName {
    static let current = UIDevice.current.userInterfaceIdiom == .pad ? "iPad" : "iPhone"
}

/// Requests of the shared code. Recordings are uploaded from a file, because keyboards get little memory.
private final class Web: NSObject, URLSessionTaskDelegate {
    private var tasks: [Int: URLSessionTask] = [:]
    private lazy var session: URLSession = {
        let settings = URLSessionConfiguration.ephemeral
        settings.timeoutIntervalForRequest = 250 // the shared code gives up earlier
        return URLSession(configuration: settings, delegate: self, delegateQueue: .main)
    }()

    func send(_ id: Int, _ arg: [String: Any], _ reply: @escaping Core.Reply) {
        guard let text = arg["url"] as? String, let url = URL(string: text) else { return reply(.failure(Problem("Invalid address"))) }
        var request = URLRequest(url: url)
        request.httpMethod = arg["method"] as? String
        for (name, value) in arg["headers"] as? [String: String] ?? [:] { request.setValue(value, forHTTPHeaderField: name) }
        var upload: URL?
        let done: (Data?, URLResponse?, Error?) -> Void = { [weak self] data, response, error in
            self?.tasks[id] = nil
            if let upload { try? FileManager.default.removeItem(at: upload) }
            guard let response = response as? HTTPURLResponse else { return reply(.failure(error ?? Problem("No answer"))) }
            var headers: [String: String] = [:]
            for (name, value) in response.allHeaderFields { headers["\(name)".lowercased()] = "\(value)" }
            reply(.success(["status": response.statusCode, "headers": headers, "body": String(decoding: data ?? Data(), as: UTF8.self)]))
        }
        let task: URLSessionTask
        if let parts = arg["parts"] as? [[String: Any]] {
            let boundary = "jar-\(UUID().uuidString)"
            request.setValue("multipart/form-data; boundary=\(boundary)", forHTTPHeaderField: "Content-Type")
            let file = FileManager.default.temporaryDirectory.appending(path: boundary)
            guard (try? Web.write(parts, boundary, to: file)) != nil else { return reply(.failure(Problem("The recording could not be read."))) }
            upload = file
            task = session.uploadTask(with: request, fromFile: file, completionHandler: done)
        } else {
            request.httpBody = (arg["body"] as? String).map { Data($0.utf8) }
            task = session.dataTask(with: request, completionHandler: done)
        }
        tasks[id] = task
        task.resume()
    }

    func abort(_ id: Int) { tasks[id]?.cancel() }

    private static func write(_ parts: [[String: Any]], _ boundary: String, to url: URL) throws {
        try Data().write(to: url)
        let out = try FileHandle(forWritingTo: url)
        defer { try? out.close() }
        for part in parts {
            let name = part["name"] as? String ?? ""
            if let path = part["path"] as? String {
                try out.write(contentsOf: Data("--\(boundary)\r\nContent-Disposition: form-data; name=\"\(name)\"; filename=\"\(part["filename"] ?? "")\"\r\nContent-Type: \(part["type"] ?? "")\r\n\r\n".utf8))
                let file = try FileHandle(forReadingFrom: Shared.url(path))
                defer { try? file.close() }
                while let piece = try file.read(upToCount: 1 << 18), !piece.isEmpty { try out.write(contentsOf: piece) }
                try out.write(contentsOf: Data("\r\n".utf8))
            } else {
                try out.write(contentsOf: Data("--\(boundary)\r\nContent-Disposition: form-data; name=\"\(name)\"\r\n\r\n\(part["value"] ?? "")\r\n".utf8))
            }
        }
        try out.write(contentsOf: Data("--\(boundary)--\r\n".utf8))
    }

    // A redirect could send the key somewhere else.
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest,
                    completionHandler: @escaping (URLRequest?) -> Void) { completionHandler(nil) }
}

#if DEBUG
/// Test builds use another server and an artificial voice. The tests pass the settings to the app, which shares them with the keyboard.
enum Testing {
    private static let values: [String: Any] = {
        if let json = ProcessInfo.processInfo.environment["JAR_TEST"] {
            try? FileManager.default.removeItem(at: Shared.folder)
            for (path, text) in Core.parse(json)["files"] as? [String: String] ?? [:] {
                try? FileManager.default.createDirectory(at: Shared.url(path).deletingLastPathComponent(), withIntermediateDirectories: true)
                try? Data(text.utf8).write(to: Shared.url(path))
            }
            Shared.key = Core.parse(json)["key"] as? String ?? ""
            try? Data(json.utf8).write(to: Shared.url("testing.json"))
        }
        return (try? Data(contentsOf: Shared.url("testing.json"))).map { Core.parse(String(decoding: $0, as: UTF8.self)) } ?? [:]
    }()
    static var server: String? { values["server"] as? String }
    static var voice: Bool { values["voice"] as? Bool ?? false }
    /// Read each time, because the keyboard keeps running from one test to the next.
    static var noWebMicrophone: Bool {
        (try? Data(contentsOf: Shared.url("testing.json"))).map { Core.parse(String(decoding: $0, as: UTF8.self))["noWebMicrophone"] as? Bool ?? false } ?? false
    }
}
#endif
