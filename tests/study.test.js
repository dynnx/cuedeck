// The study queue, the 4 am day, limits, sibling burying (ports of QueueTests and CardTests in
// ios/Core/Tests/CueDeckCoreTests/CoreTests.swift), and the browser's review storage and merge.
process.env.TZ = 'America/Chicago'; // the Swift queue tests use Chicago; set before any Date use
import test from 'node:test';
import assert from 'node:assert/strict';
import { Scheduler, Rating, State } from '../extension/lib/fsrs.js';
import {
  plan, nextCard, dayKey, dayBounds, emptyDayLog, recordAnswer, studyCards, cardOrds, clozeNumbers,
  renderCloze, deckFromSet, cardStage, progress, nextDue, queueOf,
} from '../extension/lib/studyqueue.js';
import {
  useStorage, mergeReviews, getReviews, saveReview, commitAnswer, undoLast, getDayLog, getHistory,
  getStudySettings, saveStudySettings, reviewListeners, setReviews, KEYS,
} from '../extension/lib/reviews.js';

const DAY = 86_400_000, MIN = 60_000;
const sch = new Scheduler();

function deck(n, id = 'd') {
  return {
    id, title: 'D', deckName: '', source: { title: '', url: '', videoId: '', channel: '' }, updated: 0,
    cards: Array.from({ length: n }, (_, i) => ({ id: `${id}c${i}`, type: i === 0 ? 'reversed' : 'basic', front: `Q${i}`, back: 'A' })),
  };
}

// ---------------------------------------------------------------- cards (CardTests)

test('cloze numbers, rendering and ords', () => {
  const text = '{{c1::Chlorophyll}} absorbs {{c2::red and blue::colours}} light';
  assert.deepEqual(clozeNumbers(text), [1, 2]);
  assert.equal(renderCloze(text, 2, false), 'Chlorophyll absorbs <span class="cloze gap">colours</span> light');
  assert.equal(renderCloze(text, 1, false), '<span class="cloze gap">…</span> absorbs red and blue light');
  assert.equal(renderCloze(text, 2, true), 'Chlorophyll absorbs <span class="cloze">red and blue</span> light');
  assert.deepEqual(cardOrds({ id: 'n1', type: 'cloze', front: text }), [0, 1]);
  assert.deepEqual(cardOrds({ id: 'n2', type: 'reversed', front: 'a', back: 'b' }), [0, 1]);
  assert.deepEqual(cardOrds({ id: 'n3', type: 'basic', front: 'a', back: 'b' }), [0]);
  assert.deepEqual(cardOrds({ id: 'n4', type: 'cloze', front: 'no gaps' }), [0]);
  assert.deepEqual(cardOrds({ id: 'n5', type: 'cloze', front: '{{c3::x}} {{c1::y}} {{c3::z}}' }), [0, 2]);
  const ids = studyCards({ id: 'dk', cards: [{ id: 'a', type: 'reversed' }, { id: 'b', type: 'cloze', front: '{{c2::x}}' }] }).map((c) => c.id);
  assert.deepEqual(ids, ['a|0', 'a|1', 'b|1']);
});

test('deckFromSet keeps selected cards with an id, like sync.buildDeck', () => {
  const d = deckFromSet({ id: 's', deckName: 'CueDeck::X', updatedAt: 5, source: { title: 'Vid', videoId: 'abc', channel: 'Chan', url: 'https://y' },
    cards: [{ id: 'a', front: 'Q', back: 'A' }, { id: 'b', front: 'Q', selected: false }, { front: 'no id' }, { id: 'c', front: '', back: '' }] });
  assert.deepEqual(d.cards.map((c) => c.id), ['a']);
  assert.equal(d.title, 'Vid');
  assert.equal(d.source.channel, 'Chan');
  assert.equal(d.updated, 5);
});

// ---------------------------------------------------------------- queue (QueueTests)

test('limits and siblings (testLimitsAndSiblings)', () => {
  const now = 1_765_100_000_000;
  const d = deck(30);
  let p = plan({ decks: [d], reviews: {}, log: emptyDayLog(), limits: { newPerDay: 20, reviewsPerDay: 200 }, now });
  assert.deepEqual(p.counts, { new: 20, learn: 0, review: 0 });
  // Only one side of the reversed note on day one.
  assert.equal(p.new.filter((c) => c.card.id === 'dc0').length, 1);
  // Answering a new card moves it to learning and counts against the limit.
  const first = nextCard(p, 0, now);
  const log = recordAnswer(emptyDayLog(), first, null, now);
  const r = sch.answer(null, Rating.again, now);
  p = plan({ decks: [d], reviews: { [first.id]: r }, log, limits: { newPerDay: 20, reviewsPerDay: 200 }, now });
  assert.equal(p.counts.new, 19);
  assert.equal(p.later.length, 1);
  // Its learning step comes back within the learn-ahead window when nothing else is left.
  const empty = { learning: [], reviews: [], new: [], later: p.later };
  assert.equal(nextCard(empty, 1, now)?.id, first.id);
  // The other side of the reversed note waits until tomorrow.
  assert.ok(!p.new.some((c) => c.card.id === first.card.id));
});

test('the day starts at 4 am (testDayStartsAt4am)', () => {
  // 2026-12-07 03:00 Chicago is still Dec 6's study day.
  const t = new Date(2026, 11, 7, 3).getTime();
  assert.equal(new Date(t).toISOString(), '2026-12-07T09:00:00.000Z'); // the test really runs in Chicago time
  assert.equal(dayKey(t), '2026-12-06');
  assert.equal(dayKey(t + 2 * 3_600_000), '2026-12-07');
  const b = dayBounds(t);
  assert.equal(b.start, new Date(2026, 11, 6, 4).getTime());
  assert.equal(b.end, new Date(2026, 11, 7, 4).getTime());
  // A day log from yesterday resets.
  const log = recordAnswer(emptyDayLog(), { deckId: 'd' }, null, t);
  assert.equal(log.newSeen.d, 1);
  assert.deepEqual(recordAnswer(log, { deckId: 'd' }, { state: State.review }, t + 2 * 3_600_000), { day: '2026-12-07', newSeen: {}, reviewed: { d: 1 } });
  // Learning answers count against neither limit.
  assert.deepEqual(recordAnswer(log, { deckId: 'd' }, { state: State.learning }, t).newSeen, { d: 1 });
});

test('order: due learning first, then reviews mixed with new, then learn-ahead 20 min', () => {
  const now = new Date(2026, 11, 7, 12).getTime();
  const d = deck(12);
  const rv = {};
  // c1, c2: learning, due 5 and 1 min ago. c3: learning due in 10 min (learn-ahead), c4: in 40 min.
  rv['dc1|0'] = { ...sch.answer(null, Rating.again, now - 6 * MIN), due: now - 5 * MIN };
  rv['dc2|0'] = { ...sch.answer(null, Rating.again, now - 2 * MIN), due: now - 1 * MIN };
  rv['dc3|0'] = { ...sch.answer(null, Rating.again, now), due: now + 10 * MIN };
  rv['dc4|0'] = { ...sch.answer(null, Rating.again, now), due: now + 40 * MIN };
  // c5..c10: review cards answered on earlier days, due earlier today or before (c10 due tomorrow).
  for (let i = 5; i <= 10; i++) rv[`dc${i}|0`] = { state: State.review, step: 0, due: now - i * MIN, s: 5, d: 5, reps: 3, lapses: 0, last: now - 5 * DAY, updated: now - 5 * DAY };
  rv['dc10|0'].due = now + 2 * DAY;
  const p = plan({ decks: [d], reviews: rv, now });
  assert.deepEqual(p.learning.map((c) => c.id), ['dc1|0', 'dc2|0']);
  assert.deepEqual(p.reviews.map((c) => c.id), ['dc9|0', 'dc8|0', 'dc7|0', 'dc6|0', 'dc5|0']); // most overdue first
  assert.deepEqual(p.later.map((l) => l.card.id), ['dc3|0', 'dc4|0']);
  // New: dc0 (one side), dc11. c1–c4 were answered today, so siblings would be buried (none here).
  assert.deepEqual(p.new.map((c) => c.id), ['dc0|0', 'dc11|0']);
  assert.equal(queueOf(p, p.reviews[0]), 'review');
  assert.equal(queueOf(p, p.later[0].card), 'learn');

  assert.equal(nextCard(p, 0, now).id, 'dc1|0');
  const noLearn = { ...p, learning: [] };
  // 5 reviews, 2 new: every = 2, so a new card at answered % 3 == 2.
  const seq = [0, 1, 2, 3, 4, 5].map((n) => nextCard(noLearn, n, now).id);
  assert.deepEqual(seq, ['dc9|0', 'dc9|0', 'dc0|0', 'dc9|0', 'dc9|0', 'dc0|0']);
  // Only learning cards later today: the one within 20 minutes comes back, the 40-minute one doesn't.
  const later = { learning: [], reviews: [], new: [], later: p.later };
  assert.equal(nextCard(later, 0, now).id, 'dc3|0');
  assert.equal(nextCard({ ...later, later: p.later.slice(1) }, 0, now), null);
  assert.equal(nextDue([d], rv, now), now + 10 * MIN);
});

test('per-deck limits and burying a reviewed sibling', () => {
  const now = new Date(2026, 11, 7, 12).getTime();
  const a = deck(10, 'a'), b = deck(10, 'b');
  const lim = { newPerDay: 3, reviewsPerDay: 2 };
  const rv = {};
  for (let i = 1; i <= 4; i++) rv[`ac${i}|0`] = { state: State.review, step: 0, due: now - DAY, s: 3, d: 5, reps: 2, lapses: 0, last: now - 4 * DAY, updated: 1 };
  let p = plan({ decks: [a, b], reviews: rv, limits: lim, now });
  assert.equal(p.reviews.length, 2); // deck a capped at 2 reviews
  assert.equal(p.new.filter((c) => c.deckId === 'a').length, 3);
  assert.equal(p.new.filter((c) => c.deckId === 'b').length, 3);
  // Deck a already used 2 new and 1 review today.
  const log = { day: dayKey(now), newSeen: { a: 2 }, reviewed: { a: 1 } };
  p = plan({ decks: [a, b], reviews: rv, log, limits: lim, now });
  assert.equal(p.new.filter((c) => c.deckId === 'a').length, 1);
  assert.equal(p.reviews.length, 1);
  // Forward side of the reversed note b0 was reviewed today: its reverse (a review card) waits.
  const r2 = { ...rv,
    'bc0|0': { state: State.review, step: 0, due: now + 3 * DAY, s: 3, d: 5, reps: 3, lapses: 0, last: now - 10 * MIN, updated: now - 10 * MIN },
    'bc0|1': { state: State.review, step: 0, due: now - DAY, s: 3, d: 5, reps: 3, lapses: 0, last: now - 5 * DAY, updated: 1 } };
  p = plan({ decks: [b], reviews: r2, limits: lim, now });
  assert.ok(!p.reviews.some((c) => c.id === 'bc0|1'));
  // …unless it is already being learned (then it shows even though its sibling was answered).
  r2['bc0|1'] = { ...r2['bc0|1'], state: State.relearning, due: now - MIN };
  p = plan({ decks: [b], reviews: r2, limits: lim, now });
  assert.ok(p.learning.some((c) => c.id === 'bc0|1'));
  // Yesterday's answer doesn't bury.
  r2['bc0|0'].last = dayBounds(now).start - 1;
  r2['bc0|1'] = { ...r2['bc0|1'], state: State.review };
  p = plan({ decks: [b], reviews: r2, limits: lim, now });
  assert.ok(p.reviews.some((c) => c.id === 'bc0|1'));
});

test('progress stages', () => {
  const now = Date.now();
  assert.equal(cardStage(null), 'new');
  assert.equal(cardStage({ state: State.learning }), 'learning');
  assert.equal(cardStage({ state: State.review, last: now, due: now + 3 * DAY }), 'young');
  assert.equal(cardStage({ state: State.review, last: now, due: now + 30 * DAY }), 'mature');
  const pr = progress([deck(3)], { 'dc1|0': { state: State.review, last: now, due: now + 40 * DAY } });
  assert.deepEqual(pr, { new: 3, learning: 0, young: 0, mature: 1, total: 4 });
});

// ---------------------------------------------------------------- storage + merge

function fakeStorage() {
  const data = {};
  return {
    data,
    async get(k) { const keys = Array.isArray(k) ? k : [k]; const o = {}; for (const x of keys) if (x in data) o[x] = structuredClone(data[x]); return o; },
    async set(o) { for (const [k, v] of Object.entries(o)) data[k] = structuredClone(v); },
  };
}

test('mergeReviews: newer `updated` wins per key; a tie keeps the remote entry', () => {
  const mk = (reps, updated) => ({ state: 2, step: 0, due: 900, s: 3, d: 5, reps, lapses: 0, last: 800, updated });
  const local = { a: mk(1, 100), b: mk(2, 500), c: mk(3, 300), bad: { due: 4 } };
  const remote = { a: mk(9, 200), b: mk(8, 400), c: mk(7, 300), d: mk(6, 50) };
  const { merged, changedLocal, changedRemote } = mergeReviews(local, remote);
  assert.equal(merged.a.reps, 9);
  assert.equal(merged.b.reps, 2);
  assert.equal(merged.c.reps, 7);
  assert.equal(merged.d.reps, 6);
  assert.ok(!('bad' in merged));
  assert.ok(changedLocal && changedRemote);
  // Same as the Swift test testNewerRemoteReviewWinsAndTruncatedReadsRaw.
  const r = mergeReviews({ 'c1|0': { state: 1, updated: 100 } }, { 'c1|0': { state: 2, step: 0, due: 900, s: 3, d: 5, reps: 4, lapses: 0, last: 800, updated: 800 } });
  assert.equal(r.merged['c1|0'].reps, 4);
  assert.equal(r.changedRemote, false);
  assert.equal(mergeReviews(remote, remote).changedLocal, false);
});

test('reviews storage: save, listeners, day log, history, undo, settings', async () => {
  const st = fakeStorage();
  useStorage(st);
  const seen = [];
  const f = (k) => seen.push(k);
  reviewListeners.add(f);
  try {
    const now = new Date(2026, 11, 7, 12).getTime();
    const card = { id: 'x|0', deckId: 'd', card: { id: 'x' }, ord: 0 };
    assert.deepEqual(await getReviews(), {});
    const a1 = sch.answer(null, Rating.good, now);
    await commitAnswer(card, null, a1, now);
    assert.equal((await getReviews())['x|0'].reps, 1);
    assert.deepEqual((await getDayLog(now)).newSeen, { d: 1 });
    assert.equal((await getHistory())['2026-12-07'], 1);
    const a2 = sch.answer(a1, Rating.good, now + 10 * MIN);
    await commitAnswer(card, a1, a2, now + 10 * MIN);
    assert.equal((await getReviews())['x|0'].state, State.review);
    assert.equal((await getHistory())['2026-12-07'], 2);
    // Undo restores the previous review, stamped now so it wins a sync merge.
    const u = await undoLast(now + 11 * MIN);
    assert.equal(u.key, 'x|0');
    const back = (await getReviews())['x|0'];
    assert.equal(back.state, State.learning);
    assert.equal(back.reps, 1);
    assert.equal(back.updated, now + 11 * MIN);
    assert.equal((await getHistory())['2026-12-07'], 1);
    await undoLast(now + 12 * MIN);
    const fresh = (await getReviews())['x|0'];
    assert.equal(fresh.state, State.new);
    assert.equal(fresh.updated, now + 12 * MIN);
    assert.deepEqual((await getDayLog(now)).newSeen, {});
    assert.equal(await undoLast(now), null);
    assert.deepEqual(seen, ['x|0', 'x|0', 'x|0', 'x|0']);
    await setReviews({ k: { state: 2, updated: 3 }, junk: 5 });
    assert.deepEqual(Object.keys(st.data[KEYS.reviews]), ['k']);
    assert.equal(seen.at(-1), null);
    // Settings: defaults, saving, clamping.
    assert.deepEqual(await getStudySettings(), { newPerDay: 20, reviewsPerDay: 200, retention: 0.9 });
    assert.deepEqual(await saveStudySettings({ newPerDay: 35, retention: 2 }), { newPerDay: 35, reviewsPerDay: 200, retention: 0.99 });
    assert.ok(Object.keys(st.data).every((k) => k.startsWith('study.')));
  } finally {
    reviewListeners.delete(f);
    useStorage(null);
  }
});
