// Card preview sandbox. Works like Anki desktop's reviewer: one page is reused for every card;
// each message replaces the card's HTML and styling and runs the template's scripts.
// Parent: postMessage({ type: 'cd-preview', html }). Replies { type: 'cd-preview-height', height }.
(function () {
  'use strict';
  let parentWin = window.parent;

  function height() {
    const b = document.body;
    if (!b) return 0;
    const cs = getComputedStyle(b);
    return Math.ceil(b.getBoundingClientRect().height + parseFloat(cs.marginTop) + parseFloat(cs.marginBottom));
  }
  let last = -1;
  function report(force) {
    const h = height();
    if (!force && h === last) return;
    last = h;
    try { parentWin.postMessage({ type: 'cd-preview-height', height: h }, '*'); } catch { /* parent gone */ }
  }

  // Anki desktop's bridge: Enter in the card's answer box calls pycmd('ans').
  window.pycmd = function (cmd) {
    try { parentWin.postMessage({ type: 'cd-preview-cmd', cmd: String(cmd) }, '*'); } catch { /* ignore */ }
  };

  // LaTeX \( … \) / \[ … \] on the card is drawn as MathML, as Anki draws it with MathJax.
  // Loaded only when a card has math. Plain-text math is left as is: Anki would show it raw too.
  const MATH = /\\\(|\\\[|\$\$/;
  let mathLib = null;
  const loadMath = () => (mathLib ||= import('../lib/math.js').catch(() => null));
  let seq = 0;
  async function show(html) {
    const n = ++seq;
    if (MATH.test(String(html || ''))) {
      const m = await loadMath();
      if (n !== seq) return; // a newer card arrived meanwhile
      if (m) { try { html = m.renderMath(String(html), { tidy: false }); } catch (e) { /* keep the LaTeX */ } }
    }
    const doc = new DOMParser().parseFromString(String(html || ''), 'text/html');
    document.getElementById('cd-style').textContent = Array.from(doc.querySelectorAll('style')).map((s) => s.textContent).join('\n')
      + '\nmath { font-size: inherit; color: currentColor; } math[display="block"] { display: block math; margin: .5em auto; max-width: 100%; overflow-x: auto; }';
    document.documentElement.className = doc.documentElement.className;
    document.body.className = doc.body.className || 'card';
    const src = doc.getElementById('qa') || doc.body;
    const qa = document.getElementById('qa');
    qa.innerHTML = src.innerHTML;
    // innerHTML doesn't run scripts; recreate them in order, as Anki does.
    for (const old of Array.from(qa.querySelectorAll('script'))) {
      const s = document.createElement('script');
      for (const a of Array.from(old.attributes)) s.setAttribute(a.name, a.value);
      s.textContent = old.textContent;
      old.replaceWith(s);
    }
    for (const img of Array.from(qa.querySelectorAll('img'))) {
      if (!img.complete) img.addEventListener('load', () => report(), { once: true });
    }
    report(true);
    requestAnimationFrame(() => report(true));
  }

  window.addEventListener('message', (e) => {
    const d = e.data;
    if (!d || d.type !== 'cd-preview') return;
    if (e.source) parentWin = e.source;
    show(d.html);
  });

  function watch() {
    if (typeof ResizeObserver === 'function') new ResizeObserver(() => report()).observe(document.body);
    report(true);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', watch);
  else watch();
})();
