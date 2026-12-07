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

async function setPending(obj) {
  await chrome.storage.session.set({ pending: { ...obj, at: Date.now() } });
}

chrome.contextMenus?.onClicked.addListener((info, tab) => {
  // Open first (needs the click's user gesture), then hand the request over.
  const opening = chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => {});
  if (info.menuItemId === 'cd-selection') {
    setPending({ type: 'selection', text: info.selectionText || '', url: tab?.url, title: tab?.title, tabId: tab?.id });
  } else {
    setPending({ type: 'video', tabId: tab?.id });
  }
  return opening;
});

chrome.commands?.onCommand.addListener((command, tab) => {
  if (command === 'cards-from-last-minute') {
    chrome.sidePanel.open({ windowId: tab.windowId }).catch(() => {});
    setPending({ type: 'last-minute', tabId: tab?.id });
  }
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

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.target === 'offscreen' || msg?.target === 'panel') return false;
  (async () => {
    switch (msg?.type) {
      case 'open-panel': {
        const ok = await openPanel(sender.tab?.id, sender.tab?.windowId);
        if (msg.pending) await setPending({ ...msg.pending, tabId: sender.tab?.id });
        return { ok };
      }
      case 'ensure-offscreen':
        await ensureOffscreen();
        return { ok: true };
      case 'close-offscreen':
        try { await chrome.offscreen.closeDocument(); } catch { /* none open */ }
        return { ok: true };
      case 'tab-stream-id': {
        const id = await chrome.tabCapture.getMediaStreamId({ targetTabId: msg.tabId });
        return { id };
      }
      case 'capture-visible': {
        const dataUrl = await chrome.tabs.captureVisibleTab(msg.windowId, { format: 'jpeg', quality: 85 });
        return { dataUrl };
      }
      case 'badge': {
        await chrome.action.setBadgeBackgroundColor({ color: '#0a84ff' });
        await chrome.action.setBadgeText({ text: msg.text || '', tabId: msg.tabId });
        return { ok: true };
      }
      default:
        return { error: 'unknown' };
    }
  })().then(sendResponse, (e) => sendResponse({ error: e?.message || String(e) }));
  return true;
});
