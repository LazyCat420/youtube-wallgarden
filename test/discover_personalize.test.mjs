import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const root = new URL("../", import.meta.url);
const read = (p) => fs.readFileSync(new URL(p, root), "utf8");

function makeStorage(seed = {}) {
    const map = new Map(Object.entries(seed));
    return {
        getItem: (k) => (map.has(k) ? map.get(k) : null),
        setItem: (k, v) => { map.set(k, String(v)); },
        removeItem: (k) => { map.delete(k); },
        _map: map
    };
}

function makeEl(tag, id = "") {
    const attrs = new Map();
    const el = {
        tagName: tag.toUpperCase(),
        id,
        className: "",
        textContent: "",
        value: "",
        hidden: false,
        disabled: false,
        children: [],
        get firstChild() { return this.children[0] || null; },
        setAttribute(k, v) { attrs.set(k, String(v)); },
        getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
        removeAttribute(k) { attrs.delete(k); },
        appendChild(child) {
            if (!child) return child;
            if (child._isFrag) {
                child.children.forEach((c) => { c.parentElement = this; this.children.push(c); });
                child.children = [];
                return child;
            }
            child.parentElement = this;
            this.children.push(child);
            return child;
        },
        insertBefore(child, ref) {
            const idx = this.children.indexOf(ref);
            if (idx === -1) return this.appendChild(child);
            if (child._isFrag) {
                const items = child.children.splice(0);
                items.forEach((c) => { c.parentElement = this; });
                this.children.splice(idx, 0, ...items);
                return child;
            }
            child.parentElement = this;
            this.children.splice(idx, 0, child);
            return child;
        },
        removeChild(child) {
            const idx = this.children.indexOf(child);
            if (idx !== -1) this.children.splice(idx, 1);
            return child;
        },
        addEventListener(type, fn) {
            if (!el._listeners) el._listeners = [];
            el._listeners.push({ type, fn });
        },
        removeEventListener(type, fn) {
            if (!el._listeners) return;
            el._listeners = el._listeners.filter((l) => l.type !== type || l.fn !== fn);
        },
        dispatch(type, event) {
            (el._listeners || []).filter((l) => l.type === type).forEach((l) => l.fn(event));
        }
    };
    return el;
}

function bootDiscoverEnv({ profile = "default", signals = null, fetchHandler = null } = {}) {
    const storage = makeStorage();
    const ids = new Map();
    for (const id of [
        "discover-feed-container", "discover-cat-rail", "discover-detail-bar",
        "discover-sub-chips", "discover-custom-chips", "discover-grid",
        "discover-topic-input", "discover-topic-status", "discover-load-more"
    ]) {
        ids.set(id, makeEl("div", id));
    }
    const fedSignals = [];
    const fetchCalls = [];
    let activeProfile = profile;
    const ctx = vm.createContext({
        console,
        Date,
        Map,
        Set,
        Promise,
        setTimeout,
        clearTimeout,
        localStorage: storage,
        document: {
            getElementById: (id) => ids.get(id) || null,
            createElement: (tag) => makeEl(tag),
            createDocumentFragment: () => ({ _isFrag: true, children: [], appendChild(c) { this.children.push(c); return c; } })
        },
        getProfileKey: (k) => `wallgarden_${activeProfile}_${k}`,
        wgGetDiscoverySignals: () => signals,
        wgFeedDiscoverSignal: (payload) => { fedSignals.push(payload); return { ok: true }; },
        fetch: async (url, opts) => {
            const body = JSON.parse(opts.body);
            fetchCalls.push({ url, body });
            const items = fetchHandler ? await fetchHandler(body, fetchCalls.length) : [];
            return { ok: true, json: async () => ({ items }) };
        }
    });
    ctx.window = ctx;
    ctx.globalThis = ctx;
    vm.runInContext(read("app/taxonomy.js"), ctx);
    vm.runInContext(read("app/discoverPersonalize.js"), ctx);
    vm.runInContext(read("app/discoverFeed.js"), ctx);
    return {
        ctx,
        storage,
        ids,
        fedSignals,
        fetchCalls,
        setProfile(p) { activeProfile = p; }
    };
}

console.log("Running Discover Personalization & Feedback Tests...");

// 1. Personalization ranks categories matching user topics/likes/searches first
{
    const { ctx } = bootDiscoverEnv();
    const P = ctx.WGDiscoverPersonalize;
    const cats = ctx.WGTaxonomy.categories();
    const grouped = P.rankCategoriesForProfile(cats, {
        topics: [
            { phrase: "rust ownership", weight: 9 },
            { phrase: "fine tune llm locally", weight: 8 },
            { phrase: "sourdough starter", weight: 7 }
        ],
        likedTopics: ["espresso dialing"],
        searchHistory: ["quantum mechanics lecture"],
        likedTitles: ["Building a Raspberry Pi home server"]
    });
    assert.ok(grouped.pickedForYou.length >= 2, "pickedForYou finds matching categories");
    assert.equal(grouped.pickedForYou[0].category.id, "technology", "technology ranks #1 for rust/llm/raspberry pi");
    assert.ok(grouped.pickedForYou[0].matchedTerms.length >= 1, "matchedTerms populated");
    assert.ok(grouped.pickedForYou[0].matchedSubIds.includes("coding"), "matchedSubIds highlights coding sub");
    const pickedIds = new Set(grouped.pickedForYou.map((e) => e.category.id));
    assert.ok(grouped.exploreAll.every((c) => !pickedIds.has(c.id)), "exploreAll excludes pickedForYou");
    console.log("  ✅ rankCategoriesForProfile surfaces matching categories & subcategories");
}

// 2. Empty signals degrade cleanly to Explore All
{
    const { ctx } = bootDiscoverEnv();
    const P = ctx.WGDiscoverPersonalize;
    const cats = ctx.WGTaxonomy.categories();
    const grouped = P.rankCategoriesForProfile(cats, null);
    assert.equal(grouped.pickedForYou.length, 0);
    assert.equal(grouped.exploreAll.length, cats.length);
    console.log("  ✅ empty signals degrade cleanly to Browse All");
}

// 3. Custom category CRUD + validation + corrupt storage
{
    const { ctx, storage } = bootDiscoverEnv();
    const P = ctx.WGDiscoverPersonalize;
    const list = [];
    assert.equal(P.addCustomCategory(list, "", "", [], 1).reason, "empty");
    assert.equal(P.addCustomCategory(list, "a", "", [], 1).reason, "too-short");
    const created = P.addCustomCategory(list, "Ceramics", "raku firing, wheel throwing, glaze chemistry", ["music-videos"], 100);
    assert.equal(created.ok, true);
    assert.equal(created.category.id, "custom-ceramics");
    assert.equal(created.category.subs.length, 3);
    assert.equal(P.addCustomCategory(list, "ceramics", "", [], 2).reason, "duplicate");
    assert.equal(P.saveCustomCategories(list, storage, "k_cats"), true);
    const loaded = P.loadCustomCategories(storage, "k_cats");
    assert.equal(loaded.length, 1);
    assert.equal(loaded[0].subs.map((s) => s.label).join(","), "raku firing,wheel throwing,glaze chemistry");
    assert.equal(P.loadCustomCategories(makeStorage({ k_cats: "{bad" }), "k_cats").length, 0);
    assert.equal(P.removeCustomCategory(list, "custom-ceramics").ok, true);
    assert.equal(list.length, 0);
    console.log("  ✅ custom category CRUD, validation, and persistence");
}

// 4. Adding a custom category & boosting feed Home Discovery over time
{
    const { ctx, fedSignals, fetchCalls } = bootDiscoverEnv({
        fetchHandler: async (body) => [
            { video_id: `v_${body.query.slice(0, 6)}`, title: body.query, channel: "Ch", channel_id: "UC1", published_at: "2026-01-01T00:00:00Z" }
        ]
    });
    const WG = ctx.WGDiscover;
    WG.mount();
    const res = WG.addCustomCategory("Synth DIY", "eurorack modular, analog synth jam");
    assert.equal(res.ok, true);
    assert.equal(WG.currentCategory(), "custom-synth-diy");
    const addKinds = fedSignals.filter((s) => s.kind === "add_category").map((s) => s.phrase);
    assert.deepEqual(addKinds, ["eurorack modular", "analog synth jam"]);

    // Toggling boost off sends unboost; toggling back on sends boost
    WG.toggleActiveBoost();
    assert.ok(fedSignals.some((s) => s.kind === "unboost" && s.phrase === "eurorack modular"));
    WG.toggleActiveBoost();
    assert.ok(fedSignals.some((s) => s.kind === "boost" && s.phrase === "eurorack modular"));
    assert.ok(fetchCalls.length >= 1, "creating category fetches videos immediately");
    console.log("  ✅ custom category creation & boost toggle feed Home Discovery");
}

// 5. Auto-backfill wave + Load More pagination prevent sparse Discover grids
{
    let seq = 0;
    const { ctx, fetchCalls } = bootDiscoverEnv({
        fetchHandler: async (body) => {
            // Each query returns only 2 videos so wave 1 yields 6 (< MIN_INITIAL_VIDEOS=12)
            // and must automatically backfill wave 2 from remaining category queries.
            return [
                { video_id: `vid_${++seq}`, title: `${body.query} A`, channel: "Ch", channel_id: "UC1" },
                { video_id: `vid_${++seq}`, title: `${body.query} B`, channel: "Ch", channel_id: "UC1" }
            ];
        }
    });
    const WG = ctx.WGDiscover;
    WG.mount();
    const first = await WG.loadCategory("technology", null, {});
    assert.equal(fetchCalls.length, 6, "wave 1 (3 queries) + automatic wave 2 backfill (3 queries)");
    assert.equal(first.length, 12, "backfill doubles sparse initial results from 6 -> 12");

    const more = await WG.loadMoreVideos();
    assert.ok(fetchCalls.length > 6, "loadMoreVideos fetches next queries in category slate");
    assert.ok(more.length >= 2, "loadMoreVideos appends additional videos");

    // Discover search + offset pagination on loadMoreVideos
    const searchRes = await WG.searchDiscover("modular synth patch");
    assert.equal(searchRes.length, 2);
    const beforeOffsetCalls = fetchCalls.length;
    await WG.loadMoreVideos();
    assert.equal(fetchCalls.length, beforeOffsetCalls + 1);
    assert.equal(fetchCalls[fetchCalls.length - 1].body.offset, 18, "search Load More advances offset by COLLECT_LIMIT");
    console.log("  ✅ sparse auto-backfill + Load More query/offset pagination");
}

// 6. Profile scoping isolates custom categories & topics across profile switches
{
    const env = bootDiscoverEnv({ profile: "alpha" });
    const WG = env.ctx.WGDiscover;
    WG.mount();
    WG.addCustomCategory("Alpha Craft", "woodturning");
    assert.ok(WG.categories().some((c) => c.id === "custom-alpha-craft"));

    env.setProfile("beta");
    WG.onProfileSwitch();
    assert.equal(WG.categories().some((c) => c.id === "custom-alpha-craft"), false, "beta profile does not see alpha custom categories");

    env.setProfile("alpha");
    WG.onProfileSwitch();
    assert.ok(WG.categories().some((c) => c.id === "custom-alpha-craft"), "switching back to alpha restores its custom categories");
    console.log("  ✅ profile-scoped custom categories survive and isolate across profile switches");
}

// 7. R1-F4: negative-weight (hidden/spam) topics never recommend categories
{
    const { ctx } = bootDiscoverEnv();
    const P = ctx.WGDiscoverPersonalize;
    const cats = ctx.WGTaxonomy.categories();
    const grouped = P.rankCategoriesForProfile(cats, {
        topics: [{ phrase: "sourdough baking cooking", weight: -10 }]
    });
    assert.equal(grouped.pickedForYou.length, 0, "negative-weight topic must not trigger Picked for You");
    console.log("  ✅ negative-weight topics excluded from Picked for You");
}

// 8. R1-F2: legacy unscoped wg_discover_topics_v1 migrates only to default profile
{
    const env = bootDiscoverEnv({ profile: "work" });
    env.storage.setItem("wg_discover_topics_v1", JSON.stringify({ "music-videos": [{ phrase: "legacy jazz", addedAt: 1 }] }));
    assert.equal(Object.keys(env.ctx.WGDiscover.loadTopics(env.storage)).length, 0, "non-default profile does not inherit legacy unscoped topics");
    env.setProfile("default");
    const migrated = env.ctx.WGDiscover.loadTopics(env.storage);
    assert.equal(migrated["music-videos"][0].phrase, "legacy jazz", "default profile migrates legacy topics");
    assert.ok(env.storage.getItem("wallgarden_default_wg_discover_topics_v1"), "migrated topics persisted to default profile key");
    console.log("  ✅ legacy topics migrate only into default profile");
}

// 9. R1-F6/F7: rejected boost does not persist; accepted 4-phrase category unboosts all 4
{
    let rejectAll = true;
    const env = bootDiscoverEnv({
        fetchHandler: async (body) => [{ video_id: `b_${body.query.slice(0, 4)}`, title: body.query, channel: "Ch", channel_id: "UC1" }]
    });
    env.ctx.wgFeedDiscoverSignal = (p) => {
        env.fedSignals.push(p);
        return rejectAll ? { ok: false, reason: "burned" } : { ok: true };
    };
    const WG = env.ctx.WGDiscover;
    WG.mount();
    await WG.searchDiscover("burned query");
    WG.toggleActiveBoost();
    assert.match(env.ids.get("discover-topic-status").textContent, /burned|hidden/i, "rejected boost reports failure");

    rejectAll = false;
    WG.addCustomCategory("Four Pack", "alpha one, beta two, gamma three, delta four");
    WG.toggleActiveBoost(); // unboost the newly created 4-phrase category
    const unboosted = env.fedSignals.filter((s) => s.kind === "unboost").map((s) => s.phrase);
    assert.deepEqual(unboosted, ["alpha one", "beta two", "gamma three", "delta four"]);
    console.log("  ✅ boost rejection handled and exact accepted phrases released on unboost");
}

// 10. R1-F9/F10: saving a search does not duplicate cards; era change keeps active search
{
    const env = bootDiscoverEnv({
        fetchHandler: async (body) => [{ video_id: "s1", title: body.query, channel: "Ch", channel_id: "UC1", published_at: "2014-05-01T00:00:00Z" }]
    });
    const WG = env.ctx.WGDiscover;
    WG.mount();
    await WG.searchDiscover("vintage synth");
    const cardsBefore = env.ids.get("discover-grid").children.length;
    await WG.addCustomTopic("vintage synth");
    assert.equal(env.ids.get("discover-grid").children.length, cardsBefore, "saving search topic does not duplicate grid cards");

    const callsBeforeEra = env.fetchCalls.length;
    await WG.setEraRange({ before: "20151231" });
    assert.equal(env.fetchCalls.length, callsBeforeEra + 1);
    assert.equal(env.fetchCalls[env.fetchCalls.length - 1].body.query, "vintage synth", "era change reloads active search");
    assert.equal(env.fetchCalls[env.fetchCalls.length - 1].body.published_before, "20151231");
    console.log("  ✅ search save preserves grid and era filter preserves active search");
}

// 11. R1-F11/F12: empty waves keep Load More for query 7+; failed search page retries on Load More
{
    let attempt = 0;
    const env = bootDiscoverEnv({
        fetchHandler: async (body) => {
            attempt += 1;
            if (body.query === "flaky search") {
                if (body.offset === 18 && attempt === 2) throw new Error("transient fail");
                return [{ video_id: `ok_${attempt}`, title: body.query, channel: "Ch", channel_id: "UC1" }];
            }
            // Technology has 13 queries; return empty for first 6, match on query 7+
            if (attempt <= 6) return [];
            return [{ video_id: `late_${attempt}`, title: body.query, channel: "Ch", channel_id: "UC1" }];
        }
    });
    const WG = env.ctx.WGDiscover;
    WG.mount();
    const initial = await WG.loadCategory("technology", null, {});
    assert.equal(initial.length, 0);
    assert.equal(env.ids.get("discover-load-more").hidden, false, "Load More stays visible when untried queries remain");
    const later = await WG.loadMoreVideos();
    assert.ok(later.length >= 1, "Load More reaches query 7+ and returns videos");

    attempt = 0;
    await WG.searchDiscover("flaky search");
    const failedPage = await WG.loadMoreVideos(); // attempt 2 fails at offset 18
    assert.equal(failedPage.length, 0);
    const retriedPage = await WG.loadMoreVideos(); // retries offset 18 instead of skipping to 36
    assert.equal(retriedPage.length, 1);
    assert.equal(env.fetchCalls[env.fetchCalls.length - 1].body.offset, 18, "retry re-fetches failed offset 18");
    console.log("  ✅ empty backfill keeps Load More for later queries and failed pages retry cleanly");
}

// 12. Non-finite topic weights, null-prototype STOP_WORDS, and unique sub ID loop
{
    const { ctx, storage } = bootDiscoverEnv();
    const P = ctx.WGDiscoverPersonalize;
    const cats = ctx.WGTaxonomy.categories();

    // Non-finite weights must not poison category scores with NaN
    const grouped = P.rankCategoriesForProfile(cats, {
        topics: [
            { phrase: "rust ownership", weight: NaN },
            { phrase: "sourdough starter", weight: Infinity },
            { phrase: "quantum mechanics", weight: -Infinity },
            { phrase: "espresso dialing", weight: 6 }
        ]
    });
    assert.ok(grouped.pickedForYou.every((e) => Number.isFinite(e.score)), "scores remain finite");
    assert.ok(grouped.pickedForYou.length >= 1, "valid weighted topic still ranks");

    // Prototype property names are not treated as stop words
    const toks = P.tokenize("constructor toString valueOf prototype");
    assert.ok(toks.includes("constructor"), "constructor is not dropped by STOP_WORDS");
    assert.ok(toks.includes("tostring"), "tostring is not dropped by STOP_WORDS");
    assert.ok(toks.includes("valueof"), "valueof is not dropped by STOP_WORDS");

    // Colliding sub slugs get unique suffixed IDs via while loop
    const list = [];
    const added = P.addCustomCategory(list, "Collision Test", "foo, foo-2, foo!", [], 1);
    assert.equal(added.ok, true);
    assert.deepEqual(Array.from(added.category.subs, (s) => s.id), ["foo", "foo-2", "foo-3"]);

    // normalizeCustomCategory deduplicates colliding stored sub IDs too
    storage.setItem("k_dup_subs", JSON.stringify([{
        id: "custom-dups",
        label: "Dup Subs",
        subs: [
            { id: "bar", label: "Bar 1", queries: ["bar 1"] },
            { id: "bar-2", label: "Bar 2", queries: ["bar 2"] },
            { id: "bar", label: "Bar 3", queries: ["bar 3"] }
        ]
    }]));
    const loaded = P.loadCustomCategories(storage, "k_dup_subs");
    assert.deepEqual(Array.from(loaded[0].subs, (s) => s.id), ["bar", "bar-2", "bar-3"]);
    console.log("  ✅ non-finite weights, null-proto STOP_WORDS, and unique sub ID loop");
}

// 13. Removing an inactive custom category clears its cache and calls refreshChrome without wiping the grid
{
    const env = bootDiscoverEnv({
        fetchHandler: async (body) => [{ video_id: `v_${body.query}`, title: body.query, channel: "C", channel_id: "UC1" }]
    });
    const WG = env.ctx.WGDiscover;
    WG.mount();
    WG.addCustomCategory("Cat One", "synthwave");
    await WG.loadCategory("custom-cat-one");
    assert.ok(Array.isArray(WG.state.cache["custom-cat-one"]), "Cat One cache populated");
    WG.addCustomCategory("Cat Two", "ambient");
    await WG.loadCategory("custom-cat-two");
    const callsBefore = env.fetchCalls.length;
    const gridCountBefore = env.ids.get("discover-grid").children.length;
    assert.ok(gridCountBefore >= 1);

    // Click remove button on INACTIVE custom-cat-one
    const container = env.ids.get("discover-feed-container");
    const removeBtn = makeEl("button");
    removeBtn.setAttribute("data-remove-cat", "custom-cat-one");
    container.dispatch("click", { target: removeBtn });
    assert.equal(WG.state.cache["custom-cat-one"], undefined, "removed category cache deleted");
    assert.equal(env.fetchCalls.length, callsBefore, "removing inactive category does not refetch");
    assert.equal(env.ids.get("discover-grid").children.length, gridCountBefore, "removing inactive category preserves grid");
    assert.equal(WG.currentCategory(), "custom-cat-two");

    // Click remove button on ACTIVE custom-cat-two -> switches category and triggers render()
    const removeActiveBtn = makeEl("button");
    removeActiveBtn.setAttribute("data-remove-cat", "custom-cat-two");
    container.dispatch("click", { target: removeActiveBtn });
    assert.notEqual(WG.currentCategory(), "custom-cat-two");
    assert.ok(env.fetchCalls.length > callsBefore, "removing active category triggers render/fetch");
    console.log("  ✅ removing inactive custom category uses refreshChrome; active category triggers render");
}

console.log("\nAll Discover Personalization & Feedback tests passed!");
