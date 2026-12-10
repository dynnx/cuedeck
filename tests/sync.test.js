import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  buildDeck, buildLocalDoc, mergeDocs, defaultDeckName, syncNow, findGist, readGist, fitFile, applyEdits, editTarget,
  FILE, SUBLING_FILE, FORMAT, IMAGE_MAX, KEEP_TOMBSTONES, SyncError,
} from '../extension/lib/sync.js';
import { DEFAULTS } from '../extension/lib/settings.js';
import { fixtureDoc } from '../scripts/make-sync-fixture.mjs';

const NOW = Date.UTC(2026, 11, 7, 12);
const DAY = 86400000;
const cycle = { kind: 'cycle', title: 'Water cycle', x: '', y: '', expr: '', range: '', items: ['Evaporation', 'Condensation', 'Precipitation'].map((label) => ({ label, value: '', group: '' })) };
const img = (n) => 'data:image/jpeg;base64,' + 'A'.repeat(n - 23);

function sampleSet(over = {}) {
  return {
    id: 'set-1', key: 'yt:abc', deckName: '', createdAt: NOW - DAY, updatedAt: NOW - 1000,
    source: { kind: 'youtube', title: 'Water::Cycle', url: 'https://www.youtube.com/watch?v=abc', videoId: 'abc', channel: 'Sci', duration: 600 },
    transcript: { segs: [{ t: 0, text: 'long transcript' }] },
    cards: [
      { id: 'c1', type: 'basic', front: 'Q?', back: 'A', hint: '', extra: 'E', context: 'ctx', t: 12.5, tags: ['x'], visual: cycle, selected: true, exported: true, audio: 'data:audio/mp3;base64,AAAA', image: img(100) },
      { id: 'c2', type: 'reversed', front: 'Term', back: 'Meaning', t: null, tags: [] },
      { id: 'c3', type: 'cloze', front: '{{c1::a}} and {{c2::b::hint}}', back: '', selected: false },
      { id: 'c4', type: 'basic', front: 'Broken diagram?', back: 'A', visual: { kind: 'bar', items: [] } },
    ],
    ...over,
  };
}

// ------------------------------------------------------------------ pure parts

test('a library set becomes a deck: selected cards, known fields, a drawn diagram, no audio', () => {
  const d = buildDeck(sampleSet());
  assert.equal(d.id, 'set-1');
  assert.equal(d.title, 'Water::Cycle');
  assert.equal(d.deck, 'CueDeck::Water Cycle');
  assert.deepEqual(d.source, { title: 'Water::Cycle', url: 'https://www.youtube.com/watch?v=abc', videoId: 'abc', channel: 'Sci' });
  assert.equal(d.updated, NOW - 1000);
  assert.deepEqual(d.cards.map((c) => c.id), ['c1', 'c2', 'c4']);
  const [c1, c2, c4] = d.cards;
  assert.deepEqual(Object.keys(c1).sort(), ['back', 'context', 'diagram', 'extra', 'front', 'id', 'image', 't', 'tags', 'type', 'visual']);
  assert.match(c1.diagram, /^<figure class="cd-fig cd-fig-cycle"[\s\S]*<svg class="cd-viz"/);
  assert.equal(c1.t, 12.5);
  assert.equal(c2.t, null);
  assert.equal(c4.visual, undefined, 'a diagram that cannot be drawn is left out');
  assert.equal(c4.diagram, undefined);
  for (const c of d.cards) assert.equal(c.audio, undefined);
  assert.equal(buildDeck(sampleSet({ deckName: 'Mine::Deck' })).deck, 'Mine::Deck');
  assert.equal(defaultDeckName(sampleSet(), '{channel}::{date}'), 'Sci::2026-12-06');
});

test('a card about a function gets a drawn graph as its diagram, without a visual key', () => {
  const d = buildDeck(sampleSet({ cards: [
    { id: 'm1', type: 'basic', front: 'What is the limit as x approaches 0 of sin(7x) / x?', back: '7' },
    { id: 'm2', type: 'basic', front: 'What is the derivative of x²?', back: '2x', visual: { kind: 'none' } },
    { id: 'm3', type: 'basic', front: 'Calculus 1 is about approach, change, and accumulation.', back: 'A' },
  ] }));
  const [m1, m2, m3] = d.cards;
  assert.match(m1.diagram, /^<figure class="cd-fig cd-fig-plot"[\s\S]*<svg class="cd-viz"[\s\S]*fill="none" stroke="#0a84ff" class="cdv-as"/);
  assert.doesNotMatch(m1.diagram, /NaN/);
  assert.equal(m1.visual, undefined);
  assert.equal(m2.diagram, undefined, 'the person removed it');
  assert.equal(m2.visual, undefined);
  assert.equal(m3.diagram, undefined);
});

test('pictures: too big ones stay home, and newest decks keep theirs first', () => {
  const big = buildDeck(sampleSet({ cards: [{ id: 'x', front: 'Q', back: 'A', image: img(IMAGE_MAX + 1) }, { id: 'y', front: 'Q', back: 'A', image: 'https://not-a-data-url' }] }));
  assert.equal(big.cards[0].image, undefined);
  assert.equal(big.cards[1].image, undefined);
  const many = (id, updatedAt) => sampleSet({ id, updatedAt, cards: Array.from({ length: 11 }, (_, i) => ({ id: `${id}-${i}`, front: 'Q', back: 'A', image: img(140000) })) });
  const doc = buildLocalDoc([many('old', NOW - 5000), many('new', NOW - 10)], { now: NOW });
  const count = (id) => doc.decks[id].cards.filter((c) => c.image).length;
  assert.equal(count('new'), 11);
  assert.equal(count('old'), 10, '22 × 140 000 is over 3 000 000: the older deck loses one');
});

test('local doc: tombstones for deleted sets, old ones forgotten, empty sets left out, no reviews', () => {
  const doc = buildLocalDoc([sampleSet(), sampleSet({ id: 'empty', cards: [] })], {
    tombstones: { gone: NOW - DAY, ancient: NOW - KEEP_TOMBSTONES - DAY, 'set-1': NOW - DAY },
    design: DEFAULTS.design, designUpdated: 5, now: NOW,
  });
  assert.deepEqual(Object.keys(doc.decks).sort(), ['gone', 'set-1']);
  assert.deepEqual(doc.decks.gone, { id: 'gone', updated: NOW - DAY, deleted: true });
  assert.equal(doc.reviews, undefined);
  assert.equal(doc.designUpdated, 5);
});

test('a set whose last card was deleted: the deck other devices have becomes a tombstone', () => {
  const live = (id, updated) => ({ id, title: id, updated, cards: [{ id: id + '-1', type: 'basic', front: 'Q', back: 'A' }] });
  const remote = { format: FORMAT, version: 1, updated: NOW - DAY, decks: { 'set-1': live('set-1', NOW - DAY), older: live('older', NOW - DAY), 'ios-x': live('ios-x', NOW - DAY) } };
  const local = buildLocalDoc([
    sampleSet({ cards: [], updatedAt: NOW - 10 }), // emptied after the deck was sent
    sampleSet({ id: 'older', cards: [], updatedAt: NOW - 2 * DAY }), // the file has a newer deck
    sampleSet({ id: 'never-sent', cards: [], updatedAt: NOW - 10 }),
  ], { now: NOW });
  assert.deepEqual(Object.keys(local.decks), [], 'empty sets still send no deck');
  const { doc, changed } = mergeDocs(local, remote, NOW);
  assert.equal(changed, true);
  assert.deepEqual(doc.decks['set-1'], { id: 'set-1', updated: NOW - 10, deleted: true });
  assert.equal(doc.decks.older.cards.length, 1);
  assert.equal(doc.decks['never-sent'], undefined, 'no tombstone for a deck the file never had');
  assert.equal(doc.decks['ios-x'].cards.length, 1);
  assert.equal(doc.emptied, undefined, 'not written to the file');
  assert.equal(JSON.stringify(doc).includes('emptied'), false);
});

test('merge: newer deck wins, a tombstone wins a tie, old tombstones go, reviews pass through', () => {
  const review = { state: 2, step: 0, due: NOW + DAY, s: 3.1, d: 5, reps: 4, lapses: 0, last: NOW - DAY, updated: NOW - DAY };
  const remote = {
    format: FORMAT, version: 1, updated: NOW - 100, phoneOnly: { keep: true },
    decks: {
      a: { id: 'a', title: 'remote newer', updated: 20, cards: [] },
      b: { id: 'b', title: 'remote older', updated: 10, cards: [] },
      c: { id: 'c', title: 'tie', updated: NOW - 30, cards: [] },
      old: { id: 'old', updated: NOW - KEEP_TOMBSTONES - 1, deleted: true },
      other: { id: 'other', title: 'from another browser', updated: 5, cards: [] },
    },
    reviews: { 'c1|0': review },
    design: { accent: '#ff3b30' }, designUpdated: 50,
  };
  const local = {
    format: FORMAT, version: 1, updated: 0,
    decks: {
      a: { id: 'a', title: 'local older', updated: 10, cards: [] },
      b: { id: 'b', title: 'local newer', updated: 20, cards: [] },
      c: { id: 'c', updated: NOW - 30, deleted: true },
    },
    design: { accent: '#0a84ff' }, designUpdated: 40,
  };
  const { doc, changed } = mergeDocs(local, remote, NOW);
  assert.equal(changed, true);
  assert.equal(doc.decks.a.title, 'remote newer');
  assert.equal(doc.decks.b.title, 'local newer');
  assert.equal(doc.decks.c.deleted, true);
  assert.equal(doc.decks.old, undefined);
  assert.equal(doc.decks.other.title, 'from another browser');
  assert.deepEqual(doc.reviews, { 'c1|0': review });
  assert.deepEqual(doc.phoneOnly, { keep: true });
  assert.deepEqual(doc.design, { accent: '#ff3b30' }, 'the newer design wins');
  assert.equal(doc.updated, NOW);

  // Nothing new: no write, and `updated` stays.
  const again = mergeDocs({ format: FORMAT, decks: { a: doc.decks.a } }, doc, NOW + 5);
  assert.equal(again.changed, false);
  assert.equal(again.doc.updated, NOW);
  // No remote file yet: everything is new.
  assert.equal(mergeDocs(local, null, NOW).changed, true);
});

test('fitFile drops pictures from the oldest decks to stay under the limit', () => {
  const doc = { format: FORMAT, decks: {
    old: { id: 'old', updated: 1, cards: [{ id: 'o', image: img(4000) }] },
    new: { id: 'new', updated: 2, cards: [{ id: 'n', image: img(4000) }] },
  } };
  const text = fitFile(doc, 6000);
  const out = JSON.parse(text);
  assert.equal(out.decks.old.cards[0].image, undefined);
  assert.ok(out.decks.new.cards[0].image);
  assert.throws(() => fitFile({ format: FORMAT, decks: { a: { id: 'a', updated: 1, cards: [{ id: 'x', front: 'y'.repeat(500) }] } } }, 100), SyncError);
});

test('the fixture for the iPhone app is up to date (node scripts/make-sync-fixture.mjs)', () => {
  const file = JSON.parse(readFileSync(new URL('./fixtures/sync-sample.json', import.meta.url), 'utf8'));
  assert.deepEqual(file, JSON.parse(JSON.stringify(fixtureDoc())));
  const deck = file.decks['set-photosynthesis'];
  assert.deepEqual(deck.cards.map((c) => c.type), ['basic', 'reversed', 'cloze']);
  assert.ok(deck.cards[0].diagram);
  assert.deepEqual(file.reviews, {});
});

// ------------------------------------------------------------------ fake GitHub

function fakeGitHub({ token = 'good', gists = [], status = null, headers = {} } = {}) {
  const calls = [];
  let n = 0;
  const json = (body, st = 200, h = {}) => new Response(JSON.stringify(body), { status: st, headers: { 'content-type': 'application/json', ...h } });
  const summary = (g) => ({ id: g.id, description: g.description, public: g.public, html_url: `https://gist.github.com/${g.id}`, updated_at: g.updated_at,
    files: Object.fromEntries(Object.keys(g.files).map((k) => [k, { filename: k, raw_url: `https://gist.githubusercontent.com/raw/${g.id}/${k}` }])) });
  const full = (g) => ({ ...summary(g), files: Object.fromEntries(Object.entries(g.files).map(([k, f]) => {
    const big = f.content.length > 1000 && g.truncate;
    return [k, { filename: k, raw_url: `https://gist.githubusercontent.com/raw/${g.id}/${k}`, truncated: !!big, content: big ? f.content.slice(0, 1000) : f.content }];
  })) });
  const fetch = async (url, opts = {}) => {
    const method = opts.method || 'GET';
    const body = opts.body ? JSON.parse(opts.body) : null;
    calls.push({ url, method, body, headers: opts.headers || {}, credentials: opts.credentials });
    const u = new URL(url);
    if (u.host === 'gist.githubusercontent.com') {
      const [, , id, name] = u.pathname.split('/');
      return new Response(gists.find((g) => g.id === id).files[name].content);
    }
    if (status) return json({ message: status.message || 'nope' }, status.code, headers);
    if (opts.headers?.Authorization !== 'Bearer ' + token) return json({ message: 'Bad credentials' }, 401);
    if (u.pathname === '/gists' && method === 'GET') {
      const page = +u.searchParams.get('page'), per = +u.searchParams.get('per_page');
      return json(gists.slice((page - 1) * per, page * per).map(summary));
    }
    if (u.pathname === '/gists' && method === 'POST') {
      const g = { id: 'new' + ++n, description: body.description, public: body.public, updated_at: new Date(NOW).toISOString(), files: body.files };
      gists.push(g);
      return json(full(g), 201);
    }
    const id = u.pathname.split('/')[2];
    const g = gists.find((x) => x.id === id);
    if (!g) return json({ message: 'Not Found' }, 404);
    if (method === 'GET') return json(full(g));
    if (method === 'PATCH') {
      for (const [k, f] of Object.entries(body.files)) g.files[k] = { content: f.content };
      return json(full(g));
    }
    return json({}, 405);
  };
  return { fetch, gists, calls };
}

function memStorage(init = {}) {
  let state = { ...init };
  return { get: async () => ({ ...state }), set: async (s) => { state = { ...s }; }, get state() { return state; } };
}
const settings = (over = {}) => ({ ...DEFAULTS, sync: { token: 'good', auto: true }, ...over });
const gist = (id, files, updated = NOW - DAY) => ({ id, description: 'x', public: false, updated_at: new Date(updated).toISOString(), files });
const subling = () => ({ content: JSON.stringify({ format: 'subling-sync', version: 1, words: { hola: 1 } }) });

test('first sync with no gist creates a secret "CueDeck sync" gist', async () => {
  const gh = fakeGitHub({ gists: [gist('unrelated', { 'notes.md': { content: 'hi' } })] });
  const storage = memStorage();
  const st = await syncNow({ fetch: gh.fetch, now: NOW, settings: settings(), sets: [sampleSet()], storage });
  const created = gh.gists.find((g) => g.id === 'new1');
  assert.equal(created.description, 'CueDeck sync');
  assert.equal(created.public, false);
  assert.deepEqual(Object.keys(created.files), [FILE]);
  const doc = JSON.parse(created.files[FILE].content);
  assert.equal(doc.format, FORMAT);
  assert.equal(doc.decks['set-1'].cards.length, 3);
  assert.deepEqual(doc.reviews, {});
  assert.equal(st.gistId, 'new1');
  assert.equal(st.decks, 1);
  assert.equal(st.cards, 3);
  assert.equal(storage.state.lastError, '');
});

test('Subling\'s gist is shared: our file goes in beside theirs, and only ours is ever sent', async () => {
  const gh = fakeGitHub({ gists: [gist('other', { 'a.txt': { content: 'a' } }, NOW), gist('sub', { [SUBLING_FILE]: subling() })] });
  const storage = memStorage();
  await syncNow({ fetch: gh.fetch, now: NOW, settings: settings(), sets: [sampleSet()], storage });
  const sub = gh.gists.find((g) => g.id === 'sub');
  assert.deepEqual(Object.keys(sub.files).sort(), [FILE, SUBLING_FILE]);
  assert.deepEqual(JSON.parse(sub.files[SUBLING_FILE].content).words, { hola: 1 });
  const patches = gh.calls.filter((c) => c.method === 'PATCH');
  assert.equal(patches.length, 1);
  assert.deepEqual(Object.keys(patches[0].body), ['files']);
  assert.deepEqual(Object.keys(patches[0].body.files), [FILE]);
  assert.equal(storage.state.gistId, 'sub');
  assert.equal(gh.calls.filter((c) => c.method === 'POST').length, 0);
});

test('a gist that already has cuedeck-sync.json beats Subling\'s, across pages', async () => {
  const filler = Array.from({ length: 100 }, (_, i) => gist('f' + i, { 'x.txt': { content: '' } }, NOW));
  const gh = fakeGitHub({ gists: [gist('sub', { [SUBLING_FILE]: subling() }, NOW), ...filler,
    gist('ours', { [FILE]: { content: JSON.stringify({ format: FORMAT, version: 1, updated: 1, decks: {}, reviews: {} }) } }, NOW - DAY)] });
  const found = await findGist(gh.fetch, 'good');
  assert.equal(found.id, 'ours');
  assert.ok(gh.calls.some((c) => c.url.includes('page=2')));
});

test('phone reviews survive a browser sync; nothing new means no write', async () => {
  const review = { state: 1, step: 1, due: NOW + 600000, s: 2.3, d: 5.2, reps: 1, lapses: 0, last: NOW, updated: NOW };
  const first = fakeGitHub();
  const storage = memStorage();
  await syncNow({ fetch: first.fetch, now: NOW, settings: settings(), sets: [sampleSet()], storage });
  // The phone studies a card and writes its review.
  const g = first.gists[0];
  const doc = JSON.parse(g.files[FILE].content);
  doc.reviews['c1|0'] = review;
  g.files[FILE].content = JSON.stringify(doc);
  // The browser syncs again with nothing new: reads, doesn't write.
  const n = first.calls.length;
  const st = await syncNow({ fetch: first.fetch, now: NOW + 1000, settings: settings(), sets: [sampleSet()], storage });
  assert.equal(st.wrote, false);
  assert.equal(first.calls.slice(n).filter((c) => c.method === 'PATCH').length, 0);
  // A card changes: the browser writes, and the review is still there.
  const edited = sampleSet({ updatedAt: NOW + 2000 });
  edited.cards[0].back = 'A, edited';
  await syncNow({ fetch: first.fetch, now: NOW + 3000, settings: settings(), sets: [edited], storage });
  const after = JSON.parse(g.files[FILE].content);
  assert.equal(after.decks['set-1'].cards[0].back, 'A, edited');
  assert.deepEqual(after.reviews['c1|0'], review);
});

test('deleting a set sends a tombstone', async () => {
  const gh = fakeGitHub();
  const storage = memStorage();
  await syncNow({ fetch: gh.fetch, now: NOW, settings: settings(), sets: [sampleSet()], storage });
  await storage.set({ ...storage.state, tombstones: { 'set-1': NOW + 10 } });
  await syncNow({ fetch: gh.fetch, now: NOW + 20, settings: settings(), sets: [], storage });
  const doc = JSON.parse(gh.gists[0].files[FILE].content);
  assert.deepEqual(doc.decks['set-1'], { id: 'set-1', updated: NOW + 10, deleted: true });
  assert.equal(storage.state.decks, 0);
});

test('a big file is read from raw_url without the token', async () => {
  const content = JSON.stringify({ format: FORMAT, version: 1, updated: 1, decks: { z: { id: 'z', title: 'big', updated: 1, cards: [{ id: 'q', front: 'x'.repeat(5000) }] } }, reviews: {} });
  const gh = fakeGitHub({ gists: [{ ...gist('ours', { [FILE]: { content } }), truncate: true }] });
  const r = await readGist(gh.fetch, 'good', 'ours');
  assert.equal(r.doc.decks.z.title, 'big');
  const raw = gh.calls.find((c) => c.url.startsWith('https://gist.githubusercontent.com/'));
  assert.ok(raw);
  assert.equal(raw.headers.Authorization, undefined);
  assert.equal(raw.credentials, 'omit');
});

test('errors are explained, and stored for the settings page', async () => {
  const run = (gh, over = {}) => syncNow({ fetch: gh.fetch, now: NOW, settings: settings(over), sets: [sampleSet()], storage: memStorage() });
  await assert.rejects(run(fakeGitHub(), { sync: { token: '', auto: true } }), /Add a GitHub token/);
  await assert.rejects(run(fakeGitHub({ token: 'other' })), /didn't accept this token/);
  await assert.rejects(run(fakeGitHub({ status: { code: 403, message: 'Resource not accessible by personal access token' } })), /Gists: Read and write/);
  await assert.rejects(run(fakeGitHub({ status: { code: 403, message: 'API rate limit exceeded' }, headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': String(Math.round(Date.now() / 1000) + 600) } })), /slow down/);
  await assert.rejects(run({ fetch: async () => { throw new TypeError('Failed to fetch'); } }), /Can't reach GitHub/);
  // A token without the Gists permission gets 404 when creating.
  const gh = fakeGitHub();
  const orig = gh.fetch;
  gh.fetch = async (url, o) => (o?.method === 'POST' ? new Response('{"message":"Not Found"}', { status: 404 }) : orig(url, o));
  const storage = memStorage();
  await assert.rejects(syncNow({ fetch: gh.fetch, now: NOW, settings: settings(), sets: [sampleSet()], storage }), /can't create gists/);
  assert.match(storage.state.lastError, /can't create gists/);
  assert.equal(storage.state.lastErrorAt, NOW);
});

test('study progress from this browser and from the phone meet in the gist: per card the newer review wins', async () => {
  const r = (state, due, updated) => ({ state, step: 0, due, s: 3, d: 5, reps: 1, lapses: 0, last: updated, updated });
  const phone = { 'c1|0': r(2, NOW + DAY, NOW - 5000), 'c2|0': r(2, NOW + 2 * DAY, NOW - 9000) };
  const remote = { format: FORMAT, version: 1, updated: NOW - DAY, decks: {}, reviews: phone };
  const gh = fakeGitHub({ gists: [gist('g', { [FILE]: { content: JSON.stringify(remote) } })] });
  let local = { 'c1|0': r(2, NOW + 3 * DAY, NOW - 1000), 'c3|0': r(1, NOW + 60000, NOW - 2000) };
  const store = { get: async () => ({ ...local }), set: async (m) => { local = { ...m }; } };
  await syncNow({ fetch: gh.fetch, now: NOW, settings: settings(), sets: [sampleSet()], storage: memStorage(), reviews: store });
  const doc = JSON.parse(gh.gists[0].files[FILE].content);
  assert.equal(doc.reviews['c1|0'].due, NOW + 3 * DAY, 'the browser answered c1 later');
  assert.equal(doc.reviews['c2|0'].due, NOW + 2 * DAY, 'the phone\'s c2 is kept');
  assert.ok(doc.reviews['c3|0'], 'the browser\'s new review goes up');
  assert.deepEqual(Object.keys(local).sort(), ['c1|0', 'c2|0', 'c3|0'], 'and the phone\'s comes down');
});

test('without a review store (tests, background) sync leaves reviews as they are', async () => {
  const remote = { format: FORMAT, version: 1, updated: NOW - DAY, decks: {}, reviews: { 'c1|0': { state: 2, due: 1, updated: 5 } } };
  const gh = fakeGitHub({ gists: [gist('g', { [FILE]: { content: JSON.stringify(remote) } })] });
  await syncNow({ fetch: gh.fetch, now: NOW, settings: settings(), sets: [sampleSet()], storage: memStorage(), reviews: null });
  assert.deepEqual(JSON.parse(gh.gists[0].files[FILE].content).reviews, remote.reviews);
});

// ------------------------------------------------------------------ iPhone edits (1.4)

const edit = (deck, card, updated, fields) => ({ [`${deck}/${card}`]: { deck, card, updated, ...fields } });

test('edits: a newer edit changes the card, a delete removes it, an older one loses to the browser', () => {
  const set = sampleSet({ updatedAt: NOW - 5000 });
  const edits = {
    ...edit('set-1', 'c1', NOW - 1000, { back: 'A, fixed on the phone', hint: 'h' }),
    ...edit('set-1', 'c2', NOW - 900, { deleted: true }),
    ...edit('set-1', 'c4', NOW - 9000, { front: 'stale' }),
    ...edit('other', 'x1', NOW - 1000, { front: 'not mine' }),
    ...edit('gone', 'x2', NOW - 31 * DAY, { front: 'old' }),
    ...edit('set-1', 'missing', NOW - 800, { front: 'already deleted here' }),
  };
  const r = applyEdits([set], edits, NOW);
  assert.equal(r.applied, 2);
  assert.deepEqual(r.setIds, ['set-1']);
  const s = r.sets[0];
  assert.notEqual(s, set, 'the input set is not changed');
  assert.equal(set.cards.length, 4);
  assert.equal(s.updatedAt, NOW);
  assert.deepEqual(s.cards.map((c) => c.id), ['c1', 'c3', 'c4']);
  assert.equal(s.cards[0].back, 'A, fixed on the phone');
  assert.equal(s.cards[0].hint, 'h');
  assert.equal(s.cards[0].front, 'Q?', 'fields the edit lacks stay');
  assert.equal(s.cards[2].front, 'Broken diagram?', 'the browser changed the set after this edit');
  assert.deepEqual(r.drop.sort(), ['gone/x2', 'set-1/c1', 'set-1/c2', 'set-1/c4', 'set-1/missing'].sort());
  assert.ok(!r.drop.includes('other/x1'), 'another browser\'s deck keeps its edit');
  assert.deepEqual(editTarget('d/c-1', {}), { deck: 'd', card: 'c-1' });
  assert.equal(applyEdits([set], undefined, NOW).applied, 0);
});

test('merge: seen edits are dropped, others and unknown top-level keys are kept', () => {
  const remote = { format: FORMAT, version: 1, updated: NOW - DAY, decks: {}, reviews: {}, future: { x: 1 },
    edits: { ...edit('a', '1', NOW - 10, { front: 'f' }), ...edit('b', '2', NOW - 10, { front: 'g' }), ...edit('c', '3', NOW - 40 * DAY, { front: 'old' }) } };
  const { doc, changed } = mergeDocs(buildLocalDoc([], { now: NOW }), remote, NOW, { dropEdits: ['a/1'] });
  assert.ok(changed);
  assert.deepEqual(Object.keys(doc.edits), ['b/2']);
  assert.deepEqual(doc.future, { x: 1 });
  // Nothing to drop and nothing old: no write.
  const calm = { ...remote, edits: edit('b', '2', NOW - 10, { front: 'g' }) };
  assert.equal(mergeDocs(buildLocalDoc([], { now: NOW }), calm, NOW).changed, false);
});

test('sync applies the phone\'s edits, saves the set, drops the keys and says how many', async () => {
  const set = sampleSet({ updatedAt: NOW - DAY });
  const remote = { format: FORMAT, version: 1, updated: NOW - DAY, decks: { 'set-1': buildDeck(set) }, reviews: {}, future: 'kept',
    edits: { ...edit('set-1', 'c1', NOW - 1000, { front: 'Q, fixed?' }), ...edit('ios-x', 'ios-x-1', NOW - 1000, { front: 'n/a' }) } };
  const gh = fakeGitHub({ gists: [gist('g', { [FILE]: { content: JSON.stringify(remote) } })] });
  const saved = [];
  const storage = memStorage();
  const st = await syncNow({ fetch: gh.fetch, now: NOW, settings: settings(), sets: [set], storage, reviews: null, save: async (s) => saved.push(s) });
  assert.equal(saved.length, 1);
  assert.equal(saved[0].cards[0].front, 'Q, fixed?');
  assert.equal(saved[0].updatedAt, NOW);
  const doc = JSON.parse(gh.gists[0].files[FILE].content);
  assert.equal(doc.decks['set-1'].cards[0].front, 'Q, fixed?');
  assert.equal(doc.decks['set-1'].updated, NOW);
  assert.deepEqual(Object.keys(doc.edits), ['ios-x/ios-x-1']);
  assert.equal(doc.future, 'kept');
  assert.deepEqual(st.lastEdited, { n: 1, at: NOW, sets: ['set-1'] });
  assert.deepEqual(storage.state.lastEdited, st.lastEdited);
});

test('sync keeps the phone\'s decks for the Library, and moving one writes its tombstone with the new set', async () => {
  const { deckToSet } = await import('../extension/lib/phone-decks.js');
  const phone = { id: 'ios-abc', title: 'Calculus notes', deck: 'CueDeck::Calculus notes', origin: 'iphone', updated: NOW - DAY,
    source: { title: 'Calculus notes', url: '', videoId: '', channel: '', kind: 'pdf' },
    cards: [{ id: 'ios-abc-1', type: 'basic', front: 'd/dx x²?', back: '2x', hint: '', extra: '', context: '', t: null, tags: [], page: 3 }] };
  const review = { state: 2, step: 0, due: NOW + DAY, s: 3, d: 5, reps: 2, lapses: 0, last: NOW - DAY, updated: NOW - DAY };
  const remote = { format: FORMAT, version: 1, updated: NOW - DAY, decks: { 'ios-abc': phone, 'ios-old': { id: 'ios-old', updated: NOW - DAY, deleted: true } }, reviews: { 'ios-abc-1|0': review } };
  const gh = fakeGitHub({ gists: [gist('g', { [FILE]: { content: JSON.stringify(remote) } })] });
  let kept = null;
  const storage = memStorage();
  await syncNow({ fetch: gh.fetch, now: NOW, settings: settings(), sets: [], storage, reviews: null, phoneStore: async (d) => { kept = d; } });
  assert.deepEqual(kept.map((d) => d.id), ['ios-abc']);

  // Move to library: the set is mv-<id>, the cards keep their ids, the ios- id gets a tombstone.
  const moved = { ...deckToSet(kept[0], NOW + 10), updatedAt: NOW + 10 };
  assert.equal(moved.id, 'mv-ios-abc');
  assert.deepEqual(moved.cards.map((c) => c.id), ['ios-abc-1']);
  assert.equal(moved.cards[0].page, 3);
  assert.equal(moved.source.kind, 'pdf');
  assert.equal(moved.deckName, 'CueDeck::Calculus notes');
  assert.equal(moved.transcript, undefined);
  await storage.set({ ...storage.state, tombstones: { 'ios-abc': NOW + 10 } });
  await syncNow({ fetch: gh.fetch, now: NOW + 20, settings: settings(), sets: [moved], storage, reviews: null, phoneStore: async (d) => { kept = d; } });
  const doc = JSON.parse(gh.gists[0].files[FILE].content);
  assert.deepEqual(doc.decks['ios-abc'], { id: 'ios-abc', updated: NOW + 10, deleted: true });
  assert.deepEqual(doc.decks['mv-ios-abc'].cards.map((c) => c.id), ['ios-abc-1']);
  assert.deepEqual(doc.reviews['ios-abc-1|0'], review, 'progress still matches the card');
  assert.deepEqual(kept, [], 'the Library no longer lists it under the iPhone');
  // A phone that writes its old deck again (same updated) loses to the newer tombstone.
  assert.equal(mergeDocs(buildLocalDoc([moved], { tombstones: { 'ios-abc': NOW + 10 }, now: NOW + 30 }), { ...doc, decks: { ...doc.decks, 'ios-abc': phone } }, NOW + 30).doc.decks['ios-abc'].deleted, true);
});
