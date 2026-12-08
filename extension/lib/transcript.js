// Transcript parsing + normalisation. Every parser returns segments: [{start, end, text}] in seconds.
import { decodeEntities, fmtTime, parseTime } from './util.js';

// ---- YouTube json3 (timedtext fmt=json3) ----
export function parseJson3(data) {
  const json = typeof data === 'string' ? JSON.parse(data) : data;
  const out = [];
  for (const ev of json.events || []) {
    if (!ev.segs) continue;
    const text = ev.segs.map((s) => s.utf8 || '').join('');
    if (!text.trim()) continue; // rolling auto-caption events that only carry "\n"
    const start = (ev.tStartMs || 0) / 1000;
    const end = start + (ev.dDurationMs || 0) / 1000;
    out.push({ start, end, text });
  }
  return finalize(out);
}

// ---- YouTube srv1/srv3 XML timedtext ----
export function parseTimedTextXml(xml) {
  const out = [];
  // srv1: <text start="1.2" dur="3.4">..</text>
  const re1 = /<text\b([^>]*)>([\s\S]*?)<\/text>/g;
  let m;
  while ((m = re1.exec(xml))) {
    const a = attrs(m[1]);
    const start = parseFloat(a.start || '0');
    out.push({ start, end: start + parseFloat(a.dur || '0'), text: stripTags(m[2]) });
  }
  if (out.length) return finalize(out);
  // srv3: <p t="1200" d="3400">..<s>..</s></p>
  const re3 = /<p\b([^>]*)>([\s\S]*?)<\/p>/g;
  while ((m = re3.exec(xml))) {
    const a = attrs(m[1]);
    if (a.t == null) continue;
    const start = parseInt(a.t, 10) / 1000;
    out.push({ start, end: start + parseInt(a.d || '0', 10) / 1000, text: stripTags(m[2]) });
  }
  return finalize(out);
}

// ---- WebVTT ----
export function parseVtt(text) {
  const out = [];
  const blocks = String(text).replace(/\r/g, '').split(/\n{2,}/);
  for (const block of blocks) {
    const lines = block.split('\n');
    const i = lines.findIndex((l) => l.includes('-->'));
    if (i < 0) continue;
    const [a, b] = lines[i].split('-->');
    const start = vttTime(a);
    const end = vttTime(b);
    if (start == null) continue;
    const body = lines.slice(i + 1).join(' ');
    out.push({ start, end: end ?? start, text: stripTags(body) });
  }
  return finalize(dedupeRolling(out));
}

// ---- SRT ----
export function parseSrt(text) {
  // SRT is VTT with commas; the VTT parser handles both.
  return parseVtt(text);
}

// ---- TTML / DFXP (Netflix, many players) ----
export function parseTtml(xml) {
  const out = [];
  const tickRate = parseFloat((/ttp:tickRate="(\d+)"/.exec(xml) || [])[1] || '10000000');
  const re = /<p\b([^>]*)>([\s\S]*?)<\/p>/g;
  let m;
  while ((m = re.exec(xml))) {
    const a = attrs(m[1]);
    const start = ttmlTime(a.begin, tickRate);
    if (start == null) continue;
    let end = ttmlTime(a.end, tickRate);
    if (end == null && a.dur) end = start + (ttmlTime(a.dur, tickRate) || 0);
    out.push({ start, end: end ?? start, text: stripTags(m[2].replace(/<br\s*\/?>/gi, ' ')) });
  }
  return finalize(out);
}

// ---- Plain text: "[12:34] text", "12:34 text", or no timestamps at all ----
export function parsePlain(text) {
  const lines = String(text).replace(/\r/g, '').split('\n').map((l) => l.trim()).filter(Boolean);
  const out = [];
  let anyTime = false;
  for (const line of lines) {
    const m = /^\[?\(?((?:\d{1,2}:)?\d{1,2}:\d{2}(?:[.,]\d+)?)\)?\]?\s*[-–—:]?\s*(.*)$/.exec(line);
    if (m && m[2]) {
      anyTime = true;
      out.push({ start: parseTime(m[1].replace(',', '.')), end: null, text: m[2] });
    } else if (m && !m[2]) {
      // timestamp on its own line (YouTube transcript panel copy/paste); text follows
      anyTime = true;
      out.push({ start: parseTime(m[1]), end: null, text: '' });
    } else if (out.length && anyTime) {
      out[out.length - 1].text += (out[out.length - 1].text ? ' ' : '') + line;
    } else {
      out.push({ start: null, end: null, text: line });
    }
  }
  if (!anyTime) {
    // No timing at all: one pseudo-segment per paragraph-ish chunk, timestamps unknown.
    return finalize(out.map((s) => ({ start: null, end: null, text: s.text })));
  }
  for (let i = 0; i < out.length; i++) {
    if (out[i].end == null) out[i].end = out[i + 1]?.start ?? out[i].start;
  }
  return finalize(out.filter((s) => s.text));
}

// Auto-detect the format of a caption payload.
export function parseAny(text, hint = '') {
  const t = String(text).trim();
  if (!t) return [];
  if (t[0] === '{') {
    try {
      const j = JSON.parse(t);
      if (j.events) return parseJson3(j);
      if (Array.isArray(j.segments)) return finalize(j.segments);
    } catch { /* fall through */ }
  }
  if (/^WEBVTT/.test(t) || /\d{2}:\d{2}[.,]\d{3}\s*-->/.test(t.slice(0, 2000))) return parseVtt(t);
  if (/<tt[\s>]|xmlns="http:\/\/www\.w3\.org\/ns\/ttml/.test(t.slice(0, 3000)) || /dfxp|ttml/i.test(hint)) return parseTtml(t);
  if (/<transcript>|<timedtext/.test(t.slice(0, 500))) return parseTimedTextXml(t);
  return parsePlain(t);
}

// Segments from YouTube's get_transcript (innertube) response.
export function parseInnertubeTranscript(json) {
  const out = [];
  const walk = (o) => {
    if (!o || typeof o !== 'object') return;
    if (o.transcriptSegmentRenderer) {
      const r = o.transcriptSegmentRenderer;
      const text = (r.snippet?.runs || []).map((x) => x.text).join('') || r.snippet?.simpleText || '';
      out.push({ start: +r.startMs / 1000, end: +r.endMs / 1000, text });
      return;
    }
    for (const k in o) walk(o[k]);
  };
  walk(json);
  return finalize(out);
}

// ---- normalisation ----
const NOISE = /^\s*[[(](music|applause|laughter|laughs|silence|inaudible|no audio|background music|music playing|cheering|♪+)[\])]\s*$/i;

export function finalize(segs) {
  const out = [];
  for (const s of segs) {
    let text = decodeEntities(String(s.text ?? ''))
      .replace(/​/g, '')
      .replace(/\s+/g, ' ')
      .replace(/^>>\s*/, '')
      .trim();
    if (!text || NOISE.test(text) || /^♪+$/.test(text)) continue;
    out.push({ start: num(s.start), end: num(s.end), text });
  }
  out.sort((a, b) => (a.start ?? 0) - (b.start ?? 0));
  return out;
}

function num(v) {
  return v == null || !isFinite(+v) ? null : +v;
}

// VTT from auto-captions often repeats the previous line ("rolling" captions). Drop exact
// repeats and strip a repeated prefix.
function dedupeRolling(segs) {
  const out = [];
  for (const s of segs) {
    const prev = out[out.length - 1];
    if (prev && s.text === prev.text) {
      prev.end = Math.max(prev.end ?? 0, s.end ?? 0);
      continue;
    }
    if (prev && s.text.startsWith(prev.text + ' ')) {
      s.text = s.text.slice(prev.text.length + 1);
    }
    out.push(s);
  }
  return out;
}

export function hasTiming(segs) {
  return segs.some((s) => s.start != null);
}

// Segments from a PDF (lib/pdf.js pdfSegments) carry `page`, and hold the page number in
// start/end where a transcript holds seconds.
export function isPaged(segs) {
  return Array.isArray(segs) && segs.some((s) => s.page != null);
}

// Where a paragraph sits: "[12:05] " for a transcript, "[p. 3] " for a document, '' if unknown.
export function posLabel(p) {
  if (p.page != null) return `[p. ${p.page}] `;
  return p.start != null ? `[${fmtTime(p.start)}] ` : '';
}

export function transcriptDuration(segs) {
  let max = 0;
  for (const s of segs) max = Math.max(max, s.end ?? 0, s.start ?? 0);
  return max;
}

export function wordCount(segs) {
  return segs.reduce((n, s) => n + s.text.split(/\s+/).filter(Boolean).length, 0);
}

export function sliceSegments(segs, from, to) {
  if (from == null && to == null) return segs;
  return segs.filter((s) => {
    if (s.start == null) return true;
    if (from != null && (s.end ?? s.start) < from) return false;
    if (to != null && s.start > to) return false;
    return true;
  });
}

// Group raw caption lines into readable paragraphs of ~targetSec seconds, breaking at
// sentence ends where possible. Used for both the LLM input and the transcript view.
// Document segments (with `page`) group by page instead: a paragraph never spans two pages,
// a heading is a paragraph of its own (heading: true), and small paragraphs on one page join up to about targetChars.
export function paragraphs(segs, targetSec = 25) {
  if (isPaged(segs)) return pageParagraphs(segs);
  const out = [];
  let cur = null;
  for (const s of segs) {
    if (!cur) {
      cur = { start: s.start, end: s.end, text: s.text, segs: [s] };
      continue;
    }
    const span = (s.start ?? 0) - (cur.start ?? 0);
    const sentenceEnd = /[.!?。！？]["')\]]?$/.test(cur.text);
    if ((cur.start != null && span >= targetSec && sentenceEnd) || (cur.start != null && span >= targetSec * 2) ||
        (cur.start == null && cur.text.length > 600)) {
      out.push(cur);
      cur = { start: s.start, end: s.end, text: s.text, segs: [s] };
    } else {
      cur.text += ' ' + s.text;
      cur.end = s.end ?? cur.end;
      cur.segs.push(s);
    }
  }
  if (cur) out.push(cur);
  return out;
}

function pageParagraphs(segs, targetChars = 700) {
  const out = [];
  let cur = null;
  for (const s of segs) {
    const brk = !cur || cur.page !== s.page || s.heading || cur.heading ||
      (cur.text.length + s.text.length > targetChars && cur.text.length >= 200);
    if (brk) {
      if (cur) out.push(cur);
      cur = { start: s.start, end: s.end, page: s.page, text: s.text, segs: [s] };
      if (s.heading) cur.heading = true;
    } else {
      cur.text += ' ' + s.text;
      cur.segs.push(s);
    }
  }
  if (cur) out.push(cur);
  return out;
}

// Plain-text excerpt of the transcript around second t: the segments overlapping
// [t - before, t + after], trimmed to about maxWords at word boundaries. A leading or
// trailing "…" marks text that was cut. '' when there is no timing.
export function contextAround(segs, t, { before = 10, after = 25, maxWords = 60 } = {}) {
  if (!Array.isArray(segs) || t == null || !isFinite(t)) return '';
  const from = t - before, to = t + after;
  const hit = segs.filter((s) => s.start != null && s.start < to && Math.max(s.end ?? s.start, s.start) > from);
  if (!hit.length) return '';
  const firstIdx = segs.indexOf(hit[0]);
  const lastIdx = segs.indexOf(hit[hit.length - 1]);
  const words = hit.map((s) => s.text).join(' ').replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  if (!words.length) return '';
  let a = 0, b = words.length;
  if (b - a > maxWords) {
    // Keep the window centred near t: words before t get a share proportional to `before`.
    const lead = Math.round(maxWords * before / (before + after));
    const tIdx = Math.round(words.length * Math.max(0, Math.min(1, (t - hit[0].start) / Math.max(1, (hit[hit.length - 1].end ?? hit[hit.length - 1].start) - hit[0].start))));
    a = Math.max(0, Math.min(words.length - maxWords, tIdx - lead));
    b = a + maxWords;
  }
  let text = words.slice(a, b).join(' ');
  // Mark a cut when words were dropped, or when the excerpt starts/ends mid-sentence inside a longer transcript.
  const startCut = a > 0 || (firstIdx > 0 && !/^[\p{Lu}\d"'(¿¡]/u.test(text));
  const endCut = b < words.length || (lastIdx < segs.length - 1 && !/[.!?。！？]["')\]]?$/.test(text));
  if (startCut) text = '…' + text;
  if (endCut) text = text.replace(/[,;:\s]+$/, '') + '…';
  return text;
}

// Text handed to the model: "[m:ss] paragraph" lines ("[p. 3] paragraph" for a document).
export function toPromptText(segs) {
  return paragraphs(segs)
    .map((p) => posLabel(p) + p.text)
    .join('\n');
}

export function toPlainText(segs, withTimes = true) {
  return paragraphs(segs)
    .map((p) => (withTimes ? posLabel(p) : '') + p.text)
    .join('\n\n');
}

// The text of one document page (segments with `page`), for card context.
export function pageText(segs, page) {
  return (segs || []).filter((s) => s.page === page).map((s) => s.text).join('\n');
}

export function toSrt(segs) {
  const t = (s) => {
    const ms = Math.round((s || 0) * 1000);
    const h = Math.floor(ms / 3600000), m = Math.floor(ms / 60000) % 60, sec = Math.floor(ms / 1000) % 60;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')},${String(ms % 1000).padStart(3, '0')}`;
  };
  return segs.map((s, i) => `${i + 1}\n${t(s.start)} --> ${t(s.end ?? s.start)}\n${s.text}\n`).join('\n');
}

// ---- helpers ----
function attrs(s) {
  const o = {};
  const re = /([\w:.-]+)\s*=\s*"([^"]*)"/g;
  let m;
  while ((m = re.exec(s))) o[m[1].replace(/^.*:/, '')] = m[2];
  return o;
}

function stripTags(s) {
  return decodeEntities(String(s).replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim();
}

function vttTime(s) {
  if (!s) return null;
  const m = /(?:(\d+):)?(\d{1,2}):(\d{2})[.,](\d{1,3})/.exec(s);
  if (!m) return null;
  return (+m[1] || 0) * 3600 + +m[2] * 60 + +m[3] + +m[4].padEnd(3, '0') / 1000;
}

function ttmlTime(v, tickRate) {
  if (!v) return null;
  if (/t$/.test(v)) return parseInt(v, 10) / tickRate;
  if (/ms$/.test(v)) return parseFloat(v) / 1000;
  if (/s$/.test(v)) return parseFloat(v);
  const m = /(\d+):(\d{2}):(\d{2})(?:[.:](\d+))?/.exec(v);
  if (m) return +m[1] * 3600 + +m[2] * 60 + +m[3] + (m[4] ? parseFloat('0.' + m[4]) : 0);
  return null;
}
