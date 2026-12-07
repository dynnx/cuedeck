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
          prompts.push({ len: text.length, constraint: !!o?.responseConstraint, system: opts.initialPrompts?.[0]?.role });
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
    assert.ok(prompts.every((p) => p.constraint && p.system === 'system'));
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
