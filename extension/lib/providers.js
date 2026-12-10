// AI providers. Each returns raw model text (or an already-parsed object) for a
// system + user prompt. The generator handles chunking, parsing and dedupe.
import { sleep, abortError } from './util.js';
import { CARDS_SCHEMA } from './prompts.js';

export class ProviderError extends Error {
  constructor(message, { hint = '', status = 0, retryable = false, tooLong = false } = {}) {
    super(message);
    this.hint = hint;
    this.status = status;
    this.retryable = retryable;
    this.tooLong = tooLong;
  }
}

export const OPENAI_PRESETS = {
  openai: { label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', keyUrl: 'https://platform.openai.com/api-keys' },
  groq: { label: 'Groq (free tier)', baseUrl: 'https://api.groq.com/openai/v1', keyUrl: 'https://console.groq.com/keys' },
  openrouter: { label: 'OpenRouter (has free models)', baseUrl: 'https://openrouter.ai/api/v1', keyUrl: 'https://openrouter.ai/keys' },
  deepseek: { label: 'DeepSeek', baseUrl: 'https://api.deepseek.com/v1', keyUrl: 'https://platform.deepseek.com/api_keys' },
  mistral: { label: 'Mistral', baseUrl: 'https://api.mistral.ai/v1', keyUrl: 'https://console.mistral.ai/api-keys' },
  ollama: { label: 'Ollama (local)', baseUrl: 'http://localhost:11434/v1', local: true },
  lmstudio: { label: 'LM Studio (local)', baseUrl: 'http://localhost:1234/v1', local: true },
  custom: { label: 'Other (OpenAI-compatible)', baseUrl: '' },
};

export const PROVIDERS = {
  builtin: { label: 'Chrome built-in AI', sub: 'Free, on your computer, no key. Needs a recent Chrome and a capable machine.' },
  gemini: { label: 'Google Gemini', sub: 'Free API key from Google AI Studio. Best quality for free; handles long videos fast.' },
  openai: { label: 'OpenAI-compatible', sub: 'OpenAI, Groq, OpenRouter, DeepSeek, Mistral, or a local Ollama / LM Studio.' },
  anthropic: { label: 'Anthropic Claude', sub: 'Your Anthropic API key.' },
  offline: { label: 'No AI (basic)', sub: 'Rule-based cloze and definition cards. Always works, lower quality.' },
};

// Per-provider defaults for chunk size (transcript tokens per request) and parallelism.
export function providerLimits(settings) {
  const p = settings.provider;
  if (p === 'builtin') return { chunkTokens: 1400, concurrency: 1, maxCardsPerCall: 10 };
  if (p === 'openai') {
    const preset = OPENAI_PRESETS[settings.providers.openai.preset];
    const local = preset?.local || /localhost|127\.0\.0\.1/.test(settings.providers.openai.baseUrl || '');
    return local ? { chunkTokens: 1800, concurrency: 1, maxCardsPerCall: 20 } : { chunkTokens: 5000, concurrency: 3, maxCardsPerCall: 40 };
  }
  if (p === 'offline') return { chunkTokens: 100000, concurrency: 1, maxCardsPerCall: 1e9 };
  return { chunkTokens: 6000, concurrency: 3, maxCardsPerCall: 45 };
}

export function makeProvider(settings, { onStatus } = {}) {
  switch (settings.provider) {
    case 'builtin': return new BuiltinProvider(settings, onStatus);
    case 'gemini': return new GeminiProvider(settings.providers.gemini, onStatus);
    case 'openai': return new OpenAIProvider(settings.providers.openai, onStatus);
    case 'anthropic': return new AnthropicProvider(settings.providers.anthropic, onStatus);
    default: return null;
  }
}

// ---------- shared fetch with retry/backoff ----------
async function request(url, init, { signal, onStatus, label, tries = 6 } = {}) {
  let attempt = 0;
  for (;;) {
    if (signal?.aborted) throw abortError();
    let res;
    try {
      res = await fetch(url, { ...init, signal });
    } catch (e) {
      if (e.name === 'AbortError') throw e;
      if (attempt++ < 2) { await sleep(1500, signal); continue; }
      const local = /localhost|127\.0\.0\.1/.test(url);
      throw new ProviderError(`Can't reach ${label}.`, {
        hint: local ? 'Is the local server running? Start it and try again.' : 'Check your internet connection.',
        retryable: true,
      });
    }
    if (res.ok) return res;
    const body = await res.text().catch(() => '');
    let msg = body;
    try { const j = JSON.parse(body); msg = j.error?.message || j.error?.error || j.message || (typeof j.error === 'string' ? j.error : body); } catch { /* text body */ }
    msg = String(msg || res.statusText).slice(0, 400);
    if ((res.status === 429 || res.status >= 500) && attempt < tries) {
      const wait = retryDelayMs(res, body, attempt);
      onStatus?.(res.status === 429 ? `Rate limited by ${label}, waiting ${Math.round(wait / 1000)}s…` : `${label} is busy, retrying in ${Math.round(wait / 1000)}s…`);
      attempt++;
      await sleep(wait, signal);
      continue;
    }
    throw httpError(res.status, msg, label, url);
  }
}

function retryDelayMs(res, body, attempt) {
  const ra = res.headers.get('retry-after');
  if (ra && isFinite(+ra)) return Math.min(+ra * 1000 + 250, 120000);
  const m = /"retryDelay"\s*:\s*"(\d+(?:\.\d+)?)s"/.exec(body);
  if (m) return Math.min(+m[1] * 1000 + 500, 120000);
  return Math.min(2000 * 2 ** attempt, 60000) + Math.random() * 500;
}

function httpError(status, msg, label, url) {
  const local = /localhost|127\.0\.0\.1/.test(url);
  let hint = '';
  if (status === 401 || (status === 400 && /api key|API_KEY|invalid.*key/i.test(msg))) hint = 'The API key looks wrong. Paste it again in Settings.';
  else if (status === 403 && /11434/.test(url)) hint = 'Ollama refused the request. Quit Ollama and start it with OLLAMA_ORIGINS="chrome-extension://*", then try again.';
  else if (status === 403 && local) hint = 'The local server refused the request. Enable CORS / allow browser requests in its settings.';
  else if (status === 403) hint = 'Access denied. Check that the key has access to this model.';
  else if (status === 404) hint = 'Model not found. Pick another model in Settings (use "Load models").';
  else if (status === 429) hint = 'You hit the provider\'s rate limit. Wait a minute, or switch provider/model in Settings.';
  const tooLong = /context|too long|maximum.*tokens|token limit|exceed/i.test(msg) && status === 400;
  return new ProviderError(`${label}: ${msg}`, { status, hint, tooLong });
}

// ---------- images ----------
// generate({ images }) takes data URLs ("data:image/jpeg;base64,…"): pages to read, for example.
export function splitDataUrl(url) {
  const m = /^data:([\w.+/-]+);base64,(.*)$/s.exec(String(url || ''));
  return m ? { mime: m[1], data: m[2] } : null;
}

/** Whether a provider can be shown pictures (every one but the rule-based "No AI"). */
export const canSeeImages = (settings) => (settings?.provider || 'offline') !== 'offline';

// ---------- Chrome built-in (Gemini Nano via the Prompt API) ----------
const NANO_LANGS = ['en', 'es', 'ja', 'de', 'fr'];

export class BuiltinProvider {
  constructor(settings, onStatus) {
    this.onStatus = onStatus;
    this.outLang = langCode(settings.gen?.language) || 'en';
  }
  static api() {
    return globalThis.LanguageModel || globalThis.ai?.languageModel || null;
  }
  static async availability(lang = 'en') {
    const LM = BuiltinProvider.api();
    if (!LM) return 'unsupported';
    try {
      const l = NANO_LANGS.includes(lang) ? lang : 'en';
      return await LM.availability({
        expectedInputs: [{ type: 'text', languages: ['en', l] }],
        expectedOutputs: [{ type: 'text', languages: [l] }],
      });
    } catch {
      try { return await LM.availability(); } catch { return 'unavailable'; }
    }
  }
  // The options Chrome is asked for: the same in availability() and create(), so the answer
  // ("available" or "downloadable") is about the model create() will load. `image`: the session
  // also reads pictures (scanned PDF pages).
  modelOptions({ image = false } = {}) {
    const l = NANO_LANGS.includes(this.outLang) ? this.outLang : 'en';
    return {
      expectedInputs: [{ type: 'text', languages: ['en', l] }, ...(image ? [{ type: 'image' }] : [])],
      expectedOutputs: [{ type: 'text', languages: [l] }],
    };
  }
  /**
   * A new on-device session. Chrome fires "downloadprogress" (0 → 100%) even while it only
   * loads a model that is already on the computer, so the download message is shown only
   * when availability() says the model isn't there yet, or (when it can't say) when the
   * progress is really partway. `image`: a session that reads pictures (no fallback without them).
   */
  async session(system, signal, { image = false } = {}) {
    const LM = BuiltinProvider.api();
    if (!LM) throw new ProviderError('Chrome built-in AI is not available in this browser.', {
      hint: 'Update Chrome (138+) on a supported computer, or choose Gemini (free key) in Settings.',
    });
    const model = this.modelOptions({ image });
    let state = '';
    try { state = await LM.availability(model); } catch { state = ''; }
    const downloading = state === 'downloadable' || state === 'downloading';
    this.onStatus?.(downloading ? "Downloading Chrome's on-device model… (one time)" : "Starting Chrome's on-device AI…");
    const monitor = state === 'available' ? undefined : (m) => m.addEventListener('downloadprogress', (e) => {
      const loaded = e.loaded ?? 0;
      if (!downloading && !(loaded > 0 && loaded < 1)) return; // just loading what's already here
      const pct = Math.round(loaded * 100);
      this.onStatus?.(pct >= 100 ? 'Download finished. Starting the model…' : `Downloading Chrome's on-device model… ${pct}% (one time)`);
    });
    // The run's signal stops a slow start, but isn't handed to Chrome: a session made with it
    // would be destroyed when that run ends, and this one is kept for the next run.
    const stop = new AbortController();
    const onAbort = () => stop.abort();
    if (signal?.aborted) throw abortError();
    signal?.addEventListener?.('abort', onAbort, { once: true });
    const opts = { initialPrompts: [{ role: 'system', content: system }], ...model, ...(monitor ? { monitor } : {}), signal: stop.signal };
    try {
      return await LM.create(opts);
    } catch (e) {
      if (e.name === 'AbortError' || signal?.aborted) throw signal?.aborted ? abortError() : e;
      if (image) throw new ProviderError('Chrome built-in AI can\'t read pictures in this Chrome.', {
        hint: 'Choose Gemini (free key), Claude or an OpenAI model in Settings to read scanned pages.',
      });
      // Older Chrome builds reject expectedInputs/Outputs; retry minimal.
      try { return await LM.create({ initialPrompts: opts.initialPrompts, ...(monitor ? { monitor } : {}), signal: stop.signal }); } catch (e2) {
        if (signal?.aborted) throw abortError();
        throw new ProviderError(`Chrome built-in AI couldn't start: ${e2.message}`, {
          hint: 'It needs ~22 GB free disk and a GPU with 4 GB+ VRAM (or 16 GB RAM). Choose Gemini in Settings otherwise.',
        });
      }
    } finally {
      signal?.removeEventListener?.('abort', onAbort);
      this.onStatus?.('');
    }
  }
  /**
   * Gets the model onto the computer (Settings' "Download model now"), with the same progress
   * messages as a run. The session that takes is closed at once, so the model isn't left loaded.
   */
  async download(signal) {
    const s = await this.session('You are helpful.', signal);
    try { s.destroy?.(); } catch { /* already gone */ }
  }
  /**
   * The base session for these instructions: kept warm between runs (loading the model takes
   * Chrome several seconds), and cloned for each section. Destroyed after a few idle minutes.
   */
  async base(system, signal) {
    const LM = BuiltinProvider.api();
    const key = `${this.outLang}\u0000${system}`;
    clearTimeout(warm.timer);
    if (warm.session && warm.api === LM && warm.key === key) return warm.session;
    if (warm.pending?.key === key) {
      // A warm-up for these same instructions is on its way: wait for it rather than start another
      // (but stop waiting when the run is cancelled; the warm-up carries on).
      const s = await orAbort(warm.pending.promise.catch(() => null), signal);
      if (s && warm.session === s) return s;
    }
    // The new session is made before the old one goes, so Chrome keeps the model in memory.
    const session = await this.session(system, signal);
    keepWarm(LM, key, session);
    return session;
  }
  /**
   * Loads the model with these instructions in the background (no status line, no download:
   * only when the model is already on the computer), so Make cards starts at once. Resolves
   * to 'ready', 'skipped' (not on the computer, or no Prompt API) or 'failed'.
   */
  async warmUp(system) {
    const LM = BuiltinProvider.api();
    if (!LM) return 'skipped';
    const key = `${this.outLang}\u0000${system}`;
    if (warm.session && warm.api === LM && warm.key === key) { this.idle(); return 'ready'; }
    if (warm.pending?.key === key) return warm.pending.promise.then((s) => (s ? 'ready' : 'skipped'), () => 'failed');
    const quiet = Object.create(this);
    quiet.onStatus = null;
    // Marked as on its way before the first await, so a second call joins this one.
    const promise = (async () => {
      let state = '';
      try { state = await LM.availability(this.modelOptions()); } catch { state = ''; }
      if (state !== 'available') {
        if (warm.pending?.promise === promise) warm.pending = null;
        return null; // not on the computer: a download waits for the person's click
      }
      const session = await quiet.session(system);
      if (warm.pending?.promise !== promise) { session.destroy?.(); throw new Error('replaced'); }
      keepWarm(LM, key, session);
      return session;
    })();
    warm.pending = { key, promise };
    promise.catch(() => { if (warm.pending?.promise === promise) warm.pending = null; });
    try { return (await promise) ? (this.idle(), 'ready') : 'skipped'; } catch { return 'failed'; }
  }
  /** Frees the kept session after a few idle minutes. */
  idle() {
    clearTimeout(warm.timer);
    warm.timer = setTimeout(dropWarm, WARM_IDLE_MS);
    warm.timer.unref?.();
  }
  async generate({ system, user, schema, signal, images }) {
    if (images?.length) return this.generateWithImages({ system, user, schema, signal, images });
    this._used = true;
    let base = await this.base(system, signal);
    let s;
    try {
      s = base.clone ? await base.clone({ signal }) : await this.session(system, signal);
    } catch (e) {
      if (e.name === 'AbortError' || signal?.aborted) throw e;
      // The kept session was destroyed (Chrome frees idle models under memory pressure): start again once.
      dropWarm();
      base = await this.base(system, signal);
      s = base.clone ? await base.clone({ signal }) : await this.session(system, signal);
    }
    try {
      const window = s.contextWindow ?? s.inputQuota;
      const used = s.contextUsage ?? s.inputUsage ?? 0;
      const measure = s.measureContextUsage || s.measureInputUsage;
      if (window && measure) {
        const need = await measure.call(s, user);
        if (used + need > window * 0.8) throw new ProviderError('Section too long for the on-device model.', { tooLong: true });
      }
      const opts = { signal };
      if (schema) { opts.responseConstraint = schema; opts.omitResponseConstraintInput = true; }
      try {
        return await s.prompt(user, opts);
      } catch (e) {
        if (e.name === 'AbortError') throw e;
        if (/quota|too large|context|overflow/i.test(e.message || e.name)) throw new ProviderError('Section too long for the on-device model.', { tooLong: true });
        if (schema) return await s.prompt(user, { signal }); // older builds: no responseConstraint
        throw e;
      }
    } finally {
      s.destroy?.();
      // Freed after a few idle minutes even when the caller never calls dispose() (the next call clears it).
      this.idle();
    }
  }
  // Gemini Nano reads pictures in recent Chrome (expectedInputs: image). A session of its own,
  // in the card language, with the same download progress as text; closed after the page.
  async generateWithImages({ system, user, schema, signal, images }) {
    const s = await this.session(system, signal, { image: true });
    try {
      const content = [{ type: 'text', value: user }];
      for (const url of images) content.push({ type: 'image', value: await (await fetch(url)).blob() });
      const opts = { signal };
      if (schema) { opts.responseConstraint = schema; opts.omitResponseConstraintInput = true; }
      return await s.prompt([{ role: 'user', content }], opts);
    } finally {
      s.destroy?.();
    }
  }
  // The end of a run: the warm session stays for the next run, and is freed if none comes.
  dispose() {
    if (!this._used || !warm.session) return;
    this.idle();
  }
}

// One on-device session shared by every run in this page (side panel, study page).
const WARM_IDLE_MS = 5 * 60 * 1000;
const warm = { api: null, key: '', session: null, timer: null, pending: null };
// `promise`, or an AbortError as soon as `signal` is aborted (the promise itself carries on).
function orAbort(promise, signal) {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(abortError());
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(abortError());
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

// Keeps `session` as the warm one and destroys the one it replaces. The one replaced is read
// here, after the new session has loaded: another run or warm-up may have kept its own
// meanwhile, and reading it before would leave that one loaded for good.
function keepWarm(api, key, session) {
  const old = warm.session;
  if (old && old !== session) { try { old.destroy?.(); } catch { /* gone */ } }
  Object.assign(warm, { api, key, session, pending: null });
}
function dropWarm() {
  clearTimeout(warm.timer);
  try { warm.session?.destroy?.(); } catch { /* already gone */ }
  Object.assign(warm, { api: null, key: '', session: null, timer: null, pending: null });
}
/** Frees the kept on-device session now (tests; switching provider). */
export function releaseBuiltin() { dropWarm(); }

function langCode(name) {
  if (!name || name === 'auto') return null;
  const map = { english: 'en', spanish: 'es', japanese: 'ja', german: 'de', french: 'fr' };
  return map[String(name).toLowerCase()] || null;
}

// ---------- Google Gemini ----------
const GEMINI = 'https://generativelanguage.googleapis.com/v1beta';
export const GEMINI_DEFAULT_MODEL = 'gemini-flash-latest';

function toGeminiSchema(s) {
  if (Array.isArray(s)) return s.map(toGeminiSchema);
  if (!s || typeof s !== 'object') return s;
  const out = {};
  for (const [k, v] of Object.entries(s)) {
    if (k === 'additionalProperties') continue;
    if (k === 'type') out.type = String(v).toUpperCase();
    else if (k === 'properties') out.properties = Object.fromEntries(Object.entries(v).map(([pk, pv]) => [pk, toGeminiSchema(pv)]));
    else out[k] = toGeminiSchema(v);
  }
  // Gemini otherwise emits keys alphabetically; the schema's own order (type, front, back,
  // hint, …) reads better and lets the model write the question before the hint.
  if (s.properties && typeof s.properties === 'object') out.propertyOrdering = Object.keys(s.properties);
  return out;
}

export class GeminiProvider {
  constructor(cfg, onStatus) {
    this.cfg = cfg || {};
    this.onStatus = onStatus;
    this.model = (this.cfg.model || GEMINI_DEFAULT_MODEL).replace(/^models\//, '');
    this.maxOut = 32768;
  }
  headers() {
    if (!this.cfg.apiKey) throw new ProviderError('No Gemini API key yet.', { hint: 'Get a free key at aistudio.google.com/apikey and paste it in Settings.' });
    return { 'content-type': 'application/json', 'x-goog-api-key': this.cfg.apiKey.trim() };
  }
  async generate({ system, user, schema, signal, parts, images }) {
    if (images?.length && !parts) {
      parts = [...images.map(splitDataUrl).filter(Boolean).map((i) => ({ inlineData: { mimeType: i.mime, data: i.data } })), { text: user }];
    }
    const body = {
      systemInstruction: system ? { parts: [{ text: system }] } : undefined,
      contents: [{ role: 'user', parts: parts || [{ text: user }] }],
      generationConfig: {
        temperature: 0.4,
        maxOutputTokens: this.maxOut,
        ...(schema ? { responseMimeType: 'application/json', responseSchema: toGeminiSchema(schema) } : {}),
      },
    };
    let res;
    try {
      res = await request(`${GEMINI}/models/${encodeURIComponent(this.model)}:generateContent`, {
        method: 'POST', headers: this.headers(), body: JSON.stringify(body),
      }, { signal, onStatus: this.onStatus, label: 'Gemini' });
    } catch (e) {
      if (e.status === 400 && /maxOutputTokens|max_output_tokens|output token/i.test(e.message) && this.maxOut > 8192) {
        this.maxOut = 8192;
        return this.generate({ system, user, schema, signal, parts });
      }
      if (e.status === 404 && this.model === GEMINI_DEFAULT_MODEL) {
        const models = await this.listModels().catch(() => []);
        const pick = models.find((m) => /flash/.test(m) && !/lite|image|tts|audio|live/.test(m)) || models[0];
        if (pick) { this.model = pick; return this.generate({ system, user, schema, signal, parts }); }
      }
      throw e;
    }
    const json = await res.json();
    const cand = json.candidates?.[0];
    if (!cand) {
      const why = json.promptFeedback?.blockReason;
      throw new ProviderError(`Gemini returned nothing${why ? ` (blocked: ${why})` : ''}.`);
    }
    const text = (cand.content?.parts || []).filter((p) => !p.thought).map((p) => p.text || '').join('');
    if (!text && cand.finishReason && cand.finishReason !== 'STOP') {
      throw new ProviderError(`Gemini stopped early (${cand.finishReason}).`, { tooLong: cand.finishReason === 'MAX_TOKENS' });
    }
    return text;
  }
  async listModels() {
    const res = await request(`${GEMINI}/models?pageSize=200`, { headers: this.headers() }, { label: 'Gemini', tries: 1 });
    const json = await res.json();
    return (json.models || [])
      .filter((m) => (m.supportedGenerationMethods || []).includes('generateContent'))
      .map((m) => m.name.replace(/^models\//, ''))
      .filter((n) => /gemini|gemma/.test(n) && !/embedding|aqa|imagen|veo|tts|image-generation|native-audio/.test(n));
  }
  // Transcribe (part of) a public YouTube video by letting Gemini watch it.
  async transcribeYouTube(url, { start, end, signal }) {
    const part = { fileData: { fileUri: url, mimeType: 'video/*' } };
    if (start != null || end != null) {
      part.videoMetadata = {};
      if (start != null) part.videoMetadata.startOffset = `${Math.floor(start)}s`;
      if (end != null) part.videoMetadata.endOffset = `${Math.ceil(end)}s`;
    }
    const prompt = `Transcribe all speech in this video${start != null ? ` between ${Math.floor(start)}s and ${Math.ceil(end)}s` : ''} verbatim, in the original language.
Start each line with the timestamp measured from the START OF THE WHOLE VIDEO in [m:ss] or [h:mm:ss] format, one line per sentence or two.
Output only the transcript lines, nothing else. If there is no speech, output nothing.`;
    return this.generate({ system: '', parts: [part, { text: prompt }], signal });
  }
}

// ---------- OpenAI-compatible ----------
export class OpenAIProvider {
  constructor(cfg, onStatus) {
    this.cfg = cfg || {};
    this.onStatus = onStatus;
    const preset = OPENAI_PRESETS[this.cfg.preset];
    this.base = (this.cfg.baseUrl || preset?.baseUrl || '').replace(/\/+$/, '');
    this.label = preset?.label?.replace(/ \(.*\)$/, '') || 'API';
    this.formats = ['json_schema', 'json_object', 'none'];
    this.useTemp = true;
  }
  headers() {
    const h = { 'content-type': 'application/json' };
    // Local servers (Ollama, LM Studio) have no key field: a key left from another service is
    // never sent to whatever listens on that port.
    if (this.cfg.apiKey && !OPENAI_PRESETS[this.cfg.preset]?.local) h.authorization = `Bearer ${this.cfg.apiKey.trim()}`;
    if (/openrouter\.ai/.test(this.base)) { h['X-Title'] = 'CueDeck'; }
    return h;
  }
  async generate({ system, user, schema, signal, images }) {
    if (!this.base) throw new ProviderError('No API address set.', { hint: 'Choose a provider preset or enter its base URL in Settings.' });
    if (!this.cfg.model) throw new ProviderError('No model chosen.', { hint: 'Open Settings, press "Load models" and pick one.' });
    for (;;) {
      const fmt = schema ? this.formats[0] : 'none';
      const body = {
        model: this.cfg.model,
        messages: [...(system ? [{ role: 'system', content: system }] : []), {
          role: 'user',
          content: images?.length ? [{ type: 'text', text: user }, ...images.map((url) => ({ type: 'image_url', image_url: { url } }))] : user,
        }],
      };
      if (this.useTemp) body.temperature = 0.4;
      if (fmt === 'json_schema') body.response_format = { type: 'json_schema', json_schema: { name: 'cards', strict: true, schema } };
      if (fmt === 'json_object') body.response_format = { type: 'json_object' };
      try {
        const res = await request(`${this.base}/chat/completions`, { method: 'POST', headers: this.headers(), body: JSON.stringify(body) },
          { signal, onStatus: this.onStatus, label: this.label });
        const json = await res.json();
        const choice = json.choices?.[0];
        const text = choice?.message?.content ?? choice?.text ?? '';
        if (!text && choice?.finish_reason === 'length') throw new ProviderError('The model ran out of room.', { tooLong: true });
        return text;
      } catch (e) {
        if (e.status === 400 || e.status === 422) {
          if (/temperature/i.test(e.message) && this.useTemp) { this.useTemp = false; continue; }
          if (fmt !== 'none' && /response_format|json_schema|json_object|schema|structured|grammar/i.test(e.message)) { this.formats.shift(); continue; }
        }
        throw e;
      }
    }
  }
  async listModels() {
    const res = await request(`${this.base}/models`, { headers: this.headers() }, { label: this.label, tries: 1 });
    const json = await res.json();
    const list = (json.data || json.models || []).map((m) => m.id || m.name).filter(Boolean);
    return list.filter((id) => !/embed|whisper|tts|dall-e|moderation|audio|realtime|transcribe|image/i.test(id)).sort();
  }
}

// ---------- Anthropic ----------
export class AnthropicProvider {
  constructor(cfg, onStatus) {
    this.cfg = cfg || {};
    this.onStatus = onStatus;
  }
  headers() {
    if (!this.cfg.apiKey) throw new ProviderError('No Anthropic API key yet.', { hint: 'Paste your key from console.anthropic.com in Settings.' });
    return {
      'content-type': 'application/json',
      'x-api-key': this.cfg.apiKey.trim(),
      'anthropic-version': '2023-06-01',
      'anthropic-dangerous-direct-browser-access': 'true',
    };
  }
  async generate({ system, user, schema, signal, images }) {
    const pics = (images || []).map(splitDataUrl).filter(Boolean)
      .map((i) => ({ type: 'image', source: { type: 'base64', media_type: i.mime, data: i.data } }));
    const body = {
      model: this.cfg.model || 'claude-haiku-5-5',
      max_tokens: 16000,
      system,
      messages: [{ role: 'user', content: pics.length ? [...pics, { type: 'text', text: user }] : user }],
    };
    if (schema) {
      body.tools = [{ name: 'save_cards', description: 'Save the flashcards.', input_schema: schema }];
      body.tool_choice = { type: 'tool', name: 'save_cards' };
    }
    const res = await request('https://api.anthropic.com/v1/messages', { method: 'POST', headers: this.headers(), body: JSON.stringify(body) },
      { signal, onStatus: this.onStatus, label: 'Claude' });
    const json = await res.json();
    const tool = (json.content || []).find((c) => c.type === 'tool_use');
    if (tool) return tool.input;
    return (json.content || []).filter((c) => c.type === 'text').map((c) => c.text).join('');
  }
  async listModels() {
    const res = await request('https://api.anthropic.com/v1/models?limit=100', { headers: this.headers() }, { label: 'Claude', tries: 1 });
    const json = await res.json();
    return (json.data || []).map((m) => m.id);
  }
}

// ---------- tolerant JSON parsing ----------
// Accepts: an object, a JSON string, JSON in ``` fences, a bare array, or a truncated
// response (salvages every complete card object). LaTeX the model wrote with single
// backslashes is read as it meant it (see repairJson and fixTex).
export function parseCardsJson(out) {
  if (out && typeof out === 'object') return (Array.isArray(out) ? out : out.cards || []).map(fixTex);
  let text = String(out ?? '').trim();
  text = text.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
  try {
    const j = JSON.parse(repairJson(text));
    return (Array.isArray(j) ? j : j.cards || Object.values(j).find(Array.isArray) || []).map(fixTex);
  } catch { /* salvage below */ }
  text = repairJson(text);
  const start = text.search(/[[{]/);
  if (start < 0) return [];
  const cards = [];
  // Walk the text and pull out each balanced {...} that looks like a card.
  let depth = 0, inStr = false, esc = false, objStart = -1;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (inStr) {
      if (esc) esc = false;
      else if (c === '\\') esc = true;
      else if (c === '"') inStr = false;
      continue;
    }
    if (c === '"') inStr = true;
    else if (c === '{') {
      depth++;
      // A card object starts with one of the card keys (the outer {"cards": …} doesn't).
      if (/^\{\s*"(type|front|back|hint|extra|t|tags|figure|question)"\s*:/.test(text.slice(i, i + 40))) objStart = i;
    } else if (c === '}') {
      depth--;
      if (objStart >= 0) {
        try {
          const o = JSON.parse(text.slice(objStart, i + 1));
          if (o && typeof (o.front ?? o.question) === 'string') { cards.push(fixTex(o)); objStart = -1; }
        } catch { /* keep scanning: maybe an inner object closed */ }
      }
    }
  }
  return cards;
}

/**
 * JSON as models write it → JSON.parse can read it. Inside strings: a backslash that starts no
 * JSON escape ("\(", "\lim", "\sqrt", the "\u" of "\underline") is the model's own backslash and
 * is kept as one; "\'" is an apostrophe; a raw line break or tab is escaped. Valid JSON comes
 * out unchanged.
 */
export function repairJson(text) {
  let out = '';
  let inStr = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (!inStr) { if (c === '"') inStr = true; out += c; continue; }
    if (c === '\\') {
      const n = text[i + 1];
      if (n === 'u' && /^[0-9a-fA-F]{4}$/.test(text.slice(i + 2, i + 6))) { out += text.slice(i, i + 6); i += 5; continue; }
      if (n === "'") { out += "'"; i++; continue; }
      if (n !== undefined && '"\\/bfnrt'.includes(n)) { out += c + n; i++; continue; }
      out += '\\\\';
      continue;
    }
    if (c === '"') inStr = false;
    out += c === '\n' ? '\\n' : c === '\r' ? '\\r' : c === '\t' ? '\\t' : c;
  }
  return out;
}

// LaTeX commands whose first letter is also a JSON escape: "\frac" in JSON is a form feed and
// "rac", "\times" a tab and "imes". A form feed or backspace before a letter is always such a
// command; a tab, line break or return only before a command's name, and the short names only
// inside \( … \), \[ … \] or $$ … $$, so "e.g." on a new line stays as it is.
const TEX_ANYWHERE = [
  [/\f(?=[a-zA-Z])/g, '\\f'],
  [/\x08(?=[a-zA-Z])/g, '\\b'],
  [/\r(?=(?:ho|ight|angle|floor|ceil)(?![a-z]))/g, '\\r'],
  [/\t(?=(?:heta|imes|riangle|herefore)(?![a-z])|(?:ext|extbf|extit|extrm|frac|ilde)\{)/g, '\\t'],
  [/\n(?=(?:abla|eq|otin)(?![a-z]))/g, '\\n'],
];
const TEX_IN_MATH = [
  [/\t(?=(?:heta|imes|ext\w*|frac|anh?|au|o|ilde|op|riangle|herefore)(?![a-z]))/g, '\\t'],
  [/\n(?=(?:abla|eq|e|u|ot|otin|eg|i|leq|geq|mid|exists)(?![a-z]))/g, '\\n'],
  [/\r(?=[a-zA-Z])/g, '\\r'],
];
const MATH_SPAN = /\\\([\s\S]*?\\\)|\\\[[\s\S]*?\\\]|\$\$[\s\S]*?\$\$/g;

export function fixTexText(s) {
  if (typeof s !== 'string' || !/[\f\x08\r\t\n]/.test(s)) return s;
  for (const [re, to] of TEX_ANYWHERE) s = s.replace(re, to);
  return s.replace(MATH_SPAN, (m) => TEX_IN_MATH.reduce((t, [re, to]) => t.replace(re, to), m));
}

function fixTex(card) {
  if (!card || typeof card !== 'object' || Array.isArray(card)) return card;
  const out = { ...card };
  for (const [k, v] of Object.entries(out)) if (typeof v === 'string') out[k] = fixTexText(v);
  return out;
}
