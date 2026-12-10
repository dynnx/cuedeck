// PDF → text pages, for making cards from lecture notes, textbook chapters and slides.
// Reading uses the vendored pdf.js (Mozilla, Apache-2.0, vendor/pdfjs/); everything after the
// text items (lines, paragraphs, headers, hyphens, title) is plain functions so Node tests can
// run them on fake pages. No OCR here: a scanned PDF comes back with empty page text and
// scanned: true, and the side panel reads those pages with the AI (lib/pdf-ocr.js). Pictures
// embedded in text pages come back as `figures` (where they are) with a "[Figure n]" marker in
// the page text; renderPdfPages draws pages so they can be cropped or read.

let pdfjsLib = null;

function vendorUrl(p) {
  if (globalThis.chrome?.runtime?.getURL) return chrome.runtime.getURL(p);
  return new URL(`../${p}`, import.meta.url).href;
}

async function loadPdfjs() {
  if (pdfjsLib) return pdfjsLib;
  const lib = await import('../vendor/pdfjs/pdf.min.mjs');
  // The worker is a module script from the extension itself (MV3 CSP: script-src 'self').
  lib.GlobalWorkerOptions.workerSrc = vendorUrl('vendor/pdfjs/pdf.worker.min.mjs');
  pdfjsLib = lib;
  return lib;
}

export class PdfError extends Error {
  constructor(message, { code = 'pdf' } = {}) {
    super(message);
    this.name = 'PdfError';
    this.code = code;
  }
}

export const SCANNED_MESSAGE = 'This PDF is scanned images; no text to read.';

/**
 * Read a PDF's text.
 * @param {ArrayBuffer|Uint8Array} data
 * @param {{ onProgress?: ({done,total}) => void, signal?: AbortSignal, fileName?: string }} opts
 * @returns {Promise<{ title: string, pages: { n: number, text: string, blocks: {text:string, heading:boolean}[] }[],
 *   numPages: number, scanned: boolean, emptyPages: number[] }>}
 */
export async function readPdf(data, { onProgress, signal, fileName = '' } = {}) {
  if (signal?.aborted) throw abortErr();
  const pdfjs = await loadPdfjs();
  // A plain Uint8Array (pdf.js refuses Node Buffers); a copy, since the worker may take the buffer.
  const bytes = new Uint8Array(data instanceof ArrayBuffer ? data.slice(0) : data);
  const inBrowser = !!globalThis.chrome?.runtime?.getURL;
  const task = pdfjs.getDocument({
    data: bytes,
    isEvalSupported: false, // MV3: no eval / new Function
    // Predefined CMaps are needed to read text in many Chinese, Japanese and Korean PDFs.
    ...(inBrowser ? { cMapUrl: vendorUrl('vendor/pdfjs/cmaps/'), cMapPacked: true } : {}),
    disableFontFace: true,
    useSystemFonts: false,
    stopAtErrors: false,
    verbosity: 0,
  });
  const stop = () => { task.destroy().catch(() => {}); };
  signal?.addEventListener?.('abort', stop);
  let doc;
  try {
    doc = await task.promise;
  } catch (e) {
    if (signal?.aborted) throw abortErr();
    if (e?.name === 'PasswordException') throw new PdfError('This PDF is protected with a password. Open it, save a copy without the password, and try again.', { code: 'password' });
    throw new PdfError('CueDeck could not read this file as a PDF.', { code: 'invalid' });
  }
  try {
    const total = doc.numPages;
    const raw = [];
    onProgress?.({ done: 0, total });
    for (let n = 1; n <= total; n++) {
      if (signal?.aborted) throw abortErr();
      let lines = [];
      let height = 0;
      let width = 0;
      let images = [];
      try {
        const page = await doc.getPage(n);
        const view = page.view || [0, 0, 0, 0];
        height = Math.abs(view[3] - view[1]);
        width = Math.abs(view[2] - view[0]);
        const tc = await page.getTextContent();
        lines = itemsToLines(tc.items).map((l) => ({ ...l, x: l.x - view[0], y: l.y - view[1] }));
        try {
          const ops = await page.getOperatorList();
          images = imageBoxes(ops.fnArray, ops.argsArray, pdfjs.OPS, view, pdfjs.Util.transform);
        } catch { images = []; }
        page.cleanup();
      } catch (e) {
        if (signal?.aborted) throw abortErr();
        lines = []; // one broken page doesn't stop the rest
      }
      raw.push({ n, height, width, lines, images });
      onProgress?.({ done: n, total });
    }
    let metaTitle = '';
    try {
      const meta = await doc.getMetadata();
      metaTitle = meta?.info?.Title || meta?.metadata?.get?.('dc:title') || '';
    } catch { /* no metadata */ }
    return buildDocument(raw, { metaTitle, fileName });
  } finally {
    signal?.removeEventListener?.('abort', stop);
    task.destroy().catch(() => {});
  }
}

/**
 * Draws pages `ns` of a PDF, one at a time, and hands each canvas to `each(n, canvas)` (awaited;
 * the canvas is freed after). The long side is about `maxSide` pixels. A page that can't be
 * drawn is skipped (as in readPdf, one broken page doesn't stop the rest) and handed to
 * `skip(n)` instead, so a caller counting pages still gets to the end; cancelling throws an
 * AbortError, not whatever pdf.js says when its worker is stopped.
 */
export async function renderPdfPages(data, ns, { maxSide = 1600, signal, each, skip } = {}) {
  if (signal?.aborted) throw abortErr();
  const pdfjs = await loadPdfjs();
  const bytes = new Uint8Array(data instanceof ArrayBuffer ? data.slice(0) : data);
  const inBrowser = !!globalThis.chrome?.runtime?.getURL;
  const task = pdfjs.getDocument({ data: bytes, isEvalSupported: false, ...(inBrowser ? { cMapUrl: vendorUrl('vendor/pdfjs/cmaps/'), cMapPacked: true } : {}), verbosity: 0 });
  const stop = () => { task.destroy().catch(() => {}); };
  signal?.addEventListener?.('abort', stop);
  try {
    const doc = await task.promise;
    for (const n of ns) {
      if (signal?.aborted) throw abortErr();
      let canvas = null;
      try {
        const page = await doc.getPage(n);
        const base = page.getViewport({ scale: 1 });
        const viewport = page.getViewport({ scale: Math.min(4, maxSide / Math.max(base.width, base.height, 1)) });
        canvas = document.createElement('canvas');
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        await page.render({ canvasContext: ctx, viewport, background: 'white' }).promise;
        page.cleanup();
      } catch {
        if (signal?.aborted) throw abortErr();
        if (canvas) canvas.width = canvas.height = 0;
        await skip?.(n);
        continue;
      }
      await each(n, canvas);
      canvas.width = canvas.height = 0;
    }
  } catch (e) {
    throw signal?.aborted ? abortErr() : e;
  } finally {
    signal?.removeEventListener?.('abort', stop);
    task.destroy().catch(() => {});
  }
}

// ---------------------------------------------------------------- embedded pictures
const PICTURE_OPS = ['paintImageXObject', 'paintInlineImageXObject', 'paintImageMaskXObject', 'paintImageXObjectRepeat'];

/**
 * Where a page's pictures are drawn, from pdf.js's operator list: [{ x, y, w, h }] from 0 to 1
 * with the origin at the top left. Tiny pictures (icons, bullets), ones that fill the page (a
 * scan or a background) and repeats are left out; at most 6.
 */
export function imageBoxes(fnArray, argsArray, OPS, view, mul) {
  const [vx, vy, vx2, vy2] = view || [0, 0, 0, 0];
  const W = Math.abs(vx2 - vx), H = Math.abs(vy2 - vy);
  if (!W || !H || !fnArray) return [];
  const paint = new Set(PICTURE_OPS.map((k) => OPS[k]).filter((v) => v != null));
  let ctm = [1, 0, 0, 1, 0, 0];
  const stack = [];
  const out = [];
  for (let i = 0; i < fnArray.length; i++) {
    const fn = fnArray[i], args = argsArray[i];
    if (fn === OPS.save) stack.push(ctm);
    else if (fn === OPS.restore) ctm = stack.pop() || ctm;
    else if (fn === OPS.transform && args) ctm = mul(ctm, args);
    else if (fn === OPS.paintFormXObjectBegin) { stack.push(ctm); if (Array.isArray(args?.[0]) && args[0].length === 6) ctm = mul(ctm, args[0]); }
    else if (fn === OPS.paintFormXObjectEnd) ctm = stack.pop() || ctm;
    else if (paint.has(fn)) {
      const pts = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([a, b]) => [ctm[0] * a + ctm[2] * b + ctm[4], ctm[1] * a + ctm[3] * b + ctm[5]]);
      const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
      const x0 = Math.max(0, (Math.min(...xs) - vx) / W), x1 = Math.min(1, (Math.max(...xs) - vx) / W);
      const top = Math.max(0, 1 - (Math.max(...ys) - vy) / H), bottom = Math.min(1, 1 - (Math.min(...ys) - vy) / H);
      const b = { x: x0, y: top, w: x1 - x0, h: bottom - top };
      if (b.w >= 0.08 && b.h >= 0.05 && b.w * b.h >= 0.015 && b.w * b.h <= 0.85) out.push(b);
    }
  }
  // Pictures drawn on top of each other (a picture and its mask, tiles of one image) are one.
  const merged = [];
  for (const b of out) {
    const m = merged.find((o) => overlap(o, b) > 0.5);
    if (m) Object.assign(m, union(m, b)); else merged.push({ ...b });
  }
  return merged.sort((a, b) => a.y - b.y || a.x - b.x).slice(0, 6).map(roundBox);
}

const union = (a, b) => {
  const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
};
/** How much of the smaller box the two share. */
export function overlap(a, b) {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  if (w <= 0 || h <= 0) return 0;
  return (w * h) / Math.min(a.w * a.h, b.w * b.h);
}
const roundBox = (b) => ({ x: +b.x.toFixed(4), y: +b.y.toFixed(4), w: +b.w.toFixed(4), h: +b.h.toFixed(4) });

/** "[Figure 3: a cell, labels nucleus, membrane]" (or "[Figure 3]"). */
export function figureMarker(n, label = '') {
  const l = String(label || '').replace(/[\[\]\n]+/g, ' ').replace(/\s+/g, ' ').trim();
  return l ? `[Figure ${n}: ${l}]` : `[Figure ${n}]`;
}

function abortErr() {
  const e = new Error('Cancelled');
  e.name = 'AbortError';
  return e;
}

// ---------------------------------------------------------------- lines
const ws = (s) => String(s ?? '').replace(/[\s ]+/g, ' ');

/**
 * pdf.js text items → lines: [{ text, x, y, size }]. A new line starts at hasEOL, or when the
 * baseline moves by more than half the font size, or when the text jumps back to the left.
 */
export function itemsToLines(items) {
  const out = [];
  let cur = null;
  const push = () => {
    if (!cur) return;
    const text = ws(cur.text).trim();
    if (text) out.push({ text, x: cur.x, y: cur.y, size: cur.chars ? round(cur.sizeSum / cur.chars) : cur.size });
    cur = null;
  };
  for (const it of items || []) {
    if (!it || typeof it.str !== 'string') continue; // marked-content markers
    const t = it.transform || [1, 0, 0, 1, 0, 0];
    const size = Math.abs(Math.hypot(t[2], t[3])) || Math.abs(it.height) || 0;
    const x = t[4], y = t[5];
    if (!it.str.length) {
      if (it.hasEOL) push();
      continue;
    }
    if (cur) {
      const tol = Math.max(cur.size, size, 1) * 0.5;
      const back = x < cur.x - 1 && x < cur.end - Math.max(size, 1) * 2;
      if (Math.abs(y - cur.y) > tol || back) push();
    }
    if (!cur) cur = { text: '', x, y, size, end: x, sizeSum: 0, chars: 0 };
    else {
      const gap = x - cur.end;
      if (gap > Math.max(size, 1) * 0.15 && !/\s$/.test(cur.text) && !/^\s/.test(it.str)) cur.text += ' ';
    }
    cur.text += it.str;
    cur.end = x + (it.width || 0);
    const len = it.str.trim().length;
    cur.sizeSum += size * len;
    cur.chars += len;
    cur.size = Math.max(cur.size, size);
    if (it.hasEOL) push();
  }
  push();
  return out;
}

function round(n) { return Math.round(n * 10) / 10; }

// ---------------------------------------------------------------- running headers and footers
const PAGE_NO = /^(?:page|p\.|pg\.?|slide|seite|página|pagina)?\s*[-–—(\[]?\s*(?:\d{1,4}|[ivxlcdm]{1,7})\s*[-–—)\]]?(?:\s*(?:of|\/|de|von|sur)\s*\d{1,4})?\.?$/i;

export function isPageNumber(text) {
  return PAGE_NO.test(ws(text).trim());
}

// The text of a header/footer with numbers blanked, so "Chapter 2 · 14" and "Chapter 2 · 15" match.
function edgeKey(text) {
  return ws(text).toLowerCase().replace(/\d+/g, '#').replace(/\b[ivxlcdm]{1,7}\b/g, '#').replace(/[^\p{L}\p{N}#]+/gu, ' ').trim();
}

// Lines that may be a header or footer: the first and last two in reading order, and the two
// highest and two lowest on the page.
function edgeLines(page) {
  const lines = page.lines;
  const set = new Set([...lines.slice(0, 2), ...lines.slice(-2)]);
  if (lines.some((l) => l.y != null)) {
    const byY = [...lines].filter((l) => l.y != null).sort((a, b) => b.y - a.y);
    for (const l of [...byY.slice(0, 2), ...byY.slice(-2)]) set.add(l);
  }
  // Only lines near the top or bottom edge, when the page height is known.
  return [...set].filter((l) => !page.height || l.y == null || l.y > page.height * 0.88 || l.y < page.height * 0.12);
}

/**
 * Drop running headers/footers (edge lines whose text, numbers aside, repeats on most pages) and
 * page numbers. pages: [{ n, height?, lines: [{ text, y?, size? }] }] → same shape, lines filtered.
 */
export function stripRunning(pages) {
  const N = pages.length;
  const counts = new Map();
  const edges = pages.map((p) => {
    const e = edgeLines(p);
    for (const k of new Set(e.map((l) => edgeKey(l.text)).filter(Boolean))) counts.set(k, (counts.get(k) || 0) + 1);
    return new Set(e);
  });
  const need = N >= 3 ? Math.max(Math.ceil(N * 0.5), Math.min(N, 3)) : Infinity;
  return pages.map((p, i) => ({
    ...p,
    lines: p.lines.filter((l) => {
      if (!edges[i].has(l)) return true;
      if (isPageNumber(l.text)) return false;
      const k = edgeKey(l.text);
      return !(k && counts.get(k) >= need && k.length <= 160);
    }),
  }));
}

// ---------------------------------------------------------------- paragraphs
// The usual line spacing: a low percentile of the gaps, since paragraph gaps are the bigger ones.
function lineStep(nums) {
  const a = nums.filter((n) => Number.isFinite(n) && n > 0).sort((x, y) => x - y);
  return a.length ? a[Math.floor((a.length - 1) * 0.3)] : 0;
}

/** The body-text size: the size most characters are set in. */
export function bodySize(pages) {
  const w = new Map();
  for (const p of pages) for (const l of p.lines) {
    if (!l.size) continue;
    const k = Math.round(l.size * 2) / 2;
    w.set(k, (w.get(k) || 0) + l.text.length);
  }
  let best = 0, n = -1;
  for (const [k, v] of w) if (v > n) { best = k; n = v; }
  return best;
}

const BULLET = /^(?:[•◦▪▫‣∙●○■□–—*-]|\(?\d{1,2}[.)]|\(?[a-z][.)])\s+/;

/** Join two lines of one paragraph, undoing a hyphen that only split a word at the line end. */
export function joinLines(a, b) {
  if (!a) return b;
  if (!b) return a;
  if (/\p{L}[-\u00ad]$/u.test(a) && /^\p{Ll}/u.test(b)) return a.slice(0, -1) + b; // "differ-" + "entiable"
  if (/[\p{L}\p{N}]-$/u.test(a) && /^[\p{Lu}\p{N}]/u.test(b)) return a + b; // "Euler-" + "Lagrange", "1990-" + "95"
  return a + ' ' + b;
}

/**
 * One page's lines → blocks [{ text, heading }]. A new block starts at a bigger vertical gap than
 * the usual line spacing, at a change of font size, at a heading (text clearly larger than the
 * body) and at a bullet.
 */
export function linesToBlocks(lines, { body = 0 } = {}) {
  const gaps = [];
  for (let i = 1; i < lines.length; i++) {
    const a = lines[i - 1], b = lines[i];
    if (a.y == null || b.y == null) continue;
    const g = a.y - b.y;
    if (g > 0 && Math.abs((a.size || 0) - (b.size || 0)) < 0.6) gaps.push(g);
  }
  const step = lineStep(gaps);
  const isHeading = (l) => body > 0 && l.size >= body * 1.18 && l.text.length <= 150;
  const blocks = [];
  let cur = null;
  let prev = null;
  for (const l of lines) {
    if (l.figure) {
      if (cur) blocks.push(cur);
      blocks.push({ text: l.text, heading: false });
      cur = null; prev = null;
      continue;
    }
    const heading = isHeading(l);
    let brk = !cur;
    if (cur && prev) {
      const g = prev.y != null && l.y != null ? prev.y - l.y : null;
      if (heading !== cur.heading) brk = true;
      else if (Math.abs((prev.size || 0) - (l.size || 0)) > Math.max(0.8, (body || 10) * 0.1)) brk = true;
      else if (g != null && step > 0 && (g > step * 1.4 || g < -step * 0.5)) brk = true;
      else if (g != null && !step && g > (l.size || 10) * 1.9) brk = true;
      else if (!heading && BULLET.test(l.text)) brk = true;
    }
    if (brk) {
      if (cur) blocks.push(cur);
      cur = { text: l.text, heading };
    } else {
      cur.text = joinLines(cur.text, l.text);
    }
    prev = l;
  }
  if (cur) blocks.push(cur);
  return blocks.map((b) => ({ text: b.text.replace(/\s+/g, ' ').trim(), heading: b.heading })).filter((b) => b.text);
}

// ---------------------------------------------------------------- title
const JUNK_TITLE = /^(?:untitled|untitled document|document\d*|slide\s*\d*|presentation\d*|microsoft (?:word|powerpoint)|title|none|null|unknown|pdf|scan\w*|img[_ -]?\d+|\d+)$/i;

export function cleanMetaTitle(t) {
  let s = ws(t).trim();
  s = s.replace(/^microsoft (?:word|powerpoint|excel)\s*-\s*/i, '').replace(/\.(?:docx?|pptx?|pdf|tex|odt|key|pages|indd|rtf)$/i, '').trim();
  if (s.length < 3 || JUNK_TITLE.test(s) || /^[\w-]+\.(?:dvi|ps)$/i.test(s) || /^[a-z0-9_-]+$/i.test(s) && /[_]|\d{4,}/.test(s)) return '';
  return s.length > 200 ? s.slice(0, 199) + '…' : s;
}

export function titleFromFileName(name) {
  return ws(String(name || '').replace(/\.pdf$/i, '').replace(/[_]+/g, ' ')).trim() || 'PDF document';
}

/** The largest text on the first page with text (consecutive lines of that size joined). */
export function largestText(page, body = 0) {
  if (!page?.lines?.length) return '';
  const max = Math.max(...page.lines.map((l) => l.size || 0));
  if (!max || (body && max < body * 1.15)) return '';
  const parts = [];
  let started = false;
  for (const l of page.lines) {
    const big = Math.abs((l.size || 0) - max) < 0.6;
    if (big) { parts.push(l.text); started = true; } else if (started) break;
    if (parts.length >= 3) break;
  }
  const t = parts.join(' ').replace(/\s+/g, ' ').trim();
  return t.length >= 3 && t.length <= 200 && /\p{L}/u.test(t) ? t : '';
}

// ---------------------------------------------------------------- whole document
const MIN_PAGE_TEXT = 15; // fewer characters than this on a page: treated as no text layer

/** Raw pages (lines) → { title, pages: [{ n, text, blocks }], numPages, scanned, emptyPages }. */
export function buildDocument(raw, { metaTitle = '', fileName = '' } = {}) {
  const stripped = stripRunning(raw);
  const body = bodySize(stripped);
  const figures = [];
  const pages = stripped.map((p) => {
    const plain = linesToBlocks(p.lines, { body }).map((b) => b.text).join('\n\n');
    if (plain.replace(/\s/g, '').length < MIN_PAGE_TEXT) return { n: p.n, text: '', blocks: [] };
    const lines = withFigures(p, figures, body);
    const blocks = linesToBlocks(lines, { body });
    return { n: p.n, text: blocks.map((b) => b.text).join('\n\n'), blocks };
  });
  const emptyPages = pages.filter((p) => !p.text).map((p) => p.n);
  const scanned = pages.length > 0 && emptyPages.length === pages.length;
  const first = stripped.find((p) => p.lines.length);
  const title = cleanMetaTitle(metaTitle) || largestText(first, body) || titleFromFileName(fileName);
  return { title, pages, numPages: raw.length, scanned, emptyPages, figures };
}

/**
 * A text page's lines with a "[Figure n]" line where each embedded picture starts. Short lines
 * inside a picture (a diagram's labels set as text) move into its marker. Adds to `figures`:
 * { n, page, box, labels }.
 */
export function withFigures(p, figures, body = 0) {
  const imgs = p.images || [];
  if (!imgs.length || !p.height) return p.lines;
  const W = p.width || p.height * 0.77;
  let lines = [...p.lines];
  const placed = imgs.map((box) => {
    const inside = (l) => l.y != null && l.x != null && 1 - l.y / p.height >= box.y && 1 - l.y / p.height <= box.y + box.h
      && l.x / W >= box.x - 0.01 && l.x / W <= box.x + box.w;
    const labels = lines.filter((l) => inside(l) && l.text.length <= 40).map((l) => l.text);
    lines = lines.filter((l) => !(inside(l) && l.text.length <= 40));
    const n = figures.length + 1;
    figures.push({ n, page: p.n, box, labels });
    return { n, box, labels };
  });
  for (const f of placed) {
    const topY = (1 - f.box.y) * p.height; // the picture's top, in the page's upward y
    const at = lines.findIndex((l) => !l.figure && l.y != null && l.y < topY);
    const line = { text: figureMarker(f.n, f.labels.join(', ')), y: topY, size: body, figure: true };
    if (at < 0) lines.push(line); else lines.splice(at, 0, line);
  }
  return lines;
}

/**
 * Pages → the segments the generator uses for transcripts: one per paragraph, with the page
 * number where a transcript has its time (start = end = page) and `page` set, so the prompt
 * labels paragraphs "[p. 3]" and cards carry the page. Pages given only as text split at blank lines.
 */
export function pdfSegments(pages) {
  const out = [];
  for (const p of pages || []) {
    const blocks = p.blocks?.length ? p.blocks : String(p.text || '').split(/\n\s*\n/).map((text) => ({ text, heading: false }));
    for (const b of blocks) {
      const text = ws(b.text).trim();
      if (!text) continue;
      const seg = { start: p.n, end: p.n, page: p.n, text };
      if (b.heading) seg.heading = true;
      out.push(seg);
    }
  }
  return out;
}

/** "p. 3" / "pp. 3–7" for a page range. */
export function pageLabel(from, to = from) {
  if (from == null) return '';
  return to != null && to !== from ? `pp. ${from}–${to}` : `p. ${from}`;
}
