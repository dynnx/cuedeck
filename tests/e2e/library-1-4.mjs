// End-to-end check of the 1.4 Library features in headless Chromium: rebuild in place, merging
// import, phone decks (export, move to library) and the "edited on your iPhone" toast.
// No network: the No-AI generator makes the cards; nothing talks to GitHub or Anki.
// Usage: node tests/e2e/library-1-4.mjs [--headed]
import { chromium } from 'playwright';
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const EXT = path.join(ROOT, 'extension');
const OUT = path.join(ROOT, 'test-results');
mkdirSync(OUT, { recursive: true });
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`); };

const userDir = path.join(OUT, 'profile-lib14-' + Date.now());
const ctx = await chromium.launchPersistentContext(userDir, {
  channel: 'chromium', headless: !process.argv.includes('--headed'), viewport: { width: 1200, height: 800 }, acceptDownloads: true,
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`],
});
const sw = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker', { timeout: 15000 });
const extId = sw.url().split('/')[2];
const errors = [];
// Stay offline: the update notice's release check gets a canned answer instead of GitHub.
await ctx.route('https://api.github.com/**', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ tag_name: 'v0.0.1', html_url: '', assets: [] }) }));
const seen = (loc) => loc.waitFor({ timeout: 4000 }).then(() => true, () => false);

const SENTENCES = [
  'Photosynthesis is the process plants use to turn light into chemical energy.',
  'Chlorophyll is the green pigment that absorbs red and blue light.',
  'The light reactions take place in the thylakoid membranes of the chloroplast.',
  'The Calvin cycle fixes carbon dioxide into sugar in the stroma.',
  'Oxygen is released as a by-product when water molecules are split.',
  'ATP and NADPH carry energy from the light reactions to the Calvin cycle.',
  'Stomata are small pores on leaves that let carbon dioxide in.',
  'C4 plants separate carbon fixation in space to reduce photorespiration.',
];

try {
  const panel = await ctx.newPage();
  panel.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  panel.on('requestfailed', (r) => errors.push('request failed: ' + r.url()));
  panel.on('response', (r) => { if (r.status() >= 400) errors.push(`${r.status()} ${r.url()}`); });
  panel.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  await panel.setViewportSize({ width: 400, height: 860 });
  await panel.goto(`chrome-extension://${extId}/sidepanel/index.html`);
  await panel.waitForSelector('#tabs');

  // Seed: No-AI settings, a video set whose cards came from its transcript, a cards-only set,
  // a phone deck as the last sync saw it, and progress on one card.
  const seeded = await panel.evaluate(async (sentences) => {
    const { settings: cur = {} } = await chrome.storage.local.get('settings');
    await chrome.storage.local.set({ settings: { ...cur, provider: 'offline', ui: { ...(cur.ui || {}), onboarded: true } } });
    const { loadSettings } = await import('../lib/settings.js');
    const { generateCards } = await import('../lib/generate.js');
    const { putSet } = await import('../lib/db.js');
    const segs = sentences.flatMap((s, i) => [{ start: i * 30, end: i * 30 + 14, text: s }, { start: i * 30 + 15, end: i * 30 + 29, text: s.replace(/\.$/, ', as the lecture explains.') }]);
    const settings = await loadSettings();
    const made = await generateCards({ segs, meta: { title: 'Photosynthesis', kind: 'youtube' }, settings, range: { from: null, to: null } });
    const cards = made.map((c, i) => ({ ...c, id: 'old-' + i }));
    await putSet({ id: 'set-video', key: 'yt:photo', source: { kind: 'youtube', title: 'Photosynthesis', url: 'https://www.youtube.com/watch?v=photo', videoId: 'photo' }, transcript: { segs, label: 'English', via: 'test', key: 'en', options: [] }, cards, createdAt: Date.now() - 1000 });
    await putSet({ id: 'set-cards', key: 'import:x', source: { kind: 'text', title: 'Cards only' }, cards: [{ id: 'k1', type: 'basic', front: 'Q', back: 'A', t: null }], createdAt: Date.now() - 2000 });
    await chrome.storage.local.set({
      syncPhoneDecks: [{ id: 'ios-calc', title: 'Calculus notes', deck: 'CueDeck::Calculus notes', origin: 'iphone', updated: Date.now() - 5000,
        source: { title: 'Calculus notes', url: '', videoId: '', channel: '', kind: 'pdf' },
        cards: [
          { id: 'ios-calc-1', type: 'basic', front: 'What is the derivative of x²?', back: '2x', hint: '', extra: '', context: '', t: null, tags: [], page: 2 },
          { id: 'ios-calc-2', type: 'basic', front: 'What is the limit of 1/x as x grows?', back: '0', hint: '', extra: '', context: '', t: null, tags: [], page: 3 },
          { id: 'ios-calc-3', type: 'basic', front: 'What is the integral of 2x?', back: 'x² + C', hint: '', extra: '', context: '', t: null, tags: [], page: 4 },
        ] }],
      'study.reviews': { 'old-0|0': { state: 2, step: 0, due: Date.now() + 86400000, s: 3, d: 5, reps: 2, lapses: 0, last: Date.now(), updated: Date.now() } },
    });
    return { cards: cards.length };
  }, SENTENCES);
  check('seed: a video set with cards from its transcript', seeded.cards >= 2, `${seeded.cards} cards`);
  await panel.reload();
  await panel.waitForSelector('#tabs');
  await panel.locator('.tab', { hasText: 'Library' }).click();
  await panel.waitForSelector('.librow');

  // ----- phone decks section
  const phone = panel.locator('.phone-decks');
  check('Library lists "On your iPhone" with the phone deck', await phone.isVisible() && (await phone.textContent()).includes('Calculus notes'));
  await panel.screenshot({ path: path.join(OUT, 'lib14-library.png') });

  // Export .apkg from a phone deck.
  await phone.locator('.icon-btn').first().click();
  const [dl] = await Promise.all([panel.waitForEvent('download', { timeout: 15000 }), panel.locator('.menu-item', { hasText: 'Anki package' }).click()]);
  check('phone deck exports to an Anki package', /Calculus notes\.apkg$/.test(dl.suggestedFilename()), dl.suggestedFilename());

  // ----- rebuild
  const videoRow = panel.locator('.liblist:not(.phone-decks) .librow', { hasText: 'Photosynthesis' });
  await videoRow.locator('.icon-btn').click();
  await panel.locator('.menu-item', { hasText: 'Rebuild cards' }).click();
  await panel.waitForSelector('.rebuild .rb-list', { timeout: 20000 });
  const summary = await panel.locator('.rb-summary').textContent();
  await panel.screenshot({ path: path.join(OUT, 'lib14-rebuild.png') });
  const before = await panel.evaluate(async () => (await (await import('../lib/db.js')).getSet('set-video')).cards.length);
  check('rebuild shows old and new; nothing changes before Keep new', /keep their study progress/.test(summary) && before === seeded.cards, summary);
  await panel.locator('.rebuild .btn.primary', { hasText: 'Keep new' }).click();
  await panel.waitForSelector('.rebuild', { state: 'detached' });
  const after = await panel.evaluate(async () => {
    const s = await (await import('../lib/db.js')).getSet('set-video');
    return { id: s.id, key: s.key, segs: s.transcript?.segs?.length, ids: s.cards.map((c) => c.id), rebuiltAt: !!s.rebuiltAt };
  });
  check('Keep new: same id, key and transcript; carried cards keep their ids (and so their progress)',
    after.id === 'set-video' && after.key === 'yt:photo' && after.segs === SENTENCES.length * 2 && after.ids.includes('old-0') && after.rebuiltAt, JSON.stringify(after));

  // A set with no transcript explains why it can't be rebuilt.
  await panel.locator('.librow', { hasText: 'Cards only' }).locator('.icon-btn').click();
  await panel.locator('.menu-item', { hasText: 'Rebuild cards' }).click();
  const why = await seen(panel.locator('.toast', { hasText: 'no saved transcript' }).first());
  check('a set without a transcript says why it can\'t be rebuilt', why);

  // ----- merging import
  const file = path.join(OUT, 'lib14-import.json');
  writeFileSync(file, JSON.stringify({ id: 'set-video', source: { kind: 'youtube', title: 'Photosynthesis' }, cards: [{ id: 'old-0', type: 'basic', front: 'Imported Q', back: 'Imported A', t: 0 }] }));
  const [chooser] = await Promise.all([panel.waitForEvent('filechooser'), panel.locator('button', { hasText: 'Import' }).click()]);
  await chooser.setFiles(file);
  const ask = panel.locator('.modal p');
  await ask.waitFor();
  const question = await ask.textContent();
  await panel.locator('.modal .btn.primary', { hasText: 'Replace' }).click();
  await panel.locator('.toast', { hasText: 'Replaced with 1 card' }).waitFor();
  const imported = await panel.evaluate(async () => { const s = await (await import('../lib/db.js')).getSet('set-video'); return { n: s.cards.length, segs: s.transcript?.segs?.length, front: s.cards[0].front }; });
  check('import asks before replacing, and keeps the transcript', /^Replace \d+ cards in "Photosynthesis" with 1 from the file\? The transcript is kept\.$/.test(question) && imported.n === 1 && imported.segs > 0 && imported.front === 'Imported Q', question);
  await panel.locator('.toast', { hasText: 'Replaced with 1 card' }).locator('button', { hasText: 'Undo' }).click();
  await panel.waitForTimeout(300);
  const undone = await panel.evaluate(async () => (await (await import('../lib/db.js')).getSet('set-video')).cards.length);
  check('Undo puts the cards back', undone === after.ids.length, `${undone} cards`);

  // ----- move a phone deck to the library
  await panel.locator('.phone-decks .icon-btn').first().click();
  await panel.locator('.menu-item', { hasText: 'Move to library' }).click();
  await panel.locator('.modal .btn.primary', { hasText: 'Move' }).click();
  await panel.locator('.toast', { hasText: 'Moved to your library' }).waitFor();
  const moved = await panel.evaluate(async () => {
    const s = await (await import('../lib/db.js')).getSet('mv-ios-calc');
    const { syncState = {}, syncPhoneDecks = [] } = await chrome.storage.local.get(['syncState', 'syncPhoneDecks']);
    return { ids: s?.cards.map((c) => c.id), tomb: !!syncState.tombstones?.['ios-calc'], left: syncPhoneDecks.length, section: !!document.querySelector('.phone-decks') };
  });
  check('Move to library: mv- set with the same card ids, ios- tombstone stored, gone from the phone section',
    moved.ids?.join() === 'ios-calc-1,ios-calc-2,ios-calc-3' && moved.tomb && moved.left === 0 && !moved.section, JSON.stringify(moved));

  // ----- edits applied by a sync elsewhere
  await panel.evaluate(async () => {
    const { syncState = {} } = await chrome.storage.local.get('syncState');
    await chrome.storage.local.set({ syncState: { ...syncState, lastEdited: { n: 2, at: Date.now(), sets: ['set-video'] } } });
  });
  check('"2 cards edited on your iPhone" shows after a sync applies edits', await seen(panel.locator('.toast', { hasText: '2 cards edited on your iPhone' })));

  check('no console errors in the panel', !errors.length, errors.slice(0, 3).join(' | '));
} catch (e) {
  check('run finished', false, e.stack || String(e));
} finally {
  await ctx.close();
  rmSync(userDir, { recursive: true, force: true });
}
const failed = results.filter((r) => !r.ok).length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
