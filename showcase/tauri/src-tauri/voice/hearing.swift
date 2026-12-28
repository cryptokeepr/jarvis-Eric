// Takes written down by a speech model on this Mac (the Listening page's Cohere Transcribe) instead of Apple.
// The model hears a take whole, once it's over, and picks the language itself, so words of two languages can mix.
// Apple's on-device recogniser runs beside it: it shows words are coming (which ends a hands-free take) and its text
// is what's used if the model fails. Neither sends sound off this Mac. Wake listening is Apple's alone.
import AVFoundation
import Foundation

/// The jarvis-hear process: started when a take begins, kept while it's used, ended after five idle minutes.
/// Main thread only, except the writing and reading, which have their own queues.
final class HearHelper {
    static let shared = HearHelper()
    struct Failure: Error { let reason: String, message: String } // reason: "model", "engine", "crashed", "slow"
    typealias Done = (Result<String, Failure>) -> Void

    /// The model file; nil: takes are Apple's.
    private(set) var model: String?
    private var process: Process?
    private var input: FileHandle?
    private var waiting: Done?
    private var problem: Failure? // what the process said before it exited
    private var idle: Timer?
    private let writes = DispatchQueue(label: "jarvis.voice.hear")
    static var idleSeconds = 300.0

    func use(_ path: String?) {
        guard path != model else { return }
        model = path
        stop()
        log("takes: \(path == nil ? "Apple" : "speech model on this Mac")")
    }

    /// Beside the app's resources, or beside this program (a development build).
    static func binary() -> URL? {
        let dir = (Bundle.main.executableURL ?? URL(fileURLWithPath: CommandLine.arguments[0])).resolvingSymlinksInPath().deletingLastPathComponent()
        return [dir.deletingLastPathComponent().appendingPathComponent("Resources/hear/jarvis-hear"), dir.appendingPathComponent("hear/jarvis-hear")]
            .first { FileManager.default.isExecutableFile(atPath: $0.path) }
    }

    /// Starts the process if it isn't running, so the model is loaded by the time the take ends.
    func warm() {
        rest()
        guard process == nil, let model else { return }
        problem = nil
        guard let bin = Self.binary() else { problem = Failure(reason: "engine", message: "jarvis-hear isn't in the app"); return }
        let p = Process(), i = Pipe(), o = Pipe()
        p.executableURL = bin
        p.arguments = [model]
        p.standardInput = i; p.standardOutput = o; p.standardError = FileHandle.nullDevice
        do { try p.run() } catch { problem = Failure(reason: "engine", message: error.localizedDescription); return }
        // A process that died must cost an error on the write, not this one's life.
        _ = fcntl(i.fileHandleForWriting.fileDescriptor, F_SETNOSIGPIPE, 1)
        process = p; input = i.fileHandleForWriting
        let out = o.fileHandleForReading
        Thread.detachNewThread { [weak self] in
            var buf = Data()
            while true {
                let d = out.availableData
                if d.isEmpty { break }
                buf.append(d)
                while let nl = buf.firstIndex(of: 0x0A) {
                    let line = Data(buf[buf.startIndex ..< nl])
                    buf = Data(buf[(nl + 1)...])
                    if let m = (try? JSONSerialization.jsonObject(with: line)) as? [String: Any] { DispatchQueue.main.async { self?.heard(m, from: p) } }
                }
            }
            DispatchQueue.main.async { self?.ended(p) }
        }
    }

    /// One take: 16 kHz mono samples in, its words out. One at a time.
    func transcribe(_ samples: [Float], _ done: @escaping Done) {
        warm()
        guard process != nil, let input else {
            return done(.failure(problem ?? Failure(reason: "engine", message: "jarvis-hear didn't start")))
        }
        waiting = done
        let fd = input.fileDescriptor
        writes.async {
            var n = UInt32(samples.count).littleEndian
            var data = Data(bytes: &n, count: 4)
            samples.withUnsafeBufferPointer { data.append(Data(buffer: $0)) }
            withExtendedLifetime(input) {
                data.withUnsafeBytes { raw in
                    var at = 0
                    while at < raw.count {
                        let w = Darwin.write(fd, raw.baseAddress! + at, raw.count - at)
                        if w < 0 && errno == EINTR { continue }
                        if w <= 0 { return } // it died: its exit is what answers
                        at += w
                    }
                }
            }
        }
    }

    /// The take was dropped or given up on: a process still busy with it is ended, so the next take doesn't wait for it.
    func drop() {
        guard waiting != nil else { return }
        waiting = nil
        stop()
    }

    func stop() {
        idle?.invalidate(); idle = nil
        let done = waiting
        waiting = nil
        let p = process
        process = nil; input = nil
        p?.terminate()
        done?(.failure(Failure(reason: "crashed", message: "stopped")))
    }

    private func rest() {
        idle?.invalidate()
        let t = Timer(timeInterval: Self.idleSeconds, repeats: false) { [weak self] _ in
            guard let self, self.waiting == nil, self.process != nil else { return }
            log("speech model unloaded (idle)")
            self.stop()
        }
        RunLoop.main.add(t, forMode: .common)
        idle = t
    }

    private func heard(_ m: [String: Any], from p: Process) {
        guard p === process else { return }
        if m["ready"] != nil { return }
        if let why = m["error"] as? String {
            let f = Failure(reason: m["fatal"] as? String ?? "engine", message: why)
            if m["fatal"] != nil { problem = f; return } // the exit that follows answers the take
            answer(.failure(f))
        } else if let text = m["text"] as? String { answer(.success(text)) }
    }
    private func answer(_ r: Result<String, Failure>) {
        let done = waiting
        waiting = nil
        rest()
        done?(r)
    }
    private func ended(_ p: Process) {
        guard p === process else { return }
        process = nil; input = nil
        let f = problem ?? Failure(reason: "crashed", message: "jarvis-hear stopped")
        log("speech model stopped: \(f.reason)")
        answer(.failure(f))
    }
}

/// The take's sound as the model wants it: 16 kHz, mono. Fed on the audio thread, taken on the main one.
final class TakeSound {
    static let rate = 16000.0
    private let lock = NSLock()
    private var samples: [Float] = []
    private var converter: AVAudioConverter?
    private let format = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: rate, channels: 1, interleaved: false)!

    func append(_ buffer: AVAudioPCMBuffer) {
        guard buffer.frameLength > 0 else { return }
        lock.lock(); defer { lock.unlock() }
        if converter?.inputFormat != buffer.format { converter = AVAudioConverter(from: buffer.format, to: format) }
        pull(buffer, room: Double(buffer.frameLength) * Self.rate / buffer.format.sampleRate + 64)
    }
    private func pull(_ buffer: AVAudioPCMBuffer?, room: Double) {
        guard let converter, let out = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(room)) else { return }
        var given = buffer
        _ = converter.convert(to: out, error: nil) { _, status in
            if let b = given { given = nil; status.pointee = .haveData; return b }
            status.pointee = buffer == nil ? .endOfStream : .noDataNow
            return nil
        }
        if let x = out.floatChannelData?[0] { samples.append(contentsOf: UnsafeBufferPointer(start: x, count: Int(out.frameLength))) }
    }
    func take() -> [Float] {
        lock.lock(); defer { lock.unlock() }
        pull(nil, room: 1024) // what the resampler still holds
        converter = nil
        let all = samples
        samples = []
        return Self.trimmed(all)
    }

    /// A long quiet start goes (a take begun by the wake phrase keeps the room from before it, up to a minute), all but
    /// its last second. A recording that's quiet throughout is left alone.
    static func trimmed(_ s: [Float]) -> [Float] {
        let block = 480, loud: Float = 0.004 // 30 ms; -48 dB
        var at = 0
        while at + block <= s.count {
            var sum: Float = 0
            for k in at ..< at + block { sum += s[k] * s[k] }
            if (sum / Float(block)).squareRoot() > loud { break }
            at += block
        }
        guard at + block <= s.count, at > Int(rate * 1.5) else { return s }
        return Array(s[(at - Int(rate))...])
    }
}

/// A take for the model, with Apple's recogniser (when it can run on this Mac) beside it.
final class ModelRecognizer: Recognizer {
    private let cb: RecognizerCallbacks
    private let sound = TakeSound()
    private var apple: Recognizer?
    private var appleDone = false, ended = false, over = false
    private var appleText = ""
    private var failure: HearHelper.Failure?
    private var limit: Timer?
    /// Whether this is still wake listening, which is Apple's business alone.
    private let waking: () -> Bool
    private let report: (HearHelper.Failure?, Bool) -> Void

    /// apple: makes its recogniser with the given callbacks, or nil. report: after each take, how the model did
    /// (nil: fine) and whether Apple's words stood in for it.
    init(_ cb: RecognizerCallbacks, waking: @escaping () -> Bool, apple make: (RecognizerCallbacks) -> Recognizer?, report: @escaping (HearHelper.Failure?, Bool) -> Void) {
        self.cb = cb; self.waking = waking; self.report = report
        apple = make(RecognizerCallbacks(
            onText: { [weak self] t in
                guard let self, !self.over else { return }
                self.appleText = t
                // Once the take is over the model's words are the ones: a late guess of Apple's isn't shown over them.
                if !self.ended || self.failure != nil { cb.onText(t) }
            },
            onDone: { [weak self] in self?.appleEnded(nil) },
            onError: { [weak self] e in self?.appleEnded(e) }))
        if apple == nil { appleDone = true }
    }
    /// Whether the model's text is something said: not only punctuation, and not one word over and over, which is what it
    /// can make of a noisy room with nobody talking ("Bananas, bananas, bananas…").
    static func isSpeech(_ text: String) -> Bool {
        let words = text.lowercased().split { !($0.isLetter || $0.isNumber) }
        return !words.isEmpty && !(words.count >= 5 && Set(words).count == 1)
    }
    var hasApple: Bool { apple != nil }
    /// Seconds a take may wait for the model: it needs about a fifth of the take's length, more on a busy Mac.
    static func patience(_ seconds: Double) -> Double { min(30, 4 + seconds * 0.6) }

    func append(_ buffer: AVAudioPCMBuffer) { sound.append(buffer); apple?.append(buffer) }

    private func appleEnded(_ error: Error?) {
        if over { return }
        if waking() { if let error { cb.onError(error) } else { cb.onDone() }; return }
        appleDone = true // for a take, its trouble matters only if the model has some too
        if failure != nil { finish() }
    }

    func end() {
        guard !ended else { return }
        ended = true
        apple?.end()
        let samples = sound.take(), seconds = Double(samples.count) / TakeSound.rate
        guard seconds > 0.1 else { return finish() }
        let t = Timer(timeInterval: Self.patience(seconds), repeats: false) { [weak self] _ in
            guard let self, !self.over else { return }
            if self.failure == nil { HearHelper.shared.drop(); self.failed(.init(reason: "slow", message: "no words after \(Int(Self.patience(seconds))) s")) }
        }
        RunLoop.main.add(t, forMode: .common)
        limit = t
        let began = uptime()
        HearHelper.shared.transcribe(samples) { [weak self] r in
            guard let self, !self.over, self.failure == nil else { return }
            switch r {
            case .success(let text):
                log("speech model: \(Int((uptime() - began) * 1000)) ms for \(String(format: "%.1f", seconds)) s")
                let words = text.trimmingCharacters(in: .whitespacesAndNewlines)
                // No words is nothing; then Apple's, if it had some.
                if Self.isSpeech(words) { self.cb.onText(words) }
                self.report(nil, false)
                self.finish()
            case .failure(let f): self.failed(f)
            }
        }
    }

    private func failed(_ f: HearHelper.Failure) {
        log("speech model failed (\(f.reason)): \(f.message)")
        failure = f
        if appleDone { return finish() }
        // Apple was told the take ended when the model was: it's nearly always done already.
        let t = Timer(timeInterval: 1.5, repeats: false) { [weak self] _ in self?.finish() }
        RunLoop.main.add(t, forMode: .common)
        limit?.invalidate(); limit = t
    }
    private func finish() {
        guard !over else { return }
        if let failure {
            if !appleText.isEmpty { cb.onText(appleText) }
            report(failure, !appleText.isEmpty)
        }
        over = true
        limit?.invalidate(); limit = nil
        cb.onDone()
    }
    func cancel() {
        let busy = ended && !over && failure == nil
        over = true
        limit?.invalidate(); limit = nil
        if busy { HearHelper.shared.drop() }
        apple?.cancel(); apple = nil
    }
}
