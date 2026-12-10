// GitHub device-flow sign-in (extension/lib/github-auth.js) against a fake fetch: no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  requestDeviceCode, pollForToken, signInWithCode, AuthError,
  DEVICE_CODE_URL, ACCESS_TOKEN_URL, GRANT_TYPE,
} from '../extension/lib/github-auth.js';

/** A fetch that answers from a list, in order, and records each request. */
function fakeFetch(answers) {
  const calls = [];
  const fn = async (url, opts) => {
    calls.push({ url, opts, params: Object.fromEntries(new URLSearchParams(opts.body)) });
    const a = answers.shift();
    if (!a) throw new Error('no more answers');
    if (a instanceof Error) throw a;
    return { ok: (a.status || 200) < 400, status: a.status || 200, json: async () => a.body };
  };
  fn.calls = calls;
  return fn;
}

/** A clock that only moves when sleep is called. */
function fakeTime() {
  let t = 1_000_000;
  const waits = [];
  return { now: () => t, sleep: async (ms) => { waits.push(ms); t += ms; }, waits };
}

const CODE = { device_code: 'dev123', user_code: 'WDJB-MJHT', verification_uri: 'https://github.com/login/device', expires_in: 900, interval: 5 };

test('requestDeviceCode posts client_id and gist scope as JSON-accepting form', async () => {
  const f = fakeFetch([{ body: CODE }]);
  const dc = await requestDeviceCode({ clientId: 'Iv1.abc', fetch: f });
  assert.deepEqual(dc, { deviceCode: 'dev123', userCode: 'WDJB-MJHT', verificationUri: 'https://github.com/login/device', interval: 5, expiresIn: 900 });
  const c = f.calls[0];
  assert.equal(c.url, DEVICE_CODE_URL);
  assert.equal(c.opts.method, 'POST');
  assert.equal(c.opts.headers.Accept, 'application/json');
  assert.deepEqual(c.params, { client_id: 'Iv1.abc', scope: 'gist' });
});

test('requestDeviceCode without a client id fails before any request', async () => {
  const f = fakeFetch([]);
  await assert.rejects(requestDeviceCode({ clientId: '', fetch: f }), (e) => e instanceof AuthError && e.code === 'config');
  assert.equal(f.calls.length, 0);
});

test('requestDeviceCode reports a disabled device flow and network errors', async () => {
  await assert.rejects(requestDeviceCode({ clientId: 'x', fetch: fakeFetch([{ body: { error: 'device_flow_disabled' } }]) }), (e) => e.code === 'config');
  await assert.rejects(requestDeviceCode({ clientId: 'x', fetch: fakeFetch([new TypeError('Failed to fetch')]) }), (e) => e.code === 'network');
  await assert.rejects(requestDeviceCode({ clientId: 'x', fetch: fakeFetch([{ status: 500, body: null }]) }), (e) => e.code === 'github');
});

test('pollForToken waits through authorization_pending, then returns the token', async () => {
  const f = fakeFetch([{ body: { error: 'authorization_pending' } }, { body: { error: 'authorization_pending' } }, { body: { access_token: 'gho_tok', token_type: 'bearer', scope: 'gist' } }]);
  const clock = fakeTime();
  const tok = await pollForToken({ clientId: 'cid', deviceCode: 'dev123', interval: 5, expiresIn: 900, fetch: f, ...clock });
  assert.equal(tok, 'gho_tok');
  assert.deepEqual(clock.waits, [5000, 5000, 5000]);
  assert.equal(f.calls.length, 3);
  assert.equal(f.calls[0].url, ACCESS_TOKEN_URL);
  assert.deepEqual(f.calls[0].params, { client_id: 'cid', device_code: 'dev123', grant_type: GRANT_TYPE });
});

test('slow_down lengthens the interval (to the one GitHub sends, or by 5 s)', async () => {
  const f = fakeFetch([{ body: { error: 'slow_down', interval: 10 } }, { body: { error: 'slow_down' } }, { body: { error: 'authorization_pending' } }, { body: { access_token: 't' } }]);
  const clock = fakeTime();
  await pollForToken({ clientId: 'c', deviceCode: 'd', interval: 5, fetch: f, ...clock });
  assert.deepEqual(clock.waits, [5000, 10000, 15000, 15000]);
});

test('expired_token and access_denied stop with their own codes', async () => {
  const clock = fakeTime();
  await assert.rejects(pollForToken({ clientId: 'c', deviceCode: 'd', fetch: fakeFetch([{ body: { error: 'expired_token' } }]), ...clock }),
    (e) => e instanceof AuthError && e.code === 'expired');
  await assert.rejects(pollForToken({ clientId: 'c', deviceCode: 'd', fetch: fakeFetch([{ body: { error: 'authorization_pending' } }, { body: { error: 'access_denied' } }]), ...clock }),
    (e) => e.code === 'denied');
});

test('polling stops once the code has expired locally', async () => {
  const answers = Array.from({ length: 10 }, () => ({ body: { error: 'authorization_pending' } }));
  const f = fakeFetch(answers);
  const clock = fakeTime();
  await assert.rejects(pollForToken({ clientId: 'c', deviceCode: 'd', interval: 5, expiresIn: 12, fetch: f, ...clock }), (e) => e.code === 'expired');
  assert.equal(f.calls.length, 2); // at 5 s and 10 s; at 15 s the 12 s code is gone
});

test('an aborted signal cancels polling', async () => {
  const ctrl = new AbortController();
  const f = fakeFetch([{ body: { error: 'authorization_pending' } }, { body: { access_token: 'never' } }]);
  let polls = 0;
  const sleep = async () => { if (polls === 1) ctrl.abort(); };
  await assert.rejects(pollForToken({ clientId: 'c', deviceCode: 'd', fetch: f, sleep, signal: ctrl.signal, onPoll: () => { polls++; } }), (e) => e.code === 'cancelled');
  assert.equal(f.calls.length, 1);
});

test('the default sleep rejects at once on an aborted signal', async () => {
  const ctrl = new AbortController();
  ctrl.abort();
  const f = fakeFetch([]);
  await assert.rejects(pollForToken({ clientId: 'c', deviceCode: 'd', fetch: f, signal: ctrl.signal }), (e) => e.code === 'cancelled');
  assert.equal(f.calls.length, 0);
});

test('signInWithCode shows the code, then resolves with the token', async () => {
  const f = fakeFetch([{ body: CODE }, { body: { error: 'authorization_pending' } }, { body: { access_token: 'gho_ok' } }]);
  const clock = fakeTime();
  let shown = null;
  const tok = await signInWithCode({ clientId: 'cid', fetch: f, ...clock, onCode: (c) => { shown = c; } });
  assert.equal(tok, 'gho_ok');
  assert.deepEqual(shown, { userCode: 'WDJB-MJHT', verificationUri: 'https://github.com/login/device', expiresIn: 900 });
  assert.equal(f.calls[0].url, DEVICE_CODE_URL);
  assert.equal(f.calls[1].url, ACCESS_TOKEN_URL);
});

test('a dropped connection or a GitHub hiccup while waiting for approval keeps polling, a bit slower', async () => {
  const f = fakeFetch([
    { body: { error: 'authorization_pending' } },
    new TypeError('Failed to fetch'),
    { status: 502, body: null },
    { status: 503, body: { message: 'unavailable' } },
    { body: { access_token: 'gho_ok' } },
  ]);
  const clock = fakeTime();
  const tok = await pollForToken({ clientId: 'c', deviceCode: 'd', interval: 5, fetch: f, ...clock });
  assert.equal(tok, 'gho_ok');
  assert.deepEqual(clock.waits, [5000, 5000, 10000, 15000, 20000]);
  // Still bounded by the code's lifetime.
  const down = fakeFetch(Array.from({ length: 20 }, () => new TypeError('offline')));
  await assert.rejects(pollForToken({ clientId: 'c', deviceCode: 'd', interval: 5, expiresIn: 60, fetch: down, ...fakeTime() }), (e) => e.code === 'expired');
  // A 4xx without an OAuth error still stops at once.
  await assert.rejects(pollForToken({ clientId: 'c', deviceCode: 'd', fetch: fakeFetch([{ status: 422, body: null }]), ...fakeTime() }), (e) => e.code === 'github');
});
