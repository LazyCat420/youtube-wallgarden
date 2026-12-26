// Era-search wiring: app.js triggerGlobalSearch() parses before:/after: tokens
// into state.searchEraRange (via WGEraWindow.parse), strips them from the
// query, and refuses an era-only phrase; fetchTopicSearchDiscovery() merges
// the active window into the /scraper/collect body as snake_case
// published_after / published_before.
//
// Boots app.js in node:vm with browser stubs — same pattern as test/_boot.mjs
// (which is NOT modified), with app/eraWindow.js loaded into the SAME context
// first so the WGEraWindow global exists before app.js runs.
import assert from "node:assert";
import fs from "node:fs";
import vm from "node:vm";

const appSrc = fs.readFileSync(new URL("../app/app.js", import.meta.url), "utf8");
const eraSrc = fs.readFileSync(new URL("../app/eraWindow.js", import.meta.url), "utf8");

// Minimal element stub. textContent is readable back so the
// #current-view-title / #dashboard-status-text assertions can inspect what
// the code wrote; classList/query* are inert.
function makeEl(id) {
    return {
        id,
        textContent: "",
        innerHTML: "",
        className: "",
        classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
        style: {},
        dataset: {},
        children: [],
        appendChild() {}, removeChild() {}, insertBefore() {},
        setAttribute() {}, getAttribute: () => null,
        append() {}, remove() {}, click() {}, focus() {},
        addEventListener() {}, removeEventListener() {},
        querySelector: () => null,
        querySelectorAll: () => [],
    };
}

function boot() {
    const store = new Map();
    const elements = new Map();
    const fetchCalls = [];
    // Only the ids the tested paths actually read. Everything else resolves
    // to null exactly like test/_boot.mjs, so load-time branching in app.js
    // is unchanged.
    const KNOWN_IDS = new Set([
        "current-view-title", "dashboard-status-text", "video-grid", "empty-state",
        // renderFeed resets these unconditionally for every non-smart-feed view.
        "shorts-grid", "shorts-shelf",
    ]);
    const elFor = (id) => {
        if (!elements.has(id)) elements.set(id, makeEl(id));
        return elements.get(id);
    };
    const doc = {
        addEventListener: () => {},
        getElementById: (id) => (KNOWN_IDS.has(id) ? elFor(id) : null),
        querySelector: () => null,
        querySelectorAll: () => [],
        createElement: () => makeEl("created"),
        createDocumentFragment: () => makeEl("fragment"),
        body: makeEl("body"),
        documentElement: makeEl("html"),
    };
    const ctx = {
        console, document: doc,
        window: { addEventListener: () => {}, removeEventListener: () => {}, location: { href: "" } },
        // Fake timers: the tested paths only schedule/clear timeouts (the 30s
        // scraper abort and the 1.5s remote-state push). Never firing keeps
        // the run deterministic and the process from lingering.
        setTimeout: () => 0, clearTimeout: () => {},
        setInterval: () => 0, clearInterval: () => {},
        // fetchTopicSearchDiscovery's stream reader decodes with TextDecoder,
        // which a bare vm context does not provide.
        TextDecoder,
        // Recording fetch: /scraper/collect answers with an empty NDJSON body
        // (reader immediately done), mirroring the brief's stub.
        fetch: async (url, opts) => {
            fetchCalls.push({ url, opts });
            return {
                ok: true, status: 200,
                body: { getReader: () => ({ read: async () => ({ done: true, value: null }) }) },
                json: async () => ({}), text: async () => "",
            };
        },
        IntersectionObserver: class { observe() {} unobserve() {} disconnect() {} },
        AbortSignal: { timeout: () => null },
        AbortController: class { constructor() { this.signal = {}; } abort() {} },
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
    // eraWindow.js first: app.js's triggerGlobalSearch and
    // fetchTopicSearchDiscovery both gate on `typeof WGEraWindow !== "undefined"`.
    vm.runInContext(eraSrc, ctx, { filename: "eraWindow.js" });
    vm.runInContext(appSrc, ctx, { filename: "app.js" });
    const get = (name) => vm.runInContext(name, ctx);
    const state = get("state");
    for (const k of Object.keys(state)) delete state[k];
    Object.assign(state, {
        topicSignals: {}, agentQueue: [], topics: [], burnedQueries: [],
        dislikedTopics: [], dislikedTopicsMeta: {}, likedTopics: [],
        smartFeedTopicsQueue: [], smartFeedUsedTopics: [], smartFeedVideos: [],
        smartFeedSuggestionPool: [], minedVideos: {}, ratingStates: {},
        groundingVerdicts: {}, searchHistory: [], cache: { videos: {} },
        ontologyGraph: { nodes: {}, edges: {} }, settings: {}, videoRatings: {},
        feedMix: { shown: [] }, blockedChannels: [], watchedHistory: {},
        candidateClassificationCache: {}, topicPolicies: {}, likedVideos: [],
        // Keys the tested paths read that _boot.mjs leaves undefined:
        // renderFeed/finishDiscoverBatch do state.currentView.startsWith(...),
        // syncFeeds reads state.channels.length, and the era wiring keys off
        // currentView/searchEraRange/searchQuery.
        currentView: "smart-feed",
        searchEraRange: null,
        searchQuery: "",
        channels: [],
        queue: [],
        playlists: {},
        currentlyPlayingId: null,
    });
    return { get, state, store, fetchCalls, ctx, elements };
}

// Copy a VM-realm value into this realm so deepStrictEqual compares shapes,
// not prototypes.
const plain = (v) => JSON.parse(JSON.stringify(v));

// JSON bodies of the /scraper/collect POSTs captured by the recording fetch.
function collectBodies(fetchCalls) {
    return fetchCalls
        .filter(c => c.url === "/scraper/collect" && c.opts && c.opts.method === "POST")
        .map(c => JSON.parse(c.opts.body));
}

console.log("Running Era Search Wiring Tests...");

// Case 1: "lofi beats before:2015" -> token stripped into the era window,
// view id keeps only the phrase, header title carries the describe() label.
{
    const env = boot();
    env.state.settings.useYtdlp = true; // renderFeed's auto-fetch takes the stubbed /scraper/collect path
    env.get("triggerGlobalSearch")("lofi beats before:2015");

    assert.strictEqual(env.state.currentView, "search_lofi beats",
        "view id must be the phrase without the era token");
    assert.deepStrictEqual(plain(env.state.searchEraRange),
        { after: null, before: "20151231" },
        "before:2015 must become the end-of-year YYYYMMDD bound");
    const title = env.elements.get("current-view-title").textContent;
    assert.ok(title.includes("lofi beats"), `title must keep the phrase: ${title}`);
    assert.ok(title.includes("before 2015"),
        `title must carry the WGEraWindow.describe() era label: ${title}`);
    assert.ok(!title.includes("before:2015"),
        `raw token must not appear in the title: ${title}`);
}

// Case 2: "vinyl after:2010" -> start-of-year bound, same view/title wiring.
{
    const env = boot();
    env.state.settings.useYtdlp = true;
    env.get("triggerGlobalSearch")("vinyl after:2010");

    assert.strictEqual(env.state.currentView, "search_vinyl");
    assert.deepStrictEqual(plain(env.state.searchEraRange),
        { after: "20100101", before: null },
        "after:2010 must become the start-of-year YYYYMMDD bound");
    const title = env.elements.get("current-view-title").textContent;
    assert.ok(title.includes("vinyl"), `title must keep the phrase: ${title}`);
    assert.ok(title.includes("after 2010"),
        `title must carry the WGEraWindow.describe() era label: ${title}`);
}

// Case 3: an era-only phrase is refused — no view switch, no token in any
// view id, and the status line asks for a phrase instead.
{
    const env = boot();
    env.get("triggerGlobalSearch")("before:2015");

    assert.strictEqual(env.state.currentView, "smart-feed",
        "era-only query must not switch the view");
    assert.ok(!env.state.currentView.includes("before:2015"),
        "the literal token must never become part of a view id");
    const status = env.elements.get("dashboard-status-text").textContent;
    assert.ok(status.includes("era window"),
        `status line must ask for a phrase with an era window: ${status}`);
}

// Case 4: the era window reaches the wire. One /scraper/collect POST per
// fetchTopicSearchDiscovery call; the body carries no published_* keys while
// state.searchEraRange is null, and published_before once the era search from
// case 1 has been applied.
{
    const env = boot();
    env.state.settings.useYtdlp = true;
    const fetchTopicSearchDiscovery = env.get("fetchTopicSearchDiscovery");

    // Phase 1 — no era window: exactly one POST, plain body.
    await fetchTopicSearchDiscovery("vinyl", 0);
    assert.strictEqual(env.fetchCalls.length, 1,
        "an era-unbound search must fire exactly one request");
    let bodies = collectBodies(env.fetchCalls);
    assert.strictEqual(bodies.length, 1);
    assert.strictEqual(bodies[0].query, "vinyl");
    assert.strictEqual(bodies[0].stream, true);
    assert.ok(!("published_after" in bodies[0]) && !("published_before" in bodies[0]),
        `null era range must not emit published_* keys: ${JSON.stringify(bodies[0])}`);

    // Apply the era window through the real search path (case 1's phrase).
    env.get("triggerGlobalSearch")("lofi beats before:2015");
    assert.deepStrictEqual(plain(env.state.searchEraRange),
        { after: null, before: "20151231" });

    // Phase 2 — same phrase again: the body must merge published_before.
    // (triggerGlobalSearch's renderFeed auto-fetch for "lofi beats" also
    // POSTs; the query filter below keeps the count honest per phrase.)
    await fetchTopicSearchDiscovery("vinyl", 0);
    bodies = collectBodies(env.fetchCalls).filter(b => b.query === "vinyl");
    assert.strictEqual(bodies.length, 2,
        "each fetchTopicSearchDiscovery call must contribute exactly one vinyl POST");
    const eraBody = bodies[1];
    assert.strictEqual(eraBody.published_before, "20151231",
        "active era window must merge into the scraper body");
    assert.ok(!("published_after" in eraBody),
        "after:null must not emit published_after");
}

// Case 5: inverted bare years in triggerGlobalSearch normalize via rangeFrom,
// and searchDiscoveryViaScraperStream flushes trailing NDJSON without newline
// and marks discoverMaxReached when batchCount < DISCOVER_BATCH_SIZE.
{
    const env = boot();
    env.state.settings.useYtdlp = true;
    env.get("triggerGlobalSearch")("jazz after:2018 before:2012");
    assert.deepStrictEqual(plain(env.state.searchEraRange),
        { after: "20120101", before: "20181231" },
        "inverted years must normalize to inclusive full-year bounds");

    // Fresh boot so prior triggerGlobalSearch auto-fetch does not pollute discoverMaxReached
    const env2 = boot();
    env2.state.settings.useYtdlp = true;
    const encoder = new TextEncoder();
    let readDone = false;
    env2.ctx.fetch = async () => ({
        ok: true, status: 200,
        body: {
            getReader: () => ({
                read: async () => {
                    if (readDone) return { done: true, value: null };
                    readDone = true;
                    return {
                        done: false,
                        value: encoder.encode(JSON.stringify({
                            video_id: "trail01", title: "Trailing Line Video",
                            channel: "Jazz Lab", channel_id: "UCjazz",
                            published_at: "2015-05-01", duration_secs: 300, view_count: 5000
                        }))
                    };
                }
            })
        },
        json: async () => ({}), text: async () => ""
    });
    env2.state.discoverMaxReached = false;
    assert.strictEqual(env2.state.discoverMaxReached, false, "precondition: discoverMaxReached starts false");
    env2.get("renderCard = () => {}");
    const ok = await env2.get("searchDiscoveryViaScraperStream")("jazz", "jazz", 0);
    assert.strictEqual(ok, true);
    assert.strictEqual(env2.state.discoverMaxReached, true,
        "short batch (< DISCOVER_BATCH_SIZE) must set discoverMaxReached=true");
    const cached = env2.get("sessionTopicSearchCache").jazz || [];
    assert.ok(cached.some(v => v.id === "trail01"),
        "trailing NDJSON line without newline must be flushed and parsed");
}

// Case 6: rapid era change (before:2010 -> after:2020) discards stale stream,
// and HTML fallback filters by era window and sets discoverMaxReached=true.
{
    const env = boot();
    env.state.settings.useYtdlp = true;
    env.get("renderCard = () => {}");
    const encoder = new TextEncoder();
    let resolveFirstStream;
    let firstAborted = false;
    let callIdx = 0;
    env.ctx.fetch = async (url, opts) => {
        callIdx++;
        if (callIdx === 1) {
            if (opts && opts.signal && typeof opts.signal.addEventListener === "function") {
                opts.signal.addEventListener("abort", () => { firstAborted = true; });
            }
            return new Promise(res => { resolveFirstStream = res; });
        }
        let sent = false;
        return {
            ok: true, status: 200,
            body: {
                getReader: () => ({
                    read: async () => {
                        if (sent) return { done: true, value: null };
                        sent = true;
                        return {
                            done: false,
                            value: encoder.encode(JSON.stringify({
                                video_id: "new2022", title: "Modern Jazz 2022",
                                channel: "Mod", channel_id: "UCmod",
                                published_at: "2022-05-01", duration_secs: 300, view_count: 1000
                            }) + "\n")
                        };
                    }
                })
            },
            json: async () => ({}), text: async () => ""
        };
    };

    env.get("triggerGlobalSearch")("jazz before:2010");
    env.get("triggerGlobalSearch")("jazz after:2020");
    await new Promise(r => setTimeout(r, 15));
    // Resolve stale first stream after newer search completed
    let staleSent = false;
    resolveFirstStream({
        ok: true, status: 200,
        body: {
            getReader: () => ({
                read: async () => {
                    if (staleSent) return { done: true, value: null };
                    staleSent = true;
                    return {
                        done: false,
                        value: encoder.encode(JSON.stringify({
                            video_id: "old2008", title: "Old Jazz 2008",
                            channel: "Old", channel_id: "UCold",
                            published_at: "2008-05-01", duration_secs: 300, view_count: 1000
                        }) + "\n")
                    };
                }
            })
        }
    });
    await new Promise(r => setTimeout(r, 15));
    const ids = plain((env.get("sessionTopicSearchCache").jazz || []).map(v => v.id));
    assert.deepStrictEqual(ids, ["new2022"], "stale before:2010 stream must not pollute after:2020 cache");
    assert.strictEqual(Boolean(env.get("topicSearchLoading").jazz), false,
        "topicSearchLoading['jazz'] must clear after superseded era search settles");
    const callsBeforePage = callIdx;
    await env.get("fetchTopicSearchDiscovery")("jazz", 12);
    assert.strictEqual(callIdx, callsBeforePage + 1,
        "follow-up pagination fetchTopicSearchDiscovery('jazz', 12) must not be blocked");

    // Superseding "jazz" with a different query "blues" clears topicSearchLoading["jazz"]
    let resolveJazz;
    let crossCalls = 0;
    const envCross = boot();
    envCross.state.settings.useYtdlp = true;
    envCross.get("renderCard = () => {}");
    envCross.ctx.fetch = async (url, opts) => {
        crossCalls++;
        const body = opts && opts.body ? JSON.parse(opts.body) : {};
        if (crossCalls === 1 && body.query === "jazz") {
            return new Promise(res => { resolveJazz = res; });
        }
        return {
            ok: true, status: 200,
            body: { getReader: () => ({ read: async () => ({ done: true, value: null }) }) },
            json: async () => ({}), text: async () => ""
        };
    };
    envCross.get("triggerGlobalSearch")("jazz");
    envCross.get("triggerGlobalSearch")("blues");
    assert.strictEqual(Boolean(envCross.get("topicSearchLoading").jazz), false,
        "switching to 'blues' must immediately clear topicSearchLoading['jazz']");
    resolveJazz({
        ok: true, status: 200,
        body: { getReader: () => ({ read: async () => ({ done: true, value: null }) }) },
    });
    await new Promise(r => setTimeout(r, 15));
    const beforeJazzPage = crossCalls;
    await envCross.get("fetchTopicSearchDiscovery")("jazz", 12);
    assert.strictEqual(crossCalls, beforeJazzPage + 1,
        "subsequent 'jazz' pagination must not be blocked after being superseded by 'blues'");

    // HTML fallback filters by era window and marks single-page exhaustion
    const envHtml = boot();
    envHtml.state.settings.useYtdlp = false;
    envHtml.state.searchEraRange = { after: "20200101", before: null };
    envHtml.ctx.parseYouTubeSearchHtml = () => [
        { id: "hOld", title: "Old", published: Date.parse("2012-01-01T00:00:00Z") },
        { id: "hNew", title: "New", published: Date.parse("2023-06-01T00:00:00Z") },
    ];
    envHtml.state.discoverMaxReached = false;
    await envHtml.get("fetchTopicSearchDiscovery")("vinyl", 0);
    assert.deepStrictEqual(plain((envHtml.get("sessionTopicSearchCache").vinyl || []).map(v => v.id)), ["hNew"],
        "HTML fallback must filter results through WGEraWindow.matches()");
    assert.strictEqual(envHtml.state.discoverMaxReached, true,
        "HTML fallback must mark discoverMaxReached=true after single page");
}

console.log("\nAll Era Search Wiring tests passed.");
