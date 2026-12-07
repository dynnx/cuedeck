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
  async session(system, signal) {
    const LM = BuiltinProvider.api();
    if (!LM) throw new ProviderError('Chrome built-in AI is not available in this browser.', {
      hint: 'Update Chrome (138+) on a supported computer, or choose Gemini (free key) in Settings.',
    });
    const l = NANO_LANGS.includes(this.outLang) ? this.outLang : 'en';
    const opts = {
      initialPrompts: [{ role: 'system', content: system }],
      expectedInputs: [{ type: 'text', languages: ['en', l] }],
      expectedOutputs: [{ type: 'text', languages: [l] }],
      monitor: (m) => m.addEventListener('downloadprogress', (e) => {
        const pct = Math.round((e.loaded ?? 0) * 100);
        this.onStatus?.(`Downloading Chrome's on-device model… ${pct}% (one time)`);
      }),
      signal,
    };
    try {
      return await LM.create(opts);
    } catch (e) {
      if (e.name === 'AbortError') throw e;
      // Older Chrome builds reject expectedInputs/Outputs; retry minimal.
      try { return await LM.create({ initialPrompts: opts.initialPrompts, monitor: opts.monitor, signal }); } catch (e2) {
        throw new ProviderError(`Chrome built-in AI couldn't start: ${e2.message}`, {
          hint: 'It needs ~22 GB free disk and a GPU with 4 GB+ VRAM (or 16 GB RAM). Choose Gemini in Settings otherwise.',
        });
      }
    }
  }
  async generate({ system, user, schema, signal }) {
    if (!this._base || this._baseSystem !== system) {
      this._base?.destroy?.();
      this._base = await this.session(system, signal);
      this._baseSystem = system;
    }
    const s = this._base.clone ? await this._base.clone({ signal }) : await this.session(system, signal);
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
    }
  }
  dispose() { this._base?.destroy?.(); this._base = null; }
}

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
  async generate({ system, user, schema, signal, parts }) {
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
    if (this.cfg.apiKey) h.authorization = `Bearer ${this.cfg.apiKey.trim()}`;
    if (/openrouter\.ai/.test(this.base)) { h['X-Title'] = 'CueDeck'; }
    return h;
  }
  async generate({ system, user, schema, signal }) {
    if (!this.base) throw new ProviderError('No API address set.', { hint: 'Choose a provider preset or enter its base URL in Settings.' });
    if (!this.cfg.model) throw new ProviderError('No model chosen.', { hint: 'Open Settings, press "Load models" and pick one.' });
    for (;;) {
      const fmt = schema ? this.formats[0] : 'none';
      const body = {
        model: this.cfg.model,
        messages: [...(system ? [{ role: 'system', content: system }] : []), { role: 'user', content: user }],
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
  async generate({ system, user, schema, signal }) {
    const body = {
      model: this.cfg.model || 'claude-haiku-5-5',
      max_tokens: 16000,
      system,
      messages: [{ role: 'user', content: user }],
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
// response (salvages every complete card object).
export function parseCardsJson(out) {
  if (out && typeof out === 'object') return Array.isArray(out) ? out : out.cards || [];
  let text = String(out ?? '').trim();
  text = text.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
  try {
    const j = JSON.parse(text);
    return Array.isArray(j) ? j : j.cards || Object.values(j).find(Array.isArray) || [];
  } catch { /* salvage below */ }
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
      if (/^\{\s*"(type|front|back|hint|extra|t|tags)"\s*:/.test(text.slice(i, i + 40))) objStart = i;
    } else if (c === '}') {
      depth--;
      if (objStart >= 0) {
        try {
          const o = JSON.parse(text.slice(objStart, i + 1));
          if (o && typeof o.front === 'string') { cards.push(o); objStart = -1; }
        } catch { /* keep scanning: maybe an inner object closed */ }
      }
    }
  }
  return cards;
}
