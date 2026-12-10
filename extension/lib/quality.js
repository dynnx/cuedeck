// Card checks from the same rules the AI is given (SuperMemo's 20 rules, Matuschak's prompt
// advice): cards that break them are harder to learn. Each issue names a fix: a rewrite key
// from prompts.REWRITES, or null when only a person can fix it.
import { stripHtml } from './util.js';
// Namespace import: checkMathClaim is optional (visuals.js may not provide it).
import * as visuals from './visuals.js';

const YES_NO = /^(is|are|was|were|do|does|did|can|could|should|would|will|has|have|had|may|might|must)\b/i;
const VIDEO_REF = /\b(?:in (?:the|this) (?:video|lecture|clip|talk|course)|the (?:speaker|presenter|narrator|lecturer|instructor|host|video says)|(?:he|she|they) (?:says|said|mentions|mentioned|explains|explained))\b/i;
const CLOZE_RE = /\{\{c\d+::([\s\S]*?)(?:::[\s\S]*?)?\}\}/g;

// Openers that make a prompt a question or a task even without "?".
const ASKS = /^(?:what|why|how|which|when|where|who|whom|whose|name|define|give|state|find|compute|calculate|evaluate|explain|describe|list|identify|solve|simplify|differentiate|integrate|determine|show|prove|sketch|write|convert|translate|compare|contrast|is|are|was|were|do|does|did|can|could|should|would|will|has|have|had|may|might|must|in what|to what|true or false)\b/i;

// A basic/reversed front that states a fact instead of asking for one, e.g.
// "Calculus 1 is about approach, change, and accumulation." with loose elaboration on the back.
export function isStatement(c) {
  if (!c || (c.type !== 'basic' && c.type !== 'reversed')) return false;
  const f = stripHtml(c.front || '').replace(/\\\(|\\\)/g, ' ').replace(/\s+/g, ' ').trim();
  if (!f || /[?？¿]/.test(f)) return false;
  if (ASKS.test(f)) return false;
  // Fill-in prompts: blanks, a trailing colon / "is" / "=" / "means".
  if (/_{2,}|\.\.\.\s*$|…\s*$|[:=]\s*$|\b(?:is|are|was|were|means|equals|called)\s*$/i.test(f)) return false;
  if (f.split(/\s+/).filter(Boolean).length <= 5) return false;
  // A sentence (it has a verb) or a front whose back is loose elaboration rather than an answer.
  // A noun-phrase cue with a short back ("A discontinuity you can fill with one point" →
  // "Removable") is a fine reversed card.
  const backWords = words(c.back || '');
  if (c.type === 'reversed') return backWords > 3 && DECLARATIVE.test(f);
  return DECLARATIVE.test(f) || backWords > 6;
}
const DECLARATIVE = /\b(?:is|are|was|were|isn't|aren't|has|have|had|can|cannot|can't|will|won't|must|should|does|do|doesn't|don't|means|equals|gives|makes|becomes|approaches|tells|lets|shows|depends|happens|works|uses|needs|goes|comes|leads|causes|says)\b/i;

const words = (s) => stripHtml(s).split(/\s+/).filter(Boolean).length;

export function cardIssues(c) {
  if (!c || c.qualityOk) return [];
  const out = [];
  const front = c.front || '', back = c.back || '';
  const cloze = c.type === 'cloze';
  const structured = /<(table|ol|ul)\b/i.test(back);
  if (!cloze && !structured && words(back) > 28) {
    out.push({ code: 'long', text: 'Long answer: hard to recall in one go.', fix: 'split', fixLabel: 'Split it' });
  }
  const items = (back.match(/<li\b/gi) || []).length;
  if (!cloze && items > 6) {
    out.push({ code: 'list', text: `Asks for a list of ${items} things. Lists are easy to half-remember.`, fix: 'split', fixLabel: 'Split it' });
  }
  if (!cloze && YES_NO.test(stripHtml(front)) && /^\s*(yes|no)\b/i.test(stripHtml(back))) {
    out.push({ code: 'yesno', text: 'Yes/no question: a coin flip gets it right half the time.', fix: 'fix', fixLabel: 'Reword it' });
  }
  if (isStatement(c)) {
    out.push({ code: 'statement', text: 'The front states a fact instead of asking for one.', fix: 'fix', fixLabel: 'Make it a question' });
  }
  if (VIDEO_REF.test(stripHtml(front + ' ' + back))) {
    out.push({ code: 'video', text: 'Refers to the video, so it may not make sense in a month.', fix: 'fix', fixLabel: 'Reword it' });
  }
  if (cloze) {
    const hidden = [...front.matchAll(CLOZE_RE)].map((m) => m[1]).join(' ');
    const all = words(front.replace(CLOZE_RE, '$1'));
    if (all >= 4 && words(hidden) / all > 0.6) {
      out.push({ code: 'cloze', text: 'Most of the sentence is hidden, so there is little to recall it from.', fix: 'fix', fixLabel: 'Reword it' });
    }
    const n = new Set([...front.matchAll(/\{\{c(\d+)::/g)].map((m) => m[1])).size;
    if (n > 4) out.push({ code: 'clozes', text: `${n} gaps in one note make ${n} similar cards.`, fix: 'split', fixLabel: 'Split it' });
  } else if (stripHtml(front).length && words(front) <= 2 && c.type === 'basic' && !/\?$/.test(stripHtml(front))) {
    out.push({ code: 'vague', text: 'Very short prompt: the answer may not be clear from it.', fix: 'fix', fixLabel: 'Reword it' });
  }
  const calc = mathProblem(c);
  const sums = calc ? '' : arithmeticProblem(c);
  if (calc || sums) out.push({ code: 'math', text: `This answer may be wrong: ${calc || sums}`, fix: sums ? 'steps' : 'fix', fixLabel: 'Fix it' });
  else if (missingWorking(c)) {
    out.push({ code: 'steps', text: 'The answer is calculated, but the note doesn\'t show how.', fix: 'steps', fixLabel: 'Show the working' });
  }
  return out;
}

// ---- arithmetic in the working ----
// Cards with a calculated answer carry their working in "extra" ("a = (19000 − 8000)/25 = 440 m/s²").
// Pure-number steps are evaluated with visuals.compileExpr (no eval), so a step that doesn't add
// up, or working that ends somewhere other than the answer on the back, is caught.

const UNITS = new Set(('m s ms kg g mg km cm mm nm um µm h hr hrs min mins sec secs l ml mol n kn j kj w kw kwh pa kpa hz v a ohm ohms ω c °c °f ° k % '
  + 'mph kph ft lb lbs cal kcal ev mi yd in oz gal rad deg years year yr yrs days day weeks months seconds second minutes minute hours hour '
  + 'meters meter metres metre grams gram kilograms newtons newton joules joule watts watt liters liter litres litre moles volts amps dollars cents units $ € £').split(' '));
const NUM_LIT = /^-?(?:\d+\.?\d*|\.\d+)$/;
// "3*10^8", "1.99*10^(30)": scientific notation, rounded to its mantissa's last digit.
const SCI = /^-?(\d+\.?\d*|\.\d+)\*10\^\(?([-+]?\d+)\)?$/;

const decimals = (s) => { const m = /\.(\d+)/.exec(s); return m ? m[1].length : 0; };

/** How far a written number may be from the exact value and still be that value rounded. */
function roundingOf(num) {
  const s = num.replace(/\s+/g, '');
  if (NUM_LIT.test(s)) return 0.5 * 10 ** -decimals(s);
  const sci = SCI.exec(s);
  if (sci) return 0.5 * 10 ** (+sci[2] - decimals(sci[1]));
  return 0; // an expression: exact
}

/**
 * The value of one side of an "=", or null: plain arithmetic, or (when `unitOk`) arithmetic and
 * a unit after it ("3 × 10^8 m/s", "25%", "$1,250"). A unit with more numbers in it ("2 h 30
 * min") is not read.
 */
function sideValue(raw, unitOk) {
  let s = String(raw).replace(/\((,)\)/g, ',').replace(/(\d),(?=\d{3}\b)/g, '$1').trim();
  let unit = '';
  s = s.replace(/^([$€£])\s*/, (m, c) => { unit = c; return ''; });
  const at = s.search(/[a-z°%$€£µω_]/i);
  const num = (at < 0 ? s : s.slice(0, at)).trim();
  const rest = at < 0 ? '' : s.slice(at).trim();
  if (!num || !/\d/.test(num)) return null;
  if (unit || rest) {
    if (!unitOk) return null;
    // Powers belong to the unit ("m/s^2", "cm^(3)"); any other number means it isn't one.
    const bare = rest.replace(/\^\(?[-+]?\d+\)?/g, '');
    if (/\d/.test(bare)) return null;
    const tokens = bare.toLowerCase().split(/[\s/*^()·.-]+/).filter(Boolean);
    if (!tokens.every((t) => UNITS.has(t))) return null;
    unit = `${unit} ${tokens.join(' ')}`.trim();
    if (!unit) return null;
  }
  try {
    const v = visuals.compileExpr(num)(0);
    return Number.isFinite(v) ? { v, tol: roundingOf(num), src: num, unit, pct: unit === '%' } : null;
  } catch { return null; }
}

function near(a, b, approx) {
  const tol = Math.max(1e-9 * Math.max(Math.abs(a.v), Math.abs(b.v), 1), Math.max(a.tol, b.tol) + 1e-12, approx ? 0.01 * Math.abs(b.v) : 0);
  return Math.abs(a.v - b.v) <= tol;
}

// "0.25 = 25%": a percent also matches its value as a fraction.
function close(a, b, approx) {
  if (near(a, b, approx)) return true;
  if (a.pct === b.pct) return false;
  const frac = (x) => (x.pct ? { ...x, v: x.v / 100, tol: x.tol / 100 } : x);
  return near(frac(a), frac(b), approx);
}

const fmt = (n) => String(+n.toPrecision(8));
/** "((19000-8000)/(25))" → "(19000-8000)/25" for messages. */
function tidy(src) {
  let s = src.replace(/\s+/g, '');
  for (let k = 0; k < 4; k++) s = s.replace(/\((-?[\d.]+)\)/g, '$1');
  while (s[0] === '(' && s.endsWith(')')) {
    let d = 0, wraps = true;
    for (let i = 0; i < s.length - 1; i++) { d += s[i] === '(' ? 1 : s[i] === ')' ? -1 : 0; if (d === 0) { wraps = false; break; } }
    if (!wraps) break;
    s = s.slice(1, -1);
  }
  return s;
}

/** Steps of the working: [{ sides: [{v,tol,src}|null], approx }] per line of "extra". */
function workingLines(extra) {
  if (typeof visuals.mathText !== 'function' || typeof visuals.compileExpr !== 'function') return [];
  return visuals.mathText(extra || '').split('¦').map((line) => {
    const parts = line.split(/=|≈|≅/);
    if (parts.length < 2) return null;
    const lead = parts[0].trim();
    // A unit is read only on the last side, and only when the line computes a named quantity
    // ("a = … = 440 m/s²"), so "2x = 6" never reads x as a unit.
    const named = !/\d/.test(lead);
    return { approx: /≈|≅/.test(line), sides: parts.map((p, i) => sideValue(p, named && i === parts.length - 1)) };
  }).filter(Boolean);
}

/** The answer on the back as one number (with an optional unit), else null. */
function backValue(c) {
  if (c.type === 'cloze' || typeof visuals.mathText !== 'function') return null;
  const s = visuals.mathText(c.back || '').replace(/¦/g, ' ').replace(/^(?:about|approximately|approx\.?|≈|=)\s*/, '').replace(/[.;]\s*$/, '').trim();
  if (!s || s.length > 40) return null;
  return sideValue(s, true);
}

// The detail when a step of the written-out arithmetic is wrong, or the working's result is not
// the card's answer, else ''.
export function arithmeticProblem(c) {
  if (!c) return '';
  let last = null, approx = false;
  for (const { sides, approx: ap } of workingLines(c.extra)) {
    let prev = null;
    for (const s of sides) {
      if (!s) { prev = null; continue; }
      if (prev && !close(prev, s, ap)) return `in the working, ${tidy(prev.src)} comes to ${fmt(prev.v)}, not ${tidy(s.src)}.`;
      prev = s;
      last = s;
      approx = ap;
    }
  }
  const back = backValue(c);
  if (last && back && !close(last, back, approx)) return `the working in the note ends at ${fmt(last.v)}, but the answer says ${fmt(back.v)}.`;
  return '';
}

/** The card's answer as a number (a unit after it is allowed), or null when it isn't one. */
export function numericAnswer(c) {
  return c ? backValue(c)?.v ?? null : null;
}

const isYear = (v) => Number.isInteger(v) && v >= 1000 && v <= 2100;

/** A calculated answer (numbers in the question, a number on the back) with no working in "extra". */
export function missingWorking(c) {
  if (!c || c.type === 'cloze' || /=/.test(stripHtml(c.extra || ''))) return false;
  const nums = (stripHtml(c.front || '').match(/\d[\d,]*(?:\.\d+)?/g) || []).map((n) => +n.replace(/,/g, ''));
  if (nums.length < 2) return false;
  const back = backValue(c);
  if (!back) return false;
  // A year asked about between years ("Which year between 1939 and 1945 saw D-Day?") is a date, not a sum.
  return !(!back.unit && isYear(back.v) && nums.every(isYear));
}

// The detail when a limit or derivative the card states fails a numeric check, else ''.
export function mathProblem(c) {
  if (typeof visuals.checkMathClaim !== 'function') return '';
  try {
    const r = visuals.checkMathClaim(c);
    return r && r.ok === false ? String(r.detail || 'the stated result does not check out numerically.') : '';
  } catch { return ''; }
}
