// Card text from outside (AI output, imported files, the sync file another device writes) can't
// become live HTML anywhere it is shown or exported. Regression tests for holes that were fixed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeHtml, isDataUrl } from '../extension/lib/util.js';
import { renderCloze } from '../extension/lib/studyqueue.js';
import { cardHtml, promptHtml, answerHtml, sides, diagramHtml } from '../extension/study/render.js';
import { toStudyNotes } from '../extension/lib/exporters.js';
import { cardToNote, sourceUrl } from '../extension/lib/anki-notes.js';
import { renderCardHtml } from '../extension/lib/anki-render.js';
import { applyEdits } from '../extension/lib/sync.js';
import { deckToSet } from '../extension/lib/phone-decks.js';
import { renderVisual } from '../extension/lib/visuals.js';

const EVIL = [
  '<img src=x onerror=alert(1) ',
  '<img src=x onerror=alert(1)',
  '<scr<script>ipt>alert(1)</script>',
  '<<img src=x onerror=alert(1)>',
  '<svg onload=alert(1)',
  '<a href="javascript:alert(1)">x</a>',
  '<a href="https://ok.example/"onmouseover="alert(1)">x</a>',
  '<a href="https://x<img src=x onerror=alert(1)>">x</a>',
  '<!-- <img src=x onerror=alert(1)> ',
  '<meta http-equiv="refresh" content="0;url=https://evil.example/">',
  '<form action="https://evil.example/"><input name=key></form>',
  '<style>body{background:url(https://evil.example/)}</style>',
  '<iframe src="https://evil.example/"></iframe>',
];

// Every tag in the HTML must be one the sanitizer (or the study page's cloze/MathML markup) makes.
const SAFE_TAG = /^<\/?(?:b|strong|i|em|u|code|br|sub|sup|span|div|p|ul|ol|li|a|mark|s|small|pre|table|thead|tbody|tr|th|td)>$|^<a href="https?:[^"<>]*">$|^<img src="(?:data:image\/[a-z+]+;base64,|cuedeck-)[^"<>]*">$|^<span class="cloze(?: gap)?">$|^<code class="math-src">$/;
// A tag with an event handler, a javascript: link or an outside address in it.
const LIVE = /<[a-z][^>]*(?:\son[a-z]+\s*=|javascript:|evil\.example)/i;

function assertOnlySafeTags(html, what) {
  for (const [tag] of String(html).matchAll(/<\/?[a-z][^>]*>?/gi)) assert.match(tag, SAFE_TAG, `${what}: unexpected tag ${tag} in ${html}`);
  assert.doesNotMatch(html, /<(?![a-z/])/i, `${what}: a raw "<" is left in ${html}`);
}

test('sanitizeHtml: a tag left open never swallows the HTML put after it', () => {
  for (const s of EVIL) {
    const out = sanitizeHtml(s);
    assertOnlySafeTags(out, s);
    // What callers do next: join it with more markup.
    assertOnlySafeTags(out + '</p><div>', s);
    assert.doesNotMatch(out, LIVE, s);
  }
  assert.equal(sanitizeHtml('<img src=x onerror=alert(1) '), '&lt;img src=x onerror=alert(1) ');
  assert.equal(sanitizeHtml('a < b and <b>bold</b>'), 'a &lt; b and <b>bold</b>');
  // Still idempotent, and normal formatting is untouched.
  const ok = '<b>x</b> <a href="https://a.b/c?d=1&amp;e=2">l</a><br><img src="data:image/png;base64,AAAA">';
  assert.equal(sanitizeHtml(ok), ok);
  assert.equal(sanitizeHtml(sanitizeHtml(EVIL[0])), sanitizeHtml(EVIL[0]));
});

test('cloze cards: a tag left open in one deletion can\'t join the gap markup (study page)', () => {
  const front = '{{c2::<img src=x onerror=alert(1) }} and {{c1::y}}';
  const unsafeBefore = renderCloze(front, 1, false); // what the study page made before the fix
  assert.match(unsafeBefore, /<img src=x onerror=alert\(1\) {2}and <span/);
  const sc = { card: { id: 'c', type: 'cloze', front }, ord: 0 };
  for (const html of [sides(sc).question, sides(sc).answer, promptHtml(sc), answerHtml(sc), cardHtml(front, { cloze: 1 })]) assertOnlySafeTags(html, 'study');
});

test('study page: a card\'s ready-made `diagram` markup is never shown, only one drawn from data', () => {
  assert.equal(diagramHtml({ diagram: '<img src=x onerror=alert(1)><meta http-equiv="refresh" content="0;url=https://evil.example/">' }), '');
  const drawn = diagramHtml({ diagram: '<b>ignored</b>', visual: { kind: 'flow', title: 'T', items: [{ label: 'a' }, { label: 'b' }] } });
  assert.match(drawn, /^<figure class="cd-fig cd-fig-flow"/);
  assert.doesNotMatch(drawn, /ignored/);
});

test('diagrams: hostile labels and kinds come out as text', () => {
  const bad = '"><script>alert(1)</script><img src=x onerror=alert(1)>';
  for (const kind of ['bar', 'flow', 'cycle', 'timeline', 'tree', 'venn', 'parts', 'line']) {
    const html = renderVisual({ kind, title: bad, x: bad, y: bad, items: [1, 2, 3].map((n) => ({ label: bad + n, value: String(n), group: kind === 'venn' ? 'x' : kind === 'tree' ? '' : bad })) });
    assert.doesNotMatch(html, /<script|<img|onerror=/i, kind);
  }
  assert.equal(renderVisual({ kind: 'bar" onload="alert(1)', items: [] }), '');
});

test('study notes export: no handlers, javascript: links or outside pictures from card data', () => {
  const html = toStudyNotes([
    { id: 'a', type: 'basic', front: '<img src=x onerror=alert(1) ', back: 'b', t: 5, image: 'https://evil.example/pixel.gif' },
    { id: 'b', type: 'cloze', front: '{{c1::<img src=x onerror=alert(2) }}', back: '', extra: '<svg onload=alert(3)', t: 9 },
    { id: 'c', type: 'basic', front: 'ok', back: 'ok', image: 'data:image/png;base64,AAAA" onerror="alert(4)' },
  ], { title: 'T', source: { url: 'javascript:alert(5)//', title: 'Video' } });
  assert.doesNotMatch(html, LIVE);
  assert.doesNotMatch(html, /evil\.example|javascript:/);
  assert.equal(sourceUrl({ url: 'javascript:alert(1)' }, 3), '');
  assert.equal(sourceUrl({ url: 'https://a.example/v' }, 3), 'https://a.example/v#t=3');
  assert.equal(sourceUrl({ url: 'https://www.youtube.com/watch?v=x', videoId: 'a"b' }, null), 'https://www.youtube.com/watch?v=a%22b');
});

test('Anki notes and the card preview get sanitized fields and real data URLs only', () => {
  const card = { id: 'x', type: 'basic', front: '<img src=x onerror=alert(1) ', back: '<script>alert(2)</script>ok', hint: '<svg onload=alert(3)', extra: '<a href="javascript:alert(4)">e</a>', image: 'data:image/png;base64,AA"><img src=x onerror=alert(5)>' };
  const note = cardToNote(card, { source: { url: 'javascript:alert(6)', title: 'V' } });
  for (const [k, v] of Object.entries(note.fields)) { assert.doesNotMatch(v, LIVE, k); assert.doesNotMatch(v, /<script|javascript:/i, k); }
  assert.equal(note.media.length, 0, 'a broken image is dropped');
  const page = renderCardHtml({ card, side: 'back' });
  assert.doesNotMatch(page, /<[a-z][^>]*\son(?:error|load)=alert|alert\(2\)|javascript:alert/i);
  assert.ok(isDataUrl('data:image/svg+xml;charset=utf-8,%3Csvg%3E'));
  assert.ok(!isDataUrl('data:image/png;base64,AA"><b>'));
  assert.ok(!isDataUrl('https://evil.example/a.png'));
});

test('sync: iPhone edits from the file are sanitized before they reach the library', () => {
  const sets = [{ id: 's', updatedAt: 1, cards: [{ id: 'c', type: 'basic', front: 'Q', back: 'A' }] }];
  const edits = { 's/c': { updated: 50, front: '<img src=x onerror=alert(1)>Q2', back: '<meta http-equiv="refresh" content="0;url=https://evil.example/">A2' } };
  const out = applyEdits(sets, edits, 100);
  const c = out.changed[0].cards[0];
  assert.equal(c.front, 'Q2');
  assert.equal(c.back, 'A2');
});

test('Move to library: a phone deck\'s cards are sanitized and typed', () => {
  const set = deckToSet({ id: 'ios-1', title: 'T', source: {}, cards: [
    { id: 'ios-1-1', type: 'cloze" onload="x', front: '{{c1::a}}<img src=x onerror=alert(1)>', back: '<iframe src="https://evil.example/"></iframe>b', hint: 7, image: 'https://evil.example/p.png', tags: ['ok', { x: 1 }], wrong: ['w', 3] },
  ] });
  const c = set.cards[0];
  assert.equal(c.front, '{{c1::a}}');
  assert.equal(c.back, 'b');
  assert.equal(c.hint, '');
  assert.equal(c.image, undefined);
  assert.equal(c.type, 'basic');
  assert.deepEqual(c.tags, ['ok']);
  assert.deepEqual(c.wrong, ['w']);
});
