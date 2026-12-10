// Decks made on the iPhone (`ios-…` entries in the sync file, docs/SYNC.md), as Chrome sees them
// (docs/PLAN-1.4-easier.md, item 4). The pure parts: which decks to list, and how one becomes a
// normal library set when the person moves it to the library.
//
// After each sync, lib/sync.js keeps the live `ios-` decks of the merged file in
// chrome.storage.local[PHONE_DECKS_KEY], so the Library can list them without a network call.

export const PHONE_DECKS_KEY = 'syncPhoneDecks';
export const MOVED_PREFIX = 'mv-';

export const isPhoneDeckId = (id) => typeof id === 'string' && id.startsWith('ios-');

/** The live phone decks of a sync file, newest first. */
export function phoneDecksFrom(doc) {
  return Object.values(doc?.decks || {})
    .filter((d) => d && isPhoneDeckId(d.id) && !d.deleted && Array.isArray(d.cards))
    .sort((a, b) => (b.updated || 0) - (a.updated || 0));
}

const CARD_KEYS = ['id', 'type', 'front', 'back', 'hint', 'extra', 'context', 't', 'page', 'tags', 'visual', 'image', 'imageSide', 'wrong'];

/**
 * A phone deck as a library set. The set id is `mv-<old id>`; the cards keep their ids, so the
 * study progress keyed by "cardId|ord" still matches. There is no transcript.
 */
export function deckToSet(deck, now = Date.now()) {
  const src = deck?.source || {};
  const source = { title: src.title || deck.title || 'Untitled' };
  for (const k of ['url', 'videoId', 'channel']) if (src[k]) source[k] = src[k];
  source.kind = src.kind || (src.videoId ? 'youtube' : src.url ? 'page' : 'pdf');
  if (src.pages) source.pages = src.pages;
  const cards = (deck.cards || []).filter((c) => c && c.id).map((c) => {
    const out = {};
    for (const k of CARD_KEYS) if (c[k] !== undefined && c[k] !== null && c[k] !== '') out[k] = c[k];
    out.type = out.type || 'basic';
    if (out.t === undefined) out.t = null;
    return out;
  });
  return {
    id: MOVED_PREFIX + deck.id,
    key: 'moved:' + deck.id,
    source,
    deckName: deck.deck || '',
    cards,
    origin: 'iphone',
    movedFrom: deck.id,
    createdAt: now,
  };
}
