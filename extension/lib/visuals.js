// Diagrams on cards. The AI describes a picture as data ({ kind, title, items, … }); this file
// checks that description and draws it as inline SVG. The SVG is plain markup with no script,
// no ids and no external files, so it shows the same in Anki desktop, AnkiMobile, AnkiDroid and
// AnkiWeb, in the side panel and in .apkg files.
//
// Colours: text and lines use currentColor, so night mode works on its own. Data uses the
// card's accent through the classes cdv-a (fill) and cdv-as (stroke), which the CueDeck note
// types style; the fill/stroke attributes are the fallback for Anki's own Basic and Cloze.
import { escapeHtml } from './util.js';

export const VISUAL_KINDS = ['none', 'bar', 'line', 'plot', 'flow', 'cycle', 'timeline', 'tree', 'venn', 'parts'];

// One flat shape for every kind, so it fits strict JSON-schema modes (OpenAI strict needs every
// property listed as required).
export const VISUAL_SCHEMA = {
  type: 'object',
  properties: {
    kind: { type: 'string', enum: VISUAL_KINDS },
    title: { type: 'string' },
    x: { type: 'string' },
    y: { type: 'string' },
    expr: { type: 'string' },
    range: { type: 'string' },
    items: {
      type: 'array',
      items: {
        type: 'object',
        properties: { label: { type: 'string' }, value: { type: 'string' }, group: { type: 'string' } },
        required: ['label', 'value', 'group'],
        additionalProperties: false,
      },
    },
  },
  required: ['kind', 'title', 'x', 'y', 'expr', 'range', 'items'],
  additionalProperties: false,
};

export const VISUAL_LABELS = {
  bar: 'Bar chart', line: 'Line chart', plot: 'Graph', flow: 'Flow', cycle: 'Cycle',
  timeline: 'Timeline', tree: 'Tree', venn: 'Venn diagram', parts: 'Parts of a whole',
};

// Instructions for the model; prompts.js adds them when diagrams are on.
export function visualRules(level = 'auto') {
  const how = level === 'more'
    ? 'Give a diagram to every card where one of the kinds below fits the content (often about half the cards).'
    : 'Most cards need no diagram. Add one only where a picture makes the answer clearly easier to understand or remember (roughly one card in four, fewer when nothing fits).';
  return `DIAGRAMS ("visual")
${how} Use {"kind":"none"} with empty strings and [] otherwise. The diagram is drawn on the back of the card under the answer, so it must not be needed to understand the question.
Kinds (title: a short caption, under 8 words; labels: 1–5 words):
- "bar": compare amounts. items: {label, value: the number with its unit as stated, e.g. "45%"}, 2–8 items. "y": the unit or measure.
- "parts": shares of one whole (percentages that add up to about 100). items: {label, value}, 2–6 items.
- "line": a quantity changing over time or across a scale. items: {label: x value, value: y number, group: series name or ""}, 3–20 points per series, at most 3 series. "x" and "y": axis names with units.
- "plot": a mathematical function the video uses. "expr": in x only, e.g. "x^2 - 4", "2*sin(x)", "e^(-x)"; several separated by ";". "range": x range, e.g. "-3 to 3", wide enough to show the marked points. items: up to 4 markers on the first function, {label: 1–3 words or "", value, group}: "point" (dot at x = value), "hole" (open circle at x = value: a limit or removable discontinuity), "tangent" (tangent line at x = value; the slope is computed), "secant" (value "a to b"), "area" (shaded under the curve, value "a to b"), "asymptote" (dashed vertical line x = value); [] when nothing needs marking. A limit is a hole or point, a derivative at a point a tangent, an integral an area. Example, lim x→1 of (x²−1)/(x−1): expr "(x^2-1)/(x-1)", range "-2 to 4", items [{"label":"limit 2","value":"1","group":"hole"}].
- "flow": a chain of causes or a process where each step leads to the next. items: {label: step, value: optional few-word detail}, 2–7 items.
- "cycle": steps that repeat in a loop (life cycles, the water cycle, feedback loops). items: {label}, 3–6 items. title: the cycle's name.
- "timeline": dated events in order. items: {label: the date or period, value: what happened}, 2–7 items.
- "tree": a hierarchy or classification. title: the root. items: {label, group: its parent's label, or "" under the root}, at most 4 under the root and 4 under each of those.
- "venn": what two things share and what is unique to each. "x" and "y": the two names. items: {label: a feature, group: "x", "y" or "both"}, 2–4 per group.
Use only numbers, dates and facts stated in the transcript; never invent data to fill a chart. Prefer a "flow" or "cycle" over repeating a list that is already in "back".`;
}

// ---------------------------------------------------------------- checking
const str = (v, n = 80) => String(v ?? '').replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim().slice(0, n);

// "1,200.5 kg" → 1200.5, "3,5" → 3.5, "−4" → -4, "45%" → 45. NaN when there is no number.
export function parseNum(s) {
  let t = String(s ?? '').replace(/[−–]/g, '-').replace(/\s/g, '');
  if (/^-?\d{1,3}(,\d{3})+(\.\d+)?/.test(t)) t = t.replace(/,/g, '');
  else t = t.replace(/^(-?\d+),(\d{1,2})(?!\d)/, '$1.$2');
  const m = /-?\d*\.?\d+(e-?\d+)?/i.exec(t);
  return m ? parseFloat(m[0]) : NaN;
}

function cleanItems(items, max) {
  return (Array.isArray(items) ? items : [])
    .filter((it) => it && typeof it === 'object')
    .map((it) => ({ label: str(it.label, 60), value: str(it.value, 80), group: str(it.group, 60) }))
    .filter((it) => it.label || it.value)
    .slice(0, max);
}

// A model's description → a clean visual, or null when it is empty, unknown or unusable.
export function normalizeVisual(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const kind = String(raw.kind || '').toLowerCase().trim();
  if (!VISUAL_KINDS.includes(kind) || kind === 'none') return null;
  const v = { kind, title: str(raw.title, 90), x: str(raw.x, 50), y: str(raw.y, 50), expr: str(raw.expr, 160), range: str(raw.range, 40), items: [] };
  const ok = (cond) => (cond ? v : null);
  switch (kind) {
    case 'bar': {
      v.items = cleanItems(raw.items, 10).filter((it) => it.label && isFinite(parseNum(it.value)));
      return ok(v.items.length >= 2);
    }
    case 'parts': {
      v.items = cleanItems(raw.items, 6).filter((it) => it.label && parseNum(it.value) > 0);
      return ok(v.items.length >= 2);
    }
    case 'line': {
      v.items = cleanItems(raw.items, 80).filter((it) => it.label && isFinite(parseNum(it.value)));
      const series = groupBy(v.items);
      return ok(series.length >= 1 && series.length <= 4 && series.some((s) => s.items.length >= 2));
    }
    case 'plot': {
      v.expr = v.expr.replace(/^\s*(?:[a-z]\s*\(\s*x\s*\)|y)\s*=\s*/i, '');
      const fns = v.expr.split(';').map((e) => e.trim()).filter(Boolean).slice(0, 3);
      const compiled = fns.map((e) => { try { return compileExpr(e); } catch { return null; } });
      if (!fns.length || compiled.some((f) => !f)) return null;
      v.expr = fns.join('; ');
      // Items on a plot are markers on the first function; unknown or unreadable ones are dropped.
      v.items = cleanItems(raw.items, 12)
        .map((it) => ({ ...it, group: markerGroup(it.group) }))
        .filter((it) => it.group && markerAt(it))
        .slice(0, MAX_MARKERS);
      return v;
    }
    case 'flow':
    case 'timeline':
    case 'cycle': {
      v.items = cleanItems(raw.items, kind === 'cycle' ? 7 : 8).filter((it) => it.label);
      return ok(v.items.length >= (kind === 'cycle' ? 3 : 2));
    }
    case 'tree': {
      v.items = cleanItems(raw.items, 24).filter((it) => it.label);
      if (!v.title) return null;
      return ok(treeOf(v).length >= 2);
    }
    case 'venn': {
      v.items = cleanItems(raw.items, 14).filter((it) => it.label).map((it) => ({ ...it, group: vennGroup(it.group, v) })).filter((it) => it.group);
      const used = new Set(v.items.map((it) => it.group));
      return ok(v.x && v.y && used.size >= 2);
    }
  }
  return null;
}

function groupBy(items) {
  const out = [];
  const at = new Map();
  for (const it of items) {
    const g = it.group || '';
    if (!at.has(g)) { at.set(g, out.length); out.push({ name: g, items: [] }); }
    out[at.get(g)].items.push(it);
  }
  return out;
}

function vennGroup(g, v) {
  const s = String(g || '').toLowerCase().trim();
  if (['both', 'shared', 'common', 'overlap', 'x and y', 'x&y'].includes(s)) return 'both';
  if (s === 'x' || s === 'a' || s === v.x.toLowerCase()) return 'x';
  if (s === 'y' || s === 'b' || s === v.y.toLowerCase()) return 'y';
  return '';
}

// Root children for a tree visual: [{ label, kids: [label] }].
function treeOf(v) {
  const root = v.title.toLowerCase();
  const top = [];
  const byLabel = new Map();
  for (const it of v.items) {
    const p = it.group.toLowerCase();
    if (!p || p === root) {
      if (!byLabel.has(it.label.toLowerCase()) && top.length < 5) {
        const n = { label: it.label, kids: [] };
        top.push(n);
        byLabel.set(it.label.toLowerCase(), n);
      }
    }
  }
  for (const it of v.items) {
    const p = byLabel.get(it.group.toLowerCase());
    if (p && it.label.toLowerCase() !== it.group.toLowerCase() && p.kids.length < 4) p.kids.push(it.label);
  }
  return top;
}

// ---------------------------------------------------------------- safe expressions
// A small recursive-descent parser for plot expressions: numbers, x, + - * / ^, parentheses,
// implicit multiplication ("2x", "3(x+1)", "x sin(x)"), pi, e and common functions.
// Never uses eval or Function.
const FUNCS = {
  sin: Math.sin, cos: Math.cos, tan: Math.tan, asin: Math.asin, acos: Math.acos, atan: Math.atan,
  sinh: Math.sinh, cosh: Math.cosh, tanh: Math.tanh,
  sqrt: Math.sqrt, abs: Math.abs, exp: Math.exp, ln: Math.log, log: Math.log10, log10: Math.log10, log2: Math.log2,
  floor: Math.floor, ceil: Math.ceil, round: Math.round, sign: Math.sign,
};

export function compileExpr(src) {
  const s = String(src).toLowerCase().replace(/\s+/g, '').replace(/[−–]/g, '-').replace(/[·×]/g, '*').replace(/÷/g, '/').replace(/\*\*/g, '^').replace(/π/g, 'pi').replace(/²/g, '^2').replace(/³/g, '^3');
  if (!s || s.length > 160) throw new Error('empty');
  let i = 0;
  const peek = () => s[i];
  const eat = (c) => (s[i] === c ? (i++, true) : false);
  const startsAtom = () => /[0-9.a-z(]/.test(s[i] || '');
  function expr() {
    let f = term();
    for (;;) {
      if (eat('+')) { const a = f, b = term(); f = (x) => a(x) + b(x); }
      else if (eat('-')) { const a = f, b = term(); f = (x) => a(x) - b(x); }
      else return f;
    }
  }
  function term() {
    let f = unary();
    for (;;) {
      if (eat('*')) { const a = f, b = unary(); f = (x) => a(x) * b(x); }
      else if (eat('/')) { const a = f, b = unary(); f = (x) => a(x) / b(x); }
      else if (startsAtom()) { const a = f, b = power(); f = (x) => a(x) * b(x); } // implicit
      else return f;
    }
  }
  function unary() {
    if (eat('-')) { const a = unary(); return (x) => -a(x); }
    if (eat('+')) return unary();
    return power();
  }
  function power() {
    const base = atom();
    if (eat('^')) { const e = unary(); return (x) => Math.pow(base(x), e(x)); }
    return base;
  }
  function atom() {
    if (eat('(')) { const f = expr(); if (!eat(')')) throw new Error('paren'); return f; }
    const num = /^(\d+\.?\d*|\.\d+)(e[+-]?\d+)?/.exec(s.slice(i));
    if (num && !/^e[a-z]/.test(s.slice(i + num[1].length))) {
      i += num[0].length;
      const n = parseFloat(num[0]);
      return () => n;
    }
    const id = /^[a-z][a-z0-9]*/.exec(s.slice(i));
    if (!id) throw new Error('unexpected ' + (peek() ?? 'end'));
    // Longest known name first: "xsin" is x·sin, "pix" is pi·x.
    let name = id[0];
    const known = (n) => n === 'x' || n === 'pi' || n === 'e' || FUNCS[n];
    while (name.length > 1 && !known(name)) name = name.slice(0, -1);
    if (!known(name)) throw new Error('unknown ' + id[0]);
    i += name.length;
    if (name === 'x') return (x) => x;
    if (name === 'pi') return () => Math.PI;
    if (name === 'e') return () => Math.E;
    const fn = FUNCS[name];
    const arg = peek() === '(' ? atom() : power();
    return (x) => fn(arg(x));
  }
  const f = expr();
  if (i !== s.length) throw new Error('trailing ' + s.slice(i));
  return f;
}

// "x^2" → "x²", "2*x" → "2x", "sqrt(x)" → "√(x)" for labels.
export function prettyExpr(e) {
  return String(e)
    .replace(/\s*\*\s*(?=[a-zπ(])/gi, '')
    .replace(/\s*\*\s*/g, '·')
    .replace(/\^2(?![\d.])/g, '²').replace(/\^3(?![\d.])/g, '³')
    .replace(/(?<![a-z])sqrt\b/g, '√').replace(/√\(([a-z]|\d+(?:\.\d+)?)\)/g, '√$1').replace(/\bpi\b/g, 'π')
    .replace(/\s*([+\-=])\s*/g, ' $1 ').replace(/^ - /, '−').replace(/\( - /g, '(−').replace(/ - /g, ' − ')
    .trim();
}

// ---------------------------------------------------------------- plot markers
// { label, value, group } on a plot: point / hole / tangent / asymptote take one x ("1", "pi/2"),
// secant / area take two ("0 to 2").
export const MARKER_GROUPS = ['point', 'hole', 'tangent', 'secant', 'area', 'asymptote'];
const MAX_MARKERS = 4;
const MARKER_ALIASES = { dot: 'point', open: 'hole', limit: 'hole', removable: 'hole', slope: 'tangent', shade: 'area', shaded: 'area', integral: 'area', vertical: 'asymptote', va: 'asymptote' };

function markerGroup(g) {
  const s = String(g || '').toLowerCase().trim();
  return MARKER_GROUPS.includes(s) ? s : MARKER_ALIASES[s] || '';
}

// A constant expression's value ("pi/2" → 1.5707…), NaN when it isn't one.
function constOf(s) {
  try {
    const f = compileExpr(String(s).replace(/∞/g, 'inf'));
    const a = f(0.37), b = f(1.91);
    return isFinite(a) && a === b ? a : NaN;
  } catch { return NaN; }
}

// The x (or [a, b]) a marker sits at, or null.
function markerAt(m) {
  if (m.group === 'secant' || m.group === 'area') return parseRange(m.value);
  const a = constOf(m.value);
  return isFinite(a) ? [a] : null;
}

// ---------------------------------------------------------------- numeric helpers
const near = (a, b, tol = 1e-3) => (a === b) || (isFinite(a) && isFinite(b) && Math.abs(a - b) <= tol * Math.max(1, Math.abs(a), Math.abs(b)));

// One side of a limit at finite a: a number, ±Infinity, or NaN when it doesn't settle.
function sideLimit(f, a, dir) {
  const s = Math.max(1, Math.abs(a));
  const y1 = f(a + dir * 1e-4 * s), y2 = f(a + dir * 1e-7 * s);
  if (!isFinite(y1) || !isFinite(y2)) return NaN;
  if (Math.abs(y2 - y1) <= 1e-3 * Math.max(1, Math.abs(y2))) return Math.abs(y2) < 1e-9 ? 0 : y2;
  if (Math.abs(y2) > 1e5 && Math.abs(y2) > 10 * Math.abs(y1) && Math.sign(y1) === Math.sign(y2)) return Math.sign(y2) * Infinity;
  return NaN;
}

// lim f(x) as x → a (a may be ±Infinity): a number, ±Infinity, or NaN when it doesn't exist.
export function limitOf(f, a) {
  if (a === Infinity || a === -Infinity) {
    const s = Math.sign(a);
    const y1 = f(s * 1e6), y2 = f(s * 1e8);
    if (!isFinite(y1) || !isFinite(y2)) return NaN;
    if (Math.abs(y2 - y1) <= 1e-3 * Math.max(1, Math.abs(y2))) return Math.abs(y2) < 1e-6 ? 0 : y2;
    if (Math.abs(y2) > 1e3 && Math.abs(y2) > 5 * Math.abs(y1) && Math.sign(y1) === Math.sign(y2)) return Math.sign(y2) * Infinity;
    return NaN;
  }
  const l = sideLimit(f, a, -1), r = sideLimit(f, a, 1);
  if (near(l, r)) return isFinite(l) ? (l + r) / 2 : l;
  return NaN;
}

// Slope by central difference.
function slopeAt(f, a) {
  const h = 1e-5 * Math.max(1, Math.abs(a));
  const m = (f(a + h) - f(a - h)) / (2 * h);
  return Math.abs(m) < 1e-9 ? 0 : m;
}

// f(a), or its limit when f(a) itself is undefined (a hole).
function valueAt(f, a) {
  const y = f(a);
  return isFinite(y) ? y : limitOf(f, a);
}

// Simpson's rule; NaN when the curve isn't finite on [a, b].
function integrate(f, a, b, n = 400) {
  const h = (b - a) / n;
  let s = 0;
  for (let k = 0; k <= n; k++) {
    const y = f(a + k * h);
    if (!isFinite(y)) return NaN;
    s += y * (k === 0 || k === n ? 1 : k % 2 ? 4 : 2);
  }
  return s * h / 3;
}

// A vertical asymptote at c: |f| blows up on both sides.
function isPole(f, c) {
  const s = Math.max(1, Math.abs(c));
  for (const dir of [-1, 1]) {
    const near1 = Math.abs(f(c + dir * 1e-7 * s)), far = Math.abs(f(c + dir * 1e-3 * s));
    if (!(near1 > 1e5) || !(near1 > 100 * far)) return false;
  }
  return true;
}

// Poles inside (lo, hi), checked at whole numbers and multiples of π/2 (where card functions have them).
function polesIn(f, lo, hi) {
  const out = [];
  const cands = new Set();
  for (let k = Math.ceil(lo); k <= Math.floor(hi) && cands.size < 60; k++) cands.add(k);
  for (let k = Math.ceil(lo / (Math.PI / 2)); k * Math.PI / 2 <= hi && cands.size < 120; k++) cands.add(k * Math.PI / 2);
  for (const c of [...cands].sort((a, b) => a - b)) {
    if (c > lo + (hi - lo) * 0.02 && c < hi - (hi - lo) * 0.02 && isPole(f, c)) out.push(c);
  }
  return out;
}

// "-3 to 3", "-2pi..2pi", "[0, 10]" → [lo, hi]. Each end may be a constant expression.
function parseRange(r) {
  const t = String(r || '').replace(/[\[\]()]/g, ' ').replace(/[−]/g, '-').trim();
  const parts = t.split(/\s*(?:\.\.\.?|\bto\b|,|…|–|—|;|\s-\s)\s*/i).filter(Boolean);
  if (parts.length !== 2) return null;
  let a, b;
  try { a = compileExpr(parts[0])(0); b = compileExpr(parts[1])(0); } catch { return null; }
  return isFinite(a) && isFinite(b) && b > a ? [a, b] : null;
}

// ---------------------------------------------------------------- drawing helpers
const W = 400;
const PALETTE = ['#0a84ff', '#ff9f0a', '#30b0c7', '#34c759', '#8e8e93', '#ffcc00'];
const FONT = '-apple-system, BlinkMacSystemFont, &quot;SF Pro Text&quot;, &quot;Segoe UI&quot;, Roboto, &quot;Noto Sans&quot;, sans-serif';
const r1 = (n) => Math.round(n * 10) / 10;

function charW(ch) {
  if (/[ᄀ-ᇿ⺀-鿿가-힯豈-﫿＀-￯]/.test(ch)) return 1;
  if (/[ilj.,'!|:;()[\]\s]/.test(ch)) return 0.3;
  if (/[mwMW@%]/.test(ch)) return 0.86;
  if (/[A-Z0-9]/.test(ch)) return 0.64;
  return 0.54;
}
export function textWidth(s, size) {
  let w = 0;
  for (const ch of String(s)) w += charW(ch);
  return w * size;
}

// Greedy word wrap to `maxW`; the last allowed line ends in "…" when text is cut.
export function wrapText(s, maxW, size, maxLines = 3) {
  const words = String(s).split(/\s+/).filter(Boolean);
  const lines = [];
  let cur = '';
  for (let w of words) {
    // A single word wider than the line is cut into pieces.
    while (textWidth(w, size) > maxW * 1.15) {
      let k = w.length;
      while (k > 1 && textWidth((cur ? cur + ' ' : '') + w.slice(0, k), size) > maxW) k--;
      if (k <= 1 && cur) { lines.push(cur); cur = ''; continue; }
      lines.push((cur ? cur + ' ' : '') + w.slice(0, k));
      cur = '';
      w = w.slice(k);
    }
    const next = cur ? cur + ' ' + w : w;
    if (textWidth(next, size) <= maxW) cur = next;
    else { if (cur) lines.push(cur); cur = w; }
  }
  if (cur) lines.push(cur);
  if (lines.length > maxLines) {
    const kept = lines.slice(0, maxLines);
    let last = kept[maxLines - 1];
    while (last.length > 1 && textWidth(last + '…', size) > maxW) last = last.slice(0, -1);
    kept[maxLines - 1] = last.replace(/\s+$/, '') + '…';
    return kept;
  }
  return lines.length ? lines : [''];
}

// <text> with one <tspan> per line. y is the first baseline.
function text(lines, x, y, { size = 13, weight = 400, anchor = 'start', lh = 1.3, op = 1, cls = '', fill = 'currentColor', tab = false } = {}) {
  const ls = Array.isArray(lines) ? lines : [lines];
  const attrs = `x="${r1(x)}" y="${r1(y)}" font-size="${size}"${weight !== 400 ? ` font-weight="${weight}"` : ''}${anchor !== 'start' ? ` text-anchor="${anchor}"` : ''} fill="${fill}"${op < 1 ? ` fill-opacity="${op}"` : ''}${cls ? ` class="${cls}"` : ''}${tab ? ' style="font-variant-numeric:tabular-nums"' : ''}`;
  if (ls.length === 1) return `<text ${attrs}>${escapeHtml(ls[0])}</text>`;
  return `<text ${attrs}>${ls.map((l, k) => `<tspan x="${r1(x)}"${k ? ` dy="${r1(size * lh)}"` : ''}>${escapeHtml(l)}</tspan>`).join('')}</text>`;
}

function color(i) { return PALETTE[i % PALETTE.length]; }
// The first series takes the card's accent (cdv-a / cdv-as); the rest use fixed colours.
function fillAttr(i, op = 1) { return `fill="${color(i)}"${op < 1 ? ` fill-opacity="${op}"` : ''}${i === 0 ? ' class="cdv-a"' : ''}`; }
function strokeAttr(i, op = 1) { return `stroke="${color(i)}"${op < 1 ? ` stroke-opacity="${op}"` : ''}${i === 0 ? ' class="cdv-as"' : ''}`; }

function arrowHead(x, y, angle, size = 7, i = 0) {
  const a1 = angle + Math.PI * 0.82, a2 = angle - Math.PI * 0.82;
  const p = (a) => `${r1(x + Math.cos(a) * size)},${r1(y + Math.sin(a) * size)}`;
  return `<path d="M${r1(x)},${r1(y)} L${p(a1)} L${p(a2)} Z" ${fillAttr(i)}/>`;
}

function svg(h, body, label) {
  return `<svg class="cd-viz" viewBox="0 0 ${W} ${Math.ceil(h)}" width="100%" role="img" aria-label="${escapeHtml(label)}" xmlns="http://www.w3.org/2000/svg" style="display:block;max-width:480px;height:auto;margin:0 auto;overflow:visible;font-family:${FONT}"><title>${escapeHtml(label)}</title>${body}</svg>`;
}

// Nice round tick values covering [lo, hi].
function ticks(lo, hi, count = 5) {
  if (!(hi > lo)) { hi = lo + 1; }
  const span = hi - lo;
  const raw = span / Math.max(1, count - 1);
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = [1, 2, 2.5, 5, 10].map((k) => k * mag).find((s) => span / s <= count) || 10 * mag;
  const start = Math.floor(lo / step) * step;
  const end = Math.ceil(hi / step) * step;
  const out = [];
  for (let v = start; v <= end + step * 1e-9; v += step) out.push(Math.abs(v) < step * 1e-9 ? 0 : +v.toPrecision(12));
  return out;
}

// An x value for a label: multiples of π/2 as such (−3π/2), other values as numbers.
function fmtX(a) {
  const k = Math.round(a / (Math.PI / 2));
  if (k && Math.abs(a - k * Math.PI / 2) < 1e-6 && Math.abs(a - Math.round(a)) > 1e-6) {
    const [n, d] = k % 2 ? [k, 2] : [k / 2, 1];
    const num = n === 1 ? 'π' : n === -1 ? '−π' : `${n < 0 ? '−' : ''}${Math.abs(n)}π`;
    return d === 2 ? `${num}/2` : num;
  }
  return fmtNum(a).replace(/^-/, '−');
}

function fmtNum(n) {
  const a = Math.abs(n);
  if (a >= 1e9) return +(n / 1e9).toPrecision(3) + 'B';
  if (a >= 1e6) return +(n / 1e6).toPrecision(3) + 'M';
  if (a >= 1e4) return +(n / 1e3).toPrecision(3) + 'k';
  if (a >= 100) return String(Math.round(n));
  return String(+n.toPrecision(3));
}

// A common unit across values: "%" when every value ends in %, etc.
function unitOf(items) {
  const units = items.map((it) => /-?\d[\d.,]*\s*(.*)$/.exec(it.value)?.[1]?.trim() || '');
  return units.every((u) => u === units[0]) ? units[0] : '';
}

// ---------------------------------------------------------------- the kinds
function drawBar(v) {
  const items = v.items.map((it) => ({ ...it, n: parseNum(it.value) }));
  const labelSize = 13;
  const labelW = Math.min(132, Math.max(...items.map((it) => Math.min(132, textWidth(it.label, labelSize)))) + 4);
  const valW = Math.min(90, Math.max(...items.map((it) => textWidth(it.value, 12.5))) + 10);
  const x0 = labelW + 12, x1 = W - valW;
  const lo = Math.min(0, ...items.map((it) => it.n)), hi = Math.max(0, ...items.map((it) => it.n));
  const sx = (n) => x0 + (n - lo) / ((hi - lo) || 1) * (x1 - x0);
  const zero = sx(0);
  const rows = items.map((it) => ({ ...it, lines: wrapText(it.label, labelW, labelSize, 2) }));
  let y = 4;
  let body = '';
  const max = Math.max(...items.map((it) => it.n));
  for (const it of rows) {
    const rowH = Math.max(30, it.lines.length * 16 + 12);
    const cy = y + rowH / 2;
    body += text(it.lines, labelW, cy + 4.5 - (it.lines.length - 1) * 8, { size: labelSize, anchor: 'end', lh: 1.25 });
    const xa = Math.min(zero, sx(it.n)), xb = Math.max(zero, sx(it.n));
    body += `<rect x="${r1(xa)}" y="${r1(cy - 9)}" width="${r1(Math.max(2, xb - xa))}" height="18" rx="5" ${fillAttr(0, it.n === max ? 1 : 0.55)}/>`;
    const neg = it.n < 0;
    body += text(it.value, neg ? xa - 6 : xb + 6, cy + 4.5, { size: 12.5, weight: 600, anchor: neg ? 'end' : 'start', op: 0.75, tab: true });
    y += rowH;
  }
  if (lo < 0) body = `<line x1="${r1(zero)}" x2="${r1(zero)}" y1="2" y2="${r1(y)}" stroke="currentColor" stroke-opacity=".3"/>` + body;
  return { h: y + 4, body };
}

function drawParts(v) {
  const items = v.items.map((it) => ({ ...it, n: parseNum(it.value) }));
  const total = items.reduce((a, it) => a + it.n, 0);
  const pct = items.every((it) => /%\s*$/.test(it.value));
  const cx = 96, cy = 96, r = 70, sw = 24;
  const C = 2 * Math.PI * r;
  let at = 0;
  let body = `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="currentColor" stroke-opacity=".08" stroke-width="${sw}"/>`;
  items.forEach((it, i) => {
    const len = it.n / total * C;
    const gap = items.length > 1 ? Math.min(2.5, len * 0.3) : 0;
    body += `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" ${strokeAttr(i)} stroke-width="${sw}" stroke-dasharray="${r1(Math.max(0.1, len - gap))} ${r1(C)}" stroke-dashoffset="${r1(-at)}" transform="rotate(-90 ${cx} ${cy})"/>`;
    at += len;
  });
  const share = (it) => (pct ? it.value.replace(/\s+/g, '') : Math.round(it.n / total * 100) + '%');
  const top = items.reduce((a, b) => (b.n > a.n ? b : a));
  body += text(share(top), cx, cy + 3, { size: 22, weight: 650, anchor: 'middle', tab: true });
  body += text(wrapText(top.label, 84, 11.5, 2), cx, cy + 20, { size: 11.5, anchor: 'middle', op: 0.6, lh: 1.2 });
  // legend
  const lx = 210;
  const rowsH = items.map((it) => wrapText(it.label, 128, 13, 2).length * 16 + 10);
  const legendH = rowsH.reduce((a, b) => a + b, 0);
  let y = Math.max(4, cy - legendH / 2);
  items.forEach((it, i) => {
    const lines = wrapText(it.label, 128, 13, 2);
    body += `<rect x="${lx}" y="${r1(y + 4)}" width="10" height="10" rx="3" ${fillAttr(i)}/>`;
    body += text(lines, lx + 18, y + 13.5, { size: 13, lh: 1.23 });
    body += text(share(it), W - 4, y + 13.5, { size: 13, weight: 600, anchor: 'end', tab: true });
    y += rowsH[items.indexOf(it)];
  });
  return { h: Math.max(cy * 2, y) + 2, body };
}

// Shared frame for line charts and plots: grid, tick labels, axis names.
function frame({ xlo, xhi, ylo, yhi, xTicks, yTicks, xLabels, xTitle, yTitle, legend, zeroAxes }) {
  const L = 46, R = W - 12;
  let T = yTitle ? 26 : 12;
  if (legend?.length > 1) T += 20;
  const B = 188 + T;
  const sx = (x) => L + (x - xlo) / ((xhi - xlo) || 1) * (R - L);
  const sy = (y) => B - (y - ylo) / ((yhi - ylo) || 1) * (B - T);
  let body = '';
  if (legend?.length > 1) {
    let lx = L;
    legend.forEach((name, i) => {
      body += `<rect x="${r1(lx)}" y="4" width="14" height="4" rx="2" ${fillAttr(i)}/>`;
      body += text(name, lx + 20, 10.5, { size: 12, op: 0.8 });
      lx += 20 + textWidth(name, 12) + 18;
    });
  }
  if (yTitle) body += text(yTitle, L - 40, T - 12, { size: 12, weight: 600, op: 0.62 });
  for (const t of yTicks) {
    const y = sy(t);
    const axis = zeroAxes && t === 0;
    body += `<line x1="${L}" x2="${R}" y1="${r1(y)}" y2="${r1(y)}" stroke="currentColor" stroke-opacity="${axis ? 0.45 : 0.1}"${axis ? ' stroke-width="1.2"' : ''}/>`;
    body += text(fmtNum(t), L - 8, y + 4, { size: 11.5, anchor: 'end', op: 0.55, tab: true });
  }
  if (xLabels) {
    const every = Math.ceil(xLabels.length / 7);
    xLabels.forEach((lab, k) => {
      if (k % every && k !== xLabels.length - 1) return;
      body += text(wrapText(lab, Math.max(40, (R - L) / Math.min(7, xLabels.length) - 4), 11.5, 1), sx(k), B + 17, { size: 11.5, anchor: 'middle', op: 0.55, tab: true });
    });
  } else {
    for (const t of xTicks) {
      const x = sx(t);
      const axis = zeroAxes && t === 0;
      body += `<line x1="${r1(x)}" x2="${r1(x)}" y1="${T}" y2="${B}" stroke="currentColor" stroke-opacity="${axis ? 0.45 : 0.06}"${axis ? ' stroke-width="1.2"' : ''}/>`;
      body += text(fmtNum(t), x, B + 17, { size: 11.5, anchor: 'middle', op: 0.55, tab: true });
    }
  }
  if (!zeroAxes || !yTicks.includes(0)) body += `<line x1="${L}" x2="${R}" y1="${r1(B)}" y2="${r1(B)}" stroke="currentColor" stroke-opacity=".35"/>`;
  let h = B + 24;
  if (xTitle) { body += text(xTitle, (L + R) / 2, B + 38, { size: 12, weight: 600, anchor: 'middle', op: 0.62 }); h = B + 44; }
  return { body, sx, sy, L, R, T, B, h };
}

function drawLine(v) {
  const series = groupBy(v.items).filter((s) => s.items.length >= 2).slice(0, 3);
  const xsNumeric = series.every((s) => s.items.every((it) => /^\s*-?[\d.,]+\s*$/.test(it.label) || /^\s*-?\d[\d.,]*\s*[a-z%°]{0,4}\s*$/i.test(it.label)));
  const all = series.flatMap((s) => s.items.map((it) => parseNum(it.value)));
  let ylo = Math.min(...all), yhi = Math.max(...all);
  if (ylo > 0 && ylo < (yhi - ylo) * 0.6) ylo = 0;
  const yTicks = ticks(ylo, yhi, 5);
  let f;
  let points;
  if (xsNumeric) {
    const xs = series.flatMap((s) => s.items.map((it) => parseNum(it.label)));
    const xTicks = ticks(Math.min(...xs), Math.max(...xs), 6);
    f = frame({ xlo: Math.min(...xs), xhi: Math.max(...xs), ylo: yTicks[0], yhi: yTicks[yTicks.length - 1], xTicks: xTicks.filter((t) => t >= Math.min(...xs) && t <= Math.max(...xs)), yTicks, xTitle: v.x, yTitle: v.y, legend: series.map((s) => s.name) });
    points = series.map((s) => s.items.map((it) => [f.sx(parseNum(it.label)), f.sy(parseNum(it.value))]).sort((a, b) => a[0] - b[0]));
  } else {
    const labels = [];
    for (const s of series) for (const it of s.items) if (!labels.includes(it.label)) labels.push(it.label);
    f = frame({ xlo: 0, xhi: labels.length - 1, ylo: yTicks[0], yhi: yTicks[yTicks.length - 1], yTicks, xLabels: labels, xTitle: v.x, yTitle: v.y, legend: series.map((s) => s.name) });
    points = series.map((s) => s.items.map((it) => [f.sx(labels.indexOf(it.label)), f.sy(parseNum(it.value))]));
  }
  let body = f.body;
  points.forEach((pts, i) => {
    if (series.length === 1) {
      body += `<path d="M${r1(pts[0][0])},${r1(f.B)} ${pts.map((p) => `L${r1(p[0])},${r1(p[1])}`).join(' ')} L${r1(pts[pts.length - 1][0])},${r1(f.B)} Z" ${fillAttr(0, 0.1)}/>`;
    }
    body += `<path d="${pts.map((p, k) => `${k ? 'L' : 'M'}${r1(p[0])},${r1(p[1])}`).join(' ')}" fill="none" ${strokeAttr(i)} stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>`;
    if (pts.length <= 12) for (const p of pts) body += `<circle cx="${r1(p[0])}" cy="${r1(p[1])}" r="3.2" ${fillAttr(i)}/>`;
  });
  return { h: f.h, body };
}

function drawPlot(v) {
  const exprs = v.expr.split(';').map((e) => e.trim()).filter(Boolean).slice(0, 3);
  const fns = exprs.map(compileExpr);
  const sample = (lo, hi) => {
    const n = 240;
    return fns.map((fn) => Array.from({ length: n + 1 }, (_, k) => { const x = lo + (hi - lo) * k / n; const y = fn(x); return [x, isFinite(y) ? y : NaN]; }));
  };
  const f0 = fns[0];
  const given = (v.items || []).map((m) => ({ ...m, group: markerGroup(m.group) })).filter((m) => m.group).map((m) => ({ ...m, at: markerAt(m) })).filter((m) => m.at).slice(0, MAX_MARKERS);
  let range = parseRange(v.range);
  if (!range && given.length) {
    const xs = given.flatMap((m) => m.at);
    range = [Math.min(...xs) - 3, Math.max(...xs) + 3];
  }
  const explicit = !!range;
  range = range || [-5, 5];
  let data = sample(...range);
  if (!explicit && data.flat().filter((p) => isNaN(p[1])).length > data.flat().length / 3) { range = [0, 10]; data = sample(...range); }
  const ys = data.flat().map((p) => p[1]).filter((y) => isFinite(y)).sort((a, b) => a - b);
  if (!ys.length) return null;
  // Markers inside the range, with the points they mark.
  const inside = (x) => x >= range[0] - 1e-9 && x <= range[1] + 1e-9;
  const marks = given.filter((m) => m.at.every(inside)).map((m) => {
    const [a, b] = m.at;
    const out = { ...m, a, b };
    if (m.group === 'hole') out.y = limitOf(f0, a);
    else if (m.group === 'point' || m.group === 'tangent') out.y = valueAt(f0, a);
    if (m.group === 'tangent') out.m = slopeAt(f0, a);
    if (m.group === 'secant') { out.ya = valueAt(f0, a); out.yb = valueAt(f0, b); }
    if (m.group === 'area') out.area = integrate(f0, a, b);
    return out;
  }).filter((m) => {
    if (m.group === 'asymptote' || m.group === 'area') return true;
    if (m.group === 'secant') return isFinite(m.ya) && isFinite(m.yb) && m.b > m.a;
    return isFinite(m.y) && (m.group !== 'tangent' || isFinite(m.m));
  });
  // Ignore runaway values near asymptotes: use the 3rd–97th percentile, then widen a little.
  // Near a pole even that is mostly tail (3/x² reaches 370 there), so use the middle 80%.
  const q = (p) => ys[Math.min(ys.length - 1, Math.max(0, Math.round((ys.length - 1) * p)))];
  let ylo = q(0.03), yhi = q(0.97);
  if (yhi - ylo > 4 * (q(0.9) - q(0.1)) && q(0.9) > q(0.1)) { const w = q(0.9) - q(0.1); ylo = Math.max(ylo, q(0.1) - w * 0.5); yhi = Math.min(yhi, q(0.9) + w * 0.5); }
  // The marked points must be on the chart.
  const markYs = marks.flatMap((m) => (m.group === 'secant' ? [m.ya, m.yb] : m.group === 'area' ? [0] : m.group === 'asymptote' ? [] : [m.y]));
  for (const y of markYs) { ylo = Math.min(ylo, y); yhi = Math.max(yhi, y); }
  if (!(yhi > ylo)) { ylo -= 1; yhi += 1; }
  const pad = (yhi - ylo) * 0.08;
  ylo -= pad; yhi += pad;
  if (ylo > 0 && ylo < (yhi - ylo) * 0.5) ylo = 0;
  if (yhi < 0 && -yhi < (yhi - ylo) * 0.5) yhi = 0;
  const yTicks = ticks(ylo, yhi, 5);
  const xTicks = ticks(range[0], range[1], 7).filter((t) => t >= range[0] - 1e-9 && t <= range[1] + 1e-9);
  const legend = exprs.map((e) => 'y = ' + prettyExpr(e));
  const f = frame({ xlo: range[0], xhi: range[1], ylo: yTicks[0], yhi: yTicks[yTicks.length - 1], xTicks, yTicks, xTitle: v.x || 'x', yTitle: v.y || '', legend, zeroAxes: true });
  let curves = '';
  const top = f.T - 2, bottom = f.B + 2;
  const H = f.B - f.T;
  const cy = (y) => Math.max(top - 400, Math.min(bottom + 400, f.sy(y)));
  const holesPx = marks.filter((m) => m.group === 'hole').map((m) => f.sx(m.a));
  // Shaded areas go under the curves.
  for (const m of marks.filter((mk) => mk.group === 'area')) {
    const base = Math.max(f.T, Math.min(f.B, f.sy(0)));
    const n = 80;
    let d = `M${r1(f.sx(m.a))},${r1(base)}`;
    for (let k = 0; k <= n; k++) {
      const x = m.a + (m.b - m.a) * k / n;
      const y = f0(x);
      d += ` L${r1(f.sx(x))},${r1(isFinite(y) ? Math.max(f.T - 4, Math.min(f.B + 4, f.sy(y))) : base)}`;
    }
    d += ` L${r1(f.sx(m.b))},${r1(base)} Z`;
    curves += `<path d="${d}" ${fillAttr(0, 0.18)}/>`;
  }
  data.forEach((pts, i) => {
    let d = '';
    let pen = false;
    let prevY = null, prevX = null, prevV = null;
    for (const [x, y] of pts) {
      // Leave a gap where an open circle marks a hole.
      if (i === 0 && holesPx.some((hx) => Math.abs(f.sx(x) - hx) < 5)) { pen = false; prevY = null; continue; }
      const py = f.sy(y);
      // A jump: a step much taller than the plot, or a pole between two samples (the value
      // halfway is bigger than both ends), so no vertical line is drawn through it.
      let jump = prevY != null && Math.abs(py - prevY) > H * 0.9;
      if (!jump && prevY != null && isFinite(y) && Math.abs(py - prevY) > H * 0.2) {
        const mid = fns[i]((x + prevX) / 2);
        jump = !isFinite(mid) || Math.abs(mid) > 2 * Math.max(Math.abs(y), Math.abs(prevV));
      }
      if (!isFinite(y) || py < top - 400 || py > bottom + 400 || jump) {
        pen = false; prevY = isFinite(y) ? py : null; prevX = x; prevV = y;
        if (!jump || !isFinite(y) || py < top - 400 || py > bottom + 400) continue;
      }
      d += `${pen ? 'L' : 'M'}${r1(f.sx(x))},${r1(Math.max(top - 400, Math.min(bottom + 400, py)))}`;
      pen = true;
      prevY = py; prevX = x; prevV = y;
    }
    curves += `<path d="${d}" fill="none" ${strokeAttr(i)} stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>`;
  });
  // Lines that belong to markers (clipped with the curves).
  const span = range[1] - range[0];
  const dashed = (x1, y1, x2, y2) => `<line x1="${r1(f.sx(x1))}" y1="${r1(cy(y1))}" x2="${r1(f.sx(x2))}" y2="${r1(cy(y2))}" ${strokeAttr(0)} stroke-width="1.6" stroke-dasharray="6 4" stroke-linecap="round"/>`;
  for (const m of marks) {
    if (m.group === 'tangent') {
      const w = span * 0.2;
      curves += dashed(m.a - w, m.y - m.m * w, m.a + w, m.y + m.m * w);
    } else if (m.group === 'secant') {
      const k = (m.yb - m.ya) / (m.b - m.a), e = (m.b - m.a) * 0.25;
      curves += dashed(m.a - e, m.ya - k * e, m.b + e, m.yb + k * e);
    } else if (m.group === 'asymptote') {
      curves += `<line x1="${r1(f.sx(m.a))}" y1="${f.T}" x2="${r1(f.sx(m.a))}" y2="${f.B}" stroke="currentColor" stroke-opacity=".5" stroke-width="1.2" stroke-dasharray="4 4"/>`;
    }
  }
  // Clip the curves to the plot area without ids (several cards share a page): a nested
  // <svg> viewport clips its content.
  let body = f.body + `<svg x="${f.L}" y="${f.T}" width="${f.R - f.L}" height="${f.B - f.T}" viewBox="${f.L} ${f.T} ${f.R - f.L} ${f.B - f.T}" overflow="hidden">${curves}</svg>`;
  // Pixels of every curve, to keep labels off them.
  const curvePx = data.flatMap((pts) => pts.filter((p) => isFinite(p[1])).map((p) => [f.sx(p[0]), f.sy(p[1])]));
  const hits = (x0, y0, x1, y1) => curvePx.filter(([x, y]) => x >= x0 && x <= x1 && y >= y0 && y <= y1).length;
  let lbox = null; // the legend's box, kept clear of labels
  if (exprs.length === 1) {
    // Top right, unless the curves run through there and another corner is clearer.
    const lw = textWidth(legend[0], 13);
    const corners = [[f.R - 4 - lw, f.T + 15], [f.L + 8, f.T + 15], [f.R - 4 - lw, f.B - 8], [f.L + 8, f.B - 8]]
      .map(([x0, y], k) => ({ x0, y, cost: hits(x0 - 4, y - 14, x0 + lw + 4, y + 5) * 4 + k }));
    const c = corners.reduce((a, b) => (b.cost < a.cost ? b : a));
    const right = c.x0 > f.L + 8;
    body += text(legend[0], right ? f.R - 4 : c.x0, c.y, { size: 13, weight: 600, anchor: right ? 'end' : 'start', cls: 'cdv-a', fill: color(0) });
    lbox = [c.x0 - 6, c.y - 16, c.x0 + lw + 6, c.y + 6];
  }
  const onLegend = (x0, y0, x1, y1) => !!lbox && x1 > lbox[0] && x0 < lbox[2] && y1 > lbox[1] && y0 < lbox[3];
  // Dots, open circles and labels sit on top, unclipped. A label takes the corner around its
  // point that the curves (and the legend) leave most free.
  const label = (s, x, y) => {
    const tw = textWidth(s, 12);
    const spots = [
      [x + 8, y - 9, 'start'], [x - 8, y - 9, 'end'], [x + 8, y + 19, 'start'], [x - 8, y + 19, 'end'],
      [x + 12, y + 4, 'start'], [x - 12, y + 4, 'end'],
      [x + 18, y - 18, 'start'], [x - 18, y - 18, 'end'], [x + 18, y + 28, 'start'], [x - 18, y + 28, 'end'],
    ].map(([lx, ly, anchor]) => {
      const left = anchor === 'end' ? lx - tw : lx;
      let cost = hits(left - 2, ly - 12, left + tw + 2, ly + 3);
      if (left < f.L || left + tw > f.R || ly - 11 < f.T || ly > f.B - 2) cost += 1000;
      if (onLegend(left, ly - 12, left + tw, ly + 3)) cost += 500;
      return { lx, ly, anchor, cost };
    });
    const best = spots.reduce((a, b) => (b.cost < a.cost ? b : a));
    return text(s, best.lx, best.ly, { size: 12, weight: 600, anchor: best.anchor, tab: true });
  };
  const onPlot = (y) => isFinite(y) && f.sy(y) >= f.T - 1 && f.sy(y) <= f.B + 1;
  for (const m of marks) {
    const x = f.sx(m.a);
    if (m.group === 'point' && onPlot(m.y)) {
      body += `<circle cx="${r1(x)}" cy="${r1(f.sy(m.y))}" r="4" ${fillAttr(0)}/>`;
      body += label(m.label || `(${fmtNum(m.a)}, ${fmtNum(m.y)})`, x, f.sy(m.y));
    } else if (m.group === 'hole' && onPlot(m.y)) {
      body += `<circle cx="${r1(x)}" cy="${r1(f.sy(m.y))}" r="4.5" fill="none" ${strokeAttr(0)} stroke-width="2"/>`;
      body += label(m.label || `limit ${fmtNum(m.y)}`, x, f.sy(m.y));
    } else if (m.group === 'tangent' && onPlot(m.y)) {
      body += `<circle cx="${r1(x)}" cy="${r1(f.sy(m.y))}" r="4" ${fillAttr(0)}/>`;
      body += label(m.label || `slope ${fmtNum(m.m)}`, x, f.sy(m.y));
    } else if (m.group === 'secant') {
      for (const [px, py] of [[m.a, m.ya], [m.b, m.yb]]) if (onPlot(py)) body += `<circle cx="${r1(f.sx(px))}" cy="${r1(f.sy(py))}" r="3.5" ${fillAttr(0)}/>`;
      const mx = (m.a + m.b) / 2, my = (m.ya + m.yb) / 2;
      if (onPlot(my)) body += label(m.label || `slope ${fmtNum((m.yb - m.ya) / (m.b - m.a))}`, f.sx(mx), f.sy(my));
    } else if (m.group === 'area') {
      const s = m.label || (isFinite(m.area) ? `area ≈ ${fmtNum(m.area)}` : '');
      const mx = (m.a + m.b) / 2, ym = f0(mx);
      const base = Math.max(f.T, Math.min(f.B, f.sy(0)));
      const at = isFinite(ym) ? Math.max(f.T, Math.min(f.B, f.sy(ym))) : base;
      let yy;
      if (Math.abs(base - at) > 36) yy = (at + base) / 2 + 4; // room inside the shaded area
      else {
        // A thin area: above (or below) the curve over [a, b].
        const ysPx = Array.from({ length: 21 }, (_, k) => f0(m.a + (m.b - m.a) * k / 20)).filter(isFinite).map((y) => f.sy(y));
        yy = at <= base ? Math.max(f.T + 14, Math.min(...ysPx) - 8) : Math.min(f.B - 4, Math.max(...ysPx) + 18);
      }
      if (s) body += text(s, f.sx(mx), yy, { size: 12, weight: 600, anchor: 'middle', tab: true });
    } else if (m.group === 'asymptote') {
      // Several asymptotes (tan x) read fine without a label each.
      if (!m.label && marks.filter((k) => k.group === 'asymptote').length > 2) continue;
      const s = m.label || `x = ${fmtX(m.a)}`;
      const tw = textWidth(s, 12);
      // The side and height (top or bottom of the plot) the curves leave most free.
      const spots = [];
      for (const ly of [f.T + 14, f.B - 6]) for (const right of [true, false]) {
        const left = right ? x + 6 : x - 6 - tw;
        let cost = hits(left - 2, ly - 12, left + tw + 2, ly + 3);
        if (left < f.L || left + tw > f.R) cost += 1000;
        if (onLegend(left, ly - 12, left + tw, ly + 3)) cost += 500;
        spots.push({ ly, right, cost });
      }
      const best = spots.reduce((a, b) => (b.cost < a.cost ? b : a));
      body += text(s, best.right ? x + 6 : x - 6, best.ly, { size: 12, weight: 600, anchor: best.right ? 'start' : 'end', op: 0.7, tab: true });
    }
  }
  return { h: f.h, body };
}

function box(x, y, w, h, { accent = false, rx = 10 } = {}) {
  return accent
    ? `<rect x="${r1(x)}" y="${r1(y)}" width="${r1(w)}" height="${r1(h)}" rx="${rx}" ${fillAttr(0, 0.12)}/><rect x="${r1(x + 0.5)}" y="${r1(y + 0.5)}" width="${r1(w - 1)}" height="${r1(h - 1)}" rx="${rx}" fill="none" ${strokeAttr(0, 0.45)}/>`
    : `<rect x="${r1(x)}" y="${r1(y)}" width="${r1(w)}" height="${r1(h)}" rx="${rx}" fill="currentColor" fill-opacity=".05"/><rect x="${r1(x + 0.5)}" y="${r1(y + 0.5)}" width="${r1(w - 1)}" height="${r1(h - 1)}" rx="${rx}" fill="none" stroke="currentColor" stroke-opacity=".16"/>`;
}

function drawFlow(v) {
  const n = v.items.length;
  const gap = 26;
  const colW = (W - gap * (n - 1)) / n;
  const across = n <= 4 && !v.items.some((it) => it.value) && v.items.every((it) => wrapText(it.label, colW - 14, 13.5, 4).length <= 3);
  let body = '';
  if (across) {
    const lines = v.items.map((it) => wrapText(it.label, colW - 14, 13.5, 3));
    const h = Math.max(...lines.map((l) => l.length)) * 17 + 26;
    v.items.forEach((it, i) => {
      const x = i * (colW + gap);
      body += box(x, 2, colW, h, { accent: i === n - 1 });
      body += text(lines[i], x + colW / 2, 2 + h / 2 + 4.5 - (lines[i].length - 1) * 8.5, { size: 13.5, weight: 600, anchor: 'middle', lh: 1.26 });
      if (i < n - 1) {
        const ax = x + colW + 4, bx = x + colW + gap - 4, ay = 2 + h / 2;
        body += `<line x1="${r1(ax)}" x2="${r1(bx - 4)}" y1="${r1(ay)}" y2="${r1(ay)}" ${strokeAttr(0)} stroke-width="1.8"/>` + arrowHead(bx, ay, 0, 6.5);
      }
    });
    return { h: h + 4, body };
  }
  const bw = 300, bx = (W - bw) / 2;
  let y = 2;
  v.items.forEach((it, i) => {
    const lab = wrapText(it.label, bw - 58, 14, 2);
    const val = it.value ? wrapText(it.value, bw - 58, 12.5, 2) : [];
    const h = 20 + lab.length * 18 + val.length * 16;
    body += box(bx, y, bw, h, { accent: i === n - 1 });
    body += `<circle cx="${r1(bx + 22)}" cy="${r1(y + h / 2)}" r="11" ${fillAttr(0, i === n - 1 ? 1 : 0.16)}/>`;
    body += text(String(i + 1), bx + 22, y + h / 2 + 4.3, { size: 12, weight: 700, anchor: 'middle', cls: i === n - 1 ? '' : 'cdv-a', fill: i === n - 1 ? '#fff' : color(0) });
    const ty = y + h / 2 + 5 - ((lab.length + val.length) * 17 - 17) / 2;
    body += text(lab, bx + 44, ty, { size: 14, weight: 600, lh: 1.28 });
    if (val.length) body += text(val, bx + 44, ty + lab.length * 18, { size: 12.5, op: 0.65, lh: 1.28 });
    y += h;
    if (i < n - 1) {
      body += `<line x1="${W / 2}" x2="${W / 2}" y1="${r1(y + 3)}" y2="${r1(y + 15)}" ${strokeAttr(0)} stroke-width="1.8"/>` + arrowHead(W / 2, y + 21, Math.PI / 2, 6.5);
      y += 24;
    }
  });
  return { h: y + 2, body };
}

function drawCycle(v) {
  const n = v.items.length;
  const R = n <= 3 ? 96 : n <= 4 ? 104 : 118;
  const nodeW = n <= 4 ? 128 : 112;
  const nodes = v.items.map((it, i) => {
    const lines = wrapText(it.label, nodeW - 16, 13, 3);
    const w = Math.min(nodeW, Math.max(...lines.map((l) => textWidth(l, 13))) + 22);
    const h = lines.length * 16.5 + 16;
    const a = -Math.PI / 2 + i * 2 * Math.PI / n;
    return { lines, w, h, a };
  });
  const maxH = Math.max(...nodes.map((nd) => nd.h));
  const cx = W / 2, cy = R + maxH / 2 + 4;
  // Arrows run along the circle, from just past one box to just before the next: step along
  // the circle until the point is clear of the box (plus a margin).
  const clear = (nd, dir) => {
    const bx = cx + Math.cos(nd.a) * R, by = cy + Math.sin(nd.a) * R;
    for (let d = 0.02; d < Math.PI; d += 0.01) {
      const a = nd.a + dir * d;
      if (Math.abs(cx + Math.cos(a) * R - bx) > nd.w / 2 + 6 || Math.abs(cy + Math.sin(a) * R - by) > nd.h / 2 + 6) return d;
    }
    return 0.3;
  };
  let body = '';
  nodes.forEach((nd, i) => {
    const next = nodes[(i + 1) % n];
    const a0 = nd.a + clear(nd, 1), a1 = next.a + (i + 1 === n ? 2 * Math.PI : 0) - clear(next, -1);
    if (a1 - a0 < 0.12) return;
    const p = (a) => [cx + Math.cos(a) * R, cy + Math.sin(a) * R];
    const [x0, y0] = p(a0), [x1, y1] = p(a1 - 5 / R);
    body += `<path d="M${r1(x0)},${r1(y0)} A${R},${R} 0 0 1 ${r1(x1)},${r1(y1)}" fill="none" ${strokeAttr(0)} stroke-width="2" stroke-linecap="round"/>`;
    const [tx, ty] = p(a1);
    body += arrowHead(tx, ty, a1 + Math.PI / 2, 7);
  });
  nodes.forEach((nd, i) => {
    const x = cx + Math.cos(nd.a) * R, y = cy + Math.sin(nd.a) * R;
    body += box(x - nd.w / 2, y - nd.h / 2, nd.w, nd.h, { accent: i === 0, rx: Math.min(14, nd.h / 2) });
    body += text(nd.lines, x, y + 4.5 - (nd.lines.length - 1) * 8.25, { size: 13, weight: 600, anchor: 'middle', lh: 1.27 });
  });
  if (v.title) {
    const lines = wrapText(v.title, R * 1.05, 14, 3);
    body += text(lines, cx, cy + 5 - (lines.length - 1) * 9, { size: 14, weight: 650, anchor: 'middle', op: 0.75, lh: 1.28 });
  }
  return { h: cy + R + maxH / 2 + 4, body };
}

function drawTimeline(v) {
  const whenW = Math.min(110, Math.max(...v.items.map((it) => textWidth(it.label, 13))) + 4);
  const lx = whenW + 18;
  const tx = lx + 18;
  let y = 4;
  let body = '';
  const rows = v.items.map((it) => {
    const when = wrapText(it.label, whenW, 13, 2);
    const what = wrapText(it.value || '', W - tx - 2, 13.5, 3);
    return { when, what, h: Math.max(when.length, what.length) * 18 + 16 };
  });
  const total = rows.reduce((a, r) => a + r.h, 0);
  body += `<line x1="${lx}" x2="${lx}" y1="${r1(y + 9)}" y2="${r1(y + total - rows[rows.length - 1].h + 9)}" ${strokeAttr(0, 0.35)} stroke-width="2"/>`;
  rows.forEach((r, i) => {
    body += text(r.when, whenW, y + 13.5, { size: 13, weight: 650, anchor: 'end', lh: 1.3, tab: true, cls: 'cdv-a', fill: color(0) });
    body += `<circle cx="${lx}" cy="${r1(y + 9)}" r="5.5" ${fillAttr(0, i === rows.length - 1 ? 1 : 0.9)} stroke="currentColor" stroke-opacity="0"/>`;
    body += text(r.what, tx, y + 13.5, { size: 13.5, lh: 1.3 });
    y += r.h;
  });
  return { h: y - 8, body };
}

function drawTree(v) {
  const kids = treeOf(v);
  const n = kids.length;
  const colW = W / n;
  const rootLines = wrapText(v.title, 200, 14, 2);
  const rootW = Math.max(...rootLines.map((l) => textWidth(l, 14))) + 30;
  const rootH = rootLines.length * 18 + 16;
  let body = box((W - rootW) / 2, 2, rootW, rootH, { accent: true });
  body += text(rootLines, W / 2, 2 + rootH / 2 + 5 - (rootLines.length - 1) * 9, { size: 14, weight: 650, anchor: 'middle', lh: 1.28 });
  const midY = rootH + 18;
  const childY = midY + 14;
  const size = n >= 5 ? 12 : 13;
  const childLines = kids.map((k) => wrapText(k.label, colW - 18, size, 3));
  const childH = Math.max(...childLines.map((l) => l.length)) * (size * 1.27) + 16;
  const line = (x1, y1, x2, y2) => `<line x1="${r1(x1)}" y1="${r1(y1)}" x2="${r1(x2)}" y2="${r1(y2)}" stroke="currentColor" stroke-opacity=".3" stroke-width="1.3"/>`;
  body += line(W / 2, 2 + rootH, W / 2, midY);
  if (n > 1) body += line(colW / 2, midY, W - colW / 2, midY);
  let h = childY + childH;
  kids.forEach((k, i) => {
    const cx = colW * i + colW / 2;
    const w = colW - 8;
    body += line(cx, midY, cx, childY);
    body += box(cx - w / 2, childY, w, childH);
    body += text(childLines[i], cx, childY + childH / 2 + 4.5 - (childLines[i].length - 1) * (size * 1.27) / 2, { size, weight: 600, anchor: 'middle', lh: 1.27 });
    let y = childY + childH + 8;
    const kx = cx - w / 2 + 7;
    const lastY = [];
    for (const g of k.kids) {
      const gl = wrapText(g, w - 18, 12, 2);
      body += text(gl, kx + 11, y + 12, { size: 12, op: 0.78, lh: 1.25 });
      lastY.push(y + 8);
      body += line(kx, y + 8, kx + 7, y + 8);
      y += gl.length * 15 + 8;
    }
    if (lastY.length) body += line(kx, childY + childH, kx, lastY[lastY.length - 1]);
    h = Math.max(h, y);
  });
  return { h: h + 2, body };
}

function drawVenn(v) {
  const groups = { x: [], both: [], y: [] };
  for (const it of v.items) if (groups[it.group].length < 4) groups[it.group].push(it.label);
  const r = 112, cy = r + 26, ax = 146, bx = W - 146;
  let body = '';
  body += `<circle cx="${ax}" cy="${cy}" r="${r}" ${fillAttr(0, 0.1)}/><circle cx="${ax}" cy="${cy}" r="${r - 0.75}" fill="none" ${strokeAttr(0, 0.6)} stroke-width="1.5"/>`;
  body += `<circle cx="${bx}" cy="${cy}" r="${r}" ${fillAttr(1, 0.1)}/><circle cx="${bx}" cy="${cy}" r="${r - 0.75}" fill="none" ${strokeAttr(1, 0.6)} stroke-width="1.5"/>`;
  body += text(wrapText(v.x, 150, 14, 1), ax - 30, 15, { size: 14, weight: 650, anchor: 'middle', cls: 'cdv-a', fill: color(0) });
  body += text(wrapText(v.y, 150, 14, 1), bx + 30, 15, { size: 14, weight: 650, anchor: 'middle', fill: color(1) });
  const col = (labels, x, w) => {
    const blocks = labels.map((l) => wrapText(l, w, 12.5, 2));
    const h = blocks.reduce((a, b) => a + b.length * 15.5 + 7, -7);
    let y = cy - h / 2 + 11;
    let out = '';
    for (const b of blocks) { out += text(b, x, y, { size: 12.5, anchor: 'middle', lh: 1.24 }); y += b.length * 15.5 + 7; }
    return out;
  };
  body += col(groups.x, ax - 46, 96);
  body += col(groups.both, W / 2, 74);
  body += col(groups.y, bx + 46, 96);
  return { h: cy + r + 4, body };
}

const DRAW = { bar: drawBar, parts: drawParts, line: drawLine, plot: drawPlot, flow: drawFlow, cycle: drawCycle, timeline: drawTimeline, tree: drawTree, venn: drawVenn };

// The finished figure: <figure class="cd-fig"> with a caption and the SVG. '' when the
// visual can't be drawn. Inline styles keep it tidy in Anki's own note types too.
export function renderVisual(raw) {
  const v = normalizeVisual(raw);
  if (!v) return '';
  let out;
  try { out = DRAW[v.kind](v); } catch { out = null; }
  if (!out || !out.body) return '';
  const label = v.title || VISUAL_LABELS[v.kind];
  // A plot already names its curve inside the chart: no caption that only repeats "y = …".
  const squash = (t) => String(t).replace(/^\s*y\s*=\s*/i, '').replace(/[\s·*]/g, '').replace(/[−–]/g, '-').toLowerCase();
  const repeatsCurve = v.kind === 'plot' && v.expr.split(';').some((e) => squash(prettyExpr(e)) === squash(v.title) || squash(e) === squash(v.title));
  const caption = v.kind === 'cycle' || v.kind === 'tree' || !v.title || repeatsCurve ? ''
    : `<figcaption class="cd-fig-cap" style="margin:0 0 10px;font-size:13px;font-weight:600;opacity:.7;text-align:center">${escapeHtml(v.title)}</figcaption>`;
  return `<figure class="cd-fig cd-fig-${v.kind}" style="margin:16px auto;max-width:480px">${caption}${svg(out.h, out.body, label)}</figure>`;
}

// A short plain-text version for exports that can't show pictures.
export function visualText(raw) {
  const v = normalizeVisual(raw);
  if (!v) return '';
  const head = v.title ? `${v.title}: ` : '';
  switch (v.kind) {
    case 'plot': return `${head}y = ${prettyExpr(v.expr)}`;
    case 'flow': return head + v.items.map((it) => it.label).join(' → ');
    case 'cycle': return head + [...v.items, v.items[0]].map((it) => it.label).join(' → ');
    case 'venn': return `${head}${v.x}: ${v.items.filter((i) => i.group === 'x').map((i) => i.label).join(', ')}; both: ${v.items.filter((i) => i.group === 'both').map((i) => i.label).join(', ')}; ${v.y}: ${v.items.filter((i) => i.group === 'y').map((i) => i.label).join(', ')}`;
    case 'tree': return `${v.title}: ` + treeOf(v).map((k) => k.label + (k.kids.length ? ` (${k.kids.join(', ')})` : '')).join(', ');
    case 'line': return head + groupBy(v.items).map((s) => (s.name ? s.name + ': ' : '') + s.items.map((it) => `${it.label} ${it.value}`).join(', ')).join('; ');
    default: return head + v.items.map((it) => (it.value ? `${it.label} ${it.value}` : it.label)).join(', ');
  }
}

// ---------------------------------------------------------------- graphs from the card's own text
// autoVisual finds the one function a card is about (LaTeX or plain text such as "x² - 1",
// "4√x", "sin(7x)/x") and draws it, with a marker from the wording: a limit as x → a, a
// derivative or tangent at a point, an integral from a to b. Local, no AI, and conservative:
// a wrong graph is worse than none, so anything unclear gives null.

const SUP = { '⁰': '0', '¹': '1', '²': '2', '³': '3', '⁴': '4', '⁵': '5', '⁶': '6', '⁷': '7', '⁸': '8', '⁹': '9', '⁻': '-' };
const BREAK = ' ¦ '; // ends an expression run

function braceGroup(s, i) {
  let depth = 0;
  for (let j = i; j < s.length; j++) {
    if (s[j] === '{') depth++;
    else if (s[j] === '}' && !--depth) return [s.slice(i + 1, j), j + 1];
  }
  return null;
}
// One TeX argument at i: {group}, \command or a single character → [text, end].
function texArg(s, i) {
  while (s[i] === ' ') i++;
  if (s[i] === '{') return braceGroup(s, i);
  const cmd = /^\\[a-z]+/i.exec(s.slice(i));
  if (cmd) return [cmd[0], i + cmd[0].length];
  return i < s.length ? [s[i], i + 1] : null;
}
const unbrace = (t) => t.replace(/^\{([\s\S]*)\}$/, '$1');

// LaTeX → the plain syntax compileExpr reads.
function fromTex(s) {
  s = s.replace(/\\\(|\\\)|\\\[|\\\]|\$\$?/g, ' ')
    .replace(/\\left|\\right|\\displaystyle|\\limits|\\big|\\Big/g, '')
    .replace(/\\[,;:! ]|\\q?quad\b/g, ' ')
    .replace(/\\(?:mathrm|text|operatorname|mathit)\s*\{([^{}]*)\}/g, ' $1 ')
    .replace(/\\lim\s*_\s*(\{[^{}]*\}|\S)/g, (_, a) => ` lim ${unbrace(a)} `)
    .replace(/\\int\s*_\s*(\{[^{}]*\}|[^\s^])\s*\^\s*(\{[^{}]*\}|\S)/g, (_, a, b) => ` integral from ${unbrace(a)} to ${unbrace(b)} ${BREAK}`)
    .replace(/\\[dt]?frac\s*\{\s*d\s*\}\s*\{\s*d\s*x\s*\}/g, ` derivative ${BREAK}`);
  for (let guard = 0; guard < 40; guard++) {
    const m = /\\[dt]?frac|\\sqrt/.exec(s);
    if (!m) break;
    let i = m.index + m[0].length;
    if (m[0] === '\\sqrt') {
      let n = '';
      if (s[i] === '[') { const k = s.indexOf(']', i); if (k < 0) break; n = s.slice(i + 1, k); i = k + 1; }
      const a = texArg(s, i);
      if (!a) break;
      s = s.slice(0, m.index) + (n ? `((${a[0]})^(1/(${n})))` : `sqrt(${a[0]})`) + s.slice(a[1]);
    } else {
      const a = texArg(s, i);
      const b = a && texArg(s, a[1]);
      if (!b) break;
      s = s.slice(0, m.index) + `((${a[0]})/(${b[0]}))` + s.slice(b[1]);
    }
  }
  for (let guard = 0; guard < 20 && /\^\s*\{/.test(s); guard++) s = s.replace(/\^\s*\{([^{}]*)\}/g, (_, e) => (/^\s*(?:\d+|[a-z])\s*$/i.test(e) ? '^' + e.trim() : `^(${e})`));
  return s
    .replace(/_\s*(\{[^{}]*\}|\w)/g, '_¦')
    .replace(/\\(arcsin|arccos|arctan|sinh|cosh|tanh|sin|cos|tan|ln|log|exp)(?![a-z])/gi, ' $1')
    .replace(/\\pi(?![a-z])/g, 'pi')
    .replace(/\\(?:cdot|times)(?![a-z])/g, '*')
    .replace(/\\infty(?![a-z])/g, '∞')
    .replace(/\\(?:to|rightarrow|longrightarrow)(?![a-z])/g, '→')
    .replace(/\\[a-z]+/gi, BREAK)
    .replace(/\\/g, ' ')
    .replace(/\{/g, '(').replace(/\}/g, ')');
}

// Card HTML → lower-case text with maths in compileExpr's syntax.
export function mathText(html) {
  let s = String(html ?? '')
    .replace(/\{\{c\d+::([\s\S]*?)(?:::[^}]*)?\}\}/g, '$1')
    .replace(/<sup>\s*([^<]*?)\s*<\/sup>/gi, '^($1)')
    .replace(/<sub>[^<]*<\/sub>/gi, '_¦')
    .replace(/<br\s*\/?>|<\/(?:p|div|li|h\d|tr|td)>/gi, BREAK)
    .replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'").replace(/&amp;/g, '&');
  s = fromTex(s);
  s = s.replace(/[⁻⁰¹²³⁴⁵⁶⁷⁸⁹]+/g, (m) => { const t = [...m].map((c) => SUP[c]).join(''); return t.length === 1 ? '^' + t : `^(${t})`; })
    .replace(/−/g, '-')
    .replace(/->|⟶|⇒/g, '→')
    .replace(/[×·⋅∙]/g, '*').replace(/÷/g, '/').replace(/π/g, 'pi')
    .replace(/√\s*(\((?:[^()]|\([^()]*\))*\)|\d+(?:\.\d+)?|[a-z])/gi, (_, a) => `sqrt(${a[0] === '(' ? a.slice(1, -1) : a})`)
    .toLowerCase()
    .replace(/\barc(sin|cos|tan)\b/g, 'a$1');
  return s.replace(/\s+/g, ' ').trim();
}

const VAL = String.raw`((?:(?:positive|negative|plus|minus)\s+|[-+]\s*)?(?:∞|infinity)|-?\s*(?:\d+(?:\.\d+)?|pi)(?:\s*\/\s*(?:\d+(?:\.\d+)?|pi))?|zero)`;
// A stated value must not run on into more maths ("is 2x", "= 3(x+1)").
const VAL_END = String.raw`(?!\.\d|[\w^*/(]|\s*[*/^]|\s*\(\s*[-\dx]|\s+x\b)`;

function parseVal(t) {
  const s = String(t).replace(/\s+/g, ' ').trim();
  if (/∞|infinity/.test(s)) return /negative|minus|^-/.test(s) ? -Infinity : Infinity;
  if (s === 'zero') return 0;
  return constOf(s);
}
const valStr = (t) => String(t).replace(/\s+/g, '').replace(/^\+/, '');

// Clauses that name a point: "as x approaches 1", "lim x→1", "at x = 2", "from 0 to 3".
// Each is cut out of the text (so its numbers don't join an expression) and remembered.
function clauses(s) {
  const found = {};
  const cut = (re, key, fn) => {
    s = s.replace(re, (...m) => {
      const r = fn(m);
      if (r && !found[key]) found[key] = r;
      return ` §${key[0].toUpperCase()} `;
    });
  };
  const lim = (m) => { const a = parseVal(m[1]); return isNaN(a) ? null : { a, str: valStr(m[1]) }; };
  cut(new RegExp(String.raw`\b(?:as|when|while|for)\s+x\s+(?:approaches|tends\s+to(?:wards)?|goes\s+to|gets\s+close\s+to|nears|→)\s*` + VAL, 'g'), 'limit', lim);
  cut(new RegExp(String.raw`\blim(?:it)?\s*_?\s*[({]?\s*x\s*→\s*` + VAL + String.raw`\s*[)}]?`, 'g'), 'limit', lim);
  cut(new RegExp(String.raw`\bx\s*→\s*` + VAL, 'g'), 'limit', lim);
  if (/\b(?:integral|integrate|antiderivative|area under)\b|∫/.test(s)) {
    cut(new RegExp(String.raw`\b(?:from|between)\s+(?:x\s*=\s*)?` + VAL + String.raw`\s+(?:to|and)\s+(?:x\s*=\s*)?` + VAL, 'g'), 'integral', (m) => {
      const a = parseVal(m[1]), b = parseVal(m[2]);
      return isFinite(a) && isFinite(b) && b > a ? { a, b, str: [valStr(m[1]), valStr(m[2])] } : null;
    });
  }
  const at = (m) => { const a = parseVal(m[1]); return isFinite(a) ? { a, str: valStr(m[1]) } : null; };
  cut(new RegExp(String.raw`\b(?:at|where|when)\s+x\s*(?:=|equals)\s*` + VAL, 'g'), 'tangent', at);
  cut(new RegExp(String.raw`\bat\s+(?:the\s+point\s+)?\(\s*` + VAL + String.raw`\s*,\s*-?[\d.]+\s*\)`, 'g'), 'tangent', at);
  return { s, found };
}

const ALLOWED = new Set(['x', 'pi', 'e', ...Object.keys(FUNCS)]);
const okWord = (w) => ALLOWED.has(w) || /^(?:sin|cos|tan|ln|log|sqrt|exp)x$/.test(w);
const PROBE = [-2.7, -1.3, -0.4, 0.6, 1.7, 2.9, 4.3];

function sameFn(f, g) {
  let n = 0;
  for (const x of PROBE) {
    const a = f(x), b = g(x);
    if (!isFinite(a) && !isFinite(b)) continue;
    if (!near(a, b, 1e-7)) return false;
    n++;
  }
  return n >= 2;
}
function isConstant(f) {
  const ys = PROBE.map(f).filter((y) => isFinite(y));
  return ys.length < 2 || ys.every((y) => near(y, ys[0], 1e-9));
}

// Expressions in x found in text: [{ src, f, start, end }], in order. A run that touches other
// letters or hangs on an operator ("x + h", "f(x)", "2a") is part of something bigger: skipped.
function exprsIn(s) {
  const runs = [];
  const re = /(\d+(?:\.\d+)?|\.\d+)|([a-z]+)|([+\-*/^()])|(\s+)|([\s\S])/g;
  let run = null, m;
  while ((m = re.exec(s))) {
    const ok = m[1] || m[3] || m[4] || (m[2] && okWord(m[2]));
    if (!ok) { if (run != null) { runs.push([run, m.index]); run = null; } continue; }
    if (run == null && !m[4]) run = m.index;
  }
  if (run != null) runs.push([run, s.length]);
  const out = [];
  out.unread = 0; // runs with x that belong to something bigger: maths we can't read
  for (let [start, end] of runs) {
    while (end > start && /\s/.test(s[end - 1])) end--;
    let src = s.slice(start, end);
    const before = s[start - 1] || ' ', after = s[end] || ' ';
    if (/[a-z0-9_\\'′§]/.test(before) || /[a-z0-9_\\'′]/.test(after) || /^[+*/^)]/.test(src) || /[+\-*/^(]$/.test(src)) {
      if (/x/.test(src.replace(/exp/g, '')) && src.replace(/[\s()]/g, '') !== 'x') out.unread++;
      continue;
    }
    if (!/x/.test(src.replace(/exp/g, '')) || /\d\s+x\s+\d/.test(src)) continue;
    let f = null;
    for (let k = 0; k < 3 && !f; k++) {
      try { f = compileExpr(src); } catch {
        const open = (src.match(/\(/g) || []).length, close = (src.match(/\)/g) || []).length;
        if (open > close && src[0] === '(') { src = src.slice(1).trim(); start++; }
        else if (close > open && src.endsWith(')')) { src = src.slice(0, -1).trim(); end--; }
        else break;
      }
    }
    if (!f || isConstant(f) || sameFn(f, (x) => x)) continue;
    out.push({ src: tidySrc(src), f, start, end });
  }
  return out;
}

function tidySrc(src) {
  let t = src.replace(/\s+/g, ' ').trim();
  while (/^\(.*\)$/.test(t)) {
    // Drop outer parentheses only when they wrap the whole thing.
    let depth = 0, whole = true;
    for (let i = 0; i < t.length - 1; i++) { if (t[i] === '(') depth++; else if (t[i] === ')') depth--; if (!depth) { whole = false; break; } }
    if (!whole) break;
    t = t.slice(1, -1).trim();
  }
  return t;
}

function distinct(list) {
  const out = [];
  for (const c of list) if (!out.some((o) => sameFn(o.f, c.f))) out.push(c);
  return out;
}

// "x² - 1 / (x - 1)" written by a weak model usually means (x² - 1)/(x - 1): the other reading.
function wholeFraction(src) {
  let depth = 0;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === '(') depth++;
    else if (c === ')') depth--;
    else if (c === '/' && !depth && /\s/.test(src[i - 1] || '') && /\s/.test(src[i + 1] || '')) {
      const left = src.slice(0, i).trim(), right = src.slice(i + 1).trim();
      let d = 0, sum = false;
      for (let j = 0; j < left.length; j++) { if (left[j] === '(') d++; else if (left[j] === ')') d--; else if (!d && j > 0 && /[+-]/.test(left[j]) && !/[\^*/(]/.test(left[j - 1].trim() ? left[j - 1] : left.slice(0, j).trim().slice(-1))) sum = true; }
      if (!sum || !(/^\((?:[^()]|\([^()]*\))*\)$/.test(right) || /^[\w.^]+$/.test(right))) return null;
      const alt = `(${left})/${right[0] === '(' ? right : `(${right})`}`;
      try { return { src: alt, f: compileExpr(alt) }; } catch { return null; }
    }
  }
  return null;
}

const MATH_CONTEXT = /\b(?:limits?|lim|derivatives?|differentiat\w*|slopes?|tangents?|integrals?|integrate|antiderivative|graphs?|functions?|plot|curves?|asymptotes?|parabola|hyperbola|polynomial|continuous|discontinu\w*|approaches|rate of change)\b|f\s*\(\s*x\s*\)|\by\s*=|→|∫|§/;
const DERIV = /\b(?:derivatives?|differentiat\w*|slopes?|tangents?|rate of change)\b|f\s*['′]|d\s*\/\s*dx/;

// A value stated after a clause marker ("… as x → 3 is 14") or as the whole answer on the back.
function statedAfter(s, from) {
  const t = from >= 0 ? s.slice(from) : '';
  const m = new RegExp(String.raw`^[^?¦]*?(?:\bis(?:\s+equal\s+to)?|\bequals|=)\s*` + VAL + VAL_END).exec(t);
  return m ? parseVal(m[1]) : NaN;
}
function statedAnswer(back) {
  const m = new RegExp(String.raw`^\s*(?:(?:so\s+|thus\s+)?(?:the\s+)?(?:limit|answer|value|result|slope|area|integral|it)\s+(?:is|equals|=)\s*|it's\s+|l\s*=\s*|=\s*)?` + VAL + VAL_END + String.raw`\s*(?:$|[.,;:!¦(]|\b(?:because|since|as|by)\b)`).exec(back);
  return m ? parseVal(m[1]) : NaN;
}

// d/dx f = g, checked at a few points. { ok, x, want, got } or null when nothing can be checked.
function derivativeMatches(f, g) {
  let n = 0;
  for (const x of [0.7, 1.3, 2.1, 3.7, -0.9, -1.6]) {
    const want = slopeAt(f, x), got = g(x);
    if (!isFinite(want) || !isFinite(got) || !isFinite(f(x))) continue;
    if (!near(want, got, 2e-3)) return { ok: false, x, want, got };
    n++;
  }
  return n >= 3 ? { ok: true } : null;
}

// What the card is about: { f, src, kind, a, aStr, b, bStr, stated, g, gSrc } or null.
function analyze(card) {
  if (!card || typeof card !== 'object') return null;
  const frontRaw = mathText(card.front), backRaw = mathText(card.back), extraRaw = mathText(card.extra);
  if (!MATH_CONTEXT.test(frontRaw + BREAK + backRaw)) return null;
  const F = clauses(frontRaw);
  const front = F.s;
  const deriv = DERIV.test(frontRaw) || (!F.found.limit && DERIV.test(backRaw));
  const found = exprsIn(front);
  if (found.unread) return null; // e.g. "(x+h)^2 - x^2", "x^n": more than one variable
  let list = distinct(found);
  let fromBack = false;
  if (!list.length) {
    // Nothing in the question: the answer (then extra) may be the function, if it is alone.
    for (const t of [backRaw, extraRaw]) {
      const e = exprsIn(clauses(t).s);
      if (e.unread) return null;
      const l = distinct(e);
      if (l.length === 1) { list = l; fromBack = true; break; }
      if (l.length > 1) return null;
    }
    if (!list.length) return null;
  }
  const main = list[0];
  let g = null;
  if (list.length > 1) {
    // "the derivative of F is G" names two functions; anything else with two is unclear.
    if (!(deriv && list.length === 2 && /\b(?:is|equals)\b|=/.test(front.slice(main.end, list[1].start)))) return null;
    g = list[1];
  }
  const out = { f: main.f, src: main.src, kind: 'plain' };
  const mark = (k) => front.indexOf(`§${k}`);
  if (F.found.integral) {
    Object.assign(out, { kind: 'integral', a: F.found.integral.a, b: F.found.integral.b, aStr: F.found.integral.str[0], bStr: F.found.integral.str[1] });
    out.stated = statedAfter(front, Math.max(mark('I'), main.end));
  } else if (deriv && F.found.tangent) {
    Object.assign(out, { kind: 'tangent', a: F.found.tangent.a, aStr: F.found.tangent.str });
    out.stated = statedAfter(front, Math.max(mark('T'), main.end));
  } else if (F.found.limit) {
    Object.assign(out, { kind: 'limit', a: F.found.limit.a, aStr: F.found.limit.str });
    out.stated = statedAfter(front, Math.max(mark('L'), main.end));
  } else if (deriv) {
    out.kind = 'derivative';
  }
  if (isNaN(out.stated) && !fromBack && out.kind !== 'plain' && out.kind !== 'derivative') out.stated = statedAnswer(backRaw);
  // The ambiguous "a - b / (c)": take the whole-fraction reading when it, and only it, fits the
  // stated limit and is undefined at the point (the card's "even though f(1) is undefined").
  if (out.kind === 'limit' && isFinite(out.a) && !isNaN(out.stated)) {
    const alt = wholeFraction(main.src);
    if (alt && !isFinite(alt.f(out.a)) && near(limitOf(alt.f, out.a), out.stated) && !near(limitOf(main.f, out.a), out.stated)) {
      out.f = alt.f; out.src = tidySrc(alt.src);
    }
  }
  if (out.kind === 'derivative') {
    if (!g && !fromBack) {
      const l = distinct(exprsIn(clauses(backRaw).s)).filter((c) => !sameFn(c.f, out.f));
      const first = l[0];
      // The answer: the only expression on the back, or one it starts with.
      if (first && (l.length === 1 || !/[a-z0-9]/.test(clauses(backRaw).s.slice(0, first.start).replace(/\b(?:so|thus|the|derivative|it|is|equals|simplifies|to|f|y|dy|dx|d)\b/g, '')))) g = first;
    }
    if (g) { out.g = g.f; out.gSrc = g.src; }
  }
  return out;
}

const fmtVal = (n) => (Math.abs(n) === Infinity ? (n < 0 ? '−∞' : '∞') : fmtNum(n));
const numStr = (n) => String(+n.toPrecision(6));
const prettyVal = (s) => prettyExpr(s).replace(/\s+/g, '');

/**
 * Checks a value the card states for its function: a limit, a derivative (on the back or after
 * "is"), a slope at a point or a definite integral. { ok, detail } or null when the card states
 * nothing that can be checked.
 */
export function checkMathClaim(card) {
  const A = analyze(card);
  if (!A) return null;
  const name = prettyExpr(A.src);
  if (A.kind === 'limit' && !isNaN(A.stated)) {
    const lim = limitOf(A.f, A.a);
    const where = `x → ${Math.abs(A.a) === Infinity ? fmtVal(A.a) : prettyVal(A.aStr)}`;
    if (isNaN(lim)) return { ok: false, detail: `The limit of ${name} as ${where} does not exist (the two sides differ), but the card says ${fmtVal(A.stated)}.` };
    return near(lim, A.stated)
      ? { ok: true, detail: `lim ${name} as ${where} = ${fmtVal(lim)}, as the card says.` }
      : { ok: false, detail: `The limit of ${name} as ${where} is ${fmtVal(lim)}, not ${fmtVal(A.stated)}.` };
  }
  if (A.kind === 'tangent' && isFinite(A.stated)) {
    const m = slopeAt(A.f, A.a);
    if (!isFinite(m)) return null;
    return near(m, A.stated)
      ? { ok: true, detail: `The slope of ${name} at x = ${prettyVal(A.aStr)} is ${fmtNum(m)}, as the card says.` }
      : { ok: false, detail: `The slope of ${name} at x = ${prettyVal(A.aStr)} is ${fmtNum(m)}, not ${fmtNum(A.stated)}.` };
  }
  if (A.kind === 'integral' && isFinite(A.stated)) {
    const v = integrate(A.f, A.a, A.b);
    if (!isFinite(v)) return null;
    return near(v, A.stated)
      ? { ok: true, detail: `The integral of ${name} from ${prettyVal(A.aStr)} to ${prettyVal(A.bStr)} is ${fmtNum(v)}, as the card says.` }
      : { ok: false, detail: `The integral of ${name} from ${prettyVal(A.aStr)} to ${prettyVal(A.bStr)} is ${fmtNum(v)}, not ${fmtNum(A.stated)}.` };
  }
  if (A.kind === 'derivative' && A.g) {
    const r = derivativeMatches(A.f, A.g);
    if (!r) return null;
    const gName = prettyExpr(A.gSrc);
    return r.ok
      ? { ok: true, detail: `d/dx ${name} = ${gName}, checked at several points.` }
      : { ok: false, detail: `The derivative of ${name} is not ${gName}: at x = ${r.x} it is ${fmtNum(r.want)}, but ${gName} gives ${fmtNum(r.got)}.` };
  }
  return null;
}

/** A plot of the function the card is about, with a marker from its wording; null when unclear. */
export function autoVisual(card) {
  let A;
  try { A = analyze(card); } catch { return null; }
  if (!A) return null;
  const f = A.f;
  const trig = /\b(?:a?sin|a?cos|a?tan)/.test(A.src);
  const items = [];
  let range, title = '', expr = A.src;
  const centred = (a) => (trig ? [a - Math.PI, a + Math.PI] : [a - 3, a + 3]);
  if (A.kind === 'integral') {
    const pad = Math.max(1, (A.b - A.a) * 0.5);
    range = [A.a - pad, A.b + pad];
    items.push({ label: '', value: `${numStr(A.a)} to ${numStr(A.b)}`, group: 'area' });
    title = `Area from ${prettyVal(A.aStr)} to ${prettyVal(A.bStr)}`;
  } else if (A.kind === 'tangent') {
    if (!isFinite(f(A.a)) || !isFinite(slopeAt(f, A.a))) return null;
    range = trig ? centred(A.a) : [A.a - 2, A.a + 2];
    items.push({ label: '', value: numStr(A.a), group: 'tangent' });
    title = `Tangent at x = ${prettyVal(A.aStr)}`;
  } else if (A.kind === 'limit' && isFinite(A.a)) {
    range = centred(A.a);
    const lim = limitOf(f, A.a);
    if (isFinite(lim)) items.push({ label: `limit ${fmtNum(lim)}`, value: numStr(A.a), group: isFinite(f(A.a)) ? 'point' : 'hole' });
    title = `Limit as x → ${prettyVal(A.aStr)}`;
  } else if (A.kind === 'limit') {
    range = A.a > 0 ? [0, 10] : [-10, 0];
    title = `As x → ${fmtVal(A.a)}`;
  } else {
    range = trig ? [-2 * Math.PI, 2 * Math.PI] : [-3, 3];
    if (A.kind === 'derivative' && A.g && derivativeMatches(f, A.g)?.ok) {
      expr = `${A.src}; ${A.gSrc}`;
      title = 'Function and derivative';
    }
  }
  // Mostly undefined (√x, ln x) on the left: start at 0 when nothing marked is lost.
  const share = (lo, hi) => { let bad = 0; for (let k = 0; k <= 60; k++) if (!isFinite(f(lo + (hi - lo) * k / 60))) bad++; return bad / 61; };
  const markedXs = items.flatMap((it) => markerAt(it) || []);
  if (share(...range) > 0.35 && range[0] < 0) {
    const alt = [0, range[1] - range[0]];
    if (share(...alt) < 0.1 && markedXs.every((x) => x >= alt[0] && x <= alt[1])) range = alt;
    else if (share(...range) > 0.6) return null;
  }
  // Polynomials that shoot up: a narrower window shows their shape.
  if (A.kind === 'plain' || A.kind === 'derivative') {
    const poles = polesIn(f, range[0], range[1]);
    const big = Math.max(...Array.from({ length: 31 }, (_, k) => Math.abs(f(range[0] + (range[1] - range[0]) * k / 30))).filter(isFinite));
    if (!poles.length && !trig && big > 60) range = [-2, 2];
  }
  // Vertical asymptotes in view (not where a hole is already marked).
  const taken = new Set(items.map((it) => it.value));
  for (const p of polesIn(f, range[0], range[1])) {
    if (items.length >= MAX_MARKERS) break;
    if (!taken.has(numStr(p))) items.push({ label: '', value: numStr(p), group: 'asymptote' });
  }
  const v = normalizeVisual({ kind: 'plot', title, x: '', y: '', expr, range: `${numStr(range[0])} to ${numStr(range[1])}`, items });
  return v && renderVisual(v) ? v : null;
}

/** The diagram a card shows: its own, none if the person removed it, else one drawn from its text. */
export function cardVisual(card) {
  if (!card) return null;
  if (card.visual?.kind === 'none' || card.noAutoVisual) return null;
  if (card.visual && normalizeVisual(card.visual)) return card.visual;
  return autoVisual(card);
}
