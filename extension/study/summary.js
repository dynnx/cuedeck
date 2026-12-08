// The "Today" summary at the end of a study session: pure helpers, unit-tested in
// tests/study-summary.test.js.

/** Longest pause counted as study time for one card; longer gaps were time away. */
export const THINK_CAP = 120_000;

/** Time spent on one answer: since the previous answer (or the session start), capped. */
export function answerTime(prevAt, now, cap = THINK_CAP) {
  const d = Math.max(0, now - prevAt);
  return Math.min(d, cap);
}

/** "<1 min", "4 min", "1 h", "1 h 5 min" */
export function formatDuration(ms) {
  const mins = Math.round(Math.max(0, ms) / 60_000);
  if (mins < 1) return '<1 min';
  if (mins < 60) return `${mins} min`;
  const h = Math.floor(mins / 60), m = mins % 60;
  return m ? `${h} h ${m} min` : `${h} h`;
}

/**
 * The numbers for the summary.
 *   answered      answers in this session
 *   tally         { 1: again, 2: hard, 3: good, 4: easy }
 *   activeMs      study time in this session
 *   todayAnswers  answers today in this browser, this session included
 */
export function sessionSummary({ answered = 0, tally = {}, activeMs = 0, todayAnswers = 0 } = {}) {
  const n = (g) => Math.max(0, tally[g] || 0);
  return {
    cards: answered,
    time: formatDuration(activeMs),
    again: n(1), hard: n(2), good: n(3), easy: n(4),
    // Share answered without "Again", as a whole percent (null with no answers).
    recall: answered ? Math.round(((answered - n(1)) / answered) * 100) : null,
    today: Math.max(todayAnswers, answered),
  };
}
