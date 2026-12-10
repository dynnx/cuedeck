// Tiny DOM helpers + icons for the side panel. No framework.

// Views pass `cond ? node : null` everywhere; make the native append family skip
// null/false instead of inserting the text "null".
for (const name of ['append', 'prepend', 'replaceChildren']) {
  const orig = Element.prototype[name];
  Element.prototype[name] = function (...nodes) { return orig.apply(this, nodes.filter((n) => n != null && n !== false)); };
}

export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'style' && typeof v === 'object') Object.assign(el.style, v);
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2).toLowerCase(), v);
    else if (k === 'html') el.innerHTML = v;
    else if (k in el && typeof v !== 'string') el[k] = v;
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, v);
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (const c of children.flat(Infinity)) {
    if (c == null || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
}

export function icon(name, size = 16) {
  const span = document.createElement('span');
  span.className = 'icon';
  span.innerHTML = `<svg viewBox="0 0 24 24" width="${size}" height="${size}" aria-hidden="true">${ICONS[name] || ''}</svg>`;
  return span;
}

const S = 'fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"';
export const ICONS = {
  cards: `<rect x="4" y="7" width="13" height="11" rx="2.2" ${S}/><path d="M8 4.5h9.5A2.5 2.5 0 0 1 20 7v8" ${S}/>`,
  create: `<path d="M12 5v14M5 12h14" ${S}/>`,
  library: `<path d="M5 4h4v16H5zM10 4h4v16h-4zM15.5 4.5l3.8 1 -3.9 14.6 -3.8-1" ${S}/>`,
  settings: `<circle cx="12" cy="12" r="3" ${S}/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" ${S}/>`,
  play: `<path d="M8 5.5v13l10.5-6.5z" ${S}/>`,
  clock: `<circle cx="12" cy="12" r="8.5" ${S}/><path d="M12 7.5V12l3 2" ${S}/>`,
  trash: `<path d="M4.5 7h15M10 11v6M14 11v6M6 7l1 12.5a1.5 1.5 0 0 0 1.5 1.5h7a1.5 1.5 0 0 0 1.5-1.5L18 7M9 7V4.5h6V7" ${S}/>`,
  more: `<circle cx="5.5" cy="12" r="1.4" fill="currentColor"/><circle cx="12" cy="12" r="1.4" fill="currentColor"/><circle cx="18.5" cy="12" r="1.4" fill="currentColor"/>`,
  image: `<rect x="3.5" y="5" width="17" height="14" rx="2" ${S}/><circle cx="9" cy="10" r="1.6" ${S}/><path d="M20.5 16l-5-5-8 8" ${S}/>`,
  mic: `<rect x="9" y="3.5" width="6" height="11" rx="3" ${S}/><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v2.5" ${S}/>`,
  refresh: `<path d="M20 11a8 8 0 0 0-14.6-4.5M4 4.5v4h4M4 13a8 8 0 0 0 14.6 4.5M20 19.5v-4h-4" ${S}/>`,
  download: `<path d="M12 4v11M7 10.5l5 5 5-5M5 19.5h14" ${S}/>`,
  send: `<path d="M5 12h12M12 6l6 6-6 6" ${S}/>`,
  check: `<path d="M5 12.5l4.5 4.5L19 7.5" ${S}/>`,
  x: `<path d="M6.5 6.5l11 11M17.5 6.5l-11 11" ${S}/>`,
  search: `<circle cx="11" cy="11" r="6.5" ${S}/><path d="M16 16l4 4" ${S}/>`,
  chevron: `<path d="M9 6l6 6-6 6" ${S}/>`,
  down: `<path d="M6 9l6 6 6-6" ${S}/>`,
  stop: `<rect x="7" y="7" width="10" height="10" rx="1.5" ${S}/>`,
  text: `<path d="M5 6.5h14M5 11h14M5 15.5h9" ${S}/>`,
  copy: `<rect x="8.5" y="8.5" width="11" height="11" rx="2" ${S}/><path d="M15.5 8.5V6a1.5 1.5 0 0 0-1.5-1.5H6A1.5 1.5 0 0 0 4.5 6v8A1.5 1.5 0 0 0 6 15.5h2.5" ${S}/>`,
  eye: `<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" ${S}/><circle cx="12" cy="12" r="2.8" ${S}/>`,
  live: `<circle cx="12" cy="12" r="3" fill="currentColor"/><path d="M7.5 7.5a6.4 6.4 0 0 0 0 9M16.5 7.5a6.4 6.4 0 0 1 0 9" ${S}/>`,
  upload: `<path d="M12 20V9M7 13.5l5-5 5 5M5 4.5h14" ${S}/>`,
  edit: `<path d="M4.5 19.5l1-4L16 5a2.1 2.1 0 0 1 3 3L8.5 18.5z" ${S}/>`,
  info: `<circle cx="12" cy="12" r="8.5" ${S}/><path d="M12 11v5.5M12 7.6v.4" ${S}/>`,
  chart: `<path d="M4.5 19.5h15M7.5 16v-4.5M12 16V7.5M16.5 16v-6.5" ${S}/>`,
  external: `<path d="M14 4.5h5.5V10M19.5 4.5 11 13M18 14v4.5a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 4 18.5v-11A1.5 1.5 0 0 1 5.5 6H10" ${S}/>`,
};

// ---- keyboard shortcuts ----
// As Chrome reports them ("⌥⇧F" on a Mac, "Alt+Shift+F" elsewhere) → <kbd>s.
export const isMac = /Mac/i.test(navigator.userAgentData?.platform || navigator.platform || '');
export function keys(shortcut) {
  if (!shortcut) return h('span', { class: 'unset' }, 'Not set');
  const parts = shortcut.includes('+') ? shortcut.split('+') : /^[⌘⌥⇧⌃]/.test(shortcut) ? [...shortcut] : [shortcut];
  return h('span', { class: 'keys-inline' }, parts.map((p) => h('kbd', {}, p)));
}
// Default bindings from manifest.json, shown until chrome.commands answers.
export const DEFAULT_SHORTCUTS = {
  _execute_action: isMac ? '⌥⇧F' : 'Alt+Shift+F',
  'cards-from-last-minute': isMac ? '⌥⇧K' : 'Alt+Shift+K',
};
/** A placeholder for a command's shortcut; fillShortcuts(root) swaps in the user's real binding. */
export function commandKeys(name) {
  return h('span', { 'data-cmd': name }, keys(DEFAULT_SHORTCUTS[name]));
}
export function fillShortcuts(root) {
  const get = globalThis.chrome?.commands?.getAll ? chrome.commands.getAll() : Promise.resolve([]);
  return Promise.resolve(get).then((list) => (list || []).forEach((c) => root.querySelectorAll(`[data-cmd="${c.name}"]`).forEach((el) => el.replaceChildren(keys(c.shortcut))))).catch(() => {});
}

// ---- toasts ----
let toastHost;
export function toast(message, { kind = 'info', action, timeout = 4000 } = {}) {
  toastHost ||= document.body.appendChild(h('div', { class: 'toasts', role: 'status', 'aria-live': 'polite' }));
  const el = h('div', { class: `toast ${kind}` + (action && String(message).length > 70 ? ' long' : '') }, h('span', {}, message));
  if (action) el.append(h('button', { class: 'link', onclick: () => { action.run(); el.remove(); } }, action.label));
  toastHost.append(el);
  setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 250); }, timeout);
}

export function errorText(e) {
  if (!e) return 'Something went wrong.';
  return e.hint ? `${e.message} ${e.hint}` : e.message || String(e);
}

// ---- popover menu ----
export function menu(anchor, items) {
  closeMenus();
  const m = h('div', { class: 'menu', role: 'menu' },
    items.filter(Boolean).map((it) => it === '-' ? h('div', { class: 'menu-sep' }) :
      h('button', { class: 'menu-item' + (it.danger ? ' danger' : ''), role: 'menuitem', disabled: it.disabled, onclick: () => { closeMenus({ refocus: true }); it.run(); } },
        it.icon ? icon(it.icon) : null, h('span', {}, it.label), it.hint ? h('span', { class: 'menu-hint' }, it.hint) : null)));
  document.body.append(m);
  const r = anchor.getBoundingClientRect();
  const mw = m.offsetWidth, mh = m.offsetHeight;
  let left = Math.min(window.innerWidth - mw - 8, Math.max(8, r.right - mw));
  let top = r.bottom + 4;
  if (top + mh > window.innerHeight - 8) top = Math.max(8, r.top - mh - 4);
  m.style.left = left + 'px';
  m.style.top = top + 'px';
  setTimeout(() => document.addEventListener('pointerdown', outside, { capture: true }), 0);
  function outside(e) {
    if (!m.contains(e.target)) closeMenus();
  }
  m._cleanup = () => document.removeEventListener('pointerdown', outside, { capture: true });
  m._anchor = anchor;
  // Arrow keys, Home and End move between items, as in a native menu. Tab closes it.
  m.addEventListener('keydown', (e) => {
    const items = [...m.querySelectorAll('.menu-item:not(:disabled)')];
    const i = items.indexOf(document.activeElement);
    let j = null;
    if (e.key === 'ArrowDown') j = (i + 1) % items.length;
    else if (e.key === 'ArrowUp') j = (i - 1 + items.length) % items.length;
    else if (e.key === 'Home') j = 0;
    else if (e.key === 'End') j = items.length - 1;
    else if (e.key === 'Tab') { e.preventDefault(); closeMenus({ refocus: true }); return; }
    if (j == null || !items.length) return;
    e.preventDefault();
    items[j].focus();
  });
  m.querySelector('.menu-item:not(:disabled)')?.focus();
  return m;
}

export function closeMenus({ refocus = false } = {}) {
  document.querySelectorAll('.menu').forEach((m) => {
    m._cleanup?.();
    m.remove();
    if (refocus && m._anchor?.isConnected) m._anchor.focus();
  });
}
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && document.querySelector('.menu')) { e.stopPropagation(); closeMenus({ refocus: true }); }
}, true);

// ---- segmented control ----
export function segmented(options, value, onChange, { small = false, label } = {}) {
  const wrap = h('div', { class: 'seg' + (small ? ' small' : ''), role: 'radiogroup', 'aria-label': label });
  for (const [val, text] of options) {
    const b = h('button', {
      class: 'seg-btn' + (val === value ? ' on' : ''), role: 'radio', 'aria-checked': String(val === value), type: 'button',
      onclick: () => {
        wrap.querySelectorAll('.seg-btn').forEach((x) => { x.classList.remove('on'); x.setAttribute('aria-checked', 'false'); });
        b.classList.add('on');
        b.setAttribute('aria-checked', 'true');
        onChange(val);
      },
    }, text);
    wrap.append(b);
  }
  return wrap;
}

export function select(options, value, onChange, props = {}) {
  const s = h('select', { ...props, onchange: (e) => onChange(e.target.value) },
    options.map(([v, t]) => h('option', { value: v, selected: v === value }, t)));
  return s;
}

export function field(label, control, help) {
  return h('label', { class: 'field' }, h('span', { class: 'field-label' }, label), control, help ? h('span', { class: 'field-help' }, help) : null);
}

export function toggle(checked, onChange, label) {
  const input = h('input', { type: 'checkbox', checked, onchange: (e) => onChange(e.target.checked) });
  return h('label', { class: 'check' }, input, h('span', {}, label));
}

export function debounce(fn, ms) {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}

// iPhone and iPad (Safari): files go through the share sheet ("Open in AnkiMobile", "Save to
// Files"). The share sheet needs a fresh tap, so when the file took a while to build, a toast
// offers the tap.
const touchOnly = typeof matchMedia === 'function' && matchMedia('(hover: none) and (pointer: coarse)').matches;
async function shareFile(name, blob) {
  const file = new File([blob], name, { type: blob.type || 'application/octet-stream' });
  if (!navigator.canShare?.({ files: [file] })) return false;
  try { await navigator.share({ files: [file] }); return true; } catch (e) {
    if (e?.name === 'AbortError') return true; // the user closed the sheet
    toast(`${name} is ready.`, { kind: 'ok', timeout: 15000, action: { label: 'Share', run: () => navigator.share({ files: [file] }).catch(() => {}) } });
    return true;
  }
}

export function download(name, data, type) {
  const blob = data instanceof Blob ? data : new Blob([data], { type });
  if (touchOnly && navigator.canShare) { shareFile(name, blob).then((ok) => { if (!ok) saveLink(name, blob); }); return; }
  saveLink(name, blob);
}

function saveLink(name, blob) {
  const url = URL.createObjectURL(blob);
  const a = h('a', { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 20000);
}

export function confirmDialog(message, { ok = 'OK', danger = false } = {}) {
  return new Promise((resolve) => {
    const back = document.activeElement;
    const key = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(false); }
      else if (e.key === 'Tab') trapTab(e, d);
    };
    const close = (v) => {
      document.removeEventListener('keydown', key, true);
      d.remove();
      if (back?.isConnected) back.focus?.();
      resolve(v);
    };
    document.addEventListener('keydown', key, true);
    const d = h('div', { class: 'modal-backdrop', onclick: (e) => { if (e.target === d) close(false); } },
      h('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-label': message },
        h('p', {}, message),
        h('div', { class: 'row end' },
          h('button', { class: 'btn', onclick: () => close(false) }, 'Cancel'),
          h('button', { class: 'btn ' + (danger ? 'danger' : 'primary'), onclick: () => close(true) }, ok))));
    document.body.append(d);
    d.querySelector('.primary, .danger')?.focus();
  });
}

let promptN = 0;
/**
 * Ask for one line of text, as confirmDialog asks a question. Resolves with the text (Enter or
 * `ok`) or null (Esc, Cancel). `label` names the field; each `help` line is read with it.
 */
export function promptDialog(title, { value = '', label = 'Name', placeholder = '', help = [], ok = 'Save', maxLength } = {}) {
  return new Promise((resolve) => {
    const back = document.activeElement;
    const id = 'prompt-' + ++promptN;
    const key = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(null); }
      else if (e.key === 'Tab') trapTab(e, d);
    };
    const close = (v) => {
      document.removeEventListener('keydown', key, true);
      d.remove();
      if (back?.isConnected) back.focus?.();
      resolve(v);
    };
    const lines = help.filter(Boolean);
    const input = h('input', {
      type: 'text', id: id + '-in', value, placeholder, maxlength: maxLength, spellcheck: 'false', autocomplete: 'off',
      'aria-describedby': lines.length ? lines.map((_, i) => `${id}-h${i}`).join(' ') : null,
      onkeydown: (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); close(input.value); } },
    });
    document.addEventListener('keydown', key, true);
    const d = h('div', { class: 'modal-backdrop', onclick: (e) => { if (e.target === d) close(null); } },
      h('div', { class: 'modal', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': id + '-t' },
        h('h2', { id: id + '-t' }, title),
        h('div', { class: 'field' },
          h('label', { class: 'field-label', for: id + '-in' }, label), input,
          lines.map((t, i) => h('span', { class: 'field-help', id: `${id}-h${i}` }, t))),
        h('div', { class: 'row end' },
          h('button', { class: 'btn', onclick: () => close(null) }, 'Cancel'),
          h('button', { class: 'btn primary', onclick: () => close(input.value) }, ok))));
    document.body.append(d);
    input.focus();
    input.select();
  });
}

/** Keep Tab inside a dialog. */
export function trapTab(e, root) {
  const f = [...root.querySelectorAll('button:not(:disabled), [href], input:not(:disabled), select, textarea, [tabindex]:not([tabindex="-1"])')].filter((x) => x.offsetParent !== null);
  if (!f.length) return;
  const first = f[0], last = f[f.length - 1];
  if (e.shiftKey && (document.activeElement === first || !root.contains(document.activeElement))) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && (document.activeElement === last || !root.contains(document.activeElement))) { e.preventDefault(); first.focus(); }
}
