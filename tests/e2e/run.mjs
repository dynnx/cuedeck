// End-to-end test: loads the unpacked extension in Chromium (headless), serves fixture
// pages, and fakes the AI (OpenAI-compatible) and AnkiConnect with local servers.
// Usage: node tests/e2e/run.mjs [--youtube] [--whisper] [--headed] [--only <section letters>]
import { chromium } from 'playwright';
import http from 'node:http';
import { readFileSync, statSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import JSZip from 'jszip';
import initSqlJs from 'sql.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const EXT = path.join(ROOT, 'extension');
const FIX = path.join(ROOT, 'tests/e2e/fixtures');
const OUT = path.join(ROOT, 'test-results');
mkdirSync(OUT, { recursive: true });
const args = new Set(process.argv.slice(2));
// --only ABI runs just those sections (for quick iteration); default: all.
const onlyArg = process.argv[process.argv.indexOf('--only') + 1];
const want = (k) => !process.argv.includes('--only') || (onlyArg || '').includes(k);
const results = [];
const check = (name, ok, detail = '') => { results.push({ name, ok, detail }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`); };

// ---------- fixture server (with Range support for video) ----------
const fixtures = http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p.startsWith('/subs/')) p = '/lecture.vtt';
  const file = path.join(FIX, p);
  let st;
  try { st = statSync(file); } catch { res.writeHead(404).end(); return; }
  const type = { '.html': 'text/html', '.vtt': 'text/vtt', '.mp4': 'video/mp4' }[path.extname(file)] || 'application/octet-stream';
  const range = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
  const data = readFileSync(file);
  const headers = { 'content-type': type, 'accept-ranges': 'bytes', 'access-control-allow-origin': '*' };
  if (range) {
    const a = +range[1], b = range[2] ? +range[2] : st.size - 1;
    res.writeHead(206, { ...headers, 'content-range': `bytes ${a}-${b}/${st.size}`, 'content-length': b - a + 1 });
    res.end(data.subarray(a, b + 1));
  } else {
    res.writeHead(200, { ...headers, 'content-length': st.size });
    res.end(data);
  }
});

// ---------- fake OpenAI-compatible API ----------
const llmCalls = [];
const llm = http.createServer((req, res) => {
  let body = '';
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'content-type': 'application/json' };
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    if (req.method === 'OPTIONS') { res.writeHead(204, cors).end(); return; }
    if (req.url.endsWith('/models')) { res.writeHead(200, cors).end(JSON.stringify({ data: [{ id: 'mock-small' }, { id: 'mock-large' }] })); return; }
    const j = JSON.parse(body || '{}');
    llmCalls.push(j);
    if (j.model === 'mock-slow') { setTimeout(() => respond(j), 2500); return; }
    respond(j);
  });
  function respond(j) {
    const last = j.messages?.at(-1)?.content || '';
    const user = Array.isArray(last) ? last.filter((p) => p.type === 'text').map((p) => p.text).join('\n') : last;
    // A scanned page sent as a picture (lib/pdf-ocr.js): its text, and one figure.
    if (/^Read this page\./.test(user)) {
      const page = { text: 'The Cell\nThe nucleus holds the cell\'s DNA and controls the cell.\n[Figure 1]\nMitochondria release energy from glucose during respiration.', figures: [{ box: [380, 250, 700, 750], description: 'Diagram of an animal cell, labels: A, nucleus' }] };
      res.writeHead(200, cors).end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(page) }, finish_reason: 'stop' }] }));
      return;
    }
    const system = j.messages?.[0]?.role === 'system' ? j.messages[0].content : '';
    const transcript = user.split('TRANSCRIPT:')[1] || user.split('PASSAGE:')[1] || user;
    const lines = transcript.split('\n').filter((l) => l.trim());
    const cards = lines.slice(0, 6).map((l, i) => {
      const t = (/\[(\d+:\d{2})\]/.exec(l) || [])[1] || '';
      const text = l.replace(/\[[^\]]*\]\s*/, '').trim();
      const word = (text.match(/\b[A-Z][a-z]{4,}\b/) || text.match(/\b[a-z]{7,}\b/) || ['it'])[0];
      return i % 2
        ? { type: 'cloze', front: text.replace(word, `{{c1::${word}}}`), back: '', extra: '', t, tags: ['biology'] }
        : { type: 'basic', front: `Card ${i}: what does the video say about ${word.toLowerCase()}?`, back: text.slice(0, 80), extra: 'From the lecture.', t, tags: ['biology'] };
    });
    // A document with pictures: the first card asks about the first one.
    const fig = /FIGURES/.test(system) && /\[Figure (\d+)/.exec(transcript);
    if (fig) cards.unshift({ type: 'basic', front: 'In the diagram of an animal cell, what is the structure labeled A?', back: 'The nucleus', extra: '', t: '', tags: ['biology'], figure: +fig[1] });
    if (/Return \{"ok": true\}/.test(user)) { res.writeHead(200, cors).end(JSON.stringify({ choices: [{ message: { content: '{"ok": true}' } }] })); return; }
    res.writeHead(200, cors).end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ cards }) }, finish_reason: 'stop' }] }));
  }
});

// ---------- fake AnkiConnect ----------
// Models: name -> { fields, css, templates: { name: { Front, Back } } }. "CueDeck Basic" starts as an
// older CueDeck note type (no Hint/Context/Clip, old styling) so the update path is exercised.
const STOCK = { Basic: ['Front', 'Back'], Cloze: ['Text', 'Back Extra'] };
const anki = { calls: [], notes: [], media: [], decks: new Set(['Default']), models: new Map([
  ['Basic', { fields: STOCK.Basic, css: '', templates: { 'Card 1': { Front: '{{Front}}', Back: '{{Back}}' } } }],
  ['Cloze', { fields: STOCK.Cloze, css: '', templates: { Cloze: { Front: '{{cloze:Text}}', Back: '{{cloze:Text}}' } } }],
  ['CueDeck Basic', { fields: ['Front', 'Back', 'Extra', 'Media', 'Source'], css: '/* cuedeck 1.0 */ .card {}', templates: { 'Card 1': { Front: '{{Front}}', Back: '{{FrontSide}}<hr id=answer>{{Back}}' } } }],
]) };
const ankiServer = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    const { action, params = {}, version } = JSON.parse(body || '{}');
    anki.calls.push({ action, origin: req.headers.origin, version, params });
    const model = (name) => anki.models.get(name);
    const fail = (error) => res.writeHead(200).end(JSON.stringify({ result: null, error }));
    let result = null;
    switch (action) {
      case 'requestPermission': result = { permission: 'granted', requireApikey: false, version: 6 }; break;
      case 'version': result = 6; break;
      case 'deckNames': result = [...anki.decks]; break;
      case 'createDeck': anki.decks.add(params.deck); result = 1; break;
      case 'modelNames': result = [...anki.models.keys()]; break;
      case 'modelFieldNames': if (!model(params.modelName)) return fail('model was not found: ' + params.modelName); result = [...model(params.modelName).fields]; break;
      case 'modelStyling': if (!model(params.modelName)) return fail('model was not found'); result = { css: model(params.modelName).css }; break;
      case 'modelTemplates': if (!model(params.modelName)) return fail('model was not found'); result = model(params.modelName).templates; break;
      case 'modelFieldAdd': {
        const m = model(params.modelName);
        if (!m) return fail('model was not found');
        if (m.fields.includes(params.fieldName)) return fail('field already exists');
        m.fields = [...m.fields]; m.fields.splice(params.index ?? m.fields.length, 0, params.fieldName); break;
      }
      case 'updateModelTemplates': {
        const m = model(params.model?.name);
        if (!m) return fail('model was not found');
        for (const [n, t] of Object.entries(params.model.templates || {})) { if (!m.templates[n]) return fail('template was not found: ' + n); m.templates[n] = { ...m.templates[n], ...t }; }
        break;
      }
      case 'updateModelStyling': if (!model(params.model?.name)) return fail('model was not found'); model(params.model.name).css = params.model.css; break;
      case 'createModel': anki.models.set(params.modelName, { fields: params.inOrderFields, css: params.css, templates: Object.fromEntries(params.cardTemplates.map((t) => [t.Name, { Front: t.Front, Back: t.Back }])) }); result = {}; break;
      case 'storeMediaFile': anki.media.push(params.filename); result = params.filename; break;
      case 'canAddNotesWithErrorDetail': result = params.notes.map((n) => anki.notes.some((x) => x.fields.Front === n.fields.Front && x.fields.Text === n.fields.Text) ? { canAdd: false, error: 'cannot create note because it is a duplicate' } : { canAdd: true }); break;
      case 'addNotes': result = params.notes.map((n) => { const m = model(n.modelName); if (m && Object.keys(n.fields).some((f) => !m.fields.includes(f))) return null; anki.notes.push(n); return anki.notes.length; }); break;
      case 'guiBrowse': result = []; break;
      default: return fail('unsupported action');
    }
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ result, error: null }));
  });
});

const listen = (srv) => new Promise((r) => srv.listen(0, '127.0.0.1', () => r(srv.address().port)));
const [fxPort, llmPort, ankiPort] = await Promise.all([listen(fixtures), listen(llm), listen(ankiServer)]);
const FX = `http://127.0.0.1:${fxPort}`;

// ---------- browser ----------
const userDir = path.join(OUT, 'profile-' + Date.now());
const ctx = await chromium.launchPersistentContext(userDir, {
  channel: 'chromium',
  headless: !args.has('--headed'),
  viewport: { width: 1200, height: 800 },
  acceptDownloads: true,
  args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, '--autoplay-policy=no-user-gesture-required', '--mute-audio'],
});
// The update notice asks GitHub for the latest release; answer locally so tests never reach GitHub.
await ctx.route('https://api.github.com/**', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ tag_name: 'v0.0.1', html_url: '', assets: [] }) }));
let sw = ctx.serviceWorkers()[0] || await ctx.waitForEvent('serviceworker', { timeout: 15000 });
const extId = sw.url().split('/')[2];
check('extension loads (service worker running)', !!extId, extId);

const consoleErrors = [];
async function openPanel(tabUrl, { settings } = {}) {
  const page = await ctx.newPage();
  // Live sites (YouTube) can take long to fire 'load' on a slow connection; the DOM is enough.
  await page.goto(tabUrl, /^https:/.test(tabUrl) ? { waitUntil: 'domcontentloaded', timeout: 90000 } : {});
  const tabId = await sw.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url === u)?.id, page.url());
  const panel = await ctx.newPage();
  panel.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
  panel.on('pageerror', (e) => consoleErrors.push('pageerror: ' + e.message));
  await panel.setViewportSize({ width: 400, height: 900 });
  await panel.goto(`chrome-extension://${extId}/sidepanel/index.html?tab=${tabId}`);
  if (settings) {
    await panel.evaluate(async (s) => {
      const { settings: cur = {} } = await chrome.storage.local.get('settings');
      const merge = (a, b) => { for (const k in b) a[k] = b[k] && typeof b[k] === 'object' && !Array.isArray(b[k]) ? merge(a[k] || {}, b[k]) : b[k]; return a; };
      await chrome.storage.local.set({ settings: merge(cur, s) });
    }, settings);
    await panel.reload();
  }
  return { page, panel, tabId };
}

const MOCK_SETTINGS = {
  provider: 'openai',
  providers: { openai: { preset: 'custom', baseUrl: `http://127.0.0.1:${llmPort}/v1`, apiKey: 'test', model: 'mock-small' } },
  anki: { method: 'connect', url: `http://127.0.0.1:${ankiPort}` },
  ui: { onboarded: true },
};

try {
  // ===== A. page with <track> captions =====
  if (want('A')) {
    const { page, panel } = await openPanel(`${FX}/track.html`, { settings: MOCK_SETTINGS });
    await panel.getByText('Transcript ready').waitFor({ timeout: 20000 });
    check('A1 generic video: transcript from <track>', true, await panel.locator('.tstatus').innerText());
    await panel.screenshot({ path: path.join(OUT, 'panel-create.png') });
    await panel.getByRole('button', { name: 'Make cards' }).click();
    await panel.getByText(/Made \d+ cards?/).waitFor({ timeout: 20000 });
    const n = await panel.evaluate(() => window.cuedeck.set.cards.length);
    check('A2 generate cards via OpenAI-compatible API', n > 0, `${n} cards, ${llmCalls.length} API call(s)`);
    check('A3 request uses system prompt + JSON schema', llmCalls[0]?.messages?.[0]?.role === 'system' && llmCalls[0]?.response_format?.type === 'json_schema');
    const types = await panel.evaluate(() => [...new Set(window.cuedeck.set.cards.map((c) => c.type))]);
    check('A4 mixed card types kept', types.includes('cloze') && types.includes('basic'), types.join(','));

    await panel.getByRole('button', { name: /^Cards/ }).click();
    await panel.locator('.cardrow').first().waitFor();
    // edit a card
    const front = panel.locator('.cardrow .ed.front').first();
    await front.click();
    await front.press('End');
    await front.type(' (edited)');
    await panel.waitForTimeout(600);
    const edited = await panel.evaluate(() => window.cuedeck.set.cards.some((c) => c.front.includes('(edited)')));
    check('A5 inline edit saved', edited);
    // capture frame on the first card
    await panel.locator('.cardrow').first().locator('button[title="Card actions"]').click();
    await panel.getByRole('menuitem', { name: 'Capture video frame' }).click();
    await panel.locator('.cardrow .thumb img').first().waitFor({ timeout: 15000 });
    const img = await panel.evaluate(() => window.cuedeck.set.cards.find((c) => c.image)?.image?.slice(0, 30));
    check('A6 capture video frame at card time', /^data:image\/jpeg/.test(img || ''), img);
    await panel.screenshot({ path: path.join(OUT, 'panel-cards.png') });

    // preview as Anki card: the modal runs the real note type in the sandbox iframe
    {
      const first = await panel.evaluate(() => { const c = window.cuedeck.set.cards[0]; return { type: c.type, front: c.front, back: c.back }; });
      const plain = (x) => x.replace(/<[^>]+>/g, ' ').replace(/\{\{c\d+::(.*?)(::[^}]*)?\}\}/g, '$1').replace(/\s+/g, ' ').trim();
      const clozeAns = (/\{\{c\d+::(.*?)(::[^}]*)?\}\}/.exec(first.front) || [])[1] || '';
      await panel.locator('.cardrow').first().locator('button[title="Card actions"]').click();
      await panel.getByRole('menuitem', { name: 'Preview as Anki card' }).click();
      const pvf = panel.frameLocator('.pv .pv-frame');
      await pvf.locator('.cd-q').waitFor({ timeout: 15000 });
      const q = (await pvf.locator('.cd-q').innerText()).replace(/\s+/g, ' ');
      const qWant = first.type === 'cloze' ? plain(first.front).split(clozeAns)[0].trim().slice(0, 25) : plain(first.front).slice(0, 25);
      const hiddenOk = first.type !== 'cloze' || !q.includes(clozeAns);
      check('A6b preview modal shows the Anki card front', q.includes(qWant) && hiddenOk, q.slice(0, 80));
      await panel.screenshot({ path: path.join(OUT, 'panel-preview-front.png') });
      await panel.locator('.pv').getByRole('button', { name: /^Show answer/ }).click();
      await pvf.locator('.cd-back').waitFor({ timeout: 10000 });
      const back = (await pvf.locator('body').innerText()).replace(/\s+/g, ' ');
      const aWant = first.type === 'cloze' ? clozeAns : plain(first.back).slice(0, 25);
      check('A6c preview modal back shows the answer', !!aWant && back.includes(aWant), `${first.type}: ${aWant}`);
      await panel.screenshot({ path: path.join(OUT, 'panel-preview-back.png') });
      // design setting → preview: typing box hidden behind a button by default, always shown with recall 'always'
      await panel.locator('.pv').getByRole('button', { name: /^Show question/ }).click();
      await pvf.locator('.cd-front').first().waitFor({ timeout: 10000 });
      await panel.waitForTimeout(300);
      const before = await pvf.locator('.cd-q ~ .cd-recall textarea, .cd-front .cd-recall textarea').first().isVisible().catch(() => false);
      await panel.evaluate(() => window.cuedeck.updateSettings((s) => { s.design.recall = 'always'; }));
      await panel.locator('.pv').getByRole('button', { name: /^Show answer/ }).click();
      await panel.locator('.pv').getByRole('button', { name: /^Show question/ }).click();
      await panel.waitForTimeout(500);
      const after = await pvf.locator('.cd-front .cd-recall textarea').first().isVisible().catch(() => false);
      check('A6d changing a design setting changes the preview (typing box)', !before && after, `before ${before}, after ${after}`);
      await panel.evaluate(() => window.cuedeck.updateSettings((s) => { s.design.recall = 'tap'; }));
      await panel.keyboard.press('Escape');
      await panel.locator('.pv').waitFor({ state: 'detached', timeout: 5000 });
    }

    // send to Anki
    await panel.getByRole('button', { name: 'Send to Anki' }).click();
    // The old CueDeck Basic needs new fields: the panel asks first (one-way AnkiWeb sync warning).
    await panel.locator('.modal').getByText(/one-way sync/).waitFor({ timeout: 20000 });
    check('A6e adding fields asks first', !anki.calls.some((c) => c.action === 'modelFieldAdd'));
    await panel.locator('.modal').getByRole('button', { name: 'Update and send' }).click();
    await panel.getByText(/Added \d+ cards? to/).waitFor({ timeout: 20000 });
    const created = [...anki.models.keys()].filter((m) => m.startsWith('CueDeck') && anki.calls.some((c) => c.action === 'createModel' && c.params.modelName === m));
    check('A7 AnkiConnect: notes added', anki.notes.length === n, `${anki.notes.length} notes, models created: ${created.join(', ')}, media: ${anki.media.length}`);
    {
      const basic = anki.models.get('CueDeck Basic');
      const did = (a) => anki.calls.some((c) => c.action === a && (c.params.model?.name || c.params.modelName) === 'CueDeck Basic');
      const added = anki.calls.filter((c) => c.action === 'modelFieldAdd').map((c) => c.params.fieldName);
      check('A7b existing CueDeck note type brought up to date (fields, templates, styling)',
        did('updateModelTemplates') && did('updateModelStyling') && ['Hint', 'Context', 'Clip'].every((f) => added.includes(f))
          && JSON.stringify(basic.fields) === JSON.stringify(['Front', 'Back', 'Hint', 'Extra', 'Diagram', 'Context', 'Media', 'Source', 'Clip'])
          && /cuedeck-template/.test(basic.css) && /cd-hint/.test(basic.templates['Card 1'].Front),
        `fields ${basic.fields.join(',')}; added ${added.join(',')}`);
      const cloze = anki.models.get('CueDeck Cloze');
      const note = anki.notes.find((x) => x.modelName === 'CueDeck Cloze') || anki.notes[0];
      check('A7c new note type and notes carry Hint, Context and Clip',
        !!cloze && JSON.stringify(cloze.fields) === JSON.stringify(['Text', 'Hint', 'Extra', 'Diagram', 'Context', 'Media', 'Source', 'Clip']) && ['Hint', 'Context', 'Clip'].every((f) => f in note.fields),
        `cloze fields ${cloze?.fields?.join(',')}; note fields ${Object.keys(note?.fields || {}).join(',')}`);
    }
    check('A8 AnkiConnect: request comes from the extension origin', anki.calls.every((c) => (c.origin || '').startsWith('chrome-extension://') && c.version === 6), anki.calls[0]?.origin);
    const withLink = anki.notes.find((x) => x.fields.Source)?.fields.Source || '';
    check('A9 note has a link back to the video moment', /#t=\d+/.test(withLink), withLink.slice(0, 90));
    // second send: everything marked as sent → nothing to send
    await panel.getByRole('button', { name: 'Send to Anki' }).click();
    await panel.getByText(/Nothing to send/).waitFor({ timeout: 5000 });
    check('A10 already-sent cards are skipped', anki.notes.length === n);

    // .apkg download
    await panel.getByRole('button', { name: /^Export/ }).click();
    const [dl] = await Promise.all([panel.waitForEvent('download', { timeout: 20000 }), panel.getByRole('menuitem', { name: /Anki package/ }).click()]);
    const apkgPath = path.join(OUT, 'e2e.apkg');
    await dl.saveAs(apkgPath);
    const zip = await JSZip.loadAsync(readFileSync(apkgPath));
    const media = JSON.parse(await zip.file('media').async('string'));
    check('A11 .apkg export (with frame image)', !!zip.file('collection.anki2') && Object.keys(media).length >= 1, `${dl.suggestedFilename()}, media ${JSON.stringify(media)}`);

    {
      const SQL = await initSqlJs();
      const db = new SQL.Database(await zip.file('collection.anki2').async('uint8array'));
      const models = Object.values(JSON.parse(db.exec('select models from col')[0].values[0][0]));
      const byName = Object.fromEntries(models.map((m) => [m.name, m]));
      const names = (m) => (m?.flds || []).map((f) => f.name).join(',');
      const tpl = (m) => (m?.tmpls || []).map((t) => t.qfmt + t.afmt).join('');
      const ok = names(byName['CueDeck Basic']) === 'Front,Back,Hint,Extra,Diagram,Context,Media,Source,Clip'
        && names(byName['CueDeck Cloze']) === 'Text,Hint,Extra,Diagram,Context,Media,Source,Clip'
        && models.every((m) => /cd-hint|\{\{#Hint\}\}/.test(tpl(m)) && /cd-context|\{\{#Context\}\}/.test(tpl(m)) && /\{\{Clip\}\}/.test(tpl(m)) && /cuedeck-template/.test(m.css));
      const flds = db.exec('select flds from notes')[0].values.map((r) => r[0].split('\x1f').length);
      check('A11b .apkg has the Hint, Context and Clip fields and the new templates', ok && flds.every((n) => n === 8 || n === 9),
        models.map((m) => `${m.name}: ${names(m)}`).join(' | '));
      db.close();
    }
    // review mode
    await panel.locator('.cardrow input[type=checkbox]').first().check();
    await panel.locator('#view').getByRole('button', { name: 'Review' }).click();
    await panel.getByRole('button', { name: /Show answer/ }).click();
    await panel.getByRole('button', { name: /Got it/ }).click();
    await panel.screenshot({ path: path.join(OUT, 'panel-review.png') });
    await panel.keyboard.press('Escape');
    check('A12 review mode', true);

    // seek from the card time chip
    await panel.locator('.cardrow .chip.time').nth(1).click();
    await panel.waitForTimeout(500);
    const t = await page.evaluate(() => document.querySelector('video').currentTime);
    check('A13 time chip seeks the video', t > 0, `video at ${t.toFixed(1)}s`);

    // library
    await panel.getByRole('button', { name: /^Library/ }).click();
    await panel.locator('.librow').first().waitFor();
    check('A14 library lists the set', (await panel.locator('.librow').count()) >= 1);
    await panel.screenshot({ path: path.join(OUT, 'panel-library.png') });
    await panel.getByRole('button', { name: /^Settings/ }).click();
    await panel.getByRole('button', { name: 'Load models' }).click();
    await panel.getByText(/2 models found/).waitFor({ timeout: 10000 });
    await panel.getByRole('button', { name: 'Test' }).click();
    await panel.getByText('Works.', { exact: true }).waitFor({ timeout: 10000 });
    check('A15 settings: load models + test connection', true);
    await panel.getByText(/Connected to Anki/).waitFor({ timeout: 10000 });
    check('A16 settings: AnkiConnect check', true);
    await panel.screenshot({ path: path.join(OUT, 'panel-settings.png'), fullPage: true });
    await page.close(); await panel.close();
  }

  // ===== B. captions fetched by the page's own player script =====
  if (want('B')) {
    const { page, panel } = await openPanel(`${FX}/fetched.html`);
    await panel.getByText('Transcript ready').waitFor({ timeout: 20000 });
    const words = await panel.locator('.tstatus').innerText();
    check('B1 caption file captured from the page\'s network traffic', /words/.test(words), words.replace(/\n/g, ' '));
    // live mode: play the video and make sure a batch is generated
    const before = llmCalls.length;
    await panel.evaluate(() => { window.cuedeck.settings.live.everyMinutes = 0.25; });
    await panel.locator('.live-row:not(.sub) .switch .track').click();
    await page.evaluate(() => { const v = document.querySelector('video'); v.muted = true; v.play(); });
    await panel.waitForFunction((b) => window.cuedeck.set.cards.length > 0 || false, before, { timeout: 40000 });
    check('B2 live mode makes cards while the video plays', true, `${await panel.evaluate(() => window.cuedeck.set.cards.length)} cards`);
    await page.close(); await panel.close();
  }

  // ===== C. no video: paste a transcript; selection → cards =====
  if (want('C')) {
    const { page, panel } = await openPanel(`${FX}/article.html`);
    await panel.getByText('No video here').waitFor({ timeout: 10000 });
    await panel.getByRole('button', { name: /Paste or upload/ }).click();
    await panel.locator('.modal textarea').fill('[0:00] Enzymes are proteins that speed up chemical reactions.\n[0:12] They lower the activation energy needed.\n[0:30] Each enzyme has an active site that fits its substrate.');
    await panel.getByRole('button', { name: 'Use transcript' }).click();
    await panel.getByText('Transcript ready').waitFor({ timeout: 5000 });
    check('C1 pasted transcript', true);
    await panel.getByRole('button', { name: 'Make cards' }).click();
    await panel.getByText(/Made \d+ cards?/).waitFor({ timeout: 20000 });
    check('C2 cards from pasted transcript', (await panel.evaluate(() => window.cuedeck.set.cards.length)) > 0);
    // context-menu flow: simulate the pending request the menu stores
    await sw.evaluate(async (text) => chrome.storage.session.set({ pending: { type: 'selection', text, title: 'Article', at: Date.now() } }),
      'Osmosis is the diffusion of water molecules across a selectively permeable membrane.');
    await panel.getByText(/Made \d+ cards?/).nth(0).waitFor({ timeout: 20000 });
    check('C3 "Make flashcards from selection" flow', true);
    await page.close(); await panel.close();
  }

  // ===== D. No AI provider =====
  if (want('D')) {
    const { page, panel } = await openPanel(`${FX}/track.html`, { settings: { provider: 'offline' } });
    await panel.getByText('Transcript ready').waitFor({ timeout: 20000 });
    await panel.getByRole('button', { name: /Clear|Make cards/ }).last().click();
    await panel.waitForFunction(() => !window.cuedeck.gen, null, { timeout: 15000 });
    check('D1 No-AI generator runs', true, `${await panel.evaluate(() => window.cuedeck.set.cards.length)} cards total in set`);
    await page.close(); await panel.close();
  }

  // ===== G. navigating away mid-generation keeps cards on the original video =====
  if (want('G')) {
    const { page, panel } = await openPanel(`${FX}/track.html`, { settings: { provider: 'openai', providers: { openai: { model: 'mock-slow' } } } });
    await panel.getByText('Transcript ready').waitFor({ timeout: 20000 });
    const trackSet = await panel.evaluate(() => ({ id: window.cuedeck.set.id, n: window.cuedeck.set.cards.length }));
    await panel.evaluate(() => window.cuedeck.set.cards.splice(0)); // start clean so every card is new
    await panel.getByRole('button', { name: 'Make cards' }).click();
    await panel.waitForTimeout(400);
    await page.goto(`${FX}/fetched.html`);
    await panel.waitForFunction(() => window.cuedeck.source?.url?.includes('fetched'), null, { timeout: 15000 });
    await panel.waitForFunction(() => !window.cuedeck.gen, null, { timeout: 20000 });
    const after = await panel.evaluate(async (id) => {
      const req = indexedDB.open('cuedeck');
      const db = await new Promise((r) => { req.onsuccess = () => r(req.result); });
      const get = (k) => new Promise((r) => { const q = db.transaction('sets').objectStore('sets').get(k); q.onsuccess = () => r(q.result); });
      const orig = await get(id);
      return { origCards: orig?.cards?.length || 0, currentCards: window.cuedeck.set.cards.length, currentKey: window.cuedeck.set.key };
    }, trackSet.id);
    check('G1 switching videos mid-run: cards stay with the video they came from', after.origCards > 0 && after.currentCards === 0, JSON.stringify(after));
    await panel.evaluate(() => window.cuedeck.updateSettings((s) => { s.providers.openai.model = 'mock-small'; }));
    await page.close(); await panel.close();
  }

  // ===== H. captions that stop early: notice + transcribing the rest adds to them =====
  if (want('H')) {
    const { page, panel } = await openPanel(`${FX}/track.html`);
    await panel.getByText('Transcript ready').waitFor({ timeout: 20000 });
    const none = await panel.getByText('The captions stop at').count();
    await panel.evaluate(() => { window.cuedeck.source.duration = 600; window.cuedeck.source.durationFixed = true; window.cuedeck.render(); });
    const shown = await panel.getByText('The captions stop at').count();
    check('H1 notice when captions stop well before the end (and not otherwise)', none === 0 && shown === 1);
    const r = await panel.evaluate(() => {
      const app = window.cuedeck, before = app.transcript.segs.length, from = app.captionGap().from;
      app.stt = { sessionId: 't', mode: 'file', set: app.set, from };
      app._addSttSegments({ mode: 'file', segs: [{ start: 5, end: 8, text: 'overlaps the captions' }, { start: from + 3, end: from + 9, text: 'Said after the captions end.' }] });
      app.stt = null;
      const t = app.transcript;
      return { before, after: t.segs.length, label: t.label, via: t.via, last: t.segs.at(-1).text, early: t.segs.some((x) => x.text === 'overlaps the captions') };
    });
    check('H2 transcribing the rest adds to the captions', r.after === r.before + 1 && !r.early && /\+ transcribed audio/.test(r.label) && r.last.includes('after the captions'), JSON.stringify(r));
    await page.close(); await panel.close();
  }

  // ===== P. cards from a PDF (No AI): pick the file, read it with pdf.js in the panel, make cards =====
  if (want('P')) {
    const { page, panel } = await openPanel(`${FX}/article.html`, { settings: { provider: 'offline', ui: { onboarded: true } } });
    await panel.getByText('No video here').waitFor({ timeout: 15000 });
    const workers = [];
    panel.on('worker', (w) => workers.push(w.url()));
    const chooser = panel.waitForEvent('filechooser');
    await panel.getByRole('button', { name: 'From a PDF' }).click();
    await (await chooser).setFiles(path.join(ROOT, 'tests/fixtures/calculus-notes.pdf'));
    await panel.getByText('Text ready').waitFor({ timeout: 20000 });
    const src = await panel.evaluate(() => ({ title: document.querySelector('.src-title')?.textContent, meta: document.querySelector('.src-meta')?.textContent, set: window.cuedeck.set.source, segs: window.cuedeck.transcript.segs.length, pages: [...new Set(window.cuedeck.transcript.segs.map((s) => s.page))] }));
    check('P1 PDF read in the panel (pdf.js worker under MV3 CSP)', src.title === 'Calculus 1: Limits and Derivatives' && /PDF · 3 pages/.test(src.meta) && src.pages.join() === '1,2,3'
      && workers.some((u) => u.endsWith('/vendor/pdfjs/pdf.worker.min.mjs')), JSON.stringify({ ...src, workers }));
    check('P2 set source is { kind: pdf, title, pages, fileName } with no URL', src.set.kind === 'pdf' && src.set.pages === 3 && src.set.fileName === 'calculus-notes.pdf' && !src.set.url && !src.set.videoId, JSON.stringify(src.set));
    const summary = await panel.locator('.gen-summary-text').innerText();
    await panel.getByRole('button', { name: 'Options' }).click(); // choices sit behind Options
    const est = await panel.locator('.gen-head .est').nth(1).innerText();
    await panel.screenshot({ path: path.join(OUT, 'panel-pdf.png') });
    await panel.getByRole('radio', { name: 'Choose pages' }).click();
    await panel.getByLabel('From page').fill('2');
    await panel.getByLabel('From page').dispatchEvent('change');
    const range = await panel.evaluate(() => window.cuedeck.range());
    const note = await panel.locator('.range-note').innerText();
    check('P3 page range control and estimate in pages', /for 3 pages/.test(est) && /all pages/.test(summary) && range.from === 2 && range.to === 3 && note === 'Pages 2–3 of 3.', JSON.stringify({ est, summary, range, note }));
    // A reload of the tab keeps the PDF open.
    await page.reload();
    await panel.waitForTimeout(1200);
    check('P4 the PDF stays open when the tab reloads', await panel.evaluate(() => window.cuedeck.source?.kind === 'pdf'));
    await panel.getByRole('button', { name: 'Make cards' }).click();
    await panel.getByText(/Made \d+ cards?/).waitFor({ timeout: 20000 });
    const cards = await panel.evaluate(() => window.cuedeck.set.cards.map((c) => ({ page: c.page, t: c.t, front: c.front })));
    check('P5 No-AI cards from pages 2–3 carry a page and no time', cards.length >= 3 && cards.every((c) => c.t === null && c.page >= 2 && c.page <= 3), JSON.stringify(cards.map((c) => c.page)));
    await panel.getByRole('button', { name: /^Cards/ }).click();
    await panel.locator('.cardrow').first().waitFor();
    const view = await panel.evaluate(() => ({ frames: !!document.querySelector('.frames-offer'), timeChips: document.querySelectorAll('.cardrow .chip.time').length }));
    check('P6 cards view: no video-frame offer, no time chips', !view.frames && view.timeChips === 0, JSON.stringify(view));
    await panel.screenshot({ path: path.join(OUT, 'panel-pdf-cards.png') });
    // A scanned PDF (no text layer), dropped on the panel: clear message, no source change.
    await panel.getByRole('button', { name: /^Create/ }).click();
    await panel.evaluate(async () => {
      const content = '0 0 m 200 200 l S';
      const objs = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
        '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << >> >>',
        `<< /Length ${content.length} >>\nstream\n${content}\nendstream`];
      let out = '%PDF-1.4\n';
      const offs = [];
      objs.forEach((o, i) => { offs.push(out.length); out += `${i + 1} 0 obj\n${o}\nendobj\n`; });
      const xref = out.length;
      out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((o) => String(o).padStart(10, '0') + ' 00000 n \n').join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
      const dt = new DataTransfer();
      dt.items.add(new File([out], 'scan.pdf', { type: 'application/pdf' }));
      const target = document.getElementById('view');
      for (const type of ['dragenter', 'dragover', 'drop']) target.dispatchEvent(new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true }));
    });
    await panel.getByText('This PDF is scanned pages: pictures of text.').waitFor({ timeout: 15000 });
    check('P7 dropped scanned PDF with No AI: says why and offers to choose an AI', await panel.getByRole('button', { name: 'Choose an AI' }).isVisible());
    await panel.screenshot({ path: path.join(OUT, 'panel-pdf-scanned.png') });
    await panel.getByRole('button', { name: 'Close' }).click();
    check('P8 closing the message returns to the open PDF', await panel.evaluate(() => window.cuedeck.source?.kind === 'pdf' && !window.cuedeck.pdf));
    await page.close(); await panel.close();
  }

  // ===== S. a scanned PDF (a phone scan: each page one photo) read by the AI, figure on a card =====
  if (want('S')) {
    const { page, panel } = await openPanel(`${FX}/article.html`, { settings: MOCK_SETTINGS });
    await panel.getByText('No video here').waitFor({ timeout: 15000 });
    const before = llmCalls.length;
    await panel.evaluate(async () => {
      // The page: printed text and a drawing, as a JPEG, as the only thing on a PDF page.
      const c = document.createElement('canvas');
      c.width = 1224; c.height = 1584;
      const g = c.getContext('2d');
      g.fillStyle = '#f4f1ea'; g.fillRect(0, 0, c.width, c.height);
      g.fillStyle = '#222'; g.font = 'bold 56px serif'; g.fillText('The Cell', 120, 200);
      g.font = '32px serif'; g.fillText("The nucleus holds the cell's DNA and controls the cell.", 120, 300);
      g.lineWidth = 6; g.strokeStyle = '#333';
      g.beginPath(); g.ellipse(612, 860, 260, 180, 0, 0, 2 * Math.PI); g.stroke();
      g.fillStyle = '#888'; g.beginPath(); g.arc(612, 860, 70, 0, 2 * Math.PI); g.fill();
      g.fillStyle = '#222'; g.fillText('A', 700, 780);
      g.fillText('Mitochondria release energy from glucose during respiration.', 120, 1250);
      const jpeg = Uint8Array.from(atob(c.toDataURL('image/jpeg', 0.85).split(',')[1]), (ch) => ch.charCodeAt(0));
      const enc = new TextEncoder();
      const parts = [];
      let len = 0;
      const add = (x) => { const b = typeof x === 'string' ? enc.encode(x) : x; parts.push(b); len += b.length; };
      const content = 'q 612 0 0 792 0 0 cm /Im1 Do Q';
      const objs = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
        '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /XObject << /Im1 5 0 R >> >> >>',
        `<< /Length ${content.length} >>\nstream\n${content}\nendstream`, null];
      const offs = [];
      add('%PDF-1.4\n');
      objs.forEach((o, i) => {
        offs.push(len);
        if (o) { add(`${i + 1} 0 obj\n${o}\nendobj\n`); return; }
        add(`${i + 1} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${c.width} /Height ${c.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`);
        add(jpeg);
        add('\nendstream\nendobj\n');
      });
      const xref = len;
      add(`xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((o) => String(o).padStart(10, '0') + ' 00000 n \n').join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
      const dt = new DataTransfer();
      dt.items.add(new File(parts, 'Scan 9 Dec 2026.pdf', { type: 'application/pdf' }));
      const target = document.getElementById('view');
      for (const type of ['dragenter', 'dragover', 'drop']) target.dispatchEvent(new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true }));
    });
    await panel.getByText('Text ready').waitFor({ timeout: 30000 });
    const ocr = llmCalls.slice(before).find((j) => Array.isArray(j.messages?.at(-1)?.content));
    const sent = ocr?.messages.at(-1).content.find((p) => p.type === 'image_url')?.image_url.url || '';
    const got = await panel.evaluate(() => ({ text: window.cuedeck.transcript.segs.map((s) => s.text).join(' | '), read: window.cuedeck.transcript.readPages, empty: window.cuedeck.transcript.emptyPages,
      figures: (window.cuedeck.set.figures || []).map((f) => ({ n: f.n, page: f.page, label: f.label, jpeg: /^data:image\/jpeg;base64,/.test(f.image), size: f.image.length })), note: document.querySelector('.tstatus')?.innerText }));
    check('S1 scanned page sent to the AI as a picture', /^data:image\/jpeg;base64,/.test(sent) && sent.length > 20000, String(sent.length));
    check('S2 the page text comes back with a figure marker; no pages left out', /nucleus holds/.test(got.text) && /\[Figure 1: Diagram of an animal cell, labels: A, nucleus\]/.test(got.text) && got.read.join() === '1' && got.empty.length === 0, JSON.stringify(got));
    const pic = await panel.evaluate(async () => {
      const f = window.cuedeck.set.figures[0];
      const img = new Image(); img.src = f.image; await img.decode();
      return { w: img.naturalWidth, h: img.naturalHeight };
    });
    // The AI boxed 50% × 32% of the page; trimmed to the drawing it is about 44% × 24%.
    check('S3 the figure is cut out of the page, trimmed to the drawing, small enough to sync', got.figures.length === 1 && got.figures[0].jpeg && got.figures[0].size <= 110000 && pic.w > pic.h && pic.w < 0.5 * 1600, JSON.stringify({ ...got.figures[0], ...pic }));
    check('S4 the source says the page was read with AI and a picture found', /1 scanned page read with AI/.test(got.note) && /1 picture found/.test(got.note), got.note);
    await panel.screenshot({ path: path.join(OUT, 'panel-pdf-ocr.png') });
    await panel.getByRole('button', { name: 'Make cards' }).click();
    await panel.getByText(/Made \d+ cards?/).waitFor({ timeout: 30000 });
    const gen = llmCalls.at(-1);
    const cards = await panel.evaluate(() => window.cuedeck.set.cards.map((c) => ({ front: c.front, page: c.page, image: !!c.image, side: c.imageSide || null })));
    check('S5 card prompt explains figures and asks for a "figure" field', /FIGURES/.test(gen.messages[0].content) && /"figure"/.test(JSON.stringify(gen.response_format || gen)), '');
    const withPic = cards.filter((c) => c.image);
    check('S6 the card about the diagram shows the picture with the question; others have none', withPic.length === 1 && withPic[0].side === 'front' && /labeled A/.test(withPic[0].front) && cards.length >= 3, JSON.stringify(cards));
    await panel.getByRole('button', { name: /^Cards/ }).click();
    await panel.locator('.cardrow .thumb img').first().waitFor({ timeout: 10000 });
    check('S7 cards view shows the picture and "Show with the question" ticked', await panel.locator('.cardrow').filter({ has: panel.locator('.thumb') }).getByLabel('Show with the question').isChecked());
    await panel.screenshot({ path: path.join(OUT, 'panel-pdf-ocr-cards.png') });
    await page.close(); await panel.close();
  }

  // ===== T. study page: answer, edit, delete and undo; the side panel open on the set follows =====
  if (want('T')) {
    const { page, panel } = await openPanel(`${FX}/article.html`, { settings: MOCK_SETTINGS });
    await panel.getByText('No video here').waitFor({ timeout: 15000 });
    await panel.evaluate(async () => {
      const { putSet, getSet } = await import('../lib/db.js');
      await putSet({ id: 'study-e2e', key: 'e2e:study', source: { title: 'Cells, studied', url: 'https://www.youtube.com/watch?v=abc', videoId: 'abc', channel: 'Bio' }, createdAt: Date.now(),
        cards: [
          { id: 'se-1', type: 'basic', front: 'What holds the DNA?', back: 'The nucleus', hint: 'Starts with n' },
          { id: 'se-2', type: 'cloze', front: 'The {{c1::mitochondria}} release energy', back: '' },
          { id: 'se-3', type: 'basic', front: 'What makes proteins?', back: 'Ribosomes' },
        ] });
      window.cuedeck.set = await getSet('study-e2e');
      window.cuedeck.go('cards');
    });
    const st = await ctx.newPage();
    const errs = [];
    st.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
    st.on('pageerror', (e) => errs.push('pageerror: ' + e.message));
    const ids = () => st.evaluate(async () => ((await (await import('../lib/db.js')).getSet('study-e2e'))?.cards || []).map((c) => c.id));
    const panelIds = () => panel.evaluate(() => window.cuedeck.set.cards.map((c) => c.id));
    const question = () => st.locator('.face .q').first().innerText();
    const counts = async () => (await st.locator('.study-counts').innerText()).split(/\s+/).map(Number);
    // Straight to a session: the page starts it once it has loaded, with no errors on the way.
    await st.goto(`chrome-extension://${extId}/study/index.html#study=study-e2e`);
    await st.locator('.face').waitFor({ timeout: 10000 });
    check('T1 opening the study page on a session starts it', (await question()) === 'What holds the DNA?' && (await counts()).join() === '3,0,0', (await counts()).join());
    await st.keyboard.press('Space');
    const rates = await st.locator('.rate').allInnerTexts();
    check('T2 Space shows the answer and four ratings with their intervals', rates.length === 4 && /Again/.test(rates[0]) && /Easy/.test(rates[3]) && await st.locator('.face .a').innerText() === 'The nucleus', rates.join(' | ').replace(/\n/g, ' '));

    await st.keyboard.press('e');
    await st.locator('dialog.edit').waitFor();
    await st.keyboard.press('ControlOrMeta+a');
    await st.keyboard.type('Which part of the cell holds the DNA?');
    await st.keyboard.press('ControlOrMeta+Enter');
    await st.locator('dialog.edit').waitFor({ state: 'detached' });
    await st.waitForTimeout(300);
    const savedFront = await st.evaluate(async () => (await (await import('../lib/db.js')).getSet('study-e2e')).cards[0].front);
    const panelFront = await panel.evaluate(() => window.cuedeck.set.cards[0].front);
    check('T3 E edits the card: saved, shown on the same side, and the open side panel has it', savedFront === 'Which part of the cell holds the DNA?' && panelFront === savedFront
      && /Which part of the cell/.test(await question()) && await st.locator('.rate').count() === 4, `${savedFront} | ${panelFront}`);
    await st.keyboard.press('e');
    await st.locator('#ed-back').click();
    await st.keyboard.press('ControlOrMeta+a');
    await st.keyboard.press('Backspace');
    await st.getByRole('button', { name: 'Save' }).click();
    const err = await st.locator('.edit-error').innerText();
    await st.keyboard.press('Escape');
    const back = await st.evaluate(async () => (await (await import('../lib/db.js')).getSet('study-e2e')).cards[0].back);
    check('T4 an empty answer is not saved, and says why', /answer can't be empty/.test(err) && back === 'The nucleus', err);

    await st.keyboard.press('3');
    await st.locator('.face .q', { hasText: 'release energy' }).waitFor();
    const before = await counts();
    await st.keyboard.press('Delete');
    await st.getByRole('dialog', { name: 'Delete this card?' }).getByRole('button', { name: 'Delete', exact: true }).click();
    await st.locator('.face .q', { hasText: 'makes proteins' }).waitFor();
    await st.waitForTimeout(300);
    const after = await counts();
    check('T5 Delete removes the card from the queue, the library and the side panel; counts drop', (await ids()).join() === 'se-1,se-3' && (await panelIds()).join() === 'se-1,se-3' && after[0] === before[0] - 1,
      `${before.join()} → ${after.join()}, library ${(await ids()).join()}`);
    await st.keyboard.press('z');
    await st.locator('.face .q', { hasText: 'release energy' }).waitFor();
    await st.waitForTimeout(300);
    check('T6 Z puts the deleted card back where it was and shows it again', (await ids()).join() === 'se-1,se-2,se-3' && (await panelIds()).join() === 'se-1,se-2,se-3' && (await counts())[0] === before[0], (await ids()).join());
    await st.keyboard.press('z');
    await st.locator('.face .q', { hasText: 'Which part of the cell' }).waitFor();
    const review = await st.evaluate(async () => (await chrome.storage.local.get('study.reviews'))['study.reviews']['se-1|0']);
    check('T7 Z again takes back the answer before it', review?.state === 0 && (await counts()).join() === '3,0,0', JSON.stringify(review));

    await st.keyboard.press('?');
    const keys = await st.getByRole('dialog', { name: 'Keyboard shortcuts' }).innerText();
    await st.keyboard.press('Escape');
    check('T8 ? lists the keyboard shortcuts; Esc closes it and keys work again', /Edit the card/.test(keys) && /Undo/.test(keys) && await st.evaluate(() => document.activeElement?.id) === 'main' && !(await st.locator('dialog[open]').count()));

    await st.setViewportSize({ width: 380, height: 700 });
    await st.waitForTimeout(200);
    const boxes = await st.evaluate(() => {
      const r = (s) => document.querySelector(s).getBoundingClientRect();
      return { counts: r('.study-counts').right, right: r('.bar-right').left, page: document.documentElement.scrollWidth };
    });
    check('T9 small window: the counts don\'t run under the buttons, nothing scrolls sideways', boxes.counts <= boxes.right && boxes.page <= 380, JSON.stringify(boxes));
    await st.screenshot({ path: path.join(OUT, 'study-narrow.png') });
    await st.setViewportSize({ width: 1200, height: 800 });

    // Delete every card: the deck leaves the study page; the set stays in the library, empty.
    for (let i = 0; i < 3; i++) {
      await st.locator('.face').waitFor();
      await st.keyboard.press('Delete');
      await st.getByRole('dialog', { name: 'Delete this card?' }).getByRole('button', { name: 'Delete', exact: true }).click();
      await st.waitForTimeout(300);
    }
    await st.getByText('Nothing to study right now').waitFor({ timeout: 5000 });
    await st.keyboard.press('Enter');
    await st.locator('.page-head h1').waitFor();
    const listed = await st.locator('.deck-name', { hasText: 'Cells, studied' }).count();
    check('T10 deleting the last card ends the session and drops the deck from the list', listed === 0 && (await ids()).length === 0 && (await panelIds()).length === 0, `listed ${listed}`);
    check('T11 study page: no console errors', errs.length === 0, errs.slice(0, 3).join(' | '));
    // A request from the right-click menu, read by two callers at once (panel boot and the
    // storage listener), is handled once.
    const runs = await panel.evaluate(async () => {
      const app = window.cuedeck;
      let n = 0;
      const real = app.cardsFromText;
      app.cardsFromText = () => { n++; };
      await chrome.storage.session.set({ pending: { type: 'selection', text: 'Ribosomes make proteins.', title: 'x', at: Date.now() } });
      await Promise.all([app.handlePending(), app.handlePending(), app.handlePending()]);
      await new Promise((r) => setTimeout(r, 500)); // the storage listener's call too
      app.cardsFromText = real;
      return { n, left: (await chrome.storage.session.get('pending')).pending || null };
    });
    check('T12 a right-click request is handled once, even when read twice at the same time', runs.n === 1 && !runs.left, JSON.stringify(runs));
    await st.close(); await page.close(); await panel.close();
  }

  // ===== R. rename a deck: Library ⋯ → Rename; the new name in the library, Cards view and study page =====
  if (want('R')) {
    const { page, panel } = await openPanel(`${FX}/article.html`, { settings: MOCK_SETTINGS });
    await panel.getByText('No video here').waitFor({ timeout: 15000 });
    await panel.evaluate(async () => {
      const { putSet } = await import('../lib/db.js');
      await putSet({ id: 'rn-e2e', key: 'e2e:rename', source: { kind: 'youtube', title: 'Lecture 7: Enzymes', url: 'https://www.youtube.com/watch?v=enz', videoId: 'enz', channel: 'Bio' }, createdAt: Date.now(),
        cards: [
          { id: 'rn-1', type: 'basic', front: 'What do enzymes lower?', back: 'Activation energy', exported: true },
          { id: 'rn-2', type: 'basic', front: 'Where does a substrate bind?', back: 'The active site' },
        ] });
      await chrome.storage.local.set({ syncPhoneDecks: [{ id: 'ios-rn', title: 'Phone notes', deck: 'CueDeck::Phone notes', origin: 'iphone', updated: Date.now(),
        source: { title: 'Phone notes', kind: 'pdf' }, cards: [{ id: 'ios-rn-1', type: 'basic', front: 'Q', back: 'A', page: 1 }] }] });
      window.cuedeck.go('library');
    });
    const row = panel.locator('.librow[data-id="rn-e2e"]');
    await row.waitFor();
    const more = row.getByRole('button', { name: 'More for this deck' });
    // Esc cancels.
    await more.click();
    await panel.getByRole('menuitem', { name: 'Rename' }).click();
    const dlg = panel.getByRole('dialog', { name: 'Rename deck' });
    const field = dlg.getByLabel('Deck name');
    await field.waitFor();
    const hint = await dlg.innerText();
    await panel.waitForTimeout(250);
    await panel.screenshot({ path: path.join(OUT, 'rename-dialog.png') });
    await panel.keyboard.press('Escape');
    const cancelled = !(await dlg.count()) && (await row.locator('.lib-title').innerText()) === 'Lecture 7: Enzymes';
    check('R1 Rename asks in a labelled field: empty goes back to the video title, cards in Anki keep their deck; Esc cancels',
      cancelled && /Leave it empty to use the video title, "Lecture 7: Enzymes"/.test(hint) && /Cards already in Anki stay in "CueDeck::Lecture 7: Enzymes"/.test(hint), hint.replace(/\n/g, ' | '));
    // Enter saves; focus goes back to the row's ⋯ button.
    await more.click();
    await panel.getByRole('menuitem', { name: 'Rename' }).click();
    await field.fill('Enzymes <b>review</b>');
    await field.press('Enter');
    await panel.waitForTimeout(300);
    const saved = await panel.evaluate(async () => {
      const s = await (await import('../lib/db.js')).getSet('rn-e2e');
      return { name: s.name, deckName: s.deckName, focus: document.activeElement?.getAttribute('aria-label'), row: document.querySelector('.librow[data-id="rn-e2e"] .lib-title')?.textContent };
    });
    check('R2 Enter saves the new name (plain text), the row shows it, focus is back on the row; the Anki deck is kept',
      saved.name === 'Enzymes review' && saved.row === 'Enzymes review' && saved.focus === 'More for this deck' && saved.deckName === 'CueDeck::Lecture 7: Enzymes', JSON.stringify(saved));
    const phoneMenu = await (async () => {
      await panel.locator('.phone-decks .icon-btn').first().click();
      const items = await panel.locator('.menu .menu-item').allInnerTexts();
      await panel.keyboard.press('Escape');
      return items;
    })();
    check('R3 On your iPhone decks have no Rename', phoneMenu.length > 0 && !phoneMenu.some((t) => /Rename/.test(t)), phoneMenu.join(', '));
    // Cards view: the name above the cards, with its own rename.
    await row.locator('.lib-main').click();
    await panel.locator('.set-title').waitFor();
    const cardsView = { title: await panel.locator('.set-title').innerText(), deck: await panel.getByLabel('Deck name').inputValue() };
    await panel.screenshot({ path: path.join(OUT, 'rename-cards-view.png') });
    check('R4 Cards view shows the new name; the Anki deck stays where the sent cards are', cardsView.title === 'Enzymes review' && cardsView.deck === 'CueDeck::Lecture 7: Enzymes', JSON.stringify(cardsView));
    await panel.getByRole('button', { name: 'Rename deck' }).click();
    await field.fill('Enzymes, part 1');
    await panel.getByRole('dialog', { name: 'Rename deck' }).getByRole('button', { name: 'Rename' }).click();
    await panel.waitForTimeout(300);
    const again = await panel.evaluate(() => ({ title: document.querySelector('.set-title')?.textContent, focus: document.activeElement?.id, open: window.cuedeck.set.name }));
    check('R5 the pencil in the Cards view renames too; focus returns to it', again.title === 'Enzymes, part 1' && again.focus === 'set-rename' && again.open === 'Enzymes, part 1', JSON.stringify(again));
    // Study page: the deck list and the deck page use the name.
    const st = await ctx.newPage();
    const errs = [];
    st.on('pageerror', (e) => errs.push('pageerror: ' + e.message));
    st.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
    await st.goto(`chrome-extension://${extId}/study/index.html`);
    await st.locator('.deck-name').first().waitFor();
    const names = await st.locator('.deck-name').allInnerTexts();
    await st.locator('.deck-link', { hasText: 'Enzymes, part 1' }).click();
    await st.locator('.deck-title h1').waitFor();
    const h1 = await st.locator('.deck-title h1').innerText();
    await st.screenshot({ path: path.join(OUT, 'rename-study-deck.png') });
    check('R6 study page lists and opens the deck by its new name', names.includes('Enzymes, part 1') && !names.includes('Lecture 7: Enzymes') && h1 === 'Enzymes, part 1', `${names.join(', ')} | ${h1}`);
    // Rename on the study page; empty goes back to the video title, and the open side panel follows.
    await st.getByRole('button', { name: 'Rename deck' }).click();
    await st.getByLabel('Deck name').fill('');
    await st.getByLabel('Deck name').press('Enter');
    await st.locator('.deck-title h1', { hasText: 'Lecture 7: Enzymes' }).waitFor({ timeout: 5000 });
    await panel.waitForTimeout(400);
    const after = await panel.evaluate(async () => ({ stored: 'name' in (await (await import('../lib/db.js')).getSet('rn-e2e')), open: window.cuedeck.set.name ?? null, title: document.querySelector('.set-title')?.textContent }));
    const focusBack = await st.evaluate(() => document.activeElement?.id);
    check('R7 clearing the name on the study page goes back to the video title, here and in the side panel',
      !after.stored && after.open === null && after.title === 'Lecture 7: Enzymes' && focusBack === 'deck-rename', JSON.stringify({ ...after, focusBack }));
    check('R8 study page: no console errors while renaming', errs.length === 0, errs.slice(0, 3).join(' | '));
    await st.close(); await page.close(); await panel.close();
  }

  // ===== E. Videos without captions =====
  if (want('E')) {
    const { page, panel } = await openPanel(`${FX}/nocaps.html`, { settings: { provider: 'openai', stt: { engine: 'local', localModel: 'onnx-community/whisper-tiny.en' } } });
    await panel.getByText(/No captions found/).waitFor({ timeout: 20000 });
    check('E1 no-captions state offers transcription', await panel.getByRole('button', { name: 'Transcribe the file' }).isVisible());
    await panel.screenshot({ path: path.join(OUT, 'panel-nocaps.png') });
    if (args.has('--whisper')) {
      await panel.getByRole('button', { name: 'Transcribe the file' }).click();
      const probe = setInterval(async () => {
        const st = await panel.evaluate(() => ({ tStatus: window.cuedeck.tStatus, stt: !!window.cuedeck.stt, status: document.querySelector('.tstatus')?.innerText?.slice(0, 120) })).catch(() => null);
        if (args.has('--verbose')) console.log('      E2 …', JSON.stringify(st));
      }, 20000);
      await panel.getByText('Transcript ready').waitFor({ timeout: +(process.env.WHISPER_TIMEOUT || 300000) }).finally(() => clearInterval(probe));
      const text = await panel.evaluate(() => window.cuedeck.transcript.segs.map((s) => s.text).join(' '));
      check('E2 Whisper in the browser transcribed the file', /photosynthesis|chlorophyll|glucose/i.test(text), text.slice(0, 140));
    }
    await page.close(); await panel.close();
  }

  // ===== I. settings page: every route loads cleanly; the design preview follows the settings =====
  if (want('I')) {
    const errs = [];
    const op = await ctx.newPage();
    op.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
    op.on('pageerror', (e) => errs.push('pageerror: ' + e.message));
    // The mock AnkiConnect, never the real one at 127.0.0.1:8765 (the Anki page checks on load).
    await op.goto(`chrome-extension://${extId}/options/options.html#about`);
    await op.evaluate(async (s) => {
      const { settings: cur = {} } = await chrome.storage.local.get('settings');
      await chrome.storage.local.set({ settings: { ...cur, anki: { ...(cur.anki || {}), ...s.anki }, provider: cur.provider || s.provider, providers: cur.providers || s.providers } });
    }, MOCK_SETTINGS);
    const routes = ['welcome', 'ai', 'cards', 'design', 'anki', 'sync', 'stt', 'live', 'library', 'about'];
    const loaded = [];
    for (const r of routes) {
      await op.goto(`chrome-extension://${extId}/options/options.html#${r}`);
      await op.locator(`#main .page#${r}`).waitFor({ timeout: 10000 }).then(() => loaded.push(r), () => {});
      await op.waitForTimeout(r === 'design' ? 1200 : 300);
    }
    const relevant = errs.filter((e) => !/favicon|ERR_FILE_NOT_FOUND|Failed to load resource/.test(e));
    check('I1 settings page: every route loads with no console errors', loaded.length === routes.length && relevant.length === 0,
      `${loaded.length}/${routes.length} routes${relevant.length ? '; ' + relevant.slice(0, 3).join(' | ') : ''}`);
    await op.goto(`chrome-extension://${extId}/options/options.html#sync`);
    const syncTitle = await op.locator('#sync .status .st-title').innerText({ timeout: 5000 }).catch(() => '');
    const syncBtn = await op.getByRole('button', { name: 'Sync now' }).isDisabled().catch(() => false);
    check('I1b phone & sync page: not connected without a token', syncTitle === 'Not connected' && syncBtn, `"${syncTitle}", Sync now disabled ${syncBtn}`);
    await op.goto(`chrome-extension://${extId}/options/options.html#design`);
    const f = op.frameLocator('.pv-frame iframe');
    await f.locator('.cd-q').waitFor({ timeout: 15000 });
    const q = await f.locator('.cd-q').innerText();
    const before = await f.locator('.cd-recall textarea').first().isVisible().catch(() => false);
    await op.getByRole('radiogroup', { name: 'Typing box' }).getByRole('radio', { name: 'Always' }).click();
    await op.waitForTimeout(800);
    const after = await f.locator('.cd-recall textarea').first().isVisible().catch(() => false);
    const stored = await op.evaluate(async () => (await chrome.storage.local.get('settings')).settings?.design?.recall);
    check('I2 design page: preview runs the note type and follows the typing-box setting', /light-dependent|photosynthesis|chloroplast/i.test(q) && !before && after && stored === 'always', `before ${before}, after ${after}, saved ${stored}`);
    await op.getByRole('radiogroup', { name: 'Typing box' }).getByRole('radio', { name: 'Tap to type' }).click();
    await op.waitForTimeout(300);
    await op.close();
  }

  // ===== F. YouTube (live network) =====
  if (args.has('--youtube') && want('F')) {
    const vids = (process.env.YT_IDS || 'aircAruvnKk,8jLOx1hD3_o').split(',');
    for (const id of vids) {
      const { page, panel } = await openPanel(`https://www.youtube.com/watch?v=${id}`, { settings: MOCK_SETTINGS });
      try {
        await page.locator('#cuedeck-yt-btn').waitFor({ timeout: 30000 }).then(() => check(`F0 ${id}: "Cards" button in YouTube player`, true), () => check(`F0 ${id}: "Cards" button in YouTube player`, false));
        await page.bringToFront();
        await page.locator('#cuedeck-yt-btn').click();
        await page.waitForTimeout(1500);
        const hint = await page.locator('#cuedeck-yt-tip.show').count();
        check(`F2 ${id}: player button opens the panel`, hint === 0, hint ? 'fell back to the toolbar hint' : 'sidePanel.open accepted');
        await panel.getByText('Transcript ready').waitFor({ timeout: 60000 });
        const info = await panel.evaluate(() => {
          const t = window.cuedeck.transcript, s = t.segs;
          const timed = s.filter((x) => Number.isFinite(x.start)).length;
          const lastEnd = Math.max(...s.map((x) => x.end ?? x.start ?? 0));
          return { via: t.via, label: t.label, n: s.length, timed, lastEnd: Math.round(lastEnd), duration: window.cuedeck.source.duration, opts: t.options.length, title: window.cuedeck.source.title, sample: s[0]?.text.slice(0, 60) };
        });
        // Every line timed, no stray timestamp text, and the last line inside the video's length.
        const ok = info.n > 20 && info.timed === info.n && !/^\d+:\d\d/.test(info.sample) && (!info.duration || info.lastEnd <= info.duration + 5);
        check(`F1 ${id}: YouTube transcript with timings`, ok, JSON.stringify(info));
        const gapShown = await panel.getByText('The captions stop at').count();
        const expectGap = info.duration && info.duration - info.lastEnd > Math.max(120, info.duration * 0.05);
        check(`F3 ${id}: captions-stop-early notice ${expectGap ? 'shown' : 'not shown'}`, !!gapShown === !!expectGap, `captions end ${info.lastEnd}s, video ${Math.round(info.duration)}s`);
        await panel.screenshot({ path: path.join(OUT, `panel-youtube-${id}.png`) });
      } catch (e) {
        const log = await panel.evaluate(() => ({ status: window.cuedeck.tStatus, err: window.cuedeck.tError, log: window.cuedeck.tLog })).catch(() => null);
        check(`F1 ${id}: YouTube transcript`, false, `${e.message.split('\n')[0]} ${JSON.stringify(log)}`);
        await page.screenshot({ path: path.join(OUT, `yt-page-${id}.png`) });
      }
      await page.close(); await panel.close();
    }
  }
} catch (e) {
  check('unexpected error', false, e.stack);
} finally {
  const relevant = consoleErrors.filter((e) => !/favicon|ERR_FILE_NOT_FOUND|Failed to load resource/.test(e));
  check('no console errors in the panel', relevant.length === 0, relevant.slice(0, 5).join(' | '));
  writeFileSync(path.join(OUT, 'e2e-results.json'), JSON.stringify(results, null, 2));
  await ctx.close();
  rmSync(userDir, { recursive: true, force: true }); // the throwaway Chrome profile
  fixtures.close(); llm.close(); ankiServer.close();
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  process.exit(failed.length ? 1 : 0);
}
