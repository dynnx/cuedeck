// Tiny DOM helpers and line icons for the study page (kept here so the page doesn't depend on
// the side panel's modules).

/** h('div', { class: 'x', onclick, html }, ...children) */
export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v === undefined || v === null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'html') el.innerHTML = v;
    else if (k === 'style' && typeof v === 'object') { for (const [sk, sv] of Object.entries(v)) { if (sk.startsWith('--')) el.style.setProperty(sk, String(sv)); else el.style[sk] = sv; } }
    else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (v === true) el.setAttribute(k, '');
    else el.setAttribute(k, String(v));
  }
  for (const c of children.flat(Infinity)) {
    if (c === null || c === undefined || c === false) continue;
    el.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return el;
}

const PATHS = {
  back: '<path d="M10 3.5 5.5 8 10 12.5"/>',
  chevron: '<path d="M6 3.5 10.5 8 6 12.5"/>',
  gear: '<path d="M2 4.5h7.5M13 4.5h1M2 8h1.5M7 8h7M2 11.5h4.5M10 11.5h4"/><circle cx="11.25" cy="4.5" r="1.6"/><circle cx="5.25" cy="8" r="1.6"/><circle cx="8.25" cy="11.5" r="1.6"/>',
  undo: '<path d="M5.5 3.5 2.5 6.5l3 3"/><path d="M2.8 6.5h6.7a3.5 3.5 0 0 1 0 7H7"/>',
  external: '<path d="M6 3.5h6.5V10"/><path d="M12.3 3.7 4 12"/>',
  search: '<circle cx="7" cy="7" r="4.3"/><path d="m10.2 10.2 3.3 3.3"/>',
  x: '<path d="m4 4 8 8M12 4l-8 8"/>',
  trash: '<path d="M2.5 4.5h11M6.5 4.5V3a.5.5 0 0 1 .5-.5h2a.5.5 0 0 1 .5.5v1.5"/><path d="M3.8 4.5l.7 8.6a1 1 0 0 0 1 .9h5a1 1 0 0 0 1-.9l.7-8.6M6.7 7v4.5M9.3 7v4.5"/>',
  check: '<path d="m3.5 8.5 3 3 6-7"/>',
  sun: '<circle cx="8" cy="8" r="2.8"/><path d="M8 1.5v1.3M8 13.2v1.3M14.5 8h-1.3M2.8 8H1.5M12.6 3.4l-.9.9M4.3 11.7l-.9.9M12.6 12.6l-.9-.9M4.3 4.3l-.9-.9"/>',
  moon: '<path d="M13 9.6A5.5 5.5 0 0 1 6.4 3a5.5 5.5 0 1 0 6.6 6.6z"/>',
  play: '<path d="M5 3.3v9.4L12.5 8z" fill="currentColor" stroke="none"/>',
  pencil: '<path d="M10.8 2.7a1.5 1.5 0 0 1 2.1 0l.4.4a1.5 1.5 0 0 1 0 2.1L6 12.5l-3 .8.8-3z"/><path d="m9.6 3.9 2.5 2.5"/>',
  keys: '<rect x="1.5" y="4" width="13" height="8.5" rx="1.5"/><path d="M4 7h.01M6.5 7h.01M9 7h.01M11.5 7h.01M5 10h6"/>',
  cards: '<rect x="2" y="4.5" width="10" height="8" rx="1.5"/><path d="M4.5 2.5h8a1.5 1.5 0 0 1 1.5 1.5v6"/>',
  learn: '<circle cx="8" cy="8" r="5.8"/><circle cx="8" cy="8" r="3"/><circle cx="8" cy="8" r=".6" fill="currentColor"/>',
  test: '<rect x="3" y="2" width="10" height="12" rx="1.5"/><path d="M5.5 5.5h5M5.5 8h5M5.5 10.5h3"/>',
  match: '<rect x="1.8" y="2.5" width="5.2" height="4.5" rx="1"/><rect x="9" y="9" width="5.2" height="4.5" rx="1"/><path d="M7 4.75h2.2a1.5 1.5 0 0 1 1.5 1.5V9M9 11.25H6.8a1.5 1.5 0 0 1-1.5-1.5V7"/>',
  calendar: '<rect x="2" y="3" width="12" height="11" rx="1.5"/><path d="M2 6.5h12M5.5 1.8v2.4M10.5 1.8v2.4"/>',
  bolt: '<path d="M9 1.8 3.5 9h4l-1 5.2L12.5 7h-4z"/>',
  star: '<path d="m8 2 1.8 3.9 4.2.5-3.1 2.9.8 4.2L8 11.4l-3.7 2.1.8-4.2L2 6.4l4.2-.5z"/>',
  starOn: '<path d="m8 2 1.8 3.9 4.2.5-3.1 2.9.8 4.2L8 11.4l-3.7 2.1.8-4.2L2 6.4l4.2-.5z" fill="currentColor"/>',
  speaker: '<path d="M2.5 6.2h2.3L8 3.5v9L4.8 9.8H2.5z"/><path d="M10.5 5.8a3 3 0 0 1 0 4.4M12.3 4.2a5.3 5.3 0 0 1 0 7.6"/>',
  shuffle: '<path d="M2 4.5h2.5c2.5 0 4.5 7 7 7H14M2 11.5h2.5c1 0 1.8-1 2.6-2.3M9 6.8c.8-1.3 1.6-2.3 2.6-2.3H14"/><path d="m12.3 2.8 1.7 1.7-1.7 1.7M12.3 9.8l1.7 1.7-1.7 1.7"/>',
  sort: '<path d="M3 4h10M3 8h7M3 12h4"/>',
  trophy: '<path d="M5 2.5h6v3.5a3 3 0 0 1-6 0z"/><path d="M5 3.5H3a2 2 0 0 0 2 2.8M11 3.5h2a2 2 0 0 1-2 2.8M8 9v2.5M5.5 13.5h5M6.5 11.5h3v2h-3z"/>',
  bulb: '<path d="M6 12.5h4M6.6 14.5h2.8"/><path d="M8 1.8a4.2 4.2 0 0 0-2.4 7.6c.5.4.8.9.8 1.5v.4h3.2v-.4c0-.6.3-1.1.8-1.5A4.2 4.2 0 0 0 8 1.8z"/>',
};

export function icon(name, size = 16) {
  const span = document.createElement('span');
  span.className = 'ic';
  span.setAttribute('aria-hidden', 'true');
  span.innerHTML = `<svg width="${size}" height="${size}" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${PATHS[name] || ''}</svg>`;
  return span;
}

export const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
