// Stream mixer hard rules (plan §4.3): cluster/channel/topic min gap 10, sig gap
// 50, no adjacency, <=2 same cluster per 12, relaxation ladder, explore seat.
import assert from "node:assert";
import { boot, plain } from "./_boot.mjs";

const DAY = 86400e3;
const now = Date.now();
const { get } = boot();
const composeSlate = get("composeSlate");
const eq = { recent: 0.25, mid: 0.25, classic: 0.25, vintage: 0.25 };
const clusterOf = p => { const m = /^(c\d+)/.exec(p); return m ? m[1] : "solo:" + p; };
const sigOf = get("videoTitleSignature");
let seq = 0;
const mk = (c, over = {}) => {
  const n = seq++;
  return { id: "v" + n, title: `unique title ${n} ${c} q${n}`, channelName: "Ch" + n, published: now - 30 * DAY,
    _topic: `${c} t${n}`, _rankScore: 10, ...over };
};
const newState = () => ({ window: [], deficits: {}, lastCluster: "", lastChannel: "", lastTopic: "", relaxations: {} });
const sum = r => typeof r === "number" ? r : Object.values(r || {}).reduce((a, b) => a + (typeof b === "number" ? b : 0), 0);
const row = (v, pos) => ({ id: v.id, topic: v._topic, cluster: clusterOf(v._topic), channel: (v.channelName || "").toLowerCase(), sig: sigOf(v.title), t: now, pos });

// Stream n batches of `size`, feeding the emitted rows back as the window.
function stream(pool, batches, size = 6, extra = {}) {
  const ms = newState();
  const win = [];
  const out = [];
  let relax = 0;
  for (let b = 0; b < batches; b++) {
    const ctx = { now, targetEra: eq, hardMix: true, clusterOf, mixWindow: win.slice(), mixState: { ...ms, window: win.slice() }, minGap: 10, ...extra };
    const { slate, breakdown } = plain(composeSlate(pool, size, ctx));
    relax += sum(breakdown && breakdown.relax);
    const ids = new Set(slate.map(v => v.id));
    for (let i = pool.length - 1; i >= 0; i--) if (ids.has(pool[i].id)) pool.splice(i, 1);
    slate.forEach(v => { const r = row(v, win.length); win.push(r); out.push(r); });
    ms.deficits = (ctx.mixState && ctx.mixState.deficits) || ms.deficits;
    if (!slate.length) break;
  }
  return { out, relax };
}
const minGap = (rows, key) => {
  const last = new Map(); let m = Infinity;
  rows.forEach((r, i) => { if (last.has(r[key])) m = Math.min(m, i - last.get(r[key])); last.set(r[key], i); });
  return m;
};
const adjacent = (rows, key) => rows.some((r, i) => i && rows[i - 1][key] === r[key]);
const maxPer12 = (rows, key) => { let m = 0; for (let i = 0; i + 12 <= rows.length; i++) { const c = {}; rows.slice(i, i + 12).forEach(r => { c[r[key]] = (c[r[key]] || 0) + 1; }); m = Math.max(m, ...Object.values(c)); } return m; };

console.log("Running Topic Mixer Tests...\n");

// 1. Skewed supply: 80% one cluster, 11 others.
{
  const pool = [];
  for (let i = 0; i < 220; i++) pool.push(mk("c0", { _rankScore: 100 }));
  for (let c = 1; c <= 11; c++) for (let i = 0; i < 5; i++) pool.push(mk("c" + c));
  const { out } = stream(pool, 1);
  assert.strictEqual(out.length, 6);
  assert.ok(maxPer12(out.concat(out.map(r => ({ cluster: "pad" + r.id }))), "cluster") <= 1, "<=1 same cluster per 6-card batch");
  assert.strictEqual(new Set(out.map(r => r.cluster)).size, 6, "6 distinct clusters per batch when supply allows");
  assert.ok(minGap(out, "cluster") >= 10, "cluster repeat within a batch");
  assert.ok(!adjacent(out, "cluster"), "no adjacent cluster");
  const two = stream(pool, 2).out; // next two batches = 12 consecutive cards
  assert.strictEqual(two.length, 12);
  assert.ok(maxPer12(two, "cluster") <= 2, "<=2 per cluster in 12 consecutive cards");
  assert.ok(minGap(two, "cluster") >= 10, "cross-batch gap " + minGap(two, "cluster"));
  console.log("✅ skewed pool: <=1 per 6-batch, 6 distinct, 12-card density, gap 10");
}

// 1b. Twelve 6-card batches back-to-back keep the guarantees across boundaries.
{
  const pool = [];
  for (let i = 0; i < 300; i++) pool.push(mk("c0", { _rankScore: 100 }));
  for (let c = 1; c <= 30; c++) for (let i = 0; i < 4; i++) pool.push(mk("c" + c));
  const { out, relax } = stream(pool, 12);
  assert.strictEqual(out.length, 72);
  for (let i = 0; i < 72; i += 6) assert.strictEqual(new Set(out.slice(i, i + 6).map(r => r.cluster)).size, 6, "6 distinct per batch");
  assert.ok(maxPer12(out, "cluster") <= 2);
  assert.ok(minGap(out, "cluster") >= 10, "cross-batch cluster gap " + minGap(out, "cluster"));
  assert.ok(!adjacent(out, "cluster"));
  assert.strictEqual(relax, 0, "no relaxation with ample supply");
  console.log("✅ 6-batch stream keeps gap across batch boundaries");
}

// 2. Channel gap 10 (even if clusters/topics differ), topic gap 10.
{
  const pool = [];
  for (let i = 0; i < 40; i++) pool.push(mk("c" + (i % 20), { channelName: "MegaChan", _rankScore: 100 }));
  for (let i = 0; i < 80; i++) pool.push(mk("c" + (i % 20)));
  const { out } = stream(pool, 4);
  assert.ok(minGap(out, "channel") >= 10, "channel min gap " + minGap(out, "channel"));
  const p2 = [];
  for (let i = 0; i < 60; i++) p2.push(mk("c" + (i % 30), { _topic: "c" + (i % 30) + " samelabel", _rankScore: 50 }));
  const o2 = stream(p2, 2).out;
  assert.ok(minGap(o2, "topic") >= 10, "topic min gap " + minGap(o2, "topic"));
  console.log("✅ channel and topic min gap 10");
}

// 3. Same title signature: gap 50.
{
  const pool = [];
  for (let i = 0; i < 30; i++) pool.push(mk("c" + i, { title: "Top Ten Garden Tips", _rankScore: 100 }));
  for (let i = 0; i < 90; i++) pool.push(mk("c" + (i % 30)));
  const { out } = stream(pool, 10);
  assert.ok(minGap(out, "sig") >= 50, "sig gap " + minGap(out, "sig"));
  console.log("✅ title signature gap 50");
}

// 4. Video id already in the window is never re-emitted.
{
  const pool = []; for (let c = 0; c < 20; c++) pool.push(mk("c" + c));
  const seen = pool[0];
  const ctx = { now, targetEra: eq, hardMix: true, clusterOf, mixWindow: [row(seen, 0)], mixState: { ...newState(), window: [row(seen, 0)] }, minGap: 10 };
  const { slate } = plain(composeSlate(pool, 6, ctx));
  assert.ok(!slate.some(v => v.id === seen.id), "seen id re-emitted");
  console.log("✅ seen video id excluded");
}

// 5. Legacy path unchanged when clusterOf is absent.
{
  const pool = [];
  for (let i = 0; i < 30; i++) pool.push(mk("c" + (i % 6), { _rankScore: i }));
  const base = { now, targetEra: eq };
  const legacy = plain(composeSlate(pool.slice(), 6, base));
  const flagged = plain(composeSlate(pool.slice(), 6, { ...base, hardMix: true }));
  assert.deepStrictEqual(flagged.slate.map(v => v.id), legacy.slate.map(v => v.id), "hardMix without clusterOf is the legacy path");
  const noFlag = plain(composeSlate(pool.slice(), 6, { ...base, clusterOf, mixWindow: [], mixState: newState() }));
  assert.deepStrictEqual(noFlag.slate.map(v => v.id), legacy.slate.map(v => v.id), "clusterOf without hardMix stays legacy");
  console.log("✅ legacy path unchanged");
}

// 6. Explore seat picks a zero-impression cluster.
{
  const pool = [];
  for (let c = 0; c < 9; c++) for (let i = 0; i < 6; i++) pool.push(mk("c" + c, { _rankScore: 50 }));
  for (let i = 0; i < 3; i++) pool.push(mk("c9", { _rankScore: 1 }));
  const win = []; // c0..c8 seen 30+ cards ago (free again, but with impressions); c9 never shown
  for (let i = 0; i < 40; i++) { const c = i < 9 ? "c" + i : "f" + i; win.push({ id: "old" + i, topic: `${c} old${i}`, cluster: c, channel: "old" + i, sig: "old" + i, t: now - 1000, pos: i }); }
  const ctx = { now, targetEra: eq, hardMix: true, clusterOf, mixWindow: win, mixState: { ...newState(), window: win }, minGap: 10 };
  const { slate } = plain(composeSlate(pool, 6, ctx));
  assert.ok(slate.some(v => clusterOf(v._topic) === "c9"), "explore seat must pick the zero-impression cluster");
  console.log("✅ explore seat picks zero-impression cluster");
}

// 7. Single-cluster pool relaxes, still fills, logs, avoids adjacency only when possible.
{
  const pool = Array.from({ length: 30 }, () => mk("c0"));
  const ms = newState();
  const ctx = { now, targetEra: eq, hardMix: true, clusterOf, mixWindow: [], mixState: ms, minGap: 10 };
  const { slate, breakdown } = plain(composeSlate(pool, 6, ctx));
  assert.strictEqual(slate.length, 6, "fills");
  assert.ok(sum(breakdown.relax) > 0, "relaxation logged in breakdown.relax");
  assert.ok(sum(ctx.mixState.relaxations) > 0, "relaxation counted in mixState");
  console.log("✅ single-cluster pool relaxes and logs");
}

// 7b. Five clusters only: a 6-card batch cannot satisfy gap 10; fills via ladder, no adjacency.
{
  const pool = [];
  for (let c = 0; c < 5; c++) for (let i = 0; i < 20; i++) pool.push(mk("c" + c));
  const { out, relax } = stream(pool, 1);
  assert.strictEqual(out.length, 6);
  assert.ok(relax > 0, "ladder used and counted");
  assert.ok(!adjacent(out, "cluster"), "adjacency only after gap relaxations are exhausted");
  assert.strictEqual(new Set(out.map(r => r.cluster)).size, 5);
  console.log("✅ 5-cluster supply relaxes gap, keeps all clusters, no adjacency");
}

// 8. Flag off restores the legacy composer, and signal views are attributed.
{
  const { get: g, state } = boot();
  state.settings = { topicMixerEnabled: false };
  assert.strictEqual(plain(g("buildSlateCtx")()).hardMix, false, "flag off disables hardMix");
  state.settings = {};
  assert.strictEqual(plain(g("buildSlateCtx")()).hardMix, true, "flag defaults on");
  g("recordTopicSignal")("peat bog survival", "imp", "vid-x", "smart-feed");
  assert.strictEqual(state.topicSignals["peat bog survival"].view, "smart-feed", "impression view attributed");
  console.log("✅ flag off restores legacy composer; signal view recorded");
}

// 9. Ledger positions stay monotonic after the FEED_MIX_MAX trim.
{
  const { get: g, state } = boot();
  state.feedMix = { shown: [{ id: "old", pos: 600, topic: "x", cluster: "solo:x", sig: "x", channel: "ch", era: "recent" }] };
  g("recordFeedShown")([{ id: "new", title: "new title", channelName: "Ch", published: now, _topic: "x" }]);
  const rows = state.feedMix.shown;
  assert.ok(rows[rows.length - 1].pos > rows[rows.length - 2].pos, "pos increases past the cap");
  console.log("✅ ledger pos stays monotonic past FEED_MIX_MAX");
}

// 10. Cluster map revalidates when the topic node set changes.
{
  const { get: g, state } = boot();
  g("buildTopicClusterIndex")();
  const before = g("topicClusterSignature")();
  state.topics.push({ phrase: "fresh topic node", weight: 4 });
  g("ensureTopicClusterIndex")();
  assert.notStrictEqual(g("topicClusterSignature")(), before, "signature reflects the new node");
  assert.strictEqual(state.topicClusters.signature, g("topicClusterSignature")(), "map rebuilt to the new signature");
  console.log("✅ cluster map revalidates at batch boundary");
}


// 11. Last-resort fill prefers an unseen candidate that clears the sig gap.
{
  const pool = [];
  for (let i = 0; i < 10; i++) pool.push(mk("c0", { title: "Repeated Title" }));
  pool.push(mk("c0", { title: "Different Subject Entirely" }));
  const win = [{ id: "old", topic: "c0 t", cluster: "c0", channel: "ch", sig: sigOf("Repeated Title"), pos: 0 }];
  const ms = newState();
  const ctx = { now, targetEra: eq, hardMix: true, clusterOf, mixWindow: win, mixState: ms, minGap: 10 };
  const { slate } = plain(composeSlate(pool, 6, ctx));
  assert.strictEqual(slate[0].title, "Different Subject Entirely", "sig-clear candidate wins before a repeated title");
  console.log("✅ last-resort fill honors the title-signature gap");
}

// 12. Default MIX_MIN_GAP is 15 (>= 16 consecutive distinct cards across 3 batches).
{
  const b = boot();
  assert.strictEqual(b.get("MIX_MIN_GAP"), 15, "default MIX_MIN_GAP is 15");
  const topics = [
    "terpene profiles", "cannabis terpene extraction", "gpu compute optimization",
    "gpu compute market analysis", "atmospheric liquid dnb", "soil brix",
    "raku kiln reduction", "sourdough fermentation", "eurorack granular synth",
    "one man sawmill", "vintage moped rebuild", "japanese joinery chisels",
    "cab view train rides", "analog film developing", "mycelium agar plates",
    "mechanical watch repair", "cast iron seasoning", "alpine ski touring",
    "bookbinding linen stitch", "balsa glider aerodynamics", "blacksmith Damascus forging",
    "shortwave numbers stations",
  ];
  b.state.topics = topics.map(p => ({ phrase: p, weight: 8, addedAt: now, role: "core" }));
  b.get("buildTopicClusterIndex")();
  const pool = [];
  topics.forEach((tp, ti) => {
    for (let i = 0; i < 4; i++) {
      pool.push({
        id: `d_${ti}_${i}`, title: `${tp} deep look ${i} x${ti}`,
        channelName: `Chan_${ti}_${i}`, channelId: `UC_${ti}_${i}`,
        published: now - 30 * DAY, _topic: tp, _rankScore: 12 - i * 0.2,
      });
    }
  });
  b.state.feedMix = { shown: [] };
  const emitted = [];
  for (let batch = 0; batch < 3; batch++) {
    const sl = plain(b.get("takeSlate")(pool, 6));
    b.get("recordFeedShown")(sl);
    emitted.push(...sl);
  }
  assert.strictEqual(emitted.length, 18);
  assert.strictEqual(new Set(emitted.slice(0, 16).map(v => v._topic)).size, 16, "first 16 cards are all distinct topics");
  assert.strictEqual(new Set(emitted.map(v => b.get("topicClusterOf")(v._topic))).size, 18, "all 18 cards in 3 rows are distinct clusters");
  const terpIdx = emitted.map((v, i) => v._topic.includes("terpene") ? i : -1).filter(i => i >= 0);
  if (terpIdx.length >= 2) {
    assert.ok(terpIdx[1] - terpIdx[0] >= 16, `terpene variants must be >=15 apart, got indices ${terpIdx}`);
  }
  console.log("✅ real cluster index + gap-15: 18/18 distinct clusters and terpene stem spacing");
}

// 13. Anti-FIFO relaxation: 7-topic x 8-video pool with temperature > 0 does not lock into an exact 7-card cycle.
{
  const b = boot();
  const shot7 = [
    "raku kiln reduction", "atmospheric liquid dnb", "soil brix",
    "sourdough fermentation", "mycelium agar plates", "bookbinding linen stitch",
    "project pat",
  ];
  b.state.topics = shot7.map(p => ({ phrase: p, weight: 10, addedAt: now, role: "core" }));
  b.get("buildTopicClusterIndex")();
  let nonPeriodicRuns = 0;
  for (let trial = 0; trial < 8; trial++) {
    const pool = [];
    shot7.forEach((tp, ti) => {
      for (let i = 0; i < 8; i++) {
        pool.push({
          id: `r_${trial}_${ti}_${i}`, title: `${tp} episode ${i} run ${trial}`,
          channelName: `Ch_${ti}_${i}`, published: now - 30 * DAY, _topic: tp, _rankScore: 10 - i * 0.1,
        });
      }
    });
    b.state.feedMix = { shown: [] };
    const emitted = [];
    for (let batch = 0; batch < 3; batch++) {
      const sl = plain(b.get("takeSlate")(pool, 6));
      b.get("recordFeedShown")(sl);
      emitted.push(...sl.map(v => v._topic));
    }
    for (let i = 1; i < emitted.length; i++) {
      assert.notStrictEqual(emitted[i], emitted[i - 1], "no adjacent repeat during 7-topic relaxation");
    }
    const exactCycle7 = emitted.slice(7).every((t, i) => t === emitted[i]);
    if (!exactCycle7) nonPeriodicRuns += 1;
  }
  assert.ok(nonPeriodicRuns >= 6, `anti-FIFO should break exact 7-card loop in most runs, broke ${nonPeriodicRuns}/8`);
  console.log("✅ anti-FIFO relaxation breaks exact 7-topic periodic loop without adjacency");
}

// 14. Leftover cluster 6 & candidate count do not dominate cluster shares in composeHardSlate.
{
  const b = boot();
  b.state.ratingStates = {};
  b.state.minedVideos = {};
  b.state.likedVideos = [];
  const addLike = (id, ch, tp) => {
    const v = { id, title: "v " + id, channelName: ch, published: now - 10 * DAY };
    b.state.likedVideos.push(v);
    b.state.ratingStates[id] = { r: 5, t: now, v };
    b.state.minedVideos[id] = { t: now, topics: [tp] };
  };
  // Named cluster "raku kiln" (3 likes) + 5 tiny/singleton clusters -> 12 singletons in leftover bucket!
  for (let i = 0; i < 3; i++) addLike("rk" + i, "KilnCh", "raku kiln");
  for (let i = 0; i < 2; i++) addLike("aa" + i, "ChA", "wood ash glaze");
  for (let i = 0; i < 2; i++) addLike("bb" + i, "ChB", "sourdough starter");
  for (let i = 0; i < 2; i++) addLike("cc" + i, "ChC", "balsa gliders");
  for (let i = 0; i < 2; i++) addLike("dd" + i, "ChD", "watch escapement");
  for (let i = 0; i < 12; i++) addLike("lo" + i, "SoloCh" + i, "leftover niche " + i);
  const idx = b.get("buildLikedClusterShareIndex")();
  assert.ok(idx.leftoverNames.size >= 1, "synthetic leftover bucket tagged");
  const pool = [];
  // 1 video in named raku kiln vs 20 videos in one leftover niche + 6 other clusters
  pool.push({ id: "rk_cand", title: "raku kiln firing demo", channelName: "RK", published: now - DAY, _topic: "raku kiln", _rankScore: 10 });
  for (let i = 0; i < 20; i++) {
    pool.push({ id: "lo_cand_" + i, title: "leftover unique " + i, channelName: "LC" + i, published: now - DAY, _topic: "leftover niche 0", _rankScore: 10 });
  }
  for (let c = 0; c < 6; c++) {
    pool.push({ id: "ot_" + c, title: "other unique " + c, channelName: "OC" + c, published: now - DAY, _topic: "other craft " + c, _rankScore: 10 });
  }
  const ms = { window: [], deficits: {}, lastCluster: "", lastChannel: "", lastTopic: "", relaxations: {} };
  b.get("composeSlate")(pool, 6, { now, targetEra: eq, hardMix: true, clusterOf: p => "solo:" + p, mixWindow: [], mixState: ms, minGap: 15 });
  assert.ok((ms.deficits["solo:raku kiln"] ?? -99) >= (ms.deficits["solo:leftover niche 0"] ?? -99) - 1.1,
    "named liked cluster deficit is not crushed by 20-video leftover bucket");
  console.log("✅ leftover bucket & candidate count do not crush named cluster shares");
}

// 15. Cross-slate 24h channel cap (<=3/channel/24h) enforced inside composeHardSlate.
{
  const pool = [];
  for (let i = 0; i < 8; i++) {
    pool.push(mk("c" + i, { channelName: i === 0 ? "OverusedChan" : "FreshChan" + i, _rankScore: i === 0 ? 100 : 10 }));
  }
  const { slate } = plain(composeSlate(pool, 6, {
    now, targetEra: eq, hardMix: true, clusterOf,
    mixWindow: [], mixState: newState(), minGap: 15,
    recentChannels: { overusedchan: 3 },
  }));
  assert.ok(!slate.some(v => v.channelName === "OverusedChan"), "channel at 3/24h is held back when fresh channels exist");
  console.log("✅ 24h cross-slate channel cap enforced in composeHardSlate");
}

// 16. Fractional deficits avoid insertion-order starvation across 25 uniform clusters.
{
  const pool = [];
  for (let c = 0; c < 25; c++) for (let i = 0; i < 3; i++) pool.push(mk("c" + c));
  const { out } = stream(pool, 4, 6, { minGap: 15 });
  assert.strictEqual(new Set(out.map(r => r.cluster)).size, 24, "4 batches of 6 cover 24 distinct clusters without starving later indices");
  console.log("✅ fractional deficits cover 24/25 clusters across 4 batches");
}

console.log("\nAll topic mixer tests passed.");
