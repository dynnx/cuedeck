// Decks made from a recording in the Margin app (docs/MARGIN.md), as Chrome handles them: the
// `margin` key comes through a sync untouched, and "Move to library" keeps what the phone needs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeDocs, buildDeck, buildLocalDoc } from '../extension/lib/sync.js';
import { deckToSet, isMarginDeckId, phoneDecksFrom } from '../extension/lib/phone-decks.js';

const REC = '6f1c2a52-8e0b-4b7e-9d1a-3c5f0e7a9b21';
const ID = 'ios-margin-' + REC;
const F = `${ID}-f-0b9d7c1e-52f4-4a0e-8a53-1f2e3d4c5b6a`;
const Q = `${ID}-q-7e1f0a2b-3c4d-4e5f-8a9b-0c1d2e3f4a5b`;
const NOW = 1797206400000;

const deck = () => ({
  id: ID, title: 'Cell Biology, Lecture 4', deck: 'CueDeck::Cell Biology, Lecture 4', origin: 'iphone',
  source: { title: 'Cell Biology, Lecture 4', url: '', videoId: '', channel: 'Margin', kind: 'recording' },
  updated: NOW,
  cards: [
    { id: F, type: 'basic', front: 'What does ATP do?', back: 'Stores energy when a&lt;b &amp; c', hint: '', extra: '',
      context: 'ATP is the molecule that stores energy.', t: 222.5, tags: [], wrong: [] },
    { id: Q, type: 'basic', front: 'Where is the Krebs cycle?', back: 'In the matrix', hint: '', extra: 'The lecturer places it in the matrix.',
      context: '', t: null, tags: [], wrong: ['In the nucleus', 'In the cytoplasm', 'Outside the cell'] },
  ],
  margin: { v: 1, sent: NOW, base: { 'f-0b9d7c1e-52f4-4a0e-8a53-1f2e3d4c5b6a': 2959181572 }, exam: { day: '2026-12-18', said: 'The exam is on Friday.', t: 2530 } },
});

test('a Margin deck comes through a sync whole, margin key included', () => {
  const remote = { format: 'cuedeck-sync', version: 1, updated: NOW, decks: { [ID]: deck() }, reviews: {} };
  const same = mergeDocs(buildLocalDoc([]), structuredClone(remote), NOW + 1000);
  assert.equal(same.changed, false);
  const set = { id: 'set1', source: { title: 'A video', videoId: 'abc' }, cards: [{ id: 'c1', type: 'basic', front: 'a', back: 'b' }], updatedAt: NOW };
  const { doc, changed } = mergeDocs(buildLocalDoc([set], { now: NOW + 1000 }), structuredClone(remote), NOW + 1000);
  assert.equal(changed, true);
  assert.deepEqual(doc.decks[ID], deck());
  assert.deepEqual(phoneDecksFrom(doc), [deck()]);
});

test('Move to library, and out again, keeps ids, times, quotes, wrong answers and the channel', () => {
  const set = deckToSet(deck(), NOW + 1000);
  assert.equal(set.id, 'mv-' + ID);
  assert.equal(set.source.kind, 'recording');
  const out = buildDeck(set, { template: 'CueDeck::{title}' });
  assert.equal(out.id, 'mv-' + ID);
  assert.deepEqual(out.cards.map((c) => c.id), [F, Q]);
  assert.deepEqual(out.cards.map((c) => c.t), [222.5, null]);
  assert.equal(out.cards[0].context, 'ATP is the molecule that stores energy.');
  assert.equal(out.cards[0].back, 'Stores energy when a&lt;b &amp; c');
  assert.deepEqual(out.cards[1].wrong, ['In the nucleus', 'In the cytoplasm', 'Outside the cell']);
  assert.equal(out.source.channel, 'Margin');
});

test('isMarginDeckId: decks, moved decks and their cards, and nothing else', () => {
  for (const id of [ID, 'mv-' + ID, F, Q]) assert.equal(isMarginDeckId(id), true, id);
  for (const id of ['ios-' + REC, 'mv-ios-' + REC, 'margin', 'x' + ID, '', null, undefined, 5]) assert.equal(isMarginDeckId(id), false, String(id));
});
