// Sign in to GitHub with a code (OAuth device flow), so sync needs no hand-made token.
//
//   1. POST https://github.com/login/device/code with client_id and scope=gist → a user code
//      ("WDJB-MJHT"), a device code and a polling interval.
//   2. The person opens https://github.com/login/device, types the code and approves.
//   3. Meanwhile we poll https://github.com/login/oauth/access_token with the device code until it
//      returns an access token, or says the code expired or was denied.
//
// Both endpoints answer JSON when sent `Accept: application/json`. They don't send CORS headers;
// extension pages reach them through the manifest's host permissions. No client secret is used.
// The fetch, sleep and clock are injectable for tests (tests/github-auth.test.js).

export const DEVICE_CODE_URL = 'https://github.com/login/device/code';
export const ACCESS_TOKEN_URL = 'https://github.com/login/oauth/access_token';
export const VERIFY_URL = 'https://github.com/login/device';
export const GRANT_TYPE = 'urn:ietf:params:oauth:grant-type:device_code';
export const SCOPE = 'gist';

export class AuthError extends Error {
  /** code: 'expired' | 'denied' | 'cancelled' | 'config' | 'network' | 'github' */
  constructor(message, code = 'github') {
    super(message);
    this.name = 'AuthError';
    this.code = code;
  }
}

const defaultFetch = (u, o) => fetch(u, o);
const defaultSleep = (ms, signal) => new Promise((resolve, reject) => {
  if (signal?.aborted) { reject(new AuthError('Sign-in cancelled.', 'cancelled')); return; }
  const t = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
  const onAbort = () => { clearTimeout(t); reject(new AuthError('Sign-in cancelled.', 'cancelled')); };
  signal?.addEventListener('abort', onAbort, { once: true });
});

async function post(fetchFn, url, params, signal) {
  let res;
  try {
    res = await fetchFn(url, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(params).toString(),
      signal,
    });
  } catch (e) {
    if (signal?.aborted || e?.name === 'AbortError') throw new AuthError('Sign-in cancelled.', 'cancelled');
    throw new AuthError('Could not reach github.com. Check your connection and try again.', 'network');
  }
  let body = null;
  try { body = await res.json(); } catch { /* not JSON */ }
  if (!res.ok && !body?.error) throw Object.assign(new AuthError(`GitHub answered ${res.status}. Try again in a minute.`, 'github'), { status: res.status });
  return body || {};
}

/**
 * Step 1. Returns { deviceCode, userCode, verificationUri, interval (seconds), expiresIn (seconds) }.
 */
export async function requestDeviceCode({ clientId, scope = SCOPE, fetch: fetchFn = defaultFetch, signal } = {}) {
  if (!clientId) throw new AuthError('Sign-in with GitHub is not set up in this copy of CueDeck. Paste a token instead.', 'config');
  const b = await post(fetchFn, DEVICE_CODE_URL, { client_id: clientId, scope }, signal);
  if (b.error) {
    if (b.error === 'device_flow_disabled') throw new AuthError('Device sign-in is turned off for this GitHub app. Paste a token instead.', 'config');
    if (b.error === 'unauthorized_client' || b.error === 'incorrect_client_credentials') throw new AuthError('GitHub doesn\'t know this app\'s client id. Paste a token instead.', 'config');
    throw new AuthError(b.error_description || b.error, 'github');
  }
  if (!b.device_code || !b.user_code) throw new AuthError('GitHub sent an unexpected answer. Try again.', 'github');
  return {
    deviceCode: b.device_code,
    userCode: b.user_code,
    verificationUri: b.verification_uri || VERIFY_URL,
    interval: Math.max(1, +b.interval || 5),
    expiresIn: Math.max(1, +b.expires_in || 900),
  };
}

/**
 * Step 3. Polls until GitHub returns a token, and resolves with it (a string).
 *   authorization_pending  keep polling at the same interval
 *   slow_down              GitHub wants a longer interval: use the one it sends, or add 5 s
 *   expired_token          AuthError code 'expired'
 *   access_denied          AuthError code 'denied'
 * A network error or a 5xx answer keeps polling, 5 s slower each time.
 * Stops with code 'expired' once expiresIn has passed, and with 'cancelled' when signal aborts.
 */
export async function pollForToken({
  clientId, deviceCode, interval = 5, expiresIn = 900,
  fetch: fetchFn = defaultFetch, sleep = defaultSleep, now = () => Date.now(), signal, onPoll,
} = {}) {
  let wait = Math.max(1, interval) * 1000;
  const deadline = now() + expiresIn * 1000;
  for (;;) {
    await sleep(wait, signal);
    if (signal?.aborted) throw new AuthError('Sign-in cancelled.', 'cancelled');
    if (now() > deadline) throw new AuthError('The code expired. Start again for a new one.', 'expired');
    onPoll?.();
    let b;
    try {
      b = await post(fetchFn, ACCESS_TOKEN_URL, { client_id: clientId, device_code: deviceCode, grant_type: GRANT_TYPE }, signal);
    } catch (e) {
      // The person may be approving on their phone while the laptop's Wi-Fi drops, or GitHub
      // hiccups: keep polling (5 s slower each time) until the code expires.
      if (e.code === 'network' || (e.code === 'github' && e.status >= 500)) { wait += 5000; continue; }
      throw e;
    }
    if (b.access_token) return b.access_token;
    switch (b.error) {
      case 'authorization_pending': break;
      case 'slow_down': wait = (+b.interval > 0 ? +b.interval * 1000 : wait + 5000); break;
      case 'expired_token': throw new AuthError('The code expired. Start again for a new one.', 'expired');
      case 'access_denied': throw new AuthError('Sign-in was cancelled on GitHub.', 'denied');
      case 'incorrect_device_code': throw new AuthError('GitHub didn\'t accept the code. Start again.', 'expired');
      case 'device_flow_disabled':
      case 'unsupported_grant_type':
      case 'incorrect_client_credentials':
        throw new AuthError(b.error_description || 'Device sign-in is not available for this app. Paste a token instead.', 'config');
      default: throw new AuthError(b.error_description || b.error || 'GitHub sent an unexpected answer. Try again.', 'github');
    }
  }
}

/**
 * The whole flow. onCode({ userCode, verificationUri, expiresIn }) is called once the code is
 * known, so the UI can show it and open the page. Resolves with the access token.
 */
export async function signInWithCode({ clientId, onCode, fetch: fetchFn = defaultFetch, sleep, now, signal, onPoll } = {}) {
  const dc = await requestDeviceCode({ clientId, fetch: fetchFn, signal });
  onCode?.({ userCode: dc.userCode, verificationUri: dc.verificationUri, expiresIn: dc.expiresIn });
  return pollForToken({ clientId, deviceCode: dc.deviceCode, interval: dc.interval, expiresIn: dc.expiresIn, fetch: fetchFn, sleep, now, signal, onPoll });
}
