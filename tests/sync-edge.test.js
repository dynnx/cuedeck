// Sync edge cases that could lose or corrupt someone's decks, edits or study progress: tombstones,
// emptied decks, iPhone edits in odd orders, truncated and damaged files, file size in bytes.
// Fake GitHub, no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildDeck, buildLocalDoc, mergeDocs, syncNow, readGist, fitFile, applyEdits, editTarget, gh as ghFetch,
  FILE, FORMAT, VERSION, KEEP_TOMBSTONES, SyncError,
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
