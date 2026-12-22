import Foundation
import Security

/// The folder, key store and signals that the app and its keyboard share.
enum Shared {
    static let group = Bundle.main.object(forInfoDictionaryKey: "JARGroup") as! String
    static let folder: URL = {
        let base = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group)
            ?? FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        let folder = base.appending(path: "JARVoice")
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        return folder
    }()
    static func url(_ path: String) -> URL { folder.appending(path: path) }

    /// Written by the keyboard, so the app knows that Full Access is on. iOS doesn't tell it.
    static let keyboardSeen = url("keyboard-seen")
    /// The state of a dictation that the app records for the keyboard.
    static let session = url("session")
    /// Text the app dictated for the keyboard.
    static let handoff = url("handoff.json")

    // MARK: Key

    private static var keyQuery: [CFString: Any] {
        [kSecClass: kSecClassGenericPassword, kSecAttrService: "J.A.R. Voice", kSecAttrAccount: "api-key", kSecAttrAccessGroup: group]
    }

    static var key: String {
        get {
            var item: CFTypeRef?
            let status = SecItemCopyMatching(keyQuery.merging([kSecReturnData: true]) { $1 } as CFDictionary, &item)
            guard status == errSecSuccess, let data = item as? Data else { return "" }
            return String(decoding: data, as: UTF8.self)
        }
        set {
            SecItemDelete(keyQuery as CFDictionary)
            guard !newValue.isEmpty else { return }
            let values: [CFString: Any] = [kSecValueData: Data(newValue.utf8), kSecAttrAccessible: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]
            let status = SecItemAdd(keyQuery.merging(values) { $1 } as CFDictionary, nil)
            if status != errSecSuccess { NSLog("The key could not be saved: %d", status) }
        }
    }
}

/// Wakes the other process, app or keyboard.
enum Signal: String {
    case appChanged, keyboardChanged // lists, settings or history
    case session, finish, cancel // a dictation that the app records for the keyboard

    private var name: CFNotificationName { CFNotificationName("\(Shared.group).\(rawValue)" as CFString) }
    private static var handlers: [String: () -> Void] = [:]

    func post() {
        CFNotificationCenterPostNotification(CFNotificationCenterGetDarwinNotifyCenter(), name, nil, nil, true)
    }

    func listen(_ handler: @escaping () -> Void) {
        let known = Signal.handlers.updateValue(handler, forKey: name.rawValue as String) != nil
        if known { return }
        CFNotificationCenterAddObserver(CFNotificationCenterGetDarwinNotifyCenter(), nil, { _, _, name, _, _ in
            guard let name = name?.rawValue as String? else { return }
            DispatchQueue.main.async { Signal.handlers[name]?() }
        }, name.rawValue, nil, .deliverImmediately)
    }
}

/// Writes speech to a WAV file as it comes in: 16 kHz, mono, 16 bit.
final class WavFile {
    static let rate = 16_000.0
    private let file: FileHandle
    private var bytes = 0
    private(set) var peak: Float = 0

    init(_ url: URL) throws {
        try Data(count: 44).write(to: url)
        file = try FileHandle(forWritingTo: url)
        try file.seekToEnd()
    }

    /// Returns the loudness of this piece, 0 to 1.
    @discardableResult
    func append(_ samples: Data) -> Float {
        try? file.write(contentsOf: samples)
        bytes += samples.count
        let level = samples.withUnsafeBytes { raw -> Float in
            let values = raw.bindMemory(to: Int16.self)
            guard !values.isEmpty else { return 0 }
            return (values.reduce(Float(0)) { $0 + Float($1) * Float($1) } / Float(values.count)).squareRoot() / 32768
        }
        peak = max(peak, level)
        return level
    }

    var result: [String: Any] { ["durationMs": Int(Double(bytes) / 2 / WavFile.rate * 1000), "peak": peak] }

    func close() -> [String: Any] {
        var header = Data()
        func number<T: FixedWidthInteger>(_ value: T) { withUnsafeBytes(of: value.littleEndian) { header.append(contentsOf: $0) } }
        header.append(Data("RIFF".utf8)); number(UInt32(36 + bytes)); header.append(Data("WAVEfmt ".utf8))
        number(UInt32(16)); number(UInt16(1)); number(UInt16(1))
        number(UInt32(WavFile.rate)); number(UInt32(WavFile.rate * 2)); number(UInt16(2)); number(UInt16(16))
        header.append(Data("data".utf8)); number(UInt32(bytes))
        try? file.seek(toOffset: 0)
        try? file.write(contentsOf: header)
        try? file.close()
        return result
    }
}

struct Problem: LocalizedError {
    let errorDescription: String?
    init(_ text: String) { errorDescription = text }
}
