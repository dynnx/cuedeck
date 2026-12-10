// Offscreen document: speech-to-text for videos without captions.
// Two inputs: (1) the tab's live audio (chrome.tabCapture) — the user keeps hearing it;
// (2) a direct media file URL, decoded and transcribed without playing.
// Two engines: Whisper in the browser (transformers.js, free, private) or an
// OpenAI-compatible /audio/transcriptions endpoint (Groq's free tier, OpenAI).

const RATE = 16000;
let session = null; // live capture state
let asr = null;
let asrKey = '';

function emit(sessionId, event, data = {}) {
  chrome.runtime.sendMessage({ target: 'panel', type: 'stt-event', sessionId, event, ...data }).catch(() => {});
}

const HALLUCINATIONS = /^(thank you\.?|thanks for watching!?|thank you for watching\.?|you|bye\.?|\[music\]|\(music\)|♪+|subtitles by.*|amara\.org.*|\.+)$/i;

function rms(a) {
  let s = 0;
  for (let i = 0; i < a.length; i += 4) s += a[i] * a[i];
  return Math.sqrt(s / Math.max(1, a.length / 4));
}

// ---------- engines ----------
async function loadLocal(cfg, sessionId) {
  const key = cfg.localModel;
  if (asr && asrKey === key) return asr;
  const { pipeline, env } = await import('../vendor/transformers.min.js');
  env.allowLocalModels = false;
  env.useBrowserCache = true;
  if ('useWasmCache' in env) env.useWasmCache = false;
  env.backends.onnx.wasm.wasmPaths = {
    mjs: chrome.runtime.getURL('vendor/ort/ort-wasm-simd-threaded.asyncify.mjs'),
    wasm: chrome.runtime.getURL('vendor/ort/ort-wasm-simd-threaded.asyncify.wasm'),
  };
  let webgpu = false;
  try { webgpu = !!(navigator.gpu && (await navigator.gpu.requestAdapter())); } catch { /* no gpu */ }
  const files = new Map();
  const progress_callback = (p) => {
    if (p.status === 'progress' && p.total) {
      files.set(p.file, [p.loaded, p.total]);
      let l = 0, t = 0;
      for (const [a, b] of files.values()) { l += a; t += b; }
      emit(sessionId, 'status', { text: `Downloading speech model… ${Math.round((l / t) * 100)}% (one time)` });
    }
  };
  emit(sessionId, 'status', { text: 'Loading speech model…' });
  const opts = webgpu
    ? { device: 'webgpu', dtype: { encoder_model: 'fp32', decoder_model_merged: 'q4' }, progress_callback }
    : { device: 'wasm', dtype: 'q8', progress_callback };
  try {
    asr = await pipeline('automatic-speech-recognition', key, opts);
  } catch (e) {
    if (!webgpu) throw e;
    asr = await pipeline('automatic-speech-recognition', key, { device: 'wasm', dtype: 'q8', progress_callback });
  }
  asrKey = key;
  emit(sessionId, 'status', { text: webgpu ? 'Speech model ready (GPU).' : 'Speech model ready.' });
  return asr;
}

async function transcribeLocal(audio, cfg, sessionId) {
  const model = await loadLocal(cfg, sessionId);
  const englishOnly = /\.en$/.test(cfg.localModel);
  const out = await model(audio, {
    return_timestamps: true,
    chunk_length_s: 30,
    stride_length_s: 5,
    // English-only models reject task/language options.
    ...(englishOnly ? {} : { task: 'transcribe', ...(cfg.language && cfg.language !== 'auto' ? { language: cfg.language } : {}) }),
  });
  const chunks = out.chunks || [{ timestamp: [0, audio.length / RATE], text: out.text }];
  return chunks.map((c) => ({ start: c.timestamp?.[0] ?? 0, end: c.timestamp?.[1] ?? (c.timestamp?.[0] ?? 0) + 2, text: (c.text || '').trim() }));
}

function wav(audio) {
  const buf = new ArrayBuffer(44 + audio.length * 2);
  const v = new DataView(buf);
  const w = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  w(0, 'RIFF'); v.setUint32(4, 36 + audio.length * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, RATE, true); v.setUint32(28, RATE * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  w(36, 'data'); v.setUint32(40, audio.length * 2, true);
  for (let i = 0; i < audio.length; i++) v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, audio[i])) * 0x7fff, true);
  return new Blob([buf], { type: 'audio/wav' });
}

async function transcribeCloud(audio, cfg) {
  const fd = new FormData();
  fd.append('file', wav(audio), 'audio.wav');
  fd.append('model', cfg.openaiModel || 'whisper-large-v3-turbo');
  fd.append('response_format', 'verbose_json');
  if (cfg.language && cfg.language !== 'auto') fd.append('language', cfg.language);
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(`${cfg.openaiBaseUrl.replace(/\/+$/, '')}/audio/transcriptions`, {
      method: 'POST',
      headers: cfg.openaiKey ? { authorization: `Bearer ${cfg.openaiKey.trim()}` } : {},
      body: fd,
    });
    if (res.status === 429 && attempt < 5) { await new Promise((r) => setTimeout(r, 4000 * (attempt + 1))); continue; }
    if (!res.ok) throw new Error(`Transcription service: ${res.status} ${(await res.text()).slice(0, 200)}`);
    const j = await res.json();
    if (Array.isArray(j.segments)) return j.segments.map((s) => ({ start: s.start, end: s.end, text: (s.text || '').trim() }));
    return [{ start: 0, end: audio.length / RATE, text: (j.text || '').trim() }];
  }
}

async function transcribe(audio, cfg, sessionId) {
  const segs = cfg.engine === 'openai' ? await transcribeCloud(audio, cfg) : await transcribeLocal(audio, cfg, sessionId);
  return segs.filter((s) => s.text && !HALLUCINATIONS.test(s.text));
}

// ---------- live tab capture ----------
async function startLive({ streamId, cfg, sessionId }) {
  await stopLive();
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { mandatory: { chromeMediaSource: 'tab', chromeMediaSourceId: streamId } },
    video: false,
  });
  // Keep the tab audible: capturing a tab mutes it unless we play it back.
  const playCtx = new AudioContext();
  playCtx.createMediaStreamSource(stream).connect(playCtx.destination);
  const capCtx = new AudioContext({ sampleRate: RATE });
  await capCtx.audioWorklet.addModule(chrome.runtime.getURL('offscreen/pcm-worklet.js'));
  const node = new AudioWorkletNode(capCtx, 'pcm-collector');
  capCtx.createMediaStreamSource(stream).connect(node);
  const s = (session = { stream, playCtx, capCtx, node, sessionId, cfg, pending: [], pendingLen: 0, startWall: 0, samplesSeen: 0, queue: Promise.resolve(), stopped: false });
  node.port.onmessage = (e) => {
    if (s.stopped) return;
    const frame = e.data;
    if (!s.startWall) s.startWall = Date.now() - (frame.length / RATE) * 1000;
    s.pending.push(frame);
    s.pendingLen += frame.length;
    if (s.pendingLen >= RATE * 22) flushLive(s, false);
  };
  emit(sessionId, 'status', { text: 'Listening… play the video.' });
}

function flushLive(s, final) {
  if (!s.pendingLen) return s.queue;
  const all = new Float32Array(s.pendingLen);
  let o = 0;
  for (const b of s.pending) { all.set(b, o); o += b.length; }
  // Cut at the quietest 100 ms between 18 s and 22 s so words aren't split.
  let cut = all.length;
  if (!final && all.length > RATE * 18) {
    let best = Infinity;
    const win = RATE / 10;
    for (let i = RATE * 18; i + win <= Math.min(all.length, RATE * 22); i += win / 2) {
      const e = rms(all.subarray(i, i + win));
      if (e < best) { best = e; cut = i + win / 2; }
    }
  }
  const chunk = all.slice(0, cut);
  const rest = all.slice(cut);
  const wallStart = s.startWall + (s.samplesSeen / RATE) * 1000;
  s.samplesSeen += chunk.length;
  s.pending = rest.length ? [rest] : [];
  s.pendingLen = rest.length;
  if (rms(chunk) < 0.004) return s.queue; // silence (video paused) — skip, Whisper would invent text
  s.queue = s.queue.then(async () => {
    try {
      const segs = await transcribe(chunk, s.cfg, s.sessionId);
      emit(s.sessionId, 'segments', { mode: 'live', wallStart, segs });
    } catch (e) {
      emit(s.sessionId, 'error', { message: e.message || String(e) });
    }
  });
  return s.queue;
}

async function stopLive() {
  const s = session;
  if (!s) return;
  session = null;
  s.stopped = true;
  try { await flushLive(s, true); } catch { /* ignore */ }
  s.stream.getTracks().forEach((t) => t.stop());
  await s.playCtx.close().catch(() => {});
  await s.capCtx.close().catch(() => {});
  emit(s.sessionId, 'done', {});
}

// ---------- whole file ----------
async function transcribeFile({ url, cfg, sessionId }) {
  emit(sessionId, 'status', { text: 'Downloading the video file…' });
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Couldn't download the video (${res.status}).`);
  const size = +res.headers.get('content-length') || 0;
  if (size > 600e6) throw new Error('This file is too large to decode in the browser. Use "Listen while it plays" instead.');
  const buf = await res.arrayBuffer();
  emit(sessionId, 'status', { text: 'Decoding audio…' });
  const ctx = new AudioContext();
  const decoded = await ctx.decodeAudioData(buf);
  await ctx.close();
  const off = new OfflineAudioContext(1, Math.ceil(decoded.duration * RATE), RATE);
  const src = off.createBufferSource();
  src.buffer = decoded;
  src.connect(off.destination);
  src.start();
  const audio = (await off.startRendering()).getChannelData(0);
  const piece = RATE * 300; // 5-minute pieces so text arrives progressively
  for (let i = 0; i < audio.length; i += piece) {
    if (cancelled.has(sessionId)) { cancelled.delete(sessionId); emit(sessionId, 'done', { cancelled: true }); return; }
    const offset = i / RATE;
    emit(sessionId, 'status', { text: `Transcribing ${fmt(offset)} / ${fmt(audio.length / RATE)}…`, progress: i / audio.length });
    const segs = await transcribe(audio.subarray(i, Math.min(audio.length, i + piece)), cfg, sessionId);
    emit(sessionId, 'segments', { mode: 'file', segs: segs.map((s) => ({ ...s, start: s.start + offset, end: s.end + offset })) });
  }
  emit(sessionId, 'done', {});
}

const cancelled = new Set();
const fmt = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.target !== 'offscreen') return false;
  // Only the side panel drives transcription; a content script (sender.tab) runs inside a web page.
  if (sender?.id !== chrome.runtime.id || sender.tab) return false;
  (async () => {
    if (msg.type === 'stt-start') { await startLive(msg); return { ok: true }; }
    if (msg.type === 'stt-stop') { await stopLive(); return { ok: true }; }
    if (msg.type === 'stt-file') {
      transcribeFile(msg).catch((e) => emit(msg.sessionId, 'error', { message: e.message || String(e), fatal: true }));
      return { ok: true };
    }
    if (msg.type === 'stt-cancel-file') { cancelled.add(msg.sessionId); return { ok: true }; }
    if (msg.type === 'ping') return { ok: true, live: !!session };
    return { error: 'unknown' };
  })().then(sendResponse, (e) => sendResponse({ error: e.message || String(e) }));
  return true;
});
