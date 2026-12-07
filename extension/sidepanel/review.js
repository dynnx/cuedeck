// Quick practice run through the cards inside the panel (a check before sending to Anki).
import { h, icon } from './ui.js';
import { sanitizeHtml, fmtTime } from '../lib/util.js';

function clozeFront(text) {
  return text.replace(/\{\{c\d+::(.*?)(?:::(.*?))?\}\}/g, (m, a, hint) => `<span class="cloze-gap">[${hint || '…'}]</span>`);
}
function clozeBack(text) {
  return text.replace(/\{\{c\d+::(.*?)(?:::(.*?))?\}\}/g, '<span class="cloze-ans">$1</span>');
}

export function openReview(app, cards) {
  if (!cards.length) return;
  const queue = cards.map((c) => ({ c, reverse: false }));
  // Both-ways cards get a reverse pass too.
  for (const c of cards) if (c.type === 'reversed') queue.push({ c, reverse: true });
  for (let i = queue.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [queue[i], queue[j]] = [queue[j], queue[i]]; }
  const total = queue.length;
  let known = 0;
  let shown = false;
  const body = h('div', { class: 'rv-body' });
  const foot = h('div', { class: 'rv-foot' });
  const count = h('span', { class: 'small muted' });
  const overlay = h('div', { class: 'review', role: 'dialog', 'aria-label': 'Review' },
    h('div', { class: 'rv-head' }, count, h('button', { class: 'icon-btn', title: 'Close (Esc)', onclick: close }, icon('x'))),
    body, foot);

  function draw() {
    count.textContent = `${known} of ${total} known · ${queue.length} left`;
    body.replaceChildren();
    foot.replaceChildren();
    if (!queue.length) {
      body.append(h('div', { class: 'rv-done' }, h('h2', {}, 'Done'), h('p', { class: 'muted' }, `You went through all ${total} cards.`)));
      foot.append(h('button', { class: 'btn primary', onclick: close }, 'Close'));
      return;
    }
    const { c, reverse } = queue[0];
    const q = c.type === 'cloze' ? clozeFront(c.front) : reverse ? c.back : c.front;
    const a = c.type === 'cloze' ? clozeBack(c.front) + (c.back ? `<div class="rv-extra">${c.back}</div>` : '') : reverse ? c.front : c.back;
    body.append(h('div', { class: 'rv-q', html: sanitizeHtml(q) }));
    if (shown) {
      body.append(h('hr'), h('div', { class: 'rv-a', html: sanitizeHtml(a) }));
      if (c.extra) body.append(h('div', { class: 'rv-extra', html: sanitizeHtml(c.extra) }));
      if (c.image) body.append(h('img', { class: 'rv-img', src: c.image, alt: '' }));
      if (c.audio) body.append(h('audio', { src: c.audio, controls: true, autoplay: true }));
      if (c.t != null && app.source?.frameId != null) body.append(h('button', { class: 'link small', onclick: () => app.seek(c.t) }, `Watch this part (${fmtTime(c.t)})`));
      foot.append(
        h('button', { class: 'btn', onclick: again }, 'Again', h('kbd', {}, '1')),
        h('button', { class: 'btn primary', onclick: good }, 'Got it', h('kbd', {}, '2')));
    } else {
      foot.append(h('button', { class: 'btn primary wide', onclick: reveal }, 'Show answer', h('kbd', {}, 'Space')));
    }
  }
  function reveal() { shown = true; draw(); }
  function again() { const x = queue.shift(); queue.splice(Math.min(queue.length, 3), 0, x); shown = false; draw(); }
  function good() { queue.shift(); known++; shown = false; draw(); }
  function key(e) {
    if (e.key === 'Escape') close();
    else if ((e.key === ' ' || e.key === 'Enter') && !shown) { e.preventDefault(); reveal(); }
    else if (shown && e.key === '1') again();
    else if (shown && (e.key === '2' || e.key === ' ' || e.key === 'Enter')) { e.preventDefault(); good(); }
  }
  function close() { document.removeEventListener('keydown', key); overlay.remove(); }
  document.addEventListener('keydown', key);
  document.body.append(overlay);
  draw();
}
