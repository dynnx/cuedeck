// The Library's "On your iPhone" section (docs/PLAN-1.4-easier.md, item 4): decks made on the
// iPhone, as the last sync saw them, read-only. Each can be exported (Anki, quiz games) with the
// same exporters as the Cards view, or moved to the library as a normal set.
import { h, icon, menu, toast, errorText, download, confirmDialog } from './ui.js';
import { buildApkg } from '../lib/apkg.js';
import { toAnkiTsv, toQuizletText, toKahootXlsx, toBlooketCsv, toGimkitCsv, safeFileName } from '../lib/exporters.js';
import { toQuizItems, KAHOOT_LIMITS } from '../lib/quiz.js';
import { PHONE_DECKS_KEY, deckToSet, isMarginDeckId } from '../lib/phone-decks.js';
import { moveToLibrary, getSet } from '../lib/db.js';
import { defaultDeckName } from '../lib/sync.js';

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const plural = (n, w) => `${n.toLocaleString()} ${w}${n === 1 ? '' : 's'}`;

export async function loadPhoneDecks() {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return [];
  const got = await chrome.storage.local.get(PHONE_DECKS_KEY);
  return Array.isArray(got[PHONE_DECKS_KEY]) ? got[PHONE_DECKS_KEY] : [];
}

async function forgetPhoneDeck(id) {
  const list = await loadPhoneDecks();
  await chrome.storage.local.set({ [PHONE_DECKS_KEY]: list.filter((d) => d.id !== id) });
}

/** The section, or null when the last sync found no phone decks. */
export function phoneSection(app, decks, q = '') {
  if (!decks.length) return null;
  const shown = decks.filter((d) => !q || `${d.title} ${d.deck}`.toLowerCase().includes(q));
  return h('section', { class: 'card liblist phone-decks', 'aria-label': 'On your iPhone' },
    h('div', { class: 'phone-head' },
      h('h3', {}, 'On your iPhone'),
      h('span', { class: 'small muted' }, 'Made on the phone. Read-only here until moved to the library.')),
    shown.length ? shown.map((d) => phoneRow(app, d)) : h('div', { class: 'lib-empty' }, 'No phone decks match.'));
}

function phoneRow(app, d) {
  const n = d.cards?.length || 0;
  const when = d.updated ? new Date(d.updated).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : '';
  const kind = isMarginDeckId(d.id) ? 'Margin' : d.source?.kind === 'pdf' ? 'PDF' : 'iPhone';
  const open = (e) => phoneMenu(app, d, e.currentTarget);
  return h('div', { class: 'librow' },
    h('button', { class: 'lib-main', onclick: open, 'aria-haspopup': 'menu' },
      h('span', { class: 'lib-text' },
        h('span', { class: 'lib-title', title: d.title || 'Untitled' }, d.title || 'Untitled'),
        h('span', { class: 'lib-sub' }, [kind, when].filter(Boolean).join(' · '))),
      h('span', { class: 'lib-n' }, h('b', {}, n.toLocaleString()), h('span', {}, n === 1 ? 'card' : 'cards'))),
    h('button', { class: 'icon-btn', title: 'Export or move', 'aria-label': 'Export or move this phone deck', onclick: open }, icon('more')));
}

function phoneMenu(app, d, anchor) {
  const m = menu(anchor, [
    { label: 'Move to library', icon: 'library', run: () => move(app, d) },
    '-',
    { label: 'Anki package (.apkg)', hint: 'with pictures', icon: 'download', run: () => apkg(app, d) },
    { label: 'Anki text file (.txt)', hint: 'needs the CueDeck note types', icon: 'text', run: () => download(fileBase(app, d) + '.txt', toAnkiTsv(cardsOf(d), exportOpts(app, d)), 'text/plain') },
    '-',
    { label: 'Quizlet', hint: 'copy', icon: 'copy', run: () => quiz(app, d, 'quizlet') },
    { label: 'Kahoot', hint: '.xlsx', icon: 'download', run: () => quiz(app, d, 'kahoot') },
    { label: 'Blooket', hint: '.csv', icon: 'download', run: () => quiz(app, d, 'blooket') },
    { label: 'Gimkit', hint: '.csv', icon: 'download', run: () => quiz(app, d, 'gimkit') },
  ]);
  const first = [...m.querySelectorAll('.menu-item')].find((b) => b.textContent.startsWith('Quizlet'));
  first?.before(h('div', { class: 'menu-head', role: 'presentation' }, 'Quiz games'));
  const r = m.getBoundingClientRect();
  if (r.bottom > window.innerHeight - 8) m.style.top = Math.max(8, window.innerHeight - 8 - r.height) + 'px';
}

const cardsOf = (d) => (d.cards || []).filter((c) => c && c.id && (c.front || c.back));
const deckNameOf = (app, d) => d.deck || defaultDeckName({ source: d.source, createdAt: d.updated }, app.settings.anki.deck);
const fileBase = (app, d) => safeFileName(deckNameOf(app, d).split('::').pop());
const exportOpts = (app, d) => ({
  deckName: deckNameOf(app, d), source: d.source || {}, baseTags: app.settings.anki.tags.split(/[\s,]+/).filter(Boolean),
  includeSource: app.settings.anki.includeSource, design: app.settings.design,
});

let sqlPromise;
const sqlJs = () => (sqlPromise ||= window.initSqlJs({ locateFile: (f) => chrome.runtime.getURL('vendor/' + f) }));

async function apkg(app, d) {
  const cards = cardsOf(d);
  if (!cards.length) { toast('This deck has no cards to export.'); return; }
  try {
    const bytes = await buildApkg({ SQL: await sqlJs(), JSZip: window.JSZip, cards, ...exportOpts(app, d) });
    download(fileBase(app, d) + '.apkg', new Blob([bytes], { type: 'application/octet-stream' }));
    toast(`Saved ${plural(cards.length, 'card')}. Open the file to import it into Anki.`, { kind: 'ok', timeout: 7000 });
  } catch (e) {
    toast('Export failed: ' + errorText(e), { kind: 'error', timeout: 8000 });
  }
}

// Quiz games with wrong answers from the deck's other cards (no AI call for a read-only deck;
// move it to the library for the full quiz dialog).
async function quiz(app, d, tool) {
  const cards = cardsOf(d);
  const items = toQuizItems(cards, { distractors: tool === 'quizlet' ? 'none' : 'local', pool: cards, limits: tool === 'kahoot' ? KAHOOT_LIMITS : null });
  if (!items.length) { toast('No card in this deck can be turned into a question.'); return; }
  const name = fileBase(app, d);
  const skipped = items.skipped?.length ? ` ${plural(items.skipped.length, 'card')} skipped.` : '';
  try {
    if (tool === 'quizlet') {
      await navigator.clipboard.writeText(toQuizletText(items));
      toast(`Copied ${plural(items.length, 'card')}.${skipped} In Quizlet: Create → Flashcard set → Import, then paste.`, {
        kind: 'ok', timeout: 10000, action: { label: 'Open Quizlet', run: () => chrome.tabs.create({ url: 'https://quizlet.com/create-set' }) },
      });
      return;
    }
    if (tool === 'kahoot') download(`${name} (Kahoot).xlsx`, new Blob([await toKahootXlsx(items, { JSZip: window.JSZip, timeLimit: 20 })], { type: XLSX_MIME }));
    else if (tool === 'blooket') download(`${name} (Blooket).csv`, toBlooketCsv(items, { timeLimit: 20 }), 'text/csv');
    else download(`${name} (Gimkit).csv`, toGimkitCsv(items), 'text/csv');
    toast(`Saved ${plural(items.length, 'question')}.${skipped}`, { kind: 'ok', timeout: 7000 });
  } catch (e) {
    toast('Export failed: ' + errorText(e), { kind: 'error', timeout: 8000 });
  }
}

async function move(app, d) {
  const set = deckToSet(d);
  if (await getSet(set.id).catch(() => null)) {
    toast('This deck is already in your library.');
    await forgetPhoneDeck(d.id).catch(() => {});
    app.render();
    return;
  }
  const n = set.cards.length;
  const ok = await confirmDialog(`Move "${d.title || 'Untitled'}" to your library? Its ${plural(n, 'card')} keep their study progress, and the phone lists it with your other decks after the next sync.`, { ok: 'Move' });
  if (!ok) return;
  try {
    await moveToLibrary(set, d.id);
    await forgetPhoneDeck(d.id).catch(() => {});
    toast(`Moved to your library: ${plural(n, 'card')}.`, { kind: 'ok', action: { label: 'Open', run: () => app.openSet(set.id) } });
    app.render();
  } catch (e) {
    toast(errorText(e), { kind: 'error' });
  }
}
