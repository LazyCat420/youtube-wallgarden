// Broad / vague topic purge & category+subcategory specificity gate.
import assert from "node:assert";
import { boot, plain } from "./_boot.mjs";

const now = Date.now();
console.log("Running Broad Topic Purge Tests...\n");

// 1. isTooBroadTopic rejects bare formats, durations, single words, and unanchored umbrellas.
{
  const { get } = boot();
  const isBroad = get("isTooBroadTopic");
  const shouldPurge = [
    "",
    "music video",
    "pop music",
    "hip hop",
    "trap music",
    "trap music video",
    "trap beat",
    "experimental music",
    "instrumental music",
    "electronic dance music",
    "gardening",
    "gardening techniques",
    "aquascape",
    "hyperpop",
    "neurochemistry",
    "110 minute video",
    "extended duration content",
    "podcast interview",
    "celebrity interview",
    "comedy performance",
    "standup routine",
    "stand-up comedy special",
    "youtube gaming short",
    "short form gaming clip",
    "gaming highlight reel",
    "streamer clips",
    "video game commentary",
    "tech news roundup",
    "tech industry news",
    "local news story",
    "television series",
    "2026 comedy release",
    "2024 gardening",
    "2015 gardening",
    "2020 pop music",
    "2018 tech news",
    "software engineering",
    "crypto market analysis",
  ];
  shouldPurge.forEach(p => {
    assert.strictEqual(isBroad(p), true, `expected "${p}" to be flagged too broad`);
  });

  const shouldKeep = [
    "70's music videos",
    "70\u2019s music videos",
    "70s music videos",
    "1980s music videos",
    "1980s fashion",
    "1988 japanese city pop",
    "2003 dnb nostalgia",
    "ambient techno",
    "jazz piano playlist",
    "folk guitar music",
    "horror punk theme song",
    "retro gaming music",
    "punk rock interviews",
    "software architecture",
    "woodworking safety",
    "raised bed gardening",
    "permaculture swales",
    "soil brix",
    "terpene profiles",
    "cannabis terpene extraction",
    "gpu compute optimization",
    "atmospheric liquid dnb",
    "project pat",
    "sourdough fermentation",
    "raku kiln reduction",
    "high-performance computing",
    "lo-fi hip hop",
    "café acoustic jazz",
    "渡辺香津美 ライブ",
    "シティポップ",
  ];
  shouldKeep.forEach(p => {
    assert.strictEqual(isBroad(p), false, `expected "${p}" to be kept`);
  });
  console.log("✅ isTooBroadTopic classifies broad vs paired specific topics");
}

// Retirement fixture: imp/play live in state.topicSignals[phrase].c[client].
const sig = (imp, play = 0) => ({ t: now, c: { cA: { imp, play } }, f: {} });
const likeOn = (state, id, phrase) => {
  state.ratingStates[id] = { r: 5, t: now, v: { id, title: phrase, discoveryTopic: phrase } };
};
function fixture() {
  const b = boot();
  const { state } = b;
  state.topics = [
    { phrase: "pottery making", weight: 10, origin: "like-mined", role: "core", bornRole: "core", addedAt: now },
    { phrase: "skit comedy", weight: 10, origin: "like-mined", role: "core", addedAt: now },
    { phrase: "music video", weight: 8, origin: "like-mined", role: "core", addedAt: now },
    { phrase: "hip hop", weight: 8, origin: "hand", role: "core", addedAt: now },
    { phrase: "drama", weight: -10, addedAt: now },
    { phrase: "pop music", weight: 6, origin: "like-mined", role: "core", addedAt: now },
    { phrase: "raku kiln reduction", weight: 12, origin: "like-mined", role: "core", addedAt: now },
  ];
  state.topicSignals = {
    "pottery making": sig(12, 0),
    "skit comedy": sig(3, 5),
    "music video": sig(20, 0),
    "hip hop": sig(20, 0),
    "drama": sig(20, 0),
    "pop music": sig(4, 0),
    "raku kiln reduction": sig(20, 0),
  };
  likeOn(state, "L1", "music video");
  state.likedTopics = ["music video", "pottery making", "hip hop", "raku kiln reduction"];
  state.smartFeedTopicsQueue = ["pottery making", "music video", "hip hop", "70's music videos"];
  state.smartFeedSuggestionPool = [
    { id: "v1", _topic: "pottery making", title: "wheel throwing" },
    { id: "v2", _topic: "pop music", title: "random pop" },
  ];
  return b;
}
const byPhrase = (list) => Object.fromEntries(list.map(x => [x.phrase, x.reason]));

// 2. Decision order: retire only the unengaged gate-failing topic; spare the rest with reasons.
{
  const { get, state } = fixture();
  const isBroad = get("isTooBroadTopic");
  ["pottery making", "skit comedy", "music video", "hip hop", "drama", "pop music"]
    .forEach(p => assert.strictEqual(isBroad(p), true, `fixture "${p}" must fail the gate`));
  assert.strictEqual(isBroad("raku kiln reduction"), false);

  const before = state.topics.length;
  const res = plain(get("retireBroadTopics")({}));
  assert.strictEqual(res.dryRun, false);
  assert.strictEqual(res.before, before);
  assert.strictEqual(res.after, before);
  assert.strictEqual(state.topics.length, before, "retirement never shortens state.topics");
  assert.deepStrictEqual(res.retired, [{ phrase: "pottery making", reason: "broad-retired" }]);

  const spared = byPhrase(res.spared);
  assert.strictEqual(spared["skit comedy"], "played");
  assert.strictEqual(spared["music video"], "liked");
  assert.strictEqual(spared["hip hop"], "hand");
  assert.strictEqual(spared["drama"], "neg-weight");
  assert.strictEqual(spared["pop music"], "undecided");
  assert.strictEqual(spared["raku kiln reduction"], "gate-pass");

  const t = state.topics.find(x => x.phrase === "pottery making");
  assert.ok(t, "retired topic still present");
  assert.ok(typeof t.retiredAt === "number" && t.retiredAt > 0, "retiredAt set");
  assert.strictEqual(t.retiredBy, "broad-v4");
  assert.strictEqual(t.role, "adjacent");
  assert.strictEqual(t.bornRole, "adjacent");
  assert.ok(t.weight <= 6, "weight capped at 6");

  for (const p of ["skit comedy", "music video", "hip hop", "drama", "pop music", "raku kiln reduction"]) {
    const x = state.topics.find(y => y.phrase === p);
    assert.ok(x, `${p} kept`);
    assert.strictEqual(x.retiredAt, undefined, `${p} not marked`);
  }
  assert.strictEqual(state.topics.find(x => x.phrase === "raku kiln reduction").role, "core");
  assert.strictEqual(state.topics.find(x => x.phrase === "skit comedy").role, "core");
  console.log("✅ retireBroadTopics retires unengaged broad topics and spares played/liked/hand/burn/undecided/specific");
}

// 3. dryRun reports the same retirements and mutates nothing.
{
  const { get, state } = fixture();
  const snap = plain(state.topics);
  const dry = plain(get("retireBroadTopics")({ dryRun: true }));
  assert.strictEqual(dry.dryRun, true);
  assert.deepStrictEqual(plain(state.topics), snap, "dry run leaves state.topics untouched");
  const real = plain(get("retireBroadTopics")({}));
  assert.deepStrictEqual(dry.retired, real.retired, "dry run predicts the real retirement list");
  // Backwards-compatible alias.
  const { get: get2, state: state2 } = fixture();
  const snap2 = plain(state2.topics);
  const alias = plain(get2("window").wgPurgeBroadTopics(true));
  assert.deepStrictEqual(alias.retired, dry.retired);
  assert.deepStrictEqual(plain(state2.topics), snap2);
  console.log("✅ dryRun predicts retirements without mutating; wgPurgeBroadTopics alias kept");
}

// 4. Idempotence: a second run changes nothing and retires nothing new.
{
  const { get, state } = fixture();
  get("retireBroadTopics")({});
  const snap = plain(state.topics);
  const second = plain(get("retireBroadTopics")({}));
  assert.deepStrictEqual(second.retired, [], "second run retires nothing new");
  assert.deepStrictEqual(plain(state.topics), snap, "second run leaves state identical");
  console.log("✅ retireBroadTopics is idempotent");
}

// 5. Liked labels and the suggestion pool are never touched; the fetch queue
// only loses the phrases that were just retired (it is transient work).
{
  const { get, state } = fixture();
  const liked = JSON.stringify(state.likedTopics);
  const pool = JSON.stringify(state.smartFeedSuggestionPool);
  const res = plain(get("retireBroadTopics")({}));
  assert.ok(res.retired.length > 0, "the run actually retired something");
  assert.strictEqual(JSON.stringify(state.likedTopics), liked, "likedTopics byte-identical");
  assert.strictEqual(JSON.stringify(state.smartFeedSuggestionPool), pool, "suggestion pool byte-identical");
  const retiredKeys = new Set(res.retired.map(r => get("normalizeTopic")(r.phrase)));
  state.smartFeedTopicsQueue.forEach(p => {
    assert.ok(!retiredKeys.has(get("normalizeTopic")(p)), `retired phrase "${p}" left the queue`);
  });
  console.log("✅ retirement preserves likedTopics and the suggestion pool, and unqueues retired phrases");
}

// 5b. A hand-added topic is the user's decision: the gate never demotes it.
{
  const { get, state } = boot();
  const t = { phrase: "hip hop", weight: 8, origin: "hand", role: "core", bornRole: "core", addedAt: now };
  state.topics = [t];
  assert.strictEqual(get("topicRole")(t, {}), "core", "hand-added broad topic stays core");
  const res = plain(get("retireBroadTopics")({}));
  assert.ok(res.spared.some(s => s.reason === "hand"), "hand is spared by name");
  assert.ok(!t.retiredAt, "hand topic never retired");
  console.log("✅ hand-added broad topics stay core and are never retired");
}

// 6. topicRole honours retiredAt; promoteTopicRole un-retires.
{
  const { get, state } = boot();
  const topicRole = get("topicRole");
  assert.strictEqual(topicRole({ phrase: "hip hop", role: "core", bornRole: "core", retiredAt: 1 }, {}), "adjacent");
  state.topics = [{
    phrase: "pottery making", weight: 6, origin: "like-mined", role: "adjacent", bornRole: "adjacent",
    retiredAt: now, retiredBy: "broad-v4", addedAt: now,
  }];
  assert.strictEqual(get("promoteTopicRole")("pottery making", "play"), true);
  const t = state.topics[0];
  assert.strictEqual(t.role, "core");
  assert.ok(!("retiredAt" in t), "retiredAt cleared");
  assert.ok(!("retiredBy" in t), "retiredBy cleared");
  assert.strictEqual(topicRole(t, {}), "core");
  console.log("✅ topicRole demotes retired topics; promoteTopicRole un-retires");
}

// 7. purgeUnearnedTopics v4 logs retiredBroad once; a second call is a no-op.
{
  const { get, state, store } = fixture();
  const key = get("getProfileKey");
  const n = state.topics.length;
  get("purgeUnearnedTopics")();
  assert.strictEqual(Number(JSON.parse(store.get(key("topic_purge_version")))), 4);
  const log = JSON.parse(store.get(key("topic_purge_log")));
  assert.strictEqual(log.version, 4);
  assert.ok(Array.isArray(log.retiredBroad), "log records retiredBroad");
  assert.ok(log.retiredBroad.map(x => (typeof x === "string" ? x : x.phrase)).includes("pottery making"));
  assert.strictEqual(state.topics.length, n, "v4 migration keeps every topic");
  assert.ok(state.topics.find(t => t.phrase === "pottery making").retiredAt);

  const snapTopics = plain(state.topics);
  const snapLog = store.get(key("topic_purge_log"));
  get("purgeUnearnedTopics")();
  assert.deepStrictEqual(plain(state.topics), snapTopics, "second purge run is a no-op");
  assert.strictEqual(store.get(key("topic_purge_log")), snapLog, "log not rewritten");
  console.log("✅ purgeUnearnedTopics v4 logs retiredBroad and runs once");
}

// 8. applyMinedTopics stores a broad mined topic as retired-on-arrival instead of dropping it.
{
  const { get, state } = boot();
  state.ratingStates = { x1: { r: 5, t: now, v: { id: "x1", title: "1977 Funk Music Video Live" } } };
  state.topics = [
    { phrase: "70's music videos", weight: 8, origin: "like-mined", role: "core", addedAt: now },
  ];
  get("applyMinedTopics")("x1", [
    { topic: "110 minute video", tier: "A" },
    { topic: "70s funk live session", tier: "A" },
  ]);
  const broad = state.topics.find(t => t.phrase === "110 minute video");
  assert.ok(broad, "broad mined topic kept, not dropped");
  assert.ok(broad.retiredAt, "broad mined topic retired on arrival");
  assert.strictEqual(broad.retiredBy, "broad-v4");
  assert.strictEqual(broad.role, "adjacent");
  assert.strictEqual(get("topicRole")(broad, {}), "adjacent");
  const specific = state.topics.find(t => t.phrase === "70s funk live session");
  assert.ok(specific && !specific.retiredAt, "specific mined topic accepted live");
  assert.ok(state.minedVideos.x1, "minedVideos marker still stamped");
  console.log("✅ applyMinedTopics retires broad mined topics at intake instead of dropping them");
}

// 9. A retired broad label with earned evidence is un-retired at intake instead of re-retired.
{
  const { get, state } = boot();
  state.ratingStates = { x1: { r: 5, t: now, v: { id: "x1", title: "Funk Compilation" } } };
  state.topicSignals = { "funk mix": { t: now, c: { b1: { imp: 4, play: 2 } }, f: { play: 2 } } };
  state.topics = [
    { phrase: "funk mix", weight: 6, origin: "like-mined", role: "adjacent", bornRole: "adjacent", addedAt: now, retiredAt: now, retiredBy: "broad-v4" },
  ];
  assert.strictEqual(get("isTooBroadTopic")("funk mix"), true, "fixture phrase fails the gate");
  get("applyMinedTopics")("x1", [{ topic: "funk mix", tier: "A" }]);
  const t = state.topics.find(x => x.phrase === "funk mix");
  assert.ok(t, "topic still present");
  assert.ok(!t.retiredAt, "played broad topic is un-retired at intake");
  assert.ok(!t.retiredBy, "retirement marker cleared");
  console.log("✅ applyMinedTopics leaves an earned broad topic live");
}

// 10. Un-retiring at intake uses the same earned predicate the queue uses:
// open-only and second-liked-video evidence must leave the topic queue-eligible.
{
  const { get, state } = boot();
  state.ratingStates = { x1: { r: 5, t: now, v: { id: "x1", title: "Funk Compilation" } } };
  state.topicSignals = { "funk mix": { t: now, c: { b1: { imp: 3, open: 1 } } } };
  state.topics = [
    { phrase: "funk mix", weight: 6, origin: "like-mined", role: "adjacent", bornRole: "adjacent", addedAt: now, retiredAt: now, retiredBy: "broad-v4" },
  ];
  get("applyMinedTopics")("x1", [{ topic: "funk mix", tier: "A" }]);
  const t = state.topics.find(x => x.phrase === "funk mix");
  assert.ok(!t.retiredAt, "open-only evidence un-retires at intake");
  assert.ok(t.earnedAt, "intake stamps earnedAt so the queue agrees");
  assert.ok(get("composeTopicQueue")(state.topics, 1).includes("funk mix"), "un-retired topic is queue-eligible");
  console.log("✅ open-only evidence un-retires a broad topic and the queue agrees");
}

{
  const { get, state } = boot();
  state.ratingStates = {
    x0: { r: 5, t: now, v: { id: "x0", title: "Funk Compilation" } },
    x1: { r: 5, t: now, v: { id: "x1", title: "Funk Compilation II" } },
  };
  state.minedVideos = { x0: { topics: ["funk mix"], title: "Funk Compilation" } };
  state.topics = [
    { phrase: "funk mix", weight: 6, origin: "like-mined", role: "adjacent", bornRole: "adjacent", addedAt: now, retiredAt: now, retiredBy: "broad-v4" },
  ];
  get("applyMinedTopics")("x1", [{ topic: "funk mix", tier: "A" }]);
  const t = state.topics.find(x => x.phrase === "funk mix");
  assert.ok(!t.retiredAt, "a second liked video un-retires at intake");
  assert.ok(get("composeTopicQueue")(state.topics, 1).includes("funk mix"), "queue accepts it on the same evidence");
  console.log("✅ second-liked-video evidence un-retires a broad topic and the queue agrees");
}

const ledger = (imp) => ({ t: now, c: { cA: { imp } }, f: {} });
const gen = (phrase, over = {}) => ({ phrase, weight: 6, origin: "brainstorm", role: "adjacent", bornRole: "adjacent", addedAt: now, ...over });

// broadTopicRule names the rule; isTooBroadTopic is exactly "some rule fired".
{
  const { get } = boot();
  const rule = get("broadTopicRule");
  const isBroad = get("isTooBroadTopic");
  assert.strictEqual(rule("shoegaze"), "single-token");
  assert.strictEqual(rule("gardening"), "single-token");
  assert.strictEqual(rule("pop music"), "no-specific-token");
  ["shoegaze", "gardening", "pop music", "pottery making", "terpene profiles", "70s music videos"].forEach(p => {
    assert.strictEqual(isBroad(p), rule(p) !== "", `verdict and rule agree on "${p}"`);
  });
  console.log("✅ broadTopicRule names the rule and isTooBroadTopic agrees with it");
}

// Single-token phrases are spared; a no-specific-token phrase with the same ledger retires.
{
  const { get, state } = boot();
  state.topics = [gen("shoegaze"), gen("pottery making")];
  state.topicSignals = { "shoegaze": ledger(10), "pottery making": ledger(10) };
  const res = plain(get("retireBroadTopics")({}));
  assert.deepStrictEqual(res.spared.find(x => x.phrase === "shoegaze"), { phrase: "shoegaze", reason: "single-token" });
  assert.ok(res.retired.some(x => x.phrase === "pottery making"), "no-specific-token phrase retired");
  assert.ok(!state.topics[0].retiredAt && state.topics[1].retiredAt);
  console.log("✅ single-token phrases are spared, no-specific-token phrases retire");
}

// fermentation: the qualifier flips the verdict, so the label is spared.
// The contract's reason order checks single-token first, so a one-word label
// is reported as "single-token"; it is never retired either way.
{
  const { get, state } = boot();
  assert.strictEqual(get("isTooBroadTopic")("fermentation techniques"), false, "qualifier passes the gate");
  state.topics = [gen("fermentation")];
  state.topicSignals = { "fermentation": ledger(10) };
  const res = plain(get("retireBroadTopics")({}));
  assert.strictEqual(res.retired.length, 0);
  const sp = res.spared.find(x => x.phrase === "fermentation");
  assert.ok(sp && ["single-token", "qualifier-flips"].includes(sp.reason), JSON.stringify(sp));
  assert.ok(!state.topics[0].retiredAt);
  console.log("✅ fermentation spared (qualifier flips the gate)");
}

// Budget: retiring every gate-failing label is blocked unless forced.
{
  const { get, state } = boot();
  const phrases = ["pop music", "pottery making", "hip hop", "trap music", "music video", "podcast interview",
    "comedy performance", "tech news roundup", "experimental music", "instrumental music", "television series", "streamer clips"];
  state.topics = phrases.map(p => gen(p));
  state.topicSignals = Object.fromEntries(phrases.map(p => [p, ledger(10)]));
  const snap = plain(state.topics);
  const res = plain(get("retireBroadTopics")());
  assert.strictEqual(res.blocked, "budget");
  assert.deepStrictEqual(res.retired, []);
  assert.strictEqual(res.wouldRetire.length, 12);
  assert.deepStrictEqual(plain(state.topics), snap, "blocked sweep mutates nothing");
  const forced = plain(get("retireBroadTopics")({ force: true }));
  assert.ok(!forced.blocked);
  assert.strictEqual(forced.retired.length, 12);
  assert.ok(state.topics.every(t => t.retiredAt));
  console.log("✅ retire budget blocks a mass sweep; force overrides");
}

// Retirement lapses at retiredUntil; the record is normal-eligible again.
{
  const { get, state } = boot();
  const t = gen("pottery making", { role: "core", bornRole: "core", origin: "hand" });
  get("markTopicRetired")(t);
  assert.ok(t.retiredUntil > Date.now());
  const isRet = get("isTopicRetired");
  assert.strictEqual(isRet(t), true);
  assert.strictEqual(isRet(t, t.retiredUntil + 1), false, "expired after retiredUntil");
  t.retiredUntil = Date.now() - 1;
  state.topics = [t];
  assert.deepStrictEqual(plain(get("composeTopicQueue")(state.topics, 1)), ["pottery making"], "eligible again");
  console.log("✅ retirement expires at retiredUntil");
}

// A play on a retired phrase revokes the retirement.
{
  const { get, state } = boot();
  get("getClientId");
  state.topics = [gen("pottery making", { retiredAt: now, retiredUntil: now + 86400e3, retiredBy: "broad-v4" })];
  get("recordTopicSignal")("pottery making", "play", "vid-1");
  const t = state.topics[0];
  assert.ok(!t.retiredAt && !t.retiredBy && !t.retiredUntil, "retirement cleared");
  assert.ok(t.earnedAt, "earnedAt stamped");
  console.log("✅ a play revokes a retirement");
}

// A legacy retirement (no retiredUntil) still expires instead of lasting forever.
{
  const { get, state } = boot();
  const isRet = get("isTopicRetired");
  const legacy = gen("live jazz performance", { retiredAt: now - 40 * 86400e3, retiredBy: "broad-v4" });
  assert.strictEqual(isRet(legacy), false, "40-day-old retirement without retiredUntil has lapsed");
  const fresh = gen("trap music video", { retiredAt: now - 86400e3, retiredBy: "broad-v4" });
  assert.strictEqual(isRet(fresh), true, "a 1-day-old legacy retirement still holds");
  state.topics = [legacy];
  state.topicProbeSeq = 3;                       // the next slate is a due one
  assert.deepStrictEqual(plain(get("composeTopicQueue")(state.topics, 1)), ["live jazz performance"], "legacy label is drafted again");
  console.log("✅ a retirement without retiredUntil expires from retiredAt");
}

// A play clears the probe cooldown even when the label was never retired.
{
  const { get, state } = boot();
  state.topics = [gen("shoegaze", { role: "adjacent", weight: 6 })];
  state.topicProbeLog = { shoegaze: now };
  get("recordTopicSignal")("shoegaze", "play", "vid-2");
  assert.ok(!(state.topicProbeLog || {}).shoegaze, "probe stamp cleared on play");
  assert.ok(!state.topics[0].retiredAt, "gated label was never retired");
  console.log("✅ a play clears a gated label's probe cooldown");
}

// An expired retirement gets a grace window before the sweep can retire it again.
{
  const { get, state } = boot();
  state.topics = [gen("pottery making")];
  state.topicSignals = { "pottery making": ledger(8) };
  plain(get("retireBroadTopics")({}));
  const t = state.topics[0];
  assert.ok(t.retiredAt);
  t.retiredUntil = Date.now() - 1;
  const r1 = plain(get("retireBroadTopics")({}));
  assert.deepStrictEqual(r1.spared.find(x => x.phrase === "pottery making"), { phrase: "pottery making", reason: "grace" });
  assert.ok(t.retiredExpiredAt, "grace stamped");
  const r2 = plain(get("retireBroadTopics")({}));
  assert.strictEqual(r2.spared.find(x => x.phrase === "pottery making").reason, "grace");
  assert.strictEqual(r2.retired.length, 0);
  t.retiredExpiredAt = Date.now() - 31 * 86400e3;
  const r3 = plain(get("retireBroadTopics")({}));
  assert.ok(r3.retired.some(x => x.phrase === "pottery making"), "retired again after the grace window");
  assert.ok(t.retiredUntil > Date.now() && !t.retiredExpiredAt);
  console.log("✅ expired retirement gets a grace window, then can retire again");
}

// A budget-blocked sweep is inert: no grace stamp is written, so the window is
// not spent by a sweep that retired nothing.
{
  const { get, state } = boot();
  const labels = Array.from({ length: 12 }, (_, i) => gen(`music video ${i}`));
  labels[0].retiredAt = Date.now() - 40 * 86400e3;
  labels[0].retiredUntil = Date.now() - 10 * 86400e3;
  state.topics = labels;
  state.topicSignals = Object.fromEntries(labels.map(t => [t.phrase, ledger(10)]));
  const before = JSON.stringify(state.topics);
  const res = plain(get("retireBroadTopics")({}));
  assert.strictEqual(res.blocked, "budget", "the sweep is over budget");
  assert.deepStrictEqual(res.retired, [], "nothing retired");
  assert.strictEqual(JSON.stringify(state.topics), before, "a blocked sweep mutates nothing");
  console.log("✅ a budget-blocked sweep leaves the grace window untouched");
}

// dryRun is an exact forecast: it reports the same labels the real sweep
// spares and retires, including the grace decision.
{
  const { get, state } = boot();
  const expired = gen("pottery making");
  expired.retiredAt = Date.now() - 40 * 86400e3;
  expired.retiredUntil = Date.now() - 10 * 86400e3;
  state.topics = [expired, gen("hip hop")];
  state.topicSignals = { "pottery making": ledger(10), "hip hop": ledger(10) };
  const dry = plain(get("retireBroadTopics")({ dryRun: true }));
  const real = plain(get("retireBroadTopics")({}));
  assert.deepStrictEqual(dry.spared.map(x => x.reason).sort(), real.spared.map(x => x.reason).sort(),
    "dryRun forecasts the same spared reasons");
  const dryRetired = (dry.wouldRetire || dry.retired || []).map(x => x.phrase);
  assert.deepStrictEqual(dryRetired, real.retired.map(x => x.phrase),
    "dryRun forecasts the same retired labels");
  console.log("✅ dryRun forecasts the real sweep exactly");
}

// Persisted probe logs are user data: invalid shapes and non-numeric stamps
// must read as "never probed", never poison the cooldown arithmetic.
{
  const { get } = boot();
  assert.deepStrictEqual(plain(get("sanitizeTopicProbeLog")([])), {}, "an array is not a log");
  assert.deepStrictEqual(plain(get("sanitizeTopicProbeLog")("nope")), {}, "a string is not a log");
  assert.deepStrictEqual(
    plain(get("sanitizeTopicProbeLog")({ a: "2026-12-01T00:00:00Z", b: null, c: 12 })),
    { c: 12 },
    "only positive finite stamps survive");
  console.log("✅ a corrupt probe log sanitizes to an empty log");
}

// Promotion clears every trace of a retirement, including the grace stamp.
{
  const { get, state } = boot();
  state.topics = [gen("pottery making", { retiredExpiredAt: Date.now() - 86400e3 })];
  get("promoteTopicRole")("pottery making", "test");
  const t = state.topics[0];
  assert.ok(!t.retiredAt && !t.retiredUntil && !t.retiredBy && !t.retiredExpiredAt,
    "promotion leaves no retirement bookkeeping behind");
  console.log("✅ promotion clears the grace marker");
}

console.log("\nAll broad topic purge tests passed.");
