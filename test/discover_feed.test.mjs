import fs from "node:fs";
import vm from "node:vm";
import assert from "node:assert/strict";

console.log("Running Discover Feed Tests...");

const src = fs.readFileSync(new URL("../app/discoverFeed.js", import.meta.url), "utf8");
const eraSrc = fs.readFileSync(new URL("../app/eraWindow.js", import.meta.url), "utf8");

function makeEl(tag) {
    const attrs = Object.create(null);
    const listeners = [];
    const live = (type) => listeners.filter((l) => l.type === type && !(l.signal && l.signal.aborted));
    const el = {
        tagName: tag,
        children: [],
        className: "",
        textContent: "",
        value: "",
        hidden: false,
        type: "",
        style: {},
        classList: {
            add() {},
            remove() {},
            toggle() {},
            contains() { return false; }
        },
        appendChild(child) {
            if (child && child.tagName === "#fragment") {
                child.children.forEach((c) => el.children.push(c));
                child.children = [];
                return child;
            }
            el.children.push(child);
            return child;
        },
        insertBefore(child) {
            if (child && child.tagName === "#fragment") {
                const items = child.children.splice(0);
                el.children.unshift(...items);
                return child;
            }
            el.children.unshift(child);
            return child;
        },
        removeChild(child) {
            const i = el.children.indexOf(child);
            if (i >= 0) el.children.splice(i, 1);
            return child;
        },
        setAttribute(k, v) { attrs[k] = String(v); },
        getAttribute(k) { return k in attrs ? attrs[k] : null; },
        removeAttribute(k) { delete attrs[k]; },
        addEventListener(type, fn, opts) {
            listeners.push({ type, fn, signal: opts && opts.signal ? opts.signal : null });
        },
        removeEventListener(type, fn) {
            const i = listeners.findIndex((l) => l.type === type && l.fn === fn);
            if (i >= 0) listeners.splice(i, 1);
        },
        listenerCount: (type) => live(type).length,
        dispatch(type, event) { live(type).forEach((l) => l.fn(event)); },
        get firstChild() { return el.children[0] || null; }
    };
    return el;
}

const ids = new Map();
for (const id of [
    "discover-feed-container", "discover-cat-rail", "discover-detail-bar",
    "discover-sub-chips", "discover-topic-input", "discover-topic-add",
    "discover-custom-chips", "discover-grid", "discover-topic-status",
    "discover-load-more", "discover-search-input"
]) {
    ids.set(id, makeEl("div"));
}

const fetchCalls = [];
const okResponse = (items) => ({ ok: true, json: async () => ({ items }) });
const DEFAULT_ITEMS = [
    { video_id: "v1", title: "First", channel: "Chan", published_at: "2026-01-01T00:00:00Z", duration_secs: 100 },
    { video_id: "v2", title: "Second", channel: "Chan", published_at: "2026-02-01T00:00:00Z", duration_secs: 120 }
];
const defaultFetch = async () => okResponse(DEFAULT_ITEMS);
let fetchImpl = defaultFetch;
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const store = new Map();
const documentStub = {
    getElementById: (id) => ids.get(id) || null,
    createElement: (tag) => makeEl(tag),
    createDocumentFragment: () => makeEl("#fragment"),
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener() {}
};

const ctx = {
    console,
    document: documentStub,
    localStorage: {
        getItem: (k) => (store.has(k) ? store.get(k) : null),
        setItem: (k, v) => store.set(k, String(v)),
        removeItem: (k) => store.delete(k)
    },
    fetch: (url, opts) => {
        fetchCalls.push({ url, opts, body: JSON.parse(opts.body) });
        return fetchImpl(url, opts);
    },
    setTimeout,
    clearTimeout,
    AbortController,
    Map
};
ctx.window = ctx;
ctx.globalThis = ctx;
vm.createContext(ctx);
vm.runInContext(src, ctx);

const WG = ctx.WGDiscover;
assert.ok(WG && typeof WG.createState === "function", "WGDiscover global exists");
const plain = (v) => JSON.parse(JSON.stringify(v));
const eq = (actual, expected) => assert.deepEqual(plain(actual), expected);

/* --- createState shape --- */
assert.deepEqual(
    plain(WG.createState()),
    { selectedCategory: "music-videos", selectedSub: null, customTopics: {}, cache: {} }
);

/* --- addTopic validation, duplicates, cap --- */
{
    const s = WG.createState();
    eq(WG.addTopic(s, "music-videos", "", 1), { ok: false, reason: "empty" });
    eq(WG.addTopic(s, "music-videos", "  ", 1), { ok: false, reason: "empty" });
    eq(WG.addTopic(s, "music-videos", "x", 1), { ok: false, reason: "too-short" });
    assert.equal(WG.addTopic(s, "music-videos", "  Lofi Beats ", 11).ok, true);
    eq(s.customTopics["music-videos"][0], { phrase: "Lofi Beats", addedAt: 11 });
    eq(WG.addTopic(s, "music-videos", " lofi beats ", 12), { ok: false, reason: "duplicate" });
    for (let i = 0; i < 24; i += 1) {
        assert.equal(WG.addTopic(s, "music-videos", "topic " + i, i).ok, true);
    }
    assert.equal(s.customTopics["music-videos"].length, 25);
    eq(WG.addTopic(s, "music-videos", "one too many", 99), { ok: false, reason: "limit" });
}

/* --- removeTopic is case-insensitive --- */
{
    const s = WG.createState();
    WG.addTopic(s, "gaming", "Speedruns", 1);
    WG.addTopic(s, "gaming", "Boss Fights", 2);
    eq(WG.removeTopic(s, "gaming", " speedruns "), { ok: true, removed: 1 });
    assert.equal(s.customTopics["gaming"].length, 1);
    assert.equal(s.customTopics["gaming"][0].phrase, "Boss Fights");
    eq(WG.removeTopic(s, "gaming", "missing"), { ok: false, removed: 0 });
}

/* --- slateFor: defaults first, customs after, case-insensitive dedupe --- */
{
    const s = WG.createState();
    WG.addTopic(s, "music-videos", "Custom Beat", 1);
    WG.addTopic(s, "music-videos", "Official Music Video", 2);
    const slate = WG.slateFor(s, "music-videos", 10);
    eq(slate, ["official music video", "new music video", "live performance", "Custom Beat"]);
    const limited = WG.slateFor(s, "music-videos", 2);
    eq(limited, ["official music video", "Custom Beat"]);
    eq(WG.slateFor(s, "music-videos", 25).length, 4);
    /* Two customs and a three-query budget: one default + both customs. */
    WG.addTopic(s, "music-videos", "Vinyl Rips", 3);
    eq(WG.slateFor(s, "music-videos", 3), ["official music video", "Custom Beat", "Vinyl Rips"]);
    /* The loadCategory budget itself keeps a custom topic reachable. */
    eq(WG.slateFor(s, "music-videos", 3).some((q) => /custom beat|vinyl rips/i.test(q)), true);
}

/* --- buildCollectBody shape, era range, absence of range --- */
{
    const bare = WG.buildCollectBody("ambient", null);
    eq(bare, {
        source: "youtube", query: "ambient", limit: 18, days_back: 0,
        require_transcript: false, sort: "relevance"
    });
    assert.equal("published_after" in bare, false);
    assert.equal("published_before" in bare, false);

    const ranged = WG.buildCollectBody("ambient", {
        after: "2020-01-01T00:00:00Z",
        before: "2021-01-01T00:00:00Z"
    });
    // Without WGEraWindow the local fallback still emits YYYYMMDD only.
    assert.equal(ranged.published_after, "20200101");
    assert.equal(ranged.published_before, "20210101");
    const junkBare = WG.buildCollectBody("ambient", { after: "nope", before: "20151231" });
    assert.equal("published_after" in junkBare, false, "an unparseable bound is dropped, not sent raw");
    assert.equal(junkBare.published_before, "20151231");

    // Regression: the body goes through WGEraWindow.rangeFrom, so ISO instants,
    // dashed dates, epochs and alias keys all reach the scraper as YYYYMMDD.
    const seen = [];
    ctx.WGEraWindow = {
        rangeFrom(range) { seen.push(plain(range)); return { after: "20100101", before: null }; }
    };
    const hooked = WG.buildCollectBody("ambient", { published_after: "A", published_before: "B" });
    eq(seen, [{ after: "A", before: "B" }]);
    assert.equal(hooked.published_after, "20100101");
    assert.equal("published_before" in hooked, false);
    delete ctx.WGEraWindow;

    vm.runInContext(eraSrc, ctx);
    assert.ok(ctx.WGEraWindow && typeof ctx.WGEraWindow.rangeFrom === "function");
    const real = WG.buildCollectBody("ambient", {
        after: "2020-01-01T00:00:00Z", before: Date.UTC(2021, 0, 1)
    });
    assert.equal(real.published_after, "20200101");
    assert.equal(real.published_before, "20210101");
    const realJunk = WG.buildCollectBody("ambient", { after: "nope", before: "2015-13-01" });
    assert.equal("published_after" in realJunk, false);
    assert.equal("published_before" in realJunk, false);
    delete ctx.WGEraWindow;
}

/* --- dedupeVideos keeps first occurrence order --- */
{
    const existing = [{ id: "a", title: "A" }];
    const incoming = [{ id: "b", title: "B" }, { id: "a", title: "A2" }, { id: "c", title: "C" }, { id: "b", title: "B2" }];
    const out = WG.dedupeVideos(existing, incoming);
    eq(out.map((v) => v.id), ["a", "b", "c"]);
    assert.equal(out[0].title, "A");
    assert.equal(out[1].title, "B");
    eq(WG.dedupeVideos(undefined, undefined), []);
}

/* --- mergeIntoSlate dedupes and caps, writing state.cache --- */
{
    const s = WG.createState();
    const videos = [{ id: "1" }, { id: "2" }, { id: "3" }, { id: "4" }];
    const merged = WG.mergeIntoSlate(s, "gaming", videos, 3);
    assert.equal(merged.length, 3);
    eq(merged.map((v) => v.id), ["1", "2", "3"]);
    assert.equal(s.cache.gaming.length, 3);
    const again = WG.mergeIntoSlate(s, "gaming", [{ id: "2" }, { id: "9" }], 3);
    eq(again.map((v) => v.id), ["1", "2", "3"]);
    const grown = WG.mergeIntoSlate(s, "gaming", [{ id: "9" }], 0);
    eq(grown.map((v) => v.id), ["1", "2", "3", "9"]);
}

/* --- topic persistence: round trip, corrupt payload, throwing storage --- */
{
    const backing = new Map();
    const storage = {
        getItem: (k) => (backing.has(k) ? backing.get(k) : null),
        setItem: (k, v) => backing.set(k, String(v))
    };
    const s = WG.createState();
    WG.addTopic(s, "news", "Local Elections", 42);
    assert.equal(WG.saveTopics(s, storage), true);
    const loaded = WG.loadTopics(storage);
    eq(loaded, { news: [{ phrase: "Local Elections", addedAt: 42 }] });

    const corrupt = { getItem: () => "{not json" };
    eq(WG.loadTopics(corrupt), {});
    const wrongShape = { getItem: () => JSON.stringify(["nope"]) };
    eq(WG.loadTopics(wrongShape), {});
    const throwing = { getItem: () => { throw new Error("denied"); } };
    eq(WG.loadTopics(throwing), {});
    eq(WG.loadTopics(null), {});

    const messyList = [{ phrase: "Twin", addedAt: 1 }, { phrase: " twin ", addedAt: 2 }];
    for (let i = 0; i < 30; i += 1) messyList.push({ phrase: "topic " + i, addedAt: i + 3 });
    const messy = { getItem: () => JSON.stringify({ news: messyList }) };
    const cleaned = WG.loadTopics(messy);
    assert.equal(cleaned.news.length, 25, "stored topics are capped at the per-category limit");
    assert.equal(cleaned.news[0].phrase, "Twin", "first spelling wins");
    assert.equal(cleaned.news[1].phrase, "topic 0", "case-insensitive duplicate is dropped");
}

/* --- addCustomTopic fetches immediately and caches the mapped videos --- */
{
    WG.resetState();
    fetchCalls.length = 0;
    ids.get("discover-grid").children.length = 0;

    const first = await WG.addCustomTopic("chillhop");
    assert.equal(first.ok, true);
    const state = WG.state;
    assert.equal(state.selectedCategory, "music-videos");
    assert.equal(state.customTopics["music-videos"][0].phrase, "chillhop");
    assert.equal(fetchCalls.length, 1);
    assert.equal(fetchCalls[0].url, "/scraper/collect");
    assert.equal(fetchCalls[0].body.query, "chillhop");
    eq(
        state.cache["music-videos"].map((v) => v.id),
        ["v1", "v2"]
    );
    assert.equal(state.cache["music-videos"][0].discoveryTopic, "chillhop");
    assert.equal(state.cache["music-videos"][0].isDiscover, true);
    // Regression: published is epoch ms, like every other collector call site.
    assert.equal(state.cache["music-videos"][0].published, Date.parse("2026-01-01T00:00:00Z"));
    assert.equal(state.cache["music-videos"][1].published, Date.parse("2026-02-01T00:00:00Z"));
    assert.ok(ids.get("discover-grid").children.length >= 1, "grid received appended nodes");
    assert.match(ids.get("discover-topic-status").textContent, /chillhop/);

    const persisted = JSON.parse(store.get("wg_discover_topics_v1"));
    assert.equal(persisted["music-videos"][0].phrase, "chillhop");

    const dupe = await WG.addCustomTopic("  CHILLHOP ");
    assert.equal(dupe.ok, false);
    assert.equal(dupe.reason, "duplicate");
    assert.equal(fetchCalls.length, 1, "duplicate never refetches");
}

/* --- mapItem: absent/unparseable published_at becomes null --- */
{
    WG.resetState();
    fetchImpl = async () => okResponse([
        { video_id: "n1", title: "No date" },
        { video_id: "n2", title: "Bad date", published_at: "sometime last week" },
        { video_id: "n3", title: "Empty date", published_at: "" }
    ]);
    await WG.addCustomTopic("undated");
    eq(WG.state.cache["music-videos"].map((v) => v.published), [null, null, null]);
    fetchImpl = defaultFetch;
}

/* --- failed/aborted requests are not cached as an empty result --- */
{
    const abortError = Object.assign(new Error("aborted"), { name: "AbortError" });
    const failures = [
        async () => ({ ok: false, status: 502, json: async () => ({}) }),
        async () => { throw new Error("network down"); },
        async () => { throw abortError; }
    ];
    for (const failing of failures) {
        WG.resetState();
        fetchCalls.length = 0;
        fetchImpl = failing;
        const failed = await WG.addCustomTopic("flaky topic");
        assert.equal(failed.ok, true, "the topic itself is still added");
        eq(failed.videos, []);
        assert.match(ids.get("discover-topic-status").textContent, /fetch failed/);
        assert.equal(WG.state.cache["music-videos"], undefined);

        fetchImpl = defaultFetch;
        WG.removeTopic(WG.state, "music-videos", "flaky topic");
        const retried = await WG.addCustomTopic("flaky topic");
        assert.equal(fetchCalls.length, 2, "a failure must not be served from the cache");
        eq(retried.videos.map((v) => v.id), ["v1", "v2"]);
    }

    // Same for a whole category slate: every query is retried after a failure.
    WG.resetState();
    fetchCalls.length = 0;
    fetchImpl = failures[0];
    eq(await WG.loadCategory("gaming"), []);
    assert.equal(fetchCalls.length, 3);
    fetchImpl = defaultFetch;
    const reloaded = await WG.loadCategory("gaming");
    assert.equal(fetchCalls.length, 6, "failed slate queries refetch instead of hitting the cache");
    eq(reloaded.map((v) => v.id), ["v1", "v2"]);
}

/* --- response cache is bounded (hard cap 200, oldest evicted) --- */
{
    WG.resetState();
    fetchCalls.length = 0;
    const readd = async (phrase) => {
        assert.equal((await WG.addCustomTopic(phrase)).ok, true);
        WG.removeTopic(WG.state, "music-videos", phrase);
    };
    for (let i = 0; i <= 200; i += 1) await readd("bounded topic " + i);
    assert.equal(fetchCalls.length, 201);
    await readd("bounded topic 200");
    assert.equal(fetchCalls.length, 201, "a recent entry is still served from the cache");
    await readd("bounded topic 0");
    assert.equal(fetchCalls.length, 202, "the oldest entry was evicted at the cap");
}

/* --- addCustomTopic drops a response that outlived its category --- */
{
    const grid = ids.get("discover-grid");
    const status = ids.get("discover-topic-status");
    const deferred = () => {
        let release;
        const impl = () => new Promise((resolve) => { release = () => resolve(okResponse(DEFAULT_ITEMS)); });
        return { impl, release: () => release() };
    };

    // (a) the user switched category, which reloaded the grid.
    WG.resetState();
    let slow = deferred();
    fetchImpl = slow.impl;
    let pending = WG.addCustomTopic("slow topic");
    fetchImpl = async () => okResponse([{ video_id: "g1", title: "Gaming" }]);
    await WG.loadCategory("gaming");
    let statusBefore = status.textContent;
    let gridBefore = grid.children.length;
    slow.release();
    let late = await pending;
    eq(late, { ok: true, reason: "", videos: [] });
    assert.equal(WG.state.cache["music-videos"], undefined, "old category cache is not written");
    eq(WG.state.cache.gaming.map((v) => v.id), ["g1"]);
    assert.equal(grid.children.length, gridBefore, "old category videos never reach the new grid");
    assert.equal(status.textContent, statusBefore, "status is not overwritten by the stale response");

    // (b) the selected category changed without a reload in between.
    WG.resetState();
    slow = deferred();
    fetchImpl = slow.impl;
    pending = WG.addCustomTopic("slow topic two");
    WG.state.selectedCategory = "gaming";
    statusBefore = status.textContent;
    gridBefore = grid.children.length;
    slow.release();
    late = await pending;
    eq(late.videos, []);
    eq(WG.state.cache, {});
    assert.equal(grid.children.length, gridBefore);
    assert.equal(status.textContent, statusBefore);

    // (c) a stale failure does not overwrite the status either.
    WG.resetState();
    let fail;
    fetchImpl = () => new Promise((resolve, reject) => { fail = () => reject(new Error("late")); });
    pending = WG.addCustomTopic("slow topic three");
    WG.state.selectedCategory = "gaming";
    statusBefore = status.textContent;
    fail();
    await pending;
    assert.equal(status.textContent, statusBefore);
    fetchImpl = defaultFetch;
}

/* --- mount binds once per element and resetState unbinds --- */
{
    WG.resetState();
    store.clear();
    const container = ids.get("discover-feed-container");
    const input = ids.get("discover-topic-input");
    const addButton = ids.get("discover-topic-add");
    addButton.id = "discover-topic-add";
    addButton.type = "button";
    const clickAdd = async (phrase) => {
        input.value = phrase;
        container.dispatch("click", { target: addButton });
        await tick();
    };

    assert.equal(WG.mount(), true);
    assert.equal(WG.mount(), false, "same element is never bound twice");
    assert.equal(container.listenerCount("click"), 1);
    assert.equal(container.listenerCount("submit"), 1);
    assert.equal(ctx.__wgDiscoverMount.el, container);

    WG.resetState();
    assert.equal(container.listenerCount("click"), 0, "resetState removes the click listener");
    assert.equal(container.listenerCount("submit"), 0, "resetState removes the submit listener");
    assert.equal(WG.mount(), true, "re-mount after resetState binds again");
    assert.equal(container.listenerCount("click"), 1);
    assert.equal(container.listenerCount("submit"), 1);

    fetchCalls.length = 0;
    await clickAdd("remount topic");
    assert.equal(fetchCalls.length, 1, "one click, one fetch after a re-mount");
    assert.equal(WG.state.customTopics["music-videos"].length, 1);
    assert.match(ids.get("discover-topic-status").textContent, /queued|no new videos/,
        "status is not flipped to the duplicate message by a second handler");

    // A replaced container gets the listeners; the old one loses them.
    const replacement = makeEl("div");
    ids.set("discover-feed-container", replacement);
    assert.equal(WG.mount(), true, "a different element re-attaches");
    assert.equal(container.listenerCount("click"), 0);
    assert.equal(container.listenerCount("submit"), 0);
    assert.equal(replacement.listenerCount("click"), 1);
    assert.equal(replacement.listenerCount("submit"), 1);
    ids.set("discover-feed-container", container);
    WG.resetState();
    assert.equal(replacement.listenerCount("click"), 0);
    store.clear();
}

/* --- switching category clears a stale sub selection --- */
{
    WG.resetState();
    fetchImpl = defaultFetch;
    await WG.loadCategory("music-videos", "live-sessions");
    assert.equal(WG.currentSub(), "live-sessions");
    await WG.loadCategory("gaming");
    assert.equal(WG.currentCategory(), "gaming");
    assert.equal(WG.currentSub(), null, "sub id from the previous category is not kept");
    await WG.loadCategory("gaming", "speedruns");
    await WG.loadCategory("gaming");
    assert.equal(WG.currentSub(), "speedruns", "same-category reload keeps the selected sub");
    WG.resetState();
}

/* --- loadCategory resolves only the era-matched videos it displayed --- */
{
    WG.resetState();
    fetchImpl = defaultFetch;
    ctx.WGEraWindow = {
        matches(published, range) {
            const stamp = typeof published === "number"
                ? new Date(published).toISOString().slice(0, 10).replace(/-/g, "")
                : "";
            if (!stamp) return false;
            if (range && range.after && stamp < range.after) return false;
            if (range && range.before && stamp > range.before) return false;
            return true;
        }
    };
    const displayed = await WG.setEraRange({ after: "20260115" });
    eq(displayed.map((v) => v.id), ["v2"], "v1 is outside the era window and not in the result");
    delete ctx.WGEraWindow;
    WG.resetState();
}

/* --- accessors --- */
{
    WG.resetState();
    assert.equal(WG.currentCategory(), "music-videos");
    assert.equal(WG.currentSub(), null);
}

/* --- strict subcategory isolation in slateFor --- */
{
    ctx.WGTaxonomy = {
        categories: () => [{
            id: "tech",
            label: "Tech",
            queries: ["general tech", "gadget review"],
            subs: [
                { id: "rust", label: "Rust", queries: ["rust borrow checker", "rust async"] },
                { id: "empty-sub", label: "Empty", queries: [] }
            ]
        }]
    };
    const s = WG.createState();
    s.selectedCategory = "tech";
    WG.addTopic(s, "tech", "parent custom topic", 1);

    // Subcategory with queries: isolated strictly to sub.queries
    s.selectedSub = "rust";
    eq(WG.slateFor(s, "tech", 10), ["rust borrow checker", "rust async"]);
    eq(WG.slateFor(s, "tech", 1), ["rust borrow checker"]);

    // All view (selectedSub = null): defaults + parent custom topics apply
    s.selectedSub = null;
    eq(WG.slateFor(s, "tech", 10), ["general tech", "gadget review", "parent custom topic"]);
    delete ctx.WGTaxonomy;
}

/* --- eraMatches: passes eraRangeBounds to WGEraWindow and aligns fallback --- */
{
    WG.resetState();
    fetchImpl = async () => okResponse([
        { video_id: "in_range", title: "In", channel: "C", published_at: "2018-06-01T00:00:00Z" },
        { video_id: "undated", title: "NoDate", channel: "C" },
        { video_id: "out_range", title: "Out", channel: "C", published_at: "2022-06-01T00:00:00Z" }
    ]);

    // No WGEraWindow: inverted bounds swap, undated rejected
    const fallbackOut = await WG.setEraRange({ after: "20200101", before: "20150101" });
    eq(fallbackOut.map((v) => v.id), ["in_range"], "fallback swaps inverted bounds and rejects undated videos");

    // Invalid compact stamp is ignored rather than treated as valid
    const invalidRange = await WG.setEraRange({ after: "20201399" });
    assert.equal(invalidRange.length, 3, "invalid compact stamp does not filter out videos");

    // With WGEraWindow: alias keys are normalized via eraRangeBounds
    const seenRanges = [];
    ctx.WGEraWindow = {
        rangeFrom: (r) => ({ after: r.after || null, before: r.before || null }),
        matches: (pub, range) => { seenRanges.push(plain(range)); return true; }
    };
    await WG.setEraRange({ published_after: "20150101", published_before: "20200101" });
    assert.ok(seenRanges.length > 0 && seenRanges[0].after === "20150101" && seenRanges[0].before === "20200101");
    delete ctx.WGEraWindow;
    fetchImpl = defaultFetch;
    WG.resetState();
}

/* --- refreshChrome preserves grid cards & paging without incrementing loadSeq --- */
{
    WG.resetState();
    fetchCalls.length = 0;
    fetchImpl = defaultFetch;
    await WG.loadCategory("music-videos");
    const gridBefore = ids.get("discover-grid").children.length;
    const callsBefore = fetchCalls.length;
    assert.ok(gridBefore >= 2);
    WG.refreshChrome("Chrome refreshed");
    assert.equal(ids.get("discover-grid").children.length, gridBefore, "refreshChrome preserves grid");
    assert.equal(fetchCalls.length, callsBefore, "refreshChrome does not trigger fetches");
    assert.equal(ids.get("discover-topic-status").textContent, "Chrome refreshed");
    const detailText = ids.get("discover-detail-bar").children[0]?.children[1]?.textContent || "";
    assert.match(detailText, new RegExp(gridBefore + " videos"), "detail bar preserves card count");
}

/* --- fetchVideosForQuery: stale fetch after resetState does not pollute new cache --- */
{
    WG.resetState();
    fetchCalls.length = 0;
    let resolveStale;
    fetchImpl = () => new Promise((resolve) => {
        resolveStale = () => resolve(okResponse([{ video_id: "stale_v", title: "Stale" }]));
    });
    const stalePromise = WG.addCustomTopic("stale race");
    WG.resetState(); // clears cache & inFlight
    fetchImpl = async () => okResponse([{ video_id: "fresh_v", title: "Fresh" }]);
    resolveStale();
    await stalePromise;
    const afterReset = await WG.addCustomTopic("stale race");
    eq(afterReset.videos.map((v) => v.id), ["fresh_v"], "stale fetch must not populate new cache");
    fetchImpl = defaultFetch;
}

/* --- data-remove-topic guards wgFeedDiscoverSignal when phrase exists elsewhere --- */
{
    WG.resetState();
    store.clear();
    const fed = [];
    ctx.wgFeedDiscoverSignal = (p) => { fed.push(p); return { ok: true }; };
    WG.mount();
    WG.addTopic(WG.state, "music-videos", "shared phrase", 1);
    WG.addTopic(WG.state, "gaming", "shared phrase", 2);
    const btn = makeEl("button");
    btn.setAttribute("data-remove-topic", "shared phrase");
    ids.get("discover-feed-container").dispatch("click", { target: btn });
    assert.equal(fed.some((s) => s.kind === "remove_topic" && s.phrase === "shared phrase"), false,
        "must not unfeed Home Discovery while another category still has the phrase");

    WG.state.selectedCategory = "gaming";
    ids.get("discover-feed-container").dispatch("click", { target: btn });
    assert.equal(fed.some((s) => s.kind === "remove_topic" && s.phrase === "shared phrase"), true,
        "must emit remove_topic once no other category/boost contributes it");
    delete ctx.wgFeedDiscoverSignal;
    WG.resetState();
}

/* --- onProfileSwitch clears grid, load-more, search input, status, range, and invalid sub --- */
{
    WG.resetState();
    fetchImpl = defaultFetch;
    await WG.loadCategory("music-videos", "nonexistent-sub");
    ids.get("discover-search-input").value = "old query";
    ids.get("discover-topic-status").textContent = "old status";
    WG.onProfileSwitch();
    assert.equal(ids.get("discover-grid").children.length, 0, "grid cleared on profile switch");
    assert.equal(ids.get("discover-load-more").hidden, true, "load-more hidden on profile switch");
    assert.equal(ids.get("discover-search-input").value, "", "search input cleared on profile switch");
    assert.equal(ids.get("discover-topic-status").textContent, "", "status cleared on profile switch");
    assert.equal(WG.currentSub(), null, "invalid sub cleared on profile switch");
}

/* --- toggleActiveBoost falls back to [sub.label] when sub.queries is empty --- */
{
    WG.resetState();
    const fed = [];
    ctx.wgFeedDiscoverSignal = (p) => { fed.push(p); return { ok: true }; };
    ctx.WGTaxonomy = {
        categories: () => [{
            id: "art", label: "Art", queries: ["art tutorial"],
            subs: [{ id: "sketch", label: "Sketching", queries: [] }]
        }]
    };
    WG.state.selectedCategory = "art";
    WG.state.selectedSub = "sketch";
    WG.toggleActiveBoost();
    assert.ok(fed.some((s) => s.kind === "boost" && s.phrase === "Sketching"),
        "empty sub.queries falls back to sub.label");
    delete ctx.wgFeedDiscoverSignal;
    delete ctx.WGTaxonomy;
    WG.resetState();
}

/* --- loadCategory clears stale cache & handles headless (no grid) without false empty --- */
{
    WG.resetState();
    fetchImpl = defaultFetch;
    const savedGrid = ids.get("discover-grid");
    ids.delete("discover-grid");
    const headless = await WG.loadCategory("gaming");
    assert.equal(headless.length, 2);
    assert.equal(ids.get("discover-load-more").hidden, false, "headless non-empty load enables Load More");
    ids.set("discover-grid", savedGrid);
    WG.resetState();
}

console.log("All Discover Feed tests passed.");

