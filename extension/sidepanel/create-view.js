import { h, icon, ICONS, segmented, select, field, toggle, toast, download, errorText, commandKeys, fillShortcuts } from './ui.js';
import { MODES, CARD_TYPES } from '../lib/prompts.js';
import { PROVIDERS, OPENAI_PRESETS, BuiltinProvider } from '../lib/providers.js';
import { DENSITY, runMode } from '../lib/generate.js';
import { paragraphs, wordCount, toPlainText, toSrt, sliceSegments, transcriptDuration } from '../lib/transcript.js';
import { fmtTime, parseTime, estimateTokens } from '../lib/util.js';
import { safeFileName } from '../lib/exporters.js';
import { status as ankiStatus, ANKICONNECT_CODE } from '../lib/anki-connect.js';
import { isQuizletUrl, isKahootUrl } from '../lib/importers.js';
import { openImport } from './import-view.js';

export const LANGUAGES = ['auto', 'English', 'Spanish', 'French', 'German', 'Italian', 'Portuguese', 'Dutch', 'Polish', 'Russian', 'Ukrainian',
  'Turkish', 'Arabic', 'Hebrew', 'Hindi', 'Bengali', 'Japanese', 'Korean', 'Chinese (Simplified)', 'Chinese (Traditional)', 'Vietnamese',
  'Thai', 'Indonesian', 'Swedish', 'Norwegian', 'Danish', 'Finnish', 'Greek', 'Czech', 'Romanian', 'Hungarian'];

export function renderCreate(app) {
  const wrap = h('div', { class: 'stack' });
  if (!app.settings.ui.onboarded) wrap.append(onboarding(app));
  if (app.pdf) {
    wrap.append(pdfStatusCard(app));
    return wrap;
  }
  wrap.append(sourceCard(app));
  if (app.tStatus === 'ready') wrap.append(generateCard(app));
  return wrap;
}

// ---------------- PDF ----------------
// A page outline with a folded corner, for PDF sources (stroke style of ui.js icons).
ICONS.doc ??= '<path d="M7 3.5h6.5L18.5 8.5V19A1.5 1.5 0 0 1 17 20.5H7A1.5 1.5 0 0 1 5.5 19V5A1.5 1.5 0 0 1 7 3.5z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="M13.5 3.5v5h5M8.5 13h7M8.5 16.5h5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>';

const isPdfSource = (app) => app.source?.kind === 'pdf';
const plural = (n, w) => `${n.toLocaleString()} ${w}${n === 1 ? '' : 's'}`;

// Opens the file picker for a PDF (also: drop a PDF anywhere on the panel).
export function pickPdf(app) {
  const input = h('input', { type: 'file', accept: '.pdf,application/pdf', hidden: true, 'aria-hidden': 'true' });
  const done = () => input.remove();
  input.addEventListener('change', () => { const f = input.files[0]; done(); if (f) app.loadPdf(f); });
  input.addEventListener('cancel', done);
  document.body.append(input);
  input.click();
}

function pdfButton(app, primary = false) {
  return h('button', { class: 'btn' + (primary ? ' primary' : ''), onclick: () => pickPdf(app) }, icon('doc'), 'From a PDF');
}

// Reading a PDF, or why it could not be used.
function pdfStatusCard(app) {
  const job = app.pdf;
  const card = h('section', { class: 'card', 'aria-live': 'polite' });
  card.append(srcHead(job.name.replace(/\.pdf$/i, ''), 'PDF', 'pdf'));
  if (job.status === 'reading') {
    const bar = h('div', { class: 'progress' }, h('div'));
    const label = h('span', { class: 'small' });
    const upd = () => {
      const j = app.pdf;
      if (!j) return;
      bar.firstChild.style.width = `${Math.max(4, Math.round((j.done / Math.max(1, j.total)) * 100))}%`;
      const at = Math.min(j.done + 1, j.total);
      label.textContent = j.phase === 'ocr' ? `Reading scanned pages with ${j.who}: ${at} of ${j.total}…${j.note ? ` ${j.note}` : ''}`
        : j.phase === 'pictures' ? `Cutting out pictures: page ${at} of ${j.total}…`
        : j.total ? `Reading page ${at} of ${j.total}…` : 'Opening the PDF…';
    };
    upd();
    app.soft.add(upd);
    card.append(h('div', { class: 'stack tight tstatus' }, bar,
      h('div', { class: 'row between' }, label, h('button', { class: 'btn small', onclick: () => app.cancelPdf() }, 'Cancel'))));
    return card;
  }
  card.append(h('div', { class: 'tstatus' },
    h('div', { class: 'warn-line' }, h('span', { class: 'dot warn' }), h('span', {}, job.message || 'CueDeck could not read this PDF.')),
    job.status === 'scanned' ? h('p', { class: 'small muted' }, `${job.total ? plural(job.total, 'page') + ' without' : 'No'} selectable text. CueDeck can read scanned pages with an AI that sees pictures: Gemini (free key), Claude, an OpenAI model or Chrome's built-in AI. "No AI" can't.`) : null,
    job.status === 'scanned' ? h('button', { class: 'btn primary', onclick: () => app.go('settings') }, icon('settings'), 'Choose an AI') : null,
    h('div', { class: 'row wrap' },
      h('button', { class: 'btn', onclick: () => pickPdf(app) }, icon('doc'), 'Choose another PDF'),
      h('button', { class: 'btn', onclick: () => app.cancelPdf() }, 'Close'))));
  return card;
}

// The source card for an open PDF: title, page count, words, pages without text.
function pdfSource(app, card) {
  const s = app.source;
  const t = app.transcript;
  const pages = s.pages || t?.pages || 0;
  const head = srcHead(app.set?.source?.title || s.title || 'PDF', ['PDF', pages ? plural(pages, 'page') : null, s.fileName].filter(Boolean).join(' · '), 'pdf');
  head.append(h('button', { class: 'icon-btn', title: 'Close the PDF', 'aria-label': 'Close the PDF', onclick: () => app.closePdf() }, icon('x')));
  card.append(head);
  const row = h('div', { class: 'tstatus' });
  row.append(h('div', { class: 'tready' },
    h('span', { class: 'dot ok' }),
    h('span', { class: 'grow' }, h('b', {}, 'Text ready'), h('span', { class: 'tsub' }, ` · ${plural(wordCount(t.segs), 'word')}`))));
  const read = t.readPages || [];
  const pics = app.set?.figures?.length || 0;
  if (read.length || pics) {
    row.append(h('div', { class: 'small muted' }, [
      read.length ? `${plural(read.length, 'scanned page')} read with AI` : null,
      pics ? `${plural(pics, 'picture')} found; cards that need one show it` : null,
    ].filter(Boolean).join(' · ') + '.'));
  }
  const empty = t.emptyPages || [];
  if (empty.length) {
    const list = empty.length > 6 ? `${empty.slice(0, 6).join(', ')} and ${empty.length - 6} more` : empty.join(', ');
    row.append(h('div', { class: 'small muted' }, `${empty.length === 1 ? 'Page' : 'Pages'} ${list} ${empty.length === 1 ? 'has' : 'have'} no text (scanned images or blank) and ${empty.length === 1 ? 'is' : 'are'} left out.`));
  }
  card.append(row, transcriptViewer(app));
  return card;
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
  const gemini = geminiSetup(app, (key) => pick('gemini', (x) => { x.providers.gemini.apiKey = key; }).then(() => toast('Gemini key saved.', { kind: 'ok' })));
  const show = (which) => {
    if (which === 'gemini') {
      detail.replaceChildren(...gemini);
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

// The Gemini key step: a line with the free-key link and a key box with Save. Used by the first
// run steps and by the math note shown before "Make cards" runs. onSave(key) stores it.
function geminiSetup(app, onSave) {
  const keyInput = h('input', { type: 'password', class: 'grow', placeholder: 'Paste a Gemini API key', autocomplete: 'off', spellcheck: false, value: app.settings.providers.gemini.apiKey || '', 'aria-label': 'Gemini API key' });
  const saveKey = () => {
    const key = keyInput.value.trim();
    if (!key) { keyInput.focus(); return; }
    onSave(key);
  };
  keyInput.addEventListener('keydown', (e) => { if (e.key === 'Enter') saveKey(); });
  return [
    h('p', { class: 'small' }, 'Best cards, fast on long videos. The key is free, no card needed: ',
      h('a', { href: 'https://aistudio.google.com/apikey', target: '_blank', rel: 'noopener' }, 'get one at aistudio.google.com'), '.'),
    h('div', { class: 'row' }, keyInput, h('button', { class: 'btn primary', onclick: saveKey }, 'Save')),
  ];
}

// The mode a run will use for this video ("Automatic" resolved), from title, channel and transcript.
function effectiveMode(app) {
  const src = app.set?.source || app.source || {};
  return runMode(app.settings.gen, { meta: { title: src.title || app.source?.title, channel: src.channel || app.source?.channel, lang: app.transcript?.lang }, segs: app.transcript?.segs || [] });
}

// Chrome's on-device model and math. Weak models are the root of most bad math cards, so when a
// math source is about to go to built-in AI, "Make cards" first asks once: switch to a free Gemini
// key, or continue with built-in AI. The answer is remembered per set (or per source before the
// set exists), so it doesn't ask again for the same deck.
const NUDGE_KEY = 'geminiNudge';
let nudgeSeen = null; // { [key]: timestamp }, loaded from chrome.storage.local
function nudgeKey(app) {
  const src = app.set?.source || app.source || {};
  return app.set?.id || src.url || src.videoId || src.title || '';
}
async function loadNudgeSeen() {
  if (nudgeSeen) return nudgeSeen;
  try { nudgeSeen = (await chrome.storage.local.get(NUDGE_KEY))[NUDGE_KEY] || {}; } catch { nudgeSeen = {}; }
  return nudgeSeen;
}
async function rememberNudge(app) {
  const seen = await loadNudgeSeen();
  const now = Date.now();
  for (const k of [nudgeKey(app), app.source?.url].filter(Boolean)) seen[k] = now;
  // Keep the map small: forget answers older than a year.
  for (const [k, t] of Object.entries(seen)) if (now - t > 365 * 864e5) delete seen[k];
  try { await chrome.storage.local.set({ [NUDGE_KEY]: seen }); } catch { /* best effort */ }
}
async function needsNudge(app, using) {
  if (using !== 'math' || app.settings.provider !== 'builtin') return false;
  const seen = await loadNudgeSeen();
  return ![nudgeKey(app), app.source?.url].some((k) => k && seen[k]);
}

/** The pre-generation note. onContinue() starts generation with built-in AI. */
function mathNudge(app, onContinue) {
  const note = h('div', { class: 'note stack tight', role: 'region', 'aria-label': 'Better math cards' });
  const g = app.settings.providers.gemini;
  const useGemini = (mutate) => rememberNudge(app).then(() => app.updateSettings((x) => { x.provider = 'gemini'; mutate?.(x); }, { rerender: true }));
  const setup = h('div', { class: 'stack tight', hidden: true },
    ...geminiSetup(app, (key) => useGemini((x) => { x.providers.gemini.apiKey = key; }).then(() => toast('Gemini key saved. Cards are now written by Gemini.', { kind: 'ok' }))),
    h('button', { class: 'link small', style: { alignSelf: 'flex-start' }, onclick: () => app.go('settings') }, 'Open Settings instead'));
  const cont = h('button', { class: 'btn small', onclick: () => { rememberNudge(app); note.remove(); onContinue(); } }, 'Continue with built-in AI');
  note.append(
    h('div', { class: 'small' }, h('b', {}, 'This looks like math. '), 'Chrome\'s built-in model often gets math wrong and can\'t draw graphs. A free Gemini key from Google AI Studio writes much better math cards.'),
    h('div', { class: 'row wrap' },
      g.apiKey
        ? h('button', { class: 'btn small primary', onclick: () => useGemini().then(() => toast('Cards are now written by Gemini.', { kind: 'ok' })) }, 'Use Gemini')
        : h('button', { class: 'btn small primary', onclick: (e) => { setup.hidden = false; e.currentTarget.hidden = true; setup.querySelector('input')?.focus(); } }, 'Use Gemini'),
      cont),
    setup);
  return note;
}

// ---------------- source + transcript ----------------
function sourceCard(app) {
  const s = app.source;
  const card = h('section', { class: 'card' });
  if (!s) {
    card.append(h('div', { class: 'row' }, h('span', { class: 'spinner' }), h('span', { class: 'muted' }, 'Looking for a video…')));
    return card;
  }
  if (s.kind === 'pdf' && app.tStatus === 'ready' && app.transcript) return pdfSource(app, card);
  if (s.kind === 'page' || s.kind === 'text') {
    if (app.tStatus === 'ready') {
      card.append(srcHead(app.set?.source?.title || s.title || 'Transcript', '', 'text'));
      card.append(transcriptRow(app));
      card.append(transcriptViewer(app));
      return card;
    }
    const site = isQuizletUrl(app.page?.url) ? 'Quizlet' : isKahootUrl(app.page?.url) ? 'Kahoot' : null;
    if (site) {
      card.append(h('div', { class: 'empty-src' },
        h('h2', {}, `A ${site} ${site === 'Quizlet' ? 'set' : 'kahoot'}`),
        h('p', { class: 'muted' }, `Bring its ${site === 'Quizlet' ? 'terms' : 'questions'} into CueDeck as cards, to study, practice and send to Anki or your phone.`)),
        h('div', { class: 'row wrap' },
          h('button', { class: 'btn primary', onclick: () => openImport(app, { tab: site.toLowerCase(), newDeck: true }) }, icon('upload'), `Import this ${site === 'Quizlet' ? 'set' : 'kahoot'}`)));
      return card;
    }
    card.append(h('div', { class: 'empty-src' },
      h('h2', {}, 'No video here'),
      h('p', { class: 'muted' }, app.page?.restricted
        ? 'Chrome doesn\'t let extensions read this page. Open a video (YouTube, Coursera, Udemy, Vimeo, any site with a video) and CueDeck picks it up automatically.'
        : 'Open a page with a video and CueDeck picks it up automatically. Or make cards from a PDF or a transcript, or select any text and right-click "Make flashcards from selection".')),
      h('div', { class: 'row wrap' },
        h('button', { class: 'btn primary', onclick: () => pasteDialog(app) }, icon('text'), 'Paste or upload transcript'),
        pdfButton(app),
        app.page?.restricted ? null : h('button', { class: 'btn', onclick: () => app.detect({ force: true }) }, icon('refresh'), 'Look again')),
      h('p', { class: 'small muted drop-hint' }, 'Lecture notes, a textbook chapter or slides: drop the PDF on this panel.'));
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
    h('span', { class: 'src-kind' + (kind === 'yt' ? ' yt' : ''), 'aria-hidden': 'true' }, icon(kind === 'text' ? 'text' : kind === 'pdf' ? 'doc' : 'play', 16)),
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
      h('button', { class: 'btn', onclick: () => pasteDialog(app) }, icon('text'), 'Paste or upload'),
      pdfButton(app)),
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
  const pdf = isPdfSource(app);
  const det = h('details', { class: 'tview', open: app.tviewOpen || null, ontoggle: (e) => { app.tviewOpen = e.target.open; } });
  const list = h('div', { class: 'tlist' });
  const what = pdf ? 'text' : 'transcript';
  const search = h('input', { type: 'search', placeholder: `Search ${pdf ? 'the text' : 'transcript'}`, 'aria-label': `Search ${pdf ? 'the text' : 'transcript'}`, class: 'full' });
  const paras = paragraphs(t.segs);
  const nodes = paras.map((p) => h('div', { class: 'tpara' + (p.page != null ? ' paged' : '') + (p.heading ? ' thead' : ''), 'data-start': p.page != null ? '' : p.start ?? '', 'data-page': p.page ?? '' },
    p.page == null && p.start != null ? h('button', { class: 'chip time', onclick: () => app.seek(p.start), title: 'Jump to this moment' }, fmtTime(p.start)) : null,
    h('span', { class: 'ttext' }, p.text)));
  // A document gets a "Page N" line above each page's text instead of a chip per paragraph.
  const pageHeads = [];
  if (pdf) {
    let last = null;
    nodes.forEach((n, i) => {
      const pg = paras[i].page;
      if (pg === last) return;
      last = pg;
      const head = h('div', { class: 'tpage', 'data-page': pg }, `Page ${pg}`);
      pageHeads.push(head);
      nodes[i] = [head, n];
    });
  }
  list.append(...nodes.flat());
  const paraNodes = nodes.map((n) => (Array.isArray(n) ? n[1] : n));
  search.addEventListener('input', () => {
    const q = search.value.trim().toLowerCase();
    for (const n of paraNodes) n.hidden = q && !n.textContent.toLowerCase().includes(q);
    for (const hd of pageHeads) hd.hidden = !!q && !paraNodes.some((n) => !n.hidden && n.dataset.page === hd.dataset.page);
  });
  // Highlight the paragraph being played.
  let lastOn = null;
  app.soft.add(() => {
    if (!det.open || !app.video) return;
    const now = app.video.currentTime;
    let on = null;
    for (const n of paraNodes) { const s = +n.dataset.start; if (n.dataset.start !== '' && s <= now + 0.5) on = n; else if (s > now) break; }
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
    if (text && pdf) app.cardsFromText(text, { page: para?.dataset.page ? +para.dataset.page : null, source: app.set?.source?.title || app.source?.title });
    else if (text) app.cardsFromText(text, { t: para?.dataset.start !== '' ? +para?.dataset.start : null, source: app.source?.title });
    selBtn.hidden = true;
  } }, icon('cards', 14), 'Cards from selection');
  list.addEventListener('mouseup', () => setTimeout(() => {
    const text = String(getSelection()).trim();
    selBtn.hidden = text.length < 15;
  }, 10));
  const name = safeFileName(app.set?.source?.title || app.source?.title || what);
  det.append(
    h('summary', {}, pdf ? 'View text' : 'View transcript'),
    h('div', { class: 'row' }, search),
    h('div', { class: 'row between small' },
      pdf ? h('span', { class: 'muted' }, 'Select text to make cards from it') : h('label', { class: 'check' }, follow, h('span', {}, 'Follow video')),
      h('div', { class: 'row' },
        h('button', { class: 'link', onclick: () => { navigator.clipboard.writeText(toPlainText(t.segs)); toast(pdf ? 'Text copied.' : 'Transcript copied.'); } }, 'Copy'),
        h('button', { class: 'link', onclick: () => download(name + '.txt', toPlainText(t.segs), 'text/plain') }, '.txt'),
        pdf ? null : h('button', { class: 'link', onclick: () => download(name + '.srt', toSrt(t.segs), 'text/plain') }, '.srt'))),
    selBtn,
    list,
  );
  return det;
}

// ---------------- generation ----------------
function generateCard(app) {
  const g = app.settings.gen;
  const set = (k, v, rerender = true) => app.updateSettings((s) => { s.gen[k] = v; }, { rerender });
  const card = h('section', { class: 'card gen' });
  const opts = h('div', { class: 'gen-options' });
  const using = effectiveMode(app);

  // Focus: one menu instead of a grid of tiles; the chosen style's hint sits under it.
  // The mode hints speak of "the video"; for a PDF they speak of the document.
  const hintFor = (t) => (isPdfSource(app) ? String(t).replace(/\bthe video\b/g, 'the document').replace(/\bvideos?\b/g, 'document') : t);
  const modeHint = g.mode === 'auto' ? `Picked from the content: ${MODES[using]?.label || MODES.standard.label}.` : hintFor(MODES[g.mode]?.hint || '');
  opts.append(h('div', { class: 'opt-row' }, h('span', { class: 'label' }, 'Focus'),
    select(Object.entries(MODES).map(([k, m]) => [k, m.label]), g.mode, (v) => set('mode', v), { 'aria-label': 'What to focus on', class: 'opt-select' })));
  opts.append(h('div', { class: 'opt-hint' }, modeHint));
  if (g.mode === 'custom') {
    opts.append(h('textarea', { class: 'full', rows: 3, placeholder: 'e.g. "Make cards only about the formulas, with a worked example in Extra"', value: g.instructions,
      oninput: (e) => set('instructions', e.target.value, false) }));
  }

  const typeLabel = (v) => (v === 'Question & answer' ? 'Q & A' : v === 'Cloze (fill in)' ? 'Cloze' : v === 'Both directions' ? 'Both ways' : v);
  opts.append(h('div', { class: 'label' }, 'Card type'));
  opts.append(segmented(Object.entries(CARD_TYPES).map(([k, v]) => [k, typeLabel(v)]), g.cardType, (v) => set('cardType', v), { label: 'Card type' }));

  // Diagrams: drawn from data the AI returns (lib/visuals.js).
  const canDraw = app.settings.provider !== 'offline' && app.settings.provider !== 'builtin';
  opts.append(h('div', { class: 'gen-head' }, h('span', { class: 'label' }, 'Diagrams'),
    h('span', { class: 'est' }, canDraw ? 'Charts, flows, cycles, timelines' : app.settings.provider === 'builtin' ? 'Not with Chrome built-in AI' : 'Need an AI service')));
  const dg = segmented([['off', 'Off'], ['auto', 'When useful'], ['more', 'Often']], canDraw ? (g.visuals || 'auto') : 'off', (v) => set('visuals', v, false), { label: 'Diagrams' });
  if (!canDraw) dg.querySelectorAll('button').forEach((b) => { b.disabled = true; });
  opts.append(dg);

  // Amount
  const pdf = isPdfSource(app);
  const range = app.range();
  const segs = sliceSegments(app.transcript.segs, range.from, range.to);
  // A document has no running time: its words count at the pace of speech, as the generator counts them.
  const mins = pdf ? Math.max(0.25, estimateTokens(segs.map((x) => x.text).join(' ')) / 200)
    : segs.length && segs[0].start != null ? Math.max(0.5, ((segs[segs.length - 1].end ?? segs[segs.length - 1].start) - segs[0].start) / 60) : wordCount(segs) / 150;
  const est = g.amount === 'exact' ? g.count : g.mode === 'quick' ? Math.max(3, Math.round(mins * 0.3)) : DENSITY[g.density]?.perMin ? Math.max(1, Math.round(mins * DENSITY[g.density].perMin)) : null;
  const pagesIn = pdf ? new Set(segs.map((x) => x.page)).size : 0;
  const span = pdf ? plural(pagesIn, 'page') : fmtTime(mins * 60);
  opts.append(h('div', { class: 'gen-head' }, h('span', { class: 'label' }, 'How many'), h('span', { class: 'est' }, est ? `About ${est} card${est === 1 ? '' : 's'} for ${span}` : 'As many as the content needs')));
  const amountVal = g.amount === 'exact' ? 'exact' : g.density;
  opts.append(segmented([['light', 'Light'], ['normal', 'Normal'], ['dense', 'Dense'], ['auto', 'Auto'], ['exact', 'Exact']], amountVal, (v) => {
    app.updateSettings((s) => { if (v === 'exact') s.gen.amount = 'exact'; else { s.gen.amount = 'density'; s.gen.density = v; } }, { rerender: true });
  }, { label: 'How many cards' }));
  if (g.amount === 'exact') {
    opts.append(h('div', { class: 'row' }, h('input', { type: 'number', min: 1, max: 5000, value: g.count, class: 'num', 'aria-label': 'Number of cards',
      onchange: (e) => set('count', Math.max(1, Math.min(5000, parseInt(e.target.value, 10) || 20))) }), h('span', { class: 'muted small' }, 'cards in total, no limit')));
  }

  // Range
  if (pdf) opts.append(pageRange(app));
  else opts.append(...videoRange(app));

  // The one-line summary of the choices above, shown with them folded away.
  const r = app.range();
  const where = pdf ? (r.from == null && r.to == null ? 'all pages' : r.from === r.to ? `page ${r.from}` : `pages ${r.from ?? 1}–${r.to ?? 'end'}`)
    : r.from == null && r.to == null ? 'whole video' : `${fmtTime(r.from ?? 0)}–${r.to != null ? fmtTime(r.to) : 'end'}`;
  const summary = [g.mode === 'auto' ? MODES[using]?.label || 'Automatic' : MODES[g.mode]?.label, typeLabel(CARD_TYPES[g.cardType] || ''),
    est ? `about ${est} card${est === 1 ? '' : 's'}` : 'as many as needed', where].filter(Boolean).join(' · ');
  return finishGenerateCard(app, card, { using, pdf, opts, summary });
}

// "Pages": the whole document, after the last page with cards, or from one page to another.
function pageRange(app) {
  const wrap = h('div', { class: 'stack tight' });
  const r = app.rangeSel || { kind: 'all' };
  const total = app.source?.pages || app.transcript?.pages || Math.max(1, ...app.transcript.segs.map((x) => x.page || 1));
  const setRange = (v) => { app.rangeSel = v; app.render(); };
  wrap.append(h('div', { class: 'label' }, 'Pages'));
  const opts = [['all', 'All'], ['custom', 'Choose pages']];
  if (app.set?.cards?.some((c) => c.page != null)) opts.splice(1, 0, ['new', 'After my cards']);
  wrap.append(segmented(opts, opts.some(([k]) => k === r.kind) ? r.kind : 'all', (k) => setRange(k === 'custom' ? { kind: 'custom', from: r.from ?? 1, to: r.to ?? total } : { kind: k }), { small: true, label: 'Pages' }));
  const note = h('div', { class: 'range-note' });
  const upd = () => {
    const rr = app.range();
    if (rr.from == null && rr.to == null) note.textContent = `All ${plural(total, 'page')}.`;
    else if (rr.from != null && rr.from > total) note.textContent = 'Every page already has cards.';
    else {
      const a = rr.from ?? 1, b = rr.to ?? total;
      note.textContent = a === b ? `Page ${a} only.` : `Pages ${a}–${b} of ${total}.`;
    }
  };
  if (r.kind === 'custom') {
    const clamp = (v, d) => { const n = parseInt(v, 10); return Number.isFinite(n) ? Math.max(1, Math.min(total, n)) : d; };
    const from = h('input', { type: 'number', class: 'num', min: 1, max: total, value: r.from ?? 1, 'aria-label': 'From page' });
    const to = h('input', { type: 'number', class: 'num', min: 1, max: total, value: r.to ?? total, 'aria-label': 'To page' });
    const apply = () => {
      let a = clamp(from.value, 1), b = clamp(to.value, total);
      if (a > b) [a, b] = [b, a];
      from.value = a; to.value = b;
      app.rangeSel = { kind: 'custom', from: a, to: b };
      upd();
    };
    from.onchange = apply; to.onchange = apply;
    wrap.append(h('div', { class: 'row page-range' }, h('span', { class: 'muted small' }, 'Page'), from, h('span', { class: 'muted small' }, 'to'), to, h('span', { class: 'muted small' }, `of ${total}`)));
  }
  upd();
  wrap.append(note);
  return wrap;
}

function videoRange(app) {
  const out = [];
  const card = { append: (...els) => out.push(...els) };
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
  return out;
}

function finishGenerateCard(app, card, { using, pdf, opts, summary }) {
  const g = app.settings.gen;
  const set = (k, v, rerender = true) => app.updateSettings((s) => { s.gen[k] = v; }, { rerender });

  // More options
  const more = h('details', { class: 'more', open: app.moreOpen || null, ontoggle: (e) => { app.moreOpen = e.target.open; } },
    h('summary', {}, 'More options'),
    h('div', { class: 'stack tight' },
      field('Only about (optional)', h('input', { class: 'full', placeholder: 'e.g. "the Krebs cycle" or "chapter 2"', value: g.focus, oninput: (e) => set('focus', e.target.value, false) })),
      g.mode !== 'custom' ? field('Extra instructions (optional)', h('textarea', { class: 'full', rows: 2, placeholder: 'e.g. "Add a mnemonic when useful", "Questions in Spanish"', value: g.instructions, oninput: (e) => set('instructions', e.target.value, false) })) : null,
      h('div', { class: 'grid2' },
        field('Level', select([['auto', 'Any'], ['beginner', 'Beginner'], ['intermediate', 'Intermediate'], ['advanced', 'Advanced']], g.difficulty, (v) => set('difficulty', v, false))),
        field(using === 'language' ? 'Explain in' : 'Card language', select(LANGUAGES.map((l) => [l, l === 'auto' ? (using === 'language' ? 'English' : pdf ? 'Same as document' : 'Same as video') : l]), g.language, (v) => set('language', v, false)))),
      toggle(g.includeExtra, (v) => set('includeExtra', v, false), 'Add a short explanation or example to cards'),
      pdf ? null : field('Section size', select([['0', 'Automatic'], ['2', '2 min'], ['5', '5 min'], ['10', '10 min'], ['20', '20 min'], ['40', '40 min']], String(g.sectionMinutes || 0), (v) => set('sectionMinutes', +v, false)),
        'The transcript is sent in sections. Smaller sections give more detailed cards; any video length works.'),
    ));
  opts.append(more);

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
    const make = h('button', { class: 'btn primary big', onclick: async () => {
      if (!(await needsNudge(app, using))) { app.generate(); return; }
      make.hidden = true;
      const note = mathNudge(app, () => { make.hidden = false; app.generate(); });
      make.before(note);
      note.querySelector('button')?.focus();
    } }, icon('cards'), 'Make cards');
    card.append(make);
  }

  // Choices: one line, the full set behind "Options".
  const open = !!app.optionsOpen;
  card.append(h('div', { class: 'gen-summary' },
    h('span', { class: 'gen-summary-text' }, summary),
    h('button', { class: 'link gen-toggle', 'aria-expanded': String(open), onclick: () => { app.optionsOpen = !open; app.render(); } },
      open ? 'Done' : 'Options', h('span', { class: 'chev' + (open ? ' up' : '') }, icon('chevron', 12)))));
  if (open) card.append(opts);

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
    if (app.live.on) card.append(h('label', { class: 'live-row sub' + (app.settings.live.quiz ? ' on' : '') },
      h('span', { class: 'live-text' }, h('b', {}, 'Pause and quiz me'), h('span', { class: 'small muted' }, 'After each batch, the video pauses for up to 3 questions on what you just watched.')),
      h('span', { class: 'switch' }, h('input', { type: 'checkbox', checked: !!app.settings.live.quiz, onchange: (e) => app.updateSettings((s) => { s.live.quiz = e.target.checked; }, { rerender: false }) }), h('span', { class: 'track' }))));
  }

  // Provider line
  // Chrome's built-in AI loads in the background (app.js warmAI): say when it's ready.
  const warmNote = h('span', { class: 'warm-note', 'aria-live': 'polite' });
  const paintWarm = () => {
    const w = app.settings.provider === 'builtin' && !app.gen ? app.aiWarm : '';
    warmNote.className = 'warm-note' + (w ? ' ' + w : '');
    warmNote.textContent = w === 'ready' ? 'Ready' : w === 'warming' ? 'Getting ready…' : '';
  };
  paintWarm();
  app.soft.add(paintWarm);
  card.append(h('div', { class: 'provider-line' },
    h('span', {}, 'Using ', h('b', {}, providerName(app.settings)), warmNote),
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
  // A PDF picked or dropped here opens as a PDF, not as transcript text.
  const isPdf = (f) => f && (f.type === 'application/pdf' || /\.pdf$/i.test(f.name || ''));
  const usePdf = (f) => { close(); app.loadPdf(f); };
  const file = h('input', { type: 'file', accept: '.srt,.vtt,.txt,.ttml,.dfxp,.xml,.json,text/*', onchange: async () => {
    const f = file.files[0];
    if (isPdf(f)) usePdf(f);
    else if (f) ta.value = await f.text();
  } });
  ta.addEventListener('dragover', (e) => e.preventDefault());
  ta.addEventListener('drop', async (e) => {
    e.preventDefault();
    const f = e.dataTransfer.files[0];
    if (isPdf(f)) usePdf(f);
    else if (f) ta.value = await f.text();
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
