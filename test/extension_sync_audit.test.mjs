// Regression tests for extension sync envelope/queue and watch-observer identity.
import fs from "node:fs";
import vm from "node:vm";
import assert from "node:assert";

const bgSrc = fs.readFileSync(new URL("../extension/scripts/background.js", import.meta.url), "utf8");
const contentSrc = fs.readFileSync(new URL("../extension/scripts/content.js", import.meta.url), "utf8");

function clone(value) {
  return value === undefined ? undefined : JSON.parse(JSON.stringify(value));
}

function bootBackground({ fetchImpl }) {
  const store = {};
  const ctx = {
    console: { log() {}, warn() {}, error() {} },
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    Promise,
    JSON,
    Set,
    Map,
    Object,
    Array,
    Date,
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
      alarms: { create() {}, onAlarm: { addListener() {} } },
      runtime: {
        onStartup: { addListener() {} },
        onInstalled: { addListener() {} },
        onMessage: { addListener() {} }
      },
      tabs: { query: (_q, cb) => cb && cb([]), sendMessage: async () => {} }
    }
  };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(bgSrc, ctx);
  return { get: (name) => vm.runInContext(name, ctx), store };
}

function bootContent() {
  const intervals = [];
  const sent = [];
  const windowLocation = {
    pathname: "/watch",
    search: "?v=currentvid01",
    hostname: "www.youtube.com",
    href: "https://www.youtube.com/watch?v=currentvid01"
  };
  let activeVideoEl = null;
  const ctx = {
    console: { log() {}, warn() {}, error() {} },
    Math, Date, JSON, Set, Map, Object, Array, Promise, Number, String, RegExp,
    URLSearchParams,
    setTimeout: () => 0,
    clearTimeout: () => {},
    setInterval: (fn) => { intervals.push(fn); return intervals.length; },
    clearInterval: () => {},
    window: {
      location: windowLocation,
      addEventListener() {},
      removeEventListener() {},
      postMessage() {}
    },
    location: windowLocation,
    document: {
      addEventListener() {},
      removeEventListener() {},
      querySelector: (sel) => sel === "video.html5-main-video" ? activeVideoEl : null,
      querySelectorAll: () => [],
      getElementById: () => null,
      documentElement: { classList: { toggle() {}, add() {}, remove() {} }, style: {} },
      body: { classList: { toggle() {}, add() {}, remove() {} }, style: {} }
    },
    chrome: {
      storage: { local: { get() {}, set() {} }, onChanged: { addListener() {} } },
      runtime: {
        lastError: null,
        sendMessage: (msg, cb) => {
          sent.push(msg);
          if (cb) cb();
        },
        onMessage: { addListener() {} },
        getURL: (p) => p
      }
    },
    MutationObserver: class { observe() {} disconnect() {} },
    IntersectionObserver: class { observe() {} unobserve() {} disconnect() {} },
    Node: { ELEMENT_NODE: 1 },
    KeyboardEvent: class {}
  };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(contentSrc, ctx);

  function makeVideoEl() {
    const listeners = new Map();
    return {
      duration: 100,
      currentTime: 0,
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type).add(fn);
      },
      removeEventListener(type, fn) {
        if (listeners.has(type)) listeners.get(type).delete(fn);
      },
      listenerCount(type) {
        return listeners.has(type) ? listeners.get(type).size : 0;
      },
      emit(type) {
        for (const fn of Array.from(listeners.get(type) || [])) fn();
      }
    };
  }

  return {
    ctx,
    intervals,
    sent,
    windowLocation,
    makeVideoEl,
    setVideoEl(el) { activeVideoEl = el; },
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
  assert.deepStrictEqual(
    pending.map(ev => ev.items[0].videoId).sort(),
    ["batchVidA", "batchVidB"]
  );
  console.log("✅ distinct batches stay queued while delivery fails");
}

// 2. Batch envelopes omit the watch-page videoId; replaced video listeners detach.
{
  const h = bootContent();
  const oldEl = h.makeVideoEl();
  const newEl = h.makeVideoEl();
  h.setVideoEl(oldEl);
  h.intervals[0]();
  assert.strictEqual(oldEl.listenerCount("ended"), 1);

  // Replace the player and navigate to a new video.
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
  const watched = h.sent[h.sent.length - 1];
  assert.strictEqual(watched.data.action, "WATCHED");
  assert.strictEqual(watched.data.videoId, "newvid002");
  newEl.emit("ended");
  assert.strictEqual(h.sent.length, before + 1, "watch completion syncs once per video");

  h.sendSyncEvent("FYP_AVOID_BATCH", { items: [{ videoId: "fyp1" }] });
  const batch = h.sent[h.sent.length - 1].data;
  assert.strictEqual(batch.action, "FYP_AVOID_BATCH");
  assert.ok(!("videoId" in batch), "batch envelopes must not inherit the page videoId");
  console.log("✅ replaced players detach and batch envelopes omit page videoId");
}

// 3. Reused video element keeps the old identity until loadeddata confirms new media.
{
  const h = bootContent();
  const el = h.makeVideoEl();
  h.setVideoEl(el);
  h.intervals[0]();
  assert.strictEqual(el.listenerCount("ended"), 1);

  h.windowLocation.search = "?v=nextvid003";
  h.intervals[0](); // URL changed, same <video> element, no loadeddata yet
  el.emit("ended"); // completion of the previous media
  assert.strictEqual(h.sent.length, 0, "old media completion must not be attributed to the new URL");

  el.emit("loadeddata"); // new media confirmed
  el.emit("ended");
  assert.strictEqual(h.sent.length, 1);
  assert.strictEqual(h.sent[0].data.action, "WATCHED");
  assert.strictEqual(h.sent[0].data.videoId, "nextvid003");
  console.log("✅ reused video element waits for loadeddata before re-attributing completion");
}

console.log("\nAll extension sync audit tests passed!");
