// Decks made on the iPhone (`ios-…` entries in the sync file, docs/SYNC.md), as Chrome sees them
// (docs/PLAN-1.4-easier.md, item 4). The pure parts: which decks to list, and how one becomes a
// normal library set when the person moves it to the library.
//
// After each sync, lib/sync.js keeps the live `ios-` decks of the merged file in
// chrome.storage.local[PHONE_DECKS_KEY], so the Library can list them without a network call.

export const PHONE_DECKS_KEY = 'syncPhoneDecks';
export const MOVED_PREFIX = 'mv-';

export const isPhoneDeckId = (id) => typeof id === 'string' && id.startsWith('ios-');

/**
 * Made from a recording in the Margin app (docs/MARGIN.md): the id of its deck, of the set it becomes
 * after "Move to library", or of one of its cards. Only the id tells: `source.kind` doesn't survive a
 * move, and a card doesn't carry its source.
 */
export const isMarginDeckId = (id) => typeof id === 'string' && /^(?:mv-)?ios-margin-/.test(id);

/** The live phone decks of a sync file, newest first. */
export function phoneDecksFrom(doc) {
  return Object.values(doc?.decks || {})
    .filter((d) => d && isPhoneDeckId(d.id) && !d.deleted && Array.isArray(d.cards))
    .sort((a, b) => (b.updated || 0) - (a.updated || 0));
}

import { sanitizeHtml, isDataUrl } from './util.js';
import { cleanName } from './deck-name.js';

const CARD_KEYS = ['id', 'type', 'front', 'back', 'hint', 'extra', 'context', 't', 'page', 'tags', 'visual', 'image', 'imageSide', 'wrong'];
const HTML_KEYS = ['front', 'back', 'hint', 'extra'];

/**
 * A phone deck as a library set. The set id is `mv-<old id>`; the cards keep their ids, so the
 * study progress keyed by "cardId|ord" still matches. There is no transcript. A deck renamed on
 * the phone (its title differs from its source's) keeps that title as the set's `name`.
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
    // The sync file is written by other devices: card text keeps only the allowed formatting,
    // a picture must be a data URL, and the rest have the types the library expects.
    for (const k of HTML_KEYS) if (k in out) out[k] = sanitizeHtml(typeof out[k] === 'string' ? out[k] : '');
    if ('context' in out && typeof out.context !== 'string') delete out.context;
    if ('image' in out && !isDataUrl(out.image, 'image')) delete out.image;
    if ('tags' in out) out.tags = Array.isArray(out.tags) ? out.tags.filter((t) => typeof t === 'string') : [];
    if ('wrong' in out) out.wrong = Array.isArray(out.wrong) ? out.wrong.filter((w) => typeof w === 'string') : [];
    if (!['basic', 'cloze', 'reversed'].includes(out.type)) out.type = 'basic';
    out.type = out.type || 'basic';
    if (out.t === undefined) out.t = null;
    return out;
  });
  const name = cleanName(deck.title);
  return {
    id: MOVED_PREFIX + deck.id,
    key: 'moved:' + deck.id,
    ...(name && name !== source.title ? { name } : {}),
    source,
    deckName: deck.deck || '',
    cards,
    origin: 'iphone',
    movedFrom: deck.id,
    createdAt: now,
  };
}
