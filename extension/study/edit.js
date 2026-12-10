// Changing a card from the study page: edit its text, delete it, or put a deleted one back. Pure
// helpers, unit-tested in tests/study-edit.test.js.
//
// The study page saves the set itself (lib/db.js putSet, so sync sends it), then tells other
// extension pages through chrome.storage.local[CHANGE_KEY] = { set, at, op, id, card?, index? }.
// The side panel applies the same change to the set it has open (applyChange), so it shows the
// change and never saves its older copy over it. A rename is { set, at, op: 'rename', name,
// deckName } (lib/deck-name.js); the side panel sets those on its open set.

export const CHANGE_KEY = 'study.edited';

/** The fields the study page edits. */
export const EDIT_FIELDS = Object.freeze(['front', 'back', 'hint', 'extra']);

const CLOZE = /\{\{c\d+::[\s\S]*?\}\}/;
const blank = (html) => !String(html || '').replace(/<br\s*\/?>|&nbsp;|<[^>]*>/gi, '').trim();

/** What's wrong with an edit, in plain words, or '' when it can be saved. */
export function editProblem(type, fields) {
  if (type === 'cloze') {
    if (blank(fields.front)) return 'The text can\'t be empty.';
    if (!CLOZE.test(fields.front || '')) return 'Mark the gap with {{c1::…}}.';
    return '';
  }
  if (blank(fields.front)) return 'The question can\'t be empty.';
  if (blank(fields.back)) return 'The answer can\'t be empty.';
  return '';
}

/** The card with the edited fields (trimmed); the rest of the card is kept. */
export function applyEdit(card, fields) {
  const out = { ...card };
  for (const k of EDIT_FIELDS) if (k in fields) out[k] = String(fields[k] ?? '').trim();
  return out;
}

/** Remove a card by id: { cards, card, index } (card null and index -1 when it isn't there). */
export function removeCard(cards, id) {
  const list = cards || [];
  const index = list.findIndex((c) => c?.id === id);
  if (index < 0) return { cards: list, card: null, index: -1 };
  return { cards: [...list.slice(0, index), ...list.slice(index + 1)], card: list[index], index };
}

/** Put a deleted card back where it was (or at the end); unchanged if a card with its id is there. */
export function restoreCard(cards, card, index) {
  const list = cards || [];
  if (!card?.id || list.some((c) => c?.id === card.id)) return list;
  const at = Number.isInteger(index) && index >= 0 ? Math.min(index, list.length) : list.length;
  return [...list.slice(0, at), card, ...list.slice(at)];
}

/** Apply a study-page change ({ op, id, card, index }) to another page's copy of the cards. */
export function applyChange(cards, ch) {
  const list = cards || [];
  if (!ch?.id) return list;
  if (ch.op === 'delete') return removeCard(list, ch.id).cards;
  if (ch.op === 'restore') return restoreCard(list, ch.card, ch.index);
  if (ch.op === 'edit' && ch.card) {
    const fields = {};
    for (const k of EDIT_FIELDS) if (k in ch.card) fields[k] = ch.card[k];
    return list.map((c) => (c?.id === ch.id ? { ...c, ...fields } : c));
  }
  return list;
}
