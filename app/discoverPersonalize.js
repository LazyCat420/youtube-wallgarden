/**
 * Personalization, custom categories, and Home-Discovery boost state for
 * YouTube Wallgarden's Discover view.
 *
 * Classic script (no build step, no DOM access, no top-level side effects),
 * publishing `window.WGDiscoverPersonalize` so `node:vm` tests can boot it
 * bare alongside `app/taxonomy.js` and `app/discoverFeed.js`.
 */
{
    "use strict";
    const root = typeof window !== "undefined" ? window : (typeof globalThis !== "undefined" ? globalThis : {});

    var MAX_CUSTOM_CATEGORIES = 25;
    var MAX_SUBS_PER_CUSTOM_CATEGORY = 15;
    var DEFAULT_PICKED_LIMIT = 4;
    var STOP_WORDS = Object.assign(Object.create(null), {
        the: 1, and: 1, for: 1, with: 1, from: 1, that: 1, this: 1, your: 1,
        into: 1, over: 1, how: 1, guide: 1, tutorial: 1, explained: 1, review: 1,
        video: 1, videos: 1, best: 1, full: 1, live: 1, new: 1, all: 1, more: 1,
        news: 1, analysis: 1, breakdown: 1, beginners: 1, beginner: 1, tips: 1,
        city: 1, local: 1, open: 1, deep: 1, high: 1, form: 1, safety: 1,
        time: 1, set: 1, series: 1, system: 1, systems: 1, techniques: 1,
        technique: 1, method: 1, methods: 1, animation: 1, organic: 1,
        history: 1, culture: 1, science: 1, study: 1, research: 1, style: 1,
        story: 1, stories: 1, part: 1, make: 1, making: 1, build: 1, building: 1,
        world: 1, modern: 1, classic: 1, old: 1, real: 1, free: 1, pro: 1,
        day: 1, life: 1, work: 1, working: 1, short: 1, long: 1, music: 1,
        game: 1, games: 1, tools: 1, tool: 1, official: 1, clips: 1,
        comparison: 1, industry: 1, takes: 1, lore: 1, room: 1, first: 1
    });

    function tokenize(text) {
        if (!text) return [];
        var raw = String(text).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
        if (!raw) return [];
        var parts = raw.split(/\s+/);
        var out = [];
        for (var i = 0; i < parts.length; i += 1) {
            var tok = parts[i];
            if (tok.length < 3 || STOP_WORDS[tok]) continue;
            out.push(tok);
        }
        return out;
    }

    function slugify(label) {
        var base = String(label || "")
            .toLowerCase()
            .replace(/[^a-z0-9]+/g, "-")
            .replace(/^-+|-+$/g, "")
            .slice(0, 40);
        return base || "category";
    }

    function uniqueSlug(base, existingIds) {
        var taken = Object.create(null);
        (existingIds || []).forEach(function (id) {
            if (id) taken[String(id).toLowerCase()] = 1;
        });
        var candidate = "custom-" + base;
        if (!taken[candidate]) return candidate;
        for (var n = 2; n < 100; n += 1) {
            var next = candidate + "-" + n;
            if (!taken[next]) return next;
        }
        return candidate + "-" + Date.now();
    }

    function parseStarterTopics(starterInput) {
        var rawList = [];
        if (Array.isArray(starterInput)) {
            rawList = starterInput;
        } else if (typeof starterInput === "string") {
            rawList = starterInput.split(/[,;\n]+/);
        }
        var seen = Object.create(null);
        var out = [];
        for (var i = 0; i < rawList.length && out.length < MAX_SUBS_PER_CUSTOM_CATEGORY; i += 1) {
            var phrase = String(rawList[i] == null ? "" : rawList[i]).trim();
            if (phrase.length < 2) continue;
            var key = phrase.toLowerCase();
            if (seen[key]) continue;
            seen[key] = 1;
            out.push(phrase);
        }
        return out;
    }

    function uniqueSubId(baseId, usedIds) {
        var rootId = baseId || "sub";
        var id = rootId;
        var n = 2;
        while (usedIds[id]) {
            id = rootId + "-" + n;
            n += 1;
        }
        usedIds[id] = 1;
        return id;
    }

    function buildSubsFromPhrases(phrases) {
        var usedIds = Object.create(null);
        return phrases.map(function (phrase) {
            var id = uniqueSubId(slugify(phrase), usedIds);
            return {
                id: id,
                label: phrase,
                queries: [phrase]
            };
        });
    }

    function normalizeCustomCategory(raw) {
        if (!raw || typeof raw !== "object") return null;
        var id = typeof raw.id === "string" ? raw.id.trim() : "";
        var label = typeof raw.label === "string" ? raw.label.trim() : "";
        if (!id || label.length < 2) return null;
        var rawSubs = Array.isArray(raw.subs) ? raw.subs : [];
        var subs = [];
        var queries = [];
        var seenQ = Object.create(null);
        var usedSubIds = Object.create(null);
        rawSubs.slice(0, MAX_SUBS_PER_CUSTOM_CATEGORY).forEach(function (sub, idx) {
            if (!sub || typeof sub !== "object") return;
            var subLabel = String(sub.label || sub.id || "").trim();
            if (!subLabel) return;
            var rawSubId = String(sub.id || slugify(subLabel) || ("sub-" + idx)).trim();
            var subId = uniqueSubId(rawSubId, usedSubIds);
            var subQueries = Array.isArray(sub.queries) && sub.queries.length
                ? sub.queries.map(function (q) { return String(q || "").trim(); }).filter(Boolean)
                : [subLabel];
            subs.push({ id: subId, label: subLabel, queries: subQueries });
            subQueries.forEach(function (q) {
                var k = q.toLowerCase();
                if (!seenQ[k]) { seenQ[k] = 1; queries.push(q); }
            });
        });
        if (!queries.length) {
            var fallback = Array.isArray(raw.queries) ? raw.queries : [label];
            fallback.forEach(function (q) {
                var clean = String(q || "").trim();
                var k = clean.toLowerCase();
                if (clean && !seenQ[k]) { seenQ[k] = 1; queries.push(clean); }
            });
        }
        return {
            id: id,
            label: label,
            icon: typeof raw.icon === "string" && raw.icon.trim() ? raw.icon.trim() : "✨",
            blurb: typeof raw.blurb === "string" ? raw.blurb.trim() : "Custom category",
            custom: true,
            subs: subs,
            queries: queries.length ? queries : [label],
            addedAt: typeof raw.addedAt === "number" ? raw.addedAt : 0
        };
    }

    function loadCustomCategories(storage, key) {
        if (!storage || typeof storage.getItem !== "function" || !key) return [];
        var raw;
        try { raw = storage.getItem(key); } catch (e) { return []; }
        if (typeof raw !== "string" || !raw) return [];
        var parsed;
        try { parsed = JSON.parse(raw); } catch (e) { return []; }
        if (!Array.isArray(parsed)) return [];
        var out = [];
        var seen = Object.create(null);
        for (var i = 0; i < parsed.length && out.length < MAX_CUSTOM_CATEGORIES; i += 1) {
            var cat = normalizeCustomCategory(parsed[i]);
            if (!cat) continue;
            var idKey = cat.id.toLowerCase();
            if (seen[idKey]) continue;
            seen[idKey] = 1;
            out.push(cat);
        }
        return out;
    }

    function saveCustomCategories(list, storage, key) {
        if (!storage || typeof storage.setItem !== "function" || !key) return false;
        var safe = Array.isArray(list) ? list.slice(0, MAX_CUSTOM_CATEGORIES) : [];
        try {
            storage.setItem(key, JSON.stringify(safe));
            return true;
        } catch (e) {
            return false;
        }
    }

    function addCustomCategory(list, label, starterTopics, existingIds, nowMs) {
        var cleanLabel = typeof label === "string" ? label.trim() : "";
        if (!cleanLabel) return { ok: false, reason: "empty", category: null };
        if (cleanLabel.length < 2) return { ok: false, reason: "too-short", category: null };
        var current = Array.isArray(list) ? list : [];
        if (current.length >= MAX_CUSTOM_CATEGORIES) {
            return { ok: false, reason: "limit", category: null };
        }
        var labelKey = cleanLabel.toLowerCase();
        for (var i = 0; i < current.length; i += 1) {
            if (current[i] && String(current[i].label || "").trim().toLowerCase() === labelKey) {
                return { ok: false, reason: "duplicate", category: null };
            }
        }
        var phrases = parseStarterTopics(starterTopics);
        var subs = buildSubsFromPhrases(phrases.length ? phrases : [cleanLabel]);
        var allIds = (existingIds || []).concat(current.map(function (c) { return c.id; }));
        var category = {
            id: uniqueSlug(slugify(cleanLabel), allIds),
            label: cleanLabel,
            icon: "✨",
            blurb: phrases.length ? ("Subcategories: " + phrases.slice(0, 3).join(", ")) : "Custom category",
            custom: true,
            subs: subs,
            queries: subs.map(function (s) { return s.queries[0]; }),
            addedAt: typeof nowMs === "number" ? nowMs : Date.now()
        };
        current.push(category);
        return { ok: true, reason: "", category: category };
    }

    function removeCustomCategory(list, categoryId) {
        var id = String(categoryId || "");
        if (!Array.isArray(list) || !id) return { ok: false, removed: null };
        for (var i = list.length - 1; i >= 0; i -= 1) {
            if (list[i] && list[i].id === id) {
                var removed = list.splice(i, 1)[0];
                return { ok: true, removed: removed };
            }
        }
        return { ok: false, removed: null };
    }

    function loadBoosted(storage, key) {
        if (!storage || typeof storage.getItem !== "function" || !key) return {};
        var raw;
        try { raw = storage.getItem(key); } catch (e) { return {}; }
        if (typeof raw !== "string" || !raw) return {};
        try {
            var parsed = JSON.parse(raw);
            return (parsed && typeof parsed === "object" && !Array.isArray(parsed)) ? parsed : {};
        } catch (e) {
            return {};
        }
    }

    function saveBoosted(map, storage, key) {
        if (!storage || typeof storage.setItem !== "function" || !key) return false;
        try {
            storage.setItem(key, JSON.stringify(map && typeof map === "object" ? map : {}));
            return true;
        } catch (e) {
            return false;
        }
    }

    /**
     * Build a token-weight map + normalized phrase list from profile signals:
     *   { topics: [{phrase, weight}], likedTopics: [str], searchHistory: [str], likedTitles: [str] }
     */
    function buildInterestProfile(signals) {
        var tokenWeights = Object.create(null);
        var phrases = [];
        var seenPhrase = Object.create(null);
        var excluded = Object.create(null);
        if (signals && typeof signals === "object") {
            (Array.isArray(signals.ignoredTopics) ? signals.ignoredTopics : []).forEach(function (p) {
                var k = String(p || "").trim().toLowerCase();
                if (k) excluded[k] = 1;
            });
            (Array.isArray(signals.burnedTopics) ? signals.burnedTopics : []).forEach(function (p) {
                var k = String(p || "").trim().toLowerCase();
                if (k) excluded[k] = 1;
            });
        }
        function ingest(text, weight) {
            var clean = String(text || "").trim().toLowerCase();
            if (!clean || excluded[clean]) return;
            if (!seenPhrase[clean]) {
                seenPhrase[clean] = 1;
                phrases.push({ text: clean, weight: weight });
            }
            var toks = tokenize(clean);
            for (var i = 0; i < toks.length; i += 1) {
                tokenWeights[toks[i]] = (tokenWeights[toks[i]] || 0) + weight;
            }
        }
        if (!signals || typeof signals !== "object") return { tokenWeights: tokenWeights, phrases: phrases };
        (Array.isArray(signals.topics) ? signals.topics : []).forEach(function (t) {
            if (!t) return;
            if (typeof t === "object" && t.retiredAt) return;
            var phrase = typeof t === "string" ? t : t.phrase;
            if (typeof t === "object" && typeof t.weight === "number") {
                if (!Number.isFinite(t.weight) || t.weight <= 0) return;
            }
            var baseW = typeof t === "object" && Number.isFinite(t.weight) ? Math.min(12, t.weight) : 4;
            var mult = (typeof t === "object" && t.uncorroborated) ? 0.5 : (typeof t === "object" && t.role === "core" ? 1.4 : 1);
            ingest(phrase, baseW * mult);
        });
        (Array.isArray(signals.likedTopics) ? signals.likedTopics : []).forEach(function (p) {
            ingest(p, 5);
        });
        (Array.isArray(signals.searchHistory) ? signals.searchHistory : []).slice(-30).forEach(function (q) {
            ingest(q, 3);
        });
        (Array.isArray(signals.likedTitles) ? signals.likedTitles : []).slice(-40).forEach(function (title) {
            ingest(title, 1.2);
        });
        return { tokenWeights: tokenWeights, phrases: phrases };
    }

    function scoreCategory(category, interest) {
        var score = 0;
        var matchedMap = Object.create(null);
        var subScores = Object.create(null);

        function scoreText(text, multiplier, subId) {
            var lower = String(text || "").toLowerCase();
            if (!lower) return;
            var toks = tokenize(lower);
            var seenTok = Object.create(null);
            for (var i = 0; i < toks.length; i += 1) {
                var tok = toks[i];
                if (seenTok[tok]) continue;
                seenTok[tok] = 1;
                var w = interest.tokenWeights[tok];
                if (w) {
                    score += w * multiplier;
                    matchedMap[tok] = Math.max(matchedMap[tok] || 0, w * multiplier);
                    if (subId) subScores[subId] = (subScores[subId] || 0) + w * multiplier;
                }
            }
            for (var j = 0; j < interest.phrases.length; j += 1) {
                var p = interest.phrases[j];
                if (p.text.length >= 4 && lower.indexOf(p.text) !== -1) {
                    score += p.weight * 1.5 * multiplier;
                    matchedMap[p.text] = Math.max(matchedMap[p.text] || 0, p.weight * 1.5);
                    if (subId) subScores[subId] = (subScores[subId] || 0) + p.weight * 1.5 * multiplier;
                }
            }
        }

        scoreText(category.label, 1.4, null);
        scoreText(category.blurb, 0.7, null);
        (Array.isArray(category.subs) ? category.subs : []).forEach(function (sub) {
            scoreText(sub.label, 1.3, sub.id);
            (Array.isArray(sub.queries) ? sub.queries : []).forEach(function (q) {
                scoreText(q, 0.9, sub.id);
            });
        });

        var matchedKeys = Object.keys(matchedMap);
        var hasMultiWordPhrase = matchedKeys.some(function (k) { return k.indexOf(" ") !== -1 && k.length >= 6; });
        var qualified = matchedKeys.length >= 2 || hasMultiWordPhrase || score >= 12;
        var matchedTerms = matchedKeys
            .sort(function (a, b) { return matchedMap[b] - matchedMap[a]; })
            .slice(0, 3);
        var rankedSubIds = Object.keys(subScores)
            .sort(function (a, b) { return subScores[b] - subScores[a]; });
        return {
            category: category,
            score: qualified ? Math.round(score * 100) / 100 : 0,
            matchedTerms: matchedTerms,
            matchedSubIds: rankedSubIds,
            rankedSubIds: rankedSubIds
        };
    }

    /** Build dynamic "Your Clusters" category cards from corroborated tasteProfile.clusters (A3 Hybrid). */
    function buildDynamicClusterCategories(tasteProfile) {
        var clusters = tasteProfile && Array.isArray(tasteProfile.clusters) ? tasteProfile.clusters : [];
        var out = [];
        var seen = Object.create(null);
        for (var i = 0; i < clusters.length && out.length < 6; i += 1) {
            var cl = clusters[i];
            if (!cl || typeof cl.name !== "string" || !cl.name.trim()) continue;
            var label = cl.name.trim();
            var id = "cluster-" + slugify(label);
            if (seen[id]) continue;
            seen[id] = 1;
            var query = label.toLowerCase().replace(/[&/]+/g, " ").replace(/\s+/g, " ").trim();
            var evidence = Array.isArray(cl.evidence) ? cl.evidence : [];
            var subs = [];
            if (query) subs.push({ id: "core", label: label, queries: [query] });
            evidence.slice(0, 3).forEach(function (ev, idx) {
                var cleanEv = String(ev || "").replace(/\s*\([^)]*\)\s*$/, "").trim();
                var qTokens = tokenize(cleanEv).slice(0, 4).join(" ");
                if (qTokens && qTokens.split(" ").length >= 2) {
                    subs.push({ id: "ev-" + idx, label: qTokens, queries: [qTokens] });
                }
            });
            out.push({
                id: id,
                label: label,
                icon: "🧭",
                blurb: evidence.length ? ("From your likes: " + evidence.length + " videos") : "Personal taste cluster",
                dynamic: true,
                subs: subs,
                queries: subs.map(function (s) { return s.queries[0]; })
            });
        }
        return out;
    }

    function rankCategoriesForProfile(categories, profileSignals, opts) {
        var options = opts || {};
        var pickedLimit = typeof options.pickedLimit === "number" && options.pickedLimit >= 0
            ? options.pickedLimit
            : DEFAULT_PICKED_LIMIT;
        var all = Array.isArray(categories) ? categories : [];
        var customCategories = [];
        var curated = [];
        all.forEach(function (cat) {
            if (!cat) return;
            if (cat.custom) customCategories.push(cat);
            else curated.push(cat);
        });

        var interest = buildInterestProfile(profileSignals);
        var scored = curated.map(function (cat, idx) {
            var entry = scoreCategory(cat, interest);
            entry._idx = idx;
            return entry;
        });

        var pickedForYou = scored
            .filter(function (entry) { return entry.score > 0; })
            .sort(function (a, b) { return (b.score - a.score) || (a._idx - b._idx); })
            .slice(0, pickedLimit)
            .map(function (entry) {
                return {
                    category: entry.category,
                    score: entry.score,
                    matchedTerms: entry.matchedTerms,
                    matchedSubIds: entry.matchedSubIds,
                    rankedSubIds: entry.rankedSubIds
                };
            });

        var pickedIds = Object.create(null);
        pickedForYou.forEach(function (entry) { pickedIds[entry.category.id] = 1; });
        var exploreAll = curated.filter(function (cat) { return !pickedIds[cat.id]; });
        var dynamicClusters = buildDynamicClusterCategories(profileSignals && profileSignals.tasteProfile);

        return {
            pickedForYou: pickedForYou,
            dynamicClusters: dynamicClusters,
            customCategories: customCategories,
            exploreAll: exploreAll
        };
    }

    root.WGDiscoverPersonalize = {
        tokenize: tokenize,
        slugify: slugify,
        parseStarterTopics: parseStarterTopics,
        loadCustomCategories: loadCustomCategories,
        saveCustomCategories: saveCustomCategories,
        addCustomCategory: addCustomCategory,
        removeCustomCategory: removeCustomCategory,
        loadBoosted: loadBoosted,
        saveBoosted: saveBoosted,
        buildDynamicClusterCategories: buildDynamicClusterCategories,
        rankCategoriesForProfile: rankCategoriesForProfile
    };
    if (typeof globalThis !== "undefined" && globalThis !== root) globalThis.WGDiscoverPersonalize = root.WGDiscoverPersonalize;
}
