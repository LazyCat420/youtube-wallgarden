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

const WG_ALLOWED_HOSTS = new Set(['10.0.0.16', 'localhost', '127.0.0.1']);
const WG_ALLOWED_ORIGINS = new Set([
    'http://10.0.0.16:8007',
    'http://localhost:8007',
    'http://127.0.0.1:8007'
]);
// one-value: allow — MV3 classic content script cannot import from background.js
const API_BASE_KEY = 'wg_api_base';

function parseSupportedApiOrigin(url) {
    if (!url || typeof url !== 'string') return '';
    try {
        const parsed = new URL(url);
        return (parsed.protocol === 'http:' && WG_ALLOWED_HOSTS.has(parsed.hostname)) ? parsed.origin : '';
    } catch {
        return '';
    }
}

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
    window.postMessage({ type: 'WG_EXT_SYNC', data: eventData }, window.location.origin);
}

function resolveBridgeAllowed(callback) {
    const currentOrigin = (window.location && window.location.origin) || '';
    if (!currentOrigin || currentOrigin === 'null') {
        callback(false);
        return;
    }
    if (WG_ALLOWED_ORIGINS.has(currentOrigin)) {
        callback(true);
        return;
    }
    if (typeof chrome !== 'undefined' && chrome.storage && chrome.storage.local && typeof chrome.storage.local.get === 'function') {
        try {
            chrome.storage.local.get([API_BASE_KEY], (stored) => {
                if (chrome.runtime && chrome.runtime.lastError) {
                    callback(false);
                    return;
                }
                const apiOrigin = parseSupportedApiOrigin(stored && stored[API_BASE_KEY]);
                callback(!!(apiOrigin && apiOrigin === currentOrigin));
            });
            return;
        } catch {
            // Fall through to false when storage is unavailable.
        }
    }
    callback(false);
}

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

function initWallgardenBridge() {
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
        if (event.source !== window || event.origin !== window.location.origin) return;
        if (!event.data || event.data.type !== 'WG_APP_STATE') return;
        sendToBackground({ type: 'WG_APP_STATE', data: event.data.data });
    });

    if (document.readyState === 'complete') {
        setTimeout(replayPendingSyncEvents, 1500);
    } else {
        window.addEventListener('load', () => setTimeout(replayPendingSyncEvents, 1500));
    }
}

resolveBridgeAllowed((allowed) => {
    if (allowed) initWallgardenBridge();
});
