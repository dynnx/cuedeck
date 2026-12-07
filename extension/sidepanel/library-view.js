import { h, icon, menu, toast, confirmDialog, download, errorText } from './ui.js';
import { listSets, deleteSet, getSet, putSet } from '../lib/db.js';
import { toJson, safeFileName } from '../lib/exporters.js';
import { uid } from '../lib/util.js';

export function renderLibrary(app) {
  const wrap = h('div', { class: 'stack' });
  const search = h('input', { type: 'search', placeholder: 'Search your decks', class: 'full' });
  const list = h('div', { class: 'stack tight' }, h('div', { class: 'row' }, h('span', { class: 'spinner' })));
  wrap.append(h('section', { class: 'card' },
    h('div', { class: 'row between' }, h('h2', {}, 'Library'),
      h('button', { class: 'icon-btn', title: 'Import a CueDeck backup (.json)', onclick: () => importJson(app) }, icon('upload'))),
    h('p', { class: 'small muted' }, 'Every video you make cards from is kept here, with its transcript, on this computer.'),
    search), list);
  listSets().then((sets) => {
    const draw = () => {
      const q = search.value.toLowerCase();
      const shown = sets.filter((s) => !q || `${s.title} ${s.channel} ${s.deckName}`.toLowerCase().includes(q));
      list.replaceChildren(...(shown.length ? shown.map((s) => row(app, s)) : [h('p', { class: 'muted center' }, sets.length ? 'No match.' : 'Nothing yet. Cards you make show up here.')]));
    };
    search.oninput = draw;
    draw();
  });
  return wrap;
}

function row(app, s) {
  const current = app.set?.id === s.id;
  const when = new Date(s.updatedAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: new Date(s.updatedAt).getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
  return h('div', { class: 'librow' + (current ? ' current' : '') },
    h('button', { class: 'lib-main', onclick: () => app.openSet(s.id) },
      h('div', { class: 'lib-title' }, s.title || 'Untitled'),
      h('div', { class: 'small muted' }, [s.channel || hostOf(s.url), `${s.count} card${s.count === 1 ? '' : 's'}`, s.exported ? `${s.exported} in Anki` : null, when].filter(Boolean).join(' · '))),
    h('button', { class: 'icon-btn', title: 'More', onclick: (e) => menu(e.currentTarget, [
      s.url ? { label: 'Open video', icon: 'external', run: () => chrome.tabs.create({ url: s.url }) } : null,
      { label: 'Download backup (.json)', icon: 'download', run: async () => { const full = await getSet(s.id); download(safeFileName(s.title) + '.json', toJson(full), 'application/json'); } },
      { label: 'Delete', icon: 'trash', danger: true, run: async () => {
        if (!(await confirmDialog(`Delete "${s.title || 'Untitled'}" and its ${s.count} cards from CueDeck? (Cards already in Anki stay there.)`, { ok: 'Delete', danger: true }))) return;
        await deleteSet(s.id);
        if (app.set?.id === s.id) app.set = { ...app.set, id: uid(), cards: [] };
        app.render();
      } },
    ]) }, icon('more')));
}

function hostOf(u) {
  try { return new URL(u).hostname.replace(/^www\./, ''); } catch { return ''; }
}

function importJson(app) {
  const input = h('input', { type: 'file', accept: '.json,application/json' });
  input.onchange = async () => {
    try {
      const data = JSON.parse(await input.files[0].text());
      if (!Array.isArray(data.cards)) throw new Error('Not a CueDeck backup.');
      await putSet({ ...data, id: data.id || uid(), key: data.key || 'import:' + uid(), createdAt: data.createdAt || Date.now() });
      toast('Imported.', { kind: 'ok' });
      app.render();
    } catch (e) {
      toast(errorText(e), { kind: 'error' });
    }
  };
  input.click();
}
