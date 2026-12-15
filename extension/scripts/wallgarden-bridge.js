// ============================================================
//  WALLGARDEN: Bridge Script (Extension <-> App page context)
// ============================================================
// Content scripts do not share window.message with the page. This script is
// injected on dashboard origins (see manifest.json) and bridges both ways:
//   background WG_EXT_SYNC  -> window.postMessage{WG_EXT_SYNC} -> app.js
//                              handleExtensionSyncEvent()
//   app.js broadcastAppState -> window.postMessage{WG_APP_STATE} -> background
//                              WG_APP_STATE -> chrome.storage.local.wg_app_state
//
// On load it also sends WALLGARDEN_APP_READY so the background worker flushes
// any events queued while the dashboard was closed to the sync server. The
// dashboard pulls synced state from the server itself; the background normally
// responds with an empty pending list, and any legacy pending entries are still
// forwarded to the page.

function isExtensionContextAlive() {
    return typeof chrome !== 'undefined' &&
        !!(chrome.runtime && chrome.runtime.id) &&
        typeof chrome.runtime.sendMessage === 'function';
}

/** Send a message to the background worker, ignoring context-invalidated races. */
function sendToBackground(message, onResponse) {
    if (!isExtensionContextAlive()) return;
    try {
        chrome.runtime.sendMessage(message, (response) => {
            if (chrome.runtime.lastError) return; // worker asleep or context invalidated
            if (onResponse) onResponse(response);
        });
    } catch (e) {
        // Context invalidated mid-call after an extension reload.
    }
}

function postSyncToPage(eventData) {
    window.postMessage({ type: 'WG_EXT_SYNC', data: eventData }, "*");
}

// Listen directly to incoming messages from background service worker.
chrome.runtime.onMessage.addListener((message) => {
    if (message && message.type === 'WG_EXT_SYNC') {
        console.log("[Wallgarden Bridge] Forwarding sync event to page:", message.data);
        postSyncToPage(message.data);
    }
});

// Reverse channel: the dashboard page broadcasts its state (playlists, saved
// video IDs) via window.postMessage. Relay it up to the background worker so it
// can be cached for the YouTube content script.
window.addEventListener('message', (event) => {
    if (event.source !== window || !event.data || event.data.type !== 'WG_APP_STATE') return;
    sendToBackground({ type: 'WG_APP_STATE', data: event.data.data });
});

// On app load, wake the background worker so queued sync events flush to the
// server (the dashboard pulls server state itself). Forward any legacy pending
// response entries. Wait past window load so the app's message listener exists.
function replayPendingSyncEvents() {
    sendToBackground({ type: 'WALLGARDEN_APP_READY' }, (resp) => {
        const pending = (resp && resp.pending) || [];
        if (pending.length === 0) return;
        console.log(`[Wallgarden Bridge] Replaying ${pending.length} queued sync events`);
        pending.forEach(postSyncToPage);
    });
}

if (document.readyState === 'complete') {
    setTimeout(replayPendingSyncEvents, 1500);
} else {
    window.addEventListener('load', () => setTimeout(replayPendingSyncEvents, 1500));
}
