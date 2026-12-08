// PDF → text pages, for making cards from lecture notes, textbook chapters and slides.
// Reading uses the vendored pdf.js (Mozilla, Apache-2.0, vendor/pdfjs/); everything after the
// text items (lines, paragraphs, headers, hyphens, title) is plain functions so Node tests can
// run them on fake pages. No OCR: a scanned PDF comes back with empty page text and scanned: true.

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
      try {
        const page = await doc.getPage(n);
        const view = page.view || [0, 0, 0, 0];
        height = Math.abs(view[3] - view[1]);
        const tc = await page.getTextContent();
        lines = itemsToLines(tc.items).map((l) => ({ ...l, y: l.y - view[1] }));
        page.cleanup();
      } catch (e) {
        if (signal?.aborted) throw abortErr();
        lines = []; // one broken page doesn't stop the rest
      }
      raw.push({ n, height, lines });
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
  const pages = stripped.map((p) => {
    const blocks = linesToBlocks(p.lines, { body });
    const text = blocks.map((b) => b.text).join('\n\n');
    return text.replace(/\s/g, '').length >= MIN_PAGE_TEXT ? { n: p.n, text, blocks } : { n: p.n, text: '', blocks: [] };
  });
  const emptyPages = pages.filter((p) => !p.text).map((p) => p.n);
  const scanned = pages.length > 0 && emptyPages.length === pages.length;
  const first = stripped.find((p) => p.lines.length);
  const title = cleanMetaTitle(metaTitle) || largestText(first, body) || titleFromFileName(fileName);
  return { title, pages, numPages: raw.length, scanned, emptyPages };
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
