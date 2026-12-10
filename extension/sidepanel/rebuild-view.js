// Rebuild cards in place (docs/PLAN-1.4-easier.md, item 1). Makes the set's cards again from its
// saved transcript with today's prompts and settings, shows old and new side by side, and changes
// nothing until "Keep new". The set keeps its id, key and transcript; new cards that cover the
// same idea as an old one take its id, and so its study progress (lib/rebuild.js).
import { h, icon, toast, errorText, trapTab } from './ui.js';
import { generateCards } from '../lib/generate.js';
import { getSet, putSet } from '../lib/db.js';
import { carryOver, rebuiltSet, cantRebuild } from '../lib/rebuild.js';
import { stripHtml, fmtTime } from '../lib/util.js';
import { shownName } from '../lib/deck-name.js';

const plural = (n, w) => `${n.toLocaleString()} ${w}${n === 1 ? '' : 's'}`;
const pos = (c) => c?.t ?? c?.page ?? 1e9;

export async function openRebuild(app, setId) {
  const set = await getSet(setId);
  const why = cantRebuild(set);
  if (why) { toast(why, { kind: 'error', timeout: 9000 }); return; }
  if (app.gen || app.rebuilding) { toast('Cards are still being made. Wait for them to finish, then rebuild.', { kind: 'error' }); return; }

  const ctrl = new AbortController();
  app.rebuilding = { setId, abort: ctrl };
  const title = shownName(set);
  const opener = document.activeElement;
  const titleId = 'rb-title';

  const body = h('div', { class: 'rb-body' });
  const foot = h('div', { class: 'rb-foot' });
  const root = h('div', { class: 'rebuild', role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': titleId },
    h('div', { class: 'rb-head' },
      h('div', { class: 'rb-titles' }, h('h2', { id: titleId }, 'Rebuild cards'), h('span', { class: 'small muted rb-deck', title }, title)),
      h('button', { class: 'icon-btn', 'aria-label': 'Close', title: 'Close', onclick: () => close() }, icon('x', 18))),
    body, foot);
  const key = (e) => {
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); } else if (e.key === 'Tab') trapTab(e, root);
  };
  document.addEventListener('keydown', key, true);
  document.body.append(root);

  function close() {
    ctrl.abort();
    if (app.rebuilding?.abort === ctrl) app.rebuilding = null;
    document.removeEventListener('keydown', key, true);
    root.remove();
    if (opener?.isConnected) opener.focus?.();
  }

  // ---- making the new cards
  const bar = h('div', { style: { width: '0%' } });
  const status = h('p', { class: 'small muted', 'aria-live': 'polite' }, 'Starting…');
  body.replaceChildren(h('div', { class: 'stack' },
    h('p', {}, `Making new cards from the saved ${set.source?.kind === 'pdf' ? 'document' : 'transcript'} with your current settings. The deck stays as it is until you choose Keep new.`),
    h('div', { class: 'progress', role: 'progressbar', 'aria-label': 'Progress' }, bar),
    status));
  foot.replaceChildren(h('button', { class: 'btn', onclick: () => close() }, 'Cancel'));
  foot.querySelector('button').focus();

  let fresh;
  try {
    fresh = await generateCards({
      segs: set.transcript.segs,
      meta: { title, channel: set.source?.channel, kind: set.source?.kind },
      settings: app.settings,
      range: { from: null, to: null },
      existing: [],
      figures: set.figures || [],
      signal: ctrl.signal,
      onProgress: (p) => {
        bar.style.width = Math.round(100 * (p.done || 0) / Math.max(1, p.total || 1)) + '%';
        status.textContent = `${plural(p.cards || 0, 'card')} so far`;
      },
      onStatus: (s) => { status.textContent = s; },
    });
  } catch (e) {
    if (e.name === 'AbortError' || ctrl.signal.aborted) return;
    if (app.rebuilding?.abort === ctrl) app.rebuilding = null;
    body.replaceChildren(h('p', {}, 'The new cards could not be made. The deck has not changed.'), h('p', { class: 'small muted' }, errorText(e)));
    foot.replaceChildren(h('button', { class: 'btn primary', onclick: () => close() }, 'Close'));
    foot.querySelector('button').focus();
    return;
  }
  if (ctrl.signal.aborted) return;
  if (app.rebuilding?.abort === ctrl) app.rebuilding = null;

  if (!fresh.length) {
    body.replaceChildren(h('p', {}, 'No cards came back, so the deck has not changed.'));
    foot.replaceChildren(h('button', { class: 'btn primary', onclick: () => close() }, 'Close'));
    foot.querySelector('button').focus();
    return;
  }

  // ---- old and new side by side
  const result = carryOver(set.cards || [], fresh);
  const rows = [
    ...result.carried.map((x) => ({ old: x.old, card: x.card, at: pos(x.card) })),
    ...result.added.map((c) => ({ old: null, card: c, at: pos(c) })),
    ...result.dropped.map((o) => ({ old: o, card: null, at: pos(o) })),
  ].sort((a, b) => a.at - b.at);
  const oldN = (set.cards || []).length, newN = result.cards.length, kept = result.carried.length;
  body.replaceChildren(
    h('p', { class: 'rb-summary' },
      h('span', {}, `${plural(oldN, 'old card')} → `), h('b', {}, plural(newN, 'new card')),
      h('span', { class: 'muted' }, kept ? ` · ${kept.toLocaleString()} keep their study progress` : ' · none match an old card, so study progress starts over')),
    result.cards.length && fresh.errors?.length ? h('p', { class: 'small muted' }, `${plural(fresh.errors.length, 'section')} failed and has no new cards: ${fresh.errors[0]}`) : null,
    h('div', { class: 'rb-cols', role: 'presentation' }, h('span', {}, 'Old'), h('span', {}, 'New')),
    h('div', { class: 'rb-list' }, rows.map((r) => h('div', { class: 'rb-row' + (r.old && r.card ? ' kept' : '') },
      cell(r.old, 'Removed'), cell(r.card, 'Not in the new cards', r.old && r.card)))));

  const keep = h('button', { class: 'btn primary', onclick: () => keepNew() }, 'Keep new');
  foot.replaceChildren(h('button', { class: 'btn', onclick: () => close() }, 'Cancel'), keep);
  keep.focus();

  async function keepNew() {
    keep.disabled = true;
    try {
      const current = (await getSet(setId)) || set; // the deck may have been edited meanwhile
      const before = { ...current };
      const next = rebuiltSet(current, result.cards);
      await putSet(next);
      if (app.set?.id === setId) app.set = { ...next };
      close();
      app.render();
      toast(`Rebuilt with ${plural(newN, 'card')}${kept ? `; ${kept.toLocaleString()} kept their progress` : ''}.`, {
        kind: 'ok', timeout: 8000,
        action: { label: 'Undo', run: async () => {
          await putSet(before);
          if (app.set?.id === setId) app.set = { ...before };
          app.render();
        } },
      });
    } catch (e) {
      keep.disabled = false;
      toast(errorText(e), { kind: 'error' });
    }
  }
}

function cell(c, empty, carried = false) {
  if (!c) return h('div', { class: 'rb-cell empty' }, empty);
  const where = c.t != null ? fmtTime(c.t) : c.page != null ? `p. ${c.page}` : '';
  return h('div', { class: 'rb-cell' },
    h('span', { class: 'rb-front' }, stripHtml(c.front || '').replace(/\{\{c\d+::(.*?)(::.*?)?\}\}/g, '[$1]')),
    c.back ? h('span', { class: 'rb-back' }, stripHtml(c.back)) : null,
    where || carried ? h('span', { class: 'rb-meta' }, where, carried ? h('span', { class: 'rb-kept', title: 'Takes over this card\'s study progress' }, icon('check', 11), 'progress kept') : null) : null);
}
