// Headless screenshot helper for design work. Loads the unpacked extension in Chromium
// (never a visible window), opens one extension page, and saves a PNG.
//
//   node tests/e2e/shoot.mjs --page options/options.html#anki --out test-results/qa/options-anki.png
//   node tests/e2e/shoot.mjs --page sidepanel/index.html --fixture track.html --wait "Transcript ready" \
//        --settings '{"provider":"offline"}' --eval "await cuedeck.go('cards')" --width 400 --height 900 --dark
//   node tests/e2e/shoot.mjs --html /abs/path/card.html --out test-results/qa/card.png   (any local HTML file)
//
// --fixture serves tests/e2e/fixtures/<name> on a local port and opens it as the "current tab";
// the side panel is opened pinned to that tab (?tab=<id>). --eval runs in the opened page
// (async allowed). --full takes a full-page screenshot.
import { chromium } from 'playwright';
import http from 'node:http';
import { readFileSync, statSync, mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const EXT = path.join(ROOT, 'extension');
const FIX = path.join(ROOT, 'tests/e2e/fixtures');

const argv = process.argv.slice(2);
const opt = (name, def) => { const i = argv.indexOf('--' + name); return i < 0 ? def : (argv[i + 1]?.startsWith('--') || argv[i + 1] == null ? true : argv[i + 1]); };
const page = opt('page');
const html = opt('html');
const out = path.resolve(ROOT, opt('out', 'test-results/qa/shot.png'));
const width = +opt('width', page?.startsWith('sidepanel') ? 400 : 1200);
const height = +opt('height', 900);
const dark = !!opt('dark', false);
const full = !!opt('full', false);
mkdirSync(path.dirname(out), { recursive: true });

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
const port = await new Promise((r) => fixtures.listen(0, '127.0.0.1', () => r(fixtures.address().port)));

const userDir = path.join(ROOT, 'test-results', `shoot-profile-${process.pid}`);
const ctx = await chromium.launchPersistentContext(userDir, {
  channel: 'chromium', headless: true, viewport: { width, height }, colorScheme: dark ? 'dark' : 'light',
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, '--mute-audio', '--autoplay-policy=no-user-gesture-required'],
});
try {
  const sw = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker', { timeout: 15000 });
  const extId = sw.url().split('/')[2];
  let tabId = null;
  if (opt('fixture')) {
    const tab = await ctx.newPage();
    await tab.goto(`http://127.0.0.1:${port}/${opt('fixture')}`);
    tabId = await sw.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url === u)?.id, tab.url());
  }
  const p = await ctx.newPage();
  await p.setViewportSize({ width, height });
  await p.emulateMedia({ colorScheme: dark ? 'dark' : 'light' });
  const errors = [];
  p.on('pageerror', (e) => errors.push(e.message));
  p.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  const url = html ? 'file://' + path.resolve(html)
    : `chrome-extension://${extId}/${page}${tabId != null ? (page.includes('?') ? '&' : '?') + 'tab=' + tabId : ''}`;
  await p.goto(url);
  if (opt('settings') && opt('settings') !== true) {
    await p.evaluate(async (s) => {
      const { settings: cur = {} } = await chrome.storage.local.get('settings');
      const merge = (a, b) => { for (const k in b) a[k] = b[k] && typeof b[k] === 'object' && !Array.isArray(b[k]) ? merge(a[k] || {}, b[k]) : b[k]; return a; };
      await chrome.storage.local.set({ settings: merge(cur, s) });
    }, JSON.parse(opt('settings')));
    await p.reload();
  }
  if (opt('wait') && opt('wait') !== true) await p.getByText(opt('wait')).first().waitFor({ timeout: 30000 });
  if (opt('eval') && opt('eval') !== true) await p.evaluate(`(async () => { ${opt('eval')} })()`);
  await p.waitForTimeout(+opt('settle', 600));
  await p.screenshot({ path: out, fullPage: full });
  console.log(out + (errors.length ? `\nPAGE ERRORS:\n${errors.join('\n')}` : ''));
} finally {
  await ctx.close();
  fixtures.close();
  rmSync(userDir, { recursive: true, force: true });
}
