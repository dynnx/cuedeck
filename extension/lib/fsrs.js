// FSRS (Free Spaced Repetition Scheduler, the one Anki uses since 23.10) with Anki-style
// learning steps. A line-by-line port of ios/Core/Sources/CueDeckCore/Scheduler.swift, so the
// browser and the iPhone app schedule a card identically and can share one `reviews` map in the
// sync gist (docs/SYNC.md). Times are milliseconds since 1970, as in the sync file.
//
// Pure: no browser APIs. Keep it in step with the Swift file; tests/fsrs.test.js holds golden
// numbers produced by the Swift code.

export const State = Object.freeze({ new: 0, learning: 1, review: 2, relearning: 3 });
export const Rating = Object.freeze({ again: 1, hard: 2, good: 3, easy: 4 });
export const RATINGS = [Rating.again, Rating.hard, Rating.good, Rating.easy];
export const RATING_TITLES = { 1: 'Again', 2: 'Hard', 3: 'Good', 4: 'Easy' };

/** FSRS-5 default weights. */
export const WEIGHTS = Object.freeze([0.40255, 1.18385, 3.173, 15.69105, 7.1949, 0.5345, 1.4604, 0.0046, 1.54575, 0.1192,
  1.01925, 1.9395, 0.11, 0.29605, 2.2698, 0.2315, 2.9898, 0.51655, 0.6621]);

const DECAY = -0.5;
const FACTOR = 19 / 81;
export const DAY = 86_400_000;

const num = (v) => (typeof v === 'number' && Number.isFinite(v) ? v
  : typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : null);
const round6 = (x) => Math.round(x * 1e6) / 1e6;
// Swift's .rounded() (half away from zero); same as Math.round for the positive values used here.
const rnd = (x) => (x < 0 ? -Math.round(-x) : Math.round(x));

/** A fresh review entry (a card never answered). */
export function newReview() {
  return { state: State.new, step: 0, due: 0, s: 0, d: 0, reps: 0, lapses: 0, last: 0, updated: 0 };
}

/** Review.init?(json:): lenient read of one gist entry; null when `state` is missing or unknown. */
export function readReview(o) {
  if (!o || typeof o !== 'object') return null;
  const st = num(o.state);
  if (st === null || ![0, 1, 2, 3].includes(Math.trunc(st))) return null;
  return {
    state: Math.trunc(st),
    step: Math.trunc(num(o.step) ?? 0),
    due: num(o.due) ?? 0,
    s: num(o.s) ?? 0,
    d: num(o.d) ?? 0,
    reps: Math.trunc(num(o.reps) ?? 0),
    lapses: Math.trunc(num(o.lapses) ?? 0),
    last: num(o.last) ?? 0,
    updated: num(o.updated) ?? 0,
  };
}

/** Review.json: the shape written to the gist (s and d rounded to 6 places, as in Swift). */
export function reviewJSON(r) {
  return { state: r.state, step: r.step, due: r.due, s: round6(r.s), d: round6(r.d),
    reps: r.reps, lapses: r.lapses, last: r.last, updated: r.updated };
}

export class Scheduler {
  constructor({ retention = 0.9 } = {}) {
    this.w = [...WEIGHTS];
    this.retention = retention;
    this.learningSteps = [60, 600]; // seconds
    this.relearningSteps = [600];
    this.maxInterval = 36500; // days
  }

  // ---- FSRS formulas

  initS(g) { return Math.max(this.w[g - 1], 0.1); }
  initD(g) { return this.clampD(this.w[4] - Math.exp(this.w[5] * (g - 1)) + 1); }
  clampD(d) { return Math.min(Math.max(d, 1), 10); }

  nextD(d, g) {
    const delta = -this.w[6] * (g - 3);
    const damped = d + delta * (10 - d) / 9;
    return this.clampD(this.w[7] * this.initD(Rating.easy) + (1 - this.w[7]) * damped);
  }

  retrievability(elapsedDays, s) {
    return Math.pow(1 + FACTOR * Math.max(elapsedDays, 0) / Math.max(s, 0.01), DECAY);
  }

  recallS(d, s, r, g) {
    const w = this.w;
    const hard = g === Rating.hard ? w[15] : 1;
    const easy = g === Rating.easy ? w[16] : 1;
    return s * (Math.exp(w[8]) * (11 - d) * Math.pow(s, -w[9]) * (Math.exp(w[10] * (1 - r)) - 1) * hard * easy + 1);
  }

  forgetS(d, s, r) {
    const w = this.w;
    const f = w[11] * Math.pow(d, -w[12]) * (Math.pow(s + 1, w[13]) - 1) * Math.exp(w[14] * (1 - r));
    return Math.min(f, s);
  }

  /** Same-day review (learning steps): FSRS-5's short-term stability. */
  shortTermS(s, g) {
    return Math.max(s * Math.exp(this.w[17] * (g - 3 + this.w[18])), 0.1);
  }

  /** Days until recall probability falls to the desired retention. */
  interval(s) {
    const i = s / FACTOR * (Math.pow(this.retention, 1 / DECAY) - 1);
    return Math.min(Math.max(rnd(i), 1), this.maxInterval);
  }

  // ---- Answering

  /** The review after answering `rating` (1–4) at `now` (ms). `current` may be null for a new card. */
  answer(current, rating, now) {
    const old = current ? { ...newReview(), ...current } : newReview();
    const r = { ...old };
    r.reps += 1;
    r.last = now;
    // Sync keeps the entry with the newer `updated`. After the clock was set back, `now` can be
    // older than the last answer, and this answer would lose to it on every device; it is the
    // newest change, so it gets a newer stamp. With a normal clock this is `now`, as in Swift.
    r.updated = Math.max(now, (+old.updated || 0) + 1);

    switch (old.state) {
      case State.new:
        r.s = this.initS(rating);
        r.d = this.initD(rating);
        this.#learn(r, this.learningSteps, null, rating, now, true);
        break;
      case State.learning:
      case State.relearning:
        r.s = this.shortTermS(old.s > 0 ? old.s : this.initS(rating), rating);
        r.d = this.nextD(old.d > 0 ? old.d : this.initD(rating), rating);
        this.#learn(r, old.state === State.learning ? this.learningSteps : this.relearningSteps, old.step, rating, now, false);
        break;
      case State.review: {
        const elapsed = old.last > 0 ? (now - old.last) / DAY : 0;
        const s = old.s > 0 ? old.s : 1;
        const d = old.d > 0 ? old.d : 5;
        const ret = this.retrievability(elapsed, s);
        r.d = this.nextD(d, rating);
        if (rating === Rating.again) {
          r.lapses += 1;
          r.s = this.forgetS(d, s, ret);
          if (this.relearningSteps.length) {
            r.state = State.relearning;
            r.step = 0;
            r.due = now + this.relearningSteps[0] * 1000;
          } else {
            r.state = State.review;
            r.due = now + this.interval(r.s) * DAY;
          }
        } else {
          // Hard < Good < Easy, always.
          const hs = this.recallS(d, s, ret, Rating.hard);
          const gs = this.recallS(d, s, ret, Rating.good);
          const es = this.recallS(d, s, ret, Rating.easy);
          let hi = this.interval(hs), gi = this.interval(gs), ei = this.interval(es);
          hi = Math.min(hi, gi);
          gi = Math.max(gi, hi + 1);
          ei = Math.max(ei, gi + 1);
          const pick = { [Rating.hard]: [hs, hi], [Rating.good]: [gs, gi], [Rating.easy]: [es, ei] };
          const [ns, ni] = pick[rating];
          r.s = ns;
          r.state = State.review;
          r.step = 0;
          r.due = now + Math.min(ni, this.maxInterval) * DAY;
        }
        break;
      }
      default:
        break;
    }
    return r;
  }

  #learn(r, steps, step, g, now, newCard) {
    const relearning = r.state === State.relearning;
    if (newCard) r.state = State.learning;
    const graduate = (bonus = 0) => {
      r.state = State.review;
      r.step = 0;
      r.due = now + (this.interval(r.s) + bonus) * DAY;
    };
    if (!steps.length) { graduate(); return; }
    const k = Math.min(step ?? 0, steps.length - 1);
    switch (g) {
      case Rating.again:
        r.step = 0;
        r.due = now + steps[0] * 1000;
        break;
      case Rating.hard: {
        r.step = k;
        const delay = (k === 0 && steps.length > 1) ? (steps[0] + steps[1]) / 2 : (k === 0 ? steps[0] * 1.5 : steps[k]);
        r.due = now + delay * 1000;
        break;
      }
      case Rating.good: {
        const next = (step === null ? 0 : k) + 1;
        if (step === null && steps.length > 1) {
          r.step = 1;
          r.due = now + steps[1] * 1000;
        } else if (next < steps.length) {
          r.step = next;
          r.due = now + steps[next] * 1000;
        } else {
          graduate();
        }
        break;
      }
      case Rating.easy:
        graduate(relearning ? 0 : 1);
        break;
      default:
        break;
    }
  }

  /** What each answer would do, for the button labels: { 1: ms, 2: ms, 3: ms, 4: ms } from now. */
  preview(current, now) {
    const out = {};
    for (const g of RATINGS) out[g] = this.answer(current, g, now).due - now;
    return out;
  }
}

/** "<1m", "10m", "3h", "4d", "2mo", "1.5y" (Scheduler.label(ms:)). */
export function label(ms) {
  const s = ms / 1000;
  if (s < 60) return '<1m';
  if (s < 3600) return `${rnd(s / 60)}m`;
  if (s < 86_400) return `${rnd(s / 3600)}h`;
  const d = s / 86_400;
  if (d < 30) return `${rnd(d)}d`;
  if (d < 365) {
    const m = d / 30;
    return m < 10 ? `${m.toFixed(1)}mo`.replace('.0mo', 'mo') : `${rnd(m)}mo`;
  }
  const y = d / 365;
  return `${y.toFixed(1)}y`.replace('.0y', 'y');
}
