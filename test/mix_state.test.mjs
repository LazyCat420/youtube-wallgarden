// Mix state: ledger backfill, deficit carry-over, relaxation counters.
import assert from "node:assert";
import { boot, plain } from "./_boot.mjs";

const DAY = 86400e3;
const now = Date.now();
console.log("Running Mix State Tests...\n");

// 1. Legacy feedMix rows (no cluster/sig/pos) are backfilled.
{
  const { get, state } = boot();
  state.topics = ["hip hop", "underground hip hop", "jazz fusion"].map(p => ({ phrase: p, weight: 5, addedAt: now }));
  state.cache.videos = { a: { id: "a", title: "Hide Tanning Basics" } };
  state.feedMix = { shown: [
    { id: "a", era: "recent", topic: "hip hop", channel: "c1", channelId: "", form: "", mode: "slate", t: now - 3000 },
    { id: "b", era: "mid", topic: "underground hip hop", channel: "c2", channelId: "", form: "", mode: "slate", t: now - 2000 },
    { id: "c", era: "mid", topic: "jazz fusion", channel: "c3", channelId: "", form: "", mode: "slate", t: now - 1000 },
  ] };
  get("buildTopicClusterIndex")();
  const w = plain(get("buildMixWindow")(now));
  assert.strictEqual(w.length, 3);
  w.forEach(r => {
    assert.strictEqual(typeof r.cluster, "string", "cluster backfilled");
    assert.strictEqual(typeof r.sig, "string", "sig backfilled");
    assert.strictEqual(typeof r.pos, "number", "pos backfilled");
    assert.ok(r.id && r.topic !== undefined && r.channel !== undefined && r.t, "row keeps id/topic/channel/t");
  });
  assert.strictEqual(w[0].cluster, w[1].cluster, "synonym rows share a cluster");
  assert.notStrictEqual(w[0].cluster, w[2].cluster);
  assert.ok(w[0].pos < w[1].pos && w[1].pos < w[2].pos, "pos follows shown order");
  assert.strictEqual(w[0].sig, get("topicTitleSignature")("Hide Tanning Basics"), "sig derived from cached title");
  const ms = plain(get("buildMixState")(now));
  ["window", "deficits", "lastCluster", "lastChannel", "lastTopic", "relaxations"].forEach(k => assert.ok(k in ms, "mixState." + k));
  assert.strictEqual(ms.lastCluster, w[2].cluster);
  assert.strictEqual(ms.lastChannel, "c3");
  assert.strictEqual(ms.lastTopic, "jazz fusion");
  console.log("✅ legacy rows backfilled with cluster/sig/pos");
}

// 2. Window is capped at 60 rows (most recent kept).
{
  const { get, state } = boot();
  state.feedMix = { shown: Array.from({ length: 90 }, (_, i) => ({ id: "v" + i, topic: "t" + i, channel: "c" + i, t: now - (90 - i) * 1000 })) };
  const w = plain(get("buildMixWindow")(now));
  assert.ok(w.length <= 60, "window <= 60, got " + w.length);
  assert.strictEqual(w[w.length - 1].id, "v89");
  console.log("✅ window capped at 60");
}

// 3 + 4. Deficits carry across batches; relaxation counters increment.
const clusterOf = p => { const m = /^(c\d+)/.exec(p); return m ? m[1] : "solo:" + p; };
let seq = 0;
const mk = (c, over = {}) => ({ id: "v" + seq, title: "title unique " + (seq++) + " " + c, channelName: "Ch" + seq,
  published: now - 30 * DAY, _topic: c + " t" + seq, _rankScore: 10, ...over });
const sum = r => typeof r === "number" ? r : Object.values(r || {}).reduce((a, b) => a + (typeof b === "number" ? b : 0), 0);

{
  const { get } = boot();
  const composeSlate = get("composeSlate");
  const pool = [];
  for (let c = 0; c < 12; c++) for (let i = 0; i < 4; i++) pool.push(mk("c" + c));
  const ms = { window: [], deficits: { c3: 5 }, lastCluster: "", lastChannel: "", lastTopic: "", relaxations: {} };
  const eq = { recent: 0.25, mid: 0.25, classic: 0.25, vintage: 0.25 };
  const ctx = { now, targetEra: eq, hardMix: true, clusterOf, mixWindow: [], mixState: ms, minGap: 10 };
  const { slate, breakdown } = plain(composeSlate(pool, 6, ctx));
  const idx = slate.findIndex(v => clusterOf(v._topic) === "c3");
  assert.ok(idx >= 0 && idx <= 2, "cluster with the largest deficit is served first, at " + idx);
  const after = (ctx.mixState && ctx.mixState.deficits) || (breakdown && breakdown.deficits);
  assert.ok(after && typeof after === "object", "deficits are returned/updated");
  assert.ok((after.c3 ?? 0) < 5, "served cluster's deficit decremented, got " + after.c3);
  const others = Object.keys(after).filter(k => k !== "c3");
  assert.ok(others.length > 0, "deficits tracked for other clusters (carried to the next batch)");
  console.log("✅ deficits carry across batches");
}

{
  const { get } = boot();
  const composeSlate = get("composeSlate");
  const eq = { recent: 0.25, mid: 0.25, classic: 0.25, vintage: 0.25 };
  const ms = { window: [], deficits: {}, lastCluster: "", lastChannel: "", lastTopic: "", relaxations: {} };
  const pool = Array.from({ length: 40 }, () => mk("c0"));
  const ctx = { now, targetEra: eq, hardMix: true, clusterOf, mixWindow: [], mixState: ms, minGap: 10 };
  const r1 = plain(composeSlate(pool, 6, ctx));
  assert.ok(sum(r1.breakdown.relax) > 0, "single-cluster supply must count relaxations");
  const first = sum(ctx.mixState.relaxations);
  assert.ok(first > 0, "mixState.relaxations incremented");
  const taken = new Set(r1.slate.map(v => v.id));
  composeSlate(pool.filter(v => !taken.has(v.id)), 6, ctx);
  assert.ok(sum(ctx.mixState.relaxations) > first, "counters accumulate across batches");
  console.log("✅ relaxation counters increment");
}

// 5. buildMixWindow re-derives stale r.cluster IDs from the current cluster map.
{
  const { get, state } = boot();
  state.topics = ["gpu compute optimization", "gpu compute market analysis"].map(p => ({ phrase: p, weight: 5, addedAt: now }));
  get("buildTopicClusterIndex")();
  state.feedMix = {
    shown: [
      { id: "g1", topic: "gpu compute optimization", cluster: "stale_c192", channel: "c1", t: now - 2000, pos: 0 },
      { id: "g2", topic: "gpu compute market analysis", cluster: "stale_c123", channel: "c2", t: now - 1000, pos: 1 },
    ],
  };
  const w = plain(get("buildMixWindow")(now));
  assert.strictEqual(w[0].cluster, w[1].cluster, "stale cluster IDs re-derived against current map");
  assert.notStrictEqual(w[0].cluster, "stale_c192");
  console.log("✅ buildMixWindow re-derives stale r.cluster IDs on rebuild/version bump");
}

console.log("\nAll mix state tests passed.");
