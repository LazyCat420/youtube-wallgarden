/**
 * Unified clickbait, AI-slop, mining-hygiene, quality audit, and usefulness
 * scoring for YouTube Wallgarden (shared by Home Smart Feed and Discover Feed).
 * Classic script (zero DOM access at load), publishing `WGQuality`.
 */
{
    "use strict";

    const INVISIBLE_AND_SYMBOL_RE = /[\u200B-\u200F\u2060\u3164\uFEFF\p{C}\p{S}]+/gu;
    const REAL_CHAR_RE = /[\p{L}\p{N}]/gu;

    const TECH_ACRONYMS = new Set([
        "CUDA", "LLVM", "GPU", "CPU", "LLM", "API", "SQL", "HTML", "CSS", "UNIX",
        "NASA", "FOMC", "CPI", "ETF", "GDP", "USA", "MIT", "DIY", "FPS", "TAS",
        "ARG", "OST", "DNB", "RPG", "RTX", "AMD", "ARM", "PCB", "CNC", "CAD",
        "TCP", "UDP", "HTTP", "JSON", "YAML", "WASM", "SIMD", "VLLM", "POSIX",
        "ZFS", "EPYC", "ASML", "VPD", "KEXP", "FPGA", "BIOS", "UEFI", "NVME",
        "RAID", "OLED", "HDR", "MIDI", "DAW", "USDA", "NOAA", "CERN", "IMAX",
        "VHS", "DVD", "NES", "SNES", "PS1", "PS2", "GTA", "TF2", "CS2", "UFC",
        "NBA", "NFL", "MLB", "NHL", "NORD", "NPR"
    ]);

    const URGENCY_GRIFT_RE = /\b(learn \d+% of|build\s*&\s*sell|full course \d+ hours?|right now!|everything you need to know|just killed|is dead|changed (?:everything )?forever|viral (?:ai )?(?:tool|shorts?|tutorials?)|nobody talks about|nobody tells you|stop (?:doing|using|eating)|before it'?s too late|turned down \$\d+|they hid|ultimate beginner'?s guide|for dummies|step by step roadmap|emergency episode|doctors are shocked|will be replaced|financial freedom|make \$\d+)\b/i;
    const CURIOSITY_OUTRAGE_RE = /\b(you won'?t believe|gone wrong|shocking|insane|the (?:ugly |dark |hidden )?truth (?:about|behind)|i finally tried|i tested (?:the )?(?:viral|\d+)|is it that bad|tragic mistake|mind-bending|ruined my life|just keeps getting worse|finally being honest|is unhinged|what happens when you|the untold (?:story|truth) (?:of|about)|secretly solved|secretly works|terrifying (?:warning|pattern|reality)|how one line of .+ ruined)\b/i;
    const LISTICLE_RE = /(\btop\s*(?:5|10|15|20)\b|\b\d+\s+(?:things|ways|reasons|mistakes|secrets|hacks|signs|foods|myths)\b|[!?]{2,})/i;
    const CLIP_FARM_RE = /\b(?:clips?|highlights?|shorts?|reactions?|podcast clips?)\s*$/i;
    const FACELESS_NAME_RE = /\b(?:nutshell|insight|solutions|nutrition|addiction|untold|hidden|predictive)\b/i;
    const AI_DESC_BOILERPLATE_RE = /\b(in this video,?\s+we (?:explore|dive|delve)|welcome back to|delve into|in today'?s fast[- ]paced world|stay tuned until the end|use code \w+|free masterclass|sign up for my|link in bio)\b/i;
    const PRACTITIONER_CUES_RE = /\b(lecture|talk|workshop|teardown|walkthrough|benchmark|case study|implementation|architecture|paper|conference|factory tour|restoration|how it works|from scratch|making of|field notes|full concert|live session|tiny desk|kexp|course|mit |stanford |berkeley |siggraph|gdc |fosdem|cppcon|rustconf|derivation|discretization|biosynthesis|slipcasting|kiln|mold making|gearbox|shader|kernel|zfs|planted tank|compost tea|finite element)\b/i;
    const DESC_SUBSTANCE_RE = /(\b\d{1,2}:\d{2}\b|github\.com|arxiv\.org|paper|source code|schematic|recipe|ingredients|materials)/i;
    const LONGFORM_MUSIC_ALLOW_RE = /\b(full concert|live concert|live at|live on kexp|tiny desk|kexp|full album|documentary|making of|session|mix|hour|playlist)\b/i;
    const STANDALONE_MUSIC_RE = /\b(official (?:music )?video|official audio|lyric video|visualizer|freestyle|single|audio)\b/i;

    const QUALITY_AUDIT_CACHE_KEY = "wg_channel_quality_audit_v1";
    const QUALITY_AUDIT_TTL_MS = 30 * 86400e3;
    const QUALITY_AUDIT_MAX_PER_FETCH = 5;
    let _qualityAuditCache = null;
    const _qualityAuditInFlight = new Set();

    function stripInvisibleTitle(title) {
        if (typeof title !== "string") return "";
        return title.replace(INVISIBLE_AND_SYMBOL_RE, " ").replace(/\s+/g, " ").trim();
    }

    function hasUsableTitle(title) {
        const cleaned = stripInvisibleTitle(title);
        const matches = cleaned.match(REAL_CHAR_RE);
        return !!(matches && matches.length >= 3);
    }

    function isStandaloneMusicLike(video, minedTopics) {
        if (!video || typeof video !== "object") return false;
        const title = String(video.title || "");
        const channel = String(video.channelName || "");
        const dur = Number(video.duration || 0);
        if (LONGFORM_MUSIC_ALLOW_RE.test(title) || dur >= 600) return false;
        const isYtm = video.surface === "ytm" || Boolean(video.musicCredits);
        const isTopicOrVevo = Boolean(video.isTopicChannel) || /\s-\sTopic$/i.test(channel) || /vevo$/i.test(channel);
        if (isYtm || isTopicOrVevo) return true;
        if (STANDALONE_MUSIC_RE.test(title) && dur > 0 && dur < 600) return true;
        if (Array.isArray(minedTopics) && minedTopics.length > 0 && dur > 0 && dur < 420) {
            return minedTopics.every((t) =>
                /\b(pop|rap|hip hop|beats|singles|r&b|trap|phonk|rock|metal|punk|electronic|electronica|ambient|dnb|jazz)\b/i.test(String(t || ""))
            );
        }
        return false;
    }

    function isNonMineableLike(video, minedTopics, channelLikeCount) {
        if (!video || typeof video !== "object") return "invalid";
        if (!hasUsableTitle(video.title)) return "blank-title";
        const dur = Number(video.duration || 0);
        if (dur > 0 && dur < 90 && Number(channelLikeCount || 0) < 2) return "short-clip";
        if (isStandaloneMusicLike(video, minedTopics)) return "standalone-music";
        return null;
    }

    function countShoutyWords(title) {
        const words = String(title || "").match(/\b[A-Z]{4,}\b/g) || [];
        let count = 0;
        for (let i = 0; i < words.length; i += 1) {
            if (!TECH_ACRONYMS.has(words[i])) count += 1;
        }
        return count;
    }

    function analyzeClickbait(video, opts) {
        const o = opts || {};
        const exempt = Boolean(o.likedExempt || o.trustedExempt);
        const title = String((video && video.title) || "");
        const channel = String((video && video.channelName) || "");
        const desc = String((video && video.description) || "");
        const signals = [];
        let score = 0;

        if (URGENCY_GRIFT_RE.test(title)) { score += 0.45; signals.push("urgency-grift"); }
        if (CURIOSITY_OUTRAGE_RE.test(title)) { score += 0.35; signals.push("curiosity-outrage"); }
        if (LISTICLE_RE.test(title)) { score += 0.25; signals.push("listicle-punct"); }
        if (countShoutyWords(title) >= 2) { score += 0.25; signals.push("shouty-caps"); }
        if (AI_DESC_BOILERPLATE_RE.test(desc)) { score += 0.30; signals.push("ai-desc-boilerplate"); }

        const isClipFarm = !exempt && CLIP_FARM_RE.test(channel);
        if (isClipFarm) { score += 0.50; signals.push("clip-farm"); }
        const isFaceless = !exempt && FACELESS_NAME_RE.test(channel);
        if (isFaceless && score > 0) { score += 0.20; signals.push("faceless-template"); }

        const clamped = Math.min(1, Math.round(score * 100) / 100);
        return { score: clamped, hardReject: !exempt && (isClipFarm || clamped >= 0.75), isClipFarm, isFaceless, signals };
    }

    function specialistViewScore(views, likedOrTrusted) {
        const v = Number(views);
        if (!Number.isFinite(v) || v <= 0) return 0.55;
        if (likedOrTrusted) return Math.min(1, 0.5 + 0.5 * Math.min(1, Math.log10(Math.max(10, v)) / 6));
        if (v < 500) return 0.35;
        if (v < 5000) return 0.75;
        if (v <= 400000) return 1.0;
        if (v <= 2000000) return 0.85;
        return 0.60;
    }

    function durationFitScore(durationSecs) {
        const d = Number(durationSecs);
        if (!Number.isFinite(d) || d <= 0) return 0.65;
        if (d < 60) return 0.05;
        if (d < 120) return 0.25;
        if (d < 240) return 0.50;
        if (d < 480) return 0.75;
        if (d <= 75 * 60) return 1.0;
        if (d <= 150 * 60) return 0.85;
        return 0.65;
    }

    function scoreUsefulness(video, ctx) {
        const title = String((video && video.title) || "");
        const desc = String((video && video.description) || "");
        const signals = [];
        let bonus = 0;

        if (PRACTITIONER_CUES_RE.test(title)) { bonus += 0.35; signals.push("practitioner-title"); }
        if (PRACTITIONER_CUES_RE.test(desc)) { bonus += 0.15; signals.push("practitioner-desc"); }
        if (DESC_SUBSTANCE_RE.test(desc)) { bonus += 0.15; signals.push("desc-substance"); }
        if (AI_DESC_BOILERPLATE_RE.test(desc)) { bonus -= 0.25; signals.push("desc-promo"); }

        const trust = ctx && ctx.trust;
        if (trust && typeof trust.trustScore === "number" && trust.trustScore >= 0.5) {
            bonus += 0.25 * trust.trustScore;
            signals.push("trusted-channel");
        }
        if (trust && typeof trust.joinedYear === "number") {
            if (trust.joinedYear <= 2022) { bonus += 0.10; signals.push("established-channel"); }
            else if (trust.joinedYear >= 2024 && !(ctx && (ctx.likedExempt || ctx.trustedExempt))) {
                bonus -= 0.15;
                signals.push("new-unendorsed-channel");
            }
        }
        return { bonus: Math.max(0, Math.min(1, Math.round(bonus * 100) / 100)), signals };
    }

    function channelClickbaitGate(profile, ctx) {
        const c = ctx || {};
        if (!profile || c.likedExempt || c.trustedExempt) {
            return { drop: false, ambiguous: false, demote: 0, reason: null, cbRate: 0 };
        }
        const name = String(profile.name || "");
        const titles = Array.isArray(profile.titles) ? profile.titles : [];
        let cbHits = 0;
        let pracHits = 0;
        for (let i = 0; i < titles.length; i += 1) {
            if (analyzeClickbait({ title: titles[i], channelName: "" }, {}).score >= 0.35) cbHits += 1;
            if (PRACTITIONER_CUES_RE.test(titles[i])) pracHits += 1;
        }
        const n = titles.length;
        const cbRate = n > 0 ? cbHits / n : 0;
        const pracRate = n > 0 ? pracHits / n : 0;
        if (CLIP_FARM_RE.test(name)) return { drop: true, ambiguous: false, demote: 0, reason: "channel-clip-farm", cbRate };
        if (n >= 3 && cbRate >= 0.45 && pracRate < 0.34) return { drop: true, ambiguous: false, demote: 0, reason: "channel-clickbait", cbRate };
        const ambiguous = n >= 3 && (cbRate >= 0.20 || FACELESS_NAME_RE.test(name)) && pracRate < 0.50;
        return { drop: false, ambiguous, demote: cbRate >= 0.25 ? -4 : 0, reason: null, cbRate };
    }

    function loadQualityAuditCache() {
        if (_qualityAuditCache) return _qualityAuditCache;
        try {
            const raw = typeof localStorage !== "undefined" ? localStorage.getItem(QUALITY_AUDIT_CACHE_KEY) : null;
            _qualityAuditCache = raw ? JSON.parse(raw) : {};
        } catch (_e) { _qualityAuditCache = {}; }
        if (!_qualityAuditCache || typeof _qualityAuditCache !== "object") _qualityAuditCache = {};
        return _qualityAuditCache;
    }

    function getCachedQualityAudit(profile) {
        if (!profile) return null;
        const cache = loadQualityAuditCache();
        const keys = [
            String(profile.name || "").trim().toLowerCase(),
            String(profile.channelId || "").trim().toLowerCase()
        ].filter(Boolean);
        const now = Date.now();
        for (let i = 0; i < keys.length; i += 1) {
            const entry = cache[keys[i]];
            if (entry && entry.t && (now - entry.t) <= QUALITY_AUDIT_TTL_MS) return entry;
        }
        return null;
    }

    function applyAuditClassifications(items, byLowerName, onDropKeys) {
        const cache = loadQualityAuditCache();
        const droppedKeys = new Set();
        const now = Date.now();
        items.forEach((c) => {
            if (!c || !c.verdict) return;
            const nameKey = String(c.name || "").trim().toLowerCase();
            if (!nameKey) return;
            const rec = { verdict: c.verdict, label: c.label || "", reason: (c.evidence && c.evidence.why) || "", t: now };
            cache[nameKey] = rec;
            const matched = byLowerName.get(nameKey);
            const idKey = matched && matched.channelId ? matched.channelId.toLowerCase() : "";
            if (idKey) cache[idKey] = rec;
            if (c.verdict === "DROP") {
                droppedKeys.add(nameKey);
                if (idKey) droppedKeys.add(idKey);
            }
        });
        try {
            if (typeof localStorage !== "undefined") localStorage.setItem(QUALITY_AUDIT_CACHE_KEY, JSON.stringify(cache));
        } catch (_e) { /* storage quota */ }
        if (droppedKeys.size && typeof onDropKeys === "function") onDropKeys(droppedKeys);
    }

    function scheduleQualityChannelAudit(ambiguousProfiles, onDropKeys) {
        if (!ambiguousProfiles || ambiguousProfiles.size === 0) return;
        if (typeof fetch !== "function" || (typeof navigator !== "undefined" && navigator.onLine === false)) return;
        const batch = [];
        for (const [key, profile] of ambiguousProfiles.entries()) {
            if (batch.length >= QUALITY_AUDIT_MAX_PER_FETCH) break;
            const name = String((profile && profile.name) || "").trim();
            const titles = Array.isArray(profile && profile.titles) ? profile.titles.filter(Boolean).slice(0, 8) : [];
            if (!name || !titles.length || _qualityAuditInFlight.has(key) || getCachedQualityAudit(profile)) continue;
            _qualityAuditInFlight.add(key);
            batch.push({
                key, name, channelId: String((profile && profile.channelId) || "").trim(), titles,
                subs: typeof (profile && profile.subs) === "number" ? profile.subs : undefined,
                verified: typeof (profile && profile.verified) === "boolean" ? profile.verified : undefined
            });
        }
        if (!batch.length) return;
        const byLowerName = new Map(batch.map((b) => [b.name.toLowerCase(), b]));
        const payload = {
            mode: "quality",
            channels: batch.map((b) => ({
                name: b.name, titles: b.titles,
                ...(typeof b.subs === "number" ? { subs: b.subs } : {}),
                ...(typeof b.verified === "boolean" ? { verified: b.verified } : {})
            }))
        };
        fetch("/api/wallgarden/classify-channels", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(payload)
        })
            .then((r) => (r && r.ok ? r.json() : null))
            .then((data) => {
                const items = data && Array.isArray(data.classifications) ? data.classifications : [];
                if (items.length) applyAuditClassifications(items, byLowerName, onDropKeys);
            })
            .catch(() => { /* fail-open */ })
            .finally(() => { batch.forEach((b) => _qualityAuditInFlight.delete(b.key)); });
    }

    function evaluateChannelQualityGate(v, profile, opts) {
        const o = opts || {};
        const trustedExempt = Boolean(o.trustedExempt);
        const cachedAudit = !trustedExempt ? getCachedQualityAudit(profile) : null;
        if (cachedAudit && cachedAudit.verdict === "DROP") return { drop: true, reason: "ai-slop-audit" };
        const cbGate = channelClickbaitGate(profile, { likedExempt: o.likedExempt, trustedExempt, trust: o.trust });
        if (cbGate.drop) return { drop: true, reason: cbGate.reason };
        if (cbGate.demote) v._channelDemote = cbGate.demote;
        if (cbGate.ambiguous && !cachedAudit && !trustedExempt && o.ambiguousProfiles && o.ambiguousProfiles.size < QUALITY_AUDIT_MAX_PER_FETCH) {
            const pKey = String(profile.name || profile.channelId || "").trim().toLowerCase();
            if (pKey) o.ambiguousProfiles.set(pKey, profile);
        }
        return { drop: false, reason: null };
    }

    function attributeDislikeTopicFromTitle(video, topics, tokenizeFn) {
        if (!video || !video.title || !Array.isArray(topics) || !topics.length || typeof tokenizeFn !== "function") return "";
        const titleToks = new Set(tokenizeFn(video.title));
        let bestTopic = "";
        let bestOverlap = 0;
        for (let i = 0; i < topics.length; i += 1) {
            const t = topics[i];
            if (!t || !t.phrase || t.weight <= 0) continue;
            const pToks = tokenizeFn(t.phrase);
            let overlap = 0;
            for (let j = 0; j < pToks.length; j += 1) {
                if (titleToks.has(pToks[j])) overlap += 1;
            }
            if (overlap >= 2 && overlap > bestOverlap) {
                bestOverlap = overlap;
                bestTopic = t.phrase;
            }
        }
        return bestTopic;
    }

    function computeVideoQualityAdjustments(video, ctx, trust) {
        const likedExempt = Boolean(ctx && ctx.likedExempt);
        const trustedExempt = Boolean(trust && trust.trustScore >= 0.5);
        const cb = analyzeClickbait(video, { likedExempt, trustedExempt });
        const useful = scoreUsefulness(video, { trust, likedExempt, trustedExempt });
        const trustBoost = trustedExempt ? 0.18 * trust.trustScore : 0;
        const clickbaitPen = (cb && !likedExempt && !trustedExempt) ? -0.35 * cb.score : 0;
        const chanDemote = typeof video._channelDemote === "number" ? Math.max(-0.4, video._channelDemote * 0.05) : 0;
        return {
            clickbaitPenalty: clickbaitPen + chanDemote,
            usefulnessBoost: useful.bonus * 0.25 + trustBoost,
            hardReject: Boolean(cb && cb.hardReject)
        };
    }

    function shouldRejectDiscoveryVideo(v, likedExempt, trustObj) {
        if (likedExempt || (trustObj && trustObj.trustScore >= 0.5)) return false;
        const cb = analyzeClickbait(v, { likedExempt: false, trustedExempt: false });
        return Boolean(cb && cb.hardReject);
    }

    function computeMinedWeightAndRole(tier, primary, corroborated, likeCount, baseWeights) {
        const base = (baseWeights && baseWeights[tier]) || (baseWeights && baseWeights.B) || 9;
        const weight = (primary && corroborated)
            ? Math.min(16, base + 2 * Math.min(3, likeCount || 0))
            : (primary ? (tier === "A" ? 7 : 6) : 6);
        const role = (primary && corroborated) ? "core" : "adjacent";
        return { weight, role };
    }

    function filterAndRankDiscoverVideos(videos, opts) {
        const o = opts || {};
        const eraMatches = o.eraMatches;
        const isBlocked = o.isBlocked;
        const appState = o.appState || {};
        const trustMod = o.trustMod;
        const muteShorts = !(appState.settings && appState.settings.muteShorts === false);
        const filtered = (videos || []).filter((video) => {
            if (!video || (eraMatches && !eraMatches(video))) return false;
            if (isBlocked) {
                try { if (isBlocked(video.channelId || "", video.channelName || "")) return false; } catch (_e) { /* ignore */ }
            }
            if (appState.videoRatings && appState.videoRatings[video.id] < 0) return false;
            if (appState.watchedHistory && appState.watchedHistory[video.id]) return false;
            if (muteShorts && Number(video.duration) > 0 && Number(video.duration) < 90) return false;
            const trust = trustMod && typeof trustMod.getChannelTrust === "function"
                ? trustMod.getChannelTrust(video.channelId, video.channelName) : null;
            const cb = analyzeClickbait(video, { trustedExempt: !!(trust && trust.trustScore >= 0.5) });
            return !(cb && cb.hardReject);
        });
        return filtered.sort((a, b) => {
            const scoreOf = (v) => {
                const trust = trustMod && typeof trustMod.getChannelTrust === "function"
                    ? trustMod.getChannelTrust(v.channelId, v.channelName) : null;
                const trustedExempt = !!(trust && trust.trustScore >= 0.5);
                const cb = analyzeClickbait(v, { trustedExempt });
                const u = scoreUsefulness(v, { trust, trustedExempt });
                return u.bonus * 2 + (trust ? trust.trustScore : 0) - cb.score * 2;
            };
            return scoreOf(b) - scoreOf(a);
        });
    }

    function enqueueMinedTopic(queue, usedTopics, storedPhrase, corroborated) {
        const existingQueueIdx = queue.indexOf(storedPhrase);
        if (corroborated) {
            if (existingQueueIdx > 0) {
                queue.splice(existingQueueIdx, 1);
                queue.unshift(storedPhrase);
            } else if (existingQueueIdx === -1) {
                const usedIdx = usedTopics.indexOf(storedPhrase);
                if (usedIdx !== -1) usedTopics.splice(usedIdx, 1);
                queue.unshift(storedPhrase);
            }
        } else if (existingQueueIdx === -1 && !usedTopics.includes(storedPhrase)) {
            queue.push(storedPhrase);
        }
    }

    const api = {
        stripInvisibleTitle,
        hasUsableTitle,
        isStandaloneMusicLike,
        isNonMineableLike,
        analyzeClickbait,
        specialistViewScore,
        durationFitScore,
        scoreUsefulness,
        channelClickbaitGate,
        getCachedQualityAudit,
        scheduleQualityChannelAudit,
        evaluateChannelQualityGate,
        attributeDislikeTopicFromTitle,
        computeVideoQualityAdjustments,
        shouldRejectDiscoveryVideo,
        computeMinedWeightAndRole,
        filterAndRankDiscoverVideos,
        enqueueMinedTopic
    };
    if (typeof window !== "undefined") window.WGQuality = api;
    if (typeof globalThis !== "undefined") globalThis.WGQuality = api;
}
