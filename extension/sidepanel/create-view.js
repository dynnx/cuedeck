import { h, icon, segmented, select, field, toggle, toast, download, errorText, commandKeys, fillShortcuts } from './ui.js';
import { MODES, CARD_TYPES } from '../lib/prompts.js';
import { PROVIDERS, OPENAI_PRESETS, BuiltinProvider } from '../lib/providers.js';
import { DENSITY } from '../lib/generate.js';
import { paragraphs, wordCount, toPlainText, toSrt, sliceSegments, transcriptDuration } from '../lib/transcript.js';
import { fmtTime, parseTime } from '../lib/util.js';
import { safeFileName } from '../lib/exporters.js';
import { status as ankiStatus, ANKICONNECT_CODE } from '../lib/anki-connect.js';

export const LANGUAGES = ['auto', 'English', 'Spanish', 'French', 'German', 'Italian', 'Portuguese', 'Dutch', 'Polish', 'Russian', 'Ukrainian',
  'Turkish', 'Arabic', 'Hebrew', 'Hindi', 'Bengali', 'Japanese', 'Korean', 'Chinese (Simplified)', 'Chinese (Traditional)', 'Vietnamese',
  'Thai', 'Indonesian', 'Swedish', 'Norwegian', 'Danish', 'Finnish', 'Greek', 'Czech', 'Romanian', 'Hungarian'];

export function renderCreate(app) {
  const wrap = h('div', { class: 'stack' });
  if (!app.settings.ui.onboarded) wrap.append(onboarding(app));
  wrap.append(sourceCard(app));
  if (app.tStatus === 'ready') wrap.append(generateCard(app));
  return wrap;
}

// ---------------- first run ----------------
const AVAIL = {
  available: 'Ready on this computer.',
  downloadable: 'Supported. Chrome downloads the model (about 2 GB) the first time.',
  downloading: 'Chrome is downloading the model.',
  unavailable: 'Not supported on this computer.',
  unsupported: 'Not available in this version of Chrome.',
};

function onboarding(app) {
  const s = app.settings;
  const optionsUrl = (hash) => chrome.runtime.getURL('options/options.html#' + hash);

  // Step 1: how cards are written. Quick picks; the full list lives on the settings page.
  const using = h('div', { class: 'step-status' });
  const n1 = h('span', { class: 'step-n' }, '1');
  const showUsing = () => {
    const dot = h('span', { class: 'dot ok' });
    using.replaceChildren(dot, h('span', {}, 'Using ', h('b', {}, providerName(app.settings))));
    if (app.settings.provider === 'builtin') {
      const bad = () => {
        if (app.settings.provider !== 'builtin') return;
        dot.className = 'dot warn';
        dot.nextSibling.textContent = 'Chrome built-in AI isn\'t available here. Pick Gemini or No AI.';
      };
      BuiltinProvider.availability().then((a) => { if (a === 'unavailable' || a === 'unsupported') bad(); }).catch(bad);
    }
  };
  showUsing();
  const detail = h('div', { class: 'stack tight' });
  const pick = (provider, mutate) => app.updateSettings((x) => { x.provider = provider; mutate?.(x); }).then(showUsing);
  const keyInput = h('input', { type: 'password', class: 'grow', placeholder: 'Paste a Gemini API key', autocomplete: 'off', spellcheck: false, value: s.providers.gemini.apiKey || '', 'aria-label': 'Gemini API key' });
  const saveKey = () => {
    const key = keyInput.value.trim();
    if (!key) { keyInput.focus(); return; }
    pick('gemini', (x) => { x.providers.gemini.apiKey = key; }).then(() => toast('Gemini key saved.', { kind: 'ok' }));
  };
  keyInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') saveKey(); });
  const show = (which) => {
    if (which === 'gemini') {
      detail.replaceChildren(
        h('p', { class: 'small' }, 'Best cards, fast on long videos. The key is free, no card needed: ',
          h('a', { href: 'https://aistudio.google.com/apikey', target: '_blank', rel: 'noopener' }, 'get one at aistudio.google.com'), '.'),
        h('div', { class: 'row' }, keyInput, h('button', { class: 'btn primary', onclick: saveKey }, 'Save')));
    } else if (which === 'builtin') {
      const avail = h('span', {}, 'Checking…');
      const dot = h('span', { class: 'dot' });
      const use = h('button', { class: 'btn', hidden: true, onclick: () => { pick('builtin'); use.hidden = true; } }, 'Use Chrome built-in');
      BuiltinProvider.availability().then((a) => {
        avail.textContent = AVAIL[a] || a;
        dot.className = 'dot ' + (a === 'available' ? 'ok' : a === 'unavailable' || a === 'unsupported' ? 'bad' : 'warn');
        const no = a === 'unavailable' || a === 'unsupported';
        use.hidden = no || app.settings.provider === 'builtin';
        statusRow.hidden = no && app.settings.provider === 'builtin'; // the "Using" line already says so
      }).catch(() => { avail.textContent = AVAIL.unsupported; dot.className = 'dot bad'; });
      const statusRow = h('div', { class: 'row between' }, h('span', { class: 'step-status grow' }, dot, avail), use);
      detail.replaceChildren(h('p', { class: 'small' }, 'Runs on your computer. Private, no key, no account.'), statusRow);
    } else {
      detail.replaceChildren(
        h('p', { class: 'small' }, 'Fill-in-the-blank and definition cards cut from the transcript. Always works, simpler cards.'),
        app.settings.provider === 'offline' ? null : h('div', { class: 'row end' }, h('button', { class: 'btn', onclick: (e) => { pick('offline'); e.currentTarget.parentElement.remove(); } }, 'Use no AI')));
    }
  };
  const start = ['gemini', 'builtin', 'offline'].includes(s.provider) ? s.provider : 'gemini';
  show(start);
  const step1 = h('li', { class: 'step' }, n1,
    h('div', { class: 'step-body' },
      h('h3', {}, 'How cards are written'),
      segmented([['gemini', 'Gemini'], ['builtin', 'Built-in AI'], ['offline', 'No AI']], start, show, { label: 'How cards are written' }),
      detail,
      using,
      h('a', { class: 'small', href: optionsUrl('ai'), target: '_blank' }, 'More options: OpenAI, Groq, Ollama, Claude')));

  // Step 2: Anki (optional).
  const ankiDot = h('span', { class: 'dot' });
  const ankiText = h('span', {}, 'Not checked yet');
  const n2 = h('span', { class: 'step-n' }, '2');
  const connect = h('button', { class: 'btn', onclick: async () => {
    connect.disabled = true;
    ankiDot.className = 'dot warn';
    ankiText.textContent = 'Connecting… If Anki asks, allow CueDeck.';
    try {
      const st = await ankiStatus(s.anki.url, s.anki.key);
      ankiDot.className = 'dot ok';
      ankiText.textContent = `Connected to Anki · ${st.decks.length} deck${st.decks.length === 1 ? '' : 's'}`;
      n2.classList.add('done');
      n2.replaceChildren(icon('check', 13));
    } catch (e) {
      ankiDot.className = 'dot bad';
      ankiText.textContent = errorText(e);
    } finally {
      connect.disabled = false;
    }
  } }, 'Connect');
  const step2 = h('li', { class: 'step' }, n2,
    h('div', { class: 'step-body' },
      h('h3', {}, 'Connect Anki ', h('span', { class: 'muted', style: { fontWeight: 400 } }, '(optional)')),
      h('p', {}, 'Install ', h('a', { href: 'https://apps.ankiweb.net', target: '_blank', rel: 'noopener' }, 'Anki'),
        ', then choose Tools → Add-ons → Get Add-ons and enter code ', h('kbd', {}, ANKICONNECT_CODE),
        '. Restart Anki and keep it open. Without Anki, you can still export .apkg files.'),
      h('div', { class: 'row between' }, h('span', { class: 'step-status grow' }, ankiDot, ankiText), connect)));

  // Step 3: open a video.
  const tips = h('ul', { class: 'tips' },
    h('li', {}, commandKeys('_execute_action'), h('span', {}, 'opens CueDeck')),
    h('li', {}, commandKeys('cards-from-last-minute'), h('span', {}, 'makes cards from the last minute')),
    h('li', {}, h('span', {}, 'Select text on any page, right-click, and choose Make flashcards from selection.')));
  fillShortcuts(tips);
  const step3 = h('li', { class: 'step' }, h('span', { class: 'step-n' }, '3'),
    h('div', { class: 'step-body' },
      h('h3', {}, 'Open a video'),
      h('p', {}, 'YouTube, Coursera, Udemy, Vimeo or any page with a video. CueDeck reads the captions on its own.'),
      tips));

  return h('section', { class: 'card onboarding', 'aria-label': 'Get started' },
    h('div', { class: 'stack', style: { gap: '3px' } },
      h('h2', {}, 'Get started'),
      h('p', { class: 'lead' }, 'Three steps. You can change any of this later in Settings.')),
    h('ol', { class: 'steps' }, step1, step2, step3),
    h('div', { class: 'done-row' },
      h('a', { class: 'small', href: optionsUrl('welcome'), target: '_blank' }, 'Open the settings page'),
      h('button', { class: 'btn primary', onclick: () => app.updateSettings((x) => { x.ui.onboarded = true; }, { rerender: true }) }, 'Got it')));
}

// ---------------- source + transcript ----------------
function sourceCard(app) {
  const s = app.source;
  const card = h('section', { class: 'card' });
  if (!s) {
    card.append(h('div', { class: 'row' }, h('span', { class: 'spinner' }), h('span', { class: 'muted' }, 'Looking for a video…')));
    return card;
  }
  if (s.kind === 'page' || s.kind === 'text') {
    if (app.tStatus === 'ready') {
      card.append(srcHead(app.set?.source?.title || s.title || 'Transcript', '', 'text'));
      card.append(transcriptRow(app));
      card.append(transcriptViewer(app));
      return card;
    }
    card.append(h('div', { class: 'empty-src' },
      h('h2', {}, 'No video here'),
      h('p', { class: 'muted' }, app.page?.restricted
        ? 'Chrome doesn\'t let extensions read this page. Open a video (YouTube, Coursera, Udemy, Vimeo, any site with a video) and CueDeck picks it up automatically.'
        : 'Open a page with a video and CueDeck picks it up automatically. Or paste a transcript, or select any text and right-click "Make flashcards from selection".')),
      h('div', { class: 'row wrap' },
        h('button', { class: 'btn primary', onclick: () => pasteDialog(app) }, icon('text'), 'Paste or upload transcript'),
        app.page?.restricted ? null : h('button', { class: 'btn', onclick: () => app.detect({ force: true }) }, icon('refresh'), 'Look again')));
    return card;
  }
  const meta = [s.channel || s.site, s.duration ? fmtTime(s.duration) : null].filter(Boolean).join(' · ');
  card.append(srcHead(s.title || 'Video', meta, s.kind === 'youtube' ? 'yt' : 'video'));
  card.append(transcriptRow(app));
  if (app.tStatus === 'ready') card.append(transcriptViewer(app));
  return card;
}

function srcHead(title, meta, kind) {
  return h('div', { class: 'src' },
    h('span', { class: 'src-kind' + (kind === 'yt' ? ' yt' : ''), 'aria-hidden': 'true' }, icon(kind === 'text' ? 'text' : 'play', 16)),
    h('div', { class: 'src-text' },
      h('div', { class: 'src-title', title }, title),
      meta ? h('div', { class: 'src-meta' }, meta) : null));
}

function transcriptRow(app) {
  const row = h('div', { class: 'tstatus' });
  const t = app.transcript;
  if (app.stt && app.stt.set === app.set) {
    const bar = h('div', { class: 'progress' }, h('div', { style: { width: `${Math.round((app.stt.progress || 0) * 100)}%` } }));
    const label = h('span', { class: 'small' }, app.stt.status || 'Working…');
    app.soft.add(() => { label.textContent = app.stt?.status || ''; bar.firstChild.style.width = `${Math.round((app.stt?.progress || 0) * 100)}%`; });
    row.append(
      h('div', { class: 'row between' },
        h('div', { class: 'row' }, h('span', { class: 'rec-dot' }), label),
        h('button', { class: 'btn small', onclick: () => (app.stt?.abort ? app.stt.abort.abort() : app.stopTranscribe()) }, icon('stop', 14), 'Stop')),
      app.stt.mode !== 'live' ? bar : h('div', { class: 'small muted' }, 'Keep the video playing. Text appears every ~20 seconds. Raise the speed in Settings to go faster.'),
    );
    if (t?.segs?.length) row.append(h('div', { class: 'small muted' }, `${wordCount(t.segs).toLocaleString()} words so far`));
    return row;
  }
  if (app.tStatus === 'loading' || app.tStatus === 'idle') {
    row.append(h('div', { class: 'row' }, h('span', { class: 'spinner' }), h('span', { class: 'muted' }, 'Reading captions…')));
    return row;
  }
  if (app.tStatus === 'ready' && t) {
    const words = wordCount(t.segs);
    const dur = transcriptDuration(t.segs);
    row.append(h('div', { class: 'tready' },
      h('span', { class: 'dot ok' }),
      h('span', { class: 'grow' }, h('b', {}, 'Transcript ready'), h('span', { class: 'tsub' }, ` · ${words.toLocaleString()} words${dur ? ` · ${fmtTime(dur)}` : ''}`)),
      app.source?.frameId != null ? h('button', { class: 'icon-btn', title: 'Reload transcript', onclick: () => app.loadTranscript(t.key) }, icon('refresh')) : null));
    if (t.options?.length > 1) {
      row.append(select(t.options.map((o) => [o.key, o.label]), t.key, (k) => app.loadTranscript(k), { class: 'full', 'aria-label': 'Caption language' }));
    } else if (t.label) {
      row.append(h('div', { class: 'small muted' }, t.label));
    }
    const gap = app.captionGap();
    if (gap) {
      const g = app.settings.providers.gemini;
      row.append(h('div', { class: 'note stack tight' },
        h('div', { class: 'small' }, `The captions stop at ${fmtTime(gap.from)}, but the video runs to ${fmtTime(gap.to)}. Cards will only cover the captioned part unless you transcribe the rest.`),
        h('div', { class: 'row wrap' },
          app.source.kind === 'youtube' && g.apiKey
            ? h('button', { class: 'btn small', onclick: () => app.geminiTranscribe({ from: gap.from }) }, icon('eye', 14), 'Let Gemini watch the rest') : null,
          h('button', { class: 'btn small', onclick: () => app.startTranscribe('live', { from: gap.from }), title: 'Jumps to where the captions end and listens while it plays' }, icon('mic', 14), 'Listen to the rest'))));
    }
    return row;
  }
  // none / error
  const s = app.source;
  row.append(h('div', { class: 'warn-line' }, h('span', { class: 'dot warn' }), h('span', {}, app.tError || 'No transcript found.')));
  if (s.kind === 'video') {
    row.append(h('p', { class: 'small muted' }, 'Tip: turn the player\'s captions (CC) on. CueDeck picks up the caption file the moment the player loads it.'));
  }
  if (app.tLog?.length) row.append(h('details', { class: 'small muted' }, h('summary', {}, 'Details'), app.tLog.join(' · ')));
  const g = app.settings.providers.gemini;
  row.append(h('div', { class: 'stack tight' },
    h('div', { class: 'row wrap' },
      h('button', { class: 'btn', onclick: () => app.loadTranscript() }, icon('refresh'), 'Look again'),
      h('button', { class: 'btn', onclick: () => pasteDialog(app) }, icon('text'), 'Paste or upload')),
    h('div', { class: 'sub-label' }, 'Transcribe the audio instead'),
    h('div', { class: 'row wrap' },
      h('button', { class: 'btn', onclick: () => app.startTranscribe('live'), title: 'Listens to the tab while the video plays' }, icon('mic'), 'Listen while it plays'),
      s.src && /^https?:/.test(s.src) && !/\.m3u8|\.mpd/.test(s.src) ? h('button', { class: 'btn', onclick: () => app.startTranscribe('file') }, icon('download'), 'Transcribe the file') : null,
      s.kind === 'youtube' && g.apiKey ? h('button', { class: 'btn', onclick: () => app.geminiTranscribe() }, icon('eye'), 'Let Gemini watch it') : null),
    h('div', { class: 'small muted' }, app.settings.stt.engine === 'local'
      ? 'Runs Whisper inside Chrome: free and private. The first run downloads the speech model.'
      : 'Uses your transcription API key from Settings.')));
  return row;
}

// ---------------- transcript viewer ----------------
function transcriptViewer(app) {
  const t = app.transcript;
  const det = h('details', { class: 'tview', open: app.tviewOpen || null, ontoggle: (e) => { app.tviewOpen = e.target.open; } });
  const list = h('div', { class: 'tlist' });
  const search = h('input', { type: 'search', placeholder: 'Search transcript', 'aria-label': 'Search transcript', class: 'full' });
  const paras = paragraphs(t.segs);
  const nodes = paras.map((p) => {
    const el = h('div', { class: 'tpara', 'data-start': p.start ?? '' },
      p.start != null ? h('button', { class: 'chip time', onclick: () => app.seek(p.start), title: 'Jump to this moment' }, fmtTime(p.start)) : null,
      h('span', { class: 'ttext' }, p.text));
    return el;
  });
  list.append(...nodes);
  search.addEventListener('input', () => {
    const q = search.value.trim().toLowerCase();
    for (const n of nodes) n.hidden = q && !n.textContent.toLowerCase().includes(q);
  });
  // Highlight the paragraph being played.
  let lastOn = null;
  app.soft.add(() => {
    if (!det.open || !app.video) return;
    const now = app.video.currentTime;
    let on = null;
    for (const n of nodes) { const s = +n.dataset.start; if (n.dataset.start !== '' && s <= now + 0.5) on = n; else if (s > now) break; }
    if (on !== lastOn) {
      lastOn?.classList.remove('now');
      on?.classList.add('now');
      lastOn = on;
      if (on && follow.checked) on.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  });
  const follow = h('input', { type: 'checkbox', checked: true });
  // Selection → cards.
  const selBtn = h('button', { class: 'btn small primary sel-btn', hidden: true, onmousedown: (e) => e.preventDefault(), onclick: () => {
    const sel = getSelection();
    const text = String(sel).trim();
    const para = sel.anchorNode?.parentElement?.closest('.tpara');
    if (text) app.cardsFromText(text, { t: para?.dataset.start !== '' ? +para?.dataset.start : null, source: app.source?.title });
    selBtn.hidden = true;
  } }, icon('cards', 14), 'Cards from selection');
  list.addEventListener('mouseup', () => setTimeout(() => {
    const text = String(getSelection()).trim();
    selBtn.hidden = text.length < 15;
  }, 10));
  const name = safeFileName(app.source?.title || 'transcript');
  det.append(
    h('summary', {}, 'View transcript'),
    h('div', { class: 'row' }, search),
    h('div', { class: 'row between small' },
      h('label', { class: 'check' }, follow, h('span', {}, 'Follow video')),
      h('div', { class: 'row' },
        h('button', { class: 'link', onclick: () => { navigator.clipboard.writeText(toPlainText(t.segs)); toast('Transcript copied.'); } }, 'Copy'),
        h('button', { class: 'link', onclick: () => download(name + '.txt', toPlainText(t.segs), 'text/plain') }, '.txt'),
        h('button', { class: 'link', onclick: () => download(name + '.srt', toSrt(t.segs), 'text/plain') }, '.srt'))),
    selBtn,
    list,
  );
  return det;
}

// ---------------- generation ----------------
function generateCard(app) {
  const g = app.settings.gen;
  const set = (k, v, rerender = true) => app.updateSettings((s) => { s.gen[k] = v; }, { rerender });
  const card = h('section', { class: 'card' });

  card.append(h('div', { class: 'label' }, 'What to focus on'));
  const modes = h('div', { class: 'modes' }, Object.entries(MODES).map(([k, m]) =>
    h('button', { class: 'mode' + (g.mode === k ? ' on' : ''), onclick: () => set('mode', k), 'aria-pressed': String(g.mode === k) },
      h('b', {}, m.label), h('span', {}, m.hint))));
  card.append(modes);
  if (g.mode === 'custom') {
    card.append(h('textarea', { class: 'full', rows: 3, placeholder: 'e.g. "Make cards only about the formulas, with a worked example in Extra"', value: g.instructions,
      oninput: (e) => set('instructions', e.target.value, false) }));
  }

  card.append(h('div', { class: 'label' }, 'Card type'));
  card.append(segmented(Object.entries(CARD_TYPES).map(([k, v]) => [k, v === 'Question & answer' ? 'Q & A' : v === 'Cloze (fill in)' ? 'Cloze' : v === 'Both directions' ? 'Both ways' : v]), g.cardType, (v) => set('cardType', v, false), { label: 'Card type' }));

  // Diagrams: drawn from data the AI returns (lib/visuals.js).
  const canDraw = app.settings.provider !== 'offline' && app.settings.provider !== 'builtin';
  card.append(h('div', { class: 'gen-head' }, h('span', { class: 'label' }, 'Diagrams'),
    h('span', { class: 'est' }, canDraw ? 'Charts, flows, cycles, timelines' : app.settings.provider === 'builtin' ? 'Not with Chrome built-in AI' : 'Need an AI service')));
  const dg = segmented([['off', 'Off'], ['auto', 'When useful'], ['more', 'Often']], canDraw ? (g.visuals || 'auto') : 'off', (v) => set('visuals', v, false), { label: 'Diagrams' });
  if (!canDraw) dg.querySelectorAll('button').forEach((b) => { b.disabled = true; });
  card.append(dg);

  // Amount
  const range = app.range();
  const segs = sliceSegments(app.transcript.segs, range.from, range.to);
  const mins = segs.length && segs[0].start != null ? Math.max(0.5, ((segs[segs.length - 1].end ?? segs[segs.length - 1].start) - segs[0].start) / 60) : wordCount(segs) / 150;
  const est = g.amount === 'exact' ? g.count : g.mode === 'quick' ? Math.max(3, Math.round(mins * 0.3)) : DENSITY[g.density]?.perMin ? Math.max(1, Math.round(mins * DENSITY[g.density].perMin)) : null;
  card.append(h('div', { class: 'gen-head' }, h('span', { class: 'label' }, 'How many'), h('span', { class: 'est' }, est ? `About ${est} card${est === 1 ? '' : 's'} for ${fmtTime(mins * 60)}` : 'As many as the content needs')));
  const amountVal = g.amount === 'exact' ? 'exact' : g.density;
  card.append(segmented([['light', 'Light'], ['normal', 'Normal'], ['dense', 'Dense'], ['auto', 'Auto'], ['exact', 'Exact']], amountVal, (v) => {
    app.updateSettings((s) => { if (v === 'exact') s.gen.amount = 'exact'; else { s.gen.amount = 'density'; s.gen.density = v; } }, { rerender: true });
  }, { label: 'How many cards' }));
  if (g.amount === 'exact') {
    card.append(h('div', { class: 'row' }, h('input', { type: 'number', min: 1, max: 5000, value: g.count, class: 'num', 'aria-label': 'Number of cards',
      onchange: (e) => set('count', Math.max(1, Math.min(5000, parseInt(e.target.value, 10) || 20))) }), h('span', { class: 'muted small' }, 'cards in total, no limit')));
  }

  // Range
  const r = app.rangeSel || { kind: 'all' };
  const setRange = (v) => { app.rangeSel = v; app.render(); };
  const now = app.video?.currentTime;
  card.append(h('div', { class: 'label' }, 'Part of the video'));
  const opts = [['all', 'Whole'], ['upto', 'Up to now'], ['from', 'From now'], ['custom', 'Custom']];
  if (app.set?.cards?.length) opts.splice(1, 0, ['new', 'After my cards']);
  card.append(segmented(opts, r.kind, (k) => setRange({ ...r, kind: k }), { small: true, label: 'Part of the video' }));
  const rangeNote = h('div', { class: 'range-note' });
  const updRange = () => {
    const rr = app.range();
    rangeNote.textContent = (r.kind === 'upto' || r.kind === 'from') && app.video == null ? 'Play the video to use the current time.'
      : rr.from == null && rr.to == null ? 'The whole transcript.' : `${fmtTime(rr.from ?? 0)} – ${rr.to != null ? fmtTime(rr.to) : 'end'}`;
  };
  updRange();
  app.soft.add(updRange);
  if (r.kind === 'custom') {
    const from = h('input', { class: 'num', placeholder: '0:00', value: r.from != null ? fmtTime(r.from) : '', 'aria-label': 'From' });
    const to = h('input', { class: 'num', placeholder: 'end', value: r.to != null ? fmtTime(r.to) : '', 'aria-label': 'To' });
    const apply = () => { app.rangeSel = { kind: 'custom', from: parseTime(from.value), to: parseTime(to.value) }; updRange(); };
    from.onchange = apply; to.onchange = apply;
    card.append(h('div', { class: 'row' }, from, h('span', { class: 'muted' }, 'to'), to,
      now != null ? h('button', { class: 'link small', onclick: () => { to.value = fmtTime(now); apply(); } }, 'now') : null));
  }
  card.append(rangeNote);

  // More options
  const more = h('details', { class: 'more', open: app.moreOpen || null, ontoggle: (e) => { app.moreOpen = e.target.open; } },
    h('summary', {}, 'More options'),
    h('div', { class: 'stack tight' },
      field('Only about (optional)', h('input', { class: 'full', placeholder: 'e.g. "the Krebs cycle" or "chapter 2"', value: g.focus, oninput: (e) => set('focus', e.target.value, false) })),
      g.mode !== 'custom' ? field('Extra instructions (optional)', h('textarea', { class: 'full', rows: 2, placeholder: 'e.g. "Add a mnemonic when useful", "Questions in Spanish"', value: g.instructions, oninput: (e) => set('instructions', e.target.value, false) })) : null,
      h('div', { class: 'grid2' },
        field('Level', select([['auto', 'Any'], ['beginner', 'Beginner'], ['intermediate', 'Intermediate'], ['advanced', 'Advanced']], g.difficulty, (v) => set('difficulty', v, false))),
        field(g.mode === 'language' ? 'Explain in' : 'Card language', select(LANGUAGES.map((l) => [l, l === 'auto' ? (g.mode === 'language' ? 'English' : 'Same as video') : l]), g.language, (v) => set('language', v, false)))),
      toggle(g.includeExtra, (v) => set('includeExtra', v, false), 'Add a short explanation or example to cards'),
      field('Section size', select([['0', 'Automatic'], ['2', '2 min'], ['5', '5 min'], ['10', '10 min'], ['20', '20 min'], ['40', '40 min']], String(g.sectionMinutes || 0), (v) => set('sectionMinutes', +v, false)),
        'The transcript is sent in sections. Smaller sections give more detailed cards; any video length works.'),
    ));
  card.append(more);

  // Action
  if (app.gen) {
    const p = app.gen.progress;
    const bar = h('div', { class: 'progress' }, h('div', { style: { width: `${Math.round((p.done / Math.max(1, p.total)) * 100)}%` } }));
    const label = h('div', { class: 'small' });
    const upd = () => {
      if (!app.gen) return;
      const q = app.gen.progress;
      bar.firstChild.style.width = `${Math.max(4, Math.round((q.done / Math.max(1, q.total)) * 100))}%`;
      const other = app.gen.set !== app.set ? `"${app.gen.title.slice(0, 40)}": ` : '';
      label.textContent = other + (app.gen.status && q.done < q.total ? app.gen.status
        : q.total > 1 ? `Section ${Math.min(q.done + 1, q.total)} of ${q.total} · ${q.cards} card${q.cards === 1 ? '' : 's'}` : `Writing cards… ${q.cards ? q.cards + ' so far' : ''}`);
    };
    upd();
    app.soft.add(upd);
    card.append(h('div', { class: 'stack tight genbox' }, bar, h('div', { class: 'row between' }, label,
      h('button', { class: 'btn small', onclick: () => app.cancelGenerate() }, 'Cancel'))));
  } else {
    card.append(h('button', { class: 'btn primary big', onclick: () => app.generate() }, icon('cards'), 'Make cards'));
  }

  // Live
  if (app.source?.frameId != null) {
    const liveNote = h('span', { class: 'small muted' });
    const updLive = () => {
      if (!app.live.on) { liveNote.textContent = `Cards appear every ${app.settings.live.everyMinutes} min of video you watch.`; return; }
      const next = (app.live.lastEnd ?? 0) + app.settings.live.everyMinutes * 60;
      liveNote.textContent = app.video ? `Next batch at ${fmtTime(next)} (now ${fmtTime(app.video.currentTime)}).` : 'Play the video.';
    };
    updLive();
    app.soft.add(updLive);
    liveNote.classList.add('num');
    card.append(h('label', { class: 'live-row' + (app.live.on ? ' on' : '') },
      h('span', { class: 'live-text' }, h('b', {}, 'Make cards as I watch'), liveNote),
      h('span', { class: 'switch' }, h('input', { type: 'checkbox', checked: app.live.on, onchange: (e) => app.setLive(e.target.checked) }), h('span', { class: 'track' }))));
    card.append(h('label', { class: 'live-row sub' + (app.settings.live.quiz ? ' on' : '') },
      h('span', { class: 'live-text' }, h('b', {}, 'Pause and quiz me'), h('span', { class: 'small muted' }, 'After each batch, the video pauses for up to 3 questions on what you just watched.')),
      h('span', { class: 'switch' }, h('input', { type: 'checkbox', checked: !!app.settings.live.quiz, onchange: (e) => app.updateSettings((s) => { s.live.quiz = e.target.checked; }, { rerender: false }) }), h('span', { class: 'track' }))));
  }

  // Provider line
  card.append(h('div', { class: 'provider-line' },
    h('span', {}, 'Using ', h('b', {}, providerName(app.settings))),
    h('button', { class: 'link', onclick: () => app.go('settings') }, 'Change')));
  return card;
}

export function providerName(s) {
  if (s.provider === 'gemini') return `Gemini · ${s.providers.gemini.model || 'gemini-flash-latest'}`;
  if (s.provider === 'openai') return `${OPENAI_PRESETS[s.providers.openai.preset]?.label?.replace(/ \(.*\)/, '') || 'API'} · ${s.providers.openai.model || 'no model'}`;
  if (s.provider === 'anthropic') return `Claude · ${s.providers.anthropic.model}`;
  return PROVIDERS[s.provider]?.label || s.provider;
}

// ---------------- paste / upload ----------------
export function pasteDialog(app) {
  const ta = h('textarea', { rows: 12, class: 'full', placeholder: 'Paste a transcript. Timestamps like [1:23] or 1:23 are used when present. You can also drop an .srt, .vtt or .txt file here.' });
  const file = h('input', { type: 'file', accept: '.srt,.vtt,.txt,.ttml,.dfxp,.xml,.json,text/*', onchange: async () => {
    const f = file.files[0];
    if (f) ta.value = await f.text();
  } });
  ta.addEventListener('dragover', (e) => e.preventDefault());
  ta.addEventListener('drop', async (e) => {
    e.preventDefault();
    const f = e.dataTransfer.files[0];
    if (f) ta.value = await f.text();
  });
  const close = () => d.remove();
  const d = h('div', { class: 'modal-backdrop', onclick: (e) => { if (e.target === d) close(); } },
    h('div', { class: 'modal wide', role: 'dialog', 'aria-modal': 'true' },
      h('h2', {}, 'Paste or upload a transcript'),
      ta,
      h('div', { class: 'row between' }, file,
        h('div', { class: 'row' },
          h('button', { class: 'btn', onclick: close }, 'Cancel'),
          h('button', { class: 'btn primary', onclick: () => {
            try {
              if (app.setTranscriptFromText(ta.value, file.files[0]?.name || 'Pasted transcript')) close();
            } catch (e) { toast(errorText(e), { kind: 'error' }); }
          } }, 'Use transcript')))));
  document.body.append(d);
  ta.focus();
}
