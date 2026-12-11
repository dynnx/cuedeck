import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  rng, shuffle, practiceItems, flipped, choices, trueFalse, wrongAnswers, grade, acceptable, distance,
  createLearn, startRound, nextInRound, answerLearn, questionType, learnProgress, roundSummary, MASTERED,
  buildTest, gradeTest, matchBoard, isPair, multiplier, sprintPoints, createFlash, sortFlash, nextFlashPass,
  normalizePractice, keepBest,
} from '../extension/lib/practice.js';
import { studyCards } from '../extension/lib/studyqueue.js';

const deck = {
  id: 'd1',
  cards: [
    { id: 'a', type: 'basic', front: 'Capital of France?', back: 'Paris' },
    { id: 'b', type: 'basic', front: 'Capital of Spain?', back: 'Madrid' },
    { id: 'c', type: 'basic', front: 'Capital of Italy?', back: 'Rome' },
    { id: 'd', type: 'basic', front: 'Capital of Germany?', back: 'Berlin' },
    { id: 'e', type: 'reversed', front: 'mitochondria', back: 'powerhouse of the cell' },
    { id: 'f', type: 'cloze', front: 'The {{c1::heart}} pumps {{c2::blood}}.', back: '' },
    { id: 'g', type: 'basic', front: 'Boiling point of water at sea level (°C)?', back: '100' },
    { id: 'h', type: 'basic', front: 'Why do seasons happen?', back: 'Because the axis of the Earth is tilted about 23.4 degrees relative to its orbital plane around the Sun.' },
    { id: 'i', type: 'basic', front: 'Q with own wrong', back: 'Right one', wrong: ['Wrong one', 'Other wrong'] },
  ],
};
const items = practiceItems(studyCards(deck));
const byId = (id) => items.find((it) => it.id === id);

test('study cards become plain practice items, one per side and gap', () => {
  assert.equal(items.length, 11); // e both ways, f two gaps
  assert.equal(byId('a|0').prompt, 'Capital of France?');
  assert.equal(byId('a|0').answer, 'Paris');
  assert.equal(byId('e|1').prompt, 'powerhouse of the cell');
  assert.equal(byId('e|1').answer, 'mitochondria');
  assert.equal(byId('f|0').prompt, 'The ___ pumps blood.');
  assert.equal(byId('f|0').answer, 'heart');
  assert.equal(byId('f|1').prompt, 'The heart pumps ___.');
  assert.equal(byId('f|1').answer, 'blood');
  assert.deepEqual(byId('i|0').wrong, ['Wrong one', 'Other wrong']);
  assert.equal(byId('g|0').kind, 'number');
});

test('flipped swaps sides, but not for cloze', () => {
  const f = flipped(byId('a|0'));
  assert.equal(f.prompt, 'Paris');
  assert.equal(f.answer, 'Capital of France?');
  assert.equal(flipped(byId('f|0')), byId('f|0'));
});

test('multiple choice has the answer once and no repeats', () => {
  for (let seed = 1; seed < 30; seed++) {
    const r = rng(seed);
    for (const it of items) {
      const { options, correct } = choices(it, items, { rand: r });
      assert.ok(options.length >= 2 && options.length <= 4, it.id);
      assert.equal(options[correct], it.answer);
      assert.equal(new Set(options.map((o) => o.toLowerCase())).size, options.length);
    }
  }
});

test('a card\'s own wrong answers come first; numbers get number slips', () => {
  assert.deepEqual(wrongAnswers(byId('i|0'), items, { n: 2 }), ['Wrong one', 'Other wrong']);
  const w = wrongAnswers(byId('g|0'), items, { n: 3 });
  assert.equal(w.length, 3);
  for (const x of w) assert.match(x, /^-?−?\d+$/);
  // Capitals look like other capitals.
  const caps = wrongAnswers(byId('a|0'), items, { n: 3 });
  for (const x of caps) assert.ok(['Madrid', 'Rome', 'Berlin', 'heart', 'blood', 'mitochondria', 'Right one'].includes(x), x);
});

test('true/false is sometimes true, sometimes false, and honest', () => {
  const r = rng(7);
  let t = 0, f = 0;
  for (let i = 0; i < 200; i++) {
    const q = trueFalse(byId('a|0'), items, r);
    if (q.truth) { t++; assert.equal(q.shown, 'Paris'); } else { f++; assert.notEqual(q.shown, 'Paris'); }
  }
  assert.ok(t > 60 && f > 60, `${t}/${f}`);
});

test('grading typed answers', () => {
  assert.equal(grade('paris', 'Paris').result, 'correct');
  assert.equal(grade('  PARIS. ', 'Paris').result, 'correct');
  assert.equal(grade('Pariss', 'Paris').result, 'almost');
  assert.equal(grade('Pari', 'Paris').result, 'almost');
  assert.equal(grade('London', 'Paris').result, 'wrong');
  assert.equal(grade('', 'Paris').result, 'wrong');
  assert.equal(grade('the mitochondria', 'mitochondria').result, 'correct');
  assert.equal(grade('mitocondria', 'mitochondria').result, 'almost');
  assert.equal(grade('Sao Paulo', 'São Paulo').result, 'correct');
  // Numbers must be exact.
  assert.equal(grade('100', '100').result, 'correct');
  assert.equal(grade('1,000', '1000').result, 'correct');
  assert.equal(grade('101', '100').result, 'wrong');
  // Alternatives and asides.
  assert.equal(grade('cat', 'cat; feline').result, 'correct');
  assert.equal(grade('feline', 'cat / feline').result, 'correct');
  assert.equal(grade('ATP', 'ATP (adenosine triphosphate)').result, 'correct');
  // Short words: no typo tolerance below 4 letters.
  assert.equal(grade('cot', 'cat').result, 'wrong');
  // Long answers are checked by the person.
  assert.equal(grade('the axis is tilted', byId('h|0').answer).result, 'check');
  assert.equal(grade(byId('h|0').answer, byId('h|0').answer).result, 'correct');
});

test('acceptable and distance', () => {
  assert.deepEqual(acceptable('x or y'), ['x or y', 'x', 'y']);
  assert.equal(distance('kitten', 'sitting'), 3);
  assert.equal(distance('abc', 'abc'), 0);
  assert.ok(distance('aaaaaaaa', 'bbbbbbbb', 2) > 2);
});

test('Learn: choice first, then written, wrong answers come back, ends mastered', () => {
  const small = items.filter((it) => ['a|0', 'b|0', 'c|0', 'd|0'].includes(it.id));
  const s = createLearn(small, {}, { roundSize: 3 });
  assert.ok(startRound(s, rng(1)));
  assert.equal(s.queue.length, 3);
  const first = nextInRound(s);
  assert.equal(questionType(s, small.find((x) => x.id === first)), 'mc');
  answerLearn(s, first, false);
  assert.ok(s.queue.includes(first), 'missed item comes back in the round');
  let guard = 0;
  while (guard++ < 200) {
    let id;
    while ((id = nextInRound(s))) {
      const it = small.find((x) => x.id === id);
      const t = questionType(s, it);
      if (s.mastery[id] === 1) assert.equal(t, 'written');
      answerLearn(s, id, true);
    }
    if (!startRound(s, rng(guard))) break;
  }
  assert.equal(learnProgress(s).mastered, 4);
  assert.equal(learnProgress(s).fraction, 1);
  assert.ok(Object.values(s.mastery).every((m) => m === MASTERED));
});

test('Learn: long answers are recalled, not typed; saved mastery is kept', () => {
  const s = createLearn(items, { 'h|0': 1, 'a|0': 5 });
  assert.equal(s.mastery['a|0'], MASTERED);
  startRound(s, rng(2));
  assert.equal(questionType(s, byId('h|0')), 'recall');
  const sum = roundSummary(s);
  assert.equal(sum.length, s.inRound.length);
});

test('Test: kinds in order, counts add up, grading', () => {
  const t = buildTest(items, { count: 10, seed: 42 });
  const counted = t.questions.reduce((n, q) => n + (q.type === 'match' ? q.items.length : 1), 0);
  assert.equal(counted, 10);
  const order = t.questions.map((q) => q.type);
  const rank = { tf: 0, mc: 1, written: 2, match: 3 };
  for (let i = 1; i < order.length; i++) assert.ok(rank[order[i]] >= rank[order[i - 1]] || order[i] === 'written', order.join());
  // Same seed, same test.
  assert.deepEqual(buildTest(items, { count: 10, seed: 42 }).questions.map((q) => q.item?.id || q.items.map((x) => x.id).join()), t.questions.map((q) => q.item?.id || q.items.map((x) => x.id).join()));
  // All right.
  const right = t.questions.map((q) => (q.type === 'mc' ? q.correct : q.type === 'tf' ? q.truth : q.type === 'match' ? q.items.map((x) => x.answer) : q.item.answer));
  const g = gradeTest(t, right);
  assert.equal(g.score, g.total);
  assert.equal(g.percent, 100);
  // All empty.
  assert.equal(gradeTest(t, []).score, 0);
  // "I was right" counts over a wrong written answer.
  const w = buildTest(items, { count: 3, types: ['written'], seed: 5 });
  assert.equal(gradeTest(w, ['nope', 'nope', 'nope']).score, 0);
  assert.equal(gradeTest(w, [{ text: 'nope', self: true }, 'nope', 'nope']).score, 1);
});

test('Test: only one kind', () => {
  const t = buildTest(items, { count: 4, types: ['written'], seed: 1 });
  assert.equal(t.questions.length, 4);
  assert.ok(t.questions.every((q) => q.type === 'written'));
  const m = buildTest(items, { count: 5, types: ['match'], seed: 1 });
  assert.equal(m.questions.length, 1);
  assert.equal(m.questions[0].items.length, 5);
});

test('Match board: pairs, no look-alike answers', () => {
  const tiles = matchBoard(items, { rand: rng(3) });
  assert.equal(tiles.length, 12);
  const ids = new Set(tiles.map((t) => t.id));
  assert.equal(ids.size, 6);
  const [a] = tiles;
  const b = tiles.find((t) => t.id === a.id && t !== a);
  assert.ok(isPair(a, b));
  assert.ok(!isPair(a, a));
  // Never both sides of a two-way card.
  for (let seed = 1; seed < 40; seed++) {
    const t = matchBoard(items, { rand: rng(seed) });
    assert.ok(!(t.some((x) => x.id === 'e|0') && t.some((x) => x.id === 'e|1')), `seed ${seed}`);
  }
});

test('Sprint scoring', () => {
  assert.deepEqual([0, 2, 3, 5, 6, 9, 10, 30].map(multiplier), [1, 1, 2, 2, 3, 3, 4, 4]);
  assert.equal(sprintPoints(0, 5000), 100);
  assert.equal(sprintPoints(0, 0), 150);
  assert.equal(sprintPoints(10, 5000), 400);
});

test('Flashcards: sort and go again with the ones still learning', () => {
  const f = createFlash(items.slice(0, 3));
  sortFlash(f, items[0].id, true);
  sortFlash(f, items[1].id, false);
  sortFlash(f, items[2].id, false);
  assert.equal(f.pos, 3);
  assert.ok(nextFlashPass(f));
  assert.deepEqual(f.order, [items[1].id, items[2].id]);
  sortFlash(f, items[1].id, true);
  sortFlash(f, items[2].id, true);
  assert.equal(nextFlashPass(f), false);
});

test('saved practice state is cleaned', () => {
  const p = normalizePractice({ learn: { x: 2, y: 0, z: 9 }, starred: ['a', 3], best: { match: 12000, sprint: 'x' } });
  assert.deepEqual(p.learn, { x: 2, z: 2 });
  assert.deepEqual(p.starred, ['a']);
  assert.equal(p.best.match, 12000);
  assert.equal(p.best.sprint, null);
  assert.deepEqual(keepBest(null, 5, true), { best: 5, record: false, first: true });
  assert.deepEqual(keepBest(6, 5, true), { best: 5, record: true, first: false });
  assert.deepEqual(keepBest(6, 7, false), { best: 7, record: true, first: false });
  assert.deepEqual(keepBest(6, 5, false), { best: 6, record: false, first: false });
});

test('shuffle keeps every item', () => {
  const a = shuffle([1, 2, 3, 4, 5], rng(9));
  assert.deepEqual([...a].sort(), [1, 2, 3, 4, 5]);
});

test('practice records merge across devices: newer wins, best scores combine', async () => {
  const { mergePractice } = await import('../extension/lib/practice.js');
  const { mergeDocs, emptyDoc } = await import('../extension/lib/sync.js');
  const phone = { A: { learn: { 'c1|0': 2 }, starred: ['c1|0'], best: { match: 9000, sprint: 400 }, updated: 200 },
    B: { learn: {}, starred: [], best: { match: null, sprint: 100 }, updated: 50 } };
  const chrome = { A: { learn: { 'c2|0': 1 }, starred: [], best: { match: 7000, sprint: 300 }, updated: 100 },
    C: { learn: { 'c9|0': 2 }, starred: [], best: { match: null, sprint: null }, updated: 10 }, all: { learn: {}, starred: [], best: {}, updated: 999 } };
  const m = mergePractice(phone, chrome);
  assert.deepEqual(Object.keys(m).sort(), ['A', 'B', 'C'], "'all' stays on its device");
  assert.deepEqual(m.A.learn, { 'c1|0': 2 });
  assert.deepEqual(m.A.starred, ['c1|0']);
  assert.deepEqual(m.A.best, { match: 7000, sprint: 400 });
  assert.equal(m.A.updated, 200);
  assert.deepEqual(mergePractice(m, chrome), m, 'merging again changes nothing');
  const remote = { ...emptyDoc(), updated: 1, practice: phone };
  const { doc, changed } = mergeDocs({ ...emptyDoc(), practice: chrome }, remote, 1000);
  assert.ok(changed);
  assert.deepEqual(doc.practice, m);
  assert.equal(mergeDocs({ ...emptyDoc(), practice: m }, doc, 2000).changed, false);
  assert.deepEqual(mergeDocs(emptyDoc(), doc, 2000).doc.practice, m, 'a browser with none keeps the file\'s');
});
