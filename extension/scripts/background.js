// ============================================================
//  WALLGARDEN: Background Router
// ============================================================
// Three jobs, in priority order:
//   1. POST every sync event straight to the Wallgarden sync API, so YouTube
//      activity is recorded even when the dashboard is CLOSED. This is the
//      durable path — the dashboard picks it up on its next pull.
//   2. Relay the event to any open dashboard tab, so an open dashboard updates
//      instantly instead of waiting for its next poll. (Cosmetic, best-effort.)
//   3. If the server is unreachable, queue the event and retry on a timer, so
//      nothing is lost when the NAS is down.
//
// Both 1 and 2 can run for the same event; that's safe because the server
// merge is per-video last-write-wins — applying the same decision twice is a
// no-op.
//
// End-to-end sync flow (extension <-> dashboard <-> server):
//
//   YouTube tab (content.js)
//     --chrome.runtime.sendMessage{type:'WALLGARDEN_SYNC', data:event}-->
//   background.js
//     |-- queuePendingEvent(event): localStorage-equivalent chrome.storage
//     |   key wg_pending_sync, so MV3 worker termination cannot lose it.
//     |-- postEventToServer(event): PUT {apiBase}/sync/global
//     |   { fields: buildSyncFields(event) } — durable for closed dashboards.
//     +-- relayToOpenTabs(event): sendMessage{type:'WG_EXT_SYNC', data:event}
//         to every dashboard tab, where wallgarden-bridge.js re-posts it as
//         window.postMessage -> app.js handleExtensionSyncEvent() (live UI).
//
// Reverse channel (dashboard state for the on-page Save picker/badges):
//
//   app.js broadcastAppState() -> window.postMessage{type:'WG_APP_STATE'}
//     -> wallgarden-bridge.js -> chrome.runtime.sendMessage{WG_APP_STATE}
//     -> background cache -> chrome.storage.local.wg_app_state -> content.js
//     appState (listener on chrome.storage.onChanged refreshes button badges).
//
// Server sync field shapes live in buildSyncFields(); the server merge is
// per-video timestamped (ratings r=5/-5/0 with t, queue p=1/0, watched t,
// avoided {t,reason}, blocked_channels keyed like app.js blockedChannelKey).
// The event action names are shared with app.js handleExtensionSyncEvent().

const WG_ALLOWED_HOSTS = new Set(["10.0.0.16", "localhost", "127.0.0.1"]);
const WG_ALLOWED_ORIGINS = new Set([
    "http://10.0.0.16:8007",
    "http://localhost:8007",
    "http://127.0.0.1:8007"
]);

const DEFAULT_API_BASE = "http://10.0.0.16:8007";

const PENDING_KEY = "wg_pending_sync";
const APP_STATE_KEY = "wg_app_state";
const API_BASE_KEY = "wg_api_base";
// one-value: allow — MV3 service worker and classic content script run in separate JS realms
const PROBED_LIKES_KEY = "wg_probed_likes";
const PROBED_LIKES_CAP = 2000;
const MAX_PENDING = 200;
const RETRY_ALARM = "wg-retry-pending";
const FETCH_TIMEOUT_MS = 8000;
const BATCH_SYNC_ACTIONS = new Set(["FYP_AVOID_BATCH", "LIKED_SYNC_BATCH"]);

function parseOrigin(url) {
    if (!url || typeof url !== "string") return "";
    try {
        return new URL(url).origin;
    } catch {
        return "";
    }
}

function parseSupportedApiOrigin(url) {
    if (!url || typeof url !== "string") return "";
    try {
        const parsed = new URL(url);
        return (parsed.protocol === "http:" && WG_ALLOWED_HOSTS.has(parsed.hostname)) ? parsed.origin : "";
    } catch {
        return "";
    }
}

async function getApiBase() {
    const stored = await chrome.storage.local.get([API_BASE_KEY]);
    return String(stored[API_BASE_KEY] || DEFAULT_API_BASE).replace(/\/+$/, "");
}

async function getAllowedOrigins() {
    const origins = new Set(WG_ALLOWED_ORIGINS);
    const apiOrigin = parseSupportedApiOrigin(await getApiBase());
    if (apiOrigin) origins.add(apiOrigin);
    return origins;
}

function isWallgardenTab(tab, allowedOrigins = WG_ALLOWED_ORIGINS) {
    const origin = parseOrigin(tab && tab.url);
    return !!(origin && allowedOrigins.has(origin));
}

function sanitizeAppState(raw) {
    const src = (raw && typeof raw === "object") ? raw : {};
    const playlists = Array.isArray(src.playlists)
        ? src.playlists
            .filter(pl => pl && typeof pl === "object")
            .map(pl => ({
                id: String(pl.id || ""),
                name: String(pl.name || ""),
                count: Math.max(0, Number(pl.count) || 0)
            }))
        : [];
    return {
        ...src,
        playlists,
        savedVideoIds: Array.isArray(src.savedVideoIds) ? src.savedVideoIds.map(String) : [],
        watchedIds: Array.isArray(src.watchedIds) ? src.watchedIds.map(String) : []
    };
}

/** Reflect the offline-queue depth on the toolbar icon so waiting saves are visible. */
async function updateBadge() {
    const stored = await chrome.storage.local.get([PENDING_KEY]);
    const count = (stored[PENDING_KEY] || []).length;
    chrome.action.setBadgeText({ text: count > 0 ? String(count) : "" });
    chrome.action.setBadgeBackgroundColor({ color: "#2e7d46" });
}

// Serialize read-modify-write cycles on wg_pending_sync. Two sync messages can
// arrive back-to-back; without this lock both read the same old list and the
// second write silently drops the first event.
let _pendingWriteChain = Promise.resolve();
let _probedLikesChain = Promise.resolve();

function withPendingLock(task) {
    const run = _pendingWriteChain.then(task, task);
    _pendingWriteChain = run.then(() => {}, () => {});
    return run;
}

function recordProbedLike(videoId) {
    const id = String(videoId || "").trim();
    if (!id) return Promise.resolve();
    const run = _probedLikesChain.then(async () => {
        const stored = await chrome.storage.local.get([PROBED_LIKES_KEY]);
        const list = Array.isArray(stored[PROBED_LIKES_KEY]) ? stored[PROBED_LIKES_KEY] : [];
        if (list.includes(id)) return;
        list.push(id);
        await chrome.storage.local.set({ [PROBED_LIKES_KEY]: list.slice(-PROBED_LIKES_CAP) });
    });
    _probedLikesChain = run.then(() => {}, () => {});
    return run;
}

/**
 * Park an event in storage BEFORE we try to send it.
 *
 * This is the durability guarantee. An MV3 service worker can be terminated at
 * any moment — including in the middle of our fetch — and if the event only
 * existed in memory it would vanish with no trace (the .catch() would never run
 * either). Storage survives worker death, so the retry alarm can always finish
 * the job. Superseding entries for the same video+action keeps the queue tight.
 */
function blockChannelKey(ev) {
    if (!ev) return "";
    if (ev.channelId) return String(ev.channelId).trim();
    if (ev.channelName) return String(ev.channelName).trim().toLowerCase();
    return "";
}

function isSamePendingEvent(existing, incoming) {
    if (!existing || !incoming || existing.action !== incoming.action) return false;
    if (BATCH_SYNC_ACTIONS.has(incoming.action) || BATCH_SYNC_ACTIONS.has(existing.action)) return false;
    if (incoming.action === "BLOCK_CHANNEL") {
        const k1 = blockChannelKey(existing);
        const k2 = blockChannelKey(incoming);
        return !!(k1 && k1 === k2);
    }
    return !!(
        existing.videoId &&
        existing.videoId === incoming.videoId &&
        (existing.playlistId || "") === (incoming.playlistId || "") &&
        (existing.playlistName || "") === (incoming.playlistName || "")
    );
}

async function queuePendingEvent(event) {
    return withPendingLock(async () => {
        const stored = await chrome.storage.local.get([PENDING_KEY]);
        const pending = (stored[PENDING_KEY] || []).filter(e => !isSamePendingEvent(e, event));
        pending.push(event);
        await chrome.storage.local.set({ [PENDING_KEY]: pending.slice(-MAX_PENDING) });
    });
}

/** Minimal video metadata so the dashboard can render a synced item it has never seen. */
function slimVideo(ev) {
    if (!ev || !ev.videoId) return undefined;
    const v = { id: ev.videoId, thumbnailUrl: `https://i.ytimg.com/vi/${ev.videoId}/hqdefault.jpg` };
    if (ev.title) v.title = ev.title;
    if (ev.channelName) v.channelName = ev.channelName;
    if (ev.channelId) v.channelId = ev.channelId;
    if (ev.duration) v.duration = ev.duration;
    if (ev.viewCount) v.viewCount = ev.viewCount;
    // Music classification inputs: the sync service decides "is this music?"
    // from these, so they must survive the trip to the server.
    v.isTopicChannel = !!ev.isTopicChannel;
    v.surface = ev.surface || 'watch';
    v.musicCredits = ev.musicCredits || null;
    v.src = ev.src || null;
    return v;
}

function buildFypAvoidFields(ev, t) {
    const avoided = {};
    (ev.items || []).forEach(item => {
        if (item && item.videoId) {
            avoided[item.videoId] = {
                t: item.t || t,
                channelName: item.channelName || "",
                title: item.title || "",
                reason: "fyp_unclicked"
            };
        }
    });
    return Object.keys(avoided).length ? { avoided } : null;
}

function buildLikedSyncFields(ev, t) {
    const ratings = {};
    for (const v of (ev.videos || [])) {
        if (v && v.id) {
            ratings[v.id] = { r: 5, t, v: slimVideo({ ...v, videoId: v.id }) };
        }
    }
    return Object.keys(ratings).length ? { ratings } : null;
}

function buildSaveSyncFields(ev, id, t, v) {
    if (!id) return null;
    if (ev.playlistId) {
        return {
            playlists: {
                [ev.playlistId]: {
                    name: ev.playlistName || "",
                    deleted: false,
                    t: 0,
                    videos: { [id]: { p: 1, t, v } }
                }
            }
        };
    }
    return { queue: { [id]: { p: 1, t, v } } };
}

function buildBlockChannelFields(ev, t) {
    const key = blockChannelKey(ev);
    if (!key) return null;
    return {
        blocked_channels: {
            [key]: {
                name: String(ev.channelName || ""),
                id: String(ev.channelId || ""),
                t,
                blocked: true
            }
        }
    };
}

/**
 * Translate a YouTube action into the server's timestamped sync shape.
 * Ratings: r = 5 like / -5 dislike / 0 cleared. Queue: p = 1 present / 0 removed.
 * Returns null for actions with no server-side field (e.g. SUBSCRIBE).
 */
function buildSyncFields(ev) {
    if (!ev) return null;
    const t = ev.syncedAt || Date.now();
    const v = slimVideo(ev);
    const id = ev.videoId;

    switch (ev.action) {
        case "LIKE":
            return id ? { ratings: { [id]: { r: 5, t, v } } } : null;
        case "DISLIKE":
            return id ? { ratings: { [id]: { r: -5, t, v } } } : null;
        case "NOT_INTERESTED":
            return id ? {
                ratings: { [id]: { r: -5, t, v } },
                avoided: { [id]: { t, channelName: ev.channelName || "", reason: "not_interested" } }
            } : null;
        case "FYP_AVOID_BATCH":
            return buildFypAvoidFields(ev, t);
        case "LIKED_SYNC_BATCH":
            return buildLikedSyncFields(ev, t);
        case "UNLIKE":
        case "UNDISLIKE":
            return id ? { ratings: { [id]: { r: 0, t, v } } } : null;
        case "WATCHED":
            return id ? { watched: { [id]: t } } : null;
        case "WATCHLIST_ADD":
        case "PLAYLIST_SAVE":
            return id ? { queue: { [id]: { p: 1, t, v } } } : null;
        case "WALLGARDEN_SAVE":
            return buildSaveSyncFields(ev, id, t, v);
        case "WATCHLIST_REMOVE":
            return id ? { queue: { [id]: { p: 0, t, v } } } : null;
        case "BLOCK_CHANNEL":
            return buildBlockChannelFields(ev, t);
        default:
            return null;
    }
}

/** Durable path: write the event to the sync API. Throws if it doesn't land. */
async function postEventToServer(ev) {
    const fields = buildSyncFields(ev);
    if (!fields) return; // nothing to persist for this action

    const base = await getApiBase();
    const fetchOpts = {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fields })
    };
    if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
        fetchOpts.signal = AbortSignal.timeout(FETCH_TIMEOUT_MS);
    }
    const syncResponse = await fetch(`${base}/sync/global`, fetchOpts);
    if (!syncResponse.ok) throw new Error(`sync API responded ${syncResponse.status}`);
    console.log(`[Background] ${ev.action} ${ev.videoId || (ev.items && ev.items.length) || ''} → synced to server`);
}

/** Best-effort: nudge any open dashboard tab so its UI updates immediately. */
async function relayToOpenTabs(event) {
    const allowedOrigins = await getAllowedOrigins();
    chrome.tabs.query({}, (tabs) => {
        (tabs || []).filter(tab => isWallgardenTab(tab, allowedOrigins)).forEach(tab => {
            chrome.tabs.sendMessage(tab.id, { type: "WG_EXT_SYNC", data: event })
                .catch(() => { /* tab open but bridge not active — server path still covers it */ });
        });
    });
}

let _flushPromise = null;
let _flushAgain = false;

function isNetworkOrAbortError(err) {
    if (!err) return false;
    return err.name === "AbortError" || err.name === "TimeoutError" || err instanceof TypeError;
}

async function runFlushLoop() {
    try {
        do {
            _flushAgain = false;
            const stored = await chrome.storage.local.get([PENDING_KEY]);
            const pending = stored[PENDING_KEY] || [];
            if (pending.length === 0) continue;

            const delivered = new Set();
            let failed = 0;
            for (const ev of pending) {
                try {
                    await postEventToServer(ev);
                    delivered.add(JSON.stringify(ev));
                } catch (e) {
                    failed++;
                    if (isNetworkOrAbortError(e)) break;
                }
            }

            // Re-read under the queue lock before writing: new events may have
            // been queued while the network calls were in flight. Drop only the
            // entries we actually delivered this pass.
            const remaining = await withPendingLock(async () => {
                const latest = (await chrome.storage.local.get([PENDING_KEY]))[PENDING_KEY] || [];
                const keep = latest.filter(ev => !delivered.has(JSON.stringify(ev)));
                await chrome.storage.local.set({ [PENDING_KEY]: keep });
                return keep;
            });
            updateBadge();
            const synced = delivered.size;
            if (synced > 0) {
                console.log(`[Background] Synced ${synced} event(s) to server`);
            }
            if (failed > 0) {
                console.warn(`[Background] ${remaining.length} event(s) still queued — will retry`);
                break;  // server is down; wait for the alarm rather than spinning
            }
            // If a concurrent queue write left fresh events behind, drain them.
            if (remaining.length > 0) _flushAgain = true;
        } while (_flushAgain);
    } finally {
        _flushPromise = null;
    }
}

/** Send everything queued, dropping each event only once the server has it. */
function flushPendingToServer() {
    // Only one pass at a time (so two passes can't double-send), but callers
    // arriving mid-pass await the active promise (including any follow-up pass)
    // so MV3 service-worker message channels stay alive until delivery settles.
    if (_flushPromise) {
        _flushAgain = true;
        return _flushPromise;
    }
    _flushPromise = runFlushLoop();
    return _flushPromise;
}

/**
 * Durable handling of one YouTube action: write it down first, then try to
 * deliver. Never do the network call alone — see queuePendingEvent().
 */
async function handleSyncEvent(event) {
    await queuePendingEvent(event);
    await flushPendingToServer();
}

async function ensureRetryAlarm() {
    if (!chrome.alarms) return;
    if (typeof chrome.alarms.get === "function") {
        const existing = await new Promise((resolve) => {
            try {
                let settled = false;
                const done = (val) => { if (!settled) { settled = true; resolve(val); } };
                const maybePromise = chrome.alarms.get(RETRY_ALARM, done);
                if (maybePromise && typeof maybePromise.then === "function") {
                    maybePromise.then(done, () => done(null));
                }
            } catch {
                resolve(null);
            }
        });
        if (existing) return;
    }
    chrome.alarms.create(RETRY_ALARM, { periodInMinutes: 1 });
}

// Retry queued events periodically (a service worker can be suspended, so this
// must be an alarm rather than setInterval) and whenever the worker wakes.
ensureRetryAlarm();
chrome.alarms.onAlarm.addListener((alarm) => {
    if (alarm.name === RETRY_ALARM) flushPendingToServer();
});
// Flush on every worker wake-up as well as browser start / extension reload, so
// a queued like isn't sitting around waiting for the next alarm tick.
chrome.runtime.onStartup.addListener(() => { ensureRetryAlarm(); flushPendingToServer(); });
chrome.runtime.onInstalled.addListener(() => { ensureRetryAlarm(); flushPendingToServer(); });
updateBadge();
flushPendingToServer();

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (!message || typeof message !== 'object') return;
    if (message.type === 'WALLGARDEN_SYNC') {
        const event = { ...message.data, syncedAt: Date.now() };
        console.log("[Background] Sync event:", event);

        // Cosmetic: instant update for an already-open dashboard.
        relayToOpenTabs(event);

        // Durable: persist + send. `return true` below is load-bearing — it keeps
        // the message channel (and therefore this service worker) alive until the
        // POST settles.
        handleSyncEvent(event)
            .catch(e => console.error("[Background] sync failed:", e))
            .finally(() => sendResponse({ success: true }));
        return true;
    } else if (message.type === 'WALLGARDEN_APP_READY') {
        // The dashboard now pulls state from the server itself, so there is
        // normally nothing to hand over. Await the active flush so the service
        // worker stays alive until queued events finish delivering.
        flushPendingToServer()
            .catch(e => console.error("[Background] app-ready flush failed:", e))
            .finally(() => sendResponse({ pending: [] }));
        return true;
    } else if (message.type === 'WG_APP_STATE') {
        // Reverse channel: accept dashboard state only from trusted Wallgarden
        // origins and await persistence before acknowledging.
        (async () => {
            const allowedOrigins = await getAllowedOrigins();
            if (!isWallgardenTab(sender && sender.tab, allowedOrigins)) {
                sendResponse({ success: false, error: 'untrusted_origin' });
                return;
            }
            await chrome.storage.local.set({ [APP_STATE_KEY]: sanitizeAppState(message.data) });
            sendResponse({ success: true });
        })().catch(e => {
            console.error("[Background] WG_APP_STATE failed:", e);
            sendResponse({ success: false });
        });
        return true;
    } else if (message.type === 'WG_MARK_PROBED_LIKE') {
        recordProbedLike(message.videoId)
            .then(() => sendResponse({ success: true }))
            .catch(e => {
                console.error("[Background] WG_MARK_PROBED_LIKE failed:", e);
                sendResponse({ success: false });
            });
        return true;
    }
});
