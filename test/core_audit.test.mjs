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

// (e) Bug 1: windowIds infinite loop / recursion guards in hydrateFastFanTopic,
// renderSmartFeedFromPool, and replenishSmartFeed.
{
  const { get, state, ctx } = boot();
  const liveNow = Date.now();
  state.feedMix = { shown: [{ id: "shown1", t: liveNow - 1000, topic: "pottery" }] };
  const fanCache = {
    pottery: {
      at: liveNow,
      videos: [
        { id: "shown1", title: "Already Shown", channelName: "C1", channelId: "UC1" },
        { id: "fresh1", title: "Fresh Pottery", channelName: "C2", channelId: "UC2" },
      ],
    },
  };
  const hydrated = get("hydrateFastFanTopic")(fanCache, "pottery", new Set(), new Set(["shown1"]));
  assert.deepStrictEqual(hydrated.videos.map(v => v.id), ["fresh1"],
    "hydrateFastFanTopic must filter out recentShownIds");

  // replenishSmartFeed terminates and prunes shownIds when takeSlate yields []
  state.smartFeedVideos = [];
  state.smartFeedSuggestionPool = [
    { id: "shown1", title: "Already Shown", channelName: "C1", _topic: "pottery", _rankScore: 10 },
  ];
  ctx.takeSlate = () => [];
  ctx.fillSmartFeedPreloadBuffer = async () => {};
  await get("replenishSmartFeed")(4, false);
  assert.strictEqual(state.smartFeedSuggestionPool.length, 0,
    "replenishSmartFeed must prune windowIds and return without recursing");

  // renderSmartFeedFromPool prunes windowIds and skips loadAnotherSmartFeedBatchIfNearBottom
  let nearBottomCalls = 0;
  ctx.loadAnotherSmartFeedBatchIfNearBottom = () => { nearBottomCalls++; };
  ctx.updateStatusText = () => {};
  state.smartFeedSuggestionPool = [
    { id: "shown1", title: "Already Shown", channelName: "C1", _topic: "pottery", _rankScore: 10 },
  ];
  get("renderSmartFeedFromPool")({ querySelectorAll: () => [], appendChild() {} });
  assert.strictEqual(state.smartFeedSuggestionPool.length, 0,
    "renderSmartFeedFromPool must prune windowIds when takeSlate returns empty");
  assert.strictEqual(nearBottomCalls, 0,
    "renderSmartFeedFromPool must NOT schedule rAF batch reload when 0 videos rendered");
  console.log("✅ (e) windowIds loop/recursion guards in fast-fan, pool render, and replenish");
}

// (f) Bug 2: sync shadow stamping & tombstone preservation on save + rebuild + startCrossBrowserSync
{
  const { get, state, ctx } = boot();
  state.videoRatings = { v1: 5 };
  get("saveVideoRatings")();
  assert.strictEqual(state.ratingStates.v1.r, 5, "saveVideoRatings stamps ratingStates");
  delete state.videoRatings.v1;
  get("saveVideoRatings")();
  assert.strictEqual(state.ratingStates.v1.r, 0, "deleting rating after stamp writes r=0 tombstone");

  state.queue = [{ id: "q1", title: "Q1" }];
  get("saveQueue")();
  assert.strictEqual(state.queueStates.q1.p, 1, "saveQueue stamps queueStates");
  state.queue = [];
  get("saveQueue")();
  assert.strictEqual(state.queueStates.q1.p, 0, "removing queue item stamps p=0 tombstone");

  state.playlists = { p1: { id: "p1", name: "Favs", createdAt: 1, videos: [{ id: "pv1", title: "PV1" }] } };
  get("savePlaylists")();
  assert.strictEqual(state.playlistStates.p1.videos.pv1.p, 1, "savePlaylists stamps playlistStates");
  delete state.playlists.p1;
  get("savePlaylists")();
  assert.strictEqual(state.playlistStates.p1.deleted, true, "deleting playlist stamps deleted=true");

  // Rebuild refreshes _lastStamped* so a subsequent local deletion tombstones remote items
  state.queueStates = { qRemote: { p: 1, t: now, v: { id: "qRemote", title: "Remote Q" } } };
  get("_wgRebuildQueue")();
  state.queue = [];
  get("saveQueue")();
  assert.strictEqual(state.queueStates.qRemote.p, 0, "_wgRebuildQueue refreshes _lastStampedQueue");
  console.log("✅ (f) sync shadow stamping & tombstones for ratings, queue, and playlists");
}

// (g) Bug 3: DOM & stored XSS sinks escaped
{
  const { get } = boot();
  const badge = get("videoCardBadgeHtml")({ isDiscover: true, discoveryTopic: '<img src=x onerror=alert(1)>' }, "");
  assert.ok(!badge.includes("<img"), "discoveryTopic badge must be HTML-escaped");
  const catBadge = get("videoCardBadgeHtml")({ isDiscover: false }, '<svg onload=alert(1)>');
  assert.ok(!catBadge.includes("<svg onload"), "categoryText badge must be HTML-escaped");
  console.log("✅ (g) XSS escaping in videoCardBadgeHtml");
}

// (h) Bug 7: resetDiscoveryFeed preserves negative-weight topics
{
  const { get, state } = boot();
  state.topics = [
    { phrase: "good topic", weight: 5, addedAt: now, origin: "hand", role: "core", bornRole: "core" },
    { phrase: "bad topic", weight: -10, addedAt: now, origin: "hand" },
    { phrase: "random guess", weight: 4, addedAt: now, origin: "brainstorm", role: "explore", bornRole: "explore" },
  ];
  const res = get("resetDiscoveryFeed")({ keepLikes: true });
  assert.ok(state.topics.some(t => t.phrase === "bad topic" && t.weight === -10),
    "negative-weight topic must be preserved across resetDiscoveryFeed");
  assert.ok(!res.dropped.includes("bad topic"),
    "negative-weight topic must not appear in dropped");
  console.log("✅ (h) resetDiscoveryFeed preserves negative-weight topics");
}

// (i) Bug 9: second-strike grounding burn persists strikes past TTL
{
  const { get, state } = boot();
  const DAY_MS = 86400e3;
  state.topics = [{ phrase: "slop niche", weight: 5, addedAt: now, origin: "brainstorm", role: "explore", bornRole: "explore" }];
  state.smartFeedTopicsQueue = ["slop niche"];
  get("applyGroundingVerdict")("slop niche", "SLOP");
  assert.strictEqual(state.groundingVerdicts["slop niche"].strikes, 1, "first SLOP strike persisted");
  assert.strictEqual(state.burnedQueries.length, 0, "first strike does not burn");

  // Age past 7d TTL and sweep: first-strike SLOP must survive sweepGroundingVerdicts
  state.groundingVerdicts["slop niche"].t = Date.now() - 8 * DAY_MS;
  get("sweepGroundingVerdicts")();
  assert.ok(state.groundingVerdicts["slop niche"], "first-strike SLOP must survive sweepGroundingVerdicts");

  // Second strike burns the topic
  get("applyGroundingVerdict")("slop niche", "SLOP");
  assert.ok(state.burnedQueries.some(b => (typeof b === "string" ? b : b.q) === "slop niche"),
    "second SLOP verdict must burn the topic");
  console.log("✅ (i) second-strike grounding burn survives TTL sweep and burns on strike 2");
}

// (j) Bug 11 & 12: seams & misc invariants (refreshChrome, graphRevertRating, Unicode sig,
// non-music regex, short disliked topic word-boundary, normalizeTimestamp, empty cid, sw.js & index.html)
{
  const { get, state, ctx } = boot();
  // Discover chrome refresh seam
  let refreshChromeCalls = 0;
  let renderFeedCalls = 0;
  ctx.window.WGDiscover = { refreshChrome: () => { refreshChromeCalls++; } };
  ctx.renderFeed = () => { renderFeedCalls++; };
  state.currentView = "discover-feed";
  get("refreshActiveViewAfterBackgroundSync")();
  assert.strictEqual(refreshChromeCalls, 1, "background sync on discover-feed calls WGDiscover.refreshChrome()");
  assert.strictEqual(renderFeedCalls, 0, "background sync on discover-feed must not call renderFeed()");

  // graphRevertRating seam on unlike
  let revertCalls = [];
  ctx.graphRevertRating = (g, v, prev) => { revertCalls.push({ id: v.id, prev }); };
  state.videoRatings = { vidU1: 5 };
  state.likedVideos = [{ id: "vidU1", title: "T", channelName: "C" }];
  get("applyVideoRating")({ id: "vidU1", title: "T", channelName: "C" }, 0);
  assert.deepStrictEqual(revertCalls, [{ id: "vidU1", prev: 5 }], "unlike delegates to graphRevertRating");

  // Unicode videoTitleSignature
  assert.strictEqual(get("videoTitleSignature")("日本語 テスト [Official]"), "日本語 テスト",
    "videoTitleSignature must preserve Unicode letters");

  // Anchored conversational prefixes in WG_NON_MUSIC_PREFIX_RE
  const nonMusicRe = get("WG_NON_MUSIC_PREFIX_RE");
  assert.strictEqual(nonMusicRe.test("Tell Me Why - Backstreet Boys"), false,
    "mid-title 'Why' must not match WG_NON_MUSIC_PREFIX_RE");
  assert.strictEqual(nonMusicRe.test("How to tune a guitar"), true,
    "leading 'How to' must match WG_NON_MUSIC_PREFIX_RE");
  assert.strictEqual(nonMusicRe.test("Guitar tutorial for beginners"), true,
    "format noun 'tutorial' must still match WG_NON_MUSIC_PREFIX_RE");

  // Short disliked topic uses word boundaries
  state.dislikedTopics = ["ai"];
  const m1 = [];
  assert.strictEqual(get("applyDislikedTopicPenalties")("oil painting techniques", m1), 0,
    "short disliked topic 'ai' must not match inside 'painting'");
  const m2 = [];
  assert.strictEqual(get("applyDislikedTopicPenalties")("new ai model review", m2), -15,
    "short disliked topic 'ai' matches standalone word");

  // eraBucketOf normalizes seconds timestamps
  const recentSec = Math.floor((Date.now() - 10 * DAY) / 1000);
  assert.strictEqual(get("eraBucketOf")(recentSec), "recent",
    "eraBucketOf must normalize epoch-seconds timestamps");

  // toggleChannelSubscription refuses empty channelId
  state.channels = [];
  assert.strictEqual(get("toggleChannelSubscription")("", "Ghost Channel"), false,
    "toggleChannelSubscription must refuse empty channelId");
  assert.strictEqual(state.channels.length, 0);

  // Per-profile watchedHistory persistence & default migration
  const hWatch = boot();
  hWatch.store.set("wallgarden_default_channels", "[]");
  hWatch.store.set("wallgarden_default_topics", "[]");
  hWatch.store.set("wallgarden_default_blocked_channels", "[]");
  hWatch.store.set("wallgarden_watched", JSON.stringify({ legacyVid: 12345 }));
  hWatch.ctx.hydrateBootSettingsUI = () => {};
  hWatch.ctx.migrateTopicsToGraph = () => {};
  hWatch.state.currentProfile = "default";
  hWatch.get("loadState")();
  assert.strictEqual(hWatch.state.watchedHistory.legacyVid, 12345, "default profile migrates legacy wallgarden_watched");
  assert.ok(hWatch.store.get("wallgarden_default_watched"), "migrated watchedHistory stored under profile key");
  hWatch.get("markVideoWatched")("newVid");
  assert.ok(JSON.parse(hWatch.store.get("wallgarden_default_watched")).newVid > 0, "markVideoWatched writes profile-scoped key");

  // Static checks for sw.js, index.html, app.css
  const fs = await import("node:fs");
  const swSrc = fs.readFileSync(new URL("../app/sw.js", import.meta.url), "utf8");
  assert.ok(swSrc.includes("wallgarden-v7"), "sw.js CACHE_NAME bumped to wallgarden-v7");
  assert.ok(!/event\.respondWith\(\s*caches\.match\(event\.request\)\.then\(/.test(swSrc),
    "sw.js must register event.waitUntil synchronously outside caches.match().then()");
  assert.ok(swSrc.includes("event.waitUntil(handled.then(() => cacheWritePromise"),
    "sw.js must chain cacheWritePromise to event.waitUntil synchronously");

  const htmlSrc = fs.readFileSync(new URL("../app/index.html", import.meta.url), "utf8");
  assert.ok(!htmlSrc.includes('class="recommendations-container" class="settings-section-card"'),
    "index.html must not have duplicate class attribute on recommendations-container");

  const cssSrc = fs.readFileSync(new URL("../app/app.css", import.meta.url), "utf8");
  assert.ok(/\.icon-svg\s*\{[^}]*pointer-events:\s*none/.test(cssSrc),
    "app.css .icon-svg must set pointer-events: none");
  console.log("✅ (j) seams, Unicode sig, non-music regex, short disliked boundary, watched migration, sw/html/css");
}

// (k) findCachedVideo handles direct video-id object entries alongside channel arrays,
// and WALLGARDEN_SAVE with unknown playlistId triggers pullRemoteState instead of Watchlist fallback.
{
  const { get, state, ctx } = boot();
  state.cache = {
    videos: {
      directVid: { id: "directVid", title: "Direct Object Entry" },
      UCchan1: [{ id: "arrVid", title: "Channel Array Entry" }],
    },
  };
  assert.strictEqual(get("findCachedVideo")("directVid").title, "Direct Object Entry",
    "findCachedVideo must return direct non-array video-id entry without throwing");
  assert.strictEqual(get("findCachedVideo")("arrVid").title, "Channel Array Entry",
    "findCachedVideo must skip non-array entries and scan channel arrays");
  assert.strictEqual(get("findCachedVideo")("missingVid"), null);

  let pullCalls = 0;
  ctx.pullRemoteState = () => { pullCalls++; };
  state.playlists = {};
  state.queue = [];
  get("handleExtensionSyncEvent")({
    action: "WALLGARDEN_SAVE",
    videoId: "vidPL1",
    title: "Saved To Remote Playlist",
    playlistId: "pl_remote_123",
    playlistName: "Remote PL",
  });
  assert.strictEqual(state.queue.length, 0,
    "unknown playlistId must NOT fall back to Watchlist");
  assert.strictEqual(pullCalls, 1,
    "unknown playlistId must trigger pullRemoteState()");
  console.log("✅ (k) findCachedVideo direct-object safety & WALLGARDEN_SAVE unknown-playlist sync");
}

console.log("\ncore_audit: all invariant checks passed");
