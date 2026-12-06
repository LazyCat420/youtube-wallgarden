// Cold start gate (6 clusters), fallback cluster cap 1, preload zero-impression seat.
import assert from "node:assert";
import { boot, plain } from "./_boot.mjs";

const DAY = 86400e3;
const now = Date.now();
const eq = { recent: 0.25, mid: 0.25, classic: 0.25, vintage: 0.25 };
console.log("Running Cold-start / Fallback Tests...\n");
const clusterOf = p => { const m = /^(c\d+)/.exec(p); return m ? m[1] : "solo:" + p; };
let seq = 0;
const mk = (c, over = {}) => ({ id: "v" + seq, title: "title " + (seq++) + " " + c, channelName: "Ch" + (seq % 5),
  published: now - 30 * DAY, _topic: c + " t" + (seq % 4), _rankScore: 10, ...over });

// 1. canRenderFirstBatch: needs >=6 distinct clusters (one per card of a 6-card batch).
{
  const { get, state } = boot();
  const fams = ["hip hop", "jazz fusion", "raised bed gardening", "kiln building", "sourdough baking", "blues guitar"];
  state.topics = [...fams, "underground hip hop", "southern hip hop"].map(p => ({ phrase: p, weight: 5, addedAt: now }));
  get("buildTopicClusterIndex")();
  const v = (t) => ({ id: "x" + seq++, _topic: t });
  const syn = [v("hip hop"), v("underground hip hop"), v("southern hip hop")];
  assert.strictEqual(get("distinctClusterCount")(syn), 1, "3 synonym labels are 1 cluster");
  assert.strictEqual(get("canRenderFirstBatch")(syn), false, "1 cluster");
  for (let k = 2; k <= 5; k++) {
    const pool = [...syn, ...fams.slice(1, k).map(v)];
    assert.strictEqual(get("distinctClusterCount")(pool), k);
    assert.strictEqual(get("canRenderFirstBatch")(pool), false, k + " clusters must not render");
  }
  const six = [...syn, ...fams.slice(1).map(v)];
  assert.strictEqual(get("distinctClusterCount")(six), 6);
  assert.strictEqual(get("canRenderFirstBatch")(six), true, "6 clusters");
  assert.strictEqual(get("canRenderFirstBatch")([]), false);
  console.log("✅ canRenderFirstBatch false for 1-5 clusters, true for 6");
}

// 2. Fallback compose (per-topic, cluster cap 1): one cluster renders <=1, not 8.
{
  const { get } = boot();
  const pool = Array.from({ length: 20 }, () => mk("c0"));
  const { slate } = plain(get("composeSlate")(pool, 1, {
    now, targetEra: eq, caps: { channel: 2, topic: Infinity, cluster: 1 }, exploreSlots: 0, clusterOf,
  }));
  assert.ok(slate.length <= 1, "fallback renders <=1, got " + slate.length);
  assert.ok(slate.length >= 1);
  console.log("✅ fallback single-cluster compose capped at 1");
}

// 3. Preload round includes a zero-impression cluster and <=2 topics per cluster.
{
  const { get, state } = boot();
  const phrases = ["hip hop", "underground hip hop", "southern hip hop", "jazz fusion"];
  state.topics = phrases.map(p => ({ phrase: p, weight: 6, addedAt: now, role: "core" }));
  state.topicSignals = {};
  ["hip hop", "underground hip hop", "southern hip hop"].forEach(p => { state.topicSignals[p] = { t: now, c: { cA: { imp: 4 } }, f: {} }; });
  state.smartFeedTopicsQueue = phrases.slice();
  state.smartFeedSuggestionPool = [];
  get("buildTopicClusterIndex")();
  const fetched = [];
  const vmAssign = get("(function(){ return (fn) => { fetchVideosForTopic = fn; }; })()");
  vmAssign(async (t) => { fetched.push(t); return []; });
  await get("fillSmartFeedPreloadBuffer")();
  await new Promise(r => setTimeout(r, 50));
  assert.ok(fetched.length >= 1, "round fetched topics");
  assert.ok(fetched.includes("jazz fusion"), "round must include the zero-impression cluster, fetched " + JSON.stringify(fetched));
  const of = get("topicClusterOf");
  const perCluster = {}; fetched.forEach(t => { perCluster[of(t)] = (perCluster[of(t)] || 0) + 1; });
  assert.ok(Math.max(...Object.values(perCluster)) <= 2, "<=2 topics per cluster per round");
  console.log("✅ preload round includes a zero-impression cluster");
}

// 4. Dependency-chain cold start: 7 clusters in pool out of 24-topic catalog.
//    Batch 1 paints 6 distinct cards; Batch 2 pauses on smartFeedAwaitingDiversity
//    instead of emitting gap6 FIFO repeats; once preloader delivers fresh clusters,
//    Rows 2 and 3 yield 18/18 distinct topics across all 3 rows.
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
        c.parentNode = this;
        const i = this.children.indexOf(ref);
        if (i >= 0) this.children.splice(i, 0, c); else this.children.push(c);
        return c;
      },
      remove() {
        if (this.parentNode) { const i = this.parentNode.children.indexOf(this); if (i >= 0) this.parentNode.children.splice(i, 1); this.parentNode = null; }
        if (this._id && elements.get(this._id) === this) elements.delete(this._id);
      },
      querySelectorAll() { return []; },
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
  const catalog = Array.from({ length: 24 }, (_, i) => `nichealpha${i} craftbeta${i}`);
  state.currentView = "smart-feed";
  state.topics = catalog.map(p => ({ phrase: p, weight: 8, addedAt: now, role: "core" }));
  state.feedMix = { shown: [] };
  state.smartFeedVideos = [];
  state.smartFeedTopicsQueue = catalog.slice(7);
  get("buildTopicClusterIndex")();
  let vidSeq = 0;
  const makeTopicVideos = (tp) => Array.from({ length: 4 }, (_, i) => ({
    id: `cs_${vidSeq++}`, title: `${tp} tutorial partx ${vidSeq}`,
    channelName: `Maker_${vidSeq}`, channelId: `UC_${vidSeq}`,
    published: now - 30 * DAY, _topic: tp, discoveryTopic: tp, _rankScore: 10 - i * 0.2,
    crawledAt: now,
  }));
  // Seed only 7 topics (reproducing the screenshot's pool shape).
  state.smartFeedSuggestionPool = catalog.slice(0, 7).flatMap(makeTopicVideos);
  const renderCardNoop = get("(function(){ return (fn) => { renderCard = fn; }; })()");
  renderCardNoop((v, frag) => { const c = makeEl("div"); c.setAttribute("data-video-id", v.id); frag.appendChild(c); });
  const resolvers = [];
  const setFetch = get("(function(){ return (fn) => { fetchVideosForTopic = fn; }; })()");
  setFetch((tp) => new Promise(res => { resolvers.push(() => res(makeTopicVideos(tp))); }));

  // Row 1 renders 6 distinct clusters immediately.
  await get("loadNextSmartFeedBatch")();
  assert.strictEqual(state.smartFeedVideos.length, 6, "row 1 rendered 6 cards");
  assert.strictEqual(new Set(state.smartFeedVideos.map(v => v._topic)).size, 6, "row 1 has 6 distinct topics");

  // Row 2 fires while only 1 unblocked cluster sits in pool -> MUST wait, NOT emit gap6 repeats!
  await get("loadNextSmartFeedBatch")();
  assert.strictEqual(state.smartFeedVideos.length, 6, "row 2 deferred instead of firing gap6 repeats");
  assert.strictEqual(state.smartFeedAwaitingDiversity, true, "awaitingDiversity flag set");
  assert.ok(elements.get("smart-feed-scroll-loader"), "compact scroll loader shown while waiting");
  assert.strictEqual(resolvers.length, 6, "parallel preload fanned out 6 fresh topics despite pool >= 24");

  // Resolve Round 2 (6 fresh topics) -> absorb wakes Row 2 automatically!
  resolvers.splice(0).forEach(fn => fn());
  await new Promise(r => setTimeout(r, 30));
  assert.strictEqual(state.smartFeedVideos.length, 12, "row 2 auto-rendered once 6 fresh clusters landed");
  assert.strictEqual(new Set(state.smartFeedVideos.map(v => v._topic)).size, 12, "12/12 distinct across 2 rows");

  // Trigger Row 3 -> wait -> resolve Round 3 -> 18/18 distinct across all 3 rows!
  await get("loadNextSmartFeedBatch")();
  if (resolvers.length) {
    resolvers.splice(0).forEach(fn => fn());
    await new Promise(r => setTimeout(r, 30));
  }
  ctx.clearTimeout(get("smartFeedPreloadTimeout"));
  assert.strictEqual(state.smartFeedVideos.length, 18, "row 3 rendered to 18 total cards");
  assert.strictEqual(new Set(state.smartFeedVideos.map(v => v._topic)).size, 18, "18/18 distinct topics across 3 rows");
  console.log("✅ cold-start dependency chain: Row 2 waits instead of gap6 looping, reaches 18/18 distinct");

  // 5. Escape hatch: small 7-topic catalog (no unfetched clusters left) never hangs.
  state.topics = catalog.slice(0, 7).map(p => ({ phrase: p, weight: 8, addedAt: now, role: "core" }));
  state.smartFeedTopicsQueue = [];
  state.smartFeedVideos = [];
  state.feedMix = { shown: [] };
  state.smartFeedAwaitingDiversity = false;
  state.smartFeedSuggestionPool = catalog.slice(0, 7).flatMap(makeTopicVideos);
  await get("loadNextSmartFeedBatch")();
  await get("loadNextSmartFeedBatch")();
  ctx.clearTimeout(get("smartFeedPreloadTimeout"));
  assert.strictEqual(state.smartFeedVideos.length, 12, "small catalog relaxes instead of hanging");
  assert.strictEqual(state.smartFeedAwaitingDiversity, false);
  console.log("✅ small-catalog escape hatch renders without hanging");

  // 6. trimPoolPerTopic keeps top 4 per topic.
  const bloated = Array.from({ length: 10 }, (_, i) => ({ id: "b" + i, _topic: "raku kiln reduction", _rankScore: i }));
  const trimmed = plain(get("trimPoolPerTopic")(bloated, 4));
  assert.strictEqual(trimmed.length, 4);
  assert.deepStrictEqual(trimmed.map(v => v._rankScore).sort((a, b) => a - b), [6, 7, 8, 9]);
  console.log("✅ trimPoolPerTopic retains top 4 highest-ranked entries per topic");
}

console.log("\nAll cold-start / fallback tests passed.");
process.exit(0);
