import { h, icon, menu, toast, errorText, download, confirmDialog, select } from './ui.js';
import { fmtTime, uid, sanitizeHtml, stripHtml } from '../lib/util.js';
import { addCards as ankiAdd, openDeckInBrowser } from '../lib/anki-connect.js';
import { buildApkg } from '../lib/apkg.js';
import { toAnkiTsv, toTwoColumn, toMarkdown, toJson, safeFileName } from '../lib/exporters.js';
import { openReview } from './review.js';

const TYPE_LABEL = { basic: 'Q&A', cloze: 'Cloze', reversed: 'Both ways' };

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
        h('button', { class: 'btn', onclick: () => addBlank(app) }, 'Add one by hand'))));
    return wrap;
  }
  wrap.append(exportBar(app));
  wrap.append(toolbar(app));
  const list = h('div', { class: 'cardlist', id: 'cardlist' });
  for (const c of filtered(app)) list.append(cardNode(app, c));
  wrap.append(list);
  wrap.append(h('div', { class: 'row center' },
    h('button', { class: 'btn', onclick: () => addBlank(app) }, icon('create', 14), 'Add card'),
    app.tStatus === 'ready' ? h('button', { class: 'btn', onclick: () => app.go('create') }, 'Make more') : null));
  return wrap;
}

function filtered(app) {
  const q = (app.cardFilter || '').toLowerCase();
  return app.set.cards.filter((c) => !q || stripHtml(c.front + ' ' + c.back + ' ' + (c.extra || '') + ' ' + (c.tags || []).join(' ')).toLowerCase().includes(q));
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
  if (el) el.textContent = `${sel.length} of ${app.set.cards.length} selected`;
  const all = document.getElementById('selall');
  if (all) { all.checked = sel.length === app.set.cards.length; all.indeterminate = sel.length > 0 && sel.length < app.set.cards.length; }
}

// ---------------- export ----------------
function exportBar(app) {
  const a = app.settings.anki;
  const deck = h('input', { class: 'full', value: app.deckName(), 'aria-label': 'Deck name', onchange: (e) => { app.set.deckName = e.target.value.trim(); app.saveSetSoon(); } });
  const tags = h('input', { class: 'full', value: app.baseTags().join(' '), 'aria-label': 'Tags', onchange: (e) => { app.set.tags = e.target.value.split(/\s+/).filter(Boolean); app.saveSetSoon(); } });
  if (app.set.tags) tags.value = app.set.tags.join(' ');
  const onlyNew = h('input', { type: 'checkbox', checked: app.onlyNew !== false, onchange: (e) => { app.onlyNew = e.target.checked; } });
  const sent = app.set.cards.filter((c) => c.exported).length;
  const sendBtn = h('button', { class: 'btn primary', onclick: () => (a.method === 'connect' ? sendToAnki(app, sendBtn) : downloadApkg(app)) },
    icon(a.method === 'connect' ? 'send' : 'download'), a.method === 'connect' ? 'Send to Anki' : 'Download .apkg');
  return h('section', { class: 'card exportbar' },
    h('div', { class: 'grid2' },
      h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Deck'), deck),
      h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Tags'), tags)),
    h('div', { class: 'row between' },
      h('div', { class: 'row' }, sendBtn,
        h('button', { class: 'btn', title: 'More export options', onclick: (e) => exportMenu(app, e.currentTarget) }, 'Export', icon('down', 14))),
      h('button', { class: 'btn', onclick: () => openReview(app, selected(app)) }, icon('eye', 15), 'Review')),
    sent ? h('label', { class: 'check small' }, onlyNew, h('span', {}, `Skip the ${sent} card${sent === 1 ? '' : 's'} already sent`)) : null);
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
  const old = btn.lastChild.textContent;
  btn.lastChild.textContent = 'Sending…';
  try {
    const deckName = app.deckName();
    const res = await ankiAdd({
      url: a.url, key: a.key, deckName, cards, source: app.set.source, baseTags: tagsFor(app),
      includeSource: a.includeSource, includeMedia: true, noteStyle: a.noteStyle, allowDuplicates: a.allowDuplicates,
      onProgress: (n, t) => { btn.lastChild.textContent = `Sending ${n}/${t}…`; },
    });
    const okIds = new Set(cards.filter((c) => !res.failed.some((f) => f.card === c)).map((c) => c.id));
    for (const c of app.set.cards) if (okIds.has(c.id)) c.exported = true;
    app.saveSetSoon();
    const parts = [`Added ${res.added} card${res.added === 1 ? '' : 's'} to "${deckName}".`];
    if (res.duplicates) parts.push(`${res.duplicates} already in Anki.`);
    if (res.failed.length) parts.push(`${res.failed.length} failed: ${res.failed[0].error}`);
    toast(parts.join(' '), { kind: res.failed.length ? 'error' : 'ok', timeout: 6000, action: { label: 'Show in Anki', run: () => openDeckInBrowser(a.url, a.key, deckName) } });
  } catch (e) {
    toast(errorText(e), { kind: 'error', timeout: 12000, action: { label: 'Download .apkg instead', run: () => downloadApkg(app) } });
  } finally {
    btn.disabled = false;
    btn.lastChild.textContent = old;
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
      baseTags: tagsFor(app), includeSource: app.settings.anki.includeSource,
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
  const opt = { deckName: app.deckName(), source: app.set.source, baseTags: tagsFor(app), includeSource: app.settings.anki.includeSource };
  menu(anchor, [
    app.settings.anki.method === 'connect'
      ? { label: 'Anki package (.apkg)', hint: 'with images & audio', icon: 'download', run: () => downloadApkg(app, cards()) }
      : { label: 'Send to Anki (AnkiConnect)', icon: 'send', run: () => sendToAnki(app, anchor) },
    { label: 'Anki text file (.txt)', hint: 'File → Import', icon: 'text', run: () => download(name + '.txt', toAnkiTsv(cards(), opt), 'text/plain') },
    { label: 'Two columns (Quizlet, Knowt…)', icon: 'text', run: () => download(name + ' (two columns).txt', toTwoColumn(cards()), 'text/plain') },
    { label: 'Markdown', icon: 'text', run: () => download(name + '.md', toMarkdown(cards(), { title: app.set.source?.title, source: app.set.source }), 'text/markdown') },
    { label: 'JSON (backup)', icon: 'text', run: () => download(name + '.json', toJson({ ...app.set, cards: cards() }), 'application/json') },
    '-',
    { label: 'Copy as text', icon: 'copy', run: () => { navigator.clipboard.writeText(toMarkdown(cards(), { title: app.set.source?.title, source: app.set.source })); toast('Copied.'); } },
  ]);
}

// ---------------- toolbar ----------------
function toolbar(app) {
  const all = h('input', { type: 'checkbox', id: 'selall', 'aria-label': 'Select all', onchange: (e) => {
    for (const c of filtered(app)) c.selected = e.target.checked;
    app.saveSetSoon();
    app.render();
  } });
  const search = h('input', { type: 'search', placeholder: 'Filter cards', value: app.cardFilter || '', class: 'grow', oninput: (e) => {
    app.cardFilter = e.target.value;
    const list = document.getElementById('cardlist');
    const ids = new Set(filtered(app).map((c) => c.id));
    for (const n of list.children) n.hidden = !ids.has(n.dataset.id);
  } });
  const bar = h('div', { class: 'toolbar' },
    h('label', { class: 'check' }, all, h('span', { id: 'selcount', class: 'small muted' })),
    search,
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

async function batchFrames(app) {
  const cards = selected(app).filter((c) => c.t != null && !c.image);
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
function editable(cls, html, placeholder, onChange) {
  const el = h('div', { class: 'ed ' + cls, contentEditable: 'true', 'data-placeholder': placeholder, spellcheck: true, role: 'textbox', 'aria-label': placeholder });
  el.innerHTML = html || '';
  el.addEventListener('input', () => onChange(sanitizeHtml(el.innerHTML.replace(/<div><br><\/div>/g, '<br>'))));
  el.addEventListener('paste', (e) => {
    e.preventDefault();
    const text = e.clipboardData.getData('text/plain');
    document.execCommand('insertText', false, text);
  });
  return el;
}

function cardNode(app, c) {
  const save = () => app.saveSetSoon();
  const check = h('input', { type: 'checkbox', checked: c.selected !== false, 'aria-label': 'Include this card', onchange: (e) => { c.selected = e.target.checked; save(); updateCounts(app); } });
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
    node.replaceWith(cardNode(app, c));
  }, { class: 'type-sel', 'aria-label': 'Card type' });
  const front = editable('front', c.front, c.type === 'cloze' ? 'Text with {{c1::deletion}}' : 'Question', (v) => { c.front = v; save(); });
  const back = editable('back', c.back, c.type === 'cloze' ? 'Note (optional)' : 'Answer', (v) => { c.back = v; save(); });
  const extra = editable('extra', c.extra, 'Explanation or example (optional)', (v) => { c.extra = v; save(); });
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
  if (c.image) media.append(h('div', { class: 'thumb' }, h('img', { src: c.image, alt: 'Video frame' }),
    h('button', { class: 'icon-btn mini', title: 'Remove image', onclick: () => { c.image = null; save(); node.replaceWith(cardNode(app, c)); } }, icon('x', 12))));
  if (c.audio) media.append(h('div', { class: 'row' }, h('audio', { src: c.audio, controls: true, preload: 'none' }),
    h('button', { class: 'icon-btn mini', title: 'Remove audio', onclick: () => { c.audio = null; save(); node.replaceWith(cardNode(app, c)); } }, icon('x', 12))));
  const tags = h('input', { class: 'tags', value: (c.tags || []).join(' '), placeholder: 'tags', 'aria-label': 'Card tags', onchange: (e) => { c.tags = e.target.value.split(/\s+/).filter(Boolean); save(); } });

  const node = h('article', { class: 'cardrow' + (c._busy ? ' busy' : '') + (c.exported ? ' sent' : ''), 'data-id': c.id },
    h('div', { class: 'cr-top' },
      check,
      typeSel,
      c.t != null ? h('button', { class: 'chip time', title: 'Play from here', onclick: () => app.seek(c.t) }, icon('play', 11), fmtTime(c.t)) : null,
      c.exported ? h('span', { class: 'chip sent' }, icon('check', 11), 'In Anki') : null,
      h('span', { class: 'grow' }),
      h('button', { class: 'icon-btn', title: 'Card actions', onclick: (e) => cardMenu(app, c, e.currentTarget, node) }, icon('more'))),
    front,
    c.type === 'cloze' && !c.back ? null : back,
    c.type === 'cloze' && !c.back ? h('button', { class: 'link small addnote', onclick: (e) => { e.currentTarget.replaceWith(back); back.focus(); } }, '+ note') : null,
    extra,
    media.childNodes.length ? media : null,
    tags,
    c._busy ? h('div', { class: 'busy-veil' }, h('span', { class: 'spinner' }), 'Rewriting…') : null,
  );
  return node;
}

function cardMenu(app, c, anchor, node) {
  const hasVideo = app.source?.frameId != null && c.t != null;
  const ai = app.settings.provider !== 'offline';
  menu(anchor, [
    hasVideo ? { label: 'Capture video frame', icon: 'image', run: async () => {
      try { c.image = await captureFrame(app, c.t); app.saveSetSoon(); node.replaceWith(cardNode(app, c)); } catch (e) { toast(errorText(e), { kind: 'error' }); }
    } } : null,
    app.source?.frameId != null ? { label: 'Capture frame at current time', icon: 'image', run: async () => {
      try { c.image = await captureFrame(app, null); app.saveSetSoon(); node.replaceWith(cardNode(app, c)); } catch (e) { toast(errorText(e), { kind: 'error' }); }
    } } : null,
    hasVideo ? { label: 'Record audio clip', hint: 'plays ~8 s', icon: 'mic', run: () => recordClip(app, c, node) } : null,
    '-',
    ai ? { label: 'Make easier', run: () => app.rewrite(c, 'simpler') } : null,
    ai ? { label: 'Make deeper', run: () => app.rewrite(c, 'harder') } : null,
    ai ? { label: 'Split into smaller cards', run: () => app.rewrite(c, 'split') } : null,
    ai ? { label: 'Improve wording', run: () => app.rewrite(c, 'fix') } : null,
    ai ? { label: 'Add an example', run: () => app.rewrite(c, 'example') } : null,
    ai && c.type !== 'cloze' ? { label: 'Turn into cloze', run: () => app.rewrite(c, 'cloze') } : null,
    ai ? '-' : null,
    { label: 'Duplicate', icon: 'copy', run: () => {
      const i = app.set.cards.indexOf(c);
      app.set.cards.splice(i + 1, 0, { ...c, id: uid(), exported: false });
      app.saveSetSoon(); app.render();
    } },
    { label: 'Delete', icon: 'trash', danger: true, run: () => app.deleteCards([c.id]) },
  ]);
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
  const c = { id: uid(), type: 'basic', front: '', back: '', extra: '', t: app.video?.currentTime ?? null, tags: [], selected: true };
  app.set.cards.unshift(c);
  app.saveSetSoon();
  app.go('cards');
  setTimeout(() => document.querySelector(`[data-id="${c.id}"] .front`)?.focus(), 30);
}
