// CueDeck settings page (opens in a tab). Pages are switched by the URL hash; each page is built
// from the shared builders in ../settings/sections.js, the same code the side panel uses.
import { h, icon, segmented, confirmDialog, download, errorText, keys, isMac, commandKeys, fillShortcuts } from '../sidepanel/ui.js';
import {
  aiSection, ankiSection, ankiSetupSteps, ankiStatusLine, cardsSection, designSection, sttSection, liveSection,
  syncSection, themeRow, card, row,
} from '../settings/sections.js';
import * as AnkiConnect from '../lib/anki-connect.js';
import { ANKICONNECT_CODE } from '../lib/anki-connect.js';
import { loadSettings, saveSettings, mergeSettings, DEFAULTS } from '../lib/settings.js';
import { listSets, getSet, putSet, clearAll, changeListeners } from '../lib/db.js';
import { scheduleSync } from '../lib/sync.js';
import { fillTemplate, cleanDeckName, stripHtml, uid } from '../lib/util.js';

const ROUTES = ['welcome', 'ai', 'cards', 'design', 'anki', 'sync', 'stt', 'live', 'library', 'about'];
const TITLES = { welcome: 'Get started', ai: 'How cards are written', cards: 'Cards', design: 'Card design', anki: 'Anki', sync: 'Phone & sync', stt: 'Videos without captions', live: 'Live mode & shortcuts', library: 'Library & backup', about: 'About' };
const main = document.getElementById('main');
let settings = null;
let route = 'welcome';

// ---------------------------------------------------------------- toast (Subling style)
const toastEl = document.getElementById('toast');
let toastTimer;
function toast(msg, { timeout = 2600 } = {}) {
  toastEl.textContent = msg;
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('show'), timeout);
}

// ---------------------------------------------------------------- settings
async function save(mutate, { rerender = false } = {}) {
  mutate(settings);
  await saveSettings(settings);
  if (rerender) render();
  else if (route === 'design') schedulePreview();
}

const ctx = {
  get settings() { return settings; },
  save, rerender: () => render(), compact: false, toast,
};

// Another page (the side panel) saved settings: adopt them and redraw, but never under the cursor.
let pendingRedraw = false;
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !changes.settings || !settings) return;
  const next = mergeSettings(DEFAULTS, changes.settings.newValue || {});
  if (JSON.stringify(next) === JSON.stringify(settings)) return;
  settings = next;
  applyTheme();
  if (isEditing()) pendingRedraw = true;
  else render({ keepScroll: true });
});
const isEditing = () => { const a = document.activeElement; return a && main.contains(a) && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName); };
document.addEventListener('focusout', () => setTimeout(() => { if (pendingRedraw && !isEditing()) { pendingRedraw = false; render({ keepScroll: true }); } }, 60));

function applyTheme() { document.documentElement.dataset.theme = settings.ui.theme || 'auto'; }
const darkNow = () => settings.ui.theme === 'dark' || (settings.ui.theme !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches);

// ---------------------------------------------------------------- routing
function render({ keepScroll = false } = {}) {
  const y = window.scrollY;
  document.querySelectorAll('[data-nav]').forEach((a) => a.classList.toggle('on', a.dataset.nav === route));
  document.title = `${TITLES[route]} · CueDeck settings`;
  main.classList.toggle('wide', route === 'design');
  const page = h('section', { class: 'page cds', id: route }, PAGES[route]());
  main.replaceChildren(page);
  window.scrollTo(0, keepScroll ? y : 0);
}

function onHash() {
  const r = location.hash.slice(1);
  route = ROUTES.includes(r) ? r : 'welcome';
  if (settings) render();
}
window.addEventListener('hashchange', onHash);
changeListeners.add(() => scheduleSync());

const lead = (text) => h('p', { class: 'lead muted' }, text);
const stack = (...nodes) => h('div', { class: 'cds' }, ...nodes);
const ext = (href, text) => h('a', { href, target: '_blank', rel: 'noopener' }, text);

const commands = () => chrome.commands?.getAll ? chrome.commands.getAll() : Promise.resolve([]);

// ---------------------------------------------------------------- pages
const PAGES = {
  // ---------------- Get started
  welcome() {
    const s = settings;
    const quick = ['gemini', 'builtin', 'offline'];
    const step1 = h('li', { class: 'card' },
      h('h3', {}, h('span', { class: 'n' }, '1'), 'Choose how cards are written'),
      h('p', { class: 'muted' }, 'Google Gemini writes the best cards for free with your own key. Chrome\'s built-in AI needs no key but is slower. No AI makes simple cards and always works.'),
      segmented([['gemini', 'Gemini'], ['builtin', 'Built-in AI'], ['offline', 'No AI']], quick.includes(s.provider) ? s.provider : null,
        (v) => save((x) => { x.provider = v; }, { rerender: true }), { label: 'How cards are written' }));
    if (s.provider === 'gemini') {
      const input = h('input', { type: 'password', value: s.providers.gemini.apiKey, placeholder: 'Paste your Gemini API key', autocomplete: 'off', spellcheck: false, 'aria-label': 'Gemini API key',
        onchange: (e) => save((x) => { x.providers.gemini.apiKey = e.target.value.trim(); }).then(() => toast(e.target.value.trim() ? 'Key saved.' : 'Key removed.')) });
      step1.append(h('div', { class: 'key-row' },
        h('div', { class: 'ctl' }, input, h('button', { class: 'btn icon-only', type: 'button', title: 'Show or hide', 'aria-label': 'Show or hide', onclick: () => { input.type = input.type === 'password' ? 'text' : 'password'; } }, icon('eye'))),
        h('a', { class: 'btn', href: 'https://aistudio.google.com/apikey', target: '_blank', rel: 'noopener' }, 'Get a free key')),
      h('p', { class: 'small muted' }, 'Free, no credit card. The key is stored only on this computer.'));
    } else if (!quick.includes(s.provider)) {
      step1.append(h('p', { class: 'small muted' }, `Using ${({ openai: 'an OpenAI-compatible service', anthropic: 'Anthropic Claude' })[s.provider] || s.provider}. `, h('a', { href: '#ai' }, 'Change it')));
    }
    step1.append(h('p', { class: 'small' }, h('a', { href: '#ai' }, 'More options: OpenAI, Groq, Ollama, Claude…')));

    const step2 = h('li', { class: 'card cds' },
      h('h3', {}, h('span', { class: 'n' }, '2'), 'Connect Anki'),
      h('p', { class: 'muted' }, 'Install ', ext('https://apps.ankiweb.net', 'Anki'), ', then in Anki choose ', h('b', {}, 'Tools → Add-ons → Get Add-ons…'), ' and enter code ', h('kbd', {}, ANKICONNECT_CODE),
        ' (AnkiConnect). Restart Anki, keep it open, and press Connect. The first time, Anki asks you to allow CueDeck: choose Yes.'),
      ankiStatusLine(ctx, { primary: true, autoCheck: false }),
      h('p', { class: 'small muted' }, 'No add-on? Cards can also download as an .apkg file. ', h('a', { href: '#anki' }, 'Anki settings')));

    const tips = h('ul', { class: 'tips' },
      h('li', {}, h('b', {}, 'On YouTube'), ', press ', h('b', {}, 'Cards'), ' in the player bar. Anywhere else, click the CueDeck icon or press ', commandKeys('_execute_action'), '.'),
      h('li', {}, 'The transcript loads by itself. Pick a mode and press ', h('b', {}, 'Make cards'), '.'),
      h('li', {}, commandKeys('cards-from-last-minute'), ' makes cards from the last minute you watched.'),
      h('li', {}, 'Select text on any page, right-click and choose ', h('b', {}, 'Make flashcards from selection'), '.'),
      h('li', {}, 'In a card, select words and press ', keys(isMac ? '⌘⇧C' : 'Ctrl+Shift+C'), ' to turn them into a cloze.'));
    fillShortcuts(tips);
    const step3 = h('li', { class: 'card' },
      h('h3', {}, h('span', { class: 'n' }, '3'), 'Open a video'),
      h('p', { class: 'muted' }, 'Open a video on YouTube or any site with a player. Captions are used when the video has them; otherwise CueDeck can transcribe the audio.'),
      tips,
      h('div', { class: 'row' }, h('button', { class: 'btn primary', type: 'button', onclick: () => save((x) => { x.ui.onboarded = true; }).then(() => toast('All set. Open a video and click the CueDeck icon.')) }, 'Done')));

    return [
      h('h1', {}, 'Turn any video into Anki cards'),
      lead('CueDeck reads the transcript of the video you\'re watching and writes flashcards from it, with a link back to each moment. No limits on length or count, and no account.'),
      h('ol', { class: 'steps' }, step1, step2, step3),
      stack(card(themeRow(ctx))),
    ];
  },

  // ---------------- AI
  ai() {
    return [h('h2', {}, 'How cards are written'),
      lead('Choose the service that reads the transcript and writes the cards. Keys are stored only on this computer and sent only to the service you pick.'),
      stack(...aiSection(ctx))];
  },

  // ---------------- Cards
  cards() {
    return [h('h2', {}, 'Cards'),
      lead('Defaults for new cards. You can change any of them for one video in the panel before you press Make cards.'),
      stack(...cardsSection(ctx))];
  },

  // ---------------- Card design
  design() { return designPage(); },

  // ---------------- Anki
  anki() {
    return [h('h2', {}, 'Anki'),
      lead('Send cards straight into Anki while it\'s open, or download a file that works with every Anki app.'),
      stack(...ankiSection(ctx), ...(settings.anki.method === 'connect' ? ankiSetupSteps(ctx) : []))];
  },

  // ---------------- Phone & sync
  sync() {
    return [h('h2', {}, 'Phone & sync'),
      lead('Study your decks on iPhone in the CueDeck app. Decks go to a private gist in your GitHub account; the app keeps your progress there too.'),
      stack(...syncSection(ctx))];
  },

  // ---------------- Speech to text
  stt() {
    return [h('h2', {}, 'Videos without captions'),
      lead('When a video has no captions, CueDeck can listen and transcribe it. Captions are always used first when a video has them.'),
      stack(...sttSection(ctx),
        card(h('h3', { class: 'ch' }, 'YouTube with Gemini'),
          h('p', { class: 'hint' }, 'With a Gemini key, a YouTube video without captions can also be transcribed by Gemini directly from its link, without playing it. The panel offers this when it applies.')))];
  },

  // ---------------- Live mode & shortcuts
  live() {
    const tbody = h('tbody');
    const fixed = [
      ['Show the answer in review', keys('Space')],
      ['Again / got it, in review', h('span', {}, h('kbd', {}, '1'), ' ', h('kbd', {}, '2'))],
      ['Close review', keys('Esc')],
      ['Turn selected words into a cloze', keys(isMac ? '⌘⇧C' : 'Ctrl+Shift+C')],
    ];
    commands().then((list) => {
      const names = { _execute_action: 'Open CueDeck', 'cards-from-last-minute': 'Make cards from the last minute' };
      tbody.replaceChildren(
        ...list.map((c) => h('tr', {}, h('td', {}, names[c.name] || c.description || c.name), h('td', {}, keys(c.shortcut)))),
        ...fixed.map(([t, k]) => h('tr', {}, h('td', {}, t), h('td', {}, k))));
    });
    return [h('h2', {}, 'Live mode & shortcuts'),
      lead('Live mode writes cards every few minutes while you watch, from the part you just saw.'),
      stack(...liveSection(ctx),
        card(h('h3', { class: 'ch' }, 'Keyboard shortcuts'),
          h('table', { class: 'keys' }, tbody),
          h('div', { class: 'row' }, h('span', { class: 'grow small muted' }, 'Browser-wide shortcuts can be changed in Chrome.'),
            h('button', { class: 'btn', type: 'button', onclick: () => chrome.tabs.create({ url: 'chrome://extensions/shortcuts' }) }, 'Change shortcuts'))),
        card(h('h3', { class: 'ch' }, 'Right-click menu'),
          h('ul', { class: 'tips' },
            h('li', {}, h('b', {}, 'Make flashcards from selection'), ': selected text on any page.'),
            h('li', {}, h('b', {}, 'Make flashcards from this video'), ': the video under the pointer.'))))];
  },

  // ---------------- Library & backup
  library() { return libraryPage(); },

  // ---------------- About
  about() {
    const v = chrome.runtime.getManifest().version;
    return [h('h2', {}, 'About'),
      stack(
        card(h('div', { class: 'about-head' }, h('img', { src: '../icons/128.png', width: 48, height: 48, alt: '' }),
          h('div', {}, h('b', {}, 'CueDeck'), h('div', { class: 'small muted' }, 'Version ', h('span', { class: 'num' }, v), ' · video to Anki flashcards')))),
        card(h('h3', { class: 'ch' }, 'How it works'),
          h('ul', { class: 'about' },
            h('li', {}, h('b', {}, 'Transcript.'), ' Captions from YouTube or the page\'s own player; for videos without captions, speech-to-text in the browser or through an API.'),
            h('li', {}, h('b', {}, 'Cards.'), ' The transcript is split into sections at natural pauses, sent to the service you chose, and duplicates are removed across sections. Any length works.'),
            h('li', {}, h('b', {}, 'Anki.'), ' Notes go in through AnkiConnect or an .apkg file, with a link back to each moment and, if you like, a frame and audio clip.'))),
        card(h('h3', { class: 'ch' }, 'Privacy'),
          h('p', { class: 'small muted' }, 'CueDeck has no account, no server and no tracking. Transcripts go only to the AI service you pick (nothing at all with Chrome built-in AI or No AI). Keys, settings and your library stay on this computer, and cards go only to your own Anki. If you turn on Phone & sync, your decks also go to a private gist in your own GitHub account.')),
        card(h('h3', { class: 'ch' }, 'Credits'),
          h('ul', { class: 'about small' },
            h('li', {}, 'Card writing follows ', ext('https://www.supermemo.com/en/blog/twenty-rules-of-formulating-knowledge', 'SuperMemo\'s 20 rules of formulating knowledge'), ' and ', ext('https://andymatuschak.org/prompts/', 'Andy Matuschak\'s guide to writing good prompts'), '.'),
            h('li', {}, ext('https://github.com/huggingface/transformers.js', 'transformers.js'), ' (Apache 2.0) runs Whisper in the browser.'),
            h('li', {}, ext('https://github.com/sql-js/sql.js', 'sql.js'), ' (MIT) builds .apkg files.'),
            h('li', {}, ext('https://stuk.github.io/jszip/', 'JSZip'), ' (MIT or GPLv3) packs them.'),
            h('li', {}, ext('https://ankiweb.net/shared/info/2055492159', 'AnkiConnect'), ' and ', ext('https://apps.ankiweb.net', 'Anki'), ' are separate projects by their own authors.'))),
        card(row(ctx, 'Show the setup steps in the panel again', h('button', { class: 'btn', type: 'button', onclick: () => save((x) => { x.ui.onboarded = false; }).then(() => toast('The panel will show the setup steps next time.')) }, 'Show again'))))];
  },
};

// ---------------------------------------------------------------- Card design page
// Adding fields to a note type is a schema change in Anki: the next AnkiWeb sync must go one way.
function confirmSchemaChange(list) {
  const fields = [...new Set(list.flatMap((x) => x.fields))].join(', ');
  return confirmDialog(`CueDeck needs to add fields (${fields}) to your note types. Anki will then ask for a one-way sync to AnkiWeb, so sync your other devices first.`, { ok: 'Add fields' });
}

const pv = { i: 0, side: 'front', night: null, device: 'phone' };
let pvTimer, renderMod = null, renderErr = null;

function designPage() {
  if (pv.night == null) pv.night = darkNow();
  const grid = h('div', { class: 'design-grid' + (pv.device === 'desktop' ? ' desktop' : '') });
  const out = h('span', { class: 'apply-out' });
  const runSync = async ({ force = false } = {}) => {
    apply.disabled = true;
    out.className = 'apply-out';
    out.textContent = 'Updating…';
    try {
      if (settings.anki.method !== 'connect') throw Object.assign(new Error('apkg'), { apkg: true });
      if (typeof AnkiConnect.syncModels !== 'function') throw new Error('This version can\'t update note types yet.');
      const r = await AnkiConnect.syncModels({
        url: settings.anki.url, key: settings.anki.key, design: settings.design, force, confirmFields: confirmSchemaChange,
      });
      const up = r?.updated || [], miss = r?.missing || [], cur = r?.current || [], mine = r?.customised || [], bad = r?.failed || [];
      const parts = [];
      if (up.length) parts.push(`Updated ${up.join(', ')}.`);
      if (cur.length && !up.length) parts.push(`${cur.length === 1 ? 'Your CueDeck note type already uses' : 'Your CueDeck note types already use'} this design.`);
      if ((up.length || cur.length) && miss.length) parts.push(`${miss.join(', ')} will be created when first used.`);
      if (!up.length && !cur.length && !mine.length && !bad.length) parts.push('No CueDeck note types in Anki yet. They\'re created with this design on your first send.');
      if (bad.length) parts.push(`Couldn't update ${bad.map((f) => `${f.name} (${f.error})`).join(', ')}.`);
      out.className = 'apply-out ' + (bad.length ? 'bad' : 'ok');
      out.replaceChildren(parts.join(' '));
      if (mine.length) {
        out.append(` You edited the templates of ${mine.join(', ')} in Anki, so ${mine.length === 1 ? 'it was' : 'they were'} left as is. `,
          h('button', { class: 'link', type: 'button', onclick: async () => {
            if (await confirmDialog(`Replace your edited templates in ${mine.join(', ')} with CueDeck's design? A copy of your version is saved in Anki as "${mine[0]} (my version)".`, { ok: 'Replace' })) runSync({ force: true });
          } }, 'Replace my edits'));
      }
    } catch (e) {
      out.className = 'apply-out';
      out.textContent = e.cancelled ? 'Nothing changed.'
        : e.apkg ? 'You download .apkg files, so the design goes into your next download.'
          : /reach|refused|port|denied/i.test(e.message || '') ? 'Anki isn\'t reachable now. Changes apply automatically the next time you send cards.'
            : errorText(e);
    } finally { apply.disabled = false; }
  };
  const apply = h('button', { class: 'btn primary', type: 'button', onclick: () => runSync() }, 'Apply to my Anki note types');
  const reset = h('button', { class: 'btn', type: 'button', onclick: async () => {
    if (!(await confirmDialog('Reset the card design to the default?', { ok: 'Reset' }))) return;
    await save((x) => { x.design = structuredClone(DEFAULTS.design); }, { rerender: true });
    toast('Card design reset.');
  } }, 'Reset to default');

  const controls = h('div', { class: 'design-controls cds' }, ...designSection(ctx),
    card(h('h3', { class: 'ch' }, 'Your Anki'),
      h('p', { class: 'hint' }, 'The design is part of CueDeck\'s note types. New and existing CueDeck cards in Anki change together. Your cards\' text is never touched.'),
      h('div', { class: 'actions' }, apply, reset), out));

  // preview card
  const pick = h('select', { 'aria-label': 'Sample card', onchange: (e) => { pv.i = +e.target.value; refreshPreview(); } });
  const frame = h('div', { class: 'pv-frame' });
  const foot = h('div', { class: 'pv-foot' }, 'The preview runs the real note type. Try the buttons.');
  const segs = h('div', { class: 'pv-segs' },
    segmented([['front', 'Front'], ['back', 'Back']], pv.side, (v) => { pv.side = v; refreshPreview(); }, { label: 'Side' }),
    segmented([['light', 'Light'], ['dark', 'Dark']], pv.night ? 'dark' : 'light', (v) => { pv.night = v === 'dark'; refreshPreview(); }, { label: 'Anki theme' }),
    segmented([['phone', 'Phone'], ['desktop', 'Desktop']], pv.device, (v) => { pv.device = v; grid.classList.toggle('desktop', v === 'desktop'); refreshPreview(); }, { label: 'Width' }));
  const pvCard = h('aside', { class: 'card pv cds', 'aria-label': 'Card preview' },
    h('div', { class: 'pv-bar' }, pick, segs), h('div', { class: 'pv-stage' }, frame), foot);
  grid.append(controls, pvCard);
  designPage.els = { pick, frame, foot };
  refreshPreview();
  return [h('h2', {}, 'Card design'),
    lead('How CueDeck cards look and behave in Anki, on every device. The preview shows a card exactly as Anki will.'),
    grid];
}

function schedulePreview() { clearTimeout(pvTimer); pvTimer = setTimeout(refreshPreview, 120); }

async function refreshPreview() {
  const els = designPage.els;
  if (!els || !els.frame.isConnected && route !== 'design') return;
  if (!renderMod && !renderErr) {
    try { renderMod = await import('../lib/anki-render.js'); } catch (e) { renderErr = e; }
  }
  if (!renderMod || typeof renderMod.previewInto !== 'function' || typeof renderMod.sampleCards !== 'function') {
    els.pick.disabled = true;
    els.frame.className = 'pv-frame';
    els.frame.style.background = 'transparent';
    els.frame.style.border = '0';
    els.frame.replaceChildren(h('div', { class: 'pv-msg' }, h('b', {}, 'Preview not available yet'), 'The card renderer is missing from this build. Your settings still save and apply to Anki.'));
    return;
  }
  let sample;
  try { sample = renderMod.sampleCards(); } catch (e) { sample = { source: {}, cards: [] }; }
  const cards = sample.cards || [];
  if (els.pick.options.length !== cards.length) {
    const typeName = { basic: 'Basic', cloze: 'Cloze', reversed: 'Both ways' };
    els.pick.replaceChildren(...cards.map((c, i) => h('option', { value: i }, `${typeName[c.type] || c.type}: ${stripHtml(c.front).replace(/\{\{c\d+::(.*?)(::.*?)?\}\}/g, '$1').slice(0, 60)}`)));
  }
  pv.i = Math.min(pv.i, Math.max(0, cards.length - 1));
  els.pick.value = String(pv.i);
  const c = cards[pv.i];
  if (!c) return;
  const src = sample.source || {};
  const deck = cleanDeckName(fillTemplate(settings.anki.deck, { title: src.title || 'Sample', channel: src.channel || '', site: src.site || 'youtube.com', date: new Date().toISOString().slice(0, 10) }));
  els.frame.className = 'pv-frame' + (pv.night ? ' night' : '') + (pv.device === 'desktop' ? ' desktop' : '');
  els.frame.style.background = ''; els.frame.style.border = '';
  let iframe = els.frame.querySelector('iframe');
  if (!iframe) { iframe = h('iframe', { title: 'Card preview' }); els.frame.replaceChildren(iframe); }
  // Cloze notes have one side per cloze number; the Back of a cloze is the answer side.
  try {
    await renderMod.previewInto(iframe, { card: c, source: src, design: settings.design, side: pv.side, ord: 0, night: pv.night, deck });
  } catch (e) {
    els.frame.replaceChildren(h('div', { class: 'pv-msg' }, h('b', {}, 'The preview failed'), errorText(e)));
  }
}

// ---------------------------------------------------------------- Library & backup page
function libraryPage() {
  const nSets = h('b', {}, '…'), nCards = h('b', {}, '…'), nSent = h('b', {}, '…');
  listSets().then((sets) => {
    nSets.textContent = sets.length.toLocaleString();
    nCards.textContent = sets.reduce((n, x) => n + x.count, 0).toLocaleString();
    nSent.textContent = sets.reduce((n, x) => n + (x.exported || 0), 0).toLocaleString();
  }).catch(() => { nSets.textContent = nCards.textContent = nSent.textContent = '–'; });

  const pickFile = (accept, fn) => {
    const input = h('input', { type: 'file', accept, hidden: true, onchange: async () => {
      const f = input.files[0]; input.remove();
      if (!f) return;
      try { await fn(JSON.parse(await f.text())); } catch (e) { toast(e instanceof SyntaxError ? 'That file isn\'t valid JSON.' : errorText(e), { timeout: 5000 }); }
    } });
    document.body.append(input);
    input.click();
  };
  const stamp = () => new Date().toISOString().slice(0, 10);

  const saveBackup = async () => {
    const list = await listSets();
    const sets = [];
    for (const s of list) { const full = await getSet(s.id); if (full) sets.push(full); }
    download(`cuedeck-backup-${stamp()}.json`, JSON.stringify({ app: 'CueDeck', kind: 'backup', version: chrome.runtime.getManifest().version, savedAt: new Date().toISOString(), settings, sets }), 'application/json');
    toast(`Backup saved: ${sets.length} videos, ${sets.reduce((n, x) => n + (x.cards?.length || 0), 0)} cards.`);
  };
  const restoreBackup = () => pickFile('.json,application/json', async (data) => {
    if (data?.app !== 'CueDeck' || !Array.isArray(data.sets)) throw new Error('This isn\'t a CueDeck backup file.');
    if (!(await confirmDialog(`Restore ${data.sets.length} videos and the saved settings? Videos already in your library with the same id are replaced; others are kept.`, { ok: 'Restore' }))) return;
    for (const set of data.sets) if (Array.isArray(set?.cards)) await putSet({ ...set, id: set.id || uid(), key: set.key || 'import:' + uid() });
    if (data.settings) { settings = mergeSettings(DEFAULTS, data.settings); await saveSettings(settings); applyTheme(); }
    render();
    toast(`Restored ${data.sets.length} videos.`);
  });
  const exportSettings = () => {
    const { providers, ...rest } = settings;
    const stt = { ...rest.stt, openaiKey: '' }, anki = { ...rest.anki, key: '' };
    download(`cuedeck-settings-${stamp()}.json`, JSON.stringify({ app: 'CueDeck', kind: 'settings', settings: { ...rest, stt, anki } }, null, 2), 'application/json');
    toast('Settings exported, without keys.');
  };
  const importSettings = () => pickFile('.json,application/json', async (data) => {
    const incoming = data?.app === 'CueDeck' && data.settings ? data.settings : data;
    if (!incoming || typeof incoming !== 'object' || !('gen' in incoming || 'anki' in incoming || 'design' in incoming)) throw new Error('This isn\'t a CueDeck settings file.');
    // Keys that aren't in the file are kept.
    const keepKeys = { providers: settings.providers, sttKey: settings.stt.openaiKey, ankiKey: settings.anki.key };
    const next = mergeSettings(settings, incoming);
    if (!incoming.providers) next.providers = keepKeys.providers;
    if (!incoming.stt?.openaiKey) next.stt.openaiKey = keepKeys.sttKey;
    if (!incoming.anki?.key) next.anki.key = keepKeys.ankiKey;
    settings = next;
    await saveSettings(settings);
    applyTheme();
    render();
    toast('Settings imported.');
  });
  const clearLibrary = async () => {
    if (!(await confirmDialog('Delete every card set in CueDeck\'s library? Cards already in Anki stay there.', { ok: 'Delete all', danger: true }))) return;
    await clearAll();
    render({ keepScroll: true });
    toast('Library cleared.');
  };
  const resetSettings = async () => {
    if (!(await confirmDialog('Reset every setting to its default? Your API keys and library are kept.', { ok: 'Reset settings', danger: true }))) return;
    const next = structuredClone(DEFAULTS);
    next.providers = settings.providers;
    next.stt.openaiKey = settings.stt.openaiKey;
    next.anki.key = settings.anki.key;
    next.ui.onboarded = settings.ui.onboarded;
    settings = next;
    await saveSettings(settings);
    applyTheme();
    render({ keepScroll: true });
    toast('Settings reset.');
  };

  return [h('h2', {}, 'Library & backup'),
    lead('Everything stays in this browser. A backup file moves your settings and every saved video\'s cards to another computer.'),
    stack(
      card(h('div', { class: 'stats' },
        h('div', { class: 'stat' }, nSets, h('span', {}, 'Videos')),
        h('div', { class: 'stat' }, nCards, h('span', {}, 'Cards')),
        h('div', { class: 'stat' }, nSent, h('span', {}, 'Sent to Anki')))),
      card(h('h3', { class: 'ch' }, 'Backup'),
        h('p', { class: 'hint' }, 'One file with your settings (including keys) and your whole library, images and audio included. Keep it private.'),
        h('div', { class: 'actions' },
          h('button', { class: 'btn primary', type: 'button', onclick: () => saveBackup().catch((e) => toast(errorText(e))) }, icon('download'), 'Save backup'),
          h('button', { class: 'btn', type: 'button', onclick: restoreBackup }, icon('upload'), 'Restore backup'))),
      card(h('h3', { class: 'ch' }, 'Settings file'),
        h('p', { class: 'hint' }, 'Just the settings, without API keys. Handy for sharing a setup.'),
        h('div', { class: 'actions' },
          h('button', { class: 'btn', type: 'button', onclick: exportSettings }, 'Export settings'),
          h('button', { class: 'btn', type: 'button', onclick: importSettings }, 'Import settings'))),
      card(
        h('div', { class: 'danger-row' }, h('div', {}, h('div', {}, 'Clear library'), h('div', { class: 'small muted' }, 'Deletes every saved video and its cards from CueDeck. Anki isn\'t affected.')),
          h('button', { class: 'btn danger', type: 'button', onclick: clearLibrary }, 'Clear library')),
        h('div', { class: 'danger-row' }, h('div', {}, h('div', {}, 'Reset settings'), h('div', { class: 'small muted' }, 'Every setting back to its default. Keys and library are kept.')),
          h('button', { class: 'btn danger', type: 'button', onclick: resetSettings }, 'Reset settings'))))];
}

// ---------------------------------------------------------------- boot
(async () => {
  settings = await loadSettings();
  applyTheme();
  onHash();
})();

