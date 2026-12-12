// A natural, free, on-device voice for lessons: Kokoro (82M parameters) through transformers.js,
// the same runtime the side panel uses for Whisper. The model (~90 MB) downloads from Hugging Face
// the first time and stays in the browser's cache; after that it works offline. English only
// (American and British voices); other languages use the system voice.
//
// The audio plays in the page (Web Audio), so "Save as video" can record it with the tab's sound.

export const KOKORO_VOICES = [
  ['af_heart', 'Heart (US)'], ['af_bella', 'Bella (US)'], ['af_nicole', 'Nicole (US, soft)'], ['am_michael', 'Michael (US)'], ['am_fenrir', 'Fenrir (US)'],
  ['bf_emma', 'Emma (UK)'], ['bm_george', 'George (UK)'], ['bm_fable', 'Fable (UK)'],
];
const MODEL = 'onnx-community/Kokoro-82M-v1.0-ONNX';

let ttsPromise = null;
let shipped = null;
/** Whether this copy has the natural voice: the Chrome Web Store package leaves it out (scripts/package.mjs). */
export const hasKokoro = () => (shipped ||= fetch(chrome.runtime.getURL('vendor/kokoro/kokoro.js'), { method: 'HEAD' }).then((r) => r.ok, () => false));
export const info = { device: '' };
let ctx = null;

/** Mostly English text (Kokoro's phonemizer here is English). */
export const englishish = (s) => { const t = String(s || ''); const letters = t.match(/\p{L}/gu) || []; return letters.length > 0 && letters.filter((c) => /[a-z]/i.test(c)).length / letters.length > 0.9; };

/** Loads the model once. onProgress(text) while it downloads. */
export function loadKokoro(onProgress) {
  ttsPromise ||= (async () => {
    const { env } = await import('../vendor/transformers.min.js');
    env.allowLocalModels = false;
    env.useBrowserCache = true;
    if ('useWasmCache' in env) env.useWasmCache = false;
    env.backends.onnx.wasm.wasmPaths = {
      mjs: chrome.runtime.getURL('vendor/ort/ort-wasm-simd-threaded.asyncify.mjs'),
      wasm: chrome.runtime.getURL('vendor/ort/ort-wasm-simd-threaded.asyncify.wasm'),
    };
    const { KokoroTTS } = await import('../vendor/kokoro/kokoro.js');
    const files = new Map();
    const progress_callback = (p) => {
      if (p.status !== 'progress' || !p.total) return;
      files.set(p.file, [p.loaded, p.total]);
      let l = 0, t = 0;
      for (const [a, b] of files.values()) { l += a; t += b; }
      onProgress?.(`Downloading the natural voice… ${Math.round((l / t) * 100)}% (one time, ${Math.round(t / 1e6)} MB)`);
    };
    // On the GPU (WebGPU) the full model, ~330 MB once, makes speech about twice as fast as it
    // plays. Without one, the 8-bit model on the CPU (~90 MB) is a little slower than real time, so
    // the player makes the whole lesson's narration ahead (prepareAll).
    let webgpu = false;
    try { webgpu = !!(navigator.gpu && (await navigator.gpu.requestAdapter())); } catch { /* none */ }
    if (webgpu) {
      try { const tts = await KokoroTTS.from_pretrained(MODEL, { dtype: 'fp32', device: 'webgpu', progress_callback }); info.device = 'gpu'; return tts; } catch { files.clear(); }
    }
    const tts = await KokoroTTS.from_pretrained(MODEL, { dtype: 'q8', device: 'wasm', progress_callback });
    info.device = 'cpu';
    return tts;
  })();
  ttsPromise.catch(() => { ttsPromise = null; });
  return ttsPromise;
}

const made = new Map(); // `${voice}|${rate}|${text}` → Promise<{ samples, rate }>
/** Audio for a sentence (cached, so the next beat can be made while this one plays). */
export function prepare(text, { voice = 'af_heart', rate = 1 } = {}) {
  const key = `${voice}|${rate}|${text}`;
  if (!made.has(key)) {
    const p = loadKokoro().then((tts) => tts.generate(text, { voice, speed: rate })).then((a) => ({ samples: a.audio, rate: a.sampling_rate }));
    p.catch(() => made.delete(key));
    made.set(key, p);
    if (made.size > 60) made.delete(made.keys().next().value);
  }
  return made.get(key);
}

/** Speaks text; resolves when it has played or is stopped. onWord(fraction 0–1) as it goes, for captions. */
export async function speakKokoro(text, { voice, rate = 1, signal, onProgress } = {}) {
  if (!text) return;
  const { samples, rate: sr } = await prepare(text, { voice, rate });
  if (signal?.aborted) return;
  ctx ||= new AudioContext();
  if (ctx.state === 'suspended') await ctx.resume().catch(() => {});
  const buf = ctx.createBuffer(1, samples.length, sr);
  buf.copyToChannel(samples, 0);
  const src = ctx.createBufferSource();
  src.buffer = buf;
  src.connect(ctx.destination);
  const start = ctx.currentTime;
  await new Promise((done) => {
    let tick = 0;
    const end = () => { clearInterval(tick); done(); };
    src.onended = end;
    signal?.addEventListener('abort', () => { try { src.stop(); } catch { /* not started */ } end(); }, { once: true });
    tick = setInterval(() => onProgress?.(Math.min(1, (ctx.currentTime - start) / buf.duration)), 80);
    src.start();
  });
}

export const kokoroReady = () => !!ttsPromise;

/** Makes every line's audio in order, in the background (the CPU model is slower than playback). */
export async function prepareAll(texts, { voice, rate, signal } = {}) {
  for (const t of texts) {
    if (signal?.aborted) return;
    if (t && englishish(t)) await prepare(t, { voice, rate }).catch(() => {});
  }
}
