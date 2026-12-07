// Card generation pipeline: slice → chunk → prompt each chunk (in parallel where the
// provider allows) → parse → clean → dedupe. No length limit: a 6-hour lecture just
// becomes more chunks.
import { paragraphs, sliceSegments, toPromptText, hasTiming, contextAround } from './transcript.js';
import { systemPrompt, userPrompt, cardsSchema, wantsVisuals, rewritePrompt, selectionPrompt } from './prompts.js';
import { normalizeVisual } from './visuals.js';
import { makeProvider, providerLimits, parseCardsJson, ProviderError } from './providers.js';
import { heuristicCards } from './heuristic.js';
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

function minutesOf(chunk) {
  if (chunk.start == null || chunk.end == null) return estimateTokens(chunk.segs.map((s) => s.text).join(' ')) / 200;
  return Math.max(0.25, (chunk.end - chunk.start) / 60);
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

export function normalizeCard(raw, chunk, opts = {}) {
  if (!raw || typeof raw !== 'object') return null;
  let type = ['basic', 'cloze', 'reversed'].includes(raw.type) ? raw.type : 'basic';
  let front = mdToHtml(raw.front ?? raw.question ?? raw.text ?? '');
  let back = mdToHtml(raw.back ?? raw.answer ?? '');
  const extra = mdToHtml(raw.extra ?? raw.explanation ?? '');
  let hint = mdToHtml(typeof raw.hint === 'string' ? raw.hint : '');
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
  if (type !== 'cloze' && !back) return null;
  if (opts.forceType && opts.forceType !== 'mixed' && type !== opts.forceType) {
    if (opts.forceType === 'cloze' && type !== 'cloze') {
      // keep as basic rather than produce a broken cloze
    } else if (opts.forceType !== 'cloze' && type !== 'cloze') type = opts.forceType;
  }
  let t = null;
  if (raw.t != null && raw.t !== '') t = typeof raw.t === 'number' ? raw.t : parseTime(String(raw.t).replace(/[[\]]/g, ''));
  if (chunk && chunk.start != null) {
    if (t == null || t < chunk.start - 30 || (chunk.end != null && t > chunk.end + 30)) t = chunk.start;
  }
  const tags = (Array.isArray(raw.tags) ? raw.tags : []).map(cleanTag).filter(Boolean).slice(0, 4);
  if (hint && hintRevealsAnswer(hint, cardAnswers(type, front, back))) hint = '';
  let context = '';
  if (chunk?.segs && t != null) context = contextAround(chunk.segs, t);
  else if (typeof raw.context === 'string') context = trimWords(stripHtml(raw.context), 60);
  const card = { id: uid(), type, front, back, hint, extra, context, t, tags, selected: true };
  const visual = opts.visuals === false ? null : normalizeVisual(raw.visual);
  if (visual) card.visual = visual;
  return card;
}

export function isDuplicate(card, pool, threshold = 0.72) {
  const a = wordSet(card.front + ' ' + card.back);
  if (a.size < 2) return pool.some((c) => c.front === card.front);
  const ab = wordSet(card.back);
  return pool.some((c) => {
    c._ws ||= wordSet(c.front + ' ' + c.back);
    if (jaccard(a, c._ws) < threshold) return false;
    // Same wording but a different answer ("How many … humans? 46" vs "… dogs? 78") is not a duplicate.
    c._wb ||= wordSet(c.back);
    if (!ab.size && !c._wb.size) return true;
    return jaccard(ab, c._wb) >= 0.5;
  });
}

function stripInternal(c) {
  const { _ws, _wb, ...rest } = c;
  return rest;
}

// ---------- main entry ----------
export async function generateCards({ segs, meta, settings, range, existing = [], signal, onProgress, onCards, onStatus }) {
  const gen = settings.gen;
  const sliced = sliceSegments(segs, range?.from, range?.to);
  if (!sliced.length) throw new ProviderError('No transcript in that range.', { hint: 'Pick a different time range.' });
  const pool = existing.map((c) => ({ ...c }));
  const results = [];

  // No-AI path.
  if (settings.provider === 'offline') {
    const perMin = DENSITY[gen.density]?.perMin ?? 0.8;
    const raw = heuristicCards(sliced, { perMinute: perMin, exact: gen.amount === 'exact' ? gen.count : null, cardType: gen.cardType });
    for (const r of raw) {
      const c = normalizeCard(r, null);
      if (c && !isDuplicate(c, pool)) { pool.push(c); results.push(c); }
    }
    onCards?.(results.map(stripInternal));
    onProgress?.({ done: 1, total: 1, cards: results.length });
    return results.map(stripInternal);
  }

  const limits = providerLimits(settings);
  const timed = hasTiming(sliced);
  let chunkTokens = limits.chunkTokens;
  if (gen.sectionMinutes > 0 && timed) chunkTokens = Math.max(400, Math.round(gen.sectionMinutes * 200));

  // Card target per minute/token.
  const totalTokens = estimateTokens(sliced.map((s) => s.text).join(' '));
  const totalMinutes = timed ? Math.max(0.5, ((sliced[sliced.length - 1].end ?? sliced[sliced.length - 1].start) - sliced[0].start) / 60) : totalTokens / 200;
  let ratePerMin = null;
  if (gen.amount === 'exact' && gen.count > 0) ratePerMin = gen.count / totalMinutes;
  else if (gen.mode === 'quick') ratePerMin = 0.3;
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
  const visuals = wantsVisuals(settings);
  const system = systemPrompt({ ...gen, visuals: visuals ? gen.visuals || 'auto' : 'off' });
  const schema = cardsSchema({ visuals });
  const queue = chunks.map((c, i) => ({ ...c, index: i }));
  let total = queue.length;
  let done = 0;
  onProgress?.({ done, total, cards: 0 });

  const runOne = async (chunk) => {
    const covered = pool.slice(-40).map((c) => c.front.replace(/<[^>]+>/g, '').slice(0, 90));
    const user = userPrompt({
      meta,
      chunkText: toPromptText(chunk.segs),
      chunkIndex: chunk.index,
      chunkCount: chunks.length,
      range: chunk.start != null ? `${fmtTime(chunk.start)}–${fmtTime(chunk.end)}` : '',
      target: chunk.exact ? { exact: chunk.exact } : chunk.approx ? { approx: chunk.approx } : null,
      covered,
      focus: gen.focus?.trim(),
      instructions: gen.instructions?.trim(),
    });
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
    const fresh = [];
    for (const r of cards) {
      const c = normalizeCard(r, chunk, { forceType: gen.cardType, visuals });
      if (!c) continue;
      if (isDuplicate(c, pool)) continue;
      pool.push(c);
      fresh.push(c);
    }
    results.push(...fresh);
    done++;
    if (fresh.length) onCards?.(fresh.map(stripInternal));
    onProgress?.({ done, total, cards: results.length, at: chunk.end });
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
  return out;
}

// Rewrite one card (simpler / harder / split …). Returns 1+ replacement cards.
export async function rewriteCard({ card, how, settings, context, signal, onStatus }) {
  if (settings.provider === 'offline') throw new ProviderError('Rewriting needs an AI provider.', { hint: 'Choose one in Settings.' });
  const visuals = how === 'visual' || wantsVisuals(settings);
  if (how === 'visual' && settings.provider === 'builtin') throw new ProviderError('Diagrams need a cloud AI service or a larger local model.', { hint: 'Chrome\'s built-in AI is too small for them. Choose Gemini or another service in Settings.' });
  const provider = makeProvider(settings, { onStatus });
  try {
    const raw = await provider.generate({
      system: systemPrompt({ ...settings.gen, cardType: how === 'cloze' ? 'cloze' : how === 'reverse' ? 'reversed' : 'mixed', visuals: visuals ? (how === 'visual' ? 'more' : settings.gen.visuals || 'auto') : 'off' }),
      user: rewritePrompt({ ...card, tLabel: card.t != null ? fmtTime(card.t) : '' }, how, context),
      schema: cardsSchema({ visuals }),
      signal,
    });
    const out = parseCardsJson(raw).map((r) => normalizeCard(r, null)).filter(Boolean);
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
      if (!keep.visual && card.visual && out.length === 1) keep.visual = card.visual;
      return keep;
    });
  } finally {
    provider?.dispose?.();
  }
}

// Cards from arbitrary text (context-menu selection, pasted passage).
export async function cardsFromText({ text, source, settings, t = null, signal, onStatus }) {
  if (settings.provider === 'offline') {
    return heuristicCards([{ start: t, end: t, text }], { exact: 3, cardType: settings.gen.cardType })
      .map((r) => normalizeCard({ ...r, context: '' }, null)).filter(Boolean).map((c) => ({ ...c, t, context: textContext(text, c) }));
  }
  const provider = makeProvider(settings, { onStatus });
  try {
    const visuals = wantsVisuals(settings);
    const raw = await provider.generate({
      system: systemPrompt({ ...settings.gen, visuals: visuals ? settings.gen.visuals || 'auto' : 'off' }),
      user: selectionPrompt(text, source),
      schema: cardsSchema({ visuals }),
      signal,
    });
    return parseCardsJson(raw).map((r) => normalizeCard(r, null)).filter(Boolean).map((c) => ({ ...c, t, context: textContext(text, c) }));
  } finally {
    provider?.dispose?.();
  }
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
