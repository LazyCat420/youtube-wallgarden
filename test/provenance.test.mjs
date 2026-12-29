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

// 2. Applying a single uncorroborated mine: enters adjacent (side <=6, primary 7).
{
  const b = boot();
  setupLike(b, "MdMHIwh_Lss", TITLE);
  b.get("applyMinedTopics")("MdMHIwh_Lss", [{ topic: "traditional hide tanning", tier: "A" }, { topic: "peat bog survival", tier: "A" }]);
  const peat = b.state.topics.find(t => t.phrase === "peat bog survival");
  const hide = b.state.topics.find(t => t.phrase === "traditional hide tanning");
  assert.ok(peat, "side topic stays in the pool (low-priority, not removed)");
  assert.strictEqual(peat.role, "adjacent");
  assert.ok(peat.weight <= 6, "side weight <= 6, got " + peat.weight);
  assert.strictEqual(hide.role, "adjacent");
  assert.strictEqual(hide.weight, 7, "uncorroborated primary enters at 7, got " + hide.weight);
  console.log("✅ single uncorroborated mine enters adjacent (side <=6, primary 7)");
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
  b.state.ratingStates = { v1: { r: 5, t: old, v: { id: "v1", title: "x" } }, v2: { r: 5, t: now, v: { id: "v2", title: "y" } }, v3: { r: 5, t: now, v: { id: "v3", title: "z" } } };
  b.state.minedVideos = {
    v1: { t: old, topics: ["peat bog survival"], tiers: { "peat bog survival": "A" } },
    v2: { t: now, topics: ["raku firing"], tiers: { "raku firing": "A" } },
    v3: { t: now, topics: ["raku firing"], tiers: { "raku firing": "A" } },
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

// 6. Liked-channel uploads: the channel's mined topic labels only the uploads
// whose title carries it; the rest keep provenance ("From <channel>"), no topic.
{
  const upload = (id, title) => ({ video_id: id, title, channel: "Grudge Channel", channel_id: "UCgrudge",
    view_count: 500, duration_secs: 600, published_at: "2025-06-01" });
  const b = boot({ fetch: async (url) => (url === "/scraper/collect"
    ? { ok: true, json: async () => ({ items: [
      upload("on1", "Restoring a Rusty Stanley Hand Plane"),
      upload("off1", "Our Family Trip Across Iceland"),
    ] }) }
    : { ok: true, json: async () => ({}) }) });
  b.state.ratingStates = {
    lv1: { r: 5, t: now, v: { channelName: "Grudge Channel", channelId: "UCgrudge", title: "liked one" } },
    lv2: { r: 5, t: now, v: { channelName: "Grudge Channel", channelId: "UCgrudge", title: "liked two" } },
  };
  b.state.minedVideos = {
    lv1: { t: now, topics: ["woodworking hand tools"] },
    lv2: { t: now, topics: ["woodworking hand tools"] },
  };
  await b.get("fetchLikedChannelUploads")();
  const on = b.state.smartFeedSuggestionPool.find(v => v.id === "on1");
  const off = b.state.smartFeedSuggestionPool.find(v => v.id === "off1");
  assert.ok(on && off, "both uploads pooled");
  assert.strictEqual(on.discoveryTopic, "woodworking hand tools", "title carries the mined topic -> labelled");
  assert.strictEqual(off.discoveryTopic, "", "title without the mined topic -> no topic label");
  assert.strictEqual(off._source, "liked-channel");
  assert.strictEqual(off._sourceChannel, "Grudge Channel");

  const badge = b.get("videoCardBadgeHtml");
  const offHtml = badge(off, "");
  assert.ok(offHtml.includes("From Grudge Channel"), "unlabelled upload names its source channel");
  assert.ok(!offHtml.includes("Woodworking"), "no channel-level topic chip on an unrelated upload");
  assert.ok(badge(on, "").includes("Woodworking Hand Tools"), "grounded upload keeps the topic chip");
  assert.ok(badge({ ...plain(off), _sourceChannel: "<b>x</b>" }, "").includes("&lt;b&gt;"), "channel name escaped");
  // Every other branch is unchanged.
  assert.ok(badge({ isDiscover: true, discoveryTopic: "" }, "").includes("Search"), "unlabelled search row -> Search badge");
  assert.strictEqual(badge({}, "Pottery"), '<div class="category-badge">Pottery</div>', "non-discover row -> category badge");
  assert.strictEqual(badge({}, ""), "", "nothing to show -> empty");
  console.log("✅ liked-channel uploads: grounded label only; otherwise From <channel>, no topic chip");
}
console.log("\nAll provenance tests passed.");
