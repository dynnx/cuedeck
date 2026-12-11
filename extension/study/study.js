// CueDeck study page: decks, a deck's overview and card browser, and FSRS study sessions that
// schedule exactly like the iPhone app (lib/fsrs.js, lib/studyqueue.js) and keep progress in
// chrome.storage.local (lib/reviews.js) for sync.
//
// Routes (location.hash):  ''  decks  ·  #deck=<setId>  one deck  ·  #study=<setId|all>  study
//   ·  #practice=<setId|all>&mode=<mode>  practice (./practice.js: Learn, Test, Match, …)
import { getAllSets, getSet, putSet, deleteSet, changeListeners } from '../lib/db.js';
import { activeExam, daysLeft, newLimit, clampDue, dueForTest, readiness, weakest, recallAt, testTime, examLabel } from '../lib/exam.js';
import { loadSettings, saveSettings } from '../lib/settings.js';
import { sanitizeHtml } from '../lib/util.js';
import { Scheduler, Rating, RATINGS, RATING_TITLES, label as ivlLabel, State } from '../lib/fsrs.js';
import { deckFromSet, plan, nextCard, queueOf, studyCards, cardStage, progress, nextDue, dayKey, dayBounds, LEARN_AHEAD } from '../lib/studyqueue.js';
import {
  getReviews, commitAnswer, undoLast, getUndo, clearUndo, getDayLog, getHistory, getStudySettings, saveStudySettings, KEYS, reviewListeners,
  getExams, setExam,
} from '../lib/reviews.js';
import { h, icon, plural } from './dom.js';
import { renderFace, plainSides, promptHtml, answerHtml, capabilities } from './render.js';
import { answerTime, sessionSummary } from './summary.js';
import { CHANGE_KEY, editProblem, applyEdit, removeCard, restoreCard } from './edit.js';
import { renameSet, renameNote, NAME_MAX } from '../lib/deck-name.js';
import { MODES, startPractice, stopPractice, practicing, practiceKey, practiceStats, loadPractice } from './practice.js';
import { openLesson, lessonOpen, lessonsAhead, stopLessonsAhead } from './lesson.js';

const $ = (s) => document.querySelector(s);
const main = $('#main');
const bar = $('#bar');
const DAY = 86_400_000;

const app = {
  decks: [], reviews: {}, log: null, settings: null, design: {}, history: {}, exams: {},
  view: null, // 'decks' | 'deck' | 'study' | 'practice'
};

// ======================================================================= data

async function load() {
  const [sets, reviews, log, settings, history, ext, , exams] = await Promise.all([
    getAllSets().catch(() => []), getReviews(), getDayLog(), getStudySettings(), getHistory(), loadSettings().catch(() => null), loadPractice(), getExams(),
  ]);
  app.exams = exams;
  app.decks = sets.map(deckFromSet).filter((d) => d.cards.length).sort((a, b) => (b.updated || 0) - (a.updated || 0));
  app.reviews = reviews;
  app.log = log;
  app.settings = settings;
  app.history = history;
  app.design = ext?.design || {};
  app.ankiDeck = ext?.anki?.deck; // the Anki deck name template, for renames (lib/deck-name.js)
  applyTheme(ext?.ui?.theme);
}

// Light or dark: shared with the side panel and settings page (settings.ui.theme: auto | light | dark).
function applyTheme(theme = 'auto') {
  document.documentElement.dataset.theme = ['light', 'dark'].includes(theme) ? theme : 'auto';
  for (const b of document.querySelectorAll('.theme-btn')) paintThemeBtn(b);
}
const isDark = () => {
  const t = document.documentElement.dataset.theme;
  return t === 'dark' || (t !== 'light' && matchMedia('(prefers-color-scheme: dark)').matches);
};
async function setTheme(theme) {
  applyTheme(theme);
  try {
    const s = await loadSettings();
    s.ui = { ...(s.ui || {}), theme };
    await saveSettings(s);
  } catch { /* the page still shows it; it just isn't kept */ }
}
// The sun/moon button: shows what a click switches to.
function themeBtn() {
  const b = h('button', { class: 'btn ghost icon-only theme-btn', type: 'button', onclick: () => setTheme(isDark() ? 'light' : 'dark') });
  paintThemeBtn(b);
  return b;
}
function paintThemeBtn(b) {
  const dark = isDark();
  const label = dark ? 'Switch to light' : 'Switch to dark';
  b.replaceChildren(icon(dark ? 'sun' : 'moon'));
  b.setAttribute('aria-label', label);
  b.title = label;
}
matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', () => applyTheme(document.documentElement.dataset.theme));

const examOf = (deckId, now = Date.now()) => activeExam(app.exams[deckId], now);
/** The deck's new-card limit today: higher with a test date, so every card is seen in time. */
function newPerDayFor(d, now = Date.now()) {
  const ex = examOf(d.id, now);
  if (!ex) return app.settings.newPerDay;
  const unseen = studyCards(d).filter((c) => (app.reviews[c.id]?.state ?? State.new) === State.new).length;
  return newLimit(ex, { unseen, seenToday: app.log?.newSeen?.[d.id] || 0, base: app.settings.newPerDay }, now);
}
const limits = (now = Date.now()) => {
  const perDeck = {};
  for (const d of app.decks) if (examOf(d.id, now)) perDeck[d.id] = { newPerDay: newPerDayFor(d, now) };
  return { newPerDay: app.settings.newPerDay, reviewsPerDay: app.settings.reviewsPerDay, perDeck };
};
const deckById = (id) => app.decks.find((d) => d.id === id) || null;
/** The reviews with each test date applied (cards scheduled past it come due the day before). */
function reviewsForPlan(decks, now) {
  let r = app.reviews;
  for (const d of decks) { const ex = examOf(d.id, now); if (ex) r = dueForTest(r, studyCards(d).map((c) => c.id), ex, now); }
  return r;
}
const planFor = (decks, now = Date.now()) => plan({ decks, reviews: reviewsForPlan(decks, now), log: app.log, limits: limits(now), now });

// ======================================================================= formatting

const fmtTime = (ms) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const fmtDate = (ms) => new Date(ms).toLocaleDateString([], { month: 'short', day: 'numeric' });

/** "in 10m", "today, 3:40 PM", "tomorrow", "in 5 days", "Mar 4" */
function dueText(due, now = Date.now()) {
  if (due <= now) return 'Now';
  const { end } = dayBounds(now);
  if (due - now < 3_600_000) return `In ${Math.max(1, Math.round((due - now) / 60_000))}m`;
  if (due < end) return `Today, ${fmtTime(due)}`;
  if (due < end + DAY) return 'Tomorrow';
  const days = Math.round((due - now) / DAY);
  if (days < 7) return `In ${days} days`;
  return fmtDate(due) + (new Date(due).getFullYear() !== new Date(now).getFullYear() ? `, ${new Date(due).getFullYear()}` : '');
}

function nextDueLine(decks, now = Date.now()) {
  const t = nextDue(decks, app.reviews, now);
  if (t === null) return null;
  const { end } = dayBounds(now);
  // How many come due by the end of that study day.
  const dayEnd = t < end ? end : dayBounds(t).end;
  let n = 0;
  for (const d of decks) for (const c of studyCards(d)) { const r = app.reviews[c.id]; if (r && r.state !== State.new && r.due > now && r.due < dayEnd) n++; }
  const when = t < end ? `today at ${fmtTime(t)}` : t < end + DAY ? 'tomorrow' : `on ${new Date(t).toLocaleDateString([], { weekday: 'long', month: 'short', day: 'numeric' })}`;
  return `Next: ${plural(n, 'card')} due ${when}.`;
}

// ======================================================================= top bar

function topBar(...right) {
  bar.replaceChildren(
    h('a', { class: 'brand', href: '#', 'aria-label': 'CueDeck study, all decks' },
      h('img', { src: '../icons/48.png', width: 22, height: 22, alt: '' }), h('span', {}, 'CueDeck'), h('span', { class: 'brand-sub' }, 'Study')),
    h('div', { class: 'bar-right' }, ...right, themeBtn(),
      h('button', { class: 'btn ghost', type: 'button', onclick: openSettings, 'aria-label': 'Study settings' }, icon('gear'), h('span', { class: 'lbl' }, 'Settings'))));
}

function countTrio(counts, { big = false, current = null } = {}) {
  const cell = (k, n, name) => h('div', { class: `ct ct-${k}${current === k ? ' on' : ''}${n ? '' : ' zero'}`, title: name },
    h('span', { class: 'ct-n num' }, n), big ? h('span', { class: 'ct-l' }, name) : null);
  return h('div', { class: 'trio' + (big ? ' big' : ''), role: 'group', 'aria-label': `${counts.new} new, ${counts.learn} learning, ${counts.review} due` },
    cell('new', counts.new, 'New'), cell('learn', counts.learn, 'Learning'), cell('review', counts.review, 'Due'));
}

// ======================================================================= decks screen

function renderDecks() {
  stopLessonsAhead(); app.aheadFor = null;
  app.view = 'decks';
  document.title = 'Study · CueDeck';
  topBar();
  const now = Date.now();
  const all = planFor(app.decks, now);
  const total = all.counts.new + all.counts.learn + all.counts.review;

  if (!app.decks.length) {
    main.replaceChildren(h('section', { class: 'page' },
      h('header', { class: 'page-head' }, h('h1', {}, 'Study')),
      h('div', { class: 'panel empty' },
        h('h2', {}, 'No decks yet'),
        h('p', { class: 'muted' }, 'Make cards from a video in the CueDeck side panel. Every set in your library shows up here as a deck to study.'))));
    return;
  }

  const todayAnswers = app.history[dayKey(now)] || 0;
  const startAll = h('button', { class: 'btn primary lg', type: 'button', disabled: total === 0, onclick: () => go('#study=all') },
    'Study all', h('kbd', { class: 'on-accent' }, 'Enter'));

  const today = h('section', { class: 'panel today', 'aria-label': 'Today' },
    h('div', { class: 'today-main' },
      h('div', { class: 'today-text' },
        h('h2', { class: 'section-title' }, 'Today'),
        h('p', { class: 'today-lead' }, total
          ? h('span', {}, h('b', { class: 'num' }, total), ` ${total === 1 ? 'card' : 'cards'} to study`)
          : h('span', {}, 'Nothing due right now')),
        h('p', { class: 'muted small' }, todayAnswers
          ? `${plural(todayAnswers, 'answer')} so far today.`
          : (nextDueLine(app.decks, now) || 'Start with a few new cards.'))),
      countTrio(all.counts, { big: true }),
      h('div', { class: 'today-go' }, startAll)));

  // Deck table
  const rows = app.decks.map((d) => {
    const p = planFor([d], now);
    const open = () => go('#deck=' + encodeURIComponent(d.id));
    const n = studyCards(d).length;
    const cell = (k, v) => h('td', { class: `n ${v ? 'ct-' + k : 'zero'}` }, h('span', { class: 'num' }, v));
    return h('tr', { onclick: (e) => { if (!e.target.closest('a,button')) open(); } },
      h('td', { class: 'deck-cell' },
        h('button', { class: 'deck-link', type: 'button', onclick: open },
          h('span', { class: 'deck-name' }, d.title),
          h('span', { class: 'deck-sub' }, [d.source.channel, plural(n, 'card')].filter(Boolean).join(' · '),
            examOf(d.id, now) ? h('span', { class: 'exam-badge' + (daysLeft(app.exams[d.id], now) <= 1 ? ' soon' : '') }, icon('calendar', 12), examLabel(app.exams[d.id], now)) : null))),
      cell('new', p.counts.new), cell('learn', p.counts.learn), cell('review', p.counts.review),
      h('td', { class: 'go' }, icon('chevron', 14)));
  });
  const table = h('section', { class: 'panel flush' },
    h('div', { class: 'panel-head' }, h('h2', { class: 'section-title' }, 'Decks'), h('span', { class: 'muted small num' }, plural(app.decks.length, 'deck'))),
    h('table', { class: 'decks' },
      h('thead', {}, h('tr', {},
        h('th', { scope: 'col' }, 'Deck'), h('th', { scope: 'col', class: 'n' }, 'New'), h('th', { scope: 'col', class: 'n' }, 'Learning'),
        h('th', { scope: 'col', class: 'n' }, 'Due'), h('th', { scope: 'col', class: 'go', 'aria-label': 'Open' }))),
      h('tbody', {}, rows)));

  main.replaceChildren(h('section', { class: 'page' },
    h('header', { class: 'page-head' }, h('h1', {}, 'Study')),
    today, practicePanel('all', app.decks, 'Practice all decks'), table, activity(now)));
}

/** 30-day bars of answers per study day, and the next-due line. */
function activity(now) {
  const days = [];
  const lastByDay = {};
  for (const r of Object.values(app.reviews)) if (r.last > 0) { const k = dayKey(r.last); lastByDay[k] = (lastByDay[k] || 0) + 1; }
  for (let i = 29; i >= 0; i--) {
    const t = now - i * DAY;
    const k = dayKey(t);
    // This browser's answers; reviews done on the phone show at least as the cards they touched.
    days.push({ k, t, n: Math.max(app.history[k] || 0, lastByDay[k] || 0) });
  }
  const max = Math.max(1, ...days.map((d) => d.n));
  const sum = days.reduce((a, d) => a + d.n, 0);
  const active = days.filter((d) => d.n).length;
  let streak = 0;
  for (let i = days.length - 1; i >= 0; i--) { if (days[i].n) streak++; else if (i === days.length - 1) continue; else break; }
  const pr = progress(app.decks, app.reviews);
  const bars = h('div', { class: 'bars', role: 'img', 'aria-label': `${sum} answers in the last 30 days, on ${active} days` },
    days.map((d, i) => h('div', { class: 'bar' + (d.n ? '' : ' empty') + (i === days.length - 1 ? ' today' : ''), title: `${new Date(d.t - 4 * 3_600_000).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })}: ${plural(d.n, 'answer')}` },
      h('span', { style: { height: d.n ? `${Math.max(8, (d.n / max) * 100)}%` : '' } }))));
  const nd = nextDueLine(app.decks, now);
  return h('section', { class: 'panel activity', 'aria-label': 'Activity' },
    h('div', { class: 'panel-head' }, h('h2', { class: 'section-title' }, 'Last 30 days'),
      h('span', { class: 'muted small num' }, sum ? `${plural(sum, 'answer')} · ${plural(active, 'day')}${streak > 1 ? ` · ${streak}-day streak` : ''}` : 'No reviews yet')),
    bars,
    h('div', { class: 'axis small muted' }, h('span', {}, fmtDate(days[0].t - 4 * 3_600_000)), h('span', {}, 'Today')),
    h('div', { class: 'stats-row' },
      stat(pr.total, 'Cards'), stat(pr.new, 'Not seen'), stat(pr.learning, 'Learning'), stat(pr.young, 'Young'), stat(pr.mature, 'Mature')),
    nd ? h('p', { class: 'muted small next-line' }, nd) : null);
}

const stat = (n, l) => h('div', { class: 'stat' }, h('b', { class: 'num' }, n), h('span', {}, l));

// ======================================================================= deck screen

function renderDeck(id) {
  const d = deckById(id);
  if (!d) { go('#', true); return; }
  if (app.view !== 'deck' || app.aheadFor !== d.id) { app.aheadFor = d.id; makeLessonsAhead(d); }
  app.view = 'deck';
  document.title = `${d.title} · CueDeck`;
  topBar(h('button', { class: 'btn ghost danger', type: 'button', onclick: () => confirmRemoveDeck(d), 'aria-label': `Remove the deck ${d.title}` },
    icon('trash'), h('span', { class: 'lbl' }, 'Remove deck')));
  const now = Date.now();
  const p = planFor([d], now);
  const total = p.counts.new + p.counts.learn + p.counts.review;
  const cards = studyCards(d);
  const pr = progress([d], app.reviews);
  const link = d.source.videoId ? `https://www.youtube.com/watch?v=${encodeURIComponent(d.source.videoId)}` : (/^https?:/.test(d.source.url) ? d.source.url : null);

  const start = h('button', { class: 'btn primary lg', type: 'button', disabled: total === 0, onclick: () => go('#study=' + encodeURIComponent(d.id)) },
    'Study now', h('kbd', { class: 'on-accent' }, 'Enter'));

  const head = h('header', { class: 'page-head deck-head' },
    h('a', { class: 'crumb', href: '#' }, icon('back', 14), 'All decks'),
    h('div', { class: 'deck-title' }, h('h1', {}, d.title),
      h('button', { class: 'btn ghost icon-only', id: 'deck-rename', type: 'button', onclick: () => openRename(d), 'aria-label': 'Rename deck', title: 'Rename deck' }, icon('pencil'))),
    h('p', { class: 'muted meta' },
      [d.source.channel, plural(d.cards.length, 'note') + (cards.length !== d.cards.length ? ` · ${plural(cards.length, 'card')}` : '')].filter(Boolean).join(' · '),
      link ? h('a', { class: 'ext', href: link, target: '_blank', rel: 'noopener noreferrer' }, d.source.kind === 'import' ? `Open on ${d.source.site || 'the web'}` : d.source.kind === 'page' ? 'Open the page' : 'Open the video', icon('external', 12)) : null));

  const nd = nextDueLine([d], now);
  const overview = h('section', { class: 'panel today' },
    h('div', { class: 'today-main' },
      h('div', { class: 'today-text' },
        h('h2', { class: 'section-title' }, 'Today'),
        h('p', { class: 'today-lead' }, total ? h('span', {}, h('b', { class: 'num' }, total), ` ${total === 1 ? 'card' : 'cards'} to study`) : h('span', {}, 'Nothing due right now')),
        h('p', { class: 'muted small' }, total ? `Up to ${newPerDayFor(d, now)} new and ${app.settings.reviewsPerDay} reviews a day${examOf(d.id, now) ? ', for your test' : ''}.` : (nd || 'All caught up.'))),
      countTrio(p.counts, { big: true }),
      h('div', { class: 'today-go' }, start)));

  // Progress: Not seen / Learning / Young / Mature
  const seg = (k, n, name) => (n ? h('span', { class: `seg-${k}`, style: { flexGrow: n }, title: `${name}: ${n}` }) : null);
  const leg = (k, n, name) => h('div', { class: 'leg' }, h('span', { class: 'leg-name' }, h('span', { class: `sw seg-${k}` }), name),
    h('span', { class: 'leg-val' }, h('b', { class: 'num' }, n), h('span', { class: 'pct num' }, pr.total ? `${Math.round((n / pr.total) * 100)}%` : '')));
  const prog = h('section', { class: 'panel', 'aria-label': 'Progress' },
    h('div', { class: 'panel-head' }, h('h2', { class: 'section-title' }, 'Progress'), h('span', { class: 'muted small' }, 'Mature means an interval of 21 days or more')),
    h('div', { class: 'stack', role: 'img', 'aria-label': `${pr.new} not seen, ${pr.learning} learning, ${pr.young} young, ${pr.mature} mature` },
      seg('new', pr.new, 'Not seen'), seg('learn', pr.learning, 'Learning'), seg('young', pr.young, 'Young'), seg('mature', pr.mature, 'Mature')),
    h('div', { class: 'legend' }, leg('new', pr.new, 'Not seen'), leg('learn', pr.learning, 'Learning'), leg('young', pr.young, 'Young'), leg('mature', pr.mature, 'Mature')));

  // Card browser
  const search = h('input', { type: 'search', class: 'search-input', placeholder: 'Search cards', 'aria-label': 'Search cards', spellcheck: 'false' });
  const tbody = h('tbody');
  const countEl = h('span', { class: 'muted small num count' });
  const rows = cards.map((sc) => {
    const r = app.reviews[sc.id];
    const plain = plainSides(sc);
    const stage = cardStage(r);
    const ivl = r && r.state === State.review && r.last ? ivlLabel(r.due - r.last) : '';
    const status = { new: 'New', learning: r?.state === State.relearning ? 'Relearning' : 'Learning', young: 'Young', mature: 'Mature' }[stage];
    const tr = h('tr', { tabindex: '0', 'aria-label': `Preview: ${plain.prompt.slice(0, 80)}`,
      onclick: () => previewCard(sc, d), onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); previewCard(sc, d); } } },
      h('td', { class: 'pr' }, h('div', { class: 'clip', html: promptHtml(sc) }), sc.card.type === 'reversed' && sc.ord === 1 ? h('span', { class: 'tag-rev' }, 'Reverse') : null),
      h('td', { class: 'an' }, h('div', { class: 'clip muted', html: answerHtml(sc) })),
      h('td', { class: 'st' }, h('span', { class: `pill st-${stage}` }, status), ivl ? h('span', { class: 'ivl num' }, ivl) : null),
      h('td', { class: 'du num' }, !r || r.state === State.new ? h('span', { class: 'faint' }, '—') : dueText(r.due, now)));
    return { tr, text: (plain.prompt + ' ' + plain.answer + ' ' + (sc.card.tags || []).join(' ') + ' ' + (sc.card.extra || '')).toLowerCase() };
  });
  const filter = () => {
    const q = search.value.trim().toLowerCase();
    const shown = rows.filter((x) => !q || q.split(/\s+/).every((w) => x.text.includes(w)));
    tbody.replaceChildren(...(shown.length ? shown.map((x) => x.tr) : [h('tr', { class: 'none' }, h('td', { colspan: 4 }, 'No cards match.'))]));
    countEl.textContent = q ? `${shown.length} of ${rows.length}` : plural(rows.length, 'card');
  };
  search.addEventListener('input', filter);
  search.addEventListener('keydown', (e) => { if (e.key === 'Escape' && search.value) { e.stopPropagation(); search.value = ''; filter(); } });
  filter();
  const browser = h('section', { class: 'panel flush', 'aria-label': 'Cards' },
    h('div', { class: 'panel-head' }, h('h2', { class: 'section-title' }, 'Cards'), countEl,
      h('label', { class: 'search' }, icon('search', 14), search)),
    h('div', { class: 'table-wrap' }, h('table', { class: 'cards' },
      h('colgroup', {}, h('col', { class: 'c-pr' }), h('col', { class: 'c-an' }), h('col', { class: 'c-st' }), h('col', { class: 'c-du' })),
      h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, 'Prompt'), h('th', { scope: 'col' }, 'Answer'), h('th', { scope: 'col' }, 'Status'), h('th', { scope: 'col' }, 'Due'))),
      tbody)));

  main.replaceChildren(h('section', { class: 'page' }, head, overview, examPanel(d, now), practicePanel(d.id, [d]), prog, browser));
}

const WEAK_N = 20;

/** A deck's test date: set one, or see the countdown, how ready you are and the weakest cards. */
function examPanel(d, now) {
  const ex = app.exams[d.id];
  const n = daysLeft(ex, now);
  const ids = studyCards(d).map((c) => c.id);
  const picker = (value = '') => {
    const input = h('input', { type: 'date', id: 'exam-day', class: 'exam-input', value, min: new Date(now - 4 * 3_600_000).toLocaleDateString('en-CA'), 'aria-label': 'Test date' });
    const save = h('button', { class: 'btn primary', type: 'button', onclick: async () => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(input.value)) { input.focus(); return; }
      app.exams = await setExam(d.id, input.value);
      toast(`Test date set. ${examLabel(app.exams[d.id], Date.now())}.`);
      renderDeck(d.id);
    } }, 'Save');
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); save.click(); } });
    return h('div', { class: 'exam-pick' }, input, save);
  };
  if (!ex?.day || n < 0) {
    const open = h('button', { class: 'btn', type: 'button', id: 'exam-set', onclick: () => {
      row.replaceChildren(picker());
      row.querySelector('input').focus();
    } }, icon('calendar', 14), 'Set a test date');
    const row = h('div', { class: 'exam-row' }, open);
    return h('section', { class: 'panel exam-panel empty-exam', 'aria-label': 'Test date' },
      h('div', { class: 'exam-intro' },
        h('div', {}, h('h2', { class: 'section-title' }, 'Have a test coming up?'),
          h('p', { class: 'muted small' }, n < 0 ? `Your test on ${ex.day} has passed. Set a new date to plan for the next one.` : 'Set the date and CueDeck plans each day: every card seen in time, a last review the day before, and how ready you are.')),
        row));
  }
  const rd = readiness(ids, app.reviews, ex);
  const perDay = newPerDayFor(d, now);
  // Studied cards you'd likely miss on the day (under 90%); unseen ones are counted in the plan line.
  const weak = weakest(ids, app.reviews, ex, ids.length).filter((id) => { const r = app.reviews[id]; return r && r.state !== State.new && recallAt(r, testTime(ex)) < 0.9; })
    .slice(0, 5).map((id) => studyCards(d).find((c) => c.id === id)).filter(Boolean);
  const when = new Date(...ex.day.split('-').map((v, i) => (i === 1 ? +v - 1 : +v))).toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' });
  const plan = rd.unseen
    ? `${plural(rd.unseen, 'card')} not seen yet: ${perDay} new a day ${n > 2 ? 'gets you through them two days early' : 'until the test'}.`
    : n <= 1 ? 'Every card seen. Today, go over the weakest ones.' : 'Every card seen. Keep up with what\'s due and you\'re set.';
  const ring = h('div', { class: 'exam-ring', role: 'img', 'aria-label': `${rd.pct}% ready`, style: { '--p': rd.pct } },
    h('b', { class: 'num' }, `${rd.pct}%`), h('span', {}, 'ready'));
  const change = h('button', { class: 'btn ghost', type: 'button', 'aria-label': 'Change the test date', onclick: () => {
    head.querySelector('.exam-actions').replaceChildren(picker(ex.day));
    head.querySelector('input').focus();
  } }, icon('pencil', 14), 'Change');
  const remove = h('button', { class: 'btn ghost', type: 'button', 'aria-label': 'Remove the test date', onclick: async () => {
    app.exams = await setExam(d.id, '');
    toast('Test date removed.');
    renderDeck(d.id);
  } }, icon('x', 14), 'Remove');
  const head = h('div', { class: 'exam-head' },
    h('div', {}, h('h2', { class: 'section-title' }, icon('calendar', 14), ' ', examLabel(ex, now)), h('p', { class: 'muted small' }, when)),
    h('div', { class: 'exam-actions' }, change, remove));
  const final = h('a', { class: 'btn' + (n <= 1 ? ' primary' : ''), id: 'exam-final', href: `#practice=${encodeURIComponent(d.id)}&mode=test&weak=1` },
    icon('test', 14), n <= 1 ? 'Final review: test your weakest cards' : 'Practice test on your weakest cards');
  const list = h('ol', { class: 'exam-weak' }, weak.map((sc) => {
    const r = app.reviews[sc.id];
    const plain = plainSides(sc);
    return h('li', {},
      h('span', { class: 'clip', html: promptHtml(sc) }),
      h('span', { class: 'muted small num' }, !r || r.state === State.new ? 'Not seen' : `${r.lapses ? plural(r.lapses, 'miss', 'misses') + ' · ' : ''}${dueText(r.due, now)}`),
      h('button', { class: 'btn ghost sm', type: 'button', onclick: () => teachCard(sc), 'aria-label': `Teach me: ${plain.prompt.slice(0, 60)}` }, icon('play', 12), 'Teach me'));
  }));
  return h('section', { class: 'panel exam-panel' + (n <= 1 ? ' soon' : ''), 'aria-label': 'Test date' },
    head,
    h('div', { class: 'exam-body' }, ring,
      h('div', { class: 'exam-text' },
        h('p', { class: 'exam-lead' }, plan),
        h('p', { class: 'muted small' }, 'Ready is the share of cards you\'d likely recall on test day, from your answers so far. No card is scheduled after the day before the test.'),
        final)),
    weak.length ? h('div', { class: 'exam-weak-wrap' }, h('h3', { class: 'small muted' }, 'Most likely to slip'), list) : null);
}

/** Six practice modes as tiles, each with its own figure (Learn progress, best times). */
function practicePanel(key, decks, title = 'Practice') {
  const st = practiceStats(key, decks);
  if (!st.items) return null;
  const figure = {
    flashcards: `${plural(st.items, 'card')}${st.starred ? ` · ${st.starred} starred` : ''}`,
    learn: st.learnPct ? `${st.learnPct}% learned` : 'Not started',
    write: 'Type every answer',
    test: 'Graded practice test',
    match: st.match ? `Best ${(st.match / 1000).toFixed(1)}s` : 'No time yet',
    sprint: st.sprint ? `Best ${st.sprint.toLocaleString()}` : 'No score yet',
    lesson: 'Animated, read aloud',
  };
  const tiles = MODES.map((m, i) => h('a', { class: `mode-tile mt-${m.id}`, href: `#practice=${encodeURIComponent(key)}&mode=${m.id}`, title: m.blurb },
    h('span', { class: 'mt-icon' }, icon(m.icon, 18)),
    h('span', { class: 'mt-text' }, h('span', { class: 'mt-name' }, m.name), h('span', { class: 'mt-fig' }, figure[m.id])),
    m.id === 'learn' && st.learnPct ? h('span', { class: 'mt-meter', 'aria-hidden': 'true' }, h('span', { style: { width: `${st.learnPct}%` } })) : null));
  return h('section', { class: 'panel practice-panel', 'aria-label': title },
    h('div', { class: 'panel-head' }, h('h2', { class: 'section-title' }, title), h('span', { class: 'muted small' }, 'Quiz yourself. Doesn\'t change when cards are due.')),
    h('div', { class: 'mode-grid' }, tiles));
}

function previewCard(sc, deck) {
  const dlg = h('dialog', { class: 'sheet preview', 'aria-label': 'Card preview' });
  const close = () => dlg.close();
  dlg.append(
    h('div', { class: 'sheet-head' }, h('h2', {}, 'Preview'), h('button', { class: 'btn ghost icon-only', type: 'button', onclick: close, 'aria-label': 'Close' }, icon('x'))),
    h('div', { class: 'preview-body' },
      h('div', { class: 'preview-side' }, h('div', { class: 'side-label' }, 'Front'), renderFace(sc, 'front', { deck, design: { ...app.design, hintButton: false } })),
      h('div', { class: 'preview-side' }, h('div', { class: 'side-label' }, 'Back'), renderFace(sc, 'back', { deck, design: app.design }))));
  dlg.addEventListener('close', () => dlg.remove());
  dlg.addEventListener('click', (e) => { if (e.target === dlg) close(); });
  document.body.append(dlg);
  dlg.showModal();
}

/** Ask, then remove a whole deck from the library (sync tells the iPhone to drop it too). */
function confirmRemoveDeck(d) {
  if (document.querySelector('dialog[open]')) return;
  const dlg = h('dialog', { class: 'sheet confirm', 'aria-labelledby': 'rm-title' });
  const close = () => dlg.close();
  const ok = h('button', { class: 'btn danger', type: 'submit' }, icon('trash'), 'Remove deck');
  dlg.append(h('form', { method: 'dialog', onsubmit: async (e) => {
    e.preventDefault();
    close();
    try {
      await deleteSet(d.id);
      app.decks = app.decks.filter((x) => x.id !== d.id);
      toast('Deck removed');
      go('#', true);
    } catch (err) { console.warn(err); toast('Could not remove the deck'); }
  } },
    h('div', { class: 'sheet-head' }, h('h2', { id: 'rm-title' }, 'Remove this deck?'), h('button', { class: 'btn ghost icon-only', type: 'button', onclick: close, 'aria-label': 'Close' }, icon('x'))),
    h('div', { class: 'sheet-body' },
      h('p', { class: 'del-prompt' }, h('b', {}, d.title)),
      h('p', { class: 'muted small' }, `All ${plural(d.cards.length, 'card')} and their progress are removed from your library. Your iPhone drops the deck on the next sync. This can't be undone.`)),
    h('div', { class: 'sheet-foot' },
      h('button', { class: 'btn', type: 'button', onclick: close }, 'Cancel'), ok)));
  dlg.addEventListener('close', () => dlg.remove());
  dlg.addEventListener('click', (e) => { if (e.target === dlg) close(); });
  document.body.append(dlg);
  dlg.showModal();
  ok.focus();
}

/** Rename the deck. Empty goes back to the source's title; the iPhone gets it on the next sync. */
async function openRename(d) {
  if (document.querySelector('dialog[open]')) return;
  const set = await getSet(d.id).catch(() => null);
  if (!set) return;
  const original = set.source?.title || 'Untitled';
  const word = { youtube: 'video', video: 'video', pdf: 'PDF', page: 'page' }[set.source?.kind] || 'original';
  const input = h('input', { type: 'text', id: 'rn-name', class: 'rn-input', value: set.name || original, placeholder: original, maxlength: NAME_MAX, autocomplete: 'off', 'aria-describedby': 'rn-help rn-anki' });
  const dlg = h('dialog', { class: 'sheet rename', 'aria-labelledby': 'rn-title' });
  const close = () => dlg.close();
  let raw = null;
  dlg.append(h('form', { method: 'dialog', onsubmit: (e) => { e.preventDefault(); raw = input.value; close(); } },
    h('div', { class: 'sheet-head' }, h('h2', { id: 'rn-title' }, 'Rename deck'), h('button', { class: 'btn ghost icon-only', type: 'button', onclick: close, 'aria-label': 'Close' }, icon('x'))),
    h('div', { class: 'sheet-body' },
      h('label', { class: 'edit-label', for: 'rn-name' }, 'Deck name'), input,
      h('p', { class: 'muted small', id: 'rn-help' }, `Leave it empty to use the ${word} title, "${original}".`),
      h('p', { class: 'muted small', id: 'rn-anki' }, renameNote(set, app.ankiDeck))),
    h('div', { class: 'sheet-foot' },
      h('button', { class: 'btn', type: 'button', onclick: close }, 'Cancel'),
      h('button', { class: 'btn primary', type: 'submit' }, 'Rename'))));
  dlg.addEventListener('close', async () => {
    dlg.remove();
    if (raw !== null) await saveRename(d.id, raw);
    document.getElementById('deck-rename')?.focus();
  });
  dlg.addEventListener('click', (e) => { if (e.target === dlg) close(); });
  document.body.append(dlg);
  dlg.showModal();
  input.focus();
  input.select();
}

async function saveRename(id, raw) {
  try {
    const set = await getSet(id);
    if (!set) return;
    const r = renameSet(set, raw, { template: app.ankiDeck });
    if (!r.changed) return;
    await putSet(r.set);
    // The side panel open on this set takes the name too, so its next save keeps it.
    chrome.storage?.local?.set({ [CHANGE_KEY]: { set: id, at: Date.now(), op: 'rename', name: r.set.name || '', deckName: r.set.deckName || '' } }).catch(() => {});
    const d = deckFromSet({ ...r.set, updatedAt: Date.now() });
    app.decks = app.decks.map((x) => (x.id === id ? d : x));
    toast('Deck renamed');
    if (parseHash().view === 'deck') renderDeck(id);
  } catch (e) { console.warn(e); toast('Could not rename the deck'); }
}

// ======================================================================= study session

const scheduler = () => new Scheduler({ retention: app.settings.retention });
let session = null;

/** The decks a session studies, from the page's current decks. */
const sessionDecks = (target) => (target === 'all' ? app.decks : [deckById(target)].filter(Boolean));

async function startStudy(target) {
  const decks = sessionDecks(target);
  if (!decks.length) { go('#', true); return; }
  await clearUndo();
  session = {
    // undo: what Z takes back, newest last: { kind: 'answer' } or { kind: 'delete', setId, card, index, studyId }.
    target, decks, answered: 0, started: Date.now(), tally: { 1: 0, 2: 0, 3: 0, 4: 0 }, lastRatings: [], undo: [],
    card: null, shown: false, hintOpen: false, busy: false, back: target === 'all' ? '#' : '#deck=' + encodeURIComponent(target),
    total0: 0, activeMs: 0, lastAt: Date.now(),
  };
  const p0 = planFor(decks);
  session.total0 = p0.counts.new + p0.counts.learn + p0.counts.review;
  app.view = 'study';
  document.title = (target === 'all' ? 'Study' : decks[0].title) + ' · CueDeck';
  buildStudyChrome();
  advance();
}

function buildStudyChrome() {
  const s = session;
  const title = s.target === 'all' ? 'All decks' : s.decks[0].title;
  s.el = {
    counts: h('div', { class: 'study-counts' }),
    undo: h('button', { class: 'btn ghost', type: 'button', onclick: doUndo, disabled: true, 'aria-label': 'Undo', 'aria-keyshortcuts': 'Z', title: 'Undo the last answer or delete (Z)' }, icon('undo'), h('span', { class: 'lbl' }, 'Undo'), h('kbd', {}, 'Z')),
    edit: h('button', { class: 'btn ghost', type: 'button', onclick: openEdit, disabled: true, 'aria-label': 'Edit this card', 'aria-keyshortcuts': 'E', title: 'Edit this card (E)' }, icon('pencil'), h('span', { class: 'lbl' }, 'Edit')),
    del: h('button', { class: 'btn ghost', type: 'button', onclick: confirmDelete, disabled: true, 'aria-label': 'Delete this card', 'aria-keyshortcuts': 'Delete', title: 'Delete this card (Delete)' }, icon('trash'), h('span', { class: 'lbl' }, 'Delete')),
    progress: h('div', { class: 'study-progress', 'aria-hidden': 'true' }, h('span')),
    // One live region for the whole session, so a screen reader reads each new side of a card.
    stage: h('div', { class: 'stage', 'aria-live': 'polite' }),
    answer: h('div', { class: 'answer-bar', role: 'toolbar', 'aria-label': 'Answer' }),
  };
  bar.replaceChildren(
    h('button', { class: 'btn ghost back', type: 'button', onclick: leaveStudy, 'aria-label': 'Back (Esc)', 'aria-keyshortcuts': 'Escape' }, icon('back'), h('span', { class: 'lbl' }, title), h('kbd', {}, 'Esc')),
    s.el.counts,
    h('div', { class: 'bar-right' }, s.el.edit, s.el.del, s.el.undo, themeBtn(),
      h('button', { class: 'btn ghost icon-only keys-btn', type: 'button', onclick: openKeys, 'aria-label': 'Keyboard shortcuts', 'aria-keyshortcuts': 'Shift+?', title: 'Keyboard shortcuts (?)' }, icon('keys')),
      h('button', { class: 'btn ghost icon-only', type: 'button', onclick: openSettings, 'aria-label': 'Study settings' }, icon('gear'))),
    s.el.progress);
  main.replaceChildren(h('section', { class: 'study' }, s.el.stage), s.el.answer);
  document.body.classList.add('studying');
}

function advance() {
  const s = session;
  const now = Date.now();
  const p = planFor(s.decks, now);
  s.plan = p;
  s.card = nextCard(p, s.answered, now);
  s.shown = false;
  s.hintOpen = false;
  drawCounts();
  drawCard();
}

function drawCounts() {
  const s = session;
  const p = s.plan;
  const q = s.card ? queueOf(p, s.card) : null;
  // Learning cards due later (within learn-ahead) count when one is showing.
  const counts = { ...p.counts };
  if (q === 'learn' && !p.learning.some((c) => c.id === s.card.id)) counts.learn += 1;
  s.el.counts.replaceChildren(countTrio(counts, { current: q }));
  const left = counts.new + counts.learn + counts.review;
  const pct = s.answered + left ? (s.answered / (s.answered + left)) * 100 : 100;
  s.el.progress.firstChild.style.width = `${pct}%`;
  s.el.del.disabled = s.el.edit.disabled = !s.card || s.busy;
  getUndo().then((u) => { if (session === s) s.el.undo.disabled = !(s.undo.length || u.length) || s.busy; });
}

function deckOf(sc) { return session.decks.find((d) => d.id === sc.deckId) || null; }

function drawCard() {
  const s = session;
  if (!s.card) { drawDone(); return; }
  const face = renderFace(s.card, s.shown ? 'back' : 'front', {
    deck: deckOf(s.card), design: app.design, hintOpen: s.hintOpen, onHint: showHint,
  });
  const col = h('div', { class: 'column fade' }, face);
  if (s.target === 'all') col.prepend(h('div', { class: 'deck-tag' }, deckOf(s.card)?.title || ''));
  s.el.stage.replaceChildren(col);
  document.querySelector('.study')?.scrollTo?.({ top: 0 });
  window.scrollTo({ top: 0 });

  const ab = s.el.answer;
  if (!s.shown) {
    const btn = h('button', { class: 'btn primary reveal', type: 'button', onclick: reveal, 'aria-keyshortcuts': 'Space' }, 'Show answer', h('kbd', { class: 'on-accent' }, 'Space'));
    ab.replaceChildren(h('div', { class: 'answer-inner' }, btn));
    main.focus({ preventScroll: true });
  } else {
    const prev = scheduler().preview(app.reviews[s.card.id] || null, Date.now());
    const btns = RATINGS.map((g) => h('button', {
      class: `rate r${g}`, type: 'button', onclick: () => answer(g), 'aria-keyshortcuts': String(g),
      'aria-label': `${RATING_TITLES[g]}, next in ${ivlLabel(prev[g])}`,
    }, h('span', { class: 'rate-ivl num' }, ivlLabel(prev[g])), h('span', { class: 'rate-name' }, RATING_TITLES[g]), h('kbd', {}, g)));
    const teach = h('button', { class: 'btn ghost sm teach-btn', type: 'button', onclick: () => teachCard(s.card), 'aria-keyshortcuts': 'L', title: 'A short animated lesson on this card (L)' }, icon('play', 13), 'Teach me', h('kbd', {}, 'L'));
    ab.replaceChildren(h('div', { class: 'answer-inner rates' }, btns), h('div', { class: 'teach-row' }, teach));
    main.focus({ preventScroll: true });
  }
}

/** The deck's lessons most likely wanted next, made in the background: cards you keep missing and
 * cards due soonest, then new ones in order. */
function makeLessonsAhead(d) {
  const pool = (d.cards || []).slice(0, 60).map((c) => plainSides({ card: c, ord: 0 }).answer).filter(Boolean);
  const best = new Map(); // card id → [score, card]
  studyCards(d).forEach((sc, i) => {
    const r = app.reviews[sc.id];
    const seen = r && r.state !== State.new;
    const score = seen ? (r.lapses || 0) * -1e13 + (r.due || 0) : 1e14 + i;
    if (!best.has(sc.card.id) || score < best.get(sc.card.id)[0]) best.set(sc.card.id, [score, sc.card]);
  });
  const items = [...best.values()].sort((a, b) => a[0] - b[0]).map(([, card]) => ({ card, deck: d.title || '', pool }));
  lessonsAhead(items).catch(() => {});
}

/** "Teach me" on a study card: its lesson, with the deck's other answers for the offline check question. */
function teachCard(sc) {
  if (!sc?.card) return;
  const d = deckOf(sc);
  const pool = (d?.cards || []).filter((c) => c.id !== sc.card.id).slice(0, 60).map((c) => plainSides({ card: c, ord: 0 }).answer).filter(Boolean);
  openLesson({ card: sc.card, deck: d?.title || '', pool, onClose: () => main.focus({ preventScroll: true }) });
}

function drawDone() {
  const s = session;
  const now = Date.now();
  s.el.answer.replaceChildren();
  const later = s.plan.later[0];
  let next = null;
  if (later) {
    const n = s.plan.later.length;
    next = `${plural(n, 'learning card')} ${n === 1 ? 'comes' : 'come'} back later today, the first at ${fmtTime(later.due)}.`;
  } else {
    next = nextDueLine(s.decks, now);
  }
  const back = h('div', { class: 'done-actions' },
    h('button', { class: 'btn primary', type: 'button', onclick: leaveStudy }, s.target === 'all' ? 'Back to decks' : 'Back to deck', h('kbd', { class: 'on-accent' }, 'Enter')));
  if (!s.answered) {
    s.el.stage.replaceChildren(h('div', { class: 'column fade done' },
      h('div', { class: 'done-mark' }, icon('check', 22)),
      h('h2', {}, 'Nothing to study right now'),
      h('p', { class: 'muted' }, s.target === 'all' ? 'There are no cards due in your decks right now.' : 'There are no cards due in this deck right now.'),
      next ? h('p', { class: 'muted small' }, next) : null,
      back));
    drawCounts();
    main.focus({ preventScroll: true });
    return;
  }
  // The "Today" summary: this session's answers, time and ratings, today's total, and what's next.
  const sum = sessionSummary({ answered: s.answered, tally: s.tally, activeMs: s.activeMs, todayAnswers: app.history[dayKey(now)] || 0 });
  const fig = (value, label) => h('div', { class: 'sum-cell' }, h('b', { class: 'num' }, value), h('span', {}, label));
  const counts = { 1: sum.again, 2: sum.hard, 3: sum.good, 4: sum.easy };
  const body = h('div', { class: 'column fade done', role: 'region', 'aria-label': 'Today' },
    h('div', { class: 'done-mark' }, icon('check', 22)),
    h('h2', {}, 'Done for now'),
    h('p', { class: 'muted' }, sum.today > sum.cards ? `${plural(sum.today, 'answer')} today in all.` : 'Here is today\'s session.'),
    h('div', { class: 'summary' },
      fig(sum.cards, sum.cards === 1 ? 'Card done' : 'Cards done'),
      fig(sum.time, 'Time spent'),
      fig(sum.recall === null ? '—' : `${sum.recall}%`, 'Remembered')),
    h('div', { class: 'tally', role: 'group', 'aria-label': 'Answers by rating' },
      RATINGS.map((g) => h('div', { class: `tl r${g}` }, h('b', { class: 'num' }, counts[g]), h('span', {}, RATING_TITLES[g])))),
    h('p', { class: 'next-due small' + (next ? '' : ' muted') }, next || 'No cards are scheduled yet.'),
    back);
  s.el.stage.replaceChildren(body);
  drawCounts();
  main.focus({ preventScroll: true });
}

function reveal() {
  if (!session?.card || session.shown) return;
  session.shown = true;
  drawCard();
}

function showHint() {
  if (!session?.card || session.hintOpen || !String(session.card.card.hint || '').trim()) return;
  session.hintOpen = true;
  drawCard();
}

async function answer(g) {
  const s = session;
  if (!s?.card || !s.shown || s.busy) return;
  s.busy = true;
  try {
    const now = Date.now();
    const sc = s.card;
    const before = app.reviews[sc.id] || null;
    // With a test date, no card is put past the day before the test (exam.js).
    const after = clampDue(scheduler().answer(before, g, now), app.exams[sc.deckId], now);
    const saved = await commitAnswer(sc, before, after, now);
    app.reviews[sc.id] = saved;
    app.log = await getDayLog(now);
    app.history = await getHistory();
    s.answered += 1;
    s.tally[g] += 1;
    s.activeMs += answerTime(s.lastAt, now);
    s.lastAt = now;
    s.lastRatings.push(g);
    s.undo.push({ kind: 'answer' });
  } catch (e) {
    console.warn(e);
    toast('Could not save the answer');
    return;
  } finally {
    s.busy = false;
  }
  if (session === s) advance();
}

async function doUndo() {
  const s = session;
  if (!s || s.busy) return;
  // The newest thing to take back: a delete is undone here, an answer below.
  if (s.undo.at(-1)?.kind === 'delete') { undoDelete(s, s.undo.pop()); return; }
  s.undo.pop();
  s.busy = true;
  let e = null;
  try {
    e = await undoLast(Date.now());
    if (!e) return;
    app.reviews = await getReviews();
    app.log = await getDayLog();
    app.history = await getHistory();
    s.answered = Math.max(0, s.answered - 1);
    const last = s.lastRatings.pop(); // undone answers from an earlier session aren't in the tally

    if (last) s.tally[last] = Math.max(0, s.tally[last] - 1);
  } finally {
    s.busy = false;
  }
  if (!e || session !== s) return;
  // Show the undone card again, front first.
  const all = s.decks.flatMap(studyCards);
  const sc = all.find((c) => c.id === e.key);
  s.plan = planFor(s.decks);
  s.card = sc || nextCard(s.plan, s.answered, Date.now());
  s.shown = false;
  s.hintOpen = false;
  drawCounts();
  drawCard();
  toast('Answer undone');
}

// ======================================================================= change a card

/**
 * Change a set's cards in the library: `fn(cards)` returns the new list (the same list when
 * nothing changes). Saves it (sync sends it a few seconds later), keeps this page's decks in step
 * and tells the side panel (study/edit.js CHANGE_KEY). Returns true when something was saved.
 */
async function changeCards(setId, fn, change) {
  const set = await getSet(setId);
  if (!set) return false;
  const before = set.cards || [];
  const cards = fn(before);
  if (cards === before) return false;
  const next = { ...set, cards };
  await putSet(next);
  // A deck with no cards left drops out; one that gets a card back comes back.
  const d = deckFromSet({ ...next, updatedAt: Date.now() });
  const others = app.decks.filter((x) => x.id !== d.id);
  app.decks = d.cards.length ? (deckById(d.id) ? app.decks.map((x) => (x.id === d.id ? d : x)) : [d, ...others]) : others;
  if (session) session.decks = sessionDecks(session.target);
  if (typeof chrome !== 'undefined' && chrome.storage?.local) {
    chrome.storage.local.set({ [CHANGE_KEY]: { set: setId, at: Date.now(), ...change(cards) } }).catch(() => {});
  }
  return true;
}

/** Show a study card again, front first (after an undo), or go on when it's gone. */
function showAgain(s, studyId) {
  s.plan = planFor(s.decks);
  s.card = s.decks.flatMap(studyCards).find((c) => c.id === studyId) || nextCard(s.plan, s.answered, Date.now());
  s.shown = false;
  s.hintOpen = false;
  drawCounts();
  drawCard();
}

// ---------------------------------------------------------------- delete

/** Ask, then delete the card on screen from its library deck (both sides of a reversed card). */
function confirmDelete() {
  const s = session;
  if (!s?.card || s.busy || document.querySelector('dialog[open]')) return;
  const sc = s.card;
  const both = sc.card.type === 'reversed';
  const dlg = h('dialog', { class: 'sheet confirm', 'aria-labelledby': 'del-title' });
  const close = () => dlg.close();
  const ok = h('button', { class: 'btn danger', type: 'submit' }, icon('trash'), 'Delete');
  dlg.append(h('form', { method: 'dialog', onsubmit: (e) => { e.preventDefault(); close(); deleteCard(sc); } },
    h('div', { class: 'sheet-head' }, h('h2', { id: 'del-title' }, 'Delete this card?'), h('button', { class: 'btn ghost icon-only', type: 'button', onclick: close, 'aria-label': 'Close' }, icon('x'))),
    h('div', { class: 'sheet-body' },
      h('div', { class: 'clip del-prompt', html: promptHtml(sc) }),
      h('p', { class: 'muted small' }, (both ? 'Both sides of this reversed card are removed' : 'It is removed')
        + ` from ${deckOf(sc)?.title || 'its deck'}. Your iPhone drops it on the next sync. Undo (Z) puts it back, with its progress.`)),
    h('div', { class: 'sheet-foot' },
      h('button', { class: 'btn', type: 'button', onclick: close }, 'Cancel'), ok)));
  dlg.addEventListener('close', () => { dlg.remove(); main.focus({ preventScroll: true }); });
  dlg.addEventListener('click', (e) => { if (e.target === dlg) close(); });
  document.body.append(dlg);
  dlg.showModal();
  ok.focus();
}

async function deleteCard(sc) {
  const s = session;
  if (!s || s.busy) return;
  s.busy = true;
  let removed = null;
  try {
    // Its progress stays in study.reviews, so Undo brings the card back as it was.
    await changeCards(sc.deckId, (cards) => {
      const r = removeCard(cards, sc.card.id);
      if (r.card) removed = r;
      return r.cards;
    }, () => ({ op: 'delete', id: sc.card.id }));
    if (removed) s.undo.push({ kind: 'delete', setId: sc.deckId, card: removed.card, index: removed.index, studyId: sc.id });
  } catch (e) {
    console.warn(e);
    toast('Could not delete the card');
  } finally {
    s.busy = false;
  }
  if (session !== s) return;
  if (removed) toast('Card deleted. Undo with Z.');
  advance();
}

async function undoDelete(s, e) {
  s.busy = true;
  let back = false;
  try {
    back = await changeCards(e.setId, (cards) => restoreCard(cards, e.card, e.index),
      () => ({ op: 'restore', id: e.card.id, card: e.card, index: e.index }));
  } catch (err) {
    console.warn(err);
  } finally {
    s.busy = false;
  }
  if (session !== s) return;
  toast(back ? 'Card restored' : 'Could not restore the card');
  showAgain(s, e.studyId);
}

// ---------------------------------------------------------------- edit

/** A rich-text box for one field, like the side panel's: HTML in, sanitized HTML out. */
function editBox(id, label, html, placeholder) {
  const el = h('div', { class: 'edit-box', id, contenteditable: 'true', role: 'textbox', 'aria-multiline': 'true', 'aria-labelledby': id + '-l', 'data-placeholder': placeholder, spellcheck: 'true' });
  el.innerHTML = sanitizeHtml(html || '');
  el.addEventListener('paste', (e) => {
    e.preventDefault();
    document.execCommand('insertText', false, e.clipboardData.getData('text/plain'));
  });
  const row = h('div', { class: 'edit-row' }, h('div', { class: 'edit-label', id: id + '-l', onclick: () => el.focus() }, label), el);
  return { el, row, value: () => sanitizeHtml(el.innerHTML.replace(/<div><br><\/div>/g, '<br>')).replace(/^(<br>)+|(<br>)+$/g, '') };
}

/** Edit the card on screen: its question, answer, hint and explanation. */
function openEdit() {
  const s = session;
  if (!s?.card || s.busy || document.querySelector('dialog[open]')) return;
  const sc = s.card;
  const c = sc.card;
  const cloze = c.type === 'cloze';
  const boxes = {
    front: editBox('ed-front', cloze ? 'Text' : 'Question', c.front, cloze ? 'Text with {{c1::the gap}}' : 'Question'),
    back: editBox('ed-back', cloze ? 'Note' : 'Answer', c.back, cloze ? 'Optional' : 'Answer'),
    hint: editBox('ed-hint', 'Hint', c.hint, 'Optional'),
    extra: editBox('ed-extra', 'Explanation or example', c.extra, 'Optional'),
  };
  if (cloze) {
    // Cmd/Ctrl+Shift+C wraps the selection in a new gap, as in the side panel and Anki.
    boxes.front.el.addEventListener('keydown', (e) => {
      if (!(e.metaKey || e.ctrlKey) || !e.shiftKey || e.key.toLowerCase() !== 'c') return;
      e.preventDefault();
      const sel = String(getSelection());
      if (!sel) return;
      const n = Math.max(0, ...[...boxes.front.value().matchAll(/\{\{c(\d+)::/g)].map((m) => +m[1])) + 1;
      document.execCommand('insertText', false, `{{c${n}::${sel}}}`);
    });
  }
  const err = h('p', { class: 'edit-error small', role: 'alert' });
  const dlg = h('dialog', { class: 'sheet edit', 'aria-labelledby': 'ed-title' });
  const close = () => dlg.close();
  const save = (e) => {
    e?.preventDefault();
    const fields = Object.fromEntries(Object.entries(boxes).map(([k, b]) => [k, b.value()]));
    const problem = editProblem(c.type, fields);
    if (problem) { err.textContent = problem; boxes.front.el.focus(); return; }
    close();
    saveEdit(sc, fields);
  };
  dlg.append(h('form', { method: 'dialog', onsubmit: save },
    h('div', { class: 'sheet-head' }, h('h2', { id: 'ed-title' }, 'Edit card'), h('button', { class: 'btn ghost icon-only', type: 'button', onclick: close, 'aria-label': 'Close' }, icon('x'))),
    h('div', { class: 'sheet-body' },
      boxes.front.row, boxes.back.row, boxes.hint.row, boxes.extra.row,
      cloze ? h('p', { class: 'muted small' }, 'Each {{c1::…}} is a gap to fill in. Select text and press ', h('kbd', {}, navigator.platform?.startsWith('Mac') ? '⌘⇧C' : 'Ctrl+Shift+C'), ' to make a new one.') : null,
      err),
    h('div', { class: 'sheet-foot' },
      h('span', { class: 'muted small foot-note' }, 'Your iPhone gets the change on the next sync.'),
      h('button', { class: 'btn', type: 'button', onclick: close }, 'Cancel'),
      h('button', { class: 'btn primary', type: 'submit', 'aria-keyshortcuts': 'Control+Enter Meta+Enter' }, 'Save'))));
  // Cmd/Ctrl+Enter saves from inside a box.
  dlg.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) save(e); });
  dlg.addEventListener('close', () => { dlg.remove(); main.focus({ preventScroll: true }); });
  document.body.append(dlg);
  dlg.showModal();
  const f = boxes.front.el;
  f.focus();
  getSelection()?.selectAllChildren(f);
  getSelection()?.collapseToEnd();
}

async function saveEdit(sc, fields) {
  const s = session;
  if (!s || s.busy) return;
  s.busy = true;
  let saved = false;
  try {
    let card = null;
    saved = await changeCards(sc.deckId, (cards) => {
      const i = cards.findIndex((x) => x?.id === sc.card.id);
      if (i < 0) return cards;
      card = applyEdit(cards[i], fields);
      return cards.map((x, j) => (j === i ? card : x));
    }, () => ({ op: 'edit', id: sc.card.id, card }));
  } catch (e) {
    console.warn(e);
  } finally {
    s.busy = false;
  }
  if (session !== s) return;
  toast(saved ? 'Card saved' : 'Could not save the card');
  if (!saved) return;
  // The same card with its new text, on the same side; a removed cloze gap moves on.
  s.plan = planFor(s.decks);
  const fresh = s.decks.flatMap(studyCards).find((c) => c.id === sc.id);
  if (!fresh) { advance(); return; }
  if (s.card?.id === sc.id) s.card = fresh;
  drawCounts();
  drawCard();
}

// ---------------------------------------------------------------- keyboard shortcuts

function openKeys() {
  if (document.querySelector('dialog[open]')) return;
  const keys = (...k) => h('span', { class: 'keys-inline' }, k.map((x) => h('kbd', {}, x)));
  const rows = [
    [keys('Space'), 'Show the answer'],
    [keys('1', '2', '3', '4'), 'Again, Hard, Good, Easy'],
    [keys('Space'), 'Good, once the answer shows'],
    [keys('H'), 'Show the hint'],
    [keys('E'), 'Edit the card'],
    [keys('Delete'), 'Delete the card'],
    [keys('Z'), 'Undo the last answer or delete'],
    [keys('Esc'), 'Stop studying'],
    [keys('?'), 'This list'],
  ];
  const dlg = h('dialog', { class: 'sheet keys', 'aria-labelledby': 'keys-title' });
  const close = () => dlg.close();
  dlg.append(
    h('div', { class: 'sheet-head' }, h('h2', { id: 'keys-title' }, 'Keyboard shortcuts'), h('button', { class: 'btn ghost icon-only', type: 'button', onclick: close, 'aria-label': 'Close' }, icon('x'))),
    h('div', { class: 'sheet-body' }, h('table', { class: 'keys-table' }, h('tbody', {}, rows.map(([k, t]) => h('tr', {}, h('td', {}, k), h('td', {}, t)))))));
  dlg.addEventListener('close', () => { dlg.remove(); main.focus({ preventScroll: true }); });
  dlg.addEventListener('click', (e) => { if (e.target === dlg) close(); });
  document.body.append(dlg);
  dlg.showModal();
}

function leaveStudy() {
  const back = session?.back || '#';
  session = null;
  document.body.classList.remove('studying');
  go(back);
}

// ======================================================================= settings sheet

function openSettings() {
  if (document.querySelector('dialog[open]')) return;
  const st = app.settings;
  const newIn = h('input', { type: 'number', min: 0, max: 9999, step: 1, value: st.newPerDay, id: 'set-new', class: 'num' });
  const revIn = h('input', { type: 'number', min: 0, max: 99999, step: 1, value: st.reviewsPerDay, id: 'set-rev', class: 'num' });
  const ret = h('select', { id: 'set-ret' },
    [0.8, 0.85, 0.87, 0.9, 0.92, 0.95, 0.97].map((v) => h('option', { value: v, selected: Math.abs(v - st.retention) < 1e-9 }, `${Math.round(v * 100)}%${v === 0.9 ? ' (default)' : ''}`)));
  if (![0.8, 0.85, 0.87, 0.9, 0.92, 0.95, 0.97].some((v) => Math.abs(v - st.retention) < 1e-9)) ret.prepend(h('option', { value: st.retention, selected: true }, `${Math.round(st.retention * 100)}%`));
  const cur = document.documentElement.dataset.theme || 'auto';
  // Appearance changes at once (and for the side panel too); the rest waits for Save.
  const look = h('select', { id: 'set-look', onchange: (e) => setTheme(e.target.value) },
    [['auto', 'Match system'], ['light', 'Light'], ['dark', 'Dark']].map(([v, t]) => h('option', { value: v, selected: v === cur }, t)));
  const dlg = h('dialog', { class: 'sheet settings', 'aria-labelledby': 'set-title' });
  const close = () => dlg.close();
  const save = async (e) => {
    e.preventDefault();
    app.settings = await saveStudySettings({ newPerDay: +newIn.value, reviewsPerDay: +revIn.value, retention: +ret.value });
    close();
    refresh();
    toast('Settings saved');
  };
  const row = (forId, title, sub, ctl) => h('div', { class: 'f' },
    h('label', { class: 'f-text', for: forId }, title, h('span', { class: 'f-sub' }, sub)), ctl);
  dlg.append(h('form', { method: 'dialog', onsubmit: save },
    h('div', { class: 'sheet-head' }, h('h2', { id: 'set-title' }, 'Study settings'), h('button', { class: 'btn ghost icon-only', type: 'button', onclick: close, 'aria-label': 'Close' }, icon('x'))),
    h('div', { class: 'sheet-body' },
      h('div', { class: 'group' },
        row('set-new', 'New cards per day', 'For each deck. Cards you are still learning are never held back.', newIn),
        row('set-rev', 'Maximum reviews per day', 'For each deck.', revIn),
        row('set-ret', 'Target recall', 'How likely you are to remember a card when it comes back. Higher means more reviews.', ret)),
      h('div', { class: 'group' },
        row('set-look', 'Appearance', 'Light or dark here, in the side panel and in Settings.', look)),
      h('p', { class: 'note small' },
        'Progress syncs with the CueDeck iPhone app through ',
        h('a', { href: '../options/options.html#sync', target: '_blank' }, 'Phone & sync'),
        '. Both use the same scheduler, so a card answered on either one is due at the same time on both.')),
    h('div', { class: 'sheet-foot' },
      h('button', { class: 'btn', type: 'button', onclick: close }, 'Cancel'),
      h('button', { class: 'btn primary', type: 'submit' }, 'Save'))));
  dlg.addEventListener('close', () => dlg.remove());
  dlg.addEventListener('click', (e) => { if (e.target === dlg) close(); });
  document.body.append(dlg);
  dlg.showModal();
  newIn.focus();
}

// ======================================================================= toast

let toastTimer = 0;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 1600);
}

// ======================================================================= routing + keys

function go(hash, replace = false) {
  const target = hash.replace(/^#/, '');
  if (location.hash.slice(1) === target) { route(); return; }
  if (replace) { history.replaceState(null, '', target ? '#' + target : location.pathname); route(); } else location.hash = target;
}

function parseHash() {
  const p = new URLSearchParams(location.hash.slice(1));
  if (p.has('practice')) return { view: 'practice', id: p.get('practice'), mode: p.get('mode') || 'flashcards', weak: p.get('weak') === '1' };
  if (p.has('study')) return { view: 'study', id: p.get('study') };
  if (p.has('deck')) return { view: 'deck', id: p.get('deck') };
  return { view: 'decks' };
}

function route() {
  const r = parseHash();
  if (r.view !== 'study' && session) { session = null; document.body.classList.remove('studying'); }
  if (r.view !== 'practice') stopPractice();
  if (r.view === 'practice') openPractice(r.id, r.mode, r.weak);
  else if (r.view === 'study') startStudy(r.id);
  else if (r.view === 'deck') renderDeck(r.id);
  else renderDecks();
}

function openPractice(target, mode, weak = false) {
  const decks = sessionDecks(target).filter((d) => d.cards.length);
  if (!decks.length) { go('#', true); return; }
  app.view = 'practice';
  // Final review: only the cards you're most likely to miss on the test (exam.js weakest).
  const only = weak && decks.length === 1 ? weakest(studyCards(decks[0]).map((c) => c.id), app.reviews, app.exams[decks[0].id], WEAK_N) : null;
  startPractice({
    main, bar, decks, target, design: app.design, themeBtn, go, toast, only,
    title: (target === 'all' ? 'All decks' : decks[0].title) + (only ? ' · weakest cards' : ''),
    back: target === 'all' ? '#' : '#deck=' + encodeURIComponent(target),
  }, mode);
}

/** Redraw the current non-study view (after settings or a sync changed things). */
function refresh() {
  if (app.view === 'practice') return; // a practice run keeps its own cards until it is left
  if (app.view === 'study' && session) { drawCounts(); if (!session.shown) drawCard(); return; }
  const r = parseHash();
  if (r.view === 'deck') renderDeck(r.id); else renderDecks();
}

document.addEventListener('keydown', (e) => {
  if (document.querySelector('dialog[open]') || lessonOpen()) return;
  if (practicing()) { practiceKey(e); return; }
  const inField = e.target.closest?.('input, textarea, select, [contenteditable]');
  if (inField) return;
  const mod = e.metaKey || e.ctrlKey;
  if (app.view === 'study' && session) {
    const k = e.key;
    if (k === 'Escape') { e.preventDefault(); leaveStudy(); return; }
    if ((k === 'z' || k === 'Z') && !e.altKey && !e.shiftKey) { e.preventDefault(); doUndo(); return; }
    if (session.card && (k === 'Delete' || (mod && k === 'Backspace'))) { e.preventDefault(); confirmDelete(); return; }
    if (mod || e.altKey) return;
    if (k === '?') { e.preventDefault(); openKeys(); return; }
    if (session.card && (k === 'e' || k === 'E') && !e.shiftKey) { e.preventDefault(); openEdit(); return; }
    // A focused button (Tab) answers Enter/Space itself.
    if ((k === 'Enter' || k === ' ') && e.target.closest?.('button, a')) return;
    if (!session.card) { if (k === 'Enter' || k === ' ') { e.preventDefault(); leaveStudy(); } return; }
    if (!session.shown) {
      if (k === ' ' || k === 'Enter') { e.preventDefault(); reveal(); } else if (k === 'h' || k === 'H') { e.preventDefault(); showHint(); }
      return;
    }
    if (k === 'l' || k === 'L') { e.preventDefault(); teachCard(session.card); return; }
    if (k >= '1' && k <= '4') { e.preventDefault(); answer(+k); } else if (k === ' ' || k === 'Enter') { e.preventDefault(); answer(Rating.good); }
    return;
  }
  if (e.key === 'Escape' && app.view === 'deck') { e.preventDefault(); go('#'); return; }
  // Enter with nothing focused starts studying (Study all / Study now).
  if (e.key === 'Enter' && !mod && (document.activeElement === document.body || document.activeElement === main)) {
    const btn = main.querySelector('.today-go .btn');
    if (btn && !btn.disabled) { e.preventDefault(); btn.click(); }
  }
});

// Progress changed in another page (side panel, another study tab) or by sync: pick it up.
if (typeof chrome !== 'undefined' && chrome.storage?.onChanged) {
  chrome.storage.onChanged.addListener(async (changes, area) => {
    if (area !== 'local') return;
    if (changes.settings?.newValue?.ui?.theme) applyTheme(changes.settings.newValue.ui.theme);
    if (changes.settings?.newValue?.design) app.design = changes.settings.newValue.design;
    // Practice records: saved here (send them) or merged in by sync (show them, between runs).
    if (changes.practice && app.settings) {
      if (app.view !== 'practice') { await loadPractice(); if (app.view === 'deck' || app.view === 'decks') refresh(); }
      syncSoon();
    }
    if (changes[KEYS.reviews] || changes[KEYS.settings] || changes[KEYS.exams]) {
      if (!app.settings || session?.busy) return; // not loaded yet, or this page's own answer
      app.reviews = await getReviews();
      app.exams = await getExams();
      app.settings = await getStudySettings();
      if (app.view !== 'study' && app.view !== 'practice') refresh();
    }
  });
}

// Progress travels to the iPhone through Phone & sync: pull on open, push a few seconds after
// answers, and right away when the tab is hidden or closed.
const sync = await import('../lib/sync.js').catch(() => null);
const syncReady = async () => { try { const st = await loadSettings(); return st.sync?.token && st.sync.auto !== false ? st : null; } catch { return null; } };
const syncSoon = () => sync?.scheduleSync();
const syncNowQuiet = async () => { const st = await syncReady(); if (st) sync?.syncNow({ settings: st }).catch(() => {}); };
reviewListeners.add(syncSoon);
changeListeners.add(syncSoon); // a card edited or deleted here, a deck removed
document.addEventListener('visibilitychange', async () => {
  if (document.visibilityState === 'hidden') { syncNowQuiet(); return; }
  // Back on this tab: decks renamed or changed in the side panel meanwhile show as they are now.
  if (app.view !== 'study' && app.view !== 'practice' && !document.querySelector('dialog[open]')) { await load(); refresh(); }
});
syncNowQuiet();

await load();
document.body.dataset.math = capabilities.math ? 'on' : 'off';
// Only now: a hash change while the page was still loading is picked up by this first route().
window.addEventListener('hashchange', route);
route();
