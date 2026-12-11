// Sync with the CueDeck iPhone app (and other browsers) through one file, cuedeck-sync.json, in a
// secret GitHub Gist in the user's own account. The contract is docs/SYNC.md.
//
// Browsers own `decks` and `design`. `reviews` (study progress) come from the iPhone app and from
// the browser's own study page; per card the newer review wins. A browser reads the remote file,
// merges its library and reviews in, and writes back only when something changed, carrying any key
// it doesn't know through untouched.
//
// `edits` are card changes made on the iPhone to decks a browser owns: a browser applies the ones
// for its own sets (newer than the set) during the merge and drops the keys it has seen.
//
// The pure parts (buildDeck, buildLocalDoc, mergeDocs) have no browser dependencies and are
// unit-tested; the gist client takes an injectable fetch.
import { renderVisual, cardVisual } from './visuals.js';
import { sanitizeHtml } from './util.js';
import { DEFAULTS } from './settings.js';
import { phoneDecksFrom, PHONE_DECKS_KEY } from './phone-decks.js';
import { shownName, templateDeckName, renameSet } from './deck-name.js';
import { mergeExams } from './exam.js';
import { mergePractice } from './practice.js';

export const FORMAT = 'cuedeck-sync';
export const VERSION = 1;
export const FILE = 'cuedeck-sync.json';
export const SUBLING_FILE = 'subling-sync.json';
export const DESC = 'CueDeck sync';
export const GH = 'https://api.github.com';
export const TOKEN_URL = 'https://github.com/settings/personal-access-tokens/new';

const DAY = 24 * 3600 * 1000;
export const KEEP_TOMBSTONES = 30 * DAY;
export const IMAGE_MAX = 150000; // characters of one data URL
export const IMAGES_TOTAL = 3000000; // characters of images in the whole file
export const FILE_MAX = 8 * 1024 * 1024; // keep the whole file under this many bytes (UTF-8)

/** Bytes of a string as UTF-8, as GitHub counts a file's size. */
export const byteLength = (s) => new TextEncoder().encode(s).length;

const CARD_KEYS = ['id', 'type', 'front', 'back', 'hint', 'extra', 'context', 't', 'page', 'tags', 'visual', 'imageSide'];

export class SyncError extends Error {
  constructor(message, extra = {}) {
    super(message);
    this.name = 'SyncError';
    Object.assign(this, extra);
  }
}

// ======================================================================= pure helpers

export function emptyDoc() {
  return { format: FORMAT, version: VERSION, updated: 0, decks: {}, reviews: {} };
}

/** The Anki deck name a set gets when it has none of its own (same rule as the panel's; `{title}` is the shown name). */
export function defaultDeckName(set, template = DEFAULTS.anki.deck) {
  return templateDeckName(set, template, set?.createdAt || Date.now());
}

const isImage = (v) => typeof v === 'string' && /^data:image\/[\w.+-]+;base64,/.test(v);

/**
 * One library set as a deck entry. `budget` ({ left }) is shared across decks so the whole file
 * stays within IMAGES_TOTAL; without one, images are limited only per card.
 */
export function buildDeck(set, { template, budget } = {}) {
  const src = set.source || {};
  const source = {};
  for (const k of ['title', 'url', 'videoId', 'channel']) if (src[k]) source[k] = src[k];
  if (src.kind === 'pdf') { source.kind = 'pdf'; if (src.pages) source.pages = src.pages; } // cards carry `page`
  const cards = [];
  for (const c of set.cards || []) {
    if (!c || c.selected === false || !c.id) continue;
    const out = {};
    for (const k of CARD_KEYS) if (c[k] !== undefined && c[k] !== null && c[k] !== '') out[k] = c[k];
    if (!out.type) out.type = 'basic';
    if (out.t === undefined) out.t = null;
    // A multiple-choice question's other choices (cards made from an assignment on the iPhone and
    // moved to the library): the phone's quiz exports use them.
    const wrong = Array.isArray(c.wrong) ? c.wrong.filter((w) => typeof w === 'string' && w.trim()) : [];
    if (wrong.length) out.wrong = wrong;
    // The card's own diagram, or a graph drawn from its text (cardVisual). Only a diagram the
    // card carries goes out as `visual`; a drawn one travels as `diagram` alone.
    delete out.visual;
    const vis = cardVisual(c);
    const diagram = vis ? renderVisual(vis) : '';
    if (diagram) {
      out.diagram = diagram;
      if (vis === c.visual) out.visual = c.visual;
    }
    if (isImage(c.image) && c.image.length <= IMAGE_MAX && (!budget || c.image.length <= budget.left)) {
      out.image = c.image;
      if (budget) budget.left -= c.image.length;
    }
    cards.push(out);
  }
  return {
    id: set.id,
    title: shownName(set), // the set's own name if it has one (docs/SYNC.md, Deck names)
    deck: set.deckName || defaultDeckName(set, template),
    source,
    updated: set.updatedAt || set.createdAt || 0,
    cards,
  };
}

/**
 * The browser's side of the file: its library as decks (newest keep their images first), tombstones
 * and design. Sets without cards are not decks; they go in `empty` instead, which mergeDocs uses
 * only to empty a deck the file already has (never written itself).
 */
export function buildLocalDoc(sets, { template, tombstones = {}, design, designUpdated = 0, now = Date.now() } = {}) {
  const doc = emptyDoc();
  const budget = { left: IMAGES_TOTAL };
  const all = (sets || []).filter((s) => s && s.id);
  const live = all.filter((s) => (s.cards || []).length);
  live.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  for (const s of live) doc.decks[s.id] = buildDeck(s, { template, budget });
  doc.empty = {};
  for (const s of all) if (!(s.cards || []).length) doc.empty[s.id] = buildDeck(s, { template });
  for (const [id, ts] of Object.entries(tombstones || {})) {
    if (doc.decks[id] || now - ts > KEEP_TOMBSTONES) continue;
    doc.decks[id] = { id, updated: ts, deleted: true };
  }
  if (design) { doc.design = design; doc.designUpdated = designUpdated; }
  doc.updated = Math.max(0, ...Object.values(doc.decks).map((d) => d.updated || 0));
  delete doc.reviews; // runSync adds this browser's study progress (reviews.js), if any
  if (!Object.keys(doc.empty).length) delete doc.empty;
  return doc;
}

/** How far ahead of this device's clock an `updated` may be before a merge takes it as now. */
export const MAX_AHEAD = DAY;

/**
 * An `updated` as a merge compares it. A stamp more than a day in the future comes from a device
 * whose clock was wrong; taken as it is, it would beat every real change until that date. It counts
 * as now instead.
 */
export function seenAt(t, now = Date.now()) {
  t = +t || 0;
  return t > now + MAX_AHEAD ? now : t;
}
const ahead = (t, now) => (+t || 0) > now + MAX_AHEAD;

/**
 * The winner of a merge as it is written: a stamp from the future is written as now, so the next
 * real change wins. When the other side is the same entry already brought back to an earlier now
 * (a library or study store still holding the future stamp), that side is kept and nothing changes.
 */
function settle(win, lose, now) {
  if (!win || typeof win !== 'object' || !ahead(win.updated, now)) return win;
  if (lose && typeof lose === 'object' && !ahead(lose.updated, now)
    && stable({ ...win, updated: 0 }) === stable({ ...lose, updated: 0 })) return lose;
  return { ...win, updated: now };
}

/** A deck entry without its pictures and stamps, to tell whether two copies differ only in those. */
const bare = (d) => ({ ...d, updated: 0, imagesDropped: undefined, cards: d.cards.map(withoutImage) });
const withoutImage = (c) => { if (!c?.image) return c; const { image, ...rest } = c; return rest; };

/**
 * The file's copy of a deck whose pictures fitDoc left out (`imagesDropped`) stays as it is while
 * the deck hasn't changed: same stamp (or only this side's is from the future) and the same cards
 * apart from pictures. Otherwise the device that has the pictures would put them back on every sync
 * and fitDoc would take them out again.
 */
function keepsDroppedImages(a, b, now) {
  if (!a || !b || !b.imagesDropped || a.deleted || b.deleted || !Array.isArray(a.cards) || !Array.isArray(b.cards)) return false;
  const same = (+a.updated || 0) === (+b.updated || 0) || (ahead(a.updated, now) && !ahead(b.updated, now));
  return same && stable(bare(a)) === stable(bare(b));
}

function pickDeck(a, b, now = Date.now()) {
  if (!a || !b) return settle(a || b, null, now);
  if (keepsDroppedImages(a, b, now)) return settle(b, a, now);
  const ta = seenAt(a.updated, now), tb = seenAt(b.updated, now);
  let win = a, lose = b; // a = local: it wins a tie unless only b is a tombstone
  if (ta !== tb ? tb > ta : (!a.deleted && !!b.deleted)) { win = b; lose = a; }
  return settle(win, lose, now);
}

/** JSON with sorted keys, for comparing documents. */
export function stable(v) {
  if (Array.isArray(v)) return '[' + v.map(stable).join(',') + ']';
  if (v && typeof v === 'object') return '{' + Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => JSON.stringify(k) + ':' + stable(v[k])).join(',') + '}';
  return JSON.stringify(v ?? null);
}

const EDIT_FIELDS = ['front', 'back', 'hint', 'extra'];
/**
 * The card part of an `edits` key that renames the deck ("<deckId>/#title"). Card ids never start
 * with "#" (uid() is letters and digits; imported files are given new ids, import-merge.js), so an
 * older browser looks for a card "#title", doesn't find it and drops the key.
 */
export const TITLE_EDIT = '#title';

/** The deck and card an `edits` entry is about (its own fields, else the "<deckId>/<cardId>" key). */
export function editTarget(key, e) {
  const i = String(key).indexOf('/');
  return { deck: e?.deck || (i > 0 ? key.slice(0, i) : ''), card: e?.card || (i > 0 ? key.slice(i + 1) : '') };
}

/**
 * When a set last changed, for comparing with an edit. A stamp more than a day ahead (saved while
 * this computer's clock was wrong) would beat every edit until that date; the file's copy of the
 * deck, which a sync wrote as now (settle), says when it last went out instead.
 */
function setStamp(set, fileDeck, now) {
  const t = +(set.updatedAt || set.createdAt) || 0;
  if (!ahead(t, now)) return t;
  const f = +fileDeck?.updated || 0;
  return f && !ahead(f, now) ? f : now;
}

/**
 * Apply the iPhone's card edits (`edits` in the file, docs/SYNC.md) to the library.
 * An entry counts when its deck is in the library and it is newer than the set; an older one
 * loses to the browser's version. A stamp more than a day ahead counts as now (seenAt); for a set
 * stamped that far ahead, the file's deck (`decks`, the remote file's) gives its time (setStamp). Either way its key is dropped from the file. Entries for decks
 * this browser doesn't have stay for another browser; entries older than 30 days go.
 * An entry keyed "<deckId>/#title" renames the deck ({ title, updated }; docs/SYNC.md, Deck names):
 * same rule, and `template` (settings.anki.deck) tells whether its Anki deck name must be kept.
 * Returns { sets, changed, drop, applied, renamed, setIds }: `sets` is the library with edited sets
 * replaced (stamped `now`), `changed` the edited sets, `drop` the keys to remove from the file,
 * `applied` how many cards changed or decks were renamed, `renamed` how many of those were renames.
 */
export function applyEdits(sets, edits, now = Date.now(), decks = {}, { template } = {}) {
  const list = sets || [];
  const out = { sets: list, changed: [], drop: [], applied: 0, renamed: 0, setIds: [] };
  if (!edits || typeof edits !== 'object') return out;
  const byId = new Map(list.filter((s) => s?.id).map((s) => [s.id, s]));
  const work = new Map(); // set id → edited copy
  const entries = Object.entries(edits).filter(([, e]) => e && typeof e === 'object')
    .sort((a, b) => seenAt(a[1].updated, now) - seenAt(b[1].updated, now));
  for (const [key, e] of entries) {
    const { deck, card } = editTarget(key, e);
    const updated = seenAt(e.updated, now);
    if (updated && now - updated > KEEP_TOMBSTONES) { out.drop.push(key); continue; }
    const set = byId.get(deck);
    if (!set) continue; // another browser's deck, or one made on the phone
    out.drop.push(key);
    if (updated <= setStamp(set, decks?.[deck], now)) continue; // the browser changed it later
    const copy = work.get(deck) || { ...set, cards: [...(set.cards || [])] };
    if (card === TITLE_EDIT) {
      // A rename on the phone: { title, updated }. '' clears the name (back to the source's title).
      if (typeof e.title !== 'string') continue;
      const r = renameSet(copy, e.title, { template, date: now });
      if (!r.changed) continue;
      work.set(deck, r.set);
      out.applied++;
      out.renamed++;
      continue;
    }
    const i = copy.cards.findIndex((c) => c?.id === card);
    if (i < 0) continue; // already deleted here
    if (e.deleted) {
      copy.cards.splice(i, 1);
    } else {
      const c = { ...copy.cards[i] };
      let diff = false;
      for (const k of EDIT_FIELDS) {
        // The file is written by other devices: only the allowed formatting comes in.
        const v = typeof e[k] === 'string' ? sanitizeHtml(e[k]) : null;
        if (v == null || v === (c[k] ?? '')) continue;
        c[k] = v;
        diff = true;
      }
      if (!diff) continue;
      copy.cards[i] = c;
    }
    work.set(deck, copy);
    out.applied++;
  }
  for (const s of work.values()) s.updatedAt = now;
  out.changed = [...work.values()];
  out.setIds = out.changed.map((s) => s.id);
  if (work.size) out.sets = list.map((s) => work.get(s?.id) || s);
  return out;
}

/**
 * Merge the browser's doc into the remote one. Returns { doc, changed }; changed is true when the
 * result differs from remote (ignoring `updated`), i.e. when it needs writing.
 */
export function mergeDocs(local, remote, now = Date.now(), { dropEdits = [] } = {}) {
  local = local || emptyDoc();
  const base = remote && typeof remote === 'object' && remote.format === FORMAT ? remote : null;
  const doc = { ...(base || {}) };
  doc.format = FORMAT;
  doc.version = Math.max(VERSION, base?.version || 0);

  const cutoff = now - KEEP_TOMBSTONES;
  const decks = {};
  const rd = base?.decks || {}, ld = local.decks || {};
  for (const id of new Set([...Object.keys(rd), ...Object.keys(ld)])) {
    let d = pickDeck(ld[id], rd[id], now);
    if (!d || (d.deleted && (d.updated || 0) < cutoff)) continue;
    decks[id] = d;
  }
  // A set emptied here (every card deleted, in the browser or by the phone's edits) goes out with
  // no cards when it is newer than the file's deck; otherwise its old cards would stay on the phone.
  // A set that never had cards is not sent.
  for (const [id, d] of Object.entries(local.empty || {})) {
    const r = decks[id];
    if (r && !r.deleted && seenAt(d.updated, now) > seenAt(r.updated, now)) decks[id] = settle(d, r, now);
  }
  doc.decks = decks;

  // Reviews belong to the app: per key the newer entry wins (browsers normally bring none). A
  // stamp more than a day ahead counts, and is written, as now (seenAt).
  const reviews = {};
  for (const [k, r] of Object.entries(base?.reviews || {})) reviews[k] = settle(r, null, now);
  for (const [k, r] of Object.entries(local.reviews || {})) {
    const cur = reviews[k];
    if (!cur || seenAt(r?.updated, now) > seenAt(cur?.updated, now)) reviews[k] = settle(r, cur, now);
  }
  doc.reviews = reviews;

  // Test dates (exam.js): per deck the newer one wins, from either side.
  if (local.exams || base?.exams) {
    const exams = mergeExams(base?.exams, local.exams);
    for (const [k, e] of Object.entries(exams)) exams[k] = { ...e, updated: seenAt(e.updated, now) };
    if (Object.keys(exams).length) doc.exams = exams; else delete doc.exams;
  }

  // Practice records (stars, Learn mastery, best scores): per deck the newer one, best scores combined.
  if (local.practice || base?.practice) {
    const practice = mergePractice(base?.practice, local.practice);
    if (Object.keys(practice).length) doc.practice = practice; else delete doc.practice;
  }

  // iPhone edits: keys this browser has seen go, as do entries older than 30 days.
  if (base?.edits && typeof base.edits === 'object') {
    const drop = new Set(dropEdits);
    const edits = {};
    for (const [k, e] of Object.entries(base.edits)) {
      if (drop.has(k) || (e?.updated && e.updated < cutoff)) continue;
      edits[k] = e;
    }
    doc.edits = edits;
  }

  // The card look: the newer `designUpdated` wins, with the same rule for a clock far ahead.
  const mine = local.design ? { design: local.design, updated: +local.designUpdated || 0 } : null;
  const theirs = base?.design ? { design: base.design, updated: +base.designUpdated || 0 } : null;
  const look = mine && (!theirs || seenAt(mine.updated, now) > seenAt(theirs.updated, now)) ? settle(mine, theirs, now) : settle(theirs, null, now);
  if (look && look !== theirs) { doc.design = look.design; doc.designUpdated = look.updated; }

  const strip = (d) => { const { updated, ...rest } = d || {}; return rest; };
  const changed = !base || stable(strip(doc)) !== stable(strip(base));
  doc.updated = changed ? Math.max(now, seenAt(base?.updated, now), seenAt(local.updated, now)) : (base.updated || 0);
  return { doc, changed };
}

/**
 * Keep the file under FILE_MAX bytes: drop the pictures of whole decks, oldest `updated` first (by
 * id on a tie), and mark each such deck `imagesDropped`. Every device that has the same file picks
 * the same decks, and a marked deck keeps its file copy until it changes (keepsDroppedImages), so
 * two browsers never put pictures back and take them out in turn. Bytes, not characters: a library
 * in Japanese or full of math symbols is up to 3 bytes a character, and GitHub serves a file over
 * 10 MB only through git. Returns { doc, text }; `doc` is a copy when pictures were dropped.
 */
export function fitDoc(doc, max = FILE_MAX) {
  let text = JSON.stringify(doc);
  if (byteLength(text) <= max) return { doc, text };
  const out = { ...doc, decks: { ...(doc.decks || {}) } };
  const order = Object.entries(out.decks)
    .filter(([, d]) => d && !d.deleted && Array.isArray(d.cards) && d.cards.some((c) => c?.image))
    .sort(([ia, a], [ib, b]) => ((+a.updated || 0) - (+b.updated || 0)) || (ia < ib ? -1 : ia > ib ? 1 : 0));
  for (const [id, d] of order) {
    out.decks[id] = { ...d, cards: d.cards.map(withoutImage), imagesDropped: true };
    text = JSON.stringify(out);
    if (byteLength(text) <= max) return { doc: out, text };
  }
  throw new SyncError('Your library is too big to sync (over 8 MB even without pictures). Delete some old sets from the library.');
}

/** fitDoc's text: the file as it is written. */
export const fitFile = (doc, max = FILE_MAX) => fitDoc(doc, max).text;

// ======================================================================= GitHub gist client

function friendlyNetError(e) {
  return new SyncError('Can\'t reach GitHub. Check your internet connection.', { cause: e, network: true });
}

/** fetch for GitHub's API with friendly errors. Returns { res, data }. */
export async function gh(fetchFn, token, method, path, body) {
  // The token goes to GitHub's API and nowhere else, whatever the path.
  const url = new URL(String(path).startsWith('/') ? GH + path : path);
  if (url.origin !== GH) throw new SyncError('Only GitHub\'s API gets the GitHub token.', { status: 0 });
  let res;
  try {
    res = await fetchFn(url.href, {
      method,
      cache: 'no-store',
      credentials: 'omit',
      headers: {
        Authorization: 'Bearer ' + token,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch (e) {
    throw friendlyNetError(e);
  }
  if (res.ok) {
    const text = await res.text();
    try {
      return { res, data: text ? JSON.parse(text) : null };
    } catch (e) {
      // A Wi-Fi sign-in page or a proxy answering in GitHub's place.
      throw new SyncError('Got an answer that isn\'t from GitHub. If this Wi-Fi needs you to sign in, do that and try again.', { cause: e, network: true });
    }
  }
  let msg = '';
  try { msg = String((await res.json()).message || ''); } catch {}
  const hd = (k) => (res.headers?.get ? res.headers.get(k) : null);
  const remaining = hd('x-ratelimit-remaining');
  if (res.status === 429 || (res.status === 403 && (remaining === '0' || /rate limit/i.test(msg)))) {
    let wait = 60000;
    const after = +hd('retry-after') || 0, reset = +hd('x-ratelimit-reset') || 0;
    if (after) wait = after * 1000;
    else if (reset && remaining === '0') wait = Math.max(5000, reset * 1000 - Date.now());
    throw new SyncError(`GitHub asked CueDeck to slow down. Try again in ${Math.max(1, Math.round(wait / 60000))} min.`, { status: res.status, retryAfter: wait, rateLimited: true });
  }
  if (res.status === 401) throw new SyncError('GitHub didn\'t accept this token. It may have expired or been revoked; create a new one.', { status: 401, badToken: true });
  if (res.status === 403) throw new SyncError('This token can\'t use gists. Give it Account permissions → Gists: Read and write (or the gist scope on a classic token).', { status: 403, noPermission: true });
  if (res.status === 404) throw new SyncError('Not found on GitHub. If the token is new, give it Account permissions → Gists: Read and write.', { status: 404 });
  throw new SyncError(`GitHub error ${res.status}${msg ? ': ' + msg : ''}.`, { status: res.status });
}

const gistTime = (g) => Date.parse(g?.updated_at || g?.created_at || 0) || 0;

/** The gist to use: newest with cuedeck-sync.json, else newest with subling-sync.json, else null. */
export async function findGist(fetchFn, token) {
  let own = null, subling = null;
  for (let page = 1; page <= 30; page++) {
    const { data } = await gh(fetchFn, token, 'GET', `/gists?per_page=100&page=${page}`);
    const list = Array.isArray(data) ? data : [];
    for (const g of list) {
      if (!g?.files) continue;
      const t = gistTime(g);
      if (g.files[FILE] && (!own || t > own.t)) own = { id: g.id, t, url: g.html_url, hasFile: true };
      else if (g.files[SUBLING_FILE] && (!subling || t > subling.t)) subling = { id: g.id, t, url: g.html_url, hasFile: false };
    }
    if (list.length < 100) break;
  }
  return own || subling || null;
}

export async function createGist(fetchFn, token, content) {
  try {
    const { data } = await gh(fetchFn, token, 'POST', '/gists', { description: DESC, public: false, files: { [FILE]: { content } } });
    return { id: data.id, url: data.html_url };
  } catch (e) {
    if (e.status === 404) throw new SyncError('This token can\'t create gists. Give it Account permissions → Gists: Read and write (or the gist scope on a classic token).', { status: 404, noPermission: true });
    throw e;
  }
}

/** Our file in the gist: { doc, url, missingFile }. A truncated file (over 1 MB) is read from raw_url without the token. */
export async function readGist(fetchFn, token, id) {
  const { data } = await gh(fetchFn, token, 'GET', '/gists/' + encodeURIComponent(id));
  const f = data?.files?.[FILE];
  if (!f) return { doc: null, url: data?.html_url, missingFile: true };
  let text = f.content;
  if (f.truncated || text == null) {
    // Part of the file is not a damaged file: say "try again", never "delete it".
    const incomplete = () => new SyncError('Couldn\'t read the whole sync file from GitHub. Try again in a minute.', { incomplete: true });
    if (!f.raw_url) throw incomplete();
    let res;
    try { res = await fetchFn(f.raw_url, { cache: 'no-store', credentials: 'omit' }); } catch (e) { throw friendlyNetError(e); }
    if (!res.ok) throw new SyncError(`Couldn't read the sync file from GitHub (${res.status}).`, { status: res.status });
    try { text = await res.text(); } catch (e) { throw friendlyNetError(e); }
    if (+f.size > 0 && byteLength(text) < +f.size) throw incomplete();
  }
  let doc = null;
  try { doc = JSON.parse(text); } catch { throw new SyncError('The sync file on GitHub is damaged (not valid JSON). Delete cuedeck-sync.json from the gist to start over.'); }
  if (!doc || doc.format !== FORMAT) throw new SyncError('The gist\'s cuedeck-sync.json isn\'t a CueDeck sync file.');
  if ((doc.version || 0) > VERSION) throw new SyncError('The sync file was written by a newer CueDeck. Update this extension.');
  return { doc, url: data?.html_url, missingFile: false };
}

/** PATCH only our own file; every other file in the gist (Subling's) is left alone. */
export async function writeFile(fetchFn, token, id, content) {
  await gh(fetchFn, token, 'PATCH', '/gists/' + encodeURIComponent(id), { files: { [FILE]: { content } } });
}

// ======================================================================= runtime

const defaultStorage = {
  get: async () => (await chrome.storage.local.get('syncState')).syncState || {},
  set: (state) => chrome.storage.local.set({ syncState: state }),
};

async function defaultSettings() {
  const { loadSettings } = await import('./settings.js');
  return loadSettings();
}
// Study progress made in this browser (study/ page). Null outside an extension page (tests).
async function defaultReviews() {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return null;
  const { getReviews, setReviews } = await import('./reviews.js');
  const { reviewJSON } = await import('./fsrs.js');
  return {
    get: async () => Object.fromEntries(Object.entries(await getReviews()).map(([k, r]) => [k, reviewJSON(r)])),
    set: (map) => setReviews(map, { silent: true }),
  };
}
// Test dates set in this browser (study/ page). Null outside an extension page (tests).
async function defaultExams() {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return null;
  const { getExams, setExams } = await import('./reviews.js');
  return { get: getExams, set: setExams };
}
// Practice records kept by the study page (chrome.storage 'practice'), minus 'all'.
async function defaultPractice() {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return null;
  const { mergePractice } = await import('./practice.js');
  return {
    get: async () => mergePractice((await chrome.storage.local.get('practice'))?.practice?.decks || {}),
    set: async (decks) => {
      const cur = (await chrome.storage.local.get('practice'))?.practice || {};
      await chrome.storage.local.set({ practice: { ...cur, decks: { ...(cur.decks || {}), ...decks } } });
    },
  };
}
async function defaultSets() {
  const { getAllSets } = await import('./db.js');
  return getAllSets();
}
// Saves a set changed by an iPhone edit. Outside an extension page (tests) there is no library.
async function defaultSave(set) {
  if (typeof indexedDB === 'undefined') return;
  const { putSet } = await import('./db.js');
  await putSet(set, { keepTime: true, silent: true });
}
// The phone's decks, kept for the Library's "On your iPhone" section.
async function defaultPhoneStore(decks) {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) return;
  await chrome.storage.local.set({ [PHONE_DECKS_KEY]: decks });
}

const hashDesign = (d) => stable(d || {});

let running = null;
let queued = null, queuedDeps = null;

/**
 * Sync now. Deps are injectable for tests: { fetch, now, settings, sets, reload, storage, reviews, save, phoneStore }.
 * Returns the new syncState. Errors are stored in syncState.lastError and rethrown.
 * Called while a sync runs, it runs one more sync right after (whatever the number of calls), since
 * the running one may have read the library before the change that asked for this one.
 */
export function syncNow(deps = {}) {
  if (running) {
    queuedDeps = deps;
    queued ||= running.catch(() => {}).then(() => {
      const d = queuedDeps;
      queued = queuedDeps = null;
      return syncNow(d);
    });
    return queued;
  }
  running = runSync(deps).finally(() => { running = null; });
  return running;
}

async function runSync({ fetch: fetchFn = (u, o) => fetch(u, o), now = Date.now(), settings, sets, reload, storage = defaultStorage, reviews: reviewStore, exams, practice, save = defaultSave, phoneStore = defaultPhoneStore, fileMax = FILE_MAX } = {}) {
  // The library as it is when edits are saved (tests that pass `sets` have no library to read).
  if (reload === undefined) reload = sets ? null : defaultSets;
  settings = settings || await defaultSettings();
  const token = (settings.sync?.token || '').trim();
  const state = { ...(await storage.get()) };
  if (!token) throw new SyncError('Add a GitHub token first.', { noToken: true });
  try {
    sets = sets || await defaultSets();

    let gistId = state.gistId, url = state.gistUrl, remote = null, fileThere = false;
    if (gistId) {
      try {
        const r = await readGist(fetchFn, token, gistId);
        remote = r.doc; url = r.url; fileThere = !r.missingFile;
      } catch (e) {
        if (e.status !== 404) throw e;
        gistId = null; // the gist was deleted: look again
      }
    }
    if (!gistId) {
      const found = await findGist(fetchFn, token);
      if (found) {
        gistId = found.id; url = found.url;
        const r = await readGist(fetchFn, token, gistId);
        remote = r.doc; fileThere = !r.missingFile;
      }
    }

    // Card edits made on the iPhone: applied to the library before it is turned into decks.
    const template = settings.anki?.deck;
    let ed = applyEdits(sets, remote?.edits, now, remote?.decks, { template });
    if (ed.changed.length && reload) {
      // The library was read before the gist: a set changed in the meantime (the person editing a
      // card) would be overwritten by the copy read then. Apply the edits to the sets as they are now.
      sets = await reload();
      ed = applyEdits(sets, remote?.edits, now, remote?.decks, { template });
    }
    for (const s of ed.changed) await save(s);
    sets = ed.sets;

    // The card look travels with the decks; it's "changed" when it differs from what we last sent.
    const dh = hashDesign(settings.design);
    if (state.designHash !== dh) { state.designHash = dh; state.designUpdated = now; }
    const tombstones = {};
    for (const [id, ts] of Object.entries(state.tombstones || {})) if (now - ts <= KEEP_TOMBSTONES) tombstones[id] = ts;
    state.tombstones = tombstones;
    const local = buildLocalDoc(sets, { template, tombstones, design: settings.design, designUpdated: state.designUpdated || 0, now });
    // Reviews: this browser's study progress joins the phone's; per card the newer one wins.
    const store = reviewStore === undefined ? await defaultReviews() : reviewStore;
    const mine = store ? await store.get() : {};
    if (store) local.reviews = mine;

    const examStore = exams === undefined ? await defaultExams() : exams;
    const myExams = examStore ? await examStore.get() : null;
    if (myExams && Object.keys(myExams).length) local.exams = myExams;

    const practiceStore = practice === undefined ? await defaultPractice() : practice;
    const myPractice = practiceStore ? await practiceStore.get() : null;
    if (myPractice && Object.keys(myPractice).length) local.practice = myPractice;

    const merged = mergeDocs(local, remote, now, { dropEdits: ed.drop });
    if (store && stable(merged.doc.reviews || {}) !== stable(mine)) await store.set(merged.doc.reviews || {});
    if (examStore && stable(merged.doc.exams || {}) !== stable(myExams || {})) await examStore.set(merged.doc.exams || {});
    if (practiceStore && merged.doc.practice && stable(merged.doc.practice) !== stable(myPractice || {})) await practiceStore.set(merged.doc.practice);
    let { doc, changed } = merged;
    if (!gistId || changed || !fileThere) {
      // Over the size limit, pictures stay out of the file (fitDoc). What is left may be the file
      // as it already is: then there is nothing to write.
      const fit = fitDoc(doc, fileMax);
      if (fit.doc !== doc && remote && fileThere && stable({ ...fit.doc, updated: 0 }) === stable({ ...remote, updated: 0 })) {
        doc = remote; changed = false;
      } else if (!gistId) {
        doc = fit.doc;
        const c = await createGist(fetchFn, token, fit.text);
        gistId = c.id; url = c.url;
      } else {
        doc = fit.doc;
        await writeFile(fetchFn, token, gistId, fit.text);
      }
    }

    await Promise.resolve(phoneStore(phoneDecksFrom(doc))).catch(() => {});
    const live = Object.values(doc.decks).filter((d) => !d.deleted);
    const next = {
      ...state, gistId, gistUrl: url, last: now, lastError: '', wrote: changed || !fileThere,
      decks: live.length, cards: live.reduce((n, d) => n + (d.cards?.length || 0), 0),
    };
    // The side panel shows "N cards edited on your iPhone" (and "renamed") when this changes.
    if (ed.applied) next.lastEdited = { n: ed.applied, at: now, sets: ed.setIds, ...(ed.renamed ? { renamed: ed.renamed } : {}) };
    await storage.set(next);
    return next;
  } catch (e) {
    await storage.set({ ...state, lastError: e.message || String(e), lastErrorAt: now });
    throw e;
  }
}

const MIN = 60000;
export const RETRIES = 6;

/**
 * How long to wait before an automatic sync tries again after `e`, or 0 not to. A rate limit waits
 * as long as GitHub asked (5 s to an hour); a network, server or incomplete-read error waits 30 s,
 * then twice as long each time up to 30 min. Errors a retry can't fix (token, permission, a damaged
 * or newer file, too big) wait for the person. After RETRIES attempts it stops until the next change.
 */
export function retryDelay(e, attempt = 0) {
  if (!e || attempt >= RETRIES) return 0;
  if (e.rateLimited) return Math.min(60 * MIN, Math.max(5000, +e.retryAfter || MIN));
  if (e.network || e.incomplete || e.status >= 500) return Math.min(30 * MIN, 30000 * 2 ** attempt);
  return 0;
}

let timer = null;
let holdUntil = 0; // after a rate limit, no automatic sync before this time
const defaultTimers = { set: (f, ms) => setTimeout(f, ms), clear: (t) => clearTimeout(t) };

/**
 * Sync a few seconds after the last change, when a token is set and auto-sync is on. When GitHub
 * rate-limits or can't be reached, it tries again later (retryDelay); a change meanwhile never
 * syncs before a rate limit is over. `sync` and `timers` are injectable for tests.
 */
export function scheduleSync({ delay = 4000, load = defaultSettings, sync = syncNow, timers = defaultTimers, attempt = 0 } = {}) {
  timers.clear(timer);
  const wait = Math.max(delay, holdUntil - Date.now());
  timer = timers.set(async () => {
    timer = null;
    try {
      const s = await load();
      if (!s.sync?.token || s.sync.auto === false) return;
      await sync({ settings: s });
      holdUntil = 0;
    } catch (e) {
      console.warn('CueDeck sync:', e.message || e);
      const again = retryDelay(e, attempt);
      if (e?.rateLimited) holdUntil = Date.now() + again;
      if (again) scheduleSync({ delay: again, load, sync, timers, attempt: attempt + 1 });
    }
  }, wait);
}
