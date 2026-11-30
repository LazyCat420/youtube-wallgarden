// Cold start gate (3 clusters), fallback cluster cap 2, preload zero-impression seat.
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

// 2. Fallback compose (per-topic, cluster cap 2): one cluster renders <=2, not 8.
{
  const { get } = boot();
  const pool = Array.from({ length: 20 }, () => mk("c0"));
  const { slate } = plain(get("composeSlate")(pool, 8, {
    now, targetEra: eq, caps: { channel: 2, topic: Infinity, cluster: 2 }, exploreSlots: 0, clusterOf,
  }));
  assert.ok(slate.length <= 2, "fallback renders <=2, got " + slate.length);
  assert.ok(slate.length >= 1);
  console.log("✅ fallback single-cluster compose capped at 2");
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
console.log("\nAll cold-start / fallback tests passed.");
process.exit(0);
