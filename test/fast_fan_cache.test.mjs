// Fast-fan persistence: the cold fan's fast (one broad form) answers survive a
// reload in localStorage, so a later empty-pool fan paints its first row from
// them before any /scraper/collect answers, then refreshes in the background.
// Pinned here on the real preloader/paint path: hit paints without the
// network, TTL expiry ignored, user-state gates re-applied on hydrate,
// corrupt/unwritable storage tolerated, bounded writes, fast-vs-full memo.
import assert from "node:assert";
import { boot, bootFeedDom } from "./_boot.mjs";

console.log("Running Fast-Fan Cache Tests...\n");

const STORE_KEY = "wallgarden_default_fast_fan_cache";
const settle = () => new Promise(r => setTimeout(r, 20));

// A smart-feed app with 8 distinct-cluster topics, a recording card renderer
// and a /scraper/collect stub whose answers are held until release().
function setup() {
  const h = bootFeedDom();
  const { get, state, ctx, makeEl, grid } = h;
  ctx.requestAnimationFrame = () => {};
  const now = Date.now();
  const catalog = Array.from({ length: 8 }, (_, i) => `quillon${i} varnish${i}`);
  state.settings = { useYtdlp: true, semanticFilterEnabled: false, muteShorts: false };
  state.currentView = "smart-feed";
  state.exploreDripAt = now;
  state.topics = catalog.map(p => ({ phrase: p, weight: 8, addedAt: now, role: "core" }));
  state.smartFeedTopicsQueue = catalog.slice();
  get("buildTopicClusterIndex")();
  get("(function(){ return (fn) => { renderCard = fn; }; })()")((v, frag) => {
    const c = makeEl("div"); c.className = "video-card"; c.setAttribute("data-video-id", v.id); frag.appendChild(c);
  });
  const collects = [];   // { query, resolve }
  let answered = 0;
  ctx.fetch = (url, opts) => {
    if (String(url).includes("/scraper/collect")) {
      const body = JSON.parse(opts.body);
      return new Promise(res => collects.push({
        query: body.query,
        resolve: () => {
          answered += 1;
          res({ ok: true, json: async () => ({ items: Array.from({ length: 5 }, (_, i) => ({
            video_id: `net_${body.query.replace(/\W/g, "")}_${i}`, title: `${body.query} tutorial net ${i}`,
            channel: `Net Maker ${body.query} ${i}`, channel_id: `UCnet${body.query.replace(/\W/g, "")}${i}`,
            published_at: "2026-11-01T00:00:00", duration_secs: 600, view_count: 9000 + i,
          })) }) });
        },
      }));
    }
    return Promise.resolve({ ok: true, json: async () => ({}) });
  };
  // Collects start behind the async scraper gate: let them queue, then answer.
  const releaseAll = async () => { await settle(); collects.splice(0).forEach(c => c.resolve()); };
  const cards = () => grid.children.filter(c => c.getAttribute("data-video-id"));
  return { ...h, now, catalog, collects, answered: () => answered, releaseAll, cards };
}

// Stored rows for `topic`, shaped like a persisted fetchVideosForTopic answer.
const storedRows = (topic, now, n = 4, extra = {}) => Array.from({ length: n }, (_, i) => ({
  id: `st_${topic.replace(/\W/g, "")}_${i}`, title: `${topic} tutorial stored ${i}`,
  channelName: `Stored Maker ${topic} ${i}`, channelId: `UCst${topic.replace(/\W/g, "")}${i}`,
  published: now - 30 * 86400e3, discoveryTopic: topic, isDiscover: true, _form: "broad",
  _fetchRank: i, _rankScore: 10 - i * 0.2, ...extra,
}));
const seed = (store, normalize, entries) => store.set(STORE_KEY, JSON.stringify({
  v: 1, topics: Object.fromEntries(entries.map(([t, at, videos]) => [normalize(t), { at, videos }])),
}));

// 1. Cache hit: three stored topics (queued LAST) are picked first by the cold
//    fan and paint three first-row cards synchronously — before any collect
//    has answered. The fan still refreshes those topics with fast fetches,
//    which rewrite the store; a topic's stored rows and refresh share its
//    4-per-topic pool budget; the memo holds fast entries only, so a full
//    ask still fetches all four forms.
{
  const s = setup();
  const { get, state, store, ctx, now, catalog, collects } = s;
  const normalize = get("normalizeTopic");
  const storedTopics = catalog.slice(5);
  const storedAt = now - 3600e3;
  seed(store, normalize, storedTopics.map(t => [t, storedAt, storedRows(t, now)]));

  const round = get("fillSmartFeedPreloadBuffer")();
  assert.strictEqual(s.answered(), 0, "no collect has answered yet");
  assert.strictEqual(state.smartFeedVideos.length, 3, `stored topics paint 3 cards at once, got ${state.smartFeedVideos.length}`);
  assert.strictEqual(s.cards().length, 3, "the cards are in the grid");
  assert.ok(state.smartFeedVideos.every(v => v.id.startsWith("st_")), "painted rows are the stored rows");
  assert.deepStrictEqual(new Set(state.smartFeedVideos.map(v => v._topic)), new Set(storedTopics),
    "the cold fan picked the stored topics first");
  assert.ok(state.smartFeedVideos.every(v => v.crawledAt === storedAt), "stored rows keep their fetch time");

  await settle();
  assert.deepStrictEqual(new Set(collects.map(c => c.query)), new Set(storedTopics),
    "background refresh: one fast (broad) collect per stored topic");
  assert.strictEqual(collects.length, 3, "refresh is the fast fan, not 4 forms");
  await s.releaseAll();
  await round;
  ctx.clearTimeout(get("smartFeedPreloadTimeout"));

  const saved = JSON.parse(store.get(STORE_KEY));
  storedTopics.forEach(t => {
    const rec = saved.topics[normalize(t)];
    assert.ok(rec.at > storedAt, `"${t}" refreshed in the store`);
    assert.ok(rec.videos.length > 0 && rec.videos.every(v => v.id.startsWith("net_")), `"${t}" stores the fresh answer`);
    const perTopic = [...state.smartFeedSuggestionPool, ...state.smartFeedVideos].filter(v => v._topic === t).length;
    assert.ok(perTopic <= get("POOL_KEEP_PER_TOPIC"), `"${t}": stored + refresh keep <= 4 rows, got ${perTopic}`);
  });

  const memo = get("_preloadTopicCache");
  assert.ok([...memo.values()].every(r => r.fast), "the store never seeds a full memo entry");
  const before = collects.length;
  const full = get("_preloadTopicOnce")(storedTopics[0]);
  await settle();
  assert.strictEqual(collects.length - before, 4, "a full ask fetches all 4 forms despite the stored fast answer");
  collects.slice(before).forEach(c => c.resolve());
  await full;
  console.log("✅ stored fast answers paint the first row before any collect, then refresh in background");
}

// 2. TTL: entries at or past FAST_FAN_CACHE_TTL_MS (and future-dated ones)
//    are ignored — nothing paints until the network answers, and the fan
//    takes the queue head instead of the expired topics.
{
  const s = setup();
  const { get, state, store, ctx, now, catalog, collects } = s;
  const ttl = get("FAST_FAN_CACHE_TTL_MS");
  assert.ok(ttl > 0 && ttl <= 6 * 3600e3, `TTL is at most 6 h, got ${ttl}`);
  const normalize = get("normalizeTopic");
  seed(store, normalize, [
    [catalog[5], now - ttl - 1000, storedRows(catalog[5], now)],
    [catalog[6], now - ttl, storedRows(catalog[6], now)],
    [catalog[7], now + 3600e3, storedRows(catalog[7], now)],
  ]);
  assert.deepStrictEqual(Object.keys(get("readFastFanCache")(now)), [], "no live entry");

  const round = get("fillSmartFeedPreloadBuffer")();
  assert.strictEqual(state.smartFeedVideos.length, 0, "expired rows paint nothing");
  assert.strictEqual(state.smartFeedSuggestionPool.length, 0, "expired rows never enter the pool");
  await settle();
  assert.deepStrictEqual(collects.map(c => c.query), catalog.slice(0, 3), "fan takes the queue head");
  await s.releaseAll();
  await round;
  ctx.clearTimeout(get("smartFeedPreloadTimeout"));
  assert.ok(state.smartFeedVideos.length > 0 && state.smartFeedVideos.every(v => v.id.startsWith("net_")),
    "the first row comes from the network");
  console.log("✅ expired and future-dated stored answers are ignored");
}

// 3. Hydrate re-gates rows against CURRENT user state: a channel blocked (by
//    id or by name), a watched, a disliked and an FYP-avoided video since
//    the rows were stored never reach the pool or the grid; a topic whose
//    stored rows are all gated paints nothing from the store.
{
  const s = setup();
  const { get, state, store, ctx, now, catalog } = s;
  const normalize = get("normalizeTopic");
  const [ta, tb] = [catalog[6], catalog[7]];
  const rowsA = storedRows(ta, now, 6);
  rowsA[0].channelId = "UCblocked"; rowsA[0].channelName = "Blocked Maker";
  rowsA[1].channelId = ""; rowsA[1].channelName = "Name Blocked";
  const rowsB = storedRows(tb, now, 2).map(v => ({ ...v, channelId: "UCblocked", channelName: "Blocked Maker" }));
  seed(store, normalize, [[ta, now - 60e3, rowsA], [tb, now - 60e3, rowsB]]);
  state.blockedChannels = [{ id: "UCblocked", name: "Blocked Maker" }, { name: "Name Blocked" }];
  state.watchedHistory = { [rowsA[2].id]: now - 1000 };
  state.videoRatings = { [rowsA[3].id]: -5 };
  state.avoidedVideos = { [rowsA[4].id]: { t: now } };
  const gatedIds = new Set([...rowsA.slice(0, 5), ...rowsB].map(v => v.id));

  const round = get("fillSmartFeedPreloadBuffer")();
  const everywhere = () => [...state.smartFeedSuggestionPool, ...state.smartFeedVideos];
  assert.deepStrictEqual(everywhere().map(v => v.id), [rowsA[5].id], "only the ungated stored row hydrates");
  assert.ok(!state.smartFeedVideos.some(v => v._topic === tb), "an all-gated topic paints nothing from the store");
  await s.releaseAll();
  await round;
  ctx.clearTimeout(get("smartFeedPreloadTimeout"));
  assert.ok(!everywhere().some(v => gatedIds.has(v.id)), "no gated row after the refresh either");
  assert.ok(!everywhere().some(v => get("isChannelBlocked")(v.channelId, v.channelName)), "no blocked channel anywhere");
  console.log("✅ hydrate drops blocked-channel, watched, disliked and avoided rows");
}

// 4. Corrupt or foreign-shaped storage is an empty cache: the fan runs its
//    normal 3 fast fetches. Junk rows inside a live entry are skipped. An
//    unwritable store (quota) never fails the fetch it would have cached.
{
  const variants = [
    "{not json",
    "[]",
    "null",
    JSON.stringify({ v: 99, topics: {} }),
    JSON.stringify({ v: 1, topics: "nope" }),
    JSON.stringify({ v: 1, topics: { "quillon0 varnish0": { at: "x", videos: 5 }, "quillon1 varnish1": null } }),
  ];
  for (const raw of variants) {
    const s = setup();
    const { get, state, store, ctx, collects } = s;
    store.set(STORE_KEY, raw);
    const round = get("fillSmartFeedPreloadBuffer")();
    assert.strictEqual(state.smartFeedVideos.length, 0, `${raw}: nothing hydrated`);
    await settle();
    assert.strictEqual(collects.length, 3, `${raw}: the fan still fires 3 fast fetches, got ${collects.length}`);
    await s.releaseAll();
    await round;
    ctx.clearTimeout(get("smartFeedPreloadTimeout"));
    assert.ok(state.smartFeedVideos.length > 0, `${raw}: the network paints the first row`);
    assert.strictEqual(JSON.parse(store.get(STORE_KEY)).v, 1, `${raw}: the store is rewritten in the current shape`);
  }

  // Junk rows in a live entry: skipped, the good row still hydrates.
  {
    const s = setup();
    const { get, state, store, ctx, now, catalog } = s;
    const good = storedRows(catalog[0], now, 1)[0];
    seed(store, get("normalizeTopic"), [[catalog[0], now - 60e3, [null, 7, { id: 42 }, { title: "no id" }, good]]]);
    const round = get("fillSmartFeedPreloadBuffer")();
    assert.deepStrictEqual([...state.smartFeedSuggestionPool, ...state.smartFeedVideos].map(v => v.id), [good.id],
      "only the well-formed row hydrates");
    await s.releaseAll();
    await round;
    ctx.clearTimeout(get("smartFeedPreloadTimeout"));
  }

  // Quota: setItem throws for the store key; the fast fetch still resolves.
  {
    const { get, state, ctx } = boot();
    state.settings = { useYtdlp: true, semanticFilterEnabled: false, muteShorts: false };
    ctx.fetch = async (url) => String(url).includes("/scraper/collect")
      ? { ok: true, json: async () => ({ items: [{ video_id: "q0", title: "quota kiln glaze firing", channel: "Q", channel_id: "UCq",
          published_at: "2026-11-01T00:00:00", duration_secs: 600, view_count: 9000 }] }) }
      : { ok: true, json: async () => ({}) };
    const setItem = ctx.localStorage.setItem;
    ctx.localStorage.setItem = (k, v) => {
      if (k === STORE_KEY) throw new Error("QuotaExceededError");
      return setItem(k, v);
    };
    const videos = await get("_preloadTopicOnce")("quota kiln glaze", true);
    assert.ok(videos.length > 0, "a quota error never fails the fast fetch");
  }
  console.log("✅ corrupt, foreign-shaped, junk-row and unwritable storage are tolerated");
}

// 5. Bounded writes: only fast answers are stored, newest 12 topics × 10
//    slimmed rows; a full (4-form) answer never writes the store; a
//    discovery reset clears it.
{
  const { get, state, store, ctx } = boot();
  const Date_ = get("Date");
  const realNow = Date_.now;
  let clock = realNow.call(Date_);
  Date_.now = () => clock;
  const persist = get("persistFastFanTopic");
  const rows = (t) => Array.from({ length: 14 }, (_, i) => ({
    id: `${t}_${i}`, title: `${t} ${i}`, description: "x".repeat(200), _score: 3, _matchedTopics: ["a"],
    score: 3, matchedTopics: ["a"], _rankBreakdown: { a: 1 }, _rankScore: 1,
  }));
  for (let i = 0; i < 15; i++) { clock += 1000; persist(`bound topic ${i}`, rows(`b${i}`)); }
  const saved = JSON.parse(store.get(STORE_KEY));
  const keys = Object.keys(saved.topics);
  assert.strictEqual(keys.length, get("FAST_FAN_CACHE_MAX_TOPICS"), `at most 12 topics, got ${keys.length}`);
  assert.ok(!keys.includes(get("normalizeTopic")("bound topic 0")), "the oldest topics are evicted");
  assert.ok(keys.includes(get("normalizeTopic")("bound topic 14")), "the newest topic is kept");
  Object.values(saved.topics).forEach(rec => {
    assert.strictEqual(rec.videos.length, get("FAST_FAN_CACHE_MAX_VIDEOS"), "at most 10 rows per topic");
    rec.videos.forEach(v => {
      ["description", "_score", "_matchedTopics", "score", "matchedTopics", "_rankBreakdown"].forEach(f =>
        assert.strictEqual(v[f], undefined, `stored rows drop ${f}`));
      assert.strictEqual(v._rankScore, 1, "the rank the slate composes on is kept");
    });
  });
  Date_.now = realNow;

  // A full ask does not write; only the fast form does.
  store.delete(STORE_KEY);
  state.settings = { useYtdlp: true, semanticFilterEnabled: false, muteShorts: false };
  ctx.fetch = async (url, opts) => String(url).includes("/scraper/collect")
    ? { ok: true, json: async () => ({ items: [{ video_id: "f" + JSON.parse(opts.body).query.length, title: "lathe tool sharpening jig",
        channel: "F", channel_id: "UCf", published_at: "2026-11-01T00:00:00", duration_secs: 600, view_count: 9000 }] }) }
    : { ok: true, json: async () => ({}) };
  assert.ok((await get("_preloadTopicOnce")("lathe tool sharpening")).length > 0);
  assert.strictEqual(store.get(STORE_KEY), undefined, "a full (4-form) answer is not stored");
  get("_preloadTopicCache").clear();
  assert.ok((await get("_preloadTopicOnce")("lathe tool sharpening", true)).length > 0);
  assert.ok(JSON.parse(store.get(STORE_KEY)).topics[get("normalizeTopic")("lathe tool sharpening")], "a fast answer is stored");

  state.topics = [{ phrase: "lathe tool sharpening", weight: 8, origin: "hand" }];
  get("resetDiscoveryFeed")({ keepLikes: true });
  assert.strictEqual(store.get(STORE_KEY), undefined, "a discovery reset clears the store");
  console.log("✅ store is bounded, fast-only, slimmed, and cleared by a discovery reset");
}

// 6. A semantic verdict that lands AFTER the fast answer was stored still
//    gates it on reload: the cold fan stores its answers, the classifier then
//    caches NOVELTY/OFF_TOPIC for two of a topic's rows, and the reloaded
//    cold fan hydrates every stored row except those two. A verdict judged
//    against another topic does not apply.
{
  const s1 = setup();
  const normalize = s1.get("normalizeTopic");
  const round1 = s1.get("fillSmartFeedPreloadBuffer")();
  await s1.releaseAll();
  await round1;
  s1.ctx.clearTimeout(s1.get("smartFeedPreloadTimeout"));
  const raw = s1.store.get(STORE_KEY);
  const storedTopic = s1.catalog[0];
  const rows = JSON.parse(raw).topics[normalize(storedTopic)].videos;
  assert.ok(rows.length >= 4, `the fast answer for "${storedTopic}" is stored, got ${rows.length} rows`);
  // Late verdicts, cached the way classifyCandidatesWithLLM caches them.
  const verdicts = {
    [rows[0].id]: { classification: "OFF_TOPIC", reason: "late", topic: normalize(storedTopic), t: Date.now() },
    [rows[1].id]: { classification: "NOVELTY", reason: "late", topic: normalize(storedTopic), t: Date.now() },
    [rows[2].id]: { classification: "OFF_TOPIC", reason: "other topic", topic: normalize(s1.catalog[5]), t: Date.now() },
  };

  const s2 = setup();
  s2.store.set(STORE_KEY, raw);
  s2.state.candidateClassificationCache = verdicts;
  const round2 = s2.get("fillSmartFeedPreloadBuffer")();
  const hydrated = [...s2.state.smartFeedSuggestionPool, ...s2.state.smartFeedVideos];
  const ids = new Set(hydrated.map(v => v.id));
  assert.ok(hydrated.some(v => v._topic === storedTopic), "the topic's other stored rows still hydrate");
  assert.ok(!ids.has(rows[0].id) && !ids.has(rows[1].id), "late OFF_TOPIC / NOVELTY rows never return on reload");
  assert.ok(ids.has(rows[2].id), "a verdict judged against another topic does not gate the row");
  await s2.releaseAll();
  await round2;
  s2.ctx.clearTimeout(s2.get("smartFeedPreloadTimeout"));
  console.log("✅ a late NOVELTY/OFF_TOPIC verdict keeps the stored row out on reload");
}

// 7. Hydrate re-applies the fetch path's spam gate with the CURRENT settings:
//    Shorts stored while Shorts were allowed are dropped once muteShorts is on;
//    a low-view row hydrates only while its channel is liked (the live
//    exemption).
{
  const s = setup();
  const { get, state, store, ctx, now, catalog } = s;
  const topic = catalog[7];
  const rows = storedRows(topic, now, 6);
  rows[0].duration = 30;
  rows[1].title = `${topic} build #shorts`;
  rows[2].isExplicitShort = true;
  rows[3].viewCount = 40; rows[3].channelName = "Liked Maker";
  rows[4].viewCount = 40;
  seed(store, get("normalizeTopic"), [[topic, now - 60e3, rows]]);
  state.settings.muteShorts = true;
  state.ratingStates = { liked1: { r: 5, v: { channelName: "Liked Maker" } } };
  get("invalidateLikedChannelCache")();

  const round = get("fillSmartFeedPreloadBuffer")();
  const ids = [...state.smartFeedSuggestionPool, ...state.smartFeedVideos].map(v => v.id).sort();
  assert.deepStrictEqual(ids, [rows[3].id, rows[5].id].sort(),
    "muted Shorts and an unliked low-view row stay out; the liked channel's row hydrates");
  await s.releaseAll();
  await round;
  ctx.clearTimeout(get("smartFeedPreloadTimeout"));
  console.log("✅ hydrate re-applies muteShorts and the spam gate with current liked-channel exemptions");
}

// 8. A fast fetch persists only for the profile it started under: a profile
//    switch while the fan is in flight leaves both profiles' stores without
//    the outgoing feed's answer; a fetch started after the switch persists
//    under the new profile.
{
  const s = setup();
  const { get, state, store, collects } = s;
  // The VM has no full DOM: stub switchProfile's save/load/render plumbing,
  // keep its profile and preload-generation handling real.
  get(`(function(){ ${["saveSettings", "saveBlocked", "saveChannels", "saveTopics", "saveLikedTopics",
    "saveDislikedTopics", "saveCache", "saveVideoRatings", "saveNewsRatings", "saveLikedVideos",
    "saveSearchHistory", "saveBurnedQueries", "savePlaylists", "saveQueue", "saveDiscovered",
    "flushSmartFeedSuggestionPoolSave", "flushOntologyGraphSave", "loadState", "showToast", "renderFeed",
    "renderSearchSuggestions", "initSmartFeed", "pullRemoteState"].map(f => `${f} = () => {};`).join(" ")} })()`);
  state.profiles = ["default", "work"];
  state.currentProfile = "default";
  const WORK_KEY = "wallgarden_work_fast_fan_cache";
  const topic = "lathe tool sharpening";

  const outgoing = get("_preloadTopicOnce")(topic, true);
  await settle();
  assert.strictEqual(collects.length, 1, "the fast fetch is in flight");
  get("switchProfile")("work");
  assert.strictEqual(state.currentProfile, "work");
  await s.releaseAll();
  assert.ok((await outgoing).length > 0, "the outgoing fetch still resolves");
  assert.strictEqual(store.get(WORK_KEY), undefined, "the outgoing answer never lands in the new profile's store");
  assert.strictEqual(store.get(STORE_KEY), undefined, "nor, late, in the old profile's");

  const incoming = get("_preloadTopicOnce")(topic, true);
  await s.releaseAll();
  assert.ok((await incoming).length > 0);
  assert.ok(JSON.parse(store.get(WORK_KEY)).topics[get("normalizeTopic")(topic)],
    "a fetch started under the new profile persists there");
  console.log("✅ a fast answer completing after a profile switch is not persisted");
}

// 9. A discovery reset ends the preload generation: a fast fetch started
//    before the reset and answering after it never refills the cleared
//    store, and the next fast ask fetches anew rather than reusing it.
{
  const s = setup();
  const { get, state, store, collects } = s;
  const topic = s.catalog[0];
  const pending = get("_preloadTopicOnce")(topic, true);
  await settle();
  assert.strictEqual(collects.length, 1, "the fast fetch is in flight");
  get("resetDiscoveryFeed")({ keepLikes: true });
  await s.releaseAll();
  assert.ok((await pending).length > 0, "the pre-reset fetch still resolves");
  assert.strictEqual(store.get(STORE_KEY), undefined, "the pre-reset answer does not recreate the store");
  const next = get("_preloadTopicOnce")(topic, true);
  await settle();
  assert.strictEqual(collects.length, 1, "the post-reset ask fires its own collect");
  await s.releaseAll();
  await next;
  assert.ok(JSON.parse(store.get(STORE_KEY)).topics[get("normalizeTopic")(topic)], "the post-reset answer persists");
  console.log("✅ a fast fetch outstanding across a discovery reset does not refill the store");
}

// 10. More stored topics than fan slots: three stored answers the gates empty
//     entirely (watched, blocked channel, late verdict) sit ahead of one with
//     usable rows in the queue — the usable one takes a fan slot and paints
//     from storage; the gated ones never crowd it out.
{
  const s = setup();
  const { get, state, store, ctx, now, catalog, collects } = s;
  const normalize = get("normalizeTopic");
  const fan = get("COLD_START_TOPIC_FAN");
  const gated = catalog.slice(1, 1 + fan);
  const usableTopic = catalog[7];
  const [watchedRows, blockedRows, verdictRows] = gated.map(t => storedRows(t, now, 2));
  const blocked = blockedRows.map(v => ({ ...v, channelId: "UCblocked", channelName: "Blocked Maker" }));
  seed(store, normalize, [
    [gated[0], now - 60e3, watchedRows], [gated[1], now - 60e3, blocked], [gated[2], now - 60e3, verdictRows],
    [usableTopic, now - 60e3, storedRows(usableTopic, now, 2)],
  ]);
  state.watchedHistory = Object.fromEntries(watchedRows.map(v => [v.id, now - 1000]));
  state.blockedChannels = [{ id: "UCblocked", name: "Blocked Maker" }];
  state.candidateClassificationCache = Object.fromEntries(verdictRows.map(v =>
    [v.id, { classification: "OFF_TOPIC", reason: "late", topic: normalize(gated[2]), t: now }]));

  const round = get("fillSmartFeedPreloadBuffer")();
  const hydrated = [...state.smartFeedSuggestionPool, ...state.smartFeedVideos];
  assert.ok(hydrated.length > 0 && hydrated.every(v => v._topic === usableTopic),
    `the usable stored topic paints from storage, got ${hydrated.map(v => v._topic)}`);
  await settle();
  assert.ok(collects.map(c => c.query).includes(usableTopic), "the usable stored topic holds a fan slot");
  assert.strictEqual(collects.length, fan, "the fan stays capped");
  await s.releaseAll();
  await round;
  ctx.clearTimeout(get("smartFeedPreloadTimeout"));
  console.log("✅ fully gated stored topics never take fan slots from a usable stored hit");
}

console.log("\nAll fast-fan cache tests passed.");
