import { h, icon, menu, toast, confirmDialog, download, errorText } from './ui.js';
import { listSets, deleteSet, getSet, putSet } from '../lib/db.js';
import { toJson, safeFileName } from '../lib/exporters.js';
import { uid } from '../lib/util.js';
import { mergeImport, replaceQuestion } from '../lib/import-merge.js';
import { loadPhoneDecks, phoneSection } from './phone-decks-view.js';
import { askRename } from './rename.js';
import { openImport } from './import-view.js';

export function renderLibrary(app) {
  const wrap = h('div', { class: 'stack' });
  const search = h('input', { type: 'search', placeholder: 'Search your decks', 'aria-label': 'Search your decks' });
  const count = h('span', { class: 'lib-count' });
  const list = h('section', { class: 'card liblist' }, h('div', { class: 'lib-empty' }, h('span', { class: 'spinner', style: { display: 'inline-block' } })));
  const searchBox = h('div', { class: 'search' }, icon('search', 15), search);
  wrap.append(h('section', { class: 'card' },
    h('div', { class: 'lib-head' },
      h('div', { class: 'row', style: { gap: '8px', alignItems: 'baseline' } }, h('h2', {}, 'Library'), count),
      h('button', { class: 'btn sm', title: 'Import cards', 'aria-haspopup': 'menu', onclick: (e) => menu(e.currentTarget, [
        { label: 'From Quizlet, Kahoot or a spreadsheet…', run: () => openImport(app, { newDeck: true }) },
        { label: 'CueDeck backup (.json)…', run: () => importJson(app) },
      ]) }, icon('upload', 14), 'Import')),
    h('p', { class: 'small muted' }, 'Every video you make cards from is kept here with its transcript, on this computer.'),
    searchBox), list);
  Promise.all([listSets(), loadPhoneDecks().catch(() => [])]).then(([sets, phone]) => {
    const cards = sets.reduce((n, s) => n + (s.count || 0), 0);
    count.textContent = sets.length ? `${sets.length} deck${sets.length === 1 ? '' : 's'} · ${cards.toLocaleString()} card${cards === 1 ? '' : 's'}` : '';
    let phoneBox = phoneSection(app, phone);
    if (!sets.length) {
      searchBox.hidden = true;
      list.replaceWith(h('section', { class: 'card empty' },
        h('div', { class: 'empty-icon' }, icon('library', 28)),
        h('h2', {}, 'No decks yet'),
        h('p', { class: 'muted' }, 'Cards you make from a video are kept here.'),
        h('div', { class: 'row center' }, h('button', { class: 'btn primary', onclick: () => app.go('create') }, 'Make cards'))));
      if (phoneBox) wrap.append(phoneBox);
      return;
    }
    if (phoneBox) wrap.append(phoneBox);
    const draw = () => {
      const q = search.value.toLowerCase();
      const shown = sets.filter((s) => !q || `${s.title} ${s.sourceTitle} ${s.channel} ${s.deckName}`.toLowerCase().includes(q));
      list.replaceChildren(...(shown.length ? shown.map((s) => row(app, s)) : [h('div', { class: 'lib-empty' }, 'No decks match.')]));
      if (phoneBox) { const next = phoneSection(app, phone, q); phoneBox.replaceWith(next); phoneBox = next; }
    };
    search.oninput = draw;
    draw();
  });
  return wrap;
}

function row(app, s) {
  const current = app.set?.id === s.id;
  const when = new Date(s.updatedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: new Date(s.updatedAt).getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
  const n = s.count || 0;
  const title = h('span', { class: 'lib-title', title: s.title || 'Untitled' }, s.title || 'Untitled');
  // The row stays where it is, with the new name; focus goes back to its ⋯ button.
  const rename = async () => {
    const full = app.set?.id === s.id ? app.set : await getSet(s.id);
    if (!full) return;
    const name = await askRename(app, full);
    if (!name) return;
    s.title = name;
    title.textContent = name;
    title.title = name;
  };
  return h('div', { class: 'librow' + (current ? ' current' : ''), 'data-id': s.id },
    h('button', { class: 'lib-main', onclick: () => app.openSet(s.id), 'aria-current': current ? 'true' : null },
      h('span', { class: 'lib-text' },
        title,
        h('span', { class: 'lib-sub' }, [s.kind === 'pdf' ? 'PDF' : (s.channel || hostOf(s.url)), when, s.exported ? `${s.exported.toLocaleString()} in Anki` : null].filter(Boolean).join(' · '))),
      h('span', { class: 'lib-n' },
        h('b', {}, n.toLocaleString()),
        h('span', {}, n === 1 ? 'card' : 'cards'))),
    h('button', { class: 'icon-btn', title: 'More', 'aria-label': 'More for this deck', onclick: (e) => menu(e.currentTarget, [
      s.url ? { label: 'Open video', icon: 'external', run: () => chrome.tabs.create({ url: s.url }) } : null,
      { label: 'Rename', icon: 'edit', run: rename },
      { label: 'Rebuild cards', icon: 'refresh', hint: s.hasTranscript ? null : 'no transcript', run: () => app.rebuild(s.id) },
      { label: 'Download backup (.json)', icon: 'download', run: async () => { const full = await getSet(s.id); download(safeFileName(s.title) + '.json', toJson(full), 'application/json'); } },
      '-',
      { label: 'Delete', icon: 'trash', danger: true, run: async () => {
        if (!(await confirmDialog(`Delete "${s.title || 'Untitled'}" and its ${n} cards from CueDeck? Cards already in Anki stay there.`, { ok: 'Delete', danger: true }))) return;
        await deleteSet(s.id);
        if (app.set?.id === s.id) app.set = { ...app.set, id: uid(), cards: [] };
        app.render();
      } },
    ]) }, icon('more')));
}

function hostOf(u) {
  try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; }
}

// A file whose id is already in the library merges into that set (lib/import-merge.js): the
// transcript and other stored fields stay, the cards come from the file. Undo puts the set back.
function importJson(app) {
  const input = h('input', { type: 'file', accept: '.json,application/json' });
  input.onchange = async () => {
    try {
      const data = JSON.parse(await input.files[0].text());
      if (!data || !Array.isArray(data.cards)) throw new Error('Not a CueDeck backup.');
      const stored = data.id ? await getSet(data.id).catch(() => null) : null;
      const question = replaceQuestion(stored, data);
      if (question && !(await confirmDialog(question, { ok: 'Replace' }))) return;
      const merged = mergeImport(stored, data, { uid });
      await putSet(merged);
      if (app.set?.id === merged.id) app.set = await getSet(merged.id);
      const n = merged.cards.length;
      toast(stored ? `Replaced with ${n} card${n === 1 ? '' : 's'} from the file.` : `Imported ${n} card${n === 1 ? '' : 's'}.`, {
        kind: 'ok', timeout: stored ? 8000 : 4000,
        action: stored ? { label: 'Undo', run: async () => {
          await putSet(stored);
          if (app.set?.id === stored.id) app.set = await getSet(stored.id);
          app.render();
        } } : null,
      });
      app.render();
    } catch (e) {
      toast(errorText(e), { kind: 'error' });
    }
  };
  input.click();
}
