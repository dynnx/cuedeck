// Deck names (docs/SYNC.md, "Deck names"): the shown-name rule, cleaning, the Anki deck freeze,
// and how a name travels: buildDeck's title, the phone's "<deckId>/#title" edit, Move to library.
import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanName, shownName, renameSet, renameNote, templateDeckName, NAME_MAX } from '../extension/lib/deck-name.js';
import { buildDeck, applyEdits, defaultDeckName, mergeDocs, buildLocalDoc, TITLE_EDIT } from '../extension/lib/sync.js';
import { deckToSet } from '../extension/lib/phone-decks.js';
import { deckFromSet } from '../extension/lib/studyqueue.js';
import { mergeImport } from '../extension/lib/import-merge.js';
import { uid } from '../extension/lib/util.js';

const NOW = 1_800_000_000_000;
const set = (extra = {}) => ({
  id: 's1', key: 'yt:x', source: { kind: 'youtube', title: 'Lecture 3: Limits', videoId: 'x', channel: 'Math Prof' }, createdAt: NOW - 10_000, updatedAt: NOW - 1000,
  cards: [{ id: 'c1', type: 'basic', front: 'Q1', back: 'A1' }, { id: 'c2', type: 'basic', front: 'Q2', back: 'A2' }], deckName: '', ...extra,
});

test('shown name: the set\'s own name, else the source title, else Untitled', () => {
  assert.equal(shownName(set()), 'Lecture 3: Limits');
  assert.equal(shownName(set({ name: 'Limits' })), 'Limits');
  assert.equal(shownName(set({ name: '   ' })), 'Lecture 3: Limits');
  assert.equal(shownName({ source: {} }), 'Untitled');
  assert.equal(shownName(null), 'Untitled');
  assert.equal(deckFromSet(set({ name: 'Limits' })).title, 'Limits');
  assert.equal(deckFromSet(set()).title, 'Lecture 3: Limits');
});

test('cleanName: plain text, one line, no "::", at most 200 UTF-16 units', () => {
  assert.equal(cleanName('  <b>Calc</b>  <script>alert(1)</script>notes\n\tfinal  '), 'Calc notes final');
  assert.equal(cleanName('a<b and c>d'), 'a<b and c>d');
  assert.equal(cleanName('Bio::Cells'), 'Bio Cells');
  assert.equal(cleanName('x\u0000y z'), 'x y z');
  assert.equal(cleanName(42), '');
  assert.equal(cleanName(null), '');
  assert.equal(cleanName('a'.repeat(250)).length, NAME_MAX);
  // A surrogate pair across the limit is dropped whole, not split.
  const s = cleanName('a'.repeat(NAME_MAX - 1) + '😀b');
  assert.equal(s, 'a'.repeat(NAME_MAX - 1));
  assert.ok(!/[\ud800-\udbff]$/.test(s));
});

test('renameSet: sets the name; empty or the source title clears it; the input is left alone', () => {
  const s = set();
  const r = renameSet(s, '  Limits <i>review</i> ');
  assert.equal(r.changed, true);
  assert.equal(r.set.name, 'Limits review');
  assert.equal(s.name, undefined);
  const back = renameSet(r.set, '');
  assert.equal(back.changed, true);
  assert.ok(!('name' in back.set));
  assert.equal(shownName(back.set), 'Lecture 3: Limits');
  assert.ok(!('name' in renameSet(r.set, 'Lecture 3: Limits').set));
  assert.equal(renameSet(r.set, 'Limits review').changed, false);
  assert.equal(renameSet(s, '   ').changed, false);
});

test('Anki deck: the default follows the name; with cards in Anki the current deck name is kept', () => {
  const tpl = 'CueDeck::{title}';
  // No card sent yet: the default deck name follows the rename.
  const fresh = renameSet(set(), 'Limits', { template: tpl, date: NOW });
  assert.equal(fresh.frozen, false);
  assert.equal(fresh.set.deckName, '');
  assert.equal(templateDeckName(fresh.set, tpl, NOW), 'CueDeck::Limits');
  // Some cards already in Anki: the old deck name is frozen so new cards go to the same deck.
  const sent = set({ cards: [{ id: 'c1', front: 'Q', back: 'A', exported: true }] });
  const r = renameSet(sent, 'Limits', { template: tpl, date: NOW });
  assert.equal(r.frozen, true);
  assert.equal(r.set.deckName, 'CueDeck::Lecture 3: Limits');
  assert.equal(r.set.name, 'Limits');
  // A deck name of its own is never touched.
  const own = renameSet({ ...sent, deckName: 'Mine::Calc' }, 'Limits', { template: tpl });
  assert.equal(own.frozen, false);
  assert.equal(own.set.deckName, 'Mine::Calc');
  // A template without {title} doesn't move: nothing to freeze.
  assert.equal(renameSet(sent, 'Limits', { template: 'Calculus' }).frozen, false);
  // The one line the rename field shows.
  assert.match(renameNote(set(), tpl), /follows the new name/);
  assert.equal(renameNote(sent, tpl), 'Cards already in Anki stay in "CueDeck::Lecture 3: Limits".');
  assert.equal(renameNote({ ...sent, deckName: 'Mine' }, tpl), 'Anki deck stays "Mine".');
});

test('buildDeck: the deck title is the shown name; source keeps the video title; default deck follows', () => {
  const d = buildDeck(set({ name: 'Limits' }), { template: 'CueDeck::{title}' });
  assert.equal(d.title, 'Limits');
  assert.equal(d.source.title, 'Lecture 3: Limits');
  assert.equal(d.deck, 'CueDeck::Limits');
  assert.equal(defaultDeckName(set({ name: 'A::B' })), 'CueDeck::A B');
  const plain = buildDeck(set());
  assert.equal(plain.title, 'Lecture 3: Limits');
  assert.equal(buildDeck(set({ name: 'Limits', deckName: 'CueDeck::Old' })).deck, 'CueDeck::Old');
  assert.equal(buildDeck({ id: 'x', cards: [] }).title, 'Untitled');
});

test('a rename in Chrome reaches the file as a newer deck entry', () => {
  const before = buildLocalDoc([set()], { now: NOW });
  const remote = mergeDocs(before, null, NOW).doc;
  const renamed = { ...set({ name: 'Limits' }), updatedAt: NOW + 5 };
  const { doc, changed } = mergeDocs(buildLocalDoc([renamed], { now: NOW + 5 }), remote, NOW + 5);
  assert.equal(changed, true);
  assert.equal(doc.decks.s1.title, 'Limits');
  assert.equal(doc.decks.s1.updated, NOW + 5);
});

const titleEdit = (deck, title, updated) => ({ [`${deck}/${TITLE_EDIT}`]: { title, updated } });

test('applyEdits #title: a newer rename sets the name, counts, and drops the key', () => {
  const r = applyEdits([set()], titleEdit('s1', 'Limits, from the phone', NOW - 500), NOW);
  assert.equal(r.applied, 1);
  assert.equal(r.renamed, 1);
  assert.deepEqual(r.drop, ['s1/#title']);
  assert.deepEqual(r.setIds, ['s1']);
  assert.equal(r.sets[0].name, 'Limits, from the phone');
  assert.equal(r.sets[0].updatedAt, NOW);
  assert.equal(r.sets[0].cards.length, 2);
});

test('applyEdits #title: an older rename loses to the browser, but its key is still dropped', () => {
  const r = applyEdits([set({ name: 'Mine' })], titleEdit('s1', 'Old phone name', NOW - 5000), NOW);
  assert.equal(r.applied, 0);
  assert.deepEqual(r.drop, ['s1/#title']);
  assert.equal(r.changed.length, 0);
  assert.equal(r.sets[0].name, 'Mine');
});

test('applyEdits #title: sanitised to plain text; an empty title clears the name', () => {
  const r = applyEdits([set()], titleEdit('s1', '<img src=x onerror=alert(1)><b>Calc</b>\nnotes', NOW - 500), NOW);
  assert.equal(r.sets[0].name, 'Calc notes');
  const cleared = applyEdits([set({ name: 'Mine' })], titleEdit('s1', '', NOW - 500), NOW);
  assert.equal(cleared.applied, 1);
  assert.ok(!('name' in cleared.sets[0]));
  // Not a string: nothing happens, the key goes.
  const bad = applyEdits([set({ name: 'Mine' })], { 's1/#title': { title: 7, updated: NOW - 500 } }, NOW);
  assert.equal(bad.applied, 0);
  assert.deepEqual(bad.drop, ['s1/#title']);
  // The same name again: not counted.
  assert.equal(applyEdits([set({ name: 'Mine' })], titleEdit('s1', 'Mine', NOW - 500), NOW).applied, 0);
});

test('applyEdits #title: with card edits in the same sync; the Anki deck is frozen when cards were sent', () => {
  const s = set({ cards: [{ id: 'c1', type: 'basic', front: 'Q1', back: 'A1', exported: true }, { id: 'c2', type: 'basic', front: 'Q2', back: 'A2' }] });
  const edits = {
    ...titleEdit('s1', 'Limits', NOW - 300),
    's1/c1': { deck: 's1', card: 'c1', updated: NOW - 400, front: 'Q1 fixed' },
    's1/c2': { deck: 's1', card: 'c2', updated: NOW - 200, deleted: true },
    'other/#title': { title: 'Not mine', updated: NOW - 300 },
  };
  const r = applyEdits([s], edits, NOW, {}, { template: 'CueDeck::{title}' });
  assert.equal(r.applied, 3);
  assert.equal(r.renamed, 1);
  assert.deepEqual(r.drop.sort(), ['s1/#title', 's1/c1', 's1/c2']);
  const out = r.sets[0];
  assert.equal(out.name, 'Limits');
  assert.equal(out.deckName, 'CueDeck::Lecture 3: Limits');
  assert.deepEqual(out.cards.map((c) => [c.id, c.front]), [['c1', 'Q1 fixed']]);
  // The deck entry goes out with the new title and the kept Anki deck.
  const d = buildDeck(out, { template: 'CueDeck::{title}' });
  assert.equal(d.title, 'Limits');
  assert.equal(d.deck, 'CueDeck::Lecture 3: Limits');
});

test('a card id is never "#title": uid() is letters and digits; imported "#…" ids get new ones', () => {
  for (let i = 0; i < 200; i++) assert.match(uid(), /^[0-9a-z]+$/);
  const m = mergeImport(null, { id: 'imp', source: { title: 'T' }, name: '<b>My</b> deck', cards: [{ id: '#title', front: 'Q', back: 'A' }, { id: 'k', front: 'Q', back: 'A' }] }, { uid: () => 'new1' });
  assert.deepEqual(m.cards.map((c) => c.id), ['new1', 'k']);
  assert.equal(m.name, 'My deck');
  assert.ok(!('name' in mergeImport(null, { source: { title: 'T' }, name: 'T', cards: [] })));
});

test('deckToSet: a phone deck renamed on the phone keeps its title as the set\'s name', () => {
  const deck = { id: 'ios-1', title: 'My calculus', deck: 'CueDeck::My calculus', origin: 'iphone', updated: NOW,
    source: { title: 'Calculus I Lecture Notes', kind: 'pdf' }, cards: [{ id: 'ios-1-1', type: 'basic', front: 'Q', back: 'A', page: 2 }] };
  const s = deckToSet(deck, NOW);
  assert.equal(s.name, 'My calculus');
  assert.equal(s.source.title, 'Calculus I Lecture Notes');
  assert.equal(shownName(s), 'My calculus');
  assert.equal(buildDeck(s).title, 'My calculus');
  // Not renamed: no name of its own.
  const same = deckToSet({ ...deck, title: 'Calculus I Lecture Notes' }, NOW);
  assert.ok(!('name' in same));
  // The title is cleaned like any name.
  assert.equal(deckToSet({ ...deck, title: '<b>Calc</b>::notes' }, NOW).name, 'Calc notes');
  // No source title: the title is the source's, no separate name.
  const bare = deckToSet({ ...deck, source: {} }, NOW);
  assert.equal(bare.source.title, 'My calculus');
  assert.ok(!('name' in bare));
});
