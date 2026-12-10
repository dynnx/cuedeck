import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GeminiProvider, AnthropicProvider, BuiltinProvider, releaseBuiltin } from '../extension/lib/providers.js';
import { generateCards, warmUpCards, cardRun } from '../extension/lib/generate.js';
import { DEFAULTS, mergeSettings } from '../extension/lib/settings.js';
import { CARDS_SCHEMA } from '../extension/lib/prompts.js';

const jsonRes = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json' } });
function mockFetch(handler) {
  const orig = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => { calls.push({ url, init, body: init?.body ? JSON.parse(init.body) : null }); return handler(url, calls.at(-1)); };
  return { calls, restore: () => { globalThis.fetch = orig; } };
}
const CARD = { type: 'basic', front: 'What is ATP?', back: 'Energy currency', extra: '', t: '0:10', tags: [] };

test('Gemini: request shape, schema conversion, thought parts skipped', async () => {
  const m = mockFetch(() => jsonRes({ candidates: [{ content: { parts: [{ text: 'thinking…', thought: true }, { text: JSON.stringify({ cards: [CARD] }) }] }, finishReason: 'STOP' }] }));
  try {
    const out = await new GeminiProvider({ apiKey: ' k ', model: 'models/gemini-flash-latest' }).generate({ system: 'S', user: 'U', schema: CARDS_SCHEMA });
    assert.deepEqual(JSON.parse(out).cards[0].front, 'What is ATP?');
    const c = m.calls[0];
    assert.match(c.url, /\/v1beta\/models\/gemini-flash-latest:generateContent$/);
    assert.equal(c.init.headers['x-goog-api-key'], 'k');
    assert.equal(c.body.systemInstruction.parts[0].text, 'S');
    assert.equal(c.body.generationConfig.responseMimeType, 'application/json');
    assert.equal(c.body.generationConfig.responseSchema.type, 'OBJECT');
    assert.equal(c.body.generationConfig.responseSchema.properties.cards.items.properties.tags.type, 'ARRAY');
    assert.ok(!JSON.stringify(c.body.generationConfig.responseSchema).includes('additionalProperties'));
    const item = c.body.generationConfig.responseSchema.properties.cards.items;
    assert.equal(item.properties.hint.type, 'STRING');
    assert.ok(item.required.includes('hint'));
    // A property called "type" stays a schema, and keys keep the schema's order.
    assert.equal(item.properties.type.type, 'STRING');
    assert.deepEqual(item.properties.type.enum, ['basic', 'cloze', 'reversed']);
    assert.deepEqual(item.propertyOrdering, ['type', 'front', 'back', 'hint', 'extra', 't', 'tags']);
  } finally { m.restore(); }
});

test('Gemini: falls back to a listed Flash model when the alias 404s, and lowers maxOutputTokens', async () => {
  let n = 0;
  const m = mockFetch((url, c) => {
    n++;
    if (/\/models\?/.test(url)) return jsonRes({ models: [{ name: 'models/gemini-9-flash', supportedGenerationMethods: ['generateContent'] }, { name: 'models/text-embedding-004', supportedGenerationMethods: ['embedContent'] }] });
    if (/gemini-flash-latest/.test(url)) return jsonRes({ error: { message: 'not found' } }, 404);
    if (c.body.generationConfig.maxOutputTokens > 8192) return jsonRes({ error: { message: 'maxOutputTokens is too large' } }, 400);
    return jsonRes({ candidates: [{ content: { parts: [{ text: '{"cards":[]}' }] }, finishReason: 'STOP' }] });
  });
  try {
    const p = new GeminiProvider({ apiKey: 'k' });
    assert.equal(await p.generate({ system: 'S', user: 'U', schema: CARDS_SCHEMA }), '{"cards":[]}');
    assert.equal(p.model, 'gemini-9-flash');
    assert.equal(p.maxOut, 8192);
  } finally { m.restore(); }
});

test('Gemini: YouTube URL transcription sends fileData + clip offsets', async () => {
  const m = mockFetch(() => jsonRes({ candidates: [{ content: { parts: [{ text: '[0:01] hello' }] }, finishReason: 'STOP' }] }));
  try {
    await new GeminiProvider({ apiKey: 'k' }).transcribeYouTube('https://www.youtube.com/watch?v=abc', { start: 900, end: 1800 });
    const part = m.calls[0].body.contents[0].parts[0];
    assert.equal(part.fileData.fileUri, 'https://www.youtube.com/watch?v=abc');
    assert.deepEqual(part.videoMetadata, { startOffset: '900s', endOffset: '1800s' });
  } finally { m.restore(); }
});

test('Gemini: missing key gives a helpful error', async () => {
  await assert.rejects(new GeminiProvider({}).generate({ system: '', user: 'x' }), (e) => /aistudio/.test(e.hint));
});

test('Anthropic: forced tool call returns parsed input; browser header present', async () => {
  const m = mockFetch(() => jsonRes({ content: [{ type: 'tool_use', name: 'save_cards', input: { cards: [CARD] } }] }));
  try {
    const out = await new AnthropicProvider({ apiKey: 'k', model: 'claude-haiku-5-5' }).generate({ system: 'S', user: 'U', schema: CARDS_SCHEMA });
    assert.equal(out.cards[0].back, 'Energy currency');
    const c = m.calls[0];
    assert.equal(c.url, 'https://api.anthropic.com/v1/messages');
    assert.equal(c.init.headers['anthropic-dangerous-direct-browser-access'], 'true');
    assert.equal(c.body.tool_choice.name, 'save_cards');
    assert.equal(c.body.tools[0].input_schema.properties.cards.items.properties.hint.type, 'string');
    assert.ok(c.body.tools[0].input_schema.properties.cards.items.required.includes('hint'));
    assert.equal(c.body.model, 'claude-haiku-5-5');
  } finally { m.restore(); }
});

test('pictures go to each API in the form it takes', async () => {
  const { OpenAIProvider } = await import('../extension/lib/providers.js');
  const page = 'data:image/jpeg;base64,/9j/AAAA';
  let n = 0;
  const m = mockFetch((url, c) => {
    if (/googleapis/.test(url)) {
      // The first Gemini call is refused for its output size: the retry must still carry the page.
      if (n++ === 0) return jsonRes({ error: { message: 'maxOutputTokens is too large' } }, 400);
      return jsonRes({ candidates: [{ content: { parts: [{ text: '{"text":"x","figures":[]}' }] }, finishReason: 'STOP' }] });
    }
    if (/anthropic/.test(url)) return jsonRes({ content: [{ type: 'text', text: '{}' }] });
    return jsonRes({ choices: [{ message: { content: '{}' } }] });
  });
  try {
    await new GeminiProvider({ apiKey: 'k' }).generate({ system: 'S', user: 'Read this page.', images: [page] });
    for (const call of m.calls) {
      assert.deepEqual(call.body.contents[0].parts, [{ inlineData: { mimeType: 'image/jpeg', data: '/9j/AAAA' } }, { text: 'Read this page.' }]);
    }
    assert.equal(m.calls.length, 2);
    await new AnthropicProvider({ apiKey: 'k' }).generate({ system: 'S', user: 'Read this page.', images: [page] });
    assert.deepEqual(m.calls.at(-1).body.messages[0].content, [
      { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: '/9j/AAAA' } },
      { type: 'text', text: 'Read this page.' },
    ]);
    // OpenAI, and Ollama / LM Studio through the same API: image_url parts with the data URL.
    await new OpenAIProvider({ preset: 'ollama', model: 'llava' }).generate({ system: 'S', user: 'Read this page.', images: [page] });
    assert.match(m.calls.at(-1).url, /^http:\/\/localhost:11434\/v1\/chat\/completions$/);
    assert.deepEqual(m.calls.at(-1).body.messages.at(-1).content, [
      { type: 'text', text: 'Read this page.' },
      { type: 'image_url', image_url: { url: page } },
    ]);
  } finally { m.restore(); }
});

test('Chrome built-in: a page picture goes in as an image Blob, in a session made for images', async () => {
  let made = null, asked = null, destroyed = 0;
  globalThis.LanguageModel = {
    availability: async () => 'available',
    create: async (opts) => { made = opts; return { prompt: async (msgs, o) => { asked = { msgs, o }; return '{"text":"x","figures":[]}'; }, destroy() { destroyed++; } }; },
  };
  try {
    const out = await new BuiltinProvider(mergeSettings(structuredClone(DEFAULTS), {})).generate({ system: 'S', user: 'Read this page.', schema: { type: 'object' }, images: ['data:image/png;base64,iVBORw0KGgo='] });
    assert.equal(out, '{"text":"x","figures":[]}');
    assert.ok(made.expectedInputs.some((i) => i.type === 'image'));
    const [msg] = asked.msgs;
    assert.equal(msg.role, 'user');
    assert.deepEqual(msg.content[0], { type: 'text', value: 'Read this page.' });
    assert.equal(msg.content[1].type, 'image');
    assert.ok(msg.content[1].value instanceof Blob);
    assert.equal(msg.content[1].value.type, 'image/png');
    assert.deepEqual(asked.o.responseConstraint, { type: 'object' });
    assert.equal(destroyed, 1, 'the picture session is not kept');
  } finally { delete globalThis.LanguageModel; releaseBuiltin(); }
});

test('Chrome built-in: a page picture is read in the card language, with download progress', async () => {
  const asked = [];
  let made = null, destroyed = 0;
  globalThis.LanguageModel = {
    availability: async (opts) => { asked.push(opts); return 'downloadable'; },
    create: async (opts) => {
      made = opts;
      const t = new EventTarget();
      opts.monitor?.(t);
      for (const loaded of [0, 0.3, 1]) t.dispatchEvent(Object.assign(new Event('downloadprogress'), { loaded }));
      return { prompt: async () => '{"text":"hola","figures":[]}', destroy() { destroyed++; } };
    },
  };
  const status = [];
  try {
    const s = mergeSettings(DEFAULTS, { gen: { language: 'Spanish' } });
    await new BuiltinProvider(s, (m) => status.push(m)).generate({ system: 'S', user: 'Read this page.', images: ['data:image/png;base64,iVBORw0KGgo='] });
    const want = { expectedInputs: [{ type: 'text', languages: ['en', 'es'] }, { type: 'image' }], expectedOutputs: [{ type: 'text', languages: ['es'] }] };
    assert.deepEqual(asked.at(-1), want, 'availability() is asked about the session create() loads');
    assert.deepEqual(made.expectedInputs, want.expectedInputs);
    assert.deepEqual(made.expectedOutputs, want.expectedOutputs);
    assert.ok(status.includes("Downloading Chrome's on-device model… 30% (one time)"), JSON.stringify(status));
    assert.equal(status.at(-1), '', 'the status line is cleared');
    assert.equal(destroyed, 1);
    // A Chrome that can't take pictures says so (no retry without the picture).
    let creates = 0;
    globalThis.LanguageModel = { availability: async () => 'available', create: async () => { creates++; throw new Error('NotSupportedError'); } };
    await assert.rejects(new BuiltinProvider(s).generate({ system: 'S', user: 'x', images: ['data:image/png;base64,iVBORw0KGgo='] }), /can't read pictures/);
    assert.equal(creates, 1);
  } finally { delete globalThis.LanguageModel; releaseBuiltin(); }
});

test('Chrome built-in: session per chunk, responseConstraint, too-long sections get split', async () => {
  const prompts = [];
  let created = 0;
  globalThis.LanguageModel = {
    availability: async () => 'available',
    create: async (opts) => {
      created++;
      const session = {
        contextWindow: 3000, contextUsage: 200,
        measureContextUsage: async (t) => Math.ceil(t.length / 4),
        clone: async () => session,
        prompt: async (text, o) => {
          prompts.push({ len: text.length, constraint: !!o?.responseConstraint, hint: !!o?.responseConstraint?.properties.cards.items.properties.hint, system: opts.initialPrompts?.[0]?.role });
          const t = /\[(\d+:\d{2})\]/.exec(text.split('TRANSCRIPT:')[1])?.[1] || '';
          return JSON.stringify({ cards: [{ ...CARD, front: `Q about ${t} ${prompts.length}`, t }] });
        },
        destroy() {},
      };
      return session;
    },
  };
  try {
    const s = mergeSettings(DEFAULTS, {});
    s.provider = 'builtin';
    s.gen.sectionMinutes = 40; // deliberately too big for a 3000-token window → must split
    const segs = [];
    for (let t = 0; t < 1800; t += 5) segs.push({ start: t, end: t + 5, text: `Sentence number ${t} explains a different idea in some detail for the learner.` });
    const out = await generateCards({ segs, settings: s });
    assert.ok(out.length > 1);
    assert.ok(prompts.every((p) => p.constraint && p.hint && p.system === 'system'));
    assert.ok(prompts.every((p) => p.len / 4 < 3000 * 0.8 + 500), 'every prompt fits the window');
    assert.equal(await BuiltinProvider.availability(), 'available');
  } finally { delete globalThis.LanguageModel; releaseBuiltin(); }
});

// A fake Chrome LanguageModel. `state` is what availability() says; create() fires
// downloadprogress the way Chrome does (0 → 1 even for a model already on disk).
function fakeNano({ state = 'available', progress = [0, 1] } = {}) {
  const log = { created: 0, destroyed: 0, sessions: [], monitors: 0 };
  globalThis.LanguageModel = {
    availability: async () => state,
    create: async (opts) => {
      log.created++;
      if (opts.monitor) {
        log.monitors++;
        const t = new EventTarget();
        opts.monitor(t);
        for (const loaded of progress) t.dispatchEvent(Object.assign(new Event('downloadprogress'), { loaded }));
      }
      const session = {
        dead: false,
        contextWindow: 9000, contextUsage: 100,
        measureContextUsage: async (x) => Math.ceil(x.length / 4),
        clone: async () => { if (session.dead) throw new DOMException('The session was destroyed.', 'InvalidStateError'); return { prompt: session.prompt, destroy() {} }; },
        prompt: async () => JSON.stringify({ cards: [{ ...CARD, front: `Q ${log.created}-${Math.random()}` }] }),
        destroy() { session.dead = true; log.destroyed++; },
      };
      log.sessions.push(session);
      return session;
    },
  };
  return log;
}
// Fresh settings for each test (mergeSettings copies DEFAULTS, so changing s.gen changes only this copy).
const nanoSettings = () => { const s = mergeSettings(structuredClone(DEFAULTS), {}); s.provider = 'builtin'; return s; };
const SEGS = [{ start: 0, end: 30, text: 'ATP is the energy currency of the cell and powers most of its work.' }];

test('Chrome built-in: "Download model now" shows the progress and closes the session it made', async () => {
  const log = fakeNano({ state: 'downloadable', progress: [0, 0.5, 1] });
  const status = [];
  try {
    await new BuiltinProvider(nanoSettings(), (m) => status.push(m)).download();
    assert.equal(log.created, 1);
    assert.equal(log.destroyed, 1, 'the model is not left loaded in memory');
    assert.ok(status.includes("Downloading Chrome's on-device model… 50% (one time)"), JSON.stringify(status));
  } finally { delete globalThis.LanguageModel; releaseBuiltin(); }
});

test('Chrome built-in: a model already on the computer never says "Downloading"', async () => {
  const log = fakeNano({ state: 'available' });
  const status = [];
  try {
    await generateCards({ segs: SEGS, settings: nanoSettings(), onStatus: (m) => status.push(m) });
    assert.ok(!status.some((m) => /Download/i.test(m)), JSON.stringify(status));
    assert.ok(status.includes("Starting Chrome's on-device AI…"), JSON.stringify(status));
    assert.equal(status.at(-1) === '' || !/Starting/.test(status.at(-1)), true, 'the start message is cleared');
    assert.equal(log.monitors, 0);
  } finally { delete globalThis.LanguageModel; releaseBuiltin(); }
});

test('Chrome built-in: when availability() can\'t tell, 0% → 100% is loading, not downloading', async () => {
  fakeNano({ state: 'available' });
  globalThis.LanguageModel.availability = async () => { throw new Error('old Chrome'); };
  const status = [];
  try {
    await generateCards({ segs: SEGS, settings: nanoSettings(), onStatus: (m) => status.push(m) });
    assert.ok(!status.some((m) => /Download/i.test(m)), JSON.stringify(status));
  } finally { delete globalThis.LanguageModel; releaseBuiltin(); }
});

test('Chrome built-in: a real first download shows its progress', async () => {
  fakeNano({ state: 'downloadable', progress: [0, 0.4, 1] });
  const status = [];
  try {
    await generateCards({ segs: SEGS, settings: nanoSettings(), onStatus: (m) => status.push(m) });
    assert.ok(status.includes("Downloading Chrome's on-device model… 40% (one time)"), JSON.stringify(status));
    assert.ok(status.includes('Download finished. Starting the model…'), JSON.stringify(status));
  } finally { delete globalThis.LanguageModel; releaseBuiltin(); }
});

test('Chrome built-in: the next run reuses the warm model, and starts it again if Chrome dropped it', async () => {
  const log = fakeNano({ state: 'available' });
  const status = [];
  try {
    const a = await generateCards({ segs: SEGS, settings: nanoSettings() });
    const b = await generateCards({ segs: SEGS, settings: nanoSettings(), onStatus: (m) => status.push(m) });
    assert.ok(a.length && b.length);
    assert.equal(log.created, 1, 'one model start for two runs');
    assert.equal(log.destroyed, 0, 'kept between runs');
    assert.ok(!status.some((m) => /Starting/.test(m)), 'the second run starts straight away');
    // Chrome threw the kept session away (memory pressure): the next run starts it once more.
    log.sessions[0].dead = true;
    const c = await generateCards({ segs: SEGS, settings: nanoSettings() });
    assert.ok(c.length);
    assert.equal(log.created, 2);
    // Freed on request (and after 5 idle minutes).
    releaseBuiltin();
    assert.equal(log.sessions[1].dead, true);
  } finally { delete globalThis.LanguageModel; releaseBuiltin(); }
});

test('Chrome built-in: warming up while the person chooses makes Make cards start at once', async () => {
  const log = fakeNano({ state: 'available' });
  const status = [];
  try {
    const meta = { title: 'Cell biology' };
    // Two renders in a row (or a warm-up already on its way) load the model once.
    const [w1, w2] = await Promise.all([warmUpCards(nanoSettings(), { segs: SEGS, meta }), warmUpCards(nanoSettings(), { segs: SEGS, meta })]);
    assert.deepEqual([w1, w2], ['ready', 'ready']);
    assert.equal(log.created, 1);
    const cards = await generateCards({ segs: SEGS, meta, settings: nanoSettings(), onStatus: (m) => status.push(m) });
    assert.ok(cards.length);
    assert.equal(log.created, 1, 'the run used the warmed session');
    assert.ok(!status.some((m) => /Starting|Download/.test(m)), JSON.stringify(status));
    // Other settings (another card style): a new session, made before the old one goes.
    const deep = nanoSettings(); deep.gen.mode = 'deep';
    assert.equal(await warmUpCards(deep, { segs: SEGS, meta }), 'ready');
    assert.equal(log.created, 2);
    assert.equal(log.sessions[0].dead, true);
    assert.equal(log.sessions[1].dead, false);
  } finally { delete globalThis.LanguageModel; releaseBuiltin(); }
});

test('Chrome built-in: no warm-up when the model isn\'t on the computer, or for other AIs', async () => {
  const log = fakeNano({ state: 'downloadable' });
  try {
    assert.equal(await warmUpCards(nanoSettings(), { segs: SEGS }), 'skipped', 'a 2 GB download waits for a click');
    assert.equal(log.created, 0);
    const other = nanoSettings(); other.provider = 'gemini';
    assert.equal(await warmUpCards(other, { segs: SEGS }), 'skipped');
    assert.equal(await warmUpCards(nanoSettings(), { segs: [] }), 'skipped');
  } finally { delete globalThis.LanguageModel; releaseBuiltin(); }
});

test('Chrome built-in: a run that starts while a warm-up loads leaves one session, not two', async () => {
  // Each create() waits until the test lets it finish, so the warm-up and the run load at once.
  const log = fakeNano({ state: 'available' });
  const create = globalThis.LanguageModel.create;
  const loading = new Map(); // instructions → finish
  globalThis.LanguageModel.create = (opts) => new Promise((resolve) => loading.set(opts.initialPrompts[0].content, () => resolve(create(opts))));
  const settle = async () => { for (let i = 0; i < 500 && loading.size < 2; i++) await new Promise((r) => setImmediate(r)); };
  try {
    const meta = { title: 'Cell biology' };
    const deep = nanoSettings(); deep.gen.mode = 'deep'; // other instructions: the run can't use the warm-up
    const warming = warmUpCards(nanoSettings(), { segs: SEGS, meta });
    const running = generateCards({ segs: SEGS, meta, settings: deep });
    await settle();
    assert.equal(loading.size, 2, 'both are loading');
    loading.get(cardRun(nanoSettings(), { segs: SEGS, meta }).system)(); // the warm-up finishes first and keeps its session…
    assert.equal(await warming, 'ready');
    loading.get(cardRun(deep, { segs: SEGS, meta }).system)(); // …then the run keeps its own: the warm-up's must go
    assert.ok((await running).length);
    assert.equal(log.sessions.length, 2);
    assert.equal(log.sessions[0].dead, true, 'the warm-up\'s session is freed');
    assert.equal(log.sessions[1].dead, false, 'the run\'s session stays warm');
  } finally { delete globalThis.LanguageModel; releaseBuiltin(); }
});

test('Chrome built-in: cancelling a run that waits for a warm-up stops at once', async () => {
  fakeNano({ state: 'available' });
  const create = globalThis.LanguageModel.create;
  const gates = [];
  globalThis.LanguageModel.create = (opts) => new Promise((resolve) => gates.push(() => resolve(create(opts))));
  const ticks = async (n = 50) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };
  try {
    const meta = { title: 'Cell biology' };
    const warming = warmUpCards(nanoSettings(), { segs: SEGS, meta });
    await ticks();
    assert.equal(gates.length, 1, 'the warm-up is loading');
    const ac = new AbortController();
    const running = generateCards({ segs: SEGS, meta, settings: nanoSettings(), signal: ac.signal });
    await ticks();
    ac.abort();
    const ended = await Promise.race([running.then(() => 'finished', (e) => e.name), new Promise((r) => setTimeout(() => r('still waiting'), 300))]);
    assert.equal(ended, 'AbortError');
    gates[0]();
    assert.equal(await warming, 'ready', 'the warm-up itself carries on');
  } finally { delete globalThis.LanguageModel; releaseBuiltin(); }
});

test('Chrome built-in: the kept session is freed after idle minutes even without dispose()', async (t) => {
  const log = fakeNano({ state: 'available' });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  try {
    // The settings page's "Test" button calls generate() and never dispose().
    const out = await new BuiltinProvider(nanoSettings()).generate({ system: 'Reply with JSON only.', user: 'Return {"ok": true}.' });
    assert.ok(out);
    assert.equal(log.sessions[0].dead, false);
    t.mock.timers.tick(5 * 60 * 1000);
    assert.equal(log.sessions[0].dead, true);
  } finally { delete globalThis.LanguageModel; releaseBuiltin(); }
});

test('Chrome built-in: unsupported browser explains what to do', async () => {
  const s = mergeSettings(DEFAULTS, {});
  s.provider = 'builtin';
  await assert.rejects(generateCards({ segs: [{ start: 0, end: 5, text: 'hello world this is a test' }], settings: s }), (e) => /Gemini/.test(e.hint));
  assert.equal(await BuiltinProvider.availability(), 'unsupported');
});

test('OpenAI strict json_schema carries hint; cards get hint and transcript context', async () => {
  const m = mockFetch((url, c) => {
    const t = /\[(\d+:\d{2})\]/.exec(c.body.messages.at(-1).content.split('TRANSCRIPT:')[1])?.[1] || '';
    return jsonRes({ choices: [{ message: { content: JSON.stringify({ cards: [
      { ...CARD, hint: 'A molecule', t },
      { type: 'basic', front: 'Which gas do plants release?', back: 'Oxygen', hint: 'oxygen', extra: '', t, tags: [] },
    ] }) } }] });
  });
  try {
    const s = mergeSettings(DEFAULTS, {});
    s.provider = 'openai';
    s.providers.openai = { preset: 'openai', baseUrl: 'https://mock.local/v1', apiKey: 'k', model: 'm' };
    const segs = [];
    for (let t = 0; t < 120; t += 5) segs.push({ start: t, end: t + 5, text: `Line ${t} says something.` });
    const out = await generateCards({ segs, settings: s });
    const rf = m.calls[0].body.response_format;
    assert.equal(rf.type, 'json_schema');
    assert.equal(rf.json_schema.strict, true);
    assert.ok(rf.json_schema.schema.properties.cards.items.required.includes('hint'));
    assert.equal(out[0].hint, 'A molecule');
    assert.equal(out[1].hint, '', 'hint that is the answer is dropped');
    assert.match(out[0].context, /Line 0 says something\./);
  } finally { m.restore(); }
});

test('rewriteCard "hint" returns the same card with a new hint; cardsFromText adds context', async () => {
  const { rewriteCard, cardsFromText } = await import('../extension/lib/generate.js');
  let reply;
  const m = mockFetch(() => jsonRes({ choices: [{ message: { content: JSON.stringify({ cards: [reply] }) } }] }));
  try {
    const s = mergeSettings(DEFAULTS, {});
    s.provider = 'openai';
    s.providers.openai = { preset: 'openai', baseUrl: 'https://mock.local/v1', apiKey: 'k', model: 'm' };
    const card = { id: 'c1', type: 'basic', front: 'What is ATP?', back: 'Energy currency', hint: '', extra: 'x', context: 'ctx', t: 12, tags: ['bio'], selected: true };
    reply = { type: 'basic', front: 'Changed?', back: 'Changed', hint: 'Think about what cells spend', extra: '', t: '0:12', tags: [] };
    const [out] = await rewriteCard({ card, how: 'hint', settings: s });
    assert.deepEqual(out, { ...card, hint: 'Think about what cells spend' });
    assert.match(m.calls[0].body.messages.at(-1).content, /Write a good "hint"/);
    reply = { ...reply, hint: 'Energy currency' };
    await assert.rejects(rewriteCard({ card, how: 'hint', settings: s }));
    // Other rewrites keep the old hint and the card's context.
    reply = { type: 'basic', front: 'What do cells use as energy currency?', back: 'ATP', hint: '', extra: '', t: '', tags: [] };
    const [simpler] = await rewriteCard({ card: { ...card, hint: 'Three letters' }, how: 'simpler', settings: s });
    assert.equal(simpler.hint, 'Three letters');
    assert.equal(simpler.context, 'ctx');
    // A picture question keeps its picture on the question side.
    const pic = { ...card, front: 'In the diagram, what is the part labeled A?', back: 'The nucleus', t: null, page: 3, image: 'data:image/jpeg;base64,AAAA', imageSide: 'front' };
    reply = { type: 'basic', front: 'What is part A in the diagram?', back: 'Nucleus', hint: '', extra: '', t: '3', tags: [] };
    const [pictured] = await rewriteCard({ card: pic, how: 'simpler', settings: s });
    assert.equal(pictured.image, pic.image);
    assert.equal(pictured.imageSide, 'front');
    assert.equal(pictured.page, 3);
    reply = { type: 'basic', front: 'What does chlorophyll absorb?', back: 'red and blue light', hint: 'Two colours', extra: '', t: '', tags: [] };
    const [fromText] = await cardsFromText({ text: 'Plants are green. Chlorophyll absorbs red and blue light. It reflects green.', settings: s });
    assert.equal(fromText.context, 'Chlorophyll absorbs red and blue light.');
    assert.equal(fromText.hint, 'Two colours');
  } finally { m.restore(); }
});

test('model JSON with LaTeX in single backslashes: no card lost, no \\frac turned into a form feed', async () => {
  const { parseCardsJson, repairJson } = await import('../extension/lib/providers.js');
  const { parseOcr } = await import('../extension/lib/pdf-ocr.js');
  const card = (front, back = '4', extra = '') => `{"type":"basic","front":"${front}","back":"${back}","hint":"","extra":"${extra}","t":"0:10","tags":[]}`;
  // "\(" and "\lim" are not JSON escapes: JSON.parse refused the whole reply and the card was lost.
  const bad = String.raw`{"cards":[${card(String.raw`What is \( \lim_{x \to 2} x^2 \)?`, String.raw`\( 4 \)`)}]}`;
  assert.deepEqual(parseCardsJson(bad).map((c) => [c.front, c.back]), [[String.raw`What is \( \lim_{x \to 2} x^2 \)?`, String.raw`\( 4 \)`]]);
  // "\frac", "\times", "\beta", "\rho", "\neq", "\theta" are JSON escapes (form feed, tab, …): read as LaTeX.
  const tex = String.raw`{"cards":[${card(String.raw`Simplify \\( \frac{1}{2} \times \beta \rho \\)`, String.raw`\\( \theta \neq 0 \\)`, String.raw`<ol><li>\\( \text{m/s} \\)</li></ol>`)}]}`;
  const [t] = parseCardsJson(tex);
  assert.equal(t.front, String.raw`Simplify \( \frac{1}{2} \times \beta \rho \)`);
  assert.equal(t.back, String.raw`\( \theta \neq 0 \)`);
  assert.equal(t.extra, String.raw`<ol><li>\( \text{m/s} \)</li></ol>`);
  // The same from an API that hands back an object (Claude's tool call).
  assert.equal(parseCardsJson({ cards: [{ type: 'basic', front: 'What is \\( \frac{a}{b} \\)?', back: 'x' }] })[0].front, 'What is \\( \\frac{a}{b} \\)?');
  // Prose keeps its line breaks, accents and quotes; valid JSON is left exactly as it was.
  const prose = { cards: [{ type: 'basic', front: 'Say "café"?', back: 'Yes', extra: 'Line one\ne.g. two\tthree', hint: '', t: '', tags: [] }] };
  assert.equal(repairJson(JSON.stringify(prose)), JSON.stringify(prose));
  assert.deepEqual(parseCardsJson(JSON.stringify(prose)), prose.cards);
  assert.equal(parseCardsJson(String.raw`{"cards":[${card(String.raw`Caf\u00e9 \"x\"?`)}]}`)[0].front, 'Café "x"?');
  // A raw line break inside a string (small local models) and a cut-off reply.
  assert.equal(parseCardsJson(`{"cards":[${card('Two\nlines?')}]}`)[0].front, 'Two\nlines?');
  const cut = String.raw`{"cards":[${card(String.raw`What is \( \sqrt{9} \)?`, '3')},{"type":"basic","front":"What is \( \sqr`;
  assert.deepEqual(parseCardsJson(cut).map((c) => c.front), [String.raw`What is \( \sqrt{9} \)?`]);
  // A page read from a picture: the same.
  assert.equal(parseOcr(String.raw`{"text":"\( v = \frac{d}{t} \)","figures":[]}`).text, String.raw`\( v = \frac{d}{t} \)`);
});

test('a local model writing LaTeX with single backslashes still makes its cards', async () => {
  const replyText = String.raw`{"cards":[{"type":"basic","front":"What is \( \frac{d}{dx} x^2 \)?","back":"\( 2x \)","hint":"","extra":"","t":"0:05","tags":["calculus"]}]}`;
  const m = mockFetch(() => jsonRes({ choices: [{ message: { content: replyText } }] }));
  try {
    const s = mergeSettings(structuredClone(DEFAULTS), {});
    s.provider = 'openai';
    s.providers.openai = { preset: 'ollama', model: 'llama3' };
    const out = await generateCards({ segs: [{ start: 0, end: 30, text: 'The derivative of x squared is 2x, by the power rule.' }], settings: s });
    assert.equal(out.length, 1);
    assert.match(out[0].front, /\\frac\{d\}\{dx\}/);
    assert.ok(!/[\f\t]/.test(out[0].front));
  } finally { m.restore(); }
});
