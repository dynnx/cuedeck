// Single-dollar math: tidyMath turns "$x^2$" into "\(x^2\)" when the inside clearly is TeX, and
// leaves prices ("$5 and $10"), "\$", "$$ … $$", code and tags alone. The cases are shared with
// the iPhone (ios/Core/Tests/CueDeckCoreTests/Fixtures/single-dollar.json, MathText.tidy), so the
// two can't drift: change the rule in one, regenerate the fixture, and the other side fails.
// The cases have no plain-text math outside the dollars: that part is tidied differently on each.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { tidyMath, renderMath, hasMath } from '../extension/lib/math.js';
import { sanitizeHtml } from '../extension/lib/util.js';
import { plainText } from '../extension/lib/quiz.js';
import { cardToNote } from '../extension/lib/anki-notes.js';
import { toAnkiTsv, toTwoColumn } from '../extension/lib/exporters.js';

const CASES = JSON.parse(readFileSync(new URL('../ios/Core/Tests/CueDeckCoreTests/Fixtures/single-dollar.json', import.meta.url), 'utf8'));

test('tidyMath: the shared single-dollar cases', () => {
  assert.ok(CASES.length >= 30);
  for (const { input, output } of CASES) {
    assert.equal(tidyMath(input), output, input);
    assert.equal(tidyMath(output), output, `idempotent: ${input}`);
  }
  // Both ways: some change, some stay.
  assert.ok(CASES.some((c) => c.input === c.output) && CASES.some((c) => c.input !== c.output));
});

test('single-dollar math renders, prices do not', () => {
  // The cases with a note are tidyMath's own quirks ("$a\$ b" ends its TeX in a backslash): kept equal, not drawn.
  for (const { input, output, note } of CASES) {
    if (input === output || note) continue;
    assert.match(renderMath(input), /<math/, input);
    assert.ok(hasMath(input), input);
  }
  assert.match(renderMath(sanitizeHtml('Solve $x^2<4$ now')), /^Solve <math[\s\S]*<mo>&lt;<\/mo><mn>4<\/mn>[\s\S]*<\/math> now$/);
  assert.equal(renderMath('Costs $5 and $10'), 'Costs $5 and $10');
  assert.equal(renderMath('\\$x^2$ stays'), '\\$x^2$ stays');
});

test('exports: Anki and text keep the dollars as written, quiz text reads the math', () => {
  const card = { id: 'd', type: 'basic', front: 'Solve $x^2&lt;4$ for $5', back: '$\\frac{a}{b}$' };
  assert.equal(cardToNote(card, {}).fields.Front, 'Solve $x^2&lt;4$ for $5');
  assert.ok(toAnkiTsv([card], { deckName: 'D' }).includes('Solve $x^2&lt;4$ for $5\t$\\frac{a}{b}$'));
  assert.equal(toTwoColumn([card]), 'Solve $x^2<4$ for $5\t$\\frac{a}{b}$\n');
  assert.equal(plainText('Solve $x^2&lt;4$ for $5'), 'Solve x²<4 for $5');
  assert.equal(plainText('$\\frac{a}{b}$'), 'a/b');
});
