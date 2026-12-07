import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GeminiProvider, AnthropicProvider, BuiltinProvider } from '../extension/lib/providers.js';
import { generateCards } from '../extension/lib/generate.js';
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
  } finally { delete globalThis.LanguageModel; }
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
    reply = { type: 'basic', front: 'What does chlorophyll absorb?', back: 'red and blue light', hint: 'Two colours', extra: '', t: '', tags: [] };
    const [fromText] = await cardsFromText({ text: 'Plants are green. Chlorophyll absorbs red and blue light. It reflects green.', settings: s });
    assert.equal(fromText.context, 'Chlorophyll absorbs red and blue light.');
    assert.equal(fromText.hint, 'Two colours');
  } finally { m.restore(); }
});
