// AnkiConnect client (legacy API, version 6 — supported by every AnkiConnect release).
// Requests must come from an extension page (side panel / service worker), never from a
// content script: AnkiConnect allows chrome-extension:// origins by default.
import { buildModels, versionMarker, cardToNote, templatesHash, TMPL_MARK_RE } from './anki-notes.js';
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
      throw new AnkiConnectError("Can't reach Anki.", `Open Anki with the AnkiConnect add-on (code ${ANKICONNECT_CODE}), then try again.`);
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

// Look at the CueDeck note types in Anki without changing anything.
// Each entry: { kind, model, exists, fields, fieldsToAdd, current, customised, theirs, css }.
//  current: the styling already carries this version + design.
//  customised: the templates in Anki differ from the ones CueDeck last wrote (the user edited them).
async function planModels(c, design) {
  const models = buildModels(design);
  const marker = versionMarker(design);
  const existing = new Set(await c.call('modelNames'));
  const plan = [];
  for (const kind of Object.keys(models)) {
    const m = models[kind];
    if (!existing.has(m.name)) { plan.push({ kind, model: m, exists: false }); continue; }
    let fields = null;
    try { const f = await c.call('modelFieldNames', { modelName: m.name }); if (Array.isArray(f)) fields = f; } catch { /* older AnkiConnect */ }
    let css = '';
    try { css = (await c.call('modelStyling', { modelName: m.name }))?.css || ''; } catch { /* older AnkiConnect */ }
    const current = css.includes(marker);
    let theirs = null;
    let customised = false;
    if (!current) {
      try { theirs = await c.call('modelTemplates', { modelName: m.name }) || null; } catch { /* keep null */ }
      const stored = TMPL_MARK_RE.exec(css)?.[1];
      if (stored && theirs && typeof theirs === 'object') customised = templatesHash(Object.values(theirs)) !== stored;
    }
    plan.push({ kind, model: m, exists: true, fields, fieldsToAdd: fields ? m.fields.filter((f) => !fields.includes(f)) : [], current, customised, theirs, css });
  }
  return plan;
}

/** Thrown when the user declines a change that needs their OK (adding fields). */
export class CancelledError extends Error {
  constructor() { super('Cancelled.'); this.cancelled = true; }
}

// Bring the CueDeck note types that already exist in Anki up to date: add missing fields
// (never removes or renames the user's fields), then replace templates and styling when the
// version marker in the styling differs. With create, also creates missing types for `kinds`.
// Note types whose templates the user edited in Anki are left alone unless force is set; then
// a copy of their version is saved first as "<name> (my version)".
// confirmFields([{ name, fields }]) -> Promise<bool> is asked before any field is added, since
// adding a field makes Anki's next AnkiWeb sync a one-way full sync. A false answer throws
// CancelledError and changes nothing.
// Returns { updated, missing, current, customised: [names], failed: [{ name, error }] }.
async function ensureModels(c, { design, kinds = [], create = false, force = false, confirmFields } = {}) {
  const plan = await planModels(c, design);
  const updated = [], missing = [], current = [], customised = [], failed = [];
  const touch = (p) => p.exists && !(p.customised && !force);
  const needFields = plan.filter((p) => touch(p) && p.fieldsToAdd.length);
  if (needFields.length && confirmFields) {
    const ok = await confirmFields(needFields.map((p) => ({ name: p.model.name, fields: p.fieldsToAdd })));
    if (!ok) throw new CancelledError();
  }
  for (const p of plan) {
    const m = p.model;
    if (!p.exists) {
      if (create && kinds.includes(p.kind)) {
        await c.call('createModel', {
          modelName: m.name,
          inOrderFields: m.fields,
          css: m.css,
          isCloze: m.type === 1,
          cardTemplates: m.templates.map((t) => ({ Name: t.name, Front: t.qfmt, Back: t.afmt })),
        });
      } else missing.push(m.name);
      continue;
    }
    if (p.customised && !force) { customised.push(m.name); continue; }
    if (p.fieldsToAdd.length) await addMissingFields(c, m, p.fields);
    if (p.current) { current.push(m.name); continue; }
    try {
      if (p.customised) await backupModel(c, m, p);
      // Match our templates to the user's by position, so a renamed card type still updates.
      let names = m.templates.map((t) => t.name);
      const theirNames = p.theirs && typeof p.theirs === 'object' ? Object.keys(p.theirs) : await templateNames(c, m.name);
      if (theirNames && theirNames.length >= m.templates.length) names = theirNames.slice(0, m.templates.length);
      const templates = {};
      m.templates.forEach((t, i) => { templates[names[i]] = { Front: t.qfmt, Back: t.afmt }; });
      await c.call('updateModelTemplates', { model: { name: m.name, templates } });
      await c.call('updateModelStyling', { model: { name: m.name, css: m.css } });
      updated.push(m.name);
    } catch (e) {
      // e.g. a field couldn't be added on a very old AnkiConnect: keep the old look, still add cards.
      failed.push({ name: m.name, error: e.message });
    }
  }
  return { updated, missing, current, customised, failed };
}

async function templateNames(c, modelName) {
  try { return Object.keys(await c.call('modelTemplates', { modelName }) || {}); } catch { return null; }
}

// Save the user's edited version of a note type under a new name before replacing it.
async function backupModel(c, m, p) {
  if (!p.theirs || !p.fields) throw new Error('Could not read your templates to keep a copy.');
  const names = new Set(await c.call('modelNames'));
  let name = `${m.name} (my version)`;
  for (let i = 2; names.has(name); i++) name = `${m.name} (my version ${i})`;
  await c.call('createModel', {
    modelName: name,
    inOrderFields: p.fields,
    css: (p.css || '').replace(/\/\* cuedeck-(template|tmpl) [^*]*\*\/\n?/g, ''),
    isCloze: m.type === 1,
    cardTemplates: Object.entries(p.theirs).map(([Name, t]) => ({ Name, Front: t.Front || '', Back: t.Back || '' })),
  });
}

async function addMissingFields(c, m, known) {
  let fields = known;
  if (!fields) {
    try { fields = await c.call('modelFieldNames', { modelName: m.name }); } catch { return; }
  }
  if (!Array.isArray(fields)) return;
  fields = [...fields];
  for (let i = 0; i < m.fields.length; i++) {
    const f = m.fields[i];
    if (fields.includes(f)) continue;
    // Insert right after the nearest earlier CueDeck field the note type has.
    let index = 0;
    for (let j = i - 1; j >= 0; j--) {
      const at = fields.indexOf(m.fields[j]);
      if (at >= 0) { index = at + 1; break; }
    }
    try {
      await c.call('modelFieldAdd', { modelName: m.name, fieldName: f, index });
      fields.splice(index, 0, f);
    } catch { /* older AnkiConnect: the note type keeps its fields */ }
  }
}

async function permitted(c) {
  const perm = await c.call('requestPermission', {}, { timeout: 60000 });
  if (perm?.permission === 'denied') throw new AnkiConnectError('Anki denied access.', 'Approve the request in Anki\'s pop-up, or add this extension in AnkiConnect\'s config.');
}

/**
 * Update the CueDeck note types already in Anki to the current templates and design.
 * Never creates note types. force: also replace templates the user edited (a copy is kept).
 * confirmFields: see ensureModels.
 * Returns { updated, missing, current, customised: [names], failed: [{ name, error }] }.
 */
export async function syncModels({ url, key, design, force = false, confirmFields } = {}) {
  const c = client(url, key);
  await permitted(c);
  return ensureModels(c, { design, force, confirmFields });
}

/** Read-only check: what syncModels would do. Returns { fieldsToAdd: [{ name, fields }], customised, current, missing, outdated }. */
export async function checkModels({ url, key, design } = {}) {
  const c = client(url, key);
  await permitted(c);
  const plan = await planModels(c, design);
  return {
    fieldsToAdd: plan.filter((p) => p.exists && p.fieldsToAdd.length).map((p) => ({ name: p.model.name, fields: p.fieldsToAdd })),
    customised: plan.filter((p) => p.customised).map((p) => p.model.name),
    current: plan.filter((p) => p.exists && p.current).map((p) => p.model.name),
    outdated: plan.filter((p) => p.exists && !p.current && !p.customised).map((p) => p.model.name),
    missing: plan.filter((p) => !p.exists).map((p) => p.model.name),
  };
}

// Stock note types ("Basic", "Basic (and reversed card)", "Cloze") for people who prefer them.
export function toStock(note) {
  const f = note.fields;
  const hint = f.Hint ? `<div><small>Hint: ${f.Hint}</small></div>` : '';
  const context = f.Context ? `<div><small>From the video: “${f.Context}”</small></div>` : '';
  if (note.kind === 'cloze') {
    const back = [f.Diagram, f.Extra, context, f.Media, f.Source].filter(Boolean).join('<br><br>');
    // Anki's own cloze hint syntax isn't per note, so the hint goes on the back.
    return { modelName: 'Cloze', fields: { Text: f.Text, 'Back Extra': [hint, back].filter(Boolean).join('<br><br>') } };
  }
  const extraBits = [f.Diagram, f.Extra, context, f.Media, f.Source].filter(Boolean).join('<br><br>');
  return {
    modelName: note.kind === 'reversed' ? 'Basic (and reversed card)' : 'Basic',
    fields: { Front: f.Front + (hint && note.kind === 'basic' ? `<br>${hint}` : ''), Back: [f.Back, extraBits].filter(Boolean).join('<br><br>') },
  };
}

/**
 * Add cards to Anki. With noteStyle 'cuedeck', first brings the CueDeck note types up to date
 * (design = settings.design) and creates the ones these cards need.
 * Returns { added, duplicates, failed:[{card, error}], noteIds, customised:[note type names kept as the user edited them] }.
 * confirmFields: asked before fields are added to existing note types (see ensureModels).
 * onProgress(n, total)
 */
export async function addCards({ url, key, deckName, cards, source, baseTags, includeSource, includeMedia, noteStyle = 'cuedeck', allowDuplicates = false, design, onProgress, confirmFields }) {
  const c = client(url, key);
  deckName = cleanDeckName(deckName);
  await status(url, key);
  await c.call('createDeck', { deck: deckName });

  const notes = cards.map((card) => ({ card, note: cardToNote(card, { source, includeSource, includeMedia, baseTags, design }) }));
  const models = noteStyle === 'cuedeck'
    ? await ensureModels(c, { design, kinds: [...new Set(notes.map((n) => n.note.kind))], create: true, confirmFields })
    : null;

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

  const result = { added: 0, duplicates: 0, failed: [], noteIds: new Array(cards.length).fill(null), customised: models?.customised || [] };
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
