// Writes the preview renderer's output for every sample card (front and back, light and night)
// to test-results/qa/templates/preview-*.html, for screenshots with tests/e2e/shoot.mjs --html.
//   node tests/anki/render-samples.mjs ['{"recall":"always"}']
import { writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderCardHtml, sampleCards } from '../../extension/lib/anki-render.js';
import { clozeNumbers } from '../../extension/lib/anki-notes.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const OUT = path.join(ROOT, 'test-results/qa/templates');
mkdirSync(OUT, { recursive: true });
const design = process.argv[2] ? JSON.parse(process.argv[2]) : undefined;
const { source, cards } = sampleCards();
const files = [];
for (const card of cards) {
  const ords = card.type === 'cloze' ? clozeNumbers(card.front).map((n) => n - 1) : card.type === 'reversed' ? [0, 1] : [0];
  for (const ord of ords) {
    for (const side of ['front', 'back']) {
      for (const night of [false, true]) {
        const name = `preview-${card.id}-${ord}-${side}${night ? '-night' : ''}.html`;
        writeFileSync(path.join(OUT, name), renderCardHtml({ card, source, design, side, ord, night, deck: 'CueDeck::Photosynthesis' }));
        files.push(name);
      }
    }
  }
}
console.log(files.length + ' files in ' + OUT);
