/**
 * Discover feed — category-first browsing surface for YouTube Wallgarden.
 *
 * Classic script (not a module): defines exactly one global namespace,
 * `WGDiscover`. No DOM access and no side effects at load time, so node:vm
 * tests can boot this file without a document.
 *
 * Soft dependencies, resolved at call time only:
 *   - window.WGTaxonomy  (optional): category labels/default queries/subs
 *   - window.WGEraWindow (optional): rangeFrom(range), matches(published, range)
 *   - app.js globals     (optional): createVideoCard, playVideo, escapeHTML
 *
 * Data model
 * ----------
 * Categories/subs come from WGTaxonomy (app/taxonomy.js: 11 categories, 5
 * subs each, 123 curated 2+ word queries) or DEFAULT_CATEGORIES when that
 * module is unavailable. A user topic is `{ phrase, addedAt }`, stored per
 * category in `state.customTopics[categoryId]` and persisted as JSON under
 * localStorage key `wg_discover_topics_v1` (max 25 per category, case-
 * insensitive dedupe). `resetState()` clears memory only, never storage.
 *
 * Query slate + fetch + cache + merge
 * -----------------------------------
 * loadCategory() builds a slate with slateFor(): sub queries, then category
 * default queries, then custom topics (case-insensitively deduped). With a
 * limit it reserves up to `limit - 1` slots for custom topics so a saved topic
 * is still fetched on reload. At most MAX_FETCHES_PER_SLATE queries run in
 * parallel; each POSTs a collect body to /scraper/collect, maps scraper rows
 * to video objects (published as epoch ms, discoveryTopic = query), and the
 * results are merged incrementally into the grid as they land.
 *
 * fetchVideosForQuery() coalesces identical in-flight bodies and keeps a
 * session-only response cache keyed by JSON.stringify(body) (120 s TTL, max
 * 200 entries, oldest evicted). Failed/aborted/timeout requests reject and
 * are never cached. `state.cache[categoryId]` holds the deduped video slate
 * for a category (default cap DEFAULT_MERGE_MAX). Every displayed video is
 * checked against `activeRange` via eraMatches() when a range is set.
 */
(function (root) {
    "use strict";

    var CACHE_TTL_MS = 120000;
    var CACHE_MAX_ENTRIES = 200;
    var COMPACT_STAMP_RE = /^\d{8}$/;
    var MAX_TOPICS_PER_CATEGORY = 25;
    var MAX_FETCHES_PER_SLATE = 3;
    var DEFAULT_MERGE_MAX = 24;
    var COLLECT_LIMIT = 12;
    var FETCH_TIMEOUT_MS = 30000;
    var SKELETON_COUNT = 3;
    var DEFAULT_CATEGORY_ID = "music-videos";
    var TOPICS_STORAGE_KEY = "wg_discover_topics_v1";

    /* Category chrome when WGTaxonomy is missing or unhelpful. Keep the ids
       stable: the integration layer may link straight to e.g. "music-videos". */
    var DEFAULT_CATEGORIES = [
        {
            id: "music-videos",
            label: "Music Videos",
            queries: ["official music video", "new music video", "live performance"]
        },
        {
            id: "gaming",
            label: "Gaming",
            queries: ["gameplay", "game trailer", "gaming highlights"]
        },
        {
            id: "technology",
            label: "Technology",
            queries: ["tech review", "gadget review", "programming tutorial"]
        },
        {
            id: "news",
            label: "News",
            queries: ["news report", "breaking news", "explained"]
        },
        {
            id: "comedy",
            label: "Comedy",
            queries: ["stand up comedy", "sketch comedy", "funny compilation"]
        },
        {
            id: "documentaries",
            label: "Documentaries",
            queries: ["documentary", "mini documentary", "nature documentary"]
        },
        {
            id: "learning",
            label: "Learning",
            queries: ["explained", "how it works", "lecture"]
        }
    ];

    function sourceGlobal() {
        return root || {};
    }

    function taxonomy() {
        var g = sourceGlobal();
        return g.WGTaxonomy || null;
    }

    function eraWindow() {
        var g = sourceGlobal();
        return g.WGEraWindow || null;
    }

    function appGlobal(name) {
        var g = sourceGlobal();
        var fn = g[name];
        return typeof fn === "function" ? fn : null;
    }

    function doc() {
        return typeof document !== "undefined" ? document : null;
    }

    function elById(id) {
        var d = doc();
        if (!d || typeof d.getElementById !== "function") return null;
        try {
            return d.getElementById(id) || null;
        } catch (e) {
            return null;
        }
    }

    function storageSafe() {
        try {
            return typeof localStorage !== "undefined" ? localStorage : null;
        } catch (e) {
            return null;
        }
    }

    /* Normalize whatever a taxonomy/era module hands us: a string, an object
       {query|q|phrase|text|label}, or an array of either. */
    function normalizeQueries(input) {
        var out = [];
        var seen = Object.create(null);
        function push(value) {
            var text = "";
            if (typeof value === "string") text = value;
            else if (value && typeof value === "object") {
                text = value.query || value.q || value.phrase || value.text || value.label || "";
            }
            text = String(text == null ? "" : text).trim();
            if (!text) return;
            var key = text.toLowerCase();
            if (seen[key]) return;
            seen[key] = 1;
            out.push(text);
        }
        if (Array.isArray(input)) input.forEach(push);
        else if (input && typeof input === "object") {
            if (typeof input.query === "string" || typeof input.phrase === "string") push(input);
            else Object.keys(input).forEach(function (k) { push(input[k]); });
        } else push(input);
        return out;
    }

    function normalizeSub(raw, fallbackId) {
        if (!raw) return null;
        if (typeof raw === "string") {
            return { id: raw, label: raw, queries: [raw] };
        }
        var id = String(raw.id || raw.subId || raw.key || raw.slug || fallbackId || "");
        if (!id) return null;
        return {
            id: id,
            label: String(raw.label || raw.name || raw.title || id),
            queries: normalizeQueries(raw.queries || raw.categoryQueries || raw.defaultQueries || [])
        };
    }

    function normalizeCategory(raw, fallbackId) {
        if (!raw) return null;
        if (typeof raw === "string") {
            return { id: raw, label: raw, queries: [raw], subs: [] };
        }
        var id = String(raw.id || raw.categoryId || raw.key || raw.slug || fallbackId || "");
        if (!id) return null;
        var subsRaw = raw.subs || raw.subcategories || raw.subCategories || [];
        var subs = [];
        if (Array.isArray(subsRaw)) {
            subsRaw.forEach(function (sub, i) {
                var norm = normalizeSub(sub, id + "-sub-" + i);
                if (norm) subs.push(norm);
            });
        } else if (subsRaw && typeof subsRaw === "object") {
            Object.keys(subsRaw).forEach(function (key) {
                var value = subsRaw[key];
                var norm = normalizeSub(
                    typeof value === "object" && value ? Object.assign({ id: key }, value) : { id: key, label: key, queries: value },
                    key
                );
                if (norm) subs.push(norm);
            });
        }
        return {
            id: id,
            label: String(raw.label || raw.name || raw.title || raw.displayName || id),
            queries: normalizeQueries(raw.queries || raw.categoryQueries || raw.defaultQueries || []),
            subs: subs
        };
    }

    /* Categories from WGTaxonomy when it exposes a recognisable shape, else the
       built-in starter set. Never cached: taxonomy.js may load after us. */
    function categoryList() {
        var t = taxonomy();
        var raw = [];
        if (t) {
            if (typeof t.listCategories === "function") {
                try { raw = t.listCategories() || []; } catch (e) { raw = []; }
            } else if (typeof t.categories === "function") {
                try { raw = t.categories() || []; } catch (e) { raw = []; }
            } else if (Array.isArray(t.categories)) {
                raw = t.categories;
            } else if (Array.isArray(t.CATEGORIES)) {
                raw = t.CATEGORIES;
            } else if (t.categories && typeof t.categories === "object") {
                raw = Object.keys(t.categories).map(function (key) {
                    var value = t.categories[key];
                    if (value && typeof value === "object") {
                        return Object.assign({ id: key }, value);
                    }
                    return { id: key, label: String(value || key) };
                });
            }
        }
        var out = [];
        raw.forEach(function (item, i) {
            var norm = normalizeCategory(item, "cat-" + i);
            if (norm) out.push(norm);
        });
        return out.length ? out : DEFAULT_CATEGORIES.map(normalizeCategory);
    }

    function findCategory(categoryId) {
        var id = String(categoryId || "");
        if (!id) return null;
        var list = categoryList();
        for (var i = 0; i < list.length; i += 1) {
            if (list[i].id === id) return list[i];
        }
        return null;
    }

    function findSub(category, subId) {
        if (!category || !subId) return null;
        var subs = Array.isArray(category.subs) ? category.subs : [];
        for (var i = 0; i < subs.length; i += 1) {
            if (subs[i].id === subId) return subs[i];
        }
        return null;
    }

    /* WGTaxonomy may expose per-category queries several ways; try them all
       before falling back to our built-in starter queries. */
    function defaultQueriesFor(category, categoryId) {
        var t = taxonomy();
        var queries = [];
        if (t) {
            var source = t.categoryQueries;
            if (typeof source === "function") {
                try { queries = normalizeQueries(source(categoryId)); } catch (e) { queries = []; }
            } else if (source && typeof source === "object") {
                queries = normalizeQueries(source[categoryId]);
            }
            if (!queries.length && typeof t.queriesFor === "function") {
                try { queries = normalizeQueries(t.queriesFor(categoryId)); } catch (e) { queries = []; }
            }
        }
        if (!queries.length && category && Array.isArray(category.queries)) {
            queries = category.queries.slice();
        }
        if (!queries.length) {
            for (var i = 0; i < DEFAULT_CATEGORIES.length; i += 1) {
                if (DEFAULT_CATEGORIES[i].id === categoryId) {
                    queries = DEFAULT_CATEGORIES[i].queries.slice();
                    break;
                }
            }
        }
        return queries;
    }

    /* ------------------------------------------------------------------
       Persisted + in-memory state
       ------------------------------------------------------------------ */

    function createState() {
        return {
            selectedCategory: DEFAULT_CATEGORY_ID,
            selectedSub: null,
            customTopics: {},
            cache: {}
        };
    }

    var state = createState();
    var activeRange = null;
    var loadSeq = 0;

    function normalizeTopic(raw) {
        if (typeof raw === "string") {
            var text = raw.trim();
            return text ? { phrase: text, addedAt: 0 } : null;
        }
        if (!raw || typeof raw !== "object") return null;
        var phrase = typeof raw.phrase === "string" ? raw.phrase.trim() : "";
        if (!phrase) return null;
        var addedAt = typeof raw.addedAt === "number" ? raw.addedAt : 0;
        return { phrase: phrase, addedAt: addedAt };
    }

    /* Read `{ [categoryId]: [{phrase, addedAt}] }`; any corruption degrades to
       an empty topic map rather than throwing. Surviving entries are trimmed,
       deduped case-insensitively per category and capped at
       MAX_TOPICS_PER_CATEGORY so hand-edited/legacy storage cannot inflate
       state or the chip list. */
    function loadTopics(storage) {
        if (!storage || typeof storage.getItem !== "function") return {};
        var raw;
        try {
            raw = storage.getItem(TOPICS_STORAGE_KEY);
        } catch (e) {
            return {};
        }
        if (typeof raw !== "string" || !raw) return {};
        var parsed;
        try {
            parsed = JSON.parse(raw);
        } catch (e) {
            return {};
        }
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
        var out = {};
        Object.keys(parsed).forEach(function (categoryId) {
            var list = parsed[categoryId];
            if (!Array.isArray(list)) return;
            var clean = [];
            var seen = Object.create(null);
            list.forEach(function (item) {
                if (clean.length >= MAX_TOPICS_PER_CATEGORY) return;
                var topic = normalizeTopic(item);
                if (!topic) return;
                var key = topic.phrase.toLowerCase();
                if (seen[key]) return;
                seen[key] = 1;
                clean.push(topic);
            });
            if (clean.length) out[categoryId] = clean;
        });
        return out;
    }

    function saveTopics(stateRef, storage) {
        if (!storage || typeof storage.setItem !== "function") return false;
        var topics = stateRef && stateRef.customTopics && typeof stateRef.customTopics === "object"
            ? stateRef.customTopics
            : {};
        try {
            storage.setItem(TOPICS_STORAGE_KEY, JSON.stringify(topics));
            return true;
        } catch (e) {
            return false;
        }
    }

    function customListFor(stateRef, categoryId) {
        if (!stateRef) return [];
        if (!stateRef.customTopics || typeof stateRef.customTopics !== "object") {
            stateRef.customTopics = {};
        }
        if (!Array.isArray(stateRef.customTopics[categoryId])) {
            stateRef.customTopics[categoryId] = [];
        }
        return stateRef.customTopics[categoryId];
    }

    function addTopic(stateRef, categoryId, phrase, nowMs) {
        var cat = String(categoryId || "");
        if (!cat) return { ok: false, reason: "no-category" };
        var clean = typeof phrase === "string" ? phrase.trim() : "";
        if (!clean) return { ok: false, reason: "empty" };
        if (clean.length < 2) return { ok: false, reason: "too-short" };
        if (!stateRef) return { ok: false, reason: "no-state" };
        var list = customListFor(stateRef, cat);
        var lower = clean.toLowerCase();
        for (var i = 0; i < list.length; i += 1) {
            var existing = list[i] && list[i].phrase ? String(list[i].phrase).trim().toLowerCase() : "";
            if (existing === lower) return { ok: false, reason: "duplicate" };
        }
        if (list.length >= MAX_TOPICS_PER_CATEGORY) return { ok: false, reason: "limit" };
        list.push({
            phrase: clean,
            addedAt: typeof nowMs === "number" ? nowMs : Date.now()
        });
        return { ok: true, reason: "" };
    }

    function removeTopic(stateRef, categoryId, phrase) {
        var cat = String(categoryId || "");
        var clean = typeof phrase === "string" ? phrase.trim().toLowerCase() : "";
        if (!stateRef || !cat || !clean) return { ok: false, removed: 0 };
        if (!stateRef.customTopics || !Array.isArray(stateRef.customTopics[cat])) {
            return { ok: false, removed: 0 };
        }
        var list = stateRef.customTopics[cat];
        var removed = 0;
        for (var i = list.length - 1; i >= 0; i -= 1) {
            var current = list[i] && list[i].phrase ? String(list[i].phrase).trim().toLowerCase() : "";
            if (current === clean) {
                list.splice(i, 1);
                removed += 1;
            }
        }
        if (!list.length) delete stateRef.customTopics[cat];
        return { ok: removed > 0, removed: removed };
    }

    /* Query slate for one category: default queries then the user's custom
       topics, deduped case-insensitively on the trimmed phrase. A limit keeps
       one default query and gives the rest of the budget to custom topics, so
       a saved topic is still fetched on reload (it used to be cut off). */
    function slateFor(stateRef, categoryId, limit) {
        var seen = Object.create(null);
        function collect(target) {
            return function (value) {
                var text = String(value == null ? "" : value).trim();
                if (!text) return;
                var key = text.toLowerCase();
                if (seen[key]) return;
                seen[key] = 1;
                target.push(text);
            };
        }
        var defaults = [];
        var customs = [];
        var pushDefault = collect(defaults);
        var pushCustom = collect(customs);
        var cat = findCategory(categoryId);
        var sub = stateRef ? findSub(cat, stateRef.selectedSub) : null;
        if (sub) normalizeQueries(sub.queries).forEach(pushDefault);
        defaultQueriesFor(cat, categoryId).forEach(pushDefault);
        if (stateRef && stateRef.customTopics && Array.isArray(stateRef.customTopics[categoryId])) {
            stateRef.customTopics[categoryId].forEach(function (topic) {
                pushCustom(topic && topic.phrase);
            });
        }
        if (typeof limit === "number" && limit > 0) {
            var reserved = Math.min(customs.length, Math.max(0, limit - 1));
            return defaults.slice(0, Math.max(0, limit - reserved)).concat(customs.slice(0, reserved));
        }
        return defaults.concat(customs);
    }

    /* ------------------------------------------------------------------
       Pure fetch/merge helpers
       ------------------------------------------------------------------ */

    function normalizeRangeValue(range, keys) {
        if (!range || typeof range !== "object") return null;
        for (var i = 0; i < keys.length; i += 1) {
            var value = range[keys[i]];
            if (value !== undefined && value !== null && value !== "") return value;
        }
        return null;
    }

    function eraRangeBounds(range) {
        return {
            after: normalizeRangeValue(range, ["after", "published_after", "publishedAfter", "start", "from"]),
            before: normalizeRangeValue(range, ["before", "published_before", "publishedBefore", "end", "to"])
        };
    }

    function buildCollectBody(query, range) {
        var body = {
            source: "youtube",
            query: String(query == null ? "" : query),
            limit: COLLECT_LIMIT,
            days_back: 0,
            require_transcript: false,
            sort: "relevance"
        };
        if (!range) return body;
        // The scraper only understands YYYYMMDD, so every bound is normalized
        // (WGEraWindow.rangeFrom when loaded, toCompactStamp otherwise) and a
        // bound that does not normalize is dropped rather than sent raw.
        var bounds = eraRangeBounds(range);
        var era = eraWindow();
        var normalized = null;
        if (era && typeof era.rangeFrom === "function") {
            try { normalized = era.rangeFrom(bounds); } catch (e) { normalized = null; }
        }
        if (!normalized || typeof normalized !== "object") {
            normalized = {
                after: bounds.after === null ? null : toCompactStamp(bounds.after),
                before: bounds.before === null ? null : toCompactStamp(bounds.before)
            };
        }
        if (COMPACT_STAMP_RE.test(normalized.after)) body.published_after = normalized.after;
        if (COMPACT_STAMP_RE.test(normalized.before)) body.published_before = normalized.before;
        return body;
    }

    function videoKey(video) {
        if (!video || typeof video !== "object") return "";
        if (video.id !== undefined && video.id !== null && video.id !== "") {
            return "id:" + String(video.id);
        }
        return "fallback:" + String(video.title || "") + "|" + String(video.channelId || "");
    }

    function dedupeVideos(existing, incoming) {
        var out = [];
        var seen = Object.create(null);
        function collect(list) {
            if (!Array.isArray(list)) return;
            list.forEach(function (video) {
                if (!video || typeof video !== "object") return;
                var key = videoKey(video);
                if (!key || seen[key]) return;
                seen[key] = 1;
                out.push(video);
            });
        }
        collect(existing);
        collect(incoming);
        return out;
    }

    function mergeIntoSlate(stateRef, categoryId, videos, max) {
        if (!stateRef) return [];
        if (!stateRef.cache || typeof stateRef.cache !== "object") stateRef.cache = {};
        var cap = (typeof max === "number" && max > 0) ? max : DEFAULT_MERGE_MAX;
        var current = Array.isArray(stateRef.cache[categoryId]) ? stateRef.cache[categoryId] : [];
        var merged = dedupeVideos(current, videos).slice(0, cap);
        stateRef.cache[categoryId] = merged;
        return merged;
    }

    /* ------------------------------------------------------------------
       DOM helpers (all null-safe: tests boot element stubs)
       ------------------------------------------------------------------ */

    function makeNode(tag, className) {
        var d = doc();
        if (!d || typeof d.createElement !== "function") return null;
        var node;
        try { node = d.createElement(tag); } catch (e) { return null; }
        if (!node) return null;
        if (className) node.className = className;
        return node;
    }

    function clearNode(node) {
        if (!node) return;
        while (node.firstChild) {
            try { node.removeChild(node.firstChild); } catch (e) { break; }
        }
        if (typeof node.textContent === "string") node.textContent = "";
    }

    function setText(node, text) {
        if (!node) return;
        node.textContent = String(text == null ? "" : text);
    }

    function setHidden(node, hidden) {
        if (!node) return;
        node.hidden = !!hidden;
        if (hidden && node.setAttribute) node.setAttribute("hidden", "hidden");
        else if (!hidden && node.removeAttribute) node.removeAttribute("hidden");
    }

    function closestWithAttr(node, attr) {
        var current = node;
        var hops = 0;
        while (current && hops < 12) {
            if (typeof current.getAttribute === "function") {
                var value = current.getAttribute(attr);
                if (value !== null && value !== undefined) {
                    return { node: current, value: String(value) };
                }
            }
            current = current.parentElement || current.parentNode || null;
            hops += 1;
        }
        return null;
    }

    function thumbnailFor(video) {
        if (!video) return "";
        return video.thumbnail || video.thumbnailUrl || video.thumbnailURL ||
            (video.id ? "https://i.ytimg.com/vi/" + encodeURIComponent(video.id) + "/mqdefault.jpg" : "");
    }

    /* A card via app.js's createVideoCard when it is loaded, else a minimal
       thumbnail + title card drawn with textContent (never unescaped HTML). */
    function videoCardNode(video) {
        var factory = appGlobal("createVideoCard");
        if (factory) {
            try {
                var made = factory(video);
                if (made) return made;
            } catch (e) { /* fall back to the minimal card */ }
        }
        var d = doc();
        if (!d) return null;
        var card = makeNode("div", "discover-card-min");
        if (!card) return null;
        var thumb = makeNode("img", "discover-card-thumb");
        if (thumb) {
            var src = thumbnailFor(video);
            if (typeof thumb.setAttribute === "function") {
                thumb.setAttribute("src", src);
                thumb.setAttribute("alt", "");
                thumb.setAttribute("loading", "lazy");
            } else {
                thumb.src = src;
            }
            card.appendChild(thumb);
        }
        var title = makeNode("div", "discover-card-title");
        setText(title, video && video.title ? video.title : "");
        if (title) card.appendChild(title);
        if (video && video.discoveryTopic) {
            var topic = makeNode("div", "discover-card-topic");
            setText(topic, video.discoveryTopic);
            if (topic) card.appendChild(topic);
        }
        var player = appGlobal("playVideo");
        if (player && typeof card.addEventListener === "function") {
            card.addEventListener("click", function () {
                try { player(video); } catch (e) { /* playback is best-effort */ }
            });
        }
        return card;
    }

    var skeletonNodes = [];

    function clearSkeletons(grid) {
        if (!grid) { skeletonNodes = []; return; }
        skeletonNodes.forEach(function (node) {
            try { grid.removeChild(node); } catch (e) { /* already gone */ }
        });
        skeletonNodes = [];
    }

    function showSkeleton(grid) {
        clearSkeletons(grid);
        if (!grid) return;
        var d = doc();
        if (!d) return;
        for (var i = 0; i < SKELETON_COUNT; i += 1) {
            var bone = makeNode("div", "discover-skeleton");
            if (!bone) break;
            bone.setAttribute && bone.setAttribute("aria-hidden", "true");
            grid.appendChild(bone);
            skeletonNodes.push(bone);
        }
    }

    function showEmptyMessage(grid, message) {
        if (!grid) return null;
        var box = makeNode("div", "discover-empty");
        if (!box) return null;
        setText(box, message);
        grid.appendChild(box);
        return box;
    }

    function gridHasCards(grid) {
        if (!grid) return false;
        var count = 0;
        var children = grid.children && typeof grid.children.length === "number" ? grid.children : [];
        for (var i = 0; i < children.length; i += 1) {
            var child = children[i];
            if (!child) continue;
            if (child.className && String(child.className).indexOf("discover-empty") !== -1) continue;
            if (child.className && String(child.className).indexOf("discover-skeleton") !== -1) continue;
            count += 1;
        }
        return count > 0;
    }

    function appendVideos(grid, videos, prepend) {
        if (!grid || !Array.isArray(videos) || !videos.length) return 0;
        var d = doc();
        var fragment = d && typeof d.createDocumentFragment === "function" ? d.createDocumentFragment() : null;
        var appended = 0;
        videos.forEach(function (video) {
            var node = videoCardNode(video);
            if (!node) return;
            appended += 1;
            if (fragment) fragment.appendChild(node);
            else grid.appendChild(node);
        });
        if (!appended) return 0;
        if (fragment) {
            if (prepend && grid.insertBefore && grid.firstChild) {
                try { grid.insertBefore(fragment, grid.firstChild); } catch (e) { grid.appendChild(fragment); }
            } else {
                grid.appendChild(fragment);
            }
        }
        return appended;
    }

    /* ------------------------------------------------------------------
       Fetch layer: session cache (120 s TTL) + in-flight coalescing
       ------------------------------------------------------------------ */

    var responseCache = new Map();
    var inFlight = new Map();

    function resetFetchCache() {
        responseCache = new Map();
        inFlight = new Map();
    }

    /* Epoch ms like every other collector call site, null when the item
       carries no parseable date. */
    function publishedMs(value) {
        if (typeof value === "number") return isFinite(value) ? value : null;
        if (typeof value !== "string" || !value) return null;
        var time = Date.parse(value);
        return isFinite(time) ? time : null;
    }

    function mapItem(item, query) {
        if (!item || !item.video_id) return null;
        return {
            id: item.video_id,
            title: item.title || "",
            channelName: item.channel || "",
            channelId: item.channel_id || "",
            published: publishedMs(item.published_at),
            duration: item.duration_secs,
            viewCount: item.view_count,
            discoveryTopic: query,
            isDiscover: true
        };
    }

    function extractItems(data) {
        if (!data) return [];
        if (Array.isArray(data.items)) return data.items;
        if (Array.isArray(data.videos)) return data.videos;
        return [];
    }

    /* Resolves the item list on success and null on any failure (no fetch,
       non-2xx, network error, timeout/abort, unreadable body), so callers can
       tell "the scraper found nothing" from "the request never worked". */
    async function requestCollect(body) {
        if (typeof fetch !== "function") return null;
        var controller = typeof AbortController !== "undefined" ? new AbortController() : null;
        var timer = null;
        if (controller && typeof setTimeout === "function") {
            timer = setTimeout(function () {
                try { controller.abort(); } catch (e) { /* already settled */ }
            }, FETCH_TIMEOUT_MS);
        }
        try {
            var options = {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(body)
            };
            if (controller) options.signal = controller.signal;
            var resp = await fetch("/scraper/collect", options);
            if (!resp || !resp.ok) return null;
            if (typeof resp.json !== "function") return null;
            var data = await resp.json();
            if (!data || typeof data !== "object") return null;
            return extractItems(data);
        } catch (e) {
            return null;
        } finally {
            clearTimeout(timer);
        }
    }

    /* Drop expired entries, then the oldest ones until there is room for one
       more (Map iterates in insertion order). */
    function cacheStore(key, videos) {
        var now = Date.now();
        responseCache.delete(key);
        responseCache.forEach(function (entry, entryKey) {
            if ((now - entry.at) >= CACHE_TTL_MS) responseCache.delete(entryKey);
        });
        var keys = responseCache.keys();
        while (responseCache.size >= CACHE_MAX_ENTRIES) {
            responseCache.delete(keys.next().value);
        }
        responseCache.set(key, { at: now, videos: videos });
    }

    /* Resolves the mapped videos; rejects when the request failed, timed out
       or was aborted. Only successful responses are cached. */
    function fetchVideosForQuery(body) {
        var key = JSON.stringify(body);
        var now = Date.now();
        var hit = responseCache.get(key);
        if (hit && (now - hit.at) < CACHE_TTL_MS) {
            return Promise.resolve(hit.videos);
        }
        if (inFlight.has(key)) return inFlight.get(key);
        var query = body && body.query ? String(body.query) : "";
        var promise = requestCollect(body).then(function (items) {
            if (!Array.isArray(items)) throw new Error("discover collect failed");
            var videos = [];
            items.forEach(function (item) {
                var video = mapItem(item, query);
                if (video) videos.push(video);
            });
            cacheStore(key, videos);
            return videos;
        });
        promise.then(function () { inFlight.delete(key); }, function () { inFlight.delete(key); });
        inFlight.set(key, promise);
        return promise;
    }

    function pad2(n) {
        return n < 10 ? "0" + n : String(n);
    }

    function toCompactStamp(value) {
        if (typeof value === "string" && COMPACT_STAMP_RE.test(value)) return value;
        var time = typeof value === "number" ? value : Date.parse(value);
        if (!isFinite(time)) return null;
        var date = new Date(time);
        return String(date.getUTCFullYear()) + pad2(date.getUTCMonth() + 1) + pad2(date.getUTCDate());
    }

    function eraMatches(video, range) {
        if (!range) return true;
        var era = eraWindow();
        if (era && typeof era.matches === "function") {
            try { return !!era.matches(video ? video.published : null, range); } catch (e) { return true; }
        }
        var bounds = eraRangeBounds(range);
        if (bounds.after === null && bounds.before === null) return true;
        var stamp = toCompactStamp(video ? video.published : null);
        if (!stamp) return true;
        var after = toCompactStamp(bounds.after);
        var before = toCompactStamp(bounds.before);
        if (after && stamp < after) return false;
        if (before && stamp > before) return false;
        return true;
    }

    /* ------------------------------------------------------------------
       Chrome rendering
       ------------------------------------------------------------------ */

    function renderCategoryRail() {
        var host = elById("discover-cat-rail");
        if (!host) return;
        clearNode(host);
        categoryList().forEach(function (category) {
            var tile = makeNode("button", "discover-cat-tile");
            if (!tile) return;
            tile.type = "button";
            if (category.id === state.selectedCategory) {
                tile.className = "discover-cat-tile active";
            }
            if (tile.setAttribute) tile.setAttribute("data-cat", category.id);
            setText(tile, category.label);
            host.appendChild(tile);
        });
    }

    function renderSubChips() {
        var host = elById("discover-sub-chips");
        if (!host) return;
        clearNode(host);
        var category = findCategory(state.selectedCategory);
        var subs = category && Array.isArray(category.subs) ? category.subs : [];
        if (!subs.length) { setHidden(host, true); return; }
        setHidden(host, false);
        var all = makeNode("button", "discover-chip");
        if (!all) return;
        all.type = "button";
        all.className = "discover-chip" + (state.selectedSub ? "" : " active");
        if (all.setAttribute) all.setAttribute("data-sub", "");
        setText(all, "All");
        host.appendChild(all);
        subs.forEach(function (sub) {
            var chip = makeNode("button", "discover-chip");
            if (!chip) return;
            chip.type = "button";
            chip.className = "discover-chip" + (state.selectedSub === sub.id ? " active" : "");
            if (chip.setAttribute) chip.setAttribute("data-sub", sub.id);
            setText(chip, sub.label || sub.id);
            host.appendChild(chip);
        });
    }

    function renderCustomChips() {
        var host = elById("discover-custom-chips");
        if (!host) return;
        clearNode(host);
        var list = state.customTopics && Array.isArray(state.customTopics[state.selectedCategory])
            ? state.customTopics[state.selectedCategory]
            : [];
        list.forEach(function (topic) {
            var chip = makeNode("span", "discover-chip discover-custom-chip");
            if (!chip) return;
            var label = makeNode("span", "discover-chip-label");
            setText(label, topic.phrase);
            if (label) chip.appendChild(label);
            var remove = makeNode("button", "discover-chip-remove");
            if (remove) {
                remove.type = "button";
                if (remove.setAttribute) {
                    remove.setAttribute("data-remove-topic", topic.phrase);
                    remove.setAttribute("aria-label", "Remove " + topic.phrase);
                }
                setText(remove, "×");
                chip.appendChild(remove);
            }
            host.appendChild(chip);
        });
    }

    /* ------------------------------------------------------------------
       Category loading
       ------------------------------------------------------------------ */

    function statusNode() {
        return elById("discover-topic-status");
    }

    function setStatus(message) {
        setText(statusNode(), message);
    }

    function prependFreshVideos(categoryId, videos) {
        // The grid shows state.selectedCategory; never draw another one into it.
        if (state.selectedCategory !== categoryId) return [];
        var grid = elById("discover-grid");
        var existing = state.cache && Array.isArray(state.cache[categoryId]) ? state.cache[categoryId] : [];
        var seen = Object.create(null);
        existing.forEach(function (video) {
            var key = videoKey(video);
            if (key) seen[key] = 1;
        });
        var fresh = [];
        (Array.isArray(videos) ? videos : []).forEach(function (video) {
            if (!video) return;
            var key = videoKey(video);
            if (!key || seen[key]) return;
            if (!eraMatches(video, activeRange)) return;
            seen[key] = 1;
            fresh.push(video);
        });
        if (grid && fresh.length) appendVideos(grid, fresh, true);
        return fresh;
    }

    /* Fetch one category slate: at most three parallel queries, rendered
       incrementally as each response lands (no full-grid rebuild). */
    function loadCategory(categoryId, subId, opts) {
        var options = opts || {};
        var categoryChanged = Boolean(categoryId) && categoryId !== state.selectedCategory;
        if (categoryId) state.selectedCategory = categoryId;
        if (subId !== undefined) state.selectedSub = subId ? subId : null;
        else if (categoryChanged) state.selectedSub = null;
        var catId = state.selectedCategory;
        var grid = elById("discover-grid");
        var seq = ++loadSeq;
        var queries = slateFor(state, catId, MAX_FETCHES_PER_SLATE);

        clearSkeletons(grid);
        if (grid) {
            clearNode(grid);
            if (queries.length) showSkeleton(grid);
        }
        if (!queries.length) {
            showEmptyMessage(grid, options.emptyMessage || "No topics for this category yet. Add one above.");
            return Promise.resolve([]);
        }

        var rendered = Object.create(null);
        var collected = [];
        var skeletonVisible = true;
        var failed = 0;

        var tasks = queries.map(function (query) {
            var body = buildCollectBody(query, activeRange);
            return fetchVideosForQuery(body).then(function (videos) {
                if (seq !== loadSeq) return [];
                if (skeletonVisible) {
                    clearSkeletons(grid);
                    skeletonVisible = false;
                }
                var fresh = [];
                (videos || []).forEach(function (video) {
                    if (!video || !eraMatches(video, activeRange)) return;
                    var key = videoKey(video);
                    if (!key || rendered[key]) return;
                    rendered[key] = 1;
                    fresh.push(video);
                });
                if (fresh.length && grid) appendVideos(grid, fresh, false);
                fresh.forEach(function (video) { collected.push(video); });
                mergeIntoSlate(state, catId, videos || []);
                return fresh;
            }).catch(function () {
                failed += 1;
                return [];
            });
        });

        return Promise.all(tasks).then(function () {
            if (seq !== loadSeq) return collected;
            clearSkeletons(grid);
            if (!collected.length || !gridHasCards(grid)) {
                showEmptyMessage(grid, failed === queries.length
                    ? "Could not load this category. Try again in a moment."
                    : (options.emptyMessage || "Nothing new for this category yet."));
            }
            return collected;
        });
    }

    /* ------------------------------------------------------------------
       Custom topics
       ------------------------------------------------------------------ */

    var REASON_TEXT = {
        empty: "Type a topic first.",
        "too-short": "Topics need at least two characters.",
        duplicate: "That topic is already in this category.",
        limit: "This category is full (" + MAX_TOPICS_PER_CATEGORY + " topics).",
        "no-category": "Pick a category first.",
        "no-state": "Discover is not ready yet."
    };

    function addCustomTopic(phrase) {
        var catId = state.selectedCategory;
        var result = addTopic(state, catId, phrase, Date.now());
        if (!result.ok) {
            setStatus(REASON_TEXT[result.reason] || "Could not add that topic.");
            return Promise.resolve(result);
        }
        var clean = String(phrase).trim();
        var storage = storageSafe();
        saveTopics(state, storage);
        renderCustomChips();
        var input = elById("discover-topic-input");
        if (input) input.value = "";
        setStatus("Added \u201c" + clean + "\u201d \u00b7 fetching\u2026");
        var body = buildCollectBody(clean, activeRange);
        var seq = loadSeq;
        // Stale once the grid was reloaded or the category changed underneath
        // this request: the response then belongs to a slate no longer shown.
        var isStale = function () {
            return seq !== loadSeq || state.selectedCategory !== catId;
        };
        var staleResult = { ok: true, reason: "", videos: [] };
        return fetchVideosForQuery(body).then(function (videos) {
            if (isStale()) return staleResult;
            var fresh = prependFreshVideos(catId, videos || []);
            mergeIntoSlate(state, catId, videos || []);
            if (fresh.length) {
                setStatus("Added \u201c" + clean + "\u201d \u00b7 " + fresh.length +
                    (fresh.length === 1 ? " video" : " videos") + " queued");
            } else {
                setStatus("Added \u201c" + clean + "\u201d \u00b7 no new videos found yet");
            }
            return { ok: true, reason: "", videos: fresh };
        }).catch(function () {
            if (isStale()) return staleResult;
            setStatus("Added \u201c" + clean + "\u201d \u00b7 fetch failed, try again later");
            return { ok: true, reason: "", videos: [] };
        });
    }

    /* ------------------------------------------------------------------
       Delegated events + public entry points
       ------------------------------------------------------------------ */

    function handleClick(event) {
        var target = event && event.target;
        if (!target) return;

        var removeHit = closestWithAttr(target, "data-remove-topic");
        if (removeHit) {
            removeTopic(state, state.selectedCategory, removeHit.value);
            saveTopics(state, storageSafe());
            renderCustomChips();
            setStatus("Removed \u201c" + removeHit.value + "\u201d.");
            return;
        }

        var addHit = closestWithAttr(target, "data-add-topic");
        if (!addHit && target && target.id === "discover-topic-add") {
            addHit = { node: target, value: "1" };
        }
        if (addHit) {
            var button = addHit.node;
            // Inside a form the submit handler owns Enter/click; outside it,
            // the click handler must run the add itself.
            if (button && button.type === "submit" && button.form) return;
            var input = elById("discover-topic-input");
            var phrase = input && typeof input.value === "string" ? input.value : "";
            if (!String(phrase).trim()) {
                setStatus(REASON_TEXT.empty);
                return;
            }
            addCustomTopic(phrase);
            return;
        }

        var categoryHit = closestWithAttr(target, "data-cat");
        if (categoryHit && categoryHit.value) {
            state.selectedCategory = categoryHit.value;
            state.selectedSub = null;
            render();
            return;
        }

        var subHit = closestWithAttr(target, "data-sub");
        if (subHit) {
            state.selectedSub = subHit.value ? subHit.value : null;
            renderSubChips();
            loadCategory(state.selectedCategory, state.selectedSub, {});
        }
    }

    function handleSubmit(event) {
        if (event && typeof event.preventDefault === "function") event.preventDefault();
        var input = elById("discover-topic-input");
        var phrase = input && typeof input.value === "string" ? input.value : "";
        if (!String(phrase).trim()) {
            setStatus(REASON_TEXT.empty);
            return;
        }
        addCustomTopic(phrase);
    }

    function loadPersistedTopics() {
        var storage = storageSafe();
        if (!storage) return;
        var topics = loadTopics(storage);
        if (Object.keys(topics).length) state.customTopics = topics;
    }

    /* Detach the delegated listeners from whichever element mount() bound. */
    function unbindMount() {
        var mounted = root.__wgDiscoverMount;
        root.__wgDiscoverMount = null;
        if (!mounted) return;
        if (mounted.controller) {
            try { mounted.controller.abort(); } catch (e) { /* already aborted */ }
        } else if (mounted.el && typeof mounted.el.removeEventListener === "function") {
            mounted.el.removeEventListener("click", handleClick);
            mounted.el.removeEventListener("submit", handleSubmit);
        }
    }

    function mount() {
        var container = elById("discover-feed-container");
        if (!container || typeof container.addEventListener !== "function") return false;
        var mounted = root.__wgDiscoverMount;
        if (mounted && mounted.el === container) return false;
        unbindMount(); // the recorded element was replaced: move the listeners
        var controller = typeof AbortController !== "undefined" ? new AbortController() : null;
        var listenerOptions = controller ? { signal: controller.signal } : undefined;
        container.addEventListener("click", handleClick, listenerOptions);
        container.addEventListener("submit", handleSubmit, listenerOptions);
        root.__wgDiscoverMount = { el: container, controller: controller };
        loadPersistedTopics();
        loadSeq += 1; // cancel any in-flight render from a previous mount
        renderCategoryRail();
        renderSubChips();
        renderCustomChips();
        return true;
    }

    function render() {
        renderCategoryRail();
        renderSubChips();
        renderCustomChips();
        return loadCategory(state.selectedCategory, state.selectedSub, {});
    }

    function setEraRange(range) {
        activeRange = range || null;
        if (!elById("discover-feed-container")) return Promise.resolve([]);
        return loadCategory(state.selectedCategory, state.selectedSub, {});
    }

    function currentCategory() {
        return state.selectedCategory;
    }

    function currentSub() {
        return state.selectedSub;
    }

    function resetState() {
        state = createState();
        activeRange = null;
        loadSeq += 1;
        skeletonNodes = [];
        resetFetchCache();
        unbindMount();
        return state;
    }




    var WGDiscover = {
        createState: createState,
        loadTopics: loadTopics,
        saveTopics: saveTopics,
        addTopic: addTopic,
        removeTopic: removeTopic,
        slateFor: slateFor,
        buildCollectBody: buildCollectBody,
        dedupeVideos: dedupeVideos,
        mergeIntoSlate: mergeIntoSlate,
        mount: mount,
        render: render,
        loadCategory: loadCategory,
        setEraRange: setEraRange,
        addCustomTopic: addCustomTopic,
        currentCategory: currentCategory,
        currentSub: currentSub,
        categories: categoryList,
        resetState: resetState
    };

    Object.defineProperty(WGDiscover, "state", {
        get: function () { return state; },
        enumerable: true
    });

    root.WGDiscover = WGDiscover;
}(typeof window !== "undefined" ? window : (typeof globalThis !== "undefined" ? globalThis : this)));
