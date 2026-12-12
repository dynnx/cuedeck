// The side panel's update check (extension/sidepanel/update-notice.js): version order, the
// once-a-day cache and dismissing a version. Fake fetch and storage: no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  compareVersions, parseVersion, releaseInfo, latestRelease, pendingUpdate, updatesItself,
  CHECK_KEY, DISMISS_KEY, CHECK_EVERY, RELEASES_URL,
} from '../extension/sidepanel/update-notice.js';

function memStorage(init = {}) {
  const data = { ...init };
  return {
    data,
    get: async (k) => (k in data ? { [k]: data[k] } : {}),
    set: async (o) => { Object.assign(data, o); },
  };
}

function fakeFetch(answer) {
  const calls = [];
  const fn = async (url, opts) => {
    calls.push({ url, opts });
    if (answer instanceof Error) throw answer;
    return { ok: (answer.status || 200) < 400, status: answer.status || 200, json: async () => answer.body };
  };
  fn.calls = calls;
  return fn;
}

const RELEASE = {
  tag_name: 'v1.4.1', html_url: 'https://github.com/dynnx/cuedeck/releases/tag/v1.4.1', draft: false, prerelease: false,
  assets: [{ name: 'cuedeck-extension-1.4.1.zip', browser_download_url: 'https://github.com/dynnx/cuedeck/releases/download/v1.4.1/cuedeck-extension-1.4.1.zip' }],
};

test('versions compare as semver, leading v ignored', () => {
  assert.equal(compareVersions('v1.4.1', '1.4.0'), 1);
  assert.equal(compareVersions('1.4.0', '1.4.0'), 0);
  assert.equal(compareVersions('1.4', '1.4.0'), 0);
  assert.equal(compareVersions('1.10.0', '1.9.9'), 1);
  assert.equal(compareVersions('1.3.9', '1.4.0'), -1);
  assert.equal(compareVersions('2.0.0', '1.99.99'), 1);
  assert.equal(compareVersions('1.4.0', '1.4.0-beta.1'), 1);
  assert.equal(compareVersions('1.4.0-beta.1', '1.4.0'), -1);
  assert.equal(compareVersions('nightly', '1.0.0'), 0);
  assert.equal(parseVersion('banana'), null);
});

test('releaseInfo prefers the extension zip and skips drafts and pre-releases', () => {
  assert.deepEqual(releaseInfo(RELEASE), { version: '1.4.1', url: RELEASE.assets[0].browser_download_url, page: RELEASE.html_url });
  assert.equal(releaseInfo({ ...RELEASE, assets: [] }).url, RELEASE.html_url);
  assert.equal(releaseInfo({ ...RELEASE, prerelease: true }), null);
  assert.equal(releaseInfo({ ...RELEASE, draft: true }), null);
  assert.equal(releaseInfo({ ...RELEASE, tag_name: 'latest' }), null);
});

test('checks at most once a day and caches the answer', async () => {
  const storage = memStorage();
  const f = fakeFetch({ body: RELEASE });
  const t0 = 1_800_000_000_000;
  const a = await latestRelease({ fetch: f, storage, now: t0 });
  assert.equal(a.version, '1.4.1');
  assert.equal(f.calls[0].url, RELEASES_URL);
  assert.equal(storage.data[CHECK_KEY].at, t0);
  await latestRelease({ fetch: f, storage, now: t0 + CHECK_EVERY - 1 });
  assert.equal(f.calls.length, 1);
  await latestRelease({ fetch: f, storage, now: t0 + CHECK_EVERY + 1 });
  assert.equal(f.calls.length, 2);
});

test('a failed check keeps the last answer and waits a day', async () => {
  const t0 = 1_800_000_000_000;
  const storage = memStorage({ [CHECK_KEY]: { at: t0 - CHECK_EVERY - 5, version: '1.4.1', url: 'u', page: 'p' } });
  const f = fakeFetch(new TypeError('offline'));
  const r = await latestRelease({ fetch: f, storage, now: t0 });
  assert.equal(r.version, '1.4.1');
  assert.equal(storage.data[CHECK_KEY].at, t0);
  const rl = fakeFetch({ status: 403, body: { message: 'rate limit' } });
  assert.equal(await latestRelease({ fetch: rl, storage: memStorage(), now: t0 }), null);
});

test('pendingUpdate: newer than this copy and not dismissed', async () => {
  const now = 1_800_000_000_000;
  assert.equal((await pendingUpdate({ current: '1.4.0', fetch: fakeFetch({ body: RELEASE }), storage: memStorage(), now })).version, '1.4.1');
  assert.equal(await pendingUpdate({ current: '1.4.1', fetch: fakeFetch({ body: RELEASE }), storage: memStorage(), now }), null);
  assert.equal(await pendingUpdate({ current: '1.5.0', fetch: fakeFetch({ body: RELEASE }), storage: memStorage(), now }), null);
  assert.equal(await pendingUpdate({ current: '1.4.0', fetch: fakeFetch({ body: RELEASE }), storage: memStorage({ [DISMISS_KEY]: '1.4.1' }), now }), null);
  // Dismissing 1.4.1 doesn't hide 1.4.2.
  const newer = { ...RELEASE, tag_name: 'v1.4.2', assets: [] };
  assert.equal((await pendingUpdate({ current: '1.4.0', fetch: fakeFetch({ body: newer }), storage: memStorage({ [DISMISS_KEY]: '1.4.1' }), now })).version, '1.4.2');
  // No releases yet (404) or garbage: nothing.
  assert.equal(await pendingUpdate({ current: '1.4.0', fetch: fakeFetch({ status: 404, body: {} }), storage: memStorage(), now }), null);
  assert.equal(await pendingUpdate({ current: '1.4.0', fetch: fakeFetch({ body: null }), storage: memStorage(), now }), null);
});

test('a copy from a store never checks: the store updates it', async () => {
  assert.equal(updatesItself({ version: '1.8.0', update_url: 'https://clients2.google.com/service/update2/crx' }), true);
  assert.equal(updatesItself({ version: '1.8.0' }), false);
  assert.equal(updatesItself(undefined), false);
  const f = fakeFetch({ body: RELEASE });
  assert.equal(await pendingUpdate({ current: '', fetch: f, storage: memStorage() }), null);
  assert.equal(f.calls.length, 0);
});
