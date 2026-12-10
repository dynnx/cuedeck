// Small shared helpers. No browser-only APIs here so Node tests can import it.

export const uid = () =>
  Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

export function fmtTime(sec) {
  if (sec == null || !isFinite(sec)) return '';
  sec = Math.max(0, Math.floor(sec));
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  const mm = h ? String(m).padStart(2, '0') : String(m);
  return (h ? h + ':' : '') + mm + ':' + String(s).padStart(2, '0');
}

// "1:02:03", "62:03", "45", "1h2m3s", "90s" -> seconds. Returns null when it can't parse.
export function parseTime(str) {
  if (str == null) return null;
  str = String(str).trim();
  if (!str) return null;
  const hms = str.match(/^(?:(\d+)h)?\s*(?:(\d+)m)?\s*(?:(\d+(?:\.\d+)?)s)?$/i);
  if (hms && (hms[1] || hms[2] || hms[3])) {
    return (+hms[1] || 0) * 3600 + (+hms[2] || 0) * 60 + (+hms[3] || 0);
  }
  const parts = str.split(':').map((p) => p.trim());
  if (parts.some((p) => !/^\d+(?:[.,]\d+)?$/.test(p))) return null;
  return parts.reduce((acc, p) => acc * 60 + parseFloat(p.replace(',', '.')), 0);
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'" };
export function decodeEntities(s) {
  return String(s).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+\d*);/gi, (m, e) => {
    if (e[0] === '#') {
      const code = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return isFinite(code) ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

export function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function stripHtml(s) {
  // Line breaks and the ends of cells, items and blocks become spaces so words don't run together.
  // Sanitized first, so a "<" in text ("a<b and c>d", "\(a<b\)") is kept, not read as a tag.
  return decodeEntities(sanitizeHtml(s).replace(/<br\s*\/?>|<\/(?:td|th|li|tr|p|div)>/gi, ' ').replace(/<[^>]*>/g, ''))
    .replace(/ {2,}/g, ' ').trim();
}

// Rough token estimate that works across providers (≈4 chars/token for English,
// denser for CJK). Good enough for chunk sizing.
export function estimateTokens(text) {
  if (!text) return 0;
  const cjk = (text.match(/[぀-ヿ㐀-鿿가-힯]/g) || []).length;
  return Math.ceil((text.length - cjk) / 4 + cjk * 1.2);
}

export function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(t);
      reject(abortError());
    }, { once: true });
  });
}

export function abortError() {
  const e = new Error('Cancelled');
  e.name = 'AbortError';
  return e;
}

export function normalizeForCompare(s) {
  return stripHtml(s)
    .toLowerCase()
    .replace(/\{\{c\d+::(.*?)(::.*?)?\}\}/g, '$1')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const STOP = new Set(('a an the of to in on for and or is are was were be been being it its this that these those ' +
  'what which who whom whose how why when where does do did with by from as at into about than then so such ' +
  'can could would should will may might must you your we our they their he she his her i me my not no').split(' '));

export function wordSet(s) {
  return new Set(normalizeForCompare(s).split(' ').filter((w) => w && !STOP.has(w)));
}

export function jaccard(a, b) {
  if (!a.size && !b.size) return 1;
  let inter = 0;
  for (const w of a) if (b.has(w)) inter++;
  return inter / (a.size + b.size - inter);
}

// Simple, stable 32-bit hash (FNV-1a) -> base36 string. Used for GUIDs and media names.
export function hash(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

export function clamp(n, lo, hi) {
  return Math.min(hi, Math.max(lo, n));
}

export function fillTemplate(tpl, vars) {
  return String(tpl ?? '').replace(/\{(\w+)\}/g, (m, k) => (vars[k] != null ? String(vars[k]) : ''));
}

// Anki deck names: "::" separates levels; strip characters Anki rejects and collapse spaces.
export function cleanDeckName(name) {
  return String(name ?? '')
    .split('::')
    .map((p) => p.replace(/["\n\r\t]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120))
    .filter(Boolean)
    .join('::') || 'CueDeck';
}

export function cleanTag(t) {
  return String(t ?? '').trim().replace(/\s+/g, '_').replace(/["]/g, '').slice(0, 80);
}

export function dataUrlToBase64(dataUrl) {
  const i = String(dataUrl).indexOf(',');
  return i >= 0 ? dataUrl.slice(i + 1) : dataUrl;
}

export function dataUrlMime(dataUrl) {
  const m = /^data:([^;,]+)/.exec(dataUrl || '');
  return m ? m[1] : 'application/octet-stream';
}

export function extForMime(mime) {
  return ({
    'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif',
    'audio/webm': 'webm', 'audio/mp4': 'm4a', 'audio/ogg': 'ogg', 'audio/mpeg': 'mp3', 'audio/wav': 'wav',
  })[String(mime).split(';')[0]] || 'bin';
}

export function base64ToBytes(b64) {
  if (typeof atob === 'function') {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  return new Uint8Array(Buffer.from(b64, 'base64'));
}

export function bytesToBase64(bytes) {
  if (typeof btoa === 'function') {
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
  }
  return Buffer.from(bytes).toString('base64');
}

// Whitelist sanitiser for card HTML (model output and pasted text end up inside Anki,
// which runs card JavaScript, so only simple formatting survives).
// Tables (for small comparisons) are allowed, but like every other tag they lose all attributes.
// Every "<" and ">" that isn't part of a tag kept becomes "&lt;" / "&gt;": a tag left open at the
// end ("<img src=x onerror=…") would otherwise swallow whatever HTML is put after the field (a
// cloze gap, a closing </p>) and come back to life with its attributes. The output is safe to join.
//
// Math cards are full of "<": "\(a<b\) … x>y", "$$0<x<1$$", "a<b and c>d". So:
// - Inside LaTeX (\( \), \[ \], $$ $$, and $ $ as Pandoc reads it) a "<" is never a tag, except the
//   line break an editor puts there (<br>, <div>).
// - Elsewhere a tag is one only in its exact shape: a known HTML name, then only name=value
//   attributes, then ">" or "/>". "<b and c>" or "<y>" is text. Allowed tags keep no attributes
//   (a link its http(s) href, a picture its data-URL src); other HTML is dropped, its text kept.
// The iPhone has the same rules (ios/Core/Sources/CueDeckCore/CardHTML.swift sanitize); the cases
// both must pass are in ios/Core/Tests/CueDeckCoreTests/Fixtures/card-text.json.
const ALLOWED = new Set(['b', 'strong', 'i', 'em', 'u', 'code', 'br', 'sub', 'sup', 'span', 'div', 'p', 'ul', 'ol', 'li', 'a', 'img', 'mark', 's', 'small', 'pre',
  'table', 'thead', 'tbody', 'tr', 'th', 'td']);
// Other HTML element names: the tag goes, its text stays. (No one-letter names: "p<q>r" is text.)
const DROPPED = new Set(('html head body title meta link base style script noscript template iframe frame frameset object embed param applet ' +
  'svg math canvas video audio source track picture image form input button select option optgroup textarea label fieldset legend ' +
  'datalist output progress meter details summary dialog menu nav header footer main section article aside address hgroup search ' +
  'h1 h2 h3 h4 h5 h6 hr blockquote figure figcaption dl dt dd abbr cite dfn kbd samp var time data ruby rt rp bdi bdo wbr ins del ' +
  'caption colgroup col tfoot area map center font big strike tt marquee blink xmp listing plaintext foreignobject slot portal ' +
  'nobr noembed noframes basefont bgsound keygen spacer acronym').split(' '));
const DROP_WHOLE = /<(script|style|iframe|object|embed|svg|math|template|noscript)\b[\s\S]*?<\/\1\s*>/gi;
const COMMENT = /<!--[\s\S]*?-->/g;
const TAG_AT = /<(\/?)([a-zA-Z][a-zA-Z0-9]*)((?:(?:\s+|(?<=["']))[^\s"'<>/=]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))*)\s*\/?>/y;
const MATH_BREAK_AT = /<br\s*\/?>|<\/?div>/iy;
const HREF = /\bhref\s*=\s*"(https?:[^"<>]*)"/i;
const SRC = /\bsrc\s*=\s*"((?:data:image\/[a-z+]+;base64,|cuedeck-)[^"<>]*)"/i;
const isSpace = (c) => c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\f' || c === '\v' || c === '\u00a0';
const isDigit = (c) => c >= '0' && c <= '9';

/**
 * Where LaTeX math ends when it starts at s[i], or -1: \( … \), \[ … \], $$ … $$, or $ … $ with no
 * space inside either dollar, no digit after the closing one and no line break ("$5 and $10" is
 * money). Shared by sanitizeHtml and the Markdown export.
 */
export function mathEnd(s, i) {
  if (s[i] === '\\' && (s[i + 1] === '(' || s[i + 1] === '[')) {
    const j = s.indexOf(s[i + 1] === '(' ? '\\)' : '\\]', i + 2);
    return j < 0 ? -1 : j + 2;
  }
  if (s[i] !== '$' || s[i - 1] === '\\') return -1;
  if (s[i + 1] === '$') {
    const j = s.indexOf('$$', i + 2);
    return j < 0 ? -1 : j + 2;
  }
  if (s[i - 1] === '$' || i + 1 >= s.length || isSpace(s[i + 1])) return -1;
  for (let j = i + 1; j < s.length && j - i <= 201; j++) {
    if (s[j] === '\n') return -1;
    if (s[j] !== '$' || s[j - 1] === '\\') continue;
    return j > i + 1 && !isSpace(s[j - 1]) && s[j + 1] !== '$' && !isDigit(s[j + 1] || '') ? j + 1 : -1;
  }
  return -1;
}

function keptTag(m) {
  const t = m[2].toLowerCase();
  if (!ALLOWED.has(t)) return DROPPED.has(t) ? '' : null;
  if (m[1]) return `</${t}>`;
  if (t === 'a') {
    const href = HREF.exec(m[3])?.[1];
    return href ? `<a href="${href}">` : '<a>';
  }
  if (t === 'img') {
    const src = SRC.exec(m[3])?.[1];
    return src ? `<img src="${src}">` : '';
  }
  return `<${t}>`;
}

export function sanitizeHtml(html) {
  const s = String(html ?? '').replace(DROP_WHOLE, '').replace(COMMENT, '');
  let out = '';
  for (let i = 0; i < s.length;) {
    const c = s[i];
    if (c === '\\' && s[i + 1] === '$') { out += '\\$'; i += 2; continue; }
    const end = c === '\\' || c === '$' ? mathEnd(s, i) : -1;
    if (end > 0) {
      // LaTeX: every "<" and ">" is text, but for the line breaks an editor makes.
      for (let j = i; j < end;) {
        MATH_BREAK_AT.lastIndex = j;
        const m = s[j] === '<' && MATH_BREAK_AT.exec(s);
        if (m && j + m[0].length <= end) { out += /^<br/i.test(m[0]) ? '<br>' : m[0].toLowerCase(); j += m[0].length; continue; }
        out += s[j] === '<' ? '&lt;' : s[j] === '>' ? '&gt;' : s[j];
        j++;
      }
      i = end;
      continue;
    }
    if (c === '<') {
      TAG_AT.lastIndex = i;
      const m = TAG_AT.exec(s);
      const tag = m && keptTag(m);
      if (tag != null) { out += tag; i += m[0].length; continue; }
      out += '&lt;';
    } else out += c === '>' ? '&gt;' : c;
    i++;
  }
  return out;
}

/** A data: URL of the given kind ('image' or 'audio') that can't break out of a quoted attribute. */
export function isDataUrl(s, kind = 'image') {
  return typeof s === 'string' && new RegExp(`^data:${kind}/[\\w.+-]+(?:;[\\w.+-]+(?:=[\\w.+-]+)?)*,[^"<>]*$`, 'i').test(s);
}

// The answer text(s) of a card: the cloze deletions for cloze cards, else the back.
export function clozeAnswers(text) {
  return [...String(text ?? '').matchAll(/\{\{c\d+::([\s\S]*?)(?:::[\s\S]*?)?\}\}/g)].map((m) => m[1]);
}

// Trim plain text to about maxWords at word boundaries, marking cuts with "…".
export function trimWords(text, maxWords, { cutStart = false } = {}) {
  const words = String(text ?? '').replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  if (words.length <= maxWords) return words.join(' ');
  if (cutStart) return '…' + words.slice(words.length - maxWords).join(' ');
  return words.slice(0, maxWords).join(' ') + '…';
}
