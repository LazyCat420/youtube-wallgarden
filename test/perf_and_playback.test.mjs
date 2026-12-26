// Regression tests for playback performance, Watch Mode gating, loading order,
// hot-path caches, ETag 304 sync, and Chrome extension unified observer.
import fs from "node:fs";
import vm from "node:vm";
import assert from "node:assert";
import { boot } from "./_boot.mjs";
import { FakeDOMElement } from "./_dom.mjs";

const contentSrc = fs.readFileSync(new URL("../extension/scripts/content.js", import.meta.url), "utf8");

console.log("Running Performance & Playback Tests...\n");

function makeRichDoc() {
  const root = new FakeDOMElement("body");
  const ids = new Map();
  const reg = (id, tag = "div") => {
    const el = new FakeDOMElement(tag);
    el.id = id;
    ids.set(id, el);
    root.appendChild(el);
    return el;
  };
  const mainContent = new FakeDOMElement("main");
  mainContent.className = "main-content";
  const feedSection = new FakeDOMElement("section");
  feedSection.className = "feed-section";
  const videoGrid = reg("video-grid");
  feedSection.appendChild(videoGrid);
  mainContent.appendChild(feedSection);
  root.appendChild(mainContent);
  for (const [id, tag] of [
    ["dashboard-status-text", "span"], ["subscribed-count", "span"], ["blocked-count", "span"],
    ["channels-list", "ul"], ["topics-list", "ul"], ["blocked-list", "ul"],
    ["shorts-shelf", "div"], ["shorts-grid", "div"], ["empty-state", "div"],
    ["current-view-title", "h1"], ["toggle-use-ytdlp", "input"], ["toggle-mute-shorts", "input"]
  ]) reg(id, tag);

  return {
    body: root,
    documentElement: new FakeDOMElement("html"),
    head: new FakeDOMElement("head"),
    hidden: false,
    getElementById: (id) => ids.get(id) || root.querySelector("#" + id),
    querySelector: (sel) => (sel === ".feed-section" ? feedSection : (sel === ".main-content" ? mainContent : root.querySelector(sel))),
    querySelectorAll: (sel) => root.querySelectorAll(sel),
    getElementsByTagName: () => [],
    createElement: (tag) => new FakeDOMElement(tag),
    createDocumentFragment: () => ({ _frag: true, children: [], appendChild(c) { this.children.push(c); return c; } }),
    addEventListener() {}
  };
}

function bootRich({ fetchImpl } = {}) {
  const doc = makeRichDoc();
  const storage = new Map();
  let storageWrites = 0;
  const timeouts = [];
  const openCalls = [];
  const h = boot({
    document: doc,
    selfWindow: true,
    fetch: fetchImpl || (async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => "" })),
    localStorage: {
      getItem: k => (storage.has(k) ? storage.get(k) : null),
      setItem: (k, v) => { storageWrites++; storage.set(k, String(v)); },
      removeItem: k => { storageWrites++; storage.delete(k); },
    },
    setTimeout: (fn, ms) => { const id = timeouts.length + 1; timeouts.push({ id, fn, ms, cleared: false }); return id; },
    clearTimeout: (id) => { const t = timeouts.find(x => x.id === id); if (t) t.cleared = true; },
    globals: {
      addEventListener() {},
      removeEventListener() {},
      open: (u) => openCalls.push(u),
      navigator: { sendBeacon: () => true },
      location: { href: "http://10.0.0.16:8007/", origin: "http://10.0.0.16:8007", pathname: "/", search: "" },
      DOMParser: class { parseFromString() { return { querySelectorAll: () => [], querySelector: () => null }; } },
      console: { log() {}, warn() {}, error() {}, debug() {} }
    }
  });
  return { ...h, doc, storage, timeouts, openCalls, getWrites: () => storageWrites, resetWrites: () => { storageWrites = 0; } };
}

// 1. Embed-first playback + real mounted iframe reuse + detached iframe recreation
{
  const fetches = [];
  const ytCalls = { created: 0, loadVideoById: [], iframes: [] };
  const h = bootRich({ fetchImpl: async (url) => { fetches.push(String(url)); return { ok: true, status: 200, json: async () => ({ url: "https://cdn.example/v.mp4" }) }; } });
  h.ctx.YT = {
    PlayerState: { PLAYING: 1, PAUSED: 2, ENDED: 0, BUFFERING: 3 },
    Player: class {
      constructor(elId) {
        ytCalls.created++;
        this.iframe = new FakeDOMElement("iframe");
        ytCalls.iframes.push(this.iframe);
        const mount = h.doc.getElementById(elId);
        if (mount && mount.parentNode) mount.parentNode.appendChild(this.iframe);
      }
      loadVideoById(id) { ytCalls.loadVideoById.push(id); }
      destroy() { this.iframe.remove(); }
      getIframe() { return this.iframe; }
    }
  };
  h.state.settings.preferDirectStream = false;

  h.get("playVideo")({ id: "vidAAA11111", title: "First", channelName: "Chan A", channelId: "UCA" });
  await new Promise(r => setTimeout(r, 10));
  const wrapper = h.doc.querySelector(".player-wrapper-box");
  assert.strictEqual(ytCalls.created, 1);
  assert.strictEqual(wrapper.contains(ytCalls.iframes[0]), true, "first iframe is mounted inside wrapper");
  assert.strictEqual(fetches.filter(u => u.includes("/scraper/stream/")).length, 0);

 // Second video reuses mounted iframe
  h.get("playVideo")({ id: "vidBBB22222", title: "Second", channelName: "Chan B", channelId: "UCB" });
  await new Promise(r => setTimeout(r, 10));
  assert.strictEqual(ytCalls.created, 1, "mounted iframe reused without recreating YT.Player");
  assert.deepStrictEqual(ytCalls.loadVideoById, ["vidBBB22222"]);
  assert.strictEqual(wrapper.contains(ytCalls.iframes[0]), true, "reused iframe remains mounted");

 // If wrapper is cleared (detaching iframe), next play must recreate YT.Player
  wrapper.innerHTML = "";
  assert.strictEqual(wrapper.contains(ytCalls.iframes[0]), false, "clearing wrapper detaches iframe");
  h.get("playVideo")({ id: "vidCCC33333", title: "Third", channelName: "Chan C", channelId: "UCC" });
  await new Promise(r => setTimeout(r, 10));
  assert.strictEqual(ytCalls.created, 2, "detached iframe triggers YT.Player recreation");
  console.log("✅ embed-first playback, mounted iframe reuse, and detached recreation");
}

// 2. Embed error 150 -> stream fallback -> stream media error breaks loop and opens New Tab once
{
  const fetches = [];
  let capturedOnError = null;
  let playerCreated = 0;
  const h = bootRich({
    fetchImpl: async (url) => {
      fetches.push(String(url));
      if (String(url).includes("/scraper/stream/")) {
        return { ok: true, status: 200, json: async () => ({ url: "https://cdn.example/broken.mp4" }) };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    }
  });
  h.ctx.YT = {
    PlayerState: { PLAYING: 1, PAUSED: 2, ENDED: 0 },
    Player: class {
      constructor(_elId, opts) { playerCreated++; capturedOnError = opts.events.onError; }
      loadVideoById() {}
      destroy() {}
    }
  };
  h.get("playVideo")({ id: "vidERR15000", title: "Restricted", channelName: "Chan R", channelId: "UCR" });
  await new Promise(r => setTimeout(r, 10));
  capturedOnError({ data: 150 });
  await new Promise(r => setTimeout(r, 10));
  assert.ok(fetches.some(u => u.includes("/scraper/stream/vidERR15000")), "error 150 falls back to stream proxy");

 // Trigger HTML5 <video> playback error -> must NOT loop back to embed; must hit New Tab fallback once
  const vidEl = h.doc.querySelector("video");
  assert.ok(vidEl, "stream fallback mounted <video>");
  vidEl.dispatchEvent({ type: "error" });
  await new Promise(r => setTimeout(r, 10));
  assert.strictEqual(playerCreated, 1, "stream error after embed failure must not recreate embed loop");
  assert.strictEqual(h.openCalls.length, 1, "falls through to terminal New Tab fallback once");
  console.log("✅ embed 150 -> stream fallback -> media error breaks retry loop");
}

// 3. Rapid playVideo seq cancellation keeps fast <video> URL even when stale response resolves with valid url,
// and double-clicking the same loading video does NOT cancel its own request
{
  let resolveSlow;
  let slowAborted = false;
  let sameAborted = false;
  const h = bootRich({
    fetchImpl: (url, opts) => {
      if (String(url).includes("vidSAME0000")) {
        if (opts && opts.signal) opts.signal.addEventListener("abort", () => { sameAborted = true; });
        return new Promise(() => {});
      }
      if (String(url).includes("vidSLOW1111")) {
        if (opts && opts.signal) opts.signal.addEventListener("abort", () => { slowAborted = true; });
        return new Promise(res => { resolveSlow = res; });
      }
      return Promise.resolve({ ok: true, status: 200, json: async () => ({ url: "https://cdn.example/fast.mp4" }) });
    }
  });
  h.state.settings.preferDirectStream = true;
  h.get("playVideo")({ id: "vidSAME0000", title: "Same", channelName: "C", channelId: "U0" });
  h.get("playVideo")({ id: "vidSAME0000", title: "Same", channelName: "C", channelId: "U0" });
  assert.strictEqual(sameAborted, false, "reselecting the same loading video must not abort its own request");

  h.get("playVideo")({ id: "vidSLOW1111", title: "Slow", channelName: "C", channelId: "U1" });
  h.get("playVideo")({ id: "vidFAST2222", title: "Fast", channelName: "C", channelId: "U2" });
  assert.strictEqual(slowAborted, true, "superseded stream fetch aborted");
  await new Promise(r => setTimeout(r, 10));
 // Resolve stale slow response with a VALID url -> must NOT overwrite fast video
  resolveSlow({ ok: true, status: 200, json: async () => ({ url: "https://cdn.example/stale.mp4" }) });
  await new Promise(r => setTimeout(r, 10));
  const mountedVideo = h.doc.querySelector("video");
  assert.ok(mountedVideo && mountedVideo.src === "https://cdn.example/fast.mp4", "rendered <video> keeps fast URL");
  console.log("✅ rapid playVideo() preserves fast stream URL and same-video reselect does not self-abort");
}

// 4. Sidebar Like/Subscribe do not re-invoke playVideo or renderFeed; addToQueue blocks active direct stream
{
  const h = bootRich();
  const inlinePlayer = h.get("ensureInlinePlayer")();
  h.get("playVideo = () => { globalThis.__playCalls = (globalThis.__playCalls || 0) + 1; }");
  h.get("renderFeed = () => { globalThis.__rfCalls = (globalThis.__rfCalls || 0) + 1; }");
  const vid = { id: "vidSIDE1234", title: "Side Video", channelName: "Chan Side", channelId: "UCSIDE", discoveryTopic: "rust" };
  h.state.currentlyPlayingId = vid.id;
  inlinePlayer.classList.remove("hidden");
  h.get("renderPlayerSidebar")(inlinePlayer, vid);
  inlinePlayer.querySelector(".sidebar-btn-like").click();
  inlinePlayer.querySelector(".sidebar-btn-subscribe").click();
  assert.strictEqual(h.ctx.__playCalls || 0, 0);
  assert.strictEqual(h.ctx.__rfCalls || 0, 0);
  assert.strictEqual(h.state.videoRatings["vidSIDE1234"], 5);
  assert.strictEqual(h.get("isChannelSubscribed")("UCSIDE", "Chan Side"), true);

 // addToQueue rejects currently playing direct-stream video (even with window.ytPlayer = null)
  h.ctx.ytPlayer = null;
  h.get("addToQueue")(vid, false);
  assert.strictEqual(h.state.queue.length, 0, "cannot queue currently playing direct-stream video");
  console.log("✅ sidebar decoupling and direct-stream addToQueue guard");
}

// 5. Watch Mode gating, fresh boot sync skip vs stale control, and failed syncFeeds preserves lastSync
{
  const h = bootRich({ fetchImpl: async () => ({ ok: false, status: 500, text: async () => "err" }) });
  h.state.currentView = "smart-feed";
  h.state.currentlyPlayingId = "vidWATCH123";
  h.state.isVideoPlaying = true;
  h.state.isMiniplayer = false;
  assert.strictEqual(h.get("isWatchModePlaying")(), true);
  h.state.isMiniplayer = true;
  assert.strictEqual(h.get("isWatchModePlaying")(), false);

  h.state.isMiniplayer = false;
  const tBefore = h.timeouts.length;
  h.get("armSmartFeedPreloadRetry")();
  assert.strictEqual(h.timeouts.length, tBefore);
  assert.strictEqual(h.get("_deferredPreloadPending"), true);
  h.state.isVideoPlaying = false;
  h.get("onPlaybackInactive")();
  assert.strictEqual(h.get("_deferredPreloadPending"), false);
  assert.ok(h.timeouts.length > tBefore);

 // Fresh cache with ready view skips syncFeeds (and schedules no boot timer)
  h.state.currentView = "subscription-feed";
  h.state.channels = [{ id: "UC1", name: "C1" }];
  h.state.cache = { videos: {}, lastSync: Date.now() - 5 * 60e3 };
  h.get("syncFeeds = () => { globalThis.__syncCalls = (globalThis.__syncCalls || 0) + 1; }");
  const timersBeforeFresh = h.timeouts.length;
  h.get("scheduleBootFeedSync")();
  assert.strictEqual(h.ctx.__syncCalls || 0, 0, "fresh cache skips syncFeeds");
  assert.strictEqual(h.timeouts.length, timersBeforeFresh, "fresh cache schedules no boot sync timer");

 // Stale cache control DOES call syncFeeds immediately on ready view
  h.state.cache.lastSync = Date.now() - 45 * 60e3;
  h.get("scheduleBootFeedSync")();
  assert.strictEqual(h.ctx.__syncCalls, 1, "stale cache triggers syncFeeds");

 // Failed syncFeeds (real function) must NOT advance lastSync
  const hFail = bootRich({ fetchImpl: async () => ({ ok: false, status: 502, text: async () => "" }) });
  hFail.state.channels = [{ id: "UC_FAIL", name: "Fail Chan" }];
  hFail.state.cache = { videos: {}, lastSync: 12345 };
  await hFail.get("syncFeeds")();
  assert.strictEqual(hFail.state.cache.lastSync, 12345, "failed syncFeeds preserves prior lastSync");
  console.log("✅ Watch Mode gating, fresh/stale boot sync control, and failed syncFeeds lastSync preservation");
}

// 6. Hot-path caches: middle-entry topic weight edit, middle-entry channel ID update, ID-aware subscribe/block,
// replenishSmartFeed rejected-facet filter, and appendStreamedDiscoverVideo subscription dedupe
{
  const h = bootRich();
  const { get, state } = h;
  state.topics = [
    { phrase: "alpha", weight: 5 },
    { phrase: "middle topic", weight: 5 },
    { phrase: "omega", weight: 5 }
  ];
  const s1 = get("getScoreAndMatches")({ title: "A middle topic deep dive" }).score;
  state.topics[1].weight = -10;
  const s2 = get("getScoreAndMatches")({ title: "A middle topic deep dive" }).score;
  assert.ok(s2 < s1, "editing a middle topic's weight immediately affects getScoreAndMatches");

 // Middle-entry blocked channel ID update invalidates index
  state.blockedChannels = [
    { id: "UC_A", name: "A" },
    { id: "", name: "MidChan" },
    { id: "UC_Z", name: "Z" }
  ];
  assert.strictEqual(get("isChannelBlocked")("UC_MID", "Renamed"), false);
  state.blockedChannels[1].id = "UC_MID";
  get("saveBlocked")();
  assert.strictEqual(get("isChannelBlocked")("UC_MID", "Renamed"), true, "middle-entry block ID update invalidates cache");

 // ID-aware subscription prevents same-name channel from unsubscribing a different channel ID
  state.channels = [{ id: "UC_ONE", name: "SameName" }];
  get("saveChannels")();
  assert.strictEqual(get("isChannelSubscribed")("UC_TWO", "SameName"), false, "different channel ID with same name is not subscribed");
  const addedSub = get("toggleChannelSubscription")("UC_TWO", "SameName");
  assert.strictEqual(addedSub, true);
  assert.strictEqual(state.channels.length, 2, "subscribing to second same-name channel keeps first subscription");

 // appendStreamedDiscoverVideo skips already displayed subscription video ID
  get("_displayedSearchVideoIds = new Set(['subVid1'])");
  const beforeDrops = get("_searchDrops.length");
  get("appendStreamedDiscoverVideo")({ id: "subVid1", title: "Already In Subs", channelName: "C", channelId: "UC1" }, "test");
  assert.strictEqual(get("_searchDrops.length"), beforeDrops + 1, "duplicate subscription video dropped during stream append");
  console.log("✅ middle-entry cache invalidation, ID-aware subscribe, and search stream dedupe");
}

// 7. pullRemoteState sends If-None-Match, short-circuits 304, and switchProfile resets ETag validator
{
  const sentHeaders = [];
  let callNum = 0;
  const h = bootRich({
    fetchImpl: async (url, opts) => {
      if (String(url).includes("/sync/")) {
        callNum++;
        sentHeaders.push((opts && opts.headers) || {});
        if (callNum === 1 || !(opts && opts.headers && opts.headers["If-None-Match"])) {
          return {
            ok: true, status: 200,
            headers: { get: (k) => (k.toLowerCase() === "etag" ? '"2026-12-25T00:00:00Z"' : null) },
            json: async () => ({ fields: {}, updatedAt: "2026-12-25T00:00:00Z" })
          };
        }
        return { ok: false, status: 304, headers: { get: () => '"2026-12-25T00:00:00Z"' } };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    }
  });
  await h.get("pullRemoteState")();
  h.resetWrites();
  await h.get("pullRemoteState")();
  assert.strictEqual(sentHeaders[1]["If-None-Match"], '"2026-12-25T00:00:00Z"');
  assert.strictEqual(h.getWrites(), 0, "304 performs zero localStorage writes");

 // Profile switch clears ETag validator so next pull does not send outgoing profile's ETag
  h.state.profiles = ["default", "work"];
  h.get("switchProfile")("work");
  await new Promise(r => setTimeout(r, 10));
  assert.strictEqual(sentHeaders[sentHeaders.length - 1]["If-None-Match"], undefined, "profile switch resets If-None-Match validator");
  console.log("✅ ETag 304 short-circuit and profile-switch validator reset");
}

// 8. Chrome extension unified observer skips player/chat/self mutations and keeps comments eligible on Shorts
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
      location: { href: "https://www.youtube.com/shorts/abc12345678", pathname: "/shorts/abc12345678", search: "" },
      querySelector: () => null,
      querySelectorAll: () => [],
      getElementById: () => null,
      createElement: () => ({ style: {}, classList: { add() {}, remove() {}, contains: () => false }, appendChild() {}, addEventListener() {}, setAttribute() {} }),
      addEventListener() {}
    },
    location: { href: "https://www.youtube.com/shorts/abc12345678", pathname: "/shorts/abc12345678", search: "" },
    MutationObserver: class { constructor(cb) { observerCount++; observerCb = cb; } observe() {} disconnect() {} },
    IntersectionObserver: class { observe() {} unobserve() {} disconnect() {} },
    chrome: {
      storage: {
        local: { get: (_k, cb) => queueMicrotask(() => cb && cb({ filterComments: true })), set() {} },
        onChanged: { addListener() {} }
      },
      runtime: { sendMessage() {}, onMessage: { addListener() {} }, lastError: null }
    },
    console: { log() {}, warn() {}, error() {} },
    setTimeout: () => { scheduledWork++; return 1; },
    clearTimeout() {},
    setInterval: () => 1,
    clearInterval() {},
    requestAnimationFrame: () => { scheduledWork++; return 1; },
    URL, URLSearchParams, Date, Set, Map, Object, Array, Promise
  };
  ctx.window = ctx;
  ctx.window.addEventListener = () => {};
  vm.createContext(ctx);
  vm.runInContext(contentSrc, ctx);
  await new Promise(r => setTimeout(r, 10));

  assert.strictEqual(observerCount, 1);
  const before = scheduledWork;
  const playerTarget = { nodeType: 1, closest: (sel) => (sel.includes(".html5-video-player") ? {} : null) };
  const selfBtnTarget = { nodeType: 1, closest: (sel) => (sel.includes(".wg-save-wrap") ? {} : null) };
  observerCb([{ target: playerTarget, addedNodes: [] }, { target: selfBtnTarget, addedNodes: [] }]);
  assert.strictEqual(scheduledWork, before, "player and extension-owned button mutations do not schedule work");
 // Non-player mutations on /shorts with filterComments=true schedule maintenance
  const commentTarget = { nodeType: 1, closest: () => null };
  observerCb([{ target: commentTarget, addedNodes: [{ nodeType: 1 }] }]);
  assert.ok(scheduledWork > before, "non-player mutations on /shorts with filterComments=true schedule maintenance");

 // FYP card without video link is NOT marked wgFypObserved until link mounts
  ctx.location.pathname = "/";
  if (ctx.document.location) ctx.document.location.pathname = "/";
  const shellCard = { dataset: {}, querySelector: () => null };
  ctx.observeFypCardElements([shellCard]);
  assert.strictEqual(shellCard.dataset.wgFypObserved, undefined, "linkless card shell not prematurely marked observed");
  const populatedCard = { dataset: {}, querySelector: () => ({ getAttribute: () => "/watch?v=dQw4w9WgXcQ" }) };
  ctx.observeFypCardElements([populatedCard]);
  assert.strictEqual(populatedCard.dataset.wgFypObserved, "true", "populated card marked observed");
  console.log("✅ extension unified MutationObserver skips player/self mutations, covers Shorts comments, and defers linkless FYP cards");
}

// 9. Additional Playback/sync regression checks: API load failure fallback , late onError after close ,
// markVideoWatched push , failed merge validator safety , same-name multi-ID block ,
// extension rating delegation , and replenishSmartFeed rejected-facet gate 
{
 // loadYouTubeApi script onerror clears ytApiPromise and falls back to stream proxy
  const fetches = [];
  const h = bootRich({
    fetchImpl: async (url) => {
      fetches.push(String(url));
      return { ok: true, status: 200, json: async () => ({ url: "https://cdn.example/api-fallback.mp4" }) };
    }
  });
  h.get("playVideo")({ id: "vidAPIERR01", title: "API Err", channelName: "C", channelId: "UC1" });
  const scriptEl = h.doc.head.children.find(c => c.tagName === "SCRIPT");
  assert.ok(scriptEl && typeof scriptEl.onerror === "function", "iframe_api script has onerror handler");
  scriptEl.onerror();
  await new Promise(r => setTimeout(r, 15));
  assert.strictEqual(h.get("ytApiPromise"), null, "ytApiPromise cleared after load failure");
  assert.ok(fetches.some(u => u.includes("/scraper/stream/vidAPIERR01")), "API load failure falls back to direct stream");

 // late YT.Player onError after closePlayer does NOT open New Tab
  let lateErr = null;
  const h4 = bootRich();
  h4.ctx.YT = {
    PlayerState: { PLAYING: 1, PAUSED: 2, ENDED: 0 },
    Player: class { constructor(_id, opts) { lateErr = opts.events.onError; } destroy() {} }
  };
  h4.get("playVideo")({ id: "vidCLOSE001", title: "Close Test", channelName: "C", channelId: "UC1" });
  await new Promise(r => setTimeout(r, 10));
  h4.get("closePlayer")();
  lateErr({ data: 150 });
  await new Promise(r => setTimeout(r, 10));
  assert.strictEqual(h4.openCalls.length, 0, "late onError after closePlayer does not open New Tab");

 // markVideoWatched schedules a debounced remote push
  const tBeforeWatch = h4.timeouts.length;
  h4.get("markVideoWatched")("vidWATCH999");
  assert.ok(h4.timeouts.length > tBeforeWatch, "markVideoWatched schedules remote push");

 // failed merge does NOT commit _lastRemoteSyncUpdatedAt
  const h7 = bootRich({
    fetchImpl: async () => ({
      ok: true, status: 200,
      json: async () => ({ fields: { ratings: { a: { r: 5, t: 1 } } }, updatedAt: "2026-12-25T99:00:00Z" })
    })
  });
  h7.get("_wgApplyRemoteFields = () => { throw new Error('quota exceeded'); }");
  await h7.get("pullRemoteState")();
  assert.strictEqual(h7.get("_lastRemoteSyncUpdatedAt"), null, "failed merge must not commit validator");

 // blocking two distinct channel IDs with the same name blocks both
  assert.strictEqual(h4.get("blockChannelByInfo")("UC_DUP_1", "Shared Name"), true);
  assert.strictEqual(h4.get("blockChannelByInfo")("UC_DUP_2", "Shared Name"), true, "second distinct ID with same name is also blocked");
  assert.strictEqual(h4.get("isChannelBlocked")("UC_DUP_2", "Shared Name"), true);

 // extension DISLIKE / UNDISLIKE delegates to applyVideoRating
  h4.get("handleExtensionSyncEvent")({ action: "DISLIKE", videoId: "vidEXT01", title: "Ext", channelName: "ExtCh", channelId: "UCEXT" });
  assert.strictEqual(h4.state.videoRatings["vidEXT01"], -5);
  h4.get("handleExtensionSyncEvent")({ action: "UNDISLIKE", videoId: "vidEXT01", title: "Ext", channelName: "ExtCh", channelId: "UCEXT" });
  assert.strictEqual(h4.state.videoRatings["vidEXT01"], undefined);

 // replenishSmartFeed drops rejected-facet candidates via isSmartFeedCardAllowed
  h4.state.rejectedFacets = { forbiddenfacet: { t: Date.now() } };
  h4.state.smartFeedVideos = [];
  h4.state.smartFeedSuggestionPool = [
    { id: "vidBADFACET", title: "A ForbiddenFacet video", channelName: "C1", _topic: "craft", _rankScore: 10 },
    { id: "vidGOODFACET", title: "A Clean Pottery video", channelName: "C2", _topic: "pottery", _rankScore: 10 }
  ];
  await h4.get("replenishSmartFeed")(2, false);
  assert.ok(!h4.state.smartFeedVideos.some(v => v.id === "vidBADFACET"), "replenishSmartFeed drops rejected-facet candidate");

 // (reused player stale video event), (discarded <video> error), (failed API script removed),
 // (retry after quota failure), (subscribe persists lastSync=0), (>120 search cap)
  let reusedStateCb = null;
  const hR2 = bootRich({
    fetchImpl: async (url) => {
      if (String(url).includes("/scraper/stream/")) return { ok: true, status: 200, json: async () => ({ url: "https://cdn.example/s.mp4" }) };
      return { ok: true, status: 200, json: async () => ({ fields: { ratings: { vidRetry: { r: 5, t: 500 } } }, updatedAt: "2026-12-25T10:00:00Z" }) };
    }
  });
 // discarded <video> firing error after embed fallback starts does NOT open New Tab
  hR2.state.settings.preferDirectStream = true;
  hR2.get("playVideo")({ id: "vidSTREAM1", title: "S1", channelName: "C", channelId: "UC1" });
  await new Promise(r => setTimeout(r, 10));
  const oldVideoEl = hR2.doc.querySelector("video");
  assert.ok(oldVideoEl, "direct stream mounted");
  hR2.ctx.YT = {
    PlayerState: { PLAYING: 1, PAUSED: 2, ENDED: 0 },
    Player: class {
      constructor(elId, opts) {
        reusedStateCb = opts.events.onStateChange;
        this.iframe = new FakeDOMElement("iframe");
        const mount = hR2.doc.getElementById(elId);
        if (mount && mount.parentNode) mount.parentNode.appendChild(this.iframe);
      }
      getIframe() { return this.iframe; }
      getVideoData() { return { video_id: "vidOLD_STALE" }; }
      loadVideoById() {}
      destroy() {}
    }
  };
  oldVideoEl.dispatchEvent({ type: "error" }); // triggers embed fallback
  await new Promise(r => setTimeout(r, 10));
  oldVideoEl.dispatchEvent({ type: "error" }); // late error from discarded <video> must be ignored
  await new Promise(r => setTimeout(r, 10));
  assert.strictEqual(hR2.openCalls.length, 0, "discarded native video error after embed fallback does not trigger terminal popup");

 // disable direct stream so second play truly reuses mounted YT.Player via loadVideoById
  let reusedLoadCalls = 0;
  let reportedVid = "vidOLD_STALE";
  hR2.ctx.ytPlayer.loadVideoById = () => { reusedLoadCalls++; };
  hR2.ctx.ytPlayer.getVideoData = () => ({ video_id: reportedVid });
  hR2.state.settings.preferDirectStream = false;
  hR2.get("playVideo")({ id: "vidNEW_REUSED", title: "New", channelName: "C", channelId: "UC1" });
  await new Promise(r => setTimeout(r, 10));
  assert.strictEqual(reusedLoadCalls, 1, "reused mounted YT.Player via loadVideoById");
  reusedStateCb({ data: 0, target: hR2.ctx.ytPlayer });
  assert.strictEqual(hR2.state.currentlyPlayingId, "vidNEW_REUSED", "stale ENDED for old video_id ignored on reused player");
 // Positive control: ENDED for current video_id closes player
  reportedVid = "vidNEW_REUSED";
  reusedStateCb({ data: 0, target: hR2.ctx.ytPlayer });
  assert.strictEqual(hR2.state.currentlyPlayingId, null, "current ENDED closes idle queue player");

 // failed iframe_api script is removed from DOM so retry injects a new script
  assert.strictEqual(h.doc.head.children.filter(c => c.tagName === "SCRIPT").length, 0, "failed iframe_api script removed from head");

 // subscribing persists lastSync=0 and fetchChannelFeedOnDemand caches into state.cache.videos
  hR2.state.cache = { videos: {}, lastSync: Date.now() };
  hR2.get("toggleChannelSubscription")("UC_FRESH_SUB", "Fresh Sub");
  const persistedCache = JSON.parse(hR2.storage.get("wallgarden_default_cache") || "{}");
  assert.strictEqual(persistedCache.lastSync, 0, "subscribing persists lastSync=0 to storage");
  hR2.state.tempChannelFeeds = { UC_FRESH_SUB: { name: "Fresh Sub", videos: [{ id: "vF1", title: "Fresh", channelName: "Fresh Sub", channelId: "UC_FRESH_SUB", duration: 200 }] } };
  let onDemandCalls = 0;
  hR2.get("fetchChannelFeedOnDemand = () => { globalThis.__odCalls = (globalThis.__odCalls || 0) + 1; }");
  hR2.get("renderCard = () => {}");
  hR2.state.currentView = "channel_UC_FRESH_SUB";
  hR2.get("renderChannelDetailView")(hR2.doc.getElementById("video-grid"), hR2.doc.getElementById("shorts-shelf"), hR2.doc.getElementById("shorts-grid"), hR2.doc.getElementById("empty-state"));
  onDemandCalls = hR2.ctx.__odCalls || 0;
  assert.strictEqual(onDemandCalls, 0, "newly subscribed channel uses tempChannelFeeds without infinite refetch loop");

 // quota throw on liked_videos leaves rating_states unpersisted so reload+retry recovers
  let failOnce = true;
  const origSetItem = hR2.ctx.localStorage.setItem;
  hR2.ctx.localStorage.setItem = (k, v) => {
    if (failOnce && k.includes("liked_videos")) { failOnce = false; throw new Error("QuotaExceededError"); }
    return origSetItem(k, v);
  };
  await hR2.get("pullRemoteState")();
  assert.strictEqual(hR2.state.ratingStates["vidRetry"], undefined, "failed derived write rolls back ratingStates");
  assert.strictEqual(hR2.storage.get("wallgarden_default_rating_states"), undefined, "rating_states not persisted before derived writes succeed");
  await hR2.get("pullRemoteState")();
  assert.strictEqual(hR2.state.videoRatings["vidRetry"], 5, "retry after quota recovery applies rating");

 // late fetchChannelFeedOnDemand does NOT overwrite richer cache populated by full sync
  const hR4 = bootRich({
    fetchImpl: async () => ({
      ok: true, status: 200,
      text: async () => "<feed><title>Chan</title><entry><id>yt:video:rss1</id><title>RSS</title></entry></feed>"
    })
  });
  hR4.state.channels = [{ id: "UC_SYNCED", name: "Chan" }];
  hR4.get("saveChannels")();
  hR4.state.cache = { videos: { UC_SYNCED: [{ id: "full1", title: "Full 1" }, { id: "full2", title: "Full 2" }] }, lastSync: Date.now() };
  hR4.get("navigateToChannel = () => {}");
  await hR4.get("fetchChannelFeedOnDemand")("UC_SYNCED", "Chan");
  assert.strictEqual(hR4.state.cache.videos["UC_SYNCED"].length, 2, "late on-demand response preserves completed full sync cache");

 // search displays up to 120 sub cards; public result matching sub #124 survives rerender
  hR2.get("renderCard = () => {}");
  hR2.state.currentView = "search_craft";
  hR2.state.cache.videos = {
    UC1: Array.from({ length: 125 }, (_, i) => ({ id: "subC" + i, title: "craft video " + i, channelName: "C1", channelId: "UC1", duration: 300 }))
  };
  hR2.get("sessionTopicSearchCache['craft'] = [{ id: 'subC124', title: 'craft video 124', channelName: 'C1', channelId: 'UC1', duration: 300 }]");
  hR2.get("renderSearchView")(hR2.doc.getElementById("video-grid"), hR2.doc.getElementById("shorts-shelf"), hR2.doc.getElementById("shorts-grid"), hR2.doc.getElementById("empty-state"));
  assert.strictEqual(hR2.get("_displayedSearchVideoIds.has('subC0')"), true, "rendered sub card #0 tracked");
  assert.strictEqual(hR2.get("_displayedSearchVideoIds.has('subC124')"), true, "public result matching unrendered sub #124 survives rerender");
  console.log("✅ Round 1, Round 2 & Round 3 regression checks passed");
}

// 10. Playback state reset on switch/failure & unsafe stream URL rejection
{
  const h = bootRich({
    fetchImpl: async (url) => {
      if (String(url).includes("/scraper/stream/")) {
        return { ok: true, status: 200, json: async () => ({ url: "javascript:alert(1)" }) };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    }
  });
  h.state.settings.preferDirectStream = true;
  h.state.isVideoPlaying = true;
  let inactiveCalls = 0;
  const origInactive = h.get("onPlaybackInactive");
  h.ctx.onPlaybackInactive = () => { inactiveCalls++; return origInactive(); };
  h.get("playVideo")({ id: "vidUNSAFE01", title: "Unsafe", channelName: "C", channelId: "UC1" });
  assert.strictEqual(h.state.isVideoPlaying, false, "switching video resets isVideoPlaying to false");
  await new Promise(r => setTimeout(r, 20));
  assert.strictEqual(h.doc.querySelector("video"), null, "javascript: stream URL must be rejected");
  const scriptEl = h.doc.head.children.find(c => c.tagName === "SCRIPT");
  if (scriptEl && typeof scriptEl.onerror === "function") scriptEl.onerror();
  await new Promise(r => setTimeout(r, 20));
  assert.ok(inactiveCalls >= 1, "terminal playback failure invokes onPlaybackInactive()");
  console.log("✅ playVideo resets isVideoPlaying, rejects unsafe stream URLs, and calls onPlaybackInactive on failure");
}

console.log("\nAll Performance & Playback tests passed.");
