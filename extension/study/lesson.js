// "Teach me": the lesson player on the study page. The script comes from ../lib/lesson.js (an AI
// writes it, or the card alone without AI); this file animates it scene by scene and reads the
// narration with the browser's voice, with captions. At the end: replay, "one like it" (a fresh
// problem with worked steps) and a tutor to ask questions. Lessons are kept per card in
// chrome.storage.local ("lessons") until the card's text changes. They never touch the schedule.
//
// openLesson({ card, deck, pool, queue }) opens it over the page; queue plays several cards'
// lessons one after another (the Lessons practice mode).
import { h, icon } from './dom.js';
import { cardHtml } from './render.js';
import { escapeHtml } from '../lib/util.js';
import { renderVisual } from '../lib/visuals.js';
import {
  LESSON_SYSTEM, LESSON_SCHEMA, lessonUser, repairUser, normalizeLesson, mathProblems, offlineLesson, beats, beatSeconds,
  lessonKey, rankVoices, PROBLEM_SYSTEM, PROBLEM_SCHEMA, problemUser, normalizeProblem, TUTOR_SYSTEM, TUTOR_SCHEMA, tutorUser, tutorText, plainOf,
} from '../lib/lesson.js';
import { KOKORO_VOICES, hasKokoro, loadKokoro, prepare, prepareAll, speakKokoro, englishish } from './kokoro-voice.js';

const CACHE = 'lessons';
const CACHE_MAX = 300;
const PREFS = 'lessonPrefs';
const KIND_LABEL = { hook: 'Why it matters', explain: 'The idea', steps: 'Step by step', example: 'Worked example', visual: 'Picture it', mistake: 'Watch out', check: 'Your turn', recap: 'Remember' };
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

// ======================================================================= lessons: cache and making

async function readCache() { try { return (await chrome.storage.local.get(CACHE))[CACHE] || {}; } catch { return {}; } }
async function cachedLesson(card) {
  const hit = (await readCache())[lessonKey(card)];
  return hit?.lesson || null;
}
async function saveLesson(card, lesson) {
  try {
    const all = await readCache();
    all[lessonKey(card)] = { at: Date.now(), lesson };
    const keys = Object.keys(all);
    if (keys.length > CACHE_MAX) keys.sort((a, b) => all[a].at - all[b].at).slice(0, keys.length - CACHE_MAX).forEach((k) => delete all[k]);
    await chrome.storage.local.set({ [CACHE]: all });
  } catch { /* a lesson we can't keep still plays */ }
}
const NATURAL_DEFAULT = 'kokoro:af_heart';
async function loadPrefs() {
  const base = { voice: true, captions: true, rate: 1, voiceName: NATURAL_DEFAULT, voiceV: 2 };
  try {
    const p = { ...base, ...((await chrome.storage.local.get(PREFS))[PREFS] || {}) };
    // Before version 2 the default was the computer's own voice; move everyone to the natural one once.
    if ((p.voiceV || 1) < 2) { if (!p.voiceName) p.voiceName = NATURAL_DEFAULT; p.voiceV = 2; }
    if (p.voiceName?.startsWith('kokoro:') && !(await hasKokoro())) p.voiceName = '';
    return p;
  } catch { return base; }
}
const savePrefs = (p) => chrome.storage.local.set({ [PREFS]: p }).catch(() => {});

async function aiProvider(onStatus) {
  const [{ loadSettings }, { makeProvider }] = await Promise.all([import('../lib/settings.js'), import('../lib/providers.js')]);
  const settings = await loadSettings().catch(() => null);
  if (!settings || !settings.provider || settings.provider === 'offline') return null;
  return { provider: makeProvider(settings, { onStatus }), name: settings.provider };
}

/**
 * The lesson for a card: the kept one, else the AI's (math checked, fixed once if wrong), else the
 * offline lesson. → lesson (offline lessons aren't kept, so turning AI on later gives a real one)
 */
const inflight = new Map(); // lessonKey → the lesson being made, so a lesson made ahead isn't made twice
let asked = 0; // lessons someone is waiting for: making ahead waits for these
export async function makeLesson(card, opts = {}) {
  if (opts.fresh) return makeLessonNow(card, opts);
  const key = lessonKey(card);
  if (!opts.ahead) asked++;
  try {
    if (!inflight.has(key)) inflight.set(key, makeLessonNow(card, opts).finally(() => inflight.delete(key)));
    return await inflight.get(key);
  } finally { if (!opts.ahead) asked--; }
}

// ======================================================================= making lessons ahead

/** How many lessons to make ahead per deck visit: on-device and free AIs only, so it costs nothing. */
const AHEAD_MAX = { builtin: 10, gemini: 4 };
let aheadRun = 0;
/**
 * Makes the lessons for these cards ({ card, deck, pool }, most needed first) one at a time in the
 * background, so "Teach me" opens at once. A newer call replaces this one; a lesson someone is
 * waiting for goes first.
 */
export async function lessonsAhead(items) {
  const run = ++aheadRun;
  const [{ loadSettings }, { OPENAI_PRESETS }] = await Promise.all([import('../lib/settings.js'), import('../lib/providers.js')]);
  const s = await loadSettings().catch(() => null);
  if (!s || s.lessonsAhead === false) return 0;
  const local = s.provider === 'openai' && (OPENAI_PRESETS[s.providers?.openai?.preset]?.local || /localhost|127\.0\.0\.1/.test(s.providers?.openai?.baseUrl || ''));
  const max = local ? 6 : AHEAD_MAX[s.provider] || 0;
  if (!max) return 0;
  const have = await readCache();
  const todo = items.filter((x) => x?.card && !have[lessonKey(x.card)]).slice(0, max);
  let made = 0;
  for (const x of todo) {
    while (asked > 0 && run === aheadRun) await wait(800);
    if (run !== aheadRun) break;
    const l = await makeLesson(x.card, { deck: x.deck, pool: x.pool, ahead: true }).catch(() => null);
    if (!l || l.note) break; // the AI isn't working right now: stop, don't keep asking
    made++;
    await wait(300);
  }
  return made;
}
/** Stops making lessons ahead (after the one in progress). */
export function stopLessonsAhead() { aheadRun++; }

async function makeLessonNow(card, { deck = '', pool = [], fresh = false, signal, onStatus } = {}) {
  if (!fresh) { const hit = await cachedLesson(card); if (hit) return hit; }
  const ai = await aiProvider(onStatus);
  if (!ai?.provider) return { ...offlineLesson(card, { pool, deck }), note: 'Made from the card alone. Choose an AI in Settings (Gemini is free) for full lessons.' };
  try {
    onStatus?.('Writing the lesson…');
    const ask = (user) => ai.provider.generate({ system: LESSON_SYSTEM, user, schema: LESSON_SCHEMA, signal });
    let lesson = normalizeLesson(await ask(lessonUser(card, { deck, context: card.context })), { card });
    if (!lesson) throw new Error('The AI\'s lesson could not be read.');
    const problems = mathProblems(lesson);
    if (problems.length) {
      onStatus?.('Checking the math…');
      const fixed = normalizeLesson(await ask(repairUser(lesson, problems)).catch(() => null), { card });
      if (fixed && mathProblems(fixed).length < problems.length) lesson = fixed;
    }
    const left = mathProblems(lesson);
    if (left.length) lesson.warnings = left.map((p) => p.text);
    lesson.by = ai.name;
    await saveLesson(card, lesson);
    return lesson;
  } catch (e) {
    if (e?.name === 'AbortError') throw e;
    return { ...offlineLesson(card, { pool, deck }), note: `The AI couldn't write this lesson (${String(e?.message || e).slice(0, 140)}), so here's one from the card.` };
  }
}

// ======================================================================= the voice

const synth = typeof speechSynthesis !== 'undefined' ? speechSynthesis : null;
let voicesReady = null;
function voices() {
  if (!synth) return Promise.resolve([]);
  voicesReady ||= new Promise((ok) => {
    const got = synth.getVoices();
    if (got.length) return ok(got);
    const t = setTimeout(() => ok(synth.getVoices()), 1500);
    synth.addEventListener('voiceschanged', () => { clearTimeout(t); ok(synth.getVoices()); }, { once: true });
  });
  return voicesReady;
}

/** Speaks `text`; resolves when it ends or is stopped. onWord(charIndex) as words are read. */
function speak(text, { voice, rate, lang, onWord, signal }) {
  return new Promise((done) => {
    if (!synth || !text) { done(); return; }
    const u = new SpeechSynthesisUtterance(text);
    if (voice) u.voice = voice;
    u.lang = voice?.lang || lang || 'en-US';
    u.rate = rate;
    let finished = false;
    const end = () => { if (!finished) { finished = true; clearTimeout(guard); done(); } };
    u.onend = end;
    u.onerror = end;
    u.onboundary = (e) => { if (e.name === 'word' || e.name === undefined) onWord?.(e.charIndex); };
    signal?.addEventListener('abort', () => { synth.cancel(); end(); }, { once: true });
    // Some voices never fire onend: give up a little after the expected length.
    const guard = setTimeout(end, (beatSeconds({ say: text }, rate) * 1.8 + 4) * 1000);
    synth.speak(u);
  });
}
const wait = (ms, signal) => new Promise((ok) => { const t = setTimeout(ok, ms); signal?.addEventListener('abort', () => { clearTimeout(t); ok(); }, { once: true }); });

// ======================================================================= drawing a scene

/** Plain text with \( LaTeX \) → HTML with MathML (escaped first, so nothing else is markup). */
const mathText = (s) => cardHtml(escapeHtml(s || ''));
/** CSS custom properties (h()'s style object can't set them). */
const vars = (el, o) => { for (const [k, v] of Object.entries(o)) el.style.setProperty(k, String(v)); return el; };

function sceneNode(sc, { step = -1, onPick, picked } = {}) {
  const label = KIND_LABEL[sc.kind] || '';
  const kids = [label.toLowerCase() === sc.title.toLowerCase() ? null : h('div', { class: 'l-kind' }, label)];
  if (sc.title) kids.push(h('h2', { class: 'l-title' }, ...sc.title.split(/\s+/).flatMap((w, i) => [i ? ' ' : null, vars(h('span', { class: 'l-w' }, w), { '--i': i })]).filter(Boolean)));
  if (sc.show && sc.kind !== 'check') {
    // A line that is just a formula (maybe after a label) gets its own panel, in a math font.
    const f = /^([^\\]*?:\s+)?(\\\(.*\\\))$/.exec(sc.show.trim());
    const formula = f && !/\\\)[^]*\\\(/.test(f[2]);
    const show = h('div', { class: `l-show${sc.kind === 'recap' ? ' big' : ''}${formula ? ' formula' : ''}` });
    show.innerHTML = formula ? `${f[1] ? `<span class="l-lead">${escapeHtml(f[1].replace(/:\s*$/, ''))}</span>` : ''}${mathText(f[2])}` : mathText(sc.show);
    kids.push(show);
  }
  if (sc.steps?.length) {
    const upto = Math.min(step, sc.steps.length - 1);
    const list = h('ol', { class: 'l-steps' });
    sc.steps.forEach((st, k) => {
      if (k > upto) return;
      const li = h('li', { class: 'l-step' + (k === upto ? ' now' : ' past') });
      li.innerHTML = mathText(st.show);
      list.append(li);
    });
    kids.push(list);
  }
  if (sc.visual) {
    const v = h('div', { class: 'l-visual' });
    v.innerHTML = renderVisual(sc.visual);
    kids.push(v);
  }
  if (sc.kind === 'check') {
    const q = h('div', { class: 'l-question' });
    q.innerHTML = mathText(sc.question);
    const opts = h('div', { class: 'l-choices', role: 'group', 'aria-label': 'Answers' }, sc.choices.map((c, i) => {
      const b = vars(h('button', { class: 'l-choice', type: 'button', onclick: () => onPick?.(c) }, h('kbd', {}, String(i + 1)), h('span', {})), { '--i': i });
      b.lastChild.innerHTML = mathText(c);
      if (picked != null) {
        b.disabled = true;
        if (c === sc.answer) b.classList.add('right');
        else if (c === picked) b.classList.add('wrong');
      }
      return b;
    }));
    kids.push(q, opts);
    if (picked != null) kids.push(h('p', { class: `l-verdict ${picked === sc.answer ? 'ok' : 'bad'}` }, picked === sc.answer ? 'Right!' : picked === '' ? `It's ${sc.answer}.` : `Not quite: it's ${sc.answer}.`));
  }
  return h('div', { class: `l-scene k-${sc.kind}` }, ...kids);
}

/** Lines and bars draw themselves in; everything else fades in one after another. */
function animateVisual(root) {
  if (reduced()) return;
  const svg = root.querySelector('.l-visual svg');
  if (!svg) return;
  let i = 0;
  for (const el of svg.querySelectorAll('path, line, polyline, polygon, circle, rect, ellipse, text')) {
    const delay = Math.min(i++ * 45, 1800);
    if ((el.tagName === 'path' || el.tagName === 'polyline' || el.tagName === 'line') && typeof el.getTotalLength === 'function') {
      let len = 0;
      try { len = el.getTotalLength(); } catch { len = 0; }
      if (len > 4) {
        el.style.strokeDasharray = `${len}`;
        el.style.strokeDashoffset = `${len}`;
        el.animate([{ strokeDashoffset: len }, { strokeDashoffset: 0 }], { duration: 900, delay, easing: 'cubic-bezier(.3,.7,.2,1)', fill: 'forwards' });
        continue;
      }
    }
    el.animate([{ opacity: 0, transform: el.tagName === 'rect' ? 'scaleY(0)' : 'scale(.85)' }, { opacity: 1, transform: 'none' }],
      { duration: 450, delay, easing: 'cubic-bezier(.2,.8,.2,1)', fill: 'backwards' });
    if (el.tagName === 'rect') { el.style.transformBox = 'fill-box'; el.style.transformOrigin = '50% 100%'; }
    else { el.style.transformBox = 'fill-box'; el.style.transformOrigin = 'center'; }
  }
}

// ======================================================================= the player

let open = null; // one lesson at a time

export function lessonOpen() { return !!open; }

export async function openLesson({ card, deck = '', pool = [], queue = null, onClose } = {}) {
  if (open) open.close();
  const prefs = await loadPrefs();
  const list = queue?.length ? queue : [{ card, deck, pool }];
  let qi = Math.max(0, list.findIndex((x) => x.card === card));
  const ctrl = { abort: new AbortController() };
  const opener = document.activeElement;
  let lesson = null, bs = [], at = 0, playing = false, run = 0, picked = new Map(), recording = null;
  const chat = [];

  // ---------- chrome
  const stage = h('div', { class: 'l-stage', 'aria-live': 'polite' });
  const caption = h('div', { class: 'l-caption', 'aria-hidden': 'true' });
  const status = h('div', { class: 'l-status' });
  const bar = h('div', { class: 'l-bar', role: 'slider', 'aria-label': 'Lesson progress', tabindex: '0' });
  const playBtn = h('button', { class: 'l-btn play', type: 'button', onclick: () => (playing ? pause() : play()), 'aria-keyshortcuts': 'Space' });
  const prevBtn = h('button', { class: 'l-btn', type: 'button', title: 'Back (←)', 'aria-label': 'Back', onclick: () => go(at - 1) }, icon('back', 18));
  const nextBtn = h('button', { class: 'l-btn', type: 'button', title: 'Next (→)', 'aria-label': 'Next', onclick: () => go(at + 1) }, icon('chevron', 18));
  const voiceBtn = h('button', { class: 'l-btn', type: 'button', onclick: () => { prefs.voice = !prefs.voice; savePrefs(prefs); paintToggles(); if (!prefs.voice) synth?.cancel(); if (playing) go(at); } });
  const ccBtn = h('button', { class: 'l-btn cc', type: 'button', onclick: () => { prefs.captions = !prefs.captions; savePrefs(prefs); paintToggles(); } }, 'CC');
  const rate = h('select', { class: 'l-rate', 'aria-label': 'Speed', onchange: (e) => { prefs.rate = +e.target.value; savePrefs(prefs); if (playing) go(at); } },
    [0.75, 1, 1.25, 1.5, 1.75].map((r) => h('option', { value: r, selected: r === prefs.rate }, `${r}×`)));
  const voiceSel = h('select', { class: 'l-voice', 'aria-label': 'Voice', onchange: async (e) => { prefs.voiceName = e.target.value; savePrefs(prefs); const was = playing; if (kokoroName()) { pause(); await warmKokoro(); } if (was || playing) go(at); } });
  const moreBtn = h('button', { class: 'l-btn', type: 'button', title: 'More', 'aria-label': 'More', 'aria-haspopup': 'menu', onclick: (e) => moreMenu(e.currentTarget) }, '⋯');
  const titleEl = h('div', { class: 'l-head-title' });
  const counter = h('div', { class: 'l-count small' });
  const side = h('aside', { class: 'l-side', hidden: true });
  const panel = h('div', { class: 'lesson', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Lesson' },
    h('header', { class: 'l-head' }, h('div', {}, titleEl, counter),
      h('div', { class: 'row' },
        h('button', { class: 'btn ghost sm', type: 'button', onclick: () => toggleTutor(true) }, '💬 Ask'),
        h('button', { class: 'l-btn', type: 'button', 'aria-label': 'Close lesson (Esc)', title: 'Close (Esc)', onclick: () => close() }, icon('x', 18)))),
    h('div', { class: 'l-body' },
      h('div', { class: 'l-main' }, h('div', { class: 'l-frame' }, stage, caption), status, bar,
        h('div', { class: 'l-controls' }, h('div', { class: 'row' }, prevBtn, playBtn, nextBtn), h('div', { class: 'row' }, voiceBtn, ccBtn, rate, voiceSel, moreBtn))),
      side));
  const wrap = h('div', { class: 'lesson-wrap' }, panel);

  function paintToggles() {
    voiceBtn.replaceChildren(icon('speaker', 18));
    voiceBtn.classList.toggle('off', !prefs.voice);
    voiceBtn.setAttribute('aria-pressed', String(prefs.voice));
    voiceBtn.title = prefs.voice ? 'Voice on (V)' : 'Voice off (V)';
    voiceBtn.setAttribute('aria-label', 'Voice');
    ccBtn.classList.toggle('off', !prefs.captions);
    ccBtn.setAttribute('aria-pressed', String(prefs.captions));
    ccBtn.title = prefs.captions ? 'Captions on (C)' : 'Captions off (C)';
    caption.hidden = !prefs.captions;
    voiceSel.hidden = !prefs.voice;
  }
  function paintPlay() {
    playBtn.replaceChildren(playing ? h('span', { class: 'l-pause' }) : icon('play', 20));
    playBtn.setAttribute('aria-label', playing ? 'Pause' : 'Play');
    playBtn.title = playing ? 'Pause (Space)' : 'Play (Space)';
  }
  function paintBar() {
    bar.replaceChildren(...bs.map((b, i) => h('button', { class: 'l-tick' + (i < at ? ' done' : i === at ? ' now' : ''), type: 'button', tabindex: '-1', 'aria-label': `Part ${i + 1}`, onclick: () => go(i) })));
    bar.setAttribute('aria-valuemin', '1'); bar.setAttribute('aria-valuemax', String(bs.length)); bar.setAttribute('aria-valuenow', String(at + 1));
    prevBtn.disabled = at <= 0;
    nextBtn.disabled = at >= bs.length - 1;
  }
  async function fillVoices() {
    const natural = await hasKokoro();
    const all = rankVoices(await voices(), document.documentElement.lang || navigator.language);
    voiceSel.replaceChildren(...[h('option', { value: '' }, 'Computer voice (no download)'),
      natural && h('optgroup', { label: 'Natural voices (free, on this computer, one-time download)' }, KOKORO_VOICES.map(([id, name]) => h('option', { value: 'kokoro:' + id, selected: prefs.voiceName === 'kokoro:' + id }, name))),
      all.length ? h('optgroup', { label: 'This computer\'s voices' }, all.slice(0, 40).map((v) => h('option', { value: v.name, selected: v.name === prefs.voiceName }, `${v.name}${v.lang ? ` (${v.lang})` : ''}`))) : null].filter(Boolean));
  }
  const kokoroName = () => (prefs.voiceName?.startsWith('kokoro:') ? prefs.voiceName.slice(7) : null);
  function warmKokoro() {
    if (!kokoroName()) return Promise.resolve(null);
    return loadKokoro((t) => { status.textContent = t; }).then((x) => { if (/Downloading the natural voice/.test(status.textContent)) status.textContent = ''; return x; })
      .catch((e) => { status.textContent = `The natural voice couldn't start (${String(e?.message || e).slice(0, 120)}). Using the system voice.`; return null; });
  }
  /** Reads text aloud with the chosen voice: Kokoro for English when chosen, else the system voice. */
  async function say(text, { signal, onWord, onFrac } = {}) {
    const kv = kokoroName();
    if (kv && englishish(text) && (await warmKokoro())) {
      try { await speakKokoro(text, { voice: kv, rate: prefs.rate, signal, onProgress: onFrac }); return; } catch (e) { if (e?.name === 'AbortError') return; }
    }
    if (synth) await speak(text, { voice: await pickVoice(), rate: prefs.rate, onWord, signal });
  }
  function markFrac(f) {
    const words = caption.querySelectorAll('span');
    const n = Math.ceil(f * words.length);
    words.forEach((s, k) => s.classList.toggle('said', k < n));
  }
  async function pickVoice() {
    const all = await voices();
    return all.find((v) => v.name === prefs.voiceName) || rankVoices(all, navigator.language)[0] || null;
  }

  // ---------- drawing beats
  function draw(i, { animate = true } = {}) {
    const b = bs[i];
    if (!b) return;
    const sc = lesson.scenes[b.scene];
    const sameScene = stage.firstChild?.dataset?.scene === String(b.scene);
    const node = sceneNode(sc, { step: b.step, picked: sc.kind === 'check' && (b.step === 1 || picked.has(b.scene)) ? (picked.get(b.scene) ?? '') : null, onPick: (c) => answerCheck(b.scene, c) });
    node.dataset.scene = String(b.scene);
    if (sameScene) node.classList.add('same');
    stage.replaceChildren(node);
    if (animate && !sameScene) animateVisual(node);
    stage.className = `l-stage k-${sc.kind}`;
    caption.replaceChildren(...String(b.say || '').split(/(\s+)/).map((w) => (/^\s+$/.test(w) ? w : h('span', {}, w))));
    paintBar();
  }
  function markWord(charIndex) {
    let n = 0;
    for (const s of caption.querySelectorAll('span')) {
      const start = caption.textContent.indexOf(s.textContent, n);
      n = start + s.textContent.length;
      s.classList.toggle('said', start <= charIndex);
    }
  }

  async function playFrom(i) {
    const my = ++run;
    ctrl.beat?.abort();
    playing = true; paintPlay();
    for (at = i; at < bs.length; at++) {
      if (my !== run) return;
      draw(at);
      const b = bs[at];
      const beatCtrl = (ctrl.beat = new AbortController());
      const said = Date.now();
      if (prefs.voice && (synth || kokoroName())) {
        const next = bs[at + 1];
        if (kokoroName() && next && englishish(next.say)) prepare(next.say, { voice: kokoroName(), rate: prefs.rate }).catch(() => {});
        await say(b.say, { onWord: markWord, onFrac: markFrac, signal: beatCtrl.signal });
        // Voices without word events: light the whole caption once read.
        if (my === run) caption.querySelectorAll('span').forEach((s) => s.classList.add('said'));
        if (Date.now() - said < 400) await wait(beatSeconds(b, prefs.rate) * 1000, beatCtrl.signal); // a voice that failed silently
      } else {
        const words = [...caption.querySelectorAll('span')];
        const ms = beatSeconds(b, prefs.rate) * 1000;
        words.forEach((s, k) => setTimeout(() => { if (my === run) s.classList.add('said'); }, (k / words.length) * (ms - 500)));
        await wait(ms, beatCtrl.signal);
      }
      if (my !== run) return;
      if (b.wait && !picked.has(b.scene)) {
        if (recording) { await wait(2500, beatCtrl.signal); if (my !== run) return; answerCheck(b.scene, lesson.scenes[b.scene].answer, { auto: true }); return; }
        playing = false; paintPlay();
        stage.querySelector('.l-choice')?.focus();
        return; // answerCheck carries on
      }
      await wait(reduced() ? 150 : 450, beatCtrl.signal);
    }
    if (my !== run) return;
    at = bs.length - 1;
    playing = false; paintPlay();
    finished();
  }
  function play() { if (at >= bs.length - 1 && stage.querySelector('.l-end')) at = 0; playFrom(at); }
  function pause() { run++; ctrl.beat?.abort(); synth?.cancel(); playing = false; paintPlay(); }
  function go(i) {
    i = Math.max(0, Math.min(bs.length - 1, i));
    const was = playing;
    pause();
    at = i;
    if (was) playFrom(i); else draw(i);
  }
  function answerCheck(scene, choice, { auto = false } = {}) {
    if (picked.has(scene)) return;
    picked.set(scene, choice);
    const next = bs.findIndex((b) => b.scene === scene && b.step === 1);
    if (!auto && choice === lesson.scenes[scene].answer && !reduced()) sparkle();
    playFrom(next >= 0 ? next : at + 1);
  }
  function sparkle() {
    const s = h('div', { class: 'l-sparkle', 'aria-hidden': 'true' }, ...Array.from({ length: 14 }, (_, i) => vars(h('i'), { '--a': `${(i / 14) * 360}deg`, '--d': `${40 + (i % 3) * 22}px`, '--h': Math.round((i / 14) * 360) })));
    stage.append(s);
    setTimeout(() => s.remove(), 900);
  }

  // ---------- the end: replay, one like it, next card
  function finished() {
    const item = list[qi];
    const hasNext = qi < list.length - 1;
    const end = h('div', { class: 'l-end' },
      h('div', { class: 'l-kind' }, 'Done'),
      h('h2', { class: 'l-title' }, lesson.title),
      lesson.note ? h('p', { class: 'small muted' }, lesson.note) : null,
      lesson.warnings?.length ? h('p', { class: 'small l-warn' }, '⚠ Some worked math may be off: ', lesson.warnings[0]) : null,
      h('div', { class: 'l-end-actions' },
        h('button', { class: 'btn', type: 'button', onclick: () => { picked = new Map(); playFrom(0); } }, '↺ Replay'),
        lesson.offline ? null : h('button', { class: 'btn', type: 'button', onclick: () => oneLikeIt(item) }, '✎ Try one like it'),
        h('button', { class: 'btn', type: 'button', onclick: () => toggleTutor(true) }, '💬 Ask a question'),
        hasNext ? h('button', { class: 'btn primary', type: 'button', onclick: () => loadCard(qi + 1) }, 'Next card ', icon('chevron', 14)) : h('button', { class: 'btn primary', type: 'button', onclick: () => close() }, 'Done')));
    stage.replaceChildren(end);
    stage.className = 'l-stage k-end';
    caption.replaceChildren();
    (end.querySelector('.btn.primary') || end.querySelector('.btn'))?.focus();
    if (recording) recording.stop();
    else if (hasNext && list.auto !== false && list.length > 1) {
      // In a queue, the next lesson starts on its own after a moment unless they pick something.
      const t = setTimeout(() => { if (open?.panel === panel && stage.contains(end)) loadCard(qi + 1); }, 6000);
      end.addEventListener('click', () => clearTimeout(t), { once: true });
    }
  }

  async function oneLikeIt(item) {
    const box = h('div', { class: 'l-problem' }, h('div', { class: 'l-kind' }, 'One like it'), h('p', { class: 'muted' }, h('span', { class: 'spinner' }), ' Writing a problem…'));
    stage.replaceChildren(box);
    const seen = (open.problems ||= []);
    try {
      const ai = await aiProvider((s) => { status.textContent = s; });
      if (!ai?.provider) throw new Error('Needs an AI provider (Settings).');
      let p = null;
      for (let tries = 0; tries < 2 && (!p || p.problems.length); tries++) {
        p = normalizeProblem(await ai.provider.generate({ system: PROBLEM_SYSTEM, user: problemUser(lesson, item.card, seen), schema: PROBLEM_SCHEMA, signal: ctrl.abort.signal }));
      }
      status.textContent = '';
      if (!p) throw new Error('The AI\'s problem could not be read.');
      seen.push(p.question);
      const q = h('div', { class: 'l-question' }); q.innerHTML = mathText(p.question);
      const input = h('input', { class: 'l-input', type: 'text', placeholder: 'Your answer', 'aria-label': 'Your answer', autocomplete: 'off' });
      const steps = h('ol', { class: 'l-steps' });
      const verdict = h('p', { class: 'l-verdict' });
      const norm = (s) => plainOf(s).toLowerCase().replace(/\\\(|\\\)|\s|\$/g, '').replace(/^[a-z]=/, '');
      const reveal = async () => {
        const mine = input.value.trim();
        const ok = mine && norm(mine) === norm(p.answer);
        verdict.className = `l-verdict ${mine ? (ok ? 'ok' : 'bad') : ''}`;
        verdict.innerHTML = mine ? (ok ? 'Right! ' : 'Not quite. ') + 'The answer: ' + mathText(p.answer) : 'The answer: ' + mathText(p.answer);
        showBtn.disabled = input.disabled = true;
        for (const [k, st] of p.steps.entries()) {
          const li = h('li', { class: 'l-step now' }); li.innerHTML = mathText(st.show);
          steps.querySelectorAll('.now').forEach((x) => x.classList.replace('now', 'past'));
          steps.append(li);
          if (prefs.voice && st.say) await say(st.say, { signal: ctrl.abort.signal });
          else await wait(900, ctrl.abort.signal);
          if (!stage.contains(box)) return;
          if (k === p.steps.length - 1) li.classList.replace('now', 'past');
        }
      };
      const showBtn = h('button', { class: 'btn primary', type: 'button', onclick: reveal }, 'Check');
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); reveal(); } });
      box.replaceChildren(h('div', { class: 'l-kind' }, 'One like it'), q, h('div', { class: 'row' }, input, showBtn), verdict, steps,
        p.problems.length ? h('p', { class: 'small l-warn' }, '⚠ This solution may have a mistake: ', p.problems[0].text) : null,
        h('div', { class: 'l-end-actions' }, h('button', { class: 'btn', type: 'button', onclick: () => oneLikeIt(item) }, 'Another one'), h('button', { class: 'btn ghost', type: 'button', onclick: () => finished() }, 'Back')));
      input.focus();
    } catch (e) {
      if (e?.name === 'AbortError') return;
      status.textContent = '';
      box.replaceChildren(h('div', { class: 'l-kind' }, 'One like it'), h('p', {}, String(e?.message || e)), h('button', { class: 'btn', type: 'button', onclick: () => finished() }, 'Back'));
    }
  }

  // ---------- the tutor
  function toggleTutor(show) {
    side.hidden = !show;
    panel.classList.toggle('with-side', show);
    if (!show) { playBtn.focus(); return; }
    if (!side.firstChild) {
      const log = h('div', { class: 'l-chat', 'aria-live': 'polite' });
      const input = h('textarea', { rows: 2, placeholder: 'Ask anything about this…', 'aria-label': 'Your question' });
      const send = async () => {
        const q = input.value.trim();
        if (!q) return;
        input.value = '';
        pause();
        chat.push({ who: 'me', text: q });
        log.append(h('div', { class: 'msg me' }, q));
        const thinking = h('div', { class: 'msg ai' }, h('span', { class: 'spinner' }));
        log.append(thinking);
        log.scrollTop = log.scrollHeight;
        try {
          const ai = await aiProvider();
          if (!ai?.provider) throw new Error('The tutor needs an AI provider. Choose one in CueDeck\'s Settings (Gemini is free).');
          const text = tutorText(await ai.provider.generate({ system: TUTOR_SYSTEM, user: tutorUser(lesson, list[qi].card, chat, q), schema: TUTOR_SCHEMA, signal: ctrl.abort.signal }));
          chat.push({ who: 'ai', text });
          thinking.replaceChildren(text);
          if (prefs.voice) say(text, { signal: ctrl.abort.signal });
        } catch (e) {
          if (e?.name === 'AbortError') return;
          thinking.classList.add('err');
          thinking.replaceChildren(String(e?.message || e));
        }
        log.scrollTop = log.scrollHeight;
      };
      input.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } });
      side.append(h('div', { class: 'l-side-head' }, h('b', {}, 'Ask the tutor'), h('button', { class: 'l-btn', type: 'button', 'aria-label': 'Close the tutor', onclick: () => toggleTutor(false) }, icon('x', 16))),
        log, h('div', { class: 'l-ask' }, input, h('button', { class: 'btn primary sm', type: 'button', onclick: send }, 'Ask')));
    }
    side.querySelector('textarea')?.focus();
  }

  // ---------- more: regenerate, save as video
  function moreMenu(anchor) {
    document.querySelector('.l-menu')?.remove();
    const m = h('div', { class: 'l-menu', role: 'menu' },
      h('button', { role: 'menuitem', type: 'button', onclick: () => { m.remove(); loadCard(qi, { fresh: true }); } }, 'Write a new lesson'),
      h('button', { role: 'menuitem', type: 'button', onclick: () => { m.remove(); saveVideo(); } }, 'Save as video (.webm)'));
    const r = anchor.getBoundingClientRect();
    Object.assign(m.style, { right: `${innerWidth - r.right}px`, bottom: `${innerHeight - r.top + 6}px` });
    panel.append(m);
    m.querySelector('button').focus();
    setTimeout(() => document.addEventListener('pointerdown', (e) => { if (!m.contains(e.target)) m.remove(); }, { once: true }), 0);
  }

  // Records the lesson from this tab (Chrome asks which tab to share; this one is offered first),
  // cropped to the lesson, captions on. The natural voice plays in the tab, so it is recorded; the
  // system voice can't be, so with it the video is silent with captions.
  async function saveVideo() {
    pause();
    let stream;
    try {
      // With the natural voice the speech plays in this tab, so the tab's sound can be recorded too.
      stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: 30 }, audio: !!(prefs.voice && kokoroName()), preferCurrentTab: true, selfBrowserSurface: 'include' });
    } catch { status.textContent = 'Recording was cancelled.'; return; }
    const [track] = stream.getVideoTracks();
    try { if (window.CropTarget && track.cropTo) await track.cropTo(await CropTarget.fromElement(panel.querySelector('.l-frame'))); } catch { /* whole tab then */ }
    const type = (stream.getAudioTracks().length ? ['video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus'] : []).concat(['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm']).find((t) => MediaRecorder.isTypeSupported(t));
    const rec = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: 4_000_000 });
    const chunks = [];
    rec.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    const wasCaptions = prefs.captions;
    prefs.captions = true; paintToggles();
    rec.onstop = () => {
      stream.getTracks().forEach((t) => t.stop());
      recording = null;
      prefs.captions = wasCaptions; paintToggles();
      panel.classList.remove('recording');
      const blob = new Blob(chunks, { type: 'video/webm' });
      const a = h('a', { href: URL.createObjectURL(blob), download: `${(lesson.title || 'lesson').replace(/[\\/:*?"<>|]+/g, '').slice(0, 60)}.webm` });
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 10000);
      status.textContent = 'Saved the video to your downloads.';
    };
    track.addEventListener('ended', () => { if (rec.state === 'recording') rec.stop(); }, { once: true });
    recording = { stop: () => { if (rec.state === 'recording') setTimeout(() => rec.state === 'recording' && rec.stop(), 800); } };
    panel.classList.add('recording');
    status.textContent = '● Recording… the lesson plays through, then the video downloads.';
    picked = new Map();
    await wait(600);
    rec.start(1000);
    playFrom(0);
  }

  // ---------- loading a card's lesson
  async function loadCard(i, { fresh = false } = {}) {
    pause();
    qi = i;
    const item = list[qi];
    picked = new Map();
    titleEl.innerHTML = mathText(plainOf(item.card.type === 'cloze' ? item.card.front.replace(/\{\{c\d+::(.*?)(::.*?)?\}\}/g, '___') : item.card.front).slice(0, 160));
    counter.textContent = list.length > 1 ? `Lesson ${qi + 1} of ${list.length}` : '';
    stage.className = 'l-stage';
    stage.replaceChildren(h('div', { class: 'l-loading' }, h('span', { class: 'spinner' }), h('p', {}, 'Getting the lesson ready…')));
    caption.replaceChildren();
    bar.replaceChildren();
    ctrl.abort.abort();
    ctrl.abort = new AbortController();
    try {
      lesson = await makeLesson(item.card, { deck: item.deck, pool: item.pool, fresh, signal: ctrl.abort.signal, onStatus: (s) => { const p = stage.querySelector('.l-loading p'); if (p) p.textContent = s; } });
    } catch (e) {
      if (e?.name === 'AbortError') return;
      lesson = offlineLesson(item.card, { pool: item.pool, deck: item.deck });
    }
    if (open?.panel !== panel || list[qi] !== item) return;
    bs = beats(lesson);
    at = 0;
    if (prefs.voice && kokoroName()) warmKokoro().then((ok) => ok && prepareAll(bs.map((b) => b.say), { voice: kokoroName(), rate: prefs.rate, signal: ctrl.abort.signal }));
    status.textContent = lesson.note && !lesson.offline ? lesson.note : '';
    if (lesson.offline && lesson.note) status.textContent = lesson.note;
    playFrom(0);
  }

  // ---------- keys, open, close
  const onKey = (e) => {
    if (!open || open.panel !== panel) return;
    if (e.target.closest?.('textarea, input, select')) {
      if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); if (side.contains(e.target)) toggleTutor(false); else e.target.blur(); }
      return;
    }
    e.stopImmediatePropagation();
    const k = e.key;
    if (k === 'Escape') { e.preventDefault(); if (!side.hidden) toggleTutor(false); else close(); }
    else if (k === ' ' && !e.target.closest?.('button')) { e.preventDefault(); playing ? pause() : play(); }
    else if (k === 'ArrowRight') { e.preventDefault(); go(at + 1); }
    else if (k === 'ArrowLeft') { e.preventDefault(); go(at - 1); }
    else if (k === 'v' || k === 'V') voiceBtn.click();
    else if (k === 'c' || k === 'C') ccBtn.click();
    else if (k === 'Tab') trap(e);
    else if (/^[1-5]$/.test(k)) { const b = stage.querySelectorAll('.l-choice')[+k - 1]; if (b && !b.disabled) { e.preventDefault(); b.click(); } }
  };
  function trap(e) {
    const f = [...panel.querySelectorAll('button, select, textarea, input, [tabindex="0"]')].filter((x) => !x.disabled && x.offsetParent);
    if (!f.length) return;
    const i = f.indexOf(document.activeElement);
    if (e.shiftKey && i <= 0) { e.preventDefault(); f.at(-1).focus(); } else if (!e.shiftKey && i === f.length - 1) { e.preventDefault(); f[0].focus(); }
  }
  bar.addEventListener('keydown', (e) => { if (e.key === 'Home') { e.preventDefault(); go(0); } if (e.key === 'End') { e.preventDefault(); go(bs.length - 1); } });

  function close() {
    run++;
    ctrl.abort.abort();
    ctrl.beat?.abort();
    synth?.cancel();
    if (recording) recording.stop();
    document.removeEventListener('keydown', onKey, true);
    wrap.remove();
    document.body.classList.remove('in-lesson');
    open = null;
    if (opener?.isConnected) opener.focus?.({ preventScroll: true });
    onClose?.();
  }

  open = { panel, close };
  document.addEventListener('keydown', onKey, true);
  document.body.append(wrap);
  document.body.classList.add('in-lesson');
  paintToggles(); paintPlay(); fillVoices(); if (prefs.voice) warmKokoro();
  playBtn.focus();
  loadCard(qi);
  return open;
}
