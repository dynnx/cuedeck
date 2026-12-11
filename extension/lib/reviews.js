// Study progress kept in this browser (chrome.storage.local), in the same shape as the gist's
// `reviews` (docs/SYNC.md), so sync can merge it with the iPhone's:
//
//   study.reviews   { "<cardId>|<ord>": { state, step, due, s, d, reps, lapses, last, updated } }
//   study.daylog    { day, newSeen: { deckId: n }, reviewed: { deckId: n } }   today's limits (4 am day)
//   study.history   { "YYYY-MM-DD": answers }   answers per study day in this browser (last 400 days)
//   study.undo      [{ key, before, log, history }]   newest last, at most UNDO_MAX
//   study.settings  { newPerDay, reviewsPerDay, retention }
//   study.exams     { deckId: { day: "YYYY-MM-DD" | "", updated } }   test dates (exam.js), synced
//
// Every change to study.reviews calls the listeners in `reviewListeners` (same page) and shows up
// in chrome.storage.onChanged['study.reviews'] (every extension page and the service worker), so
// sync can run scheduleSync() after the person studies.
import { readReview, reviewJSON, newReview } from './fsrs.js';
import { currentDayLog, recordAnswer, dayKey, emptyDayLog } from './studyqueue.js';
import { mergeExams } from './exam.js';

export const KEYS = Object.freeze({
  reviews: 'study.reviews', daylog: 'study.daylog', history: 'study.history',
  undo: 'study.undo', settings: 'study.settings', exams: 'study.exams',
});
export const STUDY_DEFAULTS = Object.freeze({ newPerDay: 20, reviewsPerDay: 200, retention: 0.9 });
export const UNDO_MAX = 50;
const HISTORY_DAYS = 400;

// The storage area; tests swap in a fake with get(keys) → object and set(object).
let area = typeof chrome !== 'undefined' && chrome.storage?.local ? chrome.storage.local : null;
export function useStorage(a) { area = a; }
const get = async (k) => (area ? (await area.get(k))[k] : undefined);
const set = (o) => (area ? area.set(o) : Promise.resolve());

/** Called with (key or null, review or null) after the reviews change on this page. */
export const reviewListeners = new Set();
function changed(key, review) {
  for (const f of reviewListeners) { try { f(key, review); } catch (e) { console.warn(e); } }
}

// ======================================================================= pure

/** Clean a map read from storage or the gist: drops entries a Review can't be read from. */
export function cleanReviews(map) {
  const out = {};
  for (const [k, v] of Object.entries(map || {})) { const r = readReview(v); if (r) out[k] = r; }
  return out;
}

/**
 * Per key, the entry that changed last wins (Merge.reviews in Sync.swift). On a tie the remote
 * entry stays, as on the iPhone (SyncEngine merges remote first, then local).
 * Returns { merged, changedLocal, changedRemote }: whether the merged map differs from each side.
 */
export function mergeReviews(local, remote) {
  const l = cleanReviews(local), r = cleanReviews(remote);
  const merged = { ...r };
  for (const [k, v] of Object.entries(l)) {
    const x = merged[k];
    if (x && x.updated >= v.updated) continue;
    merged[k] = v;
  }
  const same = (a, b) => Object.keys(a).length === Object.keys(b).length
    && Object.keys(a).every((k) => b[k] && JSON.stringify(reviewJSON(a[k])) === JSON.stringify(reviewJSON(b[k])));
  return { merged, changedLocal: !same(merged, l), changedRemote: !same(merged, r) };
}

// ======================================================================= storage

/** All reviews in this browser: { "cardId|ord": review }. */
export async function getReviews() { return cleanReviews(await get(KEYS.reviews)); }

/** Store one review (as reviewJSON). */
export async function saveReview(key, review) {
  const all = (await get(KEYS.reviews)) || {};
  const r = reviewJSON({ ...newReview(), ...review });
  all[key] = r;
  await set({ [KEYS.reviews]: all });
  changed(key, r);
  return r;
}

/** Replace the whole map (sync writes the merged result here). Listeners get (null, null). */
export async function setReviews(map, { silent = false } = {}) {
  const clean = {};
  for (const [k, v] of Object.entries(cleanReviews(map))) clean[k] = reviewJSON(v);
  await set({ [KEYS.reviews]: clean });
  if (!silent) changed(null, null);
  return clean;
}

/** Test dates in this browser: { deckId: { day, updated } } (removed ones have day ""). */
export async function getExams() { return mergeExams((await get(KEYS.exams)) || {}); }

/** Set (or with day "" remove) a deck's test date. Listeners get (null, null), so sync runs. */
export async function setExam(deckId, day, now = Date.now()) {
  const all = await getExams();
  all[deckId] = { day: day || '', updated: Math.max(now, (all[deckId]?.updated || 0) + 1) };
  await set({ [KEYS.exams]: all });
  changed(null, null);
  return all;
}

/** Replace the whole map (sync writes the merged result here). */
export async function setExams(map) { await set({ [KEYS.exams]: mergeExams(map) }); }

/** Today's log for the limits (reset at 4 am). */
export async function getDayLog(now = Date.now()) { return currentDayLog((await get(KEYS.daylog)) || emptyDayLog(), now); }

/** Answers per study day in this browser: { "YYYY-MM-DD": n }. */
export async function getHistory() { return { ...((await get(KEYS.history)) || {}) }; }

/** Count one answer: today's limits (DayLog.record) and the activity history. Returns the new log. */
export async function recordDay(studyCard, before, now = Date.now()) {
  const log = recordAnswer(await getDayLog(now), studyCard, before, now);
  const hist = await getHistory();
  const k = dayKey(now);
  hist[k] = (hist[k] || 0) + 1;
  const keep = Object.keys(hist).sort().slice(-HISTORY_DAYS);
  const trimmed = {};
  for (const d of keep) trimmed[d] = hist[d];
  await set({ [KEYS.daylog]: log, [KEYS.history]: trimmed });
  return log;
}

/**
 * Answer a card in one step: saves the new review, counts the day, and remembers how to undo it.
 * `before` is the review before answering (null for a new card).
 */
export async function commitAnswer(studyCard, before, after, now = Date.now()) {
  const undo = (await get(KEYS.undo)) || [];
  const log = (await get(KEYS.daylog)) || null;
  const hist = await getHistory();
  undo.push({ key: studyCard.id, deckId: studyCard.deckId, before: before ? reviewJSON(before) : null, log, history: { day: dayKey(now), n: hist[dayKey(now)] || 0 } });
  await set({ [KEYS.undo]: undo.slice(-UNDO_MAX) });
  await recordDay(studyCard, before, now);
  return saveReview(studyCard.id, after);
}

/** The undo stack, newest last. */
export async function getUndo() { return (await get(KEYS.undo)) || []; }

/**
 * Take back the last answer. The card's review goes back to what it was, stamped with `now` as
 * `updated` (or just after the undone answer, if the clock went back) so the undo also wins over
 * the undone answer on other devices. Returns the undone entry ({ key, deckId, before }) or null.
 */
export async function undoLast(now = Date.now()) {
  const undo = (await get(KEYS.undo)) || [];
  const e = undo.pop();
  if (!e) return null;
  // Newer than the answer it takes back, even if the clock was set back since (as in Scheduler.answer).
  const current = readReview(((await get(KEYS.reviews)) || {})[e.key]);
  const restored = { ...(e.before ? readReview(e.before) || newReview() : newReview()), updated: Math.max(now, (current?.updated || 0) + 1) };
  const hist = await getHistory();
  if (e.history?.day) { if (e.history.n > 0) hist[e.history.day] = e.history.n; else delete hist[e.history.day]; }
  await set({ [KEYS.undo]: undo, [KEYS.daylog]: e.log || emptyDayLog(), [KEYS.history]: hist });
  await saveReview(e.key, restored);
  return e;
}

/** Forget the undo stack (e.g. when leaving a study session). */
export async function clearUndo() { await set({ [KEYS.undo]: [] }); }

/** Study settings, with defaults. */
export async function getStudySettings() {
  const s = (await get(KEYS.settings)) || {};
  const int = (v, d, lo, hi) => (Number.isFinite(+v) && v !== '' && v !== null ? Math.min(Math.max(Math.round(+v), lo), hi) : d);
  const ret = Number.isFinite(+s.retention) && s.retention !== null ? Math.min(Math.max(+s.retention, 0.7), 0.99) : STUDY_DEFAULTS.retention;
  return {
    newPerDay: int(s.newPerDay, STUDY_DEFAULTS.newPerDay, 0, 9999),
    reviewsPerDay: int(s.reviewsPerDay, STUDY_DEFAULTS.reviewsPerDay, 0, 99999),
    retention: ret,
  };
}

export async function saveStudySettings(s) {
  const cur = await getStudySettings();
  await set({ [KEYS.settings]: { ...cur, ...s } });
  return getStudySettings();
}
