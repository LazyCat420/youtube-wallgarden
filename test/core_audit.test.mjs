// Regression pins for the four app.js audit fixes:
//   (a) isTopicMatchLabel filters audit markers but keeps real labels
//   (b) buildRecentShownVideoIds updates lastTopTopic for rows without ids
//   (c) applyMinedTopics preserves hand/engaged origins
//   (d) topicImpAndPlayTotals delegates to topicSignalTotal and normalizes keys
import assert from "node:assert";
import { boot, plain } from "./_boot.mjs";

const now = 1_800_000_000_000;
const DAY = 86400e3;

console.log("Running Core Audit Tests...\n");

// (a) isTopicMatchLabel filters diagnostics markers, keeps real topic labels.
{
  const { get } = boot();
  const isTopicMatchLabel = get("isTopicMatchLabel");

  for (const marker of [
    "all-caps", "punctuation", "viral-spam", "vintage", "liked-channel",
    "user-liked", "user-disliked", "disliked:foo", "disliked:some topic",
  ]) {
    assert.strictEqual(isTopicMatchLabel(marker), false, `marker must be filtered: ${marker}`);
  }
  for (const bad of [null, undefined, 42, {}, "", "   "]) {
    assert.strictEqual(isTopicMatchLabel(bad), false, `non-label must be false: ${String(bad)}`);
  }
  // Case and surrounding whitespace normalize to the same marker check.
  assert.strictEqual(isTopicMatchLabel("  ALL-CAPS  "), false);
  assert.strictEqual(isTopicMatchLabel("  Disliked:MiXeD  "), false);

  // Real labels that merely resemble markers must survive.
  for (const label of [
    "health", "kiln building", "vintage cars", "viral marketing",
    "channel design", "caps lock", "punctuation rules",
  ]) {
    assert.strictEqual(isTopicMatchLabel(label), true, `real label must pass: ${label}`);
  }
  assert.strictEqual(isTopicMatchLabel("  Kiln Building  "), true);
  console.log("✅ (a) isTopicMatchLabel filters markers and keeps real labels");
}

// (b) buildRecentShownVideoIds: lastTopTopic follows rows even without an id;
// only unplayed/unliked fresh rows with ids enter the suppression set.
{
  const { get, state } = boot();
  state.feedMix = {
    shown: [
      { t: now - 10, id: "v1", topic: "old" },
      { t: now - 5, id: "v2", topic: "new", play: true },
      { t: now - 3, topic: "no-id-fresh" },
      { t: now - 8 * DAY, id: "stale", topic: "expired" },
      { t: now + 1000, id: "future", topic: "future-topic" },
    ],
  };
  const res = get("buildRecentShownVideoIds")(now);
  assert.deepStrictEqual(Array.from(res.ids), ["v1"]);
  assert.strictEqual(res.lastTopTopic, "no-id-fresh",
    "lastTopTopic must update from a fresh row even without an id");

  // A played or liked row updates lastTopTopic but is not suppressed.
  state.feedMix = {
    shown: [
      { t: now - 20, id: "a", topic: "t1" },
      { t: now - 10, id: "b", topic: "t2", play: true },
      { t: now - 5, id: "c", topic: "t3", like: true },
      { t: now - 1, id: "d", topic: "t4" },
    ],
  };
  const res2 = get("buildRecentShownVideoIds")(now);
  assert.deepStrictEqual(Array.from(res2.ids).sort(), ["a", "d"]);
  assert.strictEqual(res2.lastTopTopic, "t4");

  // A stale row beyond the 24 h slate horizon does not become lastTopTopic.
  state.feedMix = {
    shown: [
      { t: now - 2 * DAY, id: "old", topic: "stale-topic" },
    ],
  };
  const res3 = get("buildRecentShownVideoIds")(now);
  assert.deepStrictEqual(Array.from(res3.ids), ["old"]);
  assert.strictEqual(res3.lastTopTopic, "");
  console.log("✅ (b) buildRecentShownVideoIds updates lastTopTopic and suppresses only ids");
}

// (c) applyMinedTopics preserves hand / engaged origins instead of
// downgrading them to like-mined; a non-earned origin still becomes like-mined.
{
  for (const origin of ["hand", "engaged"]) {
    const { get, state } = boot();
    state.ratingStates = { v1: { r: 5, t: now, v: { id: "v1", title: "Kiln Building Basics" } } };
    state.topics = [
      { phrase: "kiln building", weight: 5, addedAt: now, origin, role: "core", bornRole: "core" },
    ];
    state.minedVideos = {};
    get("applyMinedTopics")("v1", [{ topic: "kiln building", tier: "A", class: "primary" }]);

    const topic = state.topics.find(t => t.phrase === "kiln building");
    assert.ok(topic, "topic survives");
    assert.strictEqual(topic.origin, origin, `${origin} origin must not downgrade to like-mined`);
    assert.strictEqual(state.topics.length, 1, "no duplicate topic added");
  }

  {
    const { get, state } = boot();
    state.ratingStates = { v1: { r: 5, t: now, v: { id: "v1", title: "Kiln Building Basics" } } };
    state.topics = [
      { phrase: "kiln building", weight: 5, addedAt: now, origin: "brainstorm", role: "adjacent", bornRole: "adjacent" },
    ];
    state.minedVideos = {};
    get("applyMinedTopics")("v1", [{ topic: "kiln building", tier: "A", class: "primary" }]);

    const topic = state.topics.find(t => t.phrase === "kiln building");
    assert.strictEqual(topic.origin, "like-mined", "non-earned origin is stamped like-mined");
    assert.ok(topic.weight >= 10, "primary mined weight applies");
  }
  console.log("✅ (c) applyMinedTopics preserves hand/engaged origins");
}

// (d) topicImpAndPlayTotals normalizes the phrase key, sums across clients, and
// delegates to topicSignalTotal.
{
  const { get, state, ctx } = boot();
  state.topicSignals = {
    "kiln building": {
      t: now,
      c: {
        browserA: { imp: 2, play: 1, open: 4 },
        browserB: { imp: 3, play: 4 },
      },
      f: {},
    },
    "malformed": { t: now },
  };
  const totals = get("topicImpAndPlayTotals");
  assert.deepStrictEqual(
    plain(totals("  Kiln Building  ")),
    { imp: 5, plays: 5 },
    "key normalized and summed across clients"
  );
  assert.deepStrictEqual(plain(totals("missing topic")), { imp: 0, plays: 0 });
  assert.deepStrictEqual(plain(totals("malformed")), { imp: 0, plays: 0 });

  // Pin delegation: topicImpAndPlayTotals must route both kinds through the
  // shared per-kind reader.
  const orig = get("topicSignalTotal");
  const calls = [];
  ctx.topicSignalTotal = (phrase, kind) => {
    calls.push([phrase, kind]);
    return kind === "imp" ? 11 : 7;
  };
  try {
    assert.deepStrictEqual(plain(totals("Kiln Building")), { imp: 11, plays: 7 });
    assert.deepStrictEqual(calls, [["Kiln Building", "imp"], ["Kiln Building", "play"]]);
  } finally {
    ctx.topicSignalTotal = orig;
  }
  console.log("✅ (d) topicImpAndPlayTotals delegates, normalizes keys, sums across clients");
}

console.log("\ncore_audit: all invariant checks passed");
