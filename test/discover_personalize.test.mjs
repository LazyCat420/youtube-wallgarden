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
        addEventListener() {},
        removeEventListener() {}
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

console.log("\nAll Discover Personalization & Feedback tests passed!");
