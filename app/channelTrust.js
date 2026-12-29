/**
 * Client-side cache and lookup bridge for the server-side Channel Web-of-Trust
 * graph (`/sync/trust/graph`, `/sync/trust/channels`, `/sync/trust/refresh`).
 * Publishes `WGChannelTrust` with: `loadTrustGraph`, `getChannelTrust`,
 * `getVideoTrust`, `fetchTrustedSupplyForTopic`, `triggerBackgroundRefresh`,
 * `mergeTrustedVideos`, `mapDiscoveryScraperItems`, `resetCache`.
 */
{
    "use strict";

    const GRAPH_TTL_MS = 30 * 60 * 1000;
    const TOPIC_TTL_MS = 20 * 60 * 1000;
    const REFRESH_INTERVAL_MS = 6 * 3600 * 1000;
    const REFRESH_RETRY_MS = 5 * 60 * 1000;
    const STORAGE_KEY_PREFIX = "wg_channel_trust_v2:";

    let _activeProfile = "global";
    let _graphEpoch = 0;
    let _graphReqSeq = 0;
    let _graphCache = { at: 0, byId: Object.create(null), byName: Object.create(null), summary: null };
    let _incidentalById = Object.create(null);
    let _incidentalByName = Object.create(null);
    const _topicCache = new Map();
    let _graphInFlight = null;
    let _refreshInFlight = null;
    let _lastRefreshOkAt = 0;
    let _lastRefreshFailAt = 0;

    function normName(name) {
        return String(name || "").trim().toLowerCase().replace(/\s+/g, " ");
    }

    function storageKey(profile) {
        return STORAGE_KEY_PREFIX + String(profile || _activeProfile || "global");
    }

    function ensureProfile(profile) {
        const next = String(profile || _activeProfile || "global");
        if (next !== _activeProfile) {
            _activeProfile = next;
            resetCache();
        }
        return _activeProfile;
    }

    const CANONICAL_LINK_RE = /<link[^>]+rel=["']canonical["'][^>]+href=["']https?:\/\/(?:www\.)?youtube\.com\/channel\/(UC[A-Za-z0-9_-]{20,})["']|<link[^>]+href=["']https?:\/\/(?:www\.)?youtube\.com\/channel\/(UC[A-Za-z0-9_-]{20,})["'][^>]+rel=["']canonical["']/i;
    const META_IDENTIFIER_RE = /<meta[^>]+itemprop=["']identifier["'][^>]+content=["'](UC[A-Za-z0-9_-]{20,})["']|<meta[^>]+content=["'](UC[A-Za-z0-9_-]{20,})["'][^>]+itemprop=["']identifier["']/i;
    const EXTERNAL_ID_RE = /"externalId"\s*:\s*"(UC[A-Za-z0-9_-]{20,})"/;
    const FEATURED_RENDERER_RE = /"(?:gridChannelRenderer|channelRenderer)"\s*:\s*\{/g;
    const FALLBACK_UC_RE = /"channelId"\s*:\s*"(UC[A-Za-z0-9_-]{20,})"/;
    const RETRYABLE_RSS_STATUSES = new Set([429, 500, 502, 503, 504]);

    function normIdKey(raw) {
        const s = String(raw || "").trim();
        return s.startsWith("@") ? s.toLowerCase() : s;
    }

    function indexChannelIds(map, rec) {
        const rawList = [rec.channelId, rec.handle, rec.key].concat(Array.isArray(rec.aliases) ? rec.aliases : []);
        for (let i = 0; i < rawList.length; i += 1) {
            const k = normIdKey(rawList[i]);
            if (k && (i !== 2 || k.startsWith("UC") || k.startsWith("@"))) map[k] = rec;
        }
    }

    function indexRecords(records) {
        const byId = Object.create(null);
        const byName = Object.create(null);
        (Array.isArray(records) ? records : []).forEach((rec) => {
            if (!rec || typeof rec !== "object") return;
            indexChannelIds(byId, rec);
            const nm = normName(rec.name);
            if (nm && (!byName[nm] || !byName[nm].channelId)) byName[nm] = rec;
        });
        _graphCache.byId = byId;
        _graphCache.byName = byName;
    }

    function hydrateFromStorage(profile) {
        const prof = ensureProfile(profile);
        if (_graphCache.at > 0) return;
        try {
            if (typeof localStorage === "undefined") return;
            const raw = localStorage.getItem(storageKey(prof));
            if (!raw) return;
            const parsed = JSON.parse(raw);
            if (parsed && Array.isArray(parsed.topChannels) && (Date.now() - (parsed.at || 0)) < GRAPH_TTL_MS) {
                _graphCache.at = parsed.at;
                _graphCache.summary = parsed;
                indexRecords(parsed.topChannels);
            }
        } catch (_e) { /* ignore corrupt cache */ }
    }

    function persistSummary(summary, profile) {
        try {
            if (typeof localStorage === "undefined" || !summary) return;
            localStorage.setItem(storageKey(profile), JSON.stringify(Object.assign({ at: Date.now() }, summary)));
        } catch (_e) { /* ignore quota */ }
    }

    async function loadTrustGraph(force, profile) {
        const prof = ensureProfile(profile);
        hydrateFromStorage(prof);
        if (!force && _graphCache.at > 0 && (Date.now() - _graphCache.at) < GRAPH_TTL_MS) {
            return _graphCache.summary;
        }
        if (_graphInFlight && !force) return _graphInFlight;
        if (typeof fetch !== "function") return null;
        const reqProfile = prof;
        const reqId = ++_graphReqSeq;
        const startEpoch = _graphEpoch;
        const signal = typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
            ? AbortSignal.timeout(5000) : undefined;
        let reqPromise = null;
        reqPromise = fetch("/sync/trust/graph", signal ? { signal } : undefined)
            .then((resp) => (resp && resp.ok ? resp.json() : null))
            .then((data) => {
                if (reqProfile !== _activeProfile || reqId !== _graphReqSeq || startEpoch !== _graphEpoch) {
                    return null;
                }
                if (data && Array.isArray(data.topChannels)) {
                    _graphEpoch += 1;
                    _graphCache.at = Date.now();
                    _graphCache.summary = data;
                    _incidentalById = Object.create(null);
                    _incidentalByName = Object.create(null);
                    _topicCache.clear();
                    indexRecords(data.topChannels);
                    persistSummary(data, reqProfile);
                }
                return data;
            })
            .catch(() => null)
            .finally(() => { if (_graphInFlight === reqPromise) _graphInFlight = null; });
        _graphInFlight = reqPromise;
        return reqPromise;
    }

    function lookupRecord(cid, nm) {
        const key = normIdKey(cid);
        if (key) {
            const exact = _graphCache.byId[key] || _incidentalById[key] || null;
            if (exact) return exact;
            if (nm) {
                const byName = _graphCache.byName[nm] || _incidentalByName[nm] || null;
                if (byName && !byName.channelId) return byName;
            }
            return null;
        }
        if (nm) return _graphCache.byName[nm] || _incidentalByName[nm] || null;
        return null;
    }

    function getChannelTrust(channelId, channelName) {
        hydrateFromStorage();
        const cid = String(channelId || "").trim();
        const nm = normName(channelName);
        const rec = lookupRecord(cid, nm);
        if (!rec) return { trustScore: 0, tier: "unknown", joinedYear: null, provenance: [] };
        return {
            trustScore: typeof rec.trustScore === "number" ? rec.trustScore : 0,
            tier: rec.tier || "seed",
            joinedYear: typeof rec.joinedYear === "number" ? rec.joinedYear : null,
            provenance: Array.isArray(rec.provenance) ? rec.provenance : []
        };
    }

    function getVideoTrust(video) {
        if (!video || typeof video !== "object") {
            return { trustScore: 0, tier: "unknown", joinedYear: null, provenance: [] };
        }
        const ch = getChannelTrust(video.channelId, video.channelName);
        if (video._form === "trusted-channel" && typeof video._trustScore === "number" && video._trustScore > ch.trustScore) {
            return {
                trustScore: video._trustScore,
                tier: ch.tier !== "unknown" ? ch.tier : "community_vetted",
                joinedYear: ch.joinedYear,
                provenance: Array.isArray(video._trustProvenance) && video._trustProvenance.length
                    ? video._trustProvenance : ch.provenance
            };
        }
        return ch;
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
        if (cached && cached.epoch === _graphEpoch && (Date.now() - cached.at) < TOPIC_TTL_MS) {
            return cached.videos;
        }
        const reqEpoch = _graphEpoch;
        const reqProfile = _activeProfile;
        try {
            const url = "/sync/trust/channels?topic=" + encodeURIComponent(cleanTopic) + "&limit=" + (limit || 10);
            const signal = typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
                ? AbortSignal.timeout(6000) : undefined;
            const resp = await fetch(url, signal ? { signal } : undefined);
            if (!resp || !resp.ok) return [];
            const data = await resp.json();
            if (reqEpoch !== _graphEpoch || reqProfile !== _activeProfile) return [];
            if (data && Array.isArray(data.channels)) {
                data.channels.forEach((ch) => {
                    if (!ch || typeof ch !== "object") return;
                    const cid = String(ch.channelId || "").trim();
                    indexChannelIds(_incidentalById, ch);
                    const nm = normName(ch.name);
                    if (nm && (!cid || !_incidentalByName[nm])) _incidentalByName[nm] = ch;
                });
            }
            const videos = (data && Array.isArray(data.videos) ? data.videos : [])
                .map((v) => mapTrustedVideo(v, cleanTopic))
                .filter(Boolean);
            _topicCache.set(cleanTopic, { at: Date.now(), epoch: reqEpoch, videos });
            return videos;
        } catch (_e) {
            return [];
        }
    }

    function triggerBackgroundRefresh(topics, subscribedChannels, opts) {
        const now = Date.now();
        const force = Boolean(opts && opts.force);
        if (typeof fetch !== "function") return null;
        if (!force) {
            if (_refreshInFlight) return _refreshInFlight;
            if (_lastRefreshOkAt && (now - _lastRefreshOkAt) < REFRESH_INTERVAL_MS) return null;
            if (_lastRefreshFailAt && (now - _lastRefreshFailAt) < REFRESH_RETRY_MS) return null;
        }
        const reqProfile = _activeProfile;
        const cleanSubs = Array.isArray(subscribedChannels)
            ? subscribedChannels.slice(0, 80).map((c) => ({ id: String((c && c.id) || ""), name: String((c && c.name) || "") })).filter((c) => c.id || c.name)
            : [];
        let reqPromise = null;
        reqPromise = fetch("/sync/trust/refresh", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                topics: Array.isArray(topics) ? topics.slice(0, 8) : [],
                subscribedChannels: cleanSubs,
                ...(force ? { force: true } : {})
            })
        }).then(async (r) => {
            if (!r || !r.ok) {
                if (reqProfile === _activeProfile) _lastRefreshFailAt = Date.now();
                return null;
            }
            const data = typeof r.json === "function" ? await r.json().catch(() => null) : null;
            if (reqProfile !== _activeProfile) return null;
            if (data && data.skipped && data.reason === "in_progress") {
                _lastRefreshFailAt = Date.now();
                return null;
            }
            if (data && (data.partial || data.budgetExhausted)) {
                _lastRefreshFailAt = Date.now();
                return loadTrustGraph(true, reqProfile);
            }
            _lastRefreshOkAt = Date.now();
            _lastRefreshFailAt = 0;
            return loadTrustGraph(true, reqProfile);
        }).catch(() => {
            if (reqProfile === _activeProfile) _lastRefreshFailAt = Date.now();
            return null;
        }).finally(() => {
            if (_refreshInFlight === reqPromise) _refreshInFlight = null;
        });
        _refreshInFlight = reqPromise;
        return reqPromise;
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
        _graphEpoch += 1;
        _graphReqSeq += 1;
        _graphCache = { at: 0, byId: Object.create(null), byName: Object.create(null), summary: null };
        _incidentalById = Object.create(null);
        _incidentalByName = Object.create(null);
        _topicCache.clear();
        _graphInFlight = null;
        _refreshInFlight = null;
        _lastRefreshOkAt = 0;
        _lastRefreshFailAt = 0;
    }

    function stripFeaturedBlocks(html) {
        let out = "";
        let last = 0;
        FEATURED_RENDERER_RE.lastIndex = 0;
        let m;
        while ((m = FEATURED_RENDERER_RE.exec(html)) !== null) {
            if (m.index < last) continue;
            out += html.slice(last, m.index);
            let depth = 1;
            let inStr = false;
            let esc = false;
            let pos = m.index + m[0].length;
            while (pos < html.length && depth > 0) {
                const ch = html[pos];
                if (inStr) {
                    if (esc) esc = false;
                    else if (ch === "\\") esc = true;
                    else if (ch === '"') inStr = false;
                } else if (ch === '"') inStr = true;
                else if (ch === "{") depth += 1;
                else if (ch === "}") depth -= 1;
                pos += 1;
            }
            last = pos;
            FEATURED_RENDERER_RE.lastIndex = pos;
        }
        return last > 0 ? out + html.slice(last) : html;
    }

    function extractCanonicalChannelId(html) {
        if (typeof html !== "string" || !html) return null;
        const mLink = html.match(CANONICAL_LINK_RE);
        if (mLink && (mLink[1] || mLink[2])) return mLink[1] || mLink[2];
        const mMeta = html.match(META_IDENTIFIER_RE);
        if (mMeta && (mMeta[1] || mMeta[2])) return mMeta[1] || mMeta[2];
        const mExt = html.match(EXTERNAL_ID_RE);
        if (mExt && mExt[1]) return mExt[1];
        const mFb = stripFeaturedBlocks(html).match(FALLBACK_UC_RE);
        return mFb && mFb[1] ? mFb[1] : null;
    }

    function encodeHandlePath(handle) {
        const raw = String(handle || "").trim().replace(/^@/, "");
        let decoded = raw;
        try { decoded = decodeURIComponent(raw); } catch (_e) { /* keep raw */ }
        return "@" + encodeURIComponent(decoded);
    }

    async function fetchRssOnce(fetchFn, url, externalSignal, timeoutMs) {
        const controller = (!externalSignal && typeof AbortController !== "undefined") ? new AbortController() : null;
        const tid = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
        try {
            const resp = await fetchFn(url, { signal: externalSignal || (controller ? controller.signal : undefined) });
            const ok = Boolean(resp && resp.ok);
            const status = resp ? Number(resp.status || 0) : 0;
            const body = ok && resp && typeof resp.text === "function" ? await resp.text() : "";
            return { ok, status, body, text: async () => body };
        } finally {
            if (tid) clearTimeout(tid);
        }
    }

    function shouldRetryRssStatus(resp) {
        const status = resp ? Number(resp.status || 0) : 0;
        return status !== 404 && status !== 410 && RETRYABLE_RSS_STATUSES.has(status);
    }

    async function fetchRssWithRetry(url, opts) {
        const o = opts || {};
        const fetchFn = typeof o.fetch === "function" ? o.fetch : ((u, init) => fetch(u, init));
        const retryDelayMs = typeof o.retryDelayMs === "number" ? o.retryDelayMs : 250;
        const timeoutMs = typeof o.timeoutMs === "number" ? o.timeoutMs : 8000;
        for (let attempt = 0; attempt < 2; attempt += 1) {
            if (o.signal && o.signal.aborted) throw new Error("Aborted");
            try {
                const resp = await fetchRssOnce(fetchFn, url, o.signal, timeoutMs);
                if ((resp && resp.ok) || attempt === 1 || !shouldRetryRssStatus(resp)) return resp;
            } catch (err) {
                if (attempt === 1 || (o.signal && o.signal.aborted)) throw err;
            }
            if (retryDelayMs > 0) {
                const realTimer = typeof setTimeout === "function" && /\[native code\]/.test(String(setTimeout));
                await (realTimer ? new Promise((r) => setTimeout(r, retryDelayMs)) : Promise.resolve());
            }
        }
        throw new Error("Failed to fetch RSS feed");
    }

    function needsRefresh(summary) {
        if (!summary || summary.incomplete || !summary.lastRefreshedAt) return true;
        return (Date.now() - summary.lastRefreshedAt) > REFRESH_INTERVAL_MS;
    }

    const api = {
        loadTrustGraph,
        needsRefresh,
        getChannelTrust,
        getVideoTrust,
        fetchTrustedSupplyForTopic,
        triggerBackgroundRefresh,
        mergeTrustedVideos,
        mapDiscoveryScraperItems,
        extractCanonicalChannelId,
        encodeHandlePath,
        fetchRssWithRetry,
        resetCache
    };
    if (typeof window !== "undefined") window.WGChannelTrust = api;
    if (typeof globalThis !== "undefined") globalThis.WGChannelTrust = api;
}
