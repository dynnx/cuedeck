// A deck's name (docs/SYNC.md, "Deck names"). A set may have its own `name`; everywhere a deck is
// shown, its name is `name || source.title || 'Untitled'`. Clearing the name goes back to the
// source's title (the video's, the PDF's). Pure: Node tests import it.
import { stripHtml, fillTemplate, cleanDeckName } from './util.js';
import { DEFAULTS } from './settings.js';

export const NAME_MAX = 200;

/**
 * A name as it is stored: plain text (tags and control characters taken out, as for card text),
 * one line, "::" as a space (Anki reads it as a sub-deck), whitespace collapsed, trimmed, at most
 * NAME_MAX UTF-16 units without splitting a surrogate pair. Same rule as the iPhone's. Anything
 * that isn't a string is ''.
 */
export function cleanName(raw) {
  if (typeof raw !== 'string') return '';
  const s = stripHtml(raw).replace(/[\u0000-\u001f\u007f\u2028\u2029]/g, ' ').replace(/::/g, ' ').replace(/\s+/g, ' ').trim();
  if (s.length <= NAME_MAX) return s;
  const cut = /[\ud800-\udbff]/.test(s[NAME_MAX - 1]) ? NAME_MAX - 1 : NAME_MAX;
  return s.slice(0, cut).trim();
}

/** The name a set is shown with. */
export function shownName(set) {
  const name = typeof set?.name === 'string' ? set.name.trim() : '';
  return name || set?.source?.title || 'Untitled';
}

const isoDay = (d) => new Date(d ?? Date.now()).toISOString().slice(0, 10);

/**
 * The Anki deck name a set gets from the template (settings.anki.deck) when it has no deck name of
 * its own. `{title}` is the shown name, so it follows a rename.
 */
export function templateDeckName(set, template = DEFAULTS.anki.deck, date = Date.now()) {
  const s = set?.source || {};
  return cleanDeckName(fillTemplate(template ?? DEFAULTS.anki.deck, {
    title: shownName(set).replace(/::/g, ' '), channel: (s.channel || s.site || '').replace(/::/g, ' '),
    site: s.site || '', date: isoDay(date),
  }));
}

/** Whether any of a set's cards were already sent to Anki. */
export const sentToAnki = (set) => (set?.cards || []).some((c) => c?.exported);

/**
 * A set renamed to `raw` (cleaned; '' or the source's own title clears the name). Returns
 * { set, changed, frozen }: `set` is a new object (the input is left alone).
 *
 * A set without a deck name of its own takes its Anki deck from the template, which follows the
 * name. When some of its cards are already in Anki and the rename would move the deck, the current
 * Anki deck name is kept as the set's `deckName` first (`frozen`), so the cards already there and
 * the ones sent later stay in one deck.
 */
export function renameSet(set, raw, { template, date = Date.now() } = {}) {
  const name = cleanName(raw);
  const out = { ...set };
  if (name && name !== (set?.source?.title || '')) out.name = name;
  else delete out.name;
  const changed = (out.name || '') !== (typeof set?.name === 'string' ? set.name : '');
  let frozen = false;
  if (changed && !set?.deckName && sentToAnki(set)) {
    const before = templateDeckName(set, template, date);
    if (before !== templateDeckName(out, template, date)) { out.deckName = before; frozen = true; }
  }
  return { set: out, changed, frozen };
}

/** One line for the rename field: what happens to the Anki deck. */
export function renameNote(set, template, date = Date.now()) {
  if (set?.deckName) return `Anki deck stays "${set.deckName}".`;
  if (sentToAnki(set)) return `Cards already in Anki stay in "${templateDeckName(set, template, date)}".`;
  return 'The Anki deck name follows the new name.';
}
