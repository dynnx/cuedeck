// The study page's end-of-session "Today" summary (extension/study/summary.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { answerTime, formatDuration, sessionSummary, THINK_CAP } from '../extension/study/summary.js';

test('answer time is the gap since the last answer, capped', () => {
  assert.equal(answerTime(1000, 9000), 8000);
  assert.equal(answerTime(0, 10 * 60_000), THINK_CAP);
  assert.equal(answerTime(5000, 4000), 0);
});

test('durations read as minutes and hours', () => {
  assert.equal(formatDuration(0), '<1 min');
  assert.equal(formatDuration(25_000), '<1 min');
  assert.equal(formatDuration(4 * 60_000), '4 min');
  assert.equal(formatDuration(60 * 60_000), '1 h');
  assert.equal(formatDuration(65 * 60_000), '1 h 5 min');
});

test('summary counts ratings, recall and today', () => {
  const s = sessionSummary({ answered: 10, tally: { 1: 2, 2: 1, 3: 6, 4: 1 }, activeMs: 5 * 60_000, todayAnswers: 25 });
  assert.deepEqual(s, { cards: 10, time: '5 min', again: 2, hard: 1, good: 6, easy: 1, recall: 80, today: 25 });
  const empty = sessionSummary({});
  assert.equal(empty.recall, null);
  assert.equal(empty.cards, 0);
  // today is never below this session (history may lag a write)
  assert.equal(sessionSummary({ answered: 3, todayAnswers: 1 }).today, 3);
});
