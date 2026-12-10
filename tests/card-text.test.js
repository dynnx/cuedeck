// Math cards are full of "<" and ">": "\(a<b\)", "$$0<x<1$$", "a<b and c>d". The sanitizer must
// keep that text exactly (as &lt; / &gt;) instead of reading "<b … >" as a tag, and the math must
// still reach Temml, Anki and the exports as written. The cases are shared with the iPhone
// (ios/Core/Tests/CueDeckCoreTests/Fixtures/card-text.json), so both sanitizers agree.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { sanitizeHtml, decodeEntities, stripHtml } from '../extension/lib/util.js';
import { renderMath, tidyMath, hasMath } from '../extension/lib/math.js';
import { cardHtml } from '../extension/study/render.js';
import { cardToNote } from '../extension/lib/anki-notes.js';
import { toAnkiTsv, toMarkdown, toStudyNotes, toTwoColumn } from '../extension/lib/exporters.js';

const CASES = JSON.parse(readFileSync(new URL('../ios/Core/Tests/CueDeckCoreTests/Fixtures/card-text.json', import.meta.url), 'utf8'));

const SAFE_TAG = /^<\/?(?:b|strong|i|em|u|code|br|sub|sup|span|div|p|ul|ol|li|a|mark|s|small|pre|table|thead|tbody|tr|th|td)>$|^<a href="https?:[^"<>]*">$|^<img src="(?:data:image\/[a-z+]+;base64,|cuedeck-)[^"<>]*">$/;

test('sanitizeHtml: the shared card-text cases', () => {
  assert.ok(CASES.length >= 50);
  for (const { input, output } of CASES) {
    const out = sanitizeHtml(input);
    assert.equal(out, output, input);
    assert.equal(sanitizeHtml(out), out, `idempotent: ${input}`);
    for (const [tag] of out.matchAll(/<[^>]*>?/g)) assert.match(tag, SAFE_TAG, `${input}: ${tag}`);
  }
});

// Real card text with no formatting in it: every character survives.
const MATH_TEXT = [
  'If \\(a<b\\) and \\(b<c\\), then \\(a<c\\). So for every x>y the claim holds.',
  'The interval $$0<x<1$$ is open; $$|x-a|<\\delta \\implies |f(x)-L|<\\varepsilon$$',
  '\\[ \\sum_{i<n} a_i < \\sum_{i<n} b_i \\] whenever a<b termwise',
  'Solve $x^2<4$: the answer is $-2<x<2$.',
  'a<b and c>d',
  'x<y>z',
  'if n<i then n-i<0, and i>n',
  'p<q and q>r, so p<r',
  'For 0<b<1 the series converges; for b>1 it does not.',
  'Use <= and >= or ≤ and ≥; a<-b is not a<-b.',
  'Is 2<3? Yes, and 3>2.',
  'Strict: \\(i<b\\) but \\(b>i\\) and <b is not bold> here',
];

test('math card text survives sanitizing exactly', () => {
  for (const s of MATH_TEXT) {
    const out = sanitizeHtml(s);
    assert.doesNotMatch(out, /<|>/, `no tag made from: ${s}`);
    assert.equal(decodeEntities(out), s);
    assert.equal(stripHtml(out), s);
  }
  // Mixed with real formatting.
  assert.equal(sanitizeHtml('<b>bold</b> and 2<3'), '<b>bold</b> and 2&lt;3');
  assert.equal(stripHtml(sanitizeHtml('<b>Rule:</b> \\(a<b\\) means <i>less</i> than; x>y')), 'Rule: \\(a<b\\) means less than; x>y');
});

test('math still renders after sanitizing (side panel, study page, notes)', () => {
  const html = renderMath(sanitizeHtml('If \\(a<b\\) then for every x>y'));
  assert.match(html, /^If <math[\s\S]*<mi>a<\/mi><mo>&lt;<\/mo><mi>b<\/mi>[\s\S]*<\/math> then for every x&gt;y$/);
  const disp = renderMath(sanitizeHtml('$$0<x<1$$ and <b>more</b>'));
  assert.match(disp, /^<math display="block"[\s\S]*<mn>0<\/mn><mo>&lt;<\/mo><mi>x<\/mi><mo>&lt;<\/mo><mn>1<\/mn>[\s\S]*<\/math> and <b>more<\/b>$/);
  const brackets = renderMath(sanitizeHtml('\\[ 0 < i < n \\] for <i>each</i> i'));
  assert.match(brackets, /<mo>&lt;<\/mo><mi>i<\/mi><mo>&lt;<\/mo>/);
  assert.match(brackets, /<\/math> for <i>each<\/i> i$/);
  // Single dollars become \( \) (tidyMath) even with an escaped "<" inside.
  assert.equal(tidyMath(sanitizeHtml('Solve $x^2<4$ now')), 'Solve \\(x^2&lt;4\\) now');
  assert.ok(hasMath(sanitizeHtml('$x^2<4$')));
  assert.match(renderMath(sanitizeHtml('Solve $x^2<4$ now')), /^Solve <math[\s\S]*<mo>&lt;<\/mo><mn>4<\/mn>[\s\S]*<\/math> now$/);
  assert.equal(tidyMath('Costs $5 and $10'), 'Costs $5 and $10');
  // The study page (sanitize, cloze, math).
  const card = cardHtml('{{c1::\\(a<b\\)}} when x>0', { cloze: 1, reveal: true });
  assert.match(card, /<span class="cloze">[\s\S]*<mo>&lt;<\/mo>[\s\S]*<\/span> when x&gt;0$/);
  const notes = toStudyNotes([{ id: 'a', type: 'basic', front: 'Why is \\(a<b\\)?', back: 'Because a<b and c>d', t: 1 }], { title: 'T' });
  assert.match(notes, /<mo>&lt;<\/mo>/);
  assert.match(notes, /Because a&lt;b and c&gt;d/);
});

test('Anki notes and the text exports keep the LaTeX and the text as written', () => {
  const card = { id: 'm', type: 'basic', front: 'When is \\(a<b\\) and x>y?', back: '$$0<x<1$$ <b>always</b>', hint: 'a<b', extra: 'if n<i then m>j' };
  const note = cardToNote(card, {});
  assert.equal(note.fields.Front, 'When is \\(a&lt;b\\) and x&gt;y?');
  assert.equal(note.fields.Back, '$$0&lt;x&lt;1$$ <b>always</b>');
  assert.equal(note.fields.Hint, 'a&lt;b');
  assert.equal(note.fields.Extra, 'if n&lt;i then m&gt;j');
  const cloze = cardToNote({ id: 'c', type: 'cloze', front: 'For {{c1::\\(0<x<1\\)}} the series converges' }, {});
  assert.equal(cloze.fields.Text, 'For {{c1::\\(0&lt;x&lt;1\\)}} the series converges');
  const tsv = toAnkiTsv([card], { deckName: 'D' });
  assert.ok(tsv.includes('When is \\(a&lt;b\\) and x&gt;y?\t$$0&lt;x&lt;1$$ <b>always</b>'), tsv);
  assert.equal(toTwoColumn([{ type: 'basic', front: 'a<b and c>d', back: '\\(x<y\\)' }]), 'a<b and c>d\t\\(x<y\\)\n');
});

test('Markdown export: escaped "<" in a card never comes back as raw HTML', () => {
  const md = toMarkdown([
    { type: 'basic', front: 'Is &lt;b&gt;bold&lt;/b&gt; a tag?', back: '&lt;script&gt;alert(1)&lt;/script&gt; and a<b>c</b>', t: 3 },
    { type: 'basic', front: 'When is \\(a<b\\)?', back: 'If $$0<x<1$$ and $x<y$; plain p<q and 2<3', hint: '&lt;img src=x onerror=alert(1)&gt;', extra: 'x<y>z' },
    { type: 'cloze', front: '{{c1::&lt;iframe&gt;}} is not allowed', back: '' },
    { type: 'basic', front: 'Write &amp;lt; for a less-than sign', back: 'ok', context: 'they said <script>alert(2)</script>' },
  ], { title: 'T <img src=x onerror=alert(3)>' });
  // No tag a Markdown viewer would run or show as HTML.
  assert.doesNotMatch(md, /<[a-z!?/]/i, md);
  assert.match(md, /^# T &lt;img src=x onerror=alert\(3\)>$/m);
  assert.match(md, /\*\*Q:\*\* Is &lt;b>bold&lt;\/b> a tag\?/);
  assert.match(md, /\*\*A:\*\* &lt;script>alert\(1\)&lt;\/script> and ac/);
  assert.match(md, /Hint: &lt;img src=x onerror=alert\(1\)>/);
  assert.match(md, /_x&lt;y>z_/);
  assert.match(md, /^1\. \*\*Q:\*\* Is/m);
  assert.match(md, /^3\. \*\*&lt;iframe>\*\* is not allowed$/m);
  // A literal "&lt;" stays literal.
  assert.match(md, /Write &amp;lt; for a less-than sign/);
  assert.match(md, /> they said &lt;script>alert\(2\)&lt;\/script>/);
  // LaTeX keeps its "<" (a space after it, which TeX ignores, keeps it from reading as a tag).
  assert.match(md, /\*\*Q:\*\* When is \\\(a< b\\\)\?/);
  assert.match(md, /\*\*A:\*\* If \$\$0< x<1\$\$ and \$x< y\$; plain p&lt;q and 2<3/);
});
