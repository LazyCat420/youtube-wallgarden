/**
 * Unified clickbait, AI-slop, mining-hygiene, quality audit, corroboration,
 * facet association, and usefulness scoring for YouTube Wallgarden.
 * Publishes `WGQuality` onto `window` and `globalThis`.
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

    const FACET_ASSOCIATION_GRAPH = {
        "vegan": ["vegan", "plant-based", "plant based", "meatless", "seitan", "tofu", "tempeh", "veganism", "dairy-free"],
        "plant-based": ["plant-based", "plant based", "vegan", "meatless", "seitan", "tofu", "tempeh"],
        "vegetarian": ["vegetarian", "meatless", "ovo-lacto", "plant-based"],
        "meatless": ["meatless", "vegan", "plant-based", "plant based", "seitan"],
        "keto": ["keto", "ketogenic", "carnivore diet", "low carb keto"],
        "asmr": ["asmr", "whispering", "tingles", "mukbang asmr"],
        "mukbang": ["mukbang", "eating show", "food challenge"],
        "prank": ["prank", "pranks", "social experiment prank"],
        "reaction": ["reaction", "reacts to", "first time reacting"],
        "reacts": ["reacts", "reaction", "reacts to"],
        "unboxing": ["unboxing", "haul", "mystery box"],
        "crypto": ["crypto", "cryptocurrency", "bitcoin", "altcoin", "web3", "memecoin", "nft"],
        "nft": ["nft", "nfts", "web3", "crypto art", "metaverse"],
        "forex": ["forex", "day trading", "binary options", "scalping signals"],
        "astrology": ["astrology", "horoscope", "zodiac sign", "natal chart", "tarot"],
        "tarot": ["tarot", "tarot reading", "astrology", "horoscope", "manifestation"],
        "manifestation": ["manifestation", "law of attraction", "subliminal", "chakra"],
        "chakra": ["chakra", "chakras", "reiki", "crystal healing", "aura cleansing"],
        "roblox": ["roblox", "brookhaven", "robux", "blox fruits"],
        "fortnite": ["fortnite", "vbucks", "battle royale montage"],
        "kpop": ["kpop", "k-pop", "bts", "blackpink"],
        "creepypasta": ["creepypasta", "backrooms", "scp foundation"],
        "gossip": ["gossip", "celebrity gossip", "shade room"],
        "drama": ["drama", "youtube drama", "streamer drama"]
    };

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

    const QUALITY_AUDIT_CACHE_KEY = "wg_channel_quality_audit_v2";
    const LEGACY_QUALITY_AUDIT_CACHE_KEY = "wg_channel_quality_audit_v1";
    const QUALITY_AUDIT_TTL_MS = 30 * 86400e3;
    const QUALITY_AUDIT_MAX_PER_FETCH = 5;
    const QUALITY_AUDIT_LABELS = new Set([
        "HUMAN_PRACTITIONER", "MUSIC_ARTIST", "MUSIC_MEDIA",
        "AI_SLOP_FARM", "CLICKBAIT_GRIFT", "CLIP_FARM", "OTHER", "MIXED"
    ]);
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
        let contentSignals = 0;
        let score = 0;

        if (URGENCY_GRIFT_RE.test(title)) { score += 0.45; signals.push("urgency-grift"); contentSignals += 1; }
        if (CURIOSITY_OUTRAGE_RE.test(title)) { score += 0.35; signals.push("curiosity-outrage"); contentSignals += 1; }
        if (LISTICLE_RE.test(title)) { score += 0.25; signals.push("listicle-punct"); contentSignals += 1; }
        if (countShoutyWords(title) >= 2) { score += 0.25; signals.push("shouty-caps"); contentSignals += 1; }
        if (AI_DESC_BOILERPLATE_RE.test(desc)) { score += 0.30; signals.push("ai-desc-boilerplate"); contentSignals += 1; }

        const isClipFarm = !exempt && CLIP_FARM_RE.test(channel);
        if (isClipFarm) { score += 0.50; signals.push("clip-farm"); }
        const isFaceless = !exempt && FACELESS_NAME_RE.test(channel);
        if (isFaceless && contentSignals > 0) { score += 0.20; signals.push("faceless-template"); }

        const clamped = Math.min(1, Math.round(score * 100) / 100);
        const hardReject = !exempt && (isClipFarm || (contentSignals >= 2 && clamped >= 0.75));
        return { score: clamped, hardReject, isClipFarm, isFaceless, signals };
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

    function isValidQualityAuditEntry(entry, now) {
        if (!entry || !entry.t || (now - entry.t) > QUALITY_AUDIT_TTL_MS) return false;
        if (entry.mode !== "quality") return false;
        const label = String(entry.label || "").trim().toUpperCase();
        if (label && !QUALITY_AUDIT_LABELS.has(label)) return false;
        return !(entry.verdict === "ABSTAIN" && entry.reason === "bad-output");
    }

    function loadQualityAuditCache() {
        if (_qualityAuditCache) return _qualityAuditCache;
        try {
            if (typeof localStorage !== "undefined") localStorage.removeItem(LEGACY_QUALITY_AUDIT_CACHE_KEY);
            const raw = typeof localStorage !== "undefined" ? localStorage.getItem(QUALITY_AUDIT_CACHE_KEY) : null;
            _qualityAuditCache = raw ? JSON.parse(raw) : {};
        } catch (_e) { _qualityAuditCache = {}; }
        if (!_qualityAuditCache || typeof _qualityAuditCache !== "object") _qualityAuditCache = {};
        return _qualityAuditCache;
    }

    function getCachedQualityAudit(profile) {
        if (!profile) return null;
        const cache = loadQualityAuditCache();
        const keys = [String(profile.name || "").trim().toLowerCase(), String(profile.channelId || "").trim().toLowerCase()].filter(Boolean);
        const now = Date.now();
        for (let i = 0; i < keys.length; i += 1) {
            const entry = cache[keys[i]];
            if (isValidQualityAuditEntry(entry, now)) return entry;
        }
        return null;
    }

    function applyAuditClassifications(items, byLowerName, onDropKeys) {
        const cache = loadQualityAuditCache();
        const droppedKeys = new Set();
        const now = Date.now();
        items.forEach((c) => {
            if (!c || !c.verdict) return;
            const label = String(c.label || "").trim().toUpperCase();
            if (label && !QUALITY_AUDIT_LABELS.has(label)) {
                if (typeof debug === "function") debug(`[Quality Audit] Ignored unrecognized label "${label}"`);
                return;
            }
            const reason = String((c.evidence && c.evidence.why) || "");
            if (c.verdict === "ABSTAIN" && reason === "bad-output") return;
            const nameKey = String(c.name || "").trim().toLowerCase();
            if (!nameKey) return;
            const rec = { mode: "quality", verdict: c.verdict, label, reason, t: now };
            cache[nameKey] = rec;
            const matched = byLowerName.get(nameKey);
            const idKey = matched && matched.channelId ? matched.channelId.toLowerCase() : "";
            if (idKey) cache[idKey] = rec;
            if (c.verdict === "DROP") { droppedKeys.add(nameKey); if (idKey) droppedKeys.add(idKey); }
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
                if (!data || data.mode !== "quality") {
                    if (data && typeof debug === "function") debug("[Quality Audit] Ignored non-quality classifier response");
                    return;
                }
                const items = Array.isArray(data.classifications) ? data.classifications : [];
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

    function passesHardQualityGates(v, opts) {
        if (!v || typeof v !== "object") return { ok: false, reason: "invalid" };
        const o = opts || {};
        const exempt = Boolean(o.likedExempt || (o.trust && o.trust.trustScore >= 0.5));
        if (exempt) return { ok: true, reason: null };
        const cachedAudit = getCachedQualityAudit({ name: v.channelName, channelId: v.channelId });
        if (cachedAudit && cachedAudit.verdict === "DROP") return { ok: false, reason: "ai-slop-audit" };
        const cb = analyzeClickbait(v, { likedExempt: false, trustedExempt: false });
        if (cb && cb.hardReject) return { ok: false, reason: "clickbait" };
        return { ok: true, reason: null };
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
        return !passesHardQualityGates(v, { likedExempt, trust: trustObj }).ok;
    }

    function computeMinedWeightAndRole(tier, primary, corroborated, likeCount, baseWeights) {
        const base = (baseWeights && baseWeights[tier]) || (baseWeights && baseWeights.B) || 9;
        const weight = (primary && corroborated)
            ? Math.min(16, base + 2 * Math.min(3, likeCount || 0))
            : (primary ? (tier === "A" ? 7 : 6) : 6);
        const role = (primary && corroborated) ? "core" : "adjacent";
        return { weight, role };
    }

    function isTopicCorroborated(ev) {
        if (!ev) return false;
        const likes = Number(ev.distinctLikes || 0);
        const plays = Number(ev.plays || 0);
        const opens = Number(ev.opens || 0);
        return Boolean(ev.existingHand || likes >= 2 || (likes >= 1 && (plays > 0 || opens > 0)) || plays >= 2);
    }

    function isMinedTopicsCleared(minedEntry) {
        return Boolean(minedEntry && Array.isArray(minedEntry.topics) && minedEntry.topics.length === 0);
    }

    function effectiveLikedVideoTopics(id, st, minedVideos, normFn, matchLabelFn, incomingId, incomingPhrase) {
        const labels = new Set();
        const v = (st && st.v) || {};
        if (v.discoveryTopic) labels.add(normFn(v.discoveryTopic));
        const minedEntry = (minedVideos || {})[id];
        if (!isMinedTopicsCleared(minedEntry)) {
            (v.matchedTopics || []).forEach((t) => { if (matchLabelFn(t)) labels.add(normFn(t)); });
        }
        ((minedEntry && minedEntry.topics) || []).forEach((t) => labels.add(normFn(t)));
        if (id === incomingId && incomingPhrase) labels.add(incomingPhrase);
        return labels;
    }

    function labelsMatchTopic(labels, target, targetCluster, clusterFn) {
        if (labels.has(target)) return true;
        if (!targetCluster || targetCluster.startsWith("solo:") || typeof clusterFn !== "function") return false;
        for (const lbl of labels) {
            if (clusterFn(lbl) === targetCluster) return true;
        }
        return false;
    }

    function countDistinctLikedVideosForTopic(ratingStates, minedVideos, phrase, opts) {
        const o = opts || {};
        const normFn = o.normalizeTopic || ((s) => String(s || "").trim().toLowerCase());
        const target = normFn(phrase);
        if (!target) return 0;
        const clusterFn = o.topicClusterOf;
        const targetCluster = typeof clusterFn === "function" ? clusterFn(target) : "";
        const matchLabelFn = o.isTopicMatchLabel || (() => true);
        const incomingId = o.incomingId || "";
        const incomingPhrase = o.incomingPhrase ? normFn(o.incomingPhrase) : "";
        let count = 0;
        Object.entries(ratingStates || {}).forEach(([id, st]) => {
            if (!st || st.r !== 5) return;
            const labels = effectiveLikedVideoTopics(id, st, minedVideos, normFn, matchLabelFn, incomingId, incomingPhrase);
            if (labelsMatchTopic(labels, target, targetCluster, clusterFn)) count += 1;
        });
        return count;
    }

    function applyOneMinedTopicPlacement(ctx) {
        const existing = ctx.exact || ctx.nearDup || null;
        const storedPhrase = existing ? existing.phrase : ctx.phrase;
        const normStored = ctx.normalizeTopic(storedPhrase);
        const existingHand = Boolean(existing && existing.origin === "hand");
        const distinctLikes = Math.max(
            countDistinctLikedVideosForTopic(ctx.ratingStates, ctx.minedVideos, normStored, {
                normalizeTopic: ctx.normalizeTopic, topicClusterOf: ctx.topicClusterOf,
                isTopicMatchLabel: ctx.isTopicMatchLabel, incomingId: ctx.videoId, incomingPhrase: normStored
            }),
            ctx.phrase !== normStored ? countDistinctLikedVideosForTopic(ctx.ratingStates, ctx.minedVideos, ctx.phrase, {
                normalizeTopic: ctx.normalizeTopic, topicClusterOf: ctx.topicClusterOf,
                isTopicMatchLabel: ctx.isTopicMatchLabel, incomingId: ctx.videoId, incomingPhrase: ctx.phrase
            }) : 0
        );
        const plays = Math.max(ctx.signalTotal(normStored, "play"), ctx.signalTotal(ctx.phrase, "play"));
        const opens = Math.max(ctx.signalTotal(normStored, "open"), ctx.signalTotal(ctx.phrase, "open"));
        const corroborated = isTopicCorroborated({ existingHand, distinctLikes, plays, opens });
        let primary = ctx.rawPrimary || corroborated;
        if (!ctx.exact && ctx.nearDup && ctx.sameSignature) primary = true;
        const placed = computeMinedWeightAndRole(ctx.tier, primary, corroborated, ctx.likeCount, ctx.baseWeights);

        let added = 0;
        if (!existing) {
            ctx.topics.push({
                phrase: ctx.phrase, weight: placed.weight, addedAt: Date.now(), src: ctx.src, origin: "like-mined",
                ...(ctx.intakeEarned && ctx.isTooBroad ? { earnedAt: Date.now() } : {}),
                ...(corroborated ? {} : { uncorroborated: true }),
                role: placed.role, bornRole: placed.role
            });
            added = 1;
        } else if (existing.weight > 0) {
            if (corroborated) {
                if (existing.weight < placed.weight) existing.weight = placed.weight;
                if (!ctx.earnedOrigins.includes(existing.origin)) existing.origin = "like-mined";
                delete existing.uncorroborated;
                if (placed.role === "core") {
                    existing.role = "core";
                    if (!existing.bornRole) existing.bornRole = "core";
                    existing.graduatedAt = existing.graduatedAt || Date.now();
                    ctx.clearRetirement(existing);
                }
            } else {
                if (!ctx.earnedOrigins.includes(existing.origin)) existing.origin = "like-mined";
                existing.uncorroborated = true;
                if (!existingHand) {
                    existing.weight = Math.min(Math.max(existing.weight, placed.weight), 7);
                    existing.role = "adjacent";
                    if (!existing.bornRole) existing.bornRole = "adjacent";
                }
            }
        }
        return { storedPhrase, corroborated, primary, weight: placed.weight, role: placed.role, added, mergedNearDup: Boolean(!ctx.exact && ctx.nearDup) };
    }

    function reconcileTopicCorroborationRecord(topicObj, ctx) {
        if (!topicObj || topicObj.origin === "hand") return false;
        const k = ctx.normalizeTopic(topicObj.phrase);
        const distinctLikes = countDistinctLikedVideosForTopic(ctx.ratingStates, ctx.minedVideos, k, ctx);
        const plays = ctx.signalTotal(k, "play");
        const opens = ctx.signalTotal(k, "open");
        const corroborated = isTopicCorroborated({ existingHand: false, distinctLikes, plays, opens });
        if (corroborated) {
            if (!topicObj.uncorroborated) return false;
            delete topicObj.uncorroborated;
            const minCoreW = (ctx.baseWeights && ctx.baseWeights.A) || 10;
            if (topicObj.weight > 0 && topicObj.weight < minCoreW) topicObj.weight = minCoreW;
            topicObj.role = "core";
            topicObj.graduatedAt = topicObj.graduatedAt || Date.now();
            return true;
        }
        if (topicObj.origin === "like-mined" && distinctLikes <= 1 && !topicObj.uncorroborated) {
            topicObj.uncorroborated = true;
            topicObj.role = "adjacent";
            if (topicObj.bornRole === "core") topicObj.bornRole = "adjacent";
            if (topicObj.weight > 7) topicObj.weight = 7;
            return true;
        }
        return false;
    }

    function computeTopicOriginMix(topics, normalizeFn, totalsFn, isGeneratedFn, openFn) {
        const list = Array.isArray(topics) ? topics : [];
        const minedAll = list.filter((t) => t && t.origin === "like-mined");
        const singletons = minedAll.filter((t) => t.uncorroborated).length;
        const byOrigin = {
            likeMined: { shown: 0, played: 0, opens: 0 },
            generated: { shown: 0, played: 0, opens: 0 },
            earned: { shown: 0, played: 0, opens: 0 }
        };
        list.forEach((t) => {
            if (!t) return;
            const k = normalizeFn(t.phrase);
            const { imp, plays } = totalsFn(k);
            const bucket = t.origin === "like-mined"
                ? byOrigin.likeMined
                : (isGeneratedFn(t) ? byOrigin.generated : byOrigin.earned);
            bucket.shown += imp;
            bucket.played += plays;
            bucket.opens += openFn(k);
        });
        return {
            byOrigin,
            singletonShare: minedAll.length ? Math.round(100 * singletons / minedAll.length) : 0
        };
    }

    const PLACEHOLDER_CHANNEL_NAMES = new Set(["youtube curation", "unknown channel", "unknown"]);

    function isPlaceholderChannelName(name) {
        const key = String(name || "").trim().toLowerCase();
        return !key || PLACEHOLDER_CHANNEL_NAMES.has(key);
    }

    function channelLikeCounterKey(v) {
        if (!v) return "";
        const cid = String(v.channelId || "").trim().toLowerCase();
        if (cid) return cid;
        const nm = String(v.channelName || "").trim().toLowerCase();
        return isPlaceholderChannelName(nm) ? "" : nm;
    }

    function resolveVideoTrust(trustMod, video) {
        if (!trustMod) return null;
        if (typeof trustMod.getVideoTrust === "function") return trustMod.getVideoTrust(video);
        if (typeof trustMod.getChannelTrust === "function") return trustMod.getChannelTrust(video.channelId, video.channelName);
        return null;
    }

    function filterAndRankDiscoverVideos(videos, opts) {
        const o = opts || {};
        const eraMatches = o.eraMatches;
        const qctx = o.qualityContext || o.appState || {};
        const isBlocked = o.isBlocked || qctx.isChannelBlocked;
        const videoRatings = qctx.videoRatings || {};
        const watchedHistory = qctx.watchedHistory || {};
        const likedChannels = qctx.likedChannels instanceof Set ? qctx.likedChannels : null;
        const muteShorts = typeof qctx.muteShorts === "boolean"
            ? qctx.muteShorts
            : Boolean(qctx.settings && qctx.settings.muteShorts);
        const isShortFn = typeof qctx.isShortVideo === "function"
            ? qctx.isShortVideo
            : ((v) => (Number(v.duration) > 0 && Number(v.duration) < 60) || /#shorts\b/i.test(String(v.title || "")));
        const trustMod = o.trustMod;

        const filtered = (videos || []).filter((video) => {
            if (!video || (eraMatches && !eraMatches(video))) return false;
            if (isBlocked) {
                try { if (isBlocked(video.channelId || "", video.channelName || "")) return false; } catch (_e) { /* ignore */ }
            }
            if (videoRatings[video.id] < 0) return false;
            if (watchedHistory[video.id]) return false;
            if (muteShorts && isShortFn(video)) return false;
            const trust = resolveVideoTrust(trustMod, video);
            const likedExempt = Boolean(likedChannels && likedChannels.has(String(video.channelName || "").toLowerCase()));
            return passesHardQualityGates(video, { likedExempt, trust }).ok;
        });

        return filtered.sort((a, b) => {
            const scoreOf = (v) => {
                const trust = resolveVideoTrust(trustMod, v);
                const likedExempt = Boolean(likedChannels && likedChannels.has(String(v.channelName || "").toLowerCase()));
                const trustedExempt = Boolean(trust && trust.trustScore >= 0.5);
                const cb = analyzeClickbait(v, { likedExempt, trustedExempt });
                const u = scoreUsefulness(v, { trust, likedExempt, trustedExempt });
                return u.bonus * 2 + (trust ? trust.trustScore : 0) - cb.score * 2;
            };
            return scoreOf(b) - scoreOf(a);
        });
    }

    function resolveResetRole(prev, ctx, corroborated, isLikeMined) {
        if (ctx.retired) return "adjacent";
        if (corroborated && isLikeMined) return "core";
        if (prev && ctx.topicRoles.includes(prev.role)) return prev.role;
        return corroborated ? "core" : "adjacent";
    }

    function computeResetWeight(prev, ctx, corroborated, isHand) {
        if (ctx.retired) return 6;
        let weight = (prev && typeof prev.weight === "number")
            ? prev.weight
            : Math.max(2, Math.min(16, Math.round(2 + 4 * ctx.likes)));
        if (ctx.likes > 0 && corroborated) weight = Math.max(weight, ctx.baseWeights.A);
        if (ctx.playProven && corroborated) weight = Math.max(weight, 8);
        if (isHand) weight = Math.max(weight, prev.weight || 5);
        return weight;
    }

    function buildResetTopicRecord(k, prev, ctx) {
        const isHand = Boolean(prev && prev.origin === "hand");
        const isLikeMined = ctx.likes > 0 || Boolean(prev && prev.origin === "like-mined");
        const distinctLikes = countDistinctLikedVideosForTopic(ctx.ratingStates, ctx.minedVideos, k, ctx);
        const corroborated = isTopicCorroborated({ existingHand: isHand, distinctLikes, plays: ctx.plays, opens: ctx.opens });
        const origin = isHand ? "hand" : (isLikeMined ? "like-mined" : "engaged");
        const role = resolveResetRole(prev, ctx, corroborated, isLikeMined);
        const bornRole = ctx.retired ? "adjacent" : ((prev && prev.bornRole) || role);
        const weight = computeResetWeight(prev, ctx, corroborated, isHand);
        const rec = {
            phrase: prev ? prev.phrase : k,
            weight,
            addedAt: (prev && prev.addedAt) || ctx.now,
            origin,
            role,
            bornRole
        };
        if (origin === "like-mined" && !corroborated && !ctx.retired) {
            rec.uncorroborated = true;
            rec.role = "adjacent";
            rec.bornRole = "adjacent";
            rec.weight = Math.min(rec.weight, 7);
        }
        return rec;
    }

    function filterPoolSuggestions(pool, ctx) {
        return (pool || []).filter((v) => {
            if (!v || !v.crawledAt || v.crawledAt <= ctx.threeDaysAgo) return false;
            const vt = ctx.normalizeTopic(v._topic || v.discoveryTopic || "");
            if (vt && ctx.isIgnoredTopic(vt, ctx.poolLikeCounts)) return false;
            const likedExempt = ctx.poolLikedChans.has(String(v.channelName || "").toLowerCase());
            if (ctx.floorReason(v, { gossipMusicTopic: ctx.isMusicTopic(vt), likedChannelSupply: false }, likedExempt)) return false;
            const trust = resolveVideoTrust(ctx.trustMod, v);
            return passesHardQualityGates(v, { likedExempt, trust }).ok;
        });
    }

    function reconcileAllTopicsCorroboration(topics, ctx) {
        let changed = false;
        (topics || []).forEach((t) => { if (reconcileTopicCorroborationRecord(t, ctx)) changed = true; });
        return changed;
    }

    function reconcileUncorroboratedAfterCluster(topics, queue, usedTopics, ctx) {
        const promoted = [];
        const normFn = (ctx && ctx.normalizeTopic) || ((s) => String(s || "").trim().toLowerCase());
        (topics || []).forEach((t) => {
            if (!t || !t.uncorroborated) return;
            if (!reconcileTopicCorroborationRecord(t, ctx)) return;
            promoted.push(t.phrase);
            const k = normFn(t.phrase);
            if (ctx && ctx.newlyAddedSet && ctx.newlyAddedSet.has(k)) t.bornRole = "core";
            if (queue && (queue.includes(t.phrase) || (ctx && ctx.primarySet && ctx.primarySet.has(k)))) {
                enqueueMinedTopic(queue, usedTopics || [], t.phrase, true);
            }
        });
        return promoted;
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

    function selectClearedMined(mined) {
        const out = {};
        if (!mined || typeof mined !== "object") return out;
        Object.entries(mined).forEach(([vid, rec]) => { if (isMinedTopicsCleared(rec)) out[vid] = rec; });
        return out;
    }

    function toOntologyGraphVideo(v, positive, minedMap, normFn, matchLabelFn) {
        const raw = (v && (v._matchedTopics || v.matchedTopics)) || [];
        if (!positive || !v) return { ...(v || {}), matchedTopics: raw };
        if (!isMinedTopicsCleared((minedMap || {})[v.id || ""])) return { ...v, matchedTopics: raw };
        const labels = effectiveLikedVideoTopics(v.id || "", { v: { ...v, matchedTopics: raw } }, minedMap, normFn, matchLabelFn);
        const patterns = raw.filter((t) => !matchLabelFn(t));
        return { ...v, matchedTopics: [...labels, ...patterns] };
    }

    function applyMinedOntologyUpdate(graph, st, videoId, acceptedLabels, opts) {
        if (!st || st.r !== 5 || !acceptedLabels.length) return;
        const existing = (st.v && st.v.matchedTopics) || [];
        const existingNorm = new Set(existing.map((t) => opts.normalizeTopic(t)));
        const added = acceptedLabels.filter((l) => !existingNorm.has(opts.normalizeTopic(l)));
        if (!added.length) return;
        if (graph && existing.length > 0) {
            opts.revertFn(graph, { ...(st.v || {}), id: videoId, matchedTopics: existing }, 5);
        }
        const merged = [...existing, ...added];
        if (st.v) st.v.matchedTopics = merged;
        if (graph) {
            opts.applyFn(graph, { ...(st.v || {}), id: videoId, matchedTopics: existing.length > 0 ? merged : added }, 1);
        }
    }

    function reconcileClearedMinedState(stateObj, cleared, prevMined, opts) {
        let graphChanged = false;
        let likedChanged = false;
        const nextMined = stateObj.minedVideos || {};
        const clearedPhrases = new Set();
        Object.keys(cleared || {}).forEach((vid) => {
            if (nextMined[vid] === prevMined[vid] || isMinedTopicsCleared(prevMined[vid])) return;
            ((prevMined[vid] && prevMined[vid].topics) || []).forEach((t) => clearedPhrases.add(opts.normalizeTopic(t)));
            const st = (stateObj.ratingStates || {})[vid];
            if (!stateObj.ontologyGraph || !st || st.r !== 5 || !st.v) return;
            const base = { id: vid, ...st.v };
            const oldV = toOntologyGraphVideo(base, true, prevMined, opts.normalizeTopic, opts.isTopicMatchLabel);
            const newV = toOntologyGraphVideo(base, true, nextMined, opts.normalizeTopic, opts.isTopicMatchLabel);
            if (oldV.matchedTopics.join("\0") !== newV.matchedTopics.join("\0")) {
                opts.revertFn(stateObj.ontologyGraph, oldV, 5);
                opts.applyFn(stateObj.ontologyGraph, newV, 1);
                graphChanged = true;
            }
        });
        const meta = stateObj.likedTopicsMeta || {};
        if (clearedPhrases.size > 0 && Array.isArray(stateObj.likedTopics)) {
            const supported = new Set();
            Object.values(nextMined).forEach((m) => ((m && m.topics) || []).forEach((t) => supported.add(opts.normalizeTopic(t))));
            const drop = new Set([...clearedPhrases].filter((p) => p && meta[p] && meta[p].viaMine && !supported.has(p)));
            if (drop.size > 0) {
                stateObj.likedTopics = stateObj.likedTopics.filter((t) => !drop.has(opts.normalizeTopic(t)));
                drop.forEach((p) => delete meta[p]);
                likedChanged = true;
            }
        }
        return { graphChanged, likedChanged };
    }

    const api = {
        FACET_ASSOCIATION_GRAPH, stripInvisibleTitle, hasUsableTitle, isStandaloneMusicLike,
        isNonMineableLike, analyzeClickbait, specialistViewScore, durationFitScore, scoreUsefulness,
        channelClickbaitGate, getCachedQualityAudit, scheduleQualityChannelAudit, evaluateChannelQualityGate,
        passesHardQualityGates, attributeDislikeTopicFromTitle, computeVideoQualityAdjustments,
        shouldRejectDiscoveryVideo, computeMinedWeightAndRole, isTopicCorroborated, isMinedTopicsCleared,
        effectiveLikedVideoTopics, selectClearedMined, toOntologyGraphVideo, applyMinedOntologyUpdate,
        reconcileClearedMinedState, countDistinctLikedVideosForTopic, applyOneMinedTopicPlacement,
        reconcileTopicCorroborationRecord, reconcileAllTopicsCorroboration, reconcileUncorroboratedAfterCluster,
        buildResetTopicRecord, filterPoolSuggestions, computeTopicOriginMix, isPlaceholderChannelName,
        channelLikeCounterKey, resolveVideoTrust, filterAndRankDiscoverVideos, enqueueMinedTopic
    };
    if (typeof window !== "undefined") window.WGQuality = api;
    if (typeof globalThis !== "undefined") globalThis.WGQuality = api;
}
