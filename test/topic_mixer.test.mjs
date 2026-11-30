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
const sigOf = get("topicTitleSignature");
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

console.log("\nAll topic mixer tests passed.");
