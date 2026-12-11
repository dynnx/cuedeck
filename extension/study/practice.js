// CueDeck practice page: Flashcards, Learn, Write, Test, Match and Sprint on a deck (or all decks).
// The rules are in ../lib/practice.js (docs/PRACTICE.md); this file draws them. Practice answers
// never change the FSRS schedule.
//
// Route: #practice=<setId|all>&mode=<flashcards|learn|write|test|match|sprint>
import {
  practiceItems, oriented, choices, trueFalse, grade, writable, wrongAnswers,
  createLearn, startRound, nextInRound, answerLearn, questionType, learnProgress, roundSummary, MASTERED,
  buildTest, gradeTest, TEST_TYPES, matchBoard, isPair, MATCH_PENALTY, SPRINT_MS, SPRINT_MISS_MS, multiplier, sprintPoints,
  createFlash, sortFlash, nextFlashPass, normalizePractice, keepBest, shuffle,
} from '../lib/practice.js';
import { studyCards } from '../lib/studyqueue.js';
import { h, icon, plural } from './dom.js';
import { renderFace, promptHtml, answerHtml } from './render.js';
import { openLesson } from './lesson.js';

export const MODES = [
  { id: 'flashcards', name: 'Flashcards', blurb: 'Flip through, sort into know and still learning', icon: 'cards' },
  { id: 'learn', name: 'Learn', blurb: 'Choice first, then write it, until you know them all', icon: 'learn' },
  { id: 'write', name: 'Write', blurb: 'Type every answer; missed ones come back', icon: 'pencil' },
  { id: 'test', name: 'Test', blurb: 'A practice test, graded, with true/false, choice, written and matching', icon: 'test' },
  { id: 'match', name: 'Match', blurb: 'Pair prompts and answers against the clock', icon: 'match' },
  { id: 'sprint', name: 'Sprint', blurb: '60 seconds of quick choices. Streaks multiply points', icon: 'bolt' },
  { id: 'lesson', name: 'Lessons', blurb: 'Short animated lessons that teach each card, read aloud', icon: 'play' },
];
const modeById = (id) => MODES.find((m) => m.id === id) || null;

// ======================================================================= saved state

const KEY = 'practice';
const store = { loaded: false, decks: {}, prefs: {} };
const DEFAULT_PREFS = { direction: 'answer', starredOnly: false, shuffle: false, sort: true, learnTypes: { mc: true, tf: false, written: true }, testCount: 20, testTypes: ['tf', 'mc', 'written', 'match'], speak: true };

export async function loadPractice() {
  try {
    const r = await chrome.storage.local.get(KEY);
    const all = r?.[KEY] || {};
    store.decks = {};
    for (const [k, v] of Object.entries(all.decks || {})) store.decks[k] = normalizePractice(v);
    store.prefs = { ...DEFAULT_PREFS, ...(all.prefs || {}), learnTypes: { ...DEFAULT_PREFS.learnTypes, ...(all.prefs?.learnTypes || {}) } };
  } catch { store.prefs = { ...DEFAULT_PREFS }; }
  store.loaded = true;
}
async function savePractice() {
  try { await chrome.storage.local.set({ [KEY]: { decks: store.decks, prefs: store.prefs } }); } catch (e) { console.warn(e); }
}
const deckState = (key) => (store.decks[key] ||= normalizePractice(null));
function touch(key) { deckState(key).updated = Date.now(); savePractice(); }

/** For the deck screen: Learn progress, best Match time and best Sprint score of a deck (or 'all'). */
export function practiceStats(key, decks) {
  const st = deckState(key);
  const items = practiceItems(decks.flatMap(studyCards));
  const mastered = items.filter((it) => (st.learn[it.id] || 0) >= MASTERED).length;
  const familiar = items.filter((it) => st.learn[it.id] === 1).length;
  return {
    items: items.length,
    learnPct: items.length ? Math.round(((mastered * 2 + familiar) / (items.length * 2)) * 100) : 0,
    mastered, match: st.best.match, sprint: st.best.sprint, starred: st.starred.filter((id) => items.some((it) => it.id === id)).length,
  };
}

// ======================================================================= helpers

const fmtSecs = (ms) => `${(ms / 1000).toFixed(1)}s`;
const sideOf = (it) => ({ id: it.id, card: it.card, ord: it.ord, deckId: it.deckId });
/** The item's prompt and answer as card HTML (math drawn), following its direction. */
const promptOf = (it) => (it.flipped ? answerHtml(sideOf(it)) : promptHtml(sideOf(it)));
const answerOf = (it) => (it.flipped ? promptHtml(sideOf(it)) : answerHtml(sideOf(it)));
const pictureOf = (it) => (!it.flipped && !it.cloze && it.card.imageSide === 'front' && typeof it.card.image === 'string' && /^data:image\//.test(it.card.image) ? it.card.image : null);

function speak(text) {
  try {
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(String(text || '').slice(0, 600));
    speechSynthesis.speak(u);
  } catch { /* no speech here */ }
}

// ======================================================================= session

let P = null; // the running practice session

/** Is a practice page showing? study.js hands key presses here while it is. */
export const practicing = () => !!P;

export function stopPractice() {
  if (!P) return;
  P.cleanup?.();
  clearInterval(P.timer);
  try { speechSynthesis.cancel(); } catch { /* none */ }
  clearTimeout(P.pending);
  P = null;
  document.body.classList.remove('practicing');
}

/**
 * Open a practice mode.
 * ctx: { main, bar, decks, target, title, back, design, themeBtn, go, toast, openKeys? }
 */
export async function startPractice(ctx, mode) {
  stopPractice();
  if (!store.loaded) await loadPractice();
  const m = modeById(mode) || MODES[0];
  const all = practiceItems(ctx.decks.flatMap(studyCards));
  P = { ctx, mode: m.id, key: ctx.target, all, el: {}, onKey: null, timer: 0, cleanup: null };
  document.title = `${m.name} · ${ctx.title} · CueDeck`;
  document.body.classList.add('practicing');
  buildChrome();
  if (!all.length) { stage(emptyNote('This deck has no cards to practice.')); return; }
  ({ flashcards: runFlashcards, learn: runLearn, write: runWrite, test: runTest, match: runMatch, sprint: runSprint, lesson: runLessons })[m.id]();
}

/** Items for this run: all, or starred only when that is on and any are starred. */
function pool() {
  if (P.ctx.only?.length) {
    const keep = new Set(P.ctx.only);
    const s = P.all.filter((it) => keep.has(it.id));
    if (s.length) return s;
  }
  const st = deckState(P.key);
  if (store.prefs.starredOnly) {
    const s = P.all.filter((it) => st.starred.includes(it.id));
    if (s.length) return s;
  }
  return P.all;
}
const isStarred = (id) => deckState(P.key).starred.includes(id);
function toggleStar(id) {
  const st = deckState(P.key);
  st.starred = isStarred(id) ? st.starred.filter((x) => x !== id) : [...st.starred, id];
  touch(P.key);
  return isStarred(id);
}
function starBtn(id, onChange) {
  const b = h('button', { class: 'btn ghost icon-only star-btn', type: 'button', 'aria-pressed': String(isStarred(id)) });
  const paint = () => {
    const on = isStarred(id);
    b.replaceChildren(icon(on ? 'starOn' : 'star'));
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', String(on));
    b.setAttribute('aria-label', on ? 'Unstar' : 'Star');
    b.title = on ? 'Unstar (S)' : 'Star (S)';
  };
  b.addEventListener('click', () => { toggleStar(id); paint(); onChange?.(); });
  b.paint = paint;
  paint();
  return b;
}

function buildChrome() {
  const { ctx } = P;
  const m = modeById(P.mode);
  const pick = h('nav', { class: 'mode-tabs', 'aria-label': 'Practice mode' },
    MODES.map((x) => h('a', { class: 'mode-tab' + (x.id === m.id ? ' on' : ''), href: `#practice=${encodeURIComponent(ctx.target)}&mode=${x.id}`, 'aria-current': x.id === m.id ? 'page' : null }, icon(x.icon, 14), h('span', {}, x.name))));
  P.el.progress = h('div', { class: 'study-progress', 'aria-hidden': 'true' }, h('span'));
  ctx.bar.replaceChildren(
    h('button', { class: 'btn ghost back', type: 'button', onclick: leave, 'aria-label': 'Back (Esc)', 'aria-keyshortcuts': 'Escape' }, icon('back'), h('span', { class: 'lbl' }, ctx.title), h('kbd', {}, 'Esc')),
    pick,
    h('div', { class: 'bar-right' },
      h('button', { class: 'btn ghost icon-only', type: 'button', onclick: openOptions, 'aria-label': 'Practice options', title: 'Options (O)' }, icon('gear')),
      ctx.themeBtn()),
    P.el.progress);
  P.el.stage = h('div', { class: 'p-stage', 'aria-live': 'polite' });
  P.el.foot = h('div', { class: 'answer-bar' });
  ctx.main.replaceChildren(h('section', { class: 'study practice' }, P.el.stage), P.el.foot);
}

function leave() { const back = P?.ctx.back || '#'; const go = P?.ctx.go; stopPractice(); go?.(back); }
function setProgress(f) { if (P?.el.progress) P.el.progress.firstChild.style.width = `${Math.max(0, Math.min(1, f)) * 100}%`; }
// P.el.top (Learn's progress bar) stays at the top of every screen of the mode.
function stage(...nodes) { P.el.stage.replaceChildren(h('div', { class: 'column fade' }, P.el.top || null, ...nodes)); window.scrollTo({ top: 0 }); }
function foot(...nodes) { P.el.foot.replaceChildren(...(nodes.filter(Boolean).length ? [h('div', { class: 'answer-inner' }, ...nodes)] : [])); }
/** el.replaceChildren without the nulls (the DOM would print them as "null"). */
const fill = (el, ...nodes) => el.replaceChildren(...nodes.flat().filter((n) => n !== null && n !== undefined && n !== false));
const emptyNote = (text) => h('div', { class: 'done' }, h('h2', {}, 'Nothing to practice'), h('p', { class: 'muted' }, text));

/** study.js sends key presses here while practicing. true when handled. */
export function practiceKey(e) {
  if (!P) return false;
  if (e.key === 'Escape') { e.preventDefault(); leave(); return true; }
  const inField = e.target.closest?.('input, textarea, select, [contenteditable]');
  if (!inField && !e.metaKey && !e.ctrlKey && !e.altKey && (e.key === 'o' || e.key === 'O')) { e.preventDefault(); openOptions(); return true; }
  if (P.onKey) return P.onKey(e, inField) === true;
  return false;
}

// ======================================================================= options sheet

function openOptions() {
  if (document.querySelector('dialog[open]')) return;
  const pr = store.prefs;
  const starredN = deckState(P.key).starred.filter((id) => P.all.some((it) => it.id === id)).length;
  const dir = h('select', { id: 'po-dir' }, [['answer', 'The answer'], ['prompt', 'The prompt (sides swapped)'], ['both', 'Both, mixed']].map(([v, t]) => h('option', { value: v, selected: pr.direction === v }, t)));
  const star = h('input', { type: 'checkbox', id: 'po-star', checked: pr.starredOnly, disabled: !starredN });
  const rows = [
    row('po-dir', 'Answer with', 'What you give: the card\'s answer, or its prompt.', dir),
    row('po-star', 'Starred only', starredN ? `${plural(starredN, 'starred card')} in this deck.` : 'Star cards (S) in Flashcards or Learn to practice just those.', star),
  ];
  let learnBoxes = null;
  if (P.mode === 'learn') {
    learnBoxes = { mc: h('input', { type: 'checkbox', id: 'po-mc', checked: pr.learnTypes.mc }), tf: h('input', { type: 'checkbox', id: 'po-tf', checked: pr.learnTypes.tf }), written: h('input', { type: 'checkbox', id: 'po-wr', checked: pr.learnTypes.written }) };
    rows.push(row('po-mc', 'Multiple choice', 'New cards start as a choice of four.', learnBoxes.mc),
      row('po-tf', 'True or false', 'Mixed in with the choices.', learnBoxes.tf),
      row('po-wr', 'Written', 'Cards you got right once are typed (long answers: recalled).', learnBoxes.written));
  }
  const dlg = h('dialog', { class: 'sheet settings', 'aria-labelledby': 'po-title' });
  const close = () => dlg.close();
  let restart = false;
  const restartBtn = P.mode === 'learn' ? h('button', { class: 'btn danger', type: 'button', onclick: () => { restart = true; dlg.querySelector('form').requestSubmit(); } }, 'Restart Learn') : null;
  dlg.append(h('form', { method: 'dialog', onsubmit: (e) => {
    e.preventDefault();
    pr.direction = dir.value;
    pr.starredOnly = star.checked;
    if (learnBoxes) {
      pr.learnTypes = { mc: learnBoxes.mc.checked, tf: learnBoxes.tf.checked, written: learnBoxes.written.checked };
      if (!pr.learnTypes.mc && !pr.learnTypes.tf && !pr.learnTypes.written) pr.learnTypes.mc = true;
      if (restart) deckState(P.key).learn = {};
    }
    savePractice();
    close();
    startPractice(P.ctx, P.mode);
  } },
    h('div', { class: 'sheet-head' }, h('h2', { id: 'po-title' }, `${modeById(P.mode).name} options`), h('button', { class: 'btn ghost icon-only', type: 'button', onclick: close, 'aria-label': 'Close' }, icon('x'))),
    h('div', { class: 'sheet-body' }, h('div', { class: 'group' }, rows),
      h('p', { class: 'note small muted' }, 'Practice doesn\'t change when cards are due for study.')),
    h('div', { class: 'sheet-foot' }, restartBtn, h('span', { class: 'foot-note' }), h('button', { class: 'btn', type: 'button', onclick: close }, 'Cancel'), h('button', { class: 'btn primary', type: 'submit' }, 'Apply'))));
  dlg.addEventListener('close', () => dlg.remove());
  dlg.addEventListener('click', (e) => { if (e.target === dlg) close(); });
  document.body.append(dlg);
  dlg.showModal();
}
const row = (forId, title, sub, ctl) => h('div', { class: 'f' }, h('label', { class: 'f-text', for: forId }, title, h('span', { class: 'f-sub' }, sub)), ctl);

// ======================================================================= shared question parts

/** The prompt on a card: HTML, picture, a star and a read-aloud button. */
function promptCard(it, { label = 'Prompt', star = true } = {}) {
  const pic = pictureOf(it);
  return h('article', { class: 'p-card' },
    h('div', { class: 'p-card-head' }, h('span', { class: 'face-kind' }, label),
      h('span', { class: 'p-card-tools' },
        h('button', { class: 'btn ghost icon-only', type: 'button', onclick: () => speak(it.prompt), 'aria-label': 'Read aloud', title: 'Read aloud' }, icon('speaker')),
        star ? starBtn(it.id) : null)),
    h('div', { class: 'p-q', html: promptOf(it) }),
    pic ? h('div', { class: 'media' }, h('img', { src: pic, alt: 'Picture for the question' })) : null);
}

/**
 * Ask one question and call done(right) once it is settled. kinds: mc, tf, written, recall.
 * Handles keys, feedback and "I was right".
 */
function ask(it, kind, items, done, { label } = {}) {
  let settled = false;
  const finish = (right, wait) => {
    if (settled) return;
    settled = true;
    const me = P;
    if (!wait) { P.pending = setTimeout(() => { if (P !== me) return; P.onKey = null; done(right); }, 750); return; }
    const cont = h('button', { class: 'btn primary lg', type: 'button', onclick: () => { if (P !== me) return; P.onKey = null; done(P.override ?? right); } }, 'Continue', h('kbd', { class: 'on-accent' }, 'Enter'));
    P.override = null;
    foot(cont);
    cont.focus();
    P.onKey = (e, inField) => {
      if ((e.key === 'Enter' || (e.key === ' ' && !inField)) && !e.target.closest?.('button:not(.lg)')) { e.preventDefault(); cont.click(); return true; }
      return false;
    };
  };
  const qLabel = label || { mc: 'Choose the answer', tf: 'True or false?', written: 'Type the answer', recall: 'Think of the answer' }[kind];
  const card = promptCard(it, { label: qLabel });
  const fb = h('div', { class: 'p-feedback', role: 'status' });

  if (kind === 'mc') {
    const { options, correct } = choices(it, items);
    const btns = options.map((o, i) => h('button', { class: 'opt', type: 'button', onclick: () => pick(i) }, h('kbd', {}, i + 1), h('span', {}, o)));
    const pick = (i) => {
      if (settled) return;
      btns.forEach((b, j) => { b.disabled = true; if (j === correct) b.classList.add('right'); else if (j === i) b.classList.add('wrong'); });
      const right = i === correct;
      fb.replaceChildren(right ? goodNote() : badNote(`The answer: ${it.answer}`, it));
      finish(right, !right);
    };
    stage(card, h('div', { class: 'opts', role: 'group', 'aria-label': 'Answers' }, btns), fb);
    foot(h('button', { class: 'btn ghost', type: 'button', onclick: () => pick(-1) }, 'Don\'t know'));
    P.onKey = (e) => { const n = +e.key; if (n >= 1 && n <= btns.length) { e.preventDefault(); pick(n - 1); return true; } return false; };
    return;
  }

  if (kind === 'tf') {
    const q = trueFalse(it, items);
    const tf = (v) => {
      if (settled) return;
      const right = v === q.truth;
      t.disabled = f.disabled = true;
      (v ? t : f).classList.add(right ? 'right' : 'wrong');
      if (!right) (q.truth ? t : f).classList.add('right');
      fb.replaceChildren(right ? goodNote() : badNote(q.truth ? 'It was true.' : `False. The answer: ${it.answer}`, it));
      finish(right, !right);
    };
    const t = h('button', { class: 'opt tf', type: 'button', onclick: () => tf(true) }, h('kbd', {}, 'T'), h('span', {}, 'True'));
    const f = h('button', { class: 'opt tf', type: 'button', onclick: () => tf(false) }, h('kbd', {}, 'F'), h('span', {}, 'False'));
    stage(card, h('div', { class: 'tf-shown' }, h('span', { class: 'face-kind' }, 'Answer'), h('div', { class: 'p-a' }, q.shown)), h('div', { class: 'opts two' }, t, f), fb);
    foot();
    P.onKey = (e) => {
      const k = e.key.toLowerCase();
      if (k === 't' || k === '1') { e.preventDefault(); tf(true); return true; }
      if (k === 'f' || k === '2') { e.preventDefault(); tf(false); return true; }
      return false;
    };
    return;
  }

  if (kind === 'recall') {
    const show = () => {
      if (shown) return;
      shown = true;
      stage(card, h('div', { class: 'p-reveal' }, h('span', { class: 'face-kind' }, 'Answer'), h('div', { class: 'p-a', html: answerOf(it) })), fb);
      const no = h('button', { class: 'btn lg', type: 'button', onclick: () => { fb.replaceChildren(badNote('It comes back later.', it)); finish(false, false); } }, 'Didn\'t know', h('kbd', {}, '1'));
      const yes = h('button', { class: 'btn primary lg', type: 'button', onclick: () => { fb.replaceChildren(goodNote()); finish(true, false); } }, 'Knew it', h('kbd', { class: 'on-accent' }, '2'));
      foot(no, yes);
      P.onKey = (e) => { if (e.key === '1') { e.preventDefault(); no.click(); return true; } if (e.key === '2' || e.key === ' ' || e.key === 'Enter') { e.preventDefault(); yes.click(); return true; } return false; };
    };
    let shown = false;
    stage(card, fb);
    foot(h('button', { class: 'btn primary lg', type: 'button', onclick: show }, 'Show answer', h('kbd', { class: 'on-accent' }, 'Space')));
    P.onKey = (e) => { if (e.key === ' ' || e.key === 'Enter') { e.preventDefault(); show(); return true; } return false; };
    return;
  }

  // written
  const input = h('input', { type: 'text', class: 'p-input', placeholder: 'Type the answer', 'aria-label': 'Your answer', autocomplete: 'off', spellcheck: 'false', autocapitalize: 'off' });
  const submit = () => {
    if (settled) return;
    const typed = input.value;
    const g = grade(typed, it.answer);
    input.disabled = true;
    if (g.result === 'correct') { input.classList.add('right'); fb.replaceChildren(goodNote()); finish(true, false); return; }
    if (g.result === 'almost') {
      input.classList.add('almost');
      fb.replaceChildren(h('div', { class: 'note-almost' }, h('b', {}, 'Almost. '), 'Watch the spelling: ', h('span', { class: 'p-right' }, g.matched || it.answer)));
      finish(true, true);
      return;
    }
    if (g.result === 'check') {
      fb.replaceChildren(h('div', { class: 'compare' },
        h('div', {}, h('span', { class: 'face-kind' }, 'You wrote'), h('p', {}, typed || '—')),
        h('div', {}, h('span', { class: 'face-kind' }, 'The answer'), h('div', { html: answerOf(it) }))));
      const no = h('button', { class: 'btn lg', type: 'button', onclick: () => { settled = true; P.onKey = null; done(false); } }, 'I was wrong', h('kbd', {}, '1'));
      const yes = h('button', { class: 'btn primary lg', type: 'button', onclick: () => { settled = true; P.onKey = null; done(true); } }, 'I was right', h('kbd', { class: 'on-accent' }, '2'));
      foot(no, yes);
      yes.focus();
      P.onKey = (e) => { if (e.key === '1') { e.preventDefault(); no.click(); return true; } if (e.key === '2') { e.preventDefault(); yes.click(); return true; } return false; };
      return;
    }
    input.classList.add('wrong');
    const over = h('button', { class: 'btn ghost sm', type: 'button', onclick: () => { P.override = true; over.replaceWith(h('span', { class: 'small good' }, 'Counted as right')); } }, 'I was right');
    fill(fb, h('div', { class: 'compare' },
      typed.trim() ? h('div', {}, h('span', { class: 'face-kind' }, 'You wrote'), h('p', { class: 'struck' }, typed)) : null,
      h('div', {}, h('span', { class: 'face-kind' }, 'The answer'), h('div', { class: 'p-right', html: answerOf(it) }))), h('div', { class: 'row p-after' }, typed.trim() ? over : null, teachBtn(it)));
    finish(false, true);
  };
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !settled) { e.preventDefault(); e.stopPropagation(); submit(); } });
  stage(card, h('div', { class: 'p-write' }, input), fb);
  foot(h('button', { class: 'btn ghost', type: 'button', onclick: () => { input.value = ''; submit(); } }, 'Don\'t know'),
    h('button', { class: 'btn primary lg', type: 'button', onclick: submit }, 'Answer', h('kbd', { class: 'on-accent' }, 'Enter')));
  P.onKey = null;
  setTimeout(() => input.focus(), 0);
}
const goodNote = () => h('div', { class: 'note-good' }, icon('check', 14), pickPraise());
const badNote = (text, it) => h('div', { class: 'note-bad' }, h('b', {}, 'Not quite. '), text, it ? teachBtn(it) : null);

// ======================================================================= lessons ("Teach me")

/** The lesson player for practice items: each card once, with the deck's other answers. */
function lessonQueue(items) {
  const seen = new Set();
  const answers = P.all.map((x) => x.answer);
  return items.filter((it) => it.card && !seen.has(it.cardId) && seen.add(it.cardId)).map((it) => ({
    card: it.card,
    deck: P.ctx.decks.find((d) => d.id === it.deckId)?.title || '',
    pool: answers.filter((a) => a !== it.answer).slice(0, 60),
  }));
}
function teach(it) {
  const [item] = lessonQueue([it]);
  if (item) openLesson(item);
}
function teachBtn(it, label = 'Teach me this') {
  if (!it?.card || P?.mode === 'sprint') return null;
  return h('button', { class: 'btn ghost sm p-teach', type: 'button', onclick: (e) => { e.stopPropagation(); teach(it); } }, icon('play', 12), label);
}

function runLessons() {
  const items = pool();
  const queue = lessonQueue(items);
  setProgress(0);
  const play = (i) => openLesson({ ...queue[i], queue });
  const search = h('input', { type: 'search', class: 'l-search', placeholder: 'Find a card', 'aria-label': 'Find a card' });
  const list = h('ol', { class: 'lesson-list' });
  const paint = () => {
    const q = search.value.trim().toLowerCase();
    list.replaceChildren(...queue.map((x, i) => [x, i]).filter(([x]) => !q || (x.card.front + ' ' + x.card.back).toLowerCase().includes(q)).slice(0, 200).map(([x, i]) => {
      const it = items.find((y) => y.cardId === x.card.id);
      return h('li', {}, h('button', { class: 'lesson-row', type: 'button', onclick: () => play(i) },
        h('span', { class: 'lr-n num' }, i + 1), h('span', { class: 'lr-q', html: promptOf(it) }), h('span', { class: 'lr-go' }, icon('play', 12), 'Teach'))); }));
  };
  search.addEventListener('input', paint);
  paint();
  stage(h('div', { class: 'done intro' },
    h('div', { class: 'done-mark' }, icon('play', 22)),
    h('h2', {}, 'Lessons'),
    h('p', { class: 'muted' }, 'A short animated lesson for each card: the idea, worked steps, a picture where it helps, a common mistake and a quick check, read aloud. Your AI writes them (free with Gemini); without one, CueDeck makes a simple lesson from the card.')),
  queue.length > 8 ? search : null, list);
  const all = h('button', { class: 'btn primary lg', type: 'button', onclick: () => play(0) }, `Play all ${queue.length}`, h('kbd', { class: 'on-accent' }, 'Enter'));
  foot(all);
  P.onKey = (e, inField) => { if (!inField && e.key === 'Enter') { e.preventDefault(); all.click(); return true; } return false; };
}
const PRAISE = ['Right!', 'Nice.', 'Correct.', 'You got it.', 'Exactly.', 'Yes!'];
const pickPraise = () => PRAISE[Math.floor(Math.random() * PRAISE.length)];

// ======================================================================= Flashcards

function runFlashcards() {
  const pr = store.prefs;
  const items = pool();
  const byId = new Map(items.map((it) => [it.id, it]));
  const f = createFlash(items, { shuffled: pr.shuffle });
  let back = false;
  const draw = () => {
    if (f.pos >= f.order.length) { drawEnd(); return; }
    const it = byId.get(f.order[f.pos]);
    const sc = sideOf(it);
    const face = renderFace(sc, back ? 'back' : 'front', { deck: P.ctx.decks.find((d) => d.id === it.deckId), design: { ...P.ctx.design, hintButton: false } });
    const card = h('div', { class: 'flash' + (back ? ' is-back' : ''), role: 'button', tabindex: '0', 'aria-label': back ? 'Answer side. Space to flip.' : 'Question side. Space to flip.', onclick: (e) => { if (!e.target.closest('a,button,audio')) flip(); } }, face);
    const star = starBtn(it.id);
    const tools = h('div', { class: 'flash-tools' },
      h('span', { class: 'muted small num' }, `${f.pos + 1} / ${f.order.length}${f.pass > 1 ? ` · round ${f.pass}` : ''}`),
      h('span', { class: 'grow' }),
      toggle('Shuffle', pr.shuffle, () => { pr.shuffle = !pr.shuffle; savePractice(); runFlashcards(); }, 'shuffle'),
      toggle('Sort', pr.sort, () => { pr.sort = !pr.sort; savePractice(); runFlashcards(); }, 'sort'),
      h('button', { class: 'btn ghost icon-only', type: 'button', onclick: () => speak(back ? it.answer : it.prompt), 'aria-label': 'Read aloud (R)', title: 'Read aloud (R)' }, icon('speaker')),
      star);
    stage(tools, card, h('p', { class: 'muted small center' }, 'Click the card or press Space to flip.'));
    setProgress(f.pos / f.order.length);
    if (pr.sort) {
      foot(h('button', { class: 'btn lg still', type: 'button', onclick: () => sortIt(false) }, icon('back', 14), 'Still learning', h('span', { class: 'pile num' }, f.learning.size), h('kbd', {}, '1')),
        h('button', { class: 'btn lg know', type: 'button', onclick: () => sortIt(true) }, 'Know', h('span', { class: 'pile num' }, f.know.size), h('kbd', {}, '2'), icon('chevron', 14)));
    } else {
      foot(h('button', { class: 'btn lg', type: 'button', disabled: f.pos === 0, onclick: prev, 'aria-label': 'Previous card' }, icon('back', 14), 'Previous'),
        h('button', { class: 'btn lg primary', type: 'button', onclick: next, 'aria-label': 'Next card' }, 'Next', icon('chevron', 14)));
    }
    P.onKey = (e, inField) => {
      if (inField) return false;
      const k = e.key;
      if (k === ' ' || k === 'Enter' || k === 'ArrowUp' || k === 'ArrowDown') { e.preventDefault(); flip(); return true; }
      if (k === 'ArrowRight') { e.preventDefault(); pr.sort ? sortIt(true) : next(); return true; }
      if (k === 'ArrowLeft') { e.preventDefault(); pr.sort ? sortIt(false) : prev(); return true; }
      if (pr.sort && (k === '1' || k === '2')) { e.preventDefault(); sortIt(k === '2'); return true; }
      if (k === 's' || k === 'S') { e.preventDefault(); star.click(); return true; }
      if (k === 'r' || k === 'R') { e.preventDefault(); speak(back ? it.answer : it.prompt); return true; }
      return false;
    };
  };
  const flip = () => { back = !back; draw(); P.el.stage.querySelector('.flash')?.classList.add('flipped'); };
  const next = () => { if (f.pos < f.order.length - 1) { f.pos++; back = false; draw(); } else { f.pos = f.order.length; draw(); } };
  const prev = () => { if (f.pos > 0) { f.pos--; back = false; draw(); } };
  const sortIt = (know) => { sortFlash(f, f.order[f.pos], know); back = false; draw(); };
  const drawEnd = () => {
    setProgress(1);
    const learning = f.learning.size;
    stage(h('div', { class: 'done' },
      h('div', { class: 'done-mark' }, icon('check', 22)),
      h('h2', {}, pr.sort ? (learning ? 'Round done' : 'You know them all') : 'That\'s every card'),
      pr.sort ? h('div', { class: 'summary two' },
        h('div', { class: 'sum-cell' }, h('b', { class: 'num good' }, f.know.size), h('span', {}, 'Know')),
        h('div', { class: 'sum-cell' }, h('b', { class: 'num warn' }, learning), h('span', {}, 'Still learning'))) : null,
      learning ? h('p', { class: 'muted' }, 'Go again with just the cards you\'re still learning, or try Learn to be quizzed on them.') : null));
    const again = learning
      ? h('button', { class: 'btn primary lg', type: 'button', onclick: () => { nextFlashPass(f, Math.random, pr.shuffle); back = false; draw(); } }, `Keep going with ${learning}`, h('kbd', { class: 'on-accent' }, 'Enter'))
      : h('button', { class: 'btn primary lg', type: 'button', onclick: () => runFlashcards() }, 'Start over', h('kbd', { class: 'on-accent' }, 'Enter'));
    foot(h('a', { class: 'btn lg', href: `#practice=${encodeURIComponent(P.key)}&mode=learn` }, 'Learn these'), again);
    P.onKey = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); again.click(); return true; } return false; };
  };
  draw();
}
function toggle(label, on, fn, ic) {
  return h('button', { class: 'btn ghost sm toggle' + (on ? ' on' : ''), type: 'button', 'aria-pressed': String(on), onclick: fn }, icon(ic, 14), label);
}

// ======================================================================= Learn

function runLearn() {
  const pr = store.prefs;
  const items = pool();
  const st = deckState(P.key);
  const s = createLearn(items, st.learn, { types: pr.learnTypes });
  const bar = h('div', { class: 'learn-bar' });
  const paintBar = () => {
    const p = learnProgress(s);
    bar.replaceChildren(
      h('div', { class: 'lb-track', role: 'img', 'aria-label': `${p.mastered} mastered, ${p.familiar} familiar, ${p.notSeen} not yet` },
        h('span', { class: 'lb-m', style: { width: `${(p.mastered / p.total) * 100}%` } }), h('span', { class: 'lb-f', style: { width: `${(p.familiar / p.total) * 100}%` } })),
      h('div', { class: 'lb-legend small' },
        h('span', {}, h('i', { class: 'sw lb-n' }), `Not yet ${p.notSeen}`), h('span', {}, h('i', { class: 'sw lb-f' }), `Familiar ${p.familiar}`), h('span', {}, h('i', { class: 'sw lb-m' }), `Mastered ${p.mastered}`)));
    setProgress(p.fraction);
  };
  const askNext = () => {
    const id = nextInRound(s);
    if (!id) { roundEnd(); return; }
    const base = items.find((it) => it.id === id);
    const it = oriented(base, pr.direction);
    // Wrong answers come from the same side of the other cards (lib/practice.js wrongAnswers), so
    // the pool is always the cards as they are.
    const kind = questionType(s, it, items);
    paintBar();
    ask(it, kind, items, (right) => {
      answerLearn(s, id, right);
      st.learn[id] = s.mastery[id];
      touch(P.key);
      askNext();
    }, { label: s.mastery[id] === 1 ? (kind === 'written' ? 'Type it this time' : 'Recall it this time') : undefined });
  };
  const roundEnd = () => {
    paintBar();
    const sum = roundSummary(s);
    const p = learnProgress(s);
    const doneAll = p.mastered === p.total;
    stage(h('div', { class: 'done' },
      h('div', { class: 'done-mark' + (doneAll ? ' big' : '') }, icon(doneAll ? 'trophy' : 'check', 22)),
      h('h2', {}, doneAll ? `You've mastered all ${p.total}` : `Round ${s.round} done`),
      h('p', { class: 'muted' }, doneAll ? 'Nice work. Restart to go through them again, or try Test.' : `${Math.round(p.fraction * 100)}% of the way. ${plural(p.total - p.mastered, 'card')} to go.`)),
    sum.length ? h('ul', { class: 'round-list' }, sum.map(({ item, right, mastery }) => h('li', { class: right ? 'ok' : 'miss' },
      h('span', { class: 'rl-mark' }, icon(right ? 'check' : 'x', 14)),
      h('span', { class: 'rl-q', html: promptOf(item) }), h('span', { class: 'rl-a', html: answerOf(item) }),
      h('span', { class: `pill lv${mastery}` }, ['Not yet', 'Familiar', 'Mastered'][mastery])))) : null);
    const go = doneAll
      ? h('button', { class: 'btn primary lg', type: 'button', onclick: () => { st.learn = {}; touch(P.key); runLearn(); } }, 'Restart Learn', h('kbd', { class: 'on-accent' }, 'Enter'))
      : h('button', { class: 'btn primary lg', type: 'button', onclick: () => { startRound(s); askNext(); } }, 'Next round', h('kbd', { class: 'on-accent' }, 'Enter'));
    foot(doneAll ? h('a', { class: 'btn lg', href: `#practice=${encodeURIComponent(P.key)}&mode=test` }, 'Take a test') : null, go);
    P.onKey = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go.click(); return true; } return false; };
  };
  P.el.top = bar;
  if (!startRound(s)) { s.inRound = []; roundEnd(); return; }
  askNext();
}

// ======================================================================= Write

function runWrite() {
  const pr = store.prefs;
  const items = pool();
  let queue = shuffle(items).map((it) => it.id);
  let missed = [], right = 0, round = 1, asked = 0;
  const total = items.length;
  const askNext = () => {
    setProgress(right / total);
    const id = queue.shift();
    if (!id) {
      if (!missed.length) { end(); return; }
      const n = missed.length;
      stage(h('div', { class: 'done' }, h('h2', {}, `Round ${round} done`), h('p', { class: 'muted' }, `${right} of ${total} right so far. ${plural(n, 'card')} to try again.`)));
      const go = h('button', { class: 'btn primary lg', type: 'button', onclick: () => { queue = shuffle(missed); missed = []; round++; askNext(); } }, 'Next round', h('kbd', { class: 'on-accent' }, 'Enter'));
      foot(go);
      P.onKey = (e) => { if (e.key === 'Enter') { e.preventDefault(); go.click(); return true; } return false; };
      return;
    }
    const it = oriented(items.find((x) => x.id === id), pr.direction);
    asked++;
    ask(it, writable(it.answer) ? 'written' : 'recall', items, (ok) => {
      if (ok) right++; else missed.push(id);
      askNext();
    }, { label: `Round ${round} · ${right} of ${total} right` });
  };
  const end = () => {
    setProgress(1);
    stage(h('div', { class: 'done' }, h('div', { class: 'done-mark big' }, icon('trophy', 22)), h('h2', {}, 'All written'),
      h('p', { class: 'muted' }, `${total} cards in ${plural(round, 'round')}, ${plural(asked, 'answer')}.`)));
    const go = h('button', { class: 'btn primary lg', type: 'button', onclick: runWrite }, 'Again', h('kbd', { class: 'on-accent' }, 'Enter'));
    foot(go);
    P.onKey = (e) => { if (e.key === 'Enter') { e.preventDefault(); go.click(); return true; } return false; };
  };
  askNext();
}

// ======================================================================= Test

const TYPE_NAMES = { tf: 'True or false', mc: 'Multiple choice', written: 'Written', match: 'Matching' };

function runTest() {
  const pr = store.prefs;
  const items = pool();
  P.onKey = null;
  setProgress(0);
  const count = h('input', { type: 'number', id: 'tt-n', min: 1, max: items.length, value: Math.min(pr.testCount || 20, items.length), class: 'num' });
  const boxes = Object.fromEntries(TEST_TYPES.map((t) => [t, h('input', { type: 'checkbox', id: 'tt-' + t, checked: (pr.testTypes || TEST_TYPES).includes(t) })]));
  const dir = h('select', { id: 'tt-dir' }, [['answer', 'The answer'], ['prompt', 'The prompt'], ['both', 'Both']].map(([v, t]) => h('option', { value: v, selected: pr.direction === v }, t)));
  const make = () => {
    const types = TEST_TYPES.filter((t) => boxes[t].checked);
    if (!types.length) { boxes.mc.checked = true; types.push('mc'); }
    pr.testCount = Math.max(1, Math.min(items.length, +count.value || 20));
    pr.testTypes = types;
    pr.direction = dir.value;
    savePractice();
    takeTest(buildTest(items, { count: pr.testCount, types, direction: pr.direction }), items);
  };
  stage(h('div', { class: 'test-setup panel' },
    h('h2', {}, 'Practice test'),
    h('p', { class: 'muted' }, `Up to ${plural(items.length, 'question')} from this deck, graded when you submit.`),
    h('div', { class: 'group' },
      row('tt-n', 'Questions', `1 to ${items.length}`, count),
      row('tt-dir', 'Answer with', '', dir),
      ...TEST_TYPES.map((t) => row('tt-' + t, TYPE_NAMES[t], '', boxes[t])))));
  const go = h('button', { class: 'btn primary lg', type: 'button', onclick: make }, 'Start test', h('kbd', { class: 'on-accent' }, 'Enter'));
  foot(go);
  P.onKey = (e, inField) => { if (e.key === 'Enter') { e.preventDefault(); go.click(); return true; } return false; };
}

function takeTest(test, items) {
  P.onKey = null;
  const resp = [];
  const letters = 'ABCDEFGH';
  const blocks = [];
  let lastType = null;
  const answeredCount = () => test.questions.reduce((n, q, i) => {
    if (q.type === 'match') return n + (resp[i] || []).filter((x) => x != null).length;
    return n + (resp[i] != null && String(resp[i]).trim() !== '' ? 1 : 0);
  }, 0);
  const totalCount = test.questions.reduce((n, q) => n + (q.type === 'match' ? q.items.length : 1), 0);
  const paint = () => setProgress(answeredCount() / totalCount);
  test.questions.forEach((q, i) => {
    if (q.type !== lastType) { blocks.push(h('h3', { class: 'tq-section' }, TYPE_NAMES[q.type])); lastType = q.type; }
    const num = h('span', { class: 'tq-n num' }, `${q.n}`);
    if (q.type === 'mc') {
      const name = 'q' + i;
      blocks.push(h('fieldset', { class: 'tq', 'data-i': i }, h('legend', {}, num, h('span', { class: 'tq-prompt', html: promptOf(q.item) })),
        h('div', { class: 'tq-opts' }, q.options.map((o, j) => h('label', { class: 'tq-opt' },
          h('input', { type: 'radio', name, value: j, onchange: () => { resp[i] = j; paint(); } }), h('span', { class: 'tq-letter' }, letters[j]), h('span', {}, o))))));
    } else if (q.type === 'tf') {
      const name = 'q' + i;
      blocks.push(h('fieldset', { class: 'tq', 'data-i': i }, h('legend', {}, num, h('span', { class: 'tq-prompt', html: promptOf(q.item) })),
        h('div', { class: 'tq-shown' }, h('span', { class: 'face-kind' }, 'Answer'), ' ', q.shown),
        h('div', { class: 'tq-opts row2' }, [true, false].map((v) => h('label', { class: 'tq-opt' },
          h('input', { type: 'radio', name, value: String(v), onchange: () => { resp[i] = v; paint(); } }), h('span', {}, v ? 'True' : 'False'))))));
    } else if (q.type === 'written') {
      blocks.push(h('div', { class: 'tq', 'data-i': i }, h('div', { class: 'tq-legend' }, num, h('span', { class: 'tq-prompt', html: promptOf(q.item) })),
        h('input', { type: 'text', class: 'p-input', placeholder: 'Type the answer', 'aria-label': `Answer to question ${q.n}`, autocomplete: 'off', spellcheck: 'false', oninput: (e) => { resp[i] = e.target.value; paint(); } })));
    } else {
      resp[i] = q.items.map(() => null);
      blocks.push(h('div', { class: 'tq tq-match', 'data-i': i },
        h('div', { class: 'tq-legend' }, num, h('span', { class: 'muted' }, 'Pick the answer for each prompt.')),
        h('ol', { class: 'tq-answers', type: 'A' }, q.answers.map((a) => h('li', {}, a))),
        q.items.map((it, j) => h('div', { class: 'tq-mrow' },
          h('select', { 'aria-label': `Answer for prompt ${j + 1}`, onchange: (e) => { resp[i][j] = e.target.value === '' ? null : q.answers[+e.target.value]; paint(); } },
            h('option', { value: '' }, '—'), q.answers.map((a, k) => h('option', { value: k }, letters[k]))),
          h('span', { class: 'tq-prompt', html: promptOf(it) })))));
    }
  });
  stage(h('div', { class: 'test-head' }, h('h2', {}, 'Practice test'), h('span', { class: 'muted small num' }, plural(totalCount, 'question'))), h('form', { class: 'test', onsubmit: (e) => e.preventDefault() }, blocks));
  const submit = () => {
    const missing = totalCount - answeredCount();
    if (missing && !submit.confirmed) {
      submit.confirmed = true;
      btn.replaceChildren(`Submit with ${missing} unanswered`);
      return;
    }
    showResults(test, resp, items);
  };
  const btn = h('button', { class: 'btn primary lg', type: 'button', onclick: submit }, 'Submit test');
  foot(h('span', { class: 'muted small' }, 'Answer what you can, then submit.'), btn);
  setTimeout(() => P.el.stage.querySelector('input')?.focus(), 0);
}

function showResults(test, resp, items) {
  const graded = () => gradeTest(test, resp);
  let g = graded();
  const scoreEl = h('div', { class: 'score' });
  const paintScore = () => {
    g = graded();
    const p = g.percent;
    scoreEl.replaceChildren(h('div', { class: 'score-ring', style: { '--p': p }, role: 'img', 'aria-label': `${p}%` }, h('b', { class: 'num' }, `${p}%`)),
      h('div', {}, h('h2', {}, p >= 90 ? 'Excellent' : p >= 75 ? 'Good work' : p >= 50 ? 'Getting there' : 'Keep practicing'),
        h('p', { class: 'muted' }, `${g.score} of ${g.total} right.`)));
    setProgress(p / 100);
  };
  paintScore();
  const letters = 'ABCDEFGH';
  const list = test.questions.map((q, i) => {
    const r = g.results[i];
    const ok = r.right === r.points;
    const mark = (good) => h('span', { class: 'rl-mark ' + (good ? 'ok' : 'miss') }, icon(good ? 'check' : 'x', 14));
    if (q.type === 'match') {
      return h('div', { class: 'tr-item' }, h('div', { class: 'tq-legend' }, h('span', { class: 'tq-n num' }, q.n), h('span', {}, `Matching: ${r.right} of ${r.points}`)),
        q.items.map((it, j) => h('div', { class: 'tr-row' }, mark(r.each[j]), h('span', { class: 'tq-prompt', html: promptOf(it) }),
          h('span', { class: r.each[j] ? 'p-right' : 'struck' }, resp[i][j] || '—'), r.each[j] ? null : h('span', { class: 'p-right' }, it.answer))));
    }
    let yours = '—';
    if (q.type === 'mc' && resp[i] != null) yours = `${letters[resp[i]]}. ${q.options[resp[i]]}`;
    if (q.type === 'tf' && resp[i] != null) yours = resp[i] ? 'True' : 'False';
    if (q.type === 'written') yours = (typeof resp[i] === 'object' ? resp[i]?.text : resp[i]) || '—';
    const right = q.type === 'tf' ? (q.truth ? 'True' : `False (the answer is ${q.item.answer})`) : q.item.answer;
    const holder = h('div', { class: 'tr-item' + (ok ? ' ok' : ' miss') });
    const redraw = () => {
      const res = gradeTest(test, resp).results[i];
      const good = res.right === 1;
      const check = q.type === 'written' && res.detail?.result === 'check' && typeof resp[i] !== 'object';
      const canOverride = q.type === 'written' && !good && String(yours).trim() && yours !== '—';
      holder.className = 'tr-item' + (good ? ' ok' : ' miss');
      fill(holder,
        h('div', { class: 'tq-legend' }, mark(good), h('span', { class: 'tq-n num' }, q.n), h('span', { class: 'tq-prompt', html: promptOf(q.item) })),
        q.type === 'tf' ? h('div', { class: 'tq-shown' }, h('span', { class: 'face-kind' }, 'Shown'), ' ', q.shown) : null,
        h('div', { class: 'tr-row' }, h('span', { class: 'face-kind' }, 'You'), h('span', { class: good ? 'p-right' : 'struck' }, yours)),
        good ? null : h('div', { class: 'tr-row' }, h('span', { class: 'face-kind' }, 'Answer'), h('span', { class: 'p-right' }, right)),
        check ? h('p', { class: 'small muted' }, 'Too long to grade. Were you right?') : null,
        canOverride || !good ? h('div', { class: 'row p-after' }, canOverride ? h('button', { class: 'btn ghost sm', type: 'button', onclick: () => { resp[i] = { text: yours, self: true }; redraw(); paintScore(); } }, 'I was right') : null, good ? null : teachBtn(q.item, 'Teach me')) : null);
    };
    redraw();
    return holder;
  });
  stage(scoreEl, h('div', { class: 'test-results' }, list));
  const again = h('button', { class: 'btn primary lg', type: 'button', onclick: () => takeTest(buildTest(items, { count: store.prefs.testCount, types: store.prefs.testTypes, direction: store.prefs.direction }), items) }, 'New test', h('kbd', { class: 'on-accent' }, 'Enter'));
  foot(h('button', { class: 'btn lg', type: 'button', onclick: runTest }, 'Change test'), again);
  P.onKey = (e, inField) => { if (!inField && e.key === 'Enter') { e.preventDefault(); again.click(); return true; } return false; };
}

// ======================================================================= Match

function runMatch() {
  const items = pool();
  const st = deckState(P.key);
  if (items.length < 2) { stage(emptyNote('Match needs at least two cards.')); foot(); return; }
  setProgress(0);
  stage(h('div', { class: 'done intro' },
    h('div', { class: 'done-mark' }, icon('match', 22)),
    h('h2', {}, 'Match'),
    h('p', { class: 'muted' }, 'Clear the board by matching each prompt with its answer, as fast as you can. A wrong pair adds a second.'),
    st.best.match ? h('p', { class: 'small' }, 'Best time: ', h('b', { class: 'num' }, fmtSecs(st.best.match))) : null));
  const go = h('button', { class: 'btn primary lg', type: 'button', onclick: play }, 'Start', h('kbd', { class: 'on-accent' }, 'Enter'));
  foot(go);
  P.onKey = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go.click(); return true; } return false; };

  function play() {
    P.onKey = null;
    const tiles = matchBoard(items);
    const pairs = tiles.length / 2;
    let sel = null, cleared = 0, penalty = 0, t0 = performance.now(), busy = false;
    const clock = h('div', { class: 'match-clock num', 'aria-live': 'off' }, '0.0s');
    const pen = h('span', { class: 'match-pen num' });
    const els = tiles.map((t) => {
      const b = h('button', { class: 'tile ' + t.side, type: 'button', onclick: () => tap(t, b) },
        h('span', { class: 'tile-text' }, t.text.length > 140 ? t.text.slice(0, 137) + '…' : t.text));
      return b;
    });
    const tap = (t, b) => {
      if (busy || b.classList.contains('gone')) return;
      if (!sel) { sel = { t, b }; b.classList.add('sel'); return; }
      if (sel.b === b) { b.classList.remove('sel'); sel = null; return; }
      const a = sel;
      sel = null;
      if (isPair(a.t, t)) {
        a.b.classList.remove('sel');
        a.b.classList.add('hit'); b.classList.add('hit');
        cleared++;
        setProgress(cleared / pairs);
        setTimeout(() => { a.b.classList.add('gone'); b.classList.add('gone'); a.b.disabled = b.disabled = true; if (cleared === pairs) win(); }, 220);
      } else {
        busy = true;
        penalty += MATCH_PENALTY;
        pen.textContent = `+${penalty / 1000}s`;
        a.b.classList.remove('sel');
        a.b.classList.add('miss'); b.classList.add('miss');
        setTimeout(() => { a.b.classList.remove('miss'); b.classList.remove('miss'); busy = false; }, 420);
      }
    };
    const elapsed = () => performance.now() - t0 + penalty;
    P.timer = setInterval(() => { clock.textContent = fmtSecs(elapsed()); }, 100);
    const me = P;
    const win = () => {
      if (P !== me) return;
      clearInterval(P.timer);
      const ms = Math.round(elapsed());
      const k = keepBest(st.best.match, ms, true);
      st.best.match = k.best;
      touch(P.key);
      stage(h('div', { class: 'done' },
        h('div', { class: 'done-mark big' }, icon('trophy', 22)),
        h('h2', { class: 'num' }, fmtSecs(ms)),
        h('p', { class: k.record ? 'good' : 'muted' }, k.record ? 'New best time!' : k.first ? 'Your first time. Can you beat it?' : `Best: ${fmtSecs(k.best)}`),
        penalty ? h('p', { class: 'small muted' }, `Includes ${penalty / 1000}s for wrong pairs.`) : null));
      const again = h('button', { class: 'btn primary lg', type: 'button', onclick: play }, 'Play again', h('kbd', { class: 'on-accent' }, 'Enter'));
      foot(again);
      P.onKey = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); again.click(); return true; } return false; };
    };
    stage(h('div', { class: 'match-head' }, clock, pen), h('div', { class: 'board', style: { '--cols': tiles.length > 8 ? 4 : 3 } }, els));
    foot(h('span', { class: 'muted small' }, 'Click a tile, then its partner.'));
    P.el.stage.querySelector('.column')?.classList.add('wide');
  }
}

// ======================================================================= Sprint

function runSprint() {
  const items = pool();
  const st = deckState(P.key);
  const usable = items.filter((it) => wrongAnswers(it, items, { n: 1 }).length);
  if (usable.length < 2) { stage(emptyNote('Sprint needs cards with at least two different answers.')); foot(); return; }
  setProgress(0);
  stage(h('div', { class: 'done intro' },
    h('div', { class: 'done-mark' }, icon('bolt', 22)),
    h('h2', {}, 'Sprint'),
    h('p', { class: 'muted' }, '60 seconds. Pick the right answer (1–4). Three in a row doubles your points, six triples them, ten quadruples them. A miss costs 3 seconds and your streak.'),
    st.best.sprint ? h('p', { class: 'small' }, 'Best score: ', h('b', { class: 'num' }, st.best.sprint.toLocaleString())) : null));
  const go = h('button', { class: 'btn primary lg', type: 'button', onclick: play }, 'Go', h('kbd', { class: 'on-accent' }, 'Enter'));
  foot(go);
  P.onKey = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go.click(); return true; } return false; };

  function play() {
    const pr = store.prefs;
    let score = 0, streak = 0, best = 0, right = 0, wrong = 0, deck = [];
    const missed = [];
    let end = performance.now() + SPRINT_MS, shownAt = 0, cur = null, locked = false;
    const hud = h('div', { class: 'sprint-hud' });
    const timeEl = h('div', { class: 'sprint-time num' });
    const paintHud = () => hud.replaceChildren(
      h('div', { class: 'hud-cell' }, h('b', { class: 'num' }, score.toLocaleString()), h('span', {}, 'Points')),
      h('div', { class: 'hud-cell mult m' + multiplier(streak) }, h('b', { class: 'num' }, `×${multiplier(streak)}`), h('span', {}, `Streak ${streak}`)),
      timeEl);
    const tick = () => {
      const left = Math.max(0, end - performance.now());
      timeEl.replaceChildren(h('b', { class: 'num' }, Math.ceil(left / 1000)), h('span', {}, 'Seconds'));
      timeEl.classList.toggle('low', left < 10_000);
      setProgress(1 - left / SPRINT_MS);
      if (left <= 0) finish();
    };
    const next = () => {
      if (!deck.length) deck = shuffle(usable);
      const it = oriented(deck.pop(), pr.direction);
      const { options, correct } = choices(it, items);
      cur = { it, options, correct };
      shownAt = performance.now();
      locked = false;
      const btns = options.map((o, i) => h('button', { class: 'opt', type: 'button', onclick: () => pick(i) }, h('kbd', {}, i + 1), h('span', {}, o)));
      cur.btns = btns;
      paintHud();
      tick();
      stage(hud, h('article', { class: 'p-card sprint-card' }, h('div', { class: 'p-q', html: promptOf(it) })), h('div', { class: 'opts' }, btns));
      foot();
    };
    const pick = (i) => {
      if (locked || !cur) return;
      locked = true;
      const ok = i === cur.correct;
      cur.btns[cur.correct].classList.add('right');
      if (!ok) cur.btns[i]?.classList.add('wrong');
      if (ok) { streak++; right++; score += sprintPoints(streak, performance.now() - shownAt); best = Math.max(best, streak); } else { streak = 0; wrong++; end -= SPRINT_MISS_MS; missed.push(cur.it); P.el.stage.querySelector('.p-card')?.classList.add('shake'); }
      paintHud(); tick();
      setTimeout(() => { if (P && P.timer) next(); }, ok ? 220 : 650);
    };
    const finish = () => {
      if (!P?.timer) return;
      clearInterval(P.timer);
      P.timer = 0;
      locked = true;
      const k = keepBest(st.best.sprint, score, false);
      st.best.sprint = k.best;
      touch(P.key);
      setProgress(1);
      stage(h('div', { class: 'done' },
        h('div', { class: 'done-mark big' }, icon('bolt', 22)),
        h('h2', { class: 'num' }, `${score.toLocaleString()} points`),
        h('p', { class: k.record ? 'good' : 'muted' }, k.record ? 'New high score!' : k.first ? 'First score set.' : `Best: ${k.best.toLocaleString()}`),
        h('div', { class: 'summary' },
          h('div', { class: 'sum-cell' }, h('b', { class: 'num good' }, right), h('span', {}, 'Right')),
          h('div', { class: 'sum-cell' }, h('b', { class: 'num bad' }, wrong), h('span', {}, 'Missed')),
          h('div', { class: 'sum-cell' }, h('b', { class: 'num' }, best), h('span', {}, 'Best streak')))),
      missed.length ? h('ul', { class: 'round-list' }, [...new Map(missed.map((m) => [m.id, m])).values()].map((m) => h('li', { class: 'miss' },
        h('span', { class: 'rl-mark' }, icon('x', 14)), h('span', { class: 'rl-q', html: promptOf(m) }), h('span', { class: 'rl-a', html: answerOf(m) }), m.card ? h('button', { class: 'btn ghost sm p-teach', type: 'button', onclick: () => teach(m) }, icon('play', 12), 'Teach') : null))) : null);
      const again = h('button', { class: 'btn primary lg', type: 'button', onclick: play }, 'Play again', h('kbd', { class: 'on-accent' }, 'Enter'));
      foot(again);
      P.onKey = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); again.click(); return true; } return false; };
    };
    clearInterval(P.timer);
    P.timer = setInterval(tick, 100);
    P.onKey = (e) => { const n = +e.key; if (cur && n >= 1 && n <= cur.options.length) { e.preventDefault(); pick(n - 1); return true; } return false; };
    next();
  }
}
