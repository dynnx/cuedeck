// Renders the extension icon at 16/32/48/128 px with headless Chromium (npm run icons).
import { chromium } from 'playwright';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ICONS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../extension/icons');
const svg = (s) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128" width="${s}" height="${s}">
  <rect x="4" y="4" width="120" height="120" rx="28" fill="#0a84ff"/>
  <rect x="38" y="30" width="60" height="44" rx="8" fill="#fff" opacity=".55" transform="rotate(8 68 52)"/>
  <rect x="28" y="44" width="68" height="50" rx="9" fill="#fff"/>
  <rect x="38" y="58" width="36" height="6" rx="3" fill="#0a84ff"/>
  <rect x="38" y="72" width="24" height="6" rx="3" fill="#0a84ff" opacity=".45"/>
</svg>`;
const browser = await chromium.launch();
const page = await browser.newPage({ deviceScaleFactor: 1 });
for (const s of [16, 32, 48, 128]) {
  await page.setViewportSize({ width: s, height: s });
  await page.setContent(`<html><body style="margin:0;background:transparent">${svg(s)}</body></html>`);
  const buf = await page.screenshot({ omitBackground: true, clip: { x: 0, y: 0, width: s, height: s } });
  writeFileSync(path.join(ICONS, `${s}.png`), buf);
}
writeFileSync(path.join(ICONS, 'icon.svg'), svg(128)); // for reference; not packaged
await browser.close();
console.log('icons written');
