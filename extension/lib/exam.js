// "I have a test on…": a test date on a deck, and what it changes (docs/SYNC.md, Test dates).
// Pure; Exam.swift in CueDeckCore is the same code for the iPhone.
//
// An exam is { day: "YYYY-MM-DD" (the test's date, local), updated: ms }. day "" means the date
// was removed (kept so the removal syncs). With a date set:
//  - new cards: the deck's daily new limit rises so every card has been seen two days before the
//    test (newLimit);
//  - reviews: an answer never puts a card past the day before the test (clampDue), so every card
//    is seen once more just before it;
//  - the deck shows how ready you are: the share of cards FSRS expects you to recall on test day
//    (readiness), and the cards you're most likely to miss (weakest).
import { Scheduler, State, DAY } from './fsrs.js';
import { dayKey, dayBounds } from './studyqueue.js';

const HOUR = 3_600_000;
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** A clean exam from storage or the sync file, or null. */
export function readExam(o) {
  if (!o || typeof o !== 'object') return null;
  const day = typeof o.day === 'string' && (o.day === '' || DAY_RE.test(o.day)) ? o.day : null;
  if (day === null) return null;
  return { day, updated: Number.isFinite(+o.updated) ? +o.updated : 0 };
}

/** Per deck the exam changed last wins; on a tie `a` stays (same rule as reviews). */
export function mergeExams(a = {}, b = {}) {
  const out = {};
  for (const [k, v] of Object.entries(a || {})) { const e = readExam(v); if (e) out[k] = e; }
  for (const [k, v] of Object.entries(b || {})) {
    const e = readExam(v);
    if (e && (!out[k] || e.updated > out[k].updated)) out[k] = e;
  }
  return out;
}

/** Local midnight of a "YYYY-MM-DD" day. */
function midnight(day) {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(y, m - 1, d).getTime();
}

/** Calendar days from today's study day (4 am start) to the test day: 0 = today, <0 = past. */
export function daysLeft(exam, now) {
  if (!exam?.day) return null;
  const today = midnight(dayKey(now));
  return Math.round((midnight(exam.day) - today) / DAY);
}

/** The exam when it is today or later; null when there is none or it has passed. */
export function activeExam(exam, now) {
  const n = daysLeft(exam, now);
  return n === null || n < 0 ? null : exam;
}

/** When the test is: 9 am on its day (when recall is measured). */
export const testTime = (exam) => midnight(exam.day) + 9 * HOUR;

/**
 * The deck's new-card limit for today. `unseen` counts the deck's study cards never answered;
 * `seenToday` the new cards already introduced today. Spread so all are seen by two days before
 * the test (the last two days are for reviewing); never below the normal limit.
 */
export function newLimit(exam, { unseen, seenToday = 0, base }, now) {
  const n = daysLeft(activeExam(exam, now), now);
  if (n === null) return base;
  const days = Math.max(n - 1, 1); // today … the day two before the test
  return Math.max(base, Math.ceil((unseen + seenToday) / days));
}

/**
 * A review's due date with the test in mind: never after the start of the day before the test
 * (and never before tomorrow, so a card isn't asked twice in one day). Only cards in review are
 * moved; learning steps are already short.
 */
export function clampDue(review, exam, now) {
  if (!review || review.state !== State.review || !activeExam(exam, now)) return review;
  const eve = dayBounds(midnight(exam.day) - DAY + 12 * HOUR).start;
  const tomorrow = dayBounds(now).end;
  const latest = Math.max(eve, tomorrow);
  return review.due > latest ? { ...review, due: latest } : review;
}

/**
 * The reviews as the study queue should see them with a test coming: a card in review whose due
 * date is after the day before the test (scheduled before the date was set) comes due on that
 * day, unless it was already answered then. `ids` limits this to one deck's cards.
 */
export function dueForTest(reviews, ids, exam, now) {
  if (!activeExam(exam, now)) return reviews;
  const eve = dayBounds(midnight(exam.day) - DAY + 12 * HOUR).start;
  let out = reviews;
  for (const id of ids) {
    const r = reviews[id];
    if (!r || r.state !== State.review || r.due <= eve || r.last >= eve) continue;
    if (out === reviews) out = { ...reviews };
    out[id] = { ...r, due: eve };
  }
  return out;
}

/** How likely a card is to be recalled at `at` (0–1); a card never studied counts as 0. */
export function recallAt(review, at, scheduler = new Scheduler()) {
  if (!review || review.state === State.new || !(review.last > 0)) return 0;
  const s = review.s > 0 ? review.s : 0.1;
  return scheduler.retrievability(Math.max(at - review.last, 0) / DAY, s);
}

/**
 * Readiness for the test: the average predicted recall at test time over `ids` (study card ids),
 * as a whole percent, with the count still unseen.
 */
export function readiness(ids, reviews, exam, scheduler = new Scheduler()) {
  if (!ids.length || !exam?.day) return { pct: 0, unseen: ids.length };
  const at = testTime(exam);
  let sum = 0, unseen = 0;
  for (const id of ids) {
    const r = reviews[id];
    if (!r || r.state === State.new) unseen += 1;
    sum += recallAt(r, at, scheduler);
  }
  return { pct: Math.round((sum / ids.length) * 100), unseen };
}

/**
 * The `n` cards you're most likely to miss on test day: studied cards by predicted recall (lowest
 * first; more lapses breaks ties), then unseen cards. Returns study card ids.
 */
export function weakest(ids, reviews, exam, n = 20, scheduler = new Scheduler()) {
  const at = exam?.day ? testTime(exam) : Date.now();
  const seen = [], fresh = [];
  for (const id of ids) {
    const r = reviews[id];
    if (!r || r.state === State.new) fresh.push(id);
    else seen.push({ id, p: recallAt(r, at, scheduler), lapses: r.lapses || 0 });
  }
  seen.sort((a, b) => a.p - b.p || b.lapses - a.lapses);
  return [...seen.map((x) => x.id), ...fresh].slice(0, n);
}

/** "Test today", "Test tomorrow", "Test in 4 days", "Test on Fri, Dec 18". */
export function examLabel(exam, now) {
  const n = daysLeft(exam, now);
  if (n === null) return '';
  if (n < 0) return 'Test date passed';
  if (n === 0) return 'Test today';
  if (n === 1) return 'Test tomorrow';
  if (n < 14) return `Test in ${n} days`;
  return `Test on ${new Date(midnight(exam.day)).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })}`;
}
