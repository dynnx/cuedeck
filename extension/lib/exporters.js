// Text exports. The CSV uses Anki's file headers (Anki 2.1.55+) so File → Import picks the
// right note type, deck and tags columns automatically.
import { cardToNote, sourceUrl } from './anki-notes.js';
import { stripHtml, fmtTime, cleanDeckName } from './util.js';

function tsvCell(s) {
  s = String(s ?? '');
  return /[\t\n\r"]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

// Anki import file. Uses Anki's stock note types so no add-on or note type setup is needed.
export function toAnkiTsv(cards, { deckName, source, baseTags = [], includeSource = true }) {
  const lines = [
    '#separator:tab',
    '#html:true',
    '#notetype column:1',
    '#deck column:2',
    '#tags column:5',
  ];
  for (const card of cards) {
    const n = cardToNote(card, { source, includeSource, includeMedia: false, baseTags });
    const extra = [n.fields.Extra, n.fields.Source].filter(Boolean).join('<br><br>');
    let row;
    if (n.kind === 'cloze') {
      row = ['Cloze', cleanDeckName(deckName), n.fields.Text, extra, n.tags.join(' ')];
    } else {
      const back = [n.fields.Back, extra].filter(Boolean).join('<br><br>');
      row = [n.kind === 'reversed' ? 'Basic (and reversed card)' : 'Basic', cleanDeckName(deckName), n.fields.Front, back, n.tags.join(' ')];
    }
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
    if (c.extra) out.push(`   _${stripHtml(c.extra)}_`);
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
