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
- "plot": a mathematical function the video uses. "expr": in x only, e.g. "x^2 - 4", "2*sin(x)", "e^(-x)"; several separated by ";". "range": x range, e.g. "-3 to 3". items: [].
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
    .replace(/\bsqrt\b/g, '√').replace(/\bpi\b/g, 'π')
    .replace(/\s*([+\-=])\s*/g, ' $1 ').replace(/^ - /, '−').replace(/\( - /g, '(−').replace(/ - /g, ' − ')
    .trim();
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
  let range = parseRange(v.range) || [-5, 5];
  let data = sample(...range);
  if (!parseRange(v.range) && data.flat().filter((p) => isNaN(p[1])).length > data.flat().length / 3) { range = [0, 10]; data = sample(...range); }
  const ys = data.flat().map((p) => p[1]).filter((y) => isFinite(y)).sort((a, b) => a - b);
  if (!ys.length) return null;
  // Ignore runaway values near asymptotes: use the 3rd–97th percentile, then widen a little.
  let ylo = ys[Math.floor(ys.length * 0.03)], yhi = ys[Math.ceil(ys.length * 0.97) - 1];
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
  data.forEach((pts, i) => {
    let d = '';
    let pen = false;
    let prevY = null;
    for (const [x, y] of pts) {
      const py = f.sy(y);
      const jump = prevY != null && Math.abs(py - prevY) > (f.B - f.T) * 0.9;
      if (!isFinite(y) || py < top - 400 || py > bottom + 400 || jump) { pen = false; prevY = isFinite(y) ? py : null; if (!jump) continue; }
      d += `${pen ? 'L' : 'M'}${r1(f.sx(x))},${r1(Math.max(top - 400, Math.min(bottom + 400, py)))}`;
      pen = true;
      prevY = py;
    }
    curves += `<path d="${d}" fill="none" ${strokeAttr(i)} stroke-width="2.5" stroke-linejoin="round" stroke-linecap="round"/>`;
  });
  // Clip the curves to the plot area without ids (several cards share a page): a nested
  // <svg> viewport clips its content.
  let body = f.body + `<svg x="${f.L}" y="${f.T}" width="${f.R - f.L}" height="${f.B - f.T}" viewBox="${f.L} ${f.T} ${f.R - f.L} ${f.B - f.T}" overflow="hidden">${curves}</svg>`;
  if (exprs.length === 1) body += text(legend[0], f.R - 4, f.T + 15, { size: 13, weight: 600, anchor: 'end', cls: 'cdv-a', fill: color(0) });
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
  const caption = v.kind === 'cycle' || v.kind === 'tree' || !v.title ? ''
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
