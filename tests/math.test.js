import test from 'node:test';
import assert from 'node:assert/strict';
import { tidyMath, renderMath, hasMath, plainToTex, texToMathml } from '../extension/lib/math.js';
import { toStudyNotes } from '../extension/lib/exporters.js';

// Plain-text math from the owner's calculus deck → LaTeX.
const CASES = [
  ['x^4', '\\(x^4\\)'],
  ['4x^3', '\\(4x^3\\)'],
  ['x^(-1/2)', '\\(x^{-1/2}\\)'],
  ['-6x⁻³ or -6/x³', '\\(-6x^{-3}\\) or \\(-6/x^{3}\\)'],
  ['4√x', '\\(4\\sqrt{x}\\)'],
  ['1/(√x)', '\\(1/(\\sqrt{x})\\)'],
  ['x² - 1 / (x - 1)', '\\(x^{2} - 1 / (x - 1)\\)'],
  ['(x² + 2x - 1)', '\\((x^{2} + 2x - 1)\\)'],
  ['sin(7x) / x', '\\(\\sin(7x) / x\\)'],
  ["f'(x)g(x) + f(x)g'(x)", "\\(f'(x)g(x) + f(x)g'(x)\\)"],
  ['dy/dx', '\\(\\frac{dy}{dx}\\)'],
  ['The derivative of 4√x is 2x^(-1/2).', 'The derivative of \\(4\\sqrt{x}\\) is \\(2x^{-1/2}\\).'],
  ['lim x→2 (x² - 4)/(x - 2)', '\\(\\lim_{x \\to 2}(x^{2} - 4)/(x - 2)\\)'],
  ['d/dx of sin x is cos x', '\\(\\frac{d}{dx}\\) of \\(\\sin x\\) is \\(\\cos x\\)'],
  ['dy/dx = 3x² + 2', '\\(\\frac{dy}{dx} = 3x^{2} + 2\\)'],
  ['Use $x^2$ here', 'Use \\(x^2\\) here'],
  ['<b>x^2</b> is even', '<b>\\(x^2\\)</b> is even'],
];

// Text tidyMath must leave exactly as it is.
const UNTOUCHED = [
  'n times x to the n minus 1',
  'Calculus 1 is about approach, change, and accumulation.',
  '1/2 of the class',
  'Meet at 12:05, or at 3:30 pm.',
  'See https://example.com/a/x^2 now',
  'Go to www.example.com/x^2.',
  '<code>x^2 + 1</code> and <pre>y = x^3</pre>',
  'Already \\(x^2\\) and \\[\\int_0^1 x\\,dx\\] and $$y^2$$',
  'w/o help, n/a, and/or',
  'the x-axis and the y-intercept',
  'a 3D model, the 2nd step, 5km away',
  'I/O and A/B testing',
  'It costs $5 or $10.',
  'x &lt; 2 and y &gt; 3',
  '\\frac{1}{2} written bare',
  '',
];

test('tidyMath: plain-text math from weak models becomes LaTeX', () => {
  for (const [input, want] of CASES) assert.equal(tidyMath(input), want, input);
});

test('tidyMath: prose, code, URLs, times and existing math are untouched', () => {
  for (const s of UNTOUCHED) assert.equal(tidyMath(s), s, s);
});

test('tidyMath is idempotent', () => {
  for (const [input] of CASES) { const once = tidyMath(input); assert.equal(tidyMath(once), once, input); }
  for (const s of UNTOUCHED) assert.equal(tidyMath(tidyMath(s)), s);
});

test('tidyMath keeps prose around the math and does not join words into it', () => {
  assert.equal(tidyMath("It's x^2, isn't it?"), "It's \\(x^2\\), isn't it?");
  assert.equal(tidyMath('f(x) is continuous at x = 2'), '\\(f(x)\\) is continuous at \\(x = 2\\)');
  assert.equal(tidyMath('if a and b are numbers'), 'if a and b are numbers');
  assert.equal(tidyMath(null), '');
});

test('plainToTex handles roots, superscripts and functions', () => {
  assert.equal(plainToTex('√(x+1)'), '\\sqrt{x+1}');
  assert.equal(plainToTex('sqrt(x)'), '\\sqrt{x}');
  assert.equal(plainToTex('x^-12'), 'x^{-12}');
  assert.equal(plainToTex('ln x'), '\\ln x');
  assert.equal(plainToTex('2*x'), '2 \\cdot x');
});

test('renderMath: inline and display LaTeX become MathML', () => {
  const inl = renderMath('Area \\(x^2\\) here');
  assert.match(inl, /^Area <math>.*<\/math> here$/);
  assert.doesNotMatch(inl, /display="block"/);
  const disp = renderMath('\\[\\frac{1}{2}\\]');
  assert.match(disp, /^<math[^>]*display="block"/);
  assert.match(disp, /<mfrac>/);
  assert.match(renderMath('$$y = 2$$'), /^<math[^>]*display="block"/);
  // Plain text math is tidied first.
  assert.match(renderMath('the slope is 4x^3'), /^the slope is <math>.*<msup>/);
});

test('renderMath: bad TeX falls back to the escaped source in <code>', () => {
  const out = renderMath('bad \\(\\frac{1}{\\) and \\(\\nosuchcommand x\\)');
  assert.doesNotMatch(out, /<math/);
  assert.match(out, /<code class="math-src">\\\(\\frac\{1\}\{\\\)<\/code>/);
  assert.match(out, /<code class="math-src">\\\(\\nosuchcommand x\\\)<\/code>/);
  assert.equal(texToMathml('\\frac{1}{'), null);
});

test('renderMath leaves code, tag attributes and text without math alone', () => {
  assert.equal(renderMath('<code>\\(x\\)</code>'), '<code>\\(x\\)</code>');
  assert.equal(renderMath('<span title="\\(x\\)">hi</span>', { tidy: false }), '<span title="\\(x\\)">hi</span>');
  assert.equal(renderMath('No math here.'), 'No math here.');
  assert.equal(renderMath('x^2', { tidy: false }), 'x^2');
  // Entities inside LaTeX are decoded before Temml sees them.
  assert.match(renderMath('\\(x &lt; 2\\)'), /<mo>&lt;<\/mo>|<mo>\u003c<\/mo>/);
});

test('hasMath', () => {
  assert.equal(hasMath('\\(x\\)'), true);
  assert.equal(hasMath('derivative of x^4'), true);
  assert.equal(hasMath('a plain sentence'), false);
  assert.equal(hasMath(''), false);
  assert.equal(hasMath(undefined), false);
});

test('study notes export draws math as MathML', () => {
  const html = toStudyNotes([
    { type: 'basic', front: 'Derivative of x^4?', back: '\\(4x^3\\)', t: 10 },
    { type: 'cloze', front: 'The power rule gives {{c1::\\(nx^{n-1}\\)}}', t: 20 },
  ], { title: 'Calculus' });
  assert.ok((html.match(/<math/g) || []).length >= 3);
  assert.doesNotMatch(html, /\\\(4x\^3\\\)/);
});
