// Shared Anki pieces: the CueDeck note types (templates, styling, the small study script)
// and card → note conversion, used by the .apkg writer, AnkiConnect and the card preview.
//
// Where the cards are studied: Anki desktop (Qt WebEngine, reuses one page for every card),
// AnkiMobile (WKWebView), AnkiDroid (Android WebView, maybe old) and AnkiWeb (no scripts).
// So every part works without JavaScript: hint and context are <details>, the script only
// adds to them. The script is ES2017, runs once per render and is safe to run twice (the back
// side includes the front through {{FrontSide}}).
import { escapeHtml, fmtTime, hash, cleanTag, dataUrlMime, extForMime, sanitizeHtml, isDataUrl } from './util.js';
import { DEFAULTS } from './settings.js';
import { renderVisual, cardVisual } from './visuals.js';

// Bump whenever templates, styling or the script change: AnkiConnect compares it with the
// marker stored in the note type's styling and updates the note types in Anki when it differs.
export const TEMPLATE_VERSION = '2.2.0';

const IDS = { basic: 1733580000101, reversed: 1733580000102, cloze: 1733580000103 };
const NAMES = { basic: 'CueDeck Basic', reversed: 'CueDeck Both Ways', cloze: 'CueDeck Cloze' };
export const FIELDS = {
  basic: ['Front', 'Back', 'Hint', 'Extra', 'Diagram', 'Context', 'Media', 'Source', 'Clip'],
  reversed: ['Front', 'Back', 'Hint', 'Extra', 'Diagram', 'Context', 'Media', 'Source', 'Clip'],
  cloze: ['Text', 'Hint', 'Extra', 'Diagram', 'Context', 'Media', 'Source', 'Clip'],
};

const SIZES = {
  small: { q: 20, a: 19, body: 15.5 },
  medium: { q: 24, a: 22, body: 16.5 },
  large: { q: 28, a: 25, body: 18.5 },
};

export function normalizeDesign(design) {
  const d = { ...DEFAULTS.design, ...(design || {}) };
  if (!SIZES[d.fontSize]) d.fontSize = DEFAULTS.design.fontSize;
  if (d.align !== 'left') d.align = 'center';
  if (!['off', 'tap', 'always'].includes(d.recall)) d.recall = DEFAULTS.design.recall;
  if (!['button', 'link', 'off'].includes(d.clip)) d.clip = DEFAULTS.design.clip;
  if (!/^#[0-9a-f]{6}$/i.test(String(d.accent || ''))) {
    d.accent = /^#[0-9a-f]{3}$/i.test(String(d.accent || ''))
      ? '#' + d.accent.slice(1).split('').map((c) => c + c).join('')
      : DEFAULTS.design.accent;
  }
  d.accent = d.accent.toLowerCase();
  for (const k of ['hintButton', 'context', 'showTags', 'showDeck']) d[k] = !!d[k];
  return d;
}

export function designKey(design) {
  const d = normalizeDesign(design);
  return hash(JSON.stringify(Object.keys(d).sort().map((k) => [k, d[k]])));
}

// "/* cuedeck-template 2.0.0 abc123 */": the first line of every CueDeck note type's styling.
export function versionMarker(design) {
  return `/* cuedeck-template ${TEMPLATE_VERSION} ${designKey(design)} */`;
}

// A hash of a note type's templates as CueDeck wrote them, stored in the styling as
// "/* cuedeck-tmpl <hash> */". When the templates in Anki no longer match it, the user has
// edited them, and CueDeck doesn't overwrite them without asking.
export function templatesHash(templates) {
  const norm = (x) => String(x || '').replace(/\r\n?/g, '\n').trim();
  return hash((templates || []).map((t) => norm(t.Front ?? t.qfmt) + '\u0001' + norm(t.Back ?? t.afmt)).join('\u0002'));
}
export const TMPL_MARK_RE = /\/\* cuedeck-tmpl (\w+) \*\//;
function withTemplateMark(css, templates) {
  const nl = css.indexOf('\n');
  return css.slice(0, nl + 1) + `/* cuedeck-tmpl ${templatesHash(templates)} */\n` + css.slice(nl + 1);
}

function rgba(hex, a) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
}

// ---------------------------------------------------------------- styling
function buildCss(d) {
  const s = SIZES[d.fontSize];
  const left = d.align === 'left';
  return `${versionMarker(d)}
/* CueDeck note type. Light and night mode (Anki adds .nightMode / .night_mode). */
.card {
  --cd-accent: ${d.accent};
  --cd-accent-soft: ${rgba(d.accent, 0.12)};
  --cd-accent-line: ${rgba(d.accent, 0.35)};
  --cd-q: ${s.q}px; --cd-a: ${s.a}px; --cd-body: ${s.body}px;
  --cd-align: ${left ? 'left' : 'center'};
  --cd-justify: ${left ? 'flex-start' : 'center'};
  --cd-bg: #ffffff; --cd-bg2: #f5f5f7; --cd-bg3: #ebebf0;
  --cd-text: #1d1d1f; --cd-text2: #6e6e73; --cd-text3: #8e8e93;
  --cd-line: rgba(0, 0, 0, .09); --cd-mark: rgba(255, 204, 0, .32);
  --cd-good: #248a3d; --cd-warn: #b25000; --cd-mid: #6e6e73;
  font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", Roboto, "Noto Sans", "Helvetica Neue", Arial, sans-serif;
  font-size: var(--cd-body); line-height: 1.5; text-align: var(--cd-align);
  color: var(--cd-text); background: var(--cd-bg);
  -webkit-font-smoothing: antialiased; -webkit-text-size-adjust: 100%;
  overflow-wrap: break-word; word-wrap: break-word;
}
.card.nightMode, .card.night_mode, .nightMode .card, .night_mode .card {
  --cd-accent-soft: ${rgba(d.accent, 0.2)};
  --cd-accent-line: ${rgba(d.accent, 0.5)};
  --cd-bg: #17181b; --cd-bg2: #1f2024; --cd-bg3: #2a2b30;
  --cd-text: #f2f2f7; --cd-text2: #aeaeb2; --cd-text3: #8e8e93;
  --cd-line: rgba(255, 255, 255, .09); --cd-mark: rgba(255, 214, 10, .24);
  --cd-good: #30d158; --cd-warn: #ff9f0a; --cd-mid: #aeaeb2;
  color: var(--cd-text); background: var(--cd-bg);
}
.cd, .cd-sep { max-width: 660px; margin-left: auto; margin-right: auto; box-sizing: border-box; }
.cd *, .cd *::before, .cd *::after { box-sizing: border-box; }
.cd [hidden] { display: none !important; }
.cd a { color: var(--cd-accent); text-decoration: none; }
.cd a:hover { text-decoration: underline; }
.cd img { max-width: 100%; height: auto; }

/* top line: deck, time, reverse badge, tags */
.cd-top { display: flex; flex-wrap: wrap; align-items: center; justify-content: var(--cd-justify); gap: 6px; min-height: 24px; margin: 0 0 22px; font-size: 12.5px; line-height: 1; }
.cd-top:empty { display: none; }
.cd-chip { display: inline-flex; align-items: center; gap: 5px; height: 24px; max-width: 100%; padding: 0 9px; border-radius: 12px; background: var(--cd-bg2); color: var(--cd-text2); font-weight: 500; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-variant-numeric: tabular-nums; }
.cd a.cd-chip { color: var(--cd-accent); background: var(--cd-accent-soft); }
.cd a.cd-chip:hover { text-decoration: none; }
.cd-chip svg { width: 9px; height: 9px; flex: none; fill: currentColor; }
.cd-chip.cd-rev { color: var(--cd-text); background: transparent; box-shadow: inset 0 0 0 1px var(--cd-line); }
.cd-tag { color: var(--cd-text3); background: transparent; padding: 0 4px; }
.cd-deck { color: var(--cd-text2); }

/* question, answer */
.cd-q { font-size: var(--cd-q); line-height: 1.3; font-weight: 600; letter-spacing: -.012em; }
.cd-a { font-size: var(--cd-a); line-height: 1.38; font-weight: 400; }
.cd-q > :first-child, .cd-a > :first-child, .cd-body > :first-child { margin-top: 0; }
.cd-q > :last-child, .cd-a > :last-child, .cd-body > :last-child { margin-bottom: 0; }
.cd-sep { display: flex; align-items: center; justify-content: var(--cd-justify); gap: 10px; margin-top: 26px; margin-bottom: 22px; height: 12px; }
.cd-sep::before { content: ""; width: 36px; height: 3px; border-radius: 2px; background: var(--cd-accent-line); }
hr#answer { border: 0; height: 0; margin: 0; }

/* rich content inside any field */
.cd b, .cd strong { font-weight: 650; }
.cd-a b, .cd-a strong, .cd-body b, .cd-body strong { color: var(--cd-text); }
.cd mark { background: var(--cd-mark); color: inherit; border-radius: 4px; padding: 0 .12em; }
.cd code { font-family: ui-monospace, "SF Mono", Menlo, Consolas, "Roboto Mono", monospace; font-size: .86em; padding: .08em .36em; border-radius: 6px; background: var(--cd-bg3); }
.cd pre { font-family: ui-monospace, "SF Mono", Menlo, Consolas, "Roboto Mono", monospace; font-size: 14px; line-height: 1.5; text-align: left; white-space: pre; overflow-x: auto; -webkit-overflow-scrolling: touch; margin: 14px 0; padding: 12px 14px; border-radius: 12px; background: var(--cd-bg2); font-weight: 400; }
.cd pre code { padding: 0; background: none; font-size: inherit; }
.cd ul, .cd ol { display: inline-block; text-align: left; vertical-align: top; max-width: 100%; margin: 12px 0; padding: 0; list-style: none; font-size: var(--cd-body); line-height: 1.45; font-weight: 400; }
.cd-q ul, .cd-q ol { font-weight: 500; }
.cd ul > li { position: relative; padding-left: 20px; margin: 6px 0; }
.cd ul > li::before { content: ""; position: absolute; left: 4px; top: .62em; width: 6px; height: 6px; border-radius: 50%; background: var(--cd-accent); }
.cd ol { counter-reset: cd-step; }
.cd ol > li { position: relative; counter-increment: cd-step; padding: 2px 0 14px 40px; min-height: 28px; }
.cd ol > li:last-child { padding-bottom: 2px; }
.cd ol > li::before { content: counter(cd-step); position: absolute; left: 0; top: 0; width: 26px; height: 26px; border-radius: 50%; background: var(--cd-accent-soft); color: var(--cd-accent); font-size: 13px; font-weight: 650; line-height: 26px; text-align: center; font-variant-numeric: tabular-nums; }
.cd ol > li::after { content: ""; position: absolute; left: 12.5px; top: 29px; bottom: -1px; width: 1.5px; border-radius: 1px; background: var(--cd-accent-line); }
.cd ol > li:last-child::after { display: none; }
.cd li > ul, .cd li > ol { display: block; margin: 6px 0 0; }
.cd table { display: block; width: -webkit-max-content; width: max-content; max-width: 100%; overflow-x: auto; -webkit-overflow-scrolling: touch; margin: 14px ${left ? '0' : 'auto'}; border-collapse: separate; border-spacing: 0; text-align: left; font-size: calc(var(--cd-body) - 1px); line-height: 1.4; font-weight: 400; border-radius: 12px; box-shadow: inset 0 0 0 1px var(--cd-line); }
.cd th, .cd td { padding: 9px 14px; vertical-align: top; border-bottom: 1px solid var(--cd-line); min-width: 90px; }
.cd tr:last-child td { border-bottom: 0; }
.cd th, .cd thead td { font-weight: 600; color: var(--cd-text); background: var(--cd-bg2); }
.cd tr > :first-child { font-weight: 600; }
.cd blockquote { margin: 0; }

/* buttons and disclosure rows */
.cd-btn, .cd summary { display: inline-flex; align-items: center; justify-content: center; gap: 8px; min-height: 40px; padding: 0 16px; border-radius: 20px; border: 0; background: var(--cd-bg2); color: var(--cd-text); font: inherit; font-size: 15px; font-weight: 500; line-height: 1.2; cursor: pointer; -webkit-tap-highlight-color: transparent; text-decoration: none; }
.cd-btn:hover, .cd summary:hover { background: var(--cd-bg3); text-decoration: none; }
.cd-recall textarea:focus { outline: 2px solid var(--cd-accent); outline-offset: 2px; }
.cd-btn:focus-visible, .cd summary:focus-visible { outline: 2px solid var(--cd-accent); outline-offset: 2px; }
.cd-btn svg, .cd summary svg { width: 12px; height: 12px; fill: currentColor; flex: none; }
.cd summary { list-style: none; -webkit-user-select: none; user-select: none; }
.cd summary::-webkit-details-marker { display: none; }
.cd summary::marker { content: ""; }
.cd kbd { display: none; font: 600 11px -apple-system, BlinkMacSystemFont, sans-serif; color: var(--cd-text3); border: 1px solid var(--cd-line); border-bottom-width: 2px; border-radius: 5px; padding: 1px 5px; }
@media (hover: hover) and (pointer: fine) { .cd kbd { display: inline-block; } }
.cd-chev { width: 10px; height: 10px; transition: transform .18s ease; }
details[open] > summary .cd-chev { transform: rotate(90deg); }

/* hint */
.cd-hint { margin-top: 22px; }
.cd-hint > summary { color: var(--cd-text2); }
.cd-hint-body { margin: 12px auto 0; max-width: 520px; padding: 12px 16px; border-radius: 14px; background: var(--cd-accent-soft); color: var(--cd-text); font-size: var(--cd-body); text-align: var(--cd-align); }
.cd-hint-plain { margin-top: 18px; color: var(--cd-text2); font-size: var(--cd-body); }
.cd-hint-plain .cd-label { margin-right: 6px; }
.cd-frontside .cd-hint { margin-top: 10px; }
.cd-frontside .cd-hint > summary { min-height: 32px; padding: 0 12px; font-size: 13.5px; background: transparent; color: var(--cd-text3); }
.cd-frontside .cd-hint > summary kbd { display: none; }

/* active recall */
.cd-recall { margin-top: 22px; }
.cd-recall-open { color: var(--cd-accent); background: transparent; }
.cd-recall-open:hover { background: var(--cd-accent-soft); }
.cd-recall-box { max-width: 520px; margin: 0 auto; text-align: left; }
.cd-recall textarea { display: block; width: 100%; min-height: 76px; padding: 12px 14px; border-radius: 14px; border: 1px solid var(--cd-line); background: var(--cd-bg2); color: var(--cd-text); font: inherit; font-size: 16px; line-height: 1.45; resize: vertical; -webkit-appearance: none; appearance: none; }
.cd-recall textarea::placeholder { color: var(--cd-text3); }
.cd-recall-help { margin-top: 6px; font-size: 12.5px; color: var(--cd-text3); text-align: var(--cd-align); }
.cd-frontside .cd-recall { display: none; }

/* back panels */
.cd-back > * + * { margin-top: 16px; }
.cd-back > .cd-a + *, .cd-back > .cd-q + * { margin-top: 22px; }
.cd-panel { text-align: left; padding: 14px 16px; border-radius: 14px; background: var(--cd-bg2); font-size: var(--cd-body); }
.cd-label { display: block; margin-bottom: 4px; font-size: 13px; font-weight: 600; color: var(--cd-text2); letter-spacing: 0; }
.cd-body { color: var(--cd-text); }
.cd-body ul, .cd-body ol { display: block; }
.cd-body table { margin-left: 0; }

.cd-wrote { text-align: left; padding: 12px 16px; border-radius: 14px; box-shadow: inset 0 0 0 1px var(--cd-line); font-size: var(--cd-body); }
.cd-wrote-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 4px; }
.cd-wrote-head .cd-label { margin: 0; }
.cd-wrote-text { white-space: pre-wrap; color: var(--cd-text); }
.cd-wrote-text .cd-hit { color: var(--cd-good); font-weight: 600; }
.cd-match { display: inline-flex; align-items: center; gap: 6px; font-size: 13px; font-weight: 600; color: var(--cd-mid); }
.cd-match::before { content: ""; width: 7px; height: 7px; border-radius: 50%; background: currentColor; }
.cd-match.is-close { color: var(--cd-good); }
.cd-match.is-partly { color: var(--cd-warn); }

.cd-context { padding: 0 16px; }
.cd-context > summary { display: flex; width: 100%; justify-content: flex-start; gap: 8px; min-height: 44px; padding: 0; border-radius: 0; background: transparent; color: var(--cd-text); font-size: var(--cd-body); }
.cd-context > summary:hover { background: transparent; }
.cd-context > summary .cd-chev { color: var(--cd-text3); }
.cd-context > summary > span:first-of-type { font-size: 13px; font-weight: 600; color: var(--cd-text2); }
.cd-context > summary .cd-ctime { margin-left: auto; font-size: 13px; }
.cd-context[open] { padding-bottom: 14px; }
.cd-quote { position: relative; margin: 0; padding: 4px 0 4px 16px; color: var(--cd-text2); font-size: var(--cd-body); line-height: 1.55; text-align: left; }
.cd-quote::before { content: ""; position: absolute; left: 0; top: 2px; bottom: 2px; width: 3px; border-radius: 2px; background: var(--cd-accent-line); }
.cd-quote .cd-hl { background: var(--cd-accent-soft); color: var(--cd-text); border-radius: 4px; padding: 0 .1em; }
.cd-ctime { font-weight: 500; color: var(--cd-text3); font-variant-numeric: tabular-nums; }
.cd-quote-meta { display: block; margin-top: 8px; font-size: 13px; color: var(--cd-text3); font-variant-numeric: tabular-nums; }

.cd-clip-row { display: flex; flex-wrap: wrap; align-items: center; justify-content: var(--cd-justify); gap: 8px 14px; }
.cd-watch { background: var(--cd-accent-soft); color: var(--cd-accent); }
.cd-watch:hover { background: var(--cd-accent-soft); filter: brightness(.97); }
.cd-watch .cd-dim { font-weight: 400; opacity: .8; font-variant-numeric: tabular-nums; }
.cd-open { font-size: 14px; font-weight: 500; display: inline-flex; align-items: center; min-height: 40px; }
.cd-player { position: relative; width: 100%; margin-top: 12px; padding-top: 56.25%; border-radius: 14px; overflow: hidden; background: #000; }
.cd-player iframe { position: absolute; inset: 0; top: 0; left: 0; width: 100%; height: 100%; border: 0; }

.cd-fig { margin: 0 auto !important; max-width: 480px; padding: 16px 16px 14px; border-radius: 14px; box-shadow: inset 0 0 0 1px var(--cd-line); color: var(--cd-text); }
.cd-fig .cd-fig-cap { margin: 0 0 12px !important; font-size: 13px; font-weight: 600; color: var(--cd-text2); opacity: 1 !important; text-align: var(--cd-align) !important; }
.cd-viz { display: block; width: 100%; height: auto; max-width: 448px !important; margin: 0 auto; }
.cd .cdv-a { fill: var(--cd-accent); }
.cd .cdv-as { stroke: var(--cd-accent); }
.cd-media { text-align: center; }
.cd-media img, .cd-a img, .cd-body img, .cd-q img { border-radius: 12px; max-height: 360px; vertical-align: middle; }
.cd-zoomable { cursor: zoom-in; }
.cd-zoom { position: fixed; z-index: 1000; top: 0; left: 0; right: 0; bottom: 0; display: flex; align-items: center; justify-content: center; padding: 20px; background: rgba(0, 0, 0, .86); cursor: zoom-out; margin: 0 !important; }
.cd-zoom img { max-width: 100%; max-height: 100%; border-radius: 10px; cursor: zoom-out; }
.cd-zoom-close { position: absolute; top: 12px; right: 12px; width: 40px; height: 40px; border-radius: 20px; border: 0; background: rgba(255, 255, 255, .16); color: #fff; font-size: 22px; line-height: 40px; cursor: pointer; }

.cd-source { font-size: 13px; color: var(--cd-text3); text-align: var(--cd-align); font-variant-numeric: tabular-nums; }
.cd-source a { color: var(--cd-text2); }

/* cloze */
.cd .cloze { font-weight: 650; color: var(--cd-accent); background: var(--cd-accent-soft); border-radius: 8px; padding: .02em .32em; -webkit-box-decoration-break: clone; box-decoration-break: clone; }
.cd-front .cloze, .cd-front-cloze .cloze { display: inline-block; min-width: 2.6em; padding: 0 .5em; border-radius: 999px; box-shadow: inset 0 0 0 1.5px var(--cd-accent-line); text-align: center; line-height: 1.35; }
.cd .cloze-inactive { font-weight: inherit; color: inherit; }

/* Anki's sound buttons */
.cd .replay-button { display: inline-flex; vertical-align: middle; margin: 4px; }
.cd .replay-button svg { width: 40px; height: 40px; }
.cd .replay-button svg circle { fill: var(--cd-bg2); stroke: var(--cd-line); }
.cd .replay-button svg path { fill: var(--cd-accent); stroke: none; }

@media (max-width: 480px) {
  .cd-front .cd-tag { display: none; }
  .card { --cd-q: ${Math.round(s.q * 0.9)}px; --cd-a: ${Math.round(s.a * 0.92)}px; }
  .cd-top { margin-bottom: 18px; }
  .cd-panel, .cd-wrote { padding: 12px 14px; }
  .cd-fig { padding: 12px 10px 10px; }
  .cd-context { padding: 0 14px; }
  .cd-context[open] { padding-bottom: 12px; }
  .cd ol > li { padding-left: 36px; }
  .cd th, .cd td { padding: 8px 11px; min-width: 76px; }
}
@media (prefers-reduced-motion: reduce) { .cd *, .cd *::before, .cd *::after { transition: none !important; animation: none !important; } }
`;
}

// ---------------------------------------------------------------- the study script
// Written as a normal function and inlined with toString(), so it can be read and linted.
// Rules: ES2017 only (old Android WebViews), no "{{" or "}}" (Anki's template syntax),
// everything scoped to the current DOM, one window listener for keys.
/* eslint-disable */
function cueDeckCard() {
  var doc = document, win = window;
  var STOP = ' a an and are as at be but by for from has have he her his i in into is it its of on or our she so than that the their them then there these they this to was we were what when where which who why will with you your not do does did can could would should also just very more most such each other only been being about over under between both after before because while if how '.split(' ');
  var stop = {};
  STOP.forEach(function (w) { if (w) stop[w] = 1; });

  function ready(fn) {
    if (doc.readyState === 'loading') doc.addEventListener('DOMContentLoaded', fn);
    else fn();
  }
  function $(sel, root) { return (root || doc).querySelector(sel); }
  function $$(sel, root) { return Array.prototype.slice.call((root || doc).querySelectorAll(sel)); }
  function txt(el) { return el ? (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim() : ''; }
  function el(tag, cls, html) {
    var e = doc.createElement(tag);
    if (cls) e.className = cls;
    if (html != null) e.innerHTML = html;
    return e;
  }
  function esc(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
  function fmt(sec) {
    sec = Math.max(0, Math.floor(sec));
    var h = Math.floor(sec / 3600), m = Math.floor(sec % 3600 / 60), s = sec % 60;
    return (h ? h + ':' + (m < 10 ? '0' : '') : '') + m + ':' + (s < 10 ? '0' : '') + s;
  }
  function hashStr(s) {
    var h = 2166136261;
    for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
    return (h >>> 0).toString(36);
  }
  function words(s) {
    var out = [];
    String(s).toLowerCase().replace(/[^0-9a-zÀ-ɏͰ-ϿЀ-ӿ぀-ヿ一-鿿]+/g, ' ').split(' ').forEach(function (w) {
      if (w && !stop[w]) out.push(w);
    });
    return out;
  }
  function same(a, b) {
    if (a === b) return true;
    var n = Math.min(a.length, b.length);
    return n >= 5 && a.slice(0, Math.max(5, n - 2)) === b.slice(0, Math.max(5, n - 2));
  }
  function hasWord(list, w) {
    for (var i = 0; i < list.length; i++) if (same(list[i], w)) return true;
    return false;
  }
  var PLAY = '<svg viewBox="0 0 10 10" aria-hidden="true"><path d="M2 1.2v7.6L8.6 5z"/></svg>';
  var CHEV = '<svg class="cd-chev" viewBox="0 0 10 10" aria-hidden="true"><path d="M3.2 1.4 6.8 5 3.2 8.6 2.4 7.8 5.2 5 2.4 2.2z"/></svg>';

  // ---- clip / timestamp
  function clipInfo() {
    var raw = txt($('.cd-data .cd-clipd'));
    var m = /^yt:([\w-]{6,})@(\d+)(?:-(\d+))?$/.exec(raw);
    if (m) {
      var s = +m[2];
      return { yt: m[1], start: s, end: m[3] ? +m[3] : s + 30, url: 'https://www.youtube.com/watch?v=' + m[1] + '&t=' + s + 's' };
    }
    m = /^url:(\S+)$/.exec(raw);
    var url = m ? m[1] : '';
    if (!url) {
      var a = $('.cd-source a[href]');
      url = a ? a.getAttribute('href') : '';
    }
    if (!url) return null;
    var t = /[?&#]t=(\d+)/.exec(url);
    return { yt: '', start: t ? +t[1] : null, url: url };
  }

  // ---- typed answer, carried from the front to the back
  function questionKey() {
    var q = $('.cd-q');
    if (!q) return '';
    var c = q.cloneNode(true);
    $$('.cloze', c).forEach(function (n) { n.parentNode.removeChild(n); });
    var m = /card(\d+)/.exec(doc.body ? doc.body.className : '');
    return hashStr((m ? m[1] : '') + '|' + txt(c));
  }
  function store(key, text) {
    win.__cueDeckTyped = { key: key, text: text };
    try { win.sessionStorage.setItem('cueDeckTyped', JSON.stringify(win.__cueDeckTyped)); } catch (e) { /* private mode */ }
  }
  function load() {
    var v = win.__cueDeckTyped;
    if (!v) {
      try { v = JSON.parse(win.sessionStorage.getItem('cueDeckTyped') || 'null'); } catch (e) { v = null; }
    }
    return v;
  }
  function showAnswer() {
    if (typeof win.pycmd === 'function') win.pycmd('ans');
    else if (typeof win.showAnswer === 'function') win.showAnswer();
    else if (typeof win.ankiShowAnswer === 'function') win.ankiShowAnswer();
  }

  function setupRecall(box, key) {
    if (box.getAttribute('data-cd')) return;
    box.setAttribute('data-cd', '1');
    var mode = box.getAttribute('data-mode');
    var open = $('.cd-recall-open', box), inner = $('.cd-recall-box', box), ta = $('textarea', box);
    box.hidden = false;
    if (mode === 'always') { open.hidden = true; inner.hidden = false; }
    open.addEventListener('click', function () {
      open.hidden = true; inner.hidden = false;
      try { ta.focus(); } catch (e) { /* ignore */ }
    });
    ['keydown', 'keyup', 'keypress'].forEach(function (t) {
      ta.addEventListener(t, function (e) {
        e.stopPropagation();
        if (t === 'keydown' && e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
          e.preventDefault();
          store(key, ta.value);
          showAnswer();
        }
      });
    });
    ta.addEventListener('input', function () { store(key, ta.value); });
  }

  function uniq(list) {
    var out = [], seen = {};
    list.forEach(function (w) { if (!seen[w]) { seen[w] = 1; out.push(w); } });
    return out;
  }
  function keyTerms() {
    var marked = words($$('.cd-back .cd-a b, .cd-back .cd-a strong, .cd-back .cloze').map(txt).join(' '));
    if (marked.length) return marked;
    var all = words(answerText());
    return all.length <= 4 ? all : [];
  }

  function answerText() {
    var parts = $$('.cd-back .cloze');
    if (parts.length) return parts.map(txt).join(' ');
    return txt($('.cd-back .cd-a'));
  }

  function setupWrote(box, key) {
    if (box.getAttribute('data-cd')) return;
    box.setAttribute('data-cd', '1');
    var v = load();
    if (!v || v.key !== key || !String(v.text || '').trim()) return;
    var typed = String(v.text).trim();
    var ans = words(answerText());
    var mine = words(typed);
    var hit = 0, seen = {};
    mine.forEach(function (w) { if (!seen[w] && hasWord(ans, w)) { hit++; seen[w] = 1; } });
    var uniqAns = {};
    ans.forEach(function (w) { uniqAns[w] = 1; });
    var total = Object.keys(uniqAns).length;
    var score = total ? hit / total : 0;
    // Key terms (bold words, cloze answers, or every word of a short answer) decide it when
    // the answer has them: recalling all of them counts as Close, whatever the filler.
    var keys = uniq(keyTerms());
    if (keys.length) {
      var keyHit = 0;
      keys.forEach(function (k) { if (hasWord(mine, k)) keyHit++; });
      score = Math.max(score, keyHit / keys.length);
    }
    // Same words in the same order. Two empty strings never match.
    var a = ans.join(' '), m = mine.join(' ');
    if (m && m === a) score = 1;
    var label = score >= 0.7 ? 'Close' : score >= 0.3 ? 'Partly' : 'Different';
    var cls = score >= 0.7 ? 'is-close' : score >= 0.3 ? 'is-partly' : 'is-diff';
    var marked = esc(typed).replace(/[^\s.,;:!?()"']+/g, function (w) {
      var n = words(w.replace(/&\w+;/g, ' '));
      return n.length && hasWord(ans, n[0]) ? '<span class="cd-hit">' + w + '</span>' : w;
    });
    box.innerHTML = '<div class="cd-wrote-head"><span class="cd-label">You wrote</span><span class="cd-match ' + cls + '">' + label + '</span></div><div class="cd-wrote-text">' + marked + '</div>';
    box.hidden = false;
  }

  function highlight(root, list, keys) {
    keys = keys || [];
    if (!list.length && !keys.length) return;
    var walker = doc.createTreeWalker(root, 4, null, false);
    var nodes = [], n;
    while ((n = walker.nextNode())) nodes.push(n);
    nodes.forEach(function (node) {
      var parts = node.nodeValue.split(/([0-9A-Za-zÀ-ɏͰ-ϿЀ-ӿ]+)/);
      if (parts.length < 2) return;
      var frag = doc.createDocumentFragment(), changed = false;
      parts.forEach(function (p, i) {
        var w = p.toLowerCase();
        if (i % 2 === 1 && !stop[w] && ((w.length >= 2 && hasWord(keys, w)) || (w.length >= 4 && hasWord(list, w)))) {
          var m = el('span', 'cd-hl'); m.textContent = p; frag.appendChild(m); changed = true;
        } else if (p) frag.appendChild(doc.createTextNode(p));
      });
      if (changed) node.parentNode.replaceChild(frag, node);
    });
  }

  function toggle(details) {
    if (details) details.open = !details.open;
  }

  function closeZoom() {
    $$('.cd-zoom').forEach(function (z) { z.parentNode.removeChild(z); });
  }
  function zoom(img) {
    closeZoom();
    var host = img.closest ? img.closest('.cd') : null;
    var z = el('div', 'cd-zoom');
    z.setAttribute('role', 'dialog');
    z.setAttribute('aria-label', 'Image');
    var big = el('img'); big.src = img.currentSrc || img.src; big.alt = img.alt || '';
    var x = el('button', 'cd-zoom-close', '&times;'); x.type = 'button'; x.setAttribute('aria-label', 'Close');
    z.appendChild(big); z.appendChild(x);
    z.addEventListener('click', function (e) { e.stopPropagation(); closeZoom(); });
    (host || doc.body).appendChild(z);
  }

  function setupClip(box, info) {
    if (box.getAttribute('data-cd')) return;
    box.setAttribute('data-cd', '1');
    if (!info || !info.url) return;
    var mode = box.getAttribute('data-mode');
    var at = info.start != null ? fmt(info.start) : '';
    var row = el('div', 'cd-clip-row');
    if (mode === 'button' && info.yt) {
      var btn = el('button', 'cd-btn cd-watch', PLAY + '<span>Watch this moment</span>' + (at ? '<span class="cd-dim">' + at + '</span>' : '') + '<kbd>W</kbd>');
      btn.type = 'button';
      var link = el('a', 'cd-open', 'Open video');
      link.href = info.url;
      link.target = '_blank';
      link.rel = 'noopener';
      var player = el('div', 'cd-player');
      player.hidden = true;
      btn.addEventListener('click', function () {
        if (player.hidden) {
          var lead = Math.max(0, info.start - 2);
          var f = doc.createElement('iframe');
          f.src = 'https://www.youtube-nocookie.com/embed/' + info.yt + '?start=' + lead + '&end=' + Math.max(lead + 5, info.end) + '&playsinline=1&rel=0&modestbranding=1&autoplay=1';
          f.title = 'Video';
          f.setAttribute('allow', 'autoplay; encrypted-media; picture-in-picture; fullscreen');
          f.setAttribute('allowfullscreen', '');
          f.setAttribute('referrerpolicy', 'strict-origin-when-cross-origin');
          player.appendChild(f);
          player.hidden = false;
          btn.querySelector('span').textContent = 'Hide video';
        } else {
          player.innerHTML = '';
          player.hidden = true;
          btn.querySelector('span').textContent = 'Watch this moment';
        }
      });
      row.appendChild(btn);
      row.appendChild(link);
      box.appendChild(row);
      box.appendChild(player);
    } else {
      var a = el('a', 'cd-btn cd-watch', PLAY + '<span>' + (at ? 'Open video at ' + at : 'Open video') + '</span>');
      a.href = info.url;
      a.target = '_blank';
      a.rel = 'noopener';
      row.appendChild(a);
      box.appendChild(row);
    }
    box.hidden = false;
  }

  function setupTop(top, info) {
    if (top.getAttribute('data-cd')) return;
    top.setAttribute('data-cd', '1');
    var time = $('.cd-time', top);
    // Never on the front (it would jump to the answer). On the back only when nothing else
    // shows the moment: the Watch button and the "From the video" row carry it.
    var elsewhere = $('.cd-clip') || $('.cd-context');
    if (time && $('.cd-back') && !elsewhere && info && info.url && info.start != null) {
      time.href = info.url;
      time.target = '_blank';
      time.rel = 'noopener';
      time.innerHTML = PLAY + '<span>' + fmt(info.start) + '</span>';
      time.title = 'Open the video at this moment';
      time.hidden = false;
    }
    var deck = $('.cd-deck', top);
    if (deck) {
      var d = txt(deck).split('::').pop();
      if (!d || d === 'Default') deck.hidden = true;
      else deck.textContent = d;
    }
    var tagsHost = $('.cd-tags', top);
    if (tagsHost) {
      var raw = txt($('.cd-data .cd-tagd'));
      var shown = 0;
      raw.split(/\s+/).forEach(function (t) {
        var name = t.split('::').pop().replace(/_/g, ' ');
        if (!t || /^cuedeck$/i.test(t) || /^leech$|^marked$/i.test(t) || shown >= 3) return;
        var chip = el('span', 'cd-chip cd-tag');
        chip.textContent = '#' + name;
        top.appendChild(chip);
        shown++;
      });
      tagsHost.parentNode.removeChild(tagsHost);
    }
  }

  function onKey(e) {
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
    var t = e.target;
    var tag = t && t.tagName ? t.tagName.toLowerCase() : '';
    if (tag === 'input' || tag === 'textarea' || tag === 'select' || (t && t.isContentEditable)) return;
    var k = (e.key || '').toLowerCase();
    if (k === 'escape') {
      if ($('.cd-zoom')) { e.preventDefault(); e.stopPropagation(); closeZoom(); }
      return;
    }
    if (e.shiftKey) return;
    if (k === 'h') toggle($('.cd-hint'));
    else if (k === 'c') toggle($('.cd-context'));
    else if (k === 'w') { var b = $('.cd-watch'); if (b) b.click(); }
    else return;
  }

  ready(function () {
    var back = $('.cd-back');
    var key = questionKey();
    // A fresh front: forget whatever was typed on the previous card.
    if (!back) {
      win.__cueDeckTyped = null;
      try { win.sessionStorage.removeItem('cueDeckTyped'); } catch (e) { /* ignore */ }
    }
    var info = clipInfo();
    $$('.cd-top').forEach(function (top) { setupTop(top, info); });
    $$('.cd-hint').forEach(function (d) {
      if (d.getAttribute('data-cd')) return;
      d.setAttribute('data-cd', '1');
      var s = $('summary', d);
      if (s && !$('.cd-chev', s)) s.insertAdjacentHTML('afterbegin', CHEV);
      if (s) s.insertAdjacentHTML('beforeend', '<kbd>H</kbd>');
      d.addEventListener('toggle', function () {
        var label = $('span', s);
        if (label) label.textContent = d.open ? 'Hide hint' : 'Show hint';
      });
    });
    if (!back) $$('.cd-recall').forEach(function (b) { setupRecall(b, key); });
    if (back) {
      $$('.cd-wrote').forEach(function (b) { setupWrote(b, key); });
      var ans = words(answerText());
      $$('.cd-context').forEach(function (d) {
        if (d.getAttribute('data-cd')) return;
        d.setAttribute('data-cd', '1');
        var s = $('summary', d);
        if (s) {
          if (!$('.cd-chev', s)) s.insertAdjacentHTML('afterbegin', CHEV);
          var tm = $('.cd-ctime', s);
          if (tm && info && info.start != null) tm.textContent = fmt(info.start);
          s.insertAdjacentHTML('beforeend', '<kbd>C</kbd>');
        }
        var q = $('.cd-quote', d);
        if (q) highlight(q, ans, keyTerms());
      });
      $$('.cd-clip').forEach(function (b) { setupClip(b, info); });
      if ($('.cd-clip:not([hidden])')) {
        $$('.cd-source').forEach(function (src) {
          var last = src.lastChild;
          if (last && last.nodeType === 3) last.nodeValue = last.nodeValue.replace(/\s*·\s*(\d+:)?\d+:\d\d\s*$/, '');
        });
      }
    }
    $$('.cd img').forEach(function (img) {
      if (img.getAttribute('data-cd') || (img.closest && img.closest('.cd-zoom, .replay-button'))) return;
      img.setAttribute('data-cd', '1');
      img.classList.add('cd-zoomable');
      img.addEventListener('click', function (e) { e.preventDefault(); zoom(img); });
    });
    if (!win.__cueDeckKeys) {
      win.__cueDeckKeys = true;
      doc.addEventListener('keydown', onKey);
    }
  });
}
/* eslint-enable */

export const CARD_SCRIPT = `<script>\n(${cueDeckCard.toString().replace(/\n\s*/g, '\n')})();\n</script>`;

// ---------------------------------------------------------------- templates
// In the markup (not only added by the script) so AnkiWeb, which runs no scripts, shows it too.
const CHEV_SVG = '<svg class="cd-chev" viewBox="0 0 10 10" aria-hidden="true"><path d="M3.2 1.4 6.8 5 3.2 8.6 2.4 7.8 5.2 5 2.4 2.2z"/></svg>';

function topLine(d, { reverse = false } = {}) {
  const bits = [];
  if (d.showDeck) bits.push('<span class="cd-chip cd-deck">{{Subdeck}}</span>');
  bits.push('<a class="cd-chip cd-time" hidden></a>');
  if (reverse) bits.push('<span class="cd-chip cd-rev">Reverse</span>');
  if (d.showTags) bits.push('<span class="cd-tags" hidden></span>');
  return `<div class="cd-top">${bits.join('')}</div>`;
}

const DATA = '<div class="cd-data" hidden><span class="cd-clipd">{{Clip}}</span><span class="cd-tagd">{{Tags}}</span></div>';

function hintBlock(d) {
  if (d.hintButton) {
    return `{{#Hint}}<details class="cd-hint"><summary>${CHEV_SVG}<span>Show hint</span></summary><div class="cd-hint-body">{{Hint}}</div></details>{{/Hint}}`;
  }
  return '{{#Hint}}<div class="cd-hint-plain"><span class="cd-label">Hint</span>{{Hint}}</div>{{/Hint}}';
}

function recallBlock(d) {
  if (d.recall === 'off') return '';
  return `<div class="cd-recall" data-mode="${d.recall}" hidden>`
    + '<button type="button" class="cd-btn cd-recall-open">Type your answer</button>'
    + '<div class="cd-recall-box" hidden><textarea rows="2" placeholder="Type your answer" aria-label="Your answer" autocomplete="off" autocorrect="off" autocapitalize="off" spellcheck="false"></textarea>'
    + '<div class="cd-recall-help">Enter shows the answer. Shift+Enter adds a line.</div></div></div>';
}

function backPanels(d) {
  const out = [];
  out.push('<div class="cd-wrote" hidden></div>');
  out.push('{{#Diagram}}<div class="cd-diagram">{{Diagram}}</div>{{/Diagram}}');
  out.push('{{#Media}}<div class="cd-media">{{Media}}</div>{{/Media}}');
  // For cloze notes the Extra field holds the explanation; same panel either way.
  out.push('{{#Extra}}<div class="cd-panel cd-extra"><span class="cd-label">Note</span><div class="cd-body">{{Extra}}</div></div>{{/Extra}}');
  if (d.context) {
    out.push('{{#Context}}<details class="cd-panel cd-context"><summary>' + CHEV_SVG + '<span>From the video</span> <span class="cd-ctime"></span></summary>'
      + '<blockquote class="cd-quote">{{Context}}</blockquote></details>{{/Context}}');
  }
  if (d.clip !== 'off') out.push(`<div class="cd-clip" data-mode="${d.clip}" hidden></div>`);
  out.push('{{#Source}}<div class="cd-source">{{Source}}</div>{{/Source}}');
  return out.join('\n');
}

function front(d, field, opts = {}) {
  return `{{#${field}}}
<div class="cd cd-front">
${topLine(d, opts)}
<div class="cd-q">{{${field}}}</div>
${opts.hint === false ? '' : hintBlock(d)}
${recallBlock(d)}
${DATA}
</div>
{{/${field}}}
${CARD_SCRIPT}`;
}

function back(d, field) {
  return `<div class="cd-frontside">{{FrontSide}}</div>
<div id="answer" class="cd-sep"></div>
<div class="cd cd-back">
<div class="cd-a">{{${field}}}</div>
${backPanels(d)}
</div>
${CARD_SCRIPT}`;
}

function clozeFront(d) {
  return `<div class="cd cd-front cd-front-cloze">
${topLine(d)}
<div class="cd-q">{{cloze:Text}}</div>
${hintBlock(d)}
${recallBlock(d)}
${DATA}
</div>
${CARD_SCRIPT}`;
}

function clozeBack(d) {
  return `<div class="cd cd-back cd-back-cloze">
${topLine(d)}
<div class="cd-q">{{cloze:Text}}</div>
${backPanels(d)}
${DATA}
</div>
${CARD_SCRIPT}`;
}

const modelCache = new Map();

// The three CueDeck note types for a design (settings.design). Ids and names never change.
export function buildModels(design) {
  const d = normalizeDesign(design);
  const key = designKey(d);
  if (modelCache.has(key)) return modelCache.get(key);
  const css = buildCss(d);
  const models = {
    basic: {
      id: IDS.basic, name: NAMES.basic, type: 0, fields: [...FIELDS.basic], css,
      templates: [{ name: 'Card 1', qfmt: front(d, 'Front'), afmt: back(d, 'Back') }],
    },
    reversed: {
      id: IDS.reversed, name: NAMES.reversed, type: 0, fields: [...FIELDS.reversed], css,
      templates: [
        { name: 'Forward', qfmt: front(d, 'Front'), afmt: back(d, 'Back') },
        { name: 'Reverse', qfmt: front(d, 'Back', { reverse: true, hint: false }), afmt: back(d, 'Front') },
      ],
    },
    cloze: {
      id: IDS.cloze, name: NAMES.cloze, type: 1, fields: [...FIELDS.cloze], css,
      templates: [{ name: 'Cloze', qfmt: clozeFront(d), afmt: clozeBack(d) }],
    },
  };
  for (const m of Object.values(models)) m.css = withTemplateMark(m.css, m.templates);
  modelCache.set(key, models);
  return models;
}

export const MODELS = buildModels(DEFAULTS.design);
// Kept for older imports: the default styling.
export const CSS = MODELS.basic.css;

// ---------------------------------------------------------------- notes
// Only http(s) links: a set's url can come from an imported file or the sync file, and a
// javascript: link would run in Anki or in an exported page when clicked.
export function sourceUrl(source, t) {
  if (!source?.url) return '';
  if (source.videoId) return `https://www.youtube.com/watch?v=${encodeURIComponent(source.videoId)}${t != null && isFinite(t) ? `&t=${Math.floor(t)}s` : ''}`;
  if (!/^https?:\/\//i.test(String(source.url))) return '';
  if (t == null || !isFinite(t)) return source.url;
  // Media fragments work for direct video files and many players; harmless elsewhere.
  return source.url.replace(/#.*$/, '') + `#t=${Math.floor(t)}`;
}

export function sourceHtml(source, t) {
  if (!source) return '';
  const url = sourceUrl(source, t);
  const label = escapeHtml(source.title || source.url || 'Source');
  const time = t != null ? ` · ${fmtTime(t)}` : '';
  return url ? `<a href="${escapeHtml(url)}">${label}</a>${time}` : `${label}${time}`;
}

// Clip field: "yt:<id>@<start>-<end>" for YouTube, "url:<url>" elsewhere, '' when unknown.
export function clipValue(source, t) {
  if (!source || t == null || !isFinite(t)) return '';
  const start = Math.max(0, Math.floor(t));
  if (source.videoId && /^[\w-]{6,}$/.test(source.videoId)) return `yt:${source.videoId}@${start}-${start + 30}`;
  const url = sourceUrl(source, t);
  return /^https?:\/\//i.test(url) ? `url:${escapeHtml(url.replace(/\s/g, '%20'))}` : '';
}

// Convert a CueDeck card into an Anki note description.
// opts: { source, includeSource, includeMedia, baseTags[], design }
export function cardToNote(card, opts = {}) {
  const { source, includeSource = true, includeMedia = true } = opts;
  // Anki runs card JavaScript, and a card's text can come from an imported file or the sync file:
  // only the allowed formatting goes into a field, and media only as real data URLs.
  card = { ...card, front: sanitizeHtml(card.front || ''), back: sanitizeHtml(card.back || ''), hint: sanitizeHtml(card.hint || ''), extra: sanitizeHtml(card.extra || '') };
  if (card.image && !isDataUrl(card.image, 'image')) delete card.image;
  if (card.audio && !isDataUrl(card.audio, 'audio')) delete card.audio;
  const media = [];
  let mediaHtml = '';
  let frontPicture = '';
  if (includeMedia && card.image) {
    const name = `cuedeck-${hash(card.image)}.${extForMime(dataUrlMime(card.image))}`;
    media.push({ name, dataUrl: card.image });
    // A picture the question needs goes on the front (it then shows on the back too, under the question).
    if (card.imageSide === 'front' && card.type !== 'cloze') frontPicture = `<div class="cd-media"><img src="${name}"></div>`;
    else mediaHtml += `<img src="${name}">`;
  }
  if (includeMedia && card.audio) {
    const name = `cuedeck-${hash(card.audio)}.${extForMime(dataUrlMime(card.audio))}`;
    media.push({ name, dataUrl: card.audio });
    mediaHtml += `[sound:${name}]`;
  }
  const src = includeSource ? sourceHtml(source, card.t) : '';
  const clip = includeSource ? clipValue(source, card.t) : '';
  const context = card.context ? escapeHtml(String(card.context).replace(/\s+/g, ' ').trim()) : '';
  const hint = card.hint || '';
  const tags = [...new Set([...(opts.baseTags || []), ...(card.tags || [])].map(cleanTag).filter(Boolean))];
  const kind = card.type === 'cloze' ? 'cloze' : card.type === 'reversed' ? 'reversed' : 'basic';
  const vis = opts.includeDiagram === false ? null : cardVisual(card);
  const diagram = vis ? renderVisual(vis) : '';
  const fields = kind === 'cloze'
    ? { Text: ensureCloze(card.front || ''), Hint: hint, Extra: [card.back, card.extra].filter(Boolean).join('<br><br>'), Diagram: diagram, Context: context, Media: mediaHtml, Source: src, Clip: clip }
    : { Front: (card.front || '') + frontPicture, Back: card.back || '', Hint: hint, Extra: card.extra || '', Diagram: diagram, Context: context, Media: mediaHtml, Source: src, Clip: clip };
  // GUID from the source + original card id keeps re-imports of the same card as updates.
  const guid = 'cd' + hash((source?.videoId || source?.url || '') + '|' + (card.id || card.front));
  return { kind, model: buildModels(opts.design)[kind], fields, tags, guid, media };
}

export function ensureCloze(text) {
  if (/\{\{c\d+::/.test(text)) return text;
  return `{{c1::${text}}}`;
}

export function clozeNumbers(text) {
  const nums = new Set();
  const re = /\{\{c(\d+)::/g;
  let m;
  while ((m = re.exec(text))) nums.add(+m[1]);
  return [...nums].sort((a, b) => a - b);
}
