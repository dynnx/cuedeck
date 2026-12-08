import { test } from 'node:test';
import assert from 'node:assert/strict';
import { texToPlain, plainText, toQuizItems, answerKind, sameAnswer, localDistractors, fetchAiDistractors, arrange, KAHOOT_LIMITS } from '../extension/lib/quiz.js';
import { distractorPrompt, DISTRACTOR_SCHEMA } from '../extension/lib/prompts.js';
import { DEFAULTS, mergeSettings } from '../extension/lib/settings.js';

const jsonRes = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json' } });
function mockFetch(handler) {
  const orig = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => { calls.push({ url, body: init?.body ? JSON.parse(init.body) : null }); return handler(url, calls.at(-1)); };
  return { calls, restore: () => { globalThis.fetch = orig; } };
}

test('LaTeX becomes readable plain math', () => {
  const cases = [
    ['\\frac{x^2-1}{x-1}', '(x²−1)/(x−1)'],
    ['\\sqrt{x}', '√x'],
    ['\\sqrt{x+1}', '√(x+1)'],
    ['\\sqrt[3]{8}', '∛8'],
    ['\\lim_{x\\to 1} \\frac{x^2-1}{x-1}', 'lim x→1 (x²−1)/(x−1)'],
    ['\\lim_{x \\to 0} \\frac{\\sin(7x)}{x}', 'lim x→0 sin(7x)/x'],
    ['x^{-1/2}', 'x^(−1/2)'],
    ['\\frac{d}{dx} x^n = nx^{n-1}', 'd/dx xⁿ = nxⁿ⁻¹'],
    ['\\int_0^1 x^2\\,dx', '∫₀¹ x² dx'],
    ['\\int_{0}^{\\pi} \\sin x\\,dx', '∫ from 0 to π sin x dx'],
    ['\\sin^2 x + \\cos^2 x = 1', 'sin² x + cos² x = 1'],
    ['\\pi r^2', 'πr²'],
    ['90^\\circ', '90°'],
    ["f'(x)", 'f′(x)'],
    ['\\left( \\frac{a}{b} \\right)^2', '(a/b)²'],
    ['2\\frac{1}{x}', '2(1/x)'],
    ['\\log_2 8', 'log₂ 8'],
    ['x \\leq 3 \\text{ and } y \\neq 0', 'x ≤ 3 and y ≠ 0'],
  ];
  for (const [tex, want] of cases) assert.equal(texToPlain(tex), want, tex);
});

test('plainText strips HTML, decodes entities and converts delimited and plain-text math', () => {
  assert.equal(plainText('What is \\( \\lim_{x \\to 0} \\frac{\\sin(7x)}{x} \\)?'), 'What is lim x→0 sin(7x)/x?');
  assert.equal(plainText('<b>Mitochondria</b> &amp; ATP<br>energy'), 'Mitochondria & ATP energy');
  assert.equal(plainText('\\[ x^2 \\]'), 'x²');
  assert.equal(plainText('The derivative of x^3 is 3x^2.'), 'The derivative of x³ is 3x².');
});

test('cloze → question with a blank, answer = the deleted text; other deletions filled in', () => {
  const [a, b] = toQuizItems([
    { id: '1', type: 'cloze', front: 'The limit of \\(\\frac{\\sin(7x)}{x}\\) as \\(x \\to 0\\) is {{c1::7}}', back: '' },
    { id: '2', type: 'cloze', front: '{{c2::Paris}} is the capital of {{c1::France}}.', back: '' },
  ], { distractors: 'none' });
  assert.equal(a.question, 'The limit of sin(7x)/x as x→0 is ___.');
  assert.equal(a.correct, '7');
  assert.equal(b.question, 'Paris is the capital of ___.');
  assert.equal(b.correct, 'France');
});

test('reversed cards stay one direction', () => {
  const items = toQuizItems([{ id: 'r', type: 'reversed', front: 'Osmosis', back: 'Diffusion of water across a membrane' }], { distractors: 'none' });
  assert.equal(items.length, 1);
  assert.equal(items[0].question, 'Osmosis');
  assert.equal(items[0].correct, 'Diffusion of water across a membrane');
});

test('answer kinds', () => {
  assert.equal(answerKind('7'), 'number');
  assert.equal(answerKind('−3.5'), 'number');
  assert.equal(answerKind('9.8 m/s²'), 'number');
  assert.equal(answerKind('45%'), 'number');
  assert.equal(answerKind('1687'), 'year');
  assert.equal(answerKind('3x²'), 'formula');
  assert.equal(answerKind('cos x'), 'formula');
  assert.equal(answerKind('(x²−1)/(x−1)'), 'formula');
  assert.equal(answerKind('Leibniz'), 'term');
  assert.equal(answerKind('True'), 'bool');
  assert.equal(answerKind('The part of the cell that makes proteins from amino acids'), 'text');
});

test('sameAnswer normalises case, articles, punctuation, minus signs and numbers', () => {
  assert.ok(sameAnswer('The Mitochondria', 'mitochondria.'));
  assert.ok(sameAnswer('−3', '-3'));
  assert.ok(sameAnswer('1,000', '1000'));
  assert.ok(sameAnswer('2.0', '2'));
  assert.ok(!sameAnswer('3', '4'));
});

test('local distractors: numbers get near misses and deck numbers, never the answer', () => {
  const pool = [{ id: 'a', text: '7', kind: 'number' }, { id: 'b', text: '9', kind: 'number' }, { id: 'c', text: 'Leibniz', kind: 'term' }];
  const wrong = localDistractors({ id: 'a', question: 'lim sin(7x)/x as x→0?', correct: '7', kind: 'number' }, pool);
  assert.equal(wrong.length, 3);
  assert.ok(!wrong.some((w) => sameAnswer(w, '7')));
  assert.ok(wrong.every((w) => /^[−-]?\d+$/.test(w)), wrong.join());
  assert.ok(wrong.includes('9'), 'a similar deck number is used');
  assert.equal(new Set(wrong).size, 3);
  // Units and decimals are kept.
  const w2 = localDistractors({ id: 'x', question: 'g?', correct: '9.8 m/s²', kind: 'number' }, []);
  assert.ok(w2.every((w) => /^[−]?\d+\.\d m\/s²$/.test(w)), w2.join());
});

test('local distractors: formulas get formula slips or deck formulas, never equal to the answer', () => {
  const pool = [{ id: 'p', text: '2x', kind: 'formula' }, { id: 'q', text: 'Leibniz', kind: 'term' }];
  const wrong = localDistractors({ id: 'z', question: 'd/dx x³?', correct: '3x²', kind: 'formula' }, pool);
  assert.equal(wrong.length, 3);
  assert.ok(!wrong.includes('3x²'));
  assert.ok(!wrong.includes('Leibniz'), 'terms never mix with formulas');
  assert.equal(new Set(wrong).size, 3);
});

test('local distractors: years with years, terms with terms of similar length', () => {
  const pool = ['1687', '1666', '1905', 'Newton', 'Leibniz', 'Euler', 'Gauss', 'The fundamental theorem of calculus'].map((t, i) => ({ id: 'p' + i, text: t, kind: answerKind(t) }));
  const years = localDistractors({ id: 'p0', question: 'Principia?', correct: '1687', kind: 'year' }, pool);
  assert.equal(years.length, 3);
  assert.ok(years.every((y) => /^\d{4}$/.test(y) && y !== '1687'));
  const terms = localDistractors({ id: 'p4', question: 'Co-inventor of calculus?', correct: 'Leibniz', kind: 'term' }, pool);
  assert.deepEqual(new Set(terms), new Set(['Newton', 'Euler', 'Gauss']));
});

test('toQuizItems: 3 wrong answers each, deterministic, skips what cannot be a question', () => {
  const cards = [
    { id: '1', type: 'basic', front: 'Who wrote the Principia?', back: 'Newton' },
    { id: '2', type: 'basic', front: 'Who invented the notation dy/dx?', back: 'Leibniz' },
    { id: '3', type: 'basic', front: 'Prince of mathematicians?', back: 'Gauss' },
    { id: '4', type: 'basic', front: 'Who introduced e?', back: 'Euler' },
    { id: '5', type: 'basic', front: '', back: 'Nothing' },
  ];
  const a = toQuizItems(cards, { limits: KAHOOT_LIMITS });
  const b = toQuizItems(cards, { limits: KAHOOT_LIMITS });
  assert.equal(a.length, 4);
  assert.deepEqual(a, b);
  for (const it of a) {
    assert.equal(it.wrong.length, 3);
    assert.ok(!it.wrong.includes(it.correct));
  }
  assert.equal(a.skipped.length, 1);
  assert.equal(a.skipped[0].reason, 'No question');
});

test('length limits: shortened at word boundaries, or skipped with a reason', () => {
  const long = 'Why '.concat('does this very long question keep going '.repeat(4), 'on?');
  const cards = [
    { id: '1', type: 'basic', front: long, back: 'x' },
    { id: '2', type: 'basic', front: 'What is ATP?', back: 'Adenosine triphosphate. It stores and carries energy in every living cell, from bacteria to people.' },
    { id: '3', type: 'basic', front: 'What does a ribosome do?', back: 'It reads messenger RNA and joins amino acids in the order the codons give, building a protein chain one by one' },
    { id: '4', type: 'basic', front: 'According to the video, what is the powerhouse of the cell (the organelle that makes most of the ATP during aerobic respiration in eukaryotic cells)?', back: 'Mitochondria' },
  ];
  const items = toQuizItems(cards, { distractors: 'none', limits: KAHOOT_LIMITS });
  const byId = Object.fromEntries(items.map((i) => [i.id, i]));
  assert.equal(byId[2].correct, 'Adenosine triphosphate');
  assert.equal(byId[4].question, 'According to the video, what is the powerhouse of the cell?');
  assert.ok(!byId[1] && !byId[3]);
  assert.deepEqual(items.skipped.map((s) => s.reason).sort(), ['Answer is over 75 characters', 'Question is over 120 characters']);
  for (const it of items) { assert.ok(it.question.length <= 120); assert.ok(it.correct.length <= 75); }
});

test('arrange: correct answer at a stable position among the options', () => {
  const it = { question: 'Q?', correct: 'A', wrong: ['B', 'C', 'D'] };
  const a = arrange(it);
  assert.equal(a.options.length, 4);
  assert.equal(a.options[a.correct], 'A');
  assert.deepEqual(arrange(it), a);
});

test('distractor prompt and schema', () => {
  const p = distractorPrompt([{ question: 'd/dx x³?', correct: '3x²', kind: 'formula' }]);
  assert.match(p, /exactly 3 wrong answers/);
  assert.match(p, /"correct":"3x²"/);
  assert.match(p, /formula/);
  assert.deepEqual(DISTRACTOR_SCHEMA.required, ['items']);
});

const CALC = [
  { id: 'a', type: 'basic', front: 'Find \\(\\lim_{x\\to 1}\\frac{x^2-1}{x-1}\\)', back: '\\(2\\)' },
  { id: 'b', type: 'basic', front: 'Who co-invented calculus?', back: 'Leibniz' },
];

test('AI distractors via the configured provider (mocked Gemini), cached on the card', async () => {
  const settings = mergeSettings(structuredClone(DEFAULTS), { provider: 'gemini', providers: { gemini: { apiKey: 'k' } } });
  const m = mockFetch(() => jsonRes({ candidates: [{ content: { parts: [{ text: JSON.stringify({ items: [
    { i: 1, wrong: ['1', '\\(0\\)', '2', '3'] }, // LaTeX cleaned, the correct answer dropped
    { i: 2, wrong: ['Newton', 'Euler', 'Gauss'] },
  ] }) }] }, finishReason: 'STOP' }] }));
  const cards = structuredClone(CALC);
  try {
    const res = await fetchAiDistractors(cards, { settings, limits: KAHOOT_LIMITS });
    assert.equal(res.error, null);
    assert.equal(res.got, 2);
    assert.equal(m.calls.length, 1);
    assert.match(m.calls[0].body.contents[0].parts[0].text, /Leibniz/);
    assert.deepEqual(cards[0].quiz.wrong, ['1', '0', '3']);
    const items = toQuizItems(cards, { distractors: 'ai', limits: KAHOOT_LIMITS });
    assert.deepEqual(items[1].wrong, ['Newton', 'Euler', 'Gauss']);
    assert.equal(items[1].from, 'ai');
    // Second export: cached, no new call.
    await fetchAiDistractors(cards, { settings, limits: KAHOOT_LIMITS });
    assert.equal(m.calls.length, 1);
  } finally { m.restore(); }
});

test('AI distractors: an error falls back to local ones; offline never calls', async () => {
  const cards = structuredClone(CALC);
  const provider = { generate: async () => { throw new Error('boom'); } };
  const res = await fetchAiDistractors(cards, { settings: { provider: 'gemini', providers: {} }, provider, limits: KAHOOT_LIMITS });
  assert.equal(res.error.message, 'boom');
  assert.ok(!cards[0].quiz);
  const items = toQuizItems(cards, { distractors: 'ai', limits: KAHOOT_LIMITS });
  assert.equal(items.find((i) => i.id === 'a').from, 'local');
  assert.equal(items.find((i) => i.id === 'a').wrong.length, 3);
  let called = false;
  await fetchAiDistractors(cards, { settings: { provider: 'offline' }, provider: { generate: async () => { called = true; } } });
  assert.equal(called, false);
});

test('AI distractors: a cache for an edited card is ignored', () => {
  const cards = [{ ...CALC[0], quiz: { wrong: ['5', '6', '8'], q: 'Old question', a: '2' } }];
  const items = toQuizItems(cards, { distractors: 'ai', limits: KAHOOT_LIMITS });
  assert.equal(items[0].from, 'local');
});
