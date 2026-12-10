// Rename a deck: Library row ⋯ → Rename, and the pencil next to the name above the cards.
// The rules are in lib/deck-name.js; the set is saved by app.renameSet.
import { promptDialog, toast, errorText } from './ui.js';
import { renameNote, NAME_MAX } from '../lib/deck-name.js';

const SOURCE_WORD = { youtube: 'video', video: 'video', pdf: 'PDF', page: 'page' };

/** Ask for a new name for `set` (a full set). Resolves with the name now shown, or null. */
export async function askRename(app, set) {
  const original = set.source?.title || 'Untitled';
  const word = SOURCE_WORD[set.source?.kind] || 'original';
  const raw = await promptDialog('Rename deck', {
    value: set.name || original, label: 'Deck name', placeholder: original, maxLength: NAME_MAX, ok: 'Rename',
    help: [`Leave it empty to use the ${word} title, "${original}".`, renameNote(set, app.settings.anki.deck)],
  });
  if (raw == null) return null;
  try {
    return await app.renameSet(set.id, raw);
  } catch (e) {
    toast(errorText(e), { kind: 'error' });
    return null;
  }
}
