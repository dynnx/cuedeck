import Foundation
import KokoroSwift
import MLX

/// Kokoro (82M parameters) on this iPhone's GPU through MLX (KokoroSwift): the lesson voice.
/// The weights (327 MB, the same model as the Chrome lessons) and each voice (0.5 MB) download
/// once from Hugging Face into Application Support/CueDeck/voice/mlx, and then it works offline.
/// MLX needs a real device: in the Simulator NaturalVoice uses its web fallback instead.
actor NativeKokoro {
    static let shared = NativeKokoro()

    static let remote = "https://huggingface.co/prince-canuma/Kokoro-82M/resolve/main/"
    static let modelFile = "kokoro-v1_0.safetensors"
    static let modelBytes: Int64 = 327_115_152

    nonisolated static var supported: Bool {
        #if targetEnvironment(simulator)
        false
        #else
        true
        #endif
    }

    nonisolated static var dir: URL { VoiceScheme.dir.appendingPathComponent("mlx", isDirectory: true) }
    nonisolated static var modelURL: URL { dir.appendingPathComponent(modelFile) }
    nonisolated static func voiceURL(_ id: String) -> URL { dir.appendingPathComponent("voices/\(id).safetensors") }

    /// The whole model is on this iPhone (a cut-off download is never loaded: MLX would crash on it).
    nonisolated static var isDownloaded: Bool { size(modelURL) == modelBytes }
    nonisolated static func hasVoice(_ id: String) -> Bool { size(voiceURL(id)) > 500_000 }
    nonisolated static func size(_ u: URL) -> Int64 {
        ((try? FileManager.default.attributesOfItem(atPath: u.path))?[.size] as? NSNumber)?.int64Value ?? -1
    }

    private var tts: KokoroTTS?
    private var voices: [String: MLXArray] = [:]

    /// Loads the weights (a second or two). Call only once isDownloaded.
    func load() {
        guard tts == nil else { return }
        // Keep MLX's reuse cache small: the weights are most of what the voice needs.
        GPU.set(cacheLimit: 64 * 1024 * 1024)
        tts = KokoroTTS(modelPath: Self.modelURL)
    }

    var loaded: Bool { tts != nil }

    /// 24 kHz mono samples of `text` in voice `id` (its file downloaded first).
    func speak(_ text: String, voice id: String, speed: Double) throws -> [Float] {
        load()
        guard let tts else { throw VoiceError.failed("no model") }
        let style: MLXArray
        if let v = voices[id] {
            style = v
        } else {
            guard let v = try loadArrays(url: Self.voiceURL(id))["voice"] else { throw VoiceError.failed("no voice \(id)") }
            voices[id] = v
            style = v
        }
        let (samples, _) = try tts.generateAudio(voice: style, language: id.hasPrefix("b") ? .enGB : .enUS,
                                                 text: text, speed: Float(speed))
        GPU.clearCache()
        return samples
    }

    func unload() {
        tts = nil
        voices = [:]
        GPU.clearCache()
    }

    /// 16-bit WAV of 24 kHz mono samples (what LessonSpeaker plays).
    nonisolated static func wav(_ samples: [Float], rate: Int = 24000) -> Data {
        var d = Data(capacity: 44 + samples.count * 2)
        func u32(_ v: UInt32) { withUnsafeBytes(of: v.littleEndian) { d.append(contentsOf: $0) } }
        func u16(_ v: UInt16) { withUnsafeBytes(of: v.littleEndian) { d.append(contentsOf: $0) } }
        d.append(contentsOf: Array("RIFF".utf8)); u32(UInt32(36 + samples.count * 2))
        d.append(contentsOf: Array("WAVEfmt ".utf8)); u32(16); u16(1); u16(1)
        u32(UInt32(rate)); u32(UInt32(rate * 2)); u16(2); u16(16)
        d.append(contentsOf: Array("data".utf8)); u32(UInt32(samples.count * 2))
        var pcm = [Int16](repeating: 0, count: samples.count)
        for (i, s) in samples.enumerated() {
            let c = s.isFinite ? max(-1, min(1, s)) : 0
            pcm[i] = Int16(c < 0 ? c * 32768 : c * 32767)
        }
        pcm.withUnsafeBytes { d.append(contentsOf: $0) }
        return d
    }
}

/// Downloads a file to `file` (replacing it only once complete), reporting bytes as they arrive.
enum VoiceDownload {
    static func fetch(_ remote: URL, to file: URL, expected: Int64? = nil,
                      progress: @escaping @Sendable (Int64, Int64) -> Void = { _, _ in }) async throws {
        let tmp: URL = try await withCheckedThrowingContinuation { cont in
            var watch: NSKeyValueObservation?
            let task = URLSession.shared.downloadTask(with: remote) { url, resp, err in
                watch?.invalidate()
                watch = nil
                guard let url, let http = resp as? HTTPURLResponse, http.statusCode == 200 else {
                    cont.resume(throwing: err ?? URLError(.badServerResponse)); return
                }
                // The temporary file goes away when this returns: move it somewhere of our own first.
                let keep = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
                do { try FileManager.default.moveItem(at: url, to: keep); cont.resume(returning: keep) } catch { cont.resume(throwing: error) }
            }
            watch = task.observe(\.countOfBytesReceived) { t, _ in progress(t.countOfBytesReceived, t.countOfBytesExpectedToReceive) }
            task.resume()
        }
        if let expected, NativeKokoro.size(tmp) != expected {
            try? FileManager.default.removeItem(at: tmp)
            throw URLError(.cannotDecodeContentData)
        }
        try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        _ = try? FileManager.default.removeItem(at: file)
        try FileManager.default.moveItem(at: tmp, to: file)
    }
}
