// Rebuild a set in place (docs/PLAN-1.4-easier.md, item 1): the pure parts.
//
// Study progress is keyed by card id ("cardId|ord", lib/reviews.js and the gist's `reviews`), so a
// new card takes over an old card's progress by taking its id. A new card inherits an old one when
// both cover the same idea: the same place in the source (within 20 s of video, or the same PDF
// page) and similar wording. Each old card is inherited at most once, best match first.
import { wordSet, jaccard } from './util.js';

export const NEAR_SECONDS = 20;
export const SIMILAR = 0.3; // Jaccard of content words, front and back together

const words = (c) => wordSet(`${c?.front || ''} ${c?.back || ''}`);

/** Whether two cards sit at the same place in their source. */
export function samePlace(a, b, near = NEAR_SECONDS) {
  const ta = num(a?.t), tb = num(b?.t);
  if (ta != null || tb != null) return ta != null && tb != null && Math.abs(ta - tb) <= near;
  const pa = num(a?.page), pb = num(b?.page);
  if (pa != null || pb != null) return pa != null && pb != null && pa === pb;
  return true; // pasted text: no place, wording alone decides
}
const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/**
 * New cards with old ids where they carry an old card over. Returns
 * { cards, carried: [{ old, card }], added: [card], dropped: [old] }. Inputs are not changed.
 */
export function carryOver(oldCards, newCards, { near = NEAR_SECONDS, similar = SIMILAR } = {}) {
  const olds = (oldCards || []).filter((c) => c && c.id);
  const fresh = (newCards || []).filter(Boolean);
  const ow = olds.map(words), nw = fresh.map(words);
  const pairs = [];
  fresh.forEach((n, i) => olds.forEach((o, j) => {
    if (!samePlace(o, n, near)) return;
    const score = jaccard(ow[j], nw[i]);
    if (score >= similar) pairs.push({ i, j, score });
  }));
  pairs.sort((a, b) => b.score - a.score || a.i - b.i || a.j - b.j);
  const takenNew = new Map(), takenOld = new Set();
  for (const p of pairs) {
    if (takenNew.has(p.i) || takenOld.has(p.j)) continue;
    takenNew.set(p.i, p.j);
    takenOld.add(p.j);
  }
  const carried = [], added = [];
  // Ids an unmatched card can't keep: every old card's (inherited, the card's progress belongs to
  // another card; dropped, a different card would take over its progress) and those already given.
  const taken = new Set(olds.map((o) => o.id));
  const given = new Set([...takenNew.values()].map((j) => olds[j].id));
  const freeId = (id) => {
    let next = id + '-n', k = 2;
    while (taken.has(next) || given.has(next) || fresh.some((c) => c?.id === next)) next = `${id}-n${k++}`;
    return next;
  };
  const cards = fresh.map((n, i) => {
    if (!takenNew.has(i)) {
      // Two cards must never share an id, and a new card never takes an old card's progress by id.
      const card = taken.has(n.id) || given.has(n.id) ? { ...n, id: freeId(n.id) } : n;
      given.add(card.id);
      added.push(card);
      return card;
    }
    const old = olds[takenNew.get(i)];
    const card = { ...n, id: old.id };
    carried.push({ old, card });
    return card;
  });
  const dropped = olds.filter((_, j) => !takenOld.has(j));
  return { cards, carried, added, dropped };
}

/** The rebuilt set: the same id, key, transcript and settings, with the new cards. */
export function rebuiltSet(set, cards) {
  return { ...set, cards: cards.map(({ _busy, _ws, _wb, ...c }) => c), rebuiltAt: Date.now() };
}

/** Why a set can't be rebuilt, or '' when it can. */
export function cantRebuild(set) {
  if (!set) return 'This deck is gone.';
  if (!set.transcript?.segs?.length) {
    return 'This deck has no saved transcript, so CueDeck can\'t make its cards again. Decks imported from a cards-only file or moved from the iPhone keep only their cards.';
  }
  return '';
}
