// Quick practice run through the cards inside the panel (a check before sending to Anki).
// Mirrors the CueDeck note types at panel scale: question, optional hint, optional typed
// answer, then the answer with a gentle comparison, the extra and the transcript context.
import { h, icon } from './ui.js';
import { sanitizeHtml, stripHtml, fmtTime } from '../lib/util.js';
import * as visuals from '../lib/visuals.js';
import { renderMath } from '../lib/math.js';
import { isMarginDeckId } from '../lib/phone-decks.js';

const { renderVisual } = visuals;
// visuals.cardVisual (1.3): the card's diagram, or an automatic graph of its function, or null
// when the person removed it. Falls back to the stored diagram on an older visuals.js.
export const cardVisual = visuals.cardVisual
  || ((c) => (c?.noAutoVisual || c?.visual?.kind === 'none' ? null : c?.visual || null));
// Card HTML for display: sanitized, then math drawn as MathML (sanitizers drop <math>).
const show = (s) => renderMath(sanitizeHtml(s));

const CLOZE = /\{\{c\d+::(.*?)(?:::(.*?))?\}\}/g;
function clozeFront(text) {
  return text.replace(CLOZE, (m, a, hint) => `<span class="cloze-gap">[${hint || '…'}]</span>`);
}
function clozeBack(text) {
  return text.replace(CLOZE, '<span class="cloze-ans">$1</span>');
}
function clozeAnswers(text) {
  return [...text.matchAll(CLOZE)].map((m) => m[1]).join(', ');
}

// Plain-text comparison of what the learner typed with the card's answer.
function norm(s) {
  return stripHtml(s || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim();
}
function editRatio(a, b) {
  if (!a.length && !b.length) return 1;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return 1 - prev[b.length] / Math.max(a.length, b.length);
}
export function compareAnswer(typed, answer) {
  const a = norm(typed), b = norm(answer);
  if (!a) return null;
  if (!b) return { level: 'different', label: 'Different' };
  let score;
  if (b.length <= 40) score = editRatio(a, b);
  else {
    const wa = new Set(a.split(' ')), wb = b.split(' ').filter((w) => w.length > 2);
    const hit = wb.filter((w) => wa.has(w)).length;
    score = wb.length ? hit / wb.length : editRatio(a, b);
  }
  if (b.includes(a) && a.length >= 3 && a.length / b.length > 0.5) score = Math.max(score, 0.8);
  if (score >= 0.8) return { level: 'close', label: 'Close' };
  if (score >= 0.4) return { level: 'partly', label: 'Partly' };
  return { level: 'different', label: 'Different' };
}

export function openReview(app, cards, { title = 'Review', onClose } = {}) {
  if (!cards.length) return;
  const design = app.settings?.design || {};
  const recall = design.recall || 'tap'; // 'off' | 'tap' | 'always'
  const queue = cards.map((c) => ({ c, reverse: false }));
  // Both-ways cards get a reverse pass too.
  for (const c of cards) if (c.type === 'reversed') queue.push({ c, reverse: true });
  for (let i = queue.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [queue[i], queue[j]] = [queue[j], queue[i]]; }
  const total = queue.length;
  let known = 0, again = 0;
  let shown = false, hintOpen = false, typing = recall === 'always', typed = '';

  const body = h('div', { class: 'rv-body' });
  const foot = h('div', { class: 'rv-foot' });
  const count = h('span', { class: 'rv-count num' });
  const bar = h('div', { class: 'rv-bar' });
  const overlay = h('div', { class: 'review', role: 'dialog', 'aria-label': 'Review' },
    h('div', { class: 'rv-head' },
      h('span', { class: 'rv-title' }, title),
      h('div', { class: 'rv-progress', 'aria-hidden': 'true' }, bar),
      count,
      h('button', { class: 'icon-btn', title: 'Close (Esc)', onclick: close }, icon('x'))),
    body, foot);

  function draw() {
    const done = total - queue.length;
    // Both-ways cards are asked in each direction, so the count is of reviews, not cards.
    const unit = total !== cards.length ? ' reviews' : '';
    count.textContent = `${Math.min(done + 1, total)} of ${total}${unit}`;
    bar.style.width = `${(known / total) * 100}%`;
    body.replaceChildren();
    foot.replaceChildren();
    if (!queue.length) {
      count.textContent = `${total} of ${total}${unit}`;
      body.append(h('div', { class: 'rv-done' },
        h('div', { class: 'rv-done-mark' }, icon('check', 26)),
        h('h2', {}, 'Done'),
        h('p', { class: 'muted' }, `You went through all ${cards.length} card${cards.length === 1 ? '' : 's'}` + (unit ? `, ${total} reviews counting both directions.` : '.')),
        h('div', { class: 'rv-tally' },
          h('div', {}, h('span', { class: 'num big' }, known), h('span', { class: 'small muted' }, 'Got it')),
          h('div', {}, h('span', { class: 'num big' }, again), h('span', { class: 'small muted' }, 'Again')))));
      foot.append(h('button', { class: 'btn primary', onclick: close }, 'Close'));
      foot.querySelector('button').focus();
      return;
    }
    const { c, reverse } = queue[0];
    const cloze = c.type === 'cloze';
    const q = cloze ? clozeFront(c.front) : reverse ? c.back : c.front;
    const a = cloze ? clozeBack(c.front) : reverse ? c.front : c.back;
    const plainAnswer = cloze ? clozeAnswers(c.front) : a;
    const hint = (c.hint || '').trim();

    const card = h('div', { class: 'rv-card' + (cloze ? ' cloze' : '') },
      h('div', { class: 'rv-kind small muted' }, cloze ? 'Fill in the gap' : reverse ? 'Reverse' : 'Question'),
      h('div', { class: 'rv-q', html: show(q) }));

    if (!shown) {
      if (hint) {
        card.append(hintOpen || design.hintButton === false
          ? h('div', { class: 'rv-hint', html: show(hint) })
          : h('button', { class: 'rv-pill', onclick: () => { hintOpen = true; draw(); } }, 'Show hint', h('kbd', {}, 'H')));
      }
      if (recall !== 'off') {
        if (typing) {
          const input = h('input', { type: 'text', class: 'rv-input', placeholder: 'Type your answer', 'aria-label': 'Your answer', value: typed, spellcheck: false,
            oninput: (e) => { typed = e.target.value; },
            onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); reveal(); } else if (e.key === 'Escape') { e.stopPropagation(); input.blur(); } } });
          card.append(input);
          setTimeout(() => input.focus(), 0);
        } else {
          card.append(h('button', { class: 'link small rv-type', onclick: () => { typing = true; draw(); } }, 'Type your answer'));
        }
      }
      foot.append(h('button', { class: 'btn primary wide', onclick: reveal }, 'Show answer', h('kbd', {}, 'Space')));
    } else {
      card.append(h('hr'), h('div', { class: 'rv-a', html: show(a) }));
      if (cloze && c.back) card.append(h('div', { class: 'rv-extra', html: show(c.back) }));
      const cmp = compareAnswer(typed, plainAnswer);
      if (cmp) {
        card.append(h('div', { class: 'rv-typed ' + cmp.level },
          h('span', { class: 'rv-typed-label' }, h('span', { class: 'dot' }), 'Your answer · ' + cmp.label),
          h('span', { class: 'rv-typed-text' }, typed)));
      }
      if (hint && hintOpen) card.append(h('div', { class: 'rv-hint quiet', html: show(hint) }));
      if (c.extra) card.append(h('div', { class: 'rv-extra', html: show(c.extra) }));
      const vis = cardVisual(c);
      if (vis) { const html = renderVisual(vis); if (html) { const d = h('div', { class: 'rv-fig' }); d.innerHTML = html; card.append(d); } }
      if (c.image) card.append(h('img', { class: 'rv-img', src: c.image, alt: '' }));
      if (c.audio) card.append(h('audio', { src: c.audio, controls: true, autoplay: true }));
      const ctx = (c.context || '').trim();
      if (ctx && design.context !== false) {
        card.append(h('figure', { class: 'rv-ctx' },
          h('figcaption', { class: 'small muted' }, c.page != null ? 'From the document' : isMarginDeckId(c.id) ? 'From the recording' : 'From the video', c.t != null ? h('span', { class: 'num' }, ' · ' + fmtTime(c.t)) : c.page != null ? h('span', { class: 'num' }, ' · p. ' + c.page) : null),
          h('p', {}, ctx)));
      }
      if (c.t != null && app.source?.frameId != null) card.append(h('button', { class: 'link small rv-watch', onclick: () => app.seek(c.t) }, icon('play', 11), 'Watch this part ', h('span', { class: 'num' }, fmtTime(c.t))));
      foot.append(
        h('button', { class: 'btn rv-again', onclick: doAgain }, 'Again', h('kbd', {}, '1')),
        h('button', { class: 'btn primary', onclick: good }, 'Got it', h('kbd', {}, '2')));
    }
    body.append(card);
    body.scrollTop = 0;
  }
  function next() { shown = false; hintOpen = false; typed = ''; typing = recall === 'always'; draw(); }
  function reveal() { shown = true; draw(); }
  function doAgain() { const x = queue.shift(); queue.splice(Math.min(queue.length, 3), 0, x); again++; next(); }
  function good() { queue.shift(); known++; next(); }
  function key(e) {
    if (e.target.closest?.('input, textarea')) return;
    if (e.key === 'Escape') close();
    else if (!queue.length) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); close(); } }
    else if ((e.key === ' ' || e.key === 'Enter') && !shown) { e.preventDefault(); reveal(); }
    else if (!shown && (e.key === 'h' || e.key === 'H') && (queue[0].c.hint || '').trim() && !hintOpen) { hintOpen = true; draw(); }
    else if (!shown && (e.key === 't' || e.key === 'T') && recall !== 'off' && !typing) { e.preventDefault(); typing = true; draw(); }
    else if (shown && e.key === '1') doAgain();
    else if (shown && (e.key === '2' || e.key === ' ' || e.key === 'Enter')) { e.preventDefault(); good(); }
  }
  function close() { document.removeEventListener('keydown', key); overlay.remove(); onClose?.(); }
  document.addEventListener('keydown', key);
  document.body.append(overlay);
  draw();
}
