import Foundation
import UIKit
import WebKit
import Observation
import os

// The natural voice for lessons: Kokoro (82M parameters), the same model and code as the Chrome
// study page (extension/study/kokoro-voice.js). It runs on this iPhone, in a hidden web view:
// kokoro-js, transformers.js and ONNX Runtime come from the Safari extension this app already
// carries (CueDeckExtension.appex/vendor), and the model (~90 MB, 8-bit) downloads from Hugging
// Face once, into Application Support/CueDeck/voice, through the `cuedeckvoice:` scheme below.
// After that it works offline. English only; other languages keep the iPhone's voice.

@MainActor @Observable
final class NaturalVoice: NSObject {
    static let shared = NaturalVoice()

    enum State: Equatable {
        case idle
        case downloading(Double)
        case loading
        case ready
        case failed(String)
    }

    /// The voices, as in kokoro-voice.js. `iphone` is the system voice.
    static let voices: [(id: String, name: String)] = [
        ("af_heart", "Heart (US)"), ("af_bella", "Bella (US)"), ("af_nicole", "Nicole (US, soft)"),
        ("am_michael", "Michael (US)"), ("am_fenrir", "Fenrir (US)"),
        ("bf_emma", "Emma (UK)"), ("bm_george", "George (UK)"), ("bm_fable", "Fable (UK)"),
    ]
    static let iphone = "iphone"
    static let model = "onnx-community/Kokoro-82M-v1.0-ONNX"
    /// The download: the full model on the GPU (fast), else the 8-bit one on the CPU (slower than speech).
    static var approxMB: Int { UserDefaults.standard.bool(forKey: "lesson.voiceGPU") ? 330 : 92 }
    static let log = Logger(subsystem: "io.github.dynnx.cuedeck", category: "voice")

    private(set) var state: State = .idle
    /// "gpu" or "cpu", once loaded.
    @ObservationIgnored private(set) var device = ""
    /// The chosen voice: one of `voices`, or `iphone`.
    var voice: String {
        didSet { UserDefaults.standard.set(voice, forKey: "lesson.naturalVoice") }
    }
    var usesNatural: Bool { voice != Self.iphone }

    @ObservationIgnored private var web: WKWebView?
    @ObservationIgnored private var loading: Task<Bool, Never>?
    @ObservationIgnored private var made: [String: Task<Data?, Never>] = [:]
    @ObservationIgnored private var order: [String] = []
    @ObservationIgnored private lazy var scheme = VoiceScheme { [weak self] f in self?.downloaded(f) }

    override init() {
        let v = UserDefaults.standard.string(forKey: "lesson.naturalVoice") ?? "af_heart"
        voice = v == Self.iphone || Self.voices.contains { $0.id == v } ? v : "af_heart"
        super.init()
        // The model takes a few hundred MB while loaded: let it go if the iPhone runs short.
        NotificationCenter.default.addObserver(forName: UIApplication.didReceiveMemoryWarningNotification, object: nil, queue: .main) { _ in
            MainActor.assumeIsolated { NaturalVoice.shared.unload() }
        }
    }

    /// Mostly English text (the phonemizer here is English), as kokoro-voice.js's englishish.
    nonisolated static func englishish(_ s: String) -> Bool {
        let letters = s.unicodeScalars.filter { CharacterSet.letters.contains($0) }
        guard !letters.isEmpty else { return false }
        let latin = letters.filter { ("a"..."z").contains(Character($0).lowercased().first ?? " ") }
        return Double(latin.count) / Double(letters.count) > 0.9
    }

    /// The model is on this iPhone (no download needed).
    static var isDownloaded: Bool {
        let file = UserDefaults.standard.bool(forKey: "lesson.voiceGPU") ? "model.onnx" : "model_quantized.onnx"
        return FileManager.default.fileExists(atPath: VoiceScheme.cached("\(model)/resolve/main/onnx/\(file)").path)
    }

    // MARK: Loading

    /// Downloads (once) and loads the model; true when it can speak.
    @discardableResult
    func prepare() async -> Bool {
        if state == .ready { return true }
        if let loading { return await loading.value }
        let t = Task { @MainActor in await self.load() }
        loading = t
        let ok = await t.value
        if !ok { loading = nil }
        return ok
    }

    private func load() async -> Bool {
        state = Self.isDownloaded ? .loading : .downloading(0)
        let web = webView()
        do {
            // The page's module runs after it loads; wait for it (up to 15 s).
            for _ in 0..<150 {
                if (try? await web.evaluateJavaScript("typeof window.cdLoad")) as? String == "function" { break }
                try await Task.sleep(for: .milliseconds(100))
            }
            // A GPU (WebGPU, iOS 26) makes speech faster than it plays; without one the CPU is slower.
            if let gpu = try? await web.callAsyncJavaScript("return await window.cdHasGPU()", arguments: [:], in: nil, contentWorld: .page) as? Bool {
                UserDefaults.standard.set(gpu, forKey: "lesson.voiceGPU")
            }
            let how = try await web.callAsyncJavaScript("return await window.cdLoad()", arguments: [:], in: nil, contentWorld: .page)
            device = how as? String ?? ""
            state = .ready
            let why = (try? await web.evaluateJavaScript("String(window.cdWhy || '')")) as? String ?? ""
            Self.log.info("natural voice ready on the \(self.device, privacy: .public) \(why, privacy: .public)")
            return true
        } catch {
            Self.log.error("natural voice failed: \(error.localizedDescription, privacy: .public)")
            state = .failed(Self.isDownloaded ? "The natural voice couldn't start on this iPhone." : "The natural voice couldn't download. Check the connection and try again.")
            self.web?.removeFromSuperview()
            self.web = nil
            return false
        }
    }

    private func downloaded(_ fraction: Double) {
        switch state {
        case .downloading, .loading: state = fraction >= 1 ? .loading : .downloading(fraction)
        default: break
        }
    }

    private func webView() -> WKWebView {
        if let web { return web }
        let config = WKWebViewConfiguration()
        config.setURLSchemeHandler(scheme, forURLScheme: VoiceScheme.name)
        config.mediaTypesRequiringUserActionForPlayback = []
        let w = WKWebView(frame: CGRect(x: 0, y: 0, width: 2, height: 2), configuration: config)
        w.isUserInteractionEnabled = false
        w.alpha = 0.01
        w.accessibilityElementsHidden = true
        // In a window, so the page's timers and wasm aren't throttled as an offscreen page's are.
        if let window = UIApplication.shared.connectedScenes.compactMap({ ($0 as? UIWindowScene)?.keyWindow }).first {
            window.addSubview(w)
        }
        w.load(URLRequest(url: URL(string: "\(VoiceScheme.name)://app/voice.html")!))
        web = w
        return w
    }

    // MARK: Speaking

    private func key(_ text: String, _ speed: Double) -> String { "\(voice)|\(speed)|\(text)" }

    /// WAV audio of `text` in the chosen voice (made once; nil if the voice can't).
    func audio(_ text: String, speed: Double) async -> Data? {
        let k = key(text, speed)
        if let t = made[k] { return await t.value }
        let v = voice
        let t = Task { @MainActor () -> Data? in
            guard await self.prepare(), let web = self.web else { return nil }
            let t0 = Date()
            let r = try? await web.callAsyncJavaScript("return await window.cdSpeak(text, voice, speed)",
                                                       arguments: ["text": text, "voice": v, "speed": speed], in: nil, contentWorld: .page)
            let d = (r as? String).flatMap { Data(base64Encoded: $0) }
            Self.log.info("made \(text.count) chars in \(Date().timeIntervalSince(t0), format: .fixed(precision: 2)) s: \(d?.count ?? -1) bytes")
            return d
        }
        made[k] = t
        order.append(k)
        if order.count > 60 { made[order.removeFirst()] = nil }
        let d = await t.value
        if d == nil { made[k] = nil }
        return d
    }

    /// Makes the next lines while the current one plays.
    func prefetch(_ texts: [String], speed: Double) {
        guard usesNatural, state == .ready else { return }
        for t in texts where !t.isEmpty && Self.englishish(t) && made[key(t, speed)] == nil {
            Task { _ = await self.audio(t, speed: speed) }
        }
    }

    /// Frees the model (memory warning, or the voice switched to the iPhone's).
    func unload() {
        loading?.cancel()
        loading = nil
        made = [:]
        order = []
        web?.removeFromSuperview()
        web = nil
        if state != .idle { state = .idle }
    }
}

/// Serves the voice page, the extension's scripts and the model files to the hidden web view.
/// Model files not on the iPhone yet are downloaded from Hugging Face and kept.
final class VoiceScheme: NSObject, WKURLSchemeHandler {
    static let name = "cuedeckvoice"
    private let progress: @MainActor (Double) -> Void
    private var stopped = Set<ObjectIdentifier>()
    private var sizes: [String: (got: Int64, total: Int64)] = [:]

    init(progress: @escaping @MainActor (Double) -> Void) { self.progress = progress }

    static var dir: URL {
        let d = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("CueDeck/voice", isDirectory: true)
        if !FileManager.default.fileExists(atPath: d.path) {
            try? FileManager.default.createDirectory(at: d, withIntermediateDirectories: true)
            var u = d
            var v = URLResourceValues()
            v.isExcludedFromBackup = true // downloads again if needed; not worth backing up
            try? u.setResourceValues(v)
        }
        return d
    }

    /// Where a Hugging Face path ("<model>/resolve/main/<file>") is kept.
    static func cached(_ path: String) -> URL {
        let safe = path.split(separator: "/").filter { $0 != ".." && $0 != "." }.joined(separator: "/")
        return dir.appendingPathComponent(safe)
    }

    private static var extensionRoot: URL? {
        Bundle.main.builtInPlugInsURL?.appendingPathComponent("CueDeckExtension.appex", isDirectory: true)
    }

    func webView(_ webView: WKWebView, start task: any WKURLSchemeTask) {
        guard let url = task.request.url else { return fail(task) }
        let path = url.path.hasPrefix("/") ? String(url.path.dropFirst()) : url.path
        if path == "voice.html" { return send(task, Data(Self.page.utf8), mime: "text/html") }
        if path.hasPrefix("ext/"), let root = Self.extensionRoot {
            // Only the voice's own scripts, never anything else in the bundle.
            let rel = String(path.dropFirst(4))
            guard rel.hasPrefix("vendor/"), !rel.contains(".."),
                  let d = try? Data(contentsOf: root.appendingPathComponent(rel), options: .mappedIfSafe) else { return fail(task) }
            return send(task, d, mime: Self.mime(rel))
        }
        if path.hasPrefix("hf/") {
            let rel = String(path.dropFirst(3))
            guard rel.hasPrefix(NaturalVoice.model + "/") else { return fail(task) }
            let file = Self.cached(rel)
            if let d = try? Data(contentsOf: file, options: .mappedIfSafe) { return send(task, d, mime: Self.mime(rel)) }
            download(rel, to: file, task: task)
            return
        }
        fail(task)
    }

    func webView(_ webView: WKWebView, stop task: any WKURLSchemeTask) {
        stopped.insert(ObjectIdentifier(task))
    }

    private func download(_ rel: String, to file: URL, task: any WKURLSchemeTask) {
        guard let remote = URL(string: "https://huggingface.co/" + rel) else { return fail(task) }
        let id = ObjectIdentifier(task)
        var watch: NSKeyValueObservation?
        let dl = URLSession.shared.downloadTask(with: remote) { [weak self] tmp, resp, _ in
            var data: Data?
            if let tmp, let http = resp as? HTTPURLResponse, http.statusCode == 200 {
                try? FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
                try? FileManager.default.removeItem(at: file)
                if (try? FileManager.default.moveItem(at: tmp, to: file)) != nil {
                    data = try? Data(contentsOf: file, options: .mappedIfSafe)
                }
            }
            DispatchQueue.main.async {
                watch?.invalidate()
                watch = nil
                guard let self, !self.stopped.contains(id) else { return }
                if let data { self.send(task, data, mime: Self.mime(rel)) } else { self.fail(task) }
            }
        }
        watch = dl.observe(\.countOfBytesReceived) { [weak self] t, _ in
            let got = t.countOfBytesReceived, total = t.countOfBytesExpectedToReceive
            DispatchQueue.main.async { self?.report(rel, got, total) }
        }
        dl.resume()
    }

    private func report(_ rel: String, _ got: Int64, _ total: Int64) {
        sizes[rel] = (got, max(total, got))
        let all = sizes.values.reduce((got: Int64(0), total: Int64(0))) { ($0.got + $1.got, $0.total + $1.total) }
        // The model file is nearly all of it; small files alone don't count as progress.
        let expected = max(all.total, Int64(NaturalVoice.approxMB) * 1_000_000)
        let f = Double(all.got) / Double(expected)
        Task { @MainActor in self.progress(min(f, 1)) }
    }

    private func send(_ task: any WKURLSchemeTask, _ data: Data, mime: String) {
        guard !stopped.contains(ObjectIdentifier(task)), let url = task.request.url else { return }
        let resp = HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: [
            "Content-Type": mime, "Content-Length": "\(data.count)", "Access-Control-Allow-Origin": "*",
            "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Embedder-Policy": "require-corp",
            "Cross-Origin-Resource-Policy": "same-origin",
        ])!
        task.didReceive(resp)
        task.didReceive(data)
        task.didFinish()
    }

    private func fail(_ task: any WKURLSchemeTask) {
        guard !stopped.contains(ObjectIdentifier(task)) else { return }
        task.didFailWithError(URLError(.fileDoesNotExist))
    }

    private static func mime(_ p: String) -> String {
        switch (p as NSString).pathExtension.lowercased() {
        case "js", "mjs": return "text/javascript"
        case "wasm": return "application/wasm"
        case "json": return "application/json"
        case "html": return "text/html"
        default: return "application/octet-stream"
        }
    }

    /// The page: loads Kokoro and turns text into WAV (base64), one line at a time.
    static let page = """
    <!doctype html><meta charset="utf-8"><title>voice</title>
    <script type="module">
    const HF = 'https://huggingface.co/';
    const ROOT = '\(name)://app/';
    const realFetch = window.fetch.bind(window);
    // Model and voice files come through the app (cached on the iPhone), never straight from the web.
    window.fetch = (u, o) => {
      let s = typeof u === 'string' ? u : (u && u.url) || String(u);
      if (s.startsWith(HF)) s = ROOT + 'hf/' + s.slice(HF.length);
      return realFetch(s, o);
    };
    let tts = null, loading = null, queue = Promise.resolve(), adapter;
    window.cdHasGPU = async () => {
      try { adapter ??= navigator.gpu ? await navigator.gpu.requestAdapter() : null; } catch { adapter = null; }
      return !!adapter;
    };
    window.cdLoad = () => {
      loading ||= (async () => {
        const { env } = await import(ROOT + 'ext/vendor/transformers.min.js');
        env.allowLocalModels = false;
        env.useBrowserCache = false;
        if ('useWasmCache' in env) env.useWasmCache = false;
        env.backends.onnx.wasm.wasmPaths = {
          mjs: ROOT + 'ext/vendor/ort/ort-wasm-simd-threaded.asyncify.mjs',
          wasm: ROOT + 'ext/vendor/ort/ort-wasm-simd-threaded.asyncify.wasm',
        };
        if (self.crossOriginIsolated) env.backends.onnx.wasm.numThreads = Math.min(4, navigator.hardwareConcurrency || 2);
        const { KokoroTTS } = await import(ROOT + 'ext/vendor/kokoro/kokoro.js');
        // As kokoro-voice.js: the full model on the GPU, else the 8-bit one on the CPU.
        if (await window.cdHasGPU()) {
          try {
            tts = await KokoroTTS.from_pretrained('\(NaturalVoice.model)', { dtype: 'fp32', device: 'webgpu' });
            await tts.generate('Hi.', { voice: 'af_heart' });
            return 'gpu';
          } catch (e) { window.cdWhy = 'gpu failed: ' + (e && e.message || e); tts = null; }
        } else { window.cdWhy = navigator.gpu ? 'no GPU adapter' : 'no WebGPU'; }
        tts = await KokoroTTS.from_pretrained('\(NaturalVoice.model)', { dtype: 'q8', device: 'wasm' });
        return 'cpu';
      })();
      loading.catch(() => { loading = null; });
      return loading;
    };
    function wav(samples, rate) {
      const n = samples.length, buf = new ArrayBuffer(44 + n * 2), v = new DataView(buf);
      const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
      str(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); str(8, 'WAVE'); str(12, 'fmt ');
      v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
      v.setUint32(24, rate, true); v.setUint32(28, rate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
      str(36, 'data'); v.setUint32(40, n * 2, true);
      for (let i = 0; i < n; i++) { const s = Math.max(-1, Math.min(1, samples[i])); v.setInt16(44 + i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true); }
      const bytes = new Uint8Array(buf);
      let bin = '';
      for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
      return btoa(bin);
    }
    window.cdSpeak = (text, voice, speed) => {
      const run = queue.then(async () => {
        await window.cdLoad();
        const a = await tts.generate(text, { voice, speed });
        return wav(a.audio, a.sampling_rate);
      });
      queue = run.catch(() => {});
      return run;
    };
    </script>
    """
}
