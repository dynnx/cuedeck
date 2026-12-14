// Card generation pipeline: slice → chunk → prompt each chunk (in parallel where the
// provider allows) → parse → clean → dedupe. No length limit: a 6-hour lecture just
// becomes more chunks.
import { paragraphs, sliceSegments, toPromptText, hasTiming, contextAround, isPaged } from './transcript.js';
import { attachFigure, stripMarkers } from './figures.js';
import { systemPrompt, userPrompt, cardsSchema, wantsVisuals, rewritePrompt, selectionPrompt, repairPrompt, resolveMode, MODES } from './prompts.js';
import { normalizeVisual } from './visuals.js';
import { makeProvider, providerLimits, parseCardsJson, ProviderError, BuiltinProvider } from './providers.js';
import { heuristicCards, statementToCloze } from './heuristic.js';
import { cardIssues, isStatement, mathProblem, numericAnswer } from './quality.js';

// Plain-text math from weak models (x^4, 4√x, x^(-1/2)) becomes LaTeX \( … \).
import { tidyMath } from './math.js';
import { uid, estimateTokens, fmtTime, parseTime, wordSet, jaccard, cleanTag, abortError, sanitizeHtml, stripHtml, normalizeForCompare, clozeAnswers, trimWords } from './util.js';

export const DENSITY = {
  light: { label: 'Light', perMin: 0.5 },
  normal: { label: 'Normal', perMin: 1 },
  dense: { label: 'Dense', perMin: 2 },
  auto: { label: 'Auto', perMin: null },
};

// Split segments into chunks of at most maxTokens, cutting at paragraph boundaries.
export function chunkSegments(segs, maxTokens) {
  const paras = paragraphs(segs);
  const chunks = [];
  let cur = [];
  let tokens = 0;
  const flush = () => {
    if (!cur.length) return;
    const flat = cur.flatMap((p) => p.segs);
    chunks.push({ segs: flat, start: flat[0].start, end: flat[flat.length - 1].end ?? flat[flat.length - 1].start, tokens });
    cur = []; tokens = 0;
  };
  for (const p of paras) {
    const t = estimateTokens(p.text) + 6;
    if (tokens + t > maxTokens && cur.length) flush();
    cur.push(p);
    tokens += t;
  }
  flush();
  return chunks;
}

function splitChunk(chunk) {
  const mid = Math.floor(chunk.segs.length / 2);
  if (mid < 1) return null;
  const a = chunk.segs.slice(0, mid), b = chunk.segs.slice(mid);
  const mk = (s) => ({ segs: s, start: s[0].start, end: s[s.length - 1].end ?? s[s.length - 1].start, tokens: Math.ceil(chunk.tokens * s.length / chunk.segs.length) });
  return [mk(a), mk(b)];
}

// Minutes of speech in a section. A document section (pages, no times) is far denser than
// speech (notes pack an idea every few lines), so it counts as a minute per ~70 tokens (about
// 55 words): Normal makes roughly a card per short paragraph of notes.
function minutesOf(chunk) {
  if (chunk.start == null || chunk.end == null || isPaged(chunk.segs)) return Math.max(0.25, estimateTokens(chunk.segs.map((s) => s.text).join(' ')) / 70);
  return Math.max(0.25, (chunk.end - chunk.start) / 60);
}

// ---------- documents (PDF) ----------
// The prompts (prompts.js) are written for video transcripts. For a document the same prompts
// are reworded here: "video"/"transcript" become "document", the [m:ss] rule becomes the
// [p. N] page rule. Anything the patterns miss stays as it was, so the prompt still works.
const DOC_WORDING = [
  [/You turn video transcripts into/g, 'You turn documents (lecture notes, textbook chapters, slides) into'],
  [/Silently fix obvious speech-recognition errors \([^)]*\)/g, 'Silently fix obvious text-extraction errors (words split across lines, stray characters, page furniture)'],
  [/"t": the \[m:ss\] timestamp[^\n]*/g, '"t": the page number from the [p. N] label of the paragraph the card comes from, as a plain number (e.g. "12").'],
  [/"t":\s*"m:ss"/g, '"t":"12"'],
  [/Never say "in the video", "the speaker", "this lecture", "he\/she says"/g, 'Never say "in the document", "the author", "this chapter", "on this page", "the slide"'],
  [/\bVIDEO:/g, 'DOCUMENT:'],
  [/\bTRANSCRIPT CONTEXT\b/g, 'DOCUMENT CONTEXT'],
  [/\bTRANSCRIPT:/g, 'DOCUMENT TEXT:'],
  [/\bspoken in the video\b/g, 'used in the document'],
  [/\bvideo transcripts?\b/gi, 'documents'],
  [/\b(?:video|transcript)'s\b/g, "document's"],
  [/\b(?:Video|Transcript)\b/g, 'Document'],
  [/\b(?:video|transcript)\b/g, 'document'],
  [/\b(?:videos|transcripts)\b/g, 'documents'],
  [/\b(?:VIDEO|TRANSCRIPT)\b/g, 'DOCUMENT'],
  [/\bthe speaker\b/g, 'the author'],
  [/\b(?:watch|watched|watching)\b/g, 'read'],
];

export function docWording(text) {
  let s = String(text ?? '');
  for (const [re, to] of DOC_WORDING) s = s.replace(re, to);
  return s;
}

const isDoc = (meta, segs) => meta?.kind === 'pdf' || isPaged(segs);
const wordFor = (doc) => (doc ? docWording : (s) => s);

// The page a model's "t" names ("12", "p. 12", "[p. 12]"), kept inside the section's pages.
export function pageFromT(raw, chunk) {
  const v = raw?.page ?? raw?.t;
  let page = null;
  if (typeof v === 'number' && Number.isFinite(v)) page = Math.round(v);
  else if (v != null) {
    const m = /(\d{1,5})/.exec(String(v));
    if (m) page = +m[1];
  }
  if (chunk && chunk.start != null) {
    if (page == null || page < chunk.start || (chunk.end != null && page > chunk.end)) page = chunk.start;
  }
  return page;
}

// ---------- card cleanup ----------
function inlineMd(s) {
  return s
    .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
    .replace(/(^|\s)\*([^*\s][^*\n]*?)\*(?=$|[\s.,;:!?)])/g, '$1<i>$2</i>')
    .replace(/`([^`]+)`/g, '<code>$1</code>');
}

const TABLE_ROW = /^\s*\|?(.*\|.*?)\|?\s*$/;
const TABLE_SEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
const OL_ITEM = /^\s*\d{1,2}[.)]\s+(.+)$/;
const UL_ITEM = /^\s*[-*•]\s+(.+)$/;
const BLOCK = 'table|thead|tbody|tr|th|td|ol|ul|li';

function tableCells(line) {
  return line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => inlineMd(c.trim()));
}

// Markdown → the small HTML subset cards use. Models sometimes write markdown despite the
// prompt: bold, italic, code, pipe tables and "1." / "-" line lists are converted.
export function mdToHtml(s) {
  const lines = String(s ?? '').replace(/\r\n?/g, '\n').split('\n');
  const out = []; // pieces; strings are text lines, objects are blocks
  for (let i = 0; i < lines.length;) {
    const line = lines[i];
    // Pipe table: header row, separator row, then body rows.
    if (line.includes('|') && TABLE_ROW.test(line) && TABLE_SEP.test(lines[i + 1] || '') && (lines[i + 1] || '').includes('-')) {
      const head = tableCells(line);
      const rows = [];
      i += 2;
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) rows.push(tableCells(lines[i++]));
      out.push({ html: `<table><thead><tr>${head.map((c) => `<th>${c}</th>`).join('')}</tr></thead>` +
        (rows.length ? `<tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody>` : '') + '</table>' });
      continue;
    }
    // Line lists need at least two consecutive items so "1. Introduction" alone stays text.
    const list = [[OL_ITEM, 'ol'], [UL_ITEM, 'ul']].find(([re]) => re.test(line) && re.test(lines[i + 1] || ''));
    if (list) {
      const [re, tag] = list;
      const items = [];
      while (i < lines.length && re.test(lines[i])) items.push(inlineMd(re.exec(lines[i++])[1].trim()));
      out.push({ html: `<${tag}>${items.map((x) => `<li>${x}</li>`).join('')}</${tag}>` });
      continue;
    }
    out.push(inlineMd(line));
    i++;
  }
  let html = '';
  out.forEach((p, k) => {
    if (typeof p === 'object') html += p.html;
    else html += (k > 0 && typeof out[k - 1] === 'string' ? '<br>' : '') + p;
  });
  return sanitizeHtml(html)
    // Line breaks right next to block tags only add stray gaps (and are invalid inside tables).
    .replace(new RegExp(`(?:<br>\\s*)+(</?(?:${BLOCK})>)`, 'g'), '$1')
    .replace(new RegExp(`(</?(?:${BLOCK})>)(?:\\s*<br>)+`, 'g'), '$1')
    .replace(/^(?:\s*<br>)+|(?:<br>\s*)+$/g, '')
    .trim();
}

// True when the hint gives away the answer: it contains the whole answer text, or one of the
// answer's key terms (bold words, or every word of an answer of three words or fewer), also in
// another form ("chloroplast" gives away "chloroplasts").
function hintRevealsAnswer(hint, answers) {
  const norm = normalizeForCompare(hint);
  if (!norm) return false;
  const h = ` ${norm} `;
  const hintWords = norm.split(' ');
  return answers.some((a) => {
    const n = normalizeForCompare(a);
    if (n && h.includes(` ${n} `)) return true;
    return keyTerms(a).some((k) => hintWords.some((w) => sameStem(w, k)));
  });
}

function sameStem(a, b) {
  if (a === b) return true;
  const n = Math.min(a.length, b.length);
  const k = Math.max(5, n - 2);
  return n >= 5 && a.slice(0, k) === b.slice(0, k);
}

function keyTerms(html) {
  const out = [];
  for (const m of String(html ?? '').matchAll(/<(b|strong)\b[^>]*>([\s\S]*?)<\/\1>/gi)) {
    for (const w of wordSet(m[2])) if (w.length >= 2) out.push(w);
  }
  if (normalizeForCompare(html).split(' ').filter(Boolean).length <= 3) {
    for (const w of wordSet(html)) if (w.length >= 3) out.push(w);
  }
  return out;
}

function cardAnswers(type, front, back) {
  return type === 'cloze' ? clozeAnswers(front) : [back];
}

// The sentence of `text` that contains `answer` (plain text), or ''.
export function sentenceWith(text, answer) {
  const plain = String(text ?? '').replace(/\s+/g, ' ').trim();
  const a = normalizeForCompare(answer);
  if (!plain || !a) return '';
  const parts = plain.split(/(?<=[.!?。！？])\s+/);
  const hit = parts.find((p) => ` ${normalizeForCompare(p)} `.includes(` ${a} `));
  return hit ? trimWords(hit, 60) : '';
}

// ---------- junk cleanup ----------
const Q = '"“”„«»';
// Stray quotes and commas weak models leave around a field: `”，“`, `",`, a lone quote.
export function cleanEnds(s) {
  let t = String(s ?? '').trim();
  for (let i = 0; i < 3; i++) {
    const before = t;
    t = t.replace(new RegExp(`\\s*(?:[${Q}]\\s*[,，、]+\\s*[${Q}]?|[,，、]+\\s*[${Q}]*)\\s*$`, 'u'), '');
    t = t.replace(new RegExp(`^\\s*[${Q}]?\\s*[,，、]+\\s*[${Q}]?\\s*`, 'u'), '');
    if (t === before) break;
  }
  const wrapped = new RegExp(`^[${Q}]([^${Q}]*)[${Q}]$`, 'u').exec(t);
  if (wrapped) t = wrapped[1].trim();
  if (((t.match(new RegExp(`[${Q}]`, 'gu')) || []).length) % 2 === 1) {
    t = t.replace(new RegExp(`^[${Q}]\\s*|\\s*[${Q}]$`, 'u'), '');
  }
  return t.trim();
}

const JUNK_FIELD = /^(?:0|none|n\/?a|null|undefined|nil|nothing|no extra|[-–—.…]+)$/i;
const BARE_NUMBER = /^[-−+]?\d+(?:[.,]\d+)?\s*%?$/;

function junk(html) {
  return JUNK_FIELD.test(stripHtml(html).trim());
}

export function normalizeCard(raw, chunk, opts = {}) {
  if (!raw || typeof raw !== 'object') return null;
  let type = ['basic', 'cloze', 'reversed'].includes(raw.type) ? raw.type : 'basic';
  let rawBack = cleanEnds(raw.back ?? raw.answer ?? '');
  let rawExtra = cleanEnds(raw.extra ?? raw.explanation ?? '');
  // "Answer: …" written into back, and "Extra: …" written after the answer.
  rawBack = rawBack.replace(/^\s*(?:\*\*|<b>)?\s*(?:answer|back)\s*[:：]\s*(?:\*\*|<\/b>)?\s*/i, '');
  const inBack = /(?:\s|<br\s*\/?>)*(?:\*\*|<b>)?\s*extra\s*[:：]\s*(?:\*\*|<\/b>)?\s*([\s\S]*)$/i.exec(rawBack);
  if (inBack) {
    rawBack = rawBack.slice(0, inBack.index).trim();
    if (!rawExtra || junk(rawExtra)) rawExtra = inBack[1].trim();
  }
  rawBack = rawBack.replace(/^\s*(?:\*\*|<b>)?\s*extra\s*[:：]\s*/i, '');
  rawExtra = rawExtra.replace(/^\s*(?:\*\*|<b>)?\s*extra\s*[:：]\s*(?:\*\*|<\/b>)?\s*/i, '');
  let front = tidyMath(mdToHtml(cleanEnds(raw.front ?? raw.question ?? raw.text ?? '')));
  let back = tidyMath(mdToHtml(cleanEnds(rawBack)));
  let extra = tidyMath(mdToHtml(cleanEnds(rawExtra)));
  let hint = typeof raw.hint === 'string' ? cleanEnds(raw.hint).replace(/^\s*hint\s*[:：]\s*/i, '') : '';
  hint = tidyMath(mdToHtml(hint));
  if (junk(extra)) extra = '';
  if (junk(hint)) hint = '';
  if (!front) return null;
  if (type === 'cloze' || /\{\{c\d+::/.test(front)) {
    if (/\{\{c\d+::.+?\}\}/.test(front)) {
      type = 'cloze';
    } else if (/\{\{c\d+::.+?\}\}/.test(back)) {
      [front, back] = [back, ''];
      type = 'cloze';
    } else {
      // Model said "cloze" but forgot the deletion: keep it as a plain question if it has an answer.
      if (!back) return null;
      type = 'basic';
    }
  }
  if (type !== 'cloze' && junk(back)) back = '';
  if (type !== 'cloze' && !back) return null;
  if (opts.forceType && opts.forceType !== 'mixed' && type !== opts.forceType) {
    if (opts.forceType === 'cloze' && type !== 'cloze') {
      // keep as basic rather than produce a broken cloze
    } else if (opts.forceType !== 'cloze' && type !== 'cloze') type = opts.forceType;
  }
  // A reversed card whose back is a bare number ("The limit is" ↔ "4") makes no sense backwards.
  if (type === 'reversed' && BARE_NUMBER.test(stripHtml(back).trim())) {
    if (/\b(?:is|are|was|equals|=)\s*[:.]?\s*$/i.test(stripHtml(front))) {
      front = `${front.replace(/\s*[:.]\s*$/, '')} {{c1::${back}}}.`;
      back = '';
      type = 'cloze';
    } else {
      type = 'basic';
    }
  }
  // Extra that only repeats the answer adds nothing.
  if (extra && type !== 'cloze' && normalizeForCompare(extra) === normalizeForCompare(back)) extra = '';
  const tags = (Array.isArray(raw.tags) ? raw.tags : []).map(cleanTag).filter(Boolean).slice(0, 4);
  if (hint && hintRevealsAnswer(hint, cardAnswers(type, front, back))) hint = '';
  // A card from a document carries its page and no time.
  if (opts.doc) {
    const page = pageFromT(raw, chunk);
    const card = { id: uid(), type, front, back, hint, extra, context: '', t: null, tags, selected: true };
    if (page != null) card.page = page;
    card.context = chunk?.segs && page != null ? pageContext(chunk.segs, page, card)
      : typeof raw.context === 'string' ? trimWords(stripHtml(raw.context), 60) : '';
    const visual = opts.visuals === false ? null : normalizeVisual(raw.visual);
    if (visual) card.visual = visual;
    return card;
  }
  let t = null;
  if (raw.t != null && raw.t !== '') t = typeof raw.t === 'number' ? raw.t : parseTime(String(raw.t).replace(/[[\]]/g, ''));
  if (chunk && chunk.start != null) {
    if (t == null || t < chunk.start - 30 || (chunk.end != null && t > chunk.end + 30)) t = chunk.start;
  }
  let context = '';
  if (chunk?.segs && t != null) context = contextAround(chunk.segs, t);
  else if (typeof raw.context === 'string') context = trimWords(stripHtml(raw.context), 60);
  const card = { id: uid(), type, front, back, hint, extra, context, t, tags, selected: true };
  const visual = opts.visuals === false ? null : normalizeVisual(raw.visual);
  if (visual) card.visual = visual;
  return card;
}

// ---------- duplicates ----------
const CLOZE_MARK = /\{\{c\d+::([\s\S]*?)(?:::[\s\S]*?)?\}\}/g;
const stem = (w) => (w.length > 4 ? w.replace(/(?:ing|es|ed|s)$/, '') : w);
// Words that frame a question without carrying the fact ("What is X called?", "the expression X").
const FRAME = new Set('call called calls kind type sort known name named term termed expression mean means meaning refer refers describe describes thing things get gets give gives use used example'.split(' '));
const sig = (s) => new Set([...wordSet(s)].filter((w) => !FRAME.has(w)).map(stem));

function cardText(c) {
  return normalizeForCompare(`${c.front || ''} ${c.back || ''}`);
}

function answerText(c) {
  return c.type === 'cloze' ? clozeAnswers(c.front || '').join(' ') : c.back || '';
}

function prep(c) {
  if (!c._sig) {
    c._txt = cardText(c);
    c._sig = sig(`${c.front || ''} ${c.back || ''}`);
    c._ans = sig(answerText(c));
    c._q = c.type === 'cloze' ? normalizeForCompare(String(c.front || '').replace(CLOZE_MARK, ' ')) : normalizeForCompare(c.front || '');
  }
  return c;
}

function overlap(a, b) {
  let n = 0;
  for (const w of a) if (b.has(w)) n++;
  return n;
}

// Same fact as a pool card? Compares the normalized text (cloze markup stripped, so a cloze and
// a question on the same fact meet), with a containment test for short cards: "0/0 is an
// indeterminate form" and "What do you call 0/0 in a limit? An indeterminate form" match.
function sameFact(a, b, threshold) {
  if (a._txt && a._txt === b._txt) return true;
  if (a.type === 'cloze' && b.type === 'cloze' && a._q && a._q === b._q) return true;
  const A = a._sig, B = b._sig;
  if (!A.size || !B.size) return false;
  const inter = overlap(A, B);
  const small = Math.min(A.size, B.size);
  const jac = inter / (A.size + B.size - inter);
  const near = jac >= threshold || (small <= 6 ? small >= 2 && inter / small >= 0.75 : inter / small >= 0.85 && jac >= 0.5);
  if (!near) return false;
  // Different numbers on both sides ("… is 46" / "… is 78") are different facts.
  const num = (X, Y) => [...X].some((w) => /\d/.test(w) && !Y.has(w));
  if (num(A, B) && num(B, A)) return false;
  // Same wording but a different answer ("How many … humans? 46" vs "… dogs? 78") is not a duplicate.
  // Only between cards of one kind: a cloze and a question on one fact hide different words.
  if ((a.type === 'cloze') === (b.type === 'cloze') && a._ans.size && b._ans.size && !overlap(a._ans, b._ans)) return false;
  return true;
}

export function findDuplicate(card, pool, threshold = 0.72) {
  const a = prep({ ...card });
  if (a._sig.size < 2) return pool.find((c) => c.front === card.front) || null;
  return pool.find((c) => sameFact(a, prep(c), threshold)) || null;
}

export function isDuplicate(card, pool, threshold = 0.72) {
  return !!findDuplicate(card, pool, threshold);
}

// Which of two cards on one fact to keep: a real question (or cloze), with a hint, shorter.
export function cardScore(c) {
  const f = stripHtml(c.front || '');
  let s = 0;
  if (c.type === 'cloze' || /[?？]/.test(f)) s += 2;
  if (isStatement(c)) s -= 2;
  if (c.hint) s += 1;
  s -= (f.length + stripHtml(c.back || '').length) / 300;
  return s;
}

// Add a card to the run's pool unless it repeats one. A repeat of a card that is not out yet
// (same section) replaces it when it is better. Returns 'added', 'replaced' or 'dup'.
function addToPool(card, pool, pending) {
  const dup = findDuplicate(card, pool);
  if (!dup) { pool.push(card); pending.push(card); return 'added'; }
  const i = pending.indexOf(dup);
  if (i >= 0 && cardScore(card) > cardScore(dup)) {
    pending[i] = card;
    pool[pool.indexOf(dup)] = card;
    return 'replaced';
  }
  return 'dup';
}

// ---------- repair pass ----------
const REPAIR_CODES = new Set(['statement', 'video', 'yesno', 'long', 'math', 'steps']);
const REPAIR_MAX = 8;
const BUILTIN_REPAIR_MS = 25000;

// Missing working on a calculated answer is always repaired, also with "Add a short explanation
// or example" turned off: the prompt keeps the working in "extra" then too (prompts.js rule 13).
function issuesToRepair(c) {
  return cardIssues(c).filter((i) => REPAIR_CODES.has(i.code));
}

// ---------- the working for calculated answers ----------
// A calculated answer always shows how it was worked out (prompts.js rule 13). Cards still
// without it after the section's repair get the same rewrite as their "Show the working"
// button, automatically. Only the working is taken (and a corrected answer that the new working
// ends in); a reply whose working doesn't check out leaves the card as it was, flagged.
// Chrome's on-device model takes one card at a time and can be slow, so there a section spends
// at most WORKING_BUILTIN_BUDGET_MS on this, on at most WORKING_BUILTIN_MAX cards (each call
// also stops after WORKING_BUILTIN_MS). Cards left over keep their "Show the working" button.
const WORKING_MAX = 16;
const WORKING_BUILTIN_MAX = 4;
const WORKING_BUILTIN_MS = 20000;
const WORKING_BUILTIN_BUDGET_MS = 45000;
const needsWorking = (c) => cardIssues(c).some((i) => i.code === 'steps' || (i.code === 'math' && i.fix === 'steps'));

export async function addWorking(cards, { provider, builtin = false, system, schema, signal, doc = false, budgetMs } = {}) {
  const todo = cards.filter(needsWorking).slice(0, builtin ? WORKING_BUILTIN_MAX : WORKING_MAX);
  if (!todo.length || !provider || signal?.aborted) return cards;
  const budget = budgetMs ?? (builtin ? WORKING_BUILTIN_BUDGET_MS : 0);
  const deadline = budget ? Date.now() + budget : Infinity;
  let spent = false; // set by the timer too, which may fire a moment before the clock gets there
  const word = wordFor(doc);
  const done = new Map();
  const one = async (c) => {
    const left = deadline - Date.now();
    if (left <= 0) return;
    const ac = new AbortController();
    const stop = () => ac.abort();
    signal?.addEventListener?.('abort', stop);
    const ms = Math.min(builtin ? WORKING_BUILTIN_MS : Infinity, left);
    const timer = Number.isFinite(ms) ? setTimeout(() => { spent = ms === left; stop(); }, ms) : null;
    try {
      const raw = await provider.generate({ system, user: word(rewritePrompt({ ...c, tLabel: doc ? String(c.page ?? '') : c.t != null ? fmtTime(c.t) : '' }, 'steps')), schema, signal: ac.signal });
      const r = parseCardsJson(raw).map((x) => normalizeCard(x, null, { doc })).filter(Boolean)[0];
      if (!r?.extra) return;
      const next = { ...c, extra: r.extra };
      // The model worked it out to a different answer: take that answer only if its working ends
      // there, which can be checked only when the new answer is a number ("700 m/s²", not a sentence).
      if (r.back && c.type !== 'cloze' && normalizeForCompare(r.back) !== normalizeForCompare(c.back) && numericAnswer({ ...c, back: r.back }) != null) next.back = r.back;
      if (needsWorking(next) || cardIssues(next).some((i) => i.code === 'math')) {
        if (next.back === c.back) return;
        const kept = { ...c, extra: r.extra }; // the new answer didn't check out: try the working with the old one
        if (needsWorking(kept) || cardIssues(kept).some((i) => i.code === 'math')) return;
        done.set(c, kept);
        return;
      }
      done.set(c, next);
    } catch (e) {
      if (signal?.aborted) throw abortError();
    } finally {
      if (timer) clearTimeout(timer);
      signal?.removeEventListener?.('abort', stop);
    }
  };
  // The small on-device model one at a time; services three at a time.
  const lanes = builtin ? 1 : 3;
  const queue = [...todo];
  await Promise.all(Array.from({ length: Math.min(lanes, queue.length) }, async () => {
    while (queue.length && !signal?.aborted && !spent && Date.now() < deadline) await one(queue.shift());
  }));
  if (signal?.aborted) throw abortError();
  return cards.map((c) => done.get(c) || c);
}

// The local fallback: statements become clozes where that is safe; anything else stays as it is
// (the card list flags it).
function localFix(c) {
  if (!isStatement(c)) return c;
  const z = statementToCloze(c);
  return z ? { ...c, ...z, hint: c.hint } : c;
}

// One call that fixes a section's flagged cards (statements, video references, yes/no, long
// answers, math that fails a numeric check). With Chrome's built-in model the call has a time
// limit, cards with wrong math are dropped, and statements fall back to local clozes.
export async function repairCards(cards, { provider, builtin = false, system, schema, signal, chunk, forceType, visuals, timeoutMs, doc = false } = {}) {
  const items = [];
  const out = [];
  for (const c of cards) {
    const issues = issuesToRepair(c);
    if (builtin && issues.some((i) => i.code === 'math')) continue; // no wrong math from the small model
    if (issues.length && items.length < REPAIR_MAX) {
      items.push({ card: c, problems: issues.map((i) => i.text), at: out.length });
    }
    out.push(c);
  }
  if (!items.length || !provider || signal?.aborted) return out;
  let fixed = null;
  const ac = new AbortController();
  const stop = () => ac.abort();
  signal?.addEventListener?.('abort', stop);
  const ms = timeoutMs ?? (builtin ? BUILTIN_REPAIR_MS : 0);
  const timer = ms ? setTimeout(stop, ms) : null;
  try {
    const raw = await provider.generate({ system, user: wordFor(doc)(repairPrompt(items)), schema, signal: ac.signal });
    fixed = parseCardsJson(raw).map((r) => normalizeCard(r, chunk, { forceType, visuals, doc })).filter(Boolean);
  } catch (e) {
    if (signal?.aborted) throw abortError();
    fixed = null; // slow or failed: fall back below
  } finally {
    if (timer) clearTimeout(timer);
    signal?.removeEventListener?.('abort', stop);
  }
  const keepFrom = (orig, c) => {
    const k = { ...c, t: orig.t, context: orig.context };
    if (orig.page != null) k.page = orig.page; else delete k.page;
    if (!k.visual && orig.visual) k.visual = orig.visual;
    if (!k.image && orig.image) { k.image = orig.image; if (orig.imageSide) k.imageSide = orig.imageSide; }
    if (!k.hint && orig.hint && !hintRevealsAnswer(orig.hint, cardAnswers(k.type, k.front, k.back))) k.hint = orig.hint;
    return k;
  };
  const after = (c) => {
    if (builtin && mathProblem(c)) return null;
    return localFix(c);
  };
  if (!fixed?.length) {
    for (const it of items) out[it.at] = localFix(it.card);
    return out.filter(Boolean);
  }
  if (fixed.length === items.length) {
    items.forEach((it, i) => { out[it.at] = after(keepFrom(it.card, fixed[i])); });
    return out.filter(Boolean);
  }
  // A different number came back (a card was split or dropped): each new card takes the
  // timing of the flagged card it is closest to, and goes where the first flagged card was.
  const repl = fixed.map((c) => {
    const w = wordSet(c.front + ' ' + c.back);
    let best = items[0].card, score = -1;
    for (const it of items) {
      const j = jaccard(w, wordSet(it.card.front + ' ' + it.card.back));
      if (j > score) { score = j; best = it.card; }
    }
    return after(keepFrom(best, c));
  }).filter(Boolean);
  const drop = new Set(items.map((it) => it.at));
  const res = [];
  out.forEach((c, i) => {
    if (i === items[0].at) res.push(...repl);
    if (!drop.has(i)) res.push(c);
  });
  return res;
}

function stripInternal(c) {
  const { _ws, _wb, _sig, _txt, _ans, _q, ...rest } = c;
  return rest;
}

// "front → answer" lines for later sections, so they skip facts already carded.
function coveredLines(pool, n, len) {
  return pool.slice(-n).map((c) => {
    const q = stripHtml(c.type === 'cloze' ? String(c.front).replace(CLOZE_MARK, '[…]') : c.front);
    const a = stripHtml(answerText(c));
    return trimLine(a ? `${q} → ${a}` : q, len);
  });
}

function trimLine(s, len) {
  const t = String(s).replace(/\s+/g, ' ').trim();
  return t.length > len ? t.slice(0, len - 1) + '…' : t;
}

// ---------- main entry ----------
// The mode a run uses: "Automatic" is resolved once from the title, channel and transcript.
export function runMode(gen, { meta, segs } = {}) {
  const text = (segs || []).slice(0, 4000).map((s) => s.text).join(' ').slice(0, 30000);
  return resolveMode(gen?.mode, { title: meta?.title, channel: meta?.channel, lang: meta?.lang, text, cardLanguage: gen?.language });
}

/**
 * What a card run sends the model before any text: the instructions (system), the format
 * (schema), and what they depend on. generateCards and warmUpCards share it, so a warm-up
 * loads exactly the session the run will use.
 */
export function cardRun(settings, { segs, meta, range, figures = [] }) {
  const sliced = sliceSegments(segs, range?.from, range?.to);
  const mode = runMode(settings.gen, { meta, segs: sliced });
  const gen = { ...settings.gen, mode };
  // A PDF: segments hold pages (lib/pdf.js), cards carry `page`, the prompts say "document".
  const doc = isDoc(meta, sliced);
  const word = wordFor(doc);
  // Pictures from the document: only those on the pages in range.
  const pages = new Set(sliced.map((s) => s.page).filter((p) => p != null));
  const pics = (figures || []).filter((f) => f?.image && (!pages.size || pages.has(f.page)));
  const visuals = wantsVisuals(settings);
  const system = word(systemPrompt({ ...gen, visuals: visuals ? gen.visuals || 'auto' : 'off', figures: pics.length > 0 }));
  const schema = cardsSchema({ visuals, figures: pics.length > 0 });
  return { sliced, mode, gen, doc, word, pics, visuals, system, schema };
}

/**
 * With Chrome's built-in AI: loads the model with this source's instructions while the person
 * is still choosing, so Make cards starts at once. Does nothing for other providers or when the
 * model isn't on the computer. Resolves to 'ready', 'skipped' or 'failed'.
 */
export async function warmUpCards(settings, source) {
  if (settings?.provider !== 'builtin' || !source?.segs?.length) return 'skipped';
  try {
    const { system, sliced } = cardRun(settings, source);
    if (!sliced.length) return 'skipped';
    return await new BuiltinProvider(settings).warmUp(system);
  } catch { return 'failed'; }
}

export async function generateCards({ segs, meta, settings, range, existing = [], signal, onProgress, onCards, onStatus, onMode, figures = [] }) {
  const run = cardRun(settings, { segs, meta, range, figures });
  let { sliced } = run;
  if (!sliced.length) throw new ProviderError('No transcript in that range.', { hint: 'Pick a different time range.' });
  const { mode, gen, doc, word, pics, visuals, system, schema } = run;
  onMode?.({ mode, label: MODES[mode]?.label || mode, auto: settings.gen.mode === 'auto' });
  const pool = existing.map((c) => ({ ...c }));
  const results = [];
  results.mode = mode;

  // No-AI path.
  if (settings.provider === 'offline') {
    sliced = sliced.map((s) => ({ ...s, text: stripMarkers(s.text) })).filter((s) => s.text);
    const perMin = DENSITY[gen.density]?.perMin ?? 0.8;
    // A document has no minutes: its words count at the pace of speech (about 200 a minute).
    const docCount = doc ? Math.max(3, Math.round(minutesOf({ segs: sliced }) * perMin)) : null;
    const raw = heuristicCards(sliced, { perMinute: perMin, exact: gen.amount === 'exact' ? gen.count : docCount, cardType: gen.cardType });
    const pending = [];
    for (const r of raw) {
      // The No-AI cards label their place with the segment start, which is the page for a document.
      const c = doc ? normalizeCard({ ...r, t: r.t ? parseTime(r.t) : null }, { segs: sliced, start: null }, { doc: true }) : normalizeCard(r, null);
      if (c) addToPool(attachFigure(c, 0, pics), pool, pending);
    }
    results.push(...pending);
    onCards?.(results.map(stripInternal));
    onProgress?.({ done: 1, total: 1, cards: results.length });
    const out = results.map(stripInternal);
    out.mode = mode;
    return out;
  }

  const limits = providerLimits(settings);
  const timed = !doc && hasTiming(sliced);
  let chunkTokens = limits.chunkTokens;
  if (gen.sectionMinutes > 0 && timed) chunkTokens = Math.max(400, Math.round(gen.sectionMinutes * 200));

  // Card target per minute/token.
  const totalTokens = estimateTokens(sliced.map((s) => s.text).join(' '));
  const totalMinutes = timed ? Math.max(0.5, ((sliced[sliced.length - 1].end ?? sliced[sliced.length - 1].start) - sliced[0].start) / 60) : totalTokens / 200;
  let ratePerMin = null;
  if (gen.amount === 'exact' && gen.count > 0) ratePerMin = gen.count / totalMinutes;
  else if (mode === 'quick') ratePerMin = 0.3;
  else ratePerMin = DENSITY[gen.density]?.perMin ?? null;
  // Keep each call within the model's comfortable output size.
  if (ratePerMin) {
    const minutesPerCall = limits.maxCardsPerCall / ratePerMin;
    chunkTokens = Math.min(chunkTokens, Math.max(400, Math.round(minutesPerCall * (totalTokens / totalMinutes))));
  }

  let chunks = chunkSegments(sliced, chunkTokens);
  // Distribute an exact count so the parts add up.
  if (gen.amount === 'exact' && gen.count > 0) {
    const mins = chunks.map(minutesOf);
    const sum = mins.reduce((a, b) => a + b, 0);
    let left = gen.count;
    chunks.forEach((c, i) => {
      c.exact = i === chunks.length - 1 ? Math.max(0, left) : Math.max(0, Math.round(gen.count * mins[i] / sum));
      left -= c.exact;
    });
    chunks = chunks.filter((c) => c.exact > 0);
  } else if (ratePerMin) {
    chunks.forEach((c) => { c.approx = Math.max(1, Math.round(minutesOf(c) * ratePerMin)); });
  }

  const provider = makeProvider(settings, { onStatus });
  const queue = chunks.map((c, i) => ({ ...c, index: i }));
  let total = queue.length;
  let done = 0;
  onProgress?.({ done, total, cards: 0 });

  const builtin = settings.provider === 'builtin';
  const runOne = async (chunk) => {
    const covered = builtin ? coveredLines(pool, 20, 110) : coveredLines(pool, 40, 150);
    const user = word(userPrompt({
      meta,
      chunkText: toPromptText(chunk.segs),
      chunkIndex: chunk.index,
      chunkCount: chunks.length,
      range: chunk.start == null ? '' : doc ? (chunk.end != null && chunk.end !== chunk.start ? `pages ${chunk.start}–${chunk.end}` : `page ${chunk.start}`) : `${fmtTime(chunk.start)}–${fmtTime(chunk.end)}`,
      target: chunk.exact ? { exact: chunk.exact } : chunk.approx ? { approx: chunk.approx } : null,
      covered,
      focus: gen.focus?.trim(),
      instructions: gen.instructions?.trim(),
    }));
    let raw;
    try {
      raw = await provider.generate({ system, user, schema, signal });
    } catch (e) {
      if (e.tooLong) {
        const halves = splitChunk(chunk);
        if (halves) {
          halves.forEach((h) => {
            h.index = chunk.index;
            if (chunk.exact) h.exact = Math.max(1, Math.round(chunk.exact / 2));
            if (chunk.approx) h.approx = Math.max(1, Math.round(chunk.approx / 2));
          });
          total += 1;
          onProgress?.({ done, total, cards: results.length });
          return Promise.all(halves.map(runOne));
        }
      }
      throw e;
    }
    let cards = parseCardsJson(raw);
    if (!cards.length && typeof raw === 'string' && raw.trim().length > 20 && !/"cards"\s*:\s*\[\s*\]/.test(raw)) {
      // One retry with a firmer instruction (small local models sometimes drift).
      raw = await provider.generate({ system, user: user + '\n\nReply with valid JSON only, in the exact format {"cards":[...]}.', schema, signal });
      cards = parseCardsJson(raw);
    }
    let made = cards.map((r) => { const c = normalizeCard(r, chunk, { forceType: gen.cardType, visuals, doc }); return c && attachFigure(c, r.figure, pics); }).filter(Boolean);
    // Cards that state instead of ask, refer to the video, ask yes/no, run long or get the math
    // wrong go back for one repair call (skipped once the run is cancelled).
    if (!signal?.aborted) made = await repairCards(made, { provider, builtin, system, schema, signal, chunk, forceType: gen.cardType, visuals, doc });
    // Calculated answers the repair left without their working get it now, one card at a time.
    if (!signal?.aborted) made = await addWorking(made, { provider, builtin, system, schema, signal, doc });
    // Dedupe against the whole run (earlier sections, sections running in parallel that
    // finished first, and the deck's existing cards).
    const fresh = [];
    for (const c of made) addToPool(c, pool, fresh);
    results.push(...fresh);
    done++;
    if (fresh.length) onCards?.(fresh.map(stripInternal));
    onProgress?.({ done, total, cards: results.length, at: chunk.end, ...(doc ? { page: chunk.end } : {}) });
  };

  // Simple worker pool.
  const errors = [];
  let next = 0;
  const workers = Array.from({ length: Math.min(limits.concurrency, queue.length) }, async () => {
    while (next < queue.length) {
      if (signal?.aborted) throw abortError();
      const chunk = queue[next++];
      try {
        await runOne(chunk);
      } catch (e) {
        if (e.name === 'AbortError') throw e;
        // Auth/config errors will fail every chunk: stop early.
        if ([401, 403, 404].includes(e.status) || /No .*key|No model|No API address|not available/.test(e.message)) throw e;
        errors.push(e);
        done++;
        onProgress?.({ done, total, cards: results.length, error: e.message });
      }
    }
  });
  try {
    await Promise.all(workers);
  } finally {
    provider?.dispose?.();
  }
  if (!results.length && errors.length) throw errors[0];
  const out = results.map(stripInternal);
  out.errors = errors.map((e) => e.message);
  out.mode = mode;
  return out;
}

// Rewrite one card (simpler / harder / split …). Returns 1+ replacement cards.
export async function rewriteCard({ card, how, settings, context, signal, onStatus }) {
  if (settings.provider === 'offline') throw new ProviderError('Rewriting needs an AI provider.', { hint: 'Choose one in Settings.' });
  const visuals = how === 'visual' || wantsVisuals(settings);
  if (how === 'visual' && settings.provider === 'builtin') throw new ProviderError('Diagrams need a cloud AI service or a larger local model.', { hint: 'Chrome\'s built-in AI is too small for them. Choose Gemini or another service in Settings.' });
  const provider = makeProvider(settings, { onStatus });
  // A card from a document (it has a page, no time): the prompts say "document" and "t" is the page.
  const doc = card.page != null && card.t == null;
  const word = wordFor(doc);
  try {
    const raw = await provider.generate({
      system: word(systemPrompt({ ...settings.gen, mode: runMode(settings.gen, { segs: context ? [{ text: context }] : [] }), cardType: how === 'cloze' ? 'cloze' : how === 'reverse' ? 'reversed' : 'mixed', visuals: visuals ? (how === 'visual' ? 'more' : settings.gen.visuals || 'auto') : 'off' })),
      user: word(rewritePrompt({ ...card, tLabel: doc ? String(card.page) : card.t != null ? fmtTime(card.t) : '' }, how, context)),
      schema: cardsSchema({ visuals }),
      signal,
    });
    const out = parseCardsJson(raw).map((r) => normalizeCard(r, null, { doc })).filter(Boolean);
    if (how === 'visual') {
      const visual = out.map((c) => c.visual).find(Boolean);
      if (!visual) throw new ProviderError('No diagram fits this card.', { hint: 'Diagrams suit numbers, processes, cycles, timelines, hierarchies and comparisons.' });
      return [{ ...card, visual }];
    }
    if (how === 'hint') {
      // Same card, new hint only. normalizeCard already dropped a hint that gives the answer away.
      const hint = out.map((c) => c.hint).find(Boolean) || '';
      if (!hint || hintRevealsAnswer(hint, cardAnswers(card.type, card.front, card.back))) {
        throw new ProviderError('No good hint for this card.', { hint: 'The answer may be too short to hint at without giving it away.' });
      }
      return [{ ...card, hint }];
    }
    return out.map((c) => {
      // Keep the old hint when the rewrite dropped it and it still doesn't give the new answer away.
      let hint = c.hint;
      if (!hint && card.hint && out.length === 1 && !hintRevealsAnswer(card.hint, cardAnswers(c.type, c.front, c.back))) hint = card.hint;
      const keep = { ...c, hint, context: card.context || '', t: card.t, image: card.image, audio: card.audio };
      // A picture the question needs stays with the question.
      if (card.image && card.imageSide && c.type !== 'cloze') keep.imageSide = card.imageSide;
      if (doc) keep.page = card.page; else delete keep.page;
      if (!keep.visual && card.visual && out.length === 1) keep.visual = card.visual;
      return keep;
    });
  } finally {
    provider?.dispose?.();
  }
}

// Cards from arbitrary text (context-menu selection, pasted passage).
// page: the passage comes from this page of a document (the cards carry it, with t: null).
export async function cardsFromText({ text, source, settings, t = null, page = null, signal, onStatus }) {
  const place = (c) => (page != null ? { ...c, t: null, page, context: textContext(text, c) } : { ...c, t, context: textContext(text, c) });
  if (settings.provider === 'offline') {
    return heuristicCards([{ start: page != null ? null : t, end: page != null ? null : t, text }], { exact: 3, cardType: settings.gen.cardType })
      .map((r) => normalizeCard({ ...r, context: '' }, null)).filter(Boolean).map(place);
  }
  const provider = makeProvider(settings, { onStatus });
  try {
    const visuals = wantsVisuals(settings);
    const raw = await provider.generate({
      system: wordFor(page != null)(systemPrompt({ ...settings.gen, mode: runMode(settings.gen, { meta: { title: source }, segs: [{ text }] }), visuals: visuals ? settings.gen.visuals || 'auto' : 'off' })),
      user: selectionPrompt(text, source),
      schema: cardsSchema({ visuals }),
      signal,
    });
    return parseCardsJson(raw).map((r) => normalizeCard(r, null)).filter(Boolean).map(place);
  } finally {
    provider?.dispose?.();
  }
}

// Context for a card from a document: the sentence on its page that holds the answer.
function pageContext(segs, page, card) {
  for (const s of segs) {
    if (s.page !== page || s.heading) continue;
    const c = textContext(s.text, card);
    if (c) return c;
  }
  return '';
}

// Context for a card made from a passage: the sentence holding the answer, unless that
// sentence is just the card itself (cloze cards usually are).
function textContext(text, card) {
  const answers = cardAnswers(card.type, card.front, card.back).map(stripHtml).filter(Boolean);
  for (const a of answers) {
    const sentence = sentenceWith(text, a);
    if (!sentence) continue;
    const front = normalizeForCompare(card.front);
    const sn = normalizeForCompare(sentence);
    if (sn === front || jaccard(wordSet(sentence), wordSet(card.front)) > 0.8) return '';
    return sentence;
  }
  return '';
}
