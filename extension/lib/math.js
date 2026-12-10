// Math on cards. Weak models write math as plain text ("x^4", "4√x", "x^(-1/2)", "-6x⁻³");
// tidyMath() turns the runs that clearly are math into LaTeX \( … \) (what Anki renders with
// MathJax), and renderMath() turns LaTeX into MathML for display (side panel, previews, HTML
// exports). Chrome draws MathML natively. Anki fields keep the LaTeX (tidyMath output).
//
// tidyMath is conservative and idempotent: it never touches tags, text already inside \( \),
// \[ \] or $$ $$, <code>/<pre>, URLs, times, or plain prose. When in doubt it leaves the text.
import temml from '../vendor/temml.mjs';

// ---------------------------------------------------------------- protected parts
// Pieces of HTML tidyMath must not change: code/pre/math elements, tags, existing math, URLs.
const PROTECT = new RegExp([
  String.raw`<(code|pre|math|script|style)\b[\s\S]*?<\/\1\s*>`, // whole code/pre/math elements
  String.raw`<[^>]*>`, // any other tag
  String.raw`\\\([\s\S]*?\\\)`, // \( … \)
  String.raw`\\\[[\s\S]*?\\\]`, // \[ … \]
  String.raw`\$\$[\s\S]*?\$\$`, // $$ … $$
  // $ … $ that clearly is TeX (becomes \( … \) below), kept whole even with an &lt; inside.
  String.raw`(?<![$\\])\$(?=[^$\n<]{0,199}?[\\^_{}])[^\s$<][^$\n<]{0,199}?(?<=[^\s\\])\$(?![$\d])`,
  String.raw`\b(?:https?:\/\/|www\.)[^\s<]+`, // URLs
  String.raw`&#?[a-z0-9]+;`, // entities
].join('|'), 'gi');

function splitProtected(html) {
  const parts = [];
  let last = 0;
  for (const m of html.matchAll(PROTECT)) {
    if (m.index > last) parts.push({ text: html.slice(last, m.index) });
    parts.push({ keep: m[0] });
    last = m.index + m[0].length;
  }
  if (last < html.length) parts.push({ text: html.slice(last) });
  return parts;
}

// ---------------------------------------------------------------- tokens
const FUNCS = ['arcsin', 'arccos', 'arctan', 'sinh', 'cosh', 'tanh', 'sin', 'cos', 'tan', 'sec', 'csc', 'cot', 'ln', 'log', 'exp', 'lim', 'sqrt'];
const FUNC_SET = new Set(FUNCS);
const GREEK = { 'π': '\\pi', 'θ': '\\theta', 'α': '\\alpha', 'β': '\\beta', 'γ': '\\gamma', 'δ': '\\delta', 'Δ': '\\Delta', 'λ': '\\lambda', 'μ': '\\mu', 'σ': '\\sigma', 'Σ': '\\Sigma', 'ω': '\\omega', 'φ': '\\varphi', 'ε': '\\varepsilon' };
const SUP = { '⁰': '0', '¹': '1', '²': '2', '³': '3', '⁴': '4', '⁵': '5', '⁶': '6', '⁷': '7', '⁸': '8', '⁹': '9', '⁻': '-', '⁺': '+', 'ⁿ': 'n' };
const SUP_CHARS = Object.keys(SUP).join('');
const GREEK_CHARS = Object.keys(GREEK).join('');
// Letters after a number that make a unit or an ordinal, not a variable ("2nd", "5km", "3D").
const UNITS = new Set(['st', 'nd', 'rd', 'th', 'am', 'pm', 'km', 'cm', 'mm', 'kg', 'mg', 'ms', 'mi', 'ft', 'lb', 'oz', 'hz', 'px', 'gb', 'mb', 'kb', 'h', 'm', 's', 'g', 'k', 'd']);

const TOKEN = new RegExp([
  String.raw`(?<ws>\s+)`,
  String.raw`(?<num>\d+(?:\.\d+)?)`,
  String.raw`(?<word>[A-Za-z]+'*)`,
  `(?<sup>[${SUP_CHARS}]+)`,
  `(?<sym>[√∫∞${GREEK_CHARS}])`,
  String.raw`(?<op>[+\-−*/=·×^→≤≥])`,
  String.raw`(?<paren>[()])`,
  String.raw`(?<other>[\s\S])`,
].join('|'), 'g');

function tokenize(text) {
  const out = [];
  for (const m of text.matchAll(TOKEN)) {
    const g = m.groups;
    const kind = Object.keys(g).find((k) => g[k] != null);
    out.push({ kind, s: m[0], i: m.index });
  }
  return out;
}

// What a word is inside math: a variable ("x", "f'", "dx"), a function name, or prose.
function wordRole(w, prevTok) {
  const bare = w.replace(/'+$/, '');
  const primes = w.length - bare.length;
  if (bare.length === 1) return 'var';
  if (primes) return 'prose';
  if (/^d[a-z]$/.test(bare) || bare === 'dθ') return 'var';
  if (FUNC_SET.has(bare)) return 'fn';
  // "4x", "7x", "2xy": number then up to two lowercase variables (not a unit or ordinal).
  if (prevTok?.kind === 'num' && /^[a-z]{1,2}$/.test(bare) && !UNITS.has(bare)) return 'var';
  return 'prose';
}

const isTerm = (t) => t && (t.kind === 'num' || t.kind === 'sym' || t.kind === 'sup' || (t.kind === 'word' && t.role !== 'prose') || t.kind === 'paren');

// Split a text segment into candidate runs of math-looking tokens.
function runs(text) {
  const toks = tokenize(text);
  const out = [];
  let cur = [];
  const flush = () => { if (cur.length) out.push(cur); cur = []; };
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (t.kind === 'word') {
      t.role = wordRole(t.s, toks[i - 1]);
      // Single letters glued to prose (the "s" in "it's") are prose too.
      if (t.role === 'var' && t.s.length === 1 && /['’A-Za-z]$/.test(text.slice(0, t.i))) t.role = 'prose';
      if (t.role === 'fn') {
        // A function name is math only when an argument follows: "sin(", "sin x", "ln 2".
        const n1 = toks[i + 1], n2 = n1?.kind === 'ws' ? toks[i + 2] : n1;
        const argOk = n2 && (n2.s === '(' || (n2.kind === 'word' && n2.s.length === 1) || n2.kind === 'num' || n2.kind === 'sym');
        if (!argOk && t.s !== 'lim') t.role = 'prose';
      }
    }
    if (t.kind === 'other' || (t.kind === 'word' && t.role === 'prose')) { flush(); continue; }
    if (t.kind === 'ws') {
      // Two terms side by side with only a space between them are not one expression
      // ("s x^2"), except after a function name or ∫, before a dx, or around "lim x→a".
      const prev = [...cur].reverse().find((x) => x.kind !== 'ws');
      const next = toks[i + 1];
      if (prev && next && isTerm(prev) && isTerm(next) && !(prev.s === ')' || next.s === '(')) {
        const fnPrev = prev.role === 'fn' || prev.s === '∫';
        const dxNext = next.kind === 'word' && /^d[a-zθ]$/.test(next.s);
        const limCtx = cur.some((x) => x.s === 'lim');
        if (!fnPrev && !dxNext && !limCtx) { flush(); continue; }
      }
    }
    cur.push(t);
  }
  flush();
  return out;
}

// Trim a run to its expression: no leading/trailing spaces or dangling operators, balanced parens.
function trimRun(toks) {
  let a = 0, b = toks.length;
  for (let changed = true; changed && a < b;) {
    changed = false;
    while (a < b && (toks[a].kind === 'ws' || (toks[a].kind === 'op' && !(['-', '−'].includes(toks[a].s) && toks[a + 1] && toks[a + 1].kind !== 'ws')))) { a++; changed = true; }
    while (a < b && (toks[b - 1].kind === 'ws' || toks[b - 1].kind === 'op')) { b--; changed = true; }
    let depth = 0, minDepth = 0;
    for (let i = a; i < b; i++) {
      if (toks[i].s === '(') depth++;
      else if (toks[i].s === ')') { depth--; minDepth = Math.min(minDepth, depth); }
    }
    if (depth > 0 && toks[a]?.s === '(') { a++; changed = true; } else if (minDepth < 0 && toks[b - 1]?.s === ')') { b--; changed = true; } else if (depth > 0 && toks[b - 1]?.s === '(') { b--; changed = true; } else if (depth !== 0 || minDepth < 0) {
      // Unbalanced in the middle: give up on this run.
      return null;
    }
  }
  return a < b ? { a, b } : null;
}

// Does this run clearly read as math?
function isMath(toks) {
  const s = toks.map((t) => t.s).join('');
  if (/[\^√∫]/.test(s) || toks.some((t) => t.kind === 'sup')) return true;
  if (/lim\s*\(?\s*[a-z]\s*→/.test(s)) return true;
  // A function call: sin(7x), ln x, f(x), g'(x).
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i];
    if (t.kind === 'word' && t.role === 'fn') return true;
    if (t.kind === 'word' && t.role === 'var' && /^[a-z]'*$/.test(t.s) && toks[i + 1]?.s === '(' && toks[i + 2]?.kind === 'word' && toks[i + 2].s.length === 1 && toks[i + 3]?.s === ')') return true;
  }
  // An operator between terms, at least one with a lowercase variable.
  const vars = toks.filter((t) => t.kind === 'word' && t.role === 'var' && /[a-z]/.test(t.s));
  const ops = toks.filter((t, i) => t.kind === 'op' && i > 0);
  if (!vars.length || !ops.length) return false;
  // "w/o", "n/a", "x-y": two bare letters joined by / or - with nothing else is an abbreviation,
  // except dy/dx-style derivatives.
  if (toks.length === 3 && toks[0].kind === 'word' && toks[2].kind === 'word' && ['/', '-'].includes(toks[1].s)) {
    return /^d[a-z]?$/.test(toks[0].s) && /^d[a-z]$/.test(toks[2].s);
  }
  return true;
}

// ---------------------------------------------------------------- plain → LaTeX
function group(s, i) {
  // s[i] === '(' → index after the matching ')', or -1.
  let depth = 0;
  for (let j = i; j < s.length; j++) {
    if (s[j] === '(') depth++;
    else if (s[j] === ')' && --depth === 0) return j + 1;
  }
  return -1;
}

export function plainToTex(src) {
  let s = String(src).replace(/−/g, '-');
  // lim x→a  /  lim(x→a)
  s = s.replace(/\blim\s*\(?\s*([a-z])\s*→\s*(-?[\w.∞]+|[π])\s*\)?/g, (_, v, a) => `\\lim_{${v} \\to ${a}}`);
  // Unicode superscripts: x⁻³ → x^{-3}
  s = s.replace(new RegExp(`[${SUP_CHARS}]+`, 'g'), (m) => `^{${[...m].map((c) => SUP[c]).join('')}}`);
  // ^( … ) → ^{ … }, ^-12 → ^{-12}
  let out = '';
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '^' && s[i + 1] === '(') {
      const end = group(s, i + 1);
      if (end > 0) { out += `^{${s.slice(i + 2, end - 1)}}`; i = end - 1; continue; }
    }
    if (s[i] === '^') {
      const m = /^-?\d+(?:\.\d+)?/.exec(s.slice(i + 1));
      if (m && m[0].length > 1) { out += `^{${m[0]}}`; i += m[0].length; continue; }
    }
    out += s[i];
  }
  s = out;
  // √( … ), sqrt( … ), √x, √25, √2x
  out = '';
  for (let i = 0; i < s.length; i++) {
    const isSqrtWord = s.startsWith('sqrt(', i) && !/[A-Za-z\\]/.test(s[i - 1] || '');
    if (s[i] === '√' || isSqrtWord) {
      const at = s[i] === '√' ? i + 1 : i + 4;
      if (s[at] === '(') {
        const end = group(s, at);
        if (end > 0) { out += `\\sqrt{${s.slice(at + 1, end - 1)}}`; i = end - 1; continue; }
      }
      const m = /^(?:\d+(?:\.\d+)?[a-z]?|[A-Za-z]|[π])/.exec(s.slice(at));
      if (m) { out += `\\sqrt{${m[0]}}`; i = at + m[0].length - 1; continue; }
    }
    out += s[i];
  }
  s = out;
  // dy/dx, d/dx → fractions
  s = s.replace(/(^|[^A-Za-z\\])(d[a-z]?)\/(d[a-zθ])(?![A-Za-z])/g, (_, pre, a, b) => `${pre}\\frac{${a}}{${b}}`);
  // Function names → operators
  s = s.replace(new RegExp(`(^|[^A-Za-z\\\\])(${FUNCS.filter((f) => f !== 'sqrt' && f !== 'lim').join('|')})(?![A-Za-z])`, 'g'), (_, pre, f) => `${pre}\\${f}`);
  s = s.replace(/(^|[^A-Za-z\\])lim(?![A-Za-z_])/g, '$1\\lim');
  // Symbols
  s = s.replace(/[*·]/g, ' \\cdot ').replace(/×/g, ' \\times ').replace(/→/g, ' \\to ').replace(/∞/g, '\\infty ').replace(/∫/g, '\\int ')
    .replace(/≤/g, ' \\le ').replace(/≥/g, ' \\ge ');
  s = s.replace(new RegExp(`[${GREEK_CHARS}]`, 'g'), (c) => GREEK[c] + ' ');
  return s.replace(/ {2,}/g, ' ').replace(/ +([}^])/g, '$1').trim();
}

// ---------------------------------------------------------------- tidyMath
const LOOSE_DOLLAR = /(^|[^$\\])\$(?=[^$\n]{0,199}?[\\^_{}])([^\s$][^$\n]{0,199}?(?<=[^\s\\]))\$(?![$\d])/g;

function tidyText(text) {
  if (!/[a-zA-Z\d√∫π]/.test(text)) return text;
  // $x^2$ left here (a bare "<" inside): the rule PROTECT uses, "<" allowed. No space just inside
  // either dollar, no "\$" closing it, no digit after it, and TeX inside (prices stay).
  text = text.replace(LOOSE_DOLLAR, (_, pre, body) => `${pre}\\(${body}\\)`);
  if (text.includes('\\(')) {
    // Re-split so the new \( … \) parts stay protected.
    return splitProtected(text).map((p) => (p.keep != null ? p.keep : tidyRuns(p.text))).join('');
  }
  return tidyRuns(text);
}

function tidyRuns(text) {
  const edits = [];
  for (const run of runs(text)) {
    const r = trimRun(run);
    if (!r) continue;
    const toks = run.slice(r.a, r.b);
    if (!isMath(toks)) continue;
    const start = toks[0].i, end = toks[toks.length - 1].i + toks[toks.length - 1].s.length;
    // Next to LaTeX syntax written without delimiters: leave it alone.
    if (/[\\{}_$]/.test(text[start - 1] || '') || /[\\{}_$]/.test(text[end] || '')) continue;
    edits.push({ start, end, tex: plainToTex(text.slice(start, end)) });
  }
  let out = text;
  for (const e of edits.reverse()) out = out.slice(0, e.start) + `\\(${e.tex}\\)` + out.slice(e.end);
  return out;
}

export function tidyMath(html) {
  const s = String(html ?? '');
  if (!s) return s;
  return splitProtected(s).map((p) => (p.keep == null ? tidyText(p.text) : /^\$[^$]/.test(p.keep) ? `\\(${p.keep.slice(1, -1)}\\)` : p.keep)).join('');
}

// ---------------------------------------------------------------- render
const DELIMS = /\\\(([\s\S]+?)\\\)|\\\[([\s\S]+?)\\\]|\$\$([\s\S]+?)\$\$/g;
// Never inside code, existing MathML, scripts or tag attributes.
const SKIP = /<(code|pre|math|script|style|textarea)\b[\s\S]*?<\/\1\s*>|<[^>]*>/gi;

function decodeEntities(s) {
  return s.replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n)).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&amp;/g, '&');
}
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// Temml sets f' as a superscript prime (its own CSS lowers it again). Without that CSS Chrome
// draws a tiny, too-high prime, so set the prime glyph beside the letter: it is raised already.
function fixPrimes(ml) {
  return ml.replace(/<msup>(<mi>[^<]*<\/mi>)(?:<mrow class="[^"]*">)?((?:<mo lspace="0em" rspace="0em" class="tml-prime[^"]*">′<\/mo>)+)(?:<\/mrow>)?<\/msup>/g,
    (_, base, primes) => `<mrow>${base}<mo lspace="0em" rspace="0em">${'′'.repeat((primes.match(/′/g) || []).length)}</mo></mrow>`);
}

const cache = new Map();
export function texToMathml(tex, displayMode = false) {
  const key = (displayMode ? 'D' : 'I') + tex;
  if (cache.has(key)) return cache.get(key);
  let out = null;
  try {
    const r = temml.renderToString(tex, { displayMode, throwOnError: false });
    // Errors come back as a red span (parse errors) or red mtext (unknown commands).
    if (r && r.startsWith('<math') && !/temml-error|#b22222|<merror/i.test(r)) out = fixPrimes(r);
  } catch { out = null; }
  if (cache.size > 2000) cache.clear();
  cache.set(key, out);
  return out;
}

function renderPart(html) {
  return html.replace(DELIMS, (m, inl, disp, dd) => {
    const display = inl == null;
    const tex = decodeEntities(inl ?? disp ?? dd).trim();
    if (!tex) return m;
    const ml = texToMathml(tex, display);
    if (!ml) return `<code class="math-src">${esc(decodeEntities(m))}</code>`;
    return ml; // display math already comes as <math display="block" class="tml-display">
  });
}

/**
 * HTML with \( … \), \[ … \] and $$ … $$ turned into MathML (after tidyMath). Apply it to
 * already-sanitized HTML, as the last step before innerHTML: sanitizers drop <math>.
 * { tidy: false } renders only what is already LaTeX (the Anki preview, to match Anki).
 */
export function renderMath(html, { tidy = true } = {}) {
  const s = tidy ? tidyMath(html) : String(html ?? '');
  if (!/\\\(|\\\[|\$\$/.test(s)) return s;
  let out = '', last = 0;
  for (const m of s.matchAll(SKIP)) {
    out += renderPart(s.slice(last, m.index)) + m[0];
    last = m.index + m[0].length;
  }
  return out + renderPart(s.slice(last));
}

/** True when the HTML has LaTeX math or plain-text math that tidyMath would mark up. */
export function hasMath(html) {
  const s = String(html ?? '');
  if (!s) return false;
  if (/\\\(|\\\[|\$\$/.test(s)) return true;
  return tidyMath(s) !== s;
}
