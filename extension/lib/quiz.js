// Cards → multiple-choice quiz questions for classroom games (Kahoot, Blooket, Gimkit) and
// plain term/definition pairs (Quizlet). Everything here is plain text: HTML is stripped and
// LaTeX becomes readable Unicode math ("\frac{x^2-1}{x-1}" → "(x²−1)/(x−1)").
//
// Wrong answers ("distractors") come from two places:
//  - local: other cards' answers in the same deck that look alike (numbers with numbers,
//    formulas with formulas, years with years, terms with terms), plus near-miss numbers and
//    formula slips. No network.
//  - ai: the configured AI service (prompts.distractorPrompt), in batches. Cached on the card
//    as card.quiz = { wrong, q, a } so a second export is instant and gives the same options.
//    Any failure falls back to local.
import { stripHtml, hash } from './util.js';
import { tidyMath } from './math.js';
import { makeProvider, providerLimits } from './providers.js';
import { distractorPrompt, DISTRACTOR_SCHEMA, DISTRACTOR_SYSTEM } from './prompts.js';

// Kahoot's template: questions 120 characters, answers 75.
export const KAHOOT_LIMITS = { question: 120, answer: 75 };

// ---------------------------------------------------------------- LaTeX → plain text
const SUP = { 0: '⁰', 1: '¹', 2: '²', 3: '³', 4: '⁴', 5: '⁵', 6: '⁶', 7: '⁷', 8: '⁸', 9: '⁹', '+': '⁺', '-': '⁻', '−': '⁻', '=': '⁼', '(': '⁽', ')': '⁾', n: 'ⁿ', i: 'ⁱ', x: 'ˣ', y: 'ʸ', a: 'ᵃ', b: 'ᵇ', c: 'ᶜ', d: 'ᵈ', e: 'ᵉ', k: 'ᵏ', m: 'ᵐ', t: 'ᵗ', T: 'ᵀ' };
const SUB = { 0: '₀', 1: '₁', 2: '₂', 3: '₃', 4: '₄', 5: '₅', 6: '₆', 7: '₇', 8: '₈', 9: '₉', '+': '₊', '-': '₋', '−': '₋', '=': '₌', '(': '₍', ')': '₎', a: 'ₐ', e: 'ₑ', o: 'ₒ', x: 'ₓ', i: 'ᵢ', j: 'ⱼ', n: 'ₙ', k: 'ₖ', m: 'ₘ', t: 'ₜ', r: 'ᵣ', s: 'ₛ', p: 'ₚ' };
const GREEK = {
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', varepsilon: 'ε', zeta: 'ζ', eta: 'η', theta: 'θ', vartheta: 'ϑ', iota: 'ι', kappa: 'κ', lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ', pi: 'π', rho: 'ρ', sigma: 'σ', tau: 'τ', upsilon: 'υ', phi: 'φ', varphi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω',
  Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π', Sigma: 'Σ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω',
};
const SYM = {
  to: '→', rightarrow: '→', longrightarrow: '→', Rightarrow: '⇒', implies: '⇒', leftarrow: '←', Leftarrow: '⇐', iff: '⇔', Leftrightarrow: '⇔', mapsto: '↦',
  infty: '∞', pm: '±', mp: '∓', cdot: '·', times: '×', div: '÷', le: '≤', leq: '≤', ge: '≥', geq: '≥', ne: '≠', neq: '≠', approx: '≈', equiv: '≡', sim: '∼', propto: '∝',
  in: '∈', notin: '∉', subset: '⊂', subseteq: '⊆', supset: '⊃', cup: '∪', cap: '∩', emptyset: '∅', varnothing: '∅', forall: '∀', exists: '∃', partial: '∂', nabla: '∇',
  ldots: '…', cdots: '⋯', dots: '…', circ: '∘', degree: '°', angle: '∠', perp: '⊥', parallel: '∥', prime: '′', ast: '*', neg: '¬', land: '∧', lor: '∨', wedge: '∧', vee: '∨',
  mid: '|', vert: '|', lvert: '|', rvert: '|', Vert: '‖', lVert: '‖', rVert: '‖', langle: '⟨', rangle: '⟩', lfloor: '⌊', rfloor: '⌋', lceil: '⌈', rceil: '⌉', lbrace: '{', rbrace: '}',
  hbar: 'ℏ', ell: 'ℓ', aleph: 'ℵ', triangle: '△', percent: '%',
  '{': '{', '}': '}', '%': '%', $: '$', '&': '&', '#': '#', _: '_', '|': '‖',
  ',': ' ', ';': ' ', ':': ' ', '!': '', ' ': ' ', quad: ' ', qquad: ' ', '\\': ' ',
  left: '', right: '', big: '', Big: '', bigg: '', Bigg: '', bigl: '', bigr: '', Bigl: '', Bigr: '', displaystyle: '', textstyle: '', limits: '', nolimits: '',
};
const FUNCS = new Set(['sin', 'cos', 'tan', 'sec', 'csc', 'cot', 'arcsin', 'arccos', 'arctan', 'sinh', 'cosh', 'tanh', 'ln', 'log', 'lg', 'exp', 'lim', 'max', 'min', 'sup', 'inf', 'det', 'gcd', 'deg', 'arg', 'dim', 'ker', 'Pr', 'mod', 'liminf', 'limsup']);
const BIG = { sum: 'Σ', int: '∫', iint: '∬', iiint: '∭', oint: '∮', prod: 'Π', bigcup: '⋃', bigcap: '⋂' };
const FRAC = new Set(['frac', 'dfrac', 'tfrac', 'cfrac']);
const TEXT = new Set(['text', 'textrm', 'textbf', 'textit', 'textsf', 'texttt', 'mathrm', 'mathbf', 'mathit', 'mathsf', 'mathtt', 'mathbb', 'mathcal', 'mathfrak', 'operatorname', 'mbox', 'emph', 'boldsymbol', 'bm']);
const ACCENT = { bar: '̄', overline: '̅', hat: '̂', widehat: '̂', tilde: '̃', widetilde: '̃', vec: '⃗', dot: '̇', ddot: '̈' };

function matchBrace(s, i) {
  let depth = 0;
  for (let j = i; j < s.length; j++) {
    if (s[j] === '\\') { j++; continue; }
    if (s[j] === '{') depth++;
    else if (s[j] === '}' && --depth === 0) return j;
  }
  return s.length;
}

// No operator or space outside parentheses: safe to write without wrapping ("x²", "sin(7x)").
function isAtom(s) {
  let t = s;
  for (let prev = null; prev !== t;) { prev = t; t = t.replace(/\([^()]*\)/g, ''); }
  return !!s && !/[\s+\-−=±∓·×÷/<>≤≥,]/.test(t);
}
const wrap = (s) => (isAtom(s) ? s : `(${s})`);

function script(a, map, mark) {
  if (a === '∘') return mark === '^' ? '°' : '_∘';
  if (a === '′' || a === "'") return '′';
  const chars = [...a];
  if (chars.length && chars.every((ch) => map[ch])) return chars.map((ch) => map[ch]).join('');
  return chars.length === 1 ? mark + a : `${mark}(${a})`;
}
const sup = (a) => script(a, SUP, '^');
const sub = (a) => script(a, SUB, '_');

function conv(s) {
  let out = '';
  let i = 0;
  const n = s.length;
  const skipWs = () => { while (i < n && /\s/.test(s[i])) i++; };
  const readRaw = () => {
    skipWs();
    if (i >= n) return '';
    if (s[i] === '{') { const j = matchBrace(s, i); const r = s.slice(i + 1, j); i = j + 1; return r; }
    if (s[i] === '\\') { const m = /^\\([A-Za-z]+|.)/.exec(s.slice(i)); i += m[0].length; return m[0]; }
    return s[i++];
  };
  const readOpt = () => {
    skipWs();
    if (s[i] !== '[') return null;
    const j = s.indexOf(']', i);
    if (j < 0) return null;
    const r = s.slice(i + 1, j);
    i = j + 1;
    return r;
  };
  const scripts = () => {
    let lo = null, hi = null;
    for (;;) {
      const save = i;
      skipWs();
      if (s[i] === '_' && lo == null) { i++; lo = conv(readRaw()); } else if (s[i] === '^' && hi == null) { i++; hi = conv(readRaw()); } else { i = save; break; }
    }
    return { lo, hi };
  };
  // A letter or digit comes next (so "1/2x" must be written "(1/2)x").
  const alnumNext = () => {
    let j = i;
    while (j < n && s[j] === ' ') j++;
    if (/[A-Za-z0-9]/.test(s[j] || '')) return true;
    const m = /^\\([A-Za-z]+)/.exec(s.slice(j));
    return !!m && (GREEK[m[1]] != null || FUNCS.has(m[1]) || m[1] === 'sqrt' || FRAC.has(m[1]));
  };
  while (i < n) {
    const c = s[i];
    if (c === '\\') {
      const m = /^\\([A-Za-z]+|.)/.exec(s.slice(i));
      if (!m) { i++; continue; }
      i += m[0].length;
      const name = m[1];
      if (FRAC.has(name)) {
        const a = conv(readRaw()), b = conv(readRaw());
        const top = a.trim(), bot = b.trim();
        // d/dx, d²/dx² and ∂/∂x read as operators: "d/dx xⁿ".
        if (/^[d∂][²³]?$/.test(top) && /^[d∂]\S+$/.test(bot)) { out += `${top}/${bot} `; continue; }
        // The bottom needs brackets unless it is one number, one variable or one call: 1/(2√x).
        const simple = /^(\d+(\.\d+)?|\p{L}[⁰¹²³⁴⁵⁶⁷⁸⁹ⁿ⁻⁺]*|[a-z]+\([^()]*\)|d\p{L})$/u.test(bot);
        const f = `${wrap(top)}/${simple ? bot : `(${bot})`}`;
        out += /[\p{L}\p{N})]$/u.test(out) || alnumNext() ? `(${f})` : f;
      } else if (name === 'binom') {
        const a = conv(readRaw()), b = conv(readRaw());
        out += `C(${a.trim()}, ${b.trim()})`;
      } else if (name === 'sqrt') {
        const k = readOpt();
        const a = conv(readRaw()).trim();
        const root = k == null ? '√' : k.trim() === '3' ? '∛' : k.trim() === '4' ? '∜' : sup(conv(k).trim()) + '√';
        out += root + ([...a].length === 1 || /^\d+(\.\d+)?$/.test(a) ? a : `(${a})`);
      } else if (TEXT.has(name)) {
        const raw = readRaw();
        out += name === 'operatorname' ? conv(raw) : raw.replace(/\\([{}$%&#_ ])/g, '$1').replace(/[{}]/g, '');
      } else if (ACCENT[name]) {
        const a = conv(readRaw()).trim();
        out += [...a].map((ch) => ch + ACCENT[name]).join('');
      } else if (name === 'left' || name === 'right') {
        skipWs();
        if (s[i] === '.') i++;
      } else if (name === 'begin' || name === 'end') {
        readRaw();
      } else if (FUNCS.has(name)) {
        const { lo, hi } = scripts();
        if (name === 'lim' || name === 'liminf' || name === 'limsup') out += `${name}${lo ? ' ' + lo.trim() : ''}${hi ? sup(hi.trim()) : ''} `;
        else out += name + (lo ? sub(lo.trim()) : '') + (hi ? sup(hi.trim()) : '');
        skipWs();
        if (s[i] !== '(' && !/\s$/.test(out)) out += ' ';
      } else if (BIG[name]) {
        const { lo, hi } = scripts();
        const l = lo?.trim(), u = hi?.trim();
        const fits = (x, map) => x == null || [...x].every((ch) => map[ch]);
        if (l != null && u != null && !(fits(l, SUB) && fits(u, SUP))) out += `${BIG[name]} from ${l} to ${u} `;
        else out += BIG[name] + (l != null ? sub(l) : '') + (u != null ? sup(u) : '') + ' ';
      } else if (GREEK[name]) {
        out += GREEK[name];
        // "\pi r^2" is πr² in TeX: the space after a command name is not printed.
        let j = i;
        while (j < n && s[j] === ' ') j++;
        if (/[A-Za-z0-9]/.test(s[j] || '')) i = j;
      } else if (SYM[name] != null) {
        if (/^(to|rightarrow|longrightarrow|mapsto)$/.test(name)) { out = out.replace(/\s+$/, ''); skipWs(); }
        out += SYM[name];
      } else {
        out += name; // unknown command: its name reads better than nothing
      }
    } else if (c === '^' || c === '_') {
      i++;
      const a = conv(readRaw()).trim();
      out += c === '^' ? sup(a) : sub(a);
    } else if (c === '{') {
      const j = matchBrace(s, i);
      out += conv(s.slice(i + 1, j));
      i = j + 1;
    } else if (c === '}') {
      i++;
    } else if (c === '-') {
      out += '−'; i++;
    } else if (c === '*') {
      out += '·'; i++;
    } else if (c === '~' || c === '&') {
      out += ' '; i++;
    } else if (c === "'") {
      out += '′'; i++;
    } else {
      out += c; i++;
    }
  }
  return out;
}

function tidySpaces(s) {
  return s.replace(/\s+/g, ' ').replace(/\(\s+/g, '(').replace(/\s+\)/g, ')').replace(/\s+([,.;])/g, '$1').trim();
}

/** LaTeX (without delimiters) → readable plain text with Unicode math. */
export function texToPlain(tex) {
  return tidySpaces(conv(String(tex ?? '')));
}

/** Card HTML (tags, entities, \( \) / \[ \] / $$ $$ math, plain-text math) → one line of plain text. */
export function plainText(html) {
  let s = String(html ?? '');
  try { s = tidyMath(s); } catch { /* keep the text as it is */ }
  s = stripHtml(s);
  s = s.replace(/\\\(([\s\S]*?)\\\)|\\\[([\s\S]*?)\\\]|\$\$([\s\S]*?)\$\$/g, (_, a, b, c) => texToPlain(a ?? b ?? c));
  return s.replace(/\s+/g, ' ').trim();
}

// ---------------------------------------------------------------- cards → questions
const CLOZE = /\{\{c(\d+)::([\s\S]*?)(?:::([\s\S]*?))?\}\}/g;
const BLANK_TOKEN = 'QZBLANKQZ';
export const BLANK = '___';

// One question per card. Cloze: the lowest deletion number becomes the blank, other deletions
// are filled in. Reversed cards stay one way (front → back).
function questionOf(card) {
  const type = card.type || 'basic';
  if (type === 'cloze' || /\{\{c\d+::/.test(card.front || '')) {
    const front = String(card.front || '');
    const nums = [...front.matchAll(CLOZE)].map((m) => +m[1]);
    if (!nums.length) return { question: plainText(front), correct: plainText(card.back) };
    const first = Math.min(...nums);
    const answers = [];
    const q = front.replace(CLOZE, (_, k, a) => {
      if (+k === first) { answers.push(a); return BLANK_TOKEN; }
      return a;
    });
    const correct = [...new Set(answers.map(plainText))].join(', ');
    let question = plainText(q).replace(new RegExp(BLANK_TOKEN, 'g'), BLANK);
    if (!/[.?!:]$/.test(question)) question += '.';
    return { question, correct };
  }
  return { question: plainText(card.front), correct: plainText(card.back) };
}

// Shorten to fit a limit without cutting a word. null when it can't be done honestly.
function fitText(text, max, { answer = false } = {}) {
  if (!max || text.length <= max) return text;
  // Asides in parentheses ("(also called …)"), but never math groups like "(x−1)".
  let t = tidySpaces(text.replace(/\s\([^()]*\s[^()]*\)/g, ''));
  if (t.length <= max) return t;
  if (answer) {
    for (const re of [/^(.+?[.!?])\s/, /^(.+?)[;:]\s/, /^(.+?)\s[—–-]\s/, /^(.+?)—/]) {
      const m = re.exec(t);
      if (m) {
        const part = m[1].replace(/[.;:]$/, '').trim();
        if (part.length >= 1 && part.length <= max) return part;
      }
    }
    return null;
  }
  t = t.replace(/^(according to (the )?(video|lecture|speaker|text|passage)|in (the|this) (video|lecture)),?\s*/i, '');
  t = t.charAt(0).toUpperCase() + t.slice(1);
  return t.length <= max ? t : null;
}

// What sort of answer this is, so wrong answers can match it.
// A number with an optional unit ("12", "−3.5", "$1,200", "45%", "9.8 m/s²", "300 km"); "3x" is a formula.
const UNIT = String.raw`%|°[CF]?|[A-Za-zµΩ]{2,}(?:\/[A-Za-z]+)?[²³]?(?: [A-Za-z]+)?|[msgKNJWVAL](?:\/s)?[²³]?`;
const NUM_RE = new RegExp(String.raw`^([−-]?)([$€£]?)(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?\s*(${UNIT})?$`);
export function answerKind(a) {
  const t = String(a ?? '').trim();
  if (/^(true|false|yes|no)$/i.test(t)) return 'bool';
  if (/^\d{4}$/.test(t) && +t >= 1000 && +t <= 2100) return 'year';
  if (/^\d{1,4}\s*(BC|BCE|AD|CE)$/i.test(t)) return 'year';
  if (NUM_RE.test(t)) return 'number';
  const words = t.split(/\s+/).length;
  if (words <= 10 && /[=^²³⁴⁵⁶⁷⁸⁹⁰¹ⁿˣ⁻√∛∫Σπ→≤≥±×÷′∞]|\b(sin|cos|tan|ln|log|exp|lim)\b|\b[a-z]\(|\d[a-z]\b|[A-Za-z0-9)]\s*[/+−*·]\s*[A-Za-z0-9(]/.test(t)) return 'formula';
  return words <= 4 && t.length <= 40 ? 'term' : 'text';
}

// Compare answers loosely: case, articles, punctuation, minus signs and number formatting.
export function sameAnswer(a, b) {
  const norm = (s) => String(s ?? '').toLowerCase().replace(/−/g, '-').replace(/\b(the|a|an)\b/g, ' ')
    .replace(/[^\p{L}\p{N}\-+=/^²³√π.]/gu, ' ').replace(/\s+/g, ' ').replace(/\.$/, '').trim();
  const x = norm(a), y = norm(b);
  if (!x || !y) return x === y;
  if (x === y) return true;
  const num = (s) => { const m = /^-?\d[\d,]*(\.\d+)?$/.test(s.replace(/\s/g, '')) ? +s.replace(/[\s,]/g, '') : NaN; return m; };
  const nx = num(x), ny = num(y);
  if (!Number.isNaN(nx) && !Number.isNaN(ny)) return nx === ny;
  return x.replace(/\s/g, '') === y.replace(/\s/g, '');
}

/**
 * Cards → quiz questions.
 * @param {object[]} cards
 * @param {object} [o]
 * @param {'local'|'ai'|'none'} [o.distractors='local'] a card's own wrong answers (card.wrong) come
 *   first; 'ai' then uses the AI wrong answers cached on each card (card.quiz); gaps are filled
 *   locally; 'none' leaves wrong empty (Quizlet).
 * @param {object[]} [o.pool] cards to draw local wrong answers from (default: cards). Use the whole deck.
 * @param {{question?: number, answer?: number}|null} [o.limits] character limits (Kahoot: 120 / 75).
 * @returns {Array<{id, question, correct, wrong: string[], kind, from}>} wrong has 3 answers when the
 *   deck allows, at least 2 (1 for true/false); .skipped = [{ id, text, reason }]
 */
export function toQuizItems(cards, { distractors = 'local', pool, limits = null } = {}) {
  const items = [];
  const skipped = [];
  const qMax = limits?.question, aMax = limits?.answer;
  for (const card of cards || []) {
    const raw = questionOf(card);
    const label = raw.question || plainText(card.front) || '(empty card)';
    if (!raw.question || !raw.correct) { skipped.push({ id: card.id, text: label, reason: raw.question ? 'No answer' : 'No question' }); continue; }
    const question = fitText(raw.question, qMax);
    if (question == null) { skipped.push({ id: card.id, text: label, reason: `Question is over ${qMax} characters` }); continue; }
    const correct = fitText(raw.correct, aMax, { answer: true });
    if (correct == null) { skipped.push({ id: card.id, text: label, reason: `Answer is over ${aMax} characters` }); continue; }
    items.push({ id: card.id, question, correct, wrong: [], kind: answerKind(correct), from: 'none', card });
  }
  if (distractors !== 'none') {
    const others = poolAnswers(pool || cards, aMax);
    for (const it of items) {
      // A multiple-choice question's own other choices come first (`wrong` on cards made from an
      // assignment on the iPhone, as QuizItems.make in QuizExport.swift).
      let wrong = cleanWrong(it.card?.wrong, it, aMax);
      let from = wrong.length ? 'card' : 'local';
      if (distractors === 'ai' && wrong.length < 3) {
        const cached = cachedWrong(it.card, it, aMax).filter((w) => !wrong.some((x) => sameAnswer(x, w)));
        if (cached.length) { wrong = [...wrong, ...cached].slice(0, 3); if (from === 'local') from = 'ai'; }
      }
      if (wrong.length < 3) wrong = [...wrong, ...localDistractors(it, others, { max: aMax, exclude: wrong })].slice(0, 3);
      it.wrong = wrong;
      it.from = from;
    }
  }
  const out = [];
  for (const it of items) {
    // Three wrong answers when the deck has them; two still make a fair question.
    const need = it.kind === 'bool' ? 1 : 2;
    if (distractors !== 'none' && it.wrong.length < need) {
      skipped.push({ id: it.id, text: it.question, reason: 'Not enough similar answers in this deck for wrong options' });
      continue;
    }
    delete it.card;
    out.push(it);
  }
  out.skipped = skipped;
  return out;
}

// The answers of every card in the pool, as plain text with their kind.
function poolAnswers(cards, max) {
  const seen = new Map();
  for (const c of cards || []) {
    let a;
    try { a = questionOf(c).correct; } catch { a = ''; }
    if (!a) continue;
    a = fitText(a, max, { answer: true });
    if (!a || seen.has(a.toLowerCase())) continue;
    seen.set(a.toLowerCase(), { id: c.id, text: a, kind: answerKind(a) });
  }
  return [...seen.values()];
}

function cachedWrong(card, it, max) {
  const q = card?.quiz;
  if (!q || !Array.isArray(q.wrong) || q.q !== it.question || q.a !== it.correct) return [];
  return cleanWrong(q.wrong, it, max);
}

// Valid, distinct wrong answers: plain text, within the limit, never the correct answer.
function cleanWrong(list, it, max) {
  const out = [];
  for (let w of list || []) {
    w = plainText(typeof w === 'string' ? w : '');
    if (!w) continue;
    w = fitText(w, max, { answer: true });
    if (!w) continue;
    if (sameAnswer(w, it.correct) || out.some((x) => sameAnswer(x, w))) continue;
    if (/^(all|none|both) of the above$/i.test(w)) continue;
    out.push(w);
  }
  return out.slice(0, 3);
}

// ---------------------------------------------------------------- local wrong answers
function parseNum(t) {
  const m = NUM_RE.exec(t.trim());
  if (!m) return null;
  const [, sign, cur, int, frac = '', unit = ''] = m;
  const value = (sign ? -1 : 1) * +(int.replace(/,/g, '') + frac);
  return { value, decimals: frac ? frac.length - 1 : 0, cur, unit, commas: int.includes(','), minus: sign || '−', spaced: /\d\s+\S/.test(t) };
}

function fmtNum(v, p) {
  let s = Math.abs(v).toFixed(p.decimals);
  if (p.commas) s = s.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return (v < 0 ? p.minus : '') + p.cur + s + (p.unit ? (p.spaced ? ' ' : '') + p.unit : '');
}

function numberSlips(t) {
  const p = parseNum(t);
  if (!p) return [];
  const v = p.value;
  const step = p.decimals ? 10 ** -p.decimals : 1;
  const raw = [v + step, v - step, -v, v * 2, v / 2, v + 2 * step, v - 2 * step, v * 10, v / 10, v + 3 * step];
  return raw
    .map((x) => +x.toFixed(p.decimals))
    .filter((x) => Number.isFinite(x) && x !== v && (p.decimals || Number.isInteger(x)) && (p.unit !== '%' || (x >= 0 && x <= 100)))
    .map((x) => fmtNum(x, p));
}

function yearSlips(t) {
  const m = /^(\d{1,4})(\s*(?:BC|BCE|AD|CE))?$/i.exec(t.trim());
  if (!m) return [];
  const y = +m[1], era = m[2] || '';
  return [1, -2, 10, -10, 5, -5, 3, 20].map((d) => y + d).filter((x) => x > 0 && (era || x <= new Date().getFullYear() + 5)).map((x) => `${x}${era}`);
}

// Typical slips in a formula: wrong sign, wrong exponent, wrong number, wrong function, flipped fraction.
function formulaSlips(t) {
  const out = [];
  const swapAt = (re, f) => {
    for (const m of t.matchAll(re)) {
      const r = f(m[0]);
      if (r != null && r !== m[0]) out.push(t.slice(0, m.index) + r + t.slice(m.index + m[0].length));
    }
  };
  swapAt(/[+−]/g, (s) => (s === '+' ? '−' : '+'));
  swapAt(/[⁺⁻]/g, (s) => (s === '⁺' ? '⁻' : '⁺'));
  swapAt(/[²³]/g, (s) => (s === '²' ? '³' : '²'));
  swapAt(/[¹²]/g, (s) => (s === '¹' ? '²' : null));
  swapAt(/\b(sin|cos)\b/g, (s) => (s === 'sin' ? 'cos' : 'sin'));
  swapAt(/\b(sin|cos)\b/g, () => 'tan');
  swapAt(/\b(ln|log)\b/g, (s) => (s === 'ln' ? 'log' : 'ln'));
  swapAt(/\d+/g, (s) => String(+s + 1));
  for (const m of t.matchAll(/\d+/g)) {
    // 2 → 1 only where "1" reads well (not "1√x", "1x").
    if (+m[0] > 2 || (+m[0] === 2 && !/^[\p{L}√(]/u.test(t.slice(m.index + m[0].length)))) out.push(t.slice(0, m.index) + (+m[0] - 1) + t.slice(m.index + m[0].length));
  }
  const frac = /^([^/\s]+)\/([^/\s]+)$/.exec(t);
  if (frac && frac[1] !== '1') out.push(`${frac[2]}/${frac[1]}`);
  // Sign and factor slips on the whole expression, or on the right side of an equation.
  const eq = /^([^=]+=\s*)([^=]+)$/.exec(t);
  const [lhs, rhs] = eq ? [eq[1], eq[2]] : ['', t];
  const plain = (x) => !/[+−=]/.test(x.replace(/\([^()]*\)/g, ''));
  if (/^−/.test(rhs)) out.push(lhs + rhs.slice(1)); else if (!/^[<>≤≥]/.test(rhs)) out.push(lhs + '−' + (plain(rhs) ? rhs : `(${rhs})`));
  if (!/^[\d−]/.test(rhs)) out.push(lhs + '2' + (isAtom(rhs) ? rhs : `(${rhs})`));
  return out;
}

// Character-bigram overlap: how alike two strings look.
function lookAlike(a, b) {
  const grams = (s) => { const g = new Set(); const x = s.toLowerCase(); for (let i = 0; i < x.length - 1; i++) g.add(x.slice(i, i + 2)); return g; };
  const ga = grams(a), gb = grams(b);
  if (!ga.size || !gb.size) return 0;
  let inter = 0;
  for (const g of ga) if (gb.has(g)) inter++;
  return inter / (ga.size + gb.size - inter);
}

const COMPATIBLE = { number: ['number'], year: ['year', 'number'], formula: ['formula'], term: ['term', 'text'], text: ['text', 'term'], bool: [] };

/** Up to 3 wrong answers for one question from other answers in the deck and near-miss slips. */
export function localDistractors(it, pool, { max, exclude = [] } = {}) {
  const { correct, kind } = it;
  if (kind === 'bool') {
    const pairs = { true: 'False', false: 'True', yes: 'No', no: 'Yes' };
    const o = pairs[correct.toLowerCase()];
    return o && !exclude.length ? [o] : [];
  }
  const len = correct.length;
  const scored = [];
  const add = (text, score) => { if (text) scored.push({ text, score }); };
  const ok = COMPATIBLE[kind] || [];
  for (const p of pool || []) {
    if (p.id === it.id && p.text === correct) continue;
    const i = ok.indexOf(p.kind);
    if (i < 0) continue;
    const ratio = Math.min(len, p.text.length) / Math.max(len, p.text.length, 1);
    if (kind === 'formula' && ratio < 0.4) continue;
    let score = ratio * 0.6 + lookAlike(correct, p.text) * 0.3 - i * 0.25;
    if (kind === 'term' || kind === 'text') {
      // Same category: same last word ("chain rule" / "product rule"), same word count, same capitals.
      const words = (x) => x.toLowerCase().replace(/^(the|a|an) /, '').split(/\s+/);
      const wa = words(correct), wb = words(p.text);
      score = ratio * 0.5 + lookAlike(correct, p.text) * 0.3 + (wa.at(-1) === wb.at(-1) ? 0.3 : 0)
        + (/^[A-Z]/.test(correct) === /^[A-Z]/.test(p.text) ? 0.1 : 0) - Math.abs(wa.length - wb.length) * 0.1 - i * 0.25;
      if (score < 0.3) continue;
    }
    if (kind === 'number' || kind === 'year') {
      const a = parseNum(correct.replace(/\s*(BC|BCE|AD|CE)$/i, '')), b = parseNum(p.text.replace(/\s*(BC|BCE|AD|CE)$/i, ''));
      if (!a || !b || a.unit !== b.unit) continue;
      const mag = Math.abs(Math.log10((Math.abs(a.value) || 1) / (Math.abs(b.value) || 1)));
      if (kind === 'year' ? Math.abs(a.value - b.value) > 80 : mag > 1.5) continue;
      score = 1 - mag * 0.3;
    }
    add(p.text, score);
  }
  // Near misses are good wrong answers for numbers, years and formulas; deck answers come first
  // when they look alike, slips fill the rest.
  const slips = kind === 'number' ? numberSlips(correct) : kind === 'year' ? yearSlips(correct) : kind === 'formula' ? formulaSlips(correct) : [];
  slips.forEach((s, i) => add(s, 0.7 - i * 0.02));
  const seed = hash(it.question || correct);
  scored.sort((a, b) => b.score - a.score || (hash(seed + a.text) < hash(seed + b.text) ? -1 : 1));
  const out = [];
  for (const { text } of scored) {
    if (out.length >= 3) break;
    const t = max ? fitText(text, max, { answer: true }) : text;
    if (!t || sameAnswer(t, correct) || [...out, ...exclude].some((x) => sameAnswer(x, t))) continue;
    out.push(t);
  }
  return out;
}

// ---------------------------------------------------------------- AI wrong answers
function parseItemsJson(raw) {
  if (raw && typeof raw === 'object') return Array.isArray(raw) ? raw : raw.items || [];
  let text = String(raw ?? '').trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
  try {
    const j = JSON.parse(text);
    return Array.isArray(j) ? j : j.items || Object.values(j).find(Array.isArray) || [];
  } catch { /* salvage */ }
  const out = [];
  for (const m of text.matchAll(/\{\s*"i"\s*:\s*\d+\s*,\s*"wrong"\s*:\s*\[[^\]]*\]\s*\}/g)) {
    try { out.push(JSON.parse(m[0])); } catch { /* skip */ }
  }
  return out;
}

/**
 * Ask the configured AI service for 3 wrong answers per card and cache them on the cards
 * (card.quiz = { wrong, q, a }). Cards with a valid cache are not sent again.
 * @returns {Promise<{ asked: number, got: number, error: Error|null }>}
 */
export async function fetchAiDistractors(cards, { settings, provider, limits = null, signal, onProgress, batchSize } = {}) {
  if (!settings || settings.provider === 'offline') return { asked: 0, got: 0, error: null };
  const base = toQuizItems(cards, { distractors: 'none', limits });
  const byId = new Map((cards || []).map((c) => [c.id, c]));
  const todo = base.filter((it) => it.kind !== 'bool' && cachedWrong(byId.get(it.id), it, limits?.answer).length < 3
    && cleanWrong(byId.get(it.id)?.wrong, it, limits?.answer).length < 3);
  if (!todo.length) return { asked: 0, got: 0, error: null };
  const own = !provider;
  provider ||= makeProvider(settings);
  if (!provider) return { asked: 0, got: 0, error: null };
  const size = batchSize || Math.max(5, Math.min(20, providerLimits(settings).maxCardsPerCall || 20));
  let got = 0, done = 0, error = null;
  try {
    for (let s = 0; s < todo.length; s += size) {
      const batch = todo.slice(s, s + size);
      try {
        const raw = await provider.generate({ system: DISTRACTOR_SYSTEM, user: distractorPrompt(batch, { maxLength: limits?.answer || 75 }), schema: DISTRACTOR_SCHEMA, signal });
        for (const r of parseItemsJson(raw)) {
          const it = batch[(+r?.i || 0) - 1];
          if (!it || !Array.isArray(r.wrong)) continue;
          const wrong = cleanWrong(r.wrong, it, limits?.answer);
          if (!wrong.length) continue;
          const card = byId.get(it.id);
          if (card) { card.quiz = { wrong, q: it.question, a: it.correct }; got++; }
        }
      } catch (e) {
        if (e?.name === 'AbortError') throw e;
        error ||= e;
      }
      done += batch.length;
      onProgress?.(done, todo.length);
    }
  } finally {
    if (own) provider?.dispose?.();
  }
  return { asked: todo.length, got, error };
}

// ---------------------------------------------------------------- answer order
/** The 2–4 options in a stable order, with the correct one's index (0-based). */
export function arrange(item) {
  // The games take 4 answers: more wrong ones would push the correct answer out of the sheet.
  const wrong = (item.wrong || []).slice(0, 3);
  const pos = parseInt(hash(item.question + '|' + item.correct), 36) % (wrong.length + 1);
  const options = [...wrong];
  options.splice(pos, 0, item.correct);
  return { options, correct: pos };
}
