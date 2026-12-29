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
    assert.ok(topic.weight >= 7, "uncorroborated primary mined weight applies");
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

// (e) windowIds loop/recursion guards in hydrateFastFanTopic,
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

// (f) Sync shadow stamping & tombstone preservation on save + rebuild + startCrossBrowserSync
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

// (g) DOM & stored XSS sinks escaped
{
  const { get } = boot();
  const badge = get("videoCardBadgeHtml")({ isDiscover: true, discoveryTopic: '<img src=x onerror=alert(1)>' }, "");
  assert.ok(!badge.includes("<img"), "discoveryTopic badge must be HTML-escaped");
  const catBadge = get("videoCardBadgeHtml")({ isDiscover: false }, '<svg onload=alert(1)>');
  assert.ok(!catBadge.includes("<svg onload"), "categoryText badge must be HTML-escaped");
  console.log("✅ (g) XSS escaping in videoCardBadgeHtml");
}

// (h) resetDiscoveryFeed preserves negative-weight topics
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

// (i) Second-strike grounding burn persists strikes past TTL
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

// (j) Cross-module seams & core invariants (refreshChrome, graphRevertRating, Unicode sig,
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
  assert.ok(/const\s+CACHE_NAME\s*=\s*["']wallgarden-v8["']/.test(swSrc), "sw.js CACHE_NAME exact wallgarden-v8");
  const dockerSrc = fs.readFileSync(new URL("../Dockerfile", import.meta.url), "utf8");
  assert.ok(dockerSrc.includes("sync-service/channel_trust.py"), "Dockerfile copies sync-service/channel_trust.py");
  ["qualityScoring.js", "channelTrust.js", "musicSeeds.js"].forEach(script => {
    assert.ok(dockerSrc.includes(`COPY --from=minifier /build/app/${script} /usr/share/nginx/html/${script}`),
      `Dockerfile ships minified ${script}`);
  });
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
  ctx.pullRemoteState = async () => {
    pullCalls++;
    state.playlists.pl_remote_123 = { id: "pl_remote_123", name: "Remote PL", createdAt: 1, videos: [] };
  };
  state.playlists = {};
  state.queue = [];
  await get("EXTENSION_SYNC_HANDLERS").WALLGARDEN_SAVE({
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
  assert.ok(state.playlists.pl_remote_123.videos.some(v => v.id === "vidPL1"),
    "after pullRemoteState resolves, WALLGARDEN_SAVE must retry and insert into synced playlist");
  console.log("✅ (k) findCachedVideo direct-object safety & WALLGARDEN_SAVE unknown-playlist sync+retry");
}

// (l) Profile lifecycle, ontology rating transitions & v3 node-ID migration,
// thumbnail/model XSS guards, grounding HTTP 500 + topicRole(), and stale preload discard.
{
  const fs = await import("node:fs");
  const vm = await import("node:vm");
  const ontSrc = fs.readFileSync(new URL("../app/ontology.js", import.meta.url), "utf8");

  // 1. switchProfile seeds sync shadows so immediate deletion tombstones cleanly
  {
    const h = boot();
    h.ctx.document.getElementById = () => ({ textContent: "", value: "", classList: { add() {}, remove() {}, toggle() {} } });
    h.ctx.hydrateBootSettingsUI = () => {};
    h.ctx.migrateTopicsToGraph = () => {};
    h.ctx.renderFeed = () => {};
    h.ctx.renderSearchSuggestions = () => {};
    h.ctx.pullRemoteState = () => {};
    h.ctx.showToast = () => {};
    h.state.profiles = ["default", "work"];
    h.store.set("wallgarden_profiles", JSON.stringify(["default", "work"]));
    h.store.set("wallgarden_work_channels", "[]");
    h.store.set("wallgarden_work_topics", "[]");
    h.store.set("wallgarden_work_blocked_channels", "[]");
    h.store.set("wallgarden_work_queue", JSON.stringify([{ id: "wq1", title: "WQ1" }]));
    h.store.set("wallgarden_work_video_ratings", JSON.stringify({ wr1: 5 }));
    h.store.set("wallgarden_work_playlists", JSON.stringify({ wp1: { id: "wp1", name: "WorkPL", createdAt: 1, videos: [{ id: "wpv1", title: "WPV1" }] } }));
    h.get("switchProfile")("work");
    h.state.queue = [];
    h.get("saveQueue")();
    delete h.state.videoRatings.wr1;
    h.get("saveVideoRatings")();
    delete h.state.playlists.wp1;
    h.get("savePlaylists")();
    assert.strictEqual(h.state.queueStates.wq1.p, 0, "immediate queue delete after switchProfile must tombstone");
    assert.strictEqual(h.state.ratingStates.wr1.r, 0, "immediate rating delete after switchProfile must tombstone");
    assert.strictEqual(h.state.playlistStates.wp1.deleted, true, "immediate playlist delete after switchProfile must tombstone");
  }

  // 2. deleteProfile cleans up watched, rating_states, queue_states, playlist_states
  {
    const h = boot();
    h.ctx.confirm = () => true;
    h.ctx.renderProfileDropdowns = () => {};
    h.ctx.showToast = () => {};
    h.state.profiles = ["default", "temp"];
    for (const suffix of ["watched", "rating_states", "queue_states", "playlist_states"]) {
      h.store.set(`wallgarden_temp_${suffix}`, "{}");
    }
    h.get("deleteProfile")("temp");
    for (const suffix of ["watched", "rating_states", "queue_states", "playlist_states"]) {
      assert.strictEqual(h.store.has(`wallgarden_temp_${suffix}`), false,
        `deleteProfile must remove wallgarden_temp_${suffix}`);
    }
  }

  // 3. Real ontology.js rating transitions (like->dislike->clear, repeated LIKE, remote unlike/flip)
  //    & v3 node-ID migration on loadState()
  {
    const h = boot();
    vm.runInContext(ontSrc, h.ctx, { filename: "ontology.js" });
    h.state.ontologyGraph = { nodes: {}, edges: {}, clusters: {} };
    const vid = { id: "ontV1", title: "Optics", channelName: "Lab", channelId: "UClab", matchedTopics: ["optics"] };
    const topicId = h.get("makeNodeId")("optics");

    // like -> repeated like (no double weight) -> dislike -> clear
    h.get("applyVideoRating")(vid, 5);
    const wAfterLike = h.state.ontologyGraph.nodes[topicId].weight;
    h.get("applyVideoRating")(vid, 5);
    assert.strictEqual(h.state.ontologyGraph.nodes[topicId].weight, wAfterLike,
      "repeated LIKE must not double-mutate ontology weight");
    h.get("applyVideoRating")(vid, -5);
    const wAfterFlip = h.state.ontologyGraph.nodes[topicId].weight;
    assert.ok(wAfterFlip < 0, "like -> dislike flip must revert like and apply dislike");
    h.get("applyVideoRating")(vid, 0);
    assert.strictEqual(h.state.ontologyGraph.nodes[topicId].weight, 0,
      "clearing dislike must revert weight back to 0");

    // Remote unlike & flip via _wgApplyRemoteRatings
    h.state.ratingStates = { ontV1: { r: 5, t: 100, v: vid } };
    h.get("applyVideoRating")(vid, 5);
    assert.ok(h.state.ontologyGraph.nodes[topicId].weight > 0);
    h.get("_wgApplyRemoteRatings")({ ontV1: { r: 0, t: 200, v: vid } });
    assert.strictEqual(h.state.ontologyGraph.nodes[topicId].weight, 0,
      "remote unlike must revert ontology weight via graphRevertRating");

    // v3 ontology node-ID migration on loadState()
    const legacyGraph = {
      nodes: {
        c: { id: "c", label: "c++", type: "Topic", weight: 4, hitCount: 2 },
        rust: { id: "rust", label: "rust", type: "Topic", weight: 3, hitCount: 1 },
      },
      edges: { "c--rust": { id: "c--rust", source: "c", target: "rust", type: "CO_LIKED", weight: 2 } },
      clusters: {},
    };
    h.store.set("wallgarden_default_channels", "[]");
    h.store.set("wallgarden_default_topics", "[]");
    h.store.set("wallgarden_default_blocked_channels", "[]");
    h.store.set("wallgarden_default_ontology_graph", JSON.stringify(legacyGraph));
    h.store.set("wallgarden_default_ontology_v2_migrated", "1");
    h.ctx.hydrateBootSettingsUI = () => {};
    h.get("loadState")();
    const cppId = h.get("makeNodeId")("c++");
    assert.ok(h.state.ontologyGraph.nodes[cppId], "loadState must migrate pre-v3 'c++' node ID");
    assert.strictEqual(h.store.get("wallgarden_default_ontology_v3_migrated"), "1");
  }

  // 4. safeYoutubeThumbUrl rejects malformed IDs; fetchWallgardenModels catch uses DOM option
  {
    const h = boot();
    assert.strictEqual(h.get("safeYoutubeThumbUrl")("dQw4w9WgXcQ", "default"), "https://i.ytimg.com/vi/dQw4w9WgXcQ/default.jpg");
    assert.strictEqual(h.get("safeYoutubeThumbUrl")("bad'\"id<script>", "hqdefault"), "");
    assert.strictEqual(h.get("safeYoutubeThumbUrl")("../escape", "hqdefault"), "");

    const appended = [];
    const fakeSelect = {
      innerHTML: "old",
      appendChild(el) { appended.push(el); },
    };
    h.ctx.document.getElementById = (id) => (id === "select-llm-model" ? fakeSelect : null);
    h.ctx.document.createElement = (tag) => ({ tagName: tag.toUpperCase(), value: "", textContent: "" });
    h.ctx.fetch = async () => { throw new Error("offline"); };
    h.state.settings.llmModel = '"><img src=x onerror=alert(1)>';
    await h.get("fetchWallgardenModels")();
    assert.strictEqual(fakeSelect.innerHTML, "", "fallback must clear innerHTML and append DOM option");
    assert.strictEqual(appended.length, 1);
    assert.strictEqual(appended[0].textContent, '"><img src=x onerror=alert(1)>');
  }

  // 5. Grounding HTTP 500 never burns; legacy high-weight topic without .role skipped via topicRole()
  {
    let fetchCalls = 0;
    const h = boot({
      fetch: async () => { fetchCalls++; return { ok: false, status: 500, json: async () => ({}) }; },
    });
    h.state.settings.groundingEnabled = true;
    h.state.topics = [
      { phrase: "legacy core", weight: 12, addedAt: now, origin: "hand" },
      { phrase: "explore candidate", weight: 4, addedAt: now, origin: "brainstorm", role: "explore" },
    ];
    h.state.smartFeedTopicsQueue = ["legacy core", "explore candidate"];
    await h.get("groundNextQueuedTopics")();
    assert.strictEqual(fetchCalls, 1, "legacy core topic (weight >= 10 via topicRole) must be skipped");
    assert.strictEqual(h.state.groundingVerdicts["explore candidate"], undefined,
      "HTTP 500 must NOT record DEAD verdict");
    assert.strictEqual(h.state.burnedQueries.length, 0, "HTTP 500 must never burn");
  }

  // 6. Mid-flight profile switch discards stale fetchSmartFeedFallbackTopic results
  {
    let resolveFetch;
    const h = boot();
    h.ctx.__resolveHook = (res) => { resolveFetch = res; };
    h.get("updateStatusText = () => {}; fetchVideosForTopic = () => new Promise(res => globalThis.__resolveHook(res));");
    h.state.currentProfile = "default";
    h.state.currentView = "smart-feed";
    h.state.smartFeedTopicsQueue = ["pottery"];
    const p = h.get("fetchSmartFeedFallbackTopic")({ querySelectorAll: () => [], appendChild() {} }, null);
    h.state.currentProfile = "other";
    h.get("endPreloadGeneration")();
    resolveFetch([{ id: "staleFallback1", title: "Pottery", channelName: "C", channelId: "UC1" }]);
    await p;
    assert.strictEqual(h.state.smartFeedVideos.length, 0,
      "stale fallback fetch after profile switch must not write into incoming profile smartFeedVideos");
    assert.strictEqual(h.state.smartFeedSuggestionPool.length, 0,
      "stale fallback fetch after profile switch must not write into incoming profile pool");
  }
  console.log("✅ (l) profile shadows/delete, ontology transitions/v3, XSS, grounding 500/topicRole, stale preload");
}

// (m) Channel-ID v3 migration, reset/liked-channel/save staleness guards,
// slim rating topic preservation + remote tombstone revert, zero-result Google cache,
// and renderer-level XSS checks for queue/playlists/modal.
{
  const fs = await import("node:fs");
  const vm = await import("node:vm");
  const ontSrc = fs.readFileSync(new URL("../app/ontology.js", import.meta.url), "utf8");

  // 1. loadState passes knownChannelIds to graphMigrateNodeIds for hyphenated UCab-cd
  {
    const h = boot();
    vm.runInContext(ontSrc, h.ctx, { filename: "ontology.js" });
    const legacyGraph = {
      nodes: {
        node_ucabcd: { id: "node_ucabcd", label: "Hyphen Channel", type: "Channel", weight: 4, hitCount: 1 },
        rust: { id: "rust", label: "rust", type: "Topic", weight: 3, hitCount: 1 },
      },
      edges: { "node_ucabcd--rust": { id: "node_ucabcd--rust", source: "node_ucabcd", target: "rust", type: "CO_LIKED", weight: 2 } },
      clusters: {},
    };
    h.store.set("wallgarden_default_channels", JSON.stringify([{ id: "UCab-cd", name: "Hyphen Channel" }]));
    h.store.set("wallgarden_default_topics", "[]");
    h.store.set("wallgarden_default_blocked_channels", "[]");
    h.store.set("wallgarden_default_ontology_graph", JSON.stringify(legacyGraph));
    h.store.set("wallgarden_default_ontology_v2_migrated", "1");
    h.ctx.hydrateBootSettingsUI = () => {};
    h.get("loadState")();
    const migratedId = h.get("makeNodeId")("UCab-cd");
    assert.ok(h.state.ontologyGraph.nodes[migratedId], "loadState must migrate legacy node_ucabcd via state.channels");
    assert.strictEqual(h.state.ontologyGraph.nodes[migratedId].channelId, "UCab-cd");

    // Also migrate when channelId exists ONLY in persisted playlists/queue/channelProfiles
    const hPl = boot();
    vm.runInContext(ontSrc, hPl.ctx, { filename: "ontology.js" });
    hPl.store.set("wallgarden_default_channels", "[]");
    hPl.store.set("wallgarden_default_topics", "[]");
    hPl.store.set("wallgarden_default_blocked_channels", "[]");
    hPl.store.set("wallgarden_default_playlists", JSON.stringify({ p1: { id: "p1", name: "PL", videos: [{ id: "pv1", channelId: "UCab-cd" }] } }));
    hPl.store.set("wallgarden_default_ontology_graph", JSON.stringify(legacyGraph));
    hPl.store.set("wallgarden_default_ontology_v2_migrated", "1");
    hPl.ctx.hydrateBootSettingsUI = () => {};
    hPl.get("loadState")();
    assert.ok(hPl.state.ontologyGraph.nodes[migratedId], "loadState must migrate legacy node_ucabcd via persisted playlists");

    // Also migrate when channelId exists ONLY in persisted queue_states
    const hQs = boot();
    vm.runInContext(ontSrc, hQs.ctx, { filename: "ontology.js" });
    hQs.store.set("wallgarden_default_channels", "[]");
    hQs.store.set("wallgarden_default_topics", "[]");
    hQs.store.set("wallgarden_default_blocked_channels", "[]");
    hQs.store.set("wallgarden_default_queue_states", JSON.stringify({ qv1: { p: 1, t: 10, v: { id: "qv1", channelId: "UCab-cd" } } }));
    hQs.store.set("wallgarden_default_ontology_graph", JSON.stringify(legacyGraph));
    hQs.store.set("wallgarden_default_ontology_v2_migrated", "1");
    hQs.ctx.hydrateBootSettingsUI = () => {};
    hQs.get("loadState")();
    assert.ok(hQs.state.ontologyGraph.nodes[migratedId], "loadState must migrate legacy node_ucabcd via persisted queue_states");
  }

  // 2. resetDiscoveryFeed releases in-flight preload & fallback loading flags
  {
    const h = boot();
    h.state.smartFeedPreloadLoading = true;
    h.state.smartFeedLoading = true;
    h.get("resetDiscoveryFeed")({ keepLikes: true });
    assert.strictEqual(h.state.smartFeedPreloadLoading, false, "resetDiscoveryFeed must clear smartFeedPreloadLoading");
    assert.strictEqual(h.state.smartFeedLoading, false, "resetDiscoveryFeed must clear smartFeedLoading");
  }

  // 3. Delayed liked-channel upload response discarded after profile switch,
  //    and same-profile endPreloadGeneration rolls back stamps so replacement fetches immediately
  {
    let resolveSupply;
    const h = boot({
      fetch: () => new Promise(res => { resolveSupply = res; }),
    });
    h.state.currentProfile = "default";
    h.state.ratingStates = {
      l1: { r: 5, t: Date.now(), v: { id: "l1", title: "T1", channelName: "Ch", channelId: "UCch1" } },
      l2: { r: 5, t: Date.now(), v: { id: "l2", title: "T2", channelName: "Ch", channelId: "UCch1" } },
    };
    const p = h.get("fetchLikedChannelUploads")();
    await new Promise(r => setTimeout(r, 5));
    h.state.currentProfile = "work";
    h.get("endPreloadGeneration")();
    resolveSupply({ ok: true, json: async () => ({ items: [{ video_id: "staleUp1", title: "Stale", channel: "Ch", channel_id: "UCch1", duration_secs: 300 }] }) });
    const res = await p;
    assert.strictEqual(res.length, 0, "stale liked-channel supply after profile switch must return []");
    assert.strictEqual(h.state.smartFeedSuggestionPool.length, 0, "stale liked-channel supply must not pollute incoming pool");

    // Same-profile endPreloadGeneration during unresolved request rolls back stamp for replacement fetch
    let fetchCount = 0;
    const hSame = boot({
      fetch: () => {
        fetchCount++;
        if (fetchCount === 1) return new Promise(() => {});
        return Promise.resolve({ ok: true, json: async () => ({ items: [{ video_id: "freshUp2", title: "Fresh Upload", channel: "Ch", channel_id: "UCch1", duration_secs: 300 }] }) });
      },
    });
    hSame.state.currentProfile = "default";
    hSame.state.ratingStates = {
      l1: { r: 5, t: Date.now(), v: { id: "l1", title: "T1", channelName: "Ch", channelId: "UCch1" } },
      l2: { r: 5, t: Date.now(), v: { id: "l2", title: "T2", channelName: "Ch", channelId: "UCch1" } },
    };
    hSame.get("fetchLikedChannelUploads")();
    await new Promise(r => setTimeout(r, 5));
    assert.strictEqual(fetchCount, 1);
    hSame.get("endPreloadGeneration")();
    const res2 = await hSame.get("fetchLikedChannelUploads")();
    assert.strictEqual(fetchCount, 2, "same-profile endPreloadGeneration must roll back stamp so replacement fetch runs");
    assert.strictEqual(res2.length, 1);
  }

  // 4. WALLGARDEN_SAVE unknown-playlist retry survives same-profile endPreloadGeneration,
  //    but bails if profile/_syncProfileGen changes during pull
  {
    let resolvePullSame;
    const hSame = boot();
    hSame.ctx.showToast = () => {};
    hSame.ctx.pullRemoteState = () => new Promise(res => { resolvePullSame = res; });
    hSame.state.currentProfile = "default";
    hSame.state.playlists = {};
    const pSame = hSame.get("EXTENSION_SYNC_HANDLERS").WALLGARDEN_SAVE({
      action: "WALLGARDEN_SAVE", videoId: "vidSame", title: "Same", playlistId: "plS", playlistName: "PLS"
    });
    hSame.get("endPreloadGeneration")();
    hSame.state.playlists = { plS: { id: "plS", name: "Same PLS", createdAt: 1, videos: [] } };
    resolvePullSame();
    await pSame;
    assert.strictEqual(hSame.state.playlists.plS.videos.length, 1,
      "same-profile endPreloadGeneration during pull must not cancel pending playlist save");

    let resolvePull;
    const h = boot();
    h.ctx.pullRemoteState = () => new Promise(res => { resolvePull = res; });
    h.state.currentProfile = "default";
    h.state.playlists = {};
    const p = h.get("EXTENSION_SYNC_HANDLERS").WALLGARDEN_SAVE({
      action: "WALLGARDEN_SAVE", videoId: "vidCross", title: "Cross", playlistId: "plX", playlistName: "PLX"
    });
    h.state.currentProfile = "work";
    h.get("_syncProfileGen += 1");
    h.state.playlists = { plX: { id: "plX", name: "Work PLX", createdAt: 1, videos: [] } };
    resolvePull();
    await p;
    assert.strictEqual(h.state.playlists.plX.videos.length, 0,
      "WALLGARDEN_SAVE retry must not write into incoming profile's playlist after profile switch");
  }

  // 5. _wgSlim preserves matchedTopics + contentPatterns, and saveVideoRatings(video)
  //    stamps Discover-only videos so metadata-poor remote tombstones revert all weights & edges to 0
  {
    const h = boot();
    vm.runInContext(ontSrc, h.ctx, { filename: "ontology.js" });
    h.state.ontologyGraph = { nodes: {}, edges: {}, clusters: {} };
    const vid = { id: "slimV1", title: "Optics", channelName: "Lab", channelId: "UClab", matchedTopics: ["optics", "all-caps"] };
    h.state.smartFeedVideos = [vid];
    h.get("applyVideoRating")(vid, 5);
    assert.deepStrictEqual(plain(h.state.ratingStates.slimV1.v.matchedTopics), ["optics"],
      "_wgSlim must preserve filtered matchedTopics in ratingStates");
    assert.deepStrictEqual(plain(h.state.ratingStates.slimV1.v.contentPatterns), ["all-caps"],
      "_wgSlim must preserve contentPatterns in ratingStates");
    const topicId = h.get("makeNodeId")("optics");
    const patternId = h.get("makeNodeId")("all-caps");
    const labChId = h.get("makeNodeId")("UClab");
    assert.ok(h.state.ontologyGraph.nodes[topicId].weight > 0);
    assert.ok(h.state.ontologyGraph.nodes[patternId].weight > 0);
    // Newer sparse same-rating refresh must preserve applied ontology metadata for later tombstone revert
    h.get("_wgApplyRemoteRatings")({ slimV1: { r: 5, t: Date.now() + 500, v: { id: "slimV1" } } });
    h.get("_wgApplyRemoteRatings")({ slimV1: { r: 0, t: Date.now() + 1000, v: { id: "slimV1" } } });
    assert.strictEqual(h.state.ontologyGraph.nodes[topicId].weight, 0,
      "remote tombstone after sparse same-rating refresh must revert optics node weight to 0");
    assert.strictEqual(h.state.ontologyGraph.nodes[patternId].weight, 0,
      "remote tombstone after sparse same-rating refresh must revert all-caps node weight to 0");
    assert.strictEqual(h.state.ontologyGraph.nodes[labChId].weight, 0,
      "remote tombstone after sparse same-rating refresh must revert channel node weight to 0");
    Object.values(h.state.ontologyGraph.edges).forEach(e => {
      assert.strictEqual(e.weight, 0, `incident edge ${e.id} must revert to 0`);
    });

    // Discover-only disliked video reverts cleanly on both remote undislike and live extension UNDISLIKE stub
    const hDisc = boot();
    vm.runInContext(ontSrc, hDisc.ctx, { filename: "ontology.js" });
    hDisc.state.ontologyGraph = { nodes: {}, edges: {}, clusters: {} };
    const discVid = { id: "discOnly1", title: "Ceramics", channelName: "Kiln", channelId: "UCkiln", discoveryTopic: "ceramics" };
    hDisc.get("applyVideoRating")(discVid, -5);
    const cerId = hDisc.get("makeNodeId")("ceramics");
    const chId = hDisc.get("makeNodeId")("UCkiln");
    assert.ok(hDisc.state.ontologyGraph.nodes[cerId].weight < 0);
    assert.ok(hDisc.state.ontologyGraph.nodes[chId].weight < 0);
    hDisc.get("_wgApplyRemoteRatings")({ discOnly1: { r: 0, t: Date.now() + 1000, v: { id: "discOnly1" } } });
    assert.strictEqual(hDisc.state.ontologyGraph.nodes[cerId].weight, 0, "Discover-only topic weight reverts to 0");
    assert.strictEqual(hDisc.state.ontologyGraph.nodes[chId].weight, 0, "Discover-only channel weight reverts to 0");

    // Live extension UNDISLIKE stub reverses stored Discover topic/channel/edges via ratingStates
    const hExt = boot();
    vm.runInContext(ontSrc, hExt.ctx, { filename: "ontology.js" });
    hExt.ctx.showToast = () => {};
    hExt.state.ontologyGraph = { nodes: {}, edges: {}, clusters: {} };
    hExt.get("applyVideoRating")(discVid, -5);
    hExt.get("EXTENSION_SYNC_HANDLERS").UNDISLIKE({ action: "UNDISLIKE", videoId: "discOnly1", title: "Stub" });
    assert.strictEqual(hExt.state.ontologyGraph.nodes[cerId].weight, 0, "extension UNDISLIKE stub reverts topic weight to 0");
    assert.strictEqual(hExt.state.ontologyGraph.nodes[chId].weight, 0, "extension UNDISLIKE stub reverts channel weight to 0");
    Object.values(hExt.state.ontologyGraph.edges).forEach(e => {
      assert.strictEqual(e.weight, 0, `extension UNDISLIKE stub reverts edge ${e.id} to 0`);
    });
  }

  // 6. Zero-result Google API search caches [] so renderSearchView does not re-fetch
  {
    let googleCalls = 0;
    const h = boot({
      fetch: async () => { googleCalls++; return { ok: true, status: 200, json: async () => ({ items: [] }) }; },
    });
    h.ctx.updateStatusText = () => {};
    h.state.currentView = "search_zeroquery";
    h.state.settings.useGoogleApiSearch = true;
    await h.get("searchDiscoveryViaGoogleApi")("zeroquery", "zeroquery", 0);
    assert.strictEqual(googleCalls, 1);
    assert.ok(Array.isArray(h.get("sessionTopicSearchCache").zeroquery),
      "zero-result Google API search must initialize sessionTopicSearchCache[cacheKey] = []");
    assert.strictEqual(h.get("sessionTopicSearchCache").zeroquery.length, 0);
  }

  // 7. Renderer-level XSS checks on renderQueueUI, renderPlaylistsView, showPlaylistModal
  //    plus finishDiscoverBatch end-of-results messaging for small vs capped caches
  {
    const { FakeDOMElement } = await import("./_dom.mjs");
    const serializeTree = (el) => {
      if (!el) return "";
      const parts = [el.innerHTML || "", el.src || "", (el.style && el.style.backgroundImage) || ""];
      (el.children || []).forEach(c => parts.push(serializeTree(c)));
      return parts.join("|");
    };
    const h = boot();
    const makeNode = (tag = "div") => new FakeDOMElement(tag);
    const badId = 'bad"id\'<img src=x onerror=alert(1)>';
    const badVid = { id: badId, title: "<b>Bad</b>", channelName: "Ch" };
    h.state.queue = [badVid];
    h.state.playlists = { p1: { id: "p1", name: "PL", createdAt: 1, videos: [badVid, badVid] } };

    const inlinePlayer = makeNode("div");
    inlinePlayer.id = "inline-player";
    const qList = makeNode("div");
    qList.className = "sidebar-queue-list";
    inlinePlayer.appendChild(qList);
    const pGrid = makeNode("div");
    const pHdr = makeNode("div");
    const pVGrid = makeNode("div");
    const pTitle = makeNode("h2");
    const modal = makeNode("div");
    const modalList = makeNode("div");
    const modalInput = makeNode("input");
    const modalCreate = makeNode("button");
    const modalClose = makeNode("button");
    const vGrid = makeNode("div");
    const idMap = {
      "inline-player": inlinePlayer, "video-grid": vGrid,
      "playlists-grid": pGrid, "playlist-videos-header": pHdr, "playlist-videos-grid": pVGrid,
      "current-playlist-title": pTitle, "playlist-modal": modal, "playlist-modal-list": modalList,
      "input-new-playlist": modalInput, "btn-submit-new-playlist": modalCreate, "btn-close-playlist-modal": modalClose,
    };
    h.ctx.document.getElementById = (id) => idMap[id] || null;
    h.ctx.document.querySelector = (sel) => (sel === ".sidebar-queue-list" ? qList : null);
    h.ctx.document.querySelectorAll = () => [];
    h.ctx.document.createElement = (tag) => makeNode(tag);

    h.get("renderQueueUI")();
    assert.ok(qList.children.length > 0, "renderQueueUI must render queue items");
    assert.ok(!serializeTree(qList).includes("onerror=alert") && !serializeTree(qList).includes(badId),
      "renderQueueUI must not inject malformed ID into DOM");

    h.get("renderPlaylistsView")();
    assert.ok(pGrid.children.length > 0, "renderPlaylistsView must render playlist cards");
    assert.ok(!serializeTree(pGrid).includes("onerror=alert") && !serializeTree(pGrid).includes(badId),
      "renderPlaylistsView must not inject malformed ID into DOM/style");

    h.get("showPlaylistModal")(badVid);
    assert.ok(modalList.children.length > 0, "showPlaylistModal must render playlist rows");
    assert.ok(!serializeTree(modalList).includes("onerror=alert") && !serializeTree(modalList).includes(badId),
      "showPlaylistModal must not inject malformed ID into DOM");

    // finishDiscoverBatch end-of-results messaging
    h.state.currentView = "search_small";
    h.state.discoverMaxReached = true;
    h.get("sessionTopicSearchCache").small = [{ id: "a" }, { id: "b" }, { id: "c" }];
    vGrid.children = [];
    const cardStub = makeNode("div"); cardStub.className = "video-card";
    vGrid.appendChild(cardStub);
    h.get("finishDiscoverBatch")("small", 0);
    assert.strictEqual(vGrid.querySelector(".end-of-results").textContent, "End of results.");

    h.state.currentView = "search_capped";
    h.get("sessionTopicSearchCache").capped = Array.from({ length: 150 }, (_, i) => ({ id: "v" + i }));
    vGrid.children = [cardStub];
    h.get("finishDiscoverBatch")("capped", 0);
    assert.ok(vGrid.querySelector(".end-of-results").textContent.includes("Showing top 150"));
  }
  console.log("✅ (m) channelId v3, reset/liked-channel/save staleness, slim topics revert, zero Google cache, renderer XSS");
}

console.log("\ncore_audit: all invariant checks passed");
