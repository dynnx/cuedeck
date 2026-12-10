// Scanned PDF pages (a phone scan, a photocopy: pictures of pages, no text layer) read by the
// AI the person chose. Each page is drawn (lib/pdf.js renderPdfPages), sent as a picture, and
// comes back as its text, with "[Figure n: …]" where each diagram, graph or picture is, plus the
// figure's box; the figures are cut out of the page for the cards. The pure parts (prompt,
// parsing, boxes, ink bounds) run in Node tests; cropping needs a canvas.
import { figureMarker, overlap } from './pdf.js';
import { repairJson, fixTexText } from './providers.js';

export const OCR_SYSTEM = `You read scanned and photographed pages for a flashcard app. You transcribe exactly what is on the page; you never answer questions, summarize or add anything.`;

export const OCR_PROMPT = `Read this page.
"text": every piece of writing on the page in reading order (columns one after another), printed or handwritten. Keep headings, numbered questions, answer choices and the student's answers on their own lines. Write math in LaTeX between \\( and \\), e.g. \\( \\frac{v_f - v_i}{t} \\). A small table may be written as rows with " | " between cells. Leave out page numbers and running headers. Fix obvious scanning slips, nothing else.
Where a diagram, graph, chart, map, drawing or photo is, write [Figure 1], [Figure 2], … on its own line, numbered in reading order, and don't copy the words written inside it into "text".
"figures": one entry per [Figure k], in the same order: "box" = [ymin, xmin, ymax, xmax] of the whole figure with its labels, on a 0–1000 scale of the page; "description" = one line saying what it shows, with the words and labels written in it.
A page with no writing: "text" = "". No figures: "figures" = [].`;

export const OCR_SCHEMA = {
  type: 'object',
  properties: {
    text: { type: 'string' },
    figures: {
      type: 'array',
      items: {
        type: 'object',
        properties: { box: { type: 'array', items: { type: 'number' } }, description: { type: 'string' } },
        required: ['box', 'description'],
        additionalProperties: false,
      },
    },
  },
  required: ['text', 'figures'],
  additionalProperties: false,
};

/**
 * The model's answer (an object, JSON, JSON in fences, or plain text) → { text, figures }. LaTeX
 * written with single backslashes ("\(", "\frac") is read as meant (providers.js repairJson).
 */
export function parseOcr(out) {
  let o = out;
  if (typeof o === 'string') {
    const t = o.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
    try { o = JSON.parse(repairJson(t)); } catch {
      const m = /\{[\s\S]*\}/.exec(t);
      try { o = m ? JSON.parse(repairJson(m[0])) : null; } catch { o = null; }
      if (!o) return { text: t, figures: [] }; // a model that ignored the format: its words are still the page
    }
  }
  const text = typeof o?.text === 'string' ? fixTexText(o.text) : '';
  const figures = (Array.isArray(o?.figures) ? o.figures : []).map((f) => ({ box: toBox(f?.box), description: fixTexText(String(f?.description || '')).trim() }));
  return { text: text.replace(/\r\n?/g, '\n').trim(), figures };
}

/**
 * [ymin, xmin, ymax, xmax] on a 0–1000 scale (Gemini's own convention; 0–1 is accepted too) →
 * { x, y, w, h } from 0 to 1, or null when it isn't a usable box.
 */
export function toBox(b) {
  if (!Array.isArray(b) || b.length !== 4 || !b.every((v) => Number.isFinite(+v))) return null;
  let [y0, x0, y1, x1] = b.map(Number);
  const scale = Math.max(y0, x0, y1, x1) <= 1.0001 ? 1 : 1000;
  [y0, x0, y1, x1] = [y0, x0, y1, x1].map((v) => Math.min(1, Math.max(0, v / scale)));
  if (y1 < y0) [y0, y1] = [y1, y0];
  if (x1 < x0) [x0, x1] = [x1, x0];
  const box = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  return box.w >= 0.04 && box.h >= 0.03 ? box : null;
}

/**
 * One read page → its text with document-wide figure numbers ("[Figure 4: a cell, labels
 * nucleus, membrane]"), and its figures { n, page, box, label }. `first` is the next free number.
 * Figures with no usable box, or boxes covering nearly the whole page, are dropped (their marker
 * goes too); a figure the text forgot to mark gets its marker at the end.
 */
export function placeFigures(read, page, first) {
  const kept = [];
  const numbers = new Map(); // the model's k → document n
  read.figures.forEach((f, i) => {
    if (!f.box || f.box.w * f.box.h > 0.92) return;
    if (kept.some((k) => overlap(k.box, f.box) > 0.8)) return;
    const n = first + kept.length;
    numbers.set(i + 1, n);
    kept.push({ n, page, box: f.box, label: f.description });
  });
  const byN = new Map(kept.map((f) => [f.n, f]));
  const marked = new Set();
  let text = read.text.replace(/\[\s*(?:Figure|Fig\.?)\s*(\d+)\s*(?::[^\]\n]*)?\]/gi, (m, k) => {
    const n = numbers.get(+k);
    if (!n) return '';
    marked.add(n);
    return `\n\n${figureMarker(n, byN.get(n).label)}\n\n`;
  });
  for (const f of kept) if (!marked.has(f.n)) text += `\n\n${figureMarker(f.n, f.label)}`;
  text = text.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  return { text, figures: kept };
}

/** A read page's text → blocks for pdfSegments: paragraphs, and each figure marker on its own. */
export function textBlocks(text) {
  return String(text || '').split(/\n\s*\n/).map((t) => t.replace(/\s*\n\s*/g, '\n').trim()).filter(Boolean)
    .map((t) => ({ text: t.replace(/\n/g, ' '), heading: false }));
}

/**
 * The part of `box` (0–1) that holds ink, for trimming a figure the AI boxed loosely: `gray` is
 * the page's brightness (w × h). The box is searched a little larger than given, and the result
 * keeps a small margin. Returns the box unchanged when it finds no ink.
 */
export function inkBounds(gray, w, h, box, { grow = 0.03, margin = 0.012 } = {}) {
  const gx0 = Math.max(0, Math.floor((box.x - grow) * w)), gx1 = Math.min(w, Math.ceil((box.x + box.w + grow) * w));
  const gy0 = Math.max(0, Math.floor((box.y - grow) * h)), gy1 = Math.min(h, Math.ceil((box.y + box.h + grow) * h));
  // The paper's brightness: the brightest common value along the search area's edges.
  const edge = [];
  for (let x = gx0; x < gx1; x++) { edge.push(gray[gy0 * w + x], gray[(gy1 - 1) * w + x]); }
  for (let y = gy0; y < gy1; y++) { edge.push(gray[y * w + gx0], gray[y * w + gx1 - 1]); }
  edge.sort((a, b) => a - b);
  const paper = edge.length ? edge[Math.floor(edge.length * 0.6)] : 255;
  const dark = Math.max(0, paper - 40);
  let x0 = gx1, x1 = -1, y0 = gy1, y1 = -1;
  for (let y = gy0; y < gy1; y++) {
    let any = false;
    for (let x = gx0; x < gx1; x++) {
      if (gray[y * w + x] <= dark) { any = true; if (x < x0) x0 = x; if (x > x1) x1 = x; }
    }
    if (any) { if (y < y0) y0 = y; y1 = y; }
  }
  if (x1 < 0) return box;
  const out = { x: x0 / w - margin, y: y0 / h - margin, w: (x1 - x0 + 1) / w + 2 * margin, h: (y1 - y0 + 1) / h + 2 * margin };
  out.x = Math.max(0, out.x); out.y = Math.max(0, out.y);
  out.w = Math.min(1 - out.x, out.w); out.h = Math.min(1 - out.y, out.h);
  return out;
}

/** Largest side of a figure on a card, and the most characters its data URL may take (sync limit 150 000). */
export const FIGURE_SIDE = 1000;
export const FIGURE_CHARS = 110000;

/** Cuts `box` (0–1) out of a drawn page as a JPEG data URL small enough to sync; null if it can't. */
export function cropFigure(canvas, box, { trim = true } = {}) {
  const W = canvas.width, H = canvas.height;
  let b = box;
  if (trim) {
    const g = grayOf(canvas);
    b = inkBounds(g, W, H, box);
  }
  const sx = Math.round(b.x * W), sy = Math.round(b.y * H);
  const sw = Math.round(b.w * W), sh = Math.round(b.h * H);
  if (sw < 16 || sh < 16) return null;
  for (let side = Math.min(FIGURE_SIDE, Math.max(sw, sh)); side >= 240; side *= 0.75) {
    const s = side / Math.max(sw, sh);
    const out = document.createElement('canvas');
    out.width = Math.max(1, Math.round(sw * s));
    out.height = Math.max(1, Math.round(sh * s));
    const ctx = out.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, out.width, out.height);
    ctx.drawImage(canvas, sx, sy, sw, sh, 0, 0, out.width, out.height);
    for (const q of [0.8, 0.65, 0.5]) {
      const url = out.toDataURL('image/jpeg', q);
      if (url.length <= FIGURE_CHARS) return url;
    }
  }
  return null;
}

/** The whole page as a JPEG data URL to send to the AI. */
export function pagePicture(canvas, quality = 0.82) {
  return canvas.toDataURL('image/jpeg', quality);
}

function grayOf(canvas) {
  const { width: w, height: h } = canvas;
  const px = canvas.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, w, h).data;
  const g = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) g[i] = (px[i * 4] * 299 + px[i * 4 + 1] * 587 + px[i * 4 + 2] * 114) / 1000;
  return g;
}
