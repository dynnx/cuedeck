// Import cards from Quizlet, Kahoot, Blooket, Gimkit or a spreadsheet, into the open deck or a new
// one. Parsing is in ../lib/importers.js; this file reads tabs, fetches and asks.
//
// Quizlet has no API and turns automated requests away, so a Quizlet set is read from a Quizlet
// tab the person has open (the data the page already holds), or from Quizlet's own Export text.
// Kahoot: its public API by link or id; private kahoots need the person signed in to Kahoot.
import { h, icon, toast, errorText, segmented, select, trapTab } from './ui.js';
import {
  fromQuizletText, fromQuizletPage, fromKahoot, kahootId, kahootApi, isKahootUrl, isQuizletUrl, parseCsv, fromRows, xlsxRows, toLibraryCards,
} from '../lib/importers.js';
import { putSet, findByKey } from '../lib/db.js';
import { uid, stripHtml } from '../lib/util.js';
import { shownName } from '../lib/deck-name.js';

const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const PIC_MAX = 900_000; // characters of one picture after shrinking (sync.js has its own limit)

// The page the side panel belongs to (app.tabId), else the active tab.
async function activeTab(app) {
  try { if (app.tabId != null) return await chrome.tabs.get(app.tabId); } catch { /* closed */ }
  try { return (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0] || null; } catch { return null; }
}

/** What the Quizlet tab holds: its data blobs and the terms shown. Runs in the page. */
function readQuizletPage() {
  const json = [];
  const next = document.getElementById('__NEXT_DATA__');
  if (next?.textContent) json.push(next.textContent);
  try { if (window.Quizlet?.setPageData) json.push(JSON.stringify(window.Quizlet.setPageData)); } catch { /* none */ }
  for (const s of document.querySelectorAll('script[type="application/json"], script:not([src])')) {
    const t = s.textContent || '';
    if (s === next || t.length > 8_000_000) continue;
    if (/cardSides|termIdToTermsMap|"definition"/.test(t)) {
      const m = t.trim().startsWith('{') || t.trim().startsWith('[') ? t : (/=\s*(\{[\s\S]*\})\s*;?\s*$/.exec(t)?.[1] || '');
      if (m) json.push(m);
    }
  }
  const pairs = [];
  const sides = (el) => [...el.querySelectorAll('[class*="TermText"], [data-testid*="term-card-side"] span')].map((x) => x.innerText.trim()).filter(Boolean);
  const boxes = document.querySelectorAll('[class*="SetPageTerms-term"], [class*="SetPageTerm-content"], [data-testid="set-page-term-card"], [aria-label="Term"]');
  for (const b of boxes) {
    const t = sides(b);
    const img = b.querySelector('img[src^="http"]')?.src || null;
    if (t.length >= 2) pairs.push([t[0], t[1], img]);
  }
  if (!pairs.length) {
    const all = [...document.querySelectorAll('[class*="TermText"]')].map((x) => x.innerText.trim());
    for (let i = 0; i + 1 < all.length; i += 2) pairs.push([all[i], all[i + 1]]);
  }
  return { title: document.title, url: location.href, json, pairs };
}

/** A picture from the web as a data: URL no larger than about 1000 px, or null. */
async function pictureData(url, signal) {
  try {
    const res = await fetch(url, { signal, credentials: 'omit' });
    if (!res.ok) return null;
    const blob = await res.blob();
    if (!/^image\//.test(blob.type)) return null;
    const bmp = await createImageBitmap(blob);
    const scale = Math.min(1, 1000 / Math.max(bmp.width, bmp.height));
    const c = new OffscreenCanvas(Math.round(bmp.width * scale), Math.round(bmp.height * scale));
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    const out = await c.convertToBlob({ type: 'image/jpeg', quality: 0.85 });
    const data = await new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = no; r.readAsDataURL(out); });
    return data.length <= PIC_MAX ? data : null;
  } catch (e) {
    if (e?.name === 'AbortError') throw e;
    return null;
  }
}

/**
 * The import dialog. tab: 'quizlet' | 'kahoot' | 'file'. Cards go into the open deck when it has
 * cards (or the person picks "New deck"), else into a new deck.
 */
export async function openImport(app, { tab: startTab, newDeck = false } = {}) {
  const opener = document.activeElement;
  const tabNow = await activeTab(app);
  const openDeck = app.set?.cards?.length ? app.set : null;
  let tab = startTab || (isKahootUrl(tabNow?.url) ? 'kahoot' : isQuizletUrl(tabNow?.url) ? 'quizlet' : 'quizlet');
  let target = openDeck && !newDeck ? 'open' : 'new';
  let direction = 'term';
  let parsed = null; // { title, cards, skipped, pictures }
  let origin = null; // { key, site, url }
  let pictures = true;
  let busy = false;
  const ctrl = new AbortController();

  const body = h('div', { class: 'stack tight' });
  const preview = h('div', { class: 'imp-preview', 'aria-live': 'polite' });
  const go = h('button', { class: 'btn primary', onclick: () => run() });
  const status = h('p', { class: 'small muted', hidden: true, 'aria-live': 'polite' });
  const titleId = 'imp-title';

  const setParsed = (p, o) => { parsed = p; origin = o; draw(); };
  const fail = (msg) => { parsed = null; preview.replaceChildren(h('p', { class: 'small err' }, msg)); paintGo(); };

  // ---------- Quizlet
  function quizletPane() {
    const onQuizlet = isQuizletUrl(tabNow?.url);
    const area = h('textarea', { rows: 5, placeholder: 'Paste the text here', 'aria-label': 'Quizlet export text', spellcheck: false });
    const termSep = select([['auto', 'Find it'], ['tab', 'Tab'], ['comma', 'Comma'], ['dash', 'Dash ( - )']], 'auto', () => parsePaste(), { 'aria-label': 'Between term and definition' });
    const rowSep = select([['auto', 'Find it'], ['newline', 'New line'], ['semicolon', 'Semicolon']], 'auto', () => parsePaste(), { 'aria-label': 'Between rows' });
    const parsePaste = () => {
      if (!area.value.trim()) { parsed = null; draw(); return; }
      setParsed(fromQuizletText(area.value, { termSep: termSep.value, rowSep: rowSep.value, direction }), { key: 'import:' + uid(), site: 'Quizlet', url: '' });
    };
    area.addEventListener('input', parsePaste);
    const readTab = async () => {
      status.hidden = false;
      status.textContent = 'Reading the Quizlet tab…';
      try {
        const [res] = await chrome.scripting.executeScript({ target: { tabId: tabNow.id }, world: 'MAIN', func: readQuizletPage });
        const page = res?.result;
        const p = fromQuizletPage(page, { direction });
        status.hidden = true;
        if (!p.cards.length) { fail('No terms found on that page. Open the set itself (its page lists every term), or paste Quizlet\'s export below.'); return; }
        const setId = /quizlet\.com\/(?:[a-z-]+\/)?(\d+)/i.exec(page.url)?.[1];
        setParsed(p, { key: setId ? 'quizlet:' + setId : 'import:' + uid(), site: 'Quizlet', url: page.url });
      } catch (e) {
        status.hidden = true;
        fail('Could not read the Quizlet tab (' + errorText(e) + '). Reload it and try again, or paste Quizlet\'s export below.');
      }
    };
    quizletPane.reread = () => { if (onQuizlet && origin?.site === 'Quizlet' && origin.url) readTab(); else parsePaste(); };
    const fromTab = onQuizlet
      ? h('div', { class: 'imp-tab-box' }, h('p', { class: 'small' }, 'This tab is a Quizlet page.'),
        h('button', { class: 'btn', onclick: readTab }, icon('download', 14), 'Read the set from this tab'))
      : h('p', { class: 'small muted' }, 'Open the Quizlet set in this tab and CueDeck reads it from the page, or paste its export:');
    body.replaceChildren(fromTab,
      h('details', { class: 'imp-help small', open: !onQuizlet },
        h('summary', {}, 'Paste Quizlet\'s export'),
        h('ol', {}, h('li', {}, 'On the set\'s page in Quizlet, open the ⋯ menu and choose ', h('b', {}, 'Export'), '.'), h('li', {}, 'Press ', h('b', {}, 'Copy text'), ' and paste it here.')),
        area,
        h('div', { class: 'row imp-seps' }, h('label', { class: 'small' }, 'Between term and definition ', termSep), h('label', { class: 'small' }, 'Between rows ', rowSep))),
      dirRow());
    if (onQuizlet) readTab();
  }

  function dirRow() {
    return h('div', { class: 'field' }, h('span', { class: 'field-label' }, 'Front of the card'),
      segmented([['term', 'Term'], ['definition', 'Definition'], ['both', 'Both ways']], direction, (v) => { direction = v; reparse(); }, { small: true, label: 'Front of the card' }));
  }
  const reparse = () => { if (tab === 'quizlet') quizletPane.reread?.(); else if (tab === 'file' && lastFile) readFile(lastFile); };

  // ---------- Kahoot
  function kahootPane() {
    const input = h('input', { type: 'text', placeholder: 'Link or id, e.g. create.kahoot.it/details/…', 'aria-label': 'Kahoot link', spellcheck: false, value: isKahootUrl(tabNow?.url) ? tabNow.url : '' });
    const pics = h('input', { type: 'checkbox', checked: pictures, onchange: (e) => { pictures = e.target.checked; if (lastKahoot) setParsed(fromKahoot(lastKahoot, { pictures }), origin); } });
    const get = async () => {
      const id = kahootId(input.value);
      if (!id) { fail('That is not a Kahoot link. Open the kahoot on create.kahoot.it and copy the address, or its Share link.'); return; }
      status.hidden = false;
      status.textContent = 'Getting the kahoot…';
      try {
        const res = await fetch(kahootApi(id), { credentials: 'include', signal: ctrl.signal });
        if (res.status === 403 || res.status === 401) throw new Error('This kahoot is private. Sign in to Kahoot in Chrome with the account that owns it, or ask its owner to make it public.');
        if (res.status === 404) throw new Error('No kahoot with that link. It may have been deleted.');
        if (!res.ok) throw new Error(`Kahoot answered ${res.status}.`);
        lastKahoot = await res.json();
        status.hidden = true;
        const p = fromKahoot(lastKahoot, { pictures });
        if (!p.cards.length) { fail(p.skipped.length ? `None of its ${plural(p.skipped.length, 'question')} has a right answer to learn (polls, word clouds and slides are skipped).` : 'That kahoot has no questions.'); return; }
        setParsed(p, { key: 'kahoot:' + id, site: 'Kahoot', url: `https://create.kahoot.it/details/${id}` });
      } catch (e) {
        if (e?.name === 'AbortError') return;
        status.hidden = true;
        fail(errorText(e));
      }
    };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); get(); } });
    body.replaceChildren(
      h('label', { class: 'field' }, h('span', { class: 'field-label' }, 'Kahoot link'), h('div', { class: 'row' }, input, h('button', { class: 'btn', onclick: get }, 'Get'))),
      h('label', { class: 'check small' }, pics, h('span', {}, 'Keep each question\'s picture (stock photos are left out)')),
      h('p', { class: 'small muted' }, 'Right answers go on the back. The wrong answers are kept for Learn, Test and quiz exports. A Kahoot spreadsheet (.xlsx) works under File.'));
    if (input.value) get(); else input.focus();
  }
  let lastKahoot = null;

  // ---------- File
  let lastFile = null;
  async function readFile(file) {
    lastFile = file;
    try {
      let rows;
      if (/\.xlsx$/i.test(file.name)) rows = await xlsxRows(await window.JSZip.loadAsync(await file.arrayBuffer()));
      else {
        const text = await file.text();
        // Quizlet's export saved as a text file has tabs and no commas to speak of.
        if (/\.txt$/i.test(file.name) && !/,.*,/.test(text.split('\n')[0])) { setParsed({ ...fromQuizletText(text, { direction }), title: file.name.replace(/\.\w+$/, '') }, { key: 'import:' + uid(), site: 'File', url: '' }); return; }
        rows = parseCsv(text);
      }
      const p = fromRows(rows, { direction });
      p.title ||= file.name.replace(/\.\w+$/, '').replace(/\s*\((Kahoot|Blooket|Gimkit|Quizlet)\)\s*$/i, '');
      if (!p.cards.length) { fail('No cards found in that file. It needs a question and answer in each row (Kahoot, Blooket and Gimkit templates work too).'); return; }
      setParsed(p, { key: 'import:' + uid(), site: p.cards[0]?.tags?.[0] ? p.cards[0].tags[0][0].toUpperCase() + p.cards[0].tags[0].slice(1) : 'File', url: '' });
    } catch (e) { fail('Could not read that file: ' + errorText(e)); }
  }
  function filePane() {
    const input = h('input', { type: 'file', accept: '.csv,.tsv,.txt,.xlsx', class: 'sr-only', id: 'imp-file', onchange: (e) => { if (e.target.files[0]) { name.textContent = e.target.files[0].name; readFile(e.target.files[0]); } } });
    const name = h('span', { class: 'small muted' }, 'No file chosen');
    const drop = h('label', { class: 'imp-drop', for: 'imp-file' }, icon('upload', 18), h('span', {}, 'Choose a file'), name);
    drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('over'); });
    drop.addEventListener('dragleave', () => drop.classList.remove('over'));
    drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('over'); const f = e.dataTransfer.files[0]; if (f) { name.textContent = f.name; readFile(f); } });
    body.replaceChildren(input, drop,
      h('p', { class: 'small muted' }, 'Kahoot spreadsheets (.xlsx), Blooket and Gimkit CSV templates, Quizlet exports (.txt), or any sheet with a question and an answer in each row.'),
      dirRow());
  }

  // ---------- preview and target
  function draw() {
    if (!parsed) { preview.replaceChildren(); paintGo(); return; }
    const n = parsed.cards.length;
    const sk = parsed.skipped || [];
    preview.replaceChildren(
      h('p', { class: 'small' }, h('b', { class: 'num' }, n), ` ${n === 1 ? 'card' : 'cards'}`, parsed.title ? ` from "${parsed.title}"` : '', parsed.pictures ? `, with pictures` : '', '.'),
      sk.length ? h('details', { class: 'small' }, h('summary', {}, `${plural(sk.length, 'question')} skipped`),
        h('ul', { class: 'imp-skipped' }, sk.slice(0, 30).map((s) => h('li', {}, s.text, h('span', { class: 'muted' }, ` · ${s.reason}`))))) : null,
      h('div', { class: 'imp-cards' }, parsed.cards.slice(0, 3).map((c) => h('div', { class: 'imp-card' },
        h('div', { class: 'imp-front' }, stripHtml(c.front)), h('div', { class: 'imp-back muted' }, stripHtml(c.back.replace(/<br>/g, ' · '))),
        c.wrong?.length ? h('div', { class: 'imp-wrong small faint' }, 'Wrong: ', c.wrong.slice(0, 3).join(' · ')) : null))),
      n > 3 ? h('p', { class: 'small muted' }, `and ${plural(n - 3, 'more')}.`) : null);
    paintGo();
  }
  const targetBox = h('div', { class: 'field' });
  function drawTarget() {
    if (!openDeck) { targetBox.hidden = true; return; }
    targetBox.replaceChildren(h('span', { class: 'field-label' }, 'Put them in'),
      segmented([['open', `This deck (${shownName(openDeck)})`], ['new', 'A new deck']], target, (v) => { target = v; paintGo(); }, { small: true, label: 'Put them in' }));
  }
  function paintGo() {
    const n = parsed?.cards?.length || 0;
    go.disabled = !n || busy;
    go.replaceChildren(icon('upload', 14), h('span', {}, n ? `Import ${plural(n, 'card')}` : 'Import'));
  }

  async function run() {
    if (!parsed?.cards?.length || busy) return;
    busy = true;
    paintGo();
    try {
      const cards = parsed.cards.map((c) => ({ ...c }));
      const withPics = cards.filter((c) => c.imageUrl);
      let i = 0;
      for (const c of withPics) {
        status.hidden = false;
        status.textContent = `Getting pictures… ${++i} of ${withPics.length}`;
        c.image = await pictureData(c.imageUrl, ctrl.signal);
        delete c.imageUrl;
      }
      status.hidden = true;
      let set, added, duplicates;
      if (target === 'open' && openDeck) {
        ({ cards: added, duplicates } = toLibraryCards(cards, { uid, existing: openDeck.cards }));
        openDeck.cards.push(...added);
        set = openDeck;
        await app.saveSet(set);
      } else {
        // The same Quizlet set or kahoot again: its deck takes the new cards.
        const same = origin.key.startsWith('import:') ? null : (await findByKey(origin.key).catch(() => []))?.[0];
        set = same || { id: uid(), key: origin.key, source: { kind: 'import', site: origin.site, channel: origin.site === 'File' ? '' : origin.site, title: parsed.title || `${origin.site} import`, url: origin.url }, cards: [], deckName: '', createdAt: Date.now() };
        ({ cards: added, duplicates } = toLibraryCards(cards, { uid, existing: set.cards }));
        set.cards.push(...added);
        set.updatedAt = Date.now();
        await putSet(set);
      }
      close();
      await app.openSet(set.id);
      toast(`Imported ${plural(added.length, 'card')}${duplicates ? ` (${duplicates} already in the deck)` : ''}.`, { kind: 'ok', timeout: 6000 });
    } catch (e) {
      if (e?.name === 'AbortError') return;
      status.hidden = true;
      toast('Import failed: ' + errorText(e), { kind: 'error', timeout: 8000 });
    } finally {
      busy = false;
      paintGo();
    }
  }

  const tabs = segmented([['quizlet', 'Quizlet'], ['kahoot', 'Kahoot'], ['file', 'File']], tab, (v) => { tab = v; parsed = null; draw(); showPane(); }, { label: 'Import from' });
  function showPane() { status.hidden = true; ({ quizlet: quizletPane, kahoot: kahootPane, file: filePane })[tab](); }

  const dialog = h('div', { class: 'modal wide imp', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': titleId },
    h('h2', { id: titleId }, 'Import cards'),
    tabs, body, status, preview, targetBox,
    h('div', { class: 'row end' }, h('button', { class: 'btn', onclick: () => close() }, 'Cancel'), go));
  const backdrop = h('div', { class: 'modal-backdrop', onclick: (e) => { if (e.target === backdrop) close(); } }, dialog);
  const key = (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } else if (e.key === 'Tab') trapTab(e, dialog); };
  function close() {
    ctrl.abort();
    document.removeEventListener('keydown', key, true);
    backdrop.remove();
    if (opener?.isConnected) opener.focus?.();
  }
  document.addEventListener('keydown', key, true);
  drawTarget();
  paintGo();
  document.body.append(backdrop);
  showPane();
}
