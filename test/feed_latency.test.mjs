// Why the feed took so long: the ~10 s classifier sat on the critical path of
// every topic, and a cold start held every topic's videos until the slowest
// one answered. These pin the two fixes on the real functions.
import fs from "node:fs";
import vm from "node:vm";
import assert from "node:assert";
import { boot, plain } from "./_boot.mjs";

const items = (form, n = 4) => ({ items: Array.from({ length: n }, (_, i) => ({
  video_id: `${form}${i}`, title: `${form} video ${i}`, channel: `Ch ${form} ${i}`, channel_id: `UC${form}${i}`,
  published_at: "2021-03-06T00:00:00", duration_secs: 600, view_count: 5000 + i,
})) });
const formOf = (body) => body.sp ? "recent" : body.sort === "views" ? "proven" : body.query.length > 12 ? "depth" : "broad";

console.log("Running Feed Latency Tests...\n");

// 1. fetchVideosForTopic returns BEFORE the classifier answers; the verdict
//    later evicts NOVELTY from the pool.
{
  const { get, state, ctx } = boot();
  let resolveClassify;
  const classifyStarted = [];
  ctx.fetch = async (url, opts) => {
    if (String(url).includes("/scraper/collect")) {
      const body = JSON.parse(opts.body);
      return { ok: true, json: async () => items(formOf(body)) };
    }
    if (String(url).includes("/classify-candidates")) {
      classifyStarted.push(JSON.parse(opts.body).topic);
      return new Promise(res => { resolveClassify = () => res({ ok: true, json: async () => ({
        classifications: [{ id: "broad0", classification: "NOVELTY", reason: "lego" }] }) }); });
    }
    return { ok: true, json: async () => ({}) };
  };
  // Default: semanticFilterEnabled is off unless explicitly true
  state.settings = { useYtdlp: true, muteShorts: false };
  const defaultVideos = await get("fetchVideosForTopic")("kiln");
  assert.ok(defaultVideos.length > 0, "candidates returned with default settings");
  assert.strictEqual(classifyStarted.length, 0, "default settings must NOT spam /classify-candidates");

  // Opt-in: when semanticFilterEnabled === true, runs off the render path
  state.settings = { useYtdlp: true, muteShorts: false, semanticFilterEnabled: true };
  const t0 = Date.now();
  const videos = await get("fetchVideosForTopic")("kiln");
  assert.ok(videos.length > 0, "candidates returned");
  assert.ok(Date.now() - t0 < 2000, "did not wait for the classifier");
  assert.strictEqual(classifyStarted.length, 1, "classification was scheduled when explicitly enabled");
  state.smartFeedSuggestionPool.push(...videos);
  assert.ok(state.smartFeedSuggestionPool.some(v => v.id === "broad0"));
  resolveClassify();
  await new Promise(r => setTimeout(r, 20));
  assert.ok(!state.smartFeedSuggestionPool.some(v => v.id === "broad0"), "late NOVELTY verdict evicted from the pool");
  assert.strictEqual(videos.find(v => v.id === "broad0")._classification, "NOVELTY");
  console.log("✅ classifier runs off the render path and evicts late");
}

// 2. Late classification is bounded: with five topics queued, at most
//    LATE_CLASSIFY_CONCURRENCY calls are in flight.
{
  const { get, state, ctx } = boot();
  const inflight = [];
  ctx.fetch = async (url, opts) => {
    if (String(url).includes("/classify-candidates")) {
      return new Promise(res => inflight.push(() => res({ ok: true, json: async () => ({ classifications: [] }) })));
    }
    return { ok: true, json: async () => ({}) };
  };
  state.settings = { semanticFilterEnabled: true };
  const sched = get("scheduleLateClassification");
  for (let i = 0; i < 5; i++) sched("t" + i, [{ id: "x" + i, title: "x", channelName: "c" }]);
  await new Promise(r => setTimeout(r, 20));
  const cap = get("LATE_CLASSIFY_CONCURRENCY");
  assert.strictEqual(inflight.length, cap, `expected ${cap} in flight, got ${inflight.length}`);
  inflight.splice(0).forEach(fn => fn());
  await new Promise(r => setTimeout(r, 20));
  assert.ok(inflight.length >= 1 && inflight.length <= cap, "the queue drains as calls finish");
  inflight.splice(0).forEach(fn => fn());
  console.log("✅ late classification is queued, not fanned out");
}

// 3. The preloader absorbs each topic as it lands: the pool fills with the
//    fast topic while the slow topic is still pending.
{
  const { get, state, ctx } = boot();
  // The empty-pool cold fan fetches one broad form per topic (fast mode);
  // keep every resolver anyway, not just the last one.
  const slowResolvers = [];
  const releaseSlow = () => slowResolvers.splice(0).forEach(fn => fn());
  ctx.fetch = async (url, opts) => {
    if (String(url).includes("/scraper/collect")) {
      const body = JSON.parse(opts.body);
      if (body.query.startsWith("slow")) {
        return new Promise(res => { slowResolvers.push(() => res({ ok: true, json: async () => items("s" + formOf(body)[0]) })); });
      }
      return { ok: true, json: async () => items("f" + formOf(body)[0]) };
    }
    return { ok: true, json: async () => ({}) };
  };
  state.settings = { useYtdlp: true, semanticFilterEnabled: false };
  state.topics = [{ phrase: "fast topic", weight: 5 }, { phrase: "slow topic", weight: 5 }];
  state.smartFeedTopicsQueue = ["fast topic", "slow topic"];
  state.currentView = "settings";   // no DOM here; we watch the pool, not the grid
  const p = get("fillSmartFeedPreloadBuffer")();
  await new Promise(r => setTimeout(r, 50));
  assert.ok(state.smartFeedSuggestionPool.length > 0, "fast topic's videos are in the pool before the slow topic answers");
  assert.ok(state.smartFeedSuggestionPool.every(v => v._topic === "fast topic"));
  releaseSlow();
  await p;
  // The preloader re-arms itself every 1.5 s while the pool is under 1000;
  // stop that so the test process can exit.
  ctx.clearTimeout(get("smartFeedPreloadTimeout"));
  assert.ok(state.smartFeedSuggestionPool.some(v => v._topic === "slow topic"));
  console.log("✅ cold start fills the pool topic by topic");
}

// 4. Regression gate.
{
  const src = fs.readFileSync(new URL("../app/app.js", import.meta.url), "utf8");
  const fetchFn = src.slice(src.indexOf("async function fetchVideosForTopic"), src.indexOf("// ── Grounding gate"));
  assert.ok(!/await classifyCandidatesWithLLM\(/.test(fetchFn), "no awaited classifier inside fetchVideosForTopic");
  assert.ok(!/const results = await Promise\.all\(fetchPromises\)/.test(src), "cold start no longer waits for every topic");
  assert.ok(/isPoolEmpty\s*\?\s*COLD_START_TOPIC_FAN/.test(src), "cold-start fan-out uses the 3-topic constant");
  console.log("✅ regression gate: classifier not awaited, no all-topics barrier, fan-out 3");
}

// 5. Cold-start fan-out is 3 topics (a request-concurrency budget), not the
//    6-card row target; the preloader memo shares one promise per normalized
//    topic within 60 s and drops empty results; cards ship an mqdefault
//    placeholder plus the hqdefault upgrade URL.
{
  const { get, ctx } = boot();

  assert.strictEqual(get("COLD_START_TOPIC_FAN"), 3, "cold-start fan-out constant is 3");
  assert.strictEqual(get("SMART_FEED_BATCH_SIZE"), 6, "6 stays the row/cluster target");
  assert.strictEqual(get("PRELOAD_TOPIC_TTL_MS"), 60000, "memo TTL is 60 s");

  // -- memo: in-flight share, resolved reuse, empty results retried --
  const topicOnce = get("_preloadTopicOnce");
  const setFetch = get("(function(){ return (fn) => { fetchVideosForTopic = fn; }; })()");
  let calls = 0;
  let resolveFetch;
  setFetch(() => { calls += 1; return new Promise(res => { resolveFetch = res; }); });

  const p1 = topicOnce("Kiln Restore");
  const p2 = topicOnce("kiln restore");
  assert.strictEqual(p1, p2, "identical topics share one in-flight promise");
  assert.strictEqual(calls, 1, "only one fetch set fired for the shared topic");

  resolveFetch([{ id: "v1" }]);
  await p1;
  const p3 = topicOnce("kiln restore");
  assert.strictEqual(p3, p1, "resolved non-empty result is reused inside the TTL");
  assert.strictEqual(calls, 1, "no re-fetch inside the TTL");

  let emptyCalls = 0;
  setFetch(() => { emptyCalls += 1; return Promise.resolve([]); });
  const empty1 = topicOnce("empty topic");
  await empty1;
  const empty2 = topicOnce("empty topic");
  assert.notStrictEqual(empty2, empty1, "an empty result is not pinned for the TTL");
  await empty2;
  assert.strictEqual(emptyCalls, 2, "empty rounds re-fetch on the next round");

  // -- card html: mqdefault first, hqdefault parked in data-hq --
  const makeEl = () => {
    const el = {
      innerHTML: "", className: "", dataset: {}, style: {},
      classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
      children: [],
      appendChild(c) { el.children.push(c); return c; },
      addEventListener() {}, removeEventListener() {},
      setAttribute() {}, getAttribute() { return null; },
      querySelector() { return makeEl(); },
      querySelectorAll() { return []; },
      remove() {}, contains() { return false; },
    };
    return el;
  };
  ctx.document.createElement = () => makeEl();
  const card = get("createVideoCard")({ id: "abc123", title: "T", channelName: "C", duration: 60 });
  assert.match(card.innerHTML, /mqdefault\.jpg/, "card starts on the 320×180 mqdefault");
  assert.match(card.innerHTML, /data-hq="https:\/\/i\.ytimg\.com\/vi\/abc123\/hqdefault\.jpg"/, "card carries the hqdefault upgrade URL");
  assert.match(card.innerHTML, /width="320" height="180"/, "explicit dimensions reserve the thumbnail box");
  console.log("✅ cold-start fan-out 3, topic memo, and mqdefault/hqdefault card are pinned");
}

// 6. Fast mode: fetchVideosForTopic(topic, { fast: true }) is ONE broad
//    relevance collect (same scaled limit as the default broad form) and
//    returns mapped, ranked videos; the default stays 4 forms.
{
  const { get, state, ctx } = boot();
  const bodies = [];
  ctx.fetch = async (url, opts) => {
    if (String(url).includes("/scraper/collect")) {
      const body = JSON.parse(opts.body);
      bodies.push(body);
      return { ok: true, json: async () => items(formOf(body)) };
    }
    return { ok: true, json: async () => ({}) };
  };
  state.settings = { useYtdlp: true, semanticFilterEnabled: false, muteShorts: false };
  const fetchTopic = get("fetchVideosForTopic");
  const fastVideos = await fetchTopic("kiln", { fast: true });
  assert.strictEqual(bodies.length, 1, `fast mode makes exactly 1 collect, got ${bodies.length}`);
  assert.strictEqual(bodies[0].sort, "relevance", "fast collect is the broad relevance form");
  assert.ok(!bodies[0].sp, "fast collect carries no sp token");
  assert.strictEqual(bodies[0].query, "kiln", "fast collect queries the topic itself");
  assert.ok(fastVideos.length > 0, "fast mode returns mapped videos");
  assert.ok(fastVideos.every(v => v._form === "broad" && v.discoveryTopic === "kiln" && /^broad\d$/.test(v.id)),
    "fast videos are mapped broad rows");
  const fastLimit = bodies[0].limit;
  bodies.length = 0;
  await fetchTopic("kiln");
  assert.strictEqual(bodies.length, 4, "default fetch keeps all 4 forms");
  assert.strictEqual(bodies.find(b => formOf(b) === "broad").limit, fastLimit, "fast uses the default broad limit");
  console.log("✅ fast mode: one broad relevance collect; default stays 4 forms");
}

// 7. Memo is fast-aware: a fast-only entry never satisfies a full ask (which
//    refetches all 4 forms), while a fast ask reuses the cached full entry.
{
  const { get, state, ctx } = boot();
  let collects = 0;
  ctx.fetch = async (url, opts) => {
    if (String(url).includes("/scraper/collect")) {
      collects += 1;
      return { ok: true, json: async () => items(formOf(JSON.parse(opts.body))) };
    }
    return { ok: true, json: async () => ({}) };
  };
  state.settings = { useYtdlp: true, semanticFilterEnabled: false, muteShorts: false };
  const topicOnce = get("_preloadTopicOnce");
  const fastP = topicOnce("Kiln Wash", true);
  assert.strictEqual(topicOnce("kiln wash", true), fastP, "a second fast ask shares the fast entry");
  assert.ok((await fastP).length > 0);
  assert.strictEqual(collects, 1, "fast entry cost one collect");
  const fullP = topicOnce("kiln wash");
  assert.notStrictEqual(fullP, fastP, "a full ask is not satisfied by a fast-only entry");
  assert.ok((await fullP).length > 0);
  assert.strictEqual(collects, 5, "the full ask fetched all 4 forms");
  assert.strictEqual(topicOnce("kiln wash", true), fullP, "a fast ask reuses the cached full entry");
  assert.strictEqual(topicOnce("kiln wash"), fullP, "a full ask reuses the cached full entry");
  assert.strictEqual(collects, 5, "no refetch once the full entry is cached");
  console.log("✅ preload memo: fast-only never answers a full ask; fast reuses full");
}

// 8. Progressive first paint: the empty-pool fan fires 3 FAST fetches; each
//    topic that lands paints its card at once (one per distinct cluster)
//    while the others are pending; the next (full) round fills the row to
//    exactly 6 cards with 6 distinct clusters. A pool holding two topics of
//    one cluster paints one card for it, never two.
{
  const elements = new Map();
  const makeEl = (tag) => {
    const el = {
      tagName: tag.toUpperCase(), children: [], parentNode: null, className: "",
      style: {}, dataset: {}, _id: "", _attrs: new Map(),
      classList: { _s: new Set(), add(...c){ c.forEach(x => this._s.add(x)); }, remove(...c){ c.forEach(x => this._s.delete(x)); }, contains(c){ return this._s.has(c); } },
      get id() { return this._id; },
      set id(v) { if (this._id) elements.delete(this._id); this._id = v; if (v) elements.set(v, this); },
      get nextSibling() { if (!this.parentNode) return null; const i = this.parentNode.children.indexOf(this); return i >= 0 ? (this.parentNode.children[i + 1] || null) : null; },
      setAttribute(k, v) { this._attrs.set(k, String(v)); if (k === "id") this.id = String(v); },
      getAttribute(k) { return this._attrs.get(k) || null; },
      appendChild(c) {
        if (c && c._frag) { c.children.slice().forEach(x => this.appendChild(x)); c.children = []; return c; }
        c.parentNode = this; this.children.push(c); return c;
      },
      insertBefore(c, ref) {
        if (c && c._frag) { c.children.slice().forEach(x => this.insertBefore(x, ref)); c.children = []; return c; }
        c.parentNode = this;
        const i = this.children.indexOf(ref);
        if (i >= 0) this.children.splice(i, 0, c); else this.children.push(c);
        return c;
      },
      remove() {
        if (this.parentNode) { const i = this.parentNode.children.indexOf(this); if (i >= 0) this.parentNode.children.splice(i, 1); this.parentNode = null; }
        if (this._id && elements.get(this._id) === this) elements.delete(this._id);
      },
      querySelectorAll(sel) { return sel === ".skeleton-card" ? this.children.filter(c => /skeleton-card/.test(c.className)) : []; },
      querySelector() { return null; },
      addEventListener() {},
      set innerHTML(v) { this._html = v; },
      get innerHTML() { return this._html || ""; },
    };
    return el;
  };
  const root = makeEl("div");
  const grid = makeEl("div"); grid.id = "suggestions-grid"; root.appendChild(grid);
  const statusEl = makeEl("span"); statusEl.id = "dashboard-status-text"; root.appendChild(statusEl);
  const { get, state, ctx } = boot();
  ctx.document = {
    getElementById: id => elements.get(id) || null,
    querySelector: () => null,
    querySelectorAll: () => [],
    createElement: makeEl,
    createDocumentFragment: () => ({ _frag: true, children: [], appendChild(c) { this.children.push(c); return c; } }),
    addEventListener() {},
  };
  ctx.requestAnimationFrame = () => {};
  const now = Date.now();
  const catalog = Array.from({ length: 10 }, (_, i) => `nichealpha${i} craftbeta${i}`);
  state.settings = { useYtdlp: true, semanticFilterEnabled: false };
  state.currentView = "smart-feed";
  state.topics = catalog.map(p => ({ phrase: p, weight: 8, addedAt: now, role: "core" }));
  state.smartFeedTopicsQueue = catalog.slice();
  get("buildTopicClusterIndex")();
  const clusterOf = get("topicClusterOf");
  let vidSeq = 0;
  const makeTopicVideos = (tp) => Array.from({ length: 4 }, (_, i) => ({
    id: `pf_${vidSeq++}`, title: `${tp} tutorial partx ${vidSeq}`,
    channelName: `Maker_${vidSeq}`, channelId: `UC_${vidSeq}`,
    published: now - 30 * 86400e3, discoveryTopic: tp, _rankScore: 10 - i * 0.2,
  }));
  get("(function(){ return (fn) => { renderCard = fn; }; })()")((v, frag) => {
    const c = makeEl("div"); c.className = "video-card"; c.setAttribute("data-video-id", v.id); frag.appendChild(c);
  });
  const calls = [];
  get("(function(){ return (fn) => { fetchVideosForTopic = fn; }; })()")((tp, opts) => new Promise(res => {
    calls.push({ tp, fast: !!(opts && opts.fast === true), resolve: () => res(makeTopicVideos(tp)) });
  }));
  const settle = () => new Promise(r => setTimeout(r, 20));
  const cards = () => grid.children.filter(c => c.getAttribute("data-video-id"));
  const rowClusters = () => state.smartFeedVideos.map(v => clusterOf(v._topic || v.discoveryTopic));

  const skeletons = () => grid.children.filter(c => /skeleton-card/.test(c.className)).length;

  // initSmartFeed order: preload fan first, then the render's batch call.
  const round1 = get("fillSmartFeedPreloadBuffer")();
  assert.strictEqual(calls.length, 3, `cold fan fires 3 topics, got ${calls.length}`);
  assert.ok(calls.every(c => c.fast), "every cold-fan fetch is fast (one broad form)");
  assert.strictEqual(state.smartFeedPreloadLoading, true);
  await get("loadNextSmartFeedBatch")();
  assert.strictEqual(calls.length, 3, "empty-pool batch call adds no on-demand fetch behind the cold fan");
  assert.strictEqual(state.smartFeedLoading, false, "batch lock released so landings can paint");
  assert.strictEqual(skeletons(), 12, "skeleton row is up");

  calls[0].resolve();
  await settle();
  assert.strictEqual(state.smartFeedVideos.length, 1, "first topic landed -> one card painted while 2 topics pend");
  assert.strictEqual(cards().length, 1, "the card is in the grid");
  assert.strictEqual(skeletons(), 11, "the card replaced one skeleton");
  assert.ok(grid.children[0].getAttribute("data-video-id"), "real card sits ahead of the remaining skeletons");

  calls[1].resolve();
  await settle();
  assert.strictEqual(state.smartFeedVideos.length, 2, "second topic paints its own card");
  assert.strictEqual(new Set(rowClusters()).size, 2, "no duplicate cluster in the first row");

  calls[2].resolve();
  await round1;
  ctx.clearTimeout(get("smartFeedPreloadTimeout"));
  assert.strictEqual(state.smartFeedVideos.length, 3, "three cold topics -> three cards");
  assert.strictEqual(new Set(rowClusters()).size, 3);

  // Next round: pool is no longer empty -> full fetches, and the row fills
  // to exactly 6 as the fresh clusters land.
  const before = calls.length;
  const round2 = get("fillSmartFeedPreloadBuffer")();
  const round2Calls = calls.slice(before);
  assert.ok(round2Calls.length >= 3, `round 2 fetched ${round2Calls.length} topics`);
  assert.ok(round2Calls.every(c => !c.fast), "later rounds use full (non-fast) fetches");
  round2Calls.forEach(c => c.resolve());
  await round2;
  ctx.clearTimeout(get("smartFeedPreloadTimeout"));
  assert.strictEqual(state.smartFeedVideos.length, 6, `first row is exactly 6 cards, got ${state.smartFeedVideos.length}`);
  assert.strictEqual(cards().length, 6, "6 cards in the grid");
  assert.strictEqual(new Set(rowClusters()).size, 6, "6 distinct clusters in the first row");
  assert.strictEqual(new Set(state.smartFeedVideos.map(v => v.id)).size, 6, "no card rendered twice");
  assert.strictEqual(skeletons(), 0, "skeletons gone once the row is full");

  // Same-cluster guard: two synonym topics (one cluster) + one other topic.
  const fams = ["hip hop", "underground hip hop", "jazz fusion"];
  state.topics = fams.map(p => ({ phrase: p, weight: 5, addedAt: now }));
  get("buildTopicClusterIndex")();
  assert.strictEqual(clusterOf("hip hop"), clusterOf("underground hip hop"), "synonyms share a cluster");
  grid.children.splice(0);
  state.smartFeedVideos = [];
  state.feedMix = { shown: [] };
  state.smartFeedSuggestionPool = fams.flatMap(tp => makeTopicVideos(tp).map(v => ({ ...v, _topic: tp })));
  state.smartFeedPreloadLoading = true;   // a round is still in flight
  await get("loadNextSmartFeedBatch")();
  state.smartFeedPreloadLoading = false;
  ctx.clearTimeout(get("smartFeedPreloadTimeout"));
  assert.strictEqual(state.smartFeedVideos.length, 2, `2 clusters -> 2 cards, got ${state.smartFeedVideos.length}`);
  assert.strictEqual(new Set(rowClusters()).size, 2, "never two same-cluster cards in the first row");
  console.log("✅ progressive first paint: 3 fast topics paint as they land, row fills to 6 distinct clusters");
}

// 9. Channel sync queues behind topic fetches: syncFeeds' /scraper/collect
//    goes through withScraperSlot at priority 2, so with the gate full a
//    later priority-1 topic fetch still runs first. Liked-channel uploads and
//    grounding sit at 2 as well.
{
  const { get, state, ctx } = boot();
  const order = [];
  ctx.fetch = async (url, opts) => {
    if (String(url).includes("/scraper/collect")) {
      const body = JSON.parse(opts.body);
      order.push(body.channels ? "channel:" + body.channels[0] : "topic");
      return { ok: true, json: async () => ({ items: [] }) };
    }
    return { ok: true, json: async () => ({}) };
  };
  state.settings = { useYtdlp: true };
  state.channels = [{ id: "UCchan", name: "Chan" }];
  state.currentView = "settings";
  ctx.updateStatusText = () => {};   // no status bar / grid in this harness
  ctx.renderFeed = () => {};
  state.ontologyGraph = null;        // graph module is not loaded here
  const slot = get("withScraperSlot");
  const held = [];
  const cap = get("SCRAPER_MAX_CONCURRENT");
  for (let i = 0; i < cap; i++) slot(1, () => new Promise(r => held.push(r)));
  const sync = get("syncFeeds")();
  await new Promise(r => setTimeout(r, 10));
  assert.deepStrictEqual(order, [], "gate full: the channel collect waits for a slot");
  const topic = slot(1, () => ctx.fetch("/scraper/collect", { method: "POST", body: JSON.stringify({ query: "kiln" }) }));
  held.shift()();
  await topic;
  held.splice(0).forEach(r => r());
  await sync;
  assert.deepStrictEqual(order, ["topic", "channel:UCchan"], "priority-1 topic fetch jumps the queued channel sync");

  const src = fs.readFileSync(new URL("../app/app.js", import.meta.url), "utf8");
  const likedFn = src.slice(src.indexOf("async function fetchLikedChannelUploads"), src.indexOf("async function fetchLikedChannelUploads") + 4000);
  assert.ok(/withScraperSlot\(2,/.test(likedFn), "liked-channel uploads use scraper priority 2");
  const grounding = src.slice(src.indexOf("// One cheap relevance search per topic"), src.indexOf("// One cheap relevance search per topic") + 400);
  assert.ok(/withScraperSlot\(2,/.test(grounding), "grounding uses scraper priority 2");
  console.log("✅ channel sync, liked-channel uploads and grounding queue behind topic fetches (priority 2)");
}

// 10. Boot sync is deferred: DOMContentLoaded no longer fires syncFeeds()
//     directly; scheduleBootFeedSync waits for the first full smart-feed row
//     (or BOOT_FEED_SYNC_MAX_WAIT_MS) and syncs at once on any other view.
//     Non-critical boot fetches run after renderFeed.
{
  const src = fs.readFileSync(new URL("../app/app.js", import.meta.url), "utf8");
  const bootStart = src.indexOf("// Initialize Application");
  const bootFn = src.slice(bootStart, src.indexOf("\n});", bootStart));
  assert.ok(!/\bsyncFeeds\(\)/.test(bootFn), "boot never calls syncFeeds() directly");
  assert.ok(/scheduleBootFeedSync\(\)/.test(bootFn), "boot schedules the deferred sync");
  ["fetchWeather", "fetchGoogleApiKey", "fetchWallgardenModels", "renderSearchSuggestions"].forEach(fn =>
    assert.ok(!new RegExp(`\\b${fn}\\(`).test(bootFn), `${fn} is off the first-paint path`));
  assert.ok(bootFn.indexOf("renderFeed()") < bootFn.indexOf("setTimeout(runDeferredBootWork"), "deferred work queued after renderFeed");

  const { get, state, ctx } = boot();
  assert.strictEqual(get("BOOT_FEED_SYNC_MAX_WAIT_MS"), 5000);
  let syncs = 0;
  ctx.syncFeeds = () => { syncs += 1; };
  const tick = () => new Promise(r => setTimeout(r, get("BOOT_FEED_SYNC_POLL_MS") + 50));

  state.currentView = "subscription-feed";
  get("scheduleBootFeedSync")();
  assert.strictEqual(syncs, 1, "another view syncs at once");

  syncs = 0;
  state.currentView = "smart-feed";
  state.smartFeedVideos = [];
  get("scheduleBootFeedSync")();
  await tick();
  assert.strictEqual(syncs, 0, "an empty feed does not start channel sync");
  state.smartFeedVideos = Array.from({ length: get("SMART_FEED_BATCH_SIZE") }, (_, i) => ({ id: "v" + i }));
  await tick();
  assert.strictEqual(syncs, 1, "first full row releases the sync");

  syncs = 0;
  state.smartFeedVideos = [];
  get("scheduleBootFeedSync")();
  const realNow = vm.runInContext("Date.now", ctx);
  vm.runInContext(`Date.now = (n => () => n() + ${get("BOOT_FEED_SYNC_MAX_WAIT_MS") + 1})(Date.now)`, ctx);
  await tick();
  ctx.__realNow = realNow;
  vm.runInContext("Date.now = __realNow", ctx);
  assert.strictEqual(syncs, 1, "the bound fires the sync even with no row");
  await tick();
  assert.strictEqual(syncs, 1, "exactly one sync per schedule");
  console.log("✅ boot channel sync waits for the first row (bounded); non-critical boot work deferred");
}

// 11. ensureTopicClusterIndex: an unchanged node set returns the live map
//     without touching localStorage; a topic change still rebuilds + persists.
{
  const { get, state, ctx } = boot();
  state.topics = ["raku kiln reduction", "sourdough fermentation", "eurorack granular synth"]
    .map(p => ({ phrase: p, weight: 5 }));
  const ensure = get("ensureTopicClusterIndex");
  const first = ensure();
  const ls = ctx.localStorage;
  const io = { get: 0, set: 0 };
  const origGet = ls.getItem, origSet = ls.setItem;
  ls.getItem = k => { if (String(k).includes("topic_clusters")) io.get += 1; return origGet(k); };
  ls.setItem = (k, v) => { if (String(k).includes("topic_clusters")) io.set += 1; return origSet(k, v); };
  for (let i = 0; i < 5; i++) assert.strictEqual(ensure(), first, "same live map returned");
  assert.deepStrictEqual(io, { get: 0, set: 0 }, "no localStorage read/parse/persist on an unchanged signature");
  state.topics.push({ phrase: "mechanical watch repair", weight: 5 });
  const rebuilt = ensure();
  assert.notStrictEqual(rebuilt, first, "a topic change rebuilds");
  assert.strictEqual(rebuilt.signature, get("topicClusterSignature")());
  assert.strictEqual(io.set, 1, "the rebuild is persisted once");
  ls.getItem = origGet; ls.setItem = origSet;
  console.log("✅ cluster map hot path skips localStorage; topic change still rebuilds");
}

// 12. Fresh-profile wake: a sync pull whose mined replay brings the first
//     topics into an idle, empty Discovery feed rebuilds the cluster map ONCE,
//     starts the preload and renders; a feed with cards (or a running preload)
//     is left alone.
{
  const { get, state, ctx } = boot();
  let builds = 0, renders = 0, fills = 0;
  const realBuild = get("buildTopicClusterIndex");
  ctx.buildTopicClusterIndex = () => { builds += 1; return realBuild(); };
  ctx.renderFeed = () => { renders += 1; };
  ctx.fillSmartFeedPreloadBuffer = () => { fills += 1; return Promise.resolve(); };
  const mined = (phrases) => Object.fromEntries(phrases.map((p, i) => ["vid" + p.replace(/\W/g, "") + i,
    { t: 1000 + i, topics: [p], tiers: { [p]: "A" }, classes: { [p]: "primary" } }]));

  state.currentView = "smart-feed";
  state.exploreDripAt = Date.now();   // keep the deferred daily drip out of this test
  get("initSmartFeed")();             // fresh profile: no topics, nothing fetching
  assert.strictEqual(state.smartFeedPreloadLoading, false);
  builds = 0; fills = 0;
  get("_wgApplyRemoteFields")({ mined: mined(["raku kiln reduction", "sourdough fermentation", "eurorack granular synth"]) });
  assert.ok(state.topics.filter(t => t.weight > 0).length >= 3, "mined replay added topics");
  assert.strictEqual(builds, 1, `mined replay rebuilds the cluster map once, got ${builds}`);
  assert.ok(state.smartFeedTopicsQueue.length > 0, "topic queue is populated");
  assert.strictEqual(fills, 1, "preload started on the sync pull");
  assert.strictEqual(renders, 1, "feed rendered on the sync pull");

  // Cards already on screen: never re-rendered from a pull.
  renders = 0; fills = 0;
  const cards = [{ id: "a" }, { id: "b" }];
  state.smartFeedVideos = cards.slice();
  get("_wgApplyRemoteFields")({ mined: mined(["mechanical watch repair"]) });
  assert.strictEqual(renders, 0, "in-place feed is not re-rendered");
  assert.strictEqual(fills, 0, "no wake once cards exist");
  assert.deepStrictEqual(plain(state.smartFeedVideos), cards, "existing cards untouched");

  // A preload already in flight is not doubled.
  state.smartFeedVideos = [];
  state.smartFeedPreloadLoading = true;
  get("_wgApplyRemoteFields")({ mined: mined(["cast iron seasoning"]) });
  assert.strictEqual(renders + fills, 0, "running preload is left to paint");
  state.smartFeedPreloadLoading = false;
  console.log("✅ sync pull wakes an empty fresh-profile feed; in-place feeds are untouched");
}

console.log("\nAll feed latency tests passed.");
