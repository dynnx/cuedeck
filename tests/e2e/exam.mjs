// End-to-end test of test dates on the study page (lib/exam.js): set a date on a deck, see the
// countdown, readiness and the raised new-card limit, a final review of the weakest cards, and
// a review that is never scheduled past the day before the test.
// Usage: node tests/e2e/exam.mjs [--headed]   Screenshots: test-results/exam-*.png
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

const ctx = await chromium.launchPersistentContext(path.join(OUT, 'profile-exam-' + Date.now()), {
  channel: 'chromium', headless: !process.argv.includes('--headed'), viewport: { width: 1200, height: 900 },
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
});
await ctx.route('https://api.github.com/**', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '{"tag_name":"v0.0.1","assets":[]}' }));
const sw = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker', { timeout: 15000 });
const extId = sw.url().split('/')[2];
const base = `chrome-extension://${extId}/study/index.html`;

const st = await ctx.newPage();
const errs = [];
st.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
st.on('pageerror', (e) => errs.push('pageerror: ' + e.message));
await st.goto(base);
// 90 cards; the first five already studied: c0 shaky (missed 3 times), c1–c4 solid.
await st.evaluate(async () => {
  const { putSet } = await import('../lib/db.js');
  const DAY = 86400000, now = Date.now();
  await putSet({ id: 'ex-e2e', key: 'e2e:exam', source: { title: 'Biology unit 4', url: '', channel: 'Class' }, createdAt: now,
    cards: Array.from({ length: 90 }, (_, i) => ({ id: 'c' + i, type: 'basic', front: `Question ${i}?`, back: `Answer ${i}` })) });
  const reviews = {};
  reviews['c0|0'] = { state: 2, step: 0, due: now - 1000, s: 1.5, d: 8, reps: 6, lapses: 3, last: now - 4 * DAY, updated: now - 4 * DAY };
  for (let i = 1; i < 5; i++) reviews[`c${i}|0`] = { state: 2, step: 0, due: now + 40 * DAY, s: 80, d: 3, reps: 4, lapses: 0, last: now - DAY, updated: now - DAY };
  await chrome.storage.local.set({ 'study.reviews': reviews });
});
const shot = async (n) => { await st.waitForTimeout(300); return st.screenshot({ path: path.join(OUT, `exam-${n}.png`), fullPage: true }); };
const dayPlus = (n) => { const d = new Date(Date.now() - 4 * 3600e3); d.setDate(d.getDate() + n); return d.toLocaleDateString('en-CA'); };

await st.goto(base + '#deck=ex-e2e');
await st.locator('.exam-panel').waitFor({ timeout: 10000 });
check('E1 deck offers a test date', await st.locator('#exam-set').isVisible());
await shot('empty');
await st.locator('#exam-set').click();
await st.locator('#exam-day').fill(dayPlus(4));
await st.locator('.exam-pick .btn.primary').click();
await st.locator('.exam-ring').waitFor();
const head = await st.locator('.exam-head').innerText();
check('E2 countdown shows the days left', /Test in 4 days/.test(head), head.split('\n')[0]);
const pct = await st.locator('.exam-ring b').innerText();
check('E3 readiness is a percent', /^\d+%$/.test(pct) && +pct.slice(0, -1) > 0 && +pct.slice(0, -1) < 20, pct);
const lead = await st.locator('.exam-lead').innerText();
check('E4 85 unseen cards spread over 3 days: 29 a day', /85 cards not seen yet: 29 new a day/.test(lead), lead);
const today = await st.locator('.today-text .muted').innerText();
check('E5 today\'s limit rises for the test', /Up to 29 new/.test(today) && /for your test/.test(today), today);
const counts = await st.locator('.today .ct-new .ct-n').innerText();
check('E6 the queue offers 29 new cards', counts.trim() === '29', counts);
const due4 = await st.locator('.today .ct-review .ct-n').innerText();
check('E6b cards scheduled past the test are not due yet (4 days out)', due4.trim() === '1', due4);
check('E6c only shaky cards are listed as likely to slip', (await st.locator('.exam-weak li').count()) === 1);
const weak1 = await st.locator('.exam-weak li').first().innerText();
check('E7 weakest card first is the one missed 3 times', /Question 0\?/.test(weak1) && /3 misses/.test(weak1), weak1.replace(/\n/g, ' | '));
const stored = await st.evaluate(async () => (await chrome.storage.local.get('study.exams'))['study.exams']);
check('E8 the date is stored for sync', stored?.['ex-e2e']?.day === dayPlus(4));
await shot('set');

// Deck list badge
await st.goto(base + '#');
await st.locator('.exam-badge').waitFor({ timeout: 5000 });
check('E9 deck list shows the countdown', /Test in 4 days/.test(await st.locator('.exam-badge').innerText()));

// Final review: practice test of the weakest 20
await st.goto(base + '#deck=ex-e2e');
await st.locator('#exam-final').click();
await st.locator('#tt-n').waitFor({ timeout: 10000 });
const max = await st.locator('#tt-n').getAttribute('max');
check('E10 final review uses only the 20 weakest cards', max === '20', `max=${max}`);
check('E11 its title says so', /weakest cards/.test(await st.title()), await st.title());
await shot('final');

// A review is never due after the day before the test: answer the shaky card Easy.
await st.goto(base + '#study=ex-e2e');
await st.locator('.card-face, .face, #card').first().waitFor({ timeout: 10000 }).catch(() => {});
let found = false;
for (let i = 0; i < 40 && !found; i++) {
  const txt = await st.locator('main').innerText();
  if (/Question 0\?/.test(txt)) { found = true; break; }
  await st.keyboard.press('Space'); await st.waitForTimeout(120);
  await st.keyboard.press('3'); await st.waitForTimeout(150);
}
if (found) { await st.keyboard.press('Space'); await st.waitForTimeout(150); await st.keyboard.press('4'); await st.waitForTimeout(400); }
const due = await st.evaluate(async () => (await chrome.storage.local.get('study.reviews'))['study.reviews']['c0|0']);
const eve = await st.evaluate((d) => { const [y, m, dd] = d.split('-').map(Number); return new Date(y, m - 1, dd - 1, 4).getTime(); }, dayPlus(4));
check('E12 answered card is due no later than the day before the test', found && due.reps === 7 && due.due <= eve,
  found ? `due ${new Date(due.due).toString().slice(0, 21)} (eve ${new Date(eve).toString().slice(0, 21)})` : 'card not reached');

// The day before: every card scheduled past the test is due.
await st.goto(base + '#deck=ex-e2e');
await st.locator('.exam-head').waitFor();
await st.locator('.exam-actions .btn').first().click();
await st.locator('#exam-day').fill(dayPlus(1));
await st.locator('.exam-pick .btn.primary').click();
await st.locator('.exam-panel.soon').waitFor({ timeout: 5000 });
const dueEve = await st.locator('.today .ct-review .ct-n').innerText();
check('E12b test tomorrow: the four solid cards are due today too', +dueEve.trim() >= 4, dueEve);
check('E12c final review is the main button', await st.locator('#exam-final.primary').isVisible());
await shot('tomorrow');

// Remove the date
await st.goto(base + '#deck=ex-e2e');
await st.locator('.exam-head').waitFor();
await st.getByRole('button', { name: 'Remove the test date' }).click();
await st.locator('#exam-set').waitFor({ timeout: 5000 });
const after = await st.evaluate(async () => (await chrome.storage.local.get('study.exams'))['study.exams']['ex-e2e']);
check('E13 removing keeps a blank date so it syncs', after.day === '' && after.updated > 0);
check('E14 limit back to normal', /Up to 20 new/.test(await st.locator('.today-text .muted').innerText()));

check('E15 no page errors', errs.length === 0, errs.slice(0, 3).join(' | '));
await ctx.close();
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
