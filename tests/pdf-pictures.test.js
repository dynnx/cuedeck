// Scanned PDFs read by the AI, and pictures from PDF pages on cards (lib/pdf-ocr.js,
// lib/figures.js, lib/pdf.js imageBoxes/withFigures). No network, no canvas.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseOcr, toBox, placeFigures, inkBounds, textBlocks, OCR_SCHEMA } from '../extension/lib/pdf-ocr.js';
import { attachFigure, unmark, mentionsFigure, stripMarkers } from '../extension/lib/figures.js';
import { imageBoxes, withFigures, buildDocument, figureMarker } from '../extension/lib/pdf.js';
import { cardsSchema, systemPrompt } from '../extension/lib/prompts.js';

test('the AI\'s page read: JSON, fenced JSON, a tool object or plain text', () => {
  const page = { text: 'Cells\n1. Name the parts labeled in the diagram.\n[Figure 1]\n2. What is ATP?', figures: [{ box: [300, 150, 640, 860], description: 'A cell; labels: nucleus, membrane' }] };
  assert.deepEqual(parseOcr(JSON.stringify(page)).figures[0].box, { x: 0.15, y: 0.3, w: 0.71, h: 0.34 });
  assert.equal(parseOcr('```json\n' + JSON.stringify(page) + '\n```').text, page.text);
  assert.equal(parseOcr(page).figures.length, 1);
  assert.deepEqual(parseOcr('Just the words on the page.'), { text: 'Just the words on the page.', figures: [] });
  assert.equal(parseOcr({ text: 'x', figures: [{ box: [1, 2], description: 'bad' }] }).figures[0].box, null);
  // 0–1 boxes, swapped corners and tiny boxes.
  assert.deepEqual(toBox([0.1, 0.2, 0.5, 0.6]), { x: 0.2, y: 0.1, w: 0.39999999999999997, h: 0.4 });
  assert.deepEqual(toBox([500, 600, 100, 200]), { x: 0.2, y: 0.1, w: 0.39999999999999997, h: 0.4 });
  assert.equal(toBox([100, 100, 110, 110]), null);
  assert.deepEqual(OCR_SCHEMA.required, ['text', 'figures']);
});

test('figures get document numbers, markers with what they show, and lose bad boxes', () => {
  const read = parseOcr({
    text: 'Speed\n[Figure 1]\nThe graph shows a car.\n[Figure 2]\n[Figure 3]',
    figures: [
      { box: [100, 100, 400, 900], description: 'Speed–time graph, axes: time (s), speed (m/s)' },
      { box: [0, 0, 1000, 1000], description: 'The whole page' },
      { box: [500, 100, 800, 500], description: 'A car' },
    ],
  });
  const out = placeFigures(read, 4, 7);
  assert.deepEqual(out.figures.map((f) => [f.n, f.page, f.label]), [[7, 4, 'Speed–time graph, axes: time (s), speed (m/s)'], [8, 4, 'A car']]);
  assert.equal(out.text, 'Speed\n\n[Figure 7: Speed–time graph, axes: time (s), speed (m/s)]\n\nThe graph shows a car.\n\n[Figure 8: A car]');
  assert.deepEqual(textBlocks(out.text).map((b) => b.text), ['Speed', '[Figure 7: Speed–time graph, axes: time (s), speed (m/s)]', 'The graph shows a car.', '[Figure 8: A car]']);
  // A figure the text forgot to mark goes at the end.
  const lost = placeFigures(parseOcr({ text: 'Notes', figures: [{ box: [100, 100, 500, 500], description: 'Map' }] }), 1, 1);
  assert.equal(lost.text, 'Notes\n\n[Figure 1: Map]');
});

test('a loose box is trimmed to the drawing on the page', () => {
  const w = 100, h = 100;
  const g = new Uint8Array(w * h).fill(240);
  for (let y = 40; y < 60; y++) for (let x = 30; x < 70; x++) if (y === 40 || y === 59 || x === 30 || x === 69) g[y * w + x] = 20;
  const b = inkBounds(g, w, h, { x: 0.1, y: 0.2, w: 0.8, h: 0.6 });
  assert.ok(Math.abs(b.x - 0.288) < 0.01 && Math.abs(b.y - 0.388) < 0.01, JSON.stringify(b));
  assert.ok(Math.abs(b.w - 0.424) < 0.01 && Math.abs(b.h - 0.224) < 0.01, JSON.stringify(b));
  // No ink: the box as given.
  assert.deepEqual(inkBounds(new Uint8Array(w * h).fill(240), w, h, { x: 0.1, y: 0.1, w: 0.2, h: 0.2 }), { x: 0.1, y: 0.1, w: 0.2, h: 0.2 });
});

test('a card gets the picture it asks about, with the question when it needs it', () => {
  const figures = [{ n: 3, page: 2, label: 'cell', image: 'data:image/jpeg;base64,AAA' }, { n: 4, page: 5, label: 'graph', image: 'data:image/jpeg;base64,BBB' }];
  const asked = attachFigure({ type: 'basic', front: 'In the diagram, what is labeled A in [Figure 3: cell]?', back: 'The nucleus', page: 2 }, 3, figures);
  assert.equal(asked.image, figures[0].image);
  assert.equal(asked.imageSide, 'front');
  assert.equal(asked.front, 'In the diagram, what is labeled A in the figure?');
  // Chosen, but the question doesn't need it: shown with the answer.
  const shown = attachFigure({ type: 'basic', front: 'What does the nucleus hold?', back: 'DNA', page: 2 }, 3, figures);
  assert.equal(shown.image, figures[0].image);
  assert.equal(shown.imageSide, undefined);
  // Not chosen, but asks about "the graph" on a page with one figure.
  assert.equal(attachFigure({ type: 'basic', front: 'Use the graph: what is the speed at 4 s?', back: '8 m/s', page: 5 }, 0, figures).image, figures[1].image);
  assert.equal(attachFigure({ type: 'basic', front: 'What is ATP?', back: 'Energy', page: 5 }, 0, figures).image, undefined);
  assert.equal(attachFigure({ type: 'basic', front: 'Q', back: 'A' }, 99, figures).image, undefined);
  assert.equal(unmark('See [Figure 2].'), 'See the figure.');
  assert.equal(stripMarkers('Intro [Figure 1: a map] end'), 'Intro end');
  assert.ok(mentionsFigure('Name the part labeled B.') && !mentionsFigure('Name the capital of Peru.'));
});

test('pictures embedded in a text PDF: where pdf.js draws them, and their place in the text', () => {
  const OPS = { save: 10, restore: 11, transform: 12, paintImageXObject: 85, paintFormXObjectBegin: 74, paintFormXObjectEnd: 75 };
  const mul = (m, n) => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
  const view = [0, 0, 600, 800];
  const fn = [10, 12, 85, 11, 10, 12, 85, 11, 10, 12, 85, 11, 10, 12, 85, 11];
  const args = [null, [300, 0, 0, 200, 150, 400], null, null, // a 300×200 picture, top at 600 of 800
    null, [600, 0, 0, 800, 0, 0], null, null, // the whole page: a scan or background, left out
    null, [10, 0, 0, 10, 20, 20], null, null, // an icon, left out
    null, [300, 0, 0, 200, 150, 400], null, null]; // the same picture again (its mask)
  const boxes = imageBoxes(fn, args, OPS, view, mul);
  assert.deepEqual(boxes, [{ x: 0.25, y: 0.25, w: 0.5, h: 0.25 }]);

  const lines = [
    { text: 'The heart', x: 50, y: 760, size: 20 },
    { text: 'Blood enters through the right atrium.', x: 50, y: 700, size: 11 },
    { text: 'atrium', x: 200, y: 550, size: 8 }, // a label inside the picture
    { text: 'It leaves through the aorta to the body.', x: 50, y: 300, size: 11 },
  ];
  const doc = buildDocument([{ n: 1, height: 800, width: 600, lines, images: boxes }]);
  assert.deepEqual(doc.figures, [{ n: 1, page: 1, box: boxes[0], labels: ['atrium'] }]);
  assert.match(doc.pages[0].text, /right atrium\.\n\n\[Figure 1: atrium\]\n\nIt leaves/);
  assert.equal(figureMarker(2, 'a [map]'), '[Figure 2: a map]');
  // A page with no text keeps no markers: the AI reads it, figures and all.
  const blank = buildDocument([{ n: 1, height: 800, width: 600, lines: [], images: boxes }]);
  assert.equal(blank.figures.length, 0);
  assert.equal(blank.scanned, true);
  assert.equal(withFigures({ n: 1, height: 800, lines, images: [] }, []), lines);
});

test('the card format asks for a figure only when the document has pictures', () => {
  assert.equal(cardsSchema().properties.cards.items.properties.figure, undefined);
  const s = cardsSchema({ figures: true }).properties.cards.items;
  assert.deepEqual(s.properties.figure, { type: 'integer' });
  assert.ok(s.required.includes('figure'));
  assert.ok(cardsSchema({ figures: true, visuals: true }).properties.cards.items.required.includes('visual'));
  assert.match(systemPrompt({ figures: true }), /FIGURES/);
  assert.doesNotMatch(systemPrompt({}), /FIGURES/);
});
