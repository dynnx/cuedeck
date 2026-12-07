// Writes test-results/qa/templates/sample.apkg with buildApkg from the preview's sample cards
// (image, 2-deletion cloze, reversed, steps list, table, hints, context). The SVG diagram is
// rasterised to PNG first, as Anki media. Used by tests/anki/check_templates.py.
//   node tests/anki/make-sample-apkg.mjs ['{"accent":"#ff9500"}']
import { writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import initSqlJs from 'sql.js';
import JSZip from 'jszip';
import { chromium } from 'playwright';
import { buildApkg } from '../../extension/lib/apkg.js';
import { sampleCards } from '../../extension/lib/anki-render.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const OUT = path.join(ROOT, 'test-results/qa/templates');
mkdirSync(OUT, { recursive: true });
const design = process.argv[2] ? JSON.parse(process.argv[2]) : undefined;

const { source, cards } = sampleCards();
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 720, height: 340 } });
  for (const card of cards) {
    if (!card.image?.startsWith('data:image/svg')) continue;
    await page.setContent(`<style>html,body{margin:0}</style><img src="${card.image}" width="720" height="340">`);
    card.image = 'data:image/png;base64,' + (await page.screenshot({ type: 'png' })).toString('base64');
  }
} finally {
  await browser.close();
}
const bytes = await buildApkg({ SQL: await initSqlJs(), JSZip, deckName: 'CueDeck::Photosynthesis', cards, source, baseTags: ['cuedeck'], design });
const file = path.join(OUT, 'sample.apkg');
writeFileSync(file, bytes);
writeFileSync(path.join(OUT, 'sample-cards.json'), JSON.stringify(cards.map(({ image, ...c }) => c), null, 1));
console.log(file);
