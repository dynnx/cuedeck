// Service worker: opens the side panel, context menus, keyboard commands, and the offscreen
// document used for speech-to-text on videos without captions.

// Ollama rejects requests that carry a browser-extension Origin unless the user sets
// OLLAMA_ORIGINS. Strip the Origin header, but only on requests this extension makes
// to the local Ollama port (web pages keep being blocked by Ollama as before).
async function installLocalAiRule() {
  try {
    await chrome.declarativeNetRequest.updateDynamicRules({
      removeRuleIds: [1],
      addRules: [{
        id: 1,
        priority: 1,
        action: { type: 'modifyHeaders', requestHeaders: [{ header: 'origin', operation: 'remove' }] },
        condition: { regexFilter: '^https?://(localhost|127\\.0\\.0\\.1):11434/', initiatorDomains: [chrome.runtime.id], resourceTypes: ['xmlhttprequest', 'other'] },
      }],
    });
  } catch (e) {
    console.warn('local AI rule not installed', e);
  }
}

// API keys, the GitHub token and the library's settings live in chrome.storage.local. Content
// scripts run inside web pages and never need it, so only the extension's own pages may read it.
// (Each start of the worker; Safari and older Chrome may not have it.)
try { chrome.storage.local.setAccessLevel?.({ accessLevel: 'TRUSTED_CONTEXTS' })?.catch?.(() => {}); } catch { /* not supported */ }

chrome.runtime.onInstalled.addListener(async () => {
  await chrome.sidePanel?.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
  await installLocalAiRule();
  // Safari (iPhone/iPad) has no side panel, context menus or keyboard commands: the popup is the panel.
  chrome.contextMenus?.removeAll(() => {
    chrome.contextMenus.create({ id: 'cd-selection', title: 'Make flashcards from selection', contexts: ['selection'] });
    chrome.contextMenus.create({ id: 'cd-video', title: 'Make flashcards from this video', contexts: ['video', 'page', 'link'] });
  });
});

chrome.runtime.onStartup?.addListener(() => {
  chrome.sidePanel?.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
});

async function openPanel(tabId, windowId) {
  try {
    if (!chrome.sidePanel) return false;
    await chrome.sidePanel.open(tabId != null ? { tabId } : { windowId });
    return true;
  } catch (e) {
    // Without a user gesture Chrome refuses; the YouTube button falls back to a hint.
    try { await chrome.sidePanel.open({ windowId }); return true; } catch { return false; }
  }
}

// The request is stored before the panel is asked to open, in the same turn: sidePanel.open needs
// the click's user gesture (no await before it), and a panel that opens now finds the request
// already there when it starts (an open panel hears it through storage.onChanged).
function setPending(obj) {
  return chrome.storage.session.set({ pending: { ...obj, at: Date.now() } }).catch(() => {});
}

chrome.contextMenus?.onClicked.addListener((info, tab) => {
  if (tab?.windowId == null) return;
  const saving = info.menuItemId === 'cd-selection'
    ? setPending({ type: 'selection', text: info.selectionText || '', url: tab.url, title: tab.title, tabId: tab.id })
    : setPending({ type: 'video', tabId: tab.id });
  const opening = chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => {});
  return Promise.all([saving, opening]);
});

chrome.commands?.onCommand.addListener((command, tab) => {
  if (command !== 'cards-from-last-minute' || tab?.windowId == null) return;
  const saving = setPending({ type: 'last-minute', tabId: tab.id });
  const opening = chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => {});
  return Promise.all([saving, opening]);
});

// ---- offscreen document (speech-to-text) ----
let creating = null;
async function ensureOffscreen() {
  const url = chrome.runtime.getURL('offscreen/offscreen.html');
  const existing = await chrome.runtime.getContexts?.({ contextTypes: ['OFFSCREEN_DOCUMENT'], documentUrls: [url] });
  if (existing?.length) return;
  if (!creating) {
    creating = chrome.offscreen.createDocument({
      url: 'offscreen/offscreen.html',
      reasons: ['USER_MEDIA', 'AUDIO_PLAYBACK'],
      justification: 'Transcribe the audio of a video that has no captions so flashcards can be made from it.',
    }).finally(() => { creating = null; });
  }
  await creating;
}

const handlers = {
  // The one message a content script sends (the YouTube button). It opens the panel and nothing
  // else: no request is stored for the panel to act on.
  'open-panel': async (msg, sender) => {
    const ok = await openPanel(sender.tab?.id, sender.tab?.windowId); // called before any await: keeps the click's gesture
    return { ok };
  },
  'ensure-offscreen': async () => {
    await ensureOffscreen();
    return { ok: true };
  },
  'close-offscreen': async () => {
    try { await chrome.offscreen.closeDocument(); } catch { /* none open */ }
    return { ok: true };
  },
  'tab-stream-id': async (msg) => ({ id: await chrome.tabCapture.getMediaStreamId({ targetTabId: msg.tabId }) }),
  'capture-visible': async (msg) => ({ dataUrl: await chrome.tabs.captureVisibleTab(msg.windowId, { format: 'jpeg', quality: 85 }) }),
  'badge': async (msg) => {
    await chrome.action.setBadgeBackgroundColor({ color: '#0a84ff' });
    await chrome.action.setBadgeText({ text: msg.text || '', tabId: msg.tabId });
    return { ok: true };
  },
};

// Messages a content script may send. Content scripts run inside web pages (a page that takes
// over its renderer can send anything they can), so they get no screenshots, tab audio or badge.
const FROM_PAGES = new Set(['open-panel']);

/** True for messages from this extension's own pages (side panel, options, offscreen, study). */
function fromExtensionPage(sender) {
  return !!sender && sender.id === chrome.runtime.id && !sender.tab && typeof sender.url === 'string' && sender.url.startsWith(chrome.runtime.getURL(''));
}

// Messages for the offscreen document or the panel, and types this worker doesn't know, are left
// to their own listeners (returning false), so the worker never answers for them.
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.target || !Object.hasOwn(handlers, msg?.type)) return false;
  if (sender?.id !== chrome.runtime.id) return false;
  if (!FROM_PAGES.has(msg.type) && !fromExtensionPage(sender)) {
    sendResponse({ error: 'Not allowed from a web page.' });
    return false;
  }
  handlers[msg.type](msg, sender).then(sendResponse, (e) => sendResponse({ error: e?.message || String(e) }));
  return true;
});
