// End-to-end test of "Teach me" lessons (study/lesson.js): a mock OpenAI-compatible AI writes the
// lesson (first with a math mistake, which CueDeck catches and has fixed), then the player is
// driven on the study page and in practice. Voice is off so timing doesn't depend on the system's
// speech engine; the captions run on a timer instead.
// Usage: node tests/e2e/lesson.mjs [--headed]   Screenshots: test-results/lesson-*.png
import { chromium } from 'playwright';
import http from 'node:http';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const EXT = path.join(ROOT, 'extension');
const OUT = path.join(ROOT, 'test-results');
mkdirSync(OUT, { recursive: true });
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`); };

// ---- the mock AI
const none = { kind: 'none', title: '', x: '', y: '', expr: '', range: '', items: [] };
const sc = (o) => ({ kind: 'explain', title: '', say: '', show: '', steps: [], visual: none, question: '', choices: [], answer: '', why: '', ...o });
const lesson = (fixed) => ({
  title: 'Solving 2x + 3 = 11',
  scenes: [
    sc({ kind: 'hook', title: 'A mystery number', say: 'Double a number and add three, and you get eleven.', show: 'Rule: y = (x_1 + 3) / 2' }),
    sc({ kind: 'steps', title: 'Undo each step', say: 'Undo what was done, last thing first.', steps: [
      { show: '\\(2x + 3 = 11\\)', say: 'Start with the equation.' },
      { show: fixed ? '\\(2x = 8\\)' : '\\(2x = 9\\)', say: 'Take three from both sides.' },
      { show: '\\(x = 4\\)', say: 'Divide both sides by two.' },
    ] }),
    sc({ kind: 'visual', title: 'See it', say: 'The line reaches eleven at four.', visual: { kind: 'plot', title: '', x: '', y: '', expr: '2x+3', range: '0 to 6', items: [{ label: 'x = 4', value: '4', group: 'point' }] } }),
    sc({ kind: 'check', title: 'Your turn', say: 'Try this one.', question: 'Solve \\(3x = 12\\)', choices: ['3', '4', '9'], answer: '4', why: 'Twelve divided by three is four.' }),
    sc({ kind: 'recap', title: 'Remember', say: 'Undo operations in reverse order.', show: 'Undo in reverse' }),
  ],
});
const calls = { lesson: 0, repair: 0, problem: 0, tutor: 0 };
const llm = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    const j = JSON.parse(body || '{}');
    const sys = j.messages?.[0]?.content || '';
    const user = j.messages?.at(-1)?.content || '';
    let out;
    if (/animated explainer/.test(sys)) {
      if (/mistakes in its worked math/.test(user)) { calls.repair++; out = lesson(true); } else { calls.lesson++; out = lesson(false); }
    } else if (/practice problems/.test(sys)) { calls.problem++; out = { question: 'Solve \\(2x + 1 = 11\\)', answer: '5', steps: [{ show: '\\(2x = 10\\)', say: 'Subtract one.' }, { show: '\\(x = 5\\)', say: 'Halve it.' }] }; }
    else if (/patient tutor/.test(sys)) { calls.tutor++; out = { answer: 'Because whatever you do to one side, you do to the other, so it stays balanced.' }; }
    else out = { cards: [] };
    res.writeHead(200, { 'content-type': 'application/json', 'access-control-allow-origin': '*' });
    res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(out) }, finish_reason: 'stop' }] }));
  });
});
await new Promise((r) => llm.listen(0, '127.0.0.1', r));
const llmUrl = `http://127.0.0.1:${llm.address().port}/v1`;

const ctx = await chromium.launchPersistentContext(path.join(OUT, 'profile-lesson-' + Date.now()), {
  channel: 'chromium', headless: !process.argv.includes('--headed'), viewport: { width: 1280, height: 860 },
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
});
await ctx.route('https://api.github.com/**', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '{"tag_name":"v0.0.1","assets":[]}' }));
const sw = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker', { timeout: 15000 });
const extId = sw.url().split('/')[2];
const base = `chrome-extension://${extId}/study/index.html`;

const st = await ctx.newPage();
const errs = [];
st.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errs.push(m.text()); });
st.on('pageerror', (e) => errs.push('pageerror: ' + e.message));
await st.goto(base);
await st.evaluate(async (baseUrl) => {
  const { putSet } = await import('../lib/db.js');
  await putSet({ id: 'ls-e2e', key: 'e2e:lesson', source: { title: 'Algebra', url: '' }, createdAt: Date.now(), cards: [
    { id: 'm1', type: 'basic', front: 'Solve \\(2x + 3 = 11\\)', back: '\\(x = 4\\)' },
    { id: 'm2', type: 'basic', front: 'Capital of Peru?', back: 'Lima', wrong: ['Cusco', 'Quito'] },
    { id: 'm3', type: 'basic', front: 'Capital of Kenya?', back: 'Nairobi' },
  ] });
  const { settings = {} } = await chrome.storage.local.get('settings');
  settings.provider = 'openai';
  settings.providers = { ...(settings.providers || {}), openai: { preset: 'custom', baseUrl, apiKey: 'test', model: 'mock' } };
  settings.ui = { ...(settings.ui || {}), onboarded: true };
  await chrome.storage.local.set({ settings, lessonPrefs: { voice: false, captions: true, rate: 1.75, voiceName: '', voiceV: 2 } });
}, llmUrl);
const shot = async (n) => { await st.waitForTimeout(+process.env.SHOT_WAIT || 300); await st.screenshot({ path: path.join(OUT, `lesson-${n}.png`) }); };

// ---- 1. Study: reveal the card, press L
await st.goto(base + '#study=ls-e2e');
await st.reload();
await st.locator('.reveal').waitFor({ timeout: 10000 });
// Study order isn't fixed: get to the algebra card.
for (let i = 0; i < 3; i++) {
  if ((await st.locator('.face').first().innerText()).includes('2x')) break;
  await st.keyboard.press('Space'); await st.keyboard.press('3'); await st.waitForTimeout(300);
}
await st.keyboard.press('Space');
check('L1 a revealed card offers "Teach me"', (await st.locator('.teach-btn').count()) === 1);
await st.keyboard.press('l');
await st.locator('.l-scene.k-hook').waitFor({ timeout: 15000 });
check('L2 the lesson opens on its hook', (await st.locator('.l-title').innerText()).includes('mystery'));
check('L3 a math mistake is caught and the AI fixes it', calls.lesson === 1 && calls.repair === 1, JSON.stringify(calls));
await shot('hook');
await st.locator('.l-stage.k-steps .l-step.now').waitFor({ timeout: 20000 });
await st.waitForFunction(() => document.querySelectorAll('.l-step').length === 3, null, { timeout: 30000 });
const stepsText = await st.locator('.l-steps').evaluate((el) => el.textContent);
check('L4 worked steps appear one by one, the fixed step among them', stepsText.replace(/\s/g, '').includes('2x=8'), stepsText.replace(/\s+/g, ' ').slice(0, 80));
await shot('steps');
await st.locator('.l-visual svg.cd-viz').waitFor({ timeout: 20000 });
check('L5 the diagram scene draws a graph', (await st.locator('.l-visual svg path').count()) > 0);
await st.waitForTimeout(900);
await shot('visual');
await st.locator('.l-choice').first().waitFor({ timeout: 20000 });
await st.waitForTimeout(2800); // the prompt is read first
check('L6 the check question waits for an answer', (await st.locator('.l-btn.play[aria-label="Play"]').count()) === 1);
await shot('check');
await st.keyboard.press('2');
await st.locator('.l-verdict.ok').waitFor({ timeout: 5000 });
check('L7 the right choice is marked', (await st.locator('.l-choice.right').innerText()).includes('4'));
await st.locator('.l-end').waitFor({ timeout: 30000 });
check('L8 the lesson ends with replay, one like it and ask', (await st.locator('.l-end .btn').count()) >= 4);
await shot('end');

// ---- 2. One like it
await st.getByRole('button', { name: /Try one like it/ }).click();
await st.locator('.l-input').waitFor({ timeout: 10000 });
await st.locator('.l-input').fill('5');
await st.keyboard.press('Enter');
await st.locator('.l-problem .l-verdict.ok').waitFor({ timeout: 5000 });
await st.waitForFunction(() => document.querySelectorAll('.l-problem .l-step').length === 2, null, { timeout: 10000 });
check('L9 "one like it": a checked answer and the worked solution', calls.problem === 1);
await shot('one-like-it');

// ---- 3. The tutor
await st.getByRole('button', { name: /Ask$/ }).first().click();
await st.locator('.l-ask textarea').fill('Why do the same thing to both sides?');
await st.keyboard.press('Enter');
await st.locator('.l-chat .msg.ai', { hasText: 'balanced' }).waitFor({ timeout: 10000 });
check('L10 the tutor answers', calls.tutor === 1);
await shot('tutor');

// ---- 4. Close, open again: kept
await st.keyboard.press('Escape'); // closes the tutor
check('L11a Esc in the tutor closes the tutor only', (await st.locator('.l-side[hidden]').count()) === 1 && (await st.locator('.lesson').count()) === 1);
await st.keyboard.press('Escape'); // closes the lesson
check('L11 Esc closes the lesson', (await st.locator('.lesson').count()) === 0);
check('L12 Esc in the lesson did not leave studying', (await st.locator('.reveal, .rates').count()) > 0);
await st.keyboard.press('l');
await st.locator('.l-scene').waitFor({ timeout: 10000 });
check('L13 the lesson is kept: no second AI call', calls.lesson === 1, JSON.stringify(calls));
await st.keyboard.press('Escape');

// ---- 5. Practice: the Lessons mode, and Teach me this after a miss
await st.goto(base + '#deck=ls-e2e');
await st.locator('.practice-panel').waitFor({ timeout: 10000 });
check('L14 seven practice modes, Lessons among them', (await st.locator('.mode-tile').count()) === 7 && (await st.locator('.mt-lesson').count()) === 1);
await shot('deck');
await st.locator('.mt-lesson').click();
await st.locator('.lesson-row').first().waitFor();
check('L15 Lessons lists every card', (await st.locator('.lesson-row').count()) === 3);
await shot('mode');
await st.getByRole('button', { name: /Play all 3/ }).click();
await st.locator('.l-count').getByText('Lesson 1 of 3').waitFor({ timeout: 10000 });
check('L16 Play all queues the deck\'s lessons', true);
await st.keyboard.press('Escape');
await st.goto(base + '#practice=ls-e2e&mode=learn');
await st.locator('.opt').first().waitFor({ timeout: 10000 });
await st.getByRole('button', { name: 'Don\'t know' }).click();
await st.locator('.p-teach').waitFor({ timeout: 5000 });
check('L17 a miss in Learn offers "Teach me this"', true);
await shot('learn-miss');
await st.locator('.p-teach').click();
await st.locator('.l-scene').waitFor({ timeout: 15000 });
check('L18 it opens that card\'s lesson', (await st.locator('.lesson').count()) === 1);
await st.keyboard.press('Escape');

// ---- 5b. Opening a deck makes its lessons ahead of time (a local AI here)
await st.evaluate(async () => chrome.storage.local.set({ lessons: {} }));
await st.goto(base + '#deck=ls-e2e');
await st.reload();
let made = 0;
for (let i = 0; i < 60 && made < 3; i++) { await st.waitForTimeout(500); made = await st.evaluate(async () => Object.keys((await chrome.storage.local.get('lessons')).lessons || {}).length); }
check('L19a opening a deck makes its lessons ahead', made === 3, `${made} lessons made`);
await st.goto(base + '#study=ls-e2e');
await st.reload();
await st.locator('.reveal').waitFor({ timeout: 10000 });
await st.keyboard.press('Space');
const t0 = Date.now();
await st.keyboard.press('l');
await st.locator('.l-scene').waitFor({ timeout: 10000 });
check('L19b a lesson made ahead opens at once', Date.now() - t0 < 1500 && !(await st.locator('.l-status').innerText()).includes('Writing'), `${Date.now() - t0} ms`);
await st.keyboard.press('Escape');

// ---- 6. No AI: a lesson from the card alone
await st.evaluate(async () => { const { settings } = await chrome.storage.local.get('settings'); settings.provider = 'offline'; await chrome.storage.local.set({ settings, lessons: {} }); });
await st.goto(base + '#study=ls-e2e');
await st.reload();
await st.locator('.reveal').waitFor({ timeout: 10000 });
await st.keyboard.press('Space');
await st.keyboard.press('l');
await st.locator('.l-scene').waitFor({ timeout: 10000 });
check('L19 without AI, a lesson is made from the card', (await st.locator('.l-status').innerText()).includes('card alone'));
await shot('offline');
await st.keyboard.press('Escape');

check('L20 no page errors', !errs.length, errs.slice(0, 3).join(' | '));
await ctx.close();
llm.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
