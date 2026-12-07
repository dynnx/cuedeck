// Settings live in chrome.storage.local (keys never leave this computer except to the
// provider you pick).
export const DEFAULTS = {
  provider: 'builtin',
  providers: {
    gemini: { apiKey: '', model: 'gemini-flash-latest' },
    openai: { preset: 'openai', baseUrl: '', apiKey: '', model: '' },
    anthropic: { apiKey: '', model: 'claude-haiku-5-5' },
  },
  gen: {
    mode: 'standard',
    cardType: 'mixed',
    amount: 'density', // 'density' | 'exact'
    density: 'normal',
    count: 20,
    difficulty: 'auto',
    language: 'auto',
    focus: '',
    instructions: '',
    includeExtra: true,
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
  },
  ui: {
    theme: 'auto',
    onboarded: false,
  },
};

function merge(base, over) {
  if (Array.isArray(base) || typeof base !== 'object' || base === null) return over === undefined ? base : over;
  const out = { ...base };
  for (const k of Object.keys(over || {})) out[k] = k in base ? merge(base[k], over[k]) : over[k];
  return out;
}

export async function loadSettings() {
  const { settings } = await chrome.storage.local.get('settings');
  return merge(DEFAULTS, settings || {});
}

export async function saveSettings(s) {
  await chrome.storage.local.set({ settings: s });
}

export { merge as mergeSettings };
