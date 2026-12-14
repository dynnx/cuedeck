// CueDeck 1.3 part 3: generation quality (docs/PLAN-1.3-learning.md). Modes and detection,
// the "not a question" check, junk cleanup, duplicates across sections, the repair pass and
// the math check. No network: providers are mocked.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectMode, MODES, systemPrompt, userPrompt, repairPrompt } from '../extension/lib/prompts.js';
import { normalizeCard, isDuplicate, generateCards, repairCards, cleanEnds, runMode } from '../extension/lib/generate.js';
import { cardIssues, isStatement } from '../extension/lib/quality.js';
import { statementToCloze } from '../extension/lib/heuristic.js';
import { DEFAULTS, mergeSettings } from '../extension/lib/settings.js';
import * as visuals from '../extension/lib/visuals.js';

const hasMathCheck = typeof visuals.checkMathClaim === 'function';

function openaiSettings(gen = {}) {
  const s = mergeSettings(DEFAULTS, {});
  s.provider = 'openai';
  s.providers.openai = { preset: 'openai', baseUrl: 'https://mock.local/v1', apiKey: 'k', model: 'm' };
  Object.assign(s.gen, gen);
  return s;
}

function mockFetch(handler) {
  const orig = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    const body = init?.body ? JSON.parse(init.body) : null;
    calls.push({ url, body });
    return handler(url, body, calls.length);
  };
  return { calls, restore: () => { globalThis.fetch = orig; } };
}
const reply = (cards) => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ cards }) } }] }), { status: 200, headers: { 'content-type': 'application/json' } });
const userOf = (body) => body.messages.at(-1).content;
const isRepair = (body) => /Turn each card into a real question/.test(userOf(body));

// ---------- modes ----------
test('automatic mode is the default and picks math, language or standard', () => {
  assert.equal(DEFAULTS.gen.mode, 'auto');
  assert.equal(MODES.auto.label, 'Automatic');
  assert.equal(MODES.auto.hint, 'Picks the best style for the video');
  assert.equal(MODES.math.label, 'Math & problem solving');
  assert.equal(MODES.math.hint, 'Rules, worked problems and graphs, for math and science');
  assert.equal(detectMode({ title: 'Learn Calculus 1 From Scratch (Full Course)' }), 'math');
  assert.equal(detectMode({ title: '15 Minutes of Casual French Chat 💬 | Real-Life French Listening Practice' }), 'language');
  assert.equal(detectMode({ title: 'Easy Homemade Pasta in 20 Minutes', channel: 'Kitchen Basics',
    text: 'Add two cups of flour and three eggs to the bowl. Knead the dough for ten minutes until it is smooth, then rest it for half an hour. Roll it thin and cut it into ribbons. Boil the pasta in salted water for two minutes. '.repeat(5) }), 'standard');
  assert.equal(detectMode({ title: 'The French Revolution explained' }), 'standard');
  // A neutral title, but the transcript is full of math.
  assert.equal(detectMode({ title: 'Lecture 7', text: 'So the derivative of x squared is 2x, and the limit as x approaches 2 of f of x equals 4. Take the slope of the tangent line, plus the power rule, minus a constant, the integral of the function. '.repeat(6) }), 'math');
  // Captions in one language, cards wanted in another.
  assert.equal(detectMode({ title: 'Une journée à Paris', lang: 'fr', cardLanguage: 'English' }), 'language');
  assert.equal(detectMode({ title: 'Une journée à Paris', lang: 'fr', cardLanguage: 'auto' }), 'standard');
  // generateCards resolves "auto" once per run.
  assert.equal(runMode({ mode: 'auto' }, { meta: { title: 'Derivatives in 10 minutes' } }), 'math');
  assert.equal(runMode({ mode: 'deep' }, { meta: { title: 'Derivatives in 10 minutes' } }), 'deep');
});

test('math mode prompt teaches: worked problems, LaTeX, technique and misconception cards, double-checking', () => {
  const sys = systemPrompt({ mode: 'math', cardType: 'mixed' });
  assert.match(sys, /FOCUS: Math & problem solving/);
  assert.match(sys, /Worked-problem cards/);
  assert.match(sys, /steps as a short <ol> of 2–5 steps/);
  assert.match(sys, /"Which technique\?" cards/);
  assert.match(sys, /Misconception cards/);
  assert.match(sys, /Write ALL math in LaTeX \\\( … \\\)/);
  assert.match(sys, /skip that problem/);
  assert.match(sys, /hole at the point a limit approaches/);
  assert.doesNotMatch(sys, /AI-powered|Smart|Magic/i);
  // "auto" left unresolved still gives a sensible prompt.
  assert.match(systemPrompt({ mode: 'auto' }), /FOCUS: Automatic/);
});

test('later sections get the facts already covered with their answers', () => {
  const u = userPrompt({ chunkText: 'x', chunkIndex: 1, chunkCount: 2, covered: ['What is 0/0 called in a limit? → An indeterminate form'] });
  assert.match(u, /ALREADY COVERED.*question → answer/);
  assert.match(u, /→ An indeterminate form/);
});

// ---------- the "not a question" check ----------
test('statement check flags the owner\'s statement cards and leaves real questions alone', () => {
  const owner = [
    { type: 'basic', front: 'Calculus 1 is about approach, change, and accumulation.', back: 'These three ideas manifest as about 40 formulas you will use.' },
    { type: 'basic', front: 'The limit describes what a function approaches near a point.', back: 'It does not need the value at the point itself.' },
    { type: 'basic', front: 'Derivatives measure instantaneous rate of change', back: 'Like the speedometer reading at one moment.' },
    { type: 'reversed', front: 'A removable discontinuity is a hole in the graph', back: 'The limit exists but differs from the value' },
  ];
  for (const c of owner) assert.ok(cardIssues(c).some((i) => i.code === 'statement' && i.fix === 'fix'), c.front);
  const fine = [
    { type: 'basic', front: 'What are the three big ideas of Calculus 1?', back: 'Approach, change and accumulation' },
    { type: 'basic', front: 'Find \\( \\lim_{x \\to 2} \\frac{x^2-4}{x-2} \\)', back: '\\( 4 \\)' },
    { type: 'basic', front: 'Explain why 0/0 does not mean the limit is undefined', back: 'It is an indeterminate form: more work is needed.' },
    { type: 'basic', front: 'The derivative of \\( x^2 \\) is', back: '\\( 2x \\)' },
    { type: 'reversed', front: 'A discontinuity you can fill with one point', back: 'Removable' },
    { type: 'cloze', front: '{{c1::Calculus 1}} is about approach, change, and accumulation.', back: '' },
    { type: 'basic', front: 'Power rule', back: '\\( n x^{n-1} \\)' },
  ];
  for (const c of fine) assert.ok(!isStatement(c), c.front);
});

test('statements become clozes locally when the key term is clear', () => {
  assert.equal(statementToCloze({ front: 'Calculus 1 is about approach, change, and accumulation.', back: 'Loose text' }).front,
    '{{c1::Calculus 1}} is about approach, change, and accumulation.');
  assert.equal(statementToCloze({ front: 'A right angle is 90 degrees.', back: 'x' }).front, 'A right angle is {{c1::90 degrees}}.');
  assert.equal(statementToCloze({ front: 'The derivative of \\(x^2\\) is \\(2x\\).', back: 'x' }).front, 'The derivative of \\(x^2\\) is {{c1::\\(2x\\)}}.');
  assert.equal(statementToCloze({ front: 'The <b>chain rule</b> handles composite functions.', back: 'x' }).front, 'The {{c1::chain rule}} handles composite functions.');
  assert.equal(statementToCloze({ front: 'It is very important to practise every day.', back: 'x' }), null);
  assert.equal(statementToCloze({ front: 'Calculus is fun.', back: 'More text', extra: 'Old' }).extra, 'More text<br>Old');
});

// ---------- junk cleanup ----------
test('normalizeCard cleans junk: empty extras, "Extra:"/"Answer:" in back, stray quotes, bare-number reversed cards', () => {
  assert.equal(normalizeCard({ type: 'reversed', front: 'Indeterminate form', back: '0/0', extra: '0' }, null).extra, '');
  for (const x of ['none', 'N/A', '-', 'n/a']) assert.equal(normalizeCard({ type: 'basic', front: 'What is 0/0 in a limit?', back: 'An indeterminate form', extra: x }, null).extra, '', x);
  assert.equal(normalizeCard({ type: 'basic', front: 'What is 0/0 in a limit?', back: 'An indeterminate form', extra: 'An indeterminate form.' }, null).extra, '');
  const ans = normalizeCard({ type: 'basic', front: 'What does a derivative measure?', back: 'Answer: Instantaneous rate of change. Extra: like a speedometer reading', extra: '' }, null);
  assert.equal(ans.back, 'Instantaneous rate of change.');
  assert.equal(ans.extra, 'like a speedometer reading');
  assert.equal(normalizeCard({ type: 'basic', front: 'Which ideas does Calculus 1 cover?', back: 'Approach, change and accumulation.”，“' }, null).back, 'Approach, change and accumulation.');
  assert.equal(normalizeCard({ type: 'basic', front: 'What is a limit?"', back: 'The value a function approaches",' }, null).back, 'The value a function approaches');
  assert.equal(normalizeCard({ type: 'basic', front: '"What is a limit?"', back: 'x' }, null).front, 'What is a limit?');
  assert.equal(cleanEnds('He said "stop" twice'), 'He said "stop" twice');
  assert.equal(normalizeCard({ type: 'basic', front: 'Q?', back: 'A', hint: 'Think <i>approach</i>' }, null).hint, 'Think <i>approach</i>');
  // Reversed with a bare number on the back.
  const z = normalizeCard({ type: 'reversed', front: 'The limit of \\( x^2 \\) as x approaches 2 is', back: '4' }, null);
  assert.equal(z.type, 'cloze');
  assert.equal(z.front, 'The limit of \\( x^2 \\) as x approaches 2 is {{c1::4}}.');
  assert.equal(normalizeCard({ type: 'reversed', front: 'Number of formulas in Calculus 1', back: '40' }, null).type, 'basic');
  // Plain-text math becomes LaTeX.
  assert.match(normalizeCard({ type: 'basic', front: 'What is the derivative of x^4?', back: '4x^3' }, null).front, /\\\(x\^4\\\)/);
});

// ---------- duplicates ----------
test('near-duplicates are caught across types: four "0/0 is indeterminate" cards and twin clozes', () => {
  const pool = [{ type: 'basic', front: 'What do you call 0/0 when you evaluate a limit?', back: 'An indeterminate form' }];
  assert.ok(isDuplicate({ type: 'cloze', front: 'The expression {{c1::0/0}} is called an indeterminate form.', back: '' }, pool));
  assert.ok(isDuplicate({ type: 'basic', front: 'What kind of form is 0/0?', back: 'Indeterminate' }, pool));
  assert.ok(isDuplicate({ type: 'cloze', front: '0/0 is an {{c1::indeterminate}} form.', back: '' }, pool));
  const cloze = [{ type: 'cloze', front: 'A two-sided limit exists only when {{c1::both one-sided limits}} are equal.', back: '' }];
  assert.ok(isDuplicate({ type: 'cloze', front: 'A two-sided limit exists only when {{c1::both one-sided limits}} are equal.', back: '' }, cloze));
  assert.ok(isDuplicate({ type: 'cloze', front: 'A two-sided limit exists only when both {{c1::one-sided limits}} are equal', back: '' }, cloze));
  // Different facts stay.
  assert.ok(!isDuplicate({ type: 'basic', front: 'What do you get by substituting x = 2 into \\( \\frac{x^2-4}{x-2} \\)?', back: '0/0' }, pool));
  assert.ok(!isDuplicate({ type: 'basic', front: 'How many chromosomes do dogs have?', back: '78' }, [{ type: 'basic', front: 'How many chromosomes do humans have?', back: '46' }]));
  assert.ok(!isDuplicate({ type: 'cloze', front: 'Fact {{c1::2-3}} number 203', back: '' }, [{ type: 'cloze', front: 'Fact {{c1::2-2}} number 202', back: '' }]));
});

test('generateCards: the 0/0 card survives once across sections, the better one wins within a section', async () => {
  const segs = [];
  for (let t = 0; t < 1800; t += 5) segs.push({ start: t, end: t + 5, text: `At ${t} seconds the lecture talks about limits, indeterminate forms and the number ${t}.` });
  let calls = 0;
  const variants = [
    [{ type: 'basic', front: '0/0 is indeterminate', back: 'Indeterminate form', hint: '', extra: '', t: '', tags: [] },
     { type: 'basic', front: 'What kind of form is 0/0 in a limit?', back: 'An indeterminate form', hint: 'Not undefined', extra: '', t: '', tags: [] }],
    [{ type: 'cloze', front: 'The expression {{c1::0/0}} is called an indeterminate form.', back: '', hint: '', extra: '', t: '', tags: [] }],
    [{ type: 'basic', front: 'What do you call 0/0 when you evaluate a limit?', back: 'An indeterminate form', hint: '', extra: '', t: '', tags: [] }],
    [{ type: 'cloze', front: 'A two-sided limit exists only when {{c1::both one-sided limits}} are equal.', back: '', hint: '', extra: '', t: '', tags: [] },
     { type: 'cloze', front: 'A two-sided limit exists only when {{c1::both one-sided limits}} are equal.', back: '', hint: '', extra: '', t: '', tags: [] }],
  ];
  const m = mockFetch((url, body) => reply(variants[calls++ % variants.length]));
  try {
    const s = openaiSettings({ sectionMinutes: 5 });
    s.providers.openai.preset = 'ollama'; // one section at a time, so the order is fixed
    s.providers.openai.baseUrl = 'http://localhost:11434/v1';
    const out = await generateCards({ segs, meta: { title: 'Limits' }, settings: s });
    const zero = out.filter((c) => /0\/0/.test(c.front + c.back));
    assert.equal(zero.length, 1, zero.map((c) => c.front).join(' | '));
    assert.equal(zero[0].front, 'What kind of form is 0/0 in a limit?', 'the question with a hint beats the statement');
    assert.equal(out.filter((c) => /two-sided/.test(c.front)).length, 1);
    // Later sections were told the answer of what is covered.
    const later = m.calls.map((c) => userOf(c.body)).find((u) => /ALREADY COVERED/.test(u));
    assert.match(later, /0\/0 in a limit\? → An indeterminate form/);
  } finally { m.restore(); }
});

// ---------- repair pass ----------
test('generateCards: flagged cards go back in one repair call per section and are replaced', async () => {
  const segs = [];
  for (let t = 0; t < 120; t += 5) segs.push({ start: t, end: t + 5, text: `Calculus is about approach, change and accumulation, part ${t}.` });
  const first = [
    { type: 'basic', front: 'Calculus 1 is about approach, change, and accumulation.', back: 'These three ideas manifest as about 40 formulas.', hint: '', extra: '', t: '0:05', tags: [] },
    { type: 'basic', front: 'What does the speaker say a derivative measures?', back: 'Instantaneous rate of change', hint: '', extra: '', t: '0:10', tags: [] },
    { type: 'basic', front: 'What does an integral add up?', back: 'Accumulated change', hint: '', extra: '', t: '0:15', tags: [] },
  ];
  const fixed = [
    { type: 'basic', front: 'Which three ideas is Calculus 1 built on?', back: 'Approach, change and accumulation', hint: 'Three nouns', extra: '', t: '', tags: [] },
    { type: 'basic', front: 'What does a derivative measure?', back: 'Instantaneous rate of change', hint: '', extra: '', t: '', tags: [] },
  ];
  const m = mockFetch((url, body) => reply(isRepair(body) ? fixed : first));
  try {
    const out = await generateCards({ segs, meta: { title: 'Intro' }, settings: openaiSettings() });
    const repairs = m.calls.filter((c) => isRepair(c.body));
    assert.equal(repairs.length, 1, 'one repair call for the section');
    const u = userOf(repairs[0].body);
    assert.match(u, /Calculus 1 is about approach/);
    assert.match(u, /states a fact instead of asking/);
    assert.match(u, /Refers to the video/);
    assert.doesNotMatch(u, /What does an integral add up/, 'good cards are not sent');
    assert.deepEqual(out.map((c) => c.front), ['Which three ideas is Calculus 1 built on?', 'What does a derivative measure?', 'What does an integral add up?']);
    assert.equal(out[0].t, 5, 'the fixed card keeps the original timing');
    assert.ok(out.every((c) => !cardIssues(c).length));
  } finally { m.restore(); }
});

test('repair pass: a failed or slow call falls back to local clozes; cancelled runs skip it', async () => {
  const cards = [
    normalizeCard({ type: 'basic', front: 'Calculus 1 is about approach, change, and accumulation.', back: 'These three ideas manifest as about 40 formulas.' }, null),
    normalizeCard({ type: 'basic', front: 'What does an integral add up?', back: 'Accumulated change' }, null),
  ];
  const failing = { generate: async () => { throw new Error('model crashed'); } };
  const a = await repairCards(cards, { provider: failing, builtin: true });
  assert.equal(a[0].type, 'cloze');
  assert.equal(a[0].front, '{{c1::Calculus 1}} is about approach, change, and accumulation.');
  assert.match(a[0].extra, /40 formulas/);
  assert.equal(a[1], cards[1]);
  // Slow built-in model: the time limit ends the call.
  const slow = { generate: ({ signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })))) };
  const b = await repairCards(cards, { provider: slow, builtin: true, timeoutMs: 20 });
  assert.equal(b[0].type, 'cloze');
  // A cancelled run makes no call.
  let called = 0;
  const ac = new AbortController();
  ac.abort();
  const c = await repairCards(cards, { provider: { generate: async () => { called++; return '{"cards":[]}'; } }, signal: ac.signal });
  assert.equal(called, 0);
  assert.equal(c.length, 2);
  // At most 8 cards per call.
  let sent = 0;
  const many = Array.from({ length: 12 }, (_, i) => normalizeCard({ type: 'basic', front: `Topic ${i} is about something long enough here.`, back: `Detail ${i} that explains the statement above at length.` }, null));
  await repairCards(many, { provider: { generate: async ({ user }) => { sent = (user.match(/^\d+\. \{/gm) || []).length; return '{"cards":[]}'; } } });
  assert.equal(sent, 8);
  assert.match(repairPrompt([{ card: cards[0], problems: ['x'] }]), /real question with a short answer, or into a cloze/);
});

test('repair pass with a split: replacements inherit timing from the closest flagged card', async () => {
  const a = { ...normalizeCard({ type: 'basic', front: 'Limits describe approach and derivatives describe change.', back: 'Two of the three big ideas of the course.' }, null), t: 30 };
  const provider = { generate: async () => JSON.stringify({ cards: [
    { type: 'basic', front: 'What do limits describe?', back: 'Approach', hint: '', extra: '', t: '', tags: [] },
    { type: 'basic', front: 'What do derivatives describe?', back: 'Change', hint: '', extra: '', t: '', tags: [] },
  ] }) };
  const out = await repairCards([a], { provider });
  assert.deepEqual(out.map((c) => c.front), ['What do limits describe?', 'What do derivatives describe?']);
  assert.ok(out.every((c) => c.t === 30));
});

// ---------- wrong math ----------
test('math check: a wrong limit is flagged; built-in AI drops it', { skip: hasMathCheck ? false : 'visuals.checkMathClaim not there yet' }, async () => {
  const wrong = normalizeCard({ type: 'basic', front: 'What is \\( \\lim_{x \\to 2} \\frac{x^2-4}{x-2} \\)?', back: '\\( 2 \\)' }, null);
  const right = normalizeCard({ type: 'basic', front: 'What is \\( \\lim_{x \\to 3} \\frac{x^2-9}{x-3} \\)?', back: '\\( 6 \\)' }, null);
  const issue = cardIssues(wrong).find((i) => i.code === 'math');
  assert.ok(issue, 'flagged');
  assert.match(issue.text, /^This answer may be wrong: /);
  assert.equal(issue.fix, 'fix');
  assert.ok(!cardIssues(right).some((i) => i.code === 'math'));
  const kept = await repairCards([wrong, right], { provider: { generate: async () => '{"cards":[]}' }, builtin: true });
  assert.deepEqual(kept, [right]);
  // A capable provider gets the card with the detail, to fix it.
  let user = '';
  await repairCards([wrong], { provider: { generate: async (o) => { user = o.user; return '{"cards":[]}'; } } });
  assert.match(user, /This answer may be wrong: The limit of .* is 4, not 2/);
});

test('Chrome built-in: the repair call runs on the same model; a failure turns statements into clozes', async () => {
  const prompts = [];
  globalThis.LanguageModel = {
    availability: async () => 'available',
    create: async () => {
      const session = {
        contextWindow: 6000, contextUsage: 200,
        measureContextUsage: async (t) => Math.ceil(t.length / 4),
        clone: async () => session,
        prompt: async (text) => {
          prompts.push(text);
          if (/Turn each card into a real question/.test(text)) throw new Error('The model crashed');
          return JSON.stringify({ cards: [{ type: 'basic', front: 'Osmosis is the movement of water across a membrane.', back: 'It happens from low to high solute concentration, without energy.', hint: '', extra: '', t: '0:05', tags: [] }] });
        },
        destroy() {},
      };
      return session;
    },
  };
  try {
    const s = mergeSettings(DEFAULTS, {});
    s.provider = 'builtin';
    const out = await generateCards({ segs: [{ start: 0, end: 10, text: 'Osmosis is the movement of water across a membrane from low to high solute concentration.' }], meta: { title: 'Cells' }, settings: s });
    // One repair call (the provider retries once without the JSON constraint after an error).
    assert.ok(prompts.filter((p) => /Turn each card/.test(p)).length >= 1);
    assert.equal(out.length, 1);
    assert.equal(out[0].type, 'cloze');
    assert.equal(out[0].front, '{{c1::Osmosis}} is the movement of water across a membrane.');
    assert.equal(out.mode, 'standard');
  } finally { delete globalThis.LanguageModel; }
});

test('working in the note: arithmetic that does not add up, or ends away from the answer, is flagged', async () => {
  const { arithmeticProblem, missingWorking, cardIssues } = await import('../extension/lib/quality.js');
  const q = 'What is the acceleration of a spaceship that can accelerate from 8,000 m/s to 19,000 m/s in 25 seconds?';
  const steps = (r) => `<ol><li>\\( a = \\frac{v_f - v_i}{t} \\)</li><li>\\( a = \\frac{19{,}000 - 8000}{25} = \\frac{11000}{25} \\)</li><li>\\( a = ${r}\\ \\text{m/s}^2 \\)</li></ol>`;
  const card = (back, extra, front = q) => ({ type: 'basic', front, back, extra });
  assert.equal(arithmeticProblem(card('440 \\( m/s^2 \\)', steps(440))), '');
  assert.match(arithmeticProblem(card('700 m/s²', steps(440))), /ends at 440, but the answer says 700/);
  assert.match(arithmeticProblem(card('700 m/s²', '\\( a = \\frac{19000 - 8000}{25} = 700 \\) m/s²')), /\(19000-8000\)\/25 comes to 440, not 700/);
  // Rounding, algebra, money and plain facts pass.
  assert.equal(arithmeticProblem(card('19.6 cm²', '\\( A = \\pi r^2 = \\pi \\times 2.5^2 \\approx 19.6 \\) cm²', 'Area of a circle of radius 2.5 cm?')), '');
  assert.equal(arithmeticProblem(card('x = 3', '<ol><li>2x + 1 = 7</li><li>2x = 6</li><li>x = 3</li></ol>', 'Solve 2x + 1 = 7')), '');
  assert.equal(arithmeticProblem(card('$30', '\\( 40 \\times 0.25 = 10 \\), \\( 40 - 10 = 30 \\)', 'A $40 shirt is 25% off. Price?')), '');
  // The screenshot card: a calculated answer whose note is a restatement, not the working.
  const bare = card('700 \\( m/s^2 \\)', "The spaceship's acceleration is a constant rate of change of velocity.");
  assert.equal(missingWorking(bare), true);
  assert.deepEqual(cardIssues(bare).map((i) => i.code), ['steps']);
  assert.equal(missingWorking(card('1945', 'Germany surrendered in May.', 'When did WW2 end?')), false);
  assert.deepEqual(cardIssues(card('700 m/s²', steps(440))).map((i) => [i.code, i.fix]), [['math', 'steps']]);
});

test('every calculated answer comes out with its working, without clicking "Show the working"', async () => {
  const q = 'A spaceship goes from 8,000 m/s to 19,000 m/s in 25 seconds. What is its acceleration?';
  const bare = { type: 'basic', front: q, back: '440 m/s²', hint: '', extra: 'Acceleration is how fast velocity changes.', t: '0:10', tags: [] };
  const steps = (r) => `<ol><li>\\( a = \\frac{v_f - v_i}{t} \\)</li><li>\\( a = \\frac{19000 - 8000}{25} = \\frac{11000}{25} \\)</li><li>\\( a = ${r}\\ \\text{m/s}^2 \\)</li></ol>`;
  const run = async ({ working, gen = {} }) => {
    const asked = [];
    const m = mockFetch((url, body) => {
      const u = userOf(body);
      if (/Work the answer out again step by step/.test(u)) { asked.push('steps'); return reply([{ ...bare, extra: working }]); }
      if (isRepair(body) || /Fix these cards/i.test(u)) { asked.push('repair'); return reply([bare]); } // the repair forgets it again
      asked.push('cards');
      return reply([bare]);
    });
    try {
      const cards = await generateCards({ segs: [{ start: 0, end: 60, text: `${q} It speeds up by 11,000 m/s over 25 seconds.` }], settings: openaiSettings(gen) });
      return { cards, asked };
    } finally { m.restore(); }
  };
  const good = await run({ working: steps(440) });
  assert.equal(good.cards.length, 1);
  assert.match(good.cards[0].extra, /<ol>/);
  assert.match(good.cards[0].extra, /440/);
  assert.match(good.cards[0].back, /^440/);
  assert.ok(good.asked.includes('steps'), JSON.stringify(good.asked));
  // Working that ends away from the answer is not put on the card: it stays flagged instead.
  const bad = await run({ working: steps(700) });
  assert.equal(bad.cards[0].extra, bare.extra);
  // "Add a short explanation" off: the working is still written for a calculated answer.
  const off = await run({ working: steps(440), gen: { includeExtra: false } });
  assert.match(off.cards[0].extra, /<ol>/);
  assert.match(systemPrompt({ includeExtra: false }), /except on a calculated answer: there it holds the working/);
});

test('working in the note: scientific notation, percents and mixed units are read as written', async () => {
  const { arithmeticProblem, missingWorking, cardIssues } = await import('../extension/lib/quality.js');
  const card = (back, extra, front = 'Light has frequency 5 × 10^14 Hz and wavelength 6 × 10^-7 m. What is its speed?') => ({ type: 'basic', front, back, extra });
  // "3 × 10^8 m/s" is 300 000 000, not 3.
  const light = '\\( c = f\\lambda = 5 \\times 10^{14} \\times 6 \\times 10^{-7} = 3 \\times 10^{8}\\ \\text{m/s} \\)';
  assert.equal(arithmeticProblem(card('3 × 10^8 m/s', light)), '');
  assert.deepEqual(cardIssues(card('3 × 10^8 m/s', light)).map((i) => i.code), []);
  assert.match(arithmeticProblem(card('3 × 10^7 m/s', light)), /ends at 300000000, but the answer says 30000000/);
  // A rounded mantissa is rounding, not a mistake.
  const sun = 'M = 4 × 9.87 × (1.496 × 10^11)^3 / (6.674 × 10^-11 × (3.156 × 10^7)^2) = 1.99 × 10^30 kg';
  assert.equal(arithmeticProblem(card('1.99 × 10^30 kg', sun, 'Mass of the sun from r = 1.496 × 10^11 m and T = 3.156 × 10^7 s?')), '');
  // A percent equals its fraction.
  const pass = 'What percent of 60 students passed if 15 did?';
  assert.equal(arithmeticProblem(card('25%', 'Fraction = 15/60 = 0.25 = 25%', pass)), '');
  assert.equal(arithmeticProblem(card('25%', '<ol><li>Percent = 15/60 × 100</li><li>Percent = 25</li></ol>', pass)), '');
  assert.match(arithmeticProblem(card('25%', 'Fraction = 15/60 = 0.35 = 35%', pass)), /15\/60 comes to 0.25, not 0.35/);
  // "2 h 30 min" is not 2 of something.
  assert.equal(arithmeticProblem(card('2 h 30 min', 't = 150/60 = 2.5 h', 'A 150 km trip at 60 km/h takes how long?')), '');
  // A year between years is a date, not a calculation; years worked out from numbers still are.
  assert.equal(missingWorking(card('1944', '', 'Which year between 1939 and 1945 saw D-Day?')), false);
  assert.equal(missingWorking(card('2045', '', 'A town of 2000 people in 2020 doubles every 25 years. In which year does it reach 4000?')), true);
});

test('working added afterwards: a new answer is taken only when it is a number the working ends at', async () => {
  const { addWorking } = await import('../extension/lib/generate.js');
  const front = 'A spaceship goes from 8,000 m/s to 19,000 m/s in 25 seconds. What is its acceleration?';
  const card = { id: 'a', type: 'basic', front, back: '440 m/s²', hint: '', extra: 'Acceleration is how fast velocity changes.', t: 10, tags: [] };
  const steps = (r) => `<ol><li>\\( a = \\frac{19000 - 8000}{25} \\)</li><li>\\( a = ${r}\\ \\text{m/s}^2 \\)</li></ol>`;
  const withReply = async (back, extra, from = card) => {
    const provider = { generate: async () => JSON.stringify({ cards: [{ type: 'basic', front, back, hint: '', extra, t: '0:10', tags: [] }] }) };
    return (await addWorking([from], { provider, system: 'S' }))[0];
  };
  // The working, with the answer kept.
  assert.match((await withReply('440 m/s²', steps(440))).extra, /<ol>/);
  // A sentence in place of the answer can't be checked against the working: the card stays as it was.
  const prose = await withReply('The acceleration works out at 700 m/s², as the steps show.', steps(700));
  assert.deepEqual([prose.back, prose.extra], [card.back, card.extra]);
  // A corrected number whose working ends there is taken.
  const fixed = await withReply('440 m/s²', steps(440), { ...card, back: '700 m/s²' });
  assert.match(fixed.back, /^440 /);
  assert.match(fixed.extra, /<ol>/);
});

test('notes turned off: a calculated answer still gets its working (the prompt and the repair agree)', async () => {
  const front = 'A spaceship goes from 8,000 m/s to 19,000 m/s in 25 seconds. What is its acceleration?';
  const working = '<ol><li>\\( a = \\frac{19000 - 8000}{25} \\)</li><li>\\( a = 440\\ \\text{m/s}^2 \\)</li></ol>';
  const settings = openaiSettings({ includeExtra: false, mode: 'standard' });
  assert.match(systemPrompt(settings.gen), /Leave "extra" empty, except on a calculated answer: there it holds the working/);
  let repairUser = '';
  const m = mockFetch((url, body) => {
    if (isRepair(body)) {
      repairUser = userOf(body);
      return reply([{ type: 'basic', front, back: '440 m/s²', hint: '', extra: working, t: '0:10', tags: [] }]);
    }
    return reply([{ type: 'basic', front, back: '440 m/s²', hint: '', extra: '', t: '0:10', tags: [] }]);
  });
  try {
    const segs = [{ start: 0, end: 60, text: 'A spaceship speeds up from 8,000 to 19,000 metres per second in 25 seconds, so its acceleration is 440 metres per second squared.' }];
    const out = await generateCards({ segs, settings });
    assert.match(repairUser, /doesn't show how/, 'the missing working goes to the repair call');
    assert.equal(out.length, 1);
    assert.match(out[0].extra, /<ol>/);
    assert.ok(!cardIssues(out[0]).some((i) => i.code === 'steps'));
  } finally { m.restore(); }
});

test('working added afterwards: Chrome built-in AI has a per-section budget; services do not', async () => {
  const { addWorking } = await import('../extension/lib/generate.js');
  const { missingWorking } = await import('../extension/lib/quality.js');
  const cards = Array.from({ length: 10 }, (_, i) => {
    const d = 100 + i * 20;
    return { id: `c${i}`, type: 'basic', front: `A car drives ${d} km in 2 hours. What is its average speed?`, back: `${d / 2} km/h`, hint: '', extra: '', t: i * 10, tags: [] };
  });
  assert.ok(cards.every((c) => missingWorking(c)), 'every card is missing its working');
  const answering = () => {
    const p = { calls: 0, generate: async ({ user }) => {
      p.calls++;
      const d = Number(/drives (\d+) km/.exec(user)[1]);
      return JSON.stringify({ cards: [{ type: 'basic', front: 'x', back: `${d / 2} km/h`, hint: '', extra: `<ol><li>\\( v = \\frac{${d}}{2} \\)</li><li>\\( v = ${d / 2}\\ \\text{km/h} \\)</li></ol>`, t: '', tags: [] }] });
    } };
    return p;
  };
  // Built-in: a few cards only (one at a time on a slow model); the rest keep their button.
  const nano = answering();
  const a = await addWorking(cards, { provider: nano, builtin: true, system: 'S' });
  assert.equal(nano.calls, 4);
  assert.equal(a.filter((c) => /<ol>/.test(c.extra)).length, 4);
  // Services: every card (up to 16).
  const cloud = answering();
  const b = await addWorking(cards, { provider: cloud, system: 'S' });
  assert.equal(cloud.calls, 10);
  assert.ok(b.every((c) => /<ol>/.test(c.extra)));
  // A model that never answers: the whole pass ends when the section's budget runs out,
  // not after 20 s per card.
  let calls = 0;
  const stuck = { generate: ({ signal }) => { calls++; return new Promise((_, reject) => signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })))); } };
  // A timer may fire a moment before the clock reaches its time: hold the clock just short of it.
  const t0 = Date.now(), now = Date.now;
  Date.now = () => Math.min(now(), t0 + 79);
  let c;
  try { c = await addWorking(cards, { provider: stuck, builtin: true, system: 'S', budgetMs: 80 }); } finally { Date.now = now; }
  assert.ok(Date.now() - t0 < 1000, `took ${Date.now() - t0} ms`);
  assert.equal(calls, 1, 'no new call starts once the budget is spent');
  assert.deepEqual(c, cards);
});
