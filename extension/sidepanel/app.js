// CueDeck side panel controller.
import { h, icon, toast, errorText, debounce } from './ui.js';
import { loadSettings, saveSettings } from '../lib/settings.js';
import { probeFrame, ytInfo, ytTranscript, collectCaptions, videoOp } from '../lib/page.js';
import { parseJson3, parseInnertubeTranscript, parseAny, parsePlain, finalize, transcriptDuration, sliceSegments, paragraphs } from '../lib/transcript.js';
import { generateCards, cardsFromText, rewriteCard, warmUpCards } from '../lib/generate.js';
import { GeminiProvider, makeProvider, canSeeImages, PROVIDERS } from '../lib/providers.js';
import { putSet, findByKey, getSet, changeListeners } from '../lib/db.js';
import { scheduleSync } from '../lib/sync.js';
import { uid, fmtTime } from '../lib/util.js';
import { shownName, templateDeckName, renameSet } from '../lib/deck-name.js';
import { readPdf, pdfSegments, renderPdfPages, figureMarker } from '../lib/pdf.js';
import { OCR_SYSTEM, OCR_PROMPT, OCR_SCHEMA, parseOcr, placeFigures, textBlocks, cropFigure, pagePicture } from '../lib/pdf-ocr.js';
import { renderCreate } from './create-view.js';
import { renderCards, appendCardNodes } from './cards-view.js';
import { renderLibrary } from './library-view.js';
import { openReview } from './review.js';
import { renderSettings } from './settings-view.js';
import { openRebuild } from './rebuild-view.js';

const app = {
  settings: null,
  view: 'create',
  tabId: null,
  windowId: null,
  page: null, // {url,title,site,restricted}
  source: null, // {kind:'youtube'|'video'|'page'|'text'|'pdf', key, url, videoId, title, channel, duration, frameId, videoIndex, src; pdf: pages, fileName}
  pdf: null, // a PDF being read: {status:'reading'|'scanned'|'error', name, done, total, message, abort}
  pdfBase: null, // the tab's own source key while a PDF is open, so a reload of that tab keeps the PDF
  transcript: null, // {segs, label, via, lang, options:[{key,label}], key}
  tStatus: 'idle', // idle | loading | ready | none | error
  tError: '',
  tLog: [],
  set: null,
  gen: null, // {abort, progress, status}
  live: { on: false, lastEnd: null },
  stt: null, // {sessionId, mode, status}
  video: null, // {currentTime, duration, paused, rate}
  timeline: [],
};
window.cuedeck = app; // handy for debugging from the panel's devtools

// ---------- settings ----------
app.updateSettings = async (mutate, { rerender = false } = {}) => {
  mutate(app.settings);
  await saveSettings(app.settings);
  if (rerender) app.render();
};

// ---------- tab / frame helpers ----------
async function exec(func, args = [], { frameIds, allFrames = false, world = 'ISOLATED' } = {}) {
  const target = { tabId: app.tabId };
  if (allFrames) target.allFrames = true;
  else if (frameIds) target.frameIds = frameIds;
  const res = await chrome.scripting.executeScript({ target, func, args, world });
  return res;
}
app.exec = exec;

async function execOne(func, args, frameId, world) {
  const res = await exec(func, args, { frameIds: [frameId ?? 0], world });
  return res?.[0]?.result;
}

app.videoOp = async (op, arg) => {
  const s = app.source;
  if (!s || s.frameId == null) throw new Error('No video on this page.');
  const r = await execOne(videoOp, [s.videoIndex ?? 0, op, arg ?? null], s.frameId, 'ISOLATED');
  if (r?.error) throw new Error(r.error === 'no-video' ? 'The video is no longer on the page.' : r.error);
  return r;
};

app.seek = async (t) => {
  if (t == null) return;
  try { await app.videoOp('seek', t); } catch (e) { toast(e.message, { kind: 'error' }); }
};

// ---------- detection ----------
let detecting = null;
app.detect = async ({ force = false } = {}) => {
  if (detecting) return detecting;
  detecting = (async () => {
    // ?tab=<id> pins the panel to one tab (used when the panel is opened as a page, e.g. in tests).
    const pinned = +new URLSearchParams(location.search).get('tab');
    const [tab] = pinned ? [await chrome.tabs.get(pinned).catch(() => null)] : await chrome.tabs.query({ active: true, lastFocusedWindow: true });
    if (!tab) return;
    app.tabId = tab.id;
    app.windowId = tab.windowId;
    const restricted = !/^(https?|file):/.test(tab.url || '') || /chrome\.google\.com\/webstore|chromewebstore\.google\.com/.test(tab.url || '');
    app.page = { url: tab.url, title: tab.title, restricted };
    if (restricted) {
      setSource({ kind: 'page', key: 'page:' + (tab.url || ''), url: tab.url, title: tab.title }, force);
      return;
    }
    let frames = [];
    try {
      frames = (await exec(probeFrame, [], { allFrames: true })).filter((r) => r.result).map((r) => ({ frameId: r.frameId, ...r.result }));
    } catch (e) {
      app.page.restricted = true;
      app.page.error = e.message;
      setSource({ kind: 'page', key: 'page:' + tab.url, url: tab.url, title: tab.title }, force);
      return;
    }
    const top = frames.find((f) => f.isTop) || frames[0];
    app.page.site = top?.site;
    // YouTube (top page or an embedded player).
    const yt = frames.find((f) => f.isTop && f.ytId) || frames.filter((f) => f.ytId && f.videos.length).sort((a, b) => maxArea(b) - maxArea(a))[0];
    if (yt) {
      const v = bestVideo([yt]);
      setSource({
        kind: 'youtube', key: 'yt:' + yt.ytId, videoId: yt.ytId, url: `https://www.youtube.com/watch?v=${yt.ytId}`,
        title: yt.isTop ? cleanYtTitle(yt.title) : (top?.title || 'YouTube video'), channel: '', duration: v?.duration ?? null,
        frameId: yt.frameId, videoIndex: v?.i ?? 0, site: 'youtube.com',
      }, force);
      return;
    }
    const best = bestVideo(frames);
    if (best) {
      const url = (top?.url || tab.url).replace(/#.*$/, '');
      setSource({
        kind: 'video', key: 'url:' + url, url, title: top?.title || tab.title, site: top?.site,
        duration: best.duration, frameId: best.frameId, videoIndex: best.i, src: best.src,
      }, force);
      return;
    }
    const url = (top?.url || tab.url).replace(/#.*$/, '');
    setSource({ kind: 'page', key: 'url:' + url, url, title: top?.title || tab.title, site: top?.site }, force);
  })().finally(() => { detecting = null; });
  return detecting;
};

function maxArea(f) { return Math.max(0, ...f.videos.map((v) => v.area)); }
function bestVideo(frames) {
  let best = null;
  for (const f of frames) {
    for (const v of f.videos) {
      if (!v.visible && !(v.duration > 0)) continue;
      const score = v.area * (v.paused ? 1 : 2) * (v.duration > 20 ? 1 : 0.1);
      if (!best || score > best.score) best = { ...v, frameId: f.frameId, score };
    }
  }
  return best;
}
function cleanYtTitle(t) { return String(t || '').replace(/^\(\d+\)\s*/, '').replace(/ - YouTube$/, ''); }

async function setSource(src, force) {
  // A PDF stays open while the panel's tab is the same page; another page or "Look again" replaces it.
  if (app.source?.kind === 'pdf' && !force && src.key === app.pdfBase) return;
  const same = app.source?.key === src.key;
  if (!same && (app.source?.kind === 'pdf' || app.pdf)) { app.pdf?.abort?.abort(); app.pdf = null; app.pdfBase = null; }
  if (same && !force) {
    // Same video: refresh frame info (YouTube can rebuild the player).
    // YouTube's own length (from loadYouTube) wins: during an ad the <video> element is the ad.
    Object.assign(app.source, { frameId: src.frameId, videoIndex: src.videoIndex, duration: app.source.durationFixed ? app.source.duration : (src.duration ?? app.source.duration) });
    app.render();
    return;
  }
  if (app.live.on && !same) app.setLive(false);
  app.source = src;
  app.transcript = null;
  app.tStatus = 'idle';
  app.tError = '';
  app.tLog = [];
  app.live.lastEnd = null;
  capsSeen = null;
  // Reopen this video's card set if we've seen it before.
  const existing = (await findByKey(src.key).catch(() => []))?.sort((a, b) => b.updatedAt - a.updatedAt)[0];
  app.set = existing || newSet(src);
  if (existing?.transcript?.segs?.length && src.kind === 'page') {
    app.transcript = existing.transcript;
    app.tStatus = 'ready';
  }
  updateBadge();
  app.render();
  if (src.kind === 'youtube' || src.kind === 'video') app.loadTranscript();
}

function newSet(src) {
  return { id: uid(), key: src.key, source: pickSource(src), cards: [], deckName: '', createdAt: Date.now() };
}
function pickSource(s) {
  if (s.kind === 'pdf') return { kind: 'pdf', title: s.title, pages: s.pages, fileName: s.fileName };
  return { kind: s.kind, url: s.url, videoId: s.videoId, title: s.title, channel: s.channel, duration: s.duration, site: s.site };
}

// ---------- PDF ----------
export const isPdfFile = (f) => !!f && (f.type === 'application/pdf' || /\.pdf$/i.test(f.name || ''));
app.isPdf = () => (app.set?.source?.kind || app.source?.kind) === 'pdf';

// Read a PDF the person picked or dropped. Its pages become the "transcript" (segments that
// hold page numbers, lib/pdf.js), and the set's source is { kind: 'pdf', title, pages, fileName }.
app.loadPdf = async (file) => {
  if (!file) return;
  if (!isPdfFile(file)) { toast('That file is not a PDF.', { kind: 'error' }); return; }
  if (app.gen) { toast('Cards are still being made. Cancel them or wait, then open the PDF.', { kind: 'error' }); return; }
  app.pdf?.abort?.abort();
  const abort = new AbortController();
  const job = { status: 'reading', name: file.name, done: 0, total: 0, abort };
  app.pdf = job;
  if (app.view !== 'create') app.view = 'create';
  app.render();
  try {
    const bytes = await file.arrayBuffer();
    const doc = await readPdf(bytes, {
      fileName: file.name, signal: abort.signal,
      onProgress: (p) => { job.done = p.done; job.total = p.total; app.renderSoft(); },
    });
    if (app.pdf !== job) return;
    if (doc.scanned && !canSeeImages(app.settings)) {
      Object.assign(job, { status: 'scanned', message: 'This PDF is scanned pages: pictures of text.', total: doc.numPages });
      app.render();
      return;
    }
    if (doc.emptyPages.length || doc.figures.length) {
      await readPictures(bytes, doc, job);
      if (app.pdf !== job) return;
    }
    if (!doc.pages.some((p) => p.text)) {
      Object.assign(job, { status: 'error', message: 'No text could be read from this PDF, not even with the AI.' });
      app.render();
      return;
    }
    const base = app.source?.kind === 'pdf' ? app.pdfBase : app.source?.key ?? null;
    if (app.live.on) app.setLive(false);
    const src = { kind: 'pdf', key: `pdf:${file.name}:${file.size}`, title: doc.title, pages: doc.numPages, fileName: file.name, frameId: null };
    const existing = (await findByKey(src.key).catch(() => []))?.sort((a, b) => b.updatedAt - a.updatedAt)[0];
    if (app.pdf !== job) return;
    app.pdf = null;
    app.pdfBase = base;
    app.source = src;
    app.set = existing || newSet(src);
    app.set.source = { ...pickSource(src), title: existing?.source?.title || src.title };
    app.transcript = { segs: pdfSegments(doc.pages), label: 'PDF', via: 'pdf', key: 'pdf', options: [], pages: doc.numPages, emptyPages: doc.emptyPages, readPages: doc.readPages || [] };
    // Pictures cut from the pages: cards that ask about "[Figure n]" show it (lib/generate.js).
    app.set.figures = doc.cutFigures || [];
    app.set.transcript = app.transcript;
    app.tStatus = 'ready';
    app.tError = '';
    app.tLog = [];
    app.rangeSel = { kind: 'all' };
    app.video = null;
    updateBadge();
    saveSetSoon();
    app.render();
  } catch (e) {
    if (app.pdf !== job) return;
    if (e.name === 'AbortError') { app.pdf = null; app.render(); return; }
    Object.assign(job, { status: 'error', message: errorText(e) });
    app.render();
  }
};

// Scanned pages are read by the AI from a picture of the page; pictures on every page that has
// them are cut out. Fills doc.pages[n].text/blocks, doc.emptyPages (pages still without text),
// doc.readPages and doc.cutFigures ([{ n, page, label, image }]). Up to 3 pages are with the AI at once.
async function readPictures(bytes, doc, job) {
  const scanned = new Set(canSeeImages(app.settings) ? doc.emptyPages : []);
  const figuresByPage = new Map();
  for (const f of doc.figures) figuresByPage.set(f.page, [...(figuresByPage.get(f.page) || []), f]);
  const todo = [...new Set([...scanned, ...figuresByPage.keys()])].sort((a, b) => a - b);
  if (!todo.length) return;
  const provider = scanned.size ? makeProvider(app.settings, { onStatus: (m) => { job.note = m; app.renderSoft(); } }) : null;
  const who = PROVIDERS[app.settings.provider]?.label || 'the AI';
  Object.assign(job, { phase: scanned.size ? 'ocr' : 'pictures', done: 0, total: todo.length, who, note: '' });
  app.render();

  const cut = [];
  const read = new Map(); // page → { text, figures }
  let failed = 0, lastError = null;
  const inFlight = new Set();
  const finishPage = () => { job.done += 1; app.renderSoft(); };
  await renderPdfPages(bytes, todo, {
    signal: job.abort.signal, maxSide: 1600,
    // A page that couldn't be drawn still counts toward the progress; a scanned one is left out.
    skip: (n) => { if (scanned.has(n)) failed += 1; finishPage(); },
    each: async (n, canvas) => {
      // Text pages: cut their embedded pictures now (the canvas is gone after this call).
      for (const f of figuresByPage.get(n) || []) {
        const image = cropFigure(canvas, f.box, { trim: false });
        if (image) cut.push({ n: f.n, page: n, label: f.labels.join(', '), image });
      }
      if (!scanned.has(n)) { finishPage(); return; }
      // Scanned pages: send the page, then cut its figures from a copy of the canvas.
      const copy = document.createElement('canvas');
      copy.width = canvas.width; copy.height = canvas.height;
      copy.getContext('2d').drawImage(canvas, 0, 0);
      const picture = pagePicture(canvas);
      const task = (async () => {
        try {
          const out = await provider.generate({ system: OCR_SYSTEM, user: OCR_PROMPT, schema: OCR_SCHEMA, images: [picture], signal: job.abort.signal });
          read.set(n, { read: parseOcr(out), canvas: copy });
        } catch (e) {
          if (e.name === 'AbortError') throw e;
          failed += 1; lastError = e;
        } finally { finishPage(); }
      })();
      inFlight.add(task);
      task.finally(() => inFlight.delete(task)).catch(() => {});
      if (inFlight.size >= 3) await Promise.race(inFlight).catch(() => {});
    },
  });
  await Promise.all(inFlight);
  if (job.abort.signal.aborted) throw Object.assign(new Error('Cancelled'), { name: 'AbortError' });

  // Number the read pages' figures after the text pages' ones, in page order, and cut them out.
  let next = doc.figures.length + 1;
  doc.readPages = [];
  for (const n of [...read.keys()].sort((a, b) => a - b)) {
    const { read: r, canvas } = read.get(n);
    const placed = placeFigures(r, n, next);
    next += placed.figures.length;
    for (const f of placed.figures) {
      const image = cropFigure(canvas, f.box);
      if (image) cut.push({ n: f.n, page: n, label: f.label, image });
    }
    canvas.width = canvas.height = 0;
    const page = doc.pages.find((p) => p.n === n);
    if (page && placed.text) {
      // A figure that couldn't be cut keeps its words but loses its marker number.
      const have = new Set(cut.map((c) => c.n));
      const text = placed.text.replace(/\[Figure (\d+)(?::([^\]\n]*))?\]/g, (m, k, l) => (have.has(+k) ? m : (l || '').trim()));
      page.text = text;
      page.blocks = textBlocks(text);
      doc.readPages.push(n);
    }
  }
  doc.emptyPages = doc.pages.filter((p) => !p.text).map((p) => p.n);
  doc.cutFigures = cut.sort((a, b) => a.n - b.n);
  // Text pages whose picture couldn't be cut: drop the marker, keep its words.
  const have = new Set(cut.map((c) => c.n));
  for (const p of doc.pages) {
    if (!p.text || doc.readPages.includes(p.n)) continue;
    p.blocks = p.blocks.map((b) => {
      const m = /^\[Figure (\d+)(?::\s*([^\]]*))?\]$/.exec(b.text);
      return m && !have.has(+m[1]) ? { ...b, text: (m[2] || '').trim() } : b;
    }).filter((b) => b.text);
    p.text = p.blocks.map((b) => b.text).join('\n\n');
  }
  if (failed && !doc.readPages.length) {
    throw lastError || new Error(`${who} couldn't read the scanned pages.`);
  }
  if (failed) toast(`${failed === 1 ? 'One scanned page' : `${failed} scanned pages`} couldn't be read and ${failed === 1 ? 'is' : 'are'} left out.`, { kind: 'error' });
}

app.cancelPdf = () => {
  app.pdf?.abort?.abort();
  app.pdf = null;
  app.render();
};

// Close the open PDF and go back to what the tab shows.
app.closePdf = () => {
  app.pdf?.abort?.abort();
  app.pdf = null;
  app.pdfBase = null;
  app.detect({ force: true });
};

// ---------- transcript ----------
app.loadTranscript = async (choiceKey) => {
  const src = app.source;
  if (!src || (src.kind !== 'youtube' && src.kind !== 'video')) return;
  app.tStatus = 'loading';
  app.tError = '';
  app.render();
  try {
    if (src.kind === 'youtube') await loadYouTube(src, choiceKey);
    else await loadGeneric(src, choiceKey);
  } catch (e) {
    if (app.source !== src) return;
    app.tStatus = 'error';
    app.tError = e.message;
  }
  if (app.source !== src) return;
  if (app.transcript?.segs?.length) {
    app.tStatus = 'ready';
    app.set.transcript = app.transcript;
    if (!app.source.duration) app.source.duration = transcriptDuration(app.transcript.segs);
    saveSetSoon();
  } else if (app.tStatus === 'loading') app.tStatus = 'none';
  app.render();
};

async function loadYouTube(src, choiceKey) {
  const info = await execOne(ytInfo, [src.videoId], src.frameId, 'MAIN');
  if (!info || info.error) throw new Error('YouTube player not ready yet. Press Reload in a moment.');
  Object.assign(src, { title: info.title || src.title, channel: info.channel, duration: info.duration || src.duration, durationFixed: !!info.duration });
  Object.assign(app.set.source, pickSource(src));
  if (info.isLive) app.tLog.push('live stream');
  const opts = [];
  for (const t of info.tracks) {
    opts.push({ key: `${t.languageCode}|${t.kind}|`, label: t.name + (t.kind === 'asr' && !/auto/i.test(t.name) ? ' (auto-generated)' : ''), lang: t.languageCode, kind: t.kind, baseUrl: t.baseUrl });
  }
  const translatable = info.tracks.find((t) => t.kind !== 'asr' && t.isTranslatable) || info.tracks.find((t) => t.isTranslatable);
  if (translatable) {
    for (const l of info.translationLanguages) {
      if (info.tracks.some((t) => t.languageCode === l.languageCode)) continue;
      opts.push({ key: `${translatable.languageCode}|${translatable.kind}|${l.languageCode}`, label: `${l.name} (translated)`, lang: translatable.languageCode, kind: translatable.kind, tlang: l.languageCode, baseUrl: translatable.baseUrl, translated: true });
    }
  }
  if (!opts.length) {
    app.transcript = null;
    app.tStatus = 'none';
    app.tError = 'This video has no captions.';
    return;
  }
  let choice = opts.find((o) => o.key === choiceKey);
  if (!choice) {
    const asr = opts.find((o) => o.kind === 'asr' && !o.translated);
    const spoken = asr?.lang?.split('-')[0];
    choice = opts.find((o) => !o.translated && o.kind !== 'asr' && spoken && o.lang.split('-')[0] === spoken) || asr ||
      opts.find((o) => !o.translated) || opts[0];
  }
  const res = await execOne(ytTranscript, [{ videoId: src.videoId, lang: choice.lang, kind: choice.kind, tlang: choice.tlang || '', baseUrl: choice.baseUrl }], src.frameId, 'MAIN');
  if (!res || res.error) {
    app.tLog = res?.log || [];
    throw new Error("Couldn't read this video's captions.");
  }
  let segs;
  if (res.format === 'json3') segs = parseJson3(res.body);
  else if (res.format === 'innertube') segs = parseInnertubeTranscript(JSON.parse(res.body));
  else segs = parsePlain(res.body);
  app.transcript = { segs, label: choice.label, key: choice.key, via: res.via, lang: choice.tlang || choice.lang, options: opts.map(({ key, label }) => ({ key, label })) };
  if (res.defaultOnly && choiceKey && choiceKey !== opts[0]?.key) toast('Only the default caption language was available for this video.');
}

async function loadGeneric(src, choiceKey) {
  const results = await exec(collectCaptions, [], { allFrames: true, world: 'MAIN' });
  const items = [];
  for (const r of results) for (const it of r.result?.items || []) items.push(it);
  capsSeen = results.reduce((n, r) => n + (r.result?.seenCount || 0), 0);
  const parsed = items
    .map((it, i) => ({ ...it, key: `${i}|${it.url || it.label}`, segs: safeParse(it.body, it.kind) }))
    .filter((it) => it.segs.length >= 3)
    .sort((a, b) => b.segs.length - a.segs.length);
  // Drop near-identical candidates (same caption file loaded twice).
  const uniq = [];
  for (const p of parsed) if (!uniq.some((u) => u.segs.length === p.segs.length && u.label === p.label)) uniq.push(p);
  if (!uniq.length) {
    app.transcript = null;
    app.tStatus = 'none';
    app.tError = 'No captions found on this page yet.';
    return;
  }
  const choice = uniq.find((u) => u.key === choiceKey) || uniq[0];
  app.transcript = {
    segs: choice.segs, label: choice.label || 'Captions', key: choice.key, via: choice.source, lang: choice.language || '',
    options: uniq.map((u) => ({ key: u.key, label: `${u.label || 'Captions'} · ${u.segs.length} lines` })),
  };
}

function safeParse(body, kind) {
  try { return parseAny(body, kind); } catch { return []; }
}

app.setTranscriptFromText = (text, label = 'Pasted transcript') => {
  const segs = parseAny(text);
  if (!segs.length) { toast('That text is empty.', { kind: 'error' }); return false; }
  app.transcript = { segs, label, via: 'manual', key: 'manual', options: [] };
  app.tStatus = 'ready';
  if (!app.set) app.set = newSet({ kind: 'text', key: 'text:' + uid(), title: label });
  if (!app.set.source?.title) app.set.source = { ...(app.set.source || {}), title: label };
  app.set.transcript = app.transcript;
  saveSetSoon();
  app.render();
  return true;
};

// Captions that stop well short of the end. YouTube's caption data stops at 24:00:00 on longer
// videos, and some auto-captions just stop. Returns the untranscribed part, or null.
app.captionGap = () => {
  const t = app.transcript, dur = app.source?.duration;
  if (!t?.segs?.length || !(dur > 0) || app.tStatus !== 'ready') return null;
  const end = transcriptDuration(t.segs);
  if (!end || dur - end < Math.max(120, dur * 0.05)) return null;
  return { from: end, to: dur };
};

// ---------- speech to text ----------
chrome.runtime.onMessage.addListener((msg, sender) => {
  if (msg?.target !== 'panel' || msg.type !== 'stt-event' || msg.sessionId !== app.stt?.sessionId) return;
  if (sender?.id !== chrome.runtime.id || sender.tab) return; // the offscreen document, never a web page
  if (msg.event === 'status') { app.stt.status = msg.text; app.stt.progress = msg.progress; app.renderSoft(); }
  if (msg.event === 'error') {
    toast('Transcription: ' + msg.message, { kind: 'error', timeout: 7000 });
    if (msg.fatal) app.stopTranscribe();
  }
  if (msg.event === 'segments') addSttSegments(msg);
  if (msg.event === 'done') {
    app.stt = null;
    app.render();
  }
});

function wallToVideo(wall) {
  const tl = app.timeline;
  let s = null;
  for (let i = tl.length - 1; i >= 0; i--) if (tl[i].wall <= wall) { s = tl[i]; break; }
  s ||= tl[0];
  if (!s) return null;
  return s.paused ? s.t : s.t + ((wall - s.wall) / 1000) * s.rate;
}

function addSttSegments(msg) {
  const segs = msg.segs.map((x) => {
    if (msg.mode === 'file') return x;
    const a = wallToVideo(msg.wallStart + x.start * 1000);
    const b = wallToVideo(msg.wallStart + x.end * 1000);
    return { start: a, end: b ?? a, text: x.text };
  }).filter((x) => x.text && (app.stt?.from == null || (x.start ?? 0) >= app.stt.from - 2));
  if (!segs.length) return;
  const set = app.stt?.set || app.set;
  const prev = set.transcript;
  const extend = app.stt?.from != null || prev?.extended;
  const cur = prev?.via === 'speech' || extend ? prev?.segs || [] : [];
  // Replace anything already transcribed for the same time span (rewatching).
  const lo = Math.min(...segs.map((s) => s.start ?? 0)), hi = Math.max(...segs.map((s) => s.end ?? 0));
  const kept = cur.filter((s) => (s.end ?? s.start) <= lo || s.start >= hi);
  set.transcript = extend && prev
    ? { ...prev, segs: finalize([...kept, ...segs]), label: extendedLabel(prev.label, 'transcribed audio'), extended: true }
    : { segs: finalize([...kept, ...segs]), label: 'Transcribed audio', via: 'speech', key: 'speech', options: [] };
  if (set === app.set) {
    app.transcript = set.transcript;
    app.tStatus = 'ready';
  }
  app.saveSet(set);
  app.render();
}

app._addSttSegments = addSttSegments; // for tests

function extendedLabel(label, what) {
  return `${String(label || 'Captions').replace(/ \+ .*$/, '')} + ${what}`;
}

// from: start at this point and add to the current captions instead of replacing them.
app.startTranscribe = async (mode, { from = null } = {}) => {
  const cfg = app.settings.stt;
  if (cfg.engine === 'openai' && !cfg.openaiKey && !/localhost|127\.0\.0\.1/.test(cfg.openaiBaseUrl)) {
    toast('Add a transcription API key in Settings, or switch to "In this browser".', { kind: 'error' });
    app.go('settings');
    return;
  }
  const sessionId = uid();
  try {
    await chrome.runtime.sendMessage({ type: 'ensure-offscreen' });
    if (mode === 'file') {
      app.stt = { sessionId, mode, status: 'Starting…', set: app.set, from };
      app.render();
      const r = await chrome.runtime.sendMessage({ target: 'offscreen', type: 'stt-file', url: app.source.src, cfg, sessionId });
      if (r?.error) throw new Error(r.error);
    } else {
      const r = await chrome.runtime.sendMessage({ type: 'tab-stream-id', tabId: app.tabId });
      if (!r?.id) throw new Error(r?.error?.includes('invoked') || r?.error?.includes('activeTab')
        ? 'Chrome needs you to click the CueDeck toolbar icon on this tab first, then try again.' : (r?.error || 'Tab audio capture was refused.'));
      app.stt = { sessionId, mode, status: 'Starting…', set: app.set, from };
      app.timeline = [];
      app.render();
      const s = await chrome.runtime.sendMessage({ target: 'offscreen', type: 'stt-start', streamId: r.id, cfg, sessionId });
      if (s?.error) throw new Error(s.error);
      if (from != null) await app.seek(from);
      if (cfg.speed && cfg.speed !== 1) await app.videoOp('rate', cfg.speed).catch(() => {});
      await app.videoOp('play').catch(() => {});
    }
  } catch (e) {
    app.stt = null;
    toast(errorText(e), { kind: 'error', timeout: 8000 });
    app.render();
  }
};

app.stopTranscribe = async () => {
  if (!app.stt) return;
  const { mode, sessionId } = app.stt;
  if (mode === 'file') await chrome.runtime.sendMessage({ target: 'offscreen', type: 'stt-cancel-file', sessionId }).catch(() => {});
  else {
    app.stt.status = 'Finishing the last few seconds…';
    app.render();
    await chrome.runtime.sendMessage({ target: 'offscreen', type: 'stt-stop' }).catch(() => {});
    if (app.settings.stt.speed !== 1) app.videoOp('rate', 1).catch(() => {});
  }
  app.stt = null;
  app.render();
};

// Gemini can watch public YouTube videos directly.
app.geminiTranscribe = async ({ from = 0 } = {}) => {
  const src = app.source;
  const set = app.set;
  const g = new GeminiProvider(app.settings.providers.gemini, (s) => { app.stt && (app.stt.status = s); app.renderSoft(); });
  const ctrl = new AbortController();
  app.stt = { sessionId: 'gemini', mode: 'gemini', status: 'Gemini is watching the video…', abort: ctrl, set };
  app.render();
  try {
    const dur = src.duration || 3600;
    const step = 900;
    const prev = from > 0 ? set.transcript : null;
    const all = prev ? prev.segs.filter((s) => (s.start ?? 0) < from) : [];
    for (let a = Math.floor(from); a < dur; a += step) {
      app.stt.status = `Gemini is watching ${fmtTime(a)}–${fmtTime(Math.min(dur, a + step))} of ${fmtTime(dur)}…`;
      app.stt.progress = (a - from) / Math.max(1, dur - from);
      app.renderSoft();
      const text = await g.transcribeYouTube(src.url, { start: a, end: Math.min(dur, a + step), signal: ctrl.signal });
      const segs = parsePlain(String(text || '')).filter((s) => s.start == null || (s.start >= a - 5 && s.start <= a + step + 5));
      all.push(...segs);
      set.transcript = prev
        ? { ...prev, segs: finalize(all), label: extendedLabel(prev.label, 'Gemini'), extended: true }
        : { segs: finalize(all), label: 'Transcribed by Gemini', via: 'gemini', key: 'gemini', options: [] };
      if (set === app.set) { app.transcript = set.transcript; app.tStatus = 'ready'; }
      app.render();
    }
    await app.saveSet(set);
  } catch (e) {
    if (e.name !== 'AbortError') toast(errorText(e), { kind: 'error', timeout: 9000 });
  } finally {
    app.stt = null;
    app.render();
  }
};

// ---------- cards & set ----------
const saveSetSoon = debounce(() => app.saveSet(), 400);
app.saveSetSoon = saveSetSoon;
app.saveSet = async (set = app.set) => {
  if (!set) return;
  if (!set.cards.length && !set.transcript) return; // don't litter the library
  set.updatedAt = Date.now();
  const clean = { ...set, cards: set.cards.map(({ _busy, _ws, _wb, ...c }) => c) };
  await putSet(clean).catch((e) => console.warn('save failed', e));
  if (set === app.set) updateBadge();
};

function updateBadge() {
  const n = app.set?.cards?.length || 0;
  chrome.runtime.sendMessage({ type: 'badge', tabId: app.tabId, text: n ? String(n) : '' }).catch(() => {});
}

app.deckName = () => {
  if (app.set?.deckName) return app.set.deckName;
  return templateDeckName(app.set || { source: app.source || {} }, app.settings.anki.deck);
};

// Rename a set (lib/deck-name.js): '' goes back to the source's title. The open set, and one a run
// is still adding cards to, take the change too, so their next save keeps it. Returns the new name,
// or null when nothing changed.
app.renameSet = async (id, raw) => {
  const open = app.set?.id === id ? app.set : app.gen?.set?.id === id ? app.gen.set : null;
  const set = open || await getSet(id);
  if (!set) return null;
  const r = renameSet(set, raw, { template: app.settings.anki.deck });
  if (!r.changed) return null;
  for (const s of new Set([app.set, app.gen?.set])) {
    if (s?.id !== id) continue;
    if (r.set.name) s.name = r.set.name; else delete s.name;
    if (r.set.deckName) s.deckName = r.set.deckName;
  }
  await putSet({ ...r.set, cards: (r.set.cards || []).map(({ _busy, _ws, _wb, ...c }) => c) });
  return shownName(r.set);
};

app.baseTags = () => {
  const s = app.set?.source || {};
  const tags = app.settings.anki.tags.split(/[\s,]+/).filter(Boolean);
  if (app.settings.anki.tagChannel && (s.channel || s.site)) tags.push((s.channel || s.site).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, ''));
  return tags;
};

// Where a card sits in its source: the time in a video, the page in a PDF.
const cardPos = (c) => c.t ?? c.page ?? 1e9;

// `set` defaults to the open video's set; generation passes the set it started on, so
// switching tabs mid-run never puts cards on the wrong video.
app.addCards = (cards, { atTop = false, set = app.set } = {}) => {
  if (!cards.length) return;
  if (atTop) set.cards.unshift(...cards); else set.cards.push(...cards);
  if (!atTop) set.cards.sort((a, b) => cardPos(a) - cardPos(b));
  if (set !== app.set) { app.saveSet(set); return; }
  saveSetSoon();
  if (app.view === 'cards') appendCardNodes(app, cards);
  app.renderTabs();
};

app.replaceCard = (id, replacements) => {
  const i = app.set.cards.findIndex((c) => c.id === id);
  if (i < 0) return;
  app.set.cards.splice(i, 1, ...replacements.map(({ _busy, ...c }) => c));
  saveSetSoon();
  app.render();
};

app.deleteCards = (ids) => {
  const set = new Set(ids);
  const removed = app.set.cards.filter((c) => set.has(c.id));
  app.set.cards = app.set.cards.filter((c) => !set.has(c.id));
  saveSetSoon();
  app.render();
  toast(`Deleted ${removed.length} card${removed.length === 1 ? '' : 's'}.`, {
    action: { label: 'Undo', run: () => { app.set.cards.push(...removed); app.set.cards.sort((a, b) => cardPos(a) - cardPos(b)); saveSetSoon(); app.render(); } },
  });
};

app.openSet = async (id) => {
  const set = await getSet(id);
  if (!set) return;
  app.set = set;
  if (set.transcript?.segs?.length && app.source?.key !== set.key) {
    if (set.source?.kind === 'pdf' && app.source?.kind !== 'pdf') app.pdfBase = app.source?.key ?? null;
    app.source = { ...set.source, key: set.key, frameId: null };
    app.transcript = set.transcript;
    app.tStatus = 'ready';
  }
  app.go('cards');
};

// ---------- generation ----------
app.range = () => {
  const r = app.rangeSel || { kind: 'all' };
  // A PDF: from/to are page numbers.
  if (app.isPdf()) {
    if (r.kind === 'custom') return { from: r.from ?? null, to: r.to ?? null };
    if (r.kind === 'new' && app.set?.cards?.length) {
      const last = Math.max(0, ...app.set.cards.map((c) => c.page ?? 0));
      return { from: last ? last + 1 : null, to: null };
    }
    return { from: null, to: null };
  }
  const now = app.video?.currentTime;
  if (r.kind === 'upto' && now != null) return { from: null, to: now };
  if (r.kind === 'from' && now != null) return { from: now, to: null };
  if (r.kind === 'custom') return { from: r.from ?? null, to: r.to ?? null };
  if (r.kind === 'new' && app.set?.cards?.length) {
    const last = Math.max(...app.set.cards.map((c) => c.t ?? -1));
    return { from: last > 0 ? last + 5 : null, to: null };
  }
  return { from: null, to: null };
};

app.generate = async (range = app.range(), { quiet = false, gen: genOverride } = {}) => {
  if (app.gen) return;
  if (app.rebuilding) { if (!quiet) toast('A deck is being rebuilt. Wait for it to finish, then make cards.', { kind: 'error' }); return; }
  if (!app.transcript?.segs?.length) { toast('No transcript yet.', { kind: 'error' }); return; }
  const settings = genOverride ? { ...app.settings, gen: { ...app.settings.gen, ...genOverride } } : app.settings;
  const abort = new AbortController();
  const set = app.set;
  const segs = app.transcript.segs;
  app.gen = { abort, progress: { done: 0, total: 1, cards: 0 }, status: '', range, quiet, set, title: set.name || set.source?.title || app.source?.title || '' };
  app.render();
  const before = set.cards.length;
  const fresh = [];
  try {
    const cards = await generateCards({
      segs,
      meta: { title: set.source?.title || app.source?.title, channel: set.source?.channel || app.source?.channel, kind: set.source?.kind || app.source?.kind },
      settings,
      range,
      existing: set.cards,
      figures: set.figures || [],
      signal: abort.signal,
      onCards: (cs) => { fresh.push(...cs); app.addCards(cs, { set }); },
      onProgress: (p) => { if (app.gen) { app.gen.progress = p; app.renderSoft(); } },
      onStatus: (s) => { if (app.gen) { app.gen.status = s; app.renderSoft(); } },
    });
    const added = set.cards.length - before;
    const where = set !== app.set ? ` for "${app.gen.title}"` : '';
    if (!quiet || added) {
      toast(added ? `Made ${added} card${added === 1 ? '' : 's'}${where}.` : 'No new cards: everything here is already covered.', {
        kind: added ? 'ok' : 'info',
        action: added && (app.view !== 'cards' || set !== app.set) ? { label: 'Review', run: () => (set === app.set ? app.go('cards') : app.openSet(set.id)) } : null,
      });
    }
    if (cards.errors?.length) toast(`${cards.errors.length} section${cards.errors.length > 1 ? 's' : ''} failed: ${cards.errors[0]}`, { kind: 'error', timeout: 8000 });
    if (range?.to != null && set === app.set) app.live.lastEnd = Math.max(app.live.lastEnd ?? 0, range.to);
    // Quiz as I watch: pause and ask about the part just watched (testing during a video
    // keeps attention up and helps it stick), then carry on playing.
    if (quiet && app.live.on && app.settings.live.quiz && set === app.set) {
      const ask = fresh.map((c) => set.cards.find((x) => x.id === c.id)).filter(Boolean).slice(0, 3);
      if (ask.length) quizNow(ask);
    }
  } catch (e) {
    if (e.name !== 'AbortError') {
      toast(errorText(e), { kind: 'error', timeout: 9000 });
      if (app.live.on) app.setLive(false);
    }
  } finally {
    app.gen = null;
    app.render();
  }
};

// Rebuild a set's cards from its saved transcript (docs/PLAN-1.4-easier.md, item 1). The Library
// row menu and the Cards view's Fix banner call this.
app.rebuild = (setId) => openRebuild(app, setId || app.set?.id);

async function quizNow(cards) {
  const st = await app.videoOp('state').catch(() => null);
  const wasPlaying = st && !st.paused;
  if (wasPlaying) await app.videoOp('pause').catch(() => {});
  openReview(app, cards, { title: 'Quick check', onClose: () => { if (wasPlaying) app.videoOp('play').catch(() => {}); } });
}

app.cancelGenerate = () => {
  app.gen?.abort.abort();
};

app.rewrite = async (card, how) => {
  const segs = app.transcript?.segs;
  const context = card.t == null && card.page != null && segs
    ? sliceSegments(segs, card.page, card.page).map((s) => s.text).join(' ').slice(0, 3000)
    : card.t != null && segs
      ? paragraphs(sliceSegments(segs, card.t - 40, card.t + 60)).map((p) => p.text).join(' ').slice(0, 3000) : '';
  card._busy = true;
  app.render();
  try {
    const out = await rewriteCard({ card, how, settings: app.settings, context, onStatus: (s) => toast(s) });
    if (!out.length) throw new Error('The AI returned no card.');
    app.replaceCard(card.id, out);
  } catch (e) {
    card._busy = false;
    toast(errorText(e), { kind: 'error', timeout: 7000 });
    app.render();
  }
};

app.cardsFromText = async (text, { t = null, page = null, source } = {}) => {
  const busy = toastBusy('Making cards from the selection…');
  try {
    const cards = await cardsFromText({ text, source, settings: app.settings, t, page });
    app.addCards(cards);
    toast(`Made ${cards.length} card${cards.length === 1 ? '' : 's'}.`, { kind: 'ok' });
    app.go('cards');
  } catch (e) {
    toast(errorText(e), { kind: 'error', timeout: 8000 });
  } finally { busy(); }
};

function toastBusy(text) {
  app.busyText = text;
  app.renderSoft();
  return () => { app.busyText = ''; app.renderSoft(); };
}

// ---------- live mode: make cards as you watch ----------
app.setLive = (on) => {
  app.live.on = on;
  if (on) {
    const now = app.video?.currentTime ?? 0;
    // Start from the last card made (or the beginning) so nothing watched is skipped.
    const last = app.set.cards.length ? Math.max(...app.set.cards.map((c) => c.t ?? 0)) : 0;
    app.live.lastEnd = Math.min(now, Math.max(app.live.lastEnd ?? 0, last ? last + 5 : 0));
    toast(`Live: cards will appear every ${app.settings.live.everyMinutes} min of watching.`);
  }
  app.render();
};

function liveTick() {
  if (!app.live.on || app.gen || !app.video || !app.transcript?.segs?.length) return;
  const now = app.video.currentTime;
  const from = app.live.lastEnd ?? 0;
  const span = app.settings.live.everyMinutes * 60;
  const ended = app.video.ended || (app.video.duration && now >= app.video.duration - 1);
  if (now < from) { app.live.lastEnd = Math.max(0, now - 1); return; } // rewound
  if (now - from >= span || (ended && now - from > 20)) {
    app.generate({ from, to: now }, { quiet: true });
    app.live.lastEnd = now;
  }
}

// ---------- polling the video ----------
async function poll() {
  if (document.hidden || !app.source || app.source.frameId == null) return;
  try {
    const st = await app.videoOp('state');
    app.video = st;
    if (app.stt?.mode === 'live') {
      app.timeline.push({ wall: Date.now(), t: st.currentTime, paused: st.paused, rate: st.rate });
      if (app.timeline.length > 20000) app.timeline.splice(0, 5000);
    }
    liveTick();
    app.renderSoft();
    watchForCaptions();
  } catch {
    app.video = null;
  }
}

// When a page has no captions yet, keep an eye out: as soon as the player loads a caption
// file (e.g. the user turns CC on) or adds a text track, read it automatically.
let capsSeen = null;
let capsTick = 0;
async function watchForCaptions() {
  if (app.source?.kind !== 'video' || app.tStatus !== 'none' || app.stt || ++capsTick % 2) return;
  try {
    const res = await exec(() => (window.__cdCaps || []).length + [...document.querySelectorAll('video')].reduce((n, v) => n + v.textTracks.length, 0),
      [], { allFrames: true, world: 'MAIN' });
    const n = res.reduce((a, r) => a + (r.result || 0), 0);
    if (capsSeen != null && n > capsSeen) app.loadTranscript();
    capsSeen = n;
  } catch { /* tab gone */ }
}
setInterval(poll, 1000);

// ---------- pending requests from context menu / keyboard ----------
// Boot and the storage listener can both call this for the same request: the first to read it
// claims it (before any other await), so it runs once.
let pendingTaken = 0;
async function handlePending() {
  const { pending } = await chrome.storage.session.get('pending');
  if (!pending || Date.now() - pending.at > 60000 || pending.at === pendingTaken) return;
  pendingTaken = pending.at;
  await chrome.storage.session.remove('pending');
  await app.detect();
  if (pending.type === 'selection' && pending.text) {
    app.cardsFromText(pending.text, { source: pending.title, t: app.video?.currentTime ?? null });
  } else if (pending.type === 'last-minute') {
    if (app.tStatus === 'loading') await waitFor(() => app.tStatus !== 'loading', 15000);
    const now = app.video?.currentTime;
    if (now == null || !app.transcript) { toast('Play a video with captions first.', { kind: 'error' }); return; }
    app.go('cards');
    app.generate({ from: Math.max(0, now - 60), to: now + 2 }, { gen: { amount: 'density', density: 'dense' } });
  } else {
    app.go('create');
  }
}
function waitFor(cond, ms) {
  return new Promise((resolve) => {
    const t0 = Date.now();
    const i = setInterval(() => { if (cond() || Date.now() - t0 > ms) { clearInterval(i); resolve(); } }, 200);
  });
}
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'session' && changes.pending?.newValue) handlePending();
});
app.handlePending = handlePending; // for the e2e suite

// ---------- drop a PDF on the panel ----------
const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
let dragDepth = 0;
const dropOff = () => { dragDepth = 0; document.body.classList.remove('drop-pdf'); };
window.addEventListener('dragenter', (e) => {
  if (!hasFiles(e)) return;
  dragDepth++;
  document.body.classList.add('drop-pdf');
});
window.addEventListener('dragleave', (e) => {
  if (!hasFiles(e)) return;
  if (--dragDepth <= 0) dropOff();
});
window.addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
window.addEventListener('drop', (e) => {
  dropOff();
  if (e.defaultPrevented || !hasFiles(e)) return; // the paste dialog handles its own drops
  e.preventDefault();
  const files = [...e.dataTransfer.files];
  const pdf = files.find(isPdfFile);
  if (pdf) app.loadPdf(pdf);
  else if (files.length) toast('Drop a PDF to make cards from it. Transcripts go in Paste or upload.', { kind: 'error' });
});

// ---------- tab tracking ----------
const redetect = debounce(() => app.detect(), 350);
chrome.tabs.onActivated.addListener(() => redetect());
chrome.tabs.onUpdated.addListener((tabId, info) => {
  if (tabId === app.tabId && (info.url || info.status === 'complete')) redetect();
});
chrome.windows?.onFocusChanged?.addListener((w) => { if (w !== chrome.windows.WINDOW_ID_NONE) redetect(); });

// ---------- rendering ----------
const root = document.getElementById('app');
const TABS = [['create', 'Create', 'create'], ['cards', 'Cards', 'cards'], ['library', 'Library', 'library']];

app.go = (view) => {
  if (view === 'settings' && app.view !== 'settings') app.lastView = app.view;
  app.view = view;
  app.render();
  document.getElementById('view')?.scrollTo(0, 0);
};

app.renderTabs = () => {
  const nav = document.getElementById('tabs');
  if (!nav) return;
  const n = app.set?.cards?.length || 0;
  // Settings has no tab: the gear in the header opens it and shows as pressed.
  const gear = document.getElementById('settings-btn');
  if (gear) { gear.classList.toggle('on', app.view === 'settings'); gear.setAttribute('aria-pressed', String(app.view === 'settings')); }
  nav.replaceChildren(...TABS.map(([id, label]) => h('button', {
    class: 'tab' + (app.view === id ? ' on' : ''), onclick: () => app.go(id), 'aria-current': app.view === id ? 'page' : null,
  }, h('span', {}, label), id === 'cards' && n ? h('span', { class: 'count' }, n) : null)));
};

function applyTheme(theme = app.settings?.ui?.theme || 'auto') {
  if (document.documentElement.dataset.theme !== theme) document.documentElement.dataset.theme = theme;
}
// The settings page can change the theme while the panel is open.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.settings?.newValue?.ui?.theme) applyTheme(changes.settings.newValue.ui.theme);
});

// "Study" opens the full-tab study page (spaced repetition, synced with the iPhone), on the open
// deck when one is open. The badge counts the cards waiting today.
function studyButton() {
  const badge = h('span', { class: 'study-count', hidden: true });
  const btn = h('button', {
    class: 'btn study-btn', title: 'Study your decks with spaced repetition', onclick: () => {
      const id = app.view === 'cards' && app.set?.id ? app.set.id : '';
      chrome.tabs.create({ url: chrome.runtime.getURL('study/index.html' + (id ? '#deck=' + encodeURIComponent(id) : '')) });
    },
  }, icon('cards', 15), h('span', {}, 'Study'), badge);
  const update = async () => {
    try {
      const [{ getAllSets }, q, r] = await Promise.all([import('../lib/db.js'), import('../lib/studyqueue.js'), import('../lib/reviews.js')]);
      const now = Date.now();
      const [sets, reviews, log, st] = await Promise.all([getAllSets(), r.getReviews(), r.getDayLog(now), r.getStudySettings()]);
      const p = q.plan({ decks: sets.map(q.deckFromSet), reviews, log, limits: { newPerDay: st.newPerDay, reviewsPerDay: st.reviewsPerDay }, now });
      const n = p.learning.length + p.reviews.length + p.new.length;
      badge.textContent = n > 999 ? '999+' : String(n);
      badge.hidden = n === 0;
      btn.setAttribute('aria-label', n ? `Study, ${n} cards waiting` : 'Study');
    } catch { badge.hidden = true; }
  };
  update();
  chrome.storage.onChanged.addListener((ch, area) => { if (area === 'local' && Object.keys(ch).some((k) => k.startsWith('study.'))) update(); });
  setInterval(update, 60000);
  return btn;
}

function header() {
  return h('header', { class: 'top' },
    h('img', { src: '../icons/48.png', alt: '' }),
    h('h1', {}, 'CueDeck'),
    h('span', { class: 'grow' }),
    studyButton(),
    h('button', { id: 'settings-btn', class: 'icon-btn', title: 'Settings', 'aria-label': 'Settings',
      onclick: () => (app.view === 'settings' ? app.go(app.lastView || 'create') : app.go('settings')) }, icon('settings', 18)));
}

app.render = () => {
  if (!app.settings) return;
  applyTheme();
  if (!root.firstChild) {
    const notice = h('div', { id: 'notice', class: 'notice-slot' });
    root.append(header(), notice, h('nav', { id: 'tabs', class: 'tabs', 'aria-label': 'Views' }), h('main', { id: 'view', class: 'view' }));
    mountUpdateNotice(notice);
  }
  app.renderTabs();
  const view = document.getElementById('view');
  // Don't clobber an edit in progress; re-render once focus leaves.
  if (view.contains(document.activeElement) && document.activeElement.isContentEditable) {
    app._deferred = true;
    return;
  }
  const scroll = view.scrollTop;
  app.soft.clear();
  const fn = { create: renderCreate, cards: renderCards, library: renderLibrary, settings: renderSettings }[app.view];
  view.replaceChildren(fn(app));
  view.scrollTop = scroll;
  warmAI();
};

// Chrome's built-in AI takes several seconds to load its model. Once there is a video or PDF to
// make cards from, it loads in the background with the same instructions Make cards will use
// (lib/generate.js warmUpCards), so the click starts at once. Only when the model is already on
// the computer; again when the card settings, the range or the source change.
// app.aiWarm: '' | 'warming' | 'ready' (shown in the "Using …" line).
let warmSig = '';
let warmTimer = 0;
function warmAI() {
  if (app.settings?.provider !== 'builtin' || !app.transcript?.segs?.length || app.gen || app.rebuilding) return;
  const set = app.set;
  // Ranges that follow the video's playhead change every second: warm for the whole video.
  const range = app.isPdf() || app.rangeSel?.kind === 'custom' || app.rangeSel?.kind === 'new' ? app.range() : { from: null, to: null };
  const meta = { title: set?.source?.title || app.source?.title, channel: set?.source?.channel || app.source?.channel, kind: set?.source?.kind || app.source?.kind };
  const figures = set?.figures || [];
  const sig = JSON.stringify([app.transcript.key, app.transcript.segs.length, set?.id, meta, app.settings.gen, range, figures.length]);
  if (sig === warmSig) return;
  warmSig = sig;
  clearTimeout(warmTimer);
  warmTimer = setTimeout(async () => {
    if (sig !== warmSig || !app.transcript?.segs?.length) return;
    app.aiWarm = 'warming';
    app.renderSoft();
    const res = await warmUpCards(app.settings, { segs: app.transcript.segs, meta, range, figures });
    if (sig !== warmSig) return;
    app.aiWarm = res === 'ready' ? 'ready' : '';
    app.renderSoft();
  }, 700);
}
document.addEventListener('focusout', () => setTimeout(() => {
  if (app._deferred && !document.activeElement?.isContentEditable) { app._deferred = false; app.render(); }
}, 50));

// "CueDeck 1.4.1 is out" (sidepanel/update-notice.js). The panel works without the module.
async function mountUpdateNotice(slot) {
  const mod = await import('./update-notice.js').catch(() => null);
  try {
    const el = await mod?.updateNotice?.(app);
    if (el instanceof Node) slot.replaceChildren(el);
  } catch (e) { console.warn('CueDeck update notice:', e); }
}

// Card edits from the iPhone, applied by a sync (lib/sync.js applyEdits) in any extension page.
chrome.storage.onChanged.addListener(async (changes, area) => {
  if (area !== 'local' || !changes.syncState) return;
  const now = changes.syncState.newValue?.lastEdited, before = changes.syncState.oldValue?.lastEdited;
  if (!now?.n || now.at === before?.at) return;
  if (app.set && (now.sets || []).includes(app.set.id) && !app.gen) {
    const fresh = await getSet(app.set.id).catch(() => null);
    if (fresh && app.set?.id === fresh.id) app.set = fresh;
  }
  const cards = now.n - (now.renamed || 0), decks = now.renamed || 0;
  const what = [cards ? `${cards} card${cards === 1 ? '' : 's'} edited` : '', decks ? `${decks} deck${decks === 1 ? '' : 's'} renamed` : ''].filter(Boolean).join(' and ');
  toast(`${what} on your iPhone.`, { kind: 'ok' });
  app.render();
});

// A card edited, deleted or put back on the study page (study/edit.js): the same change to the
// set open here, so the panel shows it and never saves its older copy over it. Cards made since
// (a run still going) are kept.
chrome.storage.onChanged.addListener(async (changes, area) => {
  const ch = area === 'local' && changes['study.edited']?.newValue;
  if (!ch || !app.set || app.set.id !== ch.set) return;
  if (ch.op === 'rename') {
    if (ch.name) app.set.name = ch.name; else delete app.set.name;
    if (ch.deckName) app.set.deckName = ch.deckName;
    app.render();
    return;
  }
  const { applyChange } = await import('../study/edit.js');
  app.set.cards = applyChange(app.set.cards, ch);
  updateBadge();
  app.render();
});

// Light refresh: progress bars, clocks. Views register updaters in app.soft.
app.soft = new Set();
app.renderSoft = () => { for (const f of app.soft) { try { f(); } catch { app.soft.delete(f); } } };

// ---------- boot ----------
(async () => {
  app.settings = await loadSettings();
  applyTheme();
  app.render();
  // Sync with the iPhone app: when the panel opens and a few seconds after each library change.
  changeListeners.add(() => scheduleSync());
  scheduleSync({ delay: 1500 });
  await app.detect();
  await handlePending();
})();

export default app;
