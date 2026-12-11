import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  readExam, mergeExams, daysLeft, activeExam, newLimit, clampDue, readiness, weakest, examLabel, testTime, dueForTest,
} from '../extension/lib/exam.js';
import { Scheduler, State, DAY } from '../extension/lib/fsrs.js';
import { plan, dayBounds } from '../extension/lib/studyqueue.js';

const at = (y, m, d, h = 12) => new Date(y, m - 1, d, h).getTime();
const NOW = at(2026, 12, 10, 15); // Thu Dec 10, 3 pm

test('exams read and merge: newer wins, a removal is kept', () => {
  assert.equal(readExam({ day: '2026-12-18', updated: 5 }).day, '2026-12-18');
  assert.equal(readExam({ day: 'Dec 18' }), null);
  assert.deepEqual(readExam({ day: '', updated: 9 }), { day: '', updated: 9 });
  const m = mergeExams({ a: { day: '2026-12-18', updated: 5 }, b: { day: '2026-12-20', updated: 9 } },
    { a: { day: '', updated: 7 }, b: { day: '2026-12-21', updated: 3 }, c: { day: 'x' } });
  assert.deepEqual(m, { a: { day: '', updated: 7 }, b: { day: '2026-12-20', updated: 9 } });
});

test('days left counts study days (4 am)', () => {
  const ex = { day: '2026-12-14', updated: 1 };
  assert.equal(daysLeft(ex, NOW), 4);
  assert.equal(daysLeft({ day: '2026-12-10' }, NOW), 0);
  // 2 am on the 11th is still the 10th's study day.
  assert.equal(daysLeft({ day: '2026-12-11' }, at(2026, 12, 11, 2)), 1);
  assert.equal(activeExam({ day: '2026-12-09' }, NOW), null);
  assert.equal(daysLeft({ day: '' }, NOW), null);
  assert.equal(examLabel(ex, NOW), 'Test in 4 days');
  assert.equal(examLabel({ day: '2026-12-11' }, NOW), 'Test tomorrow');
  assert.equal(examLabel({ day: '2026-12-10' }, NOW), 'Test today');
});

test('new cards spread so all are seen two days before the test', () => {
  const ex = { day: '2026-12-14' }; // 4 days: learn on the 10th, 11th, 12th; review 13th
  assert.equal(newLimit(ex, { unseen: 90, base: 20 }, NOW), 30);
  assert.equal(newLimit(ex, { unseen: 30, base: 20 }, NOW), 20, 'never below the normal limit');
  assert.equal(newLimit(ex, { unseen: 50, seenToday: 10, base: 5 }, NOW), 20, 'today\'s quota stays put as cards are seen');
  assert.equal(newLimit({ day: '2026-12-11' }, { unseen: 70, base: 20 }, NOW), 70, 'tomorrow: everything today');
  assert.equal(newLimit(null, { unseen: 70, base: 20 }, NOW), 20);
  assert.equal(newLimit({ day: '2026-12-01' }, { unseen: 70, base: 20 }, NOW), 20, 'past test: normal');
});

test('the study queue takes a per-deck new limit', () => {
  const cards = Array.from({ length: 40 }, (_, i) => ({ id: 'c' + i, front: 'q' + i, back: 'a' }));
  const decks = [{ id: 'A', cards }, { id: 'B', cards: cards.map((c) => ({ ...c, id: 'b' + c.id })) }];
  const p = plan({ decks, reviews: {}, limits: { newPerDay: 5, reviewsPerDay: 100, perDeck: { A: { newPerDay: 30 } } }, now: NOW });
  assert.equal(p.new.filter((c) => c.deckId === 'A').length, 30);
  assert.equal(p.new.filter((c) => c.deckId === 'B').length, 5);
});

test('a review is never due after the day before the test', () => {
  const ex = { day: '2026-12-18' };
  const r = { state: State.review, due: at(2026, 12, 30), last: NOW, s: 20, d: 5 };
  const eve = dayBounds(at(2026, 12, 17)).start;
  assert.equal(clampDue(r, ex, NOW).due, eve);
  const soon = { ...r, due: at(2026, 12, 12) };
  assert.equal(clampDue(soon, ex, NOW), soon, 'earlier dues are left alone');
  // The test is tomorrow: the card comes back tomorrow, not today again.
  assert.equal(clampDue(r, { day: '2026-12-11' }, NOW).due, dayBounds(NOW).end);
  const learning = { ...r, state: State.learning };
  assert.equal(clampDue(learning, ex, NOW), learning);
  assert.equal(clampDue(r, null, NOW), r);
});

test('readiness and weakest cards come from FSRS recall on test day', () => {
  const sch = new Scheduler();
  const ex = { day: '2026-12-14' };
  const strong = { state: State.review, last: NOW - DAY, due: NOW + 30 * DAY, s: 60, d: 3, lapses: 0 };
  const shaky = { state: State.review, last: NOW - 5 * DAY, due: NOW, s: 2, d: 8, lapses: 3 };
  const reviews = { s: strong, w: shaky };
  const ids = ['s', 'w', 'n'];
  const rd = readiness(ids, reviews, ex, sch);
  assert.equal(rd.unseen, 1);
  const pS = sch.retrievability((testTime(ex) - strong.last) / DAY, 60);
  const pW = sch.retrievability((testTime(ex) - shaky.last) / DAY, 2);
  assert.equal(rd.pct, Math.round(((pS + pW) / 3) * 100));
  assert.ok(pS > 0.95 && pW < 0.75);
  assert.deepEqual(weakest(ids, reviews, ex, 3, sch), ['w', 's', 'n']);
  assert.deepEqual(weakest(ids, reviews, ex, 1, sch), ['w']);
  assert.deepEqual(readiness([], reviews, ex), { pct: 0, unseen: 0 });
});

test('sync carries test dates both ways; the newer one wins', async () => {
  const { mergeDocs, emptyDoc } = await import('../extension/lib/sync.js');
  const remote = { ...emptyDoc(), updated: 1, exams: { A: { day: '2026-12-18', updated: 100 }, B: { day: '2026-12-20', updated: 100 } } };
  const local = { ...emptyDoc(), exams: { A: { day: '', updated: 200 }, C: { day: '2026-12-22', updated: 50 } } };
  const { doc, changed } = mergeDocs(local, remote, NOW);
  assert.ok(changed);
  assert.deepEqual(doc.exams, { A: { day: '', updated: 200 }, B: { day: '2026-12-20', updated: 100 }, C: { day: '2026-12-22', updated: 50 } });
  // Nothing new: nothing to write.
  assert.equal(mergeDocs({ ...emptyDoc(), exams: doc.exams }, doc, NOW).changed, false);
  // A browser with no dates leaves the file's alone.
  assert.deepEqual(mergeDocs(emptyDoc(), doc, NOW).doc.exams, doc.exams);
});

test('cards scheduled past the test come due the day before it', () => {
  const ex = { day: '2026-12-18' };
  const eve = dayBounds(at(2026, 12, 17)).start;
  const reviews = {
    far: { state: State.review, due: at(2027, 1, 19), last: NOW - DAY },
    near: { state: State.review, due: at(2026, 12, 12), last: NOW - DAY },
    other: { state: State.review, due: at(2027, 1, 19), last: NOW - DAY },
  };
  const out = dueForTest(reviews, ['far', 'near'], ex, NOW);
  assert.equal(out.far.due, eve);
  assert.equal(out.near, reviews.near);
  assert.equal(out.other, reviews.other, 'other decks untouched');
  assert.equal(reviews.far.due, at(2027, 1, 19), 'no change to the stored review');
  // Answered on the eve: stays due after it, not asked again.
  const answered = { far: { ...reviews.far, last: eve + 3600e3, due: eve + DAY } };
  assert.equal(dueForTest(answered, ['far'], ex, eve + 7200e3), answered);
  assert.equal(dueForTest(reviews, ['far'], null, NOW), reviews);
});
