// Practice modes: Flashcards, Learn, Write, Test, Match and Sprint. They quiz you on a deck the way
// Quizlet's modes do, and they never touch the FSRS schedule (lib/fsrs.js): a practice answer is
// not a review. Pure: no browser APIs, so the iPhone port (ios/Core/.../Practice.swift) can match
// it rule for rule. docs/PRACTICE.md describes the modes and the rules.
//
// An item is one study card (lib/studyqueue.js studyCards): a basic card, each side of a two-way
// card, each gap of a cloze card. Text here is plain (lib/quiz.js plainText); the pages draw the
// card's own HTML for display.
import { plainText, answerKind, sameAnswer, localDistractors } from './quiz.js';
import { hash } from './util.js';

// ======================================================================= random

/** A small seeded generator (mulberry32), so a test or a board can be made again. () → [0, 1). */
export function rng(seed = Date.now()) {
  let a = (typeof seed === 'number' ? seed : parseInt(hash(String(seed)), 36)) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A shuffled copy (Fisher–Yates). */
export function shuffle(list, rand = Math.random) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// ======================================================================= items

const CLOZE = /\{\{c(\d+)::([\s\S]*?)(?:::([\s\S]*?))?\}\}/g;

/**
 * Study cards → practice items: { id, cardId, ord, deckId, prompt, answer, kind, cloze, wrong, card }.
 * prompt and answer are plain text; a cloze prompt shows its gap as "___". Items with an empty side
 * are left out.
 */
export function practiceItems(studyCards) {
  const out = [];
  for (const sc of studyCards || []) {
    const c = sc.card || {};
    let prompt, answer, cloze = false;
    if (c.type === 'cloze' || /\{\{c\d+::/.test(c.front || '')) {
      const n = (sc.ord || 0) + 1;
      const parts = [];
      const q = String(c.front || '').replace(CLOZE, (m, k, body) => {
        if (+k === n) { parts.push(body); return ' QZGAPQZ '; }
        return body;
      });
      prompt = plainText(q).replace(/\s*QZGAPQZ\s*/g, ' ___ ').replace(/\s+/g, ' ').replace(/___ ([.,;:!?])/g, '___$1').trim();
      answer = [...new Set(parts.map(plainText))].join(', ');
      cloze = true;
    } else {
      const rev = c.type === 'reversed' && sc.ord === 1;
      prompt = plainText(rev ? c.back : c.front);
      answer = plainText(rev ? c.front : c.back);
    }
    if (!prompt || !answer) continue;
    // A card's own wrong answers (card.wrong, or the AI ones cached by an export) only fit the
    // card's first direction.
    let wrong = [];
    if (!sc.ord) {
      if (Array.isArray(c.wrong)) wrong = c.wrong;
      else if (Array.isArray(c.quiz?.wrong)) wrong = c.quiz.wrong;
    }
    wrong = wrong.map((w) => plainText(String(w || ''))).filter((w) => w && !sameAnswer(w, answer));
    out.push({ id: sc.id, cardId: c.id, ord: sc.ord || 0, deckId: sc.deckId, prompt, answer, kind: answerKind(answer), cloze, wrong, card: c });
  }
  return out;
}

/**
 * The item asked the other way round ("answer with the term"): prompt and answer swapped. Cloze
 * items stay as they are (a gap has no other side). Its id stays the same.
 */
export function flipped(item) {
  if (item.cloze) return item;
  return { ...item, prompt: item.answer, answer: item.prompt, kind: answerKind(item.prompt), wrong: [], flipped: true };
}

/** Which way to ask: 'answer' (see the prompt, give the answer), 'prompt' (the other way) or 'both'. */
export function oriented(item, direction = 'answer', rand = Math.random) {
  if (direction === 'prompt') return flipped(item);
  if (direction === 'both') return rand() < 0.5 ? item : flipped(item);
  return item;
}

// ======================================================================= multiple choice

const poolOf = (items, side = 'answer') => {
  const seen = new Map();
  for (const it of items) {
    const text = side === 'prompt' ? it.prompt : it.answer;
    const key = text.toLowerCase();
    if (!text || seen.has(key)) continue;
    seen.set(key, { id: it.id, text, kind: answerKind(text) });
  }
  return [...seen.values()];
};

/**
 * Wrong answers for an item: its card's own first, then look-alike answers from the deck and
 * near-miss numbers and formulas (lib/quiz.js localDistractors), then any other answer in the deck.
 * Up to `n`.
 */
export function wrongAnswers(item, items, { n = 3, rand = Math.random } = {}) {
  const out = [];
  const push = (w) => { if (w && out.length < n && !sameAnswer(w, item.answer) && !out.some((x) => sameAnswer(x, w))) out.push(w); };
  for (const w of item.wrong || []) push(w);
  const pool = poolOf(items, item.flipped ? 'prompt' : 'answer');
  if (out.length < n) {
    for (const w of localDistractors({ id: item.id, question: item.prompt, correct: item.answer, kind: item.kind }, pool, { exclude: out })) push(w);
  }
  // A small deck, or answers of another sort: any other answer, so there are still options.
  if (out.length < n && item.kind !== 'bool') for (const p of shuffle(pool, rand)) push(p.text);
  return out;
}

/** Options for a multiple-choice question: { options: string[], correct: index }. 2–4 options. */
export function choices(item, items, { n = 4, rand = Math.random } = {}) {
  const wrong = wrongAnswers(item, items, { n: n - 1, rand });
  const options = shuffle([item.answer, ...wrong], rand);
  return { options, correct: options.indexOf(item.answer) };
}

/**
 * A true/false statement: the prompt with either its own answer or a wrong one.
 * { shown: string, truth: boolean }. Half are true when wrong answers exist.
 */
export function trueFalse(item, items, rand = Math.random) {
  const wrong = wrongAnswers(item, items, { n: 1, rand });
  if (!wrong.length || rand() < 0.5) return { shown: item.answer, truth: true };
  return { shown: wrong[0], truth: false };
}

// ======================================================================= written answers

/** Edit distance (Levenshtein), stopping early past `max`. */
export function distance(a, b, max = Infinity) {
  if (a === b) return 0;
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (cur[j] < best) best = cur[j];
    }
    if (best > max) return max + 1;
    prev = cur;
  }
  return prev[b.length];
}

const fold = (s) => String(s ?? '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
  .replace(/−/g, '-').replace(/\b(the|a|an|to)\b/g, ' ').replace(/[^\p{L}\p{N}+\-=/^²³√π.]/gu, ' ').replace(/\s+/g, ' ').replace(/\.$/, '').trim();

/** Answers that count: the whole answer, without asides in parentheses, and each of "x; y", "x / y", "x or y". */
export function acceptable(answer) {
  const a = String(answer ?? '').trim();
  const out = new Set([a]);
  const bare = a.replace(/\s*\([^()]*\)\s*/g, ' ').replace(/\s+/g, ' ').trim();
  if (bare) out.add(bare);
  // Alternatives, only in short answers (a sentence with "or" in it is one answer).
  if (bare.split(/\s+/).length <= 8) {
    for (const part of bare.split(/\s*;\s*|\s+\/\s+|\s+or\s+/i)) if (part.trim()) out.add(part.trim());
  }
  return [...out];
}

/** Answers longer than this are checked by the person, not by the page. */
export const WRITE_MAX = 60;
export const writable = (answer) => String(answer ?? '').length <= WRITE_MAX;

/**
 * Grade a typed answer.
 * → { result: 'correct' | 'almost' | 'wrong' | 'check', matched }
 *  - correct: the same answer, loosely (case, accents, articles, punctuation, number format).
 *  - almost: a small typo in a word answer (counts as right; the page shows the spelling).
 *  - wrong: anything else. Numbers, years and formulas must be exact.
 *  - check: the answer is too long to grade; the page shows both and asks.
 */
export function grade(input, answer) {
  const typed = String(input ?? '').trim();
  if (!typed) return { result: 'wrong', matched: null };
  const options = acceptable(answer);
  for (const o of options) if (sameAnswer(typed, o) || fold(typed) === fold(o)) return { result: 'correct', matched: o };
  if (!writable(answer)) return { result: 'check', matched: null };
  const kind = answerKind(answer);
  if (kind === 'term' || kind === 'text') {
    const t = fold(typed);
    for (const o of options) {
      const f = fold(o);
      if (f.length < 4) continue;
      const allowed = f.length <= 7 ? 1 : f.length <= 14 ? 2 : 3;
      if (distance(t, f, allowed) <= allowed) return { result: 'almost', matched: o };
    }
  }
  return { result: 'wrong', matched: null };
}

// ======================================================================= Learn

// Mastery per item: 0 not seen yet or missed, 1 familiar (right once, by choosing), 2 mastered
// (right again, by writing it or recalling it). Learn asks the easier kind first.
export const MASTERED = 2;
export const ROUND = 7;

/**
 * A Learn session over `items`. `saved` is { [itemId]: 0|1|2 } from an earlier session.
 * options: { roundSize, types: { mc, tf, written }, direction }
 */
export function createLearn(items, saved = {}, options = {}) {
  const mastery = {};
  for (const it of items) mastery[it.id] = Math.max(0, Math.min(MASTERED, +saved[it.id] || 0));
  const s = {
    items, mastery, options: { roundSize: ROUND, types: { mc: true, tf: false, written: true }, direction: 'answer', ...options },
    round: 0, queue: [], retried: {}, roundResults: [], total: 0, right: 0,
  };
  return s;
}

/** Share of the way to every item mastered, 0–1, and the counts. */
export function learnProgress(s) {
  const n = s.items.length;
  let familiar = 0, mastered = 0;
  for (const it of s.items) { const m = s.mastery[it.id]; if (m >= MASTERED) mastered++; else if (m === 1) familiar++; }
  return { total: n, notSeen: n - familiar - mastered, familiar, mastered, fraction: n ? (familiar + mastered * 2) / (n * 2) : 1 };
}

/** Start the next round: up to roundSize items not yet mastered, those already familiar first. false when all are mastered. */
export function startRound(s, rand = Math.random) {
  const open = s.items.filter((it) => s.mastery[it.id] < MASTERED);
  if (!open.length) return false;
  const familiar = shuffle(open.filter((it) => s.mastery[it.id] === 1), rand);
  const fresh = open.filter((it) => s.mastery[it.id] === 0); // in deck order, like Quizlet
  const missed = fresh.filter((it) => s.retried[it.id] !== undefined);
  const unseen = fresh.filter((it) => s.retried[it.id] === undefined);
  const pick = [...missed, ...familiar, ...unseen].slice(0, s.options.roundSize);
  s.round += 1;
  s.queue = shuffle(pick, rand).map((it) => it.id);
  s.inRound = pick.map((it) => it.id);
  s.roundResults = [];
  s.retried = {};
  return true;
}

/**
 * What to ask for this item now: 'mc' | 'tf' | 'written' | 'recall'. Familiar items are asked the
 * harder way: written when the answer is short enough, else recall (think, show, say if right).
 */
export function questionType(s, item, items = s.items) {
  const t = s.options.types || {};
  const m = s.mastery[item.id] || 0;
  const easy = [t.mc !== false ? 'mc' : null, t.tf ? 'tf' : null].filter(Boolean);
  const hasOptions = wrongAnswers(item, items, { n: 1 }).length > 0;
  if (m === 0 && easy.length && hasOptions) return easy[parseInt(hash(item.id + '|' + s.round), 36) % easy.length];
  if (t.written !== false) return writable(item.answer) ? 'written' : 'recall';
  return hasOptions && easy.length ? easy[0] : 'recall';
}

/** The next item id in this round, or null when the round is over. */
export const nextInRound = (s) => s.queue[0] ?? null;

/**
 * Record an answer. Right: mastery up one. Wrong: mastery back to 0 and the item comes again later
 * in the round (once). → the new mastery.
 */
export function answerLearn(s, id, right) {
  const i = s.queue.indexOf(id);
  if (i >= 0) s.queue.splice(i, 1);
  s.total += 1;
  const before = s.mastery[id] || 0;
  if (right) {
    s.right += 1;
    s.mastery[id] = Math.min(MASTERED, before + 1);
  } else {
    s.mastery[id] = 0;
    if (!s.retried[id]) { s.retried[id] = 1; s.queue.splice(Math.min(s.queue.length, 2 + Math.floor(s.queue.length / 2)), 0, id); }
  }
  s.roundResults.push({ id, right, before, after: s.mastery[id] });
  return s.mastery[id];
}

/** Items this round, each with how it went: { item, right: boolean (last answer), mastery }. */
export function roundSummary(s) {
  const last = {};
  for (const r of s.roundResults) last[r.id] = r.right;
  return (s.inRound || []).map((id) => ({ item: s.items.find((it) => it.id === id), right: !!last[id], mastery: s.mastery[id] }));
}

// ======================================================================= Test

export const TEST_TYPES = ['tf', 'mc', 'written', 'match'];

/**
 * A practice test. options: { count, types: ['tf','mc','written','match'], direction, seed }.
 * → { questions: [{ n, type, item, ... }], seed }. Matching questions come as one group of up to 5
 * items: { type: 'match', items, answers (shuffled) }.
 */
export function buildTest(items, { count = 20, types = ['tf', 'mc', 'written', 'match'], direction = 'answer', seed = Date.now() } = {}) {
  const rand = rng(seed);
  const use = TEST_TYPES.filter((t) => types.includes(t));
  if (!use.length || !items.length) return { questions: [], seed };
  const picked = shuffle(items, rand).slice(0, Math.max(1, Math.min(count, items.length))).map((it) => oriented(it, direction, rand));
  // Share the items out between the kinds, in Quizlet's order: true/false, choice, written, matching.
  const per = {};
  let left = picked.length;
  use.forEach((t, i) => { per[t] = Math.floor(left / (use.length - i)); left -= per[t]; });
  // Matching needs at least 2 items; give its share to another kind when it can't.
  const other = use.find((t) => t !== 'match');
  if (per.match === 1 && other) { per.match = 0; per[other] += 1; }
  const questions = [];
  let k = 0;
  const take = (n) => picked.slice(k, (k += n));
  for (const t of use) {
    const group = take(per[t] || 0);
    if (!group.length) continue;
    if (t === 'match') {
      for (let i = 0; i < group.length; i += 5) {
        const g = group.slice(i, i + 5);
        // A lone leftover is asked as a written question instead.
        if (g.length === 1 && (questions.length || group.length > 1)) { questions.push({ type: 'written', item: g[0] }); continue; }
        questions.push({ type: 'match', items: g, answers: shuffle(g.map((it) => it.answer), rand) });
      }
    } else {
      for (const it of group) {
        if (t === 'mc') questions.push({ type: 'mc', item: it, ...choices(it, items, { rand }) });
        else if (t === 'tf') questions.push({ type: 'tf', item: it, ...trueFalse(it, items, rand) });
        else questions.push({ type: 'written', item: it });
      }
    }
  }
  questions.forEach((q, i) => { q.n = i + 1; });
  return { questions, seed };
}

/**
 * Grade a test. responses[i] is the answer to questions[i]: mc → option index, tf → boolean,
 * written → text (or { text, self: true|false } after a 'check'), match → array of chosen answer
 * texts, one per item. → { score, total, percent, results: [{ right (number of points), points, detail }] }
 */
export function gradeTest(test, responses = []) {
  let score = 0, total = 0;
  const results = test.questions.map((q, i) => {
    const r = responses[i];
    if (q.type === 'match') {
      const each = q.items.map((it, j) => !!r && r[j] != null && sameAnswer(r[j], it.answer));
      const got = each.filter(Boolean).length;
      score += got; total += q.items.length;
      return { right: got, points: q.items.length, each };
    }
    total += 1;
    let ok = false, detail = null;
    if (q.type === 'mc') ok = r === q.correct;
    else if (q.type === 'tf') ok = r === q.truth;
    else {
      const text = typeof r === 'object' && r ? r.text : r;
      detail = grade(text, q.item.answer);
      // { text, self: true }: "I was right" after a long answer, or over the page's grade.
      ok = detail.result === 'correct' || detail.result === 'almost' || r?.self === true;
    }
    if (ok) score += 1;
    return { right: ok ? 1 : 0, points: 1, detail };
  });
  return { score, total, percent: total ? Math.round((score / total) * 100) : 0, results };
}

// ======================================================================= Match

export const MATCH_PAIRS = 6;
export const MATCH_PENALTY = 1000; // ms added for each wrong pair

/**
 * A Match board: up to `pairs` items, each as two tiles (prompt and answer), shuffled.
 * Items that could be confused with one already chosen (the other side of the same card, or the
 * same text on either side) are left out, so every pair is clear.
 * → [{ key, id, side: 'prompt'|'answer', text }]
 */
export function matchBoard(items, { pairs = MATCH_PAIRS, rand = Math.random } = {}) {
  const chosen = [];
  for (const it of shuffle(items, rand)) {
    if (chosen.length >= pairs) break;
    // Each tile must have one partner: no two sides of one card, no answer that reads like another prompt.
    if (chosen.some((c) => c.cardId === it.cardId || [c.answer, c.prompt].some((x) => sameAnswer(x, it.answer) || sameAnswer(x, it.prompt)))) continue;
    chosen.push(it);
  }
  const tiles = chosen.flatMap((it) => [
    { key: it.id + '|p', id: it.id, side: 'prompt', text: it.prompt },
    { key: it.id + '|a', id: it.id, side: 'answer', text: it.answer },
  ]);
  return shuffle(tiles, rand);
}

/** Two tiles are a pair: the same item, one of each side. */
export const isPair = (a, b) => !!a && !!b && a.id === b.id && a.side !== b.side;

// ======================================================================= Sprint

export const SPRINT_MS = 60_000;
export const SPRINT_MISS_MS = 3000; // time lost on a wrong answer

/** Points multiplier for a streak of right answers: ×1, then ×2 at 3, ×3 at 6, ×4 at 10. */
export function multiplier(streak) {
  return streak >= 10 ? 4 : streak >= 6 ? 3 : streak >= 3 ? 2 : 1;
}

/** Points for a right answer: 100 × multiplier, plus up to 50 for answering within 3 seconds. */
export function sprintPoints(streak, ms) {
  const quick = Math.max(0, Math.round(50 * (1 - Math.min(ms, 3000) / 3000)));
  return (100 + quick) * multiplier(streak);
}

// ======================================================================= Flashcards

/**
 * Sorting flashcards into "know" and "still learning": the next pass is the still-learning pile.
 * state: { order: ids, pos, know: Set, learning: Set }.
 */
export function createFlash(items, { shuffled = false, rand = Math.random, only = null } = {}) {
  const list = only ? items.filter((it) => only.includes(it.id)) : items;
  return { order: (shuffled ? shuffle(list, rand) : list).map((it) => it.id), pos: 0, know: new Set(), learning: new Set(), pass: 1 };
}

export function sortFlash(f, id, know) {
  (know ? f.know : f.learning).add(id);
  (know ? f.learning : f.know).delete(id);
  f.pos = Math.min(f.order.length, f.pos + 1);
}

/** Start another pass with just the still-learning cards. false when there are none. */
export function nextFlashPass(f, rand = Math.random, shuffled = false) {
  const left = f.order.filter((id) => f.learning.has(id));
  if (!left.length) return false;
  f.order = shuffled ? shuffle(left, rand) : left;
  f.pos = 0;
  f.learning = new Set();
  f.pass += 1;
  return true;
}

// ======================================================================= saved state

/**
 * What practice keeps between visits, per deck ('all' for every deck): Learn mastery, starred
 * items and best Match time and Sprint score. Kept in this browser only (not synced).
 */
export function emptyPractice() {
  return { learn: {}, starred: [], best: { match: null, sprint: null }, updated: 0 };
}

export function normalizePractice(p) {
  const e = emptyPractice();
  if (!p || typeof p !== 'object') return e;
  const learn = {};
  for (const [k, v] of Object.entries(p.learn || {})) if (+v > 0) learn[k] = Math.min(MASTERED, +v);
  return {
    learn,
    starred: Array.isArray(p.starred) ? p.starred.filter((x) => typeof x === 'string') : [],
    best: { match: Number.isFinite(p.best?.match) ? p.best.match : null, sprint: Number.isFinite(p.best?.sprint) ? p.best.sprint : null },
    updated: +p.updated || 0,
  };
}

/**
 * Practice records from two devices (sync's `practice`, docs/SYNC.md): per deck the record changed
 * last wins (on a tie `a` stays), and the best Match time and Sprint score are the best of both.
 * 'all' (practice on every deck at once) stays on its device.
 */
export function mergePractice(a = {}, b = {}) {
  const out = {};
  for (const id of new Set([...Object.keys(a || {}), ...Object.keys(b || {})])) {
    if (id === 'all') continue;
    const x = a?.[id] ? normalizePractice(a[id]) : null;
    const y = b?.[id] ? normalizePractice(b[id]) : null;
    if (!x || !y) { out[id] = x || y; continue; }
    const win = y.updated > x.updated ? y : x;
    const lo = (p, q) => (p == null ? q : q == null ? p : Math.min(p, q));
    const hi = (p, q) => (p == null ? q : q == null ? p : Math.max(p, q));
    out[id] = { ...win, best: { match: lo(x.best.match, y.best.match), sprint: hi(x.best.sprint, y.best.sprint) } };
  }
  return out;
}

/** A best score kept: lower is better for match (ms), higher for sprint. → { best, record, first } */
export function keepBest(prev, value, lowerIsBetter) {
  if (prev == null) return { best: value, record: false, first: true };
  if (lowerIsBetter ? value < prev : value > prev) return { best: value, record: true, first: false };
  return { best: prev, record: false, first: false };
}
