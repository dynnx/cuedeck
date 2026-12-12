// The Chrome Web Store pictures (store/*.png, docs/STORE.md), taken from the store package itself,
// so a run also shows that package loads and works.
//   npm run package:store && node scripts/store-shots.mjs
// The lesson's text comes from a stand-in for the AI service; nothing is sent anywhere.
import { chromium } from 'playwright';
import JSZip from 'jszip';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'store');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'cuedeck-store-'));
const EXT = path.join(TMP, 'extension');
fs.mkdirSync(OUT, { recursive: true });
const { version } = JSON.parse(fs.readFileSync(path.join(ROOT, 'extension/manifest.json'), 'utf8'));
const zip = await JSZip.loadAsync(fs.readFileSync(path.join(ROOT, `dist/cuedeck-store-${version}.zip`)));
for (const [name, f] of Object.entries(zip.files)) {
  if (f.dir) continue;
  fs.mkdirSync(path.dirname(path.join(EXT, name)), { recursive: true });
  fs.writeFileSync(path.join(EXT, name), await f.async('nodebuffer'));
}

const CARDS = [
  ['Where in the cell does photosynthesis happen?', 'In the chloroplasts', ['The mitochondria', 'The nucleus', 'The ribosomes'], 5],
  ['Which pigment gives leaves their green colour and absorbs light?', 'Chlorophyll', ['Carotene', 'Haemoglobin', 'Melanin'], 8],
  ['What does the Calvin cycle build from carbon dioxide?', 'Glucose', ['Oxygen', 'Water', 'Protein'], 10],
  ['How do plants take up water?', 'Through their roots, by osmosis', ['Through their leaves', 'By diffusion in the stem', 'From the air'], 19],
  ['Which gas do the light-dependent reactions release?', 'Oxygen', ['Carbon dioxide', 'Nitrogen', 'Hydrogen'], 30],
  ['What molecule carries the energy released in cellular respiration?', 'ATP', ['DNA', 'Glucose', 'NADP'], 14],
];

const leaf = (x, y, r, s) => `<g transform="translate(${x} ${y}) rotate(${r}) scale(${s})"><path d="M0 0C40 -70 150 -90 230 0C150 90 40 70 0 0Z" fill="#4fae62"/><path d="M0 0H215M60 0L95 -42M60 0L95 42M110 0L145 -42M110 0L145 42M155 0L180 -28M155 0L180 28" stroke="#2f7d45" stroke-width="5" fill="none" stroke-linecap="round"/></g>`;
const label = (x, y, t, c) => `<g><rect x="${x}" y="${y}" width="${t.length * 15 + 36}" height="46" rx="23" fill="${c}"/><text x="${x + 18}" y="${y + 31}" font-size="24" font-weight="600" fill="#fff" font-family="-apple-system,Inter,sans-serif">${t}</text></g>`;
const art = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 720"><rect width="1280" height="720" fill="#eaf6ee"/><circle cx="170" cy="150" r="72" fill="#ffc94a"/>${[0, 45, 90, 135, 180, 225, 270, 315].map((a) => `<rect x="266" y="144" width="44" height="12" rx="6" fill="#ffc94a" transform="rotate(${a} 170 150)"/>`).join('')}
<path d="M0 600H1280V720H0Z" fill="#9c6b4a"/><path d="M640 610C650 480 630 380 645 260" stroke="#2f7d45" stroke-width="18" fill="none" stroke-linecap="round"/>${leaf(645, 440, -24, 1.25)}${leaf(638, 500, 204, 1.2)}${leaf(645, 300, -62, 0.95)}${leaf(642, 350, 222, 0.95)}
<path d="M640 610C610 640 590 660 560 690M640 610C650 650 650 670 655 700M640 610C680 640 700 660 730 685" stroke="#e2c4a4" stroke-width="9" fill="none" stroke-linecap="round"/>
<g stroke="#f0a93a" stroke-width="7" fill="none" stroke-dasharray="4 18" stroke-linecap="round"><path d="M260 215L430 330"/></g><g stroke="#4a90d9" stroke-width="7" fill="none" stroke-linecap="round" stroke-dasharray="4 18"><path d="M430 680L555 690"/></g><g stroke="#7a869a" stroke-width="7" fill="none" stroke-linecap="round" stroke-dasharray="4 18"><path d="M1060 470L925 420M930 250L1050 190"/></g>
${label(270, 130, 'Sunlight', '#d98a12')}${label(270, 630, 'Water', '#2f74bf')}${label(1030, 480, 'Carbon dioxide', '#5c677a')}${label(1030, 130, 'Oxygen', '#2f8f57')}</svg>`;
const page$ = `<!doctype html><html lang="en"><meta charset="utf-8"><title>Biology 101: Photosynthesis</title><style>body{margin:0;background:#fff;font-family:-apple-system,Inter,sans-serif;color:#14171f}
main{padding:22px 24px}svg{width:100%;display:block;border-radius:14px}h1{font-size:22px;margin:16px 0 6px}p{margin:0;color:#5c6270;font-size:15px}video{position:absolute;width:640px;height:360px;opacity:0;pointer-events:none;left:0;top:0}
section{margin-top:18px;padding:16px 20px;background:#f4f5f8;border-radius:12px}h2{font-size:15px;margin:0 0 6px}ol{margin:0;padding-left:20px;font-size:15px;line-height:1.75;color:#3b404c}
.bar{height:5px;border-radius:3px;background:#dfe3ea;margin-top:10px}.bar i{display:block;height:5px;width:38%;border-radius:3px;background:#e5484d}</style>
<main>${art}<div class="bar"><i></i></div><h1>Biology 101: Photosynthesis</h1><p>Lecture 4 · Plants and energy</p><section><h2>In this lecture</h2><ol><li>What a leaf is made of, and where the chloroplasts are</li><li>How chlorophyll turns sunlight into chemical energy</li><li>The Calvin cycle: from carbon dioxide to glucose</li><li>Why plants need water, and where the oxygen goes</li></ol></section></main>
<video id="v" src="lecture.mp4" crossorigin="anonymous"><track kind="captions" src="lecture.vtt" srclang="en" label="English"></video></html>`;

const none = { kind: 'none', title: '', x: '', y: '', expr: '', range: '', items: [] };
const sc = (o) => ({ kind: 'explain', title: '', say: '', show: '', steps: [], visual: none, question: '', choices: [], answer: '', why: '', ...o });
const LESSON = { title: 'Solving 2x + 3 = 11', scenes: [
  sc({ kind: 'steps', title: 'Undo each step', say: 'Undo what was done, last thing first.', steps: [
    { show: '\\(2x + 3 = 11\\)', say: 'Start with the equation.' }, { show: '\\(2x = 8\\)', say: 'Take three from both sides.' }, { show: '\\(x = 4\\)', say: 'Divide both sides by two.' }] }),
  sc({ kind: 'recap', title: 'Remember', say: 'Undo operations in reverse order.', show: 'Undo in reverse' })] };
const FIX = path.join(ROOT, 'tests/e2e/fixtures');
const server = http.createServer((req, res) => {
  if (req.method !== 'GET') {
    req.resume();
    return req.on('end', () => res.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' })
      .end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(LESSON) }, finish_reason: 'stop' }] })));
  }
  const name = new URL(req.url, 'http://x').pathname;
  if (name === '/') return res.writeHead(200, { 'content-type': 'text/html' }).end(page$);
  if (!['/lecture.mp4', '/lecture.vtt'].includes(name)) return res.writeHead(404).end();
  res.writeHead(200, { 'content-type': name.endsWith('vtt') ? 'text/vtt' : 'video/mp4' }).end(fs.readFileSync(path.join(FIX, name)));
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${server.address().port}/`;

const ctx = await chromium.launchPersistentContext(path.join(TMP, 'profile'), {
  channel: 'chromium', headless: true, viewport: { width: 1280, height: 800 }, colorScheme: 'light',
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, '--mute-audio'],
});
const errors = [];
const watch = (p) => { p.on('pageerror', (e) => errors.push(e.message)); p.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errors.push(m.text()); }); };
const shot = async (p, name) => { await p.waitForTimeout(500); await p.screenshot({ path: path.join(OUT, name) }); console.log('store/' + name); };
try {
  const sw = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker', { timeout: 15000 });
  const base = `chrome-extension://${sw.url().split('/')[2]}`;

  const st = await ctx.newPage();
  watch(st);
  await st.goto(`${base}/study/index.html`);
  await st.evaluate(async ([cards, baseUrl]) => {
    const { putSet } = await import('../lib/db.js');
    await putSet({ id: 'bio', key: 'store:bio', source: { title: 'Biology 101: Photosynthesis', url: '' }, createdAt: Date.now(),
      cards: cards.map(([front, back, wrong, t], i) => ({ id: 'b' + i, type: 'basic', front, back, wrong, t })) });
    await putSet({ id: 'alg', key: 'store:alg', source: { title: 'Algebra', url: '' }, createdAt: Date.now(), cards: [{ id: 'm1', type: 'basic', front: 'Solve \\(2x + 3 = 11\\)', back: '\\(x = 4\\)' }] });
    const { settings = {} } = await chrome.storage.local.get('settings');
    settings.provider = 'openai';
    settings.providers = { ...(settings.providers || {}), openai: { preset: 'custom', baseUrl, apiKey: 'test', model: 'mock' } };
    settings.ui = { ...(settings.ui || {}), onboarded: true };
    await chrome.storage.local.set({ settings, lessonPrefs: { voice: false, captions: true, rate: 1.75, voiceName: 'kokoro:af_heart', voiceV: 2 } });
  }, [CARDS, url + 'v1']);

  // 1. The video with the side panel beside it (Chrome draws the two side by side like this).
  const tab = await ctx.newPage();
  await tab.setViewportSize({ width: 860, height: 800 });
  await tab.goto(url);
  const tabId = await sw.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url === u)?.id, url);
  const panel = await ctx.newPage();
  watch(panel);
  await panel.setViewportSize({ width: 420, height: 800 });
  await panel.goto(`${base}/sidepanel/index.html?tab=${tabId}`);
  await panel.getByText('Transcript ready').waitFor({ timeout: 20000 });
  await panel.evaluate(async (cards) => {
    const app = window.cuedeck;
    app.set.cards.splice(0, app.set.cards.length, ...cards.map(([front, back, wrong, t], i) => ({ id: 'p' + i, type: 'basic', front, back, wrong, t })));
    app.go('cards');
  }, CARDS);
  await panel.locator('.cardrow').first().waitFor();
  await panel.waitForTimeout(600);
  const [left, right] = [await tab.screenshot(), await panel.screenshot()].map((b) => b.toString('base64'));
  const both = await ctx.newPage();
  await both.setContent(`<style>body{margin:0;display:flex;background:#fff}img{display:block;height:800px}</style><img width="860" src="data:image/png;base64,${left}"><img width="420" src="data:image/png;base64,${right}">`);
  await shot(both, '1-cards-from-a-video.png');

  // 2. A lesson from a card.
  await st.bringToFront();
  await st.reload(); // it read its decks before these were added
  await st.getByText('Biology 101').first().waitFor();
  await st.goto(`${base}/study/index.html#study=alg`);
  await st.locator('.reveal').waitFor({ timeout: 10000 });
  await st.keyboard.press('Space');
  await st.keyboard.press('l');
  await st.waitForFunction(() => document.querySelectorAll('.l-step').length === 3, null, { timeout: 30000 });
  const voices = await st.locator('.l-voice option').evaluateAll((o) => o.map((x) => x.value));
  if (voices.some((v) => v.startsWith('kokoro:'))) throw new Error('the store package offers the natural voice it does not have');
  await shot(st, '2-teach-me.png');

  // 3–5. The deck, Learn and Match.
  await st.goto(`${base}/study/index.html#deck=bio`);
  await st.reload();
  await st.waitForTimeout(900);
  await shot(st, '3-deck.png');
  await st.goto(`${base}/study/index.html#practice=bio&mode=learn`);
  await st.reload();
  await st.waitForTimeout(1200);
  await shot(st, '4-learn.png');
  await st.goto(`${base}/study/index.html#practice=bio&mode=match`);
  await st.reload();
  await st.waitForTimeout(1000);
  await st.keyboard.press('Enter');
  await st.waitForTimeout(1500);
  await shot(st, '5-match.png');

  const icon = fs.readFileSync(path.join(ROOT, 'extension/icons/128.png')).toString('base64');
  const tile = await ctx.newPage();
  await tile.setViewportSize({ width: 440, height: 280 });
  await tile.setContent(`<style>body{margin:0;height:280px;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:12px;background:#0a5bd3;background:linear-gradient(160deg,#0b6ff0,#0847a8);font-family:-apple-system,Inter,sans-serif;color:#fff}
    img{width:68px;height:68px;border-radius:16px;box-shadow:0 0 0 2px #ffffff55}h1{margin:0;font-size:38px;letter-spacing:-.02em}p{margin:0;font-size:17px;font-weight:500}</style><img src="data:image/png;base64,${icon}"><h1>CueDeck</h1><p>Videos and PDFs to flashcards</p>`);
  await shot(tile, 'promo-440x280.png');
  if (errors.length) console.log('PAGE ERRORS:\n' + [...new Set(errors)].join('\n'));
} finally {
  await ctx.close();
  server.close();
  fs.rmSync(TMP, { recursive: true, force: true });
}
