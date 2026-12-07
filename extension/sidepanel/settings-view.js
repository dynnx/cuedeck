import { h, icon, select, field, toggle, toast, errorText, segmented, confirmDialog, download } from './ui.js';
import { PROVIDERS, OPENAI_PRESETS, BuiltinProvider, makeProvider, GEMINI_DEFAULT_MODEL } from '../lib/providers.js';
import { status as ankiStatus, ANKICONNECT_CODE } from '../lib/anki-connect.js';
import { DEFAULTS } from '../lib/settings.js';
import { clearAll, listSets } from '../lib/db.js';

export function renderSettings(app) {
  const s = app.settings;
  const save = (mutate, rerender = false) => app.updateSettings(mutate, { rerender });
  return h('div', { class: 'stack' },
    aiSection(app, s, save),
    ankiSection(app, s, save),
    sttSection(app, s, save),
    otherSection(app, s, save));
}

function secret(value, onChange, placeholder) {
  const input = h('input', { type: 'password', value, placeholder, autocomplete: 'off', spellcheck: false, class: 'grow', onchange: (e) => onChange(e.target.value.trim()) });
  return h('div', { class: 'row' }, input, h('button', { class: 'icon-btn', title: 'Show / hide', onclick: () => { input.type = input.type === 'password' ? 'text' : 'password'; } }, icon('eye')));
}

function modelPicker(value, onChange, loader) {
  const input = h('input', { value, class: 'grow', spellcheck: false, list: 'models-' + Math.random().toString(36).slice(2), onchange: (e) => onChange(e.target.value.trim()) });
  const list = h('datalist', { id: input.getAttribute('list') });
  const btn = h('button', { class: 'btn small', onclick: async () => {
    btn.disabled = true;
    btn.textContent = 'Loading…';
    try {
      const models = await loader();
      list.replaceChildren(...models.map((m) => h('option', { value: m })));
      toast(`${models.length} models found. Click the model box to pick one.`, { kind: 'ok' });
      input.focus();
      if (!input.value && models[0]) { input.value = models[0]; onChange(models[0]); }
    } catch (e) {
      toast(errorText(e), { kind: 'error', timeout: 8000 });
    } finally {
      btn.disabled = false;
      btn.textContent = 'Load models';
    }
  } }, 'Load models');
  return h('div', { class: 'row' }, input, list, btn);
}

// ---------------- AI ----------------
function aiSection(app, s, save) {
  const sec = h('section', { class: 'card' }, h('h2', {}, 'How cards are written'));
  const radios = h('div', { class: 'radios' }, Object.entries(PROVIDERS).map(([id, p]) =>
    h('label', { class: 'radio' + (s.provider === id ? ' on' : '') },
      h('input', { type: 'radio', name: 'provider', checked: s.provider === id, onchange: () => save((x) => { x.provider = id; }, true) }),
      h('div', {}, h('b', {}, p.label), h('div', { class: 'small muted' }, p.sub)))));
  sec.append(radios);
  const cfg = h('div', { class: 'stack tight provider-cfg' });
  const P = s.providers;
  if (s.provider === 'builtin') {
    const st = h('span', { class: 'small' }, 'Checking…');
    const dl = h('button', { class: 'btn small', hidden: true, onclick: async () => {
      dl.disabled = true;
      try {
        const prov = new BuiltinProvider(s, (m) => { st.textContent = m; });
        await prov.session('You are helpful.');
        prov.dispose?.();
        st.textContent = 'Ready.';
        dl.hidden = true;
      } catch (e) { st.textContent = errorText(e); dl.disabled = false; }
    } }, 'Download model now');
    BuiltinProvider.availability().then((a) => {
      st.textContent = {
        available: 'Ready on this computer.',
        downloadable: 'Supported. The model (~2 GB) downloads once, on first use.',
        downloading: 'Chrome is downloading the model…',
        unavailable: 'This computer doesn\'t meet the requirements (22 GB free disk, 4 GB+ GPU or 16 GB RAM). Pick another option.',
        unsupported: 'Not available in this Chrome. Update Chrome, or pick another option.',
      }[a] || a;
      dl.hidden = a !== 'downloadable';
    });
    cfg.append(h('div', { class: 'row between' }, st, dl),
      h('p', { class: 'small muted' }, 'Runs Gemini Nano inside Chrome. Free, private and unlimited; slower and simpler cards than cloud models. Best for English, Spanish, Japanese, German and French.'));
  }
  if (s.provider === 'gemini') {
    cfg.append(
      field('API key', secret(P.gemini.apiKey, (v) => save((x) => { x.providers.gemini.apiKey = v; })), h('span', {}, 'Free at ', h('a', { href: 'https://aistudio.google.com/apikey', target: '_blank' }, 'aistudio.google.com/apikey'), '. Stored only on this computer.')),
      field('Model', modelPicker(P.gemini.model, (v) => save((x) => { x.providers.gemini.model = v || GEMINI_DEFAULT_MODEL; }), () => makeProvider({ ...s, provider: 'gemini' }).listModels()),
        `"${GEMINI_DEFAULT_MODEL}" always points at Google's current Flash model. Flash and Flash-Lite models are on the free tier.`));
  }
  if (s.provider === 'openai') {
    const o = P.openai;
    const preset = OPENAI_PRESETS[o.preset] || OPENAI_PRESETS.custom;
    cfg.append(
      field('Service', select(Object.entries(OPENAI_PRESETS).map(([k, v]) => [k, v.label]), o.preset, (v) => save((x) => { x.providers.openai.preset = v; x.providers.openai.baseUrl = OPENAI_PRESETS[v].baseUrl; x.providers.openai.model = ''; }, true))),
      field('Base URL', h('input', { value: o.baseUrl || preset.baseUrl, class: 'full', spellcheck: false, onchange: (e) => save((x) => { x.providers.openai.baseUrl = e.target.value.trim(); }) })),
      preset.local ? null : field('API key', secret(o.apiKey, (v) => save((x) => { x.providers.openai.apiKey = v; })), preset.keyUrl ? h('a', { href: preset.keyUrl, target: '_blank' }, 'Get a key') : null),
      field('Model', modelPicker(o.model, (v) => save((x) => { x.providers.openai.model = v; }), () => makeProvider({ ...s, provider: 'openai' }).listModels())),
      o.preset === 'ollama' ? h('div', { class: 'note small' },
        h('b', {}, 'Ollama: '), 'Works out of the box: install Ollama, run e.g. ', h('code', {}, 'ollama pull qwen2.5:7b'), ', press "Load models". ',
        'Pick a model with an 8K+ context. If you still get "403", quit Ollama and start it with OLLAMA_ORIGINS="chrome-extension://*".') : null,
      o.preset === 'lmstudio' ? h('div', { class: 'note small' }, h('b', {}, 'LM Studio: '), 'Developer tab → start the server, and turn on "Enable CORS".') : null,
      o.preset === 'groq' ? h('div', { class: 'note small' }, 'Groq\'s free tier is fast but rate-limited; CueDeck waits and retries automatically on long videos.') : null,
      o.preset === 'openrouter' ? h('div', { class: 'note small' }, 'Models ending in ":free" cost nothing (rate-limited).') : null,
    );
  }
  if (s.provider === 'anthropic') {
    cfg.append(
      field('API key', secret(P.anthropic.apiKey, (v) => save((x) => { x.providers.anthropic.apiKey = v; })), h('a', { href: 'https://console.anthropic.com/settings/keys', target: '_blank' }, 'console.anthropic.com')),
      field('Model', modelPicker(P.anthropic.model, (v) => save((x) => { x.providers.anthropic.model = v; }), () => makeProvider({ ...s, provider: 'anthropic' }).listModels())));
  }
  if (s.provider === 'offline') {
    cfg.append(h('p', { class: 'small muted' }, 'Finds definitions and key sentences and turns them into cloze and definition cards. No setup and no network, but the cards are simpler. Rewriting cards needs an AI option.'));
  }
  if (s.provider !== 'offline' && s.provider !== 'builtin') {
    const result = h('span', { class: 'small' });
    cfg.append(h('div', { class: 'row' }, h('button', { class: 'btn small', onclick: async (e) => {
      const b = e.currentTarget;
      b.disabled = true;
      result.textContent = 'Testing…';
      result.className = 'small muted';
      try {
        const p = makeProvider(app.settings, { onStatus: (m) => { result.textContent = m; } });
        const out = await p.generate({ system: 'Reply with JSON only.', user: 'Return {"ok": true}.', schema: null });
        result.textContent = /ok/i.test(typeof out === 'string' ? out : JSON.stringify(out)) ? 'Works.' : 'Connected (unexpected reply).';
        result.className = 'small ok';
      } catch (err) {
        result.textContent = errorText(err);
        result.className = 'small error';
      } finally { b.disabled = false; }
    } }, 'Test'), result));
  }
  sec.append(cfg);
  return sec;
}

// ---------------- Anki ----------------
function ankiSection(app, s, save) {
  const a = s.anki;
  const sec = h('section', { class: 'card' }, h('h2', {}, 'Anki'));
  sec.append(segmented([['connect', 'Send directly (AnkiConnect)'], ['apkg', 'Download .apkg file']], a.method, (v) => save((x) => { x.anki.method = v; }, true), { label: 'How to add cards to Anki' }));
  if (a.method === 'connect') {
    const st = h('div', { class: 'small' });
    const check = async () => {
      st.className = 'small muted';
      st.textContent = 'Checking… (if Anki shows a permission pop-up, choose Yes)';
      try {
        const r = await ankiStatus(app.settings.anki.url, app.settings.anki.key);
        st.className = 'small ok';
        st.textContent = `Connected to Anki (AnkiConnect v${r.version}, ${r.decks.length} decks).`;
      } catch (e) {
        st.className = 'small error';
        st.textContent = errorText(e);
      }
    };
    sec.append(h('div', { class: 'row between' }, st, h('button', { class: 'btn small', onclick: check }, 'Check connection')),
      h('details', { class: 'small' }, h('summary', {}, 'Set up AnkiConnect (one time)'),
        h('ol', {},
          h('li', {}, 'Open Anki on this computer.'),
          h('li', {}, 'Tools → Add-ons → Get Add-ons…, paste the code ', h('code', {}, ANKICONNECT_CODE), ', press OK.'),
          h('li', {}, 'Restart Anki. Keep it open while you send cards.'),
          h('li', {}, 'Press "Check connection" above.')),
        h('p', { class: 'muted' }, 'No add-on? Choose "Download .apkg file" instead; it works everywhere, including AnkiDroid and AnkiMobile.')),
      field('AnkiConnect address', h('input', { value: a.url, class: 'full', spellcheck: false, onchange: (e) => save((x) => { x.anki.url = e.target.value.trim() || DEFAULTS.anki.url; }) })),
      field('API key (only if you set one in AnkiConnect)', secret(a.key, (v) => save((x) => { x.anki.key = v; }), 'optional')),
      field('Note types', select([['cuedeck', 'CueDeck note types (recommended)'], ['stock', 'Anki\'s built-in Basic / Cloze']], a.noteStyle, (v) => save((x) => { x.anki.noteStyle = v; })),
        'CueDeck note types keep the explanation, image, audio and video link in their own fields.'),
      toggle(a.allowDuplicates, (v) => save((x) => { x.anki.allowDuplicates = v; }), 'Allow duplicates in the same deck'));
    setTimeout(check, 0);
  } else {
    sec.append(h('p', { class: 'small muted' }, 'Cards download as an .apkg file. Double-click it (desktop) or open it in AnkiDroid / AnkiMobile to import. Importing the same video again updates cards instead of duplicating them.'));
  }
  sec.append(
    field('Deck name', h('input', { value: a.deck, class: 'full', onchange: (e) => save((x) => { x.anki.deck = e.target.value || DEFAULTS.anki.deck; }) }),
      'Use {title}, {channel}, {site}, {date}. "::" makes sub-decks, e.g. "Videos::{channel}::{title}".'),
    field('Tags', h('input', { value: a.tags, class: 'full', onchange: (e) => save((x) => { x.anki.tags = e.target.value; }) })),
    toggle(a.tagChannel, (v) => save((x) => { x.anki.tagChannel = v; }), 'Also tag cards with the channel or site'),
    toggle(a.includeSource, (v) => save((x) => { x.anki.includeSource = v; }), 'Add a link back to the exact moment in the video'));
  return sec;
}

// ---------------- speech to text ----------------
function sttSection(app, s, save) {
  const t = s.stt;
  const sec = h('section', { class: 'card' }, h('h2', {}, 'Videos without captions'),
    h('p', { class: 'small muted' }, 'CueDeck can transcribe the audio itself. Captions are always used first when a video has them.'));
  sec.append(segmented([['local', 'In this browser (free)'], ['openai', 'Transcription API']], t.engine, (v) => save((x) => { x.stt.engine = v; }, true), { label: 'Transcription engine' }));
  if (t.engine === 'local') {
    sec.append(field('Speech model', select([
      ['onnx-community/whisper-tiny', 'Whisper Tiny (~40 MB, fastest)'],
      ['onnx-community/whisper-base', 'Whisper Base (~80 MB, balanced)'],
      ['onnx-community/whisper-small', 'Whisper Small (~250 MB, most accurate)'],
      ['onnx-community/whisper-tiny.en', 'Whisper Tiny English-only'],
      ['onnx-community/whisper-base.en', 'Whisper Base English-only'],
    ], t.localModel, (v) => save((x) => { x.stt.localModel = v; })), 'Downloaded once from Hugging Face, then cached. Uses your GPU when available.'));
  } else {
    sec.append(
      field('Service URL', h('input', { value: t.openaiBaseUrl, class: 'full', spellcheck: false, onchange: (e) => save((x) => { x.stt.openaiBaseUrl = e.target.value.trim(); }) }),
        'Groq (free tier): https://api.groq.com/openai/v1 · OpenAI: https://api.openai.com/v1'),
      field('API key', secret(t.openaiKey, (v) => save((x) => { x.stt.openaiKey = v; }))),
      field('Model', h('input', { value: t.openaiModel, class: 'full', onchange: (e) => save((x) => { x.stt.openaiModel = e.target.value.trim(); }) }), 'Groq: whisper-large-v3-turbo · OpenAI: whisper-1'));
  }
  sec.append(h('div', { class: 'grid2' },
    field('Spoken language', select([['auto', 'Detect'], ['en', 'English'], ['es', 'Spanish'], ['fr', 'French'], ['de', 'German'], ['it', 'Italian'], ['pt', 'Portuguese'], ['ja', 'Japanese'], ['ko', 'Korean'], ['zh', 'Chinese'], ['ru', 'Russian'], ['ar', 'Arabic'], ['hi', 'Hindi'], ['nl', 'Dutch'], ['pl', 'Polish'], ['tr', 'Turkish']], t.language, (v) => save((x) => { x.stt.language = v; }))),
    field('Playback speed while listening', select([['1', '1×'], ['1.25', '1.25×'], ['1.5', '1.5×'], ['2', '2×']], String(t.speed), (v) => save((x) => { x.stt.speed = +v; })))));
  return sec;
}

// ---------------- other ----------------
function otherSection(app, s, save) {
  const libInfo = h('span', { class: 'small muted' });
  listSets().then((sets) => { libInfo.textContent = `${sets.length} videos, ${sets.reduce((n, x) => n + x.count, 0)} cards in your library.`; });
  return h('section', { class: 'card' }, h('h2', {}, 'More'),
    field('Make cards as I watch: every', select([['1', '1 minute'], ['2', '2 minutes'], ['3', '3 minutes'], ['5', '5 minutes'], ['10', '10 minutes']], String(s.live.everyMinutes), (v) => save((x) => { x.live.everyMinutes = +v; }))),
    field('Appearance', select([['auto', 'Match system'], ['light', 'Light'], ['dark', 'Dark']], s.ui.theme, (v) => { document.documentElement.dataset.theme = v; save((x) => { x.ui.theme = v; }); })),
    h('div', { class: 'row between' }, h('span', { class: 'small' }, 'Keyboard shortcuts'),
      h('button', { class: 'link', onclick: () => chrome.tabs.create({ url: 'chrome://extensions/shortcuts' }) }, 'Change')),
    h('p', { class: 'small muted' }, 'Alt+Shift+F opens CueDeck. Alt+Shift+K makes cards from the last minute you watched. Right-click selected text on any page → "Make flashcards from selection".'),
    h('div', { class: 'row between' }, libInfo,
      h('button', { class: 'link danger', onclick: async () => {
        if (!(await confirmDialog('Delete every card set in CueDeck\'s library? Cards already in Anki stay there.', { ok: 'Delete all', danger: true }))) return;
        await clearAll();
        toast('Library cleared.');
        app.detect({ force: true });
      } }, 'Clear library')),
    h('div', { class: 'row between' },
      h('button', { class: 'link', onclick: () => {
        const { providers, ...rest } = app.settings;
        download('cuedeck-settings.json', JSON.stringify(rest, null, 2), 'application/json');
      } }, 'Export settings (without keys)'),
      h('button', { class: 'link', onclick: () => save((x) => { x.ui.onboarded = false; }, false).then(() => app.go('create')) }, 'Show setup again')),
    h('p', { class: 'small muted' }, 'Privacy: transcripts go only to the AI service you pick above (nothing at all with Chrome built-in or No AI). Keys and cards stay on this computer. No account, no tracking.'));
}
