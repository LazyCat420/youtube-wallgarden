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

// 2. TOPIC_PURGE_VERSION = 3 purges mined/brainstorm broad topics, evicts pool
//    videos, clears likedTopics/queue, logs evidence, and spares hand-added + burns.
{
  const { get, state, store } = boot();
  const key = get("getProfileKey");
  store.set(key("topic_purge_version"), "2"); // simulate already-migrated v2 profile
  state.topics = [
    { phrase: "music video", weight: 10, origin: "like-mined", role: "core", addedAt: now },
    { phrase: "110 minute video", weight: 10, origin: "like-mined", role: "core", addedAt: now },
    { phrase: "pop music", weight: 6, origin: "brainstorm", role: "adjacent", addedAt: now },
    { phrase: "gardening", weight: 10, origin: "like-mined", role: "core", addedAt: now },
    { phrase: "hip hop", weight: 8, origin: "hand", role: "core", addedAt: now }, // user hand-add spared
    { phrase: "drama", weight: -10, addedAt: now },                              // burn spared
    { phrase: "70's music videos", weight: 8, origin: "brainstorm", role: "adjacent", addedAt: now },
    { phrase: "raku kiln reduction", weight: 12, origin: "like-mined", role: "core", addedAt: now },
  ];
  state.likedTopics = ["music video", "hip hop", "raku kiln reduction"];
  state.smartFeedTopicsQueue = ["music video", "pop music", "hip hop", "70's music videos"];
  state.smartFeedSuggestionPool = [
    { id: "v1", _topic: "music video", title: "random mv" },
    { id: "v2", _topic: "pop music", title: "random pop" },
    { id: "v3", _topic: "hip hop", title: "user hand-added hh" },
    { id: "v4", _topic: "70's music videos", title: "1976 disco clip" },
  ];

  // Dry-run does not mutate state.
  const dry = plain(get("purgeBroadTopics")(true));
  assert.strictEqual(dry.dropped.length, 4, "dry-run detects 4 broad topics");
  assert.strictEqual(state.topics.length, 8, "dry-run leaves state.topics intact");

  get("purgeUnearnedTopics")();
  const remaining = state.topics.map(t => t.phrase);
  assert.deepStrictEqual(remaining, ["hip hop", "drama", "70's music videos", "raku kiln reduction"]);
  assert.deepStrictEqual(plain(state.likedTopics), ["hip hop", "raku kiln reduction"]);
  assert.deepStrictEqual(plain(state.smartFeedTopicsQueue), ["hip hop", "70's music videos"]);
  assert.deepStrictEqual(state.smartFeedSuggestionPool.map(v => v.id), ["v3", "v4"]);
  const log = JSON.parse(store.get(key("topic_purge_log")));
  assert.strictEqual(log.version, 3);
  assert.strictEqual(log.droppedBroad.length, 4);
  assert.strictEqual(log.evictedPool, 2);
  console.log("✅ v3 purge removes mined/generated broad topics, evicts pool, spares hand/burns");
}

// 3. applyMinedTopics & composeTopicQueue reject non-hand broad topics.
{
  const { get, state } = boot();
  state.ratingStates = { x1: { r: 5, t: now, v: { id: "x1", title: "1977 Funk Music Video Live" } } };
  state.topics = [
    { phrase: "music video", weight: 10, origin: "legacy", role: "core", addedAt: now },
    { phrase: "hip hop", weight: 10, origin: "hand", role: "core", addedAt: now },
    { phrase: "70's music videos", weight: 8, origin: "like-mined", role: "core", addedAt: now },
  ];
  get("applyMinedTopics")("x1", [
    { topic: "music video", tier: "A" },
    { topic: "110 minute video", tier: "A" },
    { topic: "70s funk live session", tier: "A" },
  ]);
  assert.ok(!state.topics.some(t => t.phrase === "110 minute video"), "broad mined topic skipped");
  assert.ok(state.topics.some(t => t.phrase === "70s funk live session"), "specific mined topic accepted");
  assert.ok(state.minedVideos.x1, "minedVideos marker still stamped");

  const q = plain(get("composeTopicQueue")(state.topics, 10));
  assert.ok(!q.includes("music video"), "composeTopicQueue excludes non-hand broad topic");
  assert.ok(q.includes("hip hop"), "composeTopicQueue keeps hand-added topic");
  assert.ok(q.includes("70's music videos"), "composeTopicQueue keeps era-paired topic");
  console.log("✅ applyMinedTopics and composeTopicQueue block non-hand broad topics");
}

// 4. resetDiscoveryFeed skips non-hand broad mined topics and composes queue via composeTopicQueue.
{
  const { get, state } = boot();
  state.ratingStates = { r1: { r: 5, t: now, v: { id: "r1", title: "Title" } } };
  state.minedVideos = { r1: { t: now, topics: ["music video", "raku kiln reduction"] } };
  state.topics = [
    { phrase: "music video", weight: 12, origin: "like-mined", role: "core", addedAt: now },
    { phrase: "raku kiln reduction", weight: 12, origin: "like-mined", role: "core", addedAt: now },
  ];
  get("resetDiscoveryFeed")({ keepLikes: true });
  assert.ok(!state.topics.some(t => t.phrase === "music video"), "reset drops broad earned topic");
  assert.ok(state.topics.some(t => t.phrase === "raku kiln reduction"), "reset keeps specific earned topic");
  console.log("✅ resetDiscoveryFeed drops non-hand broad topics");
}

console.log("\nAll broad topic purge tests passed.");
