// Mined-topic provenance: side phrases enter adjacent (<=6), promotion on
// evidence, missing tier -> B, reset demotes server-retired topics.
import assert from "node:assert";
import { boot, plain } from "./_boot.mjs";

const DAY = 86400e3;
const now = Date.now();
const TITLE = "Hide Tanning- Traditional Scottish Methods & Peat Bog Survival Uses";
console.log("Running Provenance Tests...\n");

// 1. Classification.
{
  const { get } = boot();
  const cls = get("minedTopicClass");
  assert.strictEqual(cls("traditional hide tanning", TITLE), "primary");
  assert.strictEqual(cls("peat bog survival", TITLE), "side");
  assert.strictEqual(cls("lo-fi hip hop", "Lo-Fi Hip Hop Beats"), "primary", "intra-word hyphens are not title separators");
  console.log("✅ minedTopicClass: primary vs side, hyphenated titles");
}

const setupLike = (b, id, title) => {
  b.state.ratingStates[id] = { r: 5, t: now, v: { id, title } };
  b.state.cache.videos[id] = { id, title };
};

// 2. Applying a mine: side -> adjacent <=6, primary -> core.
{
  const b = boot();
  setupLike(b, "MdMHIwh_Lss", TITLE);
  b.get("applyMinedTopics")("MdMHIwh_Lss", [{ topic: "traditional hide tanning", tier: "A" }, { topic: "peat bog survival", tier: "A" }]);
  const peat = b.state.topics.find(t => t.phrase === "peat bog survival");
  const hide = b.state.topics.find(t => t.phrase === "traditional hide tanning");
  assert.ok(peat, "side topic stays in the pool (low-priority, not removed)");
  assert.strictEqual(peat.role, "adjacent");
  assert.ok(peat.weight <= 6, "side weight <= 6, got " + peat.weight);
  assert.strictEqual(hide.role, "core");
  assert.ok(hide.weight >= 10, "primary keeps like band, got " + hide.weight);
  console.log("✅ side mined topic enters adjacent <=6; primary core");
}

// 3. Promotion: 2 liked videos carrying the side phrase -> promoted.
{
  const b = boot();
  setupLike(b, "MdMHIwh_Lss", TITLE);
  b.get("applyMinedTopics")("MdMHIwh_Lss", [{ topic: "traditional hide tanning", tier: "A" }, { topic: "peat bog survival", tier: "A" }]);
  const T2 = "Hide Tanning in the Old Highlands";
  setupLike(b, "v2", T2);
  // No pre-populated minedVideos.v2: the promotion must count the current
  // like against the first liked video's mined phrase.
  b.get("applyMinedTopics")("v2", [{ topic: "traditional hide tanning", tier: "A" }, { topic: "peat bog survival", tier: "A" }]);
  const peat = b.state.topics.find(t => t.phrase === "peat bog survival");
  assert.strictEqual(peat.role, "core", "2 liked videos promote");
  assert.ok(peat.weight >= 10, "promoted weight " + peat.weight);
  console.log("✅ side topic with 2 likes promotes");
}

// 3b. Play/open promotes.
{
  const b = boot();
  setupLike(b, "MdMHIwh_Lss", TITLE);
  b.state.topicSignals["peat bog survival"] = { t: now, c: { cA: { play: 1 } }, f: {}, lastPlayAt: now };
  b.get("applyMinedTopics")("MdMHIwh_Lss", [{ topic: "peat bog survival", tier: "A" }]);
  const peat = b.state.topics.find(t => t.phrase === "peat bog survival");
  assert.strictEqual(peat.role, "core", "a play promotes the side topic");
  console.log("✅ side topic with a play promotes");
}

// 4. Missing tier defaults to B (below A).
{
  const b = boot();
  setupLike(b, "v1", "Raku Firing Masterclass");
  b.get("applyMinedTopics")("v1", [{ topic: "raku firing" }, { topic: "raku firing b", tier: "B" }, { topic: "raku firing a", tier: "A" }]);
  const w = p => b.state.topics.find(t => t.phrase === p).weight;
  assert.strictEqual(w("raku firing"), w("raku firing b"), "missing tier == B weight");
  assert.ok(w("raku firing") < w("raku firing a"), "missing tier is below A");
  console.log("✅ missing tier defaults to B");
}

// 5. Reset demotes server-retired topics to adjacent weight 6.
{
  const b = boot();
  const old = now - 400 * DAY;
  b.state.ratingStates = { v1: { r: 5, t: old, v: { id: "v1", title: "x" } }, v2: { r: 5, t: now, v: { id: "v2", title: "y" } } };
  b.state.minedVideos = {
    v1: { t: old, topics: ["peat bog survival"], tiers: { "peat bog survival": "A" } },
    v2: { t: now, topics: ["raku firing"], tiers: { "raku firing": "A" } },
  };
  b.state.topics = [
    { phrase: "peat bog survival", weight: 12, addedAt: old, origin: "like-mined", role: "core" },
    { phrase: "raku firing", weight: 12, addedAt: now, origin: "like-mined", role: "core" },
  ];
  b.state.topicSignals = {
    "peat bog survival": { t: now, c: { cA: { imp: 15 } }, f: {} },
    "raku firing": { t: now, c: { cA: { imp: 2 } }, f: {} },
  };
  b.get("resetDiscoveryFeed")({ keepLikes: true });
  const peat = b.state.topics.find(t => t.phrase === "peat bog survival");
  const raku = b.state.topics.find(t => t.phrase === "raku firing");
  assert.ok(peat, "retired topic is kept (earned)");
  assert.strictEqual(peat.role, "adjacent");
  assert.strictEqual(peat.weight, 6);
  assert.strictEqual(raku.role, "core", "non-retired topic keeps core");
  assert.ok(raku.weight >= 10);
  console.log("✅ reset demotes retired topic to adjacent 6");
}
console.log("\nAll provenance tests passed.");
