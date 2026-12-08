// CueDeck 1.4 library features: rebuild in place (carry-over of card ids, so study progress),
// merging import, and phone decks moved to the library (docs/PLAN-1.4-easier.md, items 1, 2, 4).
import test from 'node:test';
import assert from 'node:assert/strict';
import { carryOver, samePlace, rebuiltSet, cantRebuild } from '../extension/lib/rebuild.js';
import { mergeImport, replaceQuestion } from '../extension/lib/import-merge.js';
import { phoneDecksFrom, deckToSet, isPhoneDeckId } from '../extension/lib/phone-decks.js';

const card = (id, front, back, t = null, extra = {}) => ({ id, type: 'basic', front, back, t, ...extra });

test('rebuild: a new card on the same idea takes the old card\'s id; others keep their own', () => {
  const old = [
    card('o1', 'What does the derivative measure?', 'The instantaneous rate of change', 30),
    card('o2', 'What is a limit?', 'The value a function approaches', 90),
    card('o3', 'Who invented calculus?', 'Newton and Leibniz', 300),
  ];
  const fresh = [
    card('n1', 'What does a derivative measure at a point?', 'The instantaneous rate of change of the function', 42),
    card('n2', 'What is a limit?', 'The value a function approaches', 200), // same words, 110 s away
    card('n3', 'What is the power rule?', 'd/dx xⁿ = n xⁿ⁻¹', 95),
  ];
  const r = carryOver(old, fresh);
  assert.deepEqual(r.cards.map((c) => c.id), ['o1', 'n2', 'n3']);
  assert.equal(r.cards[0].front, fresh[0].front, 'the new wording is kept');
  assert.deepEqual(r.carried.map((x) => x.old.id), ['o1']);
  assert.deepEqual(r.added.map((c) => c.id), ['n2', 'n3']);
  assert.deepEqual(r.dropped.map((c) => c.id), ['o2', 'o3']);
  assert.equal(fresh[0].id, 'n1', 'inputs are not changed');
});

test('rebuild: each old card is inherited once, by its best match; PDF cards match by page', () => {
  const old = [card('o1', 'Define a derivative', 'Rate of change', 10)];
  const fresh = [card('a', 'Define a function', 'A rule', 12), card('b', 'Define a derivative', 'The rate of change', 15)];
  assert.deepEqual(carryOver(old, fresh).cards.map((c) => c.id), ['a', 'o1']);
  const p = (id, page, front) => ({ id, type: 'basic', front, back: 'x', t: null, page });
  const r = carryOver([p('o1', 4, 'What is the chain rule?')], [p('n1', 5, 'What is the chain rule?'), p('n2', 4, 'What is the chain rule for composites?')]);
  assert.deepEqual(r.cards.map((c) => c.id), ['n1', 'o1']);
  assert.equal(samePlace({ t: 10 }, { t: 30 }), true);
  assert.equal(samePlace({ t: 10 }, { t: 31 }), false);
  assert.equal(samePlace({ t: 10 }, { t: null }), false);
  assert.equal(samePlace({}, {}), true);
  // An unmatched new card never ends up with an id another card inherits.
  const clash = carryOver([card('x', 'Same words here', 'yes', 5)], [card('x', 'Totally different', 'no', 400), card('y', 'Same words here', 'yes', 6)]);
  assert.equal(new Set(clash.cards.map((c) => c.id)).size, 2);
  assert.equal(clash.cards[1].id, 'x');
});

test('rebuild keeps the set\'s id, key and transcript; a set without a transcript says why it can\'t', () => {
  const set = { id: 's1', key: 'yt:abc', transcript: { segs: [{ start: 0, text: 'hi' }] }, deckName: 'D', cards: [card('o1', 'q', 'a')] };
  const next = rebuiltSet(set, [{ ...card('o1', 'q2', 'a2'), _busy: true }]);
  assert.equal(next.id, 's1');
  assert.equal(next.key, 'yt:abc');
  assert.equal(next.transcript, set.transcript);
  assert.equal(next.deckName, 'D');
  assert.equal(next.cards[0].front, 'q2');
  assert.equal(next.cards[0]._busy, undefined);
  assert.equal(cantRebuild(set), '');
  assert.match(cantRebuild({ ...set, transcript: null }), /no saved transcript/);
});

test('merging import keeps the transcript and stored card fields the file lacks', () => {
  const stored = {
    id: 's1', key: 'yt:abc', createdAt: 5, deckName: 'Mine::Calc', source: { title: 'Calc', kind: 'youtube' },
    transcript: { segs: [{ start: 0, text: 'hello' }] }, frames: ['f'],
    cards: [card('c1', 'Old q', 'Old a', 10, { image: 'data:image/png;base64,AA', exported: true }), card('c2', 'Gone', 'x', 20)],
  };
  const file = { id: 's1', source: { title: 'Calc', kind: 'youtube' }, transcript: null, cards: [card('c1', 'New q', 'New a', 10), card('c9', 'Extra', 'y', 30)] };
  const m = mergeImport(stored, file);
  assert.equal(m.id, 's1');
  assert.equal(m.key, 'yt:abc');
  assert.equal(m.createdAt, 5);
  assert.equal(m.deckName, 'Mine::Calc');
  assert.deepEqual(m.transcript, stored.transcript);
  assert.deepEqual(m.frames, ['f']);
  assert.deepEqual(m.cards.map((c) => c.id), ['c1', 'c9']);
  assert.equal(m.cards[0].front, 'New q');
  assert.equal(m.cards[0].image, stored.cards[0].image);
  assert.equal(m.cards[0].exported, true);
  assert.equal(replaceQuestion(stored, file), 'Replace 2 cards in "Calc" with 2 from the file? The transcript is kept.');
  assert.equal(replaceQuestion(null, file), '');
  // A file with no stored set is imported as it is, with an id and key.
  const fresh = mergeImport(null, { cards: [] }, { uid: () => 'u1', now: 9 });
  assert.deepEqual([fresh.id, fresh.key, fresh.createdAt], ['u1', 'import:u1', 9]);
  assert.throws(() => mergeImport(stored, { nope: 1 }), /Not a CueDeck backup/);
});

test('phone decks: only live ios- decks are listed; a move keeps card ids and makes an mv- set', () => {
  const doc = { decks: {
    'ios-a': { id: 'ios-a', title: 'A', updated: 1, cards: [] },
    'ios-b': { id: 'ios-b', title: 'B', updated: 3, cards: [{ id: 'ios-b-1', front: 'q', back: 'a', t: null, page: 2, hint: '' }] },
    'ios-c': { id: 'ios-c', updated: 4, deleted: true },
    'set-1': { id: 'set-1', title: 'Browser', updated: 9, cards: [] },
  } };
  assert.deepEqual(phoneDecksFrom(doc).map((d) => d.id), ['ios-b', 'ios-a']);
  assert.equal(isPhoneDeckId('mv-ios-b'), false);
  const s = deckToSet(doc.decks['ios-b'], 7);
  assert.equal(s.id, 'mv-ios-b');
  assert.equal(s.movedFrom, 'ios-b');
  assert.equal(s.createdAt, 7);
  assert.deepEqual(s.cards, [{ id: 'ios-b-1', type: 'basic', front: 'q', back: 'a', t: null, page: 2 }]);
  assert.equal(s.source.title, 'B');
});
