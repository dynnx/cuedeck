// Sync edge cases that could lose or corrupt someone's decks, edits or study progress: tombstones,
// emptied decks, iPhone edits in odd orders, truncated and damaged files, file size in bytes,
// rate limits and syncs that overlap. Fake GitHub, no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDeck, buildLocalDoc, mergeDocs, syncNow, readGist, fitFile, fitDoc, applyEdits, editTarget, retryDelay, scheduleSync, gh as ghFetch,
  FILE, FORMAT, VERSION, KEEP_TOMBSTONES, SyncError, seenAt, MAX_AHEAD,
} from '../extension/lib/sync.js';
import { DEFAULTS } from '../extension/lib/settings.js';
import { phoneDecksFrom } from '../extension/lib/phone-decks.js';

const NOW = Date.UTC(2026, 11, 7, 12);
const DAY = 86400000;
const bytes = (s) => new TextEncoder().encode(s).length;

const card = (id, over = {}) => ({ id, type: 'basic', front: `Q ${id}?`, back: `A ${id}`, ...over });
const set = (id, cards, over = {}) => ({
  id, key: 'k:' + id, createdAt: NOW - 10 * DAY, updatedAt: NOW - DAY,
  source: { kind: 'youtube', title: 'Deck ' + id, url: 'https://www.youtube.com/watch?v=' + id, videoId: id }, cards, ...over,
});
const edit = (deck, cardId, updated, fields) => ({ [`${deck}/${cardId}`]: { deck, card: cardId, updated, ...fields } });
const fileDoc = (over = {}) => ({ format: FORMAT, version: 1, updated: NOW - DAY, decks: {}, reviews: {}, ...over });

// A gist store that answers like GitHub: list, read (with `size` and truncation over `truncateAt`), create, patch.
function fakeGitHub({ gists = [], truncateAt = Infinity, raw = null, list = null } = {}) {
  const calls = [];
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const fileOut = (g, k, f) => {
    const big = bytes(f.content) > truncateAt;
    return { filename: k, size: bytes(f.content), raw_url: `https://gist.githubusercontent.com/u/${g.id}/raw/${k}`, truncated: big, content: big ? f.content.slice(0, truncateAt) : f.content };
  };
  const full = (g) => ({ id: g.id, html_url: 'https://gist.github.com/' + g.id, updated_at: new Date(NOW - DAY).toISOString(),
    files: Object.fromEntries(Object.entries(g.files).map(([k, f]) => [k, fileOut(g, k, f)])) });
  const fetch = async (url, opts = {}) => {
    const method = opts.method || 'GET';
    calls.push({ url, method, body: opts.body ? JSON.parse(opts.body) : null });
    const u = new URL(url);
    if (u.host === 'gist.githubusercontent.com') {
      const [, , id, , name] = u.pathname.split('/');
      const text = gists.find((g) => g.id === id).files[name].content;
      return raw ? raw(text) : new Response(text);
    }
    if (u.pathname === '/gists' && method === 'GET') return list ? list() : json(gists.map(full));
    if (u.pathname === '/gists' && method === 'POST') {
      const g = { id: 'new' + gists.length, files: JSON.parse(opts.body).files };
      gists.push(g);
      return json(full(g), 201);
    }
    const g = gists.find((x) => x.id === u.pathname.split('/')[2]);
    if (!g) return json({ message: 'Not Found' }, 404);
    if (method === 'PATCH') {
      for (const [k, f] of Object.entries(JSON.parse(opts.body).files)) g.files[k] = { content: f.content };
    }
    return json(full(g));
  };
  return { fetch, gists, calls, writes: () => calls.filter((c) => c.method === 'PATCH' || c.method === 'POST') };
}
function memStorage(init = {}) {
  let state = { ...init };
  return { get: async () => ({ ...state }), set: async (s) => { state = { ...s }; }, get state() { return state; } };
}
const settings = () => ({ ...DEFAULTS, sync: { token: 'good', auto: true } });
const ours = (doc) => ({ id: 'g', files: { [FILE]: { content: JSON.stringify(doc) } } });
const written = (gh, id = 'g') => JSON.parse(gh.gists.find((g) => g.id === id).files[FILE].content);
const run = (gh, over = {}) => syncNow({ fetch: gh.fetch, now: NOW, settings: settings(), storage: memStorage({ gistId: 'g' }), reviews: null, save: async () => {}, phoneStore: async () => {}, ...over });

// ------------------------------------------------------------------ tombstones and decks

test('tombstones: a set made again after it was deleted comes back; an older copy elsewhere does not', () => {
  const remote = fileDoc({ decks: { a: { id: 'a', updated: NOW - 2 * DAY, deleted: true }, b: { id: 'b', updated: NOW - DAY, deleted: true } } });
  const local = buildLocalDoc([set('a', [card('1')], { updatedAt: NOW - DAY }), set('b', [card('2')], { updatedAt: NOW - 3 * DAY })], { now: NOW });
  const { doc } = mergeDocs(local, remote, NOW);
  assert.equal(doc.decks.a.deleted, undefined, 'saved again after the delete: live');
  assert.deepEqual(doc.decks.a.cards.map((c) => c.id), ['1']);
  assert.equal(doc.decks.b.deleted, true, 'a stale copy in another browser does not bring it back');
});

test('tombstones: the 30-day cutoff keeps a fresh one and forgets an old one, on both sides', () => {
  const remote = fileDoc({ decks: {
    fresh: { id: 'fresh', updated: NOW - KEEP_TOMBSTONES + DAY, deleted: true },
    stale: { id: 'stale', updated: NOW - KEEP_TOMBSTONES - 1, deleted: true },
  } });
  const local = buildLocalDoc([], { tombstones: { mine: NOW - KEEP_TOMBSTONES + 1, ancient: NOW - KEEP_TOMBSTONES - DAY }, now: NOW });
  const { doc } = mergeDocs(local, remote, NOW);
  assert.deepEqual(Object.keys(doc.decks).sort(), ['fresh', 'mine']);
});

test('a phone deck deleted on the phone leaves the Library list; one the browser never had stays untouched', () => {
  const phone = { id: 'ios-1', title: 'P', updated: NOW - DAY, origin: 'iphone', cards: [card('ios-1-1')] };
  const remote = fileDoc({ decks: { 'ios-1': phone, 'ios-2': { id: 'ios-2', updated: NOW - DAY, deleted: true } } });
  const { doc, changed } = mergeDocs(buildLocalDoc([], { now: NOW }), remote, NOW);
  assert.equal(changed, false, 'a browser never rewrites the phone\'s decks');
  assert.deepEqual(doc.decks['ios-1'], phone);
  assert.deepEqual(phoneDecksFrom(doc).map((d) => d.id), ['ios-1']);
});

test('a set emptied in the browser goes out empty instead of leaving its old cards in the file', () => {
  const remote = fileDoc({ decks: { a: buildDeck(set('a', [card('1'), card('2')], { updatedAt: NOW - 2 * DAY })) } });
  const emptied = set('a', [], { updatedAt: NOW - DAY });
  const brandNew = set('b', [], { updatedAt: NOW - DAY });
  const { doc, changed } = mergeDocs(buildLocalDoc([emptied, brandNew], { now: NOW }), remote, NOW);
  assert.ok(changed);
  assert.deepEqual(doc.decks.a.cards, [], 'the deleted cards are gone on the phone too');
  assert.equal(doc.decks.a.updated, NOW - DAY);
  assert.equal(doc.decks.b, undefined, 'a set with no cards yet is not sent');
  // An older empty copy doesn't beat a newer full deck.
  const newer = fileDoc({ decks: { a: buildDeck(set('a', [card('1')], { updatedAt: NOW })) } });
  assert.deepEqual(mergeDocs(buildLocalDoc([emptied], { now: NOW }), newer, NOW).doc.decks.a.cards.map((c) => c.id), ['1']);
  // Nothing changed: no write.
  assert.equal(mergeDocs(buildLocalDoc([emptied], { now: NOW }), doc, NOW + 5).changed, false);
});

test('the phone deleting every card of a browser deck empties the deck in the file and drops the edits', async () => {
  const s = set('a', [card('1'), card('2')], { updatedAt: NOW - DAY });
  const remote = fileDoc({ decks: { a: buildDeck(s) }, edits: { ...edit('a', '1', NOW - 1000, { deleted: true }), ...edit('a', '2', NOW - 900, { deleted: true }) } });
  const gh = fakeGitHub({ gists: [ours(remote)] });
  const saved = [];
  await run(gh, { sets: [s], save: async (x) => saved.push(x) });
  assert.deepEqual(saved[0].cards, []);
  const doc = written(gh);
  assert.deepEqual(doc.decks.a.cards, []);
  assert.deepEqual(doc.edits, {});
});

test('a deck the remote wins keeps fields this browser doesn\'t know', () => {
  const remote = fileDoc({ decks: { a: { id: 'a', updated: NOW, cards: [{ ...card('1'), future: { x: 1 } }], future: 'kept' } } });
  const { doc } = mergeDocs(buildLocalDoc([set('a', [card('1')], { updatedAt: NOW - DAY })], { now: NOW }), remote, NOW);
  assert.equal(doc.decks.a.future, 'kept');
  assert.deepEqual(doc.decks.a.cards[0].future, { x: 1 });
});

// ------------------------------------------------------------------ iPhone edits

test('edits: several edits to one card apply oldest first; edit then delete removes it; a delete then an edit stays deleted', () => {
  const s = set('a', [card('1'), card('2'), card('3')], { updatedAt: NOW - DAY });
  const edits = {
    'a/1#2': { deck: 'a', card: '1', updated: NOW - 100, front: 'second' },
    'a/1': { deck: 'a', card: '1', updated: NOW - 200, front: 'first', back: 'B' },
    ...edit('a', '2', NOW - 300, { front: 'edited' }),
    'a/2#del': { deck: 'a', card: '2', updated: NOW - 200, deleted: true },
    'a/3#del': { deck: 'a', card: '3', updated: NOW - 300, deleted: true },
    'a/3': { deck: 'a', card: '3', updated: NOW - 200, front: 'too late' },
  };
  const r = applyEdits([s], edits, NOW);
  assert.deepEqual(r.sets[0].cards.map((c) => [c.id, c.front, c.back]), [['1', 'second', 'B']]);
  assert.equal(r.applied, 5, 'the edit to card 3 came after its delete');
  assert.equal(r.drop.length, 6, 'every key about this deck is dropped');
});

test('edits: no-op edits are dropped without changing or saving the set; bad entries are ignored', () => {
  const s = set('a', [card('1')], { updatedAt: NOW - DAY });
  const edits = { ...edit('a', '1', NOW - 10, { front: 'Q 1?', hint: 42 }), 'a/x': null, 'b/1': 'nonsense' };
  const r = applyEdits([s], edits, NOW);
  assert.equal(r.applied, 0);
  assert.deepEqual(r.changed, []);
  assert.equal(r.sets[0], s);
  assert.deepEqual(r.drop, ['a/1']);
});

test('edits: card ids with slashes are found through the entry\'s own fields; empty fields clear', () => {
  const s = set('a', [card('x/1', { hint: 'old hint' })], { updatedAt: NOW - DAY });
  const r = applyEdits([s], { 'a/x/1': { deck: 'a', card: 'x/1', updated: NOW - 5, hint: '' } }, NOW);
  assert.equal(r.applied, 1);
  assert.equal(r.sets[0].cards[0].hint, '');
  assert.deepEqual(editTarget('a/x/1', null), { deck: 'a', card: 'x/1' });
});

test('edits made while the set was being edited in the browser at the same moment lose (tie goes to the browser)', () => {
  const s = set('a', [card('1')], { updatedAt: NOW - 50 });
  const r = applyEdits([s], edit('a', '1', NOW - 50, { front: 'phone' }), NOW);
  assert.equal(r.applied, 0);
  assert.equal(r.sets[0].cards[0].front, 'Q 1?');
});

test('the library is read again before edits are saved, so a change made during the sync is not overwritten', async () => {
  const start = set('a', [card('1'), card('2')], { updatedAt: NOW - DAY });
  // While the gist was being read, the person fixed card 2 in the side panel.
  const now = { ...start, cards: [start.cards[0], { ...start.cards[1], back: 'fixed in Chrome' }], updatedAt: NOW - 10 };
  const remote = fileDoc({ decks: { a: buildDeck(start) }, edits: edit('a', '1', NOW - 5, { front: 'fixed on the phone' }) });
  const gh = fakeGitHub({ gists: [ours(remote)] });
  const saved = [];
  await run(gh, { sets: [start], reload: async () => [now], save: async (x) => saved.push(x) });
  assert.equal(saved.length, 1);
  assert.deepEqual(saved[0].cards.map((c) => [c.front, c.back]), [['fixed on the phone', 'A 1'], ['Q 2?', 'fixed in Chrome']]);
  assert.deepEqual(written(gh).decks.a.cards.map((c) => c.back), ['A 1', 'fixed in Chrome']);
});

// ------------------------------------------------------------------ reviews

test('reviews: a tie keeps the file\'s entry, an entry for a deleted deck is kept, odd entries pass through', () => {
  const r = (updated, due) => ({ state: 2, step: 0, due, s: 3, d: 5, reps: 1, lapses: 0, last: updated, updated });
  const remote = fileDoc({ reviews: { 'x|0': r(NOW - 5, 1), 'gone|0': r(NOW - DAY, 2), 'odd|0': { state: 'weird' } } });
  const local = { ...buildLocalDoc([], { now: NOW }), reviews: { 'x|0': r(NOW - 5, 99) } };
  const { doc } = mergeDocs(local, remote, NOW);
  assert.equal(doc.reviews['x|0'].due, 1);
  assert.ok(doc.reviews['gone|0']);
  assert.deepEqual(doc.reviews['odd|0'], { state: 'weird' });
});

// ------------------------------------------------------------------ a clock set far ahead

const YEAR = 365 * DAY;
const rv = (updated, due = 1) => ({ state: 2, step: 0, due, s: 3, d: 5, reps: 1, lapses: 0, last: NOW - DAY, updated });

test('seenAt: a stamp more than a day ahead counts as now; up to a day ahead and the past stay as they are', () => {
  assert.equal(MAX_AHEAD, DAY);
  assert.equal(seenAt(NOW + YEAR, NOW), NOW);
  assert.equal(seenAt(NOW + DAY + 1, NOW), NOW);
  assert.equal(seenAt(NOW + DAY, NOW), NOW + DAY, 'a clock a few hours off still counts');
  assert.equal(seenAt(NOW - 5, NOW), NOW - 5);
  assert.equal(seenAt(undefined, NOW), 0);
});

test('a deck from a clock a year ahead no longer wins until then: written as now, and the next real change beats it', () => {
  const future = buildDeck(set('a', [card('old')], { updatedAt: NOW + YEAR }));
  const remote = fileDoc({ decks: { a: future } });
  // Another browser (right clock) made the set again a day ago: still loses to "now"...
  const { doc } = mergeDocs(buildLocalDoc([set('a', [card('new')], { updatedAt: NOW - DAY })], { now: NOW }), remote, NOW);
  assert.deepEqual(doc.decks.a.cards.map((c) => c.id), ['old']);
  assert.equal(doc.decks.a.updated, NOW, '...but it is written back as now');
  // ...and the next change after that wins, as it would against any deck.
  const later = mergeDocs(buildLocalDoc([set('a', [card('new')], { updatedAt: NOW + 60000 })], { now: NOW + 120000 }), doc, NOW + 120000).doc;
  assert.deepEqual(later.decks.a.cards.map((c) => c.id), ['new']);
  // Without the clamp the future deck would have won for a year.
  assert.ok(future.updated > NOW + 300 * DAY);
});

test('a tombstone from a clock far ahead counts as now: a set made again later comes back', () => {
  const remote = fileDoc({ decks: { a: { id: 'a', updated: NOW + YEAR, deleted: true } } });
  const first = mergeDocs(buildLocalDoc([], { now: NOW }), remote, NOW);
  assert.ok(first.changed);
  assert.deepEqual(first.doc.decks.a, { id: 'a', updated: NOW, deleted: true });
  const again = mergeDocs(buildLocalDoc([set('a', [card('1')], { updatedAt: NOW + 1000 })], { now: NOW + 2000 }), first.doc, NOW + 2000);
  assert.equal(again.doc.decks.a.deleted, undefined);
  // The browser's own tombstone with a future stamp is written as now, too.
  const mine = mergeDocs(buildLocalDoc([], { tombstones: { b: NOW + YEAR }, now: NOW }), fileDoc(), NOW);
  assert.equal(mine.doc.decks.b.updated, NOW);
});

test('a library still holding a future stamp doesn\'t rewrite the file on every sync', () => {
  const s = set('a', [card('1')], { updatedAt: NOW + YEAR }); // saved while this computer's clock was a year ahead
  const one = mergeDocs(buildLocalDoc([s], { now: NOW }), fileDoc(), NOW);
  assert.ok(one.changed);
  assert.equal(one.doc.decks.a.updated, NOW);
  const two = mergeDocs(buildLocalDoc([s], { now: NOW + 60000 }), one.doc, NOW + 60000);
  assert.equal(two.changed, false, 'same deck: the file keeps its copy');
  assert.equal(two.doc.decks.a.updated, NOW);
  // An emptied set with a future stamp is not sent over and over either.
  const e = set('a', [], { updatedAt: NOW + YEAR });
  const three = mergeDocs(buildLocalDoc([e], { now: NOW + 120000 }), two.doc, NOW + 120000);
  assert.deepEqual(three.doc.decks.a.cards, []);
  assert.equal(three.doc.decks.a.updated, NOW + 120000);
  assert.equal(mergeDocs(buildLocalDoc([e], { now: NOW + 180000 }), three.doc, NOW + 180000).changed, false);
});

test('reviews: an answer from a clock far ahead counts as now; a later answer wins; the same entry is not rewritten', () => {
  const remote = fileDoc({ reviews: { 'x|0': rv(NOW + YEAR, 1), 'y|0': rv(NOW - DAY, 5) } });
  const local = { ...buildLocalDoc([], { now: NOW }), reviews: { 'x|0': rv(NOW - 5, 99), 'y|0': rv(NOW + YEAR, 7) } };
  const { doc, changed } = mergeDocs(local, remote, NOW);
  assert.ok(changed);
  assert.equal(doc.reviews['x|0'].due, 1, 'the file\'s future answer still counts, as now');
  assert.equal(doc.reviews['x|0'].updated, NOW);
  assert.equal(doc.reviews['y|0'].due, 7, 'a future answer here counts as now and beats an older one');
  assert.equal(doc.reviews['y|0'].updated, NOW);
  // The next answer (right clock) wins.
  const next = { ...buildLocalDoc([], { now: NOW + 60000 }), reviews: { 'x|0': rv(NOW + 30000, 42) } };
  assert.equal(mergeDocs(next, doc, NOW + 60000).doc.reviews['x|0'].due, 42);
  // A study store still holding the future copy of the same answer doesn't rewrite the file.
  const stale = { ...buildLocalDoc([], { now: NOW + 60000 }), reviews: { 'y|0': rv(NOW + YEAR, 7) } };
  const again = mergeDocs(stale, doc, NOW + 60000);
  assert.equal(again.changed, false);
  assert.equal(again.doc.reviews['y|0'].updated, NOW);
});

test('edits: an edit from a clock far ahead counts as now; a set saved with a future stamp still takes later edits', () => {
  // The phone's clock was a year ahead: its edit still applies (it counts as now, after the set).
  const lib = [set('a', [card('1')], { updatedAt: NOW - DAY })];
  const r1 = applyEdits(lib, edit('a', '1', NOW + YEAR, { back: 'future' }), NOW);
  assert.equal(r1.sets[0].cards[0].back, 'future');
  assert.equal(r1.sets[0].updatedAt, NOW);
  // This computer's clock was a year ahead when the set was saved. The file's deck was written as
  // now by an earlier sync (settle), so an edit made after that applies...
  const fut = [set('b', [card('1')], { updatedAt: NOW + YEAR })];
  const decks = { b: { ...buildDeck(fut[0]), updated: NOW - DAY } };
  const r2 = applyEdits(fut, edit('b', '1', NOW - 3600000, { back: 'phone' }), NOW, decks);
  assert.equal(r2.applied, 1);
  assert.equal(r2.sets[0].cards[0].back, 'phone');
  assert.equal(r2.sets[0].updatedAt, NOW, 'and the set is stamped now, the right time again');
  // ...one made before it loses, as it would to any newer set.
  assert.equal(applyEdits(fut, edit('b', '1', NOW - 2 * DAY, { back: 'old' }), NOW, decks).applied, 0);
  // Without the file's deck the set counts as changed now: an edit from before this sync loses.
  assert.equal(applyEdits(fut, edit('b', '1', NOW - 3600000, { back: 'phone' }), NOW).applied, 0);
});

test('sync applies an edit to a set saved with a future stamp, using the file\'s deck time', async () => {
  const s = set('b', [card('1')], { updatedAt: NOW + YEAR });
  const remote = fileDoc({ decks: { b: { ...buildDeck(s), updated: NOW - DAY } }, edits: edit('b', '1', NOW - 3600000, { back: 'phone' }) });
  const gh = fakeGitHub({ gists: [ours(remote)] });
  const saved = [];
  const st = await run(gh, { sets: [s], save: async (x) => saved.push(x) });
  assert.equal(st.lastEdited.n, 1);
  assert.equal(saved[0].cards[0].back, 'phone');
  const out = written(gh);
  assert.equal(out.decks.b.cards[0].back, 'phone');
  assert.equal(out.decks.b.updated, NOW);
  assert.deepEqual(out.edits, {});
});

test('design: a card look from a clock far ahead counts as now; the next real change wins; the same look is not rewritten', () => {
  const look = (color) => ({ ...DEFAULTS.design, accent: color });
  const remote = fileDoc({ design: look('red'), designUpdated: NOW + YEAR });
  const one = mergeDocs(buildLocalDoc([], { design: look('blue'), designUpdated: NOW - DAY, now: NOW }), remote, NOW);
  assert.equal(one.doc.design.accent, 'red', 'the future look still counts, as now');
  assert.equal(one.doc.designUpdated, NOW, '...and is written as now');
  assert.ok(one.changed);
  const two = mergeDocs(buildLocalDoc([], { design: look('blue'), designUpdated: NOW + 60000, now: NOW + 120000 }), one.doc, NOW + 120000);
  assert.equal(two.doc.design.accent, 'blue', 'a change after that wins (it lost for a year before)');
  // A browser that still holds the future stamp for the same look doesn't rewrite the file.
  const three = mergeDocs(buildLocalDoc([], { design: look('red'), designUpdated: NOW + YEAR, now: NOW + 60000 }), one.doc, NOW + 60000);
  assert.equal(three.changed, false);
  assert.equal(three.doc.designUpdated, NOW);
  // A file without designUpdated (an old browser) is not rewritten for it.
  const old = fileDoc({ design: look('red') });
  assert.equal(mergeDocs(buildLocalDoc([], { now: NOW }), old, NOW).changed, false);
});

test('the file\'s own `updated` from a clock far ahead is written as now', () => {
  const remote = fileDoc({ updated: NOW + YEAR });
  const { doc, changed } = mergeDocs(buildLocalDoc([set('a', [card('1')])], { now: NOW }), remote, NOW);
  assert.ok(changed);
  assert.equal(doc.updated, NOW);
  // Up to a day ahead is kept as it is.
  assert.equal(mergeDocs(buildLocalDoc([set('a', [card('1')])], { now: NOW }), fileDoc({ updated: NOW + 3600000 }), NOW).doc.updated, NOW + 3600000);
});

// ------------------------------------------------------------------ the file: size, truncation, damage

test('fitFile measures UTF-8 bytes, not characters: a non-Latin library still fits the limit', () => {
  const words = '光合作用は葉緑体で起こる。'.repeat(20); // 3 bytes a character
  const img = 'data:image/png;base64,' + 'A'.repeat(3000);
  const doc = { format: FORMAT, decks: {
    old: { id: 'old', updated: 1, cards: [{ id: 'o', front: words, image: img }] },
    new: { id: 'new', updated: 2, cards: [{ id: 'n', front: words, image: img }] },
  } };
  const max = JSON.stringify(doc).length + 100; // fits as characters, not as bytes
  const text = fitFile(doc, max);
  assert.ok(bytes(text) <= max, `${bytes(text)} bytes > ${max}`);
  assert.equal(JSON.parse(text).decks.old.cards[0].image, undefined, 'the oldest deck loses its picture first');
  assert.throws(() => fitFile({ format: FORMAT, decks: { a: { id: 'a', updated: 1, cards: [{ id: 'x', front: '数'.repeat(100) }] } } }, 250), SyncError);
});

test('fitFile copes with tombstones and decks without a card list (from a newer app)', () => {
  const doc = { format: FORMAT, decks: { t: { id: 't', updated: 1, deleted: true }, odd: { id: 'odd', updated: 2 }, a: { id: 'a', updated: 3, cards: [{ id: '1', image: 'data:image/png;base64,' + 'A'.repeat(500) }] } } };
  const text = fitFile(doc, 300);
  assert.equal(JSON.parse(text).decks.a.cards[0].image, undefined);
});

test('fitDoc drops whole decks\' pictures, oldest first and by id on a tie, marks them, and leaves the doc it was given alone', () => {
  const pic = 'data:image/png;base64,' + 'A'.repeat(2000);
  const deck = (id, updated) => ({ id, updated, cards: [{ id: id + '1', front: 'Q', image: pic, imageSide: 'front' }, { id: id + '2', front: 'R' }] });
  const doc = { format: FORMAT, decks: { b: deck('b', 1), a: deck('a', 1), c: deck('c', 2) } };
  const before = JSON.stringify(doc);
  const { doc: out, text } = fitDoc(doc, before.length - 1500);
  assert.equal(JSON.stringify(doc), before, 'the merged doc is not changed in place');
  assert.deepEqual(JSON.parse(text), out);
  assert.equal(out.decks.a.imagesDropped, true, 'a tie on `updated` goes to the smaller id, on every device');
  assert.equal(out.decks.a.cards[0].image, undefined);
  assert.equal(out.decks.a.cards[0].imageSide, 'front', 'the card is otherwise as it was');
  assert.ok(out.decks.b.cards[0].image && !out.decks.b.imagesDropped);
  assert.ok(out.decks.c.cards[0].image && !out.decks.c.imagesDropped);
  assert.equal(fitDoc(doc).doc, doc, 'under the limit: the same doc, nothing marked');
});

test('over the size limit, two browsers syncing in turn drop the same pictures and the file stops changing', async () => {
  const pic = (n) => 'data:image/png;base64,' + 'A'.repeat(n);
  const mk = (id, daysAgo) => set(id, [card(id + '-1', { image: pic(3000) }), card(id + '-2', { image: pic(3000), imageSide: 'front' })], { updatedAt: NOW - daysAgo * DAY });
  const libA = [mk('a1', 9), mk('a2', 5), mk('a3', 1)];
  const libB = [mk('b1', 8), mk('b2', 4), mk('b3', 2)];
  // A deck made on the iPhone, with pictures, that both browsers carry.
  const phone = { ...buildDeck(mk('ios-p', 7)), id: 'ios-p', origin: 'iphone' };
  const gh = fakeGitHub({ gists: [ours(fileDoc({ decks: { 'ios-p': phone } }))] });
  // Room for about four of the seven decks' pictures.
  const full = JSON.stringify(mergeDocs(buildLocalDoc([...libA, ...libB], { now: NOW, design: settings().design, designUpdated: NOW }), fileDoc({ decks: { 'ios-p': phone } }), NOW).doc);
  const fileMax = bytes(full) - 3 * 6000 + 500;
  const stA = memStorage({ gistId: 'g' }), stB = memStorage({ gistId: 'g' });
  const files = [];
  for (let i = 0; i < 8; i++) {
    const [sets, storage] = i % 2 ? [libB, stB] : [libA, stA];
    await run(gh, { sets, storage, fileMax, now: NOW + i * 60000 });
    files.push(gh.gists[0].files[FILE].content);
  }
  const doc = JSON.parse(files.at(-1));
  assert.ok(bytes(files.at(-1)) <= fileMax);
  const dropped = Object.keys(doc.decks).filter((id) => doc.decks[id].imagesDropped).sort();
  assert.deepEqual(dropped, ['a1', 'b1', 'ios-p'], 'the oldest decks, whoever made them');
  for (const id of dropped) assert.ok(doc.decks[id].cards.every((c) => !c.image));
  for (const id of ['a2', 'a3', 'b2', 'b3']) assert.ok(doc.decks[id].cards.every((c) => c.image), id + ' keeps its pictures');
  // Each browser writes its own decks once (B also its newer card look); after that nobody writes.
  const writes = gh.writes().length;
  assert.ok(writes <= 3, `${writes} writes`);
  assert.equal(new Set(files.slice(3)).size, 1, 'the file stopped changing');
  // A change to a deck that lost its pictures brings them back; the oldest unchanged deck loses its
  // own instead, and the file settles again.
  const a1 = { ...libA[0], updatedAt: NOW + DAY / 2, cards: [...libA[0].cards, card('a1-3')] };
  const libA2 = [a1, libA[1], libA[2]];
  const after = [];
  for (let i = 0; i < 6; i++) {
    const [sets, storage] = i % 2 ? [libB, stB] : [libA2, stA];
    await run(gh, { sets, storage, fileMax, now: NOW + DAY + i * 60000 });
    after.push(gh.gists[0].files[FILE].content);
  }
  const doc2 = JSON.parse(after.at(-1));
  assert.ok(doc2.decks.a1.cards.some((c) => c.image) && !doc2.decks.a1.imagesDropped, 'the changed deck has its pictures again');
  assert.ok(bytes(after.at(-1)) <= fileMax);
  assert.equal(new Set(after.slice(1)).size, 1, 'one write, then no more');
});

test('a big file is read whole from raw_url; an incomplete read is a retry, never "delete the file"', async () => {
  const doc = fileDoc({ decks: { a: buildDeck(set('a', [card('1', { front: 'é'.repeat(3000) })])) } });
  const gh = fakeGitHub({ gists: [ours(doc)], truncateAt: 1000 });
  assert.deepEqual((await readGist(gh.fetch, 'good', 'g')).doc, doc);
  // raw_url sends only part of the file (connection dropped): not "damaged", and nothing is written.
  const cut = fakeGitHub({ gists: [ours(doc)], truncateAt: 1000, raw: (text) => new Response(text.slice(0, 2000)) });
  await assert.rejects(readGist(cut.fetch, 'good', 'g'), (e) => e instanceof SyncError && e.incomplete && !/Delete/.test(e.message));
  await assert.rejects(run(cut, { sets: [set('a', [card('1')], { updatedAt: NOW })] }), /whole sync file/);
  assert.equal(cut.writes().length, 0);
});

test('a damaged or newer file is never overwritten', async () => {
  for (const content of ['{"format":"cuedeck-sync","decks":{', JSON.stringify(fileDoc({ version: VERSION + 1 })), JSON.stringify({ format: 'other' }), '']) {
    const gh = fakeGitHub({ gists: [{ id: 'g', files: { [FILE]: { content } } }] });
    await assert.rejects(run(gh, { sets: [set('a', [card('1')], { updatedAt: NOW })] }), SyncError);
    assert.equal(gh.writes().length, 0, content.slice(0, 30));
  }
});

test('a 200 answer that isn\'t JSON (a captive portal) is a friendly error', async () => {
  const fetch = async () => new Response('<html>Sign in to the Wi-Fi</html>', { status: 200 });
  await assert.rejects(ghFetch(fetch, 't', 'GET', '/gists'), (e) => e instanceof SyncError && e.network && /GitHub/.test(e.message));
});

test('a gist whose file was removed gets the file again, keeping the other files', async () => {
  const gh = fakeGitHub({ gists: [{ id: 'g', files: { 'subling-sync.json': { content: '{"format":"subling-sync"}' } } }] });
  const st = await run(gh, { sets: [set('a', [card('1')], { updatedAt: NOW })] });
  assert.equal(st.wrote, true);
  assert.deepEqual(Object.keys(gh.gists[0].files).sort(), [FILE, 'subling-sync.json']);
  assert.equal(gh.gists[0].files['subling-sync.json'].content, '{"format":"subling-sync"}');
});

// ------------------------------------------------------------------ rate limits and overlapping syncs

test('retryDelay: GitHub\'s wait on a rate limit, growing waits on network and server errors, none for the rest', () => {
  assert.equal(retryDelay(new SyncError('slow', { rateLimited: true, retryAfter: 120000 }), 0), 120000);
  assert.equal(retryDelay(new SyncError('slow', { rateLimited: true, retryAfter: 1000 }), 0), 5000, 'at least 5 s');
  const net = new SyncError('net', { network: true });
  const waits = [0, 1, 2, 3, 4, 5].map((n) => retryDelay(net, n));
  assert.deepEqual(waits.slice(0, 4), [30000, 60000, 120000, 240000]);
  assert.ok(waits.every((w, i) => i === 0 || w >= waits[i - 1]));
  assert.ok(waits.at(-1) <= 30 * 60000, 'capped at 30 min');
  assert.equal(retryDelay(new SyncError('slow', { rateLimited: true, retryAfter: 1e9 }), 0), 3600000, 'never more than an hour');
  assert.equal(retryDelay(new SyncError('server', { status: 502 }), 0), 30000);
  assert.equal(retryDelay(new SyncError('bad token', { status: 401, badToken: true }), 0), 0);
  assert.equal(retryDelay(new SyncError('damaged'), 0), 0);
  assert.equal(retryDelay(new SyncError('cut', { incomplete: true }), 0), 30000);
  assert.equal(retryDelay(net, 99), 0, 'gives up after a while');
});

test('scheduleSync tries again after a rate limit, at the time GitHub asked for', async () => {
  const timers = [];
  const fakeTimers = { set: (f, ms) => { timers.push({ f, ms }); return timers.length; }, clear: () => {} };
  let calls = 0;
  const sync = async () => {
    calls++;
    if (calls === 1) throw new SyncError('slow down', { rateLimited: true, retryAfter: 90000 });
    return {};
  };
  scheduleSync({ delay: 10, load: async () => settings(), sync, timers: fakeTimers });
  assert.equal(timers.length, 1);
  await timers[0].f();
  assert.equal(calls, 1);
  assert.equal(timers.length, 2);
  assert.equal(timers[1].ms, 90000);
  await timers[1].f();
  assert.equal(calls, 2);
  assert.equal(timers.length, 2, 'no more retries after a success');
});

test('a change made while a sync is running gets its own sync right after, instead of being lost', async () => {
  let release;
  const gate = new Promise((r) => { release = r; });
  let reads = 0;
  const gh = fakeGitHub({ gists: [ours(fileDoc())] });
  const slow = async (url, opts) => { if (!opts?.method || opts.method === 'GET') { reads++; if (reads === 1) await gate; } return gh.fetch(url, opts); };
  const lib = [set('a', [card('1')], { updatedAt: NOW - DAY })];
  const deps = { fetch: slow, now: NOW, settings: settings(), storage: memStorage({ gistId: 'g' }), reviews: null, save: async () => {}, phoneStore: async () => {} };
  const first = syncNow({ ...deps, sets: [...lib] });
  // The person adds a card while the first sync waits on GitHub.
  lib.push(set('b', [card('2')], { updatedAt: NOW - 5 }));
  const second = syncNow({ ...deps, sets: [...lib] });
  const third = syncNow({ ...deps, sets: [...lib] });
  assert.equal(second, third, 'one follow-up sync, not one per call');
  release();
  await first;
  await second;
  assert.deepEqual(Object.keys(written(gh).decks).sort(), ['a', 'b']);
});
