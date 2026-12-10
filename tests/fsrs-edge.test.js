// FSRS edge cases beyond the Swift golden numbers (tests/fsrs.test.js): first answers, lapses,
// very long intervals, entries read leniently from the gist, and a clock that moved back.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Scheduler, Rating, State, readReview, reviewJSON, newReview, RATINGS, DAY } from '../extension/lib/fsrs.js';
import { mergeReviews, cleanReviews, useStorage, commitAnswer, undoLast, getReviews } from '../extension/lib/reviews.js';

const s = new Scheduler();
const t0 = 1_765_000_000_000;
const MIN = 60_000;
const finite = (r) => ['due', 's', 'd', 'last', 'updated', 'reps', 'lapses', 'step', 'state'].every((k) => Number.isFinite(r[k]));

test('first answer: a missing review, a fresh one and a partial one schedule the same', () => {
  for (const g of RATINGS) {
    const a = s.answer(null, g, t0), b = s.answer(newReview(), g, t0), c = s.answer({ state: State.new }, g, t0);
    assert.deepEqual(a, b);
    assert.deepEqual(a, c);
    assert.equal(a.reps, 1);
    assert.equal(a.lapses, 0, 'Again on a new card is not a lapse');
    assert.equal(a.last, t0);
    assert.ok(a.due > t0);
    assert.ok(a.d >= 1 && a.d <= 10);
  }
});

test('lapses: Again on a review card counts one, relearns for 10 min, and lowers stability', () => {
  let r = s.answer(null, Rating.easy, t0);
  let now = r.due;
  for (let i = 1; i <= 3; i++) {
    const before = r.s;
    r = s.answer(r, Rating.again, now);
    assert.equal(r.state, State.relearning);
    assert.equal(r.lapses, i);
    assert.equal(r.due - now, 10 * MIN);
    assert.ok(r.s <= before);
    // Again while relearning is not another lapse.
    const again = s.answer(r, Rating.again, r.due);
    assert.equal(again.lapses, i);
    r = s.answer(r, Rating.good, r.due);
    assert.equal(r.state, State.review);
    now = r.due;
  }
  assert.ok(finite(r));
});

test('very long intervals stop at 100 years and never turn into NaN or Infinity', () => {
  let r = s.answer(null, Rating.easy, t0);
  for (let i = 0; i < 40; i++) {
    r = s.answer(r, Rating.easy, r.due);
    assert.ok(finite(r), JSON.stringify(r));
    assert.ok(r.due - r.last <= 36500 * DAY);
  }
  assert.equal(r.due - r.last, 36500 * DAY);
  const late = s.answer(r, Rating.good, r.last + 200 * 365 * DAY); // reviewed long after it was due
  assert.ok(finite(late));
  assert.ok(late.due - late.last <= 36500 * DAY);
  // The JSON written to the gist keeps the numbers.
  assert.deepEqual(readReview(JSON.parse(JSON.stringify(reviewJSON(late)))), reviewJSON(late));
});

test('a review whose stability or difficulty is 0 (older data) still schedules sensibly', () => {
  const r = s.answer({ state: State.review, s: 0, d: 0, last: t0 - 3 * DAY, reps: 4 }, Rating.good, t0);
  assert.ok(finite(r));
  assert.equal(r.state, State.review);
  assert.ok(r.due - t0 >= DAY);
});

test('a learning step past the last one (a phone with more steps) graduates instead of failing', () => {
  const r = s.answer({ state: State.learning, step: 5, s: 2, d: 5, last: t0 - MIN }, Rating.good, t0);
  assert.equal(r.state, State.review);
  const hard = s.answer({ state: State.relearning, step: 9, s: 2, d: 5, last: t0 - MIN }, Rating.hard, t0);
  assert.equal(hard.state, State.relearning);
  assert.ok(finite(hard));
});

test('clock moved back: the answer still counts as the newest change, so sync keeps it', () => {
  const before = s.answer(s.answer(null, Rating.good, t0), Rating.good, t0 + 10 * MIN);
  const back = t0 - 2 * DAY; // the computer's clock was set back two days
  for (const g of RATINGS) {
    const r = s.answer(before, g, back);
    assert.ok(finite(r));
    assert.ok(r.updated > before.updated, `rating ${g}: updated ${r.updated} <= ${before.updated}`);
    assert.ok(r.due >= back, 'due from the clock as it is now');
  }
  // The newer answer wins the merge with the device that still has the old one.
  const answered = s.answer(before, Rating.again, back);
  const { merged } = mergeReviews({ 'c|0': answered }, { 'c|0': before });
  assert.equal(merged['c|0'].lapses, 1);
  // A normal clock is untouched: updated is the time of the answer.
  assert.equal(s.answer(before, Rating.good, t0 + DAY).updated, t0 + DAY);
});

test('readReview: numbers as strings are read, unknown states and junk are dropped', () => {
  assert.deepEqual(readReview({ state: '2', step: '1', due: '123', s: '2.5', d: '5', reps: '3', lapses: '1', last: '100', updated: '120' }),
    { state: 2, step: 1, due: 123, s: 2.5, d: 5, reps: 3, lapses: 1, last: 100, updated: 120 });
  for (const bad of [null, 'x', 7, {}, { state: 4 }, { state: -1 }, { state: 'review' }, { state: '' }]) assert.equal(readReview(bad), null, JSON.stringify(bad));
  const odd = readReview({ state: 1, due: 'soon', s: null, d: Infinity, reps: NaN });
  assert.deepEqual([odd.due, odd.s, odd.d, odd.reps], [0, 0, 0, 0]);
  assert.deepEqual(Object.keys(cleanReviews({ a: { state: 2 }, b: { state: 9 }, c: null })), ['a']);
});

test('mergeReviews: newer wins per card, a tie keeps the remote one, damaged entries never win', () => {
  const r = (updated, due) => ({ ...newReview(), state: 2, due, updated });
  const local = { a: r(10, 1), b: r(5, 1), c: r(7, 1), bad: { state: 'x', updated: 999 } };
  const remote = { a: r(9, 2), b: r(6, 2), c: r(7, 2), bad: r(1, 2) };
  const { merged, changedLocal, changedRemote } = mergeReviews(local, remote);
  assert.deepEqual([merged.a.due, merged.b.due, merged.c.due, merged.bad.due], [1, 2, 2, 2]);
  assert.ok(changedLocal && changedRemote);
  assert.deepEqual(mergeReviews(remote, remote), { merged: cleanReviews(remote), changedLocal: false, changedRemote: false });
});

test('undo after the clock was set back still wins over the answer it takes back', async () => {
  const data = {};
  useStorage({ get: async (k) => ({ [k]: data[k] }), set: async (o) => { Object.assign(data, o); } });
  try {
    const card = { id: 'x|0', deckId: 'd', card: { id: 'x' }, ord: 0 };
    const a = s.answer(null, Rating.good, t0);
    await commitAnswer(card, null, a, t0);
    await undoLast(t0 - DAY); // the clock went back a day between answering and undoing
    const undone = (await getReviews())['x|0'];
    assert.equal(undone.state, State.new);
    assert.ok(undone.updated > a.updated);
    // The device that synced the answer takes the undo.
    assert.equal(mergeReviews({ 'x|0': undone }, { 'x|0': a }).merged['x|0'].state, State.new);
  } finally {
    useStorage(null);
  }
});
