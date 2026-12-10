// Library of card sets in IndexedDB (unlimited storage permission → no size cap).
import { shownName } from './deck-name.js';
const DB = 'cuedeck';
const STORE = 'sets';

function open() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) {
        const s = db.createObjectStore(STORE, { keyPath: 'id' });
        s.createIndex('key', 'key');
        s.createIndex('updatedAt', 'updatedAt');
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx(mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const store = t.objectStore(STORE);
    let result;
    Promise.resolve(fn(store)).then((r) => { result = r; });
    t.oncomplete = () => { db.close(); resolve(result); };
    t.onerror = () => { db.close(); reject(t.error); };
  });
}

const reqP = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

// Called after every change to the library (sync listens here; no import of sync.js, so no cycle).
export const changeListeners = new Set();
const changed = (what, id) => { for (const f of changeListeners) { try { f(what, id); } catch (e) { console.warn(e); } } };

// A deleted set leaves a tombstone so other devices drop it too (docs/SYNC.md); saving it again clears it.
async function tombstone(id, add) {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return;
  const { syncState = {} } = await chrome.storage.local.get('syncState');
  const t = { ...(syncState.tombstones || {}) };
  if (add) t[id] = Date.now();
  else if (id in t) delete t[id];
  else return;
  await chrome.storage.local.set({ syncState: { ...syncState, tombstones: t } });
}

// keepTime: store set.updatedAt as given (sync applying iPhone edits stamps its own time).
// silent: don't tell the change listeners (sync saving what it is about to write anyway).
export async function putSet(set, { keepTime = false, silent = false } = {}) {
  const r = await tx('readwrite', (s) => reqP(s.put({ ...set, updatedAt: keepTime && set.updatedAt ? set.updatedAt : Date.now() })));
  await tombstone(set.id, false).catch(() => {});
  if (!silent) changed('put', set.id);
  return r;
}

// Move a phone deck to the library (docs/PLAN-1.4-easier.md, Contracts): the tombstone for its
// `ios-` id is stored before the new set, so the next sync writes both at once.
export async function moveToLibrary(set, phoneId) {
  await tombstone(phoneId, true).catch(() => {});
  return putSet(set);
}
export const getSet = (id) => tx('readonly', (s) => reqP(s.get(id)));
export const getAllSets = () => tx('readonly', (s) => reqP(s.getAll()));
export async function deleteSet(id) {
  const r = await tx('readwrite', (s) => reqP(s.delete(id)));
  await tombstone(id, true).catch(() => {});
  changed('delete', id);
  return r;
}
export const findByKey = (key) => tx('readonly', (s) => reqP(s.index('key').getAll(key)));

// Light listing (no transcript, no media) for the Library view. `title` is the shown name (the
// set's own name, else its source's title); `sourceTitle` the source's.
export async function listSets() {
  const all = await tx('readonly', (s) => reqP(s.getAll()));
  return all
    .map((x) => ({
      id: x.id, key: x.key, title: shownName(x), name: x.name || '', sourceTitle: x.source?.title || '', channel: x.source?.channel, url: x.source?.url,
      kind: x.source?.kind, hasTranscript: !!x.transcript?.segs?.length, origin: x.origin, count: x.cards?.length || 0, exported: (x.cards || []).filter((c) => c.exported).length,
      createdAt: x.createdAt, updatedAt: x.updatedAt, deckName: x.deckName,
    }))
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function clearAll() {
  const ids = (await getAllSets()).map((x) => x.id);
  const r = await tx('readwrite', (s) => reqP(s.clear()));
  for (const id of ids) await tombstone(id, true).catch(() => {});
  changed('clear');
  return r;
}
