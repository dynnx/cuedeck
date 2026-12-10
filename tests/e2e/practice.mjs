// End-to-end test of the practice modes on the study page (study/practice.js): loads the unpacked
// extension in Chromium, puts a deck in the library, and plays every mode by keyboard and mouse.
// Usage: node tests/e2e/practice.mjs [--headed]   Screenshots: test-results/practice-*.png
import { chromium } from 'playwright';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const EXT = path.join(ROOT, 'extension');
const OUT = path.join(ROOT, 'test-results');
mkdirSync(OUT, { recursive: true });
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`); };

const ctx = await chromium.launchPersistentContext(path.join(OUT, 'profile-practice-' + Date.now()), {
  channel: 'chromium', headless: !process.argv.includes('--headed'), viewport: { width: 1200, height: 860 },
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
});
await ctx.route('https://api.github.com/**', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '{"tag_name":"v0.0.1","assets":[]}' }));
const sw = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker', { timeout: 15000 });
const extId = sw.url().split('/')[2];
const base = `chrome-extension://${extId}/study/index.html`;

const CARDS = [
  ['Capital of France?', 'Paris'], ['Capital of Spain?', 'Madrid'], ['Capital of Italy?', 'Rome'], ['Capital of Germany?', 'Berlin'],
  ['Capital of Japan?', 'Tokyo'], ['Capital of Egypt?', 'Cairo'], ['Capital of Peru?', 'Lima'], ['Capital of Kenya?', 'Nairobi'],
];
const ANSWER = Object.fromEntries(CARDS);
const BY_ANSWER = Object.fromEntries(CARDS.map(([q, a]) => [a, q]));

const st = await ctx.newPage();
const errs = [];
st.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
st.on('pageerror', (e) => errs.push('pageerror: ' + e.message));
await st.goto(base);
await st.evaluate(async (cards) => {
  const { putSet } = await import('../lib/db.js');
  await putSet({ id: 'pr-e2e', key: 'e2e:practice', source: { title: 'World capitals', url: '', channel: 'Geo' }, createdAt: Date.now(),
    cards: [...cards.map(([front, back], i) => ({ id: 'c' + i, type: 'basic', front, back })),
      { id: 'cz', type: 'cloze', front: 'The {{c1::Nile}} flows through Cairo.', back: '' }] });
}, CARDS);

const prompt = async () => (await st.locator('.p-q').first().innerText()).trim();
const answerFor = (q) => ANSWER[q] || (q.includes('flows through') ? 'Nile' : BY_ANSWER[q]);
const shot = async (n) => { await st.waitForTimeout(350); return st.screenshot({ path: path.join(OUT, `practice-${n}.png`), fullPage: false }); };

// ---- deck page tiles
await st.goto(base + '#deck=pr-e2e');
await st.locator('.practice-panel').waitFor({ timeout: 10000 });
check('P1 deck page shows seven practice modes', (await st.locator('.mode-tile').count()) === 7);
await shot('deck');

// ---- Learn: answer every question right until all mastered
await st.locator('.mt-learn').click();
await st.locator('.p-q').waitFor();
check('P2 Learn starts with multiple choice', (await st.locator('.opt').count()) >= 2);
await shot('learn-mc');
let guard = 0, sawWritten = false, rounds = 0;
while (guard++ < 120) {
  if (await st.locator('.round-list, .done').count()) {
    rounds++;
    if (await st.getByText(/mastered all/).count()) break;
    await st.keyboard.press('Enter');
    await st.locator('.p-q').waitFor();
    continue;
  }
  const q = await prompt();
  const a = answerFor(q);
  if (await st.locator('.p-input').count()) {
    sawWritten = true;
    if (guard === 20) await shot('learn-written');
    await st.locator('.p-input').fill(a);
    await st.keyboard.press('Enter');
  } else {
    const opts = await st.locator('.opt span').allInnerTexts();
    const i = opts.findIndex((o) => o === a);
    await st.keyboard.press(String(i + 1));
  }
  await st.waitForTimeout(820);
}
check('P3 Learn reaches all mastered, with written questions', !!(await st.getByText(/mastered all 9/).count()) && sawWritten, `rounds ${rounds}`);
await shot('learn-done');

// ---- Learn: a wrong typed answer offers "I was right"; a typo is "almost"
await st.evaluate(async () => { const r = await chrome.storage.local.get('practice'); for (const k of Object.keys(r.practice.decks)) r.practice.decks[k].learn = Object.fromEntries(Object.keys(r.practice.decks[k].learn).map((id) => [id, 1])); await chrome.storage.local.set(r); });
await st.goto(base + '#practice=pr-e2e&mode=learn');
await st.reload();
await st.locator('.p-input').waitFor();
const q1 = await prompt();
await st.locator('.p-input').fill(answerFor(q1).slice(0, -1) + 'x' + answerFor(q1).slice(-1));
await st.keyboard.press('Enter');
await st.locator('.p-feedback').getByText(/Almost/).waitFor({ timeout: 3000 }).catch(() => {});
check('P4 a small typo counts as almost', !!(await st.locator('.p-feedback').getByText(/Almost/).count()));
await shot('learn-almost');
await st.keyboard.press('Enter');
await st.locator('.p-input').waitFor();
await st.locator('.p-input').fill('Atlantis');
await st.keyboard.press('Enter');
await st.getByRole('button', { name: 'I was right' }).waitFor({ timeout: 3000 });
check('P5 a wrong answer shows the right one and "I was right"', (await st.locator('.p-right').count()) > 0);
await shot('learn-wrong');

// ---- Flashcards: flip, sort, keep going
await st.goto(base + '#practice=pr-e2e&mode=flashcards');
await st.locator('.flash').waitFor();
const front = await st.locator('.flash .face').innerText();
await st.keyboard.press('Space');
const backSide = await st.locator('.flash .face').innerText();
check('P6 Space flips the card', backSide !== front && /Paris|Madrid|Rome|Berlin|Tokyo|Cairo|Lima|Nairobi|Nile/.test(backSide));
await shot('flash');
for (let i = 0; i < 9; i++) await st.keyboard.press(i < 3 ? '1' : '2');
check('P7 sorting ends the round with 3 still learning', !!(await st.getByText('Keep going with 3').count()));
await st.keyboard.press('Enter');
check('P8 the next round has the 3 cards', (await st.locator('.flash-tools').innerText()).includes('1 / 3'));
await st.keyboard.press('s');
check('P9 S stars a card', (await st.locator('.star-btn.on').count()) === 1);

// ---- Test: answer all right, 100%
await st.goto(base + '#practice=pr-e2e&mode=test');
await st.locator('#tt-n').waitFor();
await st.locator('#tt-n').fill('9');
await st.keyboard.press('Enter');
await st.locator('.test').waitFor();
await shot('test');
for (const fs of await st.locator('fieldset.tq').all()) {
  const q = (await fs.locator('.tq-prompt').innerText()).trim();
  const a = answerFor(q);
  if (await fs.locator('.tq-shown').count()) {
    const shown = (await fs.locator('.tq-shown').innerText()).replace(/^Answer\s*/, '').trim();
    await fs.getByText(shown === a ? 'True' : 'False', { exact: true }).click();
  } else {
    await fs.locator('.tq-opt', { hasText: new RegExp(`^[A-D]\\s*${a}$`) }).click();
  }
}
for (const w of await st.locator('div.tq:not(.tq-match)').all()) await w.locator('input').fill(answerFor((await w.locator('.tq-prompt').innerText()).trim()));
for (const m of await st.locator('.tq-match').all()) {
  const answers = await m.locator('.tq-answers li').allInnerTexts();
  for (const r of await m.locator('.tq-mrow').all()) {
    const a = answerFor((await r.locator('.tq-prompt').innerText()).trim());
    await r.locator('select').selectOption(String(answers.indexOf(a)));
  }
}
await st.getByRole('button', { name: 'Submit test' }).click();
await st.locator('.score').waitFor();
const pct = await st.locator('.score-ring b').innerText();
check('P10 a test answered right scores 100%', pct === '100%', pct);
await shot('test-results');

// ---- Match: clear the board
await st.goto(base + '#practice=pr-e2e&mode=match');
await st.keyboard.press('Enter');
await st.locator('.tile').first().waitFor();
await shot('match');
const tiles = await st.locator('.tile').all();
const texts = await Promise.all(tiles.map((t) => t.innerText()));
// One wrong pair first (penalty), then every right pair.
const firstPrompt = texts.findIndex((t) => answerFor(t) && ANSWER[t]);
const wrongIdx = texts.findIndex((t, i) => i !== firstPrompt && !ANSWER[t] && t !== ANSWER[texts[firstPrompt]]);
await tiles[firstPrompt].click(); await tiles[wrongIdx].click();
await st.waitForTimeout(480);
for (let i = 0; i < texts.length; i++) {
  if (!ANSWER[texts[i]] && !texts[i].includes('flows')) continue;
  const j = texts.findIndex((t) => t === answerFor(texts[i]));
  if (j < 0) continue;
  await tiles[i].click(); await tiles[j].click();
  await st.waitForTimeout(60);
}
await st.getByText(/first time|best/i).waitFor({ timeout: 5000 });
check('P11 Match ends with a time, wrong pair counted', !!(await st.getByText(/Includes 1s/).count()));
await shot('match-done');

// ---- Sprint: a few right answers build a streak
await st.goto(base + '#practice=pr-e2e&mode=sprint');
await st.keyboard.press('Enter');
await st.locator('.sprint-hud').waitFor();
for (let i = 0; i < 4; i++) {
  const q = await prompt();
  const opts = await st.locator('.opt span').allInnerTexts();
  await st.keyboard.press(String(opts.indexOf(answerFor(q)) + 1));
  await st.waitForTimeout(320);
}
const hud = await st.locator('.sprint-hud').innerText();
check('P12 Sprint: 4 in a row gives ×2 and points', /×2/.test(hud) && /Streak 4/.test(hud), hud.replace(/\s+/g, ' '));
await shot('sprint');

// ---- Write
await st.goto(base + '#practice=pr-e2e&mode=write');
await st.locator('.p-input').waitFor();
check('P13 Write asks typed answers', true);

// ---- back to the deck: figures show
await st.keyboard.press('Escape');
await st.locator('.practice-panel').waitFor();
const fig = await st.locator('.practice-panel').innerText();
// A Sprint left before the minute is up keeps no score.
check('P14 deck tiles show the best Match time, Learn progress and no Sprint score yet', /Best \d+\.\ds/.test(fig) && /\d+% learned/.test(fig) && /No score yet/.test(fig), fig.replace(/\s+/g, ' '));
await st.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
await shot('deck-dark');

check('P15 no page errors', !errs.length, errs.slice(0, 3).join(' | '));
await ctx.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
