// Side panel Settings tab: a compact view of the settings page. The AI and Anki sections are the
// same builders the settings page uses (settings/sections.js); everything else links to the page.
import { h, icon, toast } from './ui.js';
import { aiSection, ankiSection, syncSection, themeRow, openSettingsPage } from '../settings/sections.js';
import { DEFAULTS, mergeSettings } from '../lib/settings.js';

let watching = false;

export function renderSettings(app) {
  watchStorage(app);
  const ctx = {
    get settings() { return app.settings; },
    save: (mutate, { rerender = false } = {}) => app.updateSettings(mutate, { rerender }),
    rerender: () => app.render(),
    compact: true,
    toast: (msg, opts) => toast(msg, opts),
  };
  const link = (route, title, sub) => h('button', { class: 'linkrow', type: 'button', onclick: () => openSettingsPage(route) },
    h('span', { class: 'lr-text' }, h('span', {}, title), h('span', { class: 'lr-sub' }, sub)), icon('external', 15));

  return h('div', { class: 'cds compact' },
    h('section', { class: 'card' }, h('div', { class: 'row' },
      h('div', { class: 'grow' }, h('b', {}, 'Settings'), h('div', { class: 'small muted' }, 'Everything else is on the settings page.')),
      h('button', { class: 'btn', type: 'button', onclick: () => openSettingsPage() }, 'All settings'))),
    ...aiSection(ctx),
    ...ankiSection(ctx),
    ...syncSection(ctx),
    h('section', { class: 'card form' },
      h('div', { class: 'links' },
        link('design', 'Card design', 'Colours, hint button, typing box, video clip'),
        link('cards', 'Card defaults', 'Mode, card type, how many, language'),
        link('stt', 'Videos without captions', 'Transcribe in the browser or with an API'),
        link('library', 'Library & backup', 'Save or restore everything, clear the library')),
      h('div', { class: 'sep' }),
      themeRow(ctx)));
}

// Keep the panel in step with the settings page: when another page saves settings, adopt them.
// The panel's own saves arrive here too; they're identical, so nothing happens.
function watchStorage(app) {
  if (watching) return;
  watching = true;
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes.settings) return;
    const next = mergeSettings(DEFAULTS, changes.settings.newValue || {});
    if (JSON.stringify(next) === JSON.stringify(app.settings)) return;
    app.settings = next;
    document.documentElement.dataset.theme = next.ui.theme;
    if (app.view === 'settings') app.render();
  });
}
