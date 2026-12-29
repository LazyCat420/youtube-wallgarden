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
    var DEFAULT_MERGE_MAX = 72;
    var COLLECT_LIMIT = 18;
    var MIN_INITIAL_VIDEOS = 12;
    var FETCH_TIMEOUT_MS = 30000;
    var SKELETON_COUNT = 6;
    var DEFAULT_CATEGORY_ID = "music-videos";
    var TOPICS_STORAGE_KEY = "wg_discover_topics_v1";
    var CUSTOM_CATS_STORAGE_KEY = "wg_discover_custom_cats_v1";
    var BOOSTED_STORAGE_KEY = "wg_discover_boosted_v1";

    /* Category chrome when WGTaxonomy is missing or unhelpful. Keep the ids
       stable: the integration layer may link straight to e.g. "music-videos". */
    var DEFAULT_CATEGORIES = [
        { id: "music-videos", label: "Music Videos", queries: ["official music video", "new music video", "live performance"] },
        { id: "gaming", label: "Gaming", queries: ["gameplay", "game trailer", "gaming highlights"] },
        { id: "technology", label: "Technology", queries: ["tech review", "gadget review", "programming tutorial"] },
        { id: "news", label: "News", queries: ["news report", "breaking news", "explained"] },
        { id: "comedy", label: "Comedy", queries: ["stand up comedy", "sketch comedy", "funny compilation"] },
        { id: "documentaries", label: "Documentaries", queries: ["documentary", "mini documentary", "nature documentary"] },
        { id: "learning", label: "Learning", queries: ["explained", "how it works", "lecture"] }
    ];

    function globalScope() { return root || {}; }
    function taxonomy() { return globalScope().WGTaxonomy || null; }
    function eraWindow() { return globalScope().WGEraWindow || null; }
    function personalizer() { return globalScope().WGDiscoverPersonalize || null; }
    function qualityModule() { return globalScope().WGQuality || null; }
    function trustModule() { return globalScope().WGChannelTrust || null; }

    function storageKey(baseKey) {
        var getProfileKey = appFunction("getProfileKey");
        if (getProfileKey) { try { return getProfileKey(baseKey); } catch (e) { /* fallback */ } }
        return baseKey;
    }

    function feedHomeDiscovery(payload) {
        var hook = appFunction("wgFeedDiscoverSignal");
        if (!hook) return null;
        try { return hook(payload); } catch (e) { return null; }
    }

    function profileSignals() {
        var hook = appFunction("wgGetDiscoverySignals");
        if (!hook) return null;
        try { return hook(); } catch (e) { return null; }
    }

    function appFunction(name) {
        var candidate = globalScope()[name];
        return typeof candidate === "function" ? candidate : null;
    }

    function currentDocument() { return typeof document !== "undefined" ? document : null; }

    function elById(id) {
        var page = currentDocument();
        if (!page || typeof page.getElementById !== "function") return null;
        try { return page.getElementById(id) || null; } catch (e) { return null; }
    }

    function storageSafe() {
        try { return typeof localStorage !== "undefined" ? localStorage : null; } catch (e) { return null; }
    }

    /* Normalize whatever a taxonomy/era module hands us: a string, an object
       {query|q|phrase|text|label}, or an array of either. */
    function normalizeQueries(input) {
        var queries = [];
        var seen = Object.create(null);
        function addQuery(value) {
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
            queries.push(text);
        }
        if (Array.isArray(input)) input.forEach(addQuery);
        else if (input && typeof input === "object") {
            if (typeof input.query === "string" || typeof input.phrase === "string") addQuery(input);
            else Object.keys(input).forEach(function (key) { addQuery(input[key]); });
        } else addQuery(input);
        return queries;
    }

    function normalizeRawQueries(raw) {
        return normalizeQueries(raw.queries || raw.categoryQueries || raw.defaultQueries || []);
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
            queries: normalizeRawQueries(raw)
        };
    }

    function normalizeCategory(raw, fallbackId) {
        if (!raw) return null;
        if (typeof raw === "string") {
            return { id: raw, label: raw, queries: [raw], subs: [] };
        }
        var id = String(raw.id || raw.categoryId || raw.key || raw.slug || fallbackId || "");
        if (!id) return null;
        var rawSubs = raw.subs || raw.subcategories || raw.subCategories || [];
        var subs = [];
        if (Array.isArray(rawSubs)) {
            rawSubs.forEach(function (rawSub, i) {
                var sub = normalizeSub(rawSub, id + "-sub-" + i);
                if (sub) subs.push(sub);
            });
        } else if (rawSubs && typeof rawSubs === "object") {
            Object.keys(rawSubs).forEach(function (key) {
                var value = rawSubs[key];
                var sub = normalizeSub(
                    typeof value === "object" && value ? Object.assign({ id: key }, value) : { id: key, label: key, queries: value },
                    key
                );
                if (sub) subs.push(sub);
            });
        }
        return {
            id: id,
            label: String(raw.label || raw.name || raw.title || raw.displayName || id),
            icon: typeof raw.icon === "string" ? raw.icon : "",
            blurb: typeof raw.blurb === "string" ? raw.blurb : "",
            custom: !!raw.custom,
            queries: normalizeRawQueries(raw),
            subs: subs
        };
    }

    /* Categories from WGTaxonomy when it exposes a recognisable shape, else the
       built-in starter set, plus any profile-scoped user-created categories. */
    function categoryList() {
        var taxonomyModule = taxonomy();
        var rawCategories = [];
        if (taxonomyModule) {
            if (typeof taxonomyModule.listCategories === "function") {
                try { rawCategories = taxonomyModule.listCategories() || []; } catch (e) { rawCategories = []; }
            } else if (typeof taxonomyModule.categories === "function") {
                try { rawCategories = taxonomyModule.categories() || []; } catch (e) { rawCategories = []; }
            } else if (Array.isArray(taxonomyModule.categories)) {
                rawCategories = taxonomyModule.categories;
            } else if (Array.isArray(taxonomyModule.CATEGORIES)) {
                rawCategories = taxonomyModule.CATEGORIES;
            } else if (taxonomyModule.categories && typeof taxonomyModule.categories === "object") {
                rawCategories = Object.keys(taxonomyModule.categories).map(function (key) {
                    var value = taxonomyModule.categories[key];
                    return (value && typeof value === "object") ? Object.assign({ id: key }, value) : { id: key, label: String(value || key) };
                });
            }
        }
        var categories = rawCategories.map(function (c, i) { return normalizeCategory(c, "cat-" + i); }).filter(Boolean);
        var base = categories.length ? categories : DEFAULT_CATEGORIES.map(normalizeCategory);
        var customs = state && Array.isArray(customCategories) ? customCategories : [];
        var dynamics = Array.isArray(dynamicClusterCategories) ? dynamicClusterCategories : [];
        if (!customs.length && !dynamics.length) return base;
        var seen = Object.create(null);
        base.forEach(function (c) { seen[c.id] = 1; });
        var merged = base.slice();
        dynamics.forEach(function (rawDyn, idx) {
            var norm = normalizeCategory(rawDyn, "cluster-" + idx);
            if (norm && !seen[norm.id]) { norm.dynamic = true; seen[norm.id] = 1; merged.push(norm); }
        });
        customs.forEach(function (rawCustom, idx) {
            var norm = normalizeCategory(Object.assign({ custom: true }, rawCustom), "custom-" + idx);
            if (norm && !seen[norm.id]) { seen[norm.id] = 1; merged.push(norm); }
        });
        return merged;
    }

    function findCategory(categoryId) {
        var id = String(categoryId || "");
        return id ? (categoryList().find(function (c) { return c.id === id; }) || null) : null;
    }

    function findSub(category, subId) {
        if (!category || !subId || !Array.isArray(category.subs)) return null;
        return category.subs.find(function (s) { return s.id === subId; }) || null;
    }

    /* WGTaxonomy may expose per-category queries several ways; try them all
       before falling back to our built-in starter queries. */
    function defaultQueriesFor(category, categoryId) {
        var taxonomyModule = taxonomy();
        var queries = [];
        if (taxonomyModule) {
            var categoryQueries = taxonomyModule.categoryQueries;
            if (typeof categoryQueries === "function") {
                try { queries = normalizeQueries(categoryQueries(categoryId)); } catch (e) { queries = []; }
            } else if (categoryQueries && typeof categoryQueries === "object") {
                queries = normalizeQueries(categoryQueries[categoryId]);
            }
            if (!queries.length && typeof taxonomyModule.queriesFor === "function") {
                try { queries = normalizeQueries(taxonomyModule.queriesFor(categoryId)); } catch (e) { queries = []; }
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
        return { selectedCategory: DEFAULT_CATEGORY_ID, selectedSub: null, customTopics: {}, cache: {} };
    }

    function createEmptyPaging() {
        return { queries: [], cursor: 0, page: 0, pageCursor: 0, retryQueue: [], seenKeys: Object.create(null), loadingMore: false };
    }

    var state = createState();
    var activeRange = null;
    var activeSearchQuery = "";
    var customCategories = [];
    var dynamicClusterCategories = [];
    var rankedSubsByCategory = Object.create(null);
    var boostedMap = {};
    var loadSeq = 0;
    var activePaging = createEmptyPaging();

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

    /* Case-insensitive identity of a stored topic, "" when it has no phrase. */
    function topicKey(topic) {
        return topic && topic.phrase ? String(topic.phrase).trim().toLowerCase() : "";
    }

    /* Read `{ [categoryId]: [{phrase, addedAt}] }`; any corruption degrades to
       an empty topic map rather than throwing. Surviving entries are trimmed,
       deduped case-insensitively per category and capped at
       MAX_TOPICS_PER_CATEGORY so hand-edited/legacy storage cannot inflate
       state or the chip list. */
    function loadTopics(storage) {
        if (!storage || typeof storage.getItem !== "function") return {};
        var storedJson;
        try {
            var key = storageKey(TOPICS_STORAGE_KEY);
            storedJson = storage.getItem(key);
            // Migrate legacy unscoped key ONLY into the default profile (never leak into other profiles).
            if (!storedJson && key === "wallgarden_default_" + TOPICS_STORAGE_KEY) {
                storedJson = storage.getItem(TOPICS_STORAGE_KEY);
                if (storedJson && typeof storage.setItem === "function") {
                    try { storage.setItem(key, storedJson); } catch (e) { /* best-effort */ }
                }
            }
        } catch (e) {
            return {};
        }
        if (typeof storedJson !== "string" || !storedJson) return {};
        var parsed;
        try {
            parsed = JSON.parse(storedJson);
        } catch (e) {
            return {};
        }
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
        var topicsByCategory = {};
        Object.keys(parsed).forEach(function (categoryId) {
            var storedTopics = parsed[categoryId];
            if (!Array.isArray(storedTopics)) return;
            var cleanTopics = [];
            var seen = Object.create(null);
            storedTopics.forEach(function (storedTopic) {
                if (cleanTopics.length >= MAX_TOPICS_PER_CATEGORY) return;
                var topic = normalizeTopic(storedTopic);
                if (!topic) return;
                var key = topicKey(topic);
                if (seen[key]) return;
                seen[key] = 1;
                cleanTopics.push(topic);
            });
            if (cleanTopics.length) topicsByCategory[categoryId] = cleanTopics;
        });
        return topicsByCategory;
    }

    function saveTopics(stateRef, storage) {
        if (!storage || typeof storage.setItem !== "function") return false;
        var topics = stateRef && stateRef.customTopics && typeof stateRef.customTopics === "object"
            ? stateRef.customTopics
            : {};
        try {
            storage.setItem(storageKey(TOPICS_STORAGE_KEY), JSON.stringify(topics));
            return true;
        } catch (e) {
            return false;
        }
    }

    function ensureCustomTopicList(stateRef, categoryId) {
        if (!stateRef.customTopics || typeof stateRef.customTopics !== "object") {
            stateRef.customTopics = {};
        }
        if (!Array.isArray(stateRef.customTopics[categoryId])) {
            stateRef.customTopics[categoryId] = [];
        }
        return stateRef.customTopics[categoryId];
    }

    function addTopic(stateRef, categoryId, phrase, nowMs) {
        var catId = String(categoryId || "");
        if (!catId) return { ok: false, reason: "no-category" };
        var cleanPhrase = typeof phrase === "string" ? phrase.trim() : "";
        if (!cleanPhrase) return { ok: false, reason: "empty" };
        if (cleanPhrase.length < 2) return { ok: false, reason: "too-short" };
        if (!stateRef) return { ok: false, reason: "no-state" };
        var topics = ensureCustomTopicList(stateRef, catId);
        var newKey = cleanPhrase.toLowerCase();
        for (var i = 0; i < topics.length; i += 1) {
            if (topicKey(topics[i]) === newKey) return { ok: false, reason: "duplicate" };
        }
        if (topics.length >= MAX_TOPICS_PER_CATEGORY) return { ok: false, reason: "limit" };
        topics.push({
            phrase: cleanPhrase,
            addedAt: typeof nowMs === "number" ? nowMs : Date.now()
        });
        return { ok: true, reason: "" };
    }

    function removeTopic(stateRef, categoryId, phrase) {
        var catId = String(categoryId || "");
        var removeKey = typeof phrase === "string" ? phrase.trim().toLowerCase() : "";
        if (!stateRef || !catId || !removeKey) return { ok: false, removed: 0 };
        if (!stateRef.customTopics || !Array.isArray(stateRef.customTopics[catId])) {
            return { ok: false, removed: 0 };
        }
        var topics = stateRef.customTopics[catId];
        var removed = 0;
        for (var i = topics.length - 1; i >= 0; i -= 1) {
            if (topicKey(topics[i]) === removeKey) {
                topics.splice(i, 1);
                removed += 1;
            }
        }
        if (!topics.length) delete stateRef.customTopics[catId];
        return { ok: removed > 0, removed: removed };
    }

    /* Query slate for one category: default queries then the user's custom
       topics, deduped case-insensitively on the trimmed phrase. A limit keeps
       one default query and gives the rest of the budget to custom topics, so
       a saved topic is still fetched on reload (it used to be cut off). */
    function slateFor(stateRef, categoryId, limit) {
        var seen = Object.create(null);
        function unseenQueryAdder(target) {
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
        var pushDefault = unseenQueryAdder(defaults);
        var pushCustom = unseenQueryAdder(customs);
        var category = findCategory(categoryId);
        var sub = stateRef ? findSub(category, stateRef.selectedSub) : null;
        if (sub) {
            var subQueries = [];
            normalizeQueries(sub.queries).forEach(unseenQueryAdder(subQueries));
            if (subQueries.length) {
                return (typeof limit === "number" && limit > 0) ? subQueries.slice(0, limit) : subQueries;
            }
        }
        var preferredSubs = (rankedSubsByCategory && rankedSubsByCategory[categoryId]) || [];
        if (category && preferredSubs.length) {
            preferredSubs.forEach(function (sid) {
                var matchedSub = findSub(category, sid);
                if (matchedSub && Array.isArray(matchedSub.queries)) normalizeQueries(matchedSub.queries).forEach(pushDefault);
            });
        }
        defaultQueriesFor(category, categoryId).forEach(pushDefault);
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

    function firstPresentRangeValue(range, keys) {
        if (!range || typeof range !== "object") return null;
        for (var i = 0; i < keys.length; i += 1) {
            var value = range[keys[i]];
            if (value !== undefined && value !== null && value !== "") return value;
        }
        return null;
    }

    function eraRangeBounds(range) {
        return {
            after: firstPresentRangeValue(range, ["after", "published_after", "publishedAfter", "start", "from"]),
            before: firstPresentRangeValue(range, ["before", "published_before", "publishedBefore", "end", "to"])
        };
    }

    function buildCollectBody(query, range, offset) {
        var body = {
            source: "youtube",
            query: String(query == null ? "" : query),
            limit: COLLECT_LIMIT,
            days_back: 0,
            require_transcript: false,
            sort: "relevance"
        };
        if (typeof offset === "number" && offset > 0) body.offset = Math.floor(offset);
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
        var unique = [];
        var seen = Object.create(null);
        function addUnseen(videos) {
            if (!Array.isArray(videos)) return;
            videos.forEach(function (video) {
                if (!video || typeof video !== "object") return;
                var key = videoKey(video);
                if (!key || seen[key]) return;
                seen[key] = 1;
                unique.push(video);
            });
        }
        addUnseen(existing);
        addUnseen(incoming);
        return unique;
    }

    function mergeIntoSlate(stateRef, categoryId, videos, max) {
        if (!stateRef) return [];
        if (!stateRef.cache || typeof stateRef.cache !== "object") stateRef.cache = {};
        var cap = (typeof max === "number" && max > 0) ? max : DEFAULT_MERGE_MAX;
        var cachedVideos = Array.isArray(stateRef.cache[categoryId]) ? stateRef.cache[categoryId] : [];
        var merged = dedupeVideos(cachedVideos, videos).slice(0, cap);
        stateRef.cache[categoryId] = merged;
        return merged;
    }

    /* ------------------------------------------------------------------
       DOM helpers (all null-safe: tests boot element stubs)
       ------------------------------------------------------------------ */

    function makeNode(tag, className) {
        var page = currentDocument();
        if (!page || typeof page.createElement !== "function") return null;
        var node;
        try { node = page.createElement(tag); } catch (e) { return null; }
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
        var createVideoCard = appFunction("createVideoCard");
        if (createVideoCard) {
            try {
                var appCard = createVideoCard(video);
                if (appCard) return appCard;
            } catch (e) { /* fall back to the minimal card */ }
        }
        var card = makeNode("div", "discover-card-min");
        if (!card) return null;
        var thumb = makeNode("img", "discover-card-thumb");
        if (thumb) {
            var thumbUrl = thumbnailFor(video);
            if (typeof thumb.setAttribute === "function") {
                thumb.setAttribute("src", thumbUrl);
                thumb.setAttribute("alt", "");
                thumb.setAttribute("loading", "lazy");
            } else {
                thumb.src = thumbUrl;
            }
            card.appendChild(thumb);
        }
        var titleNode = makeNode("div", "discover-card-title");
        setText(titleNode, video && video.title ? video.title : "");
        if (titleNode) card.appendChild(titleNode);
        if (video && video.discoveryTopic) {
            var topicNode = makeNode("div", "discover-card-topic");
            setText(topicNode, video.discoveryTopic);
            if (topicNode) card.appendChild(topicNode);
        }
        var playVideo = appFunction("playVideo");
        if (playVideo && typeof card.addEventListener === "function") {
            card.addEventListener("click", function () {
                try { playVideo(video); } catch (e) { /* playback is best-effort */ }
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
        for (var i = 0; i < SKELETON_COUNT; i += 1) {
            var skeleton = makeNode("div", "discover-skeleton");
            if (!skeleton) break;
            skeleton.setAttribute && skeleton.setAttribute("aria-hidden", "true");
            grid.appendChild(skeleton);
            skeletonNodes.push(skeleton);
        }
    }

    function showEmptyMessage(grid, message) {
        if (!grid) return null;
        var emptyBox = makeNode("div", "discover-empty");
        if (!emptyBox) return null;
        setText(emptyBox, message);
        grid.appendChild(emptyBox);
        return emptyBox;
    }

    function countGridCards(grid) {
        if (!grid) return 0;
        var children = grid.children && typeof grid.children.length === "number" ? grid.children : [];
        var count = 0;
        for (var i = 0; i < children.length; i += 1) {
            var child = children[i];
            if (!child) continue;
            var className = child.className ? String(child.className) : "";
            if (className.indexOf("discover-empty") !== -1) continue;
            if (className.indexOf("discover-skeleton") !== -1) continue;
            count += 1;
        }
        return count;
    }

    function clearEmptyMessages(grid) {
        if (!grid || !grid.children || typeof grid.children.length !== "number") return;
        for (var i = grid.children.length - 1; i >= 0; i -= 1) {
            var child = grid.children[i];
            var cls = child && child.className ? String(child.className) : "";
            if (cls.indexOf("discover-empty") !== -1) {
                try { grid.removeChild(child); } catch (e) { /* already removed */ }
            }
        }
    }

    /* True when the grid holds at least one real card (not an empty-state
       box or a loading skeleton). */
    function gridHasCards(grid) {
        return countGridCards(grid) > 0;
    }

    function appendVideos(grid, videos, prepend) {
        if (!grid || !Array.isArray(videos) || !videos.length) return 0;
        clearEmptyMessages(grid);
        var page = currentDocument();
        var fragment = page && typeof page.createDocumentFragment === "function" ? page.createDocumentFragment() : null;
        var appended = 0;
        videos.forEach(function (video) {
            var card = videoCardNode(video);
            if (!card) return;
            appended += 1;
            if (fragment) fragment.appendChild(card);
            else grid.appendChild(card);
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

    function videoFromScraperItem(item, query) {
        if (!item || !item.video_id) return null;
        return {
            id: item.video_id,
            title: item.title || "",
            channelName: item.channel || "",
            channelId: item.channel_id || "",
            description: item.description || "",
            published: publishedMs(item.published_at),
            duration: item.duration_secs,
            viewCount: item.view_count,
            discoveryTopic: query,
            isDiscover: true
        };
    }

    function extractItems(payload) {
        if (!payload) return [];
        if (Array.isArray(payload.items)) return payload.items;
        if (Array.isArray(payload.videos)) return payload.videos;
        return [];
    }

    /* Resolves the item list on success and null on any failure (no fetch,
       non-2xx, network error, timeout/abort, unreadable body), so callers can
       tell "the scraper found nothing" from "the request never worked". */
    async function requestCollect(body) {
        if (typeof fetch !== "function") return null;
        var run = async function () {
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
                var response = await fetch("/scraper/collect", options);
                if (!response || !response.ok) return null;
                if (typeof response.json !== "function") return null;
                var payload = await response.json();
                if (!payload || typeof payload !== "object") return null;
                return extractItems(payload);
            } catch (e) {
                return null;
            } finally {
                clearTimeout(timer);
            }
        };
        var withSlot = appFunction("withScraperSlot");
        if (withSlot) {
            try { return await withSlot(0, run); } catch (e) { return null; }
        }
        return run();
    }

    /* Drop expired entries, then the oldest ones until there is room for one
       more (Map iterates in insertion order). */
    function cacheResponse(key, videos) {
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
        var cacheRef = responseCache;
        var flightRef = inFlight;
        var cached = cacheRef.get(key);
        if (cached && (now - cached.at) < CACHE_TTL_MS) {
            return Promise.resolve(cached.videos);
        }
        if (flightRef.has(key)) return flightRef.get(key);
        var query = body && body.query ? String(body.query) : "";
        var request = requestCollect(body).then(function (items) {
            if (!Array.isArray(items)) throw new Error("discover collect failed");
            var videos = [];
            items.forEach(function (item) {
                var video = videoFromScraperItem(item, query);
                if (video) videos.push(video);
            });
            if (cacheRef === responseCache) cacheResponse(key, videos);
            return videos;
        });
        var clearInFlight = function () { flightRef.delete(key); };
        request.then(clearInFlight, clearInFlight);
        flightRef.set(key, request);
        return request;
    }

    function pad2(n) {
        return n < 10 ? "0" + n : String(n);
    }

    function isValidCompactStamp(stamp) {
        if (!COMPACT_STAMP_RE.test(stamp)) return false;
        var y = Number(stamp.slice(0, 4));
        var mo = Number(stamp.slice(4, 6));
        var d = Number(stamp.slice(6, 8));
        if (mo < 1 || mo > 12 || d < 1) return false;
        var leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
        var maxDay = mo === 2 ? (leap ? 29 : 28) : [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][mo - 1];
        return d <= maxDay;
    }

    function toCompactStamp(value) {
        if (typeof value === "string") {
            var trimmed = value.trim();
            if (COMPACT_STAMP_RE.test(trimmed)) return isValidCompactStamp(trimmed) ? trimmed : null;
        }
        if (typeof value !== "number" && typeof value !== "string") return null;
        var time = typeof value === "number" ? value : Date.parse(value);
        if (!isFinite(time)) return null;
        var date = new Date(time);
        return String(date.getUTCFullYear()).padStart(4, "0") + pad2(date.getUTCMonth() + 1) + pad2(date.getUTCDate());
    }

    function eraMatches(video, range) {
        if (!range) return true;
        var bounds = eraRangeBounds(range);
        var era = eraWindow();
        if (era && typeof era.matches === "function") {
            try { return !!era.matches(video ? video.published : null, bounds); } catch (e) { return true; }
        }
        var after = bounds.after === null ? null : toCompactStamp(bounds.after);
        var before = bounds.before === null ? null : toCompactStamp(bounds.before);
        if (!after && !before) return true;
        if (after && before && after > before) {
            var swap = after;
            after = before;
            before = swap;
        }
        var stamp = toCompactStamp(video ? video.published : null);
        if (!stamp) return false;
        if (after && stamp < after) return false;
        if (before && stamp > before) return false;
        return true;
    }

    /* ------------------------------------------------------------------
       Chrome rendering (personalized sections + inline subcategories + detail bar)
       ------------------------------------------------------------------ */

    function activeBoostKey() {
        if (activeSearchQuery) return "search:" + activeSearchQuery.toLowerCase();
        return state.selectedSub
            ? (state.selectedCategory + "::" + state.selectedSub)
            : state.selectedCategory;
    }

    function isKeyBoosted(key) {
        return !!(boostedMap && boostedMap[key]);
    }

    function buildCategoryCard(category, meta) {
        var card = makeNode("div", "discover-cat-card" + (category.id === state.selectedCategory && !activeSearchQuery ? " active" : ""));
        if (!card) return null;
        var head = makeNode("div", "discover-cat-card-head");
        var tile = makeNode("button", "discover-cat-tile" + (category.id === state.selectedCategory && !activeSearchQuery ? " active" : ""));
        if (tile) {
            tile.type = "button";
            if (tile.setAttribute) tile.setAttribute("data-cat", category.id);
            var titleText = (category.icon ? category.icon + " " : "") + category.label;
            setText(tile, titleText);
            if (head) head.appendChild(tile);
        }
        if (category.custom && head) {
            var delBtn = makeNode("button", "discover-cat-remove");
            if (delBtn) {
                delBtn.type = "button";
                if (delBtn.setAttribute) {
                    delBtn.setAttribute("data-remove-cat", category.id);
                    delBtn.setAttribute("aria-label", "Remove category " + category.label);
                }
                setText(delBtn, "×");
                head.appendChild(delBtn);
            }
        }
        if (head) card.appendChild(head);

        if (category.blurb) {
            var blurb = makeNode("div", "discover-cat-blurb");
            setText(blurb, category.blurb);
            if (blurb) card.appendChild(blurb);
        }

        if (meta && Array.isArray(meta.matchedTerms) && meta.matchedTerms.length) {
            var match = makeNode("div", "discover-cat-match");
            setText(match, "Matches: " + meta.matchedTerms.join(", "));
            if (match) card.appendChild(match);
        }

        var subs = Array.isArray(category.subs) ? category.subs : [];
        if (subs.length) {
            var subRow = makeNode("div", "discover-card-subs");
            var matchedSet = Object.create(null);
            if (meta && Array.isArray(meta.matchedSubIds)) {
                meta.matchedSubIds.forEach(function (sid) { matchedSet[sid] = 1; });
            }
            subs.forEach(function (sub) {
                var isActiveSub = !activeSearchQuery && state.selectedCategory === category.id && state.selectedSub === sub.id;
                var cls = "discover-card-sub" + (isActiveSub ? " active" : "") + (matchedSet[sub.id] ? " matched" : "");
                var pill = makeNode("button", cls);
                if (!pill) return;
                pill.type = "button";
                if (pill.setAttribute) pill.setAttribute("data-cat-sub", category.id + "::" + sub.id);
                setText(pill, sub.label || sub.id);
                if (subRow) subRow.appendChild(pill);
            });
            if (subRow) card.appendChild(subRow);
        }
        return card;
    }

    function appendCategorySection(host, title, subtitle, entries) {
        if (!entries || !entries.length) return;
        var section = makeNode("section", "discover-cat-section");
        if (!section) return;
        var heading = makeNode("div", "discover-cat-section-head");
        var h3 = makeNode("h3", "discover-cat-section-title");
        setText(h3, title);
        if (heading && h3) heading.appendChild(h3);
        if (subtitle && heading) {
            var sub = makeNode("span", "discover-cat-section-sub");
            setText(sub, subtitle);
            if (sub) heading.appendChild(sub);
        }
        if (heading) section.appendChild(heading);
        var grid = makeNode("div", "discover-cat-cards");
        entries.forEach(function (entry) {
            var cat = entry.category || entry;
            var meta = entry.category ? entry : null;
            var card = buildCategoryCard(cat, meta);
            if (card && grid) grid.appendChild(card);
        });
        if (grid) section.appendChild(grid);
        host.appendChild(section);
    }

    function renderCategoryRail() {
        var host = elById("discover-cat-rail");
        if (!host) return;
        clearNode(host);
        var all = categoryList();
        var pers = personalizer();
        if (pers && typeof pers.rankCategoriesForProfile === "function") {
            var grouped = pers.rankCategoriesForProfile(all.filter(function (c) { return !c.dynamic; }), profileSignals());
            dynamicClusterCategories = Array.isArray(grouped.dynamicClusters) ? grouped.dynamicClusters : [];
            rankedSubsByCategory = Object.create(null);
            (grouped.pickedForYou || []).forEach(function (e) { if (e && e.category && Array.isArray(e.rankedSubIds)) rankedSubsByCategory[e.category.id] = e.rankedSubIds; });
            appendCategorySection(host, "Picked for You", "Based on your likes, topics & searches", grouped.pickedForYou);
            appendCategorySection(host, "Your Clusters", "Built from your corroborated likes", dynamicClusterCategories);
            appendCategorySection(host, "Your Categories", "Custom categories you added", grouped.customCategories);
            appendCategorySection(
                host,
                grouped.pickedForYou.length ? "Explore More Categories" : "Browse Categories",
                "Pick any category or jump straight into a subcategory",
                grouped.exploreAll
            );
            return;
        }
        all.forEach(function (category) {
            var card = buildCategoryCard(category, null);
            if (card) host.appendChild(card);
        });
    }

    function renderDetailBar(loadedCount) {
        var bar = elById("discover-detail-bar");
        if (!bar) return;
        clearNode(bar);
        var category = findCategory(state.selectedCategory);
        var sub = findSub(category, state.selectedSub);
        var left = makeNode("div", "discover-detail-info");
        var title = makeNode("div", "discover-detail-title");
        var meta = makeNode("div", "discover-detail-meta");
        if (activeSearchQuery) {
            setText(title, "Search: \u201c" + activeSearchQuery + "\u201d");
            setText(meta, (typeof loadedCount === "number" ? loadedCount + " videos loaded · " : "") + "Save to a category or boost to shape your Home Discovery feed over time.");
        } else if (category) {
            var label = (category.icon ? category.icon + " " : "") + category.label + (sub ? " \u203a " + sub.label : "");
            setText(title, label);
            var queries = slateFor(state, category.id, 6);
            var countPrefix = typeof loadedCount === "number" ? (loadedCount + " videos · ") : "";
            setText(meta, countPrefix + (category.blurb ? category.blurb + " · " : "") + "Queries: " + queries.slice(0, 4).join(" · "));
        }
        if (left) {
            if (title) left.appendChild(title);
            if (meta) left.appendChild(meta);
            bar.appendChild(left);
        }
        var actions = makeNode("div", "discover-detail-actions");
        if (activeSearchQuery && category && actions) {
            var saveBtn = makeNode("button", "btn discover-detail-btn");
            if (saveBtn) {
                saveBtn.type = "button";
                if (saveBtn.setAttribute) saveBtn.setAttribute("data-save-search", activeSearchQuery);
                setText(saveBtn, "+ Save to " + category.label);
                actions.appendChild(saveBtn);
            }
        }
        if (actions) {
            var boostKey = activeBoostKey();
            var boosted = isKeyBoosted(boostKey);
            var boostBtn = makeNode("button", "btn discover-boost-btn" + (boosted ? " active" : ""));
            if (boostBtn) {
                boostBtn.type = "button";
                if (boostBtn.setAttribute) boostBtn.setAttribute("data-boost-active", boostKey);
                setText(boostBtn, boosted ? "\u2713 In Home Discovery" : "+ Feed into Home Discovery");
                actions.appendChild(boostBtn);
            }
            bar.appendChild(actions);
        }
    }

    function updateLoadMoreButton(visible, label, disabled) {
        var btn = elById("discover-load-more");
        if (!btn) return;
        setHidden(btn, !visible);
        if (typeof disabled === "boolean") btn.disabled = disabled;
        if (label) setText(btn, label);
    }

    function renderSubChips() {
        var host = elById("discover-sub-chips");
        if (!host) return;
        clearNode(host);
        var category = findCategory(state.selectedCategory);
        var subs = category && Array.isArray(category.subs) ? category.subs : [];
        if (!subs.length) { setHidden(host, true); return; }
        setHidden(host, false);
        var allChip = makeNode("button", "discover-chip");
        if (!allChip) return;
        allChip.type = "button";
        allChip.className = "discover-chip" + (state.selectedSub ? "" : " active");
        if (allChip.setAttribute) allChip.setAttribute("data-sub", "");
        setText(allChip, "All");
        host.appendChild(allChip);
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
        var topics = state.customTopics && Array.isArray(state.customTopics[state.selectedCategory])
            ? state.customTopics[state.selectedCategory]
            : [];
        topics.forEach(function (topic) {
            var chip = makeNode("span", "discover-chip discover-custom-chip");
            if (!chip) return;
            var labelNode = makeNode("span", "discover-chip-label");
            setText(labelNode, topic.phrase);
            if (labelNode) chip.appendChild(labelNode);
            var removeButton = makeNode("button", "discover-chip-remove");
            if (removeButton) {
                removeButton.type = "button";
                if (removeButton.setAttribute) {
                    removeButton.setAttribute("data-remove-topic", topic.phrase);
                    removeButton.setAttribute("aria-label", "Remove " + topic.phrase);
                }
                setText(removeButton, "×");
                chip.appendChild(removeButton);
            }
            host.appendChild(chip);
        });
    }

    /* ------------------------------------------------------------------
       Category loading
       ------------------------------------------------------------------ */

    function setStatus(message) {
        setText(elById("discover-topic-status"), message);
    }

    function takeUnseenInRange(videos, seenKeys) {
        var qm = qualityModule();
        var getQctx = appFunction("wgGetQualityContext");
        var qualityContext = typeof getQctx === "function" ? getQctx() : null;
        var list = (qm && typeof qm.filterAndRankDiscoverVideos === "function")
            ? qm.filterAndRankDiscoverVideos(videos, {
                eraMatches: function (v) { return eraMatches(v, activeRange); },
                isBlocked: appFunction("isChannelBlocked"),
                qualityContext: qualityContext,
                appState: globalScope().state,
                trustMod: trustModule()
            })
            : (Array.isArray(videos) ? videos : []).filter(function (v) { return eraMatches(v, activeRange); });
        return list.filter(function (v) { var k = videoKey(v); if (!k || seenKeys[k]) return false; seenKeys[k] = 1; return true; });
    }

    function prependFreshVideos(categoryId, videos) {
        if (state.selectedCategory !== categoryId) return [];
        var grid = elById("discover-grid");
        var seenKeys = Object.create(null);
        ((state.cache && state.cache[categoryId]) || []).forEach(function (v) { var k = videoKey(v); if (k) seenKeys[k] = 1; });
        if (activePaging && activePaging.seenKeys) Object.keys(activePaging.seenKeys).forEach(function (k) { seenKeys[k] = 1; });
        var fresh = takeUnseenInRange(videos, seenKeys);
        if (grid && fresh.length) { clearSkeletons(grid); appendVideos(grid, fresh, true); renderDetailBar(countGridCards(grid)); }
        return fresh;
    }

    /* Shared runner for initial, load-more, and retry query batches. */
    function executeQueryEntries(catId, entries, seq, grid, seenKeys, collected, clearSkeletonOnFirst) {
        var failedCount = 0;
        var failedEntries = [];
        var skeletonVisible = !!clearSkeletonOnFirst && skeletonNodes.length > 0;
        var fetches = entries.map(function (entry) {
            var body = buildCollectBody(entry.query, activeRange, entry.offset);
            return fetchVideosForQuery(body).then(function (videos) {
                if (seq !== loadSeq) return [];
                if (skeletonVisible) {
                    clearSkeletons(grid);
                    skeletonVisible = false;
                }
                var fresh = takeUnseenInRange(videos, seenKeys);
                if (fresh.length && grid) appendVideos(grid, fresh, false);
                fresh.forEach(function (video) { collected.push(video); });
                mergeIntoSlate(state, catId, videos || []);
                return fresh;
            }).catch(function () {
                failedCount += 1;
                failedEntries.push(entry);
                return [];
            });
        });
        return Promise.all(fetches).then(function () {
            return { failedCount: failedCount, failedQueries: failedEntries, failedEntries: failedEntries };
        });
    }

    /* Fetch one batch of queries and append unseen in-range videos to the grid. */
    function runQueryBatch(catId, queries, offset, seq, grid, seenKeys, collected) {
        var entries = queries.map(function (query) { return { query: query, offset: offset }; });
        return executeQueryEntries(catId, entries, seq, grid, seenKeys, collected, true);
    }

    function runRetryBatch(catId, entries, seq, grid, seenKeys, collected) {
        return executeQueryEntries(catId, entries, seq, grid, seenKeys, collected, false);
    }

    /* Fetch one category slate: initial wave of up to 3 parallel queries,
       automatically backfilling a second wave from remaining category queries
       if fewer than MIN_INITIAL_VIDEOS landed, plus Load More pagination. */
    function loadCategory(categoryId, subId, opts) {
        var options = opts || {};
        var categoryChanged = Boolean(categoryId) && categoryId !== state.selectedCategory;
        if (categoryId) state.selectedCategory = categoryId;
        if (subId !== undefined) state.selectedSub = subId ? subId : null;
        else if (categoryChanged) state.selectedSub = null;
        activeSearchQuery = "";
        var catId = state.selectedCategory;
        if (state.cache) delete state.cache[catId];
        var grid = elById("discover-grid");
        var seq = ++loadSeq;
        var fullSlate = slateFor(state, catId);
        var initialBatch = slateFor(state, catId, MAX_FETCHES_PER_SLATE);
        var usedInitial = Object.create(null);
        initialBatch.forEach(function (q) { usedInitial[q.toLowerCase()] = 1; });
        var remaining = fullSlate.filter(function (q) { return !usedInitial[q.toLowerCase()]; });
        var orderedSlate = initialBatch.concat(remaining);

        var renderedKeys = Object.create(null);
        activePaging = {
            queries: orderedSlate,
            cursor: initialBatch.length,
            page: 0,
            pageCursor: 0,
            retryQueue: [],
            seenKeys: renderedKeys,
            loadingMore: false
        };

        clearSkeletons(grid);
        updateLoadMoreButton(false);
        renderDetailBar(0);
        if (grid) {
            clearNode(grid);
            if (initialBatch.length) showSkeleton(grid);
        }
        if (!initialBatch.length) {
            showEmptyMessage(grid, options.emptyMessage || "No topics for this category yet. Add one above.");
            return Promise.resolve([]);
        }

        var collected = [];
        var paging = activePaging;
        return runQueryBatch(catId, initialBatch, 0, seq, grid, renderedKeys, collected).then(function (wave1) {
            if (seq !== loadSeq) return collected;
            paging.retryQueue = paging.retryQueue.concat(wave1.failedQueries);
            // Auto-backfill wave 2 when wave 1 returned sparse results and more queries exist.
            if (collected.length < MIN_INITIAL_VIDEOS && paging.cursor < paging.queries.length) {
                var wave2Queries = paging.queries.slice(paging.cursor, paging.cursor + MAX_FETCHES_PER_SLATE);
                paging.cursor += wave2Queries.length;
                return runQueryBatch(catId, wave2Queries, 0, seq, grid, renderedKeys, collected).then(function (wave2) {
                    if (seq !== loadSeq) return { failedCount: 0, totalAsked: 0 };
                    paging.retryQueue = paging.retryQueue.concat(wave2.failedQueries);
                    return { failedCount: wave1.failedCount + wave2.failedCount, totalAsked: initialBatch.length + wave2Queries.length };
                });
            }
            return { failedCount: wave1.failedCount, totalAsked: initialBatch.length };
        }).then(function (summary) {
            if (seq !== loadSeq) return collected;
            clearSkeletons(grid);
            renderDetailBar(grid ? countGridCards(grid) : collected.length);
            var hasUntried = paging.cursor < paging.queries.length || paging.retryQueue.length > 0;
            var isEmpty = grid ? !gridHasCards(grid) : !collected.length;
            if (isEmpty) {
                showEmptyMessage(grid, summary.failedCount === summary.totalAsked
                    ? "Could not load this category. Try again in a moment."
                    : (options.emptyMessage || "Nothing new for this category yet."));
                updateLoadMoreButton(hasUntried, "Try more category queries", false);
            } else {
                updateLoadMoreButton(true, "Load more videos", false);
            }
            return collected;
        });
    }

    function nextForwardBatch(paging, maxCount) {
        if (maxCount <= 0 || !paging.queries.length) return { batch: [], offset: 0 };
        if (paging.cursor < paging.queries.length) {
            var fresh = paging.queries.slice(paging.cursor, paging.cursor + maxCount);
            paging.cursor += fresh.length;
            return { batch: fresh, offset: 0 };
        }
        if (paging.page === 0) {
            paging.page = 1;
            paging.pageCursor = 0;
        }
        var batch = paging.queries.slice(paging.pageCursor, paging.pageCursor + maxCount);
        var offset = paging.page * COLLECT_LIMIT;
        paging.pageCursor += batch.length;
        if (paging.pageCursor >= paging.queries.length) {
            paging.page += 1;
            paging.pageCursor = 0;
        }
        return { batch: batch, offset: offset };
    }

    function loadMoreVideos() {
        var paging = activePaging;
        if (paging.loadingMore || !paging.queries.length) return Promise.resolve([]);
        paging.loadingMore = true;
        updateLoadMoreButton(true, "Loading more\u2026", true);
        var seq = loadSeq;
        var grid = elById("discover-grid");
        var catId = activeSearchQuery ? ("__search__:" + activeSearchQuery) : state.selectedCategory;
        var added = [];
        var tasks = [];
        var retrySlots = paging.retryQueue.length
            ? (paging.queries.length > 1 ? 1 : Math.min(MAX_FETCHES_PER_SLATE, paging.retryQueue.length))
            : 0;
        var forwardSlots = paging.queries.length > 1
            ? Math.max(0, MAX_FETCHES_PER_SLATE - retrySlots)
            : (retrySlots > 0 ? 0 : MAX_FETCHES_PER_SLATE);

        if (retrySlots > 0) {
            var toRetry = paging.retryQueue.splice(0, retrySlots);
            tasks.push(runRetryBatch(catId, toRetry, seq, grid, paging.seenKeys, added).then(function (res) {
                if (seq !== loadSeq) return;
                if (res.failedEntries.length) {
                    paging.retryQueue = paging.retryQueue.concat(res.failedEntries);
                }
            }));
        }
        if (forwardSlots > 0) {
            var next = nextForwardBatch(paging, forwardSlots);
            if (next.batch.length) {
                tasks.push(runQueryBatch(catId, next.batch, next.offset, seq, grid, paging.seenKeys, added).then(function (res) {
                    if (seq !== loadSeq) return;
                    if (res.failedQueries.length) {
                        paging.retryQueue = paging.retryQueue.concat(res.failedQueries);
                    }
                }));
            }
        }
        return Promise.all(tasks).then(function () {
            paging.loadingMore = false;
            if (seq !== loadSeq) return added;
            var totalVisible = countGridCards(grid);
            renderDetailBar(totalVisible);
            if (activeSearchQuery && added.length) {
                setStatus(totalVisible + " videos for \u201c" + activeSearchQuery + "\u201d.");
            }
            var btnLabel = paging.retryQueue.length && !added.length
                ? "Retry failed queries"
                : (added.length ? "Load more videos" : "No new videos in this batch \u2014 try more");
            updateLoadMoreButton(true, btnLabel, false);
            return added;
        });
    }

    function searchDiscover(rawQuery) {
        var query = String(rawQuery == null ? "" : rawQuery).trim();
        if (query.length < 2) {
            setStatus("Type at least 2 characters to search Discover.");
            return Promise.resolve([]);
        }
        activeSearchQuery = query;
        var grid = elById("discover-grid");
        var seq = ++loadSeq;
        var seenKeys = Object.create(null);
        activePaging = { queries: [query], cursor: 1, page: 0, pageCursor: 0, retryQueue: [], seenKeys: seenKeys, loadingMore: false };
        renderChrome();
        clearSkeletons(grid);
        updateLoadMoreButton(false);
        if (grid) {
            clearNode(grid);
            showSkeleton(grid);
        }
        setStatus("Searching Discover for \u201c" + query + "\u201d\u2026");
        feedHomeDiscovery({ kind: "search", phrase: query, weight: 4 });
        var collected = [];
        return runQueryBatch("__search__:" + query, [query], 0, seq, grid, seenKeys, collected).then(function (res) {
            if (seq !== loadSeq) return collected;
            activePaging.retryQueue = activePaging.retryQueue.concat(res.failedQueries);
            clearSkeletons(grid);
            renderDetailBar(collected.length);
            if (!collected.length) {
                showEmptyMessage(grid, res.failedCount ? "Search failed. Try again in a moment." : "No videos found for \u201c" + query + "\u201d.");
                updateLoadMoreButton(activePaging.retryQueue.length > 0, "Retry search", false);
                setStatus("No results for \u201c" + query + "\u201d.");
            } else {
                updateLoadMoreButton(true, "Load more results", false);
                setStatus(collected.length + " videos for \u201c" + query + "\u201d.");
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
        var addedPhrase = String(phrase).trim();
        var setAddedStatus = function (detail) {
            setStatus("Added \u201c" + addedPhrase + "\u201d \u00b7 " + detail);
        };
        saveTopics(state, storageSafe());
        feedHomeDiscovery({ kind: "add_topic", phrase: addedPhrase, categoryId: catId, weight: 6 });
        renderCustomChips();
        var input = elById("discover-topic-input");
        if (input) input.value = "";
        // When a search is active, save the topic without mutating the active search grid.
        if (activeSearchQuery) {
            setAddedStatus("saved to category");
            return Promise.resolve({ ok: true, reason: "", videos: [] });
        }
        setAddedStatus("fetching\u2026");
        var body = buildCollectBody(addedPhrase, activeRange);
        var seq = loadSeq;
        // Stale once the grid was reloaded or the category changed underneath
        // this request: the response then belongs to a slate no longer shown.
        var isStale = function () {
            return seq !== loadSeq || state.selectedCategory !== catId || Boolean(activeSearchQuery);
        };
        var staleResult = { ok: true, reason: "", videos: [] };
        return fetchVideosForQuery(body).then(function (videos) {
            if (isStale()) return staleResult;
            var fresh = prependFreshVideos(catId, videos || []);
            fresh.forEach(function (v) {
                var vk = videoKey(v);
                if (vk && activePaging.seenKeys) activePaging.seenKeys[vk] = 1;
            });
            mergeIntoSlate(state, catId, videos || []);
            if (fresh.length) {
                setAddedStatus(fresh.length + (fresh.length === 1 ? " video" : " videos") + " queued");
            } else {
                setAddedStatus("no new videos found yet");
            }
            return { ok: true, reason: "", videos: fresh };
        }).catch(function () {
            if (isStale()) return staleResult;
            setAddedStatus("fetch failed, try again later");
            return { ok: true, reason: "", videos: [] };
        });
    }

    /* ------------------------------------------------------------------
       Delegated events + public entry points
       ------------------------------------------------------------------ */

    /* Add the phrase typed in the topic input to the selected category. */
    function addTopicFromInput() {
        var input = elById("discover-topic-input");
        var phrase = input && typeof input.value === "string" ? input.value : "";
        if (!String(phrase).trim()) {
            setStatus(REASON_TEXT.empty);
            return;
        }
        addCustomTopic(phrase);
    }

    function isPhraseContributedElsewhere(phrase, ignoreBoostKey) {
        var target = String(phrase || "").trim().toLowerCase();
        if (!target) return false;
        var bKeys = Object.keys(boostedMap || {});
        for (var i = 0; i < bKeys.length; i += 1) {
            if (bKeys[i] === ignoreBoostKey) continue;
            var entry = boostedMap[bKeys[i]];
            var list = entry && Array.isArray(entry.phrases) ? entry.phrases : [];
            for (var j = 0; j < list.length; j += 1) {
                if (String(list[j] || "").trim().toLowerCase() === target) return true;
            }
        }
        var topicCats = Object.keys(state.customTopics || {});
        for (var c = 0; c < topicCats.length; c += 1) {
            var topics = state.customTopics[topicCats[c]] || [];
            for (var t = 0; t < topics.length; t += 1) {
                if (topicKey(topics[t]) === target) return true;
            }
        }
        return false;
    }

    function releaseBoostPhrases(phrases, ignoreBoostKey) {
        (Array.isArray(phrases) ? phrases : []).forEach(function (p) {
            if (!isPhraseContributedElsewhere(p, ignoreBoostKey)) {
                feedHomeDiscovery({ kind: "unboost", phrase: p });
            }
        });
    }

    function acceptFeedPhrases(phrases, kind, categoryLabel) {
        var accepted = [];
        var hasHook = Boolean(appFunction("wgFeedDiscoverSignal"));
        (Array.isArray(phrases) ? phrases : []).forEach(function (p) {
            var res = feedHomeDiscovery({ kind: kind, phrase: p, categoryLabel: categoryLabel || "", weight: 6 });
            if (!hasHook || (res && res.ok)) {
                accepted.push((res && typeof res.phrase === "string" && res.phrase) ? res.phrase : p);
            }
        });
        return accepted;
    }

    function addCustomCategoryFromUI(label, starterTopics) {
        var pers = personalizer();
        if (!pers || typeof pers.addCustomCategory !== "function") {
            setStatus("Custom categories unavailable.");
            return { ok: false, reason: "unavailable", category: null };
        }
        var existingIds = categoryList().map(function (c) { return c.id; });
        var result = pers.addCustomCategory(customCategories, label, starterTopics, existingIds, Date.now());
        if (!result.ok) {
            setStatus(REASON_TEXT[result.reason] || "Could not create that category.");
            return result;
        }
        pers.saveCustomCategories(customCategories, storageSafe(), storageKey(CUSTOM_CATS_STORAGE_KEY));
        var created = result.category;
        var accepted = acceptFeedPhrases((created.queries || []).slice(0, 4), "add_category", created.label);
        if (accepted.length) {
            boostedMap[created.id] = { phrase: created.label, categoryId: created.id, phrases: accepted, addedAt: Date.now() };
            pers.saveBoosted(boostedMap, storageSafe(), storageKey(BOOSTED_STORAGE_KEY));
        }
        state.selectedCategory = created.id;
        state.selectedSub = null;
        activeSearchQuery = "";
        setStatus(accepted.length
            ? ("Created category \u201c" + created.label + "\u201d and added to Home Discovery.")
            : ("Created category \u201c" + created.label + "\u201d (starter topics blocked/hidden in Home)."));
        render();
        return result;
    }

    function toggleActiveBoost() {
        var pers = personalizer();
        var key = activeBoostKey();
        var existing = boostedMap[key];
        var category = findCategory(state.selectedCategory);
        var sub = findSub(category, state.selectedSub);
        if (existing) {
            var ownedPhrases = Array.isArray(existing.phrases) ? existing.phrases.slice() : [];
            delete boostedMap[key];
            releaseBoostPhrases(ownedPhrases, key);
            setStatus("Paused Home Discovery boost for this selection.");
        } else {
            var subQueries = sub && Array.isArray(sub.queries) && sub.queries.length ? sub.queries : (sub ? [sub.label] : []);
            var phrases = activeSearchQuery
                ? [activeSearchQuery]
                : (sub ? subQueries : (category ? slateFor(state, category.id, 3) : []));
            var accepted = acceptFeedPhrases(phrases, "boost", category ? category.label : "");
            if (!accepted.length) {
                setStatus("Could not add to Home Discovery (burned or hidden preference).");
                renderDetailBar(countGridCards(elById("discover-grid")));
                return;
            }
            boostedMap[key] = {
                phrase: activeSearchQuery || (sub ? sub.label : (category ? category.label : key)),
                categoryId: state.selectedCategory,
                subId: state.selectedSub || null,
                phrases: accepted,
                addedAt: Date.now()
            };
            setStatus("Feeding into Home Discovery over time (" + accepted.slice(0, 2).join(", ") + ").");
        }
        if (pers && typeof pers.saveBoosted === "function") {
            pers.saveBoosted(boostedMap, storageSafe(), storageKey(BOOSTED_STORAGE_KEY));
        }
        renderDetailBar(countGridCards(elById("discover-grid")));
    }

    function handleRemoveCustomCategoryClick(catId) {
        var pers = personalizer();
        if (!pers || typeof pers.removeCustomCategory !== "function") return;
        var removed = pers.removeCustomCategory(customCategories, catId);
        if (!removed.ok) return;
        pers.saveCustomCategories(customCategories, storageSafe(), storageKey(CUSTOM_CATS_STORAGE_KEY));
        // Clean up category-owned topics and boost entries so a recreated category starts fresh.
        var removedTopics = (state.customTopics && Array.isArray(state.customTopics[catId]))
            ? state.customTopics[catId].map(function (t) { return t.phrase; })
            : [];
        if (state.customTopics && state.customTopics[catId]) {
            delete state.customTopics[catId];
            saveTopics(state, storageSafe());
        }
        if (state.cache) delete state.cache[catId];
        var released = removedTopics.slice();
        Object.keys(boostedMap || {}).forEach(function (bKey) {
            if (bKey === catId || bKey.indexOf(catId + "::") === 0) {
                var entry = boostedMap[bKey];
                if (entry && Array.isArray(entry.phrases)) released = released.concat(entry.phrases);
                delete boostedMap[bKey];
            }
        });
        if (typeof pers.saveBoosted === "function") {
            pers.saveBoosted(boostedMap, storageSafe(), storageKey(BOOSTED_STORAGE_KEY));
        }
        releaseBoostPhrases(released, "");
        var wasActive = state.selectedCategory === catId;
        if (wasActive) {
            var cats = categoryList();
            state.selectedCategory = cats.length ? cats[0].id : DEFAULT_CATEGORY_ID;
            state.selectedSub = null;
        }
        var label = (removed.removed && removed.removed.label) || catId;
        setStatus("Removed category \u201c" + label + "\u201d.");
        if (wasActive && !activeSearchQuery) render();
        else refreshChrome();
    }

    function handleEnhancedClick(target) {
        var removeCatHit = closestWithAttr(target, "data-remove-cat");
        if (removeCatHit) { handleRemoveCustomCategoryClick(removeCatHit.value); return true; }

        var catSubHit = closestWithAttr(target, "data-cat-sub");
        if (catSubHit && catSubHit.value) {
            var parts = catSubHit.value.split("::");
            if (parts.length === 2 && parts[0]) {
                state.selectedCategory = parts[0];
                state.selectedSub = parts[1] || null;
                activeSearchQuery = "";
                render();
                return true;
            }
        }

        if (closestWithAttr(target, "data-boost-active")) { toggleActiveBoost(); return true; }

        var saveSearchHit = closestWithAttr(target, "data-save-search");
        if (saveSearchHit && saveSearchHit.value) { addCustomTopic(saveSearchHit.value); return true; }

        if (target.id === "discover-load-more" || closestWithAttr(target, "data-load-more")) {
            loadMoreVideos();
            return true;
        }
        return false;
    }

    function onContainerClick(event) {
        var target = event && event.target;
        if (!target || handleEnhancedClick(target)) return;

        var removeHit = closestWithAttr(target, "data-remove-topic");
        if (removeHit) {
            removeTopic(state, state.selectedCategory, removeHit.value);
            saveTopics(state, storageSafe());
            if (!isPhraseContributedElsewhere(removeHit.value, "")) {
                feedHomeDiscovery({ kind: "remove_topic", phrase: removeHit.value });
            }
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
            addTopicFromInput();
            return;
        }

        var categoryHit = closestWithAttr(target, "data-cat");
        if (categoryHit && categoryHit.value) {
            state.selectedCategory = categoryHit.value;
            state.selectedSub = null;
            activeSearchQuery = "";
            render();
            return;
        }

        var subHit = closestWithAttr(target, "data-sub");
        if (subHit) {
            state.selectedSub = subHit.value ? subHit.value : null;
            activeSearchQuery = "";
            renderChrome();
            loadCategory(state.selectedCategory, state.selectedSub, {});
        }
    }

    function onContainerSubmit(event) {
        if (event && typeof event.preventDefault === "function") event.preventDefault();
        var form = event && event.target;
        var formId = form && form.id ? form.id : "";
        if (formId === "discover-new-cat-form") {
            var nameInput = elById("discover-new-cat-name");
            var subsInput = elById("discover-new-cat-subs");
            var res = addCustomCategoryFromUI(
                nameInput ? nameInput.value : "",
                subsInput ? subsInput.value : ""
            );
            if (res && res.ok) {
                if (nameInput) nameInput.value = "";
                if (subsInput) subsInput.value = "";
            }
            return;
        }
        if (formId === "discover-search-form") {
            var searchInput = elById("discover-search-input");
            searchDiscover(searchInput ? searchInput.value : "");
            return;
        }
        addTopicFromInput();
    }

    function loadPersistedTopics() {
        var storage = storageSafe();
        if (!storage) return;
        state.customTopics = loadTopics(storage);
        var pers = personalizer();
        if (pers) {
            if (typeof pers.loadCustomCategories === "function") {
                customCategories = pers.loadCustomCategories(storage, storageKey(CUSTOM_CATS_STORAGE_KEY));
            }
            if (typeof pers.loadBoosted === "function") {
                boostedMap = pers.loadBoosted(storage, storageKey(BOOSTED_STORAGE_KEY));
            }
        }
    }

    function onProfileSwitch() {
        loadSeq += 1;
        state.cache = {};
        activeSearchQuery = "";
        activeRange = null;
        activePaging = createEmptyPaging();
        loadPersistedTopics();
        var activeCat = findCategory(state.selectedCategory);
        if (!activeCat) {
            state.selectedCategory = DEFAULT_CATEGORY_ID;
            state.selectedSub = null;
        } else if (!findSub(activeCat, state.selectedSub)) {
            state.selectedSub = null;
        }
        var grid = elById("discover-grid");
        clearSkeletons(grid);
        clearNode(grid);
        updateLoadMoreButton(false);
        ["discover-search-input", "discover-era-after", "discover-era-before"].forEach(function (id) {
            var input = elById(id);
            if (input) input.value = "";
        });
        setText(elById("discover-era-status"), "");
        setStatus("");
        renderChrome();
    }

    /* Detach the delegated listeners from whichever element mount() bound. */
    function unbindMount() {
        var mounted = root.__wgDiscoverMount;
        root.__wgDiscoverMount = null;
        if (!mounted) return;
        if (mounted.controller) {
            try { mounted.controller.abort(); } catch (e) { /* already aborted */ }
        } else if (mounted.el && typeof mounted.el.removeEventListener === "function") {
            mounted.el.removeEventListener("click", onContainerClick);
            mounted.el.removeEventListener("submit", onContainerSubmit);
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
        container.addEventListener("click", onContainerClick, listenerOptions);
        container.addEventListener("submit", onContainerSubmit, listenerOptions);
        root.__wgDiscoverMount = { el: container, controller: controller };
        loadPersistedTopics();
        loadSeq += 1; // cancel any in-flight render from a previous mount
        renderChrome();
        return true;
    }

    /* Category rail, sub chips, detail bar and custom-topic chips. */
    function renderChrome(count) {
        renderCategoryRail();
        renderDetailBar(count);
        renderSubChips();
        renderCustomChips();
    }

    function refreshChrome(statusMessage) {
        var grid = elById("discover-grid");
        renderChrome(grid ? countGridCards(grid) : undefined);
        if (typeof statusMessage === "string") setStatus(statusMessage);
    }

    function render() {
        renderChrome();
        if (activeSearchQuery) return searchDiscover(activeSearchQuery);
        return loadCategory(state.selectedCategory, state.selectedSub, {});
    }

    function setEraRange(range) {
        activeRange = range || null;
        if (!elById("discover-feed-container")) return Promise.resolve([]);
        if (activeSearchQuery) return searchDiscover(activeSearchQuery);
        return loadCategory(state.selectedCategory, state.selectedSub, {});
    }

    function getEraRange() { return activeRange; }
    function currentCategory() { return state.selectedCategory; }
    function currentSub() { return state.selectedSub; }

    function resetState() {
        state = createState();
        activeRange = null;
        activeSearchQuery = "";
        customCategories = [];
        dynamicClusterCategories = [];
        rankedSubsByCategory = Object.create(null);
        boostedMap = {};
        activePaging = createEmptyPaging();
        loadSeq += 1;
        skeletonNodes = [];
        resetFetchCache();
        unbindMount();
        return state;
    }

    var WGDiscover = {
        createState: createState, loadTopics: loadTopics, saveTopics: saveTopics,
        addTopic: addTopic, removeTopic: removeTopic, slateFor: slateFor,
        buildCollectBody: buildCollectBody, dedupeVideos: dedupeVideos, mergeIntoSlate: mergeIntoSlate,
        mount: mount, render: render, refreshChrome: refreshChrome,
        loadCategory: loadCategory, loadMoreVideos: loadMoreVideos, searchDiscover: searchDiscover,
        setEraRange: setEraRange, getEraRange: getEraRange, addCustomTopic: addCustomTopic, addCustomCategory: addCustomCategoryFromUI,
        toggleActiveBoost: toggleActiveBoost, onProfileSwitch: onProfileSwitch,
        currentCategory: currentCategory, currentSub: currentSub,
        categories: categoryList, resetState: resetState
    };

    Object.defineProperty(WGDiscover, "state", {
        get: function () { return state; },
        enumerable: true
    });

    root.WGDiscover = WGDiscover;
}(typeof window !== "undefined" ? window : (typeof globalThis !== "undefined" ? globalThis : this)));
