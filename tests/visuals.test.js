import test from 'node:test';
import assert from 'node:assert/strict';
import { parseNum, compileExpr, normalizeVisual, renderVisual, visualText, wrapText, prettyExpr, VISUAL_KINDS } from '../extension/lib/visuals.js';
import { systemPrompt, cardsSchema, CARDS_SCHEMA, wantsVisuals } from '../extension/lib/prompts.js';
import { normalizeCard } from '../extension/lib/generate.js';
import { cardToNote } from '../extension/lib/anki-notes.js';
import { toStock } from '../extension/lib/anki-connect.js';

const item = (label, value = '', group = '') => ({ label, value, group });
const SAMPLES = {
  bar: { kind: 'bar', title: 'Energy per gram', y: 'kcal', items: [item('Fat', '9 kcal'), item('Protein', '4 kcal'), item('Carbs', '4 kcal')] },
  parts: { kind: 'parts', title: 'Air', items: [item('Nitrogen', '78%'), item('Oxygen', '21%'), item('Other', '1%')] },
  line: { kind: 'line', title: 'CO₂', x: 'Year', y: 'ppm', items: [item('1960', '317'), item('1990', '354'), item('2020', '414')] },
  lineCats: { kind: 'line', title: 'Sales', items: [item('Mon', '3', 'A'), item('Tue', '5', 'A'), item('Mon', '2', 'B'), item('Tue', '6', 'B')] },
  plot: { kind: 'plot', title: 'Parabola', expr: 'y = x^2 - 4', range: '-3 to 3', items: [] },
  plotTan: { kind: 'plot', title: 'Tangent', expr: 'tan(x)', range: '-2pi..2pi', items: [] },
  flow: { kind: 'flow', title: 'Vaccine', items: [item('Antigen'), item('Antibodies'), item('Memory cells')] },
  flowLong: { kind: 'flow', title: 'Signal', items: [item('Hormone binds', 'on the surface'), item('G protein'), item('cAMP'), item('PKA'), item('Response')] },
  cycle: { kind: 'cycle', title: 'Water cycle', items: [item('Evaporation'), item('Condensation'), item('Precipitation'), item('Collection')] },
  timeline: { kind: 'timeline', title: 'Space race', items: [item('1957', 'Sputnik'), item('1969', 'Apollo 11')] },
  tree: { kind: 'tree', title: 'Animals', items: [item('Fish', '', ''), item('Mammals', '', 'Animals'), item('Sharks', '', 'Fish'), item('Bats', '', 'Mammals')] },
  venn: { kind: 'venn', title: 'Cell division', x: 'Mitosis', y: 'Meiosis', items: [item('2 cells', '', 'x'), item('DNA copied', '', 'both'), item('4 cells', '', 'Meiosis')] },
};

test('numbers are read the way people write them', () => {
  assert.equal(parseNum('1,200.5 kg'), 1200.5);
  assert.equal(parseNum('3,5'), 3.5);
  assert.equal(parseNum('−4 °C'), -4);
  assert.equal(parseNum('45%'), 45);
  assert.equal(parseNum('about 2.5e3'), 2500);
  assert.ok(Number.isNaN(parseNum('many')));
});

test('plot expressions: maths works, anything else is refused', () => {
  const at = (e, x) => compileExpr(e)(x);
  assert.equal(at('2x + 1', 3), 7);
  assert.equal(at('x^2 - 4', 3), 5);
  assert.equal(at('-x^2', 3), -9);
  assert.equal(at('2^3^2', 0), 512);
  assert.ok(Math.abs(at('sin(pi/2)', 0) - 1) < 1e-12);
  assert.ok(Math.abs(at('2pi', 0) - 2 * Math.PI) < 1e-12);
  assert.equal(at('3(x+1)', 1), 6);
  assert.ok(Math.abs(at('x sin(x)', 2) - 2 * Math.sin(2)) < 1e-12);
  assert.ok(Math.abs(at('e^(-x)', 1) - Math.exp(-1)) < 1e-12);
  assert.equal(at('sqrt(x)', 9), 3);
  assert.equal(at('2·x²', 3), 18);
  for (const bad of ['alert(1)', 'x;y', 'constructor', 'x)', '(x', '', 'x = 1', 'window.close()', '__proto__']) {
    assert.throws(() => compileExpr(bad), `should refuse ${bad}`);
  }
  assert.equal(prettyExpr('x^2 - 4'), 'x² − 4');
  assert.equal(prettyExpr('2*x + 1'), '2x + 1');
});

test('unusable diagrams are dropped', () => {
  assert.equal(normalizeVisual(null), null);
  assert.equal(normalizeVisual({ kind: 'none', items: [] }), null);
  assert.equal(normalizeVisual({ kind: 'pie3d', items: [item('a', '1'), item('b', '2')] }), null);
  assert.equal(normalizeVisual({ kind: 'bar', items: [item('Only one', '3')] }), null);
  assert.equal(normalizeVisual({ kind: 'bar', items: [item('A', 'lots'), item('B', 'more')] }), null);
  assert.equal(normalizeVisual({ kind: 'plot', expr: 'fetch(x)' }), null);
  assert.equal(normalizeVisual({ kind: 'cycle', items: [item('a'), item('b')] }), null);
  assert.equal(normalizeVisual({ kind: 'tree', title: '', items: [item('a'), item('b')] }), null);
  assert.equal(normalizeVisual({ kind: 'venn', x: 'A', y: 'B', items: [item('only x', '', 'x')] }), null);
  assert.equal(normalizeVisual(SAMPLES.plot).expr, 'x^2 - 4');
  // Venn groups may be given by name.
  assert.equal(normalizeVisual(SAMPLES.venn).items[2].group, 'y');
});

test('every kind draws clean SVG, escaped, without NaN', () => {
  const drawn = new Set();
  for (const [name, v] of Object.entries(SAMPLES)) {
    const html = renderVisual(v);
    assert.match(html, /^<figure class="cd-fig cd-fig-\w+"[^>]*>.*<svg class="cd-viz" viewBox="0 0 400 \d+"/s, name);
    assert.doesNotMatch(html, /NaN|undefined|Infinity|<script|on\w+=|href=|id="/, name);
    drawn.add(v.kind);
  }
  assert.deepEqual([...drawn].sort(), VISUAL_KINDS.filter((k) => k !== 'none').sort());
  const evil = renderVisual({ kind: 'flow', title: '<img src=x onerror=alert(1)>', items: [item('<b>bold</b>'), item('"quoted" & more')] });
  assert.doesNotMatch(evil, /<img|<b>/);
  assert.match(evil, /&lt;b&gt;bold|bold/);
  assert.match(evil, /&quot;quoted&quot; &amp; more/);
  assert.equal(renderVisual({ kind: 'bar', items: [] }), '');
});

test('wrapping keeps lines short and marks cut text', () => {
  const lines = wrapText('one two three four five six seven eight nine ten', 60, 13, 2);
  assert.equal(lines.length, 2);
  assert.match(lines[1], /…$/);
  assert.deepEqual(wrapText('short', 200, 13), ['short']);
});

test('plain-text version for exports without pictures', () => {
  assert.equal(visualText(SAMPLES.flow), 'Vaccine: Antigen → Antibodies → Memory cells');
  assert.equal(visualText(SAMPLES.cycle), 'Water cycle: Evaporation → Condensation → Precipitation → Collection → Evaporation');
  assert.equal(visualText(SAMPLES.plot), 'Parabola: y = x² − 4');
});

test('prompt and schema ask for diagrams only when they are on', () => {
  assert.doesNotMatch(systemPrompt({ mode: 'standard' }), /DIAGRAMS/);
  assert.match(systemPrompt({ mode: 'standard', visuals: 'auto' }), /DIAGRAMS[\s\S]*"kind":"none"/);
  assert.match(systemPrompt({ mode: 'standard', visuals: 'more' }), /about half the cards/);
  assert.equal(cardsSchema({ visuals: false }), CARDS_SCHEMA);
  // OpenAI strict mode: every object lists all its properties as required and allows no others.
  const strict = (s, path = 'root') => {
    if (s.type === 'object') {
      assert.equal(s.additionalProperties, false, path);
      assert.deepEqual([...s.required].sort(), Object.keys(s.properties).sort(), path);
      for (const [k, v] of Object.entries(s.properties)) strict(v, path + '.' + k);
    }
    if (s.type === 'array') strict(s.items, path + '[]');
  };
  strict(cardsSchema({ visuals: true }));
  assert.ok(cardsSchema({ visuals: true }).properties.cards.items.properties.visual);
  assert.equal(wantsVisuals({ provider: 'gemini', gen: { visuals: 'auto' } }), true);
  assert.equal(wantsVisuals({ provider: 'gemini', gen: { visuals: 'off' } }), false);
  assert.equal(wantsVisuals({ provider: 'builtin', gen: { visuals: 'auto' } }), false);
  assert.equal(wantsVisuals({ provider: 'offline', gen: {} }), false);
});

test('cards keep a good diagram and it reaches the Anki note', () => {
  const card = normalizeCard({ type: 'basic', front: 'Q?', back: 'A', visual: SAMPLES.cycle }, null);
  assert.equal(card.visual.kind, 'cycle');
  assert.equal(normalizeCard({ type: 'basic', front: 'Q?', back: 'A', visual: { kind: 'none', items: [] } }, null).visual, undefined);
  assert.equal(normalizeCard({ type: 'basic', front: 'Q?', back: 'A', visual: SAMPLES.cycle }, null, { visuals: false }).visual, undefined);
  const note = cardToNote(card, {});
  assert.match(note.fields.Diagram, /<svg class="cd-viz"/);
  assert.equal(cardToNote({ type: 'basic', front: 'Q', back: 'A' }, {}).fields.Diagram, '');
  const cloze = cardToNote({ type: 'cloze', front: '{{c1::x}}', back: '', visual: SAMPLES.bar }, {});
  assert.match(cloze.fields.Diagram, /<svg/);
  // Anki's own note types get the picture on the back.
  assert.match(toStock(note).fields.Back, /<svg class="cd-viz"/);
  assert.match(toStock(cloze).fields['Back Extra'], /<svg class="cd-viz"/);
});
