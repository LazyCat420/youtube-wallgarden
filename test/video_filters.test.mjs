// Wave-1 video anti-spam: the gates a video must pass to reach the feed.
//
// Every filter used to be a soft penalty on a scale where only -10 total
// mattered — a 45-second ALL-CAPS 0-view short passed everything. And a
// dislike bounced off the pool: entries persisted with _score baked in, so
// negative signal never re-applied.
import fs from "node:fs";
import vm from "node:vm";
import assert from "node:assert";

const src = fs.readFileSync(new URL("../app/app.js", import.meta.url), "utf8");

const stubEl = new Proxy({}, {
  get: (t, k) => k === "classList" ? { add(){}, remove(){}, toggle(){} }
    : k === "dataset" ? {} : k === "style" ? {}
    : typeof k === "string" && ["appendChild","addEventListener","removeChild","insertBefore","setAttribute","append","remove","click","focus"].includes(k) ? () => {}
    : k === "children" ? [] : k === "innerHTML" ? "" : undefined,
  set: () => true,
});
const doc = {
  addEventListener: () => {}, getElementById: () => null,
  querySelector: () => null, querySelectorAll: () => [],
  createElement: () => stubEl, body: stubEl, documentElement: stubEl,
};

function boot() {
  const store = new Map();
  const ctx = {
    console, document: doc,
    window: { addEventListener: () => {}, removeEventListener: () => {}, location: { href: "" } },
    setTimeout, clearTimeout, setInterval: () => 0, clearInterval,
    fetch: async () => ({ ok: true, json: async () => ({}) }),
    IntersectionObserver: class { observe(){} unobserve(){} disconnect(){} },
    AbortController,
    AbortSignal: { timeout: () => null },
    localStorage: {
      getItem: k => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: k => store.delete(k),
    },
    graphUpsertNode: () => "n", graphUpsertEdge: () => "e",
    graphPropagateNegative: () => {}, graphProcessRating: () => {},
    graphProcessWatch: () => {}, graphScoreVideo: () => 0,
  };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync(new URL("../app/qualityScoring.js", import.meta.url), "utf8"), ctx);
  vm.runInContext(fs.readFileSync(new URL("../app/channelTrust.js", import.meta.url), "utf8"), ctx);
  vm.runInContext(src, ctx);
  const get = (name) => vm.runInContext(name, ctx);
  const state = get("state");
  for (const k of Object.keys(state)) delete state[k];
  Object.assign(state, {
    topicSignals: {}, topics: [], burnedQueries: [], dislikedTopics: [],
    likedTopics: [], minedVideos: {}, ratingStates: {}, groundingVerdicts: {},
    candidateClassificationCache: {}, smartFeedSuggestionPool: [],
    smartFeedVideos: [], smartFeedTopicsQueue: [], smartFeedUsedTopics: [],
    blockedChannels: [], cache: { videos: {} }, videoRatings: {},
    ontologyGraph: { nodes: {}, edges: {} }, settings: { muteShorts: true },
    searchHistory: [],
  });
  return { get, state };
}

console.log("Running Video Filter Tests...\n");

// ── 1. The exact video that used to pass everything ────────────────
{
  const { get } = boot();
  const spam = get("isSpamShapedVideo");
  // 45s ALL-CAPS 0-view short: three independent reasons to die.
  assert.strictEqual(spam({ title: "INSANE KILN HACK", duration: 45, viewCount: 0 }), "short");
  assert.strictEqual(spam({ title: "INSANE KILN HACK YOU MUST SEE", duration: 600, viewCount: 5000 }), "all-caps");
  assert.strictEqual(spam({ title: "Wait for it!!!", duration: 600, viewCount: 5000 }), "punctuation");
  assert.strictEqual(spam({ title: "Wood ash glaze from scratch", duration: 600, viewCount: 3 }), "low-views");
  assert.strictEqual(spam({ title: "Wood ash glaze from scratch", duration: 600, viewCount: 5000 }), null);
  console.log("✅ shorts / ALL-CAPS / !!!-spam / 0-view all drop; a normal video passes");
}

// ── 2. Liked channels are exempt from the view floor ───────────────
{
  const { get } = boot();
  const liked = new Set(["oxford clay"]);
  const v = { title: "Day-old upload", duration: 600, viewCount: 12, channelName: "Oxford Clay" };
  assert.strictEqual(get("isSpamShapedVideo")(v, liked), null, "followed creator's new video passes");
  assert.strictEqual(get("isSpamShapedVideo")(v, new Set()), "low-views", "same video, unknown channel: drops");
  console.log("✅ view floor exempts liked channels");
}

// ── 3. muteShorts off -> shorts pass the spam gate ─────────────────
{
  const { get, state } = boot();
  state.settings.muteShorts = false;
  assert.strictEqual(get("isSpamShapedVideo")({ title: "Quick tip", duration: 45, viewCount: 5000 }), null);
  console.log("✅ the shorts drop honours the muteShorts setting");
}

// ── 4. Missing metadata is not spam ────────────────────────────────
{
  const { get } = boot();
  // Sub-feed and HTML-fallback videos have no duration/viewCount at all.
  assert.strictEqual(get("isSpamShapedVideo")({ title: "Restoring a 1950s lathe" }), null,
    "no duration + no viewCount must not be treated as a 0-view short");
  console.log("✅ absent metadata does not read as spam");
}

// ── 5. Blocked-channel matching: equality, ids, and the auto-block ─
{
  const { get, state } = boot();
  const blocked = get("isChannelBlocked");
  state.blockedChannels = [{ name: "Tech", id: "" }];
  assert.ok(blocked("", "Tech"), "name match works");
  assert.ok(!blocked("", "TechMoan"), "equality, not includes(): 'Tech' must not hide 'TechMoan'");
  // Auto-block writes name-only entries now; the old {name: X, id: X} shape matched NOTHING.
  state.blockedChannels = [{ name: "Spam Channel", id: "", autoBlocked: true }];
  assert.ok(blocked("UCabc", "Spam Channel"), "auto-blocked entry matches by name even when the video has an id");
  // Real UC… id matching, now that discovery videos carry ids.
  state.blockedChannels = [{ name: "Whatever", id: "UCP0RM68Q01XlAUEndLCL8eA" }];
  assert.ok(blocked("UCP0RM68Q01XlAUEndLCL8eA", "Renamed Channel"), "id match survives a channel rename");
  assert.ok(!blocked("UCother", "Renamed Channel"), "different id: not blocked");
  console.log("✅ channel blocking: equality names, working ids, working auto-blocks");
}

// ── 6. A dislike evicts topic- and channel-mates from the pool ─────
// (behavioural contract of the dislike handler, tested at the pool level)
{
  const { get, state } = boot();
  state.smartFeedSuggestionPool = [
    { id: "a", discoveryTopic: "water treatment", channelName: "SlopCo", title: "1" },
    { id: "b", discoveryTopic: "water treatment", channelName: "Other", title: "2" },
    { id: "c", discoveryTopic: "kiln building", channelName: "SlopCo", title: "3" },
    { id: "d", discoveryTopic: "kiln building", channelName: "GoodChan", title: "4" },
  ];
  // Drive the REAL function, not a copy of its logic in the test.
  const evicted = get("evictPoolForDislike")("water treatment", "SlopCo");
  assert.strictEqual(evicted, 3);
  assert.deepStrictEqual([...state.smartFeedSuggestionPool.map(v => v.id)], ["d"],
    "same-topic and same-channel entries evicted, the rest stay");
  // And it unfreezes what remains, so the new dislike penalty can apply.
  assert.strictEqual(state.smartFeedSuggestionPool[0]._score, undefined);
  console.log("✅ dislike eviction: topic-mates and channel-mates leave the pool");
}

// ── 7. Pool round-trip strips frozen scores ────────────────────────
{
  const { get, state } = boot();
  state.smartFeedSuggestionPool = [
    { id: "a", title: "x", _score: 12, _matchedTopics: ["old"], crawledAt: Date.now() },
  ];
  get("flushSmartFeedSuggestionPoolSave")();
  const saved = JSON.parse(get("localStorage").getItem("wallgarden_default_smart_feed_pool"));
  assert.strictEqual(saved[0]._score, undefined, "persisted pool entries carry no frozen _score");
  assert.strictEqual(saved[0]._matchedTopics, undefined);
  assert.strictEqual(saved[0].id, "a", "the entry itself survives");
  // invalidateScoreCache now reaches the in-memory pool too.
  state.smartFeedSuggestionPool = [{ id: "b", _score: 9, _matchedTopics: [] }];
  get("invalidateScoreCache")();
  assert.strictEqual(state.smartFeedSuggestionPool[0]._score, undefined, "invalidateScoreCache covers the pool");
  console.log("✅ frozen scores stripped on save and on invalidation");
}

// ── 8. Classification verdicts are topic-scoped and expire ─────────
{
  const { get, state } = boot();
  state.candidateClassificationCache = {
    v1: { classification: "OFF_TOPIC", reason: "military tank", topic: "fish tanks", t: Date.now() },
    v2: { classification: "ON_TOPIC", reason: "old, pre-topic-scoping", t: Date.now() },
  };
  const cached = get("cachedClassificationFor");
  assert.ok(cached("v1", "fish tanks"), "same topic: verdict trusted");
  assert.strictEqual(cached("v1", "tank museum restorations"), null,
    "different topic: the OFF_TOPIC verdict must NOT poison it (re-classify)");
  assert.ok(cached("v2", "anything"), "legacy topic-less verdicts stay trusted until they expire");
  console.log("✅ classification cache is topic-scoped; cross-topic poisoning fixed");
}

// ── 9. Old uploads are no longer double-rewarded ───────────────────
{
  const { get, state } = boot();
  const score = get("scoreDiscoveryVideo");
  const twentyYears = Date.now() - 20 * 365 * 86400e3;
  const fiveYears = Date.now() - 5 * 365 * 86400e3;
  const mk = pub => ({ title: "wood ash glaze process", duration: 900, viewCount: 50000, published: pub });
  const ctxArg = { topic: "wood ash glaze", likedChannels: new Set() };
  const oldB = score(mk(twentyYears), ctxArg).breakdown;
  const midB = score(mk(fiveYears), ctxArg).breakdown;
  assert.ok(oldB.maturity < midB.maturity, "20-year-old maturity tapers below the 5-year peak");
  assert.strictEqual(oldB.maturity, 0.6);
  // The vintage legacy bonus is GONE (eval bench measured it starving the
  // recent era — plan/algorithm_audit.md §4). New contract: no era tag, and
  // scores identical across the 2008–2023 window.
  const gs = get("getScoreAndMatches");
  const v2015 = { id: "x1", title: "wood ash glaze", published: new Date("2015-06-01").getTime() };
  const v2004 = { id: "x2", title: "wood ash glaze", published: new Date("2004-06-01").getTime() };
  const v2024 = { id: "x3", title: "wood ash glaze", published: new Date("2024-06-01").getTime() };
  state.topics = [{ phrase: "wood ash glaze", weight: 5, addedAt: Date.now() }];
  const s2015 = gs(v2015), s2004 = gs(v2004), s2024 = gs(v2024);
  assert.ok(![...s2015.matches].includes("vintage"), "no vintage tag: the maturity axis owns era preference");
  assert.strictEqual(s2015.score, s2004.score, "legacy score is era-blind inside/outside the old window");
  assert.strictEqual(s2015.score, s2024.score, "legacy score is era-blind vs post-2023");
  console.log("✅ stale uploads: maturity tapers past 12y, legacy score era-blind");
}

// Search-result relevance gate: a search row whose title shares no subject
// token with the query is rejected as `topic-mismatch` before it can wear
// that query as its topic chip.
{
  const { get, state } = boot();
  const gate = get("gateAndRankDiscoveryVideos");
  const ledger = () => get("window").wgFeedCandidates();
  const now = Date.now();
  const topic = "cast iron skillet restoration";
  const policy = get("getTopicPolicy")(topic);
  const mk = (id, title, channelName, form = "broad") => ({
    id, title, channelName, channelId: "UC" + id, viewCount: 200000, duration: 900,
    published: now - 3 * 86400e3, isDiscover: true, discoveryTopic: topic, _form: form, _fetchRank: 0,
  });
  const rowsFor = () => Object.fromEntries(ledger().map(r => [r.video_id, r]));

  // Zero overlap rejected; one shared subject token kept.
  const offTopic = mk("off1", "Rescuing an abandoned kitten from the rain", "Kitten Rescue");
  const oneShared = mk("one1", "Seasoning my skillet every single morning", "Breakfast Daily");
  const full = mk("full1", "Cast iron skillet restoration with electrolysis", "Rust Lab");
  const kept = gate([offTopic, oneShared, full], topic, policy).map(v => v.id);
  assert.ok(!kept.includes("off1"), "zero-overlap search row rejected");
  assert.ok(kept.includes("one1"), "one shared subject token keeps the row");
  assert.ok(kept.includes("full1"), "on-topic row kept");
  let rows = rowsFor();
  assert.strictEqual(rows.off1.rejected, "topic-mismatch", "ledger records the topic-mismatch reason");
  assert.strictEqual(rows.off1.accepted, false);
  assert.strictEqual(rows.one1.rejected, null);

  // Single-token topic: too little query text to judge, kept.
  const single = gate([mk("single1", "Rescuing an abandoned kitten from the rain", "Kitten Rescue")],
    "aquascaping", get("getTopicPolicy")("aquascaping"));
  assert.deepStrictEqual(single.map(v => v.id), ["single1"], "single-token topic is exempt");

  // Liked-channel supply (flag from the call site) is exempt.
  const supply = gate([mk("sup1", "Rescuing an abandoned kitten from the rain", "Kitten Rescue", "liked-channel")],
    topic, policy, { likedChannelSupply: true });
  assert.deepStrictEqual(supply.map(v => v.id), ["sup1"], "liked-channel supply row exempt");

  // A search row from a channel the user liked is exempt too.
  state.ratingStates = { lk1: { r: 5, t: now, v: { id: "lk1", title: "old fave", channelName: "Kitten Rescue", channelId: "UCk" } } };
  get("invalidateLikedChannelCache")();
  const liked = gate([mk("lkd1", "Rescuing an abandoned kitten from the rain", "Kitten Rescue")], topic, policy);
  assert.deepStrictEqual(liked.map(v => v.id), ["lkd1"], "liked-channel search row exempt");
  state.ratingStates = {};
  get("invalidateLikedChannelCache")();

  // Kept rows rank and score exactly as with the gate off.
  const batch = () => [
    mk("off1", "Rescuing an abandoned kitten from the rain", "Kitten Rescue"),
    mk("one1", "Seasoning my skillet every single morning", "Breakfast Daily"),
    mk("full1", "Cast iron skillet restoration with electrolysis", "Rust Lab"),
  ];
  const on = gate(batch(), topic, policy);
  const off = gate(batch(), topic, policy, { likedChannelSupply: true }).filter(v => v.id !== "off1");
  assert.deepStrictEqual(on.map(v => v.id), off.map(v => v.id), "kept-row order unchanged");
  assert.deepStrictEqual(on.map(v => v._rankScore), off.map(v => v._rankScore), "kept-row rank scores unchanged");
  assert.deepStrictEqual(on.map(v => v.score), off.map(v => v.score), "kept-row legacy scores unchanged");
  console.log("✅ relevance gate: zero overlap rejected (topic-mismatch); shared token, single-token topic, liked supply/channel kept; ranking unchanged");
}

// Discovery quality floor: micro-clips (< 45s) drop regardless of age and stale
// ultra-low-view uploads (< 500 views && > 30d old) drop on non-music discovery
// topics. Music topics and liked-channel uploads are exempt from both rules;
// fresh (<= 30d) and unknown-metadata uploads are exempt from low-view-stale.
{
  const { get, state } = boot();
  state.settings.muteShorts = false;
  const gate = get("gateAndRankDiscoveryVideos");
  const ledger = () => get("window").wgFeedCandidates();
  const now = Date.now();
  const day = 86400e3;
  const topic = "cast iron skillet restoration";
  const policy = get("getTopicPolicy")(topic);
  const mk = (id, overrides = {}) => ({
    id,
    title: "Cast iron skillet restoration walkthrough",
    channelName: "Workshop Bench",
    channelId: "UC" + id,
    viewCount: 15000,
    duration: 600,
    published: now - 60 * day,
    isDiscover: true,
    discoveryTopic: topic,
    _form: "broad",
    _fetchRank: 0,
    ...overrides,
  });

  const micro = mk("micro1", { duration: 30, viewCount: 25000 });
  const staleLow = mk("stale1", { duration: 600, viewCount: 250, published: now - 45 * day });
  const freshLow = mk("fresh1", { duration: 600, viewCount: 250, published: now - 5 * day });
  const freshEpochSec = mk("freshSec1", { duration: 600, viewCount: 250, published: Math.floor((now - 5 * day) / 1000) });
  const unknownAge = mk("unkAge1", { duration: 600, viewCount: 250, published: null });
  const unknownViews = mk("unkViews1", { duration: 600, viewCount: null, published: now - 90 * day });
  const good = mk("good1", { duration: 600, viewCount: 5000, published: now - 90 * day });

  const kept = gate([micro, staleLow, freshLow, freshEpochSec, unknownAge, unknownViews, good], topic, policy).map(v => v.id);
  assert.ok(!kept.includes("micro1"), "30s micro-clip dropped on non-music topic");
  assert.ok(!kept.includes("stale1"), "45-day-old 250-view upload dropped");
  assert.ok(kept.includes("fresh1"), "5-day-old 250-view upload kept");
  assert.ok(kept.includes("freshSec1"), "epoch-second 5-day-old upload kept (not treated as 1970)");
  assert.ok(kept.includes("unkAge1"), "unknown-age low-view upload kept");
  assert.ok(kept.includes("unkViews1"), "unknown-view stale upload kept");
  assert.ok(kept.includes("good1"), "healthy upload kept");

  const rows = Object.fromEntries(ledger().map(r => [r.video_id, r]));
  assert.strictEqual(rows.micro1.rejected, "micro-clip");
  assert.strictEqual(rows.stale1.rejected, "low-view-stale");

  // Music discovery topics (including era music videos with qualifiers) are exempt; non-music compounds like "rock climbing" and "music video editing" are NOT exempt.
  for (const musicTopic of ["ambient techno", "90s music videos", "90s music videos 4k", "music videos from the 90s"]) {
    const musicPolicy = get("getTopicPolicy")(musicTopic);
    const musicKept = gate([
      mk("mMicro_" + musicTopic, { title: musicTopic + " live snippet", discoveryTopic: musicTopic, duration: 30, viewCount: 250, published: now - 90 * day }),
    ], musicTopic, musicPolicy).map(v => v.id);
    assert.deepStrictEqual(musicKept, ["mMicro_" + musicTopic], `${musicTopic} exempt from quality floor`);
  }
  const rockClimb = "rock climbing";
  const rockKept = gate([
    mk("rcMicro", { title: "Rock climbing crux beta", discoveryTopic: rockClimb, duration: 30, viewCount: 25000, published: now - 5 * day }),
    mk("rcGood", { title: "Rock climbing multipitch guide", discoveryTopic: rockClimb, duration: 600, viewCount: 25000, published: now - 5 * day }),
  ], rockClimb, get("getTopicPolicy")(rockClimb)).map(v => v.id);
  assert.deepStrictEqual(rockKept, ["rcGood"], "rock climbing is not a music topic so micro-clip drops");
  for (const mve of ["music video editing", "music video camera settings", "music video lighting setups"]) {
    const mveKept = gate([
      mk("mveMicro_" + mve, { title: mve + " quick trick", discoveryTopic: mve, duration: 30, viewCount: 25000, published: now - 5 * day }),
      mk("mveGood_" + mve, { title: mve + " workflow", discoveryTopic: mve, duration: 600, viewCount: 25000, published: now - 5 * day }),
    ], mve, get("getTopicPolicy")(mve)).map(v => v.id);
    assert.deepStrictEqual(mveKept, ["mveGood_" + mve], `${mve} gets the quality floor`);
  }

  // Liked-channel supply and liked channels are exempt.
  const likedSupply = gate([
    mk("ls1", { duration: 30, viewCount: 200, published: now - 90 * day, _form: "liked-channel" }),
  ], topic, policy, { likedChannelSupply: true }).map(v => v.id);
  assert.deepStrictEqual(likedSupply, ["ls1"], "liked-channel supply exempt from quality floor");

  state.ratingStates = { lk1: { r: 5, t: now, v: { id: "lk1", title: "fav", channelName: "Workshop Bench", channelId: "UCw" } } };
  get("invalidateLikedChannelCache")();
  const likedChan = gate([
    mk("lc1", { duration: 30, viewCount: 200, published: now - 90 * day }),
  ], topic, policy).map(v => v.id);
  assert.deepStrictEqual(likedChan, ["lc1"], "liked channel exempt from quality floor");
  // ── 11. existingTopics mining, supply self-check, and v5 noisy-topic cleanup ──
  {
    const h = boot();
    const now = Date.now();
    h.state.topics = [
      { phrase: "pop music", weight: 50, addedAt: now },
      { phrase: "gardening", weight: 45, addedAt: now },
      { phrase: "coffee", weight: 42, addedAt: now },
      { phrase: "prince official audio", weight: 40, addedAt: now },
      { phrase: "burned topic", weight: -10, addedAt: now },
      { phrase: "ceramic glaze chemistry", weight: 12, addedAt: now },
      { phrase: "raku kiln reduction", weight: 20, addedAt: now },
      { phrase: "aquascaping", weight: 18, addedAt: now },
      { phrase: "music theory", weight: 16, addedAt: now },
      { phrase: "game development", weight: 14, addedAt: now },
    ];
    assert.deepStrictEqual(
      [...h.get("existingTopicsForMining")(50)],
      ["raku kiln reduction", "aquascaping", "music theory", "game development", "ceramic glaze chemistry"],
      "existingTopicsForMining keeps specific one-word niches and allowlisted academic phrases while excluding broad/noisy/negative",
    );

    h.state.topics = [
      { phrase: "prince eye hate u", weight: 10, origin: "like-mined", addedAt: now },
      { phrase: "dead niche query", weight: 10, origin: "like-mined", addedAt: now },
      { phrase: "hand added niche", weight: 10, origin: "hand", addedAt: now },
    ];
    h.state.groundingVerdicts = {};
    const dupVideos = [
      { id: "d1", title: "Prince - Eye Hate U (Official Video)", viewCount: 50000 },
      { id: "d2", title: "Prince - Eye Hate U [4K]", viewCount: 40000 },
      { id: "d3", title: "Prince - Eye Hate U (Official Audio)", viewCount: 30000 },
      { id: "d4", title: "Different Song Title", viewCount: 20000 },
    ];
    assert.strictEqual(h.get("checkTopicSupplyQuality")("prince eye hate u", dupVideos), "SLOP");
    assert.strictEqual(h.state.groundingVerdicts["prince eye hate u"].verdict, "SLOP");
    assert.strictEqual(h.state.topics.find(t => t.phrase === "prince eye hate u").weight, 0.5);
    const persistedTopics = JSON.parse(h.get("localStorage").getItem(h.get("getProfileKey")("topics")));
    assert.strictEqual(persistedTopics.find(t => t.phrase === "prince eye hate u").weight, 0.5, "first-strike demotion persisted");

    // 7-day grounding cooldown prevents immediate strike-1 -> burn escalation.
    assert.strictEqual(h.get("checkTopicSupplyQuality")("prince eye hate u", dupVideos), null, "fresh verdict suppresses repeat strike");
    assert.strictEqual(h.state.groundingVerdicts["prince eye hate u"].strikes, 1);

    // 3 identical titles -> SLOP; 3 distinct low-view videos -> null (DEAD needs >= 4).
    h.state.topics.push({ phrase: "triple dup topic", weight: 10, origin: "like-mined", addedAt: now });
    assert.strictEqual(h.get("checkTopicSupplyQuality")("triple dup topic", dupVideos.slice(0, 3)), "SLOP", "3 identical titles flag SLOP");
    assert.strictEqual(h.get("checkTopicSupplyQuality")("dead niche query", [
      { id: "t1", title: "Alpha test video", viewCount: 120 },
      { id: "t2", title: "Beta test video", viewCount: 300 },
      { id: "t3", title: "Gamma test video", viewCount: 450 },
    ]), null, "3 distinct low-view videos stay null");

    const lowViewVideos = [
      { id: "l1", title: "Alpha test video", viewCount: 120 },
      { id: "l2", title: "Beta test video", viewCount: 300 },
      { id: "l3", title: "Gamma test video", viewCount: 450 },
      { id: "l4", title: "Delta test video", viewCount: 800 },
    ];
    assert.strictEqual(h.get("checkTopicSupplyQuality")("dead niche query", lowViewVideos), "DEAD");
    assert.strictEqual(h.state.groundingVerdicts["dead niche query"].verdict, "DEAD");
    assert.strictEqual(h.get("checkTopicSupplyQuality")("hand added niche", dupVideos), null);

    // Cached videos in loadState() suggestion pool & hydrateFastFanTopic() obey quality floor.
    {
      const c = boot();
      c.state.settings.muteShorts = false;
      const day = 86400e3;
      const key = c.get("getProfileKey");
      c.get("localStorage").setItem(key("smart_feed_pool"), JSON.stringify([
        { id: "pMicro", title: "Short clip", discoveryTopic: "cast iron skillet", channelName: "Anon", duration: 30, viewCount: 5000, published: now - 5 * day, crawledAt: now },
        { id: "pStale", title: "Stale low", discoveryTopic: "cast iron skillet", channelName: "Anon", duration: 600, viewCount: 200, published: now - 60 * day, crawledAt: now },
        { id: "pGood", title: "Good video", discoveryTopic: "cast iron skillet", channelName: "Anon", duration: 600, viewCount: 5000, published: now - 60 * day, crawledAt: now },
        { id: "pMusic", title: "Music clip", discoveryTopic: "ambient techno", channelName: "Anon", duration: 30, viewCount: 200, published: now - 60 * day, crawledAt: now },
      ]));
      c.get("localStorage").setItem(key("channels"), "[]");
      c.get("localStorage").setItem(key("topics"), "[]");
      c.get("localStorage").setItem(key("blocked_channels"), "[]");
      c.get("localStorage").setItem(key("settings"), JSON.stringify({ useYtdlp: true, muteShorts: false }));
      c.get("localStorage").setItem(key("pool_version"), JSON.stringify("7"));
      c.get("globalThis").hydrateBootSettingsUI = () => {};
      c.get("globalThis").migrateTopicsToGraph = () => {};
      c.get("loadState")();
      const poolIds = c.state.smartFeedSuggestionPool.map(v => v.id);
      assert.ok(!poolIds.includes("pMicro") && !poolIds.includes("pStale"), "loadState drops cached micro-clip and stale low-view");
      assert.ok(poolIds.includes("pGood") && poolIds.includes("pMusic"), "loadState keeps good video and music topic");

      const hydrated = c.get("hydrateFastFanTopic")({
        "cast iron skillet": {
          at: now,
          videos: [
            { id: "fMicro", title: "Micro", channelName: "Anon", duration: 25, viewCount: 5000, published: now - 5 * day },
            { id: "fStale", title: "Stale", channelName: "Anon", duration: 600, viewCount: 200, published: now - 60 * day },
            { id: "fGood", title: "Good", channelName: "Anon", duration: 600, viewCount: 5000, published: now - 60 * day },
          ],
        },
        "90s music videos": {
          at: now,
          videos: [{ id: "f90s", title: "90s music clip", channelName: "Anon", duration: 25, viewCount: 200, published: now - 60 * day }],
        },
        "rock climbing": {
          at: now,
          videos: [{ id: "fRc", title: "Rock climbing clip", channelName: "Anon", duration: 25, viewCount: 5000, published: now - 5 * day }],
        },
      }, "cast iron skillet", new Set(), new Set());
      assert.deepStrictEqual(hydrated.videos.map(v => v.id), ["fGood"], "hydrateFastFanTopic enforces quality floor");
      for (const mt of ["90s music videos", "90s music videos 4k", "music videos from the 90s"]) {
        const hmt = c.get("hydrateFastFanTopic")({ [mt]: { at: now, videos: [{ id: "f90s", title: mt + " clip", channelName: "Anon", duration: 25, viewCount: 200, published: now - 60 * day }] } }, mt, new Set(), new Set());
        assert.deepStrictEqual(hmt.videos.map(v => v.id), ["f90s"], `${mt} exempt in fast-fan cache`);
      }
      const hRc = c.get("hydrateFastFanTopic")({ "rock climbing": { at: now, videos: [{ id: "fRc", title: "Rock climbing clip", channelName: "Anon", duration: 25, viewCount: 5000, published: now - 5 * day }] } }, "rock climbing", new Set(), new Set());
      assert.deepStrictEqual(hRc.videos.map(v => v.id), [], "rock climbing micro-clip dropped in fast-fan cache");
      for (const mve of ["music video editing", "music video camera settings", "music video lighting setups"]) {
        const hMve = c.get("hydrateFastFanTopic")({ [mve]: { at: now, videos: [{ id: "fMve", title: mve + " clip", channelName: "Anon", duration: 25, viewCount: 5000, published: now - 5 * day }] } }, mve, new Set(), new Set());
        assert.deepStrictEqual(hMve.videos.map(v => v.id), [], `${mve} micro-clip dropped in fast-fan cache`);
      }
    }

    // Second-strike burn in fetchVideosForTopic: first strike calls gateAndRankDiscoveryVideos
    // and returns all 4 videos; second strike (after cooldown) burns the topic, skips gating (0 calls), and returns [].
    {
      const b2 = boot();
      b2.state.settings.useYtdlp = false;
      b2.state.topics = [{ phrase: "raku kiln glazing", weight: 10, origin: "like-mined", addedAt: now }];
      b2.state.groundingVerdicts = {};
      const relLowViews = [1, 2, 3, 4].map(i => ({
        id: "rkg" + i, title: `Raku kiln glazing guide ${i}`, channelName: "Kiln Lab " + i,
        channelId: "UCrkg" + i, viewCount: 800, duration: 600, published: now - 5 * 86400e3,
        isDiscover: true, discoveryTopic: "raku kiln glazing", _form: "broad", _fetchRank: i - 1,
      }));
      let gateCalls = 0;
      const origGate = b2.get("gateAndRankDiscoveryVideos");
      b2.get("globalThis").gateAndRankDiscoveryVideos = (vids, ...rest) => { gateCalls++; return origGate(vids, ...rest); };
      b2.get("globalThis").fetch = async () => ({ ok: true, text: async () => "<html></html>" });
      b2.get("globalThis").parseYouTubeSearchHtml = () => relLowViews.map(v => ({ ...v }));
      const firstRes = await b2.get("fetchVideosForTopic")("raku kiln glazing");
      assert.strictEqual(gateCalls, 1, "strike 1 invokes gateAndRankDiscoveryVideos once");
      assert.strictEqual(firstRes.length, 4, "strike 1 still returns all 4 query-relevant videos");
      assert.strictEqual(b2.state.groundingVerdicts["raku kiln glazing"].strikes, 1);
      // Age out the 7-day grounding cooldown so strike 2 fires, burns the topic, and skips gating.
      b2.state.groundingVerdicts["raku kiln glazing"].t = now - 10 * 86400e3;
      gateCalls = 0;
      const secondRes = await b2.get("fetchVideosForTopic")("raku kiln glazing");
      assert.strictEqual(gateCalls, 0, "strike 2 burn skips gateAndRankDiscoveryVideos");
      assert.deepStrictEqual([...secondRes], [], "second-strike burn returns empty array");
      assert.strictEqual(b2.get("isBurned")("raku kiln glazing"), true, "second-strike topic is burned");
    }

    // Pending fetchVideosForTopic finishing after generation bump skips checkTopicSupplyQuality.
    {
      const r = boot();
      r.state.settings.useYtdlp = false;
      r.state.topics = [{ phrase: "race topic", weight: 10, origin: "like-mined", addedAt: now }];
      r.state.groundingVerdicts = {};
      let releaseFetch;
      const origFetch = r.get("fetch");
      r.get("globalThis").fetch = () => new Promise(res => { releaseFetch = res; });
      r.get("globalThis").parseYouTubeSearchHtml = () => dupVideos;
      const pending = r.get("fetchVideosForTopic")("race topic");
      r.get("endPreloadGeneration")();
      releaseFetch({ ok: true, text: async () => "<html></html>" });
      await pending;
      assert.strictEqual(r.state.groundingVerdicts["race topic"], undefined, "stale fetch must not apply supply verdict");
      r.get("globalThis").fetch = origFetch;
    }

    const isNoisy = h.get("isNoisyArtifactTopic");
    for (const noisy of [
      "prince official audio", "official video", "official lyrics video",
      "lyric video", "adele hello lyrics", "adele hello (lyrics)", "adele hello (music video)",
      "hello (music video hd)", "adele hello (audio)", "hello (visualizer)", "adele hello [video]",
      "adele hello lyrics hd", "prince purple rain music video", "prince purple rain music video hd",
      "pixar vs dreamworks", "rust vs. go", "rust-vs-go", "rust vs.go", "c++ vs rust", "日本 vs 韓国",
      "beatles queen mashup", "beatles queen mash-up", "seinfeld pilot clip", "seinfeld pilot clip hd",
      "seinfeld clip (hd)", "seinfeld pilot (clip)", "seinfeld [clip] hd", "seinfeld (clip) [hd]",
      "seinfeld best clips", "seinfeld pilot clips", "seinfeld finale clips", "seinfeld pilot (clips)", "twitch streamer clips",
      "seinfeld part #2", "seinfeld episode #12", "seinfeld ep 12",
      "one piece s01e100", "short form", "solo track", "jazz standard",
      "90s anthem", "seinfeld bloopers", "alternate takes", "source code comments",
      "streamer clips", "comedy podcast analysis", "gardening management",
      "video game commentary", "soil studies", "gpu compute optimization",
      "official game development",
      "@bigabonus", "@aswathdamodaranonvaluation", "@big_a_bonus", "check @channel", "@陶芸", "@陶芸教室",
    ]) {
      assert.strictEqual(isNoisy(noisy), true, `expected noisy: ${noisy}`);
    }
    for (const okPhrase of [
      "finite element analysis", "technical analysis", "game development",
      "web development", "software development", "music theory",
      "color theory", "state management", "film analysis", "rust game development",
      "70s music videos", "90s music videos", "music video editing",
      "vs code extensions", "vintage hair clips", "90s skate clips",
      "90s horror movie clips", "70s kung-fu movie clips", "raku kiln reduction",
    ]) {
      assert.strictEqual(isNoisy(okPhrase), false, `expected allowed: ${okPhrase}`);
    }

    const p = boot();
    p.state.topics = [
      { phrase: "prince official audio", weight: 10, origin: "like-mined", addedAt: now },
      { phrase: "seinfeld bloopers", weight: 8, origin: "brainstorm", addedAt: now },
      { phrase: "comedy podcast analysis", weight: 8, origin: "like-mined", addedAt: now },
      { phrase: "official video", weight: 10, origin: "hand", addedAt: now },
      { phrase: "streamer clips", weight: -10, addedAt: now },
      { phrase: "music theory", weight: 10, origin: "like-mined", addedAt: now },
      { phrase: "raku kiln reduction", weight: 12, origin: "like-mined", addedAt: now },
    ];
    p.state.smartFeedTopicsQueue = ["prince official audio", "raku kiln reduction", "seinfeld bloopers"];
    p.state.likedTopics = ["prince official audio", "raku kiln reduction"];
    p.state.agentQueue = [
      { type: "expand_topic", key: "prince official audio", payload: { topic: "prince official audio" }, addedAt: now },
      { type: "expand_topic", key: "raku kiln reduction", payload: { topic: "raku kiln reduction" }, addedAt: now },
    ];
    p.state.likedVideos = [{ id: "lk1", title: "Keep Me" }];
    p.state.ratingStates = {
      lk1: { r: 5, t: now, v: { id: "lk1", title: "Keep Me", discoveryTopic: "prince official audio" } },
      lkHand: { r: 5, t: now, v: { id: "lkHand", title: "Hand Video", discoveryTopic: "official video" } },
    };
    p.state.minedVideos = { lk1: { t: now, topics: ["prince official audio", "raku kiln reduction"] } };
    p.get("purgeUnearnedTopics")();
    const surviving = p.state.topics.map(t => t.phrase);
    assert.ok(!surviving.includes("prince official audio"));
    assert.ok(!surviving.includes("seinfeld bloopers"));
    assert.ok(!surviving.includes("comedy podcast analysis"));
    assert.ok(surviving.includes("official video"));
    assert.ok(surviving.includes("streamer clips"));
    assert.ok(surviving.includes("music theory"));
    assert.ok(surviving.includes("raku kiln reduction"));
    assert.deepStrictEqual([...p.state.smartFeedTopicsQueue], ["raku kiln reduction"], "droppedNoisy unqueued");
    assert.deepStrictEqual([...p.state.likedTopics], ["raku kiln reduction"], "droppedNoisy stripped from likedTopics");
    assert.deepStrictEqual(p.state.agentQueue.map(j => j.key), ["raku kiln reduction"], "droppedNoisy purged from agentQueue");
    assert.strictEqual(p.state.likedVideos.length, 1);
    assert.ok(p.state.ratingStates.lk1);

    // Two consecutive resetDiscoveryFeed calls preserve liked hand-added topic and never recreate purged artifacts.
    p.get("resetDiscoveryFeed")();
    p.get("resetDiscoveryFeed")();
    const afterReset = p.state.topics.map(t => t.phrase);
    assert.ok(!afterReset.includes("prince official audio"), "reset must not recreate purged noisy artifact");
    assert.ok(afterReset.includes("official video"), "two consecutive resets keep liked hand topic");
    assert.strictEqual(p.state.topics.find(t => t.phrase === "official video").origin, "hand", "origin hand preserved across resets");
    assert.ok(afterReset.includes("streamer clips"), "reset keeps negative burn");
    assert.ok(afterReset.includes("raku kiln reduction"), "reset keeps legitimate mined topic");

    // initSmartFeed filters noisy ontology suggestions from the discovery queue.
    const ont = boot();
    ont.state.topics = [{ phrase: "raku kiln reduction", weight: 10, origin: "like-mined", addedAt: now }];
    ont.state.likedTopics = ["raku kiln reduction"];
    ont.state.likedVideos = [{ id: "r1", title: "Glaze" }];
    ont.state.ratingStates = { r1: { r: 5, t: now, v: { id: "r1", title: "Glaze" } } };
    ont.get("globalThis").graphGetRelatedForDiscovery = () => ["prince official audio", "wood ash glaze"];
    ont.get("globalThis").fillSmartFeedPreloadBuffer = () => {};
    ont.get("initSmartFeed")();
    assert.ok(!ont.state.smartFeedTopicsQueue.includes("prince official audio"), "initSmartFeed drops noisy ontology suggestion");
    assert.ok(ont.state.smartFeedTopicsQueue.includes("wood ash glaze"), "initSmartFeed admits clean ontology suggestion");

    // generateTopicsForSeeds skips purged noisy seeds AND filters noisy suggestions returned for clean seeds.
    const genRes = await p.get("generateTopicsForSeeds")(["seinfeld bloopers"], 2, "play");
    assert.deepStrictEqual([...genRes], [], "generateTopicsForSeeds skips noisy artifact seed");
    assert.ok(!p.state.topics.some(t => t.phrase === "seinfeld bloopers"));
    const se = boot();
    se.state.topics = [{ phrase: "raku kiln reduction", weight: 10, origin: "like-mined", addedAt: now }];
    se.get("globalThis").countedFetch = async () => ({
      ok: true,
      json: async () => ({ topics: ["seinfeld bloopers", "salt kiln firing"] }),
    });
    se.get("globalThis").fillSmartFeedPreloadBuffer = () => {};
    const seAdded = await se.get("generateTopicsForSeeds")(["raku kiln reduction"], 2, "play");
    assert.deepStrictEqual([...seAdded], ["salt kiln firing"], "seed expansion drops noisy artifact suggestion");
    assert.ok(!se.state.topics.some(t => t.phrase === "seinfeld bloopers"));

    // Synced mining replay skips noisy artifacts for non-hand topics while keeping minedVideos & hand topics.
    p.get("applyMinedTopics")("lk2", [{ topic: "seinfeld bloopers", tier: "A" }, { topic: "official video", tier: "A" }, { topic: "wood ash glaze", tier: "A" }]);
    const afterReplay = p.state.topics.map(t => t.phrase);
    assert.ok(!afterReplay.includes("seinfeld bloopers"), "mining replay skips noisy artifact");
    assert.ok(afterReplay.includes("official video") && afterReplay.includes("wood ash glaze"));
    assert.ok(p.state.minedVideos.lk2, "minedVideos marker still recorded");

    // switchProfile runs v6 purge on an incoming v5 profile and purges raw @handles.
    const sw = boot();
    sw.state.profiles = ["default", "work"];
    sw.state.currentProfile = "default";
    sw.get("localStorage").setItem("wallgarden_profiles", JSON.stringify(["default", "work"]));
    sw.get("localStorage").setItem("wallgarden_work_channels", "[]");
    sw.get("localStorage").setItem("wallgarden_work_blocked_channels", "[]");
    sw.get("localStorage").setItem("wallgarden_work_topic_purge_version", "5");
    sw.get("localStorage").setItem("wallgarden_work_topics", JSON.stringify([
      { phrase: "prince official audio", weight: 10, origin: "like-mined", addedAt: now },
      { phrase: "@bigabonus", weight: 10, origin: "like-mined", addedAt: now },
      { phrase: "@陶芸", weight: 10, origin: "like-mined", addedAt: now },
      { phrase: "raku kiln reduction", weight: 10, origin: "like-mined", addedAt: now },
    ]));
    sw.get("globalThis").hydrateBootSettingsUI = () => {};
    sw.get("globalThis").migrateTopicsToGraph = () => {};
    sw.get("globalThis").saveChannels = () => {};
    sw.get("globalThis").renderFeed = () => {};
    sw.get("globalThis").renderSearchSuggestions = () => {};
    sw.get("globalThis").initSmartFeed = () => {};
    sw.get("switchProfile")("work");
    const workPhrases = sw.state.topics.map(t => t.phrase);
    assert.ok(!workPhrases.includes("prince official audio"), "switchProfile runs v6 cleanup on incoming v5 profile");
    assert.ok(!workPhrases.includes("@bigabonus"), "switchProfile purges persisted @handle topics");
    assert.ok(!workPhrases.includes("@陶芸"), "switchProfile purges persisted non-Latin @handle topics");
    assert.ok(workPhrases.includes("raku kiln reduction"));

    // recordTopicSignal ignores raw @handle channel handles (ASCII & non-Latin).
    for (const handle of ["@bigabonus", "@陶芸"]) {
      const sigRes = sw.get("recordTopicSignal")(handle, "imp", "vid1", "smart-feed");
      assert.strictEqual(sigRes, false, `recordTopicSignal refuses raw @handle: ${handle}`);
      assert.strictEqual((sw.state.topicSignals || {})[handle], undefined);
    }
    console.log("✅ existingTopics mining, supply self-check, cooldown, cache floor, race guard, and v6 noisy-topic cleanup");
  }
}

console.log("\nAll Video Filter tests passed!");
