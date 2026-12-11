import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  LESSON_SCHEMA, normalizeLesson, mathProblems, texToExpr, offlineLesson, beats, beatSeconds, lessonSeconds, lessonKey, speakable,
  rankVoices, normalizeProblem, tutorText, lessonUser, SCENE_KINDS,
  answerLine, asciiMath,
} from '../extension/lib/lesson.js';

const none = { kind: 'none', title: '', x: '', y: '', expr: '', range: '', items: [] };
const scene = (o) => ({ kind: 'explain', title: '', say: '', show: '', steps: [], visual: none, question: '', choices: [], answer: '', why: '', ...o });
const GOOD = {
  title: 'Solving 2x + 3 = 11',
  scenes: [
    scene({ kind: 'hook', title: 'A mystery number', say: 'Some number, doubled plus three, makes eleven. Which?', show: '\\(2x + 3 = 11\\)' }),
    scene({ kind: 'steps', title: 'Undo each step', say: 'Undo what was done, in reverse.', steps: [
      { show: '\\(2x + 3 = 11\\)', say: 'Start here.' },
      { show: '\\(2x = 11 - 3 = 8\\)', say: 'Take three from both sides.' },
      { show: '\\(x = \\frac{8}{2}\\)', say: 'Divide both sides by two.' },
      { show: '\\(x = 4\\)', say: 'So x is four.' },
    ] }),
    scene({ kind: 'visual', title: 'See it', say: 'The line crosses eleven at four.', visual: { kind: 'plot', title: '', x: '', y: '', expr: '2x+3', range: '0 to 6', items: [{ label: '', value: '4', group: 'point' }] } }),
    scene({ kind: 'mistake', title: 'Careful', say: 'Do the same to both sides, always.', show: 'Both sides!' }),
    scene({ kind: 'check', title: 'Your turn', say: 'Try one.', question: 'Solve \\(3x = 12\\)', choices: ['3', '4', '9'], answer: '4', why: 'Twelve divided by three is four.' }),
    scene({ kind: 'recap', title: 'Remember', say: 'Undo operations in reverse order.' }),
  ],
};

test('the schema lists every field as required (strict JSON modes)', () => {
  const sc = LESSON_SCHEMA.properties.scenes.items;
  assert.deepEqual(Object.keys(sc.properties).sort(), [...sc.required].sort());
  assert.deepEqual(sc.properties.kind.enum, SCENE_KINDS);
});

test('a good lesson comes through whole', () => {
  const l = normalizeLesson(JSON.stringify(GOOD));
  assert.equal(l.scenes.length, 6);
  assert.equal(l.scenes[1].steps.length, 4);
  assert.equal(l.scenes[2].visual.kind, 'plot');
  assert.equal(l.scenes[4].answer, '4');
  assert.equal(l.scenes[0].visual, null);
  assert.deepEqual(mathProblems(l), []);
});

test('bad parts are dropped or fixed', () => {
  const l = normalizeLesson('Sure! Here it is: ' + JSON.stringify({ title: '', scenes: [
    scene({ kind: 'weird', say: 'An explanation with <b>html</b>.' }),
    scene({ kind: 'check', question: 'Q?', choices: ['a', 'b'], answer: 'c' }), // no right choice: dropped
    scene({ kind: 'steps', say: 'Steps without steps.' }), // becomes explain
    scene({ kind: 'visual', say: 'A picture', visual: { kind: 'bar', items: [] } }), // bad visual: explain
    scene({ kind: 'recap', say: '' , show: '' }), // empty: dropped
  ] }), { card: { front: 'What is <i>x</i>?' } });
  assert.deepEqual(l.scenes.map((s) => s.kind), ['explain', 'explain', 'explain']);
  assert.equal(l.title, 'What is x?');
  assert.equal(normalizeLesson('not json'), null);
  assert.equal(normalizeLesson({ scenes: [scene({ say: 'one' })] }), null, 'a lesson needs two scenes');
});

test('narration is speakable: no LaTeX', () => {
  assert.equal(speakable('\\(x^2 + \\frac{1}{2}\\)'), 'x squared + 1 over 2');
  assert.equal(speakable('**Bold** and \\(3 \\times 4\\)'), 'Bold and 3 times 4');
});

test('LaTeX to an expression', () => {
  assert.equal(texToExpr('\\(\\frac{8}{2}\\)'), '((8)/(2))');
  assert.equal(texToExpr('3 \\times 4'), '3 * 4');
  assert.equal(texToExpr('2y + 3', 'y'), '2x + 3');
  assert.equal(texToExpr('\\int x'), null);
});

test('wrong arithmetic and wrong algebra steps are caught', () => {
  const bad = normalizeLesson({ title: 't', scenes: [
    scene({ kind: 'example', say: 'Multiply.', steps: [{ show: '\\(7 \\times 8 = 54\\)', say: '' }, { show: '\\(1,000 + 24 = 1024\\)', say: '' }] }),
    scene({ kind: 'steps', say: 'Solve.', steps: [
      { show: '\\(3y - 5 = 10\\)', say: '' }, { show: '\\(3y = 5\\)', say: '' }, { show: '\\(y = 5\\)', say: '' },
    ] }),
  ] });
  const p = mathProblems(bad);
  assert.equal(p.length, 2, JSON.stringify(p));
  assert.match(p[0].text, /7 \\times 8 is 56/);
  assert.equal(p[1].scene, 1);
  assert.equal(p[1].step, 1);
  // Inequalities, approximations and prose aren't judged.
  assert.deepEqual(mathProblems({ scenes: [{ steps: [{ show: '\\(x \\le 3\\)' }, { show: '\\(\\pi \\approx 3.14\\)' }, { show: 'Energy = mass times c squared' }] }] }), []);
});

test('offline lesson from the card alone', () => {
  const card = { id: 'c1', type: 'basic', front: 'Capital of <b>Peru</b>?', back: 'Lima', extra: 'On the coast.', wrong: ['Cusco'] };
  const l = offlineLesson(card, { pool: ['Quito', 'Lima', 'Bogotá'] });
  assert.ok(l.offline);
  assert.deepEqual(l.scenes.map((s) => s.kind), ['hook', 'explain', 'explain', 'check', 'recap']);
  const check = l.scenes[3];
  assert.deepEqual([...check.choices].sort(), ['Bogotá', 'Cusco', 'Lima', 'Quito']);
  assert.equal(check.answer, 'Lima');
  const cloze = offlineLesson({ id: 'c2', type: 'cloze', front: 'The {{c1::mitochondria}} makes ATP', back: '' });
  assert.equal(cloze.scenes[0].show, 'The ___ makes ATP');
  assert.equal(cloze.scenes[1].show, 'mitochondria');
});

test('beats: steps one by one, a check waits', () => {
  const l = normalizeLesson(GOOD);
  const b = beats(l);
  assert.equal(b.length, 1 + 5 + 1 + 1 + 2 + 1);
  assert.equal(b.filter((x) => x.wait).length, 1);
  assert.deepEqual(b.slice(1, 6).map((x) => x.step), [-1, 0, 1, 2, 3]);
  assert.ok(beatSeconds(b[0]) >= 2.2 && beatSeconds(b[0], 2) < beatSeconds(b[0]));
  const secs = lessonSeconds(l);
  assert.ok(secs > 20 && secs < 120, String(secs));
});

test('cache key follows the card text', () => {
  const c = { id: 'a', front: 'x', back: 'y' };
  assert.equal(lessonKey(c), lessonKey({ ...c }));
  assert.notEqual(lessonKey(c), lessonKey({ ...c, back: 'z' }));
});

test('voices: good ones in the right language first', () => {
  const v = [{ name: 'Albert', lang: 'en-US' }, { name: 'Google español', lang: 'es-ES' }, { name: 'Google US English', lang: 'en-US' }, { name: 'Samantha', lang: 'en-US' }, { name: 'Ava (Premium)', lang: 'en-US' }];
  assert.deepEqual(rankVoices(v, 'en-US').map((x) => x.name).slice(0, 2), ['Ava (Premium)', 'Google US English']);
  assert.equal(rankVoices(v, 'es').at(0).name, 'Google español');
  assert.equal(rankVoices(v, 'en').filter((x) => x.lang.startsWith('en')).at(-1).name, 'Albert');
});

test('"one like it" problems are checked too; tutor text is plain', () => {
  const p = normalizeProblem({ question: 'Solve \\(2x + 1 = 9\\)', answer: '4', steps: [{ show: '\\(2x = 8\\)', say: 'Subtract one.' }, { show: '\\(x = 4\\)', say: 'Halve.' }] });
  assert.deepEqual(p.problems, []);
  const bad = normalizeProblem({ question: 'Solve', answer: '5', steps: [{ show: '\\(2x = 8\\)', say: '' }, { show: '\\(x = 5\\)', say: '' }] });
  assert.equal(bad.problems.length, 1);
  assert.equal(normalizeProblem({ question: '', answer: '' }), null);
  assert.equal(tutorText('{"answer":"It is \\\\(x^2\\\\)."}'), 'It is x squared.');
  assert.equal(tutorText('Plain **answer**.'), 'Plain answer.');
  assert.match(lessonUser({ front: 'Q', back: 'A', wrong: ['B'] }, { deck: 'Bio' }), /Deck: Bio[\s\S]*Wrong answers students give: B/);
});

test('offline answers read naturally', () => {
  assert.equal(answerLine('Lima'), "It's Lima.");
  assert.equal(answerLine('Its last stage rebuilds RuBP, so it can run again.'), 'The answer: Its last stage rebuilds RuBP, so it can run again.');
});

test('asciiMath turns plain-text formulas into LaTeX and leaves sentences alone', () => {
  assert.equal(asciiMath('a = (v_f - v_i) / t'), '\\(a = \\frac{v_{f} - v_{i}}{t}\\)');
  assert.equal(asciiMath('Acceleration: a = Δv / t'), 'Acceleration: \\(a = \\frac{\\Delta v}{t}\\)');
  assert.equal(asciiMath('A = πr²'), '\\(A = \\pi r^{2}\\)');
  assert.equal(asciiMath('Take the derivative'), 'Take the derivative');
  assert.equal(asciiMath('and/or'), 'and/or');
  assert.equal(asciiMath('\\(x = 4\\)'), '\\(x = 4\\)');
  assert.equal(asciiMath('The speed of the car goes up every second because of force'), 'The speed of the car goes up every second because of force');
  const l = normalizeLesson({ scenes: [{ kind: 'explain', title: 'A', show: 'F = m * a', say: 'Force.' }, { kind: 'recap', title: 'B', say: 'Done.' }] });
  assert.equal(l.scenes[0].show, '\\(F = m \\cdot a\\)');
});
