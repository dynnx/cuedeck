// Text exports. The TSV uses Anki's file headers (Anki 2.1.55+) so File → Import picks the
// right note type, deck and tags columns automatically.
import { cardToNote, sourceUrl, FIELDS } from './anki-notes.js';
import * as visuals from './visuals.js';
import { renderMath } from './math.js';
import { stripHtml, fmtTime, cleanDeckName, escapeHtml, sanitizeHtml, isDataUrl, mathEnd } from './util.js';
import { arrange } from './quiz.js';

const { visualText, renderVisual } = visuals;
// The card's diagram (or an automatic graph of its function); the stored one on an older visuals.js.
const cardVisual = visuals.cardVisual || ((c) => (c?.noAutoVisual || c?.visual?.kind === 'none' ? null : c?.visual || null));

function tsvCell(s) {
  s = String(s ?? '');
  return /[\t\n\r"]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

// Field order of the CueDeck note types (contract D). The TSV columns follow it.
export const TSV_FIELDS = FIELDS;
const TSV_NOTETYPES = { basic: 'CueDeck Basic', reversed: 'CueDeck Both Ways', cloze: 'CueDeck Cloze' };

// Anki import file for the CueDeck note types. Columns: note type, deck, tags, then the
// note type's fields in order (cloze rows have one field fewer). The note types must
// already exist in the collection (they arrive with the first .apkg import or AnkiConnect send).
export function toAnkiTsv(cards, { deckName, source, baseTags = [], includeSource = true, design } = {}) {
  const lines = [
    '#separator:tab',
    '#html:true',
    '#notetype column:1',
    '#deck column:2',
    '#tags column:3',
  ];
  for (const card of cards) {
    const n = cardToNote(card, { source, includeSource, includeMedia: false, baseTags, design });
    const kind = n.kind in TSV_FIELDS ? n.kind : 'basic';
    // Fallbacks keep the columns right if a field is missing from the note.
    const fallback = { Hint: card.hint || '', Context: escapeHtml(card.context || ''), Clip: '' };
    const fields = TSV_FIELDS[kind].map((f) => n.fields[f] ?? fallback[f] ?? '');
    const row = [n.model?.name || TSV_NOTETYPES[kind], cleanDeckName(deckName), n.tags.join(' '), ...fields];
    lines.push(row.map(tsvCell).join('\t'));
  }
  return lines.join('\n') + '\n';
}

// Plain two-column term/definition (Quizlet, Knowt, RemNote, Mochi, spreadsheets).
export function toTwoColumn(cards) {
  return cards.map((c) => {
    const front = stripHtml(c.type === 'cloze' ? c.front.replace(/\{\{c\d+::(.*?)(::.*?)?\}\}/g, '____') : c.front);
    const back = stripHtml(c.type === 'cloze' ? (c.front.match(/\{\{c\d+::(.*?)(::.*?)?\}\}/g) || []).map((m) => m.replace(/\{\{c\d+::(.*?)(::.*?)?\}\}/, '$1')).join(', ') : c.back);
    return `${front.replace(/[\t\r\n]+/g, ' ')}\t${back.replace(/[\t\r\n]+/g, ' ')}`;
  }).join('\n') + '\n';
}

// Text for a Markdown file. Markdown viewers show raw HTML, and stripHtml turns &lt;b&gt; back into
// <b>: a "<" that could start a tag ("<b", "</", "<!", "<?") is written &lt;, and an "&" that
// starts an entity &amp;, so the text reads as written. Inside LaTeX a space goes after the "<"
// instead (TeX ignores it; &lt; would show as is in a Markdown math block).
export function mdText(s) {
  s = String(s ?? '');
  const text = (t) => t.replace(/&(?=#?[a-z0-9]+;)/gi, '&amp;').replace(/<(?=[a-z/!?])/gi, '&lt;');
  let out = '', last = 0;
  for (let i = 0; i < s.length; i++) {
    const end = s[i] === '\\' || s[i] === '$' ? mathEnd(s, i) : -1;
    if (end < 0) continue;
    out += text(s.slice(last, i)) + s.slice(i, end).replace(/<(?=[a-z/!?])/gi, '< ');
    last = end;
    i = end - 1;
  }
  return out + text(s.slice(last));
}

export function toMarkdown(cards, { title, source }) {
  const md = (s) => mdText(stripHtml(s));
  const out = [`# ${mdText(title || 'Flashcards')}`, ''];
  if (source?.url) out.push(`Source: ${mdText(sourceUrl(source, null))}`, '');
  cards.forEach((c, i) => {
    const t = c.t != null ? ` (${fmtTime(c.t)})` : '';
    if (c.type === 'cloze') {
      out.push(`${i + 1}. ${md(c.front.replace(/\{\{c\d+::(.*?)(::.*?)?\}\}/g, '**$1**'))}${t}`);
    } else {
      out.push(`${i + 1}. **Q:** ${md(c.front)}${t}`, `   **A:** ${md(c.back)}`);
    }
    if (c.hint) out.push(`   Hint: ${md(c.hint)}`);
    if (c.extra) out.push(`   _${md(c.extra)}_`);
    const vis = cardVisual(c);
    if (vis) { const v = visualText(vis); if (v) out.push(`   Diagram: ${mdText(v)}`); }
    if (c.context) out.push(`   > ${mdText(String(c.context).replace(/\s+/g, ' ').trim())}`);
    out.push('');
  });
  return out.join('\n');
}

export function toJson(set) {
  const clean = { ...set, cards: set.cards.map(({ selected, ...c }) => c) };
  return JSON.stringify(clean, null, 2);
}

export function safeFileName(s) {
  return String(s || 'cuedeck').replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'cuedeck';
}

// ---------------------------------------------------------------- study notes
// One printable page from the cards: sections by part of the video, key terms, diagrams and
// pictures, with a "Test yourself" switch that hides the answers until clicked.
export function toStudyNotes(cards, { title, source } = {}) {
  const esc = escapeHtml;
  // Sanitized, then math drawn as MathML (last, since sanitizers drop <math>).
  const clean = (s) => renderMath(sanitizeHtml(s || ''));
  const cloze = (s, show) => renderMath(sanitizeHtml(s || '').replace(/\{\{c\d+::([\s\S]*?)(?:::([\s\S]*?))?\}\}/g, (_, a) => (show ? `<b class="a">${a}</b>` : a)));
  const timed = cards.filter((c) => c.t != null);
  const end = timed.length ? Math.max(...timed.map((c) => c.t)) : 0;
  const block = Math.max(120, Math.ceil(end / 8 / 60) * 60);
  const terms = cards.filter((c) => c.type === 'reversed');
  const rest = cards.filter((c) => c.type !== 'reversed').sort((a, b) => (a.t ?? Infinity) - (b.t ?? Infinity));
  const groups = new Map();
  for (const c of rest) {
    const k = c.t == null ? -1 : Math.floor(c.t / block);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(c);
  }
  // Links only to http(s) pages (sourceUrl), pictures only as data URLs: the page is a file the
  // person opens in a browser, and a set can come from an imported file or the sync file.
  const link = (t) => (t != null && sourceUrl(source, t) ? `<a class="t" href="${esc(sourceUrl(source, t))}">${fmtTime(t)}</a>` : t != null ? `<span class="t">${fmtTime(t)}</span>` : '');
  const pageUrl = sourceUrl(source, null);
  const item = (c) => {
    const q = c.type === 'cloze' ? `<p class="q">${cloze(c.front, true)}</p>` : `<p class="q">${clean(c.front)}</p><div class="a">${clean(c.back)}</div>`;
    const extra = c.type === 'cloze' ? [c.back, c.extra].filter(Boolean).map(clean).join('<br>') : clean(c.extra);
    const vis = cardVisual(c);
    const fig = vis ? renderVisual(vis) : '';
    const img = isDataUrl(c.image, 'image') ? `<img class="pic" src="${esc(c.image)}" alt="">` : '';
    return `<li class="item">${link(c.t)}<div class="body">${q}${extra ? `<p class="x">${extra}</p>` : ''}${fig}${img}</div></li>`;
  };
  const sections = [...groups.entries()].map(([k, list]) => {
    const head = k < 0 ? 'More' : `${fmtTime(k * block)} – ${fmtTime((k + 1) * block)}`;
    return `<section><h2>${esc(head)}</h2><ol class="items">${list.map(item).join('')}</ol></section>`;
  }).join('');
  const termsHtml = terms.length ? `<section><h2>Key terms</h2><dl class="terms">${terms.map((c) => `<div><dt>${clean(c.front)}</dt><dd class="a">${clean(c.back)}</dd></div>`).join('')}</dl></section>` : '';
  const name = esc(title || 'Study notes');
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${name}: study notes</title>
<style>
:root { --bg: #fff; --text: #1d1d1f; --text2: #6e6e73; --line: rgba(0,0,0,.1); --soft: #f5f5f7; --accent: #0a84ff; color-scheme: light dark; }
@media (prefers-color-scheme: dark) { :root { --bg: #17181b; --text: #f2f2f7; --text2: #aeaeb2; --line: rgba(255,255,255,.1); --soft: #1f2024; } }
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--text); font: 15px/1.55 -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; -webkit-font-smoothing: antialiased; }
main { max-width: 760px; margin: 0 auto; padding: 40px 24px 64px; }
header { border-bottom: 1px solid var(--line); padding-bottom: 18px; margin-bottom: 8px; }
h1 { font-size: 28px; line-height: 1.2; letter-spacing: -.02em; margin: 0 0 6px; }
.meta { color: var(--text2); font-size: 13.5px; font-variant-numeric: tabular-nums; }
.meta a { color: var(--accent); text-decoration: none; }
.controls { display: flex; align-items: center; gap: 8px; margin-top: 14px; font-size: 13.5px; color: var(--text2); cursor: pointer; user-select: none; }
h2 { font-size: 13px; font-weight: 600; color: var(--text2); margin: 30px 0 4px; font-variant-numeric: tabular-nums; }
ol.items { list-style: none; margin: 0; padding: 0; }
.item { display: grid; grid-template-columns: 52px 1fr; gap: 10px; padding: 14px 0; border-top: 1px solid var(--line); }
.item:first-child { border-top: 0; }
.t { font-size: 12.5px; color: var(--text2); text-decoration: none; font-variant-numeric: tabular-nums; padding-top: 2px; }
a.t:hover { color: var(--accent); }
.q { margin: 0; font-weight: 600; }
.a { margin-top: 3px; }
.x { margin: 6px 0 0; color: var(--text2); font-size: 14px; }
.body table { border-collapse: collapse; margin: 8px 0; font-size: 14px; }
.body th, .body td { border: 1px solid var(--line); padding: 5px 9px; text-align: left; vertical-align: top; }
.body th { background: var(--soft); }
.body ol, .body ul { margin: 6px 0; padding-left: 22px; }
math { font-size: inherit; color: currentColor; }
math[display="block"] { display: block math; margin: 10px auto; text-align: center; max-width: 100%; overflow-x: auto; }
.body code { font-family: ui-monospace, Menlo, monospace; font-size: .9em; background: var(--soft); padding: 1px 5px; border-radius: 5px; }
.cd-fig { margin: 12px 0 4px !important; max-width: 460px !important; padding: 14px; border: 1px solid var(--line); border-radius: 12px; }
.cd-fig-cap { text-align: left !important; }
.cdv-a { fill: var(--accent); } .cdv-as { stroke: var(--accent); }
.pic { display: block; max-width: 100%; max-height: 280px; border-radius: 10px; margin-top: 10px; }
dl.terms { margin: 0; }
dl.terms > div { display: grid; grid-template-columns: minmax(120px, 30%) 1fr; gap: 14px; padding: 10px 0; border-top: 1px solid var(--line); }
dl.terms > div:first-child { border-top: 0; }
dt { font-weight: 600; } dd { margin: 0; }
mark { background: rgba(255, 204, 0, .3); color: inherit; border-radius: 3px; padding: 0 .1em; }
body.test .a { background: var(--soft); color: transparent; border-radius: 6px; cursor: pointer; }
body.test .a * { visibility: hidden; }
body.test .a.shown { background: none; color: inherit; }
body.test .a.shown * { visibility: visible; }
@media print { .controls { display: none; } main { padding: 0; } .item, dl.terms > div, .cd-fig { break-inside: avoid; } a { color: inherit; } }
</style></head><body><main>
<header><h1>${name}</h1>
<div class="meta">${pageUrl ? `<a href="${esc(pageUrl)}">${esc(source.title || pageUrl)}</a> · ` : ''}${cards.length} card${cards.length === 1 ? '' : 's'}</div>
<label class="controls"><input type="checkbox" id="test"> Test yourself: hide the answers, click one to show it</label></header>
${termsHtml}${sections}
</main>
<script>
document.getElementById('test').addEventListener('change', function (e) { document.body.classList.toggle('test', e.target.checked); document.querySelectorAll('.a.shown').forEach(function (a) { a.classList.remove('shown'); }); });
document.addEventListener('click', function (e) { var a = e.target.closest && e.target.closest('.a'); if (a && document.body.classList.contains('test')) a.classList.add('shown'); });
</script>
</body></html>
`;
}

// ---------------------------------------------------------------- quiz games
// Each takes quiz items from lib/quiz.js toQuizItems (plain text, 1–3 wrong answers each) and
// writes the tool's own import template exactly, so the file needs no editing before upload.

const oneLine = (s) => String(s ?? '').replace(/[\t\r\n]+/g, ' ').replace(/ {2,}/g, ' ').trim();

// A cell starting with = + - or @ runs as a formula when the file is opened in Excel, Numbers or
// Google Sheets, and card text comes from videos and AI (a HYPERLINK or DDE call would run too).
// A leading ' keeps it text; spreadsheets don't show it. Plain numbers ("-3", "+2.5") stay as they are.
const FORMULA_START = /^[=+\-@\t\r]/;
const PLAIN_NUMBER = /^[+-]?\d[\d,]*(\.\d+)?%?$/;

function csvCell(s) {
  s = String(s ?? '');
  if (FORMULA_START.test(s) && !PLAIN_NUMBER.test(s)) s = "'" + s;
  return /[",\r\n]|^\s|\s$/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
const csvRow = (cells, width = cells.length) => [...cells, ...Array(Math.max(0, width - cells.length)).fill('')].map(csvCell).join(',');

/**
 * Quizlet: Create → Flashcard set → Import, paste. Tab between term and definition, a new line
 * between cards (Quizlet's defaults). Tabs and line breaks inside a card become spaces.
 */
export function toQuizletText(items) {
  return items.map((it) => `${oneLine(it.question)}\t${oneLine(it.correct)}`).join('\n') + '\n';
}

/**
 * Blooket's spreadsheet import template, as the CSV its Google Sheet downloads: row 1 is the
 * title cell "Blooket\nImport Template", row 2 the headers, questions from row 3. 26 columns
 * (A–Z) like the sheet. Time limit in seconds (Blooket allows up to 300). Correct answer = its number.
 */
export const BLOOKET_HEADERS = ['Question #', 'Question Text', 'Answer 1', 'Answer 2', 'Answer 3\n(Optional)', 'Answer 4\n(Optional)', 'Time Limit (sec)\n(Max: 300 seconds)', 'Correct Answer(s)\n(Only include Answer #)'];
export function toBlooketCsv(items, { timeLimit = 20 } = {}) {
  const t = Math.max(1, Math.min(300, Math.round(+timeLimit || 20)));
  const rows = [csvRow(['Blooket\nImport Template'], 26), csvRow(BLOOKET_HEADERS, 26)];
  items.forEach((it, i) => {
    const { options, correct } = arrange(it);
    rows.push(csvRow([String(i + 1), oneLine(it.question), ...[0, 1, 2, 3].map((k) => oneLine(options[k] ?? '')), String(t), String(correct + 1)], 26));
  });
  return rows.join('\n') + '\n';
}

/**
 * Gimkit's "Gimkit Spreadsheet Import Template" (the question + answers one), as its CSV:
 * a title row, the header row, then one question per row. The correct answer has its own
 * column, so no shuffling is needed; Gimkit shuffles in the game.
 */
export const GIMKIT_HEADERS = ['Question', 'Correct Answer', 'Incorrect Answer 1', 'Incorrect Answer 2', 'Incorrect Answer 3'];
export function toGimkitCsv(items) {
  const rows = [csvRow(['Gimkit Spreadsheet Import Template'], 5), csvRow(GIMKIT_HEADERS)];
  for (const it of items) rows.push(csvRow([oneLine(it.question), oneLine(it.correct), ...[0, 1, 2].map((k) => oneLine(it.wrong?.[k] ?? ''))]));
  return rows.join('\r\n') + '\r\n';
}

// Kahoot's quiz spreadsheet template (support.kahoot.com, "How to import questions from a
// spreadsheet"): instructions in B2–B6, headers in row 8 (B–H), questions from row 9 with
// their number in column A. Kahoot accepts the time limits in the template's list.
export const KAHOOT_TIME_LIMITS = [5, 10, 20, 30, 60, 90, 120, 240];
export const KAHOOT_HEADERS = ['Question - 120 max length', 'Answer 1 - 75 max length', 'Answer 2 - 75 max length', 'Answer 3 - 75 max length', 'Answer 4 - 75 max length', 'Time limit', 'Correct answer(s)'];
const KAHOOT_NOTES = [
  'Quiz template',
  'Add questions, at least two answer alternatives, time limit and choose correct answers (at least one). Have fun creating your awesome quiz!',
  'Remember: questions have a limit of 120 characters and answers can have 75 characters max. Text will turn red in Excel or Google Docs if you exceed this limit. If several answers are correct, separate them with a comma.',
  'Made with CueDeck.',
  'And remember,  if you\'re not using Excel you need to export to .xlsx format before you upload to Kahoot!',
];

/** Rows of [column letter, value] for the Kahoot sheet; exported for tests. */
export function kahootRows(items, { timeLimit = 20 } = {}) {
  const t = KAHOOT_TIME_LIMITS.includes(+timeLimit) ? +timeLimit : 20;
  const rows = new Map();
  KAHOOT_NOTES.forEach((text, i) => rows.set(2 + i, [['B', text, 'note']]));
  rows.set(8, KAHOOT_HEADERS.map((hd, i) => ['BCDEFGH'[i], hd, 'head']));
  items.forEach((it, i) => {
    const { options, correct } = arrange(it);
    rows.set(9 + i, [['A', i + 1], ['B', oneLine(it.question)], ...[0, 1, 2, 3].map((k) => ['CDEF'[k], oneLine(options[k] ?? '')]), ['G', t], ['H', correct + 1]]);
  });
  return rows;
}

/** Kahoot .xlsx bytes (Uint8Array). Needs JSZip (window.JSZip in the side panel). */
export async function toKahootXlsx(items, { JSZip, timeLimit = 20 } = {}) {
  return xlsx(kahootRows(items, { timeLimit }), { JSZip, cols: [[1, 1, 6], [2, 2, 60], [3, 6, 28], [7, 8, 16]] });
}

// A minimal SpreadsheetML workbook (one sheet, shared strings, two styles) that Excel, Numbers,
// LibreOffice and Google Sheets open.
const xmlEsc = (s) => String(s).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

async function xlsx(rows, { JSZip, cols = [], sheetName = 'Sheet1' }) {
  if (!JSZip) throw new Error('JSZip is not loaded.');
  const strings = [];
  const index = new Map();
  const si = (s) => { if (!index.has(s)) { index.set(s, strings.length); strings.push(s); } return index.get(s); };
  const STYLE = { head: 1, note: 2 };
  const nums = [...rows.keys()].sort((a, b) => a - b);
  let lastCol = 'A';
  const sheetRows = nums.map((r) => {
    const cells = rows.get(r).filter(([, v]) => v !== '' && v != null).map(([col, v, style]) => {
      if (col > lastCol) lastCol = col;
      const s = STYLE[style] ? ` s="${STYLE[style]}"` : '';
      if (typeof v === 'number') return `<c r="${col}${r}"${s}><v>${v}</v></c>`;
      return `<c r="${col}${r}"${s} t="s"><v>${si(String(v))}</v></c>`;
    }).join('');
    return `<row r="${r}">${cells}</row>`;
  }).join('');
  const last = nums.length ? nums[nums.length - 1] : 1;
  const colsXml = cols.length ? `<cols>${cols.map(([a, b, w]) => `<col min="${a}" max="${b}" width="${w}" customWidth="1"/>`).join('')}</cols>` : '';
  const NS = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
  const zip = new JSZip();
  // No folder entries: Office files list only their parts.
  const file = (name, data) => zip.file(name, data, { createFolders: false });
  file('[Content_Types].xml', `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/><Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/></Types>`);
  file('_rels/.rels', `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${R}/officeDocument" Target="xl/workbook.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/><Relationship Id="rId3" Type="${R}/extended-properties" Target="docProps/app.xml"/></Relationships>`);
  file('docProps/core.xml', `${head}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:creator>CueDeck</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${new Date().toISOString().replace(/\.\d+Z$/, 'Z')}</dcterms:created></cp:coreProperties>`);
  file('docProps/app.xml', `${head}<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>CueDeck</Application></Properties>`);
  file('xl/workbook.xml', `${head}<workbook xmlns="${NS}" xmlns:r="${R}"><sheets><sheet name="${xmlEsc(sheetName)}" sheetId="1" r:id="rId1"/></sheets></workbook>`);
  file('xl/_rels/workbook.xml.rels', `${head}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${R}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${R}/sharedStrings" Target="sharedStrings.xml"/><Relationship Id="rId3" Type="${R}/styles" Target="styles.xml"/></Relationships>`);
  file('xl/styles.xml', `${head}<styleSheet xmlns="${NS}"><fonts count="2"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`);
  file('xl/worksheets/sheet1.xml', `${head}<worksheet xmlns="${NS}" xmlns:r="${R}"><dimension ref="A1:${lastCol}${last}"/><sheetViews><sheetView workbookViewId="0"/></sheetViews><sheetFormatPr defaultRowHeight="15"/>${colsXml}<sheetData>${sheetRows}</sheetData></worksheet>`);
  const total = nums.reduce((n, r) => n + rows.get(r).filter(([, v]) => typeof v === 'string' && v !== '').length, 0);
  file('xl/sharedStrings.xml', `${head}<sst xmlns="${NS}" count="${total}" uniqueCount="${strings.length}">${strings.map((s) => `<si><t xml:space="preserve">${xmlEsc(s)}</t></si>`).join('')}</sst>`);
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}
