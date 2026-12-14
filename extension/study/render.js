// One side of a study card as DOM, following the iPhone's CardPage.swift: the question (cloze gap
// hidden), then on the back the answer, extra, diagram, picture, "From the video" and the link to
// the moment in the video.
//
// Card text is HTML from the library: sanitized first (lib/util.js), then cloze markup added, then
// LaTeX turned into MathML (lib/math.js renderMath) as the very last step before innerHTML.
import { sanitizeHtml, stripHtml, escapeHtml } from '../lib/util.js';
import { renderCloze } from '../lib/studyqueue.js';
import { isMarginDeckId } from '../lib/phone-decks.js';
import { h, icon } from './dom.js';

// Optional modules other parts of 1.3 add. The page works without them (math stays as written,
// diagrams fall back to the card's own `visual`).
const mathMod = await import('../lib/math.js').catch(() => null);
const visMod = await import('../lib/visuals.js').catch(() => null);
export const capabilities = {
  math: typeof mathMod?.renderMath === 'function',
  cardVisual: typeof visMod?.cardVisual === 'function',
};

function math(html) {
  if (!capabilities.math) return html;
  try { return mathMod.renderMath(html); } catch { return html; }
}

/** Card HTML ready for innerHTML: sanitized, cloze `n` hidden/revealed (cloze cards), math rendered. */
export function cardHtml(text, { cloze = 0, reveal = false } = {}) {
  let html = sanitizeHtml(text || '');
  if (cloze) html = renderCloze(html, cloze, reveal);
  return math(html);
}

/**
 * The diagram for a card's back, as HTML ('' when none). Always drawn here from the card's data
 * (renderVisual escapes every text): a card's ready-made `diagram` markup (sync file, imported
 * backup) is never put on the page.
 */
export function diagramHtml(card) {
  if (!visMod?.renderVisual) return '';
  let v = null;
  try { v = capabilities.cardVisual ? visMod.cardVisual(card) : card.visual || null; } catch { v = card.visual || null; }
  if (!v) return '';
  try { return visMod.renderVisual(v) || ''; } catch { return ''; }
}

export function clock(t) {
  const s = Math.max(0, Math.floor(t));
  const p = (n) => String(n).padStart(2, '0');
  return s >= 3600 ? `${Math.floor(s / 3600)}:${p(Math.floor(s / 60) % 60)}:${p(s % 60)}` : `${Math.floor(s / 60)}:${p(s % 60)}`;
}

/** CardPage.momentURL: the video at the card's moment (YouTube &t=), else the page, else null. */
export function momentURL(source, t) {
  if (source?.videoId) return `https://www.youtube.com/watch?v=${encodeURIComponent(source.videoId)}` + (t != null && Number.isFinite(+t) ? `&t=${Math.floor(+t)}s` : '');
  const u = source?.url || '';
  return /^https?:\/\//.test(u) ? u : null;
}

/** What the card asks and answers: { question, answer, kind, cloze }. */
export function sides(sc) {
  const c = sc.card;
  if (c.type === 'cloze') {
    const n = sc.ord + 1;
    return { question: cardHtml(c.front, { cloze: n }), answer: cardHtml(c.front, { cloze: n, reveal: true }), kind: 'Fill in the gap', cloze: true };
  }
  const rev = c.type === 'reversed' && sc.ord === 1;
  return { question: cardHtml(rev ? c.back : c.front), answer: cardHtml(rev ? c.front : c.back), kind: rev ? 'Reverse' : 'Question', cloze: false };
}

/** Plain text of a study card's prompt and answer, for the card browser and search. */
export function plainSides(sc) {
  const c = sc.card;
  const gapless = (s) => String(s || '').replace(/\{\{c(\d+)::([\s\S]*?)(?:::([\s\S]*?))?\}\}/g, (m, n, body) => (+n === sc.ord + 1 ? '[…]' : body));
  if (c.type === 'cloze') {
    const ans = [...String(c.front || '').matchAll(/\{\{c(\d+)::([\s\S]*?)(?:::[\s\S]*?)?\}\}/g)].filter((m) => +m[1] === sc.ord + 1).map((m) => m[2]).join(', ');
    return { prompt: stripHtml(gapless(c.front)), answer: stripHtml(ans) };
  }
  const rev = c.type === 'reversed' && sc.ord === 1;
  return { prompt: stripHtml(rev ? c.back : c.front), answer: stripHtml(rev ? c.front : c.back) };
}

/** Prompt HTML for a table cell: the question with math rendered (cloze gap shown as […]). */
export function promptHtml(sc) {
  const c = sc.card;
  if (c.type === 'cloze') {
    return math(sanitizeHtml(c.front || '').replace(/\{\{c(\d+)::([\s\S]*?)(?:::([\s\S]*?))?\}\}/g, (m, n, body) => (+n === sc.ord + 1 ? '<span class="cloze gap">…</span>' : body)));
  }
  return cardHtml(c.type === 'reversed' && sc.ord === 1 ? c.back : c.front);
}

/** Answer HTML for a table cell (math rendered). */
export function answerHtml(sc) {
  const c = sc.card;
  if (c.type === 'cloze') {
    const parts = [...sanitizeHtml(c.front || '').matchAll(/\{\{c(\d+)::([\s\S]*?)(?:::[\s\S]*?)?\}\}/g)].filter((m) => +m[1] === sc.ord + 1).map((m) => m[2]);
    return math(parts.join(', '));
  }
  return cardHtml(c.type === 'reversed' && sc.ord === 1 ? c.front : c.back);
}

/**
 * The card face. side: 'front' | 'back'. opts: { deck, design, hintOpen, onHint }.
 * Returns an element: <article class="face"> …
 */
export function renderFace(sc, side, { deck, design = {}, hintOpen = false, onHint } = {}) {
  const c = sc.card;
  const { question, answer, kind, cloze } = sides(sc);
  const face = h('article', { class: `face ${side}${cloze ? ' is-cloze' : ''}` });
  face.append(h('div', { class: 'face-kind' }, kind));
  const hint = String(c.hint || '').trim();

  const picture = typeof c.image === 'string' && /^data:image\//.test(c.image) ? c.image : null;
  if (side === 'front') {
    face.append(h('div', { class: 'q', html: question }));
    // A picture the question needs ("the diagram below") is shown with it.
    if (picture && c.imageSide === 'front' && !cloze) face.append(h('div', { class: 'media' }, h('img', { src: picture, alt: 'Picture for the question' })));
    if (hint) {
      if (hintOpen || design.hintButton === false) face.append(h('div', { class: 'hint', html: cardHtml(hint) }));
      else face.append(h('button', { class: 'hint-btn', type: 'button', onclick: onHint, 'aria-keyshortcuts': 'H' }, icon('bulb', 14), 'Show hint', h('kbd', {}, 'H')));
    }
    return face;
  }

  if (cloze) {
    face.append(h('div', { class: 'q', html: answer }));
    if (String(c.back || '').trim()) face.append(h('div', { class: 'extra', html: cardHtml(c.back) }));
  } else {
    face.append(h('div', { class: 'q dim', html: question }));
    face.append(h('hr', { class: 'face-rule' }));
    face.append(h('div', { class: 'a', html: answer }));
  }
  if (hint && hintOpen) face.append(h('div', { class: 'hint quiet', html: cardHtml(hint) }));
  if (String(c.extra || '').trim()) face.append(h('div', { class: 'extra', html: cardHtml(c.extra) }));

  const fig = diagramHtml(c);
  if (fig) face.append(h('div', { class: 'figure', html: fig }));
  if (picture) face.append(h('div', { class: 'media' }, h('img', { src: picture, alt: '' })));
  if (typeof c.audio === 'string' && /^data:audio\//.test(c.audio)) face.append(h('audio', { class: 'audio', src: c.audio, controls: true }));

  const ctx = String(c.context || '').trim();
  if (ctx && design.context !== false) {
    face.append(h('figure', { class: 'context' },
      h('figcaption', {}, c.page != null ? `From the document · p. ${c.page}` : isMarginDeckId(c.id) ? 'From the recording' : 'From the video'),
      h('blockquote', { html: escapeHtml(ctx) })));
  }
  const link = momentURL(deck?.source, c.t);
  if (link) {
    const at = c.t != null && Number.isFinite(+c.t) ? ` at ${clock(+c.t)}` : '';
    face.append(h('a', { class: 'source', href: link, target: '_blank', rel: 'noopener noreferrer' },
      icon('play', 12), h('span', {}, 'Open the video', h('span', { class: 'num' }, at)), icon('external', 12)));
  }
  const tags = (c.tags || []).filter(Boolean);
  if (tags.length && design.showTags !== false) face.append(h('div', { class: 'tags' }, tags.map((t) => h('span', {}, String(t).replace(/_/g, ' ')))));
  return face;
}
