// Adds a "Cards" button to YouTube's player controls that opens the CueDeck side panel.
(() => {
  const ID = 'cuedeck-yt-btn';
  const ICON = '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><rect x="4" y="7" width="13" height="11" rx="2.2" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M8 4.5h9.5A2.5 2.5 0 0 1 20 7v8" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';

  function hint(btn) {
    let tip = document.getElementById('cuedeck-yt-tip');
    if (!tip) {
      tip = document.createElement('div');
      tip.id = 'cuedeck-yt-tip';
      tip.textContent = 'Click the CueDeck icon in the toolbar (or the extensions menu) to open the panel.';
      document.body.appendChild(tip);
    }
    const r = btn.getBoundingClientRect();
    tip.style.left = Math.max(8, r.left - 120) + 'px';
    tip.style.top = r.top - 44 + 'px';
    tip.classList.add('show');
    setTimeout(() => tip.classList.remove('show'), 3200);
  }

  function inject() {
    if (!/^\/(watch|shorts|live)/.test(location.pathname) && !location.search.includes('v=')) return;
    const controls = document.querySelector('.ytp-right-controls');
    if (!controls || document.getElementById(ID)) return;
    const btn = document.createElement('button');
    btn.id = ID;
    btn.className = 'ytp-button cuedeck-yt-btn';
    btn.title = 'Make flashcards (CueDeck)';
    btn.setAttribute('aria-label', 'Make flashcards with CueDeck');
    btn.innerHTML = ICON;
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      try {
        chrome.runtime.sendMessage({ type: 'open-panel' }, (res) => {
          if (chrome.runtime.lastError || !res?.ok) hint(btn);
        });
      } catch {
        hint(btn); // extension was reloaded; page needs a refresh
      }
    });
    controls.prepend(btn);
  }

  inject();
  document.addEventListener('yt-navigate-finish', () => setTimeout(inject, 300));
  // YouTube rebuilds the player now and then; re-check at most once a second.
  let queued = false;
  new MutationObserver(() => {
    if (queued) return;
    queued = true;
    setTimeout(() => { queued = false; if (!document.getElementById(ID)) inject(); }, 1000);
  }).observe(document.documentElement, { childList: true, subtree: true });
})();
