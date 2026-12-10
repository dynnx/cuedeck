// Library → Import (docs/PLAN-1.4-easier.md, item 2). A backup file whose id is already in the
// library merges into the stored set instead of replacing it: the stored fields the file lacks
// (transcript, frames, deck name, tags…) stay, and the cards come from the file. A card whose id
// the stored set also has keeps the stored card's fields the file lacks (its picture, audio,
// "already in Anki" mark).

import { cleanName, shownName } from './deck-name.js';

const present = (v) => v !== undefined && v !== null;
// "__proto__" in a parsed file is an own key; copying it would swap the set's prototype.
const UNSAFE = new Set(['__proto__', 'constructor', 'prototype']);

function fill(stored, file) {
  const out = { ...(stored || {}) };
  for (const [k, v] of Object.entries(file || {})) if (present(v) && !UNSAFE.has(k)) out[k] = v;
  return out;
}

/** The set to store for an imported file. `stored` is the set with the same id, or null. */
export function mergeImport(stored, file, { uid = () => Math.random().toString(36).slice(2), now = Date.now() } = {}) {
  if (!file || !Array.isArray(file.cards)) throw new Error('Not a CueDeck backup.');
  // A hand-edited file can hold nulls or text where a card should be; the library can't show those.
  // A card id never starts with "#": "<deckId>/#title" in the sync file's edits renames a deck.
  const fileCards = file.cards.filter((c) => c && typeof c === 'object' && !Array.isArray(c))
    .map((c) => (typeof c.id === 'string' && c.id.startsWith('#') ? { ...c, id: uid() } : c));
  if (!stored) {
    return withName({ ...file, cards: fileCards, id: file.id || uid(), key: file.key || 'import:' + uid(), createdAt: file.createdAt || now });
  }
  const old = new Map((stored.cards || []).filter((c) => c?.id).map((c) => [c.id, c]));
  const cards = fileCards.map((c) => (c.id && old.has(c.id) ? fill(old.get(c.id), c) : c));
  const merged = fill(stored, { ...file, cards });
  merged.id = stored.id;
  merged.key = stored.key || file.key || 'import:' + uid();
  merged.createdAt = stored.createdAt || file.createdAt || now;
  return withName(merged);
}

// A deck's own name is plain text (lib/deck-name.js); a file can hold anything.
function withName(set) {
  if (!('name' in set)) return set;
  const name = cleanName(set.name);
  const out = { ...set };
  if (name && name !== set.source?.title) out.name = name; else delete out.name;
  return out;
}

/** The question to ask before an import replaces a stored set's cards, or '' when there is nothing to ask. */
export function replaceQuestion(stored, file) {
  if (!stored) return '';
  const a = (stored.cards || []).length, b = (file?.cards || []).length;
  const title = shownName(stored);
  const keep = stored.transcript?.segs?.length ? ' The transcript is kept.' : '';
  return `Replace ${a} card${a === 1 ? '' : 's'} in "${title}" with ${b} from the file?${keep}`;
}
