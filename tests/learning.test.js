import test from 'node:test';
import assert from 'node:assert/strict';
import { cardIssues } from '../extension/lib/quality.js';
import { toStudyNotes } from '../extension/lib/exporters.js';
import { sampleCards } from '../extension/lib/anki-render.js';

const codes = (c) => cardIssues(c).map((i) => i.code);

test('card checks flag cards that break the flashcard rules', () => {
  assert.deepEqual(codes({ type: 'basic', front: 'What does ATP stand for?', back: 'Adenosine triphosphate' }), []);
  assert.deepEqual(codes({ type: 'basic', front: 'Is the sun a star?', back: 'Yes, a G-type star.' }), ['yesno']);
  assert.deepEqual(codes({ type: 'basic', front: 'What does the speaker say about sleep?', back: 'It matters.' }), ['video']);
  assert.ok(codes({ type: 'basic', front: 'Why?', back: Array(40).fill('word').join(' ') }).includes('long'));
  assert.deepEqual(codes({ type: 'basic', front: 'Steps?', back: '<ol>' + '<li>x</li>'.repeat(8) + '</ol>' }), ['list']);
  assert.deepEqual(codes({ type: 'cloze', front: '{{c1::The whole of this sentence is gone}} now', back: '' }), ['cloze']);
  assert.deepEqual(codes({ type: 'cloze', front: 'Water boils at {{c1::100 °C}} at sea level.', back: '' }), []);
  assert.deepEqual(codes({ type: 'basic', front: 'Mitochondria', back: 'Make ATP' }), ['vague']);
  assert.deepEqual(codes({ type: 'reversed', front: 'Stomata', back: 'Leaf pores' }), []);
  assert.deepEqual(codes({ type: 'basic', front: 'Is the sun a star?', back: 'Yes', qualityOk: true }), []);
  for (const i of cardIssues({ type: 'basic', front: 'Is it?', back: 'Yes. ' + 'more words '.repeat(20) })) assert.ok(i.text && i.fixLabel);
});

test('study notes: sections, key terms, diagrams, escaped and self-contained', () => {
  const { source, cards } = sampleCards();
  const html = toStudyNotes(cards, { title: 'Photosynthesis <explained>', source });
  assert.match(html, /^<!DOCTYPE html>/);
  assert.match(html, /<h1>Photosynthesis &lt;explained&gt;<\/h1>/);
  assert.match(html, /<h2>Key terms<\/h2>[\s\S]*Stomata/);
  assert.match(html, /<svg class="cd-viz"/);
  assert.match(html, /<b class="a">chloroplasts<\/b>/);
  assert.match(html, /watch\?v=CueDeckDemo&amp;t=222s/);
  assert.doesNotMatch(html, /\{\{c\d|NaN|undefined/);
  assert.doesNotMatch(html, /<(script|link)[^>]+src=|https?:\/\/[^"]*\.(js|css)/);
});
