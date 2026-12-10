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

// A new object all the way down: editing the result never changes `base` (DEFAULTS) or `over`
// (the stored settings).
function merge(base, over) {
  if (Array.isArray(base) || typeof base !== 'object' || base === null) return structuredClone(over === undefined ? base : over);
  const out = {};
  for (const k of Object.keys(base)) out[k] = merge(base[k], over?.[k]);
  for (const k of Object.keys(over || {})) if (!(k in base)) out[k] = structuredClone(over[k]);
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
