// Cards from Quizlet, Kahoot, Blooket, Gimkit and spreadsheets. Pure parsing: the side panel
// (sidepanel/import-view.js) fetches and reads pages, then hands the data here.
//
// Every parser returns { title, cards, skipped, pictures } where
//  - cards: { front, back, type, wrong?, tags, imageUrl? } with front/back as card HTML,
//  - skipped: [{ text, reason }] for questions that can't be a flashcard (polls, word clouds…),
//  - pictures: whether any card has an imageUrl (the panel downloads them).
// toLibraryCards() adds ids and the fields the rest of CueDeck expects.
import { escapeHtml, sanitizeHtml, stripHtml, decodeEntities } from './util.js';

const result = (title = '', cards = [], skipped = []) => ({ title: String(title || '').trim(), cards, skipped, pictures: cards.some((c) => c.imageUrl) });

/** Plain text → card HTML (escaped, line breaks kept). */
export function textToHtml(s) {
  return escapeHtml(String(s ?? '').replace(/\r\n?/g, '\n').trim()).replace(/\n/g, '<br>');
}
/** Text that may hold a little HTML (Kahoot uses <b>, <i>, <sup>, <sub>) → safe card HTML. */
function richToHtml(s) {
  const t = String(s ?? '').trim();
  return /<\/?[a-z][^>]*>/i.test(t) ? sanitizeHtml(t) : textToHtml(decodeEntities(t));
}
const plain = (html) => stripHtml(html).replace(/\s+/g, ' ').trim();

// ======================================================================= Quizlet: pasted export

/**
 * Quizlet's Export text ("Copy text"): one term per row, term and definition split by a tab
 * (Quizlet's default), a comma, or anything chosen there. Separators are found when not given:
 * term: tab, " - ", " – ", " — ", ":", "," (the one in nearly every row); rows: new line, or ";"
 * when the whole thing is one line.
 * options: { termSep, rowSep, direction: 'term' | 'definition' | 'both' }
 */
export function fromQuizletText(text, { termSep = 'auto', rowSep = 'auto', direction = 'term' } = {}) {
  const src = String(text ?? '').replace(/\r\n?/g, '\n').trim();
  if (!src) return result();
  let rows;
  if (rowSep === 'auto') {
    rows = src.split('\n');
    if (rows.length === 1 && src.includes(';')) rows = src.split(';');
    // Blank-line rows ("\n\n") when definitions span lines.
    if (/\n\s*\n/.test(src) && src.split(/\n\s*\n/).every((r) => sepIn(r, termSep))) rows = src.split(/\n\s*\n/);
  } else rows = src.split(rowSep === 'newline' ? '\n' : rowSep === 'semicolon' ? ';' : rowSep);
  rows = rows.map((r) => r.trim()).filter(Boolean);
  const sep = termSep === 'auto' ? guessSep(rows) : ({ tab: '\t', comma: ',', dash: ' - ' }[termSep] ?? termSep);
  const cards = [], skipped = [];
  for (const r of rows) {
    const i = sep ? r.indexOf(sep) : -1;
    if (i < 0) { skipped.push({ text: r.slice(0, 80), reason: 'no term and definition split' }); continue; }
    const term = r.slice(0, i).trim(), def = r.slice(i + sep.length).trim();
    if (!term || !def) { skipped.push({ text: r.slice(0, 80), reason: 'a side is empty' }); continue; }
    cards.push(quizletCard(term, def, direction));
  }
  return result('', cards, skipped);
}
const SEPS = ['\t', ' - ', ' – ', ' — ', ': ', ',', ' = '];
function sepIn(r, termSep) { return termSep === 'auto' ? SEPS.some((s) => r.includes(s)) : r.includes(termSep); }
function guessSep(rows) {
  // Tabs are Quizlet's default: any tab means tabs, even if a stray row has none.
  if (rows.some((r) => r.includes('\t'))) return '\t';
  for (const s of SEPS) {
    const n = rows.filter((r) => r.includes(s)).length;
    if (n && n >= Math.max(1, Math.ceil(rows.length * 0.6))) return s;
  }
  return null;
}

function quizletCard(term, def, direction, imageUrl = null) {
  const t = textToHtml(term), d = textToHtml(def);
  const c = direction === 'definition' ? { front: d, back: t, type: 'basic' } : { front: t, back: d, type: direction === 'both' ? 'reversed' : 'basic' };
  c.tags = ['quizlet'];
  if (imageUrl) { c.imageUrl = imageUrl; c.imageSide = 'back'; }
  return c;
}

// ======================================================================= Quizlet: a set page

/**
 * A Quizlet set page as read from the open tab (import-view.js readTab): { title, url, json: [string],
 * pairs: [[term, definition, imageUrl?]] }. The set is looked for in the page's data (Next.js
 * __NEXT_DATA__, its dehydrated Redux state, window.Quizlet.setPageData): objects with
 * `cardSides` (word / definition sides with plainText media) or with `word` and `definition`.
 * The terms shown on the page are the fallback.
 */
export function fromQuizletPage(page, { direction = 'term' } = {}) {
  const found = [];
  const seen = new Set();
  let title = '';
  const add = (term, def, img, rank) => {
    term = String(term ?? '').trim(); def = String(def ?? '').trim();
    if (!term && !def) return;
    const key = term + '\u0000' + def;
    if (seen.has(key)) return;
    seen.add(key);
    found.push({ term, def, img: img || null, rank: Number.isFinite(rank) ? rank : found.length + 1e6 });
  };
  let budget = 400_000; // objects visited, so a huge page can't hang the panel
  const walk = (v, depth = 0) => {
    if (!v || typeof v !== 'object' || depth > 40 || --budget < 0) return;
    if (Array.isArray(v)) { for (const x of v) walk(x, depth + 1); return; }
    if (Array.isArray(v.cardSides) && v.cardSides.length >= 2) {
      const side = (label, i) => v.cardSides.find((s) => s?.label === label) || v.cardSides[i];
      const text = (s) => (s?.media || []).map((m) => m?.plainText ?? '').find((x) => x) || '';
      const img = (s) => (s?.media || []).map((m) => m?.url || m?.image?.url || '').find((x) => /^https?:/.test(x)) || null;
      const w = side('word', 0), d = side('definition', 1);
      add(text(w), text(d), img(d) || img(w), +v.rank);
    } else if (typeof v.word === 'string' && typeof v.definition === 'string') {
      add(v.word, v.definition, v._imageUrl || v.imageUrl || v.photo?.url || null, +v.rank);
    }
    if (!title && typeof v.title === 'string' && (v.numTerms != null || v.setId != null || v.wordLang != null || v.termCount != null)) title = v.title;
    for (const [k, x] of Object.entries(v)) {
      if (typeof x === 'string' && k === 'dehydratedReduxStateKey') { try { walk(JSON.parse(x), depth + 1); } catch { /* not JSON */ } }
      else if (x && typeof x === 'object') walk(x, depth + 1);
    }
  };
  for (const raw of page?.json || []) {
    try { walk(typeof raw === 'string' ? JSON.parse(raw) : raw); } catch { /* skip */ }
  }
  if (!found.length) for (const [t, d, img] of page?.pairs || []) add(t, d, img);
  found.sort((a, b) => a.rank - b.rank);
  const cards = [], skipped = [];
  for (const f of found) {
    if (!f.term || !f.def) { if (!f.img) { skipped.push({ text: (f.term || f.def).slice(0, 80), reason: 'a side is empty' }); continue; } }
    cards.push(quizletCard(f.term || '(picture)', f.def || '(picture)', direction, f.img));
  }
  title ||= String(page?.title || '').replace(/\s*(Flashcards|Flash Cards)?\s*\|\s*Quizlet\s*$/i, '').replace(/\s+flashcards$/i, '');
  return result(title, cards, skipped);
}

/** Is this a Quizlet page that can hold a set? */
export const isQuizletUrl = (u) => /^https?:\/\/([\w-]+\.)?quizlet\.com\//i.test(String(u || ''));

// ======================================================================= Kahoot

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
/** The kahoot's id from a link (create.kahoot.it/details/…/<id>, …/share/…, ?quizId=) or the id itself. */
export function kahootId(s) {
  const m = UUID.exec(String(s || ''));
  return m ? m[0].toLowerCase() : null;
}
export const isKahootUrl = (u) => /^https?:\/\/([\w-]+\.)?kahoot\.(it|com)\//i.test(String(u || '')) && !!kahootId(u);
/** Kahoot's public API for a kahoot's questions (no sign-in for public ones). */
export const kahootApi = (id) => `https://create.kahoot.it/rest/kahoots/${encodeURIComponent(id)}/card/?includeKahoot=true`;

// Stock photo libraries: their pictures decorate a question; they don't belong on a flashcard.
const STOCK = /getty|unsplash|pexels|pixabay|shutterstock|istock|giphy|adobe stock/i;

/**
 * A kahoot (the API's JSON, { kahoot: {…} } or the kahoot itself) → cards.
 * Quiz and multiple-select questions: the right answers on the back, the others kept as the card's
 * wrong answers (practice and quiz exports use them). Type-answer: each accepted answer ("glucose;
 * sugar"). Puzzle: the order. Slider: the number. Polls, word clouds, open questions and slides are
 * skipped. options: { pictures: true } keeps a question's own picture (not stock photos).
 */
export function fromKahoot(json, { pictures = true } = {}) {
  const k = json?.kahoot || json || {};
  const cards = [], skipped = [];
  for (const q of k.questions || []) {
    const type = q?.type || 'quiz';
    const question = richToHtml(q?.question || q?.title || '');
    const choices = (q?.choices || []).filter((c) => c && String(c.answer ?? '').trim() !== '' || c?.image);
    const text = plain(question) || '(no question)';
    const answerOf = (c) => richToHtml(c.answer ?? (c.image ? '(picture)' : ''));
    let back = '', wrong = [], front = question;
    if (type === 'quiz' || type === 'multiple_select_quiz' || type === 'true_false') {
      const right = choices.filter((c) => c.correct);
      if (!right.length) { skipped.push({ text, reason: 'no right answer marked' }); continue; }
      back = right.map(answerOf).join(type === 'multiple_select_quiz' ? '<br>' : ', ');
      wrong = choices.filter((c) => !c.correct).map((c) => plain(answerOf(c))).filter(Boolean);
      if (type === 'multiple_select_quiz' && right.length > 1) front += ' <i>(choose all that apply)</i>';
    } else if (type === 'open_ended') {
      const right = choices.filter((c) => c.correct !== false);
      if (!right.length) { skipped.push({ text, reason: 'no accepted answer' }); continue; }
      back = right.map(answerOf).join('; ');
    } else if (type === 'jumble') {
      if (choices.length < 2) { skipped.push({ text, reason: 'puzzle without pieces' }); continue; }
      front = 'Put in order: ' + front;
      back = choices.map(answerOf).join(' → ');
    } else if (type === 'slider') {
      const r = q.choiceRange || {};
      if (r.correct == null) { skipped.push({ text, reason: 'slider without an answer' }); continue; }
      back = textToHtml(String(r.correct));
    } else {
      const names = { survey: 'poll', feedback: 'feedback', content: 'slide', word_cloud: 'word cloud', open_question: 'open question', brainstorm: 'brainstorm', drop_pin: 'pin on image', pin_it: 'pin on image', scale: 'scale', nps: 'scale' };
      skipped.push({ text, reason: `${names[type] || type.replace(/_/g, ' ')}: no right answer` });
      continue;
    }
    if (!plain(front) || !plain(back)) { skipped.push({ text, reason: 'a side is empty' }); continue; }
    const c = { front, back, type: 'basic', tags: ['kahoot'] };
    if (wrong.length) c.wrong = wrong.slice(0, 5);
    if (pictures && /^https?:\/\//.test(q.image || '') && !STOCK.test(q.imageMetadata?.origin || '')) { c.imageUrl = q.image; c.imageSide = 'front'; }
    cards.push(c);
  }
  return result(k.title, cards, skipped);
}

// ======================================================================= spreadsheets

/** RFC 4180 CSV (quotes, doubled quotes, line breaks in quotes); tab-separated when it has tabs and no commas outside quotes. */
export function parseCsv(text) {
  const s = String(text ?? '').replace(/^﻿/, '');
  const firstLine = s.split('\n', 1)[0];
  const delim = firstLine.includes('\t') && !firstLine.includes(',') ? '\t' : firstLine.split(';').length > firstLine.split(',').length ? ';' : ',';
  const rows = [];
  let row = [], cell = '', q = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (q) {
      if (ch === '"') { if (s[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += ch;
    } else if (ch === '"' && cell === '') q = true;
    else if (ch === delim) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && s[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => String(c).trim() !== ''));
}

const low = (s) => String(s ?? '').toLowerCase().replace(/\s+/g, ' ').trim();

/**
 * Rows (CSV or a sheet) → cards. Knows the Kahoot, Blooket and Gimkit templates (CueDeck's own
 * exports among them); anything else is read as front, back (a "term, definition" or
 * "question, answer" header row is skipped).
 */
export function fromRows(rows, { direction = 'term' } = {}) {
  const hi = rows.findIndex((r) => r.some((c) => /^question\b/i.test(String(c).trim()) || /^question text/i.test(low(c))));
  const head = hi >= 0 ? rows[hi].map(low) : [];
  const col = (re) => head.findIndex((c) => re.test(c));
  // Kahoot / Blooket: answers in columns, the right one(s) by number.
  const qCol = col(/^question( text)?\b(?! #)/);
  const answerCols = head.map((c, i) => (/^answer \d/.test(c) ? i : -1)).filter((i) => i >= 0);
  const correctCol = col(/^correct answer\(s\)|^correct answers?\b(?!.*\d)/);
  if (hi >= 0 && qCol >= 0 && answerCols.length >= 2 && correctCol >= 0 && !/incorrect/.test(head.join('|'))) {
    const tool = head.some((c) => c.includes('question #')) ? 'blooket' : 'kahoot';
    return choiceRows(rows.slice(hi + 1), { qCol, answerCols, correctCol, tag: tool });
  }
  // Gimkit: correct answer + incorrect answers.
  const gq = col(/^question$/), gc = col(/^correct answer$/), gw = head.map((c, i) => (/^incorrect answer/.test(c) ? i : -1)).filter((i) => i >= 0);
  if (hi >= 0 && gq >= 0 && gc >= 0) {
    const cards = [], skipped = [];
    for (const r of rows.slice(hi + 1)) {
      const q = String(r[gq] ?? '').trim(), a = String(r[gc] ?? '').trim();
      if (!q || !a) { if (q || a) skipped.push({ text: (q || a).slice(0, 80), reason: 'a side is empty' }); continue; }
      const c = { front: textToHtml(q), back: textToHtml(a), type: 'basic', tags: ['gimkit'] };
      const wrong = gw.map((i) => String(r[i] ?? '').trim()).filter(Boolean);
      if (wrong.length) c.wrong = wrong;
      cards.push(c);
    }
    return result('', cards, skipped);
  }
  // Two columns.
  let body = rows;
  if (body.length && /^(term|front|question|word|prompt)s?$/i.test(String(body[0][0] ?? '').trim()) && /^(definition|back|answer|meaning)s?$/i.test(String(body[0][1] ?? '').trim())) body = body.slice(1);
  const cards = [], skipped = [];
  for (const r of body) {
    const a = String(r[0] ?? '').trim(), b = String(r[1] ?? '').trim();
    if (!a || !b) { if (a || b) skipped.push({ text: (a || b).slice(0, 80), reason: 'a side is empty' }); continue; }
    const c = quizletCard(a, b, direction);
    c.tags = [];
    cards.push(c);
  }
  return result('', cards, skipped);
}

function choiceRows(rows, { qCol, answerCols, correctCol, tag }) {
  const cards = [], skipped = [];
  for (const r of rows) {
    const q = String(r[qCol] ?? '').trim();
    const answers = answerCols.map((i) => String(r[i] ?? '').trim());
    if (!q && !answers.some(Boolean)) continue;
    const nums = String(r[correctCol] ?? '').split(/[^\d]+/).map(Number).filter((n) => n >= 1 && n <= answers.length && answers[n - 1]);
    if (!q || !nums.length) { skipped.push({ text: (q || answers.join(' / ')).slice(0, 80), reason: q ? 'no right answer marked' : 'no question' }); continue; }
    const right = nums.map((n) => answers[n - 1]);
    const c = { front: textToHtml(q), back: right.map(textToHtml).join(', '), type: 'basic', tags: [tag] };
    const wrong = answers.filter((a, i) => a && !nums.includes(i + 1));
    if (wrong.length) c.wrong = wrong;
    cards.push(c);
  }
  return result('', cards, skipped);
}

/** An .xlsx file's first sheet as rows of strings. `zip` is a loaded JSZip. */
export async function xlsxRows(zip) {
  const read = (p) => zip.file(p)?.async('string');
  const shared = [];
  const ss = await read('xl/sharedStrings.xml');
  if (ss) for (const m of ss.matchAll(/<si>([\s\S]*?)<\/si>/g)) shared.push(xmlText(m[1]));
  // The first sheet in the workbook's order.
  let sheetPath = 'xl/worksheets/sheet1.xml';
  const wb = await read('xl/workbook.xml'), rels = await read('xl/_rels/workbook.xml.rels');
  const rid = wb && /<sheet\b[^>]*r:id="([^"]+)"/.exec(wb)?.[1];
  const target = rid && rels && new RegExp(`<Relationship\\b[^>]*Id="${rid}"[^>]*Target="([^"]+)"`).exec(rels)?.[1];
  if (target) sheetPath = 'xl/' + target.replace(/^\/?xl\//, '').replace(/^\//, '');
  const sheet = await read(sheetPath);
  if (!sheet) throw new Error('No sheet in this file.');
  const rows = [];
  for (const rm of sheet.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    const row = [];
    for (const cm of rm[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = cm[1], inner = cm[2] || '';
      const ref = /r="([A-Z]+)\d+"/.exec(attrs)?.[1];
      const t = /t="([^"]+)"/.exec(attrs)?.[1];
      let v = '';
      if (t === 's') v = shared[+(/<v>([\s\S]*?)<\/v>/.exec(inner)?.[1] ?? -1)] ?? '';
      else if (t === 'inlineStr') v = xmlText(/<is>([\s\S]*?)<\/is>/.exec(inner)?.[1] || '');
      else v = xmlDecode(/<v>([\s\S]*?)<\/v>/.exec(inner)?.[1] ?? '');
      const idx = ref ? colIndex(ref) : row.length;
      while (row.length < idx) row.push('');
      row[idx] = v;
    }
    rows.push(row);
  }
  return rows.filter((r) => r.some((c) => String(c).trim() !== ''));
}
const colIndex = (letters) => [...letters].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;
const xmlDecode = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&amp;/g, '&');
const xmlText = (s) => xmlDecode([...s.matchAll(/<t\b[^>]*>([\s\S]*?)<\/t>/g)].map((m) => m[1]).join(''));

// ======================================================================= into the library

/**
 * Parsed cards → library cards with ids, leaving out ones already in `existing` (same front and
 * back, loosely). → { cards, duplicates }
 */
export function toLibraryCards(parsed, { uid, existing = [] } = {}) {
  const key = (c) => (plain(c.front) + '\u0000' + plain(c.back)).toLowerCase();
  const have = new Set(existing.map(key));
  const out = [];
  let duplicates = 0;
  for (const c of parsed) {
    const k = key(c);
    if (have.has(k)) { duplicates++; continue; }
    have.add(k);
    const card = { id: uid(), type: c.type || 'basic', front: c.front, back: c.back, hint: '', extra: '', context: '', t: null, tags: c.tags || [], selected: true };
    if (c.wrong?.length) card.wrong = c.wrong;
    if (c.image) { card.image = c.image; card.imageSide = c.imageSide || 'back'; }
    out.push(card);
  }
  return { cards: out, duplicates };
}
