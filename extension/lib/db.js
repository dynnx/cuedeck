// Library of card sets in IndexedDB (unlimited storage permission → no size cap).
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

export const putSet = (set) => tx('readwrite', (s) => reqP(s.put({ ...set, updatedAt: Date.now() })));
export const getSet = (id) => tx('readonly', (s) => reqP(s.get(id)));
export const deleteSet = (id) => tx('readwrite', (s) => reqP(s.delete(id)));
export const findByKey = (key) => tx('readonly', (s) => reqP(s.index('key').getAll(key)));

// Light listing (no transcript, no media) for the Library view.
export async function listSets() {
  const all = await tx('readonly', (s) => reqP(s.getAll()));
  return all
    .map((x) => ({
      id: x.id, key: x.key, title: x.source?.title, channel: x.source?.channel, url: x.source?.url,
      kind: x.source?.kind, count: x.cards?.length || 0, exported: (x.cards || []).filter((c) => c.exported).length,
      createdAt: x.createdAt, updatedAt: x.updatedAt, deckName: x.deckName,
    }))
    .sort((a, b) => b.updatedAt - a.updatedAt);
}

export async function clearAll() {
  return tx('readwrite', (s) => reqP(s.clear()));
}
