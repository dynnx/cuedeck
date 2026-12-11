// What to study now. A port of ios/Core/Sources/CueDeckCore/StudyQueue.swift (StudyQueue, DayLog,
// Limits) and the study-card expansion in Models.swift / CardPage.swift (Cloze), so the browser
// and the iPhone app agree on what is due. Pure: no browser APIs. Times are ms since 1970; the
// study day starts at 4 am local time, as in Anki.
import { State } from './fsrs.js';
import { shownName } from './deck-name.js';

const HOUR = 3_600_000;

// ======================================================================= cards

// Same pattern as Cloze.re in CardPage.swift.
const CLOZE_RE = /\{\{c(\d+)::([\s\S]*?)(?:::([\s\S]*?))?\}\}/g;

/** The cloze numbers in a text, unique and sorted ({{c1::…}} {{c3::…}} → [1, 3]). */
export function clozeNumbers(text) {
  const nums = new Set();
  for (const m of String(text ?? '').matchAll(CLOZE_RE)) { const n = parseInt(m[1], 10); if (Number.isFinite(n)) nums.add(n); }
  return [...nums].sort((a, b) => a - b);
}

/**
 * The text with gap `n` hidden (front) or shown (back); other gaps read as plain text.
 * Markup: <span class="cloze gap">…</span> / <span class="cloze">answer</span>, as on the iPhone.
 */
export function renderCloze(text, n, reveal) {
  return String(text ?? '').replace(CLOZE_RE, (m, num, body, hint) => {
    if (parseInt(num, 10) !== n) return body;
    return reveal ? `<span class="cloze">${body}</span>` : `<span class="cloze gap">${hint ? hint : '…'}</span>`;
  });
}

/** Card.ords: basic [0]; both ways [0, 1]; cloze one per deletion number (n − 1), [0] if none. */
export function cardOrds(card) {
  const type = card?.type;
  if (type === 'reversed') return [0, 1];
  if (type === 'cloze') {
    const nums = clozeNumbers(card.front);
    return nums.length ? nums.map((n) => n - 1) : [0];
  }
  return [0];
}

/** ReviewKey.make: "<cardId>|<ord>", the key in the gist's `reviews`. */
export const reviewKey = (cardId, ord) => `${cardId}|${ord}`;

/** The things to study in a deck: { id: "cardId|ord", card, ord, deckId }. */
export function studyCards(deck) {
  const out = [];
  for (const card of deck?.cards || []) {
    if (!card || !card.id) continue;
    for (const ord of cardOrds(card)) out.push({ id: reviewKey(card.id, ord), card, ord, deckId: deck.id });
  }
  return out;
}

/**
 * A library set (extension/lib/db.js) as a deck to study, the same cards sync.js's buildDeck sends
 * to the iPhone: selected cards with an id and some text. Card objects are kept as they are (so
 * visual, image and audio stay available for display).
 */
export function deckFromSet(set) {
  const src = set?.source || {};
  const cards = (set?.cards || []).filter((c) => c && c.id && c.selected !== false && (c.front || c.back));
  return {
    id: set.id,
    title: shownName({ name: set?.name, source: { title: src.title || set?.title } }),
    deckName: set.deckName || '',
    source: { title: src.title || '', url: src.url || '', videoId: src.videoId || '', channel: src.channel || src.site || '', kind: src.kind || '', site: src.site || '' },
    updated: set.updatedAt || set.createdAt || 0,
    cards,
  };
}

// ======================================================================= day

const pad = (n, w = 2) => String(n).padStart(w, '0');

/** DayLog.dayKey: the study day ("YYYY-MM-DD", local time) containing `now`; it starts at 4 am. */
export function dayKey(now) {
  const d = new Date(now - 4 * HOUR);
  return `${pad(d.getFullYear(), 4)}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** StudyQueue.dayBounds: start (4 am local) of the study day containing `now`, and of the next. */
export function dayBounds(now) {
  const midnight = new Date(now - 4 * HOUR);
  midnight.setHours(0, 0, 0, 0);
  const start = midnight.getTime() + 4 * HOUR;
  const next = new Date(midnight);
  next.setDate(next.getDate() + 1);
  return { start, end: next.getTime() + 4 * HOUR };
}

/** An empty day log: { day, newSeen: {deckId: n}, reviewed: {deckId: n} }. */
export function emptyDayLog() { return { day: '', newSeen: {}, reviewed: {} }; }

/** DayLog.current: the log for the day containing `now`, reset when the day has changed. */
export function currentDayLog(log, now) {
  const k = dayKey(now);
  if (log && log.day === k) return { day: k, newSeen: { ...(log.newSeen || {}) }, reviewed: { ...(log.reviewed || {}) } };
  return { day: k, newSeen: {}, reviewed: {} };
}

/** DayLog.record: count an answer against the day's limits. Returns a new log. */
export function recordAnswer(log, studyCard, before, now) {
  const out = currentDayLog(log, now);
  const state = before?.state ?? State.new;
  const id = studyCard.deckId;
  if (state === State.new) out.newSeen[id] = (out.newSeen[id] || 0) + 1;
  else if (state === State.review) out.reviewed[id] = (out.reviewed[id] || 0) + 1;
  return out;
}

// ======================================================================= queue

export const DEFAULT_LIMITS = Object.freeze({ newPerDay: 20, reviewsPerDay: 200 });
export const LEARN_AHEAD = 20 * 60_000;

/**
 * StudyQueue.plan: everything due in `decks` now, within each deck's limits. Like Anki, a card
 * whose sibling (same note, other side or gap) was answered today waits until tomorrow, unless it
 * is already being learned.
 * Returns { learning, reviews, new, later: [{ card, due }], counts: { new, learn, review } }.
 */
export function plan({ decks, reviews = {}, log = null, limits = DEFAULT_LIMITS, now }) {
  const { start, end } = dayBounds(now);
  const today = currentDayLog(log, now);
  const out = { learning: [], reviews: [], new: [], later: [] };
  for (const deck of decks || []) {
    const cards = studyCards(deck);
    const answeredToday = new Set();
    for (const c of cards) { const r = reviews[c.id]; if (r && r.last >= start) answeredToday.add(c.card.id); }
    // limits.perDeck: { deckId: { newPerDay } } overrides for one deck (a test date, exam.js).
    const lim = limits.perDeck?.[deck.id] ? { ...limits, ...limits.perDeck[deck.id] } : limits;
    let newLeft = Math.max(lim.newPerDay - (today.newSeen[deck.id] || 0), 0);
    let reviewLeft = Math.max(lim.reviewsPerDay - (today.reviewed[deck.id] || 0), 0);
    const reviewsDue = [];
    for (const c of cards) {
      const r = reviews[c.id];
      switch (r?.state ?? State.new) {
        case State.learning:
        case State.relearning:
          if (r.due <= now) out.learning.push(c);
          else if (r.due < end) out.later.push({ card: c, due: r.due });
          break;
        case State.review:
          if (r.due < end && !answeredToday.has(c.card.id)) reviewsDue.push([c, r.due]);
          break;
        default: // new
          if (newLeft > 0 && !answeredToday.has(c.card.id)) {
            // Only one card per note on its first day.
            if (!out.new.some((x) => x.card.id === c.card.id)) {
              out.new.push(c);
              newLeft -= 1;
            }
          }
      }
    }
    // Stable sort, like Swift's sorted(by:) on these inputs.
    for (const [c] of reviewsDue.sort((a, b) => a[1] - b[1])) {
      if (reviewLeft <= 0) break;
      out.reviews.push(c);
      reviewLeft -= 1;
    }
  }
  const dueOf = (c) => reviews[c.id]?.due ?? 0;
  out.learning.sort((a, b) => dueOf(a) - dueOf(b));
  out.later.sort((a, b) => a.due - b.due);
  out.counts = { new: out.new.length, learn: out.learning.length, review: out.reviews.length };
  return out;
}

/**
 * StudyQueue.next: learning cards that are due, then reviews and new cards mixed (one new card
 * after every few reviews), then learning cards due in the next 20 minutes. null when done.
 */
export function nextCard(p, answeredInSession, now, learnAhead = LEARN_AHEAD) {
  if (p.learning.length) return p.learning[0];
  if (p.reviews.length && p.new.length) {
    const every = Math.max(Math.floor(p.reviews.length / Math.max(p.new.length, 1)), 1);
    return (answeredInSession % (every + 1) === every) ? p.new[0] : p.reviews[0];
  }
  const c = p.reviews[0] || p.new[0];
  if (c) return c;
  const l = p.later[0];
  if (l && l.due - now <= learnAhead) return l.card;
  return null;
}

/** Which queue a study card is in right now: 'learn' | 'review' | 'new' | null. */
export function queueOf(p, studyCard) {
  const id = studyCard?.id;
  if (!id) return null;
  if (p.learning.some((c) => c.id === id) || p.later.some((l) => l.card.id === id)) return 'learn';
  if (p.reviews.some((c) => c.id === id)) return 'review';
  if (p.new.some((c) => c.id === id)) return 'new';
  return null;
}

// ======================================================================= progress

/** Anki's split: a review card is "mature" once its interval reaches 21 days. */
export const MATURE_DAYS = 21;

/** 'new' | 'learning' | 'young' | 'mature' for one study card's review. */
export function cardStage(r) {
  if (!r || r.state === State.new) return 'new';
  if (r.state === State.learning || r.state === State.relearning) return 'learning';
  const ivl = r.last > 0 ? (r.due - r.last) / 86_400_000 : 0;
  return ivl >= MATURE_DAYS ? 'mature' : 'young';
}

/** Counts of each stage in some decks: { new, learning, young, mature, total }. */
export function progress(decks, reviews = {}) {
  const out = { new: 0, learning: 0, young: 0, mature: 0, total: 0 };
  for (const d of decks || []) for (const c of studyCards(d)) { out[cardStage(reviews[c.id])] += 1; out.total += 1; }
  return out;
}

/** The soonest due time (ms) after `now` among cards already started, or null. */
export function nextDue(decks, reviews = {}, now) {
  let best = null;
  for (const d of decks || []) {
    for (const c of studyCards(d)) {
      const r = reviews[c.id];
      if (!r || r.state === State.new || !(r.due > now)) continue;
      if (best === null || r.due < best) best = r.due;
    }
  }
  return best;
}
