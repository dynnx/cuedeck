// "CueDeck 1.4.1 is out": the extension is loaded unpacked, so it never updates itself. Once a day
// it asks GitHub for the latest release; when that is newer than this copy, the side panel shows
// one quiet line with the download and how to swap the folder.
//
// updateNotice(app) is synchronous (app.js mounts its result at the top of the panel): it answers
// from the last check kept in chrome.storage.local, and when a check made now finds a new version,
// it calls app.render() once so the line appears. Any error means no line.
//
// It builds its few elements itself rather than importing ui.js, so the version logic can be
// unit-tested in Node (tests/update-notice.test.js).

export const RELEASES_URL = 'https://api.github.com/repos/dynnx/cuedeck/releases/latest';
export const RELEASES_PAGE = 'https://github.com/dynnx/cuedeck/releases/latest';
export const CHECK_KEY = 'updateCheck'; // { at, version, url, page }
export const DISMISS_KEY = 'updateDismissed'; // the version whose line was closed
export const CHECK_EVERY = 24 * 3600 * 1000;

/** "v1.4.1" → [1, 4, 1] with a pre-release tag; null when it isn't a version. */
export function parseVersion(tag) {
  const m = String(tag || '').trim().replace(/^v/i, '').match(/^(\d+)(?:\.(\d+))?(?:\.(\d+))?(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?(?:\+.*)?$/);
  if (!m) return null;
  return { parts: [m[1], m[2], m[3], m[4]].map((x) => +(x || 0)), pre: m[5] || '' };
}

/** Semver order: 1 when a > b, -1 when a < b, 0 when equal or either isn't a version. */
export function compareVersions(a, b) {
  const x = parseVersion(a), y = parseVersion(b);
  if (!x || !y) return 0;
  for (let i = 0; i < 4; i++) if (x.parts[i] !== y.parts[i]) return x.parts[i] > y.parts[i] ? 1 : -1;
  if (x.pre === y.pre) return 0;
  if (!x.pre) return 1; // 1.4.0 > 1.4.0-beta
  if (!y.pre) return -1;
  // Dot-separated parts, numbers as numbers (beta.10 > beta.2) and before words; more parts win a tie.
  const p = x.pre.split('.'), q = y.pre.split('.');
  for (let i = 0; i < Math.max(p.length, q.length); i++) {
    if (p[i] === undefined) return -1;
    if (q[i] === undefined) return 1;
    if (p[i] === q[i]) continue;
    const np = /^\d+$/.test(p[i]), nq = /^\d+$/.test(q[i]);
    if (np && nq) return +p[i] > +q[i] ? 1 : -1;
    if (np !== nq) return np ? -1 : 1;
    return p[i] > q[i] ? 1 : -1;
  }
  return 0;
}

/** The release's zip (from the release Action) or, without one, its page. */
export function releaseInfo(json) {
  if (!json || json.draft || json.prerelease) return null;
  const version = String(json.tag_name || '').replace(/^v/i, '');
  if (!parseVersion(version)) return null;
  const zip = (json.assets || []).find((a) => /\.zip$/i.test(a?.name || '') && /cuedeck/i.test(a.name)) || (json.assets || []).find((a) => /\.zip$/i.test(a?.name || ''));
  return { version, url: zip?.browser_download_url || json.html_url || RELEASES_PAGE, page: json.html_url || RELEASES_PAGE };
}

const local = () => globalThis.chrome?.storage?.local || null;

/**
 * The last check, refreshed when it's older than a day. Resolves with { version, url, page } of the
 * latest release (or null when unknown). Deps are injectable for tests.
 */
export async function latestRelease({ fetch: fetchFn = (u, o) => fetch(u, o), storage = local(), now = Date.now(), every = CHECK_EVERY } = {}) {
  if (!storage) return null;
  const cached = (await storage.get(CHECK_KEY))[CHECK_KEY] || null;
  if (cached && now - (cached.at || 0) < every && now >= (cached.at || 0)) return cached.version ? cached : null;
  let info = null;
  try {
    const res = await fetchFn(RELEASES_URL, { headers: { Accept: 'application/vnd.github+json' }, cache: 'no-store' });
    if (res.ok) info = releaseInfo(await res.json());
    else if (res.status !== 404) throw new Error(String(res.status));
  } catch {
    // Offline or rate-limited: keep what we knew, try again tomorrow.
    await storage.set({ [CHECK_KEY]: { ...(cached || {}), at: now } });
    return cached?.version ? cached : null;
  }
  const next = { at: now, ...(info || {}) };
  await storage.set({ [CHECK_KEY]: next });
  return info ? next : null;
}

/** The newer release to tell about, or null: newer than `current` and not dismissed. */
export async function pendingUpdate({ current, ...deps } = {}) {
  const storage = deps.storage === undefined ? local() : deps.storage;
  if (!storage || !current) return null;
  const rel = await latestRelease({ ...deps, storage });
  if (!rel || compareVersions(rel.version, current) <= 0) return null;
  const dismissed = (await storage.get(DISMISS_KEY))[DISMISS_KEY];
  if (dismissed && compareVersions(dismissed, rel.version) >= 0) return null;
  return rel;
}

// ---------------------------------------------------------------- the line

let known; // undefined: not checked yet in this panel; null: nothing to show; else the release
let checking = null;

/** A copy from the Chrome Web Store (or Edge's) carries update_url and updates itself. */
export const updatesItself = (manifest) => !!manifest?.update_url;

function currentVersion() {
  try {
    const m = globalThis.chrome?.runtime?.getManifest?.();
    return updatesItself(m) ? '' : m?.version || ''; // '' = nothing to check
  } catch { return ''; }
}

function check(app) {
  checking ||= pendingUpdate({ current: currentVersion() })
    .catch(() => null)
    .then((rel) => {
      const was = known;
      known = rel || null;
      if (known && !was) app?.render?.();
    });
  return checking;
}

function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : String(v));
  }
  for (const c of children.flat()) if (c != null && c !== false) el.append(c);
  return el;
}

// The panel's x icon (ui.js ICONS.x), drawn the same way.
function closeIcon(size = 14) {
  const span = h('span', { class: 'icon', 'aria-hidden': 'true' });
  span.innerHTML = `<svg width="${size}" height="${size}" viewBox="0 0 24 24"><path d="M6.5 6.5l11 11M17.5 6.5l-11 11" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  return span;
}

function openUrl(url) {
  if (globalThis.chrome?.tabs?.create) chrome.tabs.create({ url });
  else window.open(url, '_blank', 'noopener');
}

/** The update line, or null when this copy is current (or the check hasn't found anything yet). */
export function updateNotice(app) {
  try {
    if (known === undefined) { check(app); return null; }
    if (!known) return null;
    const rel = known;
    const el = h('div', { class: 'update-notice', role: 'status' });
    const steps = h('details', { class: 'un-how' },
      h('summary', {}, 'How to update'),
      h('ol', {},
        h('li', {}, 'Download the zip and unzip it.'),
        h('li', {}, 'Replace the CueDeck extension folder with the unzipped one (same place, same name).'),
        h('li', {}, 'Open ', h('code', {}, 'chrome://extensions'), ' and press Reload on CueDeck. Your cards and settings stay.')));
    el.append(
      h('div', { class: 'un-line' },
        h('span', { class: 'un-text' }, `CueDeck ${rel.version} is out`, h('span', { class: 'un-sep', 'aria-hidden': 'true' }, ' · '),
          h('a', { href: rel.url, target: '_blank', rel: 'noopener', onclick: (e) => { e.preventDefault(); openUrl(rel.url); } }, 'Download')),
        h('button', { class: 'icon-btn un-close', type: 'button', title: 'Hide until the next version', 'aria-label': `Hide the CueDeck ${rel.version} notice`, onclick: () => {
          known = null;
          el.remove();
          local()?.set({ [DISMISS_KEY]: rel.version }).catch(() => {});
        } }, closeIcon(14))),
      steps);
    return el;
  } catch {
    return null;
  }
}

/** For tests: forget this panel's state. */
export function _reset() { known = undefined; checking = null; }
