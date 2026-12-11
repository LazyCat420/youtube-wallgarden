import fs from "node:fs";
import vm from "node:vm";
import assert from "node:assert/strict";

console.log("Running Discover Feed Tests...");

const src = fs.readFileSync(new URL("../app/discoverFeed.js", import.meta.url), "utf8");

function makeEl(tag) {
    const attrs = Object.create(null);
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
        appendChild(child) { el.children.push(child); return child; },
        insertBefore(child) { el.children.unshift(child); return child; },
        removeChild(child) {
            const i = el.children.indexOf(child);
            if (i >= 0) el.children.splice(i, 1);
            return child;
        },
        setAttribute(k, v) { attrs[k] = String(v); },
        getAttribute(k) { return k in attrs ? attrs[k] : null; },
        removeAttribute(k) { delete attrs[k]; },
        addEventListener() {},
        removeEventListener() {},
        get firstChild() { return el.children[0] || null; }
    };
    return el;
}

const ids = new Map();
for (const id of [
    "discover-feed-container", "discover-cat-rail", "discover-sub-chips",
    "discover-topic-input", "discover-topic-add", "discover-custom-chips",
    "discover-grid", "discover-topic-status"
]) {
    ids.set(id, makeEl("div"));
}

const fetchCalls = [];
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
    fetch: async (url, opts) => {
        fetchCalls.push({ url, opts, body: JSON.parse(opts.body) });
        return {
            ok: true,
            json: async () => ({
                items: [
                    { video_id: "v1", title: "First", channel: "Chan", published_at: "2026-01-01T00:00:00Z", duration_secs: 100 },
                    { video_id: "v2", title: "Second", channel: "Chan", published_at: "2026-02-01T00:00:00Z", duration_secs: 120 }
                ]
            })
        };
    },
    setTimeout,
    clearTimeout,
    AbortController: class { constructor() { this.signal = {}; } abort() {} },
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
    eq(limited, ["official music video", "new music video"]);
    eq(WG.slateFor(s, "music-videos", 25).length, 4);
}

/* --- buildCollectBody shape, era range, absence of range --- */
{
    const bare = WG.buildCollectBody("ambient", null);
    eq(bare, {
        source: "youtube", query: "ambient", limit: 12, days_back: 0,
        require_transcript: false, sort: "relevance"
    });
    assert.equal("published_after" in bare, false);
    assert.equal("published_before" in bare, false);

    const ranged = WG.buildCollectBody("ambient", {
        after: "2020-01-01T00:00:00Z",
        before: "2021-01-01T00:00:00Z"
    });
    assert.equal(ranged.published_after, "2020-01-01T00:00:00Z");
    assert.equal(ranged.published_before, "2021-01-01T00:00:00Z");

    ctx.WGEraWindow = {
        applyToBody(body, range) {
            body.eraTag = "hooked";
            body.published_after = range.published_after;
            body.published_before = range.published_before;
        }
    };
    const hooked = WG.buildCollectBody("ambient", {
        published_after: "A", published_before: "B"
    });
    assert.equal(hooked.eraTag, "hooked");
    assert.equal(hooked.published_after, "A");
    assert.equal(hooked.published_before, "B");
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
    assert.ok(ids.get("discover-grid").children.length >= 1, "grid received appended nodes");
    assert.match(ids.get("discover-topic-status").textContent, /chillhop/);

    const persisted = JSON.parse(store.get("wg_discover_topics_v1"));
    assert.equal(persisted["music-videos"][0].phrase, "chillhop");

    const dupe = await WG.addCustomTopic("  CHILLHOP ");
    assert.equal(dupe.ok, false);
    assert.equal(dupe.reason, "duplicate");
    assert.equal(fetchCalls.length, 1, "duplicate never refetches");
}

/* --- accessors --- */
{
    WG.resetState();
    assert.equal(WG.currentCategory(), "music-videos");
    assert.equal(WG.currentSub(), null);
}

console.log("All Discover Feed tests passed.");

