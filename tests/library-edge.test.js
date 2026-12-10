// Library edge cases that would lose study progress or card data: moving a phone deck to the
// library and syncing it back, importing a backup over a stored set, rebuilding cards in place,
// and the update notice's version order.
import test from 'node:test';
import assert from 'node:assert/strict';
import { deckToSet, phoneDecksFrom } from '../extension/lib/phone-decks.js';
import { mergeImport, replaceQuestion } from '../extension/lib/import-merge.js';
import { carryOver } from '../extension/lib/rebuild.js';
import { buildDeck, buildLocalDoc, mergeDocs, FORMAT } from '../extension/lib/sync.js';
import { compareVersions } from '../extension/sidepanel/update-notice.js';

const NOW = Date.UTC(2026, 11, 7, 12);
const DAY = 86400000;
const PNG = 'data:image/png;base64,iVBORw0KGgo=';

// A deck as QuizExport/PhoneDecks.swift writes it: an assignment photographed on the iPhone.
const phoneDeck = () => ({
  id: 'ios-9f', title: 'Unit 3 quiz', deck: 'CueDeck::Unit 3 quiz', origin: 'iphone', updated: NOW - DAY,
  source: { title: 'Unit 3 quiz', url: '', videoId: '', channel: '', kind: 'pdf' },
  cards: [
    { id: 'ios-9f-1', type: 'basic', front: 'Which gas do plants take in?', back: 'CO₂', hint: '', extra: '', context: '', t: null, tags: [], page: 1, wrong: ['O₂', 'N₂', 'H₂'] },
    { id: 'ios-9f-2', type: 'basic', front: 'What does the diagram show?', back: 'A cell', hint: '', extra: '', context: '', t: null, tags: ['bio'], page: 2, image: PNG, imageSide: 'front' },
    { id: 'ios-9f-3', type: 'cloze', front: '{{c1::Mitochondria}} make ATP', back: '', hint: '', extra: '', context: '', t: null, tags: [], page: 2 },
    null,
  ],
});

// ------------------------------------------------------------------ phone deck → library

test('move to library: card ids, pages, pictures and multiple-choice options all come along', () => {
  const s = deckToSet(phoneDeck(), NOW);
  assert.deepEqual(s.cards.map((c) => c.id), ['ios-9f-1', 'ios-9f-2', 'ios-9f-3']);
  assert.deepEqual(s.cards[0].wrong, ['O₂', 'N₂', 'H₂']);
  assert.equal(s.cards[1].image, PNG);
  assert.equal(s.cards[1].imageSide, 'front');
  assert.deepEqual(s.cards.map((c) => c.page), [1, 2, 2]);
  assert.equal(s.cards[2].type, 'cloze');
  assert.equal(s.source.kind, 'pdf');
});

test('move to library, then sync: the new deck keeps the same card ids, options and pictures, so progress and quizzes still match', () => {
  const review = { state: 2, step: 0, due: NOW + DAY, s: 9, d: 4, reps: 5, lapses: 1, last: NOW - DAY, updated: NOW - DAY };
  const remote = { format: FORMAT, version: 1, updated: NOW - DAY, decks: { 'ios-9f': phoneDeck() }, reviews: { 'ios-9f-1|0': review, 'ios-9f-3|0': review } };
  const moved = { ...deckToSet(phoneDeck(), NOW), updatedAt: NOW };
  const { doc } = mergeDocs(buildLocalDoc([moved], { tombstones: { 'ios-9f': NOW - 1 }, now: NOW }), remote, NOW);
  assert.deepEqual(doc.decks['ios-9f'], { id: 'ios-9f', updated: NOW - 1, deleted: true });
  const deck = doc.decks['mv-ios-9f'];
  assert.deepEqual(deck.cards.map((c) => c.id), ['ios-9f-1', 'ios-9f-2', 'ios-9f-3']);
  assert.deepEqual(deck.cards[0].wrong, ['O₂', 'N₂', 'H₂'], 'the phone\'s quiz export still has the real options');
  assert.equal(deck.cards[1].image, PNG);
  assert.equal(deck.cards[1].imageSide, 'front');
  assert.equal(deck.deck, 'CueDeck::Unit 3 quiz');
  assert.deepEqual(doc.reviews['ios-9f-1|0'], review);
  assert.deepEqual(doc.reviews['ios-9f-3|0'], review);
  assert.deepEqual(phoneDecksFrom(doc), []);
});

test('buildDeck sends only text wrong answers', () => {
  const d = buildDeck({ id: 's', source: {}, cards: [{ id: 'a', front: 'q', back: 'a', wrong: ['x', 3, '', null, 'y'] }, { id: 'b', front: 'q', back: 'a', wrong: 'nope' }] });
  assert.deepEqual(d.cards[0].wrong, ['x', 'y']);
  assert.equal(d.cards[1].wrong, undefined);
});

test('deckToSet: no title, no cards, null cards and the source kind', () => {
  assert.equal(deckToSet({ id: 'ios-1' }).source.title, 'Untitled');
  assert.deepEqual(deckToSet({ id: 'ios-1' }).cards, []);
  assert.equal(deckToSet({ id: 'ios-1', source: { videoId: 'abc' } }).source.kind, 'youtube');
  assert.equal(deckToSet({ id: 'ios-1', source: { url: 'https://x.org' } }).source.kind, 'page');
  assert.deepEqual(deckToSet({ id: 'ios-1', cards: [null, { front: 'no id' }, { id: 'k' }] }).cards, [{ id: 'k', type: 'basic', t: null }]);
});

// ------------------------------------------------------------------ importing a backup

test('import over a stored set: null fields in the file never erase stored ones, broken cards are skipped', () => {
  const stored = { id: 's', key: 'yt:1', createdAt: 1, deckName: 'Mine', transcript: { segs: [{ t: 0, text: 'x' }] },
    cards: [{ id: 'a', front: 'old', back: 'B', hint: 'H', image: PNG }] };
  const file = { id: 's', deckName: null, cards: [{ id: 'a', front: 'new', back: null, hint: '' }, null, 'junk', { id: 'b', front: 'q', back: 'a' }] };
  const m = mergeImport(stored, file);
  assert.equal(m.deckName, 'Mine');
  assert.deepEqual(m.cards.map((c) => c.id), ['a', 'b']);
  assert.deepEqual([m.cards[0].front, m.cards[0].back, m.cards[0].hint, m.cards[0].image], ['new', 'B', '', PNG]);
  assert.deepEqual(m.transcript, stored.transcript);
  assert.equal(replaceQuestion({ source: { title: 'T' }, cards: [1] }, { cards: [1] }), 'Replace 1 card in "T" with 1 from the file?');
});

test('import of a backup with no stored set keeps its own id and card ids (their study progress)', () => {
  const m = mergeImport(null, { id: 'old-id', key: 'yt:z', cards: [{ id: 'c1', front: 'q', back: 'a' }, null] }, { uid: () => 'u', now: 5 });
  assert.equal(m.id, 'old-id');
  assert.equal(m.key, 'yt:z');
  assert.deepEqual(m.cards.map((c) => c.id), ['c1']);
});

// ------------------------------------------------------------------ rebuild in place

test('rebuild: an unmatched new card never takes the id (and so the study progress) of an old card it doesn\'t replace', () => {
  const old = [{ id: 'c1', front: 'What do mitochondria make?', back: 'ATP', t: 10 }];
  const fresh = [{ id: 'c1', front: 'Who wrote Hamlet?', back: 'Shakespeare', t: 900 }, { id: 'c2', front: 'Who painted the Mona Lisa?', back: 'Leonardo', t: 950 }, { id: 'c2', front: 'Capital of France?', back: 'Paris', t: 990 }];
  const r = carryOver(old, fresh);
  assert.deepEqual(r.dropped.map((c) => c.id), ['c1']);
  const ids = r.cards.map((c) => c.id);
  assert.ok(!ids.includes('c1'), ids.join());
  assert.equal(new Set(ids).size, ids.length, 'every id once');
  assert.equal(fresh[0].id, 'c1', 'inputs are not changed');
});

// ------------------------------------------------------------------ update notice

test('update notice: numeric pre-release parts compare as numbers', () => {
  assert.equal(compareVersions('1.5.0-beta.10', '1.5.0-beta.2'), 1);
  assert.equal(compareVersions('1.5.0-beta.2', '1.5.0-beta.10'), -1);
  assert.equal(compareVersions('1.5.0-rc.1', '1.5.0-beta.9'), 1);
  assert.equal(compareVersions('1.5.0-beta', '1.5.0-beta.1'), -1);
  assert.equal(compareVersions('1.5.0-1', '1.5.0-alpha'), -1, 'numbers sort before words');
});
