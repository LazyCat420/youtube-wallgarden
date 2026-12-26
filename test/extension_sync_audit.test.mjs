// Regression tests for extension sync, security, DOM observers, and lifecycle fixes.
import fs from "node:fs";
import vm from "node:vm";
import assert from "node:assert";

const bgSrc = fs.readFileSync(new URL("../extension/scripts/background.js", import.meta.url), "utf8");
const bridgeSrc = fs.readFileSync(new URL("../extension/scripts/wallgarden-bridge.js", import.meta.url), "utf8");
const contentSrc = fs.readFileSync(new URL("../extension/scripts/content.js", import.meta.url), "utf8");
const popupSrc = fs.readFileSync(new URL("../extension/popup/popup.js", import.meta.url), "utf8");

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function makeFakeEl(tagName = "div", props = {}) {
  const listeners = new Map(), children = [], attrs = new Map(Object.entries(props.attrs || {}));
  let innerHtmlWrites = 0, _innerHTML = "";
  const classes = new Set(props.classes || []);
  const el = {
    tagName: tagName.toUpperCase(), nodeType: 1,
    isConnected: props.isConnected !== undefined ? props.isConnected : true,
    dataset: { ...(props.dataset || {}) }, style: { ...(props.style || {}) },
    children, parentElement: props.parentElement || null,
    textContent: props.textContent || "", title: props.title || "", className: "",
    classList: {
      add: (...cs) => cs.forEach(c => classes.add(c)),
      remove: (...cs) => cs.forEach(c => classes.delete(c)),
      toggle: (c, f) => (f === undefined ? (classes.has(c) ? classes.delete(c) : classes.add(c)) : (f ? classes.add(c) : classes.delete(c))),
      contains: (c) => classes.has(c)
    },
    get innerHTML() { return _innerHTML; }, set innerHTML(v) { innerHtmlWrites++; _innerHTML = v; },
    get _innerHtmlWrites() { return innerHtmlWrites; },
    setAttribute(k, v) { attrs.set(k, String(v)); },
    getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
    hasAttribute(k) { return attrs.has(k); },
    appendChild(child) { child.parentElement = el; children.push(child); return child; },
    append(...nodes) { nodes.forEach(n => el.appendChild(n)); },
    prepend(child) { child.parentElement = el; children.unshift(child); },
    insertBefore(child, ref) { child.parentElement = el; const i = children.indexOf(ref); i >= 0 ? children.splice(i, 0, child) : children.push(child); return child; },
    remove() { el.isConnected = false; },
    getBoundingClientRect: () => ({ bottom: 100, right: 400 }),
    addEventListener(type, fn, opts) { const cap = typeof opts === "boolean" ? opts : !!(opts && opts.capture); if (!listeners.has(type)) listeners.set(type, []); listeners.get(type).push({ fn, capture: cap }); },
    removeEventListener(type, fn) { if (listeners.has(type)) listeners.set(type, listeners.get(type).filter(l => l.fn !== fn)); },
    getListeners: (type) => listeners.get(type) || [],
    emit(type, event = {}) { for (const entry of Array.from(listeners.get(type) || [])) entry.fn(event); },
    matches: props.matches || (() => false), closest: props.closest || (() => null),
    querySelector: props.querySelector || (() => null), querySelectorAll: props.querySelectorAll || (() => [])
  };
  if ("offsetParent" in props) el.offsetParent = props.offsetParent;
  return el;
}

function bootBackground({ fetchImpl, initialStore = {}, existingAlarm = null, tabs = [] } = {}) {
  const store = clone(initialStore) || {}, alarmCreates = [], relayed = [];
  let onMessageListener = null;
  const ctx = {
    console: { log() {}, warn() {}, error() {} },
    setTimeout, clearTimeout, setInterval, clearInterval,
    Promise, JSON, Set, Map, Object, Array, Date, URL, TypeError, Error, Number, String,
    AbortSignal: { timeout: (ms) => ({ aborted: false, timeoutMs: ms }) },
    fetch: fetchImpl || (async () => { throw new Error("offline"); }),
    chrome: {
      storage: { local: {
        get: async (keys) => { const list = keys == null ? Object.keys(store) : (Array.isArray(keys) ? keys : [keys]); const out = {}; for (const k of list) if (k in store) out[k] = clone(store[k]); return out; },
        set: async (obj) => { for (const [k, v] of Object.entries(obj)) store[k] = clone(v); }
      } },
      action: { setBadgeText() {}, setBadgeBackgroundColor() {} },
      alarms: {
        get: (name, cb) => { if (cb) cb(existingAlarm && existingAlarm.name === name ? existingAlarm : null); },
        create: (name, info) => alarmCreates.push({ name, info }),
        onAlarm: { addListener() {} }
      },
      runtime: { onStartup: { addListener() {} }, onInstalled: { addListener() {} }, onMessage: { addListener: (fn) => { onMessageListener = fn; } } },
      tabs: { query: (_q, cb) => cb && cb(tabs), sendMessage: async (tabId, msg) => { relayed.push({ tabId, msg }); } }
    }
  };
  ctx.globalThis = ctx; vm.createContext(ctx); vm.runInContext(bgSrc, ctx);
  return { get: (name) => vm.runInContext(name, ctx), store, alarmCreates, relayed, onMessage: () => onMessageListener };
}

function bootBridge({ origin, stored = {} }) {
  const posted = [], bgMessages = [], winListeners = new Map();
  let runtimeOnMessage = null;
  const ctx = {
    console: { log() {}, warn() {}, error() {} }, URL, Set, Object, Array, String,
    setTimeout: (fn) => { fn(); return 0; }, document: { readyState: "complete" },
    window: {
      location: { origin }, postMessage: (msg, targetOrigin) => posted.push({ msg, targetOrigin }),
      addEventListener: (type, fn) => { if (!winListeners.has(type)) winListeners.set(type, []); winListeners.get(type).push(fn); }
    },
    chrome: {
      storage: { local: { get: (_keys, cb) => cb && cb(clone(stored)) } },
      runtime: { id: "test-ext-id", lastError: null, sendMessage: (msg, cb) => { bgMessages.push(msg); if (cb) cb({ pending: [] }); }, onMessage: { addListener: (fn) => { runtimeOnMessage = fn; } } }
    }
  };
  ctx.globalThis = ctx; vm.createContext(ctx); vm.runInContext(bridgeSrc, ctx);
  return { posted, bgMessages, runtimeOnMessage: () => runtimeOnMessage, winListeners, win: ctx.window };
}

function bootContent({ locationOverrides = {}, initialStore = {}, querySelectorImpl, querySelectorAllImpl } = {}) {
  const intervals = [], timeouts = [], sent = [], docListeners = new Map(), deferredStorageGets = [];
  const store = clone(initialStore) || {}, headChildren = [], bodyChildren = [], fypObserved = [], styleEls = new Map();
  let storageChangedListener = null, fypCallback = null, observerCallback = null, observerOpts = null, activeVideoEl = null;
  const windowLocation = { pathname: "/watch", search: "?v=currentvid01", hostname: "www.youtube.com", href: "https://www.youtube.com/watch?v=currentvid01", ...locationOverrides };
  const ctx = {
    console: { log() {}, warn() {}, error() {} },
    Math, Date, JSON, Set, Map, WeakMap, WeakSet, Object, Array, Promise, Number, String, RegExp, Intl, URLSearchParams, URL,
    requestAnimationFrame: (fn) => { fn(); return 0; },
    setTimeout: (fn, ms) => { timeouts.push({ fn, ms }); return timeouts.length; }, clearTimeout: () => {},
    setInterval: (fn) => { intervals.push(fn); return intervals.length; }, clearInterval: () => {},
    window: { location: windowLocation, addEventListener() {}, removeEventListener() {}, postMessage() {}, open() {} },
    location: windowLocation,
    document: {
      hidden: false, visibilityState: "visible", title: "Fallback Title - YouTube",
      addEventListener: (type, fn) => { if (!docListeners.has(type)) docListeners.set(type, []); docListeners.get(type).push(fn); },
      removeEventListener() {}, dispatchEvent() {}, createElement: (tag) => makeFakeEl(tag),
      querySelector: (sel) => {
        if (querySelectorImpl) { const r = querySelectorImpl(sel); if (r !== undefined) return r; }
        return sel === "video.html5-main-video" ? activeVideoEl : null;
      },
      querySelectorAll: (sel) => (querySelectorAllImpl ? querySelectorAllImpl(sel) : []),
      getElementById: (id) => styleEls.get(id) || null,
      head: { appendChild: (el) => { if (el.id) styleEls.set(el.id, el); headChildren.push(el); return el; } },
      documentElement: { classList: { toggle() {}, add() {}, remove() {} }, style: {} },
      body: { classList: { toggle() {}, add() {}, remove() {} }, style: {}, appendChild: (el) => { bodyChildren.push(el); return el; } }
    },
    chrome: {
      storage: {
        local: { get: (_k, cb) => { if (!cb) return; if (booted) cb(clone(store)); else deferredStorageGets.push(() => cb(clone(store))); }, set: (obj) => { Object.assign(store, clone(obj)); } },
        onChanged: { addListener: (fn) => { storageChangedListener = fn; } }
      },
      runtime: { lastError: null, sendMessage: (msg, cb) => { sent.push(msg); if (cb) cb(); }, onMessage: { addListener() {} }, getURL: (p) => p }
    },
    MutationObserver: class { constructor(cb) { observerCallback = cb; } observe(_t, opts) { observerOpts = opts; } disconnect() {} },
    IntersectionObserver: class { constructor(cb) { fypCallback = cb; } observe(el) { fypObserved.push(el); } unobserve() {} disconnect() {} },
    Node: { ELEMENT_NODE: 1 }, KeyboardEvent: class {}
  };
  let booted = false;
  ctx.globalThis = ctx; vm.createContext(ctx); vm.runInContext(contentSrc, ctx);
  booted = true; deferredStorageGets.forEach(fn => fn());

  function makeVideoEl({ adClass = "" } = {}) {
    const listeners = new Map(), playerClasses = new Set(adClass ? [adClass] : []);
    return {
      duration: 100, currentTime: 0,
      closest: (sel) => sel === ".html5-video-player" ? { classList: { contains: (c) => playerClasses.has(c) } } : null,
      addEventListener(type, fn) { if (!listeners.has(type)) listeners.set(type, new Set()); listeners.get(type).add(fn); },
      removeEventListener(type, fn) { if (listeners.has(type)) listeners.get(type).delete(fn); },
      listenerCount: (type) => (listeners.has(type) ? listeners.get(type).size : 0),
      emit(type) { for (const fn of Array.from(listeners.get(type) || [])) fn(); }
    };
  }
  return {
    ctx, intervals, timeouts, sent, store, windowLocation, bodyChildren, styleEls, fypObserved,
    getFypCallback: () => fypCallback, getObserverCallback: () => observerCallback, getObserverOpts: () => observerOpts,
    docListeners, getStorageChanged: () => storageChangedListener, makeVideoEl, setVideoEl(el) { activeVideoEl = el; },
    eval: (code) => vm.runInContext(code, ctx),
    sendSyncEvent: (action, data) => vm.runInContext(`sendSyncEvent(${JSON.stringify(action)}, ${JSON.stringify(data || {})})`, ctx)
  };
}

// 1. Distinct batch events survive offline delivery unchanged.
{
  const { get, store } = bootBackground({ fetchImpl: async () => { throw new Error("offline"); } });
  await new Promise(resolve => setTimeout(resolve, 0));
  const handleSyncEvent = get("handleSyncEvent");
  await handleSyncEvent({
    action: "FYP_AVOID_BATCH",
    videoId: "samePageVideo",
    items: [{ videoId: "batchVidA", title: "A" }]
  });
  await handleSyncEvent({
    action: "FYP_AVOID_BATCH",
    videoId: "samePageVideo",
    items: [{ videoId: "batchVidB", title: "B" }]
  });
  const pending = store.wg_pending_sync || [];
  assert.strictEqual(pending.length, 2, "batch events must never supersede each other by page videoId");
  assert.deepStrictEqual(pending.map(ev => ev.items[0].videoId).sort(), ["batchVidA", "batchVidB"]);
  console.log("✅ distinct batches stay queued while delivery fails");
}

// 2. Replaced players detach, batch envelopes omit page videoId, and ad playback never marks WATCHED.
{
  const h = bootContent();
  const oldEl = h.makeVideoEl();
  const newEl = h.makeVideoEl();
  h.setVideoEl(oldEl);
  h.intervals[0]();
  assert.strictEqual(oldEl.listenerCount("ended"), 1);

  h.windowLocation.search = "?v=newvid002";
  h.setVideoEl(newEl);
  h.intervals[0]();
  assert.strictEqual(oldEl.listenerCount("ended"), 0, "replaced player listeners must be removed");
  assert.strictEqual(newEl.listenerCount("ended"), 1);

  const before = h.sent.length;
  oldEl.emit("ended");
  assert.strictEqual(h.sent.length, before, "an event from the replaced player must not sync");
  newEl.emit("ended");
  assert.strictEqual(h.sent.length, before + 1);
  assert.strictEqual(h.sent[h.sent.length - 1].data.action, "WATCHED");
  assert.strictEqual(h.sent[h.sent.length - 1].data.videoId, "newvid002");
  newEl.emit("ended");
  assert.strictEqual(h.sent.length, before + 1, "watch completion syncs once per video");

  // Ad playback must never emit WATCHED
  const adEl = h.makeVideoEl({ adClass: "ad-showing" });
  adEl.currentTime = 95;
  h.windowLocation.search = "?v=adguard01";
  h.setVideoEl(adEl);
  h.intervals[0]();
  adEl.emit("timeupdate");
  adEl.emit("ended");
  assert.strictEqual(h.sent.length, before + 1, "ad playback must not mark WATCHED");

  h.sendSyncEvent("FYP_AVOID_BATCH", { items: [{ videoId: "fyp1" }] });
  const batch = h.sent[h.sent.length - 1].data;
  assert.strictEqual(batch.action, "FYP_AVOID_BATCH");
  assert.ok(!("videoId" in batch), "batch envelopes must not inherit the page videoId");
  console.log("✅ replaced players detach, ad playback ignored, batch envelopes omit page videoId");
}

// 3. Reused video element waits for loadeddata before re-attributing completion.
{
  const h = bootContent();
  const el = h.makeVideoEl();
  h.setVideoEl(el);
  h.intervals[0]();
  h.windowLocation.search = "?v=nextvid003";
  h.intervals[0]();
  el.emit("ended");
  assert.strictEqual(h.sent.length, 0, "old media completion must not be attributed to the new URL");
  el.emit("loadeddata");
  el.emit("ended");
  assert.strictEqual(h.sent.length, 1);
  assert.strictEqual(h.sent[0].data.videoId, "nextvid003");
  console.log("✅ reused video element waits for loadeddata before re-attributing completion");
}

// 4. Bug 1: XSS prevention in openSaveMenu + playlist coercion + strict origin lock in background & bridge.
{
  const h = bootContent({
    initialStore: {
      wg_app_state: {
        playlists: [{ id: 123, name: "<img src=x onerror=alert(1)>", count: "<script>bad</script>" }],
        savedVideoIds: []
      }
    }
  });
  const appState = h.eval("appState");
  assert.deepStrictEqual(clone(appState.playlists), [{ id: "123", name: "<img src=x onerror=alert(1)>", count: 0 }]);

  const anchor = makeFakeEl("button");
  h.eval("openSaveMenu")(anchor);
  const menu = h.bodyChildren.find(el => el.className === "wg-save-menu");
  assert.ok(menu, "save menu should mount");
  const rows = menu.children.filter(c => c.getAttribute("role") === "menuitem");
  assert.strictEqual(rows.length, 3, "quick save + 1 playlist + open dashboard");
  rows.forEach(r => assert.strictEqual(r._innerHtmlWrites, 0, "menu rows must never use innerHTML"));
  assert.strictEqual(rows[1].children[1].textContent, "<img src=x onerror=alert(1)>");
  assert.strictEqual(rows[1].children[2].textContent, "0");

  // Background origin lock (manifest-supported hosts only) + WG_APP_STATE sender validation & coercion
  const bg = bootBackground({
    initialStore: { wg_api_base: "http://10.0.0.16:9090/api" }
  });
  const isWallgardenTab = bg.get("isWallgardenTab");
  const getAllowedOrigins = bg.get("getAllowedOrigins");
  const allowed = await getAllowedOrigins();
  assert.strictEqual(isWallgardenTab({ url: "http://10.0.0.16:8007/app" }, allowed), true);
  assert.strictEqual(isWallgardenTab({ url: "http://localhost:8007/" }, allowed), true);
  assert.strictEqual(isWallgardenTab({ url: "http://10.0.0.16:9090/dash" }, allowed), true);
  assert.strictEqual(isWallgardenTab({ url: "http://10.0.0.16.evil.com:8007/" }, allowed), false);
  assert.strictEqual(isWallgardenTab({ url: "http://localhost:3000/" }, allowed), false);

  const bgUnsupported = bootBackground({ initialStore: { wg_api_base: "http://custom.lan:9090/api" } });
  const allowedUnsupported = await bgUnsupported.get("getAllowedOrigins")();
  assert.strictEqual(bgUnsupported.get("isWallgardenTab")({ url: "http://custom.lan:9090/dash" }, allowedUnsupported), false);

  const onMsg = bg.onMessage();
  const badResp = await new Promise(resolve => {
    const keepOpen = onMsg({ type: "WG_APP_STATE", data: { playlists: [{ id: "x", name: "pwn", count: 1 }] } }, { tab: { url: "http://localhost:3000/" } }, resolve);
    assert.strictEqual(keepOpen, true, "WG_APP_STATE must return true");
  });
  assert.strictEqual(badResp.success, false);
  assert.strictEqual(bg.store.wg_app_state, undefined, "untrusted origin must not write wg_app_state");

  const goodResp = await new Promise(resolve => {
    onMsg({ type: "WG_APP_STATE", data: { playlists: [{ id: 7, name: "Jazz", count: -5 }] } }, { tab: { url: "http://10.0.0.16:8007/" } }, resolve);
  });
  assert.strictEqual(goodResp.success, true);
  assert.deepStrictEqual(clone(bg.store.wg_app_state.playlists), [{ id: "7", name: "Jazz", count: 0 }]);

  // Bridge strict origin lock + supported custom port + exact targetOrigin
  const blockedBridge = bootBridge({ origin: "http://custom.lan:9090", stored: { wg_api_base: "http://custom.lan:9090" } });
  assert.strictEqual(blockedBridge.runtimeOnMessage(), null, "bridge must reject unsupported custom host");
  const customPortBridge = bootBridge({ origin: "http://10.0.0.16:9090", stored: { wg_api_base: "http://10.0.0.16:9090" } });
  assert.ok(customPortBridge.runtimeOnMessage(), "bridge activates on supported host custom port");
  const okBridge = bootBridge({ origin: "http://10.0.0.16:8007" });
  assert.ok(okBridge.runtimeOnMessage(), "bridge activates on allowed origin");
  okBridge.runtimeOnMessage()({ type: "WG_EXT_SYNC", data: { action: "LIKE", videoId: "abc" } });
  assert.strictEqual(okBridge.posted.length, 1);
  assert.strictEqual(okBridge.posted[0].targetOrigin, "http://10.0.0.16:8007", "postMessage must use exact origin, not '*'");
  console.log("✅ XSS prevented, playlists coerced, origin strictly locked in background & bridge");
}

// 5. Bug 2: Destructive CSS selectors removed.
{
  const h = bootContent();
  const css = h.styleEls.get("wallgarden-css")?.textContent || "";
  assert.ok(!css.includes("ytd-popup-container:has(yt-upsell-dialog-renderer)"), "destructive popup-container rule must be removed");
  assert.ok(!css.includes("ytd-rich-shelf-renderer:has(span.style-scope.ytd-rich-shelf-renderer:not(:empty))"), "destructive rich-shelf rule must be removed");
  console.log("✅ destructive CSS selectors absent from applyBlockingCSS()");
}

// 6. Bug 3: WALLGARDEN_SAVE playlist server sync & offline dedup.
{
  const bg = bootBackground({ fetchImpl: async () => { throw new TypeError("network down"); } });
  await new Promise(resolve => setTimeout(resolve, 0));
  const buildSyncFields = bg.get("buildSyncFields");
  const queuePendingEvent = bg.get("queuePendingEvent");

  const plFields = buildSyncFields({ action: "WALLGARDEN_SAVE", videoId: "vid12345678", playlistId: "pl_9", playlistName: "Focus", syncedAt: 500 });
  assert.deepStrictEqual(plFields.playlists.pl_9.name, "Focus");
  assert.strictEqual(plFields.playlists.pl_9.deleted, false);
  assert.strictEqual(plFields.playlists.pl_9.t, 0);
  assert.strictEqual(plFields.playlists.pl_9.videos.vid12345678.p, 1);

  const qFields = buildSyncFields({ action: "WALLGARDEN_SAVE", videoId: "vid12345678", syncedAt: 500 });
  assert.strictEqual(qFields.queue.vid12345678.p, 1);

  await queuePendingEvent({ action: "WALLGARDEN_SAVE", videoId: "v1", playlistId: "plA", playlistName: "A" });
  await queuePendingEvent({ action: "WALLGARDEN_SAVE", videoId: "v1", playlistId: "plB", playlistName: "B" });
  await queuePendingEvent({ action: "WALLGARDEN_SAVE", videoId: "v1", playlistId: "plA", playlistName: "A" });
  await queuePendingEvent({ action: "BLOCK_CHANNEL", channelName: "SpamCh", videoId: "vA" });
  await queuePendingEvent({ action: "BLOCK_CHANNEL", channelName: "spamch", videoId: "vB" });
  await queuePendingEvent({ action: "BLOCK_CHANNEL", channelName: "OtherCh", videoId: "vA" });
  assert.strictEqual(bg.store.wg_pending_sync.length, 4, "distinct playlists and distinct channels must stay queued; duplicates collapse");
  console.log("✅ WALLGARDEN_SAVE playlist sync shape & offline dedup verified");
}

// 7. Bug 4 & 11 (YTM): scrapeVideoMetadata scoped to active watch page + YTM resolution.
{
  const watchRoot = makeFakeEl("ytd-watch-flexy", {
    querySelector: (sel) => {
      if (sel === "ytd-watch-metadata h1 yt-formatted-string") return { textContent: "Active Watch Title" };
      if (sel === "ytd-watch-metadata #channel-name a") return { textContent: "Active Channel", getAttribute: () => "/@activechan" };
      if (sel === ".ytp-time-duration") return { textContent: "3:45" };
      return null;
    },
    querySelectorAll: () => []
  });
  const h = bootContent({
    querySelectorImpl: (sel) => {
      if (sel === "ytd-watch-flexy:not([hidden])") return watchRoot;
      if (sel === "ytd-channel-name a") return { textContent: "Hidden Homepage Channel", getAttribute: () => "/@stale" };
      if (sel === "ytd-music-card-shelf-renderer") return { querySelector: () => ({ textContent: "Stale Song" }) };
      return undefined;
    }
  });
  const meta = h.eval("scrapeVideoMetadata()");
  assert.strictEqual(meta.title, "Active Watch Title");
  assert.strictEqual(meta.channelName, "Active Channel");
  assert.strictEqual(meta.channelId, "@activechan");
  assert.strictEqual(meta.duration, 225);
  assert.strictEqual(meta.musicCredits, null, "music credits must stay scoped to watchRoot");

  // YouTube Music fallback videoId + metadata + initial like probe on /explore
  const ytmLikeBtn = makeFakeEl("button", { attrs: { "aria-pressed": "true" } });
  const ytm = bootContent({
    locationOverrides: { hostname: "music.youtube.com", pathname: "/explore", search: "" },
    querySelectorImpl: (sel) => {
      if (sel.includes("ytmusic-player-bar a[href*=\"watch?v=\"]")) return { getAttribute: () => "/watch?v=ytmTrack999" };
      if (sel === "ytmusic-player-bar yt-formatted-string.title") return { textContent: "YTM Track" };
      if (sel === "ytmusic-player-bar .byline a") return { textContent: "YTM Artist", getAttribute: () => "/channel/UC123" };
      if (sel.includes("ytmusic-like-button-renderer")) return ytmLikeBtn;
      return undefined;
    }
  });
  const ytmMeta = ytm.eval("scrapeVideoMetadata()");
  assert.strictEqual(ytmMeta.id, "ytmTrack999");
  assert.strictEqual(ytmMeta.title, "YTM Track");
  assert.strictEqual(ytmMeta.channelName, "YTM Artist");
  ytm.eval("probeInitialWatchPageLikeState()");
  assert.ok(ytm.sent.some(m => m.type === "WALLGARDEN_SYNC" && m.data.action === "LIKE" && m.data.videoId === "ytmTrack999"), "YTM /explore preselected like must probe");
  console.log("✅ scrapeVideoMetadata scoped to watchRoot and supports YouTube Music + /explore like probe");
}

// 8. Bug 5 & 11: Delegated popup menu click, visible-only tryInjectBlockItem, stale lastMenuTarget, blockChannelAndHide sync.
{
  const sheetPopup = makeFakeEl("yt-list-view-model", { offsetParent: {} });
  const hiddenListbox = makeFakeEl("tp-yt-paper-listbox", { offsetParent: null });
  const h = bootContent({
    querySelectorImpl: (sel) => {
      if (sel.includes("tp-yt-paper-listbox#items")) return hiddenListbox;
      if (sel.includes("yt-list-view-model")) return sheetPopup;
      return undefined;
    }
  });
  const card = makeFakeEl("yt-lockup-view-model", {
    querySelector: (sel) => {
      if (sel.includes("watch?v=")) return { getAttribute: () => "/watch?v=cardVid1234" };
      if (sel.includes("metadata-text")) return { textContent: "LockupChan", getAttribute: () => "/@lockup" };
      if (sel.includes("h3 a")) return { textContent: "Lockup Title", getAttribute: () => "Lockup Title" };
      return null;
    }
  });
  h.eval("lastMenuTarget = null");
  h.ctx._testCard = card;
  h.eval("lastMenuTarget = _testCard");
  h.eval("tryInjectBlockItem()");
  assert.strictEqual(sheetPopup.children.length, 1, "hidden listbox must not block Path 2 sheet injection");

  // Drive through real captured document click listener starting from lastMenuTarget = null
  h.eval("lastMenuTarget = null");
  const docClicks = h.docListeners.get("click") || [];
  assert.strictEqual(docClicks.length, 3, "exactly one click listener per subsystem (menu, watch, FYP)");
  const fireDocClick = (target) => docClicks.forEach(fn => fn({ target }));
  const menuBtn = makeFakeEl("button", {
    closest: (s) => s.includes("More actions") ? menuBtn : (s.includes("yt-lockup-view-model") ? card : null)
  });
  fireDocClick(menuBtn);
  assert.strictEqual(h.eval("lastMenuTarget"), card, "menu button click populates lastMenuTarget");
  const menuItem = makeFakeEl("ytd-menu-service-item-renderer", { textContent: "Not interested" });
  const innerSpan = makeFakeEl("span", { closest: (s) => s.includes("ytd-menu-service-item-renderer") ? menuItem : null });
  const beforeLogLen = h.eval("blocklist.rejectionLog.length");
  fireDocClick(innerSpan);
  assert.strictEqual(h.eval("blocklist.rejectionLog.length"), beforeLogLen + 1, "rejection fires exactly once");
  assert.strictEqual(h.sent[0].data.action, "NOT_INTERESTED");
  assert.strictEqual(h.sent[0].data.videoId, "cardVid1234");
  menuItem.textContent = "Remove from Watch later";
  fireDocClick(innerSpan);
  assert.strictEqual(h.sent[1].data.action, "WATCHLIST_REMOVE");
  const paperItem = makeFakeEl("tp-yt-paper-item", { textContent: "Save to Watch later", closest: (s) => s.includes("ytd-menu-popup-renderer") ? {} : null });
  fireDocClick(makeFakeEl("span", { closest: (s) => s === "tp-yt-paper-item" ? paperItem : null }));
  assert.strictEqual(h.sent[2].data.action, "WATCHLIST_ADD");

  // Delegated "Remove from Watch later" on /playlist?list=WL (ytd-playlist-video-renderer, no ?v= in URL)
  const wl = bootContent({ locationOverrides: { pathname: "/playlist", search: "?list=WL" } });
  const wlRow = makeFakeEl("ytd-playlist-video-renderer", {
    querySelector: (s) => s.includes("watch?v=") ? { getAttribute: () => "/watch?v=wlVideo0001&list=WL" } : null
  });
  const wlBtn = makeFakeEl("button", { closest: (s) => s.includes("More actions") ? wlBtn : (s.includes("ytd-playlist-video-renderer") ? wlRow : null) });
  const wlClicks = wl.docListeners.get("click") || [];
  wlClicks.forEach(fn => fn({ target: wlBtn }));
  const wlRm = makeFakeEl("ytd-menu-service-item-renderer", { textContent: "Remove from Watch later" });
  wlClicks.forEach(fn => fn({ target: makeFakeEl("span", { closest: (s) => s.includes("ytd-menu-service-item-renderer") ? wlRm : null }) }));
  assert.strictEqual(wl.sent[0].data.action, "WATCHLIST_REMOVE");
  assert.strictEqual(wl.sent[0].data.videoId, "wlVideo0001");

  // ID-less sidebar card menu on /watch must not fall back to the currently playing watch video
  const idlessCard = makeFakeEl("yt-lockup-view-model", { querySelector: () => null });
  const idlessBtn = makeFakeEl("button", { closest: (s) => s.includes("More actions") ? idlessBtn : (s.includes("yt-lockup-view-model") ? idlessCard : null) });
  const sentBeforeIdlessMenu = h.sent.length;
  fireDocClick(idlessBtn);
  menuItem.textContent = "Save to Watch later";
  fireDocClick(innerSpan);
  menuItem.textContent = "Remove from Watch later";
  fireDocClick(innerSpan);
  assert.strictEqual(h.sent.length, sentBeforeIdlessMenu, "ID-less sidebar card menu must not sync watch-page videoId");

  // blockChannelAndHide syncs BLOCK_CHANNEL without substituting watch-page videoId
  h.eval("blockChannelAndHide")("DirectChan", null);
  const blockEvt = h.sent[h.sent.length - 1].data;
  assert.strictEqual(blockEvt.action, "BLOCK_CHANNEL");
  assert.strictEqual(blockEvt.channelName, "DirectChan");
  assert.strictEqual(blockEvt.videoId, undefined, "BLOCK_CHANNEL must not inherit watch-page videoId");

  // yt-navigate-finish clears lastMenuTarget and pendingSaveContext
  h.eval("pendingSaveContext = { videoId: 'stale' }");
  (h.docListeners.get("yt-navigate-finish") || []).forEach(fn => fn());
  assert.strictEqual(h.eval("lastMenuTarget"), null);
  assert.strictEqual(h.eval("pendingSaveContext"), null);
  console.log("✅ delegated popup menu, visible-only injection, BLOCK_CHANNEL sync, and nav cleanup verified");
}

// 9. Bug 6 & 11: WeakMap Polymer card recycling, showBlockedBadge non-destructive, refreshFeedSaveBadges, processShelves.
{
  const h = bootContent();
  let curVid = "vidFirst001";
  let curChan = "GoodChan";
  const childContent = makeFakeEl("div");
  const card = makeFakeEl("yt-lockup-view-model", {
    querySelector: (sel) => {
      if (sel.includes("watch?v=")) return { getAttribute: () => `/watch?v=${curVid}` };
      if (sel.includes("h3 a")) return { textContent: "Normal Title", getAttribute: () => "Normal Title" };
      if (sel.includes("metadata-text")) return { textContent: curChan, getAttribute: () => "" };
      return null;
    }
  });
  card.appendChild(childContent);
  h.eval("blocklist.channels.push('badchan')");
  h.eval("processVideos")([card]);
  assert.strictEqual(card.style.display, undefined);

  // Recycle same DOM card to a blocked channel
  curVid = "vidSecond02";
  curChan = "BadChan";
  h.eval("processVideos")([card]);
  assert.strictEqual(card.style.display, "none");
  assert.strictEqual(card._innerHtmlWrites, 0, "showBlockedBadge must not wipe Polymer innerHTML");

  // Recycle same DOM card back to an allowed channel -> restored!
  curVid = "vidThird003";
  curChan = "GoodChan";
  h.eval("processVideos")([card]);
  assert.strictEqual(card.style.display, "", "recycled card must restore visibility for new videoId");

  // Unblocking a channel via storage.onChanged restores hidden cards
  let mountedCards = [];
  let mountedShelves = [];
  const unblockH = bootContent({
    querySelectorAllImpl: (sel) => {
      if (sel.includes("yt-lockup-view-model")) return mountedCards;
      if (sel.includes("ytd-rich-section-renderer")) return mountedShelves;
      return [];
    }
  });
  const blockedCard = makeFakeEl("yt-lockup-view-model", {
    querySelector: (sel) => {
      if (sel.includes("watch?v=")) return { getAttribute: () => "/watch?v=unblkVid001" };
      if (sel.includes("h3 a")) return { textContent: "Unblock Title", getAttribute: () => "Unblock Title" };
      if (sel.includes("metadata-text")) return { textContent: "BlockedChan", getAttribute: () => "" };
      return null;
    }
  });
  mountedCards = [blockedCard];
  unblockH.getStorageChanged()({ blocklist: { newValue: { channels: ["blockedchan"], keywords: {}, rejectionLog: [] } } }, "local");
  assert.strictEqual(blockedCard.style.display, "none", "blocked channel card should hide");
  unblockH.getStorageChanged()({ blocklist: { newValue: { channels: [], keywords: {}, rejectionLog: [] } } }, "local");
  assert.strictEqual(blockedCard.style.display, "", "unblocking channel must restore previously hidden card");

  // processShelves waits until title text is non-empty, hides nested rich-shelf, and unhides when setting toggles off
  let shelfTitle = "";
  const nestedShelf = makeFakeEl("ytd-rich-shelf-renderer", {
    querySelector: (sel) => sel === "#title-text" ? { textContent: shelfTitle } : null
  });
  const section = makeFakeEl("ytd-rich-section-renderer", {
    querySelector: (sel) => sel === "ytd-rich-shelf-renderer" ? nestedShelf : null
  });
  mountedShelves = [section];
  unblockH.eval("processShelves")([section]);
  assert.strictEqual(section.style.display, undefined, "empty shelf title must not mark shelf evaluated");
  shelfTitle = "Breaking News";
  unblockH.eval("processShelves")([section]);
  assert.strictEqual(section.style.display, "none", "hydrated nested shelf title must hide section");
  assert.strictEqual(section.dataset.wgHiddenShelf, "1");
  unblockH.getStorageChanged()({ blockBreakingNews: { newValue: false } }, "local");
  assert.strictEqual(section.style.display, "", "disabling blockBreakingNews must unhide previously hidden shelf");
  assert.strictEqual(section.dataset.wgHiddenShelf, undefined);

  // Observer drives: (a) menu mounting later, (b) staggered href + channel text, (c) hidden recycled href, (d) tooltip/badge refresh, (e) >500 overflow
  const obsCb = unblockH.getObserverCallback();
  assert.strictEqual(unblockH.getObserverOpts().characterData, true);
  assert.deepStrictEqual(clone(unblockH.getObserverOpts().attributeFilter), ["href", "title"]);
  let dynTitle = "", dynChan = "GoodChan", dynMenu = null, dynVid = "partVid0001";
  const partCard = makeFakeEl("yt-lockup-view-model", {
    matches: (s) => s.includes("yt-lockup-view-model"),
    querySelector: (sel) => {
      if (sel.includes("watch?v=")) return dynVid ? { getAttribute: () => `/watch?v=${dynVid}` } : null;
      if (sel.includes("h3 a")) return { textContent: dynTitle, getAttribute: () => dynTitle };
      if (sel.includes("metadata-text")) return { textContent: dynChan, getAttribute: () => "" };
      if (sel.includes("ytd-menu-renderer")) return dynMenu;
      if (sel === ".wg-inline-block") return dynMenu && dynMenu.children.find(c => c.className === "wg-inline-block" && c.isConnected) || null;
      if (sel === ".wg-inline-save") return dynMenu && dynMenu.children.find(c => c.className === "wg-inline-save" && c.isConnected) || null;
      return null;
    }
  });
  partCard.closest = (s) => s.includes("yt-lockup-view-model") ? partCard : null;
  unblockH.eval("appState.savedVideoIds.add('partVid0001')");
  unblockH.eval("processVideos")([partCard]); // empty title does not cache
  dynTitle = "Hydrated Title";
  unblockH.eval("processVideos")([partCard]); // evaluated without menu
  dynMenu = makeFakeEl("ytd-menu-renderer", { closest: (s) => s.includes("yt-lockup-view-model") ? partCard : dynMenu });
  partCard.appendChild(dynMenu);
  obsCb([{ type: "childList", target: partCard, addedNodes: [dynMenu] }]); // (a) menu mounts later via observer
  assert.strictEqual(dynMenu.children.find(c => c.className === "wg-inline-save")?.textContent, "🌿");
  // (d) recycle with retained buttons -> tooltip + save glyph update (saved -> unsaved)
  const inPartCard = (s) => s.includes("yt-lockup-view-model") ? partCard : null;
  dynVid = "unsavedVid2"; dynChan = "NewChan";
  obsCb([{ type: "attributes", target: makeFakeEl("a", { closest: inPartCard }), addedNodes: [] }]);
  assert.strictEqual(dynMenu.children.find(c => c.className === "wg-inline-save")?.textContent, "＋");
  assert.strictEqual(dynMenu.children.find(c => c.className === "wg-inline-block")?.title, 'Block "NewChan"');
  // (b) staggered: frame 1 href changes, frame 2 channel text becomes blocked; (c) hidden recycled href restores
  unblockH.eval("blocklist.channels.push('stagbad')");
  dynVid = "stagVid0003";
  obsCb([{ type: "attributes", target: makeFakeEl("a", { closest: inPartCard }), addedNodes: [] }]);
  dynChan = "StagBad";
  obsCb([{ type: "characterData", target: { nodeType: 3, parentElement: makeFakeEl("span", { closest: inPartCard }) }, addedNodes: [] }]);
  assert.strictEqual(partCard.style.display, "none", "staggered channel text hides card");
  dynVid = "restored004"; dynChan = "GoodChan";
  obsCb([{ type: "attributes", target: makeFakeEl("a", { closest: inPartCard }), addedNodes: [] }]);
  assert.strictEqual(partCard.style.display, "", "hidden recycled card restores on href mutation");

  let lateShelfTitle = "";
  const lateShelf = makeFakeEl("ytd-rich-shelf-renderer", {
    matches: (s) => s.includes("ytd-rich-shelf-renderer"),
    querySelector: (sel) => sel === "#title-text" ? { textContent: lateShelfTitle } : null
  });
  lateShelfTitle = "Trending";
  obsCb([{ type: "characterData", target: { nodeType: 3, parentElement: makeFakeEl("span", { closest: (s) => s.includes("ytd-rich-shelf-renderer") ? lateShelf : null }) }, addedNodes: [] }]);
  assert.strictEqual(lateShelf.style.display, "none", "text-only characterData mutation hydrates & hides shelf");

  // (e) ID-less recycled stage removes retained .wg-inline-save & ignores click; hover listeners do not leak and replacement stays visible while hovered
  const prevSaveBtn = dynMenu.children.find(c => c.className === "wg-inline-save" && c.isConnected);
  const sentBeforeIdless = unblockH.sent.length;
  partCard.emit("mouseenter");
  dynVid = ""; dynTitle = "Idless Stage"; dynChan = "GoodChan";
  prevSaveBtn.emit("click", { preventDefault() {}, stopPropagation() {} });
  assert.strictEqual(unblockH.sent.length, sentBeforeIdless, "clicking save while ID-less must not save stale video");
  obsCb([{ type: "characterData", target: { nodeType: 3, parentElement: makeFakeEl("span", { closest: inPartCard }) }, addedNodes: [] }]);
  assert.strictEqual(prevSaveBtn.isConnected, false, "retained .wg-inline-save must be removed on ID-less recycle");
  dynVid = "freshNew005";
  obsCb([{ type: "attributes", attributeName: "href", target: makeFakeEl("a", { closest: inPartCard }), addedNodes: [] }]);
  const newSaveBtn = dynMenu.children.find(c => c.className === "wg-inline-save" && c.isConnected);
  assert.ok(newSaveBtn, ".wg-inline-save must re-appear once new watch link arrives");
  assert.strictEqual(partCard.getListeners("mouseenter").length, 1, "hover listeners must not grow on button recreation");
  assert.strictEqual(partCard.getListeners("mouseleave").length, 1);
  assert.strictEqual(newSaveBtn.style.opacity, "1", "replacement save button stays visible while card is hovered");
  newSaveBtn.emit("click", { preventDefault() {}, stopPropagation() {} });
  assert.strictEqual(unblockH.sent[unblockH.sent.length - 1].data.videoId, "freshNew005", "save click sends NEW video ID");

  // (f) title attribute hydration on /results evaluates & hides card; .wg-inline-block title mutation is ignored
  const resH = bootContent({ locationOverrides: { pathname: "/results", search: "?search_query=test" } });
  let attrTitle = "";
  const attrCard = makeFakeEl("ytd-video-renderer", {
    matches: (s) => s.includes("ytd-video-renderer"),
    querySelector: (sel) => {
      if (sel.includes("watch?v=")) return { getAttribute: () => "/watch?v=attrVid0001" };
      if (sel.includes("a[title]")) return { textContent: "", getAttribute: (k) => k === "title" ? attrTitle : null };
      if (sel.includes("metadata-text")) return { textContent: "SomeChan", getAttribute: () => "" };
      return null;
    }
  });
  resH.eval("processVideos")([attrCard]);
  assert.strictEqual(attrCard.style.display, undefined);
  attrTitle = "SHOCKING ALL CAPS CLICKBAIT!!!";
  const titleAnchor = makeFakeEl("a", { closest: (s) => s.includes("ytd-video-renderer") ? attrCard : null });
  resH.getObserverCallback()([{ type: "attributes", attributeName: "title", target: titleAnchor, addedNodes: [] }]);
  assert.strictEqual(attrCard.style.display, "none", "title attribute mutation evaluates & hides card on /results");
  const selfBlkBtn = makeFakeEl("button", { closest: (s) => s.includes(".wg-inline-block") ? selfBlkBtn : attrCard });
  attrCard.style.display = "";
  resH.getObserverCallback()([{ type: "attributes", attributeName: "title", target: selfBlkBtn, addedNodes: [] }]);
  assert.strictEqual(attrCard.style.display, "", "mutating .wg-inline-block title must be ignored");

  // (g) >500 visible additions trigger full rescanVisiblePage()
  mountedCards = [partCard];
  dynVid = "recycled505";
  obsCb([{ type: "childList", target: makeFakeEl("div"), addedNodes: Array.from({ length: 505 }, () => makeFakeEl("div")) }]);
  assert.ok(unblockH.eval("evaluatedVideos").get(partCard).startsWith("recycled505|"), ">500 visible overflow rescans visible page");
  console.log("✅ WeakMap Polymer recycling, observer staggered/menu/overflow hydration, and unblock/unhide verified");
}

// 10. Bug 7 & 8: serialized wg_probed_likes across concurrent tabs; cold-load list=LL retry scrape; exact list=LL in popup.
{
  const bg = bootBackground();
  const onMsg = bg.onMessage();
  const pA = new Promise(r => onMsg({ type: "WG_MARK_PROBED_LIKE", videoId: "tabVidA" }, {}, r));
  const pB = new Promise(r => onMsg({ type: "WG_MARK_PROBED_LIKE", videoId: "tabVidB" }, {}, r));
  await Promise.all([pA, pB]);
  assert.deepStrictEqual(clone(bg.store.wg_probed_likes), ["tabVidA", "tabVidB"], "concurrent tabs must not clobber wg_probed_likes");

  const likeBtn = makeFakeEl("button", { attrs: { "aria-pressed": "true" } });
  const h = bootContent({
    querySelectorImpl: (sel) => sel.includes("like-button-view-model") ? likeBtn : undefined
  });
  h.eval("probeInitialWatchPageLikeState()");
  assert.ok(h.sent.some(m => m.type === "WG_MARK_PROBED_LIKE" && m.videoId === "currentvid01"));
  const beforeSyncCount = h.sent.filter(m => m.type === "WALLGARDEN_SYNC").length;
  h.getStorageChanged()({ wg_app_state: { newValue: { playlists: [], savedVideoIds: [] } } }, "local");
  h.eval("probeInitialWatchPageLikeState()");
  assert.strictEqual(h.sent.filter(m => m.type === "WALLGARDEN_SYNC").length, beforeSyncCount, "WG_APP_STATE must not re-probe");

  // Cold-load /playlist?list=LL retries until rows hydrate and emits LIKED_SYNC_BATCH; list=LLabc does not
  let llRows = [];
  const ll = bootContent({
    locationOverrides: { pathname: "/playlist", search: "?list=LL" },
    querySelectorAllImpl: (sel) => sel === "ytd-playlist-video-renderer" ? llRows : []
  });
  assert.strictEqual(ll.eval("isLikedPlaylistPage()"), true);
  ll.timeouts.splice(0).forEach(t => t.fn()); // first attempt sees 0 rows -> schedules retry
  llRows = [makeFakeEl("ytd-playlist-video-renderer", {
    querySelector: (sel) => sel.includes("video-title") ? { getAttribute: () => "/watch?v=likedVid001", textContent: "Liked Song" } : null
  })];
  ll.timeouts.splice(0).forEach(t => t.fn()); // retry sees hydrated row
  assert.ok(ll.sent.some(m => m.data && m.data.action === "LIKED_SYNC_BATCH" && m.data.videos[0].id === "likedVid001"));

  const llBad = bootContent({ locationOverrides: { pathname: "/playlist", search: "?list=LLabc" } });
  assert.strictEqual(llBad.eval("isLikedPlaylistPage()"), false);
  llBad.timeouts.splice(0).forEach(t => t.fn());
  assert.ok(!llBad.sent.some(m => m.data && m.data.action === "LIKED_SYNC_BATCH"));
  assert.ok(popupSrc.includes("searchParams.get('list') === 'LL'"), "popup.js must check exact searchParams list=LL");
  console.log("✅ serialized wg_probed_likes and cold-load list=LL retry scrape verified");
}

// 11. Bug 9: Shared _flushPromise concurrency, alarm dedup, AbortSignal.timeout & network-error break.
{
  let fetchCalls = 0;
  let seenSignal = null;
  const bg = bootBackground({
    existingAlarm: { name: "wg-retry-pending" },
    initialStore: {
      wg_pending_sync: [
        { action: "LIKE", videoId: "v1" },
        { action: "LIKE", videoId: "v2" }
      ]
    },
    fetchImpl: async (_url, opts) => {
      fetchCalls++;
      seenSignal = opts && opts.signal;
      throw new TypeError("offline");
    }
  });
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.strictEqual(bg.alarmCreates.length, 0, "existing RETRY_ALARM must not be recreated");
  assert.ok(seenSignal && seenSignal.timeoutMs === 8000, "postEventToServer must pass AbortSignal.timeout(8000)");
  assert.strictEqual(fetchCalls, 1, "flush loop must break immediately on TypeError/AbortError");

  // Concurrent callers share _flushPromise
  let resolveFetch;
  const bg2 = bootBackground({
    fetchImpl: () => new Promise(r => { resolveFetch = () => r({ ok: true }); })
  });
  await new Promise(resolve => setTimeout(resolve, 0));
  const p1 = bg2.get("handleSyncEvent")({ action: "LIKE", videoId: "c1" });
  await new Promise(resolve => setTimeout(resolve, 0));
  let p2Done = false;
  const p2 = bg2.get("flushPendingToServer")().then(() => { p2Done = true; });
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.strictEqual(p2Done, false, "concurrent flush caller must await active _flushPromise");
  resolveFetch();
  await Promise.all([p1, p2]);
  assert.strictEqual(p2Done, true);
  console.log("✅ MV3 alarm dedup, AbortSignal.timeout, network break, and shared _flushPromise verified");
}

// 12. Bug 10 & 11 (FYP + comment filter): FYP scope/auxclick/save-terminal + grapheme count + DOM comment counts.
{
  const h = bootContent({ locationOverrides: { pathname: "/results", search: "?search_query=test" } });
  const searchCard = makeFakeEl("ytd-video-renderer", {
    querySelector: () => ({ getAttribute: () => "/watch?v=12345678901" })
  });
  h.eval("observeFypCardElements")([searchCard]);
  assert.strictEqual(h.fypObserved.length, 0, "FYP must ignore /results cards");

  const watchH = bootContent({ locationOverrides: { pathname: "/watch", search: "?v=mainvideo01" } });
  let relVid = "relVid12345";
  const relatedCard = makeFakeEl("yt-lockup-view-model", {
    closest: (sel) => sel === "#related" ? {} : (sel.includes("yt-lockup-view-model") ? relatedCard : null),
    querySelector: (sel) => sel.includes("watch?v=") ? { getAttribute: () => `/watch?v=${relVid}` } : null
  });
  const nonRelatedCard = makeFakeEl("yt-lockup-view-model", {
    closest: () => null,
    querySelector: (sel) => sel.includes("watch?v=") ? { getAttribute: () => "/watch?v=othVid12345" } : null
  });
  watchH.eval("observeFypCardElements")([relatedCard, nonRelatedCard]);
  assert.strictEqual(watchH.fypObserved.length, 1, "on /watch, FYP observes only #related cards");
  watchH.getFypCallback()([{ isIntersecting: true, intersectionRatio: 0.8, target: relatedCard }]);
  const auxListeners = watchH.docListeners.get("auxclick") || [];
  // Right-click (button 2) must NOT mark clicked; middle-click (button 1) MUST mark clicked
  auxListeners.forEach(fn => fn({ type: "auxclick", button: 2, target: relatedCard }));
  assert.strictEqual(watchH.eval("_seenFypCards.get('relVid12345').clicked"), false, "right-click must not mark FYP clicked");
  auxListeners.forEach(fn => fn({ type: "auxclick", button: 1, target: relatedCard }));
  assert.strictEqual(watchH.eval("_seenFypCards.get('relVid12345').clicked"), true, "middle-click must mark FYP clicked");
  // Recycled card & second DOM card instance via real document click events
  relVid = "recVid99999";
  watchH.getFypCallback()([{ isIntersecting: true, intersectionRatio: 0.8, target: relatedCard }]);
  (watchH.docListeners.get("click") || []).forEach(fn => fn({ type: "click", button: 0, target: relatedCard }));
  assert.strictEqual(watchH.eval("_seenFypCards.get('recVid99999').clicked"), true, "recycled card click marks live videoId");
  const dupCard = makeFakeEl("yt-lockup-view-model", {
    closest: (sel) => sel === "#related" ? {} : (sel.includes("yt-lockup-view-model") ? dupCard : null),
    querySelector: (sel) => sel.includes("watch?v=") ? { getAttribute: () => "/watch?v=dupVid77777" } : null
  });
  watchH.getFypCallback()([{ isIntersecting: true, intersectionRatio: 0.8, target: dupCard }]);
  (watchH.docListeners.get("click") || []).forEach(fn => fn({ type: "click", button: 0, target: dupCard }));
  assert.strictEqual(watchH.eval("_seenFypCards.get('dupVid77777').clicked"), true, "second DOM card click marks clicked");

  // Grapheme counting for ZWJ + flag emojis + comment allowlist, audit toggle, removal-only, hidden-tab & overflow refresh
  assert.strictEqual(watchH.eval("countEmojiGraphemes('👨‍👩‍👧‍👦')"), 1);
  assert.strictEqual(watchH.eval("countEmojiGraphemes('🇺🇸🇨🇦🇫🇷🇬🇧🇯🇵🇧🇷')"), 6);
  assert.strictEqual(watchH.eval("countEmojiGraphemes('😂😂🇺🇸🇺🇸')"), 4);

  const mkThread = (id) => makeFakeEl("ytd-comment-thread-renderer", {
    classes: ["wg-comment-filtered"], dataset: { wgCfRule: "scam" },
    matches: (s) => s === "ytd-comment-thread-renderer",
    querySelector: (s) => s.includes("#content-text") ? { textContent: "dm me on telegram" }
      : (s.includes("#author-text") ? { textContent: "Bot" } : (s.includes("lc=") ? { getAttribute: () => `?lc=${id}` } : null))
  });
  const cfBar = makeFakeEl("div", { dataset: {} });
  const cfHost = makeFakeEl("ytd-comments", { querySelector: (s) => s.includes(".wg-cf-bar") ? cfBar : null });
  const t1 = mkThread("cid_allow"), t2 = mkThread("cid_keep");
  let filteredThreads = [t1, t2];
  const cmH = bootContent({
    initialStore: { filterComments: true, commentAuditMode: true },
    querySelectorImpl: (s) => s === "ytd-comments#comments" ? cfHost : undefined,
    querySelectorAllImpl: (sel) => sel === "ytd-comment-thread-renderer.wg-comment-filtered" ? filteredThreads : []
  });
  cmH.getStorageChanged()({ commentAllowlist: { newValue: ["cid_allow"] } }, "local");
  assert.strictEqual(t1.classList.contains("wg-comment-filtered"), false, "allowlist unfilters t1");
  filteredThreads = [t2];
  cmH.getStorageChanged()({ commentAuditMode: { newValue: false } }, "local");
  assert.ok(cfBar.dataset.wgCfSig.includes("1|0|"), "audit-mode toggle refreshes bar");
  // Standalone removal-only mutation while cfBar is still connected removes bar
  filteredThreads = [];
  cmH.getObserverCallback()([{ type: "childList", target: cfHost, addedNodes: [], removedNodes: [t2] }]);
  assert.strictEqual(cfBar.isConnected, false, "standalone removal-only mutation removes bar");
  // Hidden-tab & >500 overflow comment removal refresh bar via rescanVisiblePage()
  cfBar.isConnected = true;
  cmH.ctx.document.hidden = true;
  cmH.getObserverCallback()([{ type: "childList", target: cfHost, addedNodes: [], removedNodes: [t2] }]);
  cmH.ctx.document.hidden = false;
  (cmH.docListeners.get("visibilitychange") || []).forEach(fn => fn());
  assert.strictEqual(cfBar.isConnected, false, "hidden-tab removal refreshes bar on visibilitychange");
  cfBar.isConnected = true;
  cmH.getObserverCallback()([{ type: "childList", target: cfHost, addedNodes: Array.from({ length: 505 }, () => makeFakeEl("div")), removedNodes: [t2] }]);
  assert.strictEqual(cfBar.isConnected, false, ">500 overflow removal refreshes bar");
  console.log("✅ delegated FYP auxclick/recycled/dup, flag graphemes, and comment allowlist/audit/removal/hidden/overflow verified");
}

console.log("\nAll extension sync audit tests passed!");
