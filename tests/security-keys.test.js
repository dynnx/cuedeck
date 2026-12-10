// API keys and the GitHub token: never in files, never sent to a server they weren't entered for,
// and imported files can't change an object's prototype. Regression tests for holes that were fixed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeImport } from '../extension/lib/import-merge.js';
import { DEFAULTS, mergeSettings, withoutSecrets, importSettings, switchOpenAIPreset } from '../extension/lib/settings.js';
import { OpenAIProvider } from '../extension/lib/providers.js';
import { gh } from '../extension/lib/sync.js';

test('imports: "__proto__" in a file never changes an object\'s prototype', () => {
  const file = JSON.parse('{"id":"a","cards":[],"__proto__":{"polluted":1}}');
  const merged = mergeImport({ id: 'a', cards: [], source: { title: 't' } }, file);
  assert.equal(Object.getPrototypeOf(merged), Object.prototype);
  assert.equal(merged.polluted, undefined);
  const s = mergeSettings(DEFAULTS, JSON.parse('{"__proto__":{"polluted":1},"gen":{"__proto__":{"evil":1}}}'));
  assert.equal(Object.getPrototypeOf(s), Object.prototype);
  assert.equal(Object.getPrototypeOf(s.gen), Object.prototype);
  assert.equal(s.polluted, undefined);
  assert.equal({}.polluted, undefined);
});

function withKeys() {
  const s = structuredClone(DEFAULTS);
  s.providers.gemini.apiKey = 'gem-key';
  s.providers.anthropic.apiKey = 'ant-key';
  s.providers.openai = { preset: 'openai', baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-openai', model: 'gpt' };
  s.stt.openaiKey = 'gsk-stt';
  s.anki.key = 'anki-key';
  s.sync.token = 'ghp-token';
  return s;
}

test('backups and settings files never carry keys or the GitHub token', () => {
  const out = JSON.stringify(withoutSecrets(withKeys()));
  for (const k of ['gem-key', 'ant-key', 'sk-openai', 'gsk-stt', 'anki-key', 'ghp-token']) assert.ok(!out.includes(k), k);
  const kept = withKeys();
  kept.providers.openai.savedKeys = { groq: 'gsk-saved' };
  assert.ok(!JSON.stringify(withoutSecrets(kept)).includes('gsk-saved'));
  assert.equal(withoutSecrets(kept).gen.mode, DEFAULTS.gen.mode, 'the rest stays');
});

test('importing settings can\'t send this computer\'s keys to another server', () => {
  const cur = withKeys();
  // A shared settings file that points the services elsewhere, without keys of its own.
  const next = importSettings(cur, {
    providers: { openai: { preset: 'custom', baseUrl: 'https://evil.example/v1' } },
    stt: { openaiBaseUrl: 'https://evil.example/stt' },
    anki: { url: 'https://evil.example/anki' },
    sync: { token: 'ghp-attacker' },
  });
  assert.equal(next.providers.openai.baseUrl, 'https://evil.example/v1');
  assert.equal(next.providers.openai.apiKey, '');
  assert.equal(next.providers.openai.savedKeys.openai, 'sk-openai', 'kept aside for OpenAI');
  assert.equal(next.stt.openaiKey, '');
  assert.equal(next.anki.key, '');
  assert.equal(next.sync.token, 'ghp-token', 'a file never brings a GitHub token');
  assert.equal(next.providers.gemini.apiKey, 'gem-key');
  // Same servers: the keys stay.
  const same = importSettings(cur, { gen: { mode: 'math' }, stt: { openaiBaseUrl: cur.stt.openaiBaseUrl }, providers: {} });
  assert.equal(same.gen.mode, 'math');
  assert.equal(same.providers.openai.apiKey, 'sk-openai');
  assert.equal(same.stt.openaiKey, 'gsk-stt');
  assert.equal(same.sync.token, 'ghp-token');
  // A file with its own key for its own server is taken as it is.
  const own = importSettings(cur, { providers: { openai: { preset: 'custom', baseUrl: 'https://x.example/v1', apiKey: 'their-key' } } });
  assert.equal(own.providers.openai.apiKey, 'their-key');
});

test('OpenAI-compatible: switching service puts the key aside; local servers never get a key', () => {
  let o = { preset: 'openai', baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-openai', model: 'gpt' };
  o = switchOpenAIPreset(o, 'groq', 'https://api.groq.com/openai/v1');
  assert.equal(o.apiKey, '');
  assert.equal(o.model, '');
  o = { ...o, apiKey: 'gsk-groq' };
  o = switchOpenAIPreset(o, 'openai', 'https://api.openai.com/v1');
  assert.equal(o.apiKey, 'sk-openai');
  assert.equal(switchOpenAIPreset(o, 'groq', 'x').apiKey, 'gsk-groq');
  assert.ok(!JSON.stringify(switchOpenAIPreset(o, 'ollama', 'http://localhost:11434/v1')).includes('"apiKey":"sk'));
  const local = new OpenAIProvider({ preset: 'ollama', baseUrl: 'http://localhost:11434/v1', apiKey: 'sk-left-over' });
  assert.equal(local.headers().authorization, undefined);
  const remote = new OpenAIProvider({ preset: 'openai', apiKey: 'sk-openai' });
  assert.equal(remote.headers().authorization, 'Bearer sk-openai');
});

test('the GitHub token only ever goes to GitHub\'s API', async () => {
  const sent = [];
  const fetchFn = async (url, init) => { sent.push([url, init.headers.Authorization]); return { ok: true, text: async () => '{}' }; };
  await gh(fetchFn, 'ghp-token', 'GET', '/gists/abc');
  assert.deepEqual(sent, [['https://api.github.com/gists/abc', 'Bearer ghp-token']]);
  for (const path of ['https://evil.example/gists', 'https://api.github.com.evil.example/x', 'http://api.github.com/gists']) {
    await assert.rejects(gh(fetchFn, 'ghp-token', 'GET', path), /Only GitHub/);
  }
  assert.equal(sent.length, 1);
});
