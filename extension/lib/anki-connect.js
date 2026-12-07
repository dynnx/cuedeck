// AnkiConnect client (legacy API, version 6 — supported by every AnkiConnect release).
// Requests must come from an extension page (side panel / service worker), never from a
// content script: AnkiConnect allows chrome-extension:// origins by default.
import { CSS, MODELS, cardToNote } from './anki-notes.js';
import { dataUrlToBase64, cleanDeckName } from './util.js';

export const ANKICONNECT_CODE = '2055492159';

export class AnkiConnectError extends Error {
  constructor(message, hint = '') {
    super(message);
    this.hint = hint;
  }
}

export function client(url = 'http://127.0.0.1:8765', key = '') {
  const call = async (action, params = {}, { timeout = 30000 } = {}) => {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeout);
    let res;
    try {
      res = await fetch(url, {
        method: 'POST',
        body: JSON.stringify({ action, version: 6, params, ...(key ? { key } : {}) }),
        signal: ctrl.signal,
      });
    } catch {
      throw new AnkiConnectError("Can't reach Anki.", `Open Anki on this computer and make sure the AnkiConnect add-on (code ${ANKICONNECT_CODE}) is installed. If Anki is already open, quit and reopen it: AnkiConnect starts with Anki.`);
    } finally {
      clearTimeout(t);
    }
    if (res.status === 403) throw new AnkiConnectError('Anki refused the connection.', 'In Anki: Tools → Add-ons → AnkiConnect → Config, make sure "webCorsOriginList" contains "http://localhost" (the default), then restart Anki.');
    const text = await res.text().catch(() => '');
    let json = null;
    try { json = JSON.parse(text); } catch { /* not JSON */ }
    if (!json || typeof json !== 'object' || !('result' in json)) {
      // Something else (often a local web server) holds the port, so AnkiConnect couldn't start.
      if (!json || /<html|<!doctype/i.test(text) || res.status >= 400) {
        const port = (() => { try { return new URL(url).port || '80'; } catch { return '8765'; } })();
        throw new AnkiConnectError(`Another program is using port ${port}, not Anki.`,
          `AnkiConnect couldn't start because port ${port} was taken. Close the other program (often a local web server), then quit and reopen Anki. Or set a different "webBindPort" in AnkiConnect's config and the same port in Settings → Anki.`);
      }
      throw new AnkiConnectError('Unexpected reply from Anki.', 'Update the AnkiConnect add-on and restart Anki.');
    }
    if (json.error) throw new AnkiConnectError(String(json.error));
    return json.result;
  };
  return { call };
}

// Returns {ok, version, permission, decks, models} or throws AnkiConnectError.
export async function status(url, key) {
  const c = client(url, key);
  const perm = await c.call('requestPermission', {}, { timeout: 60000 });
  if (perm?.permission === 'denied') throw new AnkiConnectError('Anki denied access.', 'Approve the request in Anki\'s pop-up, or add this extension in AnkiConnect\'s config.');
  if (perm?.requireApikey && !key) throw new AnkiConnectError('AnkiConnect needs an API key.', 'Copy the "apiKey" from AnkiConnect\'s config into Settings → Anki.');
  const version = await c.call('version');
  const decks = await c.call('deckNames');
  return { ok: true, version, decks };
}

async function ensureModels(c, kinds) {
  const existing = new Set(await c.call('modelNames'));
  for (const kind of kinds) {
    const m = MODELS[kind];
    if (existing.has(m.name)) {
      // Make sure the fields we write exist (older/edited copies).
      const fields = await c.call('modelFieldNames', { modelName: m.name });
      for (const f of m.fields) {
        if (!fields.includes(f)) {
          try { await c.call('modelFieldAdd', { modelName: m.name, fieldName: f, index: fields.length }); fields.push(f); } catch { /* older AnkiConnect */ }
        }
      }
      continue;
    }
    await c.call('createModel', {
      modelName: m.name,
      inOrderFields: m.fields,
      css: CSS,
      isCloze: m.type === 1,
      cardTemplates: m.templates.map((t) => ({ Name: t.name, Front: t.qfmt, Back: t.afmt })),
    });
  }
}

// Stock note types ("Basic", "Basic (and reversed card)", "Cloze") for people who prefer them.
function toStock(note) {
  const extraBits = [note.fields.Extra, note.fields.Media, note.fields.Source].filter(Boolean).join('<br><br>');
  if (note.kind === 'cloze') {
    return { modelName: 'Cloze', fields: { Text: note.fields.Text, 'Back Extra': extraBits } };
  }
  return {
    modelName: note.kind === 'reversed' ? 'Basic (and reversed card)' : 'Basic',
    fields: { Front: note.fields.Front, Back: [note.fields.Back, extraBits].filter(Boolean).join('<br><br>') },
  };
}

/**
 * Add cards to Anki. Returns { added, duplicates, failed:[{card, error}], noteIds }.
 * onProgress(n, total)
 */
export async function addCards({ url, key, deckName, cards, source, baseTags, includeSource, includeMedia, noteStyle = 'cuedeck', allowDuplicates = false, onProgress }) {
  const c = client(url, key);
  deckName = cleanDeckName(deckName);
  await status(url, key);
  await c.call('createDeck', { deck: deckName });

  const notes = cards.map((card) => ({ card, note: cardToNote(card, { source, includeSource, includeMedia, baseTags }) }));
  if (noteStyle === 'cuedeck') await ensureModels(c, [...new Set(notes.map((n) => n.note.kind))]);

  // Store media first; AnkiConnect may rename files, so rewrite references.
  let done = 0;
  for (const { note } of notes) {
    for (const md of note.media) {
      const stored = await c.call('storeMediaFile', { filename: md.name, data: dataUrlToBase64(md.dataUrl) });
      if (stored && stored !== md.name) {
        for (const f of Object.keys(note.fields)) note.fields[f] = note.fields[f].split(md.name).join(stored);
      }
    }
  }

  const payload = notes.map(({ note }) => {
    const base = noteStyle === 'stock' ? toStock(note) : { modelName: note.model.name, fields: note.fields };
    return {
      deckName,
      modelName: base.modelName,
      fields: base.fields,
      tags: note.tags,
      options: { allowDuplicate: allowDuplicates, duplicateScope: 'deck', duplicateScopeOptions: { deckName, checkChildren: false } },
    };
  });

  // Find which can be added (duplicates etc.) so one bad note doesn't fail the batch.
  let checks = null;
  try {
    checks = await c.call('canAddNotesWithErrorDetail', { notes: payload });
  } catch {
    try {
      const ok = await c.call('canAddNotes', { notes: payload });
      checks = ok.map((canAdd) => ({ canAdd, error: canAdd ? null : 'cannot create note because it is a duplicate' }));
    } catch { checks = payload.map(() => ({ canAdd: true })); }
  }

  const result = { added: 0, duplicates: 0, failed: [], noteIds: new Array(cards.length).fill(null) };
  const addable = [];
  checks.forEach((ch, i) => {
    if (ch.canAdd) addable.push(i);
    else if (/duplicate/i.test(ch.error || '')) result.duplicates++;
    else result.failed.push({ card: notes[i].card, error: ch.error || 'Anki rejected this card' });
  });

  // Add in batches of 50; on a batch error fall back to one-by-one.
  for (let b = 0; b < addable.length; b += 50) {
    const idx = addable.slice(b, b + 50);
    try {
      const ids = await c.call('addNotes', { notes: idx.map((i) => payload[i]) }, { timeout: 120000 });
      ids.forEach((id, j) => {
        if (id) { result.added++; result.noteIds[idx[j]] = id; }
        else result.failed.push({ card: notes[idx[j]].card, error: 'Anki rejected this card' });
      });
    } catch {
      for (const i of idx) {
        try {
          const id = await c.call('addNote', { note: payload[i] });
          result.added++;
          result.noteIds[i] = id;
        } catch (e) {
          if (/duplicate/i.test(e.message)) result.duplicates++;
          else result.failed.push({ card: notes[i].card, error: e.message });
        }
      }
    }
    done = Math.min(addable.length, b + 50);
    onProgress?.(done, addable.length);
  }
  return result;
}

export async function openDeckInBrowser(url, key, deckName) {
  try { await client(url, key).call('guiBrowse', { query: `deck:"${cleanDeckName(deckName)}"` }); } catch { /* optional */ }
}
