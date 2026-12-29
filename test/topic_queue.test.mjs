// Topic roles and the composed queue. Before this the queue was the whole
// positive pool in a weighted shuffle, drained before refilling — weight
// decided WHEN a topic was fetched, never WHETHER. Properties, not constants.
import fs from "node:fs";
import assert from "node:assert";
import { boot, plain } from "./_boot.mjs";

const DAY = 86400e3;
const now = Date.now();

function fresh() {
  const b = boot();
  b.get("getClientId"); // make sure the helper exists before signals are recorded
  return b;
}
const sig = (counts) => ({ t: now, c: { cA: counts }, f: {} });
const topic = (phrase, over = {}) => ({ phrase, weight: 5, addedAt: now, ...over });
const count = (list, key) => list.reduce((m, x) => { m[x[key]] = (m[x[key]] || 0) + 1; return m; }, {});

console.log("Running Topic Queue Tests...\n");

// 1. Quotas with supply: core > adjacent > explore, core the majority, exact size.
{
  const { get, state } = fresh();
  state.topics = [];
  for (let i = 0; i < 30; i++) state.topics.push(topic("core " + i, { role: "core" }));
  for (let i = 0; i < 30; i++) state.topics.push(topic("adj " + i, { role: "adjacent" }));
  for (let i = 0; i < 30; i++) state.topics.push(topic("exp " + i, { role: "explore" }));
  for (let trial = 0; trial < 100; trial++) {
    const q = plain(get("composeTopicQueue")(state.topics, 20));
    assert.strictEqual(q.length, 20);
    const roles = count(q.map(p => ({ r: p.split(" ")[0] })), "r");
    assert.ok(roles.core > roles.adj && roles.adj > roles.exp, `trial ${trial}: ${JSON.stringify(roles)}`);
    assert.ok(roles.core >= 10, "core is at least half");
    assert.ok(new Set(q).size === q.length, "no duplicates");
  }
  console.log("✅ role quotas honoured across 100 trials when supply exists");
}

// 2. Degrades: no explore topics -> the slate still fills.
{
  const { get, state } = fresh();
  state.topics = [];
  for (let i = 0; i < 8; i++) state.topics.push(topic("core " + i, { role: "core" }));
  for (let i = 0; i < 8; i++) state.topics.push(topic("adj " + i, { role: "adjacent" }));
  const q = plain(get("composeTopicQueue")(state.topics, 12));
  assert.strictEqual(q.length, 12);
  const tiny = plain(get("composeTopicQueue")([topic("only one", { role: "adjacent" })], 30));
  assert.deepStrictEqual(tiny, ["only one"]);
  console.log("✅ degrades gracefully with missing roles or a tiny pool");
}

// 3. Never burned, never IGNORED, never weight <= 0.
{
  const { get, state } = fresh();
  // Fixture phrases carry a specific token so the broad-topic gate is not what
  // keeps them out ("one" is a generic modifier).
  state.topics = [
    topic("good kiln", { role: "core" }),
    topic("burned kiln", { role: "core" }),
    topic("ignored kiln", { role: "core" }),
    topic("dead kiln", { role: "core", weight: 0 }),
    topic("negative kiln", { role: "core", weight: -10 }),
  ];
  state.burnedQueries = [{ q: "burned kiln", t: now, strikes: 1 }];
  state.topicSignals = { "ignored kiln": sig({ imp: 12 }) };
  const q = plain(get("composeTopicQueue")(state.topics, 30));
  assert.deepStrictEqual(q, ["good kiln"]);
  console.log("✅ burned / ignored / non-positive topics are never queued");
}

// 4. Graduation: one play flips explore -> core and keeps bornRole.
{
  const { get, state } = fresh();
  state.topics = [topic("wild leap", { role: "explore", bornRole: "explore" })];
  get("recordTopicSignal")("wild leap", "play");
  const t = plain(state.topics[0]);
  assert.strictEqual(t.role, "core");
  assert.strictEqual(t.bornRole, "explore");
  assert.ok(t.graduatedAt > 0);
  // a second play changes nothing
  const before = t.graduatedAt;
  get("recordTopicSignal")("wild leap", "play");
  assert.strictEqual(state.topics[0].graduatedAt, before);
  console.log("✅ a play graduates explore -> core; bornRole survives");
}

// 5. Calibration: 70/30 like share across two clusters -> core slots follow it.
{
  const { get, state } = fresh();
  // Liked videos: 7 in channel A ("kilns"), 3 in channel B ("synths"); mined topics name the clusters.
  state.ratingStates = {};
  state.minedVideos = {};
  state.likedVideos = [];
  const like = (id, ch, t) => {
    state.likedVideos.push({ id, title: "v " + id, channelName: ch, published: now - 30 * DAY });
    state.ratingStates[id] = { r: 5, t: now, v: { id, title: "v " + id, channelName: ch, published: now - 30 * DAY } };
    state.minedVideos[id] = { t: now, topics: [t] };
  };
  for (let i = 0; i < 7; i++) like("a" + i, "Kiln Channel", "kiln building");
  for (let i = 0; i < 3; i++) like("b" + i, "Synth Channel", "eurorack patching");
  const idx = get("buildLikedClusterShareIndex")();
  const share = plain(idx.share);
  const names = Object.keys(share);
  assert.strictEqual(names.length, 2, JSON.stringify(share));
  const big = names.find(n => share[n] > 0.5);
  assert.ok(big, "one cluster holds the majority of likes");
  // 20 core topics per cluster, distinguishable by the cluster stamp
  state.topics = [];
  for (let i = 0; i < 20; i++) state.topics.push(topic("kiln topic " + i, { role: "core", cluster: big }));
  const small = names.find(n => n !== big);
  for (let i = 0; i < 20; i++) state.topics.push(topic("synth topic " + i, { role: "core", cluster: small }));
  const q = plain(get("composeTopicQueue")(state.topics, 10));
  // QUEUE_COMPOSE gives core 60% of the slate: 6 slots, split 70/30 -> 4/2.
  const kilnCore = q.slice(0, 6).filter(p => p.startsWith("kiln")).length;
  assert.strictEqual(kilnCore, 4, `core calibration gave ${kilnCore} of 6 core slots`);
  // Shortfall in any role fills from the whole core band randomly, so the
  // total can exceed the calibrated share; it must never fall below it.
  const kiln = q.filter(p => p.startsWith("kiln")).length;
  assert.ok(kiln >= 4, `majority cluster got ${kiln} of 10 core slots`);
  console.log("✅ core slots calibrated to like share across clusters");
}

// 6. Explore expiry vs adjacent soft retirement in pruneTopicPool.
{
  const { get, state } = fresh();
  state.topics = [
    topic("failed experiment", { role: "explore", bornRole: "explore", weight: 6 }),
    topic("quiet adjacent", { role: "adjacent", weight: 6 }),
  ];
  state.topicSignals = { "failed experiment": sig({ imp: 9 }), "quiet adjacent": sig({ imp: 9 }) };
  get("pruneTopicPool")();
  const byPhrase = Object.fromEntries(state.topics.map(t => [t.phrase, t.weight]));
  assert.ok(byPhrase["failed experiment"] <= 0.5, "ignored explore topic drops to the floor");
  assert.strictEqual(byPhrase["quiet adjacent"], 6, "adjacent keeps soft retirement only");
  const q = plain(get("composeTopicQueue")(state.topics, 30));
  assert.ok(!q.includes("failed experiment") && !q.includes("quiet adjacent"), "both ignored topics stay out of the slate");
  console.log("✅ explore expiry is hard, adjacent retirement stays soft");
}

// 7. Adaptive explore share: hit-rate above target raises it, within the band.
{
  const { get, state } = fresh();
  state.topics = [];
  for (let i = 0; i < 8; i++) state.topics.push(topic("hit " + i, { role: "core", bornRole: "explore", graduatedAt: now }));
  for (let i = 0; i < 4; i++) state.topics.push(topic("miss " + i, { role: "explore", bornRole: "explore", weight: 0.5 }));
  const likeCounts = get("buildTopicLikeCounts")();
  const a = plain(get("adaptiveExploreShare")(state.topics, likeCounts));
  assert.strictEqual(a.hits, 8); assert.strictEqual(a.expired, 4);
  assert.ok(a.adapted);
  const QUEUE_COMPOSE = plain(get("QUEUE_COMPOSE"));
  assert.ok(a.share > QUEUE_COMPOSE.mix.explore && a.share <= QUEUE_COMPOSE.exploreBand[1]);
  const few = plain(get("adaptiveExploreShare")(state.topics.slice(0, 3), likeCounts));
  assert.ok(!few.adapted && few.share === QUEUE_COMPOSE.mix.explore, "too few resolved -> default share");
  console.log("✅ explore share adapts to the measured hit-rate inside its band");
}

// 8. Legacy topics derive a role and never eat the explore budget.
{
  const { get, state } = fresh();
  const likeCounts = {};
  assert.strictEqual(get("topicRole")(topic("old mined", { weight: 10 }), likeCounts), "core");
  assert.strictEqual(get("topicRole")(topic("old similar", { weight: 4 }), likeCounts), "adjacent");
  assert.strictEqual(get("topicRole")(topic("stamped", { role: "explore" }), likeCounts), "explore");
  state.topics = [];
  for (let i = 0; i < 20; i++) state.topics.push(topic("legacy " + i, { weight: 4 }));
  const q = plain(get("composeTopicQueue")(state.topics, 10));
  assert.strictEqual(q.length, 10);
  console.log("✅ legacy topics derive core/adjacent, never explore");
}

// 9. Fetch hint scales with role.
{
  const { get, state } = fresh();
  state.topics = [topic("core t", { role: "core" }), topic("exp t", { role: "explore" })];
  const c = get("topicFetchHint")("core t"), e = get("topicFetchHint")("exp t");
  assert.ok(c.fetchBudget > e.fetchBudget);
  assert.strictEqual(get("topicFetchHint")("unknown t").role, "adjacent");
  console.log("✅ fetch budget follows the role");
}

// 10. wgTopicMix reports the explore hit-rate from the ledger.
{
  const { get, state } = fresh();
  state.topics = [
    topic("g", { role: "core", bornRole: "explore", graduatedAt: now }),
    topic("x1", { role: "explore", bornRole: "explore", weight: 0.5 }),
    topic("x2", { role: "explore", bornRole: "explore", weight: 0.5 }),
  ];
  const origTable = console.table; console.table = () => {};
  const origLog = console.log; console.log = () => {};
  let rep;
  try { rep = plain(get("window").wgTopicMix()); } finally { console.table = origTable; console.log = origLog; }
  assert.strictEqual(rep.explore.hits, 1); assert.strictEqual(rep.explore.expired, 2);
  console.log("✅ wgTopicMix: 1 graduated + 2 expired -> hit-rate 1/3");
}

// 11. Regression gate: the whole-pool refill is gone, the composer is wired, brainstorm stamps src.
{
  const src = fs.readFileSync(new URL("../app/app.js", import.meta.url), "utf8");
  assert.ok(!/getWeightedRandomTopics\(state\.topics\)\.filter\(t => !isBurned\(t\)\)/.test(src), "old refill expression removed");
  assert.ok((src.match(/composeTopicQueue\(state\.topics\)/g) || []).length >= 3, "composer wired at all three refill sites");
  const brainstormPush = src.slice(src.indexOf("async function generateBrainstormTopics"), src.indexOf("async function generateTopicsForSeeds"));
  assert.ok(/src: _lastContextVariant/.test(brainstormPush), "brainstorm birth site stamps src");
  assert.ok(/ctx\.numTopics = 60/.test(brainstormPush), "brainstorm asks for 60");
  console.log("✅ regression gate: refill replaced, composer wired, stamps present");
}

// 12. lastSuccess uses lastPlayAt (ignores passive impression rec.t) and damps recently shown clusters.
{
  const { get, state } = fresh();
  const oldPlay = now - 180 * DAY;
  state.topics = [
    topic("stale played topic", { role: "core", weight: 8 }),
    topic("fresh unshown alpha", { role: "core", weight: 8 }),
    topic("fresh unshown bravo", { role: "core", weight: 8 }),
    topic("fresh unshown charlie", { role: "core", weight: 8 }),
    topic("fresh unshown delta", { role: "core", weight: 8 }),
    topic("fresh unshown echo", { role: "core", weight: 8 }),
  ];
  state.topicSignals = {
    "stale played topic": { t: now, c: { cA: { imp: 20, play: 1 } }, f: {}, lastPlayAt: oldPlay },
  };
  state.feedMix = {
    shown: [{ id: "s1", topic: "stale played topic", cluster: get("topicClusterOf")("stale played topic"), channel: "ch", sig: "s1", t: now - 1000, pos: 0 }],
  };
  let firstHits = 0;
  for (let i = 0; i < 80; i++) {
    const q = plain(get("composeTopicQueue")(state.topics, 6));
    if (q[0] === "stale played topic") firstHits += 1;
  }
  assert.ok(firstHits < 15, `recently shown topic should be damped at index 0, hit ${firstHits}/80`);
  console.log("✅ composeTopicQueue ignores passive rec.t and damps recently shown clusters");
}

// 13. Queue cluster cap is 1 when eligibleClusterCount >= size, and spacing separates stems.
{
  const { get, state } = fresh();
  const phrases = [
    "terpene profiles", "cannabis terpene extraction",
    ...Array.from({ length: 18 }, (_, i) => `unique craft${i} domain${i}`),
  ];
  state.topics = phrases.map(p => topic(p, { role: "core", weight: 8 }));
  get("buildTopicClusterIndex")();
  const q = plain(get("composeTopicQueue")(state.topics, 18));
  assert.strictEqual(q.length, 18);
  const of = get("topicClusterOf");
  assert.strictEqual(new Set(q.map(of)).size, 18, "all 18 queued topics are distinct clusters when >=18 clusters exist");
  const tA = q.indexOf("terpene profiles"), tB = q.indexOf("cannabis terpene extraction");
  if (tA !== -1 && tB !== -1) {
    assert.ok(Math.abs(tA - tB) >= 6, `terpene topics spaced apart in queue: ${tA} vs ${tB}`);
  }
  console.log("✅ queue enforces 1/cluster at scale and spaces distinctive stems");
}

// Retired topics are never composed while a live adjacent topic is available.
{
  const { get, state } = fresh();
  state.topics = [
    topic("pottery making", { role: "core", bornRole: "core", weight: 12, retiredAt: now, retiredBy: "broad-v4" }),
    topic("live adjacent thing", { role: "adjacent", weight: 5 }),
  ];
  const every = get("TOPIC_RETIRE").probeEvery;
  state.topicProbeSeq = 0;
  for (let trial = 1; trial <= 48; trial++) {
    state.topicProbeLog = {}; // isolate the cadence from the per-label cooldown
    const q = plain(get("composeTopicQueue")(state.topics, 1));
    assert.strictEqual(q.length, 1);
    if (trial % every === 0) {
      assert.deepStrictEqual(q, ["pottery making"], "the probe slot drafts the retired label");
    } else {
      assert.ok(!q.includes("pottery making"), "retired topic never selected outside the probe slot");
      assert.ok(q.includes("live adjacent thing"), "live adjacent topic fills the slot");
    }
  }
  console.log("✅ composeTopicQueue skips retired topics except in the probe slot");
}

// A retired label is still a last resort: with nothing live left, it is drafted.
{
  const { get, state } = fresh();
  state.topics = [
    topic("pottery making", { role: "adjacent", bornRole: "adjacent", weight: 6, retiredAt: now, retiredBy: "broad-v4" }),
  ];
  assert.strictEqual(get("isTooBroadTopic")("pottery making"), true, "fixture really fails the gate");
  state.topicProbeSeq = 3;                       // next call is a due slate
  const q = plain(get("composeTopicQueue")(state.topics, 1));
  assert.deepStrictEqual(q, ["pottery making"], "a due slate drafts the retired topic when nothing live exists");
  console.log("✅ composeTopicQueue falls back to a retired topic when nothing live is left");
}

// An undecided broad phrase is not a candidate: broad means unearned, and only
// a retired label is ever the last resort.
{
  const { get, state } = fresh();
  state.topics = [topic("hip hop", { role: "adjacent", bornRole: "adjacent", weight: 6 })];
  state.topicProbeSeq = 3;                       // due slate
  assert.deepStrictEqual(plain(get("composeTopicQueue")(state.topics, 1)), ["hip hop"],
    "a due slate probes the gated label when nothing live exists");
  state.topicSignals = { "hip hop": { t: now, c: { a: { imp: 3, play: 1 } }, f: { play: 1 } } };
  assert.deepStrictEqual(plain(get("composeTopicQueue")(state.topics, 1)), ["hip hop"],
    "a play makes the same phrase a normal candidate");
  console.log("✅ unearned broad phrases stay out of the queue until earned");
}

// Probe slot: a gated-but-unearned label is drafted exactly once per probeEvery slates.
{
  const { get, state } = fresh();
  const every = get("TOPIC_RETIRE").probeEvery;
  state.topics = [
    topic("live core thing", { role: "core", weight: 10, origin: "hand" }),
    topic("pottery making", { role: "adjacent", bornRole: "adjacent", weight: 6, origin: "brainstorm" }),
  ];
  assert.strictEqual(get("broadTopicRule")("pottery making"), "no-specific-token", "fixture is gated");
  state.topicProbeSeq = 0;
  for (let round = 0; round < 5; round++) {
    state.topicProbeLog = {}; // isolate the cadence from the per-label cooldown
    let hits = 0;
    for (let i = 0; i < every; i++) {
      const q = plain(get("composeTopicQueue")(state.topics, 2));
      assert.ok(q.includes("live core thing"), "the live core topic always fills the rest");
      if (q.includes("pottery making")) hits += 1;
      assert.ok(q.length <= 2 && new Set(q).size === q.length);
    }
    assert.strictEqual(hits, 1, `round ${round}: exactly one probe per ${every} slates`);
  }
  console.log("✅ probe slot drafts a gated unearned label once per probeEvery slates");
}

// The probe never duplicates a phrase and never exceeds n.
{
  const { get, state } = fresh();
  state.topics = [];
  for (let i = 0; i < 6; i++) state.topics.push(topic("core " + i, { role: "core" }));
  for (let i = 0; i < 6; i++) state.topics.push(topic("adj " + i, { role: "adjacent" }));
  for (let i = 0; i < 6; i++) state.topics.push(topic("exp " + i, { role: "explore" }));
  state.topics.push(topic("pottery making", { weight: 6, retiredAt: now, retiredUntil: now + DAY, retiredBy: "broad-v4" }));
  state.topics.push(topic("hip hop", { weight: 6, origin: "brainstorm", role: "adjacent" }));
  state.topicProbeSeq = 0;
  for (let trial = 0; trial < 40; trial++) {
    for (const n of [1, 3, 8, 30]) {
      const q = plain(get("composeTopicQueue")(state.topics, n));
      assert.ok(q.length <= n, `size ${q.length} <= ${n}`);
      assert.strictEqual(new Set(q).size, q.length, "no duplicate phrases");
    }
  }
  console.log("✅ probe never duplicates a phrase nor exceeds the slate size");
}

// Only retired records: a not-due slate is empty, a due slate drafts one probe.
{
  const { get, state } = fresh();
  const phrases = ["pottery making", "hip hop", "pop music", "trap music", "music video"];
  state.topics = phrases.map(p =>
    topic(p, { weight: 6, retiredAt: now, retiredUntil: now + DAY, retiredBy: "broad-v4" }));
  state.topicProbeSeq = 0;
  state.topicProbeLog = {};
  assert.strictEqual(plain(get("composeTopicQueue")(state.topics, 5)).length, 0, "not due: nothing is drafted");
  state.topicProbeSeq = 3;                       // next call is due
  const due = plain(get("composeTopicQueue")(state.topics, 5));
  assert.strictEqual(due.length, 1, "a due slate drafts exactly one probe");
  state.topicProbeSeq = 7;
  assert.strictEqual(plain(get("composeTopicQueue")(state.topics, 5)).length, 1, "due but all cooling: one last resort");
  for (const k of Object.keys(state.topicProbeLog)) state.topicProbeLog[k] = now - 8 * DAY;
  state.topicProbeSeq = 11;
  assert.strictEqual(plain(get("composeTopicQueue")(state.topics, 5)).length, 1, "cooldown elapsed: one probe");
  console.log("✅ retired-only pool follows the cadence, the cooldown, and the last resort");
}

// Per-label probe cooldown: a probed label rests; another gated label still probes.
{
  const { get, state } = fresh();
  const cfg = get("TOPIC_RETIRE");
  const saved = cfg.probeEvery;
  cfg.probeEvery = 1;
  try {
    state.topics = [
      topic("live core thing", { role: "core", weight: 10, origin: "hand" }),
      topic("pottery making", { weight: 6, origin: "brainstorm", role: "adjacent" }),
    ];
    state.topicProbeSeq = 0;
    state.topicProbeLog = {};
    const runs = [];
    for (let i = 0; i < 4; i++) {
      if (i === 1) state.topics.push(topic("hip hop", { weight: 6, origin: "brainstorm", role: "adjacent" }));
      runs.push(plain(get("composeTopicQueue")(state.topics, 2)));
    }
    assert.ok(runs[0].includes("pottery making"), "first composition probes the gated label");
    runs.slice(1).forEach((q, i) => assert.ok(!q.includes("pottery making"), `composition ${i + 2} respects cooldown`));
    assert.ok(runs[1].includes("hip hop"), "cooldown is per label: a second gated label still probes");
    assert.ok(state.topicProbeLog["pottery making"] > 0, "probe stamped");
  } finally { cfg.probeEvery = saved; }
  console.log("✅ probe cooldown is per label");
}

// No eligible topics: a gated-only pool follows the same cadence.
{
  const { get, state } = fresh();
  state.topics = ["pottery making", "hip hop", "pop music"].map(p => topic(p, { weight: 6, origin: "brainstorm", role: "adjacent" }));
  state.topicProbeSeq = 0;
  state.topicProbeLog = {};
  assert.strictEqual(plain(get("composeTopicQueue")(state.topics, 5)).length, 0, "not due: nothing is drafted");
  state.topicProbeSeq = 3;
  const a = plain(get("composeTopicQueue")(state.topics, 5));
  assert.strictEqual(a.length, 1, "a due slate drafts exactly one gated probe");
  assert.strictEqual(Object.keys(state.topicProbeLog).length, 1, "the drafted label is stamped");
  const b = plain(get("composeTopicQueue")(state.topics, 5));
  assert.strictEqual(b.length, 0, "not due: nothing is drafted while the labels cool down");
  console.log("✅ gated-only pool follows the cadence");
}

// A retired label is "ignored" by construction (impressions, no plays), and the
// probe exists to test exactly those. The ignored heuristic must not starve them.
{
  const { get, state } = fresh();
  state.topics = [
    topic("pottery making", { role: "adjacent", bornRole: "adjacent", weight: 6, retiredAt: now, retiredBy: "broad-v4" }),
  ];
  state.topicSignals = { "pottery making": sig({ imp: 12 }) };
  assert.strictEqual(get("isIgnoredTopic")("pottery making"), true, "fixture is ignored by the ledger");
  assert.strictEqual(get("isTopicRetired")(state.topics[0]), true, "fixture is retired");
  state.topicProbeSeq = 3;                       // due slate
  const q = plain(get("composeTopicQueue")(state.topics, 1));
  assert.deepStrictEqual(q, ["pottery making"], "a due slate probes a retired label the ledger calls ignored");
  console.log("✅ a retired label is probed even though the ledger marks it ignored");
}

// The probe cadence counts composition attempts. A feed with nothing live
// composes no slates at all, so a slate-only counter could never reach a due
// point; the per-label cooldown is the real rate limit on probes.
{
  const { get, state } = fresh();
  state.topics = [
    topic("pottery making", { role: "adjacent", bornRole: "adjacent", weight: 6, retiredAt: now, retiredBy: "broad-v4" }),
  ];
  state.topicProbeSeq = 0;
  // Not due, and the only label is cooling down: the attempt composes nothing.
  state.topicProbeLog = { "pottery making": now };
  assert.deepStrictEqual(plain(get("composeTopicQueue")(state.topics, 1)), [], "not due");
  assert.strictEqual(state.topicProbeSeq, 1, "the empty attempt advances the counter");
  assert.deepStrictEqual(plain(get("composeTopicQueue")(state.topics, 1)), [], "still not due");
  assert.strictEqual(state.topicProbeSeq, 2);
  // The fourth attempt is due: a cooling label still gets one last resort.
  assert.deepStrictEqual(plain(get("composeTopicQueue")(state.topics, 1)), [], "third attempt is not due");
  const q = plain(get("composeTopicQueue")(state.topics, 1));
  assert.deepStrictEqual(q, ["pottery making"], "a due attempt serves one last resort");
  assert.strictEqual(state.topicProbeSeq, 4, "the due attempt advances the counter");
  console.log("✅ the probe cadence counts attempts and always revives a dead pool");
}

// Live feed with a REAL retired label: retirement requires 8+ impressions and
// no play, which is exactly the ignored ledger. The probe must still reach it,
// lead the slate on due ticks, and survive the like-mine queue filter.
{
  const { get, state } = fresh();
  const every = get("TOPIC_RETIRE").probeEvery;
  state.topics = [];
  for (let i = 0; i < 6; i++) state.topics.push(topic(`kiln core ${i}`, { role: "core", weight: 8, origin: "like-mined" }));
  for (let i = 0; i < 6; i++) state.topics.push(topic(`glaze adjacent ${i}`, { role: "adjacent", weight: 5, origin: "brainstorm" }));
  state.topics.push(topic("pottery making", { role: "adjacent", bornRole: "adjacent", weight: 6, origin: "brainstorm",
    retiredAt: now, retiredUntil: now + DAY, retiredBy: "broad-v4" }));
  state.topicSignals = { "pottery making": sig({ imp: 12 }) };
  assert.strictEqual(get("isIgnoredTopic")("pottery making"), true, "fixture is ignored, as every retired label is");
  state.topicProbeSeq = 0;
  let drafted = 0;
  let dueSlate = null;
  for (let tick = 1; tick <= 8; tick++) {
    state.topicProbeLog = {}; // isolate the cadence from the per-label cooldown
    const q = plain(get("composeTopicQueue")(state.topics, 8));
    assert.strictEqual(q.length, 8, `tick ${tick}: the slate stays full`);
    assert.strictEqual(new Set(q).size, q.length, "no duplicates");
    if (tick % every === 0) {
      assert.strictEqual(q[0], "pottery making", `tick ${tick}: the probe leads the due slate`);
      dueSlate = q;
    } else {
      assert.ok(!q.includes("pottery making"), `tick ${tick}: not due, not drafted`);
    }
    if (q.includes("pottery making")) drafted += 1;
  }
  assert.strictEqual(drafted, 2, "drafted on exactly the 2 due ticks of 8");

  // A corroborated like runs the like-mine filter, which drops pending brainstorm
  // guesses. The drafted probe is one, and must still be there to be fetched.
  state.smartFeedTopicsQueue = dueSlate.slice();
  assert.ok(dueSlate.some(p => p.startsWith("glaze adjacent")), "fixture slate holds other brainstorm guesses");
  state.ratingStates = {
    lk0: { r: 5, t: now - 1000, v: { id: "lk0", title: "Raku Firing Basics", matchedTopics: ["raku firing"] } },
    lk1: { r: 5, t: now, v: { id: "lk1", title: "Raku Firing Night" } }
  };
  get("applyMinedTopics")("lk1", [{ topic: "raku firing", tier: "A" }]);
  assert.ok(state.smartFeedTopicsQueue.includes("pottery making"), "the probe survives the like-mine filter");
  assert.ok(!state.smartFeedTopicsQueue.some(p => p.startsWith("glaze adjacent")), "the filter still dropped the other guesses");
  console.log("✅ a retired (ignored) label is probed on due ticks, leads the slate, and survives the like-mine filter");
}

// Dead feed: the fill loop recomposes every 1.5 s on an empty queue. Rapid
// compositions must honour the per-label cooldown — each label once — and the
// all-cooling last resort fires at most once per day.
{
  const { get, state, store } = fresh();
  const retired = p => topic(p, { role: "adjacent", bornRole: "adjacent", weight: 6, origin: "brainstorm",
    retiredAt: now, retiredUntil: now + DAY, retiredBy: "broad-v4" });
  state.topics = [retired("pottery making"), retired("hip hop")];
  state.topicSignals = { "pottery making": sig({ imp: 12 }), "hip hop": sig({ imp: 12 }) };
  state.topicProbeSeq = 0;
  state.topicProbeLog = {};
  state.topicProbeLastResortAt = 0;
  const served = [];
  for (let i = 0; i < 40; i++) served.push(...plain(get("composeTopicQueue")(state.topics, 5)));
  assert.strictEqual(served.length, 2, `40 rapid compositions served ${served.length} probes`);
  assert.deepStrictEqual(served.slice().sort(), ["hip hop", "pottery making"], "each label once");

  // Every label was just probed: one last resort, then nothing for a day.
  state.topicProbeLog = { "pottery making": now, "hip hop": now };
  state.topicProbeLastResortAt = 0;
  const lastResort = [];
  for (let i = 0; i < 40; i++) lastResort.push(...plain(get("composeTopicQueue")(state.topics, 5)));
  assert.strictEqual(lastResort.length, 1, `all cooling: ${lastResort.length} last-resort probes in 40 compositions`);
  const key = get("getProfileKey")("topic_probe_last_resort_at");
  assert.strictEqual(JSON.parse(store.get(key)), state.topicProbeLastResortAt, "the last-resort stamp is persisted");
  state.topicProbeLastResortAt = Date.now() - 25 * 3600e3;   // a day later
  const later = [];
  for (let i = 0; i < 4; i++) later.push(...plain(get("composeTopicQueue")(state.topics, 5)));
  assert.strictEqual(later.length, 1, "a day later the last resort may serve once more");
  console.log("✅ a dead feed probes each label once per cooldown and the last resort once per day");

  // An off-cooldown serve must not open the all-cooling fallback on the same
  // day: one label leaves cooldown, the other keeps cooling, and nothing else
  // is served behind the daily window.
  state.topicProbeSeq = 0;
  state.topicProbeLog = { "pottery making": now - 8 * DAY, "hip hop": now };
  state.topicProbeLastResortAt = now;
  const mixed = [];
  for (let i = 0; i < 8; i++) mixed.push(...plain(get("composeTopicQueue")(state.topics, 5)));
  assert.deepStrictEqual(mixed, ["pottery making"], "the off-cooldown label is served once, the cooling one never");
  assert.ok(state.topicProbeLastResortAt >= now, "the dead-feed stamp advanced");
  console.log("✅ off-cooldown serves and the daily fallback never stack");
}

console.log("\nAll topic queue tests passed.");
