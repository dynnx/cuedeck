// End-to-end test of importing cards in the side panel (sidepanel/import-view.js): a Quizlet set
// read from an open Quizlet tab, Quizlet's pasted export, a kahoot by link, and a Blooket CSV.
// Quizlet and Kahoot are answered locally (ctx.route), so the test never reaches those sites.
// Usage: node tests/e2e/import.mjs [--headed]   Screenshots: test-results/import-*.png
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const EXT = path.join(ROOT, 'extension');
const OUT = path.join(ROOT, 'test-results');
mkdirSync(OUT, { recursive: true });
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`); };

const ctx = await chromium.launchPersistentContext(path.join(OUT, 'profile-import-' + Date.now()), {
  channel: 'chromium', headless: !process.argv.includes('--headed'), viewport: { width: 1200, height: 860 },
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
});
await ctx.route('https://api.github.com/**', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '{"tag_name":"v0.0.1","assets":[]}' }));

// A Quizlet set page as Next.js serves it: the set in __NEXT_DATA__'s dehydrated Redux state.
const studiable = { studiableItems: [
  { rank: 0, cardSides: [{ label: 'word', media: [{ type: 1, plainText: 'Chlorophyll' }] }, { label: 'definition', media: [{ type: 1, plainText: 'Green pigment that absorbs light' }] }] },
  { rank: 1, cardSides: [{ label: 'word', media: [{ type: 1, plainText: 'Stomata' }] }, { label: 'definition', media: [{ type: 1, plainText: 'Pores where gases enter and leave' }] }] },
  { rank: 2, cardSides: [{ label: 'word', media: [{ type: 1, plainText: 'Glucose' }] }, { label: 'definition', media: [{ type: 1, plainText: 'Sugar made by photosynthesis' }] }] },
] };
const next = { props: { pageProps: { dehydratedReduxStateKey: JSON.stringify({ setPage: { set: { title: 'Leaf parts', numTerms: 3 } }, studyModesCommon: { studiableData: studiable } }) } } };
const QUIZLET_HTML = `<!doctype html><title>Leaf parts Flashcards | Quizlet</title><h1>Leaf parts</h1><script id="__NEXT_DATA__" type="application/json">${JSON.stringify(next).replace(/</g, '\\u003c')}</script>`;
await ctx.route('https://quizlet.com/**', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: QUIZLET_HTML }));

const KID = '0f4c3b2a-1111-4222-8333-944455556666';
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const KAHOOT = { card: {}, kahoot: { title: 'Plant quiz', questions: [
  { type: 'quiz', question: 'Which gas do plants take in?', image: 'https://media.kahoot.it/diagram', imageMetadata: { origin: '' }, choices: [{ answer: 'Oxygen', correct: false }, { answer: 'Carbon dioxide', correct: true }, { answer: 'Helium', correct: false }, { answer: 'Neon', correct: false }] },
  { type: 'open_ended', question: 'What sugar is made?', choices: [{ answer: 'glucose', correct: true }, { answer: 'sugar', correct: true }] },
  { type: 'survey', question: 'Did you like it?', choices: [{ answer: 'Yes', correct: true }] },
] } };
let kahootAsked = '';
await ctx.route('https://create.kahoot.it/rest/kahoots/**', (r) => { kahootAsked = r.request().url(); r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(KAHOOT) }); });
await ctx.route('https://media.kahoot.it/**', (r) => r.fulfill({ status: 200, contentType: 'image/png', body: PNG }));

const sw = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker', { timeout: 15000 });
const extId = sw.url().split('/')[2];
const errs = [];

async function openPanel(url) {
  const page = await ctx.newPage();
  await page.goto(url);
  const tabId = await sw.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url === u)?.id, page.url());
  const panel = await ctx.newPage();
  panel.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) errs.push(m.text()); });
  panel.on('pageerror', (e) => errs.push('pageerror: ' + e.message));
  await panel.setViewportSize({ width: 400, height: 900 });
  await panel.goto(`chrome-extension://${extId}/sidepanel/index.html?tab=${tabId}`);
  await panel.evaluate(async () => { const { settings = {} } = await chrome.storage.local.get('settings'); settings.ui = { ...(settings.ui || {}), onboarded: true }; settings.provider = 'offline'; await chrome.storage.local.set({ settings }); });
  await panel.reload();
  return { page, panel };
}
const shot = async (p, n) => { await p.waitForTimeout(250); await p.screenshot({ path: path.join(OUT, `import-${n}.png`) }); };
const cardsNow = (panel) => panel.evaluate(() => window.cuedeck.set?.cards || []);

// ---- 1. Quizlet: from the open Quizlet tab, into a new deck
{
  const { panel } = await openPanel('https://quizlet.com/123456789/leaf-parts-flash-cards/');
  await panel.getByRole('button', { name: 'Import this set' }).click({ timeout: 15000 });
  await panel.getByText(/3 cards from "Leaf parts"/).waitFor({ timeout: 10000 });
  check('I1 on a Quizlet tab, Create offers the import and reads the set', true);
  await shot(panel, 'quizlet-tab');
  await panel.getByRole('button', { name: 'Import 3 cards' }).click();
  await panel.getByText(/Imported 3 cards/).waitFor({ timeout: 10000 });
  const set = await panel.evaluate(() => window.cuedeck.set);
  check('I2 it becomes a deck named after the set', set.source.title === 'Leaf parts' && set.key === 'quizlet:123456789' && set.cards.length === 3, `${set.source.title} · ${set.key} · ${set.cards.length}`);
  check('I3 term on the front, definition on the back', set.cards[0].front === 'Chlorophyll' && set.cards[0].back === 'Green pigment that absorbs light');
  await shot(panel, 'quizlet-deck');

  // ---- 2. into the open deck: Quizlet's pasted export; one duplicate left out
  await panel.getByRole('button', { name: 'Import', exact: true }).click();
  await panel.locator('.modal.imp').waitFor();
  check('I4 the open deck is offered as the place to put them', (await panel.locator('.modal.imp .seg-btn.on', { hasText: 'This deck' }).count()) === 1);
  await panel.locator('.modal.imp summary', { hasText: 'Paste' }).click().catch(() => {});
  await panel.locator('.modal.imp textarea').fill('Xylem\tCarries water up\nPhloem\tCarries sugar\nGlucose\tSugar made by photosynthesis');
  await panel.getByText(/3 cards/).first().waitFor();
  await panel.getByRole('button', { name: 'Import 3 cards' }).click();
  await panel.getByText(/Imported 2 cards \(1 already in the deck\)/).waitFor({ timeout: 10000 });
  check('I5 pasted Quizlet export adds to the open deck, duplicates left out', (await cardsNow(panel)).length === 5);
}

// ---- 3. Kahoot by link: wrong answers kept, poll skipped, picture downloaded
{
  const { panel } = await openPanel(`https://quizlet.com/999/other/`);
  await panel.evaluate(async () => (await import('./import-view.js')).openImport(window.cuedeck, { tab: 'kahoot' }));
  await panel.locator('.modal.imp input[type=text]').fill(`https://create.kahoot.it/details/plant-quiz/${KID}`);
  await panel.getByRole('button', { name: 'Get' }).click();
  await panel.getByText(/2 cards from "Plant quiz", with pictures/).waitFor({ timeout: 10000 });
  check('I6 Kahoot asked by its id', kahootAsked.includes(KID), kahootAsked);
  check('I7 the poll is skipped and said so', (await panel.getByText('1 question skipped').count()) === 1);
  await shot(panel, 'kahoot');
  await panel.locator('.modal.imp .seg-btn', { hasText: 'A new deck' }).click().catch(() => {});
  await panel.getByRole('button', { name: 'Import 2 cards' }).click();
  await panel.getByText(/Imported 2 cards/).waitFor({ timeout: 10000 });
  const c = await cardsNow(panel);
  const q1 = c.find((x) => /gas/.test(x.front));
  check('I8 Kahoot: right answer on the back, wrong ones kept, picture stored', q1?.back === 'Carbon dioxide' && q1.wrong?.length === 3 && /^data:image\/jpeg/.test(q1.image || '') && q1.imageSide === 'front');
  check('I9 Kahoot: type-answer keeps every accepted answer', c.some((x) => x.back === 'glucose; sugar'));
}

// ---- 4. A Blooket CSV file
{
  const { panel } = await openPanel('https://quizlet.com/555/x/');
  const csv = path.join(OUT, 'import-blooket.csv');
  writeFileSync(csv, '"Blooket\nImport Template",,,,,,,\nQuestion #,Question Text,Answer 1,Answer 2,"Answer 3\n(Optional)","Answer 4\n(Optional)","Time Limit (sec)\n(Max: 300 seconds)","Correct Answer(s)\n(Only include Answer #)"\n1,2+2?,3,4,5,,20,2\n2,Capital of Peru?,Lima,Quito,,,20,1\n');
  await panel.evaluate(async () => (await import('./import-view.js')).openImport(window.cuedeck, { tab: 'file' }));
  await panel.locator('#imp-file').setInputFiles(csv);
  await panel.getByText(/2 cards from "import-blooket"/).waitFor({ timeout: 10000 });
  await panel.getByRole('button', { name: 'Import 2 cards' }).click();
  await panel.getByText(/Imported 2 cards/).waitFor({ timeout: 10000 });
  const c = await cardsNow(panel);
  check('I10 Blooket CSV: question, right answer, wrong answers', c.some((x) => x.front === '2+2?' && x.back === '4' && x.wrong?.join() === '3,5'));
}

// ---- 5. the imported deck studies and practices
{
  const st = await ctx.newPage();
  st.on('pageerror', (e) => errs.push('study pageerror: ' + e.message));
  await st.goto(`chrome-extension://${extId}/study/index.html`);
  await st.getByText('Leaf parts').first().click();
  await st.locator('.practice-panel').waitFor();
  check('I11 the deck is on the study page with its source', (await st.getByText('Open on Quizlet').count()) === 1 || (await st.locator('.meta').innerText()).includes('Quizlet'));
  await st.screenshot({ path: path.join(OUT, 'import-study.png') });
}

check('I12 no page errors', !errs.length, errs.slice(0, 3).join(' | '));
await ctx.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
