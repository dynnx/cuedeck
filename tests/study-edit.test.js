import test from 'node:test';
import assert from 'node:assert/strict';
import { editProblem, applyEdit, removeCard, restoreCard, applyChange, EDIT_FIELDS } from '../extension/study/edit.js';

const cards = () => [
  { id: 'a', type: 'basic', front: 'Q1', back: 'A1', image: 'data:image/png;base64,AA', _busy: false },
  { id: 'b', type: 'cloze', front: 'The {{c1::nucleus}} holds DNA', back: '' },
  { id: 'c', type: 'reversed', front: 'Term', back: 'Meaning' },
];

test('edit: what has to be there, in plain words', () => {
  assert.equal(editProblem('basic', { front: 'Q', back: 'A' }), '');
  assert.match(editProblem('basic', { front: '  <br>', back: 'A' }), /question can't be empty/);
  assert.match(editProblem('reversed', { front: 'Q', back: '&nbsp;' }), /answer can't be empty/);
  assert.equal(editProblem('cloze', { front: 'The {{c2::gap::hint}} here', back: '' }), '', 'a cloze needs no answer');
  assert.match(editProblem('cloze', { front: 'No gap here' }), /\{\{c1::…\}\}/);
  assert.match(editProblem('cloze', { front: '' }), /text can't be empty/);
});

test('edit: only the edited fields change, trimmed; the rest of the card stays', () => {
  const c = cards()[0];
  const e = applyEdit(c, { front: ' New Q ', back: 'New A', hint: '', extra: 'Why' });
  assert.deepEqual(e, { ...c, front: 'New Q', back: 'New A', hint: '', extra: 'Why' });
  assert.equal(c.front, 'Q1', 'the original is not changed');
  assert.deepEqual(applyEdit(c, { back: 'B' }).front, 'Q1');
  assert.deepEqual(EDIT_FIELDS, ['front', 'back', 'hint', 'extra']);
});

test('delete and undo: the card comes back where it was, once', () => {
  const list = cards();
  const r = removeCard(list, 'b');
  assert.equal(r.index, 1);
  assert.equal(r.card.id, 'b');
  assert.deepEqual(r.cards.map((c) => c.id), ['a', 'c']);
  assert.equal(list.length, 3, 'the original list is not changed');
  const back = restoreCard(r.cards, r.card, r.index);
  assert.deepEqual(back.map((c) => c.id), ['a', 'b', 'c']);
  assert.equal(restoreCard(back, r.card, r.index), back, 'already there: nothing changes');
  assert.deepEqual(restoreCard([], r.card, 5).map((c) => c.id), ['b'], 'an index past the end goes last');
  const none = removeCard(list, 'zzz');
  assert.equal(none.cards, list, 'not there: the same list, so nothing is saved');
  assert.equal(none.index, -1);
});

test('the side panel applies a study-page change to its own copy, keeping its own cards', () => {
  const mine = [...cards(), { id: 'new-1', type: 'basic', front: 'just made', back: 'x' }];
  const del = applyChange(mine, { op: 'delete', id: 'a' });
  assert.deepEqual(del.map((c) => c.id), ['b', 'c', 'new-1']);
  const res = applyChange(del, { op: 'restore', id: 'a', card: cards()[0], index: 0 });
  assert.deepEqual(res.map((c) => c.id), ['a', 'b', 'c', 'new-1']);
  const ed = applyChange(res, { op: 'edit', id: 'c', card: { id: 'c', type: 'reversed', front: 'Term 2', back: 'Meaning 2', hint: '', extra: '', exported: true } });
  assert.deepEqual(ed[2], { id: 'c', type: 'reversed', front: 'Term 2', back: 'Meaning 2', hint: '', extra: '' }, 'only the text fields come over');
  assert.equal(applyChange(ed, { op: 'edit', id: 'gone', card: { front: 'x' } }).length, 4);
  assert.equal(applyChange(ed, null), ed);
});
