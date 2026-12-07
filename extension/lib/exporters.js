// Text exports. The TSV uses Anki's file headers (Anki 2.1.55+) so File → Import picks the
// right note type, deck and tags columns automatically.
import { cardToNote, sourceUrl } from './anki-notes.js';
import { stripHtml, fmtTime, cleanDeckName, escapeHtml } from './util.js';

function tsvCell(s) {
  s = String(s ?? '');
  return /[\t\n\r"]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

// Field order of the CueDeck note types (contract D). The TSV columns follow it.
export const TSV_FIELDS = {
  basic: ['Front', 'Back', 'Hint', 'Extra', 'Context', 'Media', 'Source', 'Clip'],
  reversed: ['Front', 'Back', 'Hint', 'Extra', 'Context', 'Media', 'Source', 'Clip'],
  cloze: ['Text', 'Hint', 'Extra', 'Context', 'Media', 'Source', 'Clip'],
};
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
