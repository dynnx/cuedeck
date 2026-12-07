// Batch screenshots of card HTML files (headless Chromium, one browser for all of them).
//   node tests/anki/shoot-cards.mjs --glob preview-demo-1 --widths 390,800 [--eval "js"] [--suffix name]
// Writes PNGs next to the HTML files in test-results/qa/templates and prints page errors.
import { chromium } from 'playwright';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DIR = path.join(ROOT, 'test-results/qa/templates');
const argv = process.argv.slice(2);
const opt = (n, d) => { const i = argv.indexOf('--' + n); return i < 0 ? d : argv[i + 1]; };
const match = opt('glob', '');
const widths = opt('widths', '390,800').split(',').map(Number);
const evalJs = opt('eval', '');
const suffix = opt('suffix', '');
// --flip: after --eval, swap in the matching back side the way Anki desktop does (same page,
// new #qa content, scripts run again), then run --eval2.
const flip = argv.includes('--flip');
const eval2 = opt('eval2', '');
const files = readdirSync(DIR).filter((f) => f.endsWith('.html') && f.includes(match));
const browser = await chromium.launch({ headless: true });
let errorsTotal = 0;
for (const f of files) {
  for (const w of widths) {
    const page = await browser.newPage({ viewport: { width: w, height: 700 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    await page.route(/^https?:/, (r) => r.abort());
    await page.goto(pathToFileURL(path.join(DIR, f)).href);
    if (evalJs) await page.evaluate(`(async () => { ${evalJs} })()`);
    if (flip) {
      const backHtml = readFileSync(path.join(DIR, f.replace('-front', '-back')), 'utf8');
      await page.evaluate((html) => {
        const d = new DOMParser().parseFromString(html, 'text/html');
        document.body.className = d.body.className;
        const qa = document.getElementById('qa');
        qa.innerHTML = d.getElementById('qa').innerHTML;
        for (const old of [...qa.querySelectorAll('script')]) { const s = document.createElement('script'); s.textContent = old.textContent; old.replaceWith(s); }
      }, backHtml);
      if (eval2) await page.evaluate(`(async () => { ${eval2} })()`);
    }
    await page.waitForTimeout(250);
    const out = path.join(DIR, f.replace(/\.html$/, `${suffix ? '-' + suffix : ''}-${w}.png`));
    await page.screenshot({ path: out, fullPage: true });
    if (errors.length) { errorsTotal += errors.length; console.log('ERRORS in', f, errors); }
    await page.close();
  }
}
await browser.close();
console.log(`${files.length * widths.length} screenshots, ${errorsTotal} page errors`);
