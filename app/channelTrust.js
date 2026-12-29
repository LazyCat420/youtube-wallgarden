/**
 * Client-side cache and lookup bridge for the server-side Channel Web-of-Trust
 * graph (`/sync/trust/graph`, `/sync/trust/channels`, `/sync/trust/refresh`).
 * Classic script (zero DOM access at load), publishing `WGChannelTrust`.
 */
{
    "use strict";

    const GRAPH_TTL_MS = 30 * 60 * 1000;
    const TOPIC_TTL_MS = 20 * 60 * 1000;
    const REFRESH_INTERVAL_MS = 6 * 3600 * 1000;
    const STORAGE_KEY = "wg_channel_trust_v1";

    let _graphCache = { at: 0, byId: Object.create(null), byName: Object.create(null), summary: null };
    const _topicCache = new Map();
    let _graphInFlight = null;
    let _lastRefreshAt = 0;

    function normName(name) {
        return String(name || "").trim().toLowerCase().replace(/\s+/g, " ");
    }

    function indexRecords(records) {
        const byId = Object.create(null);
        const byName = Object.create(null);
        (Array.isArray(records) ? records : []).forEach((rec) => {
            if (!rec || typeof rec !== "object") return;
            if (rec.channelId) byId[String(rec.channelId).trim()] = rec;
            const nm = normName(rec.name);
            if (nm) byName[nm] = rec;
        });
        _graphCache.byId = byId;
        _graphCache.byName = byName;
    }

    function hydrateFromStorage() {
        if (_graphCache.at > 0) return;
        try {
            if (typeof localStorage === "undefined") return;
            const raw = localStorage.getItem(STORAGE_KEY);
            if (!raw) return;
            const parsed = JSON.parse(raw);
            if (parsed && Array.isArray(parsed.topChannels) && (Date.now() - (parsed.at || 0)) < GRAPH_TTL_MS) {
                _graphCache.at = parsed.at;
                _graphCache.summary = parsed;
                indexRecords(parsed.topChannels);
            }
        } catch (_e) { /* ignore corrupt cache */ }
    }

    function persistSummary(summary) {
        try {
            if (typeof localStorage === "undefined" || !summary) return;
            localStorage.setItem(STORAGE_KEY, JSON.stringify(Object.assign({ at: Date.now() }, summary)));
        } catch (_e) { /* ignore quota */ }
    }

    async function loadTrustGraph(force) {
        hydrateFromStorage();
        if (!force && _graphCache.at > 0 && (Date.now() - _graphCache.at) < GRAPH_TTL_MS) {
            return _graphCache.summary;
        }
        if (_graphInFlight) return _graphInFlight;
        if (typeof fetch !== "function") return null;
        _graphInFlight = fetch("/sync/trust/graph", {
            signal: typeof AbortSignal !== "undefined" && AbortSignal.timeout ? AbortSignal.timeout(5000) : undefined
        })
            .then((resp) => (resp && resp.ok ? resp.json() : null))
            .then((data) => {
                if (data && Array.isArray(data.topChannels)) {
                    _graphCache.at = Date.now();
                    _graphCache.summary = data;
                    indexRecords(data.topChannels);
                    persistSummary(data);
                }
                return data;
            })
            .catch(() => null)
            .finally(() => { _graphInFlight = null; });
        return _graphInFlight;
    }

    function getChannelTrust(channelId, channelName) {
        hydrateFromStorage();
        const cid = String(channelId || "").trim();
        const nm = normName(channelName);
        const rec = (cid && _graphCache.byId[cid]) || (nm && _graphCache.byName[nm]) || null;
        if (!rec) return { trustScore: 0, tier: "unknown", joinedYear: null, provenance: [] };
        return {
            trustScore: typeof rec.trustScore === "number" ? rec.trustScore : 0,
            tier: rec.tier || "seed",
            joinedYear: typeof rec.joinedYear === "number" ? rec.joinedYear : null,
            provenance: Array.isArray(rec.provenance) ? rec.provenance : []
        };
    }

    function mapTrustedVideo(v, topic) {
        if (!v || !v.id) return null;
        return {
            id: String(v.id),
            title: String(v.title || ""),
            channelName: String(v.channelName || ""),
            channelId: String(v.channelId || ""),
            published: typeof v.published === "number" ? v.published : null,
            description: String(v.description || ""),
            isDiscover: true,
            discoveryTopic: topic || "",
            _form: "trusted-channel",
            _trustScore: typeof v.trustScore === "number" ? v.trustScore : 0.7,
            _trustProvenance: Array.isArray(v.trustProvenance) ? v.trustProvenance : []
        };
    }

    async function fetchTrustedSupplyForTopic(topic, limit) {
        const cleanTopic = normName(topic);
        if (!cleanTopic || typeof fetch !== "function") return [];
        const cached = _topicCache.get(cleanTopic);
        if (cached && (Date.now() - cached.at) < TOPIC_TTL_MS) return cached.videos;
        try {
            const url = "/sync/trust/channels?topic=" + encodeURIComponent(cleanTopic) + "&limit=" + (limit || 10);
            const resp = await fetch(url, {
                signal: typeof AbortSignal !== "undefined" && AbortSignal.timeout ? AbortSignal.timeout(6000) : undefined
            });
            if (!resp || !resp.ok) return [];
            const data = await resp.json();
            if (data && Array.isArray(data.channels)) {
                data.channels.forEach((ch) => {
                    if (ch && ch.channelId) _graphCache.byId[ch.channelId] = ch;
                    const nm = normName(ch && ch.name);
                    if (nm) _graphCache.byName[nm] = ch;
                });
            }
            const videos = (data && Array.isArray(data.videos) ? data.videos : [])
                .map((v) => mapTrustedVideo(v, cleanTopic))
                .filter(Boolean);
            _topicCache.set(cleanTopic, { at: Date.now(), videos });
            return videos;
        } catch (_e) {
            return [];
        }
    }

    function triggerBackgroundRefresh(topics) {
        const now = Date.now();
        if (now - _lastRefreshAt < REFRESH_INTERVAL_MS || typeof fetch !== "function") return;
        _lastRefreshAt = now;
        fetch("/sync/trust/refresh", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ topics: Array.isArray(topics) ? topics.slice(0, 8) : [] })
        }).then(() => loadTrustGraph(true)).catch(() => { /* best-effort */ });
    }

    function mergeTrustedVideos(target, seenIds, trustedVideos, topic) {
        (trustedVideos || []).forEach((v) => {
            if (!v || !v.id || seenIds.has(v.id)) return;
            seenIds.add(v.id);
            v.discoveryTopic = topic;
            target.push(v);
        });
    }

    function mapDiscoveryScraperItems(items, form, topic, channelFieldsFn) {
        const mapped = [];
        (items || []).forEach((item, idx) => {
            if (!item || !item.video_id) return;
            mapped.push(Object.assign({
                id: item.video_id,
                title: item.title,
                channelName: item.channel,
                channelId: item.channel_id || "",
                published: item.published_at ? Date.parse(item.published_at) : null,
                publishedEstimated: !!item.published_at_estimated,
                description: item.description || "",
                duration: item.duration_secs,
                viewCount: item.view_count,
                isDiscover: true,
                discoveryTopic: topic,
                _form: form,
                _fetchRank: idx
            }, typeof channelFieldsFn === "function" ? channelFieldsFn(item) : {}));
        });
        return mapped;
    }

    function resetCache() {
        _graphCache = { at: 0, byId: Object.create(null), byName: Object.create(null), summary: null };
        _topicCache.clear();
        _graphInFlight = null;
        _lastRefreshAt = 0;
    }

    const api = {
        loadTrustGraph,
        getChannelTrust,
        fetchTrustedSupplyForTopic,
        triggerBackgroundRefresh,
        mergeTrustedVideos,
        mapDiscoveryScraperItems,
        resetCache
    };
    if (typeof window !== "undefined") window.WGChannelTrust = api;
    if (typeof globalThis !== "undefined") globalThis.WGChannelTrust = api;
}
