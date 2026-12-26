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
  const listeners = new Map();
  const children = [];
  const attrs = new Map(Object.entries(props.attrs || {}));
  let innerHtmlWrites = 0;
  let _innerHTML = "";
  const classes = new Set(props.classes || []);
  const el = {
    tagName: tagName.toUpperCase(),
    nodeType: 1,
    isConnected: props.isConnected !== undefined ? props.isConnected : true,
    dataset: { ...(props.dataset || {}) },
    style: { ...(props.style || {}) },
    children,
    parentElement: props.parentElement || null,
    textContent: props.textContent || "",
    title: props.title || "",
    className: "",
    classList: {
      add: (...cs) => cs.forEach(c => classes.add(c)),
      remove: (...cs) => cs.forEach(c => classes.delete(c)),
      toggle: (c, force) => (force === undefined ? (classes.has(c) ? classes.delete(c) : classes.add(c)) : (force ? classes.add(c) : classes.delete(c))),
      contains: (c) => classes.has(c)
    },
    get innerHTML() { return _innerHTML; },
    set innerHTML(v) { innerHtmlWrites++; _innerHTML = v; },
    get _innerHtmlWrites() { return innerHtmlWrites; },
    setAttribute(k, v) { attrs.set(k, String(v)); },
    getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
    hasAttribute(k) { return attrs.has(k); },
    appendChild(child) { child.parentElement = el; children.push(child); return child; },
    append(...nodes) { nodes.forEach(n => el.appendChild(n)); },
    prepend(child) { child.parentElement = el; children.unshift(child); },
    insertBefore(child, ref) {
      child.parentElement = el;
      const idx = children.indexOf(ref);
      if (idx >= 0) children.splice(idx, 0, child);
      else children.push(child);
      return child;
    },
    remove() { el.isConnected = false; },
    getBoundingClientRect: () => ({ bottom: 100, right: 400 }),
    addEventListener(type, fn, opts) {
      const cap = typeof opts === "boolean" ? opts : !!(opts && opts.capture);
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push({ fn, capture: cap });
    },
    removeEventListener(type, fn) {
      if (!listeners.has(type)) return;
      listeners.set(type, listeners.get(type).filter(l => l.fn !== fn));
    },
    getListeners: (type) => listeners.get(type) || [],
    emit(type, event = {}) {
      for (const entry of Array.from(listeners.get(type) || [])) entry.fn(event);
    },
    matches: props.matches || (() => false),
    closest: props.closest || (() => null),
    querySelector: props.querySelector || (() => null),
    querySelectorAll: props.querySelectorAll || (() => [])
  };
  if ("offsetParent" in props) el.offsetParent = props.offsetParent;
  return el;
}

function bootBackground({ fetchImpl, initialStore = {}, existingAlarm = null, tabs = [] } = {}) {
  const store = clone(initialStore) || {};
  const alarmCreates = [];
  const relayed = [];
  let onMessageListener = null;
  const ctx = {
    console: { log() {}, warn() {}, error() {} },
    setTimeout, clearTimeout, setInterval, clearInterval,
    Promise, JSON, Set, Map, Object, Array, Date, URL, TypeError, Error, Number, String,
    AbortSignal: { timeout: (ms) => ({ aborted: false, timeoutMs: ms }) },
    fetch: fetchImpl || (async () => { throw new Error("offline"); }),
    chrome: {
      storage: {
        local: {
          get: async (keys) => {
            const list = keys == null ? Object.keys(store) : (Array.isArray(keys) ? keys : [keys]);
            const out = {};
            for (const key of list) if (key in store) out[key] = clone(store[key]);
            return out;
          },
          set: async (obj) => {
            for (const [key, value] of Object.entries(obj)) store[key] = clone(value);
          }
        }
      },
      action: { setBadgeText() {}, setBadgeBackgroundColor() {} },
      alarms: {
        get: (name, cb) => { if (cb) cb(existingAlarm && existingAlarm.name === name ? existingAlarm : null); },
        create: (name, info) => alarmCreates.push({ name, info }),
        onAlarm: { addListener() {} }
      },
      runtime: {
        onStartup: { addListener() {} },
        onInstalled: { addListener() {} },
        onMessage: { addListener: (fn) => { onMessageListener = fn; } }
      },
      tabs: {
        query: (_q, cb) => cb && cb(tabs),
        sendMessage: async (tabId, msg) => { relayed.push({ tabId, msg }); }
      }
    }
  };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(bgSrc, ctx);
  return { get: (name) => vm.runInContext(name, ctx), store, alarmCreates, relayed, onMessage: () => onMessageListener };
}

function bootBridge({ origin, stored = {} }) {
  const posted = [];
  const bgMessages = [];
  let runtimeOnMessage = null;
  const winListeners = new Map();
  const ctx = {
    console: { log() {}, warn() {}, error() {} },
    URL, Set, Object, Array, String,
    setTimeout: (fn) => { fn(); return 0; },
    document: { readyState: "complete" },
    window: {
      location: { origin },
      postMessage: (msg, targetOrigin) => posted.push({ msg, targetOrigin }),
      addEventListener: (type, fn) => {
        if (!winListeners.has(type)) winListeners.set(type, []);
        winListeners.get(type).push(fn);
      }
    },
    chrome: {
      storage: { local: { get: (_keys, cb) => cb && cb(clone(stored)) } },
      runtime: {
        id: "test-ext-id",
        lastError: null,
        sendMessage: (msg, cb) => { bgMessages.push(msg); if (cb) cb({ pending: [] }); },
        onMessage: { addListener: (fn) => { runtimeOnMessage = fn; } }
      }
    }
  };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(bridgeSrc, ctx);
  return { posted, bgMessages, runtimeOnMessage: () => runtimeOnMessage, winListeners, win: ctx.window };
}

function bootContent({ locationOverrides = {}, initialStore = {}, querySelectorImpl, querySelectorAllImpl } = {}) {
  const intervals = [];
  const timeouts = [];
  const sent = [];
  const docListeners = new Map();
  let storageChangedListener = null;
  const store = clone(initialStore) || {};
  const deferredStorageGets = [];
  const headChildren = [];
  const bodyChildren = [];
  const fypObserved = [];
  let fypCallback = null;
  const windowLocation = {
    pathname: "/watch",
    search: "?v=currentvid01",
    hostname: "www.youtube.com",
    href: "https://www.youtube.com/watch?v=currentvid01",
    ...locationOverrides
  };
  let activeVideoEl = null;
  const styleEls = new Map();
  const ctx = {
    console: { log() {}, warn() {}, error() {} },
    Math, Date, JSON, Set, Map, WeakMap, WeakSet, Object, Array, Promise, Number, String, RegExp, Intl,
    URLSearchParams, URL,
    requestAnimationFrame: (fn) => { fn(); return 1; },
    setTimeout: (fn, ms) => { timeouts.push({ fn, ms }); return timeouts.length; },
    clearTimeout: () => {},
    setInterval: (fn, ms) => { intervals.push(fn); return intervals.length; },
    clearInterval: () => {},
    window: {
      location: windowLocation,
      addEventListener() {},
      removeEventListener() {},
      postMessage() {},
      open() {}
    },
    location: windowLocation,
    document: {
      hidden: false,
      visibilityState: "visible",
      title: "Fallback Title - YouTube",
      addEventListener: (type, fn) => {
        if (!docListeners.has(type)) docListeners.set(type, []);
        docListeners.get(type).push(fn);
      },
      removeEventListener() {},
      dispatchEvent() {},
      createElement: (tag) => makeFakeEl(tag),
      querySelector: (sel) => {
        if (querySelectorImpl) {
          const r = querySelectorImpl(sel);
          if (r !== undefined) return r;
        }
        if (sel === "video.html5-main-video") return activeVideoEl;
        return null;
      },
      querySelectorAll: (sel) => (querySelectorAllImpl ? querySelectorAllImpl(sel) : []),
      getElementById: (id) => styleEls.get(id) || null,
      head: { appendChild: (el) => { if (el.id) styleEls.set(el.id, el); headChildren.push(el); return el; } },
      documentElement: { classList: { toggle() {}, add() {}, remove() {} }, style: {} },
      body: {
        classList: { toggle() {}, add() {}, remove() {} },
        style: {},
        appendChild: (el) => { bodyChildren.push(el); return el; }
      }
    },
    chrome: {
      storage: {
        local: {
          get: (keys, cb) => {
            if (!cb) return;
            if (booted) cb(clone(store));
            else deferredStorageGets.push(() => cb(clone(store)));
          },
          set: (obj) => { Object.assign(store, clone(obj)); }
        },
        onChanged: { addListener: (fn) => { storageChangedListener = fn; } }
      },
      runtime: {
        lastError: null,
        sendMessage: (msg, cb) => { sent.push(msg); if (cb) cb(); },
        onMessage: { addListener() {} },
        getURL: (p) => p
      }
    },
    MutationObserver: class { observe() {} disconnect() {} },
    IntersectionObserver: class {
      constructor(cb) { fypCallback = cb; }
      observe(el) { fypObserved.push(el); }
      unobserve() {}
      disconnect() {}
    },
    Node: { ELEMENT_NODE: 1 },
    KeyboardEvent: class {}
  };
  let booted = false;
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(contentSrc, ctx);
  booted = true;
  deferredStorageGets.forEach(fn => fn());

  function makeVideoEl({ adClass = "" } = {}) {
    const listeners = new Map();
    const playerClasses = new Set(adClass ? [adClass] : []);
    return {
      duration: 100,
      currentTime: 0,
      closest: (sel) => sel === ".html5-video-player" ? { classList: { contains: (c) => playerClasses.has(c) } } : null,
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type).add(fn);
      },
      removeEventListener(type, fn) {
        if (listeners.has(type)) listeners.get(type).delete(fn);
      },
      listenerCount: (type) => (listeners.has(type) ? listeners.get(type).size : 0),
      emit(type) { for (const fn of Array.from(listeners.get(type) || [])) fn(); }
    };
  }

  return {
    ctx, intervals, timeouts, sent, store, windowLocation, bodyChildren, styleEls,
    fypObserved, getFypCallback: () => fypCallback, docListeners,
    getStorageChanged: () => storageChangedListener,
    makeVideoEl,
    setVideoEl(el) { activeVideoEl = el; },
    eval: (code) => vm.runInContext(code, ctx),
    sendSyncEvent: (action, data) => vm.runInContext(
      `sendSyncEvent(${JSON.stringify(action)}, ${JSON.stringify(data || {})})`,
      ctx
    )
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

  // Background origin lock + WG_APP_STATE sender validation & coercion
  const bg = bootBackground({
    initialStore: { wg_api_base: "http://custom.lan:9090/api" }
  });
  const isWallgardenTab = bg.get("isWallgardenTab");
  const getAllowedOrigins = bg.get("getAllowedOrigins");
  const allowed = await getAllowedOrigins();
  assert.strictEqual(isWallgardenTab({ url: "http://10.0.0.16:8007/app" }, allowed), true);
  assert.strictEqual(isWallgardenTab({ url: "http://localhost:8007/" }, allowed), true);
  assert.strictEqual(isWallgardenTab({ url: "http://custom.lan:9090/dash" }, allowed), true);
  assert.strictEqual(isWallgardenTab({ url: "http://10.0.0.16.evil.com:8007/" }, allowed), false);
  assert.strictEqual(isWallgardenTab({ url: "http://localhost:3000/" }, allowed), false);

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

  // Bridge strict origin lock + exact targetOrigin
  const blockedBridge = bootBridge({ origin: "http://localhost:3000" });
  assert.strictEqual(blockedBridge.runtimeOnMessage(), null, "bridge must exit early on non-allowed origin");
  assert.strictEqual(blockedBridge.bgMessages.length, 0);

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
      return null;
    }
  });
  const h = bootContent({
    querySelectorImpl: (sel) => {
      if (sel === "ytd-watch-flexy:not([hidden])") return watchRoot;
      if (sel === "ytd-channel-name a") return { textContent: "Hidden Homepage Channel", getAttribute: () => "/@stale" };
      return undefined;
    }
  });
  const meta = h.eval("scrapeVideoMetadata()");
  assert.strictEqual(meta.title, "Active Watch Title");
  assert.strictEqual(meta.channelName, "Active Channel");
  assert.strictEqual(meta.channelId, "@activechan");

  // YouTube Music fallback videoId + metadata
  const ytm = bootContent({
    locationOverrides: { hostname: "music.youtube.com", pathname: "/explore", search: "" },
    querySelectorImpl: (sel) => {
      if (sel.includes("ytmusic-player-bar a[href*=\"watch?v=\"]")) return { getAttribute: () => "/watch?v=ytmTrack999" };
      if (sel === "ytmusic-player-bar yt-formatted-string.title") return { textContent: "YTM Track" };
      if (sel === "ytmusic-player-bar .byline a") return { textContent: "YTM Artist", getAttribute: () => "/channel/UC123" };
      return undefined;
    }
  });
  const ytmMeta = ytm.eval("scrapeVideoMetadata()");
  assert.strictEqual(ytmMeta.id, "ytmTrack999");
  assert.strictEqual(ytmMeta.title, "YTM Track");
  assert.strictEqual(ytmMeta.channelName, "YTM Artist");
  console.log("✅ scrapeVideoMetadata scoped to active watchRoot and supports YouTube Music");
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

  // Delegated live popup click fires once and reads live text
  const menuItem = makeFakeEl("ytd-menu-service-item-renderer", { textContent: "Not interested" });
  const innerSpan = makeFakeEl("span", { closest: (s) => s.includes("ytd-menu-service-item-renderer") ? menuItem : null });
  h.eval("handleDelegatedPopupClick")(innerSpan);
  assert.strictEqual(h.sent.length, 1);
  assert.strictEqual(h.sent[0].data.action, "NOT_INTERESTED");
  assert.strictEqual(h.sent[0].data.videoId, "cardVid1234");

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
  console.log("✅ WeakMap Polymer recycling, unblock/unhide restoration, non-destructive badge, and hydrated shelf filtering verified");
}

// 10. Bug 7 & 8: wg_probed_likes decoupled from appState; cold-load list=LL scrape; exact list=LL in popup.
{
  const likeBtn = makeFakeEl("button", { attrs: { "aria-pressed": "true" } });
  const h = bootContent({
    querySelectorImpl: (sel) => sel.includes("like-button-view-model") ? likeBtn : undefined
  });
  h.eval("probeInitialWatchPageLikeState()");
  assert.strictEqual(h.sent.length, 1);
  assert.deepStrictEqual(h.store.wg_probed_likes, ["currentvid01"]);
  // Simulating a WG_APP_STATE refresh must NOT resurrect the probed like
  h.getStorageChanged()({ wg_app_state: { newValue: { playlists: [], savedVideoIds: [] } } }, "local");
  h.eval("probeInitialWatchPageLikeState()");
  assert.strictEqual(h.sent.length, 1, "WG_APP_STATE update must not re-probe already probed like");

  // Cold-load /playlist?list=LL schedules scrape; list=LLabc does not
  const ll = bootContent({ locationOverrides: { pathname: "/playlist", search: "?list=LL" } });
  assert.strictEqual(ll.eval("isLikedPlaylistPage()"), true);
  const llBad = bootContent({ locationOverrides: { pathname: "/playlist", search: "?list=LLabc" } });
  assert.strictEqual(llBad.eval("isLikedPlaylistPage()"), false);
  assert.ok(popupSrc.includes("searchParams.get('list') === 'LL'"), "popup.js must check exact searchParams list=LL");
  console.log("✅ wg_probed_likes persistence and exact list=LL checks verified");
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
  const relatedCard = makeFakeEl("yt-lockup-view-model", {
    closest: (sel) => sel === "#related" ? {} : null,
    querySelector: (sel) => sel.includes("watch?v=") ? { getAttribute: () => "/watch?v=relVid12345" } : null
  });
  const nonRelatedCard = makeFakeEl("yt-lockup-view-model", {
    closest: () => null,
    querySelector: (sel) => sel.includes("watch?v=") ? { getAttribute: () => "/watch?v=othVid12345" } : null
  });
  watchH.eval("observeFypCardElements")([relatedCard, nonRelatedCard]);
  assert.strictEqual(watchH.fypObserved.length, 1, "on /watch, FYP observes only #related cards");
  watchH.getFypCallback()([{ isIntersecting: true, intersectionRatio: 0.8, target: relatedCard }]);
  assert.strictEqual(relatedCard.getListeners("click")[0]?.capture, true, "click listener must be capture-phase");
  assert.strictEqual(relatedCard.getListeners("auxclick")[0]?.capture, true, "auxclick listener must be capture-phase");
  watchH.eval("sendSaveEvent")({ videoId: "relVid12345" });
  assert.strictEqual(watchH.eval("_seenFypCards.get('relVid12345').clicked"), true, "sendSaveEvent must mark FYP card clicked");

  // Grapheme counting for ZWJ emoji + mounted DOM comment counts
  assert.strictEqual(watchH.eval("countEmojiGraphemes('👨‍👩‍👧‍👦')"), 1, "ZWJ family emoji must count as 1 grapheme");
  assert.strictEqual(watchH.eval("countEmojiGraphemes('😂😂😂😂😂😂')"), 6);
  const cmH = bootContent({
    querySelectorAllImpl: (sel) => sel === "ytd-comment-thread-renderer.wg-comment-filtered"
      ? [{ dataset: { wgCfRule: "scam" } }, { dataset: { wgCfRule: "scam" } }, { dataset: { wgCfRule: "lowEffort" } }]
      : []
  });
  assert.deepStrictEqual(clone(cmH.eval("collectCommentFilterCounts()")), { scam: 2, lowEffort: 1 });
  console.log("✅ FYP scope/auxclick/save-terminal, emoji grapheme counting, and DOM comment counts verified");
}

console.log("\nAll extension sync audit tests passed!");
