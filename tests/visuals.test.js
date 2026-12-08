import test from 'node:test';
import assert from 'node:assert/strict';
import { parseNum, compileExpr, normalizeVisual, renderVisual, visualText, wrapText, prettyExpr, VISUAL_KINDS, autoVisual, checkMathClaim, cardVisual, visualRules } from '../extension/lib/visuals.js';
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

// ------------------------------------------------------------------ plot markers

const plot = (expr, range, items = []) => ({ kind: 'plot', title: '', x: '', y: '', expr, range, items });
const mk = (group, value, label = '') => ({ label, value, group });
const clean = (html, name) => assert.doesNotMatch(html, /NaN|undefined|Infinity|<script|on\w+=|href=|id="/, name);

// Each curve path as a list of pen-down polylines of [x, y] pixels.
function curvePaths(html) {
  return [...html.matchAll(/<path d="([^"]*)" fill="none"[^>]*stroke-width="2\.5"/g)].map((m) => {
    const lines = [];
    for (const seg of m[1].match(/[ML][^ML]+/g) || []) {
      const [x, y] = seg.slice(1).split(',').map(Number);
      if (seg[0] === 'M') lines.push([]);
      lines[lines.length - 1].push([x, y]);
    }
    return lines;
  });
}
// The x pixel of data x on the plot frame (L = 46, R = 388).
const px = (x, [lo, hi]) => 46 + (x - lo) / (hi - lo) * (388 - 46);
function crossesAt(html, xPix) {
  return curvePaths(html).some((lines) => lines.some((pts) => pts.some((p, k) => k && pts[k - 1][0] < xPix - 0.5 && p[0] > xPix + 0.5)));
}

test('plot markers: kept, checked and capped at four', () => {
  const v = normalizeVisual(plot('x^2', '-3 to 3', [mk('hole', '1'), mk('Tangent', 'pi/4'), mk('area', '0 to 2'), mk('glow', '1'), mk('point', 'soon'), mk('asymptote', '2'), mk('secant', '0 to 1')]));
  assert.deepEqual(v.items.map((m) => m.group), ['hole', 'tangent', 'area', 'asymptote']);
  assert.equal(normalizeVisual(plot('x^2', '-3 to 3', [mk('area', '2 to 0')])).items.length, 0, 'a backwards span is dropped');
  assert.equal(normalizeVisual(plot('x^2', '-3 to 3', [mk('point', 'x')])).items.length, 0, 'a marker value must be a number');
  assert.match(visualRules(), /"hole"[\s\S]*"tangent"[\s\S]*"area"[\s\S]*"asymptote"/);
});

test('hole, point, tangent, secant, area and asymptote draw cleanly', () => {
  const hole = renderVisual(plot('(x^2-1)/(x-1)', '-2 to 4', [mk('hole', '1', 'limit 2')]));
  clean(hole, 'hole');
  assert.match(hole, /<circle [^>]*r="4\.5" fill="none" stroke="#0a84ff" class="cdv-as" stroke-width="2"\/>/, 'open circle');
  assert.match(hole, />limit 2</);
  assert.ok(!crossesAt(hole, px(1, [-2, 4])), 'the curve leaves a gap at the hole');
  // The hole sits at the limit (y = 2), even though f(1) is 0/0.
  const cy = +/<circle cx="([\d.]+)" cy="([\d.]+)" r="4\.5"/.exec(hole)[2];
  const y2 = +[...hole.matchAll(/<text x="38" y="([\d.]+)"[^>]*>2<\/text>/g)][0][1] - 4;
  assert.ok(Math.abs(cy - y2) < 1.5, `hole at y=2 (${cy} vs ${y2})`);

  const tan = renderVisual(plot('x^2', '-2 to 4', [mk('tangent', '1')]));
  clean(tan, 'tangent');
  assert.match(tan, /<line [^>]*stroke="#0a84ff" class="cdv-as" stroke-width="1\.6" stroke-dasharray="6 4"/, 'dashed tangent line');
  assert.match(tan, />slope 2</, 'slope by central difference');

  const area = renderVisual(plot('x^2', '-1 to 2', [mk('area', '0 to 1')]));
  clean(area, 'area');
  assert.match(area, /<path d="M[\d.]+,[\d.]+ L[^"]+Z" fill="#0a84ff" fill-opacity="0.18" class="cdv-a"\/>/, 'shaded area path');
  assert.match(area, />area ≈ 0\.333</);

  const asym = renderVisual(plot('1/x', '-3 to 3', [mk('asymptote', '0')]));
  clean(asym, 'asymptote');
  assert.match(asym, /stroke="currentColor" stroke-opacity=".5" stroke-width="1.2" stroke-dasharray="4 4"/);
  assert.match(asym, />x = 0</);

  const sec = renderVisual(plot('x^2', '-1 to 3', [mk('secant', '0 to 2'), mk('point', '2')]));
  clean(sec, 'secant');
  assert.match(sec, />slope 2</);
  assert.match(sec, />\(2, 4\)</);

  // A marked point outside the curve's own range still shows: the y range grows to include it.
  const far = renderVisual(plot('sin(x)', '-3 to 3', [mk('hole', '0', 'far')]));
  clean(far, 'far');
  assert.match(far, /r="4\.5"/);
});

test('no vertical line is drawn through a pole', () => {
  for (const [expr, range, poles] of [['1/x', [-3, 3], [0]], ['tan(x)', [-2 * Math.PI, 2 * Math.PI], [-1.5, -0.5, 0.5, 1.5].map((k) => k * Math.PI)], ['1/(x-0.987)', [-3, 3], [0.987]], ['3/x^2', [-3, 3], [0]]]) {
    const html = renderVisual(plot(expr, `${range[0]} to ${range[1]}`));
    clean(html, expr);
    for (const p of poles) assert.ok(!crossesAt(html, px(p, range)), `${expr} crosses x = ${p}`);
  }
  // A steep but continuous curve is still one line.
  const steep = renderVisual(plot('x^5', '-3 to 3'));
  assert.equal(curvePaths(steep)[0].length, 1);
});

// ------------------------------------------------------------------ graphs from card text

const owner = {
  hole: { front: 'The limit of f(x) = x² - 1 / (x - 1) as x approaches 1 is 2, even though f(1) is undefined.', back: 'Factor: (x − 1)(x + 1)/(x − 1) = x + 1 → 2.' },
  sin7: { front: 'What is the limit as x approaches 0 of sin(7x) / x?', back: '7' },
  inv: { front: 'What happens to 1/x as x approaches infinity?', back: 'It gets closer and closer to 0.' },
  d3x2: { front: 'What is the derivative of 3/x²?', back: '-6/x³' },
  d3x2bare: { front: 'What is the derivative of 3/x²?', back: 'Rewrite it as a power first.' },
  x4: { front: 'How does the derivative of x^4 simplify?', back: '4x^3' },
  poly: { front: 'The limit of (x² + 2x - 1) as x approaches 3 is 14.', back: 'Plug in: 9 + 6 − 1.' },
  x2: { front: 'What is the derivative of x²?', back: '2x' },
  prose: { front: 'Calculus 1 is about approach, change, and accumulation.', back: 'Limits, derivatives and integrals.' },
  sqrt: { front: 'The derivative of 4√x is x^(-1/2).', back: '' },
};

test('autoVisual finds the function on the owner\'s calculus cards', () => {
  const v = (k) => autoVisual(owner[k]);
  // "x² - 1 / (x - 1)" with "undefined at 1" and limit 2 is read as (x² − 1)/(x − 1).
  assert.deepEqual(v('hole'), { kind: 'plot', title: 'Limit as x → 1', x: '', y: '', expr: '(x^2 - 1)/(x - 1)', range: '-2 to 4', items: [mk('hole', '1', 'limit 2')] });
  assert.deepEqual(v('sin7').items, [mk('hole', '0', 'limit 7')]);
  assert.equal(v('sin7').expr, 'sin(7x) / x');
  assert.deepEqual([v('inv').expr, v('inv').range, v('inv').items], ['1/x', '0 to 10', []]);
  assert.equal(v('d3x2').expr, '3/x^2; -6/x^3', 'a stated derivative that checks out is drawn too');
  assert.deepEqual(v('d3x2').items, [mk('asymptote', '0')]);
  assert.equal(v('d3x2bare').expr, '3/x^2');
  assert.equal(v('x4').expr, 'x^4; 4x^3');
  assert.deepEqual([v('poly').expr, v('poly').range, v('poly').items], ['x^2 + 2x - 1', '0 to 6', [mk('point', '3', 'limit 14')]]);
  assert.equal(v('x2').expr, 'x^2; 2x');
  assert.equal(v('prose'), null);
  // The wrong derivative is not drawn; the function is, where it is defined.
  assert.deepEqual([v('sqrt').expr, v('sqrt').range], ['4sqrt(x)', '0 to 6']);
  for (const k of Object.keys(owner)) if (owner[k] && v(k)) clean(renderVisual(v(k)), k);
});

test('autoVisual reads LaTeX, tangents and integrals, and refuses what it cannot be sure of', () => {
  const tex = autoVisual({ front: String.raw`Evaluate \(\lim_{x \to 1} \frac{x^{2}-1}{x-1}\).`, back: String.raw`\(2\)` });
  assert.equal(tex.expr, '(x^2-1)/(x-1)');
  assert.deepEqual(tex.items, [mk('hole', '1', 'limit 2')]);
  assert.equal(autoVisual({ front: String.raw`What is \(\frac{d}{dx}\left(\sqrt{x}\right)\)?`, back: String.raw`\(\frac{1}{2\sqrt{x}}\)` }).expr, 'sqrt(x); (1)/(2sqrt(x))');
  assert.deepEqual(autoVisual({ front: 'What is the slope of the tangent to x^2 at x = 1?', back: '2' }).items, [mk('tangent', '1')]);
  assert.deepEqual(autoVisual({ front: 'What is the integral of x^2 from 0 to 3?', back: '9' }).items, [mk('area', '0 to 3')]);
  assert.equal(autoVisual({ front: 'Graph of tan(x)', back: '' }).items.filter((m) => m.group === 'asymptote').length, 4);
  for (const card of [
    { front: 'Speed doubles: it is 2x faster.', back: '' }, // no maths context
    { front: 'What is the derivative of x^n?', back: 'n x^(n-1)' }, // two variables
    { front: 'Find the limit of ((x+h)^2 - x^2)/h as h approaches 0.', back: '2x' },
    { front: 'Compare the graphs of x^2 and x^3.', back: '' }, // two functions
    { front: 'What is the limit of x as x approaches 2?', back: '2' }, // just x
    { front: 'A function maps each input to one output.', back: 'f(x)' },
    { front: 'What is 3 x 4?', back: '12' },
    { front: 'The limit of 5 as x approaches 2 is 5.', back: '' }, // a constant
    { front: 'What is the integral of f(x, y)?', back: '' },
    null, {},
  ]) assert.equal(autoVisual(card), null, JSON.stringify(card));
});

test('checkMathClaim checks stated limits, derivatives, slopes and integrals', () => {
  const sqrt = checkMathClaim(owner.sqrt);
  assert.equal(sqrt.ok, false);
  assert.match(sqrt.detail, /4√x is not x\^\(−1\/2\)/);
  assert.equal(checkMathClaim(owner.poly).ok, true);
  assert.equal(checkMathClaim(owner.hole).ok, true);
  assert.equal(checkMathClaim(owner.sin7).ok, true);
  assert.equal(checkMathClaim(owner.x4).ok, true);
  assert.equal(checkMathClaim(owner.d3x2).ok, true);
  assert.equal(checkMathClaim({ front: 'What is the derivative of 3/x²?', back: '6/x³' }).ok, false);
  assert.equal(checkMathClaim({ front: 'The limit of (x² + 2x - 1) as x approaches 3 is 13.' }).ok, false);
  assert.equal(checkMathClaim({ front: 'What is the limit of 1/x as x approaches infinity?', back: '0' }).ok, true);
  assert.equal(checkMathClaim({ front: 'The slope of x^2 at x = 3 is 5.' }).ok, false);
  assert.equal(checkMathClaim({ front: 'The integral of x^2 from 0 to 1 is 1/3.' }).ok, true);
  assert.equal(checkMathClaim({ front: 'What is the limit of 1/x as x approaches 0?', back: '0' }).ok, false, 'no limit there');
  // Nothing stated, or nothing to check: null.
  assert.equal(checkMathClaim(owner.inv), null);
  assert.equal(checkMathClaim(owner.d3x2bare), null);
  assert.equal(checkMathClaim(owner.prose), null);
});

test('cardVisual: the card\'s own diagram, none when removed, else a drawn graph', () => {
  assert.equal(cardVisual({ ...owner.x2, visual: SAMPLES.cycle }), SAMPLES.cycle);
  assert.equal(cardVisual({ ...owner.x2, visual: { kind: 'none' } }), null);
  assert.equal(cardVisual({ ...owner.x2, noAutoVisual: true }), null);
  assert.equal(cardVisual(owner.x2).expr, 'x^2; 2x');
  assert.equal(cardVisual({ front: 'Q', back: 'A' }), null);
  // The Anki note gets the drawn graph too.
  assert.match(cardToNote({ type: 'basic', ...owner.sin7 }, {}).fields.Diagram, /<svg class="cd-viz"[\s\S]*r="4\.5" fill="none"/);
  assert.equal(cardToNote({ type: 'basic', ...owner.sin7, noAutoVisual: true }, {}).fields.Diagram, '');
});
