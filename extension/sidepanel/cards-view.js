import { h, icon, menu, toast, errorText, download, confirmDialog, select, trapTab, segmented } from './ui.js';
import { fmtTime, uid, sanitizeHtml, stripHtml } from '../lib/util.js';
import { addCards as ankiAdd, openDeckInBrowser } from '../lib/anki-connect.js';
import { buildApkg } from '../lib/apkg.js';
import { toAnkiTsv, toTwoColumn, toMarkdown, toJson, safeFileName, toStudyNotes, toQuizletText, toKahootXlsx, toBlooketCsv, toGimkitCsv, KAHOOT_TIME_LIMITS } from '../lib/exporters.js';
import { toQuizItems, fetchAiDistractors, arrange, KAHOOT_LIMITS } from '../lib/quiz.js';
import { clozeNumbers } from '../lib/anki-notes.js';
import { renderVisual, VISUAL_LABELS } from '../lib/visuals.js';
import { cardIssues } from '../lib/quality.js';
import { statementToCloze } from '../lib/heuristic.js';
import * as prompts from '../lib/prompts.js';
import { openReview, cardVisual } from './review.js';
import { renderMath, hasMath } from '../lib/math.js';
import { shownName } from '../lib/deck-name.js';
import { isMarginDeckId } from '../lib/phone-decks.js';
import { askRename } from './rename.js';
import { openImport } from './import-view.js';

const TYPE_LABEL = { basic: 'Q&A', cloze: 'Cloze', reversed: 'Both ways' };
// Menu labels for the rewrite prompts in lib/prompts.js (REWRITES). Unknown keys still get an item.
// Listed in this order; type changes last.
const REWRITE_LABEL = {
  fix: 'Improve wording', simpler: 'Make easier', harder: 'Make deeper', hint: 'Add a hint', example: 'Add an example', steps: 'Show the working', visual: 'Add a diagram',
  split: 'Split into smaller cards', cloze: 'Turn into cloze', reverse: 'Make it work both ways',
};
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

export function renderCards(app) {
  const set = app.set;
  const wrap = h('div', { class: 'stack' });
  if (!set || !set.cards.length) {
    wrap.append(h('section', { class: 'card empty' },
      h('div', { class: 'empty-icon' }, icon('cards', 28)),
      h('h2', {}, 'No cards yet'),
      h('p', { class: 'muted' }, app.tStatus === 'ready' ? 'Choose a focus and press "Make cards".' : 'Open a video and CueDeck reads its transcript.'),
      h('div', { class: 'row center' },
        h('button', { class: 'btn primary', onclick: () => app.go('create') }, 'Make cards'),
        h('button', { class: 'btn', onclick: () => addBlank(app) }, 'Add one by hand')),
      h('div', { class: 'row center' },
        h('button', { class: 'link small', onclick: () => openImport(app) }, icon('upload', 13), 'Import from Quizlet, Kahoot or a spreadsheet'))));
    return wrap;
  }
  wrap.append(nameBar(app));
  wrap.append(exportBar(app));
  wrap.append(toolbar(app));
  const fixes = fixOffer(app);
  if (fixes) wrap.append(fixes);
  const offer = framesOffer(app);
  if (offer) wrap.append(offer);
  const list = h('div', { class: 'cardlist', id: 'cardlist' });
  const shown = filtered(app);
  for (const c of shown) list.append(cardNode(app, c));
  wrap.append(list);
  wrap.append(h('div', { class: 'cf-empty', id: 'cardnone', hidden: shown.length > 0 },
    h('p', { class: 'muted' }, 'No cards match ', h('span', { id: 'cardnone-q' }, `"${app.cardFilter || ''}"`), '.'),
    h('button', { class: 'link small', onclick: () => { app.cardFilter = ''; app.render(); } }, 'Clear filter')));
  wrap.append(h('div', { class: 'row center' },
    h('button', { class: 'btn', onclick: () => addBlank(app) }, icon('create', 14), 'Add card'),
    h('button', { class: 'btn', title: 'Add cards from Quizlet, Kahoot, Blooket, Gimkit or a spreadsheet', onclick: () => openImport(app) }, icon('upload', 14), 'Import'),
    app.tStatus === 'ready' ? h('button', { class: 'btn', onclick: () => app.go('create') }, 'Make more') : null));
  return wrap;
}

function filtered(app) {
  const q = (app.cardFilter || '').toLowerCase();
  return app.set.cards.filter((c) => !q || stripHtml([c.front, c.back, c.hint, c.extra, c.context, (c.tags || []).join(' ')].filter(Boolean).join(' ')).toLowerCase().includes(q));
}

// Called while generating: add new cards without re-rendering the whole list.
export function appendCardNodes(app, cards) {
  const list = document.getElementById('cardlist');
  if (!list) { app.render(); return; }
  for (const c of cards) {
    const node = cardNode(app, c);
    // keep time order
    const after = [...list.children].find((n) => {
      const other = app.set.cards.find((x) => x.id === n.dataset.id);
      return other && (other.t ?? Infinity) > (c.t ?? Infinity);
    });
    list.insertBefore(node, after || null);
    node.classList.add('new');
  }
  updateCounts(app);
}

function updateCounts(app) {
  const sel = app.set.cards.filter((c) => c.selected !== false);
  const el = document.getElementById('selcount');
  const shown = app.cardFilter ? filtered(app).length : app.set.cards.length;
  const hiddenNote = shown < app.set.cards.length ? ` · ${shown} shown` : '';
  if (el) el.textContent = (sel.length === app.set.cards.length ? `All ${app.set.cards.length} selected` : `${sel.length} of ${app.set.cards.length} selected`) + hiddenNote;
  const all = document.getElementById('selall');
  if (all) { all.checked = sel.length === app.set.cards.length; all.indeterminate = sel.length > 0 && sel.length < app.set.cards.length; }
}

// The deck's name, with a pencil to rename it (sidepanel/rename.js).
function nameBar(app) {
  const name = shownName(app.set);
  return h('div', { class: 'set-head' },
    h('h2', { class: 'set-title', title: name }, name),
    h('button', { class: 'icon-btn mini set-rename', id: 'set-rename', title: 'Rename deck', 'aria-label': 'Rename deck', onclick: async () => {
      const done = await askRename(app, app.set);
      if (!done) return;
      app.render();
      document.getElementById('set-rename')?.focus();
    } }, icon('edit', 13)));
}

// ---------------- export ----------------
function exportBar(app) {
  const a = app.settings.anki;
  const deck = h('input', { type: 'text', value: app.deckName(), 'aria-label': 'Deck name', spellcheck: false, onchange: (e) => { app.set.deckName = e.target.value.trim(); app.saveSetSoon(); } });
  const tags = h('input', { type: 'text', value: app.baseTags().join(' '), 'aria-label': 'Tags', spellcheck: false, placeholder: 'none', onchange: (e) => { app.set.tags = e.target.value.split(/\s+/).filter(Boolean); app.saveSetSoon(); } });
  if (app.set.tags) tags.value = app.set.tags.join(' ');
  const onlyNew = h('input', { type: 'checkbox', checked: app.onlyNew !== false, onchange: (e) => { app.onlyNew = e.target.checked; } });
  const sent = app.set.cards.filter((c) => c.exported).length;
  const connect = a.method === 'connect';
  const sendBtn = h('button', { class: 'btn primary', onclick: () => (connect ? sendToAnki(app, sendBtn) : downloadApkg(app)) },
    icon(connect ? 'send' : 'download', 15), h('span', {}, connect ? 'Send to Anki' : 'Download .apkg'));
  deck.title = deck.value;
  deck.addEventListener('input', () => { deck.title = deck.value; });
  return h('section', { class: 'card exportbar' },
    h('div', { class: 'xb-group' },
      h('label', { class: 'xb-row' }, h('span', { class: 'xb-key' }, 'Deck'), deck),
      h('label', { class: 'xb-row tags-field' }, h('span', { class: 'xb-key' }, 'Tags'), tags)),
    h('div', { class: 'xb-actions' },
      sendBtn,
      h('button', { class: 'btn', title: 'More export options', onclick: (e) => exportMenu(app, e.currentTarget) }, 'Export', icon('down', 13)),
      h('span', { class: 'grow' }),
      h('button', { class: 'btn xb-review', 'aria-label': 'Review', title: 'Review the selected cards', onclick: () => openReview(app, selected(app)) }, icon('cards', 15), h('span', { class: 'xb-label' }, 'Review'))),
    sent ? h('label', { class: 'check small xb-skip' }, onlyNew, h('span', {}, 'Skip the ', h('span', { class: 'num' }, sent), ` card${sent === 1 ? '' : 's'} already in Anki`)) : null);
}

function selected(app) {
  return app.set.cards.filter((c) => c.selected !== false);
}

function exportCards(app) {
  let cards = selected(app);
  if (app.onlyNew !== false) cards = cards.filter((c) => !c.exported);
  return cards.filter((c) => !c._busy);
}

function tagsFor(app) {
  return app.set.tags || app.baseTags();
}

async function sendToAnki(app, btn) {
  const cards = exportCards(app);
  if (!cards.length) { toast('Nothing to send. Select cards first (or untick "Skip already sent").'); return; }
  const a = app.settings.anki;
  btn.disabled = true;
  const label = btn.querySelector(':scope > span:not(.icon)') || btn.appendChild(h('span'));
  const old = label.textContent;
  label.textContent = 'Sending…';
  try {
    const deckName = app.deckName();
    const res = await ankiAdd({
      url: a.url, key: a.key, deckName, cards, source: app.set.source, baseTags: tagsFor(app),
      includeSource: a.includeSource, includeMedia: true, noteStyle: a.noteStyle, allowDuplicates: a.allowDuplicates, design: app.settings.design,
      // Adding fields makes Anki's next AnkiWeb sync one-way, so ask first.
      confirmFields: (list) => confirmDialog(`Your CueDeck note types need new fields (${[...new Set(list.flatMap((x) => x.fields))].join(', ')}). After this, Anki asks for a one-way sync to AnkiWeb, so sync your other devices first.`, { ok: 'Update and send' }),
      onProgress: (n, t) => { label.textContent = `Sending ${n} of ${t}…`; },
    });
    const okIds = new Set(cards.filter((c) => !res.failed.some((f) => f.card === c)).map((c) => c.id));
    for (const c of app.set.cards) if (okIds.has(c.id)) c.exported = true;
    app.saveSetSoon();
    const parts = [`Added ${res.added} card${res.added === 1 ? '' : 's'} to "${deckName}".`];
    if (res.duplicates) parts.push(`${res.duplicates} already in Anki.`);
    if (res.failed.length) parts.push(`${res.failed.length} failed: ${res.failed[0].error}`);
    if (res.customised?.length) parts.push(`${res.customised.join(', ')} kept your own template edits.`);
    toast(parts.join(' '), { kind: res.failed.length ? 'error' : 'ok', timeout: 6000, action: { label: 'Show in Anki', run: () => openDeckInBrowser(a.url, a.key, deckName) } });
  } catch (e) {
    if (e.cancelled) toast('Nothing sent.');
    else toast(errorText(e), { kind: 'error', timeout: 12000, action: { label: 'Download .apkg instead', run: () => downloadApkg(app) } });
  } finally {
    btn.disabled = false;
    label.textContent = old;
    app.render();
  }
}

let sqlPromise;
function sqlJs() {
  sqlPromise ||= window.initSqlJs({ locateFile: (f) => chrome.runtime.getURL('vendor/' + f) });
  return sqlPromise;
}

async function downloadApkg(app, cards = exportCards(app)) {
  if (!cards.length) { toast('Nothing to export. Select cards first.'); return; }
  try {
    const bytes = await buildApkg({
      SQL: await sqlJs(), JSZip: window.JSZip, deckName: app.deckName(), cards, source: app.set.source,
      baseTags: tagsFor(app), includeSource: app.settings.anki.includeSource, design: app.settings.design,
    });
    download(safeFileName(app.deckName().split('::').pop()) + '.apkg', new Blob([bytes], { type: 'application/octet-stream' }));
    toast(`Saved ${cards.length} cards. Open the file to import it into Anki (desktop, AnkiDroid or AnkiMobile).`, { kind: 'ok', timeout: 7000 });
  } catch (e) {
    toast('Export failed: ' + errorText(e), { kind: 'error', timeout: 8000 });
  }
}

function exportMenu(app, anchor) {
  const name = safeFileName(app.deckName().split('::').pop());
  const cards = () => exportCards(app).length ? exportCards(app) : selected(app);
  const opt = { deckName: app.deckName(), source: app.set.source, baseTags: tagsFor(app), includeSource: app.settings.anki.includeSource, design: app.settings.design };
  const m = menu(anchor, [
    app.settings.anki.method === 'connect'
      ? { label: 'Anki package (.apkg)', hint: 'with images & audio', icon: 'download', run: () => downloadApkg(app, cards()) }
      : { label: 'Send to Anki (AnkiConnect)', icon: 'send', run: () => sendToAnki(app, anchor) },
    { label: 'Study notes (.html)', hint: 'printable, with diagrams', icon: 'text', run: () => download(name + ' (study notes).html', toStudyNotes(cards(), { title: shownName(app.set), source: app.set.source }), 'text/html') },
    { label: 'Anki text file (.txt)', hint: 'needs the CueDeck note types', icon: 'text', run: () => download(name + '.txt', toAnkiTsv(cards(), opt), 'text/plain') },
    { label: 'Two columns (Knowt, RemNote…)', icon: 'text', run: () => download(name + ' (two columns).txt', toTwoColumn(cards()), 'text/plain') },
    { label: 'Markdown', icon: 'text', run: () => download(name + '.md', toMarkdown(cards(), { title: shownName(app.set), source: app.set.source }), 'text/markdown') },
    { label: 'JSON (backup)', icon: 'text', run: () => download(name + '.json', toJson({ ...app.set, cards: cards() }), 'application/json') },
    '-',
    { label: 'Copy as text', icon: 'copy', run: () => { navigator.clipboard.writeText(toMarkdown(cards(), { title: shownName(app.set), source: app.set.source })); toast('Copied.'); } },
    '-',
    ...Object.entries(QUIZ_TOOLS).map(([id, t]) => ({ label: t.name, hint: t.ext ? '.' + t.ext : 'copy', icon: t.ext ? 'download' : 'copy', run: () => quizDialog(app, id) })),
  ]);
  // A quiet group title above the quiz tools.
  const first = [...m.querySelectorAll('.menu-item')].find((b) => b.textContent.startsWith(QUIZ_TOOLS.quizlet.name));
  first?.before(h('div', { class: 'menu-head', role: 'presentation', style: 'padding: 6px 9px 3px; font-size: 12px; font-weight: 600; color: var(--text2);' }, 'Quiz games'));
  const r = m.getBoundingClientRect();
  if (r.bottom > window.innerHeight - 8) m.style.top = Math.max(8, window.innerHeight - 8 - r.height) + 'px';
}

// ---------------- quiz games ----------------
// Multiple-choice questions for classroom games, written in each tool's own import template
// (lib/exporters.js), and term/definition text for Quizlet's Import box.
// `url` is where each site's import starts: Quizlet opens it right after copying; the file tools
// offer it once the download is saved.
const QUIZ_TOOLS = {
  quizlet: { name: 'Quizlet', mc: false, howto: 'In Quizlet: Import, paste, then Import.', url: 'https://quizlet.com/create-set' },
  kahoot: { name: 'Kahoot', ext: 'xlsx', mc: true, limits: KAHOOT_LIMITS, times: KAHOOT_TIME_LIMITS, howto: 'In Kahoot: Create → Add → Import → Import spreadsheet, then upload the file.', url: 'https://create.kahoot.it/creator' },
  blooket: { name: 'Blooket', ext: 'csv', mc: true, times: [5, 10, 20, 30, 45, 60, 90, 120, 180, 240, 300], howto: 'In Blooket: create a set, choose Spreadsheet Import on the edit page, then upload the file.', url: 'https://dashboard.blooket.com/create' },
  gimkit: { name: 'Gimkit', ext: 'csv', mc: true, howto: 'In Gimkit: New Kit → Import from Spreadsheet → Upload File.', url: 'https://www.gimkit.com/creative' },
};
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const quizPrefs = { time: 20, source: null }; // remembered while the panel is open

function quizDialog(app, toolId) {
  const tool = QUIZ_TOOLS[toolId];
  const cards = selected(app).filter((c) => !c._busy);
  if (!cards.length) { toast('Nothing to export. Select cards first.'); return; }
  const aiOk = app.settings.provider !== 'offline';
  let source = !tool.mc ? 'none' : quizPrefs.source === 'local' || !aiOk ? 'local' : 'ai';
  let time = tool.times?.includes(quizPrefs.time) ? quizPrefs.time : 20;
  let items = [];
  let job = null;
  const ctrl = new AbortController();
  const opener = document.activeElement;
  const name = safeFileName(app.deckName().split('::').pop());

  const summary = h('p', { class: 'small' });
  const skippedBox = h('div');
  const status = h('p', { class: 'small muted', 'aria-live': 'polite', hidden: true });
  const preview = h('div', { class: 'stack tight' });
  const go = h('button', { class: 'btn primary', onclick: () => run() });
  const titleId = 'quiz-title-' + toolId;

  const compute = () => {
    items = toQuizItems(cards, { distractors: source, pool: app.set.cards, limits: tool.limits || null });
    draw();
  };

  function draw() {
    const n = items.length;
    summary.replaceChildren(
      h('span', { class: 'num' }, String(n)), ` ${tool.mc ? 'question' : 'card'}${n === 1 ? '' : 's'} from `,
      h('span', { class: 'num' }, String(cards.length)), ` selected card${cards.length === 1 ? '' : 's'}.`,
      tool.limits ? ` ${tool.name} allows ${tool.limits.question} characters per question and ${tool.limits.answer} per answer.` : '');
    const sk = items.skipped || [];
    skippedBox.hidden = !sk.length;
    skippedBox.replaceChildren(sk.length ? h('details', { class: 'small' },
      h('summary', {}, `${plural(sk.length, 'card')} skipped`),
      h('ul', { style: 'margin: 6px 0 0; padding-left: 18px; display: flex; flex-direction: column; gap: 3px;' },
        sk.map((x) => h('li', {}, h('span', {}, clip(x.text, 60)), h('span', { class: 'muted' }, ` · ${x.reason}`))))) : '');
    preview.replaceChildren(...items.slice(0, 2).map((it) => previewItem(it, tool)));
    if (!n) preview.append(h('p', { class: 'small muted' }, 'No card can be turned into a question.'));
    go.disabled = !n;
    go.replaceChildren(tool.ext ? icon('download', 15) : icon('copy', 15), h('span', {}, tool.ext ? `Download .${tool.ext}` : 'Copy and open Quizlet'));
  }

  async function fetchAi() {
    if (source !== 'ai' || job) return;
    status.hidden = false;
    status.textContent = 'Writing wrong answers…';
    job = fetchAiDistractors(cards, {
      settings: app.settings, limits: tool.limits || null, signal: ctrl.signal,
      onProgress: (d, t) => { status.textContent = `Writing wrong answers… ${d} of ${t}`; },
    }).then((res) => {
      if (res.got) app.saveSetSoon();
      if (res.error) status.textContent = `Your AI service did not answer (${errorText(res.error)}). Wrong answers come from other cards in this deck instead.`;
      else status.hidden = true;
    }).catch((e) => {
      if (e?.name === 'AbortError') return;
      status.textContent = `Your AI service did not answer (${errorText(e)}). Wrong answers come from other cards in this deck instead.`;
    }).finally(() => {
      job = null;
      if (!ctrl.signal.aborted) compute();
    });
  }

  async function run() {
    if (job) {
      go.disabled = true;
      go.dataset.waiting = '1';
      await job;
      delete go.dataset.waiting;
      if (ctrl.signal.aborted) return;
    }
    if (!items.length) return;
    quizPrefs.time = time;
    if (tool.mc) quizPrefs.source = source;
    const n = items.length;
    try {
      if (toolId === 'quizlet') {
        await navigator.clipboard.writeText(toQuizletText(items));
        close();
        openUrl(tool.url);
        toast(`Copied ${plural(n, 'card')}. ${tool.howto}`, { kind: 'ok', timeout: 10000 });
        return;
      }
      if (toolId === 'kahoot') download(`${name} (Kahoot).xlsx`, new Blob([await toKahootXlsx(items, { JSZip: window.JSZip, timeLimit: time })], { type: XLSX_MIME }));
      else if (toolId === 'blooket') download(`${name} (Blooket).csv`, toBlooketCsv(items, { timeLimit: time }), 'text/csv');
      else download(`${name} (Gimkit).csv`, toGimkitCsv(items), 'text/csv');
      close();
      toast(`Saved ${plural(n, 'question')}. ${tool.howto}`, { kind: 'ok', timeout: 12000, action: { label: `Open ${tool.name}`, run: () => openUrl(tool.url) } });
    } catch (e) {
      toast('Export failed: ' + errorText(e), { kind: 'error', timeout: 8000 });
    }
  }

  const controls = [];
  if (tool.times) {
    controls.push(h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Time limit'),
      select(tool.times.map((t) => [String(t), `${t} seconds`]), String(time), (v) => { time = +v; }, { 'aria-label': 'Time limit' })));
  }
  if (tool.mc) {
    controls.push(h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'Wrong answers from'),
      aiOk ? segmented([['ai', 'Your AI service'], ['local', 'Other cards in this deck']], source, (v) => { source = v; status.hidden = true; compute(); fetchAi(); }, { small: true, label: 'Wrong answers from' })
        : h('p', { class: 'small muted' }, 'Other cards in this deck. Choose an AI service in Settings for better wrong answers.'),
      status));
  }

  const dialog = h('div', { class: 'modal wide', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': titleId },
    h('h2', { id: titleId }, `Export to ${tool.name}`),
    summary,
    skippedBox,
    ...controls,
    h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'Preview'), preview),
    tool.mc ? null : h('p', { class: 'small muted' }, tool.howto),
    h('div', { class: 'row end' },
      h('button', { class: 'link small', style: 'margin-right: auto; display: inline-flex; align-items: center; gap: 4px;', onclick: () => openUrl(tool.url) }, `Open ${tool.name}`, icon('external', 12)),
      h('button', { class: 'btn', onclick: () => close() }, 'Cancel'),
      go));
  const backdrop = h('div', { class: 'modal-backdrop', onclick: (e) => { if (e.target === backdrop) close(); } }, dialog);
  const key = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } else if (e.key === 'Tab') trapTab(e, dialog);
  };
  function close() {
    ctrl.abort();
    document.removeEventListener('keydown', key, true);
    backdrop.remove();
    if (opener?.isConnected) opener.focus?.();
  }
  document.addEventListener('keydown', key, true);
  compute();
  document.body.append(backdrop);
  go.focus();
  fetchAi();
}

function previewItem(it, tool) {
  if (!tool.mc) {
    return h('div', { class: 'note small' },
      h('div', { style: 'font-weight: 600;' }, it.question),
      h('div', { class: 'muted', style: 'margin-top: 2px;' }, it.correct));
  }
  const { options, correct } = arrange(it);
  return h('div', { class: 'note small' },
    h('div', { style: 'font-weight: 600; margin-bottom: 5px;' }, it.question),
    h('ol', { style: 'margin: 0; padding-left: 20px; display: flex; flex-direction: column; gap: 2px;' },
      options.map((o, i) => h('li', { style: i === correct ? 'font-weight: 600;' : 'color: var(--text2);' },
        o, i === correct ? h('span', { style: 'color: var(--good); margin-left: 6px; display: inline-flex; vertical-align: -2px;', 'aria-label': 'correct', title: 'Correct answer' }, icon('check', 13)) : null))));
}

const clip = (s, n) => (s.length > n ? s.slice(0, n).replace(/\s+\S*$/, '') + '…' : s);
function openUrl(url) {
  if (globalThis.chrome?.tabs?.create) chrome.tabs.create({ url });
  else window.open(url, '_blank', 'noopener');
}

// ---------------- toolbar ----------------
function toolbar(app) {
  const all = h('input', { type: 'checkbox', id: 'selall', 'aria-label': 'Select all', onchange: (e) => {
    for (const c of filtered(app)) c.selected = e.target.checked;
    app.saveSetSoon();
    app.render();
  } });
  const search = h('input', { type: 'search', placeholder: 'Filter cards', 'aria-label': 'Filter cards', value: app.cardFilter || '', class: 'grow', oninput: (e) => {
    app.cardFilter = e.target.value;
    const list = document.getElementById('cardlist');
    const ids = new Set(filtered(app).map((c) => c.id));
    for (const n of list.children) n.hidden = !ids.has(n.dataset.id);
    const none = document.getElementById('cardnone');
    if (none) { none.hidden = ids.size > 0; document.getElementById('cardnone-q').textContent = `"${app.cardFilter}"`; }
    updateCounts(app);
  } });
  const bar = h('div', { class: 'toolbar' },
    h('label', { class: 'check' }, all, h('span', { id: 'selcount', class: 'small muted num' })),
    h('div', { class: 'searchbox grow' }, icon('search', 14), search),
    h('button', { class: 'icon-btn', title: 'More', onclick: (e) => menu(e.currentTarget, [
      { label: 'Delete selected', icon: 'trash', danger: true, run: async () => {
        const ids = selected(app).map((c) => c.id);
        if (ids.length && await confirmDialog(`Delete ${ids.length} card${ids.length === 1 ? '' : 's'}?`, { ok: 'Delete', danger: true })) app.deleteCards(ids);
      } },
      { label: 'Capture frames for selected', icon: 'image', run: () => batchFrames(app) },
      { label: 'Mark selected as not sent', icon: 'refresh', run: () => { selected(app).forEach((c) => { c.exported = false; }); app.saveSetSoon(); app.render(); } },
      { label: 'Change type of selected…', icon: 'cards', run: () => {
        menu(e.target, Object.entries(TYPE_LABEL).filter(([k]) => k !== 'cloze').map(([k, v]) => ({ label: v, run: () => { selected(app).forEach((c) => { if (c.type !== 'cloze') c.type = k; }); app.saveSetSoon(); app.render(); } })));
      } },
    ]) }, icon('more')));
  setTimeout(() => updateCounts(app), 0);
  return bar;
}

async function batchFrames(app, pool = selected(app)) {
  const cards = pool.filter((c) => c.t != null && !c.image);
  if (!cards.length) { toast('No selected cards need a frame.'); return; }
  if (app.source?.frameId == null) { toast('Open the video to capture frames.', { kind: 'error' }); return; }
  let n = 0;
  for (const c of cards) {
    try {
      c.image = await captureFrame(app, c.t);
      n++;
    } catch (e) { toast(errorText(e), { kind: 'error' }); break; }
  }
  app.saveSetSoon();
  app.render();
  toast(`Added ${n} frame${n === 1 ? '' : 's'}.`, { kind: 'ok' });
}

// Many cards breaking the flashcard rules (statements on the front, wrong math, long answers):
// one button fixes them all, one by one, with the same rewrite as each card's own fix link.
// Without an AI service, statements become clozes locally.
function fixOffer(app) {
  const set = app.set;
  if (!set || set.fixOffer === 'dismissed') return null;
  const ai = app.settings.provider !== 'offline';
  const todo = () => set.cards.filter((c) => !c.qualityOk && !c._busy && cardIssues(c).some((i) => i.fix && (ai || i.code === 'statement')));
  const flagged = todo();
  const kinds = [...new Set(flagged.flatMap((c) => cardIssues(c).map((i) => i.code)))];
  // Missing working is offered from 2 cards: nobody should have to fix those one by one.
  if (flagged.length < (kinds.includes('steps') ? 2 : 3)) return null;
  const what = [kinds.includes('statement') && 'statements instead of questions', kinds.includes('math') && 'answers that may be wrong', kinds.includes('steps') && 'math without its working', (kinds.includes('long') || kinds.includes('list')) && 'long answers'].filter(Boolean);
  const onlySteps = flagged.every((c) => cardIssues(c).every((i) => i.code === 'steps'));
  const text = h('p', { class: 'small' }, onlySteps ? `${flagged.length} math cards don't show how the answer was worked out.` : `${flagged.length} cards break the flashcard rules${what.length ? ` (${what.join(', ')})` : ''}.`);
  const fix = h('button', { class: 'btn small', onclick: async () => {
    fix.disabled = true;
    let done = 0, failedInRow = 0;
    const list = todo();
    for (const c of list) {
      if (app.set !== set) break;
      text.textContent = `Fixing ${done + 1} of ${list.length}…`;
      const issue = cardIssues(c).find((i) => i.fix && (ai || i.code === 'statement'));
      if (!issue) continue;
      if (!ai) {
        const cl = statementToCloze(c);
        if (cl) { app.replaceCard(c.id, [{ ...c, ...cl, id: c.id }]); done++; } else c.qualityOk = true;
        continue;
      }
      await app.rewrite(c, issue.fix);
      if (set.cards.includes(c)) { if (++failedInRow >= 3) break; } else { failedInRow = 0; done++; }
    }
    toast(failedInRow >= 3 ? `Fixed ${done} cards, then the AI service stopped answering.` : `Fixed ${done} card${done === 1 ? '' : 's'}.`, { kind: failedInRow >= 3 ? 'error' : 'ok' });
    app.saveSetSoon();
    app.render();
  } }, onlySteps ? `Show the working on all ${flagged.length}` : `Fix ${flagged.length} cards`);
  // Most of the deck failing points at the generation, not single cards: offer a fresh build.
  const rebuild = flagged.length * 2 > set.cards.length && typeof app.rebuild === 'function'
    ? h('button', { class: 'link small', onclick: () => app.rebuild?.(set.id) }, 'Rebuild all cards instead') : null;
  const note = h('div', { class: 'note frames-offer', role: 'region', 'aria-label': 'Card checks' }, text,
    h('div', { class: 'row' }, fix, rebuild,
      h('button', { class: 'link small muted', onclick: () => { set.fixOffer = 'dismissed'; app.saveSetSoon(); note.remove(); } }, 'Not now')));
  return note;
}

// "Add the board from the video": in a lecture or math video the board or slide at each card's
// moment is worth having on the back. Offered once per set, quietly, above the card list.
const LECTURE_RE = /\b(calculus|algebra|geometry|trigonometry|precalculus|statistics|probability|physics|chemistry|math|maths|mathematics|lecture|course|lesson|class|tutorial|derivatives?|integrals?|equations?)\b/i;
function framesOffer(app) {
  const set = app.set;
  if (!set || set.framesOffer === 'dismissed' || app.source?.frameId == null) return null;
  const timed = set.cards.filter((c) => c.t != null);
  const missing = timed.filter((c) => !c.image);
  if (missing.length < 2 || missing.length * 2 <= timed.length) return null;
  const words = [set.source?.title, set.deckName, ...(set.tags || []), ...set.cards.slice(0, 40).flatMap((c) => c.tags || [])].filter(Boolean).join(' ');
  const lecture = LECTURE_RE.test(words) || set.cards.some((c) => hasMath(c.front) || hasMath(c.back) || hasMath(c.extra));
  if (!lecture) return null;
  const note = h('div', { class: 'note frames-offer', role: 'region', 'aria-label': 'Video frames' },
    h('p', { class: 'small' }, 'Add the video frame at each card\'s moment, so the board or slide is on the back.'),
    h('div', { class: 'row' },
      h('button', { class: 'btn small', onclick: async (e) => {
        e.currentTarget.disabled = true;
        await batchFrames(app, set.cards);
      } }, 'Add frames'),
      h('button', { class: 'link small muted', onclick: () => { set.framesOffer = 'dismissed'; app.saveSetSoon(); note.remove(); } }, 'Not now')));
  return note;
}

async function captureFrame(app, t) {
  const r = await app.videoOp('frame', { t, maxW: 960 });
  if (r.dataUrl) return r.dataUrl;
  if (r.tainted) {
    // The site blocks reading video pixels; take a screenshot of the visible tab instead.
    if (t != null) { await app.seek(t); await new Promise((x) => setTimeout(x, 700)); }
    const shot = await chrome.runtime.sendMessage({ type: 'capture-visible', windowId: app.windowId });
    if (!shot?.dataUrl) throw new Error(shot?.error || 'Screenshot failed.');
    return cropTo(shot.dataUrl, r.rect, app.source.frameId === 0);
  }
  throw new Error('Could not capture the frame.');
}

async function cropTo(dataUrl, rect, inTopFrame) {
  const img = new Image();
  img.src = dataUrl;
  await img.decode();
  if (!inTopFrame || !rect) return dataUrl;
  const dpr = rect.dpr || 1;
  const c = document.createElement('canvas');
  c.width = Math.round(rect.w * dpr);
  c.height = Math.round(rect.h * dpr);
  c.getContext('2d').drawImage(img, rect.x * dpr, rect.y * dpr, c.width, c.height, 0, 0, c.width, c.height);
  return c.toDataURL('image/jpeg', 0.82);
}

// ---------------- one card ----------------
// Cloze deletions read as highlighted words while the field isn't being edited; the raw
// {{c1::…}} markup comes back on focus.
const CLOZE_RE = /\{\{c\d+::([\s\S]*?)(?:::([\s\S]*?))?\}\}/g;
function clozeDisplay(html) {
  return html.replace(CLOZE_RE, (_, ans, hint) => `<span class="cz">${ans}</span>${hint ? `<span class="cz-hint"> (${hint})</span>` : ''}`);
}

function editable(cls, html, placeholder, onChange, { display } = {}) {
  const el = h('div', { class: 'ed ' + cls, contentEditable: 'true', 'data-placeholder': placeholder, spellcheck: true, role: 'textbox', 'aria-label': placeholder });
  // Card text can come from an imported file or the sync file (another device): only the
  // allowed formatting reaches innerHTML.
  let raw = sanitizeHtml(html || '');
  // The pretty view (cloze highlights, rendered math) is only shown while the field isn't being
  // edited; on focus the raw text ({{c1::…}}, LaTeX) comes back so it can be edited.
  let prettyShown = false;
  const pretty = () => {
    const out = display && raw && document.activeElement !== el ? display(raw) : raw;
    prettyShown = out !== raw;
    return out;
  };
  el.innerHTML = pretty();
  if (display) {
    el.addEventListener('focus', () => {
      if (!prettyShown) return;
      prettyShown = false;
      el.innerHTML = raw;
      const r = document.createRange();
      r.selectNodeContents(el);
      r.collapse(false);
      const sel = getSelection();
      sel.removeAllRanges();
      sel.addRange(r);
    });
    el.addEventListener('blur', () => { el.innerHTML = pretty(); });
  }
  el.addEventListener('input', () => { raw = sanitizeHtml(el.innerHTML.replace(/<div><br><\/div>/g, '<br>')); onChange(raw); });
  el.addEventListener('paste', (e) => {
    e.preventDefault();
    const text = e.clipboardData.getData('text/plain');
    document.execCommand('insertText', false, text);
  });
  return el;
}

function cardNode(app, c) {
  const save = () => app.saveSetSoon();
  const redraw = () => node.replaceWith(cardNode(app, c));
  const check = h('input', { type: 'checkbox', checked: c.selected !== false, 'aria-label': 'Include this card', onchange: (e) => { c.selected = e.target.checked; node.classList.toggle('off', !e.target.checked); save(); updateCounts(app); } });
  const typeSel = select(Object.entries(TYPE_LABEL), c.type, (v) => {
    if (v === 'cloze' && !/\{\{c\d+::/.test(c.front)) {
      c.front = c.back ? `${stripHtml(c.front)} {{c1::${c.back}}}` : `{{c1::${c.front}}}`;
      c.back = '';
    } else if (c.type === 'cloze' && v !== 'cloze') {
      const ans = (c.front.match(/\{\{c\d+::(.*?)(::.*?)?\}\}/) || [])[1] || '';
      c.front = c.front.replace(/\{\{c\d+::(.*?)(::.*?)?\}\}/g, '____');
      c.back = ans || c.back;
    }
    c.type = v;
    save();
    redraw();
  }, { class: 'type-sel', 'aria-label': 'Card type' });
  const front = editable('front', c.front, c.type === 'cloze' ? 'Text with {{c1::deletion}}' : 'Question', (v) => { c.front = v; save(); }, { display: c.type === 'cloze' ? (s) => renderMath(clozeDisplay(s)) : renderMath });
  const back = editable('back', c.back, c.type === 'cloze' ? 'Note (optional)' : 'Answer', (v) => { c.back = v; save(); }, { display: renderMath });
  const hint = editable('hint', c.hint, 'Hint (optional)', (v) => { c.hint = v; save(); }, { display: renderMath });
  const extra = editable('extra', c.extra, 'Explanation or example (optional)', (v) => { c.extra = v; save(); }, { display: renderMath });
  front.addEventListener('keydown', (e) => {
    // Cmd/Ctrl+Shift+C: wrap the selection in a cloze deletion, like Anki.
    if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'c') {
      e.preventDefault();
      const sel = String(getSelection());
      if (!sel) return;
      const n = Math.max(0, ...[...c.front.matchAll(/\{\{c(\d+)::/g)].map((m) => +m[1])) + 1;
      document.execCommand('insertText', false, `{{c${n}::${sel}}}`);
      if (c.type !== 'cloze') { c.type = 'cloze'; typeSel.value = 'cloze'; }
    }
  });
  const media = h('div', { class: 'media' });
  if (c.image) {
    media.append(h('div', { class: 'thumb' }, h('img', { src: c.image, alt: c.t != null ? 'Video frame' : 'Picture from the page' }),
      h('button', { class: 'icon-btn mini', title: 'Remove image', onclick: () => { c.image = null; delete c.imageSide; save(); redraw(); } }, icon('x', 12))));
    if (c.type !== 'cloze') {
      media.append(h('label', { class: 'small muted row tight' },
        h('input', { type: 'checkbox', checked: c.imageSide === 'front', onchange: (e) => { if (e.target.checked) c.imageSide = 'front'; else delete c.imageSide; save(); } }),
        'Show with the question'));
    }
  }
  // A document's pictures not on this card yet: one tap puts one on it.
  const pics = (app.set?.figures || []).filter((f) => f.image && f.image !== c.image && (c.page == null || f.page === c.page));
  if (!c.image && pics.length) {
    media.append(h('div', { class: 'row wrap tight' }, h('span', { class: 'small muted' }, 'Add a picture:'),
      ...pics.slice(0, 6).map((f) => h('button', { class: 'pic-pick', type: 'button', title: f.label || `Picture on page ${f.page}`, 'aria-label': `Add the picture from page ${f.page}${f.label ? `: ${f.label}` : ''}`,
        onclick: () => { c.image = f.image; if (c.type !== 'cloze') c.imageSide = 'front'; save(); redraw(); } },
      h('img', { src: f.image, alt: '' })))));
  }
  if (c.audio) media.append(h('div', { class: 'row' }, h('audio', { src: c.audio, controls: true, preload: 'none' }),
    h('button', { class: 'icon-btn mini', title: 'Remove audio', onclick: () => { c.audio = null; save(); redraw(); } }, icon('x', 12))));
  const tags = h('input', { class: 'tags', value: (c.tags || []).join(' '), placeholder: 'Add tags', 'aria-label': 'Card tags', spellcheck: false, onchange: (e) => { c.tags = e.target.value.split(/\s+/).filter(Boolean); save(); } });

  const node = h('article', { class: 'cardrow' + (c._busy ? ' busy' : '') + (c.exported ? ' sent' : '') + (c.selected === false ? ' off' : ''), 'data-id': c.id, 'data-type': c.type },
    h('div', { class: 'cr-top' },
      check,
      typeSel,
      c.t != null ? h('button', { class: 'chip time', title: 'Play from here', onclick: () => app.seek(c.t) }, icon('play', 10), h('span', { class: 'num' }, fmtTime(c.t))) : null,
      c.exported ? h('span', { class: 'chip sent' }, icon('check', 11), 'In Anki') : null,
      h('span', { class: 'grow' }),
      // aria-label keeps the accessible name clear of "Review" (the e2e suite clicks the Review button by name).
      h('button', { class: 'icon-btn', title: 'Preview', 'aria-label': 'Show as Anki card', onclick: () => openPreview(app, c) }, icon('eye', 16)),
      h('button', { class: 'icon-btn', title: 'Card actions', onclick: (e) => cardMenu(app, c, e.currentTarget, node) }, icon('more'))),
    front,
    c.type === 'cloze' ? null : h('div', { class: 'cr-sep', 'aria-hidden': 'true' }),
    c.type === 'cloze' && !c.back ? null : back,
    c.type === 'cloze' && !c.back ? h('button', { class: 'link small addnote', onclick: (e) => { e.currentTarget.replaceWith(back); back.focus(); } }, 'Add a note') : null,
    h('div', { class: 'hintrow' }, h('span', { class: 'hint-label' }, 'Hint'), hint),
    extra,
    diagramNode(app, c, redraw),
    qualityNode(app, c, redraw),
    contextNode(app, c, redraw),
    media.childNodes.length ? media : null,
    tags,
    c._busy ? h('div', { class: 'busy-veil' }, h('span', { class: 'spinner' }), 'Rewriting…') : null,
  );
  return node;
}

// Notes on cards that break the flashcard rules, each with a one-click fix.
function qualityNode(app, c, redraw) {
  const issues = cardIssues(c);
  if (!issues.length || c._busy) return null;
  const ai = app.settings.provider !== 'offline';
  return h('div', { class: 'qa-notes' }, issues.map((it) => h('div', { class: 'qa-note', 'data-code': it.code },
    h('span', { class: 'qa-dot', 'aria-hidden': 'true' }),
    h('span', { class: 'qa-text' }, it.text),
    ai && it.fix ? h('button', { class: 'link small', onclick: () => app.rewrite(c, it.fix) }, it.fixLabel) : null,
    h('button', { class: 'link small muted', title: 'Keep the card as it is', onclick: () => { c.qualityOk = true; app.saveSetSoon(); redraw(); } }, 'Keep'))));
}

// The card's diagram, drawn the way Anki will show it.
// cardVisual: the stored diagram, or a graph drawn locally from the card's function.
function diagramNode(app, c, redraw) {
  const vis = cardVisual(c);
  if (!vis) return null;
  const html = renderVisual(vis);
  if (!html) return null;
  const art = h('div', { class: 'dg-art' });
  art.innerHTML = html; // our own SVG: escaped text, no script, no links
  return h('figure', { class: 'dg' },
    h('figcaption', { class: 'dg-head' },
      icon('chart', 13),
      h('span', {}, VISUAL_LABELS[vis.kind] || 'Diagram'),
      h('span', { class: 'grow' }),
      app.settings.provider !== 'offline' ? h('button', { class: 'link small', title: 'Ask the AI for a different diagram', onclick: () => app.rewrite(c, 'visual') }, 'Redo') : null,
      h('button', { class: 'icon-btn mini', title: 'Remove diagram', 'aria-label': 'Remove diagram', onclick: () => { c.visual = { kind: 'none' }; app.saveSetSoon(); redraw(); } }, icon('x', 11))),
    art);
}

// The transcript excerpt around the card's moment: a quiet, read-only quote.
function contextNode(app, c, redraw) {
  const text = (c.context || '').trim();
  if (!text) return null;
  const long = text.length > 110;
  const body = h('p', { class: 'ctx-text' + (long ? ' clamp' : '') }, text);
  const more = long ? h('button', { class: 'link small ctx-more', 'aria-expanded': 'false', onclick: () => {
    const open = body.classList.toggle('clamp') === false;
    more.textContent = open ? 'Less' : 'More';
    more.setAttribute('aria-expanded', String(open));
  } }, 'More') : null;
  return h('figure', { class: 'ctx' },
    h('figcaption', { class: 'ctx-head' },
      h('span', {}, c.page != null && c.t == null ? 'From the document' : isMarginDeckId(c.id) ? 'From the recording' : 'From the video', c.t != null ? h('span', { class: 'num' }, ' · ' + fmtTime(c.t)) : c.page != null ? h('span', { class: 'num' }, ' · p. ' + c.page) : null),
      h('span', { class: 'grow' }),
      more,
      h('button', { class: 'icon-btn mini', title: 'Remove context', onclick: () => { c.context = ''; app.saveSetSoon(); redraw(); } }, icon('x', 11))),
    body);
}

function cardMenu(app, c, anchor, node) {
  const hasVideo = app.source?.frameId != null && c.t != null;
  const ai = app.settings.provider !== 'offline';
  const order = Object.keys(REWRITE_LABEL);
  const rank = (k) => (order.includes(k) ? order.indexOf(k) : order.length);
  const rewrites = ai ? Object.keys(prompts.REWRITES || {})
    .filter((k) => !(k === 'cloze' && c.type === 'cloze') && !(k === 'reverse' && c.type === 'reversed'))
    .sort((a, b) => rank(a) - rank(b))
    .map((k) => ({
      label: k === 'hint' && (c.hint || '').trim() ? 'Rewrite the hint' : k === 'visual' && cardVisual(c) ? 'Redo the diagram' : prompts.REWRITE_LABELS?.[k] || REWRITE_LABEL[k] || k[0].toUpperCase() + k.slice(1),
      run: () => app.rewrite(c, k),
    })) : [];
  menu(anchor, [
    { label: 'Preview as Anki card', icon: 'eye', run: () => openPreview(app, c) },
    '-',
    hasVideo ? { label: 'Capture video frame', icon: 'image', run: async () => {
      try { c.image = await captureFrame(app, c.t); app.saveSetSoon(); node.replaceWith(cardNode(app, c)); } catch (e) { toast(errorText(e), { kind: 'error' }); }
    } } : null,
    app.source?.frameId != null ? { label: 'Capture frame at current time', icon: 'image', run: async () => {
      try { c.image = await captureFrame(app, null); app.saveSetSoon(); node.replaceWith(cardNode(app, c)); } catch (e) { toast(errorText(e), { kind: 'error' }); }
    } } : null,
    hasVideo ? { label: 'Record audio clip', hint: 'plays ~8 s', icon: 'mic', run: () => recordClip(app, c, node) } : null,
    app.source?.frameId != null ? '-' : null,
    ...rewrites,
    rewrites.length ? '-' : null,
    { label: 'Duplicate', icon: 'copy', run: () => {
      const i = app.set.cards.indexOf(c);
      app.set.cards.splice(i + 1, 0, { ...c, id: uid(), exported: false });
      app.saveSetSoon(); app.render();
    } },
    { label: 'Delete', icon: 'trash', danger: true, run: () => app.deleteCards([c.id]) },
  ]);
}

// ---------------- preview as Anki card ----------------
function panelIsDark() {
  const t = document.documentElement.dataset.theme;
  return t === 'dark' || (t !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches);
}

// Anki card numbers for one note: cloze = one card per deletion, both ways = two cards.
function ordsFor(c) {
  if (c.type === 'cloze') { const n = clozeNumbers(c.front || ''); return (n.length ? n : [1]).map((x) => [x - 1, `c${x}`]); }
  if (c.type === 'reversed') return [[0, 'Forward'], [1, 'Reverse']];
  return [[0, '']];
}

const pv = { night: null, width: 'phone' }; // remembered while the panel is open

export async function openPreview(app, card) {
  const opener = document.activeElement;
  let render = null;
  try { render = await import('../lib/anki-render.js'); } catch { render = null; }
  const list = filtered(app);
  let i = Math.max(0, list.indexOf(card));
  let side = 'front';
  let ord = 0;
  if (pv.night == null) pv.night = panelIsDark();

  const frame = h('iframe', { class: 'pv-frame', title: 'Card preview', tabindex: '-1' });
  const scaler = h('div', { class: 'pv-scaler' }, frame);
  const stage = h('div', { class: 'pv-stage' }, scaler);
  const shell = h('div', { class: 'pv-shell' }, stage);
  const pos = h('span', { class: 'pv-pos num small muted' });
  const ordBox = h('div', { class: 'pv-ords' });
  const prev = h('button', { class: 'icon-btn', title: 'Previous card (←)', onclick: () => step(-1) }, h('span', { class: 'icon flip' }, icon('chevron', 16)));
  const next = h('button', { class: 'icon-btn', title: 'Next card (→)', onclick: () => step(1) }, icon('chevron', 16));
  const flipBtn = h('button', { class: 'btn primary pv-flip', onclick: () => flip() });
  const note = h('p', { class: 'pv-note small muted', hidden: true });

  const themeSeg = segmentedLocal([['light', 'Light'], ['dark', 'Dark']], pv.night ? 'dark' : 'light', (v) => { pv.night = v === 'dark'; draw(); }, 'Card colours');
  const widthSeg = segmentedLocal([['phone', 'Phone'], ['desktop', 'Desktop']], pv.width, (v) => { pv.width = v; draw(); }, 'Screen width');

  const dialog = h('div', { class: 'pv', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Card preview', tabindex: '-1' },
    h('header', { class: 'pv-head' },
      h('div', { class: 'pv-title' }, h('h2', {}, 'Anki preview'), pos),
      h('span', { class: 'grow' }),
      prev, next,
      h('button', { class: 'icon-btn', title: 'Close (Esc)', onclick: close }, icon('x'))),
    h('div', { class: 'pv-controls' }, themeSeg, widthSeg, ordBox),
    shell,
    note,
    h('footer', { class: 'pv-foot' },
      h('button', { class: 'link small', onclick: () => chrome.tabs.create({ url: chrome.runtime.getURL('options/options.html#design') }) }, 'Change card design'),
      h('span', { class: 'grow' }),
      flipBtn));
  const backdrop = h('div', { class: 'modal-backdrop pv-backdrop', onclick: (e) => { if (e.target === backdrop) close(); } }, dialog);

  // Scale the card to the stage: "Desktop" renders at desktop width and shrinks to fit.
  const fit = () => {
    const natural = pv.width === 'desktop' ? 720 : 375;
    const avail = shell.clientWidth;
    const scale = Math.min(1, avail / natural);
    frame.style.width = natural + 'px';
    scaler.style.transform = scale < 1 ? `scale(${scale})` : '';
    stage.style.width = Math.round(natural * scale) + 'px';
    stage.style.height = Math.round((frame.offsetHeight || 200) * scale) + 'px';
  };
  const ro = new ResizeObserver(fit);
  ro.observe(frame);
  ro.observe(shell);

  async function draw() {
    const c = list[i];
    const ords = ordsFor(c);
    if (!ords.some(([o]) => o === ord)) ord = ords[0][0];
    pos.textContent = list.length > 1 ? `${i + 1} of ${list.length}` : '';
    prev.disabled = i === 0;
    next.disabled = i === list.length - 1;
    ordBox.replaceChildren(ords.length > 1 ? segmentedLocal(ords.map(([o, l]) => [String(o), l]), String(ord), (v) => { ord = +v; side = 'front'; draw(); }, 'Card') : null);
    flipBtn.replaceChildren(side === 'front' ? 'Show answer' : 'Show question', h('kbd', {}, 'Space'));
    shell.dataset.width = pv.width;
    shell.classList.toggle('night', pv.night);
    if (!render?.previewInto) {
      note.hidden = false;
      note.textContent = 'The Anki preview is not available in this version.';
      shell.hidden = true;
      return;
    }
    fit();
    try {
      await render.previewInto(frame, { card: c, source: app.set?.source, design: app.settings.design, side, ord, night: pv.night, deck: app.deckName() });
      note.hidden = true;
    } catch (e) {
      note.hidden = false;
      note.textContent = 'Could not draw the card: ' + errorText(e);
    }
    fit();
  }
  function flip() { side = side === 'front' ? 'back' : 'front'; draw(); }
  function step(d) {
    const j = i + d;
    if (j < 0 || j >= list.length) return;
    i = j; side = 'front'; ord = 0; draw();
  }
  function key(e) {
    if (e.key === 'Tab') { trapTab(e, dialog); return; }
    if (e.target.closest?.('input, textarea, [contenteditable="true"]')) return;
    if (e.key === 'Escape') { e.stopPropagation(); close(); }
    else if (e.key === ' ' || e.key === 'Enter') { if (e.target.closest?.('button') && e.key === 'Enter') return; e.preventDefault(); flip(); }
    else if (e.key === 'ArrowLeft') step(-1);
    else if (e.key === 'ArrowRight') step(1);
  }
  function close() { ro.disconnect(); document.removeEventListener('keydown', key, true); backdrop.remove(); if (opener?.isConnected) opener.focus(); }
  document.addEventListener('keydown', key, true);
  document.body.append(backdrop);
  dialog.focus();
  draw();
}

// A segmented control (ui.js has one; this one also syncs aria-checked when redrawn).
function segmentedLocal(options, value, onChange, label) {
  const wrap = h('div', { class: 'seg small', role: 'radiogroup', 'aria-label': label });
  for (const [val, text] of options) {
    const b = h('button', {
      type: 'button', class: 'seg-btn' + (val === value ? ' on' : ''), role: 'radio', 'aria-checked': String(val === value),
      onclick: () => {
        for (const x of wrap.children) { const on = x === b; x.classList.toggle('on', on); x.setAttribute('aria-checked', String(on)); }
        onChange(val);
      },
    }, text);
    wrap.append(b);
  }
  return wrap;
}

async function recordClip(app, c, node) {
  const seg = app.transcript?.segs?.find((s) => s.start != null && s.start >= c.t - 0.5) || null;
  const start = c.t;
  const end = Math.min(start + 12, Math.max(start + 4, (seg?.end ?? start + 8) + 0.4));
  toast('Recording the clip… the video plays briefly.');
  try {
    const r = await app.videoOp('clip', { start, end });
    if (r.error) throw new Error(r.error);
    c.audio = r.dataUrl;
    app.saveSetSoon();
    node.replaceWith(cardNode(app, c));
  } catch (e) {
    toast(errorText(e), { kind: 'error' });
  }
}

function addBlank(app) {
  const c = { id: uid(), type: 'basic', front: '', back: '', hint: '', extra: '', context: '', t: app.video?.currentTime ?? null, tags: [], selected: true };
  app.set.cards.unshift(c);
  app.saveSetSoon();
  app.go('cards');
  setTimeout(() => document.querySelector(`[data-id="${c.id}"] .front`)?.focus(), 30);
}
