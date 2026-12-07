// Text exports. The TSV uses Anki's file headers (Anki 2.1.55+) so File → Import picks the
// right note type, deck and tags columns automatically.
import { cardToNote, sourceUrl, FIELDS } from './anki-notes.js';
import { visualText, renderVisual } from './visuals.js';
import { stripHtml, fmtTime, cleanDeckName, escapeHtml, sanitizeHtml } from './util.js';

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
    return `${front.replace(/\t|\n/g, ' ')}\t${back.replace(/\t|\n/g, ' ')}`;
  }).join('\n') + '\n';
}

export function toMarkdown(cards, { title, source }) {
  const out = [`# ${title || 'Flashcards'}`, ''];
  if (source?.url) out.push(`Source: ${sourceUrl(source, null)}`, '');
  cards.forEach((c, i) => {
    const t = c.t != null ? ` (${fmtTime(c.t)})` : '';
    if (c.type === 'cloze') {
      out.push(`${i + 1}. ${stripHtml(c.front.replace(/\{\{c\d+::(.*?)(::.*?)?\}\}/g, '**$1**'))}${t}`);
    } else {
      out.push(`${i + 1}. **Q:** ${stripHtml(c.front)}${t}`, `   **A:** ${stripHtml(c.back)}`);
    }
    if (c.hint) out.push(`   Hint: ${stripHtml(c.hint)}`);
    if (c.extra) out.push(`   _${stripHtml(c.extra)}_`);
    if (c.visual) { const v = visualText(c.visual); if (v) out.push(`   Diagram: ${v}`); }
    if (c.context) out.push(`   > ${String(c.context).replace(/\s+/g, ' ').trim()}`);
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
  const clean = (s) => sanitizeHtml(s || '');
  const cloze = (s, show) => clean(s).replace(/\{\{c\d+::([\s\S]*?)(?:::([\s\S]*?))?\}\}/g, (_, a) => (show ? `<b class="a">${a}</b>` : a));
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
  const link = (t) => (source?.url && t != null ? `<a class="t" href="${esc(sourceUrl(source, t))}">${fmtTime(t)}</a>` : t != null ? `<span class="t">${fmtTime(t)}</span>` : '');
  const item = (c) => {
    const q = c.type === 'cloze' ? `<p class="q">${cloze(c.front, true)}</p>` : `<p class="q">${clean(c.front)}</p><div class="a">${clean(c.back)}</div>`;
    const extra = c.type === 'cloze' ? [c.back, c.extra].filter(Boolean).map(clean).join('<br>') : clean(c.extra);
    const fig = c.visual ? renderVisual(c.visual) : '';
    const img = c.image ? `<img class="pic" src="${esc(c.image)}" alt="">` : '';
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
<div class="meta">${source?.url ? `<a href="${esc(source.url)}">${esc(source.title || source.url)}</a> · ` : ''}${cards.length} card${cards.length === 1 ? '' : 's'}</div>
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
