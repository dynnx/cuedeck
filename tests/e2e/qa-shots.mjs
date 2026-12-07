// Full design QA screenshot set (headless, never a visible window). Light and dark.
//   node tests/e2e/qa-shots.mjs [--out test-results/qa/final] [--only panel,options,cards]
// Panel: onboarding, create, cards, preview modal front/back, review, library, settings tab.
// Settings page: every route. Anki cards: front/back of basic, cloze and both-ways at phone
// width, plus interactions (hint, typing box, "From the video").
// The panel uses the No-AI generator and a mock AnkiConnect; nothing contacts the real Anki.
import { chromium } from 'playwright';
import http from 'node:http';
import { readFileSync, statSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderCardHtml, sampleCards } from '../../extension/lib/anki-render.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const EXT = path.join(ROOT, 'extension');
const FIX = path.join(ROOT, 'tests/e2e/fixtures');
const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.indexOf('--' + n); return i < 0 ? d : argv[i + 1]; };
const OUT = path.resolve(ROOT, opt('out', 'test-results/qa/final'));
const only = opt('only', 'panel,options,cards').split(',');
mkdirSync(OUT, { recursive: true });
const shots = [];
const errors = [];

const fixtures = http.createServer((req, res) => {
  const file = path.join(FIX, decodeURIComponent(new URL(req.url, 'http://x').pathname));
  let st;
  try { st = statSync(file); } catch { res.writeHead(404).end(); return; }
  const type = { '.html': 'text/html', '.vtt': 'text/vtt', '.mp4': 'video/mp4' }[path.extname(file)] || 'application/octet-stream';
  const data = readFileSync(file);
  const range = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
  if (range) {
    const a = +range[1], b = range[2] ? +range[2] : st.size - 1;
    res.writeHead(206, { 'content-type': type, 'accept-ranges': 'bytes', 'content-range': `bytes ${a}-${b}/${st.size}`, 'content-length': b - a + 1 }).end(data.subarray(a, b + 1));
  } else res.writeHead(200, { 'content-type': type, 'content-length': st.size }).end(data);
});
// Mock AnkiConnect so the settings pages show a connected state.
const anki = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    const { action } = JSON.parse(body || '{}');
    const r = { requestPermission: { permission: 'granted', requireApikey: false, version: 6 }, version: 6, deckNames: ['Default', 'CueDeck::Photosynthesis'], modelNames: ['Basic', 'Cloze'] }[action];
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ result: r ?? null, error: r === undefined ? 'unsupported action' : null }));
  });
});
const listen = (s) => new Promise((r) => s.listen(0, '127.0.0.1', () => r(s.address().port)));
const [fxPort, ankiPort] = await Promise.all([listen(fixtures), listen(anki)]);
const BASE_SETTINGS = { provider: 'offline', anki: { method: 'connect', url: `http://127.0.0.1:${ankiPort}` } };

async function withBrowser(dark, fn) {
  const userDir = path.join(ROOT, 'test-results', `qa-profile-${process.pid}-${dark ? 'd' : 'l'}`);
  const ctx = await chromium.launchPersistentContext(userDir, {
    channel: 'chromium', headless: true, colorScheme: dark ? 'dark' : 'light', viewport: { width: 1200, height: 900 },
    args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, '--mute-audio', '--autoplay-policy=no-user-gesture-required'],
  });
  try {
    const sw = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker', { timeout: 15000 });
    await fn(ctx, sw, sw.url().split('/')[2]);
  } finally {
    await ctx.close();
    rmSync(userDir, { recursive: true, force: true });
  }
}

function watch(p, label) {
  p.on('pageerror', (e) => errors.push(`${label}: ${e.message}`));
  p.on('console', (m) => { if (m.type() === 'error' && !/favicon|Failed to load resource/.test(m.text())) errors.push(`${label}: ${m.text()}`); });
}
async function snap(p, name, o = {}) {
  const file = path.join(OUT, name + '.png');
  await p.waitForTimeout(o.settle ?? 400);
  await p.screenshot({ path: file, fullPage: !!o.full });
  shots.push(file);
}
async function setSettings(p, s) {
  await p.evaluate(async (s) => {
    const { settings: cur = {} } = await chrome.storage.local.get('settings');
    const merge = (a, b) => { for (const k in b) a[k] = b[k] && typeof b[k] === 'object' && !Array.isArray(b[k]) ? merge(a[k] || {}, b[k]) : b[k]; return a; };
    await chrome.storage.local.set({ settings: merge(cur, s) });
  }, s);
}

for (const dark of [false, true]) {
  const mode = dark ? 'dark' : 'light';
  await withBrowser(dark, async (ctx, sw, extId) => {
    if (only.includes('panel')) {
      const tab = await ctx.newPage();
      await tab.goto(`http://127.0.0.1:${fxPort}/track.html`);
      const tabId = await sw.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url === u)?.id, tab.url());
      const p = await ctx.newPage();
      watch(p, 'panel');
      await p.setViewportSize({ width: 400, height: 860 });
      await p.goto(`chrome-extension://${extId}/sidepanel/index.html?tab=${tabId}`);
      await setSettings(p, BASE_SETTINGS);
      await p.reload();
      await p.getByText('Transcript ready').waitFor({ timeout: 20000 });
      await snap(p, `panel-onboarding-${mode}`);
      await p.getByRole('button', { name: 'Got it' }).click();
      await snap(p, `panel-create-${mode}`);
      // Rich sample cards (hint, context, list, table, image) into the current set.
      await p.evaluate(async () => {
        const { sampleCards } = await import('../lib/anki-render.js');
        const app = window.cuedeck;
        app.set.cards.splice(0, app.set.cards.length, ...sampleCards().cards.map((c) => ({ ...c, t: Math.min(c.t, 35) })));
        app.saveSetSoon?.();
        app.go('cards');
      });
      await p.locator('.cardrow').first().waitFor();
      await snap(p, `panel-cards-${mode}`);
      await p.locator('.cardrow').first().locator('button[title="Card actions"]').click();
      await snap(p, `panel-card-menu-${mode}`);
      await p.getByRole('menuitem', { name: 'Preview as Anki card' }).click();
      await p.frameLocator('.pv .pv-frame').locator('.cd-q').waitFor({ timeout: 15000 });
      await snap(p, `panel-preview-front-${mode}`, { settle: 700 });
      await p.locator('.pv').getByRole('button', { name: /^Show answer/ }).click();
      await p.frameLocator('.pv .pv-frame').locator('.cd-back').waitFor({ timeout: 15000 });
      await snap(p, `panel-preview-back-${mode}`, { settle: 700 });
      await p.keyboard.press('Escape');
      await p.locator('#view').getByRole('button', { name: 'Review' }).click();
      await snap(p, `panel-review-front-${mode}`);
      await p.getByRole('button', { name: /Show answer/ }).click();
      await snap(p, `panel-review-back-${mode}`);
      await p.keyboard.press('Escape');
      await p.getByRole('button', { name: /^Library/ }).click();
      await p.locator('.librow').first().waitFor({ timeout: 10000 }).catch(() => {});
      await snap(p, `panel-library-${mode}`);
      await p.getByRole('button', { name: /^Settings/ }).click();
      await snap(p, `panel-settings-${mode}`, { full: true });
      await p.close(); await tab.close();
    }
    if (only.includes('options')) {
      const p = await ctx.newPage();
      watch(p, 'options');
      await p.setViewportSize({ width: 1200, height: 860 });
      await p.goto(`chrome-extension://${extId}/options/options.html#welcome`);
      await setSettings(p, BASE_SETTINGS);
      for (const r of ['welcome', 'ai', 'cards', 'design', 'anki', 'stt', 'live', 'library', 'about']) {
        await p.goto(`chrome-extension://${extId}/options/options.html#${r}`);
        await p.locator(`#main .page#${r}`).waitFor({ timeout: 10000 });
        if (r === 'design') await p.frameLocator('.pv-frame iframe').locator('.cd-q').waitFor({ timeout: 15000 });
        await snap(p, `options-${r}-${mode}`, { full: true, settle: r === 'design' || r === 'anki' ? 1200 : 500 });
      }
      // design page at a narrow window
      await p.setViewportSize({ width: 760, height: 900 });
      await p.goto(`chrome-extension://${extId}/options/options.html#design`);
      await p.frameLocator('.pv-frame iframe').locator('.cd-q').waitFor({ timeout: 15000 });
      await snap(p, `options-design-narrow-${mode}`, { full: true, settle: 1000 });
      await p.close();
    }
  });
}

// Anki cards, rendered by the real templates (anki-render), at phone width, with interactions.
if (only.includes('cards')) {
  const dir = path.join(OUT, 'cards-html');
  mkdirSync(dir, { recursive: true });
  const { source, cards } = sampleCards();
  const browser = await chromium.launch({ headless: true });
  const pick = { basic: cards.find((c) => c.id === 'demo-1'), cloze: cards.find((c) => c.id === 'demo-2'), reversed: cards.find((c) => c.id === 'demo-3'), steps: cards.find((c) => c.id === 'demo-4'), table: cards.find((c) => c.id === 'demo-5'), image: cards.find((c) => c.id === 'demo-6') };
  const jobs = [];
  for (const [kind, card] of Object.entries(pick)) {
    const ords = kind === 'reversed' ? [0, 1] : [0];
    for (const ord of ords) for (const side of ['front', 'back']) for (const night of [false, true]) jobs.push({ kind, card, ord, side, night });
  }
  // interactions
  jobs.push({ kind: 'basic', card: pick.basic, ord: 0, side: 'front', night: false, act: 'hint', run: `document.querySelector('.cd-hint summary')?.click()` });
  jobs.push({ kind: 'basic', card: pick.basic, ord: 0, side: 'front', night: true, act: 'type', run: `document.querySelector('.cd-recall-open')?.click(); const t = document.querySelector('.cd-recall textarea'); if (t) { t.value = 'ATP and oxygen'; t.dispatchEvent(new Event('input', { bubbles: true })); }` });
  jobs.push({ kind: 'basic', card: pick.basic, ord: 0, side: 'back', night: false, act: 'context', run: `document.querySelector('.cd-context summary')?.click()` });
  jobs.push({ kind: 'cloze', card: pick.cloze, ord: 0, side: 'front', night: false, act: 'always', design: { recall: 'always', accent: '#ff9500', align: 'left' } });
  for (const j of jobs) {
    const name = `card-${j.kind}${j.ord ? '-reverse' : ''}-${j.side}${j.act ? '-' + j.act : ''}-${j.night ? 'dark' : 'light'}`;
    const html = renderCardHtml({ card: j.card, source, design: j.design, side: j.side, ord: j.ord, night: j.night, deck: 'CueDeck::Photosynthesis' });
    const file = path.join(dir, name + '.html');
    writeFileSync(file, html);
    const p = await browser.newPage({ viewport: { width: 390, height: 640 } });
    watch(p, name);
    await p.route(/^https?:/, (r) => r.abort());
    await p.goto('file://' + file);
    if (j.run) await p.evaluate(j.run);
    await snap(p, name, { full: true, settle: 250 });
    await p.close();
  }
  await browser.close();
}

fixtures.close(); anki.close();
console.log(shots.length + ' screenshots in ' + OUT);
if (errors.length) console.log('ERRORS:\n' + errors.join('\n'));
