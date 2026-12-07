import { test } from 'node:test';
import assert from 'node:assert/strict';
import { client } from '../extension/lib/anki-connect.js';

function withFetch(impl, fn) {
  const orig = globalThis.fetch;
  globalThis.fetch = impl;
  return fn().finally(() => { globalThis.fetch = orig; });
}

test('AnkiConnect reply is returned', () => withFetch(
  async () => new Response('{"result": 6, "error": null}'),
  async () => assert.equal(await client().call('version'), 6)));

test('another program on the port is named, not "unexpected reply"', () => withFetch(
  async () => new Response('<!DOCTYPE HTML><html><body>Error code: 501 Unsupported method (POST)</body></html>', { status: 501 }),
  async () => {
    await assert.rejects(client('http://127.0.0.1:8765').call('version'), (e) => {
      assert.match(e.message, /Another program is using port 8765/);
      assert.match(e.hint, /quit and reopen Anki/);
      return true;
    });
  }));

test('nothing listening says to open or restart Anki', () => withFetch(
  async () => { throw new TypeError('Failed to fetch'); },
  async () => {
    await assert.rejects(client().call('version'), (e) => {
      assert.match(e.message, /Can't reach Anki/);
      assert.match(e.hint, /2055492159/);
      return true;
    });
  }));
