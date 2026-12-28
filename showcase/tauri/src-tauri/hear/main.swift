// jarvis-hear (macOS): turns one take's sound into words with a speech model on this Mac, for the voice helper
// (voice/hearing.swift), which starts it, keeps it while it's used and closes its stdin to end it.
//   jarvis-hear <model.gguf>
// stdin: takes, each a UInt32 sample count and that many Float32 samples (16 kHz, mono, little endian).
// stdout, one JSON line each: {"ready":true}, then {"text":"…","ms":820} or {"error":"…"} per take. A model or
// library that won't load is {"error":"…","fatal":"model"|"engine"} and an exit.
// The engine is transcribe.cpp's prebuilt libraries (build-hear.sh puts them beside this program). They're opened here
// and not linked, so one that's missing is reported rather than killing the start. It's a program of its own because
// those libraries aren't signed by Apple or with a team ID: only this one, which has no permissions and no network
// code, may load them (Hear.entitlements), and a crash in them costs one take instead of the talk keys.
import Foundation

func reply(_ obj: [String: Any]) {
    guard var data = try? JSONSerialization.data(withJSONObject: obj) else { return }
    data.append(0x0A)
    FileHandle.standardOutput.write(data)
}
func fatal(_ what: String, _ why: String) -> Never {
    reply(["error": why, "fatal": what])
    exit(1)
}

/// Exactly n bytes from stdin; nil at its end (the voice helper is gone or done with us).
func read(_ n: Int) -> [UInt8]? {
    var out = [UInt8](repeating: 0, count: n), got = 0
    while got < n {
        let r = out.withUnsafeMutableBytes { Darwin.read(0, $0.baseAddress! + got, n - got) }
        if r < 0 && errno == EINTR { continue }
        if r <= 0 { return nil }
        got += r
    }
    return out
}

// The five calls used, from transcribe.h 0.6.0. NULL parameters are the library's defaults (the language is detected).
typealias Open = @convention(c) (UnsafePointer<CChar>, OpaquePointer?, OpaquePointer?, UnsafeMutablePointer<OpaquePointer?>) -> Int32
typealias Run = @convention(c) (OpaquePointer, UnsafePointer<Float>, Int32, OpaquePointer?) -> Int32
typealias Text = @convention(c) (OpaquePointer) -> UnsafePointer<CChar>?
typealias Status = @convention(c) (Int32) -> UnsafePointer<CChar>?

setvbuf(stdout, nil, _IONBF, 0)
guard CommandLine.arguments.count == 2 else { fatal("engine", "usage: jarvis-hear <model.gguf>") }
let model = CommandLine.arguments[1]
let here = URL(fileURLWithPath: CommandLine.arguments[0]).resolvingSymlinksInPath().deletingLastPathComponent()
guard let lib = dlopen(here.appendingPathComponent("libtranscribe.dylib").path, RTLD_NOW) else {
    fatal("engine", String(cString: dlerror()))
}
func call<T>(_ name: String, _ type: T.Type) -> T {
    guard let p = dlsym(lib, name) else { fatal("engine", "\(name) is missing") }
    return unsafeBitCast(p, to: type)
}
let open = call("transcribe_open", Open.self), run = call("transcribe_run", Run.self)
let fullText = call("transcribe_full_text", Text.self), statusText = call("transcribe_status_string", Status.self)
func why(_ status: Int32) -> String { statusText(status).map { String(cString: $0) } ?? "status \(status)" }

guard FileManager.default.isReadableFile(atPath: model) else { fatal("model", "the model file isn't there") }
var opened: OpaquePointer?
let status = open(model, nil, nil, &opened)
guard status == 0, let session = opened else { fatal("model", why(status)) }
// The weights are read from disk as they're used: half a second of silence brings them in while the user still talks.
_ = run(session, [Float](repeating: 0, count: 8000), 8000, nil)
reply(["ready": true])

while let head = read(4) {
    let n = Int(head.withUnsafeBytes { UInt32(littleEndian: $0.loadUnaligned(as: UInt32.self)) })
    guard n > 0, n <= 16000 * 180, let body = read(n * 4) else { break }
    let samples = body.withUnsafeBytes { Array($0.bindMemory(to: Float.self)) }
    let began = DispatchTime.now().uptimeNanoseconds
    let st = run(session, samples, Int32(n), nil)
    if st != 0 { reply(["error": why(st)]); continue }
    let text = fullText(session).map { String(cString: $0) } ?? ""
    reply(["text": text, "ms": Int((DispatchTime.now().uptimeNanoseconds - began) / 1_000_000)])
}
