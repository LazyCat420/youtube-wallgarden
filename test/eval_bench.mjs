// eval_bench.mjs — offline quality benchmark over the real composers.
// Replays a synthetic session through takeSlate in the booted app VM,
// replenishing the pool the way the preloader does, and asserts floors on
// the beyond-accuracy metric set (coverage, exposure Gini, intra-list
// diversity, max run, calibration KL, novelty share). A regression here is
// an algorithm degradation; the printed scorecard is the diagnosis.
// See plan/algorithm_audit.md §4.
import assert from "node:assert";
import { boot, plain } from "./_boot.mjs";

const { get, state } = boot();
const takeSlate = get("takeSlate");
const recordFeedShown = get("recordFeedShown");
const eraBucketOf = get("eraBucketOf");
const ERA_BUCKETS = plain(get("ERA_BUCKETS"));
const ERA_TARGET_MIX = plain(get("ERA_TARGET_MIX")) || { recent: 0.35, mid: 0.35, classic: 0.25, vintage: 0.05 };

const now = Date.UTC(2026, 9, 9);
const DAY = 86400e3;
const eraAge = { recent: 30, mid: 2 * 365, classic: 6 * 365, vintage: 14 * 365 };
// Era supply MATCHES the target mix, so the KL floor measures composition
// quality, not supply mismatch — the composer cannot invent vintage videos.
function eraFor(i) {
  const r = (i * 2654435761) % 1000 / 1000;
  let acc = 0;
  for (const b of ERA_BUCKETS) { acc += ERA_TARGET_MIX[b] || 0; if (r < acc) return b; }
  return "recent";
}
let seq = 0;
const mk = (topic, rel) => ({
  id: "v" + (seq++), title: "t",
  channelName: "Ch" + (seq % 40),
  published: now - eraAge[eraFor(seq)] * DAY,
  _topic: topic, _rankScore: rel,
});

// Session fixture: 20 topics; "dominant" is a strong interest (2x rank). The
// preloader keeps ~8 videos per topic alive, so replenish after each slate.
const TOPICS = ["dominant", ...Array.from({ length: 19 }, (_, i) => "topic" + i)];
const PER_TOPIC = 8;
const pool = [];
const count = t => pool.reduce((n, v) => n + (v._topic === t), 0);
function replenish() {
  TOPICS.forEach(t => { for (let i = count(t); i < PER_TOPIC; i++) pool.push(mk(t, t === "dominant" ? 100 : 40)); });
}
replenish();
state.feedMix = { shown: [] };

const shownTopics = {};
let maxRun = 0, ildSum = 0, slates = 0, novelSlates = 0;
const seenTopics = new Set();
let prevTopic = null, run = 0;
const eraCounts = {};
for (let b = 0; b < 12; b++) {
  if (pool.length < 12) replenish();
  const slate = takeSlate(pool, 12);
  if (!slate.length) { replenish(); continue; }
  recordFeedShown(slate, "slate");
  slates++;
  const topics = slate.map(v => v._topic);
  const ledgerTopics = new Set(state.feedMix.shown.slice(0, state.feedMix.shown.length - topics.length).map(r => r.topic));
  if (topics.some(t => !ledgerTopics.has(t) && !seenTopics.has(t))) novelSlates++;
  topics.forEach(t => { seenTopics.add(t); shownTopics[t] = (shownTopics[t] || 0) + 1; });
  ildSum += new Set(topics).size / topics.length;
  for (let i = 0; i < topics.length; i++) {
    run = topics[i] === prevTopic ? run + 1 : 1;
    prevTopic = topics[i];
    maxRun = Math.max(maxRun, run);
  }
  slate.forEach(v => { const e = eraBucketOf(v.published, now); eraCounts[e] = (eraCounts[e] || 0) + 1; });
  replenish();
}

const totalShown = Object.values(shownTopics).reduce((a, b) => a + b, 0);
const metrics = {
  coverage: seenTopics.size / TOPICS.length,
  gini: (() => {
    const xs = Object.values(shownTopics).sort((a, b) => a - b);
    let cum = 0; xs.forEach((x, i) => { cum += (i + 1) * x; });
    return (2 * cum) / (totalShown * xs.length) - (xs.length + 1) / xs.length;
  })(),
  ild: ildSum / slates,
  maxRun,
  noveltyShare: novelSlates / slates,
  kl: (() => {
    const n = totalShown;
    return ERA_BUCKETS.reduce((s, b) => {
      const pi = Math.max(ERA_TARGET_MIX[b] || 0, 1e-4);
      const qi = Math.max((eraCounts[b] || 0) / n, 1e-4);
      return s + pi * Math.log(pi / qi);
    }, 0);
  })(),
};

const FLOORS = { coverage: 0.5, giniMax: 0.6, ild: 0.6, maxRunMax: 4, kl: 0.1, noveltyShare: 0.1 };
// noveltyShare floor is low because the fixture has a finite topic set: once
// every topic has been shown, novelty can only come from new supply, which
// today is the explore slot. Raise it when the explore drip (audit §3.5) lands.
const card = (k, v, ok) => `${ok ? "✅" : "❌"} ${k.padEnd(14)} ${typeof v === "number" ? v.toFixed(3) : v}`;
console.log("── Eval bench scorecard ──");
console.log(card("coverage", metrics.coverage, metrics.coverage >= FLOORS.coverage));
console.log(card("gini (<=)", metrics.gini, metrics.gini <= FLOORS.giniMax));
console.log(card("ILD", metrics.ild, metrics.ild >= FLOORS.ild));
console.log(card("max run (<=)", metrics.maxRun, metrics.maxRun <= FLOORS.maxRunMax));
console.log(card("era KL (<=)", metrics.kl, metrics.kl <= FLOORS.kl));
console.log(card("novelty", metrics.noveltyShare, metrics.noveltyShare >= FLOORS.noveltyShare));

assert.ok(metrics.coverage >= FLOORS.coverage, `coverage degraded: ${metrics.coverage}`);
assert.ok(metrics.gini <= FLOORS.giniMax, `exposure concentration degraded: ${metrics.gini}`);
assert.ok(metrics.ild >= FLOORS.ild, `intra-list diversity degraded: ${metrics.ild}`);
assert.ok(metrics.maxRun <= FLOORS.maxRunMax, `same-topic runs degraded: ${metrics.maxRun}`);
assert.ok(metrics.kl <= FLOORS.kl, `era calibration degraded: ${metrics.kl}`);
assert.ok(metrics.noveltyShare >= FLOORS.noveltyShare, `novelty share degraded: ${metrics.noveltyShare}`);

// ── Mixer scenarios (plan/feed_topic_mixing.md §5.2) ─────────────────────
// Stream-level metrics over the emitted sequence, across batch boundaries.
const composeSlate = get("composeSlate");
const sigOf = get("topicTitleSignature");
const MIX_FLOORS = { maxRunCluster: 1, minGap: 10, distinctClustersPer12: 6, gini: 0.5, relaxationRate: 0.01 };
const clusterOf = p => { const m = /^(c\d+)/.exec(p); return m ? m[1] : "solo:" + p; };
const eqEra = { recent: 0.25, mid: 0.25, classic: 0.25, vintage: 0.25 };
let mseq = 0;
const mkm = (c, over = {}) => { const n = mseq++; return { id: "m" + n, title: `bench title ${n} ${c} z${n}`, channelName: "Chan" + n,
  published: now - 30 * DAY, _topic: `${c} t${n}`, _rankScore: 10, ...over }; };
const sumRelax = r => typeof r === "number" ? r : Object.values(r || {}).reduce((a, b) => a + (typeof b === "number" ? b : 0), 0);
const rowOf = (v, pos) => ({ id: v.id, topic: v._topic, cluster: clusterOf(v._topic), channel: (v.channelName || "").toLowerCase(), sig: sigOf(v.title), t: now, pos });
function minGapOf(rows, key) {
  const last = new Map(); let m = Infinity;
  rows.forEach((r, i) => { if (last.has(r[key])) m = Math.min(m, i - last.get(r[key])); last.set(r[key], i); });
  return m;
}
function runStream(pool, batches, size, extra = {}, refill = null) {
  const win = [], out = []; const deficits = {}; let relax = 0, slots = 0;
  for (let b = 0; b < batches; b++) {
    if (refill) refill(pool);
    const last = out.length ? out[out.length - 1] : null;
    const ctx = { now, targetEra: eqEra, hardMix: true, clusterOf, mixWindow: win.slice(), minGap: 10, ...extra,
      mixState: { window: win.slice(), deficits, lastCluster: last ? last.cluster : "", lastChannel: last ? last.channel : "", lastTopic: last ? last.topic : "", relaxations: {} } };
    const { slate, breakdown } = plain(composeSlate(pool, size, ctx));
    relax += sumRelax(breakdown && breakdown.relax); slots += slate.length;
    if (ctx.mixState.deficits) Object.assign(deficits, ctx.mixState.deficits);
    const ids = new Set(slate.map(v => v.id));
    for (let i = pool.length - 1; i >= 0; i--) if (ids.has(pool[i].id)) pool.splice(i, 1);
    slate.forEach(v => { const r = rowOf(v, win.length); win.push(r); out.push(r); });
  }
  return { out, relax, slots };
}
function mixMetrics({ out, relax, slots }) {
  let maxRun = 0, run = 0;
  out.forEach((r, i) => { run = i && out[i - 1].cluster === r.cluster ? run + 1 : 1; maxRun = Math.max(maxRun, run); });
  let dcSum = 0, dcN = 0;
  for (let i = 0; i + 12 <= out.length; i += 12) { dcSum += new Set(out.slice(i, i + 12).map(r => r.cluster)).size; dcN++; }
  const cnt = {}; out.forEach(r => { cnt[r.cluster] = (cnt[r.cluster] || 0) + 1; });
  const xs = Object.values(cnt).sort((a, b) => a - b); let cum = 0; xs.forEach((x, i) => { cum += (i + 1) * x; });
  return {
    n: out.length, maxRunCluster: maxRun,
    minGapCluster: minGapOf(out, "cluster"), minGapChannel: minGapOf(out, "channel"),
    distinctClustersPer12: dcN ? dcSum / dcN : 0,
    gini: xs.length ? (2 * cum) / (out.length * xs.length) - (xs.length + 1) / xs.length : 0,
    relaxationRate: slots ? relax / slots : 0,
  };
}
const mixFails = [];
function checkMix(name, m, floors = MIX_FLOORS) {
  const bad = [];
  if (m.maxRunCluster > floors.maxRunCluster) bad.push("maxRunCluster");
  if (m.minGapCluster < floors.minGap) bad.push("minGapCluster");
  if (m.minGapChannel < floors.minGap) bad.push("minGapChannel");
  if (m.distinctClustersPer12 < floors.distinctClustersPer12) bad.push("distinctClustersPer12");
  if (m.gini > floors.gini) bad.push("gini");
  if (m.relaxationRate >= floors.relaxationRate) bad.push("relaxationRate");
  console.log(`${bad.length ? "❌" : "✅"} ${name.padEnd(22)} ${JSON.stringify(Object.fromEntries(Object.entries(m).map(([k, v]) => [k, +v.toFixed(3)])))}`);
  if (bad.length) mixFails.push(`${name}: ${bad.join(", ")} ${JSON.stringify(m)}`);
}
const countCluster = (p, c) => p.reduce((n, v) => n + (clusterOf(v._topic) === c), 0);

// A. Skewed supply: 80% in one cluster, the rest across many.
{
  const pool = [];
  const refill = p => {
    for (let i = countCluster(p, "c0"); i < 160; i++) p.push(mkm("c0", { _rankScore: 100 }));
    for (let c = 1; c <= 24; c++) for (let i = countCluster(p, "c" + c); i < 8; i++) p.push(mkm("c" + c));
  };
  checkMix("skewed supply", mixMetrics(runStream(pool, 12, 6, {}, refill)));
}
// B. Cold start: first batch only once >=6 clusters exist; supply then grows.
{
  const pool = [];
  for (let c = 0; c < 6; c++) for (let i = 0; i < 6; i++) pool.push(mkm("c" + c));
  // canRenderFirstBatch reads the real cluster map; seed it so the synthetic
  // c0..c5 labels are six clusters instead of 36 unknown solo phrases.
  const seedMap = {};
  pool.forEach(v => { seedMap[get("normalizeTopic")(v._topic)] = clusterOf(v._topic); });
  const seeded = { version: get("TOPIC_CLUSTER_VERSION"), signature: get("topicClusterSignature")(), byTopic: seedMap };
  state.topicClusters = seeded;
  get("persistField")(get("TOPIC_CLUSTER_STORAGE"), { version: seeded.version, signature: seeded.signature, index: seeded });
  assert.ok(get("canRenderFirstBatch")(pool), "6 clusters renders the first batch");
  assert.ok(!get("canRenderFirstBatch")(pool.filter(v => clusterOf(v._topic) !== "c5")), "5 clusters must not render");
  for (let c = 6; c < 24; c++) for (let i = 0; i < 4; i++) pool.push(mkm("c" + c));
  checkMix("cold start", mixMetrics(runStream(pool, 6, 6)));
}
// C. Near-synonym labels: 8 labels of one cluster (clusterOf collapses them).
{
  const pool = [];
  for (let i = 0; i < 80; i++) pool.push(mkm("c0", { _topic: `c0 gardening variant${i % 8}`, _rankScore: 100 }));
  for (let c = 1; c <= 20; c++) for (let i = 0; i < 5; i++) pool.push(mkm("c" + c));
  checkMix("near-synonym labels", mixMetrics(runStream(pool, 6, 6)));
}
// D. Rapid 6-batch append from one pool.
{
  const pool = [];
  for (let c = 0; c < 30; c++) for (let i = 0; i < 10; i++) pool.push(mkm("c" + c, { _rankScore: 10 + (c % 5) }));
  checkMix("rapid 6-batch append", mixMetrics(runStream(pool, 12, 6)));
}
// E. Fallback: one-topic empty-pool path renders one card, not 8.
{
  const pool = Array.from({ length: 20 }, () => mkm("c0"));
  const { slate } = plain(composeSlate(pool, 1, { now, targetEra: eqEra, caps: { channel: 2, topic: Infinity, cluster: 1 }, exploreSlots: 0, clusterOf }));
  const ok = slate.length <= 1;
  console.log(`${ok ? "✅" : "❌"} ${"fallback".padEnd(22)} rendered ${slate.length} (cap 1)`);
  if (!ok) mixFails.push(`fallback: rendered ${slate.length}, cluster cap 1 expected`);
}
// F. Provenance: secondary title phrase is side/adjacent <=6, primary core.
{
  const b = boot();
  const T = "Hide Tanning- Traditional Scottish Methods & Peat Bog Survival Uses";
  b.state.ratingStates.pv = { r: 5, t: now, v: { id: "pv", title: T } };
  b.state.cache.videos.pv = { id: "pv", title: T };
  b.get("applyMinedTopics")("pv", [{ topic: "traditional hide tanning", tier: "A" }, { topic: "peat bog survival", tier: "A" }]);
  const peat = b.state.topics.find(t => t.phrase === "peat bog survival");
  const ok = peat && peat.role === "adjacent" && peat.weight <= 6;
  console.log(`${ok ? "✅" : "❌"} ${"provenance".padEnd(22)} peat bog survival role=${peat && peat.role} weight=${peat && peat.weight}`);
  if (!ok) mixFails.push(`provenance: peat bog survival role=${peat && peat.role} weight=${peat && peat.weight}`);
}
// G. Realistic unstubbed live-shape pool using real buildTopicClusterIndex + MIX_MIN_GAP=15.
{
  const b = boot();
  const realTopics = [
    "terpene profiles", "cannabis terpene extraction", "cannabis curing", "living soil cannabis",
    "gpu compute optimization", "gpu compute market analysis",
    "project pat", "project pat official video", "project pat songs", "project pat discography",
    "jazz fusion", "bill evans piano jazz", "atmospheric liquid dnb", "soil brix",
    "raku kiln reduction", "sourdough fermentation", "one man sawmill", "vintage moped rebuild",
    "japanese joinery chisels", "cab view train rides", "analog film developing", "mycelium agar plates",
    "mechanical watch repair", "cast iron seasoning", "alpine ski touring", "bookbinding linen stitch",
    "balsa glider aerodynamics", "blacksmith damascus forging", "shortwave numbers stations",
    "slipcasting porcelain vases", "permaculture keyline swales", "eurorack granular patching",
    "kayak Greenland rolling", "beekeeping langstroth hive",
  ];
  b.state.topics = realTopics.map(p => ({ phrase: p, weight: 8, addedAt: now, role: "core" }));
  b.state.minedVideos = {
    v_pat: { t: now, topics: ["project pat official video", "atmospheric liquid dnb"] },
  };
  b.get("buildTopicClusterIndex")();
  const of = b.get("topicClusterOf");
  const pool = [];
  let rseq = 0;
  realTopics.forEach((tp, ti) => {
    for (let i = 0; i < 4; i++) {
      pool.push({
        id: `real_${rseq++}`, title: `${tp} bench episode ${i} q${ti}`,
        channelName: `RealChan_${ti}_${i}`, channelId: `UCR_${ti}_${i}`,
        published: now - eraAge[eraFor(rseq)] * DAY,
        _topic: tp, _rankScore: ti < 4 ? 16 : 10,
      });
    }
  });
  b.state.feedMix = { shown: [] };
  const rows = [];
  for (let batch = 0; batch < 6; batch++) {
    const sl = plain(b.get("takeSlate")(pool, 6));
    b.get("recordFeedShown")(sl);
    sl.forEach(v => rows.push({
      id: v.id, topic: v._topic, cluster: of(v._topic),
      stems: plain(b.get("topicDistinctiveStems")(v._topic)),
      channel: v.channelName.toLowerCase(),
    }));
  }
  const rep = plain(b.get("window").wgMixReport());
  const d15 = Math.min(...Array.from({ length: rows.length - 14 }, (_, i) =>
    new Set(rows.slice(i, i + 15).map(r => r.cluster)).size));
  const totalRelax = sumRelax(rep.relaxations);
  const ok = rep.maxRunCluster <= 1 && rep.minGapCluster >= 16 && rep.minGapStem >= 16 && d15 === 15 && totalRelax === 0;
  console.log(`${ok ? "✅" : "❌"} ${"live-shape gap15".padEnd(22)} ${JSON.stringify({ n: rows.length, maxRun: rep.maxRunCluster, minGapCluster: rep.minGapCluster, minGapStem: rep.minGapStem, minDistinctIn15: d15, relax: totalRelax })}`);
  if (!ok) mixFails.push(`live-shape gap15 failed: minGapCluster=${rep.minGapCluster} minGapStem=${rep.minGapStem} d15=${d15} relax=${totalRelax}`);
}

if (mixFails.length) {
  console.log("\nMixer floors:", JSON.stringify(MIX_FLOORS));
  mixFails.forEach(f => console.log("❌ " + f));
}
assert.strictEqual(mixFails.length, 0, "mixer scenarios degraded:\n" + mixFails.join("\n"));

console.log("\nEval bench passed — no degradation.");
