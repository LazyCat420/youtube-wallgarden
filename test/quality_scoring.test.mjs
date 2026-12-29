import assert from "node:assert";
import fs from "node:fs";
import vm from "node:vm";
import { boot } from "./_boot.mjs";

console.log("Running Quality Scoring & Channel Trust Gate Tests...\n");

// 1. Clickbait vs Practitioner scoring + multi-signal hardReject
{
  const { get } = boot();
  const Q = get("WGQuality");
  assert.ok(Q, "WGQuality loaded in boot context");

  const slop = Q.analyzeClickbait({
    title: "STOP Doing This!! 10 Things Nobody Talks About (SHOCKING)",
    channelName: "AI Wealth Mastery Clips",
    duration: 420,
    viewCount: 3000000,
  });
  assert.ok(slop.score >= 0.75, `expected high clickbait score, got ${slop.score}`);
  assert.strictEqual(slop.hardReject, true, "stacked clickbait + clip farm should hard-reject");

  const singlePattern = Q.analyzeClickbait({
    title: "Top 10 Woodworking Chisels",
    channelName: "Craft Insight",
    duration: 900,
    viewCount: 80000,
  });
  assert.strictEqual(singlePattern.hardReject, false, "single listicle pattern must not hard-reject");

  const practitioner = Q.analyzeClickbait({
    title: "Building a Zero-Allocation ECS in Rust — Memory Layout & Benchmarks",
    channelName: "Jon Gjengset",
    duration: 2400,
    viewCount: 45000,
  });
  assert.strictEqual(practitioner.hardReject, false, "practitioner talk must not hard-reject");
  assert.strictEqual(practitioner.score, 0, "clean practitioner title has 0 clickbait score");

  const usefulPractitioner = Q.scoreUsefulness(
    { title: "No-Till Living Soil Compost Teardown & Walkthrough", description: "00:00 Intro\nhttps://github.com/example", duration: 1500, viewCount: 28000 },
    { trust: { trustScore: 0.85, joinedYear: 2015 } }
  );
  const usefulSlop = Q.scoreUsefulness(
    { title: "YOU WON'T BELIEVE This 1 Gardening Trick!!", description: "In this video, we delve into gardening. Link in bio!", duration: 180, viewCount: 4500000 },
    { trust: { trustScore: 0, joinedYear: 2025 } }
  );
  assert.ok(usefulPractitioner.bonus > usefulSlop.bonus, "practitioner video must outscore clickbait video");
}

// 2. Non-mineable & standalone music like checks
{
  const { get } = boot();
  const Q = get("WGQuality");

  assert.strictEqual(Q.stripInvisibleTitle("\u3164\u3164"), "", "Hangul filler U+3164 strips to empty");
  assert.strictEqual(Q.isNonMineableLike({ title: "\u3164", duration: 120 }, [], 0), "blank-title", "invisible title is non-mineable");
  assert.strictEqual(Q.isNonMineableLike({ title: "Quick gag", duration: 45 }, [], 1), "short-clip", "sub-90s short from 1-like channel is non-mineable");
  assert.strictEqual(Q.isNonMineableLike({ title: "Short tip", duration: 45 }, [], 2), null, "sub-90s short from >=2-like channel allowed");

  assert.strictEqual(
    Q.isStandaloneMusicLike({ title: "Artist - Song Name (Official Audio)", channelName: "Artist - Topic", duration: 215 }),
    true,
    "single-track Topic upload is standalone music"
  );
  assert.strictEqual(
    Q.isStandaloneMusicLike({ title: "Tiny Desk Concert — Full Live Session", channelName: "NPR Music", duration: 1100 }),
    false,
    "live session concert stays eligible for Home"
  );
}

// 3. Channel clickbait gate (clip farm, hype farm, trusted exemption)
{
  const { get } = boot();
  const Q = get("WGQuality");

  const clipGate = Q.channelClickbaitGate({
    name: "Podcast Moments Clips",
    titles: ["Best Moment 1", "Best Moment 2", "Best Moment 3"],
  });
  assert.strictEqual(clipGate.drop, true, "clip farm dropped");
  assert.strictEqual(clipGate.reason, "channel-clip-farm");

  const slopGate = Q.channelClickbaitGate({
    name: "Tech Slop Daily",
    titles: [
      "STOP Using Python! 10 Things Nobody Talks About!!",
      "You Won't Believe This SHOCKING Trick!!",
      "The Dark Truth About AI Nobody Tells You!!",
    ],
  });
  assert.strictEqual(slopGate.drop, true, "high clickbait channel dropped");
  assert.strictEqual(slopGate.reason, "channel-clickbait");

  const trustedGate = Q.channelClickbaitGate(
    { name: "Trusted Clips", titles: ["STOP Using This!!", "INSANE Secret!!", "SHOCKING!!"] },
    { trustedExempt: true }
  );
  assert.strictEqual(trustedGate.drop, false, "trusted channel is exempt from hard drop");
}

// 4. Two-evidence corroboration: brainstorm near-dup, post-mining play/open, replay after unlike, discoveryTopic
{
  const { get, state } = boot();
  const now = Date.now();
  state.topics = [
    { phrase: "woodworking hand tools", weight: 5, addedAt: now, origin: "brainstorm", role: "adjacent" },
  ];
  state.ratingStates = {
    v1: { r: 5, t: now, v: { id: "v1", title: "Hand Plane Tuning", channelName: "Paul Sellers" } },
  };
  get("applyMinedTopics")("v1", [{ topic: "hand woodworking tools", tier: "A" }], { title: "Hand Plane Tuning" });
  const ww = state.topics.find(t => t.phrase === "woodworking hand tools");
  assert.strictEqual(ww.role, "adjacent", "first like on existing brainstorm near-dup stays adjacent");
  assert.strictEqual(ww.uncorroborated, true, "first like on existing brainstorm near-dup marks uncorroborated");

  // Post-mining play clears uncorroborated and promotes to core.
  get("recordTopicSignal")("woodworking hand tools", "play", "vPlay1", "smart-feed");
  assert.strictEqual(ww.role, "core", "post-mining play promotes singleton to core");
  assert.ok(!ww.uncorroborated, "post-mining play clears uncorroborated flag");

  // Replay after unlike must NOT corroborate; prior discoveryTopic like DOES corroborate.
  state.topics = [];
  state.minedVideos = {};
  state.ratingStates = {
    u1: { r: 0, t: now, v: { id: "u1", title: "Unliked Ceramic" } },
    u2: { r: 5, t: now, v: { id: "u2", title: "Liked Ceramic", discoveryTopic: "slip casting" } },
  };
  get("applyMinedTopics")("u1", [{ topic: "slip casting", tier: "A" }], { title: "Unliked Ceramic" });
  const sc = state.topics.find(t => t.phrase === "slip casting");
  assert.strictEqual(sc.uncorroborated, true, "unliked video replay does not corroborate with 1 remaining like");

  state.ratingStates.u3 = { r: 5, t: now, v: { id: "u3", title: "Second Ceramic" } };
  get("applyMinedTopics")("u3", [{ topic: "slip casting", tier: "A" }], { title: "Second Ceramic" });
  assert.ok(!sc.uncorroborated && sc.role === "core", "prior discoveryTopic like + second like corroborates to core");
}

// 5. Discover quality context (dislikes, watched, muteShorts, cached DROP audit) + fast-fan DROP gate
{
  const { get, state, store } = boot();
  const Q = get("WGQuality");
  const now = Date.now();
  store.set("wg_channel_quality_audit_v2", JSON.stringify({
    "ai slop tube": { mode: "quality", verdict: "DROP", label: "AI_SLOP_FARM", t: now },
  }));
  state.videoRatings = { vDisliked: -5 };
  state.watchedHistory = { vWatched: now };
  state.settings = { muteShorts: false };
  const qctx = get("window.wgGetQualityContext")();
  const res = Q.filterAndRankDiscoverVideos([
    { id: "vDisliked", title: "Good Talk", channelName: "Creator", duration: 600 },
    { id: "vWatched", title: "Good Talk 2", channelName: "Creator", duration: 600 },
    { id: "vDrop", title: "Normal Looking Title", channelName: "AI Slop Tube", duration: 600 },
    { id: "vShort75", title: "75s Demo", channelName: "Creator", duration: 75 },
  ], { qualityContext: qctx });
  assert.deepStrictEqual(res.map(v => v.id), ["vShort75"], "Discover respects wgGetQualityContext dislikes, watched, DROP audit, and muteShorts=false");

  // Fast-fan hydration also enforces cached DROP audit & hard clickbait.
  const cache = {
    "pottery": {
      at: now,
      videos: [
        { id: "ffDrop", title: "Normal Title", channelName: "AI Slop Tube", duration: 600, viewCount: 5000 },
        { id: "ffKeep", title: "Kiln Firing Teardown", channelName: "Real Potter", duration: 600, viewCount: 5000 },
      ],
    },
  };
  const hydrated = get("hydrateFastFanTopic")(cache, "pottery", new Set(), new Set());
  assert.deepStrictEqual(hydrated.videos.map(v => v.id), ["ffKeep"], "fast-fan hydration drops cached DROP-audited channel");
}

// 6. wgTopicMix separates earned from generated; wgGetDiscoverySignals includes burned/unshown ignored;
//    dashboard burn records new gossip/drama facets; default muteShorts=true on startup loadState.
{
  const { get, state, ctx, store } = boot();
  const now = Date.now();
  state.topics = [
    { phrase: "hand topic", weight: 8, origin: "hand", role: "core" },
    { phrase: "gen topic", weight: 5, origin: "brainstorm", role: "adjacent" },
    { phrase: "mined topic", weight: 7, origin: "like-mined", role: "adjacent", uncorroborated: true },
  ];
  state.topicSignals = {
    "hand topic": { t: now, c: { c1: { imp: 4, play: 2 } }, f: {} },
    "gen topic": { t: now, c: { c1: { imp: 3, play: 0 } }, f: {} },
  };
  const mix = get("window.wgTopicMix")();
  assert.strictEqual(mix.byOrigin.earned.played, 2, "wgTopicMix puts hand topic plays in earned bucket");
  assert.strictEqual(mix.byOrigin.generated.shown, 3, "wgTopicMix keeps generated separate from earned");

  state.burnedQueries = [{ q: "celebrity gossip", t: now, strikes: 1 }];
  const sigs = get("window.wgGetDiscoverySignals")();
  assert.ok(sigs.ignoredTopics.includes("celebrity gossip"), "wgGetDiscoverySignals ignoredTopics includes burned topic without signals row");

  const facets = get("extractRejectedFacets")("celebrity gossip drama");
  assert.ok(facets && facets.extracted && (facets.extracted.gossip || facets.extracted.drama), "dashboard burn records new gossip/drama facet clusters");

  store.set("wallgarden_default_channels", "[]");
  store.set("wallgarden_default_topics", "[]");
  store.set("wallgarden_default_blocked_channels", "[]");
  ctx.hydrateBootSettingsUI = () => {};
  ctx.migrateTopicsToGraph = () => {};
  get("loadState")();
  assert.strictEqual(state.settings.muteShorts, true, "loadState preserves default muteShorts=true for new profiles");
}

// 7. Extension scrapeWatchPageChannel prefers canonical UC ID over @handle and preserves Comedy Central
{
  const contentSrc = fs.readFileSync(new URL("../extension/scripts/content.js", import.meta.url), "utf8");
  const mPromo = contentSrc.match(/const PROMO_BADGE_CHANNEL_RE =[\s\S]*?function scrapeWatchPageChannel[\s\S]*?\n\}/);
  assert.ok(mPromo, "found scrapeWatchPageChannel in extension/scripts/content.js");
  const extCtx = {
    URLSearchParams,
    window: { location: { search: "?v=abc12345678" } },
    channelIdFromHref: (h) => (h.startsWith("/@") ? h.slice(1) : ""),
    queryFirstMatching: (root) => root._ownerLink,
    document: {
      querySelector: (sel) => {
        if (sel === 'meta[itemprop="channelId"]') return { getAttribute: () => "UC12345678901234567890ab" };
        if (sel === 'meta[itemprop="identifier"]') return { getAttribute: () => "abc12345678" };
        return null;
      },
    },
  };
  vm.createContext(extCtx);
  vm.runInContext(mPromo[0], extCtx);
  const res = extCtx.scrapeWatchPageChannel({
    _ownerLink: { textContent: "Comedy Central", getAttribute: () => "/@ComedyCentral" },
  }, "watch");
  assert.strictEqual(res.channelName, "Comedy Central", "extension preserves Comedy Central owner name");
  assert.strictEqual(res.channelId, "UC12345678901234567890ab", "extension prefers canonical UC ID over @handle");
  assert.strictEqual(vm.runInContext('isPromoBadgeChannelName("Drama • S1 E2")', extCtx), true, "extension still filters Drama S1 E2 promo badge");
}

// 8. isChannelBlocked trims trailing whitespace and splits collab names
{
  const { get, state } = boot();
  const isChannelBlocked = get("isChannelBlocked");
  state.blockedChannels = [
    { name: "Jack's Dining Room ", id: "" },
    { name: "Blocked Creator", id: "UCblk1" },
  ];
  assert.strictEqual(isChannelBlocked("", "Jack's Dining Room"), true, "trimmed whitespace matches blocked channel");
  assert.strictEqual(isChannelBlocked("", "Other Creator and Blocked Creator"), true, "collab name matches blocked channel");
  assert.strictEqual(isChannelBlocked("", "Clean Channel"), false, "unrelated channel not blocked");
}

// 9. Your Clusters requires corroborated evidence (>=2) and renders after Picked for You
{
  const persSrc = fs.readFileSync(new URL("../app/discoverPersonalize.js", import.meta.url), "utf8");
  const pCtx = { window: {} };
  pCtx.globalThis = pCtx;
  vm.createContext(pCtx);
  vm.runInContext(persSrc, pCtx);
  const grouped = pCtx.WGDiscoverPersonalize.rankCategoriesForProfile([], {
    tasteProfile: {
      clusters: [
        { name: "Unverified Guess", evidence: ["only one video"] },
        { name: "Corroborated Ceramics", evidence: ["kiln firing video", "wood ash glaze video"] },
      ],
    },
  });
  assert.deepStrictEqual(Array.from(grouped.dynamicClusters, c => c.label), ["Corroborated Ceramics"],
    "Your Clusters filters out single-evidence clusters");

  const feedSrc = fs.readFileSync(new URL("../app/discoverFeed.js", import.meta.url), "utf8");
  const idxPicked = feedSrc.indexOf('appendCategorySection(host, "Picked for You"');
  const idxClusters = feedSrc.indexOf('appendCategorySection(host, "Your Clusters"');
  assert.ok(idxPicked > 0 && idxClusters > idxPicked, "Discover rail renders Picked for You before Your Clusters");
}

// 10. Two distinct newly mined phrases that cluster together both promote to core
//     (both direct applyMinedTopics and batched _wgReplayMinedFields)
{
  const { get, state } = boot();
  const now = Date.now();
  const bgTopics = [
    "rust compilers", "linux kernel", "sourdough baking", "chess endgames",
    "no till gardening", "jazz harmony", "quantum optics", "paper origami",
    "espresso extraction", "gravel cycling", "amateur astronomy", "native botany",
    "coastal sailing", "handloom weaving",
  ];
  state.topics = bgTopics.map(phrase => ({ phrase, weight: 8, addedAt: now, origin: "hand", role: "core" }));
  state.ratingStates = {
    c1: { r: 5, t: now, v: { id: "c1", title: "Ceramic Glaze Firing Cone 6", channelName: "Studio A" } },
    c2: { r: 5, t: now, v: { id: "c2", title: "Stoneware Glaze Firing Reduction", channelName: "Studio B" } },
  };
  get("applyMinedTopics")("c1", [{ topic: "ceramic glaze firing", tier: "A" }], { title: "Ceramic Glaze Firing Cone 6" });
  const t1 = state.topics.find(t => t.phrase === "ceramic glaze firing");
  assert.strictEqual(t1.role, "adjacent", "first glaze phrase starts adjacent");
  assert.strictEqual(t1.uncorroborated, true, "first glaze phrase starts uncorroborated");

  get("applyMinedTopics")("c2", [{ topic: "stoneware glaze firing", tier: "A" }], { title: "Stoneware Glaze Firing Reduction" });
  const t2 = state.topics.find(t => t.phrase === "stoneware glaze firing");
  assert.ok(t1 && t2 && t1 !== t2, "two distinct phrases stored separately");
  const cl1 = get("topicClusterOf")("ceramic glaze firing");
  const cl2 = get("topicClusterOf")("stoneware glaze firing");
  assert.ok(cl1 === cl2 && !cl1.startsWith("solo:"), "newly mined phrases share a non-solo cluster");
  assert.strictEqual(t1.role, "core", "first newly clustered glaze phrase promotes to core");
  assert.ok(!t1.uncorroborated, "first newly clustered glaze phrase clears uncorroborated");
  assert.strictEqual(t2.role, "core", "second newly clustered glaze phrase promotes to core");
  assert.ok(!t2.uncorroborated, "second newly clustered glaze phrase clears uncorroborated");

  // Batched sync replay path (_wgReplayMinedFields) also reconciles newly clustered phrases.
  const b2 = boot();
  b2.state.topics = bgTopics.map(phrase => ({ phrase, weight: 8, addedAt: now, origin: "hand", role: "core" }));
  b2.state.ratingStates = {
    r1: { r: 5, t: now, v: { id: "r1", title: "Ceramic Glaze Firing Cone 6", channelName: "Studio A" } },
    r2: { r: 5, t: now, v: { id: "r2", title: "Stoneware Glaze Firing Reduction", channelName: "Studio B" } },
  };
  b2.get("_wgReplayMinedFields")({
    r1: { t: now, topics: ["ceramic glaze firing"], tiers: { "ceramic glaze firing": "A" }, classes: { "ceramic glaze firing": "primary" } },
    r2: { t: now, topics: ["stoneware glaze firing"], tiers: { "stoneware glaze firing": "A" }, classes: { "stoneware glaze firing": "primary" } },
  });
  const rt1 = b2.state.topics.find(t => t.phrase === "ceramic glaze firing");
  const rt2 = b2.state.topics.find(t => t.phrase === "stoneware glaze firing");
  assert.strictEqual(rt1.role, "core", "replayed clustered phrase 1 promotes to core");
  assert.strictEqual(rt2.role, "core", "replayed clustered phrase 2 promotes to core");
  assert.ok(!rt1.uncorroborated && !rt2.uncorroborated, "replayed clustered phrases clear uncorroborated");
}

// 11. Placeholder channels ("YouTube Curation" / "Unknown Channel") do not supply false repeat-like evidence
{
  const { get, state } = boot();
  const now = Date.now();
  state.ratingStates = {
    ph1: { r: 5, t: now, v: { id: "ph1", title: "Quick Short Gag One", channelName: "YouTube Curation", duration: 45 } },
    ph2: { r: 5, t: now, v: { id: "ph2", title: "Quick Short Gag Two", channelName: "YouTube Curation", duration: 45 } },
    uk1: { r: 5, t: now, v: { id: "uk1", title: "Unknown Clip One", channelName: "Unknown Channel", duration: 45 } },
    uk2: { r: 5, t: now, v: { id: "uk2", title: "Unknown Clip Two", channelName: "Unknown Channel", duration: 45 } },
    id1: { r: 5, t: now, v: { id: "id1", title: "Real Channel Tip One", channelId: "UCrealTip00000000000000", channelName: "YouTube Curation", duration: 45 } },
    id2: { r: 5, t: now, v: { id: "id2", title: "Real Channel Tip Two", channelId: "UCrealTip00000000000000", channelName: "YouTube Curation", duration: 45 } },
  };
  const unminedIds = Array.from(get("collectUnminedLikes")(), x => x.id).sort();
  assert.deepStrictEqual(unminedIds, ["id1", "id2"], "placeholder names must not trigger repeat-like exception while genuine channelIds stay counted");
}

// 12. Shared WGQuality.resolveVideoTrust works with channel-only trust adapter across Home and fast-fan
{
  const { get, ctx } = boot();
  const now = Date.now();
  const prevTrust = ctx.WGChannelTrust;
  ctx.WGChannelTrust = {
    getChannelTrust: (cid) => (cid === "UCtrustedOnly" ? { trustScore: 0.9, tier: "seed", joinedYear: 2012, provenance: ["Liked channel"] } : { trustScore: 0, tier: "unknown", joinedYear: null, provenance: [] }),
  };
  try {
    const trustedSlopTitle = {
      id: "ffTrust1",
      title: "STOP Doing This!! 10 Things Nobody Talks About (SHOCKING)",
      channelId: "UCtrustedOnly",
      channelName: "Trusted Creator",
      duration: 600,
      viewCount: 50000,
    };
    const untrustedSlopTitle = {
      id: "ffUntrust1",
      title: "STOP Doing This!! 10 Things Nobody Talks About (SHOCKING)",
      channelId: "UCrandomSlop",
      channelName: "Random Slop Clips",
      duration: 600,
      viewCount: 50000,
    };
    const cache = { pottery: { at: now, videos: [trustedSlopTitle, untrustedSlopTitle] } };
    const hydrated = get("hydrateFastFanTopic")(cache, "pottery", new Set(), new Set());
    assert.deepStrictEqual(Array.from(hydrated.videos, v => v.id), ["ffTrust1"], "fast-fan hydration uses shared resolveVideoTrust channel fallback");
    assert.strictEqual(get("WGQuality").resolveVideoTrust(ctx.WGChannelTrust, trustedSlopTitle).trustScore, 0.9, "WGQuality.resolveVideoTrust exported and works with channel-only adapter");
  } finally {
    ctx.WGChannelTrust = prevTrust;
  }
}

// 13. maybeRunExploreDrip ignores stale server frontier seeds absent from positive local topics
{
  const { get, state, ctx } = boot({
    fetch: async (url) => {
      if (String(url).includes("/sync/brain/frontier-seeds")) {
        return { ok: true, json: async () => ({ seeds: [{ topic: "stale remote topic" }] }) };
      }
      return { ok: true, json: async () => ({}) };
    },
  });
  state.exploreDripAt = 0;
  state.topics = [{ phrase: "kefir grains", weight: 10, origin: "like-mined", role: "core" }];
  let seededWith = null;
  ctx.generateTopicsForSeeds = async (seeds) => { seededWith = seeds; return []; };
  await get("maybeRunExploreDrip")();
  assert.deepStrictEqual(Array.from(seededWith || []), ["kefir grains"], "explore drip ignores remote frontier seed absent from positive local topics");
}

// 14. scheduleQualityChannelAudit ignores legacy gossip responses without mode:"quality" and skips bad-output ABSTAIN caching
{
  const { get, ctx } = boot();
  const Q = get("WGQuality");
  const dropped = [];
  ctx.fetch = async () => ({
    ok: true,
    json: async () => ({
      classifications: [{ name: "Legacy Resp Chan", label: "GOSSIP", verdict: "DROP", evidence: { why: "gossip 2/2" } }],
      failed: false,
    }),
  });
  Q.scheduleQualityChannelAudit(new Map([["legacy resp chan", { name: "Legacy Resp Chan", channelId: "UCleg1", titles: ["t1", "t2", "t3"] }]]), (ks) => dropped.push(...ks));
  await new Promise((r) => setTimeout(r, 20));
  assert.strictEqual(Q.getCachedQualityAudit({ name: "Legacy Resp Chan", channelId: "UCleg1" }), null, "response missing mode:quality must not poison audit cache");
  assert.strictEqual(dropped.length, 0, "legacy gossip response must not trigger quality DROP eviction");

  ctx.fetch = async () => ({
    ok: true,
    json: async () => ({
      mode: "quality",
      classifications: [
        { name: "Slop Farm", label: "AI_SLOP_FARM", verdict: "DROP", evidence: { why: "AI_SLOP_FARM 3/3" } },
        { name: "Malformed Chan", label: "MIXED", verdict: "ABSTAIN", evidence: { why: "bad-output" } },
      ],
    }),
  });
  const batch = new Map([
    ["slop farm", { name: "Slop Farm", channelId: "UCslop1", titles: ["t1", "t2", "t3"] }],
    ["malformed chan", { name: "Malformed Chan", channelId: "UCbad1", titles: ["t1", "t2", "t3"] }],
  ]);
  Q.scheduleQualityChannelAudit(batch, (ks) => dropped.push(...ks));
  await new Promise((r) => setTimeout(r, 20));
  assert.strictEqual(Q.getCachedQualityAudit({ name: "Slop Farm", channelId: "UCslop1" })?.verdict, "DROP", "valid quality DROP is cached");
  assert.ok(dropped.includes("ucslop1"), "valid quality DROP triggers eviction callback");
  assert.strictEqual(Q.getCachedQualityAudit({ name: "Malformed Chan", channelId: "UCbad1" }), null, "bad-output ABSTAIN must not be cached for 30 days");

  // Cleared minedVideos entry suppresses stale matchedTopics across corroboration, like counts, earned set, anchors, and reset (even if re-liked later).
  const now = Date.now();
  const cnt = Q.countDistinctLikedVideosForTopic(
    { v1: { r: 5, t: now, v: { matchedTopics: ["k-pop animated parodies"], discoveryTopic: "standup comedy" } } },
    { v1: { t: now - 5000, topics: [] } },
    "k-pop animated parodies",
  );
  assert.strictEqual(cnt, 0, "cleared minedVideos entry suppresses stale matchedTopics even after re-like");

  const bClr = boot();
  bClr.state.ratingStates = {
    v1: { r: 5, t: now, v: { id: "v1", title: "Comedy Clip", matchedTopics: ["k-pop animated parodies"], discoveryTopic: "standup comedy" } },
  };
  bClr.state.likedVideos = [bClr.state.ratingStates.v1.v];
  bClr.state.minedVideos = { v1: { t: now - 5000, topics: [] } };
  assert.strictEqual(bClr.get("buildTopicLikeCounts")()["k-pop animated parodies"], undefined, "buildTopicLikeCounts ignores cleared matchedTopics");
  assert.ok(bClr.get("buildTopicLikeCounts")()["standup comedy"] >= 0.9, "buildTopicLikeCounts keeps independent discoveryTopic");
  assert.ok(!bClr.get("earnedTopicPhrases")(now).has("k-pop animated parodies"), "earnedTopicPhrases excludes cleared matchedTopics");
  assert.ok(bClr.get("earnedTopicPhrases")(now).has("standup comedy"), "earnedTopicPhrases keeps independent discoveryTopic");
  assert.ok(!bClr.get("collectPositiveAnchorTokens")().has("parodies"), "collectPositiveAnchorTokens excludes cleared matchedTopics");

  // Combined remote ratings + cleared mined bundle and later re-like must not create ontology nodes/edges for cleared phrases.
  const fs = await import("node:fs");
  const vm = await import("node:vm");
  const bOnt = boot();
  vm.runInContext(fs.readFileSync(new URL("../app/ontology.js", import.meta.url), "utf8"), bOnt.ctx);
  bOnt.state.ontologyGraph = { nodes: {}, edges: {}, clusters: {} };
  bOnt.get("_wgApplyRemoteFields")({
    ratings: {
      vClr1: {
        r: 5, t: now - 1000,
        v: { channelId: "UCclr1", channelName: "Comic", matchedTopics: ["k-pop animated parodies"], discoveryTopic: "standup comedy" },
      },
    },
    mined: { vClr1: { t: now - 1000, topics: [] } },
  });
  const badNodeId = bOnt.get("makeNodeId")("k-pop animated parodies");
  const goodNodeId = bOnt.get("makeNodeId")("standup comedy");
  assert.strictEqual(bOnt.state.ontologyGraph.nodes[badNodeId], undefined, "cleared matchedTopic must not create ontology node from remote bundle");
  assert.ok(bOnt.state.ontologyGraph.nodes[goodNodeId]?.weight > 0, "independent discoveryTopic still updates ontology");
  assert.ok(!Object.values(bOnt.state.ontologyGraph.edges).some((e) => e.source === badNodeId || e.target === badNodeId), "no CO_LIKED edge for cleared topic");
  assert.strictEqual(bOnt.state.likedVideos[0]?.id, "vClr1", "rebuilt likedVideos restores authoritative rating-map id");
  assert.ok(!bOnt.get("collectPositiveAnchorTokens")().has("parodies"), "positive anchors exclude cleared phrase on ID-less remote rating");

  // Later re-like (both remote and local positive graph helper) must keep cleared matchedTopic out of ontology.
  bOnt.get("_wgApplyRemoteRatings")({ vClr1: { r: 0, t: now - 500, v: { id: "vClr1" } } });
  bOnt.get("_wgApplyRemoteRatings")({
    vClr1: { r: 5, t: now, v: { id: "vClr1", channelId: "UCclr1", channelName: "Comic", matchedTopics: ["k-pop animated parodies"], discoveryTopic: "standup comedy" } },
  });
  bOnt.get("recordPositiveGraphRating")({ id: "vClr1", channelId: "UCclr1", channelName: "Comic", matchedTopics: ["k-pop animated parodies"], discoveryTopic: "standup comedy" });
  assert.strictEqual(bOnt.state.ontologyGraph.nodes[badNodeId], undefined, "re-like after clear must not resurrect cleared ontology node");

  // Staged clear on an already-credited like reverts ontology weight/edges, invalidates warmed topic-like cache, and ignores nonnumeric timestamps.
  const bRev = boot();
  vm.runInContext(fs.readFileSync(new URL("../app/ontology.js", import.meta.url), "utf8"), bRev.ctx);
  bRev.state.ontologyGraph = { nodes: {}, edges: {}, clusters: {} };
  const badId2 = bRev.get("makeNodeId")("k-pop animated parodies");
  const goodId2 = bRev.get("makeNodeId")("standup comedy");
  bRev.get("_wgApplyRemoteFields")({
    ratings: {
      vExist: { r: 5, t: now - 5000, v: { id: "vExist", channelId: "UCex1", channelName: "Ex", matchedTopics: ["k-pop animated parodies"], discoveryTopic: "standup comedy" } },
    },
    mined: { vExist: { t: now - 5000, topics: ["old mined phrase"] } },
  });
  assert.ok(bRev.get("buildTopicLikeCounts")()["k-pop animated parodies"] >= 0.9, "warmed cache starts with existing topic like count");
  assert.ok(bRev.state.ontologyGraph.nodes[badId2]?.weight > 0, "ontology initially credited existing topic");
  bRev.get("_wgApplyRemoteFields")({ mined: { vExist: { t: "bad-ts", topics: [] } } });
  assert.ok(bRev.get("buildTopicLikeCounts")()["k-pop animated parodies"] >= 0.9, "nonnumeric clear timestamp rejected by LWW merge");
  bRev.get("_wgApplyRemoteFields")({ mined: { vExist: { t: now - 2000, topics: [] } } });
  assert.strictEqual(bRev.get("buildTopicLikeCounts")()["k-pop animated parodies"], undefined, "warmed topic-like cache invalidated immediately on staged clear");
  assert.strictEqual(bRev.state.ontologyGraph.nodes[badId2].weight, 0, "cleared topic ontology node reverted to 0 while rating stays positive");
  assert.strictEqual(bRev.state.ontologyGraph.nodes[bRev.get("makeNodeId")("old mined phrase")].weight, 0, "cleared mined phrase node reverted to 0");
  assert.ok(Object.values(bRev.state.ontologyGraph.edges).filter((e) => e.source === badId2 || e.target === badId2).every((e) => e.weight === 0), "cleared topic edges reverted to 0");
  assert.ok(bRev.state.ontologyGraph.nodes[goodId2].weight > 0, "independent discoveryTopic weight preserved");

  // Combined clear + unlike reverts previously credited ontology nodes and edges cleanly to 0.
  const bUnl = boot();
  vm.runInContext(fs.readFileSync(new URL("../app/ontology.js", import.meta.url), "utf8"), bUnl.ctx);
  bUnl.state.ontologyGraph = { nodes: {}, edges: {}, clusters: {} };
  const badId3 = bUnl.get("makeNodeId")("k-pop animated parodies");
  const goodId3 = bUnl.get("makeNodeId")("standup comedy");
  bUnl.get("_wgApplyRemoteFields")({
    ratings: {
      vUnl: { r: 5, t: now - 5000, v: { id: "vUnl", channelId: "UCunl1", channelName: "Unl", matchedTopics: ["k-pop animated parodies"], discoveryTopic: "standup comedy" } },
    },
  });
  bUnl.get("_wgApplyRemoteFields")({
    ratings: { vUnl: { r: 0, t: now, v: { id: "vUnl" } } },
    mined: { vUnl: { t: now, topics: [] } },
  });
  assert.strictEqual(bUnl.state.ontologyGraph.nodes[badId3].weight, 0, "combined clear + unlike reverts cleared topic weight to 0");
  assert.strictEqual(bUnl.state.ontologyGraph.nodes[goodId3].weight, 0, "combined clear + unlike reverts discovery topic weight to 0");
  assert.ok(Object.values(bUnl.state.ontologyGraph.edges).every((e) => e.weight === 0), "combined clear + unlike reverts all ontology edges to 0");

  // Overlapping matched + tier-A mined topic: clear + unlike reverts ontology cleanly to 0 and prunes auto-mined likedTopics while keeping explicit likes.
  const bOv = boot();
  vm.runInContext(fs.readFileSync(new URL("../app/ontology.js", import.meta.url), "utf8"), bOv.ctx);
  bOv.state.ontologyGraph = { nodes: {}, edges: {}, clusters: {} };
  bOv.state.likedTopics = ["explicit pottery"];
  const ovBad = "k-pop animated parodies";
  const ovBadId = bOv.get("makeNodeId")(ovBad);
  bOv.get("_wgApplyRemoteFields")({
    ratings: { x: { r: 5, t: now - 5000, v: { matchedTopics: [ovBad], channelId: "UCex1" } } },
    mined: { x: { t: now - 4000, topics: [ovBad], tiers: { [ovBad]: "A" } } },
  });
  bOv.get("_wgApplyRemoteFields")({
    ratings: { x: { r: 0, t: now, v: { id: "x" } } },
    mined: { x: { t: now, topics: [] } },
  });
  assert.strictEqual(bOv.state.ontologyGraph.nodes[ovBadId].weight, 0, "overlapping matched+mined clear+unlike reverts node weight to 0");
  assert.ok(Object.values(bOv.state.ontologyGraph.edges).every((e) => e.weight === 0), "overlapping matched+mined clear+unlike reverts all edges to 0");
  assert.ok(!bOv.state.likedTopics.includes(ovBad), "cleared tier-A auto-mined phrase removed from likedTopics");
  assert.ok(!bOv.get("collectPositiveAnchorTokens")().has("parodies"), "cleared tier-A phrase removed from positive anchors");
  assert.ok(bOv.state.likedTopics.includes("explicit pottery"), "explicit user likedTopic preserved");

  // Local empty mining AND local all-filtered mining both reconcile ontology before a later unlike.
  const bLoc = boot();
  vm.runInContext(fs.readFileSync(new URL("../app/ontology.js", import.meta.url), "utf8"), bLoc.ctx);
  bLoc.state.ontologyGraph = { nodes: {}, edges: {}, clusters: {} };
  bLoc.state.burnedQueries.push({ phrase: "burned topic", tokens: ["burned", "topic"], sig: "burned topic" });
  const locBadId = bLoc.get("makeNodeId")(ovBad);
  bLoc.get("_wgApplyRemoteFields")({
    ratings: {
      x: { r: 5, t: now - 5000, v: { matchedTopics: [ovBad], channelId: "UCex1" } },
      y: { r: 5, t: now - 5000, v: { matchedTopics: [ovBad], channelId: "UCex2" } },
    },
  });
  bLoc.get("applyMinedTopics")("x", []);
  bLoc.get("applyMinedTopics")("y", [{ topic: "burned topic", tier: "A" }]);
  bLoc.get("_wgApplyRemoteFields")({
    ratings: { x: { r: 0, t: now, v: { id: "x" } }, y: { r: 0, t: now, v: { id: "y" } } },
  });
  assert.strictEqual(bLoc.state.ontologyGraph.nodes[locBadId].weight, 0, "local empty and all-filtered mining reconcile ontology to 0");
  assert.ok(Object.values(bLoc.state.ontologyGraph.edges).every((e) => e.weight === 0), "local empty mining leaves zero residual edges after unlike");
}

// 15. Legacy v1 gossip DROP & bad-output ABSTAIN are purged on boot and allow fresh quality audit
{
  const { get, ctx, store } = boot();
  const now = Date.now();
  store.set("wg_channel_quality_audit_v1", JSON.stringify({
    "legacy chan": { verdict: "DROP", label: "GOSSIP", t: now },
  }));
  store.set("wg_channel_quality_audit_v2", JSON.stringify({
    "bad abstain": { mode: "quality", verdict: "ABSTAIN", label: "MIXED", reason: "bad-output", t: now },
  }));
  const Q = get("WGQuality");
  assert.strictEqual(Q.evaluateChannelQualityGate({}, { name: "Legacy Chan" }, {}).drop, false, "legacy v1 gossip DROP is ignored");
  assert.strictEqual(store.has("wg_channel_quality_audit_v1"), false, "legacy v1 audit cache key removed on load");
  assert.strictEqual(Q.getCachedQualityAudit({ name: "Bad Abstain" }), null, "bad-output ABSTAIN is not honored from cache");
  let audited = 0;
  const diagLogs = [];
  ctx.debug = (msg) => diagLogs.push(String(msg));
  ctx.fetch = async () => {
    audited += 1;
    return {
      ok: true,
      json: async () => ({
        mode: "quality",
        classifications: [{ name: "Legacy Chan", label: "AISlopFarm", verdict: "DROP" }],
      }),
    };
  };
  Q.scheduleQualityChannelAudit(new Map([["legacy chan", { name: "Legacy Chan", titles: ["a", "b", "c"] }]]));
  await new Promise((r) => setTimeout(r, 20));
  assert.strictEqual(audited, 1, "legacy v1 entry does not block fresh quality audit");
  assert.strictEqual(Q.getCachedQualityAudit({ name: "Legacy Chan" }), null, "unrecognized quality label is not cached");
  assert.ok(diagLogs.some((m) => m.includes("AISLOPFARM")), "unrecognized quality label logs diagnostic via debug()");
}

console.log("All Quality Scoring & Channel Trust Gate Tests passed!");
