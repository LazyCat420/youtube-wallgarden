// Regression tests for playback performance, Watch Mode gating, loading order,
// hot-path caches, ETag 304 sync, and Chrome extension unified observer.
import fs from "node:fs";
import vm from "node:vm";
import assert from "node:assert";
import { boot } from "./_boot.mjs";

const appSrc = fs.readFileSync(new URL("../app/app.js", import.meta.url), "utf8");
const contentSrc = fs.readFileSync(new URL("../extension/scripts/content.js", import.meta.url), "utf8");

console.log("Running Performance & Playback Tests...\n");

class MiniEl {
  constructor(tag = "div") {
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.parentNode = null;
    this._id = "";
    this.style = {};
    this.dataset = {};
    this.textContent = "";
    this._innerHTML = "";
    this._attrs = new Map();
    this.listeners = new Map();
    this.classList = {
      _s: new Set(),
      add(...c) { c.forEach(x => this._s.add(x)); },
      remove(...c) { c.forEach(x => this._s.delete(x)); },
      toggle(c, force) {
        if (force === undefined) {
          if (this._s.has(c)) this._s.delete(c); else this._s.add(c);
        } else if (force) this._s.add(c); else this._s.delete(c);
      },
      contains(c) { return this._s.has(c); }
    };
  }
  get id() { return this._id; }
  set id(v) { this._id = v; this._attrs.set("id", String(v)); }
  setAttribute(k, v) { this._attrs.set(k, String(v)); if (k === "id") this._id = String(v); if (k === "class") this.className = String(v); }
  getAttribute(k) { return this._attrs.has(k) ? this._attrs.get(k) : null; }
  removeAttribute(k) { this._attrs.delete(k); }
  get className() { return Array.from(this.classList._s).join(" "); }
  set className(v) {
    this.classList._s.clear();
    if (v) String(v).split(/\s+/).filter(Boolean).forEach(c => this.classList._s.add(c));
  }
  get innerHTML() { return this._innerHTML; }
  set innerHTML(v) {
    this._innerHTML = String(v);
    this.children = [];
    const re = /<([a-z0-9-]+)([^>]*)>/gi;
    let m;
    while ((m = re.exec(this._innerHTML)) !== null) {
      const tag = m[1].toLowerCase();
      if (["svg", "path", "circle", "polyline", "line", "rect", "polygon", "br"].includes(tag)) continue;
      const attrs = m[2] || "";
      const c = new MiniEl(tag);
      const idm = attrs.match(/id=["']([^"']+)["']/);
      if (idm) c.id = idm[1];
      const clm = attrs.match(/class=["']([^"']+)["']/);
      if (clm) c.className = clm[1];
      const vdm = attrs.match(/data-video-id=["']([^"']+)["']/);
      if (vdm) c.dataset.videoId = vdm[1];
      this.appendChild(c);
    }
  }
  appendChild(c) {
    if (c && c._frag) {
      c.children.slice().forEach(x => this.appendChild(x));
      c.children = [];
      return c;
    }
    c.parentNode = this;
    this.children.push(c);
    return c;
  }
  insertBefore(c, ref) {
    c.parentNode = this;
    const i = this.children.indexOf(ref);
    if (i >= 0) this.children.splice(i, 0, c); else this.children.push(c);
    return c;
  }
  remove() {
    if (this.parentNode) {
      const i = this.parentNode.children.indexOf(this);
      if (i >= 0) this.parentNode.children.splice(i, 1);
      this.parentNode = null;
    }
  }
  addEventListener(ev, fn) {
    if (!this.listeners.has(ev)) this.listeners.set(ev, []);
    this.listeners.get(ev).push(fn);
  }
  dispatchEvent(ev) {
    const fns = this.listeners.get(ev.type) || [];
    for (const fn of fns) fn(ev);
  }
  click() {
    this.dispatchEvent({ type: "click", stopPropagation() {}, preventDefault() {} });
  }
  querySelector(sel) {
    return this.querySelectorAll(sel)[0] || null;
  }
  querySelectorAll(sel) {
    const out = [];
    const visit = (n) => {
      for (const c of n.children) {
        if (matches(c, sel)) out.push(c);
        visit(c);
      }
    };
    visit(this);
    return out;
  }
  get firstElementChild() { return this.children[0] || null; }
  focus() {}
  play() { return Promise.resolve(); }
  pause() {}
  load() {}
  scrollTo() {}
  scrollIntoView() {}
}

function matches(el, sel) {
  if (sel.startsWith("#")) return el.id === sel.slice(1);
  if (sel.startsWith(".")) return el.classList.contains(sel.slice(1));
  const m = sel.match(/^([a-z0-9-]+)?(\.[a-z0-9_-]+)?(?:\[data-video-id="([^"]+)"\])?$/i);
  if (m) {
    if (m[1] && el.tagName !== m[1].toUpperCase()) return false;
    if (m[2] && !el.classList.contains(m[2].slice(1))) return false;
    if (m[3] && el.dataset.videoId !== m[3]) return false;
    return Boolean(m[1] || m[2] || m[3]);
  }
  return false;
}

function makeRichDoc() {
  const root = new MiniEl("body");
  const ids = new Map();
  const reg = (id, tag = "div") => {
    const el = new MiniEl(tag);
    el.id = id;
    ids.set(id, el);
    root.appendChild(el);
    return el;
  };
  const feedSection = new MiniEl("section");
  feedSection.className = "feed-section";
  const videoGrid = reg("video-grid");
  feedSection.appendChild(videoGrid);
  root.appendChild(feedSection);
  reg("dashboard-status-text", "span");
  reg("subscribed-count", "span");
  reg("blocked-count", "span");
  reg("channels-list", "ul");
  reg("topics-list", "ul");
  reg("blocked-list", "ul");
  reg("player-modal-title", "h3");
  reg("player-modal-channel", "span");
  reg("player-modal-container");
  reg("player-modal-sidebar");
  reg("player-modal");

  const doc = {
    body: root,
    documentElement: new MiniEl("html"),
    hidden: false,
    getElementById(id) {
      return ids.get(id) || root.querySelector("#" + id);
    },
    querySelector(sel) {
      if (sel === ".feed-section") return feedSection;
      return root.querySelector(sel);
    },
    querySelectorAll(sel) {
      return root.querySelectorAll(sel);
    },
    getElementsByTagName() { return []; },
    createElement(tag) { return new MiniEl(tag); },
    createDocumentFragment() {
      return { _frag: true, children: [], appendChild(c) { this.children.push(c); return c; } };
    },
    addEventListener() {},
    head: new MiniEl("head"),
    scripts: []
  };
  return { doc, ids, feedSection, videoGrid };
}

function bootRich({ fetchImpl } = {}) {
  const { doc, ids, feedSection, videoGrid } = makeRichDoc();
  const storage = new Map();
  let storageWrites = 0;
  const localStorage = {
    getItem: k => (storage.has(k) ? storage.get(k) : null),
    setItem: (k, v) => { storageWrites++; storage.set(k, String(v)); },
    removeItem: k => { storageWrites++; storage.delete(k); },
    clear: () => { storage.clear(); },
    key: i => Array.from(storage.keys())[i] || null,
    get length() { return storage.size; }
  };
  const timeouts = [];
  const intervals = [];
  const ctx = {
    window: null,
    self: null,
    document: doc,
    localStorage,
    fetch: fetchImpl || (async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => "" })),
    AbortController,
    URL,
    URLSearchParams,
    setTimeout: (fn, ms) => { const id = timeouts.length + 1; timeouts.push({ id, fn, ms, cleared: false }); return id; },
    clearTimeout: (id) => { const t = timeouts.find(x => x.id === id); if (t) t.cleared = true; },
    setInterval: (fn, ms) => { const id = intervals.length + 1; intervals.push({ id, fn, ms, cleared: false }); return id; },
    clearInterval: (id) => { const t = intervals.find(x => x.id === id); if (t) t.cleared = true; },
    requestAnimationFrame: (fn) => { fn(); return 1; },
    requestIdleCallback: (fn) => { fn({ didTimeout: false, timeRemaining: () => 50 }); return 1; },
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    performance: { now: () => Date.now() },
    navigator: { sendBeacon: () => true },
    console: { log() {}, warn() {}, error() {}, debug() {} },
    history: { pushState() {}, replaceState() {} },
    location: { href: "http://10.0.0.16:8007/", origin: "http://10.0.0.16:8007", pathname: "/", search: "" },
    addEventListener() {},
    removeEventListener() {},
    open() {},
    DOMParser: class { parseFromString() { return { querySelectorAll: () => [], querySelector: () => null }; } }
  };
  ctx.window = ctx;
  ctx.self = ctx;
  vm.createContext(ctx);
  vm.runInContext(appSrc, ctx);
  const get = (expr) => vm.runInContext(expr, ctx);
  return { ctx, doc, ids, feedSection, videoGrid, storage, getWrites: () => storageWrites, resetWrites: () => { storageWrites = 0; }, timeouts, intervals, get, state: get("state") };
}

// 1. Embed-first playback + YT.Player iframe reuse via loadVideoById (no /scraper/stream/ by default)
{
  const fetches = [];
  const ytCalls = { created: 0, loadVideoById: [], destroy: 0, lastOpts: null };
  const h = bootRich({
    fetchImpl: async (url) => {
      fetches.push(String(url));
      return { ok: true, status: 200, json: async () => ({ stream_url: "https://example.com/v.mp4" }) };
    }
  });
  h.ctx.YT = {
    PlayerState: { PLAYING: 1, PAUSED: 2, ENDED: 0, BUFFERING: 3 },
    Player: class {
      constructor(elId, opts) {
        ytCalls.created++;
        ytCalls.lastOpts = opts;
        this.elId = elId;
        this.iframe = new MiniEl("iframe");
        const mount = h.doc.getElementById(elId);
        if (mount && mount.parentNode) mount.parentNode.appendChild(this.iframe);
      }
      loadVideoById(id) { ytCalls.loadVideoById.push(id); }
      playVideo() {}
      pauseVideo() {}
      destroy() { ytCalls.destroy++; }
      getIframe() { return this.iframe; }
    }
  };
  h.state.settings.preferDirectStream = false;

  h.get("playVideo")({ id: "vidAAA11111", title: "First Video", channelName: "Chan A", channelId: "UCA" });
  await new Promise(r => setTimeout(r, 10));
  assert.strictEqual(ytCalls.created, 1, "first play creates one YT.Player");
  assert.strictEqual(fetches.filter(u => u.includes("/scraper/stream/")).length, 0, "embed-first must not hit /scraper/stream/");

  // Second video reuses existing ytPlayer via loadVideoById
  h.get("playVideo")({ id: "vidBBB22222", title: "Second Video", channelName: "Chan B", channelId: "UCB" });
  await new Promise(r => setTimeout(r, 10));
  assert.strictEqual(ytCalls.created, 1, "second play must reuse existing YT.Player without recreating iframe");
  assert.deepStrictEqual(ytCalls.loadVideoById, ["vidBBB22222"], "second play calls loadVideoById");
  console.log("✅ embed-first playback + YT.Player loadVideoById reuse");
}

// 2. Embed restriction error (101/150/152) falls back to /scraper/stream/, and preferDirectStream uses stream immediately
{
  const fetches = [];
  let capturedOnError = null;
  const h = bootRich({
    fetchImpl: async (url) => {
      fetches.push(String(url));
      if (String(url).includes("/scraper/stream/")) {
        return { ok: true, status: 200, json: async () => ({ url: "https://cdn.example/video.mp4", stream_url: "https://cdn.example/video.mp4" }) };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    }
  });
  h.ctx.YT = {
    PlayerState: { PLAYING: 1, PAUSED: 2, ENDED: 0 },
    Player: class {
      constructor(_elId, opts) { capturedOnError = opts.events.onError; }
      loadVideoById() {}
      destroy() {}
    }
  };
  h.state.settings.preferDirectStream = false;
  h.get("playVideo")({ id: "vidERR15000", title: "Restricted", channelName: "Chan R", channelId: "UCR" });
  await new Promise(r => setTimeout(r, 10));
  assert.strictEqual(typeof capturedOnError, "function", "onError handler registered");
  capturedOnError({ data: 150 });
  await new Promise(r => setTimeout(r, 10));
  assert.ok(fetches.some(u => u.includes("/scraper/stream/vidERR15000")), "error 150 falls back to /scraper/stream/");

  // Direct stream preference
  fetches.length = 0;
  h.state.settings.preferDirectStream = true;
  h.get("playVideo")({ id: "vidDIR99999", title: "Direct", channelName: "Chan D", channelId: "UCD" });
  await new Promise(r => setTimeout(r, 10));
  assert.ok(fetches.some(u => u.includes("/scraper/stream/vidDIR99999")), "preferDirectStream=true hits /scraper/stream/ immediately");
  console.log("✅ 101/150/152 embed fallback and preferDirectStream toggle");
}

// 3. Rapid playVideo() seq cancellation prevents stale stream response from clobbering newer video
{
  let resolveFirst;
  let abortedFirst = false;
  const h = bootRich({
    fetchImpl: (url, opts) => {
      if (String(url).includes("vidSLOW1111")) {
        if (opts && opts.signal) opts.signal.addEventListener("abort", () => { abortedFirst = true; });
        return new Promise(res => { resolveFirst = res; });
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => ({ url: "https://cdn.example/fast.mp4" }) });
    }
  });
  h.state.settings.preferDirectStream = true;
  h.get("playVideo")({ id: "vidSLOW1111", title: "Slow", channelName: "Chan", channelId: "UC1" });
  h.get("playVideo")({ id: "vidFAST2222", title: "Fast", channelName: "Chan", channelId: "UC2" });
  assert.strictEqual(abortedFirst, true, "superseded stream fetch must be aborted");
  if (resolveFirst) resolveFirst({ ok: true, status: 200, json: async () => ({ stream_url: "https://cdn.example/stale.mp4" }) });
  await new Promise(r => setTimeout(r, 10));
  assert.strictEqual(h.state.currentlyPlayingId, "vidFAST2222", "active video stays on newer selection");
  console.log("✅ rapid playVideo() cancels superseded stream fetch");
}

// 4. Sidebar rating/subscribe actions do NOT re-invoke playVideo() or renderFeed()
{
  const h = bootRich();
  let playCalls = 0;
  let renderFeedCalls = 0;
  const inlinePlayer = h.get("ensureInlinePlayer")();
  h.get("playVideo = () => { globalThis.__playCalls = (globalThis.__playCalls || 0) + 1; }");
  h.get("renderFeed = () => { globalThis.__rfCalls = (globalThis.__rfCalls || 0) + 1; }");
  const vid = { id: "vidSIDE1234", title: "Side Video", channelName: "Chan Side", channelId: "UCSIDE", discoveryTopic: "rust" };
  h.state.currentlyPlayingId = vid.id;
  h.get("renderPlayerSidebar")(inlinePlayer, vid);
  const likeBtn = inlinePlayer.querySelector(".sidebar-btn-like");
  const subBtn = inlinePlayer.querySelector(".sidebar-btn-subscribe");
  assert.ok(likeBtn && subBtn, "sidebar like and subscribe buttons rendered");
  likeBtn.click();
  subBtn.click();
  playCalls = h.ctx.__playCalls || 0;
  renderFeedCalls = h.ctx.__rfCalls || 0;
  assert.strictEqual(playCalls, 0, "sidebar actions must not re-call playVideo()");
  assert.strictEqual(renderFeedCalls, 0, "sidebar actions must not re-call renderFeed()");
  assert.strictEqual(h.state.videoRatings["vidSIDE1234"], 5, "like applied");
  assert.strictEqual(h.get("isChannelSubscribed")("UCSIDE", "Chan Side"), true, "subscribe applied");
  console.log("✅ sidebar Like/Subscribe do not re-invoke playVideo() or renderFeed()");
}

// 5. Watch Mode gating vs Miniplayer Mode + fresh boot sync skip (<30m)
{
  const h = bootRich();
  h.state.currentlyPlayingId = "vidWATCH123";
  h.state.isVideoPlaying = true;
  h.state.isMiniplayer = false;
  assert.strictEqual(h.get("isWatchModePlaying")(), true, "Watch Mode playing returns true");

  h.state.isMiniplayer = true;
  assert.strictEqual(h.get("isWatchModePlaying")(), false, "Miniplayer Mode returns false");

  // armSmartFeedPreloadRetry defers in Watch Mode and arms in Miniplayer Mode
  h.state.currentView = "smart-feed";
  h.state.isMiniplayer = false;
  const tBefore = h.timeouts.length;
  h.get("armSmartFeedPreloadRetry")();
  assert.strictEqual(h.timeouts.length, tBefore, "Watch Mode defers preload retry timer");
  assert.strictEqual(h.get("_deferredPreloadPending"), true, "preload marked deferred by playback");

  h.state.isVideoPlaying = false;
  h.get("onPlaybackInactive")();
  assert.strictEqual(h.get("_deferredPreloadPending"), false, "onPlaybackInactive clears deferred flag");
  assert.ok(h.timeouts.length > tBefore, "onPlaybackInactive resumes deferred preload timer");

  // scheduleBootFeedSync skips when cache.lastSync is fresh (< 30m)
  h.state.channels = [{ id: "UC1", name: "C1" }];
  h.state.cache = { videos: {}, lastSync: Date.now() - 5 * 60e3 };
  let syncCalls = 0;
  h.get("syncFeeds = () => { globalThis.__syncCalls = (globalThis.__syncCalls || 0) + 1; }");
  h.get("scheduleBootFeedSync")();
  assert.strictEqual(h.ctx.__syncCalls || 0, 0, "fresh cache (<30m) skips auto-boot syncFeeds");
  console.log("✅ Watch Mode gating, Miniplayer exception, and fresh <30m boot sync skip");
}

// 6. Cold-start ensureSmartFeedGrid does not wipe already mounted #suggestions-grid
{
  const h = bootRich();
  const grid1 = h.get("ensureSmartFeedGrid")();
  const marker = h.doc.createElement("div");
  marker.id = "existing-card-marker";
  grid1.appendChild(marker);
  const grid2 = h.get("ensureSmartFeedGrid")();
  assert.strictEqual(grid1, grid2, "ensureSmartFeedGrid returns the same #suggestions-grid instance");
  assert.ok(grid2.querySelector("#existing-card-marker"), "existing children preserved without double-render wipe");
  console.log("✅ cold-start ensureSmartFeedGrid preserves mounted grid");
}

// 7. Hot-path caches: isRejectedByFacet, isChannelBlocked, isChannelSubscribed, buildTopicLikeCounts
{
  const { get, state } = boot();
  state.rejectedFacets = { clickbait: { t: Date.now() } };
  assert.strictEqual(get("isRejectedByFacet")("Wild Clickbait Title"), "clickbait");
  state.rejectedFacets.drama = { t: Date.now() };
  assert.strictEqual(get("isRejectedByFacet")("Breaking Drama Update"), "drama", "regex cache invalidates on new facet");

  state.blockedChannels = [{ id: "UC_BAD", name: "Bad Chan" }];
  assert.strictEqual(get("isChannelBlocked")("UC_BAD", "Other"), true);
  state.blockedChannels.push({ id: "UC_BAD2", name: "Bad Two" });
  assert.strictEqual(get("isChannelBlocked")("", "bad two"), true, "blocked channel cache invalidates on mutation");

  state.channels = [{ id: "UC_SUB", name: "Good Chan" }];
  assert.strictEqual(get("isChannelSubscribed")("UC_SUB", ""), true);
  state.channels.push({ id: "UC_SUB2", name: "Good Two" });
  assert.strictEqual(get("isChannelSubscribed")("", "good two"), true, "subscribed channel cache invalidates on mutation");

  state.ratingStates = { v1: { r: 5, t: Date.now(), v: { discoveryTopic: "rust" } } };
  const c1 = get("buildTopicLikeCounts")();
  assert.strictEqual(c1["rust"], 1);
  state.ratingStates.v2 = { r: 5, t: Date.now(), v: { discoveryTopic: "rust" } };
  get("invalidateLikedChannelCache")();
  const c2 = get("buildTopicLikeCounts")();
  assert.strictEqual(c2["rust"], 2, "topic like counts cache invalidates via invalidateLikedChannelCache()");
  console.log("✅ hot-path caches invalidate accurately on mutation");
}

// 8. pullRemoteState() sends If-None-Match and short-circuits 304 with zero localStorage writes
{
  const sentHeaders = [];
  let callNum = 0;
  const h = bootRich({
    fetchImpl: async (url, opts) => {
      if (String(url).includes("/sync/")) {
        callNum++;
        sentHeaders.push((opts && opts.headers) || {});
        if (callNum === 1) {
          return {
            ok: true,
            status: 200,
            headers: { get: (k) => (k.toLowerCase() === "etag" ? '"2026-12-25T00:00:00Z"' : null) },
            json: async () => ({ fields: {}, updatedAt: "2026-12-25T00:00:00Z" })
          };
        }
        return {
          ok: false,
          status: 304,
          headers: { get: (k) => (k.toLowerCase() === "etag" ? '"2026-12-25T00:00:00Z"' : null) }
        };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    }
  });
  await h.get("pullRemoteState")();
  h.resetWrites();
  await h.get("pullRemoteState")();
  assert.strictEqual(sentHeaders[1]["If-None-Match"], '"2026-12-25T00:00:00Z"', "second pull sends If-None-Match");
  assert.strictEqual(h.getWrites(), 0, "304 Not Modified performs zero localStorage writes");
  console.log("✅ pullRemoteState() sends If-None-Match and short-circuits 304");
}

// 9. Chrome extension unified MutationObserver skips player & live-chat mutations
{
  let observerCb = null;
  let observerCount = 0;
  let scheduledWork = 0;
  const ctx = {
    window: null,
    Node: { ELEMENT_NODE: 1 },
    document: {
      readyState: "complete",
      body: { tagName: "BODY" },
      documentElement: { appendChild() {}, classList: { add() {}, remove() {}, toggle() {}, contains: () => false } },
      head: { appendChild() {} },
      location: { href: "https://www.youtube.com/watch?v=abc12345678", pathname: "/watch", search: "?v=abc12345678" },
      querySelector: () => null,
      querySelectorAll: () => [],
      getElementById: () => null,
      createElement: () => ({ style: {}, classList: { add() {}, remove() {}, contains: () => false }, appendChild() {}, addEventListener() {}, setAttribute() {} }),
      addEventListener() {}
    },
    location: { href: "https://www.youtube.com/watch?v=abc12345678", pathname: "/watch", search: "?v=abc12345678" },
    MutationObserver: class {
      constructor(cb) { observerCount++; observerCb = cb; }
      observe() {}
      disconnect() {}
    },
    IntersectionObserver: class { observe() {} unobserve() {} disconnect() {} },
    chrome: {
      storage: {
        local: { get: (_k, cb) => queueMicrotask(() => cb && cb({})), set() {} },
        onChanged: { addListener() {} }
      },
      runtime: { sendMessage() {}, onMessage: { addListener() {} }, lastError: null }
    },
    console: { log() {}, warn() {}, error() {} },
    setTimeout: (fn) => { scheduledWork++; return 1; },
    clearTimeout() {},
    setInterval: () => 1,
    clearInterval() {},
    requestAnimationFrame: (fn) => { scheduledWork++; return 1; },
    URL,
    URLSearchParams,
    Date,
    Set,
    Map,
    Object,
    Array,
    Promise
  };
  ctx.window = ctx;
  ctx.window.addEventListener = () => {};
  vm.createContext(ctx);
  vm.runInContext(contentSrc, ctx);
  await new Promise(r => setTimeout(r, 10));

  assert.strictEqual(observerCount, 1, "extension registers a single unified MutationObserver");
  const before = scheduledWork;
  const playerTarget = { nodeType: 1, closest: (sel) => (sel.includes(".html5-video-player") ? {} : null) };
  const chatTarget = { nodeType: 1, closest: (sel) => (sel.includes("yt-live-chat-app") ? {} : null) };
  observerCb([{ target: playerTarget, addedNodes: [] }, { target: chatTarget, addedNodes: [] }]);
  assert.strictEqual(scheduledWork, before, "mutations inside video player / live chat do not schedule DOM work");
  const feedTarget = { nodeType: 1, closest: () => null };
  observerCb([{ target: feedTarget, addedNodes: [{ nodeType: 1 }] }]);
  assert.ok(scheduledWork > before, "non-player feed mutations schedule observer work");
  console.log("✅ extension unified MutationObserver skips player & live-chat mutations");
}

console.log("\nAll Performance & Playback tests passed.");
