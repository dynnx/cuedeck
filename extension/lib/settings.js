// Settings live in chrome.storage.local (keys never leave this computer except to the
// provider you pick).
export const DEFAULTS = {
  provider: 'builtin',
  lessonsAhead: true, // make "Teach me" lessons for a deck's next cards while it's open (free AIs only)
  providers: {
    gemini: { apiKey: '', model: 'gemini-flash-latest' },
    openai: { preset: 'openai', baseUrl: '', apiKey: '', model: '' },
    anthropic: { apiKey: '', model: 'claude-haiku-5-5' },
  },
  gen: {
    mode: 'auto', // 'auto' picks math, language or standard per video (prompts.detectMode)
    cardType: 'mixed',
    amount: 'density', // 'density' | 'exact'
    density: 'normal',
    count: 20,
    difficulty: 'auto',
    language: 'auto',
    focus: '',
    instructions: '',
    includeExtra: true,
    visuals: 'auto', // 'off' | 'auto' (when a picture helps) | 'more'
    sectionMinutes: 0, // 0 = automatic
  },
  anki: {
    method: 'connect', // 'connect' | 'apkg'
    url: 'http://127.0.0.1:8765',
    key: '',
    deck: 'CueDeck::{title}',
    tags: 'cuedeck',
    tagChannel: true,
    noteStyle: 'cuedeck', // 'cuedeck' | 'stock'
    includeSource: true,
    allowDuplicates: false,
  },
  stt: {
    engine: 'local', // 'local' | 'openai'
    localModel: 'onnx-community/whisper-base',
    language: 'auto',
    openaiBaseUrl: 'https://api.groq.com/openai/v1',
    openaiKey: '',
    openaiModel: 'whisper-large-v3-turbo',
    speed: 1,
  },
  live: {
    everyMinutes: 3,
    quiz: false, // pause after each live batch and ask its questions
  },
  // How CueDeck's Anki note types look and behave. Baked into the note type templates.
  design: {
    accent: '#0a84ff',
    fontSize: 'medium', // 'small' | 'medium' | 'large'
    align: 'center', // 'center' | 'left'
    hintButton: true, // "Show hint" on the front when the card has a hint
    recall: 'tap', // 'off' | 'tap' (a "Type your answer" link) | 'always' (box always shown)
    context: true, // "From the video" transcript excerpt on the back
    clip: 'button', // 'button' (play the moment inline) | 'link' (open the video) | 'off'
    showTags: true,
    showDeck: true,
  },
  // Sync with the CueDeck iPhone app through a secret GitHub Gist (docs/SYNC.md).
  sync: {
    token: '', // GitHub token with Gists: Read and write (the same one Subling uses works)
    auto: true, // sync a few seconds after the library changes, and when the panel opens
  },
  ui: {
    theme: 'auto',
    onboarded: false,
  },
};

// Keys a settings file may not set: "__proto__" in parsed JSON is an own key, and copying it
// would swap the settings object's prototype.
const UNSAFE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

// A new object all the way down: editing the result never changes `base` (DEFAULTS) or `over`
// (the stored settings).
function merge(base, over) {
  if (Array.isArray(base) || typeof base !== 'object' || base === null) return structuredClone(over === undefined ? base : over);
  const out = {};
  const o = over && typeof over === 'object' && !Array.isArray(over) ? over : undefined;
  for (const k of Object.keys(base)) out[k] = merge(base[k], o?.[k]);
  for (const k of Object.keys(o || {})) if (!UNSAFE_KEYS.has(k) && !Object.hasOwn(base, k)) out[k] = structuredClone(o[k]);
  return out;
}

// ---------------------------------------------------------------- secrets
// Every key and token in the settings, with the address it is sent to ('' for a fixed host).
// They never go into a file (backup, settings export), and an imported file can't point a key that
// is already here at another server.
const get = (o, path) => path.split('.').reduce((v, k) => (v && typeof v === 'object' ? v[k] : undefined), o);
const put = (o, path, v) => { const ks = path.split('.'); const last = ks.pop(); const t = ks.reduce((x, k) => (x[k] && typeof x[k] === 'object' ? x[k] : (x[k] = {})), o); t[last] = v; };
export const SECRETS = [
  { key: 'providers.gemini.apiKey' },
  { key: 'providers.anthropic.apiKey' },
  { key: 'providers.openai.apiKey', server: ['providers.openai.preset', 'providers.openai.baseUrl'] },
  { key: 'providers.openai.savedKeys', empty: {} },
  { key: 'stt.openaiKey', server: ['stt.openaiBaseUrl'] },
  { key: 'anki.key', server: ['anki.url'] },
  // Never taken from a file: someone else's token would sync this library into their gist.
  { key: 'sync.token', fromFile: false },
];

const filled = (v) => (v && typeof v === 'object' ? Object.keys(v).length > 0 : typeof v === 'string' && v.trim() !== '');

/** A copy of the settings with every key and token emptied, for files. */
export function withoutSecrets(settings) {
  const out = structuredClone(settings || {});
  for (const { key, empty = '' } of SECRETS) if (get(out, key) !== undefined) put(out, key, structuredClone(empty));
  return out;
}

/**
 * The settings after importing a file (settings export or backup). Keys the file doesn't carry
 * stay as they are, unless the file changes where that key is sent: then the key is put aside
 * (OpenAI-compatible) or emptied, so a file can never send this computer's key to its own server.
 * The GitHub token is never taken from a file.
 */
export function importSettings(current, incoming) {
  current = merge(DEFAULTS, current || {});
  const next = merge(current, incoming);
  for (const { key, server, empty = '', fromFile = true } of SECRETS) {
    if (fromFile && filled(get(incoming, key))) continue;
    const moved = (server || []).some((p) => String(get(next, p) ?? '').trim() !== String(get(current, p) ?? '').trim());
    put(next, key, moved ? structuredClone(empty) : structuredClone(get(current, key) ?? empty));
  }
  // A service switched by the file: this computer's key for the old one is kept aside, as when
  // switching by hand, unless the file brought its own saved keys.
  const o = current.providers.openai, n = next.providers.openai;
  if (o.apiKey && !n.apiKey && !filled(get(incoming, 'providers.openai.savedKeys')) && (o.preset || 'custom') !== (n.preset || 'custom')) {
    n.savedKeys = { ...(n.savedKeys || {}), [o.preset || 'custom']: o.apiKey };
  }
  return next;
}

/**
 * The OpenAI-compatible settings after picking another service. A key belongs to the service it
 * was entered for: it is put aside, and the new service gets the key entered for it before
 * (or none), so switching from OpenAI to Groq never sends the OpenAI key to Groq.
 */
export function switchOpenAIPreset(cfg, preset, baseUrl) {
  const saved = { ...(cfg?.savedKeys || {}) };
  const from = cfg?.preset || 'custom';
  if (cfg?.apiKey) saved[from] = cfg.apiKey;
  else delete saved[from];
  const apiKey = Object.hasOwn(saved, preset) ? saved[preset] : '';
  delete saved[preset];
  return { ...cfg, preset, baseUrl, model: '', apiKey, savedKeys: saved };
}

export async function loadSettings() {
  const { settings } = await chrome.storage.local.get('settings');
  return merge(DEFAULTS, settings || {});
}

export async function saveSettings(s) {
  await chrome.storage.local.set({ settings: s });
}

export { merge as mergeSettings };
