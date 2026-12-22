import AVFAudio

/// Records with the app's own microphone access. The keyboard has to use WebMicrophone instead.
final class Recorder {
    var onLevel: (Float) -> Void = { _ in }
    var onInterruption: () -> Void = {}
    private var engine: AVAudioEngine?
    private var file: WavFile?
    private var last: [String: Any] = ["durationMs": 0, "peak": 0]
    private let queue = DispatchQueue(label: "recorder")

    init() {
        let center = NotificationCenter.default
        // A phone call ends the recording. What was said so far is kept.
        center.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: .main) { [weak self] note in
            if note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt == AVAudioSession.InterruptionType.began.rawValue { self?.onInterruption() }
        }
        // Headphones were plugged in or out: go on with the new microphone.
        center.addObserver(forName: .AVAudioEngineConfigurationChange, object: nil, queue: .main) { [weak self] note in
            guard let self, let engine, note.object as? AVAudioEngine === engine else { return }
            engine.inputNode.removeTap(onBus: 0)
            if (try? listen(engine)) == nil { onInterruption() }
        }
    }

    func start(_ url: URL) throws {
        #if DEBUG
        if Testing.voice { return try pretend(url) }
        #endif
        let session = AVAudioSession.sharedInstance()
        do {
            try session.setCategory(.playAndRecord, mode: .default, options: [.allowBluetoothHFP, .defaultToSpeaker])
            try session.setAllowHapticsAndSystemSoundsDuringRecording(true)
            try session.setActive(true)
            file = try WavFile(url)
            let engine = AVAudioEngine()
            try listen(engine)
            self.engine = engine
        } catch {
            _ = stop()
            throw Problem("The microphone could not be started. Another app may be using it.")
        }
    }

    private func listen(_ engine: AVAudioEngine) throws {
        let input = engine.inputNode
        let format = input.outputFormat(forBus: 0)
        let speech = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: WavFile.rate, channels: 1, interleaved: true)!
        guard format.sampleRate > 0, let converter = AVAudioConverter(from: format, to: speech) else { throw Problem("No microphone") }
        input.installTap(onBus: 0, bufferSize: 2048, format: format) { [weak self] buffer, _ in
            let room = AVAudioFrameCount(Double(buffer.frameLength) * speech.sampleRate / format.sampleRate) + 64
            guard let out = AVAudioPCMBuffer(pcmFormat: speech, frameCapacity: room) else { return }
            var used = false
            converter.convert(to: out, error: nil) { _, status in
                status.pointee = used ? .noDataNow : .haveData
                defer { used = true }
                return used ? nil : buffer
            }
            self?.append(Data(bytes: out.int16ChannelData![0], count: Int(out.frameLength) * 2))
        }
        engine.prepare()
        try engine.start()
    }

    private func append(_ samples: Data) {
        queue.async { [weak self] in
            guard let level = self?.file?.append(samples) else { return }
            DispatchQueue.main.async { self?.onLevel(level) }
        }
    }

    func stop() -> [String: Any] {
        #if DEBUG
        voice?.invalidate()
        voice = nil
        #endif
        engine?.inputNode.removeTap(onBus: 0)
        engine?.stop()
        engine = nil
        queue.sync {
            if let file { last = file.close() }
            file = nil
        }
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        return last
    }

    #if DEBUG
    private var voice: Timer?
    private func pretend(_ url: URL) throws {
        file = try WavFile(url)
        var t = 0
        voice = Timer.scheduledTimer(withTimeInterval: 0.05, repeats: true) { [weak self] _ in
            let samples = (0..<800).map { i in Int16(sin(Double(t + i) * 0.06) * 6000 * abs(sin(Double(t + i) / 5000))) }
            t += 800
            self?.append(samples.withUnsafeBytes { Data($0) })
        }
    }
    #endif
}
