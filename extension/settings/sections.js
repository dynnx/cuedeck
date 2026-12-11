// Settings building blocks shared by the settings page (options/options.html) and the side
// panel's Settings tab, so both run ONE implementation.
//
// Every builder takes ctx = { settings, save(mutate, { rerender }), rerender(), compact, toast(msg, { kind }) }
// and returns an array of .card elements. ctx.settings may be a getter (the panel swaps the object
// when settings change in another page), so builders read it at the moment they need it.
import { h, icon, segmented, errorText } from '../sidepanel/ui.js';
import { PROVIDERS, OPENAI_PRESETS, BuiltinProvider, makeProvider, GEMINI_DEFAULT_MODEL } from '../lib/providers.js';
import { status as ankiStatus, ANKICONNECT_CODE } from '../lib/anki-connect.js';
import { MODES, CARD_TYPES } from '../lib/prompts.js';
import { DEFAULTS, switchOpenAIPreset } from '../lib/settings.js';
import { syncNow, TOKEN_URL } from '../lib/sync.js';
import { GITHUB_CLIENT_ID } from '../lib/config.js';
import { signInWithCode, VERIFY_URL } from '../lib/github-auth.js';

// Load the shared stylesheet once, next to this file.
if (!document.querySelector('link[data-cds]')) {
  document.head.append(h('link', { rel: 'stylesheet', href: new URL('./sections.css', import.meta.url).href, 'data-cds': '' }));
}

export const LANGUAGES = ['auto', 'English', 'Spanish', 'French', 'German', 'Italian', 'Portuguese', 'Dutch', 'Polish', 'Russian', 'Ukrainian',
  'Turkish', 'Arabic', 'Hebrew', 'Hindi', 'Bengali', 'Japanese', 'Korean', 'Chinese (Simplified)', 'Chinese (Traditional)', 'Vietnamese',
  'Thai', 'Indonesian', 'Swedish', 'Norwegian', 'Danish', 'Finnish', 'Greek', 'Czech', 'Romanian', 'Hungarian'];

export const ACCENTS = [
  ['#0a84ff', 'Blue'], ['#30b0c7', 'Teal'], ['#34c759', 'Green'], ['#ff9500', 'Orange'], ['#ff3b30', 'Red'], ['#8e8e93', 'Graphite'],
];

// ---------------------------------------------------------------- small pieces
export function card(...children) { return h('section', { class: 'card form' }, ...children); }

function heading(ctx, text) { return ctx.compact ? h('h2', {}, text) : h('h3', { class: 'ch' }, text); }

/** A settings row: label (and optional help line) on the left, the control on the right.
 *  wide: a text-like control; stacks under the label in the compact panel. */
export function row(ctx, label, control, { sub, wide = false, top = false, as = 'div' } = {}) {
  const col = wide && ctx.compact;
  return h(as, { class: 'f' + (col ? ' col' : '') + (top ? ' top' : '') },
    h('span', { class: 'f-text' }, h('span', {}, label), sub ? h('span', { class: 'f-sub' }, sub) : null),
    control);
}

export function switchRow(ctx, label, checked, onChange, sub) {
  return h('label', { class: 'f' },
    h('span', { class: 'f-text' }, h('span', {}, label), sub ? h('span', { class: 'f-sub' }, sub) : null),
    h('span', { class: 'switch' }, h('input', { type: 'checkbox', checked, onchange: (e) => onChange(e.target.checked) }), h('span', { class: 'track' })));
}

export function selectEl(options, value, onChange, props = {}) {
  return h('select', { ...props, onchange: (e) => onChange(e.target.value) },
    options.map(([v, t]) => h('option', { value: v, selected: String(v) === String(value) }, t)));
}

function textInput(ctx, value, onChange, props = {}) {
  return h('input', { type: 'text', value: value ?? '', spellcheck: false, class: ctx.compact ? '' : 'w280', ...props, onchange: (e) => onChange(e.target.value.trim()) });
}

function secret(ctx, value, onChange, placeholder = '') {
  const input = h('input', { type: 'password', value: value || '', placeholder, autocomplete: 'off', spellcheck: false, onchange: (e) => onChange(e.target.value.trim()) });
  const eye = h('button', { class: 'btn icon-only', type: 'button', title: 'Show or hide', 'aria-label': 'Show or hide', onclick: () => { input.type = input.type === 'password' ? 'text' : 'password'; } }, icon('eye'));
  return h('div', { class: 'ctl' + (ctx.compact ? '' : ' w280') }, input, eye);
}

function modelPicker(ctx, value, onChange, loader) {
  const id = 'models-' + Math.random().toString(36).slice(2);
  const input = h('input', { type: 'text', value: value || '', spellcheck: false, list: id, 'aria-label': 'Model', onchange: (e) => onChange(e.target.value.trim()) });
  const list = h('datalist', { id });
  const btn = h('button', { class: 'btn', type: 'button', onclick: async () => {
    btn.disabled = true;
    btn.textContent = 'Loading…';
    try {
      const models = await loader();
      list.replaceChildren(...models.map((m) => h('option', { value: m })));
      ctx.toast(`${models.length} models found. Click the model box to pick one.`, { kind: 'ok' });
      input.focus();
      if (!input.value && models[0]) { input.value = models[0]; onChange(models[0]); }
    } catch (e) {
      ctx.toast(errorText(e), { kind: 'error', timeout: 8000 });
    } finally {
      btn.disabled = false;
      btn.textContent = 'Load models';
    }
  } }, 'Load models');
  return h('div', { class: 'ctl' + (ctx.compact ? '' : ' w280') }, input, list, btn);
}

const ext = (href, text) => h('a', { href, target: '_blank', rel: 'noopener' }, text);

// ---------------------------------------------------------------- How cards are written
export function aiSection(ctx) {
  const s = ctx.settings;
  const choose = h('div', { class: 'choices', role: 'radiogroup', 'aria-label': 'AI service' }, Object.entries(PROVIDERS).map(([id, p]) =>
    h('label', { class: 'choice' + (s.provider === id ? ' on' : '') },
      h('input', { type: 'radio', name: 'cd-provider', checked: s.provider === id, onchange: () => ctx.save((x) => { x.provider = id; }, { rerender: true }) }),
      h('div', {}, h('b', {}, p.label), id === 'gemini' ? h('span', { class: 'tag' }, 'Recommended') : null, h('div', { class: 'sub' }, p.sub)))));
  const first = card(ctx.compact ? h('h2', {}, 'How cards are written') : null, choose);
  if (!ctx.compact) first.classList.add('flush');
  const cfg = providerConfig(ctx);
  if (!ctx.compact && s.provider !== 'offline') {
    cfg.append(switchRow(ctx, 'Make lessons ahead of time', s.lessonsAhead !== false, (v) => ctx.save((x) => { x.lessonsAhead = v; }),
      'While a deck is open, write "Teach me" lessons for its next cards so they open at once. Only with Chrome\'s built-in AI, Gemini, or a local model.'));
  }
  if (ctx.compact) { if (cfg.childNodes.length) first.append(h('div', { class: 'sep' }), ...cfg.childNodes); return [first]; }
  return cfg.childNodes.length ? [first, cfg] : [first];
}

function providerConfig(ctx) {
  const s = ctx.settings;
  const P = s.providers;
  const sec = card();
  const label = PROVIDERS[s.provider]?.label;
  if (!ctx.compact && label) sec.append(h('h3', { class: 'ch' }, label));

  if (s.provider === 'builtin') {
    const dot = h('span', { class: 'dot' });
    const st = h('div', { class: 'st-title' }, 'Checking…');
    const sub = h('div', { class: 'st-sub' }, 'Runs Gemini Nano inside Chrome. Free, private and unlimited; slower and simpler cards than cloud models. Best for English, Spanish, Japanese, German and French.');
    const dl = h('button', { class: 'btn', type: 'button', hidden: true, onclick: async () => {
      dl.disabled = true;
      try {
        const prov = new BuiltinProvider(ctx.settings, (m) => { st.textContent = m; });
        await prov.download();
        st.textContent = 'Ready on this computer.';
        dot.className = 'dot ok';
        dl.hidden = true;
      } catch (e) { st.textContent = errorText(e); dot.className = 'dot bad'; dl.disabled = false; }
    } }, 'Download model now');
    BuiltinProvider.availability().then((a) => {
      st.textContent = {
        available: 'Ready on this computer.',
        downloadable: 'Supported. The model (about 2 GB) downloads once, on first use.',
        downloading: 'Chrome is downloading the model…',
        unavailable: 'This computer doesn\'t meet the requirements (22 GB free disk, 4 GB+ GPU or 16 GB RAM). Pick another option.',
        unsupported: 'Not available in this Chrome. Update Chrome, or pick another option.',
      }[a] || a;
      dot.className = 'dot ' + (a === 'available' ? 'ok' : a === 'downloadable' || a === 'downloading' ? 'warn' : 'bad');
      dl.hidden = a !== 'downloadable';
    }).catch(() => { st.textContent = 'Not available in this Chrome.'; dot.className = 'dot bad'; });
    sec.append(h('div', { class: 'status' }, dot, h('div', { class: 'st-text' }, st, sub), dl));
    return sec;
  }
  if (s.provider === 'offline') {
    sec.append(h('p', { class: 'hint' }, 'Finds definitions and key sentences and turns them into cloze and definition cards. No setup and no network, but the cards are simpler. Rewriting cards needs an AI option.'));
    return sec;
  }
  if (s.provider === 'gemini') {
    sec.append(
      row(ctx, 'API key', secret(ctx, P.gemini.apiKey, (v) => ctx.save((x) => { x.providers.gemini.apiKey = v; })),
        { wide: true, sub: h('span', {}, 'Free at ', ext('https://aistudio.google.com/apikey', 'aistudio.google.com/apikey'), '. Stored only on this computer.') }),
      row(ctx, 'Model', modelPicker(ctx, P.gemini.model, (v) => ctx.save((x) => { x.providers.gemini.model = v || GEMINI_DEFAULT_MODEL; }), () => makeProvider({ ...ctx.settings, provider: 'gemini' }).listModels()),
        { wide: true, sub: `"${GEMINI_DEFAULT_MODEL}" always points at Google's current Flash model. Flash and Flash-Lite are on the free tier.` }));
  }
  if (s.provider === 'openai') {
    const o = P.openai;
    const preset = OPENAI_PRESETS[o.preset] || OPENAI_PRESETS.custom;
    sec.append(
      row(ctx, 'Service', selectEl(Object.entries(OPENAI_PRESETS).map(([k, v]) => [k, v.label]), o.preset, (v) => ctx.save((x) => {
        // The key stays with the service it was entered for (lib/settings.js).
        x.providers.openai = switchOpenAIPreset(x.providers.openai, v, OPENAI_PRESETS[v].baseUrl);
      }, { rerender: true }), { 'aria-label': 'Service' })),
      row(ctx, 'Base URL', textInput(ctx, o.baseUrl || preset.baseUrl, (v) => ctx.save((x) => { x.providers.openai.baseUrl = v; }), { type: 'url', 'aria-label': 'Base URL' }), { wide: true }),
      preset.local ? null : row(ctx, 'API key', secret(ctx, o.apiKey, (v) => ctx.save((x) => { x.providers.openai.apiKey = v; })),
        { wide: true, sub: preset.keyUrl ? ext(preset.keyUrl, 'Get a key') : 'Stored only on this computer.' }),
      row(ctx, 'Model', modelPicker(ctx, o.model, (v) => ctx.save((x) => { x.providers.openai.model = v; }), () => makeProvider({ ...ctx.settings, provider: 'openai' }).listModels()), { wide: true }),
      o.preset === 'ollama' ? h('p', { class: 'hint' }, h('b', {}, 'Ollama: '), 'install Ollama, run e.g. ', h('code', {}, 'ollama pull qwen2.5:7b'), ', then press Load models. ',
        'Pick a model with an 8K+ context. If you still get "403", quit Ollama and start it with OLLAMA_ORIGINS="chrome-extension://*".') : null,
      o.preset === 'lmstudio' ? h('p', { class: 'hint' }, h('b', {}, 'LM Studio: '), 'in the Developer tab, start the server and turn on "Enable CORS".') : null,
      o.preset === 'groq' ? h('p', { class: 'hint' }, 'Groq\'s free tier is fast but rate-limited; CueDeck waits and retries on long videos.') : null,
      o.preset === 'openrouter' ? h('p', { class: 'hint' }, 'Models ending in ":free" cost nothing (rate-limited).') : null,
    );
  }
  if (s.provider === 'anthropic') {
    sec.append(
      row(ctx, 'API key', secret(ctx, P.anthropic.apiKey, (v) => ctx.save((x) => { x.providers.anthropic.apiKey = v; })),
        { wide: true, sub: ext('https://console.anthropic.com/settings/keys', 'console.anthropic.com') }),
      row(ctx, 'Model', modelPicker(ctx, P.anthropic.model, (v) => ctx.save((x) => { x.providers.anthropic.model = v; }), () => makeProvider({ ...ctx.settings, provider: 'anthropic' }).listModels()), { wide: true }));
  }
  // Connection test
  const result = h('span', { class: 'small muted' });
  sec.append(h('div', { class: 'row' }, h('button', { class: 'btn', type: 'button', onclick: async (e) => {
    const b = e.currentTarget;
    b.disabled = true;
    result.textContent = 'Testing…';
    result.className = 'small muted';
    try {
      const p = makeProvider(ctx.settings, { onStatus: (m) => { result.textContent = m; } });
      const out = await p.generate({ system: 'Reply with JSON only.', user: 'Return {"ok": true}.', schema: null });
      result.textContent = /ok/i.test(typeof out === 'string' ? out : JSON.stringify(out)) ? 'Works.' : 'Connected (unexpected reply).';
      result.className = 'small ok-text';
    } catch (err) {
      result.textContent = errorText(err);
      result.className = 'small bad-text';
    } finally { b.disabled = false; }
  } }, 'Test'), result));
  return sec;
}

// ---------------------------------------------------------------- Anki connection
let anki = { state: 'idle', title: 'Not checked yet', sub: '', key: '' };
const ankiSubs = new Set();
let ankiRun = null;

/** Check AnkiConnect. Shared state, so every status line on the page agrees. */
export function checkAnki(settings, { force = false } = {}) {
  const key = settings.anki.url + '|' + settings.anki.key;
  if (!force && ankiRun && anki.key === key) return ankiRun;
  if (!force && anki.key === key && anki.state === 'ok') return Promise.resolve(anki);
  const set = (v) => { anki = { ...anki, ...v, key }; ankiSubs.forEach((f) => f()); };
  set({ state: 'checking', title: 'Checking…', sub: 'If Anki shows a permission pop-up, choose Yes.' });
  ankiRun = ankiStatus(settings.anki.url, settings.anki.key)
    .then((r) => set({ state: 'ok', title: 'Connected to Anki', sub: `AnkiConnect v${r.version} · ${r.decks.length} decks`, decks: r.decks }))
    .catch((e) => set({ state: 'bad', title: e.message || 'Can\'t reach Anki.', sub: e.hint || '' }))
    .finally(() => { ankiRun = null; })
    .then(() => anki);
  return ankiRun;
}
export const ankiState = () => anki;

/** Status dot + text + Connect/Check button. Auto-checks once when built (AnkiConnect method only). */
export function ankiStatusLine(ctx, { button = true, autoCheck = true, primary = false } = {}) {
  const dot = h('span', { class: 'dot' });
  const title = h('div', { class: 'st-title' });
  const sub = h('div', { class: 'st-sub' });
  const btn = button ? h('button', { class: 'btn' + (primary ? ' primary' : ''), type: 'button', onclick: () => checkAnki(ctx.settings, { force: true }) }) : null;
  const el = h('div', { class: 'status' }, dot, h('div', { class: 'st-text' }, title, sub), btn);
  const paint = () => {
    if (!el.isConnected && el._seen) { ankiSubs.delete(paint); return; }
    dot.className = 'dot' + ({ ok: ' ok', bad: ' bad', checking: ' warn' }[anki.state] || '');
    title.textContent = anki.title;
    sub.textContent = anki.sub;
    sub.hidden = !anki.sub;
    if (btn) { btn.textContent = anki.state === 'ok' ? 'Check' : 'Connect'; btn.disabled = anki.state === 'checking'; }
  };
  ankiSubs.add(paint);
  paint();
  requestAnimationFrame(() => { el._seen = true; });
  if (autoCheck) setTimeout(() => checkAnki(ctx.settings), 0);
  return el;
}

export function ankiSetupSteps(ctx) {
  return [card(heading(ctx, 'Set up AnkiConnect (one time)'),
    h('ol', { class: 'steps-list' },
      h('li', {}, 'Install ', ext('https://apps.ankiweb.net', 'Anki'), ' and open it on this computer.'),
      h('li', {}, 'In Anki choose Tools → Add-ons → Get Add-ons…, enter the code ', h('kbd', {}, ANKICONNECT_CODE), ' and press OK.'),
      h('li', {}, 'Restart Anki and keep it open while you send cards.'),
      h('li', {}, 'Press Connect. The first time, Anki asks you to allow CueDeck: choose Yes.')),
    h('p', { class: 'hint' }, 'No add-on? Choose "Download .apkg" above. It works with every Anki app, including AnkiDroid and AnkiMobile.'))];
}

export function ankiSection(ctx) {
  const a = ctx.settings.anki;
  const save = (m, o) => ctx.save(m, o);
  const out = [];
  const method = row(ctx, 'How cards reach Anki', segmented([['connect', 'Send directly'], ['apkg', 'Download .apkg']], a.method,
    (v) => save((x) => { x.anki.method = v; }, { rerender: true }), { label: 'How cards reach Anki' }),
  { wide: true, sub: a.method === 'connect' ? 'Through the AnkiConnect add-on, while Anki is open.' : 'A file you open in Anki, AnkiDroid or AnkiMobile. Re-importing updates cards instead of duplicating them.' });

  if (ctx.compact) {
    const c = card(h('h2', {}, 'Anki'), method);
    if (a.method === 'connect') c.append(h('div', { class: 'sep' }), ankiStatusLine(ctx));
    out.push(c);
  } else {
    if (a.method === 'connect') out.push(card(ankiStatusLine(ctx, { primary: true })));
    out.push(card(method));
  }

  const c2 = ctx.compact ? out[0] : card();
  if (a.method === 'connect') {
    c2.append(
      row(ctx, 'AnkiConnect address', textInput(ctx, a.url, (v) => save((x) => { x.anki.url = v || DEFAULTS.anki.url; }), { type: 'url', 'aria-label': 'AnkiConnect address' }), { wide: true }),
      row(ctx, 'API key', secret(ctx, a.key, (v) => save((x) => { x.anki.key = v; }), 'optional'), { wide: true, sub: 'Only if you set one in AnkiConnect\'s config.' }),
      row(ctx, 'Note types', selectEl([['cuedeck', 'CueDeck note types'], ['stock', 'Anki\'s Basic and Cloze']], a.noteStyle, (v) => save((x) => { x.anki.noteStyle = v; }), { 'aria-label': 'Note types' }),
        { wide: true, sub: 'CueDeck note types keep the hint, explanation, video moment and media in their own fields.' }),
      switchRow(ctx, 'Allow duplicates in the same deck', a.allowDuplicates, (v) => save((x) => { x.anki.allowDuplicates = v; })));
  }
  c2.append(
    row(ctx, 'Deck name', textInput(ctx, a.deck, (v) => save((x) => { x.anki.deck = v || DEFAULTS.anki.deck; }), { 'aria-label': 'Deck name' }),
      { wide: true, sub: h('span', {}, 'Use ', h('code', {}, '{title}'), ' ', h('code', {}, '{channel}'), ' ', h('code', {}, '{site}'), ' ', h('code', {}, '{date}'), '. "::" makes sub-decks.') }),
    row(ctx, 'Tags', textInput(ctx, a.tags, (v) => save((x) => { x.anki.tags = v; }), { 'aria-label': 'Tags', placeholder: 'cuedeck' }), { wide: true, sub: 'Separate with spaces.' }),
    switchRow(ctx, 'Also tag cards with the channel or site', a.tagChannel, (v) => save((x) => { x.anki.tagChannel = v; })),
    switchRow(ctx, 'Link back to the moment in the video', a.includeSource, (v) => save((x) => { x.anki.includeSource = v; })));
  if (!ctx.compact) out.push(c2);
  return out;
}

// ---------------------------------------------------------------- Cards (generation defaults)
export function cardsSection(ctx) {
  const g = ctx.settings.gen;
  const set = (k, v, rerender = false) => ctx.save((x) => { x.gen[k] = v; }, { rerender });
  const modeSub = g.mode === 'auto'
    ? 'Math & problem solving for math and science videos, Language learning for language lessons, Key ideas for everything else.'
    : MODES[g.mode]?.hint || '';
  const c1 = card(heading(ctx, 'What to make'),
    row(ctx, 'Mode', selectEl(Object.entries(MODES).map(([k, m]) => [k, m.label]), g.mode, (v) => set('mode', v, true), { 'aria-label': 'Mode' }), { sub: modeSub }),
    row(ctx, 'Card type', segmented(Object.entries(CARD_TYPES).map(([k, v]) => [k, { basic: 'Q & A', cloze: 'Cloze', reversed: 'Both ways' }[k] || v]), g.cardType, (v) => set('cardType', v), { label: 'Card type' }),
      { wide: true }),
    row(ctx, 'How many', segmented([['light', 'Light'], ['normal', 'Normal'], ['dense', 'Dense'], ['auto', 'Auto'], ['exact', 'Exact']], g.amount === 'exact' ? 'exact' : g.density,
      (v) => ctx.save((x) => { if (v === 'exact') x.gen.amount = 'exact'; else { x.gen.amount = 'density'; x.gen.density = v; } }, { rerender: true }), { label: 'How many cards' }),
    { wide: true, sub: g.amount === 'exact' ? 'A fixed number, spread across the video.' : { light: 'About 1 card every 2 minutes.', normal: 'About 1 card a minute.', dense: 'About 2 cards a minute.', auto: 'As many as the content needs.' }[g.density] }),
    g.amount === 'exact' ? row(ctx, 'Number of cards', h('input', { type: 'number', min: 1, max: 5000, value: g.count, class: 'num w90', 'aria-label': 'Number of cards',
      onchange: (e) => set('count', Math.max(1, Math.min(5000, parseInt(e.target.value, 10) || 20))) }), { sub: 'In total. There is no limit.' }) : null);
  const c2 = card(heading(ctx, 'Style'),
    row(ctx, 'Level', selectEl([['auto', 'Any'], ['beginner', 'Beginner'], ['intermediate', 'Intermediate'], ['advanced', 'Advanced']], g.difficulty, (v) => set('difficulty', v), { 'aria-label': 'Level' })),
    row(ctx, g.mode === 'language' ? 'Explain in' : 'Card language', selectEl(LANGUAGES.map((l) => [l, l === 'auto' ? (g.mode === 'language' ? 'English' : 'Same as the video') : l]), g.language, (v) => set('language', v), { 'aria-label': 'Card language' })),
    switchRow(ctx, 'Add a short explanation or example', g.includeExtra, (v) => set('includeExtra', v), 'Goes in the card\'s Extra field, shown after the answer.'),
    row(ctx, 'Diagrams', segmented([['off', 'Off'], ['auto', 'When useful'], ['more', 'Often']], g.visuals || 'auto', (v) => set('visuals', v), { label: 'Diagrams' }),
      { wide: true, sub: ctx.settings?.provider === 'builtin' ? 'Chrome built-in AI is too small to draw them; other AI services can.' : 'Bar and line charts, graphs of functions, flows, cycles, timelines, trees and Venn diagrams, drawn on the back of the card. Numbers come only from the video.' }),
    row(ctx, 'Section length', selectEl([['0', 'Automatic'], ['2', '2 min'], ['5', '5 min'], ['10', '10 min'], ['20', '20 min'], ['40', '40 min']], String(g.sectionMinutes || 0), (v) => set('sectionMinutes', +v), { 'aria-label': 'Section length' }),
      { sub: 'The transcript is sent in sections. Smaller sections give more detailed cards.' }),
    row(ctx, g.mode === 'custom' ? 'Your instructions' : 'Extra instructions', h('textarea', { rows: 3, value: g.instructions || '', 'aria-label': 'Instructions',
      placeholder: g.mode === 'custom' ? 'e.g. "Only the formulas, with a worked example in Extra"' : 'e.g. "Add a mnemonic when useful"', oninput: (e) => set('instructions', e.target.value) }),
    { sub: 'Added to every request.', wide: true, top: true }));
  if (!ctx.compact) c2.querySelector('textarea').closest('.f').classList.add('col');
  return [c1, c2];
}

// ---------------------------------------------------------------- Card design (settings.design)
export function designSection(ctx) {
  const d = ctx.settings.design;
  const set = (k, v) => ctx.save((x) => { x.design = { ...DEFAULTS.design, ...x.design, [k]: v }; });
  const sw = h('div', { class: 'swatches', role: 'radiogroup', 'aria-label': 'Accent colour' });
  const custom = h('input', { type: 'color', value: d.accent, 'aria-label': 'Custom colour', oninput: (e) => pick(e.target.value) });
  const customWrap = h('label', { class: 'swatch-custom', title: 'Custom colour' }, custom, h('span', {}, 'Custom'));
  const paint = (v) => {
    let any = false;
    sw.querySelectorAll('.swatch').forEach((b) => { const on = b.dataset.v.toLowerCase() === v.toLowerCase(); any ||= on; b.classList.toggle('on', on); b.setAttribute('aria-checked', String(on)); });
    customWrap.classList.toggle('on', !any);
  };
  const pick = (v) => { paint(v); custom.value = v; set('accent', v); };
  sw.append(...ACCENTS.map(([v, name]) => h('button', { class: 'swatch', type: 'button', role: 'radio', title: name, 'aria-label': name, 'data-v': v, style: { background: v }, onclick: () => pick(v) })), customWrap);
  paint(d.accent);

  const c1 = card(heading(ctx, 'Look'),
    row(ctx, 'Accent colour', sw, { sub: 'Buttons, links and the cloze highlight.' }),
    row(ctx, 'Text size', segmented([['small', 'Small'], ['medium', 'Medium'], ['large', 'Large']], d.fontSize, (v) => set('fontSize', v), { label: 'Text size' })),
    row(ctx, 'Alignment', segmented([['center', 'Center'], ['left', 'Left']], d.align, (v) => set('align', v), { label: 'Alignment' })));
  const c2 = card(heading(ctx, 'While you study'),
    switchRow(ctx, 'Hint button', d.hintButton, (v) => set('hintButton', v), 'A "Show hint" button on the front when the card has a hint.'),
    row(ctx, 'Typing box', segmented([['off', 'Off'], ['tap', 'Tap to type'], ['always', 'Always']], d.recall, (v) => set('recall', v), { label: 'Typing box' }),
      { sub: 'Type your answer before you flip, then compare.' }),
    switchRow(ctx, 'From the video', d.context, (v) => set('context', v), 'The transcript lines around the card\'s moment, on the back.'),
    row(ctx, 'Watch button', segmented([['button', 'Inline player'], ['link', 'Link'], ['off', 'Off']], d.clip, (v) => set('clip', v), { label: 'Watch button' }),
      { sub: 'Plays the moment from the video on the back of the card.' }));
  const c3 = card(heading(ctx, 'Card footer'),
    switchRow(ctx, 'Show tags', d.showTags, (v) => set('showTags', v)),
    switchRow(ctx, 'Show deck name', d.showDeck, (v) => set('showDeck', v)));
  return [c1, c2, c3];
}

// ---------------------------------------------------------------- Videos without captions
export function sttSection(ctx) {
  const t = ctx.settings.stt;
  const save = (m, o) => ctx.save(m, o);
  const c1 = card(heading(ctx, 'Transcription'),
    row(ctx, 'Engine', segmented([['local', 'In this browser'], ['openai', 'Transcription API']], t.engine, (v) => save((x) => { x.stt.engine = v; }, { rerender: true }), { label: 'Transcription engine' }),
      { sub: t.engine === 'local' ? 'Free and private. Whisper runs on your computer.' : 'Faster on long videos. Groq\'s free tier works well.' }));
  if (t.engine === 'local') {
    c1.append(row(ctx, 'Speech model', selectEl([
      ['onnx-community/whisper-tiny', 'Whisper Tiny (about 40 MB, fastest)'],
      ['onnx-community/whisper-base', 'Whisper Base (about 80 MB, balanced)'],
      ['onnx-community/whisper-small', 'Whisper Small (about 250 MB, most accurate)'],
      ['onnx-community/whisper-tiny.en', 'Whisper Tiny, English only'],
      ['onnx-community/whisper-base.en', 'Whisper Base, English only'],
    ], t.localModel, (v) => save((x) => { x.stt.localModel = v; }), { 'aria-label': 'Speech model' }), { sub: 'Downloaded once from Hugging Face, then cached. Uses your GPU when available.' }));
  } else {
    c1.append(
      row(ctx, 'Service URL', textInput(ctx, t.openaiBaseUrl, (v) => save((x) => { x.stt.openaiBaseUrl = v; }), { type: 'url', 'aria-label': 'Service URL' }),
        { wide: true, sub: 'Groq: api.groq.com/openai/v1 · OpenAI: api.openai.com/v1' }),
      row(ctx, 'API key', secret(ctx, t.openaiKey, (v) => save((x) => { x.stt.openaiKey = v; })), { wide: true }),
      row(ctx, 'Model', textInput(ctx, t.openaiModel, (v) => save((x) => { x.stt.openaiModel = v; }), { 'aria-label': 'Transcription model' }),
        { wide: true, sub: 'Groq: whisper-large-v3-turbo · OpenAI: whisper-1' }));
  }
  const c2 = card(heading(ctx, 'Listening'),
    row(ctx, 'Spoken language', selectEl([['auto', 'Detect'], ['en', 'English'], ['es', 'Spanish'], ['fr', 'French'], ['de', 'German'], ['it', 'Italian'], ['pt', 'Portuguese'], ['ja', 'Japanese'], ['ko', 'Korean'], ['zh', 'Chinese'], ['ru', 'Russian'], ['ar', 'Arabic'], ['hi', 'Hindi'], ['nl', 'Dutch'], ['pl', 'Polish'], ['tr', 'Turkish']],
      t.language, (v) => save((x) => { x.stt.language = v; }), { 'aria-label': 'Spoken language' })),
    row(ctx, 'Playback speed while listening', selectEl([['1', '1×'], ['1.25', '1.25×'], ['1.5', '1.5×'], ['2', '2×']], String(t.speed), (v) => save((x) => { x.stt.speed = +v; }), { 'aria-label': 'Playback speed', class: 'num' }),
      { sub: 'When CueDeck listens to the playing tab. Faster finishes sooner; 1× is most accurate.' }));
  return [c1, c2];
}

// ---------------------------------------------------------------- Live mode, appearance
export function liveSection(ctx) {
  return [card(heading(ctx, 'Live mode'),
    row(ctx, 'Make cards as I watch: every', selectEl([['1', '1 minute'], ['2', '2 minutes'], ['3', '3 minutes'], ['5', '5 minutes'], ['10', '10 minutes']], String(ctx.settings.live.everyMinutes),
      (v) => ctx.save((x) => { x.live.everyMinutes = +v; }), { 'aria-label': 'Live interval' }),
    { sub: 'Turn live mode on in the panel\'s Create tab. Each batch covers the minutes you just watched.' }),
    switchRow(ctx, 'Pause and quiz me after each batch', !!ctx.settings.live.quiz, (v) => ctx.save((x) => { x.live.quiz = v; }),
      'Up to 3 questions on what you just watched, then the video plays on. Answering questions while you watch helps you remember more.'))];
}

// ---------------------------------------------------------------- Phone & sync
function ago(ms) {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 45) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const hrs = Math.round(m / 60);
  if (hrs < 24) return `${hrs} h ago`;
  return new Date(ms).toLocaleDateString();
}

/** Status dot + text, kept up to date from chrome.storage.local.syncState. */
function syncStatusLine(ctx) {
  const dot = h('span', { class: 'dot' });
  const title = h('div', { class: 'st-title' });
  const sub = h('div', { class: 'st-sub' });
  let busy = false;
  const btn = h('button', { class: 'btn', type: 'button', onclick: async () => {
    busy = true; paint(lastState);
    try {
      const st = await syncNow();
      ctx.toast(st.wrote ? 'Synced.' : 'Already up to date.', { kind: 'ok' });
    } catch (e) {
      ctx.toast(errorText(e), { kind: 'error', timeout: 8000 });
    } finally { busy = false; load(); }
  } }, 'Sync now');
  const el = h('div', { class: 'status' }, dot, h('div', { class: 'st-text' }, title, sub), btn);
  let lastState = {};
  function paint(st) {
    lastState = st || {};
    const token = !!ctx.settings.sync?.token;
    btn.disabled = busy || !token;
    sub.replaceChildren();
    if (busy) { dot.className = 'dot warn'; title.textContent = 'Syncing…'; sub.hidden = true; return; }
    if (!token) { dot.className = 'dot'; title.textContent = 'Not connected'; sub.textContent = GITHUB_CLIENT_ID ? 'Sign in with GitHub below to sync.' : 'Paste a GitHub token below to sync.'; sub.hidden = false; return; }
    if (st.lastError && (st.lastErrorAt || 0) >= (st.last || 0)) {
      dot.className = 'dot bad'; title.textContent = 'Sync failed'; sub.textContent = st.lastError; sub.hidden = false; return;
    }
    if (!st.last) { dot.className = 'dot'; title.textContent = 'Not synced yet'; sub.textContent = 'Press Sync now.'; sub.hidden = false; return; }
    dot.className = 'dot ok';
    title.textContent = `Synced ${ago(st.last)}`;
    sub.append(`${st.decks || 0} ${st.decks === 1 ? 'deck' : 'decks'} · ${st.cards || 0} cards`);
    if (st.gistUrl) sub.append(' · ', ext(st.gistUrl, 'Gist'));
    sub.hidden = false;
  }
  const load = () => chrome.storage.local.get('syncState').then(({ syncState }) => paint(syncState || {})).catch(() => paint({}));
  const onChange = (changes, area) => {
    if (!el.isConnected && el._seen) { chrome.storage.onChanged.removeListener(onChange); return; }
    if (area === 'local' && changes.syncState) paint(changes.syncState.newValue || {});
  };
  chrome.storage.onChanged.addListener(onChange);
  requestAnimationFrame(() => { el._seen = true; });
  paint({});
  load();
  return el;
}

/** Store a GitHub token where sync reads it (settings.sync.token), then sync once. */
function saveToken(ctx, v, { signedIn = false } = {}) {
  return ctx.save((x) => { x.sync = { ...(x.sync || DEFAULTS.sync), token: v }; }, { rerender: true })
    .then(() => {
      ctx.toast(signedIn ? 'Signed in to GitHub. Syncing…' : v ? 'Token saved. Syncing…' : 'Token removed.');
      if (v) syncNow().then(() => ctx.toast('Synced.', { kind: 'ok' })).catch((e) => ctx.toast(errorText(e), { kind: 'error', timeout: 8000 }));
    });
}

// "Sign in with GitHub" (device flow, lib/github-auth.js). The flow lives at module level so a
// re-render of the settings (another page saving, the panel switching tabs) shows the same code
// instead of starting over. Only shown when lib/config.js has a client id.
let flow = null; // { phase: 'starting' | 'code' | 'error', code, uri, error, ctrl, paint }

function startSignIn(ctx, paint) {
  flow?.ctrl.abort();
  const f = { phase: 'starting', code: '', uri: VERIFY_URL, error: '', ctrl: new AbortController(), paint };
  flow = f;
  const repaint = () => f.paint?.();
  signInWithCode({
    clientId: GITHUB_CLIENT_ID, signal: f.ctrl.signal,
    onCode: ({ userCode, verificationUri }) => {
      f.phase = 'code'; f.code = userCode; f.uri = verificationUri || VERIFY_URL;
      repaint();
      // Copy the code for pasting on GitHub (best effort: needs the click's user activation), and
      // open the page in a tab.
      navigator.clipboard?.writeText(userCode).then(() => { f.copied = true; repaint(); }).catch(() => {});
      openTab(f.uri);
    },
  }).then((token) => {
    if (flow !== f) return;
    flow = null;
    return saveToken(ctx, token, { signedIn: true });
  }).catch((e) => {
    if (flow !== f) return;
    if (e?.code === 'cancelled') { flow = null; repaint(); return; }
    f.phase = 'error'; f.error = errorText(e);
    repaint();
  });
  repaint();
}

function openTab(url) {
  if (globalThis.chrome?.tabs?.create) chrome.tabs.create({ url }).catch?.(() => window.open(url, '_blank', 'noopener'));
  else window.open(url, '_blank', 'noopener');
}

function signInBlock(ctx) {
  const el = h('div', { class: 'gh-signin' });
  const paint = () => {
    if (!el.isConnected && el._seen) return; // a newer render took over
    const f = flow;
    el.replaceChildren();
    if (!f) {
      const has = !!ctx.settings.sync?.token;
      el.append(row(ctx, has ? 'GitHub account' : 'Connect GitHub',
        h('button', { class: 'btn' + (has ? '' : ' primary'), type: 'button', onclick: () => startSignIn(ctx, paint) }, has ? 'Sign in again' : 'Sign in with GitHub'),
        { sub: has ? 'Signed in. Sign in again to use another account.' : 'GitHub shows a page where you type a short code. CueDeck gets access to your gists only.' }));
      return;
    }
    if (f.phase === 'starting') {
      el.append(h('div', { class: 'status' }, h('span', { class: 'dot warn' }), h('div', { class: 'st-text' }, h('div', { class: 'st-title' }, 'Asking GitHub for a code…')),
        h('button', { class: 'btn', type: 'button', onclick: () => f.ctrl.abort() }, 'Cancel')));
      return;
    }
    if (f.phase === 'error') {
      el.append(h('div', { class: 'status' }, h('span', { class: 'dot bad' }),
        h('div', { class: 'st-text' }, h('div', { class: 'st-title' }, 'Sign-in didn\'t finish'), h('div', { class: 'st-sub' }, f.error)),
        h('button', { class: 'btn', type: 'button', onclick: () => startSignIn(ctx, paint) }, 'Try again'),
        h('button', { class: 'btn icon-only', type: 'button', title: 'Close', 'aria-label': 'Close', onclick: () => { flow = null; paint(); } }, icon('x'))));
      return;
    }
    const copy = h('button', { class: 'btn', type: 'button', onclick: () => navigator.clipboard.writeText(f.code)
      .then(() => { f.copied = true; ctx.toast('Code copied.', { kind: 'ok' }); paint(); })
      .catch(() => ctx.toast('Couldn\'t copy. Type the code instead.', { kind: 'error' })) }, icon('copy', 14), f.copied ? 'Copied' : 'Copy');
    el.append(h('div', { class: 'gh-code', role: 'group', 'aria-label': 'GitHub sign-in code' },
      h('div', { class: 'gh-code-label' }, 'Enter this code on GitHub'),
      h('div', { class: 'gh-code-value', 'aria-live': 'polite' }, f.code),
      h('div', { class: 'gh-code-actions' }, copy,
        h('button', { class: 'btn', type: 'button', onclick: () => openTab(f.uri) }, icon('external', 14), 'Open github.com/login/device')),
      h('div', { class: 'status' }, h('span', { class: 'dot warn' }),
        h('div', { class: 'st-text' }, h('div', { class: 'st-sub' }, 'Waiting for you to approve on GitHub. This page updates by itself.')),
        h('button', { class: 'btn', type: 'button', onclick: () => f.ctrl.abort() }, 'Cancel'))));
  };
  if (flow) flow.paint = paint; // the newest render shows the running flow
  requestAnimationFrame(() => { el._seen = true; });
  paint();
  return el;
}

export function syncSection(ctx) {
  const y = ctx.settings.sync || DEFAULTS.sync;
  const tokenRow = row(ctx, 'GitHub token', secret(ctx, y.token, (v) => saveToken(ctx, v), 'github_pat_…'),
    { wide: true, sub: h('span', {}, 'The same token as Subling\'s sync works. To make one: ', ext(TOKEN_URL, 'new fine-grained token'), ', Account permissions → Gists: Read and write. Enter the same token in the iPhone app.') });
  // With a client id, signing in with a code is the main way; the pasted token stays under Advanced.
  const connect = GITHUB_CLIENT_ID
    ? [signInBlock(ctx), h('details', { class: 'adv' }, h('summary', {}, 'Advanced: paste a token instead'), tokenRow)]
    : [tokenRow];
  const c = card(heading(ctx, 'Phone & sync'),
    h('p', { class: 'hint' }, 'The CueDeck app for iPhone studies these decks, with spaced repetition and no Anki needed. They travel through a private gist in your own GitHub account; your study progress comes back the same way.'),
    syncStatusLine(ctx),
    h('div', { class: 'sep' }),
    ...connect,
    switchRow(ctx, 'Sync automatically', y.auto !== false, (v) => ctx.save((x) => { x.sync = { ...(x.sync || DEFAULTS.sync), auto: v }; }),
      'When the panel opens and a few seconds after cards change.'));
  return [c];
}

export function themeRow(ctx) {
  return row(ctx, 'Appearance', selectEl([['auto', 'Match system'], ['light', 'Light'], ['dark', 'Dark']], ctx.settings.ui.theme, (v) => {
    document.documentElement.dataset.theme = v;
    ctx.save((x) => { x.ui.theme = v; });
  }, { 'aria-label': 'Appearance' }), { sub: 'For the side panel and the settings page.' });
}

/** Open the settings page at a route (#design, #stt, …). */
export function openSettingsPage(route = '') {
  const url = chrome.runtime.getURL('options/options.html') + (route ? '#' + route : '');
  if (!route) return chrome.runtime.openOptionsPage();
  return chrome.tabs.create({ url });
}
