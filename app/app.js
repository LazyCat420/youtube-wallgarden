// 🌿 Wallgarden - Dashboard Controller

// ── Inline SVG icon system (Lucide-style, stroke = currentColor) ──
const ICONS = {
    x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
    check: '<path d="M20 6 9 17l-5-5"/>',
    search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
    tv: '<rect width="20" height="15" x="2" y="7" rx="2" ry="2"/><polyline points="17 2 12 7 7 2"/>',
    alert: '<path d="m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
    sprout: '<path d="M7 20h10"/><path d="M10 20c5.5-2.5.8-6.4 3-10"/><path d="M9.5 9.4c1.1.8 1.8 2.2 2.3 3.7-2 .4-3.5.4-4.8-.3-1.2-.6-2.3-1.9-3-4.2 2.8-.5 4.4 0 5.5.8z"/><path d="M14.1 6a7 7 0 0 0-1.1 4c1.9-.1 3.3-.6 4.3-1.4 1-1 1.6-2.3 1.7-4.6-2.7.1-4 1-4.9 2z"/>',
    bulb: '<path d="M15 14c.2-1 .7-1.7 1.5-2.5 1-.9 1.5-2.2 1.5-3.5A6 6 0 0 0 6 8c0 1 .2 2.2 1.5 3.5.7.7 1.3 1.5 1.5 2.5"/><path d="M9 18h6"/><path d="M10 22h4"/>',
    sparkles: '<path d="m12 3-1.912 5.813a2 2 0 0 1-1.275 1.275L3 12l5.813 1.912a2 2 0 0 1 1.275 1.275L12 21l1.912-5.813a2 2 0 0 1 1.275-1.275L21 12l-5.813-1.912a2 2 0 0 1-1.275-1.275L12 3Z"/>',
    miniplayer: '<rect width="20" height="16" x="2" y="4" rx="2"/><rect width="8" height="6" x="12" y="12" rx="1" fill="currentColor"/>',
    expand: '<polyline points="15 3 21 3 21 9"/><polyline points="9 21 3 21 3 15"/><line x1="21" y1="3" x2="14" y2="10"/><line x1="3" y1="21" x2="10" y2="14"/>',
    minimize: '<polyline points="4 14 10 14 10 20"/><polyline points="20 10 14 10 14 4"/><line x1="14" y1="10" x2="21" y2="3"/><line x1="10" y1="14" x2="3" y2="21"/>',
    play: '<polygon points="5 3 19 12 5 21 5 3" fill="currentColor"/>',
    pause: '<rect x="6" y="4" width="4" height="16" fill="currentColor"/><rect x="14" y="4" width="4" height="16" fill="currentColor"/>',
};

function icon(name, size = 14, extraClass = "") {
    const paths = ICONS[name] || ICONS.x;
    return `<svg class="icon-svg ${extraClass}" style="width:${size}px;height:${size}px" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
}


// ── Feed & topic architecture (map for future changes) ───────────────
//
// TOPIC MODEL
//   A topic is a plain record in state.topics:
//     { phrase, weight, origin, role?, bornRole?, cluster?, parent?, src?,
//       addedAt?, earnedAt?, graduatedAt?, retiredAt/retiredUntil/retiredBy? }
//   `phrase` is compared via normalizeTopic() (trim + lowercase). `origin`
//   records provenance: "like-mined" (liked video mining), "hand" (user),
//   "brainstorm"/"seed" (generated guesses), "engaged" (a generated topic
//   that earned a play/like). `weight` scales selection; negatives are burns
//   (see burnTopic / isBurned). Role is derived by topicRole()/baseTopicRole()
//   into core / adjacent / explore; generated topics never enter core until
//   evidence promotes them. Retired broad labels stay in the pool at adjacent
//   weight and are probed on a cooldown (TOPIC_RETIRE, composeTopicQueue).
//
//   Related collections:
//     state.likedTopics        A-tier mined topics, used by graph discovery.
//     state.smartFeedTopicsQueue  fetch queue (string[]): composed -> shifted.
//     state.minedVideos        videoId -> { topics, tiers, classes } replay log.
//     state.topicSignals       topic -> per-client { imp, open, play } ledger,
//                              merged with per-client max; read via
//                              topicSignalTotal()/topicImpAndPlayTotals().
//     state.feedMix.shown      emitted-card ledger (topic/channel/era/pos/play),
//                              read by buildMixWindow/buildMixState/reporting.
//     state.topicClusters      cached cluster index over topic phrases.
//     state.topicPolicies      per-topic intent/include/exclude facets.
//   Built-in topics: DEFAULT_TOPICS seeds three negative weights (gossip,
//   drama, brainrot); BUILTIN_TOPIC_POLICIES presets facets for finance topics
//   plus fish tanks/aquariums/synthesis/restoration. Everything else is user-
//   or generation-derived at runtime.
//
// TOPIC GENERATION & CLEANUP
//   applyMinedTopics() ingests liked-video extractions (tier A/B, primary vs
//   side, near-duplicate collapse via findNearDuplicateTopic/mergeNearDuplicateTopic),
//   mineLikedVideosIntoTopics() batches unmined likes, generateBrainstormTopics()
//   and generateTopicsForSeeds() call the wallgarden backend, maybeRunExploreDrip()
//   adds lateral seed children, and applyGroundingVerdict() demotes/burns slop.
//   retireBroadTopics() sweeps broad unearned labels (broadTopicRule /
//   isRetirableBroadTopic); recordTopicSignal() counts browsing and enqueues
//   agent jobs when thresholds cross.
//
// FEED COMPOSITION & RANKING
//   1. composeTopicQueue() builds a 60-slot slate by role quota
//      (QUEUE_COMPOSE: core .60 / adjacent .25 / explore .15 with adaptive
//      explore share), liked-cluster calibration, recency damping, cluster
//      caps and periodic probes.
//   2. fetchVideosForTopic() fetches four scraper forms (recent/broad/depth/
//      proven) per queued topic (the first empty-pool cold fan of a feed uses
//      its fast mode: broad only; fast answers persist 6 h per topic and the
//      next cold fan paints from them while it refreshes, see
//      readFastFanCache()); fetchLikedChannelUploads() adds liked-
//      channel upload supply, started after the round's topic fetches (after
//      the cold fan lands); music topics add artist/track queries.
//   3. gateAndRankDiscoveryVideos() applies spam/channel/gossip/relevance,
//      blocked/watched/disliked/facet gates, scoreDiscoveryVideo() +
//      getScoreAndMatches(), rankScoreFor(), and late LLM classification
//      (opt-in); survivors enter state.smartFeedSuggestionPool.
//   4. fillSmartFeedPreloadBuffer() refills the pool; loadNextSmartFeedBatch()
//      calls takeSlate() -> composeSlate(), which uses composeHardSlate() when
//      the topic mixer is on (hard cluster/channel/topic gaps, era KL
//      calibration, explore seat, relaxation ladder). Until the first 6-card
//      row is full, paintFirstRowCards() paints one card per distinct
//      unblocked cluster as each topic lands. Rendered cards are
//      appended to state.smartFeedVideos and recorded in state.feedMix.shown
//      via recordFeedShown(); play/like events stamp rows via markFeedEvent().
//
// Seeding Default Channels (if empty)
const DEFAULT_CHANNELS = [
    { name: "Fireship", id: "UCsBjURrPoezykLs9EqgamOA" },
    { name: "3Blue1Brown", id: "UCYO_jab_esuFRV4b17AJtAw" },
    { name: "The Primeagen", id: "UC8ENHE5xdFSwx71u3fDH5Xw" },
    { name: "Veritasium", id: "UCHnyfMqiRRG1u-2MsSQLbXA" },
    { name: "Lex Fridman", id: "UCSHZKyawb77ixDdsGog4iWA" }
];

// Seeding Default Topics (if empty)
const DEFAULT_TOPICS = [
    { phrase: "gossip", weight: -10 },
    { phrase: "drama", weight: -10 },
    { phrase: "brainrot", weight: -10 }
];

// Google API Key from vault
let GOOGLE_API_KEY = "";

async function fetchGoogleApiKey() {
    try {
        const resp = await fetch("/vault/secrets?keys=GOOGLE_API_KEY");
        if (resp.ok) {
            const secrets = await resp.json();
            if (secrets.GOOGLE_API_KEY) {
                GOOGLE_API_KEY = secrets.GOOGLE_API_KEY;
                debug("[Google API] Key fetched successfully.");
            }
        }
    } catch (err) {
        console.error("[Google API] Failed to fetch API key:", err);
    }
}

// State Manager
let state = {
    channels: [],
    topics: [],
    blockedChannels: [], // Array of { name: string, id: string, t?: number }
    // Unblock tombstones keyed like blockedChannelSyncMap, so a sync pull
    // cannot resurrect a channel the user unblocked: key -> { name, id, t }.
    blockedChannelTombstones: {},
    // Gossip-channel gate: per-channel evidence cache (30-day TTL) and learned
    // negative signatures from blocks. Both keyed by channelId || lower(name).
    channelProfiles: {},
    channelNegatives: {},
    avoidedVideos: {}, // Map of videoId -> { t: timestamp, channelName: string, reason: string }
    musicFeedVideos: [],
    musicFeedLoading: false,
    musicFeedSeeds: [],
    musicFeedSeedIndex: 0,
    musicFeedInitialized: false,
    cache: {
        videos: {}, // channelId -> array of videos
        lastSync: 0
    },
    currentView: "smart-feed", // 'smart-feed', or search queries
    searchQuery: "",
    // Active publication window from `before:`/`after:` tokens in a search
    // (see app/eraWindow.js). Null when the search is unbounded.
    searchEraRange: null,
    searchHistory: [], // Rolling history of searches (max 10)
    playlists: {}, // id -> { name, createdAt, videos: [] }
    queue: [], // list of queued video objects
    currentlyPlayingId: null, // ID of currently playing video to avoid restarts on state updates
    currentlyPlayingVideo: null, // Full metadata object of currently playing video
    isMiniplayer: false, // Whether the player is in floating bottom-right miniplayer mode
    isVideoPlaying: false, // True while inline HTML5/YouTube video is actively playing
    brainstormTopics: [], // Brainstormed topics from LLM
    brainstormLoading: false,
    lastBrainstormTime: 0,
    lastBrainstormAttempt: 0,
    // Consecutive brainstorm failures — drives exponential backoff in the
    // preload refill loop. Not persisted; a page load starts the streak fresh.
    brainstormFailureStreak: 0,
    videoRatings: {}, // explicit ratings set by user (videoId -> 5 | -5)
    likedVideos: [], // array of video objects liked by the user
    // Timestamped canonical rating log for cross-browser sync. videoId ->
    // { r: 5|-5|0, t: <ms>, v: <minimal video meta> }. r=0 is a tombstone
    // (unliked/undisliked) so removals propagate; newest `t` wins on merge.
    ratingStates: {},
    // Same timestamped-log pattern for the watchlist queue and playlists so
    // REMOVALS propagate too. queueStates: videoId -> { p:1|0, t, v }.
    // playlistStates: plId -> { name, createdAt, deleted, t, videos:{vId:{p,t,v}} }.
    queueStates: {},
    playlistStates: {},
    // Liked videos already mined into topics by the LLM. videoId ->
    // { t: <ms>, topics: [..] }. Synced (LWW per video) so a second browser
    // reuses the extraction instead of re-paying the LLM call.
    minedVideos: {},
    // LLM-written summary of the user's taste, regenerated as likes accrue.
    // { text, clusters, generatedAt, likeCount } | null. Synced whole-value.
    tasteProfile: null,
    settings: {
        useGoogleApiSearch: false,
        useYtdlp: true,
        muteShorts: false,
        preferDirectStream: false,
        altPlayerInstance: "https://yewtu.be",
        weatherCity: "",
        llmEndpoint: "/agent/",
        llmModel: ""
    },
    discoverBatchIndex: 0,
    discoverMaxReached: false,

    // Smart Feed State
    smartFeedVideos: [],
    smartFeedTopicsQueue: [],
    smartFeedUsedTopics: [],
    smartFeedLoading: false,
    smartFeedInitialized: false,
    smartFeedSubscriptionIndex: 0,
    smartFeedPreloadedVideos: [], // kept as reference/compat if needed
    smartFeedPreloadLoading: false,
    smartFeedAwaitingDiversity: false,
    smartFeedSuggestionPool: [],
    burnedQueries: [], // Rolling list of nuked topic queries the LLM should avoid re-suggesting
    rejectedFacets: {}, // Map of facet -> { facet, fromTopic, protectedAnchors, aliases, t, permanent }
    // ── Signal ledger + agent work queue (see plan/signal_gated_topics.md) ──
    // Browsing no longer generates topics. Interest is COUNTED here, and only a
    // count crossing its threshold enqueues work for the agent.
    topicSignals: {},   // { [topic]: { t, c: { [clientId]: {imp,open,play} }, f: {imp,open,play} } }
    agentQueue: [],     // [{ type, key, payload, addedAt }] — the "checklist"
    llmCallStats: {},   // { [endpoint]: { n, lastAt } } — the before/after number
    // Feed-mix ledger: every video the smart feed SHOWED, with its era bucket,
    // topic, channel and what it later earned. Read with wgFeedMix().
    feedMix: { shown: [] },
    // ── Topic cluster map + stream mixer (plan/feed_topic_mixing.md) ──
    // Subject clusters over every known phrase; persisted with a version.
    topicClusters: null,
    // Fractional per-cluster deficits carried across batches (§4.2).
    mixDeficits: {},
    // Relaxation-ladder counters: how often each rule had to give way.
    mixRelaxations: { stem: 0, gap10: 0, gap6: 0, gap3: 0, adjacent: 0, fill: 0 },
    // ── Channel-quality layer (plan/discovery_reset_and_channel_quality.md §5) ──
    // ts of the last daily explore drip (localStorage: explore_drip_at).
    exploreDripAt: 0,
    // {[channelId]: ts} — 6 h cache stamp for the liked-channel supply form.
    likedChannelSupplyAt: {},
    // {[channelId]: {subs, verified, at}} — 7 d TTL subscriber/verified cache.
    channelStats: {},
    // Discovery reset epoch (ms). Signal records older than this are void;
    // synced so a reset survives the next pull from another browser.
    resetAt: 0,
    // Mined / defined topic retrieval policies (intent, positive facets, negative exclusions).
    topicPolicies: {},
    // Cached semantic candidate classifications (videoId -> { classification, reason, t }).
    candidateClassificationCache: {},
    profiles: ["default"],
    currentProfile: "default"
};

const DISCOVER_BATCH_SIZE = 30;
// Drop ledger for the search render path — why candidates disappeared between
// "YouTube has 30 results" and "the grid shows 2". Read with wgSearchDrops().
const _searchDrops = [];
function wgSearchDrops() {
    const byWhy = {};
    _searchDrops.forEach(d => { byWhy[d.why] = (byWhy[d.why] || 0) + 1; });
    console.log(`search drops (session): ${JSON.stringify(byWhy)}`);
    return _searchDrops.slice(-100);
}
const DISCOVER_MAX_RESULTS = 150;

// Verbose per-video logging in the stream read loop; costs real frame time when on
const DEBUG = false;
// Debug logging is silenced in production. Flip DEBUG (or set window.WG_DEBUG in
// the console) to see the [Smart Feed]/[Learn]/[Performance] traces. Real
// problems still go through console.error/console.warn, which are never gated.
function debug(...args) { if (DEBUG || (typeof window !== "undefined" && window.WG_DEBUG)) console.log(...args); }

// Pagination state for Google API search
let topicSearchPageTokens = {};
let sessionTopicSearchCache = {};
let topicSearchLoading = {};
let renderTimeouts = [];
let renderRafs = [];
let searchDebounceTimeout = null;

function clearRenderTimeouts() {
    renderTimeouts.forEach(t => clearTimeout(t));
    renderTimeouts = [];
    renderRafs.forEach(r => cancelAnimationFrame(r));
    renderRafs = [];
}

function getWeightedRandomTopics(topics, scoreFn) {
    // Soft retire: a topic the user was shown 8+ times and never once touched
    // does not get picked again. It stays in the pool at its weight — one
    // deliberate open/play/like flips the predicate and it is instantly back.
    // Never auto-burned; only the user burns.
    const likeCounts = buildTopicLikeCounts();
    const positiveTopics = topics.filter(t => t.weight > 0 && !isIgnoredTopic(t.phrase, likeCounts));
    // Sort using weighted random sampling without replacement (A-Res algorithm)
    const weightOf = typeof scoreFn === "function" ? scoreFn : (t => t.weight);
    return positiveTopics
        .map(t => ({
            phrase: t.phrase.toLowerCase(),
            sortKey: Math.pow(Math.random(), 1 / Math.max(1e-6, weightOf(t)))
        }))
        .sort((a, b) => b.sortKey - a.sortKey)
        .map(t => t.phrase);
}

// ── Topic roles and the composed queue ────────────────────────────────
// Until 2026-09-06 the fetch queue was the WHOLE positive pool in a weighted
// shuffle, drained fully before refilling: weight decided WHEN a topic was
// fetched, never WHETHER, and a weight-10 mined-from-a-like topic got the
// same 8 videos as a weight-4 ungraded one. There was no exploration budget
// — exploration was 75% of every brainstorm call instead.
//
// Every topic now carries a role. CORE is what the user demonstrably watches
// (mined from a like, proven by plays, hand-added); ADJACENT is one step
// away; EXPLORE is the small experiment slot. The queue is composed in
// slates of QUEUE_COMPOSE.slate with role quotas, core calibrated across the
// user's liked clusters by like share (Steck), and an explore share that
// adapts to its measured hit-rate. Explore topics graduate to core on a play
// or a like and expire when IGNORED.
const TOPIC_ROLES = ["core", "adjacent", "explore"];
const QUEUE_COMPOSE = {
    slate: 60,                                   // topics per composition (covers the 50-topic reservoir)
    mix: { core: 0.60, adjacent: 0.25, explore: 0.15 },
    exploreBand: [0.05, 0.25],                   // the adaptive share stays inside this
    exploreTargetHitRate: 0.15,                  // hit-rate above target -> share drifts up
    exploreMinResolved: 10,                      // graduated+expired explore topics before adapting
    successHalfLifeMs: 14 * 86400e3,
    fetchBudget: { core: 10, adjacent: 8, explore: 5 }   // per-form limit hint for fetchVideosForTopic
};

/** A broad phrase that earned its place: a play, enough likes, or a graduation on engagement. */
function isBroadTopicEarned(phrase, likeCounts, t) {
    const k = normalizeTopic(phrase);
    if (!k) return false;
    if (t && (t.graduatedAt || t.earnedAt)) return true;
    // A hand-added topic is the user's decision; the gate never demotes it.
    if (t && t.origin === "hand") return true;
    if (topicSignalTotal(k, "play") > 0) return true;
    return ((likeCounts && likeCounts[k]) || 0) >= TOPIC_RETIRE.likeFloor;
}

/** The role a topic plays. Generated topics never take core; legacy entries derive: proven or weight >= 10 -> core, else adjacent; never explore. */
function topicRole(t, likeCounts) {
    if (!t) return "adjacent";
    if (isTopicRetired(t)) return "adjacent";
    const role = baseTopicRole(t, likeCounts);
    if (role !== "core") return role;
    // A broad phrase never takes the core band unless it earned one: a play, a
    // like, or a graduation is the evidence that outranks the specificity gate.
    // The guess bands are untouched — being adjacent is not a quality claim.
    if (isTooBroadTopic(t.phrase) && !isBroadTopicEarned(t.phrase, likeCounts, t)) return "adjacent";
    return role;
}

function baseTopicRole(t, likeCounts) {
    // A generated guess (brainstorm/seed expansion) is adjacent at best, even
    // when the backend planner labelled its batch "core". Only evidence (a
    // like, a hand add, or a graduated play) can put it in the core band.
    if (isGeneratedTopic(t)) {
        return (t.role === "explore" || t.bornRole === "explore") ? "explore" : "adjacent";
    }
    if (TOPIC_ROLES.includes(t.role)) return t.role;
    if (isProvenTopic(t.phrase, likeCounts) || t.weight >= 10) return "core";
    return "adjacent";
}

/** Drop every trace of a retirement, including the grace stamp. */
function clearTopicRetirement(t) {
    if (!t) return;
    // Un-retiring gives the label back the weight retirement capped, never less
    // than whatever it earned meanwhile. A burn (weight <= 0) stays a burn.
    const saved = Number(t.weightBeforeRetire);
    if (Number.isFinite(saved) && saved > 0 && t.weight > 0) t.weight = Math.max(t.weight, saved);
    delete t.weightBeforeRetire;
    delete t.retiredAt;
    delete t.retiredUntil;
    delete t.retiredBy;
    delete t.retiredExpiredAt;
}

/**
 * A label may be probed again when its cooldown lapsed. The log is user data,
 * so a corrupt or hand-edited value must read as "never probed", never as NaN.
 */
function topicProbeStamp(key) {
    const log = state.topicProbeLog;
    if (!log || typeof log !== "object" || Array.isArray(log)) return 0;
    const at = Number(log[key]);
    return Number.isFinite(at) && at > 0 ? at : 0;
}

/** How often the dead-feed last resort may serve a cooling label. */
const TOPIC_PROBE_LAST_RESORT_MS = 86400e3;

/**
 * A label the probe may draft, cooldown aside: retired, or gated and unearned.
 * Deliberately no isIgnoredTopic test — retirement requires exactly the
 * ignored ledger (8+ impressions, no play), so that filter would make every
 * retired label unreachable. Burns, non-positive weights and hand-added
 * topics are user decisions and are never probed.
 */
function isProbeCandidate(t, now, likeCounts) {
    if (!t || !t.phrase || !(t.weight > 0) || t.origin === "hand" || isBurned(t.phrase)) return false;
    return isTopicRetired(t, now) ||
        (isRetirableBroadTopic(t.phrase) && !isBroadTopicEarned(t.phrase, likeCounts, t));
}

/** One off-cooldown probe candidate, uniformly at random; null when none. */
function pickProbeCandidate(topics, now, excludeKeys) {
    const likeCounts = buildTopicLikeCounts();
    const cands = (topics || []).filter(t => {
        if (!isProbeCandidate(t, now, likeCounts)) return false;
        const k = normalizeTopic(t.phrase);
        if (excludeKeys && excludeKeys.has(k)) return false;
        return now - topicProbeStamp(k) >= TOPIC_RETIRE.probeCooldownMs;
    });
    return cands.length ? cands[Math.floor(Math.random() * cands.length)] : null;
}

/** Stamp a drafted probe: per-label cooldown, pending marker, persisted log. */
function recordTopicProbe(phrase, now) {
    markTopicProbed(normalizeTopic(phrase), now);
    state.topicProbePending = phrase;
    saveTopicProbeLog();
}

/** Record one probe; the log must stay a plain object for JSON round-trips. */
function markTopicProbed(key, now) {
    if (!state.topicProbeLog || typeof state.topicProbeLog !== "object" || Array.isArray(state.topicProbeLog)) {
        state.topicProbeLog = {};
    }
    state.topicProbeLog[key] = now;
}

/** Keep only positive finite stamps from persisted JSON of unknown shape. */
function sanitizeTopicProbeLog(raw) {
    const out = {};
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
    Object.keys(raw).forEach(k => {
        const at = Number(raw[k]);
        if (Number.isFinite(at) && at > 0) out[k] = at;
    });
    return out;
}

/** A play or a like on an explore/adjacent topic makes it core; bornRole never changes. */
function promoteTopicRole(phrase, why) {
    const key = normalizeTopic(phrase);
    if (!key) return false;
    const t = findStateTopic(key);
    if (!t || t.weight <= 0) return false;
    // Engagement promotes a generated topic out of the guess band: from here on
    // it is "engaged" evidence and keeps the core role the promotion assigns.
    if (isGeneratedTopic(t)) t.origin = "engaged";
    const before = TOPIC_ROLES.includes(t.role) ? t.role : null;
    if (before === "core") { saveTopics(); return false; }
    if (!t.bornRole) t.bornRole = before || "adjacent";
    t.role = "core";
    t.graduatedAt = Date.now();
    // A play/like is the evidence that un-retires a broad topic.
    clearTopicRetirement(t);
    debug(`[Topics] "${key}" graduated ${before || "legacy"} -> core (${why || "engagement"})`);
    saveTopics();
    return true;
}

/** Like-share per liked cluster (Steck's p(cluster|user)) and topic -> cluster. */
function buildLikedClusterShareIndex() {
    const share = {};
    const topicToCluster = new Map();
    const leftoverNames = new Set();
    const clusters = buildLikedClusters();
    let total = 0;
    clusters.forEach((c, i) => {
        const name = c.name || `cluster ${i + 1}`;
        if (c.isLeftover || !c.name) leftoverNames.add(name);
        const size = c.size || c.videos.length;
        share[name] = (share[name] || 0) + size;
        total += size;
        (c.ids || []).forEach(id => {
            (((state.minedVideos || {})[id] || {}).topics || []).forEach(t => {
                const k = normalizeTopic(t);
                if (k && !topicToCluster.has(k)) topicToCluster.set(k, name);
            });
        });
    });
    Object.keys(share).forEach(k => { share[k] = total ? share[k] / total : 0; });
    return { share, topicToCluster, clusters, leftoverNames };
}

function likedClusterOfTopic(t, idx) {
    if (t && t.cluster) return t.cluster;
    const k = normalizeTopic(t && t.phrase);
    return (idx && idx.topicToCluster.get(k)) || "other";
}

/** Integer slots per bucket by largest remainder; sums exactly to n. */
function largestRemainderSlots(n, shares) {
    const keys = Object.keys(shares);
    const total = keys.reduce((a, k) => a + (shares[k] || 0), 0) || 1;
    const exact = keys.map(k => n * (shares[k] || 0) / total);
    const out = {};
    let left = n;
    keys.forEach((k, i) => { out[k] = Math.floor(exact[i]); left -= out[k]; });
    keys.map((k, i) => ({ k, frac: exact[i] - Math.floor(exact[i]), i }))
        .sort((a, b) => b.frac - a.frac || a.i - b.i)
        .forEach(({ k }) => { if (left > 0) { out[k] += 1; left -= 1; } });
    return out;
}

// ══════════════════════════════════════════════════════════════════════
// TOPIC CLUSTER MAP (plan §4.1) — subject-level identity for the mixer.
// Topic labels are strings, so "hip hop", "underground hip hop" and
// "southern hip hop" were three topics each allowed a full cap; the audit's
// near-synonym wall. Clusters collapse them lexically (token-set Jaccard
// after filler removal) plus same-liked-video co-mining edges, and never
// merge two unknown phrases: an unseen phrase is its own `solo:` cluster.
// ══════════════════════════════════════════════════════════════════════
const TOPIC_CLUSTER_VERSION = 3;
const TOPIC_CLUSTER_STORAGE = "topic_clusters";
const CLUSTER_JACCARD = 0.5;         // merge threshold
const CLUSTER_SPLIT_JACCARD = 0.65;  // guard threshold when a component is oversized
const CLUSTER_COMINED_SIM = 0.85;    // co-mined edge < 1.0 so exact lexical twins merge first
const CLUSTER_OVERSIZE_SHARE = 0.15; // >15% of nodes -> re-run the component at 0.65
const CLUSTER_HARD_OVERSIZE_SHARE = 0.25; // still >25% -> mark oversized, do not split
const CLUSTER_STEM_MAX_DF_SHARE = 0.15;   // stems above 15% DF are too broad for stem cooldown

// Filler that carries no subject identity in a topic label or a video title.
// Kept focused so minedTopicClass() head-clause coverage stays unchanged.
const CLUSTER_STOPWORDS = new Set([
    "official", "video", "music", "audio", "full", "hd", "4k", "live", "mix",
    "album", "song", "songs", "track", "tracks", "best", "top", "new", "how",
    "to", "the", "a", "an", "of", "in", "for", "with", "and", "or", "part",
    // generic verbs/adjectives that decorate a title without naming its subject
    "built", "build", "builds", "making", "made", "from", "old", "my", "our",
    "this", "that", "it", "i", "we", "you", "your", "me", "at", "by", "on",
    "is", "are", "was", "be", "uses", "use", "using", "skills", "methods",
    "diy", "advanced", "basic", "modern", "high", "low", "big", "small",
    "good", "great", "long", "term"
]);

// Generic topic modifiers stripped ONLY during subject clustering and
// distinctive-stem indexing so "gpu compute optimization" and
// "gpu compute market analysis" collapse onto ["gpu", "compute"] without
// perturbing minedTopicClass() title coverage.
const CLUSTER_MODIFIER_STOPWORDS = new Set([
    "analysis", "profile", "profiles", "technique", "techniques", "optimization",
    "optimizing", "tutorial", "tutorials", "guide", "guides", "review", "reviews",
    "overview", "basics", "principles", "classic", "visualizer", "solo",
    "discography", "playlist", "playlists", "performance", "performances",
    "documentary", "documentaries", "nostalgia", "comparison", "roundup",
    "coverage", "solution", "solutions", "processing", "maintenance",
    "pathway", "pathways", "patterns", "tips", "tricks", "explained", "intro",
    "introduction", "fundamentals", "essentials", "deep", "dive", "market",
    "industry", "trends", "strategy", "strategies", "system", "systems",
    "design", "designs", "development", "technology", "content", "style",
    "styles", "level", "research", "science", "theory", "history", "story",
    "stories", "videos", "clips", "clip", "shorts", "short"
]);

/** Porter-lite stem so "restoration"/"restoring" and "extraction"/"extract" compare equal. */
function stemToken(w) {
    if (w.length > 6 && w.endsWith("ation")) return w.slice(0, -5);
    if (w.length > 6 && w.endsWith("tion")) return w.slice(0, -3);
    if (w.length > 5 && w.endsWith("ing")) return w.slice(0, -3);
    if (w.length > 5 && w.endsWith("ies")) return w.slice(0, -3) + "y";
    if (w.length > 4 && w.endsWith("ed")) return w.slice(0, -2);
    if (w.length > 4 && w.endsWith("ics")) return w.slice(0, -1);
    if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss")) return w.slice(0, -1);
    return w;
}

/** Distinctive stemmed tokens of a topic label / title, filler removed. */
function clusterTokens(phrase) {
    return clusterWords(phrase).map(stemToken);
}

/** Unstemmed words of a phrase minus cluster filler, single letters and decade/year tokens. */
function clusterWords(phrase) {
    return normalizeTopic(phrase)
        .split(/[^a-z0-9]+/)
        .filter(w => w.length > 1 && !CLUSTER_STOPWORDS.has(w) && !/^\d{4}s?$/.test(w));
}

/** Subject-core stemmed tokens for clustering and stem cooldown (modifier filler stripped). */
function subjectTokens(phrase) {
    const base = clusterWords(phrase);
    const trimmed = base.filter(w => !CLUSTER_MODIFIER_STOPWORDS.has(w));
    return (trimmed.length ? trimmed : base).map(stemToken);
}

/**
 * Normalized title signature: case/punctuation/emoji/bracket tags stripped,
 * release filler ("official", "full", "4k", "part N") removed. Two uploads
 * with the same signature are the same video in disguise.
 */
function videoTitleSignature(title) {
    let s = String(title || "").toLowerCase();
    s = s.replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}]/gu, " ");
    s = s.replace(/\[[^\]]*\]|\([^)]*\)/g, " ");
    s = s.replace(/\b(19|20)\d{2}\b/g, " ");
    s = s.replace(/\bpart\s*\d+\b/g, " ");
    s = s.replace(/\b(official|full|4k|hd|video|audio|lyrics?)\b/g, " ");
    s = s.replace(/[^a-z0-9]+/g, " ").trim();
    return s;
}

/**
 * Provenance: is a mined phrase the dominant subject of the liked video's
 * title, or a side mention? Primary when the phrase covers >= half of the
 * title's head clause (the part before the first delimiter — the subject
 * line); a phrase named only further down the title is a side idea.
 * Primary also needs >= 1 shared token: a phrase or title with no tokens
 * proves nothing about the video, so it is side (never a 0/0 primary).
 */
function minedTopicClass(phrase, title) {
    const topic = clusterTokens(phrase);
    if (!topic.length) return "side";
    const raw = String(title || "");
    if (!raw.trim()) return "side";
    // Split only on delimiters that are actual separators, not intra-word
    // hyphens ("Lo-Fi" must not become head "Lo").
    const head = raw.split(/\s[-–—|:•·]\s|[-–—|:•·]\s|\s[-–—|:•·]|[|:•·]/)[0];
    let headTokens = clusterTokens(head);
    if (headTokens.length < 2) headTokens = clusterTokens(raw);
    if (!headTokens.length) return "side";
    const set = new Set(headTokens);
    const covered = new Set(topic.filter(t => set.has(t))).size;
    return covered >= 1 && covered / headTokens.length >= 0.5 ? "primary" : "side";
}

/** Every phrase the cluster map must know about. */
function topicClusterNodes() {
    const out = new Map();
    const add = p => { const k = normalizeTopic(p); if (k && !out.has(k)) out.set(k, String(p).trim()); };
    (state.topics || []).forEach(t => add(t && t.phrase));
    Object.values(state.minedVideos || {}).forEach(m => (m && m.topics || []).forEach(add));
    Object.keys(state.topicSignals || {}).forEach(add);
    (state.smartFeedTopicsQueue || []).forEach(add);
    (state.smartFeedUsedTopics || []).forEach(add);
    (state.smartFeedSuggestionPool || []).forEach(v => add(v && (v._topic || v.discoveryTopic)));
    return out;
}

/** Jaccard over subject stems; co-mined floors at 0.85 so lexical twins (1.0) merge first. */
function clusterSimilarity(aTokens, bTokens, coMined) {
    let j = 0;
    if (aTokens.length && bTokens.length) {
        const a = new Set(aTokens), b = new Set(bTokens);
        let inter = 0;
        a.forEach(w => { if (b.has(w)) inter += 1; });
        const union = a.size + b.size - inter;
        j = union ? inter / union : 0;
    }
    return coMined ? Math.max(j, CLUSTER_COMINED_SIM) : j;
}

/** Average pairwise similarity inside a group. */
function averageLinkage(members, simOf) {
    if (members.length < 2) return 1;
    let sum = 0, pairs = 0;
    for (let i = 0; i < members.length; i++) {
        for (let j = i + 1; j < members.length; j++) { sum += simOf(members[i], members[j]); pairs += 1; }
    }
    return pairs ? sum / pairs : 1;
}

/**
 * Agglomerative internal-average-linkage clustering inside a connected
 * component. Repeatedly merges the pair of groups with the highest merged
 * internal average pairwise similarity >= `threshold` (lexical twins at 1.0
 * merge before 0.85 co-mining bridges). Replaces destructive node peeling,
 * which abandoned peeled sibling families (e.g., all 6 Project Pat variants)
 * as isolated singletons.
 */
function averageLinkageSplit(members, simOf, threshold) {
    const sorted = members.slice().sort();
    const n = sorted.length;
    if (n <= 1) return [sorted];
    const sim = Array.from({ length: n }, () => new Float64Array(n));
    for (let i = 0; i < n; i++) {
        for (let j = i + 1; j < n; j++) {
            const v = simOf(sorted[i], sorted[j]);
            sim[i][j] = v;
            sim[j][i] = v;
        }
    }
    const groups = sorted.map((_, idx) => ({ idxs: [idx], internalSum: 0 }));
    while (groups.length > 1) {
        let bestI = -1, bestJ = -1, bestAvg = -1, bestCross = 0;
        for (let i = 0; i < groups.length; i++) {
            const gi = groups[i];
            for (let j = i + 1; j < groups.length; j++) {
                const gj = groups[j];
                let cross = 0;
                for (let a = 0; a < gi.idxs.length; a++) {
                    const row = sim[gi.idxs[a]];
                    for (let b = 0; b < gj.idxs.length; b++) cross += row[gj.idxs[b]];
                }
                const m = gi.idxs.length + gj.idxs.length;
                const avg = (gi.internalSum + gj.internalSum + cross) / ((m * (m - 1)) / 2);
                if (avg > bestAvg) {
                    bestAvg = avg; bestI = i; bestJ = j; bestCross = cross;
                }
            }
        }
        if (bestAvg < threshold) break;
        const merged = groups[bestI];
        merged.idxs = merged.idxs.concat(groups[bestJ].idxs);
        merged.internalSum += groups[bestJ].internalSum + bestCross;
        groups.splice(bestJ, 1);
    }
    return groups.map(g => g.idxs.map(idx => sorted[idx]));
}

/** Value stored under `key`, creating it with `init()` on first access. */
function mapGetOrInit(map, key, init) {
    return map.get(key) || (map.set(key, init()), map.get(key));
}

/** Union-find root of `k` in `parent` (Map node -> parent), with path halving. */
function unionFindRoot(parent, k) {
    while (parent.get(k) !== k) { parent.set(k, parent.get(parent.get(k))); k = parent.get(k); }
    return k;
}

/** Map root -> member keys (in `keys` order) for a union-find forest. */
function unionFindGroups(keys, parent) {
    const groups = new Map();
    keys.forEach(k => mapGetOrInit(groups, unionFindRoot(parent, k), () => []).push(k));
    return groups;
}

/**
 * Build the cluster map over every known phrase. Deterministic for a given
 * node set: ids are assigned by size (desc), then name (asc).
 */
function buildTopicClusterIndex() {
    const nodes = topicClusterNodes();
    const keys = Array.from(nodes.keys());
    const tokens = new Map(keys.map(k => [k, subjectTokens(k)]));
    const stemDf = {};
    keys.forEach(k => {
        new Set(tokens.get(k)).forEach(w => { stemDf[w] = (stemDf[w] || 0) + 1; });
    });
    // Co-mining edges: every mined topic of one liked video is one subject.
    const coMined = new Map();
    Object.values(state.minedVideos || {}).forEach(m => {
        const minedTopicKeys = ((m && m.topics) || []).map(normalizeTopic).filter(k => tokens.has(k));
        minedTopicKeys.forEach(a => minedTopicKeys.forEach(b => {
            if (a === b) return;
            mapGetOrInit(coMined, a, () => new Set()).add(b);
        }));
    });
    const simOf = (a, b) => clusterSimilarity(tokens.get(a), tokens.get(b),
        !!(coMined.get(a) && coMined.get(a).has(b)));

    // Candidate edges: pairs sharing at least one stem (or co-mined).
    const edges = [];
    const byToken = new Map();
    keys.forEach(k => tokens.get(k).forEach(w => {
        mapGetOrInit(byToken, w, () => []).push(k);
    }));
    const seenPair = new Set();
    const consider = (a, b) => {
        if (a === b) return;
        const pairKey = a < b ? a + "\u0000" + b : b + "\u0000" + a;
        if (seenPair.has(pairKey)) return;
        seenPair.add(pairKey);
        const s = simOf(a, b);
        if (s >= CLUSTER_JACCARD) edges.push([a, b]);
    };
    byToken.forEach(topicsWithToken => {
        for (let i = 0; i < topicsWithToken.length; i++) for (let j = i + 1; j < topicsWithToken.length; j++) consider(topicsWithToken[i], topicsWithToken[j]);
    });
    coMined.forEach((peers, a) => peers.forEach(b => consider(a, b)));

    const parent = new Map(keys.map(k => [k, k]));
    edges.forEach(([a, b]) => {
        const ra = unionFindRoot(parent, a), rb = unionFindRoot(parent, b);
        if (ra !== rb) parent.set(rb, ra);
    });
    const comps = unionFindGroups(keys, parent);

    let groups = [];
    comps.forEach(members => {
        if (members.length === 1) { groups.push(members); return; }
        const avg = averageLinkage(members, simOf);
        if (avg >= CLUSTER_JACCARD) { groups.push(members); return; }
        averageLinkageSplit(members, simOf, CLUSTER_JACCARD).forEach(g => groups.push(g));
    });

    // Over-merge guard: a component above 15% of the nodes is re-run at 0.65
    // (components at the stricter edge threshold); if a piece is still above
    // 25% it is marked oversized and logged instead of silently swallowing
    // the pool.
    const total = Math.max(1, keys.length);
    const oversized = new Set();
    const componentsAt = (members, threshold) => {
        const subParent = new Map(members.map(k => [k, k]));
        for (let i = 0; i < members.length; i++) {
            for (let j = i + 1; j < members.length; j++) {
                if (simOf(members[i], members[j]) < threshold) continue;
                const ra = unionFindRoot(subParent, members[i]), rb = unionFindRoot(subParent, members[j]);
                if (ra !== rb) subParent.set(rb, ra);
            }
        }
        return Array.from(unionFindGroups(members, subParent).values());
    };
    const guarded = [];
    groups.forEach(g => {
        if (g.length <= CLUSTER_OVERSIZE_SHARE * total) { guarded.push(g); return; }
        const split = componentsAt(g, CLUSTER_SPLIT_JACCARD);
        split.forEach(s => guarded.push(s));
        const biggest = Math.max(...split.map(s => s.length));
        if (biggest > CLUSTER_HARD_OVERSIZE_SHARE * total) {
            split.forEach(s => { if (s.length === biggest) oversized.add(s); });
            debug(`[Clusters] oversized component kept (${biggest}/${total}) — logged, not merged further`);
        }
    });

    // Name = most frequent distinctive stem in the group.
    const named = guarded.map(members => {
        const counts = new Map();
        members.forEach(k => tokens.get(k).forEach(w => counts.set(w, (counts.get(w) || 0) + 1)));
        const name = [...counts.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0]?.[0] || "misc";
        return { members, name };
    }).sort((a, b) => b.members.length - a.members.length || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

    const byTopic = {};
    const clusters = named.map((g, i) => {
        const id = "c" + (i + 1);
        g.members.forEach(k => { byTopic[k] = id; });
        const c = { id, name: g.name, members: g.members.map(k => nodes.get(k)) };
        if (oversized.has(g.members)) c.oversized = true;
        return c;
    });
    const idx = { version: TOPIC_CLUSTER_VERSION, builtAt: Date.now(), signature: topicClusterSignature(), byTopic, clusters, stemDf, nodeCount: keys.length };
    state.topicClusters = idx;
    return idx;
}

/**
 * Distinctive subject stems for a topic phrase — filters out high-DF boilerplate
 * tokens (> 15% of topics) while retaining rare domain anchors like "terpene",
 * "cannabi", "gpu", "compute", "soil", "jazz", "pat" so related sub-clusters
 * stay spaced apart even when they sit in distinct UPGMA clusters.
 */
function topicDistinctiveStems(phrase, fallbackDf, fallbackTotal) {
    const k = normalizeTopic(phrase);
    if (!k) return [];
    const stems = Array.from(new Set(subjectTokens(k))).filter(w => w.length > 1 && !/^\d+$/.test(w));
    if (!stems.length) return [];
    if (!state.topicClusters || state.topicClusters.version !== TOPIC_CLUSTER_VERSION) {
        try { ensureTopicClusterIndex(); } catch (e) { /* keep fallback */ }
    }
    const idx = state.topicClusters;
    const useGlobal = !!(idx && idx.stemDf && idx.byTopic && idx.byTopic[k] && (idx.nodeCount || 0) >= 6);
    const dfMap = useGlobal ? idx.stemDf : (fallbackDf || (idx && idx.stemDf) || {});
    const total = useGlobal ? idx.nodeCount : (fallbackTotal || (idx && idx.nodeCount) || 0);
    if (total < 6) return stems;
    const maxDf = Math.max(2, Math.floor(total * CLUSTER_STEM_MAX_DF_SHARE));
    return stems.filter(w => (dfMap[w] || 1) <= maxDf);
}

/** clusterId for a phrase; unknown topics are their own `solo:` cluster. */
function topicClusterOf(phrase) {
    const k = normalizeTopic(phrase);
    if (!k) return "solo:";
    if (!state.topicClusters || state.topicClusters.version !== TOPIC_CLUSTER_VERSION) ensureTopicClusterIndex();
    const id = state.topicClusters && state.topicClusters.byTopic[k];
    return id || ("solo:" + k);
}

/** Cheap signature of the node set, so a topic change invalidates the map. */
function topicClusterSignature() {
    const keys = Array.from(topicClusterNodes().keys()).sort();
    let h = 0;
    keys.forEach(k => { for (let i = 0; i < k.length; i++) h = (h * 31 + k.charCodeAt(i)) | 0; });
    return keys.length + ":" + (h >>> 0);
}

/** Load the persisted map or rebuild it when topics/mined changed. The hot
 *  path (in-memory map already current) never touches localStorage. */
function ensureTopicClusterIndex() {
    const sig = topicClusterSignature();
    const live = state.topicClusters;
    if (live && live.version === TOPIC_CLUSTER_VERSION && live.signature === sig && live.byTopic) {
        return live;
    }
    let stored = null;
    try {
        const raw = localStorage.getItem(getProfileKey(TOPIC_CLUSTER_STORAGE));
        if (raw) stored = JSON.parse(raw);
    } catch (e) { stored = null; }
    if (stored && stored.version === TOPIC_CLUSTER_VERSION && stored.signature === sig &&
        stored.index && stored.index.byTopic) {
        stored.index.signature = sig;
        state.topicClusters = stored.index;
        return state.topicClusters;
    }
    const idx = buildTopicClusterIndex();
    if (stored && stored.version !== TOPIC_CLUSTER_VERSION) {
        state.mixDeficits = {};
        persistField("mix_deficits", state.mixDeficits);
    }
    persistField(TOPIC_CLUSTER_STORAGE, { version: TOPIC_CLUSTER_VERSION, signature: sig, index: idx });
    return idx;
}

/** Explore share = default x (measured hit-rate / target), clamped, once enough explore topics have resolved. */
function adaptiveExploreShare(topics, likeCounts) {
    const born = (topics || []).filter(t => t.bornRole === "explore");
    let hits = 0, expired = 0;
    born.forEach(t => {
        const k = normalizeTopic(t.phrase);
        if (t.graduatedAt || topicSignalTotal(k, "play") > 0 || (likeCounts[k] || 0) > 0) hits += 1;
        else if (isIgnoredTopic(k, likeCounts) || t.weight <= 0.5) expired += 1;
    });
    const resolved = hits + expired;
    const base = QUEUE_COMPOSE.mix.explore;
    if (resolved < QUEUE_COMPOSE.exploreMinResolved) return { share: base, hits, expired, adapted: false };
    const rate = hits / resolved;
    const [lo, hi] = QUEUE_COMPOSE.exploreBand;
    const share = Math.max(lo, Math.min(hi, base * (rate / QUEUE_COMPOSE.exploreTargetHitRate)));
    return { share, hits, expired, adapted: true };
}

/**
 * Compose the next slate of topics to fetch. Returns phrases (the queue stays
 * string[] for its .shift() consumers). Pure apart from Math.random inside
 * the weighted sampler and the ledger/like reads.
 */
function composeTopicQueue(topics, n) {
    try { ensureTopicClusterIndex(); } catch (e) { /* keep last map */ }
    const mixerOn = topicMixerOn();
    const size = Math.max(1, n || QUEUE_COMPOSE.slate);
    const likeCounts = buildTopicLikeCounts();
    const now = Date.now();
    // Probe cadence: every probeEvery-th composition drafts one retired or
    // gated-but-unearned label, so a guess the gate shut out can still earn a
    // play. The counter counts composition ATTEMPTS, not live slates: a feed
    // with nothing live composes no slates at all, so a slate-only counter
    // would never reach a due point and the pool could never be probed again.
    // The per-label cooldown (7 d) is the real rate limit, so retries cannot
    // multiply probes on a healthy feed — they only advance a dead one.
    state.topicProbeSeq = Number(state.topicProbeSeq || 0) + 1;
    // Persist with every attempt: a reload between probes must not forget how
    // many have gone by since the last one. If storage is unavailable the
    // in-memory sequence still governs this session; a reload then resumes from
    // the last good value, so the cadence slips, never breaks.
    try { persistField("topic_probe_seq", state.topicProbeSeq); }
    catch (e) { debug(`[Topics] probe counter not persisted: ${e && e.message}`); }
    const probeDue = (state.topicProbeSeq % TOPIC_RETIRE.probeEvery) === 0;
    // Only a no-specific-token label is gated here: the single-token rule
    // misfires on niche vocabulary ("aquascaping"), so those stay eligible in
    // the adjacent band (topicRole) and are never retired.
    const eligible = (topics || []).filter(t => t && t.weight > 0 && !isTopicRetired(t, now) &&
        !isBurned(t.phrase) && !isIgnoredTopic(t.phrase, likeCounts) &&
        (!isRetirableBroadTopic(t.phrase) || isBroadTopicEarned(t.phrase, likeCounts, t)));
    if (!eligible.length) {
        // Nothing live left: a due composition serves at most ONE probe label.
        // The fill loop recomposes every 1.5 s on an empty queue, so the per-label
        // cooldown is what keeps a dead feed from probing every few seconds.
        if (!probeDue) return [];
        let served = pickProbeCandidate(topics, now);
        // Every candidate is cooling down: the least recently probed one is a
        // last resort, at most once per day. The daily window is stamped by every
        // dead-feed probe, so the fallback can only fire on a day without one.
        // A label leaving cooldown is served regardless of this window: its own
        // cooldown is the rate limit, so the window can never starve a feed.
        const lastAt = Number(state.topicProbeLastResortAt);
        const lastResortOpen = !(Number.isFinite(lastAt) && lastAt > 0 && now - lastAt < TOPIC_PROBE_LAST_RESORT_MS);
        if (!served && lastResortOpen) {
            served = (topics || []).filter(t => isProbeCandidate(t, now, likeCounts))
                .sort((a, b) => topicProbeStamp(normalizeTopic(a.phrase)) - topicProbeStamp(normalizeTopic(b.phrase)))[0] || null;
        }
        if (!served) return [];
        const phrase = served.phrase.toLowerCase();
        state.topicProbeLastResortAt = now;
        recordTopicProbe(phrase, now);
        return [phrase];
    }

    const byRole = { core: [], adjacent: [], explore: [] };
    eligible.forEach(t => byRole[topicRole(t, likeCounts)].push(t));

    const explore = adaptiveExploreShare(topics, likeCounts);
    const share = { ...QUEUE_COMPOSE.mix, explore: explore.share };
    share.core += QUEUE_COMPOSE.mix.explore - explore.share;   // the delta stays with core
    const quota = largestRemainderSlots(Math.min(size, eligible.length), share);

    // Recency of success: use lastPlayAt (never rec.t, which updates on every
    // passive impression and used to grant a permanent +50% bonus forever).
    const lastSuccess = t => {
        const k = normalizeTopic(t.phrase);
        const rec = (state.topicSignals || {})[k];
        const playAt = (rec && typeof rec.lastPlayAt === "number" && topicSignalTotal(k, "play") > 0)
            ? rec.lastPlayAt : 0;
        return Math.max(t.graduatedAt || 0, playAt);
    };
    // Recent-exposure cooldown against feedMix.shown (24 h) and the live pool
    // so reloading the page drafts unseen topics from the catalog first.
    const recentClustersNear = new Set();
    const recentClustersWin = new Set();
    const recentStemsNear = new Set();
    const inPoolClusters = new Set();
    if (mixerOn) {
        const shownRows = (state.feedMix && Array.isArray(state.feedMix.shown))
            ? state.feedMix.shown.slice(-MIX_WINDOW_SIZE) : [];
        const nearStart = Math.max(0, shownRows.length - MIX_MIN_GAP);
        shownRows.forEach((r, idxRow) => {
            if (!r) return;
            const age = now - (r.t || 0);
            if (age < 0 || age > RECENT_SLATE_HORIZON_MS) return;
            const rt = normalizeTopic(r.topic || "");
            const rcl = rt ? topicClusterOf(rt) : (r.cluster || "");
            if (rcl) {
                recentClustersWin.add(rcl);
                if (idxRow >= nearStart) recentClustersNear.add(rcl);
            }
            if (idxRow >= nearStart && rt) {
                topicDistinctiveStems(rt).forEach(s => recentStemsNear.add(s));
            }
        });
        (state.smartFeedSuggestionPool || []).forEach(v => {
            const vt = normalizeTopic(v && (v._topic || v.discoveryTopic || ""));
            if (vt) inPoolClusters.add(topicClusterOf(vt));
        });
    }
    const score = t => {
        const ls = lastSuccess(t);
        const bonus = ls ? 0.5 * Math.exp(-(now - ls) / QUEUE_COMPOSE.successHalfLifeMs) : 0;
        let s = Math.max(0.1, t.weight) * (1 + bonus);
        if (mixerOn) {
            const k = normalizeTopic(t.phrase);
            const cl = topicClusterOf(k);
            if (recentClustersNear.has(cl)) s *= 0.15;
            else if (recentClustersWin.has(cl)) s *= 0.35;
            if (inPoolClusters.has(cl)) s *= 0.25;
            if (!recentClustersNear.has(cl) && topicDistinctiveStems(k).some(st => recentStemsNear.has(st))) {
                s *= 0.5;
            }
        }
        return Math.max(0.01, s);
    };
    const pick = (list, k, taken) => {
        if (k <= 0 || !list.length) return [];
        const fresh = list.filter(t => !taken.has(normalizeTopic(t.phrase)));
        if (!fresh.length) return [];
        return getWeightedRandomTopics(fresh, score).slice(0, k);
    };

    const taken = new Set();
    const picked = { core: [], adjacent: [], explore: [] };
    const takeAll = (role, phrases) => { phrases.forEach(p => { taken.add(p); picked[role].push(p); }); };

    // Core, calibrated across liked clusters by like share. Half the core band
    // is reserved for like/hand-earned topics so a brainstorm batch cannot
    // crowd out the evidence the feed is supposed to follow.
    const idx = buildLikedClusterShareIndex();
    const clusterNames = Object.keys(idx.share).filter(k => idx.share[k] > 0);
    const coreLiked = byRole.core.filter(t => isLikeEarnedTopic(t, likeCounts));
    const coreOther = byRole.core.filter(t => !isLikeEarnedTopic(t, likeCounts));
    const likedQuota = Math.min(coreLiked.length, Math.max(0, Math.ceil(quota.core / 2)));
    // Calibrate over the like-earned core when there is one; legacy pools with
    // no provenance still calibrate the whole core band, as before.
    const calibPool = coreLiked.length ? coreLiked : byRole.core;
    const calibQuota = coreLiked.length ? likedQuota : quota.core;
    if (clusterNames.length && calibQuota > 0) {
        const perCluster = largestRemainderSlots(calibQuota, idx.share);
        clusterNames.forEach(name => {
            const pool = calibPool.filter(t => likedClusterOfTopic(t, idx) === name);
            takeAll("core", pick(pool, perCluster[name] || 0, taken));
        });
    }
    takeAll("core", pick(coreLiked, likedQuota - picked.core.length, taken));
    takeAll("core", pick(coreOther, quota.core - picked.core.length, taken));
    takeAll("core", pick(byRole.core, quota.core - picked.core.length, taken));
    takeAll("adjacent", pick(byRole.adjacent, quota.adjacent, taken));
    takeAll("explore", pick(byRole.explore, quota.explore, taken));

    // Shortfall in any role fills from core, then adjacent, then explore.
    let want = Math.min(size, eligible.length) - taken.size;
    for (const role of ["core", "adjacent", "explore"]) {
        if (want <= 0) break;
        const more = pick(byRole[role], want, taken);
        takeAll(role, more);
        want -= more.length;
    }

    // The cap must use the SAME key calibration used: a topic's stored
    // `cluster` stamp wins; only unstamped topics fall back to the phrase map.
    const clusterKeyOf = (p) => {
        const k = normalizeTopic(p);
        const t = (topics || []).find(x => normalizeTopic(x.phrase) === k);
        if (t && t.cluster) return t.cluster;
        return topicClusterOf(p);
    };
    let nClusters = 1;
    let capQ = Infinity;
    if (mixerOn) {
    // ── Cluster caps (§4.5, tightened for gap-15) ──
    // When at least `size` distinct clusters are present, allow at most 1 topic
    // per cluster so the queue spans maximum breadth; otherwise cap at 10%
    // (water-filled so small 2-cluster catalogs stay satisfiable and calibrated).
    const allPicked = [...picked.core, ...picked.adjacent, ...picked.explore];
    const clusterCount = {};
    allPicked.forEach(p => { const cl = clusterKeyOf(p); clusterCount[cl] = (clusterCount[cl] || 0) + 1; });
    const eligibleClusterCount = Math.max(1, new Set(eligible.map(t => clusterKeyOf(t.phrase))).size);
    nClusters = Math.max(1, new Set(allPicked.map(p => clusterKeyOf(p))).size);
    capQ = eligibleClusterCount >= size
        ? 1
        : Math.max(Math.ceil(size * 0.1), Math.ceil(size / Math.max(nClusters, eligibleClusterCount)));
    const deferred = []; // { p, role } so short-supply re-adds keep their band
    ["core", "adjacent", "explore"].forEach(role => {
        const rolePicks = picked[role];
        for (let i = rolePicks.length - 1; i >= 0; i--) {
            const cl = clusterKeyOf(rolePicks[i]);
            if ((clusterCount[cl] || 0) > capQ) {
                clusterCount[cl] -= 1;
                deferred.push({ p: rolePicks.splice(i, 1)[0], role });
            }
        }
    });
    // Refill the freed slots from eligible topics that stay under the cap,
    // prioritizing each role's own deferred count before spilling across roles
    // so cluster-cap deferrals never drain adjacent/explore seats into core.
    const fillUnderCap = (role, want) => {
        if (want <= 0) return;
        const underCapCandidates = byRole[role].filter(t => {
            const k = normalizeTopic(t.phrase);
            return !taken.has(k) && (clusterCount[clusterKeyOf(k)] || 0) < capQ;
        });
        const ranked = pick(underCapCandidates, underCapCandidates.length, taken);
        const accepted = [];
        for (const p of ranked) {
            const cl = clusterKeyOf(p);
            if ((clusterCount[cl] || 0) >= capQ) continue;
            clusterCount[cl] = (clusterCount[cl] || 0) + 1;
            accepted.push(p);
            if (accepted.length >= want) break;
        }
        takeAll(role, accepted);
    };
    const freedByRole = { core: 0, adjacent: 0, explore: 0 };
    deferred.forEach(({ role }) => { freedByRole[role] = (freedByRole[role] || 0) + 1; });
    let freed = deferred.length;
    for (const role of ["core", "adjacent", "explore"]) {
        if (freed <= 0 || freedByRole[role] <= 0) continue;
        const before = picked[role].length;
        fillUnderCap(role, Math.min(freed, freedByRole[role]));
        freed -= picked[role].length - before;
    }
    for (const role of ["core", "adjacent", "explore"]) {
        if (freed <= 0) break;
        const before = picked[role].length;
        fillUnderCap(role, freed);
        freed -= picked[role].length - before;
    }
    // Genuinely short supply: put back only the slots still unfilled (freed),
    // not every deferred topic — refills already consumed some of them.
    if (freed > 0) deferred.slice(0, freed).forEach(({ p, role }) => picked[role].push(p));
    }

    // Interleave so explore is spread through the slate, not clumped at the end.
    const queue = interleaveArrays(picked.core, picked.adjacent, picked.explore);

    // Windowed cluster + distinctive-stem spacing pass across the queue.
    // Skipped when the queue only spans two clusters so 2-cluster calibration
    // order stays intact.
    if (mixerOn && nClusters >= 3) {
        const localDf = {};
        queue.forEach(p => new Set(subjectTokens(p)).forEach(w => { localDf[w] = (localDf[w] || 0) + 1; }));
        const stemsOf = new Map(queue.map(p => [p, topicDistinctiveStems(p, localDf, queue.length)]));
        const targetGap = Math.min(MIX_MIN_GAP, Math.max(1, nClusters - 1));
        const fitsAt = (pos, phrase, gap, checkStems) => {
            const cl = clusterKeyOf(phrase);
            const st = checkStems ? (stemsOf.get(phrase) || []) : [];
            const start = Math.max(0, pos - gap);
            for (let k = start; k < pos; k++) {
                if (clusterKeyOf(queue[k]) === cl) return false;
                if (st.length) {
                    const prevSt = stemsOf.get(queue[k]) || [];
                    if (st.some(w => prevSt.includes(w))) return false;
                }
            }
            return true;
        };
        for (let i = 1; i < queue.length; i++) {
            if (fitsAt(i, queue[i], targetGap, true)) continue;
            let swapIdx = -1;
            const steps = [
                [targetGap, true],
                [targetGap, false],
                [Math.min(6, targetGap), false],
                [1, false]
            ];
            for (const [g, cs] of steps) {
                if (g < 1) continue;
                for (let j = i + 1; j < queue.length; j++) {
                    if (fitsAt(i, queue[j], g, cs)) { swapIdx = j; break; }
                }
                if (swapIdx !== -1) break;
            }
            if (swapIdx !== -1) {
                [queue[i], queue[swapIdx]] = [queue[swapIdx], queue[i]];
            } else {
                // Tail collision (no j > i available): try moving the earlier
                // colliding item k toward index 0 so both end up >= targetGap apart.
                const clI = clusterKeyOf(queue[i]);
                const stI = stemsOf.get(queue[i]) || [];
                const fitsWindow = (pos, phrase, gap, checkStems, ignorePos) => {
                    const cl = clusterKeyOf(phrase);
                    const st = checkStems ? (stemsOf.get(phrase) || []) : [];
                    const lo = Math.max(0, pos - gap);
                    const hi = Math.min(queue.length - 1, pos + gap);
                    for (let nearPos = lo; nearPos <= hi; nearPos++) {
                        if (nearPos === pos || nearPos === ignorePos) continue;
                        if (clusterKeyOf(queue[nearPos]) === cl) return false;
                        if (st.length) {
                            const nearStems = stemsOf.get(queue[nearPos]) || [];
                            if (st.some(w => nearStems.includes(w))) return false;
                        }
                    }
                    return true;
                };
                for (let k = Math.max(0, i - targetGap); k < i; k++) {
                    const sameCl = clusterKeyOf(queue[k]) === clI;
                    const sameSt = stI.length && (stemsOf.get(queue[k]) || []).some(w => stI.includes(w));
                    if (!sameCl && !sameSt) continue;
                    let moved = false;
                    for (let m = 0; m < Math.max(0, i - targetGap); m++) {
                        if (fitsWindow(m, queue[k], targetGap, true, k) && fitsWindow(k, queue[m], targetGap, true, m)) {
                            [queue[k], queue[m]] = [queue[m], queue[k]];
                            moved = true;
                            break;
                        }
                    }
                    if (moved) break;
                }
            }
        }
    }
    let probed = 0;
    if (probeDue && queue.length) {
        const exclude = new Set(queue.map(p => normalizeTopic(p)));
        taken.forEach(p => exclude.add(normalizeTopic(p)));
        const probeT = pickProbeCandidate(topics, now, exclude);
        if (probeT) {
            // The probe leads the slate so the next fetch round retrieves it.
            // A full slate gives up its last explore (else adjacent) seat; a
            // slate of core evidence only is never displaced.
            let placed = true;
            if (queue.length >= size) {
                placed = false;
                for (const role of ["explore", "adjacent"]) {
                    const band = new Set(picked[role]);
                    let at = -1;
                    for (let i = queue.length - 1; i >= 0; i--) if (band.has(queue[i])) { at = i; break; }
                    if (at === -1) continue;
                    const gone = queue.splice(at, 1)[0];
                    picked[role].splice(picked[role].indexOf(gone), 1);
                    placed = true;
                    break;
                }
            }
            if (placed) {
                const probe = probeT.phrase.toLowerCase();
                queue.unshift(probe);
                probed = 1;
                recordTopicProbe(probe, now);
            }
        }
    }
    debug(`[Topics] composed queue of ${queue.length}: core ${picked.core.length}, adjacent ${picked.adjacent.length}, explore ${picked.explore.length}, probe ${probed} (explore share ${(explore.share * 100).toFixed(0)}%${explore.adapted ? ", adapted" : ""}; cluster cap ${capQ})`);
    return queue;
}

/** Role + per-form fetch budget for a topic about to be fetched. */
function topicFetchHint(phrase) {
    const key = normalizeTopic(phrase);
    const t = findStateTopic(key);
    const role = t ? topicRole(t, buildTopicLikeCounts()) : "adjacent";
    return { role, fetchBudget: QUEUE_COMPOSE.fetchBudget[role] || QUEUE_COMPOSE.fetchBudget.adjacent };
}

window.wgTopicMix = function () {
    const likeCounts = buildTopicLikeCounts();
    const idx = buildLikedClusterShareIndex();
    const topics = (state.topics || []).filter(t => t.weight > 0);
    const shown = topics.filter(t => topicSignalTotal(normalizeTopic(t.phrase), "imp") > 0);
    const byRole = {};
    TOPIC_ROLES.forEach(r => { byRole[r] = { n: 0, shown: 0, played: 0, liked: 0 }; });
    topics.forEach(t => {
        const r = topicRole(t, likeCounts); const k = normalizeTopic(t.phrase);
        const b = byRole[r]; b.n += 1;
        if (topicSignalTotal(k, "imp") > 0) b.shown += 1;
        if (topicSignalTotal(k, "play") > 0) b.played += 1;
        if ((likeCounts[k] || 0) > 0) b.liked += 1;
    });
    Object.values(byRole).forEach(b => { b.engaged_pct = b.shown ? Math.round(100 * b.played / b.shown) : null; });
    const fetchedByCluster = {};
    shown.forEach(t => { if (topicRole(t, likeCounts) === "core") { const c = likedClusterOfTopic(t, idx); fetchedByCluster[c] = (fetchedByCluster[c] || 0) + 1; } });
    const coreShown = Object.values(fetchedByCluster).reduce((a, b) => a + b, 0);
    const clusters = {};
    Object.keys(idx.share).forEach(c => { clusters[c] = { like_share_pct: Math.round(100 * idx.share[c]), core_fetched_pct: coreShown ? Math.round(100 * (fetchedByCluster[c] || 0) / coreShown) : null }; });
    if (fetchedByCluster.other) clusters.other = { like_share_pct: 0, core_fetched_pct: coreShown ? Math.round(100 * fetchedByCluster.other / coreShown) : null };
    const explore = adaptiveExploreShare(topics, likeCounts);
    const byGen = {};
    topics.forEach(t => {
        const g = t.gen || "v1"; const k = normalizeTopic(t.phrase);
        const b = byGen[g] || (byGen[g] = { n: 0, shown: 0, played: 0, tierA: 0 });
        b.n += 1; if (t.weight >= 8) b.tierA += 1;
        if (topicSignalTotal(k, "imp") > 0) b.shown += 1;
        if (topicSignalTotal(k, "play") > 0) b.played += 1;
    });
    Object.values(byGen).forEach(b => { b.tierA_pct = Math.round(100 * b.tierA / b.n); b.engaged_pct = b.shown ? Math.round(100 * b.played / b.shown) : null; });
    console.log("topics by role (n, shown, played, liked, engaged% of shown):"); console.table(byRole);
    console.log("core fetched share vs like share, by liked cluster:"); console.table(clusters);
    console.log(`explore: ${explore.hits} graduated, ${explore.expired} expired -> hit-rate ${explore.hits + explore.expired ? Math.round(100 * explore.hits / (explore.hits + explore.expired)) : "n/a"}%, share ${(explore.share * 100).toFixed(0)}%${explore.adapted ? " (adapted)" : " (default; needs " + QUEUE_COMPOSE.exploreMinResolved + " resolved)"}`);
    console.log("by generation arm (v1 = pre-roles, v2 = roles+fit, v2-nofit = roles, anchoring only):"); console.table(byGen);
    return { byRole, clusters, explore, byGen };
};

function initSmartFeed() {
    state.smartFeedVideos = [];
    state.smartFeedUsedTopics = [];
    state.smartFeedLoading = false;
    state.smartFeedSubscriptionIndex = 0;
    state.smartFeedInitialized = true;
    state.smartFeedPreloadLoading = false;
    state.smartFeedAwaitingDiversity = false;
    _preloadStalledRounds = 0;
    _coldFastFanAttempted = false;
    _firstRowBatchDeferred = false;
    _emptyFallbackAt = 0;
    
    // Get positive topics randomized by weight
    state.smartFeedTopicsQueue = composeTopicQueue(state.topics);

    // ── Graph-based topic discovery: inject related topics ──
    const recentLiked = (state.likedTopics || []).slice(-5);
    if (recentLiked.length > 0 && state.ontologyGraph) {
        // Filter burns here too: the graph is a separate path into the queue
        // and it used to let a topic you had explicitly nuked walk right back
        // in through its neighbours.
        // Capped at 2: graph injection bypasses pool hygiene, so it is charged
        // against the explore budget rather than added on top of it.
        const graphSuggestions = graphGetRelatedForDiscovery(state.ontologyGraph, recentLiked, 2)
            .filter(t => !isBurned(t));
        graphSuggestions.forEach((topic, i) => {
            if (!state.smartFeedTopicsQueue.includes(topic)) {
                const insertPos = Math.min(i * 3, state.smartFeedTopicsQueue.length);
                state.smartFeedTopicsQueue.splice(insertPos, 0, topic);
            }
        });
        if (graphSuggestions.length > 0) {
            debug("[Smart Feed] Graph-discovered topics:", graphSuggestions);
        }
    }
    
    debug("[Smart Feed] Initialized with topics queue:", state.smartFeedTopicsQueue);
    
    // Start background preloading
    fillSmartFeedPreloadBuffer();

    // Phase A3-4: one lateral batch per day from the top like-mined seed,
    // uncoupled from thresholds. Feed-init only (never a render loop); the
    // 24 h stamp lives in state.exploreDripAt and maybeRunExploreDrip never
    // throws. Deferred a task so it never sits ahead of the first paint.
    setTimeout(maybeRunExploreDrip, 0);
}

// Boot channel sync waits for the first smart-feed row (or this bound) so
// /scraper/collect channel traffic never races the cold topic fan.
const BOOT_FEED_SYNC_MAX_WAIT_MS = 5000;
const BOOT_FEED_SYNC_POLL_MS = 250;
const BOOT_FEED_SYNC_FRESH_MS = 30 * 60e3;
let _deferredBootSyncPending = false;
let _deferredPreloadPending = false;

/** True while a video is actively playing in full Watch Mode (not Miniplayer). */
function isWatchModePlaying() {
    return !!(state.currentlyPlayingId && state.isVideoPlaying && !state.isMiniplayer);
}

/** Resume background work deferred while a video was playing in Watch Mode. */
function onPlaybackInactive() {
    if (isWatchModePlaying()) return;
    if (_deferredBootSyncPending) {
        _deferredBootSyncPending = false;
        syncFeeds();
    }
    if (_deferredPreloadPending) {
        _deferredPreloadPending = false;
        if (state.currentView === "smart-feed" && !state.smartFeedPreloadLoading) {
            armSmartFeedPreloadRetry();
        }
    }
}

/** Schedule low-priority work when the main thread is idle. */
function scheduleIdleTask(fn, timeoutMs) {
    if (typeof requestIdleCallback === "function") {
        requestIdleCallback(() => fn(), { timeout: timeoutMs || 300 });
    } else {
        setTimeout(fn, 50);
    }
}

/** Ensure the Discovery Feed header + #suggestions-grid exist inside #video-grid. */
function ensureSmartFeedGrid(grid) {
    const targetGrid = grid || (typeof document !== "undefined" ? document.getElementById("video-grid") : null);
    if (!targetGrid) return null;
    let suggestionsHeader = targetGrid.querySelector(".suggestions-section-header");
    let suggestionsGrid = document.getElementById("suggestions-grid");
    if (!suggestionsHeader || !suggestionsGrid) {
        targetGrid.innerHTML = "";
        suggestionsHeader = document.createElement("div");
        suggestionsHeader.className = "suggestions-section-header";
        suggestionsHeader.style.gridColumn = "1 / -1";
        suggestionsHeader.innerHTML = `
                <div style="display: flex; align-items: center; justify-content: space-between; width: 100%;">
                    <div style="display: flex; align-items: center; gap: 0.5rem;">
                        <h2 class="discover-section-title" style="font-size: 1.15rem; font-weight: 700; margin: 0; display: flex; align-items: center; gap: 0.5rem;">
                            <span>Discovery Feed</span>
                        </h2>
                        <span class="suggestions-badge">AI Discovery</span>
                    </div>
                    <span style="font-size: 0.8rem; color: var(--text-muted);">Based on your topics & interests</span>
                </div>
            `;
        targetGrid.appendChild(suggestionsHeader);

        suggestionsGrid = document.createElement("div");
        suggestionsGrid.id = "suggestions-grid";
        suggestionsGrid.className = "video-grid";
        targetGrid.appendChild(suggestionsGrid);
    }
    return suggestionsGrid;
}

/** Run the load-time syncFeeds once the first Discovery row is up, or after
 *  BOOT_FEED_SYNC_MAX_WAIT_MS; skips when the cached subscriptions are fresh
 *  (<30 min) and defers if actively watching in Watch Mode. */
function scheduleBootFeedSync() {
    const lastSync = (state.cache && state.cache.lastSync) || 0;
    if (lastSync > 0 && (Date.now() - lastSync) < BOOT_FEED_SYNC_FRESH_MS) {
        debug("[Boot Sync] Subscription cache is fresh; skipping boot syncFeeds.");
        return;
    }
    const started = Date.now();
    const tick = () => {
        const rowReady = state.currentView !== "smart-feed" ||
            (state.smartFeedVideos || []).length >= SMART_FEED_BATCH_SIZE;
        if (rowReady || Date.now() - started >= BOOT_FEED_SYNC_MAX_WAIT_MS) {
            if (isWatchModePlaying()) {
                _deferredBootSyncPending = true;
                return;
            }
            syncFeeds();
            return;
        }
        setTimeout(tick, BOOT_FEED_SYNC_POLL_MS);
    };
    tick();
}

/** Boot work that must not delay the first paint: runs one task after renderFeed. */
function runDeferredBootWork() {
    // Event wiring and suggestions run right away so the UI is interactive;
    // low-priority background network calls yield to idle time so they never
    // compete with the cold-start 3-topic fan and initial thumbnails.
    setupEventListeners();
    renderSearchSuggestions();
    scheduleIdleTask(() => {
        startCrossBrowserSync();
        fetchWallgardenModels();
        fetchWeather();
        fetchGoogleApiKey();
    }, 300);
}

// Initialize Application
document.addEventListener("DOMContentLoaded", () => {
    loadState();
    // One-time cleanup of unearned/broad topics (e.g. "music video") MUST run
    // before initSmartFeed / renderSearchSuggestions / renderFeed read state.
    purgeUnearnedTopics();
    // Existing profiles carry a topic pool that has been growing unbounded
    // since day one; clear the silt before anything reads from it.
    pruneTopicPool();
    // Pre-create #suggestions-grid before initSmartFeed() so synchronous
    // fast-fan cache hits paint directly into it instead of being wiped and
    // rebuilt by renderFeed() a millisecond later.
    if (state.currentView === "smart-feed" && (state.topics || []).some(t => t && t.weight > 0)) {
        ensureSmartFeedGrid();
    }
    initSmartFeed();
    updateSubCount();

    // Render cached feed immediately so the UI is active and loads discovery videos
    renderFeed();

    // Models / suggestions / weather / API key are not on the first-paint path.
    setTimeout(runDeferredBootWork, 0);

    // Mirror our current state to the extension so the YouTube-side Save button
    // has playlists + saved-video badges from the moment the dashboard loads.
    setTimeout(broadcastAppState, 1200);

    // setupEventListeners() and startCrossBrowserSync() run inside
    // runDeferredBootWork (above), one task after the first paint.

    // Auto-sync feeds on every load, but after the first Discovery row (or a
    // 5 s bound) so channel sync never competes with the cold topic fan.
    scheduleBootFeedSync();

    // NO launch brainstorm. Opening the dashboard is not a request for 100 new
    // topics; the pool that exists is served, and the queue refills it only
    // when a signal earns it.

    // Mine any not-yet-extracted likes into topics. 8s puts this after the
    // first cross-browser sync pull has merged remote likes in; idempotent
    // via state.minedVideos, so running on every load is fine. This is the one
    // load-time LLM call that survives: it converts likes the user already gave
    // us, rather than inventing new topics.
    setTimeout(() => {
        if (collectUnminedLikes().length) enqueueAgentJob("mine_likes", "likes", {});
    }, 8000);

    // The checklist drains only while the user is idle.
    ["scroll", "click", "keydown", "mousemove", "touchstart"].forEach(evt =>
        window.addEventListener(evt, markUserActivity, { passive: true })
    );
    setInterval(maybeFlushAgentQueue, 5000);
    updateAgentQueueBadge();

    // Regenerate the taste profile if likes moved enough since the last one.
    setTimeout(() => refreshTasteProfile(), 12000);

    // Grounding gate over the upcoming topic queue (fail-open). Runs on a real
    // 90s interval — the old one-shot scheduleGrounding(20000) here was
    // cancelled within ~1.5s by the preload loop's own (now deleted) re-arm,
    // so in practice the gate only fired by accident.
    startGroundingInterval();
});

// Update subscription count badge in sidebar
function updateSubCount() {
    const el = document.getElementById("nav-sub-count");
    if (el) el.textContent = state.channels.length;
}

let currentSearchSuggestions = [];

function getSuggestionsPool() {
    const pool = [];
    const seen = new Set();
    const add = (phrase) => {
        if (!phrase) return;
        const normalized = phrase.trim().toLowerCase();
        if (!normalized) return;
        if ((state.dislikedTopics || []).some(dt => dt.toLowerCase() === normalized)) return;
        if (isBurned(normalized)) return;
        if (!seen.has(normalized)) {
            seen.add(normalized);
            pool.push(normalized);
        }
    };

    // 1. Liked topics
    (state.likedTopics || []).forEach(t => add(t));
    // 2. Recent search history
    (state.searchHistory || []).forEach(q => add(q));
    // 3. User preferred (topics with weight > 0)
    (state.topics || []).filter(t => t.weight > 0).forEach(t => add(t.phrase));
    // 4. Brainstormed queue
    (state.smartFeedTopicsQueue || []).forEach(t => add(t));
    
    return pool;
}

// ── Burning a topic ─────────────────────────────────────────────────────
// Deleting a topic used to just blacklist the exact string, so burning
// "self care" bought you "mindful living" on the next brainstorm. A burn now
// has to GENERALISE, which means three things beyond forgetting the phrase:
//   1. it becomes a disliked topic, so its videos take the scoring penalty;
//   2. it goes negative in the ontology graph and propagates to neighbours,
//      which damps the whole semantic cluster it came from;
//   3. its siblings — topics sharing its distinctive words — get demoted, so
//      the shape of the mistake dies with it and not just the one instance.

// Words too common to carry a topic's identity. "long term aging" is generic
// because of "aging", not because of "long"/"term".
const TOPIC_STOPWORDS = new Set([
    "the", "a", "an", "of", "and", "for", "in", "on", "to", "with", "at", "by",
    "long", "term", "new", "best", "top", "how", "diy", "advanced", "basic",
    "modern", "high", "low", "big", "small", "good", "great",
]);

/** Canonical form of a topic phrase, for storage and all comparisons. */
function normalizeTopic(phrase) {
    return (phrase || "").trim().toLowerCase();
}

/** The state.topics entry whose normalized phrase equals `normalizedKey`. */
function findStateTopic(normalizedKey) {
    return (state.topics || []).find(t => normalizeTopic(t.phrase) === normalizedKey);
}

// Scoring markers appended to video.matchedTopics (see getScoreAndMatches) are
// diagnostics, not topic labels. Every consumer that treats matchedTopics as
// topics filters them through isTopicMatchLabel().
const AUDIT_MATCH_MARKERS = new Set([
    "all-caps", "punctuation", "viral-spam", "vintage", "liked-channel",
    "user-liked", "user-disliked"
]);

/** True when a matchedTopics entry is a real topic label, not an audit marker. */
function isTopicMatchLabel(label) {
    if (typeof label !== "string") return false;
    const k = normalizeTopic(label);
    if (!k) return false;
    if (k.startsWith("disliked:")) return false;
    return !AUDIT_MATCH_MARKERS.has(k);
}

/** The words that actually give a topic its identity. */
function topicKeyTokens(phrase) {
    return normalizeTopic(phrase)
        .split(/[^a-z0-9]+/)
        .filter(w => w.length > 2 && !TOPIC_STOPWORDS.has(w));
}

/**
 * Near-duplicate signature: every token of the phrase, filler included, so
 * mined variants that differ only by a short marker ("raku firing a" vs
 * "raku firing b") stay distinct. A phrase made only of stopwords has no
 * identity at all.
 */
function nearDupSignature(phrase) {
    const raw = normalizeTopic(phrase).split(/[^a-z0-9]+/).filter(Boolean);
    if (!raw.length) return [];
    return raw.some(w => !TOPIC_STOPWORDS.has(w)) ? raw : [];
}

// ── Near-duplicate collapse (plan §4.3) ───────────────────────────────
// Exact-string dedupe let "woodworking hand tools" and "hand woodworking
// tools" live side by side as two topics with two weights and two fetch
// budgets — the audit's "no semantic distance" failure. Every insert site
// now asks findNearDuplicateTopic() first and merges into the survivor
// instead of minting a second string.
const NEAR_DUP_JACCARD = 0.8;
const _nearDupLogAt = new Map();

/**
 * Token-set Jaccard against every live state.topics phrase; >= 0.8 is a
 * duplicate. Cluster guard: two topics that both carry a `cluster` are only
 * duplicates inside the SAME cluster (the backend planner's cluster label is
 * evidence the strings mean different things); if either lacks one, compare
 * globally. Negatives (weight <= 0) are user decisions — never merge into
 * them, or a burn would be resurrected by a lookalike insert.
 * opts: { cluster } — the incoming phrase's cluster, if known.
 * Returns the matching topic record or null (highest Jaccard wins).
 */
function findNearDuplicateTopic(phrase, opts) {
    const tokens = nearDupSignature(phrase);
    if (!tokens.length) return null;
    const a = new Set(tokens);
    const incomingCluster = (opts && opts.cluster) || null;
    let best = null, bestScore = 0;
    (state.topics || []).forEach(t => {
        if (!t || !t.phrase) return;
        if (typeof t.weight === "number" && t.weight <= 0) return;
        if (incomingCluster && t.cluster && incomingCluster !== t.cluster) return;
        const bTokens = nearDupSignature(t.phrase);
        if (!bTokens.length) return;
        const score = jaccardSimilarity(a, new Set(bTokens));
        if (score >= NEAR_DUP_JACCARD && score > bestScore) { best = t; bestScore = score; }
    });
    return best;
}

// One debug line per merged pair per minute — the insert loops would spam it.
function logNearDupMerge(from, to) {
    const key = normalizeTopic(from) + "\u0000" + normalizeTopic(to);
    const now = Date.now();
    if (now - (_nearDupLogAt.get(key) || 0) < 60000) return;
    _nearDupLogAt.set(key, now);
    debug(`[Topics] merged near-duplicate "${from}" -> "${to}"`);
}

/**
 * Merge a would-be duplicate insert into an existing topic: weight max, and
 * never downgrade an earned origin (like-mined / hand / engaged) to a
 * generated one (brainstorm / seed) — the reverse direction is allowed.
 * Recency fields are only touched when the record already carries them
 * (legacy fixtures have no lastSeenAt and must not gain one here).
 */
const EARNED_ORIGINS = ["like-mined", "hand", "engaged"];
function mergeNearDuplicateTopic(existing, incoming) {
    if (!existing || !incoming) return existing;
    existing.weight = Math.max(existing.weight || 0, incoming.weight || 0);
    if (!EARNED_ORIGINS.includes(existing.origin) && incoming.origin) {
        existing.origin = incoming.origin;
    }
    const nowTs = Date.now();
    if ("lastSeenAt" in existing) existing.lastSeenAt = nowTs;
    if ("addedAt" in existing) existing.addedAt = nowTs;
    logNearDupMerge(incoming.phrase, existing.phrase);
    saveTopics();
    return existing;
}

// ── Burn parole ──────────────────────────────────────────────────────
// Burns are sentences, not death: taste changes over months. An entry serves
// 6 months × 2^(strikes-1); after that it becomes ELIGIBLE again — it is not
// deleted, so a re-burn finds the record, increments strikes and doubles the
// next sentence. Entries are {q, t, strikes}; readers tolerate the legacy
// bare-string shape (old localStorage, old backups, test fixtures) and the
// load path canonicalises.
const BURN_PAROLE_BASE_MS = 6 * 30 * 86400e3;

// Curated association clusters for polarizing modifiers. When a user burns a
// compound topic like "vegan bbq", the positive anchor ("bbq") is protected
// while the discriminating modifier ("vegan") and its semantic association
// cluster ("plant-based", "meatless", "seitan", "tofu", ...) are permanently
// blocked across topic pools and video titles.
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
    "fortnite": ["fortnite", "vbucks", "battle royale montage"]
};

function collectPositiveAnchorTokens(excludePhrase) {
    const pos = new Set();
    const excl = normalizeTopic(excludePhrase);
    const addWords = (text) => {
        if (!text) return;
        const norm = normalizeTopic(text);
        if (!norm || norm === excl) return;
        norm.split(/[^a-z0-9-]+/).forEach(w => {
            if (w.length > 2 && !TOPIC_STOPWORDS.has(w)) pos.add(w);
        });
    };

    (state.likedTopics || []).forEach(addWords);
    (state.likedVideos || []).forEach(v => {
        if (!v) return;
        if (v.title && v.title !== "Liked Video (Synced)") addWords(v.title);
        if (v.discoveryTopic) addWords(v.discoveryTopic);
        (v.matchedTopics || []).forEach(t => {
            if (isTopicMatchLabel(t)) addWords(t);
        });
    });
    const likeCounts = typeof buildTopicLikeCounts === "function" ? buildTopicLikeCounts() : {};
    Object.entries(state.ratingStates || {}).forEach(([id, st]) => {
        if (!st || st.r !== 5 || !st.v) return;
        if (st.v.title && st.v.title !== "Liked Video (Synced)") addWords(st.v.title);
        if (st.v.discoveryTopic) addWords(st.v.discoveryTopic);
        (st.v.matchedTopics || []).forEach(t => {
            if (isTopicMatchLabel(t)) addWords(t);
        });
        (((state.minedVideos || {})[id] || {}).topics || []).forEach(addWords);
    });
    (state.topics || []).forEach(t => {
        if (!t || !t.phrase || t.weight <= 0) return;
        const p = normalizeTopic(t.phrase);
        if (p === excl) return;
        // Only topics with explicit user engagement (liked, played, or core role)
        // act as positive anchors for contrastive facet splitting.
        const engaged = (likeCounts[p] || 0) >= 0.5 ||
            (typeof topicSignalTotal === "function" && (topicSignalTotal(p, "play") > 0 || topicSignalTotal(p, "open") >= 2)) ||
            t.role === "core";
        if (engaged) addWords(p);
    });
    return pos;
}

/**
 * Contrastive discriminating-facet extraction when burning a phrase.
 * If `phrase` is a compound topic containing a positive anchor (e.g. "bbq")
 * alongside an unprotected modifier (e.g. "vegan"), or contains a known
 * polarizing modifier from FACET_ASSOCIATION_GRAPH, the positive anchor is
 * spared while the discriminating modifier and its association cluster are
 * permanently added to `state.rejectedFacets`.
 */
function extractRejectedFacets(burnedPhrase) {
    const norm = normalizeTopic(burnedPhrase);
    if (!norm) return { protectedAnchors: [], extracted: {} };
    const tokens = norm.split(/[^a-z0-9-]+/).filter(w => w.length > 2 && !TOPIC_STOPWORDS.has(w));
    if (tokens.length === 0) return { protectedAnchors: [], extracted: {} };

    const posTokens = collectPositiveAnchorTokens(norm);
    const protectedAnchors = tokens.filter(w => posTokens.has(w));
    const unprotected = tokens.filter(w => !posTokens.has(w));
    const hasPositiveAnchor = protectedAnchors.length > 0;
    const extracted = {};
    const now = Date.now();

    if (!state.rejectedFacets || typeof state.rejectedFacets !== "object") {
        state.rejectedFacets = {};
    }

    unprotected.forEach(w => {
        const isKnownModifier = Object.prototype.hasOwnProperty.call(FACET_ASSOCIATION_GRAPH, w);
        // Only extract a single-token permanent facet block when:
        //  (a) it is a known polarizing modifier in FACET_ASSOCIATION_GRAPH, OR
        //  (b) the burned phrase contrasts a confirmed positive anchor ("bbq")
        //      with a discriminating modifier ("vegan").
        if (hasPositiveAnchor || isKnownModifier) {
            const rawAliases = FACET_ASSOCIATION_GRAPH[w] || [w];
            const safeAliases = [];
            rawAliases.forEach(al => {
                const alNorm = normalizeTopic(al);
                const alTokens = alNorm.split(/[^a-z0-9-]+/).filter(tok => tok.length > 2);
                if (alNorm && !alTokens.some(tok => posTokens.has(tok))) {
                    if (!safeAliases.includes(alNorm)) safeAliases.push(alNorm);
                }
            });
            if (!safeAliases.includes(w)) safeAliases.unshift(w);
            const rec = {
                facet: w,
                fromTopic: norm,
                protectedAnchors,
                aliases: safeAliases,
                t: now,
                permanent: true
            };
            state.rejectedFacets[w] = rec;
            extracted[w] = rec;
        }
    });

    if (Object.keys(extracted).length > 0) {
        saveRejectedFacets();
    }
    return { protectedAnchors, extracted };
}

/**
 * Returns the rejected facet key if `text` contains any active rejected facet
 * or one of its association aliases on word boundaries; otherwise null.
 */
function isRejectedByFacet(text) {
    if (!text || !state.rejectedFacets || typeof state.rejectedFacets !== "object") return null;
    const norm = normalizeTopic(text);
    if (!norm) return null;
    const facets = Object.entries(state.rejectedFacets);
    if (facets.length === 0) return null;

    for (const [facet, rec] of facets) {
        if (!rec || rec.deleted) continue;
        const aliases = Array.isArray(rec.aliases) && rec.aliases.length ? rec.aliases : [facet];
        for (const al of aliases) {
            const alNorm = normalizeTopic(String(al || ""));
            if (!alNorm) continue;
            const escaped = alNorm.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
            const re = new RegExp(`(?:^|[^a-z0-9])${escaped}(?:$|[^a-z0-9])`, "i");
            if (re.test(norm)) return facet;
        }
    }
    return null;
}

function burnRecord(b) {
    if (typeof b === "string") return { q: normalizeTopic(b), t: Date.now(), strikes: 1 };
    return { q: normalizeTopic(b.q), t: b.t || Date.now(), strikes: b.strikes || 1 };
}

function isBurnServing(rec, now) {
    return (now - rec.t) < BURN_PAROLE_BASE_MS * Math.pow(2, (rec.strikes || 1) - 1);
}

/** Phrases currently serving a burn sentence — the only ones filters honour. */
function activeBurnedPhrases() {
    const now = Date.now();
    return (state.burnedQueries || [])
        .map(burnRecord)
        .filter(r => r.q && isBurnServing(r, now))
        .map(r => r.q);
}

// isBurned runs once per topic across the whole pool (suggestions, prune,
// brainstorm). Recomputing every burned query's signature on each call was
// O(topics × burned × words); cache them and rebuild only when the burned list
// changes (new identity or length), plus an explicit bust in burnTopic for the
// at-cap push+shift case that leaves the length unchanged. The cache also
// self-expires hourly so a sentence ending mid-session is eventually honoured.
let _burnedSigCache = null;
function invalidateBurnedSignatures() { _burnedSigCache = null; }
function getBurnedSignatures() {
    const burned = state.burnedQueries || [];
    const stale = _burnedSigCache && (Date.now() - _burnedSigCache.builtAt > 3600e3);
    if (!_burnedSigCache || stale || _burnedSigCache.ref !== burned || _burnedSigCache.n !== burned.length) {
        const active = activeBurnedPhrases();
        _burnedSigCache = {
            ref: burned,
            n: burned.length,
            builtAt: Date.now(),
            exact: new Set(active),
            sigs: active.map(topicKeyTokens).filter(s => s.length > 0),
        };
    }
    return _burnedSigCache;
}

/**
 * True if `phrase` is burned outright, or is a reworded/elaborated version of
 * something burned — one that contains the burned topic's full identity
 * ("self care" burned also rejects "self care routines"). Burning a specific
 * phrase does NOT take out the broader topic it specialises: burning
 * "kiln safety" leaves "kiln atmosphere control" alone, and burning
 * "quantum computing" leaves the general topic "computing" alone.
 */
function isBurned(phrase) {
    const normalized = normalizeTopic(phrase);
    if (!normalized) return false;
    const { exact, sigs } = getBurnedSignatures();
    if (exact.has(normalized)) return true;
    if (isRejectedByFacet(normalized)) return true;

    const sig = topicKeyTokens(normalized);
    if (sig.length === 0) return false;
    const sigSet = new Set(sig);
    // The candidate must contain EVERY word of some burned topic's identity.
    return sigs.some(bs => bs.every(w => sigSet.has(w)));
}

/**
 * Burn a topic and everything it teaches us. Returns the sibling topics that
 * were demoted as collateral, so callers can tell the user what just happened.
 */
function burnTopic(phrase) {
    const normalized = (phrase || "").trim().toLowerCase();
    if (!normalized) return [];

    // A profile saved before these lists existed will be missing them.
    if (!Array.isArray(state.burnedQueries)) state.burnedQueries = [];
    if (!Array.isArray(state.dislikedTopics)) state.dislikedTopics = [];
    if (!Array.isArray(state.topics)) state.topics = [];

    // 1. Remember it — as a sentence, not forever. A fresh burn serves 6
    //    months; re-burning after parole doubles the next sentence. Re-burning
    //    while still serving just restarts the clock (same strikes) so a
    //    grounding SLOP verdict can't stack strikes on one bad week.
    const existingIdx = state.burnedQueries.findIndex(b => burnRecord(b).q === normalized);
    if (existingIdx !== -1) {
        const rec = burnRecord(state.burnedQueries[existingIdx]);
        if (!isBurnServing(rec, Date.now())) rec.strikes += 1;
        rec.t = Date.now();
        state.burnedQueries[existingIdx] = rec;
    } else {
        state.burnedQueries.push({ q: normalized, t: Date.now(), strikes: 1 });
        if (state.burnedQueries.length > 500) state.burnedQueries.shift();
    }
    invalidateBurnedSignatures();
    saveBurnedQueries();

    // 1b. Contrastive discriminating-facet extraction: if burning "vegan bbq"
    //     while "bbq" is a positive anchor, protect "bbq" and permanently block
    //     "vegan" + its association cluster ("plant-based", "meatless", "seitan", ...).
    extractRejectedFacets(normalized);

    // 2. Make it an actual negative signal. Without this the topic kept its
    //    positive weight everywhere except the suggestion list. Entries added
    //    HERE are tagged so they parole with the burn; hand-typed dislikes
    //    (settings input / toggle) carry no tag and stay permanent.
    if (!state.dislikedTopics.some(t => t.toLowerCase() === normalized)) {
        state.dislikedTopics.push(normalized);
        if (!state.dislikedTopicsMeta) state.dislikedTopicsMeta = {};
        state.dislikedTopicsMeta[normalized] = { t: Date.now(), viaBurn: true };
        persistField("disliked_topics_meta", state.dislikedTopicsMeta);
        saveDislikedTopics();
    }

    // 3. Drive it negative in the graph and let the penalty spread to its
    //    neighbours, so the cluster it belongs to cools off too.
    if (state.ontologyGraph && typeof graphUpsertNode === "function") {
        const nodeId = graphUpsertNode(state.ontologyGraph, normalized, "Topic", -8);
        if (typeof graphPropagateNegative === "function") {
            graphPropagateNegative(state.ontologyGraph, nodeId);
        }
        if (typeof saveOntologyGraph === "function") saveOntologyGraph();
    }

    // 4. Demote the siblings that share its identity. This is the part that
    //    generalises: burning "hazard analysis" should also cost "hazard
    //    assessment" and "hazard protocols", not leave them at full weight.
    const sig = topicKeyTokens(normalized);
    const demoted = [];
    if (sig.length > 0) {
        (state.topics || []).forEach(t => {
            const tp = t.phrase.toLowerCase();
            if (tp === normalized) return;
            const shared = topicKeyTokens(tp).filter(w => sig.includes(w)).length;
            // Needs to share the burned topic's whole identity, not one word.
            if (shared === sig.length && t.weight > 0) {
                t.weight = Math.max(0, t.weight - 4);
                demoted.push(t.phrase);
            }
        });
    }

    // 5. Now forget it everywhere it could still surface, along with any topic
    //    that matches a newly extracted rejected facet.
    const shouldDropTopic = (p) => {
        const normP = normalizeTopic(p);
        return normP === normalized || !!isRejectedByFacet(normP);
    };
    state.likedTopics = (state.likedTopics || []).filter(t => !shouldDropTopic(t));
    saveLikedTopics();
    state.searchHistory = (state.searchHistory || []).filter(q => !shouldDropTopic(q));
    saveSearchHistory();
    state.smartFeedTopicsQueue = (state.smartFeedTopicsQueue || []).filter(t => !shouldDropTopic(t));
    state.topics = (state.topics || []).filter(t => !shouldDropTopic(t.phrase));
    saveTopics();
    invalidateScoreCache();

    // 6. Evict its videos and its bookkeeping. Every AUTOMATIC burn used to
    //    leave up to 8 videos of the burned topic in the persisted suggestion
    //    pool (only the manual nuke path open-coded this cleanup), plus a
    //    ledger record and a grounding verdict for a topic that no longer
    //    exists.
    const matchesBurned = v => {
        const vt = (v.discoveryTopic || v._topic || v.topic || "").trim().toLowerCase();
        return vt === normalized || !!isRejectedByFacet(vt) || !!isRejectedByFacet(v.title || "");
    };
    if (Array.isArray(state.smartFeedSuggestionPool)) {
        const beforePool = state.smartFeedSuggestionPool.length;
        state.smartFeedSuggestionPool = state.smartFeedSuggestionPool.filter(v => !matchesBurned(v));
        if (state.smartFeedSuggestionPool.length !== beforePool) saveSmartFeedSuggestionPool();
    }
    if (Array.isArray(state.smartFeedVideos)) {
        state.smartFeedVideos = state.smartFeedVideos.filter(v => !matchesBurned(v));
    }
    state.smartFeedUsedTopics = (state.smartFeedUsedTopics || []).filter(t => normalizeTopic(t) !== normalized);
    if (state.topicSignals && state.topicSignals[normalized]) {
        delete state.topicSignals[normalized];
        saveTopicSignals();
    }
    if (state.groundingVerdicts && state.groundingVerdicts[normalized]) {
        delete state.groundingVerdicts[normalized];
        saveGroundingVerdicts();
    }
    // Sweep the weight-0 siblings step 4 just created, instead of leaving them
    // for whichever unrelated growth event next triggers a prune.
    pruneTopicPool();

    debug(`[Learn] Burned "${normalized}"`
        + (demoted.length ? `; demoted ${demoted.length} sibling(s): ${demoted.join(", ")}` : ""));
    return demoted;
}

/**
 * Keep the topic pool from turning into a junk drawer. It was append-only:
 * every topic the LLM ever produced lived forever at weight 5, good ones got
 * consumed by the feed while duds just accumulated, and the suggestion chips
 * sampled that silt at random. Decay what goes unused and evict the tail.
 */
const TOPIC_POOL_MAX = 400;
const TOPIC_DECAY_PER_PRUNE = 0.5;

// Wall-clock staleness thresholds. The old decay keyed on the session-only
// smartFeedUsedTopics list, which is reset on every nav and never persisted —
// so the one prune guaranteed to run (page load) decayed NOTHING, the 0.5
// floor made weight-eviction unreachable, and the 400 cap ended up evicting
// the topics the feed had actually served (the only ones decay ever touched)
// while never-served silt kept its birth weight forever.
const TOPIC_STALE_DECAY_MS = 7 * 86400e3;   // no signal for a week -> start decaying
const TOPIC_STALE_EVICT_MS = 21 * 86400e3;  // decayed to the floor AND dead 3 weeks -> evict

// ── Provenance ───────────────────────────────────────────────────────
// Every topic records where it came from. Without this a guess (brainstorm /
// seed expansion) and a like-earned topic were indistinguishable to the role
// and weight logic, so a generated batch could take core seats and outrank
// what the user actually liked. Generated topics are capped at ADJACENT;
// like-mined and hand-added topics are core by evidence.
const GENERATED_TOPIC_ORIGINS = new Set(["brainstorm", "seed", "similar"]);
const LIKE_MINE_BASE_WEIGHT = { A: 10, B: 9 };   // strictly above the brainstorm cap
const BRAINSTORM_WEIGHT_CAP = 6;
const PROVEN_PLAY_TTL_MS = 90 * 86400e3;         // play evidence expires; likes have their own decay

// ── Finance precision pack ───────────────────────────────────────────
// The miner produces finance topics ("equities", "macro", "crypto") and
// polysemous ones ("market", "rates", "oil") that a generic policy cannot
// separate from pump content. ONE lexicon feeds all three consumers — the
// topic-policy fallback, the pump gate and the feed-mix stamp — so they
// always agree on what counts as finance.
//
// Deliberate omissions: bare "market", "rates" and "oil" are NOT lexicon
// entries. They are covered by exact BUILTIN presets, which keeps "oil
// painting", "flea market" and "rates for a haircut" out of the finance
// path. Ambiguous single words that collide with everyday English
// ("bond" → James Bond, "shares", "portfolio" → art, "trading" → cards,
// "yields" → recipes, "ira" → a name) only appear in finance collocations.
const FINANCE_LEXICON = [
    "equities", "equity market", "stocks", "stock market", "stock picks",
    "earnings", "dividends", "valuation", "etf", "etfs", "etf flows",
    "index fund", "mutual fund", "investment portfolio", "stock portfolio",
    "macro", "macroeconomics", "inflation", "cpi", "fomc",
    "federal reserve", "rate cut", "rate cuts", "rate hike", "rate hikes",
    "interest rate", "interest rates", "bond market", "treasury bond",
    "treasury yields", "bond yields", "commodities", "commodity market", "crude oil",
    "oil price", "oil futures", "gold price", "silver price",
    "natural gas", "opec", "personal finance", "budgeting", "retirement",
    "401k", "roth ira", "mortgage", "crypto", "cryptocurrency", "bitcoin",
    "ethereum", "altcoin", "defi", "blockchain", "day trading",
    "stock trading", "options trading", "forex", "investing",
    "investment", "finance", "financial", "economy", "gdp", "recession",
    "hedge fund", "private equity", "venture capital", "ipo", "short selling"
];

// Narrow pump/scam phrasing only. Modelled on the extension's comment scam
// rule (extension/scripts/content.js), which names the offer plus the
// promise; every branch here needs an OFFER shape, not just a finance word.
// "airdrop"/"presale" need a claim/join verb so crypto NEWS survives.
const FINANCE_SCAM_RE = /\b(guaranteed (?:returns?|profits?|gains?|income)|risk[- ]free (?:returns?|profits?|gains?)|(?:100x|1000x)|\d{2,}x guaranteed|signal (?:group|channel|service)s?|vip (?:group|signal|trading|members)|claim (?:your )?airdrop|airdrop (?:claim|is live|now live|whitelist)|presale (?:live|whitelist|now)|join (?:the )?(?:airdrop|presale)|prop[- ]?firm.{0,24}payouts?|funded account payouts?|recovery (?:agent|expert|specialist)|get your (?:money|crypto|funds) back|binary options?|financial freedom (?:in|within) \d+ (?:days?|weeks?|months?))\b/i;

const FINANCE_EXPLORE_ALTERNATION = 0.5;  // share of drip days that seed from a finance topic
const FINANCE_MIN_SHARE = 0.25;            // finance topics must be ≥¼ of like-mined to alternate

/** Lazily-built word-boundary matcher over FINANCE_LEXICON. */
let _financeLexiconRe = null;
function financeLexiconRe() {
    if (!_financeLexiconRe) {
        const terms = FINANCE_LEXICON.map(t => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
        _financeLexiconRe = new RegExp(`\\b(?:${terms.join("|")})\\b`, "i");
    }
    return _financeLexiconRe;
}

/** True when a topic / title / channel string looks like finance coverage. */
function isFinanceText(text) {
    return !!text && financeLexiconRe().test(String(text));
}

/** Where a topic came from: like-mined | hand | engaged | brainstorm | seed | similar | "" (legacy). */
function topicOrigin(t) {
    return (t && t.origin) || "";
}

function isGeneratedTopic(t) {
    return GENERATED_TOPIC_ORIGINS.has(topicOrigin(t));
}

/**
 * Like/hand-earned topics keep their seats through decay and the pool cap.
 * Play-only evidence ("engaged") decays like everything else — that exemption
 * was what made a brainstorm topic with two plays immortal.
 */
function isLikeEarnedTopic(t, likeCounts) {
    if (!t) return false;
    if (t.origin === "like-mined" || t.origin === "hand") return true;
    const k = normalizeTopic(t.phrase);
    if (!k) return false;
    if (likeCounts && (likeCounts[k] || 0) >= OUTCOME_PROVEN_MIN_LIKE_WEIGHT) return true;
    return (state.likedTopics || []).some(x => normalizeTopic(x) === k);
}

/** Most recent moment anything happened to this topic: added, or any signal. */
function topicFreshness(t) {
    const rec = (state.topicSignals || {})[normalizeTopic(t.phrase)];
    return Math.max(t.addedAt || 0, (rec && rec.t) || 0);
}

function pruneTopicPool() {
    if (!Array.isArray(state.topics)) return;
    const before = state.topics.length;
    const now = Date.now();

    const likedSet = new Set((state.likedTopics || []).map(normalizeTopic));
    const likeCounts = buildTopicLikeCounts();

    // Age-based decay. Exempt: negatives (user decisions) and like/hand-earned
    // topics (the ledger says they earn engagement — staleness there means the
    // feed under-served them, not that they failed). Play-only "engaged"
    // evidence decays; that permanent exemption is what made a generated topic
    // with two plays immortal.
    state.topics.forEach(t => {
        if (t.weight <= 0) return;
        // Unknown age is NOT infinite age: a topic that reaches here without a
        // stamp (legacy data, direct insertion) starts its clock now instead
        // of decaying on sight.
        if (!t.addedAt) { t.addedAt = now; return; }
        // A retired label is the probe's last-resort pool: it is shown rarely
        // by design, so staleness is not a verdict on it. Its weight is already
        // capped by markTopicRetired.
        if (isTopicRetired(t, now)) return;
        const phrase = normalizeTopic(t.phrase);
        const ignored = isIgnoredTopic(phrase, likeCounts);
        if (isLikeEarnedTopic(t, likeCounts) && !ignored) return;
        // An explore topic that was shown enough to be IGNORED has resolved:
        // the experiment failed. Drop it to the floor so the 21-day eviction
        // below can reach it. Core/adjacent keep the soft retirement only.
        if (t.role === "explore" && ignored) {
            t.weight = Math.min(t.weight, 0.5);
            return;
        }
        // Passive impressions on an already-IGNORED topic must not reset its
        // staleness clock, so decayed old likes can decay down instead of
        // staying frozen at weight 10 forever.
        const freshTs = ignored ? (t.addedAt || 0) : topicFreshness(t);
        if (now - freshTs > TOPIC_STALE_DECAY_MS) {
            t.weight = Math.max(0.5, t.weight - TOPIC_DECAY_PER_PRUNE);
        }
    });

    // Eviction: sat at the floor with three signal-free weeks behind it. Log
    // what went — this is destructive and should be inspectable, not trusted.
    const evicted = [];
    state.topics = state.topics.filter(t => {
        // Retired records stay reachable as the probe's last resort; once
        // evicted they could never be probed back. Burns still apply below.
        if (!isTopicRetired(t, now) && t.weight > 0 && t.weight <= 0.5 && t.addedAt &&
            now - topicFreshness(t) > TOPIC_STALE_EVICT_MS &&
            !likedSet.has(normalizeTopic(t.phrase))) {
            evicted.push(t.phrase);
            return false;
        }
        // Exact burns only. isBurned() generalises to supersets — using it
        // here would DELETE the siblings step 4 of burnTopic deliberately
        // demoted-but-kept (the two mechanisms were in silent disagreement;
        // the sibling policy is demote, and the generalising check guards the
        // ADD paths). The weight-0 case is burn-sibling demotion hitting zero.
        return t.weight !== 0 && !getBurnedSignatures().exact.has(normalizeTopic(t.phrase));
    });
    if (evicted.length) {
        let log = [];
        try { log = JSON.parse(localStorage.getItem(getProfileKey("topic_evict_log")) || "[]"); } catch (e) { /* fresh */ }
        log.push({ at: now, evicted });
        persistField("topic_evict_log", log.slice(-50));
        debug(`[Learn] Evicted ${evicted.length} stale topic(s): ${evicted.join(", ")}`);
    }

    // Hard cap: negatives and like/hand-earned topics keep their seats
    // (engaged evidence must not lose the cap fight to freshly-minted guesses);
    // the rest compete on weight.
    if (state.topics.length > TOPIC_POOL_MAX) {
        const keep = [];
        const contenders = [];
        state.topics.forEach(t => {
            if (t.weight < 0 || isLikeEarnedTopic(t, likeCounts) || isTopicRetired(t, now)) keep.push(t);
            else contenders.push(t);
        });
        contenders.sort((a, b) => b.weight - a.weight);
        state.topics = [...keep, ...contenders.slice(0, Math.max(0, TOPIC_POOL_MAX - keep.length))];
    }

    if (state.topics.length !== before) {
        debug(`[Learn] Pruned topic pool: ${before} -> ${state.topics.length}`);
    }
    saveTopics();
    invalidateScoreCache();
}

function deleteSuggestion(topic) {
    const normalized = topic.toLowerCase();

    burnTopic(normalized);

    // Remove from current active suggestion list
    const index = currentSearchSuggestions.indexOf(normalized);
    if (index > -1) {
        currentSearchSuggestions.splice(index, 1);
    }
    
    // Try to find a replacement!
    const pool = getSuggestionsPool();
    const replacement = pool.find(p => !currentSearchSuggestions.includes(p));
    if (replacement) {
        if (index > -1) {
            currentSearchSuggestions.splice(index, 0, replacement);
        } else {
            currentSearchSuggestions.push(replacement);
        }
    }
    
    // Re-render suggestions
    renderSearchSuggestions(true);
}

// How many chips to show before the "show more" fold. The old cloud dumped a
// random 50 in one flat wall, reshuffled on every render — nothing was ranked,
// so an AI dud and a topic you chose yourself looked identical and competed for
// the same attention. Show a short, RANKED, stable list instead.
const SUGGESTIONS_VISIBLE = 12;
let suggestionsExpanded = false;

/** Build the chip list: grouped by provenance, ranked by weight within group. */
function buildSuggestionGroups() {
    const seen = new Set();
    const take = (phrase) => {
        const n = (phrase || "").trim().toLowerCase();
        if (!n || seen.has(n)) return null;
        if ((state.dislikedTopics || []).some(dt => dt.toLowerCase() === n)) return null;
        if (isBurned(n)) return null;
        seen.add(n);
        return n;
    };
    const weightOf = (phrase) => {
        const t = (state.topics || []).find(x => x.phrase.toLowerCase() === phrase);
        return t ? t.weight : 0;
    };

    // Order matters: a topic you picked yourself outranks one the AI guessed.
    const yours = (state.likedTopics || [])
        .map(take).filter(Boolean)
        .sort((a, b) => weightOf(b) - weightOf(a));

    const recent = (state.searchHistory || []).slice(0, 8)
        .map(take).filter(Boolean);

    // Rank AI topics by the weight the backend's anchoring grade gave them, so
    // specific topics ("raku reduction firing") sit above broad ones
    // ("chemical reactions") instead of being shuffled together.
    const discovered = (state.topics || [])
        .filter(t => t.weight > 0)
        .sort((a, b) => b.weight - a.weight)
        .map(t => take(t.phrase)).filter(Boolean);

    return [
        { label: "Your interests", topics: yours, cls: "grp-yours" },
        { label: "Recent searches", topics: recent, cls: "grp-recent" },
        { label: "AI discoveries", topics: discovered, cls: "grp-ai" },
    ].filter(g => g.topics.length > 0);
}

// Render suggestion pills under the search bar
function renderSearchSuggestions(useExisting = false) {
    const container = document.getElementById("search-suggestions");
    if (!container) return;
    container.innerHTML = "";

    const groups = buildSuggestionGroups();

    if (!useExisting || currentSearchSuggestions.length === 0) {
        currentSearchSuggestions = groups.flatMap(g => g.topics);
    }

    if (groups.length === 0) return;

    const makePill = (topic, cls) => {
        const pill = document.createElement("div");
        pill.className = `suggestion-pill ${cls}`;

        const textSpan = document.createElement("span");
        textSpan.className = "suggestion-text";
        textSpan.textContent = topic.split(" ").map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");
        textSpan.addEventListener("click", () => {
            const searchInput = document.getElementById("input-search-videos");
            if (searchInput) searchInput.value = topic;
            state.discoverBatchIndex = 0;
            state.discoverMaxReached = false;
            triggerGlobalSearch(topic);
        });
        pill.appendChild(textSpan);

        const deleteSpan = document.createElement("span");
        deleteSpan.className = "delete-suggestion";
        deleteSpan.innerHTML = icon("x", 10);
        deleteSpan.title = `Remove "${topic}" — also damps similar topics`;
        deleteSpan.addEventListener("click", (e) => {
            e.stopPropagation();
            deleteSuggestion(topic);
        });
        pill.appendChild(deleteSpan);
        return pill;
    };

    // Collapsed: one tight ranked row. Expanded: the full set, grouped.
    if (!suggestionsExpanded) {
        const row = document.createElement("div");
        row.className = "suggestion-row";
        // Keep a little of each provenance rather than 12 AI topics in a row.
        const quota = [
            [groups.find(g => g.cls === "grp-yours"), 5],
            [groups.find(g => g.cls === "grp-recent"), 2],
            [groups.find(g => g.cls === "grp-ai"), SUGGESTIONS_VISIBLE],
        ];
        const shown = [];
        for (const [g, n] of quota) {
            if (!g) continue;
            for (const t of g.topics.slice(0, n)) {
                if (shown.length < SUGGESTIONS_VISIBLE && !shown.includes(t)) {
                    shown.push(t);
                    row.appendChild(makePill(t, g.cls));
                }
            }
        }
        container.appendChild(row);
    } else {
        groups.forEach(g => {
            const section = document.createElement("div");
            section.className = "suggestion-group";
            const h = document.createElement("span");
            h.className = "suggestion-group-label";
            h.textContent = g.label;
            section.appendChild(h);
            const row = document.createElement("div");
            row.className = "suggestion-row";
            g.topics.forEach(t => row.appendChild(makePill(t, g.cls)));
            section.appendChild(row);
            container.appendChild(section);
        });
    }

    const total = groups.reduce((n, g) => n + g.topics.length, 0);
    if (total > SUGGESTIONS_VISIBLE) {
        const toggle = document.createElement("button");
        toggle.className = "suggestion-toggle";
        toggle.textContent = suggestionsExpanded
            ? "Show less"
            : `Show all ${total} topics`;
        toggle.addEventListener("click", () => {
            suggestionsExpanded = !suggestionsExpanded;
            renderSearchSuggestions(true);
        });
        container.appendChild(toggle);
    }
}

// Helper to get profile-prefixed key for localstorage
function getProfileKey(key) {
    if (!state.currentProfile || state.currentProfile === "default") {
        return `wallgarden_default_${key}`;
    }
    return `wallgarden_${state.currentProfile}_${key}`;
}

// Load profiles list and current profile
function initProfiles() {
    const rawProfiles = localStorage.getItem("wallgarden_profiles");
    let parsed = rawProfiles ? JSON.parse(rawProfiles) : ["default"];
    
    // Sanitize profiles: ensure they are strings and remove corrupted "[object Object]" entries
    state.profiles = parsed.filter(p => typeof p === "string" && p !== "[object Object]");
    
    if (state.profiles.length === 0) {
        state.profiles = ["default"];
    } else if (!state.profiles.includes("default")) {
        state.profiles.unshift("default");
    }
    
    // Save sanitized list back to storage only when it actually changed
    const serializedProfiles = JSON.stringify(state.profiles);
    if (rawProfiles !== serializedProfiles) {
        localStorage.setItem("wallgarden_profiles", serializedProfiles);
    }
    
    const rawCurrentProfile = localStorage.getItem("wallgarden_current_profile");
    state.currentProfile = rawCurrentProfile || "default";
    
    if (!state.profiles.includes(state.currentProfile)) {
        state.currentProfile = "default";
        localStorage.setItem("wallgarden_current_profile", "default");
    }
}

// Load variables from Local Storage
function loadState() {
    initProfiles();
    
    // Migration helper
    function getStoredItem(key) {
        const prefixedKey = getProfileKey(key);
        let storedValue = localStorage.getItem(prefixedKey);
        if (storedValue === null && state.currentProfile === "default") {
            // Check legacy un-prefixed key
            const legacyVal = localStorage.getItem(`wallgarden_${key}`);
            if (legacyVal !== null) {
                debug(`[Profile Migration] Migrating legacy key wallgarden_${key} to ${prefixedKey}`);
                localStorage.setItem(prefixedKey, legacyVal);
                storedValue = legacyVal;
            }
        }
        return storedValue;
    }

    const rawChannels = getStoredItem("channels");
    const rawTopics = getStoredItem("topics");
    const rawBlocked = getStoredItem("blocked_channels");
    const rawCache = getStoredItem("cache");
    const rawSettings = getStoredItem("settings");
    const rawSearchHistory = getStoredItem("search_history");
    const rawBrainstorm = getStoredItem("brainstorm_topics");
    const rawVideoRatings = getStoredItem("video_ratings");
    const rawDiscovered = getStoredItem("discovered_channels");
    const rawPool = getStoredItem("smart_feed_pool");
    const rawLiked = getStoredItem("liked_topics");
    const rawDisliked = getStoredItem("disliked_topics");
    const rawBurned = getStoredItem("burned_queries");
    const rawPlaylists = getStoredItem("playlists");
    const rawLikedVideos = getStoredItem("liked_videos");
    const rawNewsRatings = getStoredItem("news_ratings");
    const rawQueue = getStoredItem("queue");
    const rawGraph = getStoredItem("ontology_graph");

    // Standard profile initialization - a fresh profile has NO topics and NO channels!
    state.channels = rawChannels ? JSON.parse(rawChannels) : (state.currentProfile === "default" ? [...DEFAULT_CHANNELS] : []);
    state.topics = rawTopics ? JSON.parse(rawTopics) : (state.currentProfile === "default" ? [...DEFAULT_TOPICS] : []);
    // Topics from before addedAt existed (and hand-added ones, which never set
    // it) must not read as instantly stale — their clock starts now.
    state.topics.forEach(t => { if (!t.addedAt) t.addedAt = Date.now(); });
    state.blockedChannels = rawBlocked ? JSON.parse(rawBlocked) : [];
    state.likedTopics = rawLiked ? JSON.parse(rawLiked) : [];
    state.dislikedTopics = rawDisliked ? JSON.parse(rawDisliked) : [];
    state.settings = rawSettings ? JSON.parse(rawSettings) : { useYtdlp: true, muteShorts: false, altPlayerInstance: "https://yewtu.be", discoverySortOrder: "relevance" };
    if (!state.settings.altPlayerInstance) {
        state.settings.altPlayerInstance = "https://yewtu.be";
    }
    if (!state.settings.discoverySortOrder) {
        state.settings.discoverySortOrder = "relevance";
    }
    if (!state.settings.llmEndpoint || state.settings.llmEndpoint === "/prism/") {
        // prism-service was retired 2026-10-15; the gateway is lazy-agent-service.
        state.settings.llmEndpoint = "/agent/";
    }
    if (!state.settings.llmModel) {
        state.settings.llmModel = "";
    }
    state.searchHistory = rawSearchHistory ? JSON.parse(rawSearchHistory) : [];
    // watchedHistory was WRITE-ONLY: three writers, zero readers of the
    // stored key, so the anti-resurface guard in fetchVideosForTopic was dead
    // on every cold load until the sync pull happened to rehydrate it. Note
    // the key is deliberately unprefixed (shared across profiles), matching
    // its writers.
    try {
        state.watchedHistory = JSON.parse(localStorage.getItem("wallgarden_watched") || "{}");
    } catch (e) { state.watchedHistory = {}; }
    state.topicSignals = JSON.parse(getStoredItem("topic_signals") || "{}");
    // Server-visible discovery reset epoch: signal records older than this are
    // void (see resetDiscoveryFeed).
    state.resetAt = Number(getStoredItem("reset_at") || 0) || 0;
    state.agentQueue = JSON.parse(getStoredItem("agent_queue") || "[]");
    state.llmCallStats = JSON.parse(getStoredItem("llm_call_stats") || "{}");
    try {
        state.feedMix = JSON.parse(getStoredItem("feed_mix") || '{"shown":[]}');
    } catch (e) { state.feedMix = null; }
    if (!state.feedMix || !Array.isArray(state.feedMix.shown)) state.feedMix = { shown: [] };
    // Stream mixer state: the persisted cluster map is validated against the
    // current node set (version + signature) and rebuilt when topics changed.
    try {
        state.mixDeficits = JSON.parse(getStoredItem("mix_deficits") || "{}") || {};
    } catch (e) { state.mixDeficits = {}; }
    try {
        const rel = JSON.parse(getStoredItem("mix_relaxations") || "null");
        if (rel && typeof rel === "object") state.mixRelaxations = rel;
    } catch (e) { /* keep defaults */ }
    // Channel-quality layer: daily explore drip stamp, liked-channel supply
    // cache, subscriber/verified stats (see buildChannelQuality / B4 / B5).
    state.exploreDripAt = Number(getStoredItem("explore_drip_at") || 0) || 0;
    // Probe cooldowns are per label and must survive a reload: a transient map
    // would reset every cooldown on refresh and re-probe dead labels at once.
    // Values are user data: anything that is not a positive finite stamp reads
    // as "never probed" instead of poisoning the cooldown arithmetic.
    try {
        state.topicProbeLog = sanitizeTopicProbeLog(JSON.parse(getStoredItem("topic_probe_log") || "{}"));
    } catch (e) { state.topicProbeLog = {}; }
    state.topicProbeSeq = Math.max(0, Number(getStoredItem("topic_probe_seq") || 0) || 0);
    // Dead-feed last-resort stamp: anything but a positive finite epoch reads
    // as "never", so a corrupt value cannot freeze the last resort.
    const lastResortAt = Number(getStoredItem("topic_probe_last_resort_at") || 0);
    state.topicProbeLastResortAt = Number.isFinite(lastResortAt) && lastResortAt > 0 ? lastResortAt : 0;
    try {
        state.likedChannelSupplyAt = JSON.parse(getStoredItem("liked_channel_supply_at") || "{}");
    } catch (e) { state.likedChannelSupplyAt = null; }
    if (!state.likedChannelSupplyAt || typeof state.likedChannelSupplyAt !== "object") state.likedChannelSupplyAt = {};
    try {
        state.channelStats = JSON.parse(getStoredItem("channel_stats") || "{}");
    } catch (e) { state.channelStats = null; }
    if (!state.channelStats || typeof state.channelStats !== "object") state.channelStats = {};
    // Gossip-channel gate: cached channel profiles, learned negative
    // signatures, and unblock tombstones (all synced LWW by `t`).
    const parseObjectField = (key) => {
        try {
            const parsed = JSON.parse(getStoredItem(key) || "{}");
            return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
        } catch (e) { return {}; }
    };
    state.channelProfiles = parseObjectField("channel_profiles");
    state.channelNegatives = parseObjectField("channel_negatives");
    state.blockedChannelTombstones = parseObjectField("blocked_channel_tombstones");
    state.brainstormTopics = rawBrainstorm ? JSON.parse(rawBrainstorm) : [];
    state.videoRatings = rawVideoRatings ? JSON.parse(rawVideoRatings) : {};
    const rawRatingStates = getStoredItem("rating_states");
    state.ratingStates = rawRatingStates ? JSON.parse(rawRatingStates) : {};
    const rawQueueStates = getStoredItem("queue_states");
    state.queueStates = rawQueueStates ? JSON.parse(rawQueueStates) : {};
    const rawPlaylistStates = getStoredItem("playlist_states");
    state.playlistStates = rawPlaylistStates ? JSON.parse(rawPlaylistStates) : {};
    const rawAvoided = getStoredItem("avoided_videos");
    state.avoidedVideos = rawAvoided ? JSON.parse(rawAvoided) : {};
    const rawRejectedFacets = getStoredItem("rejected_facets");
    state.rejectedFacets = rawRejectedFacets ? JSON.parse(rawRejectedFacets) : {};
    state.discoveredChannels = rawDiscovered ? JSON.parse(rawDiscovered) : [];
    state.smartFeedSuggestionPool = rawPool ? JSON.parse(rawPool) : [];
    // Canonicalise legacy bare-string burns into {q,t,strikes} records. The
    // conservative choice for an undated legacy burn is "sentence starts now".
    state.burnedQueries = (rawBurned ? JSON.parse(rawBurned) : []).map(burnRecord);
    state.dislikedTopicsMeta = JSON.parse(getStoredItem("disliked_topics_meta") || "{}");
    // Parole sweep for dislikes that came in via a burn: they expire with the
    // burn's base sentence. Hand-typed dislikes have no meta and never expire.
    {
        const now = Date.now();
        const expired = Object.entries(state.dislikedTopicsMeta)
            .filter(([, m]) => m && m.viaBurn && (now - (m.t || 0)) >= BURN_PAROLE_BASE_MS)
            .map(([ph]) => ph);
        if (expired.length) {
            const gone = new Set(expired);
            state.dislikedTopics = (state.dislikedTopics || []).filter(t => !gone.has(normalizeTopic(t)));
            expired.forEach(ph => delete state.dislikedTopicsMeta[ph]);
            persistField("disliked_topics_meta", state.dislikedTopicsMeta);
            saveDislikedTopics();
            debug(`[Learn] Paroled ${expired.length} burn-added disliked topic(s): ${expired.join(", ")}`);
        }
    }
    state.playlists = rawPlaylists ? JSON.parse(rawPlaylists) : {};
    if (state.playlists) {
        Object.values(state.playlists).forEach(pl => {
            if (pl && !pl.videos) pl.videos = [];
        });
    }
    state.likedVideos = rawLikedVideos ? JSON.parse(rawLikedVideos) : [];
    state.newsSourceRatings = rawNewsRatings ? JSON.parse(rawNewsRatings) : {};
    state.queue = rawQueue ? JSON.parse(rawQueue) : [];
    state.ontologyGraph = rawGraph ? JSON.parse(rawGraph) : { nodes: {}, edges: {}, clusters: {} };
    const rawMined = getStoredItem("mined_videos");
    state.minedVideos = rawMined ? JSON.parse(rawMined) : {};
    // Build the cluster map only after topics, mined videos and the suggestion
    // pool are loaded; topicClusterOf also revalidates the signature lazily.
    try { ensureTopicClusterIndex(); } catch (e) { state.topicClusters = null; }
    const rawTasteProfile = getStoredItem("taste_profile");
    state.tasteProfile = rawTasteProfile ? JSON.parse(rawTasteProfile) : null;
    const rawPolicies = getStoredItem("topic_policies");
    state.topicPolicies = rawPolicies ? JSON.parse(rawPolicies) : {};
    const rawClassifications = getStoredItem("candidate_classifications");
    state.candidateClassificationCache = rawClassifications ? JSON.parse(rawClassifications) : {};
    // 30-day TTL, mirroring the grounding-verdict sweep below. This cache had
    // NO expiry: verdicts accumulated in localStorage forever, and the `t`
    // stamp was written but never read.
    {
        const classCutoff = Date.now() - 30 * 86400e3;
        let swept = 0;
        Object.keys(state.candidateClassificationCache).forEach(k => {
            if ((state.candidateClassificationCache[k].t || 0) < classCutoff) {
                delete state.candidateClassificationCache[k]; swept++;
            }
        });
        if (swept) saveCandidateClassificationCache();
    }
    const rawVerdicts = getStoredItem("grounding_verdicts");
    state.groundingVerdicts = rawVerdicts ? JSON.parse(rawVerdicts) : {};
    // Expire verdicts on their per-verdict TTLs (REAL 30d, others 7d) — the
    // same sweep the grounding interval runs, so expiry no longer waits for a
    // page load.
    sweepGroundingVerdicts();
    if (state.settings.statsPromptEnabled === undefined) {
        state.settings.statsPromptEnabled = true;
    }
    if (state.settings.groundingEnabled === undefined) {
        state.settings.groundingEnabled = true;
    }
    // Candidate LLM classification is disabled by default so the Jetson is
    // reserved for topic generation/mining instead of per-fetch video spam.
    if (state.settings.semanticFilterEnabled === undefined) {
        state.settings.semanticFilterEnabled = false;
    }
    const rawMusicSeeds = getStoredItem("music_player_seeds");
    if (rawMusicSeeds) {
        try { state.musicPlayerSeeds = JSON.parse(rawMusicSeeds); } catch (e) { state.musicPlayerSeeds = null; }
    }
    clearFailedLikeExtractionsOnce();
    
    if (rawCache) {
        state.cache = JSON.parse(rawCache);
    } else {
        state.cache = { videos: {}, lastSync: 0 };
    }
    
    // One-time migration when the ranking/pool contract changes:
    // "4": flush stale 1,000-item reservoir (e.g. decayed "oklo stock" cards).
    // "6": non-destructively trim cached topics down to POOL_KEEP_PER_TOPIC (4)
    //      so existing rows paint immediately while opening reservoir headroom
    //      for ~50 distinct topics instead of ~25.
    const WG_POOL_VERSION = "6";
    const storedPoolVer = getStoredItem("pool_version");
    if (storedPoolVer !== JSON.stringify(WG_POOL_VERSION)) {
        if (state.smartFeedSuggestionPool.length > 0) {
            if (storedPoolVer === JSON.stringify("5")) {
                const beforeTrim = state.smartFeedSuggestionPool.length;
                state.smartFeedSuggestionPool = trimPoolPerTopic(state.smartFeedSuggestionPool, POOL_KEEP_PER_TOPIC);
                debug(`[Smart Feed] Pool version -> 6: trimmed pool per-topic (${beforeTrim} -> ${state.smartFeedSuggestionPool.length}).`);
            } else {
                debug(`[Smart Feed] Pool version changed — flushing ${state.smartFeedSuggestionPool.length} pre-ranking suggestions.`);
                state.smartFeedSuggestionPool = [];
            }
            saveSmartFeedSuggestionPool();
        }
        persistField("pool_version", WG_POOL_VERSION);
    }

    // Discard expired cached suggestions older than 3 days or belonging to ignored topics.
    // Pools saved by the old code carry frozen _score values — strip them so
    // every entry re-scores against CURRENT preferences at render time.
    (state.smartFeedSuggestionPool || []).forEach(v => { delete v._score; delete v._matchedTopics; });
    const threeDaysAgo = Date.now() - (3 * 24 * 60 * 60 * 1000);
    const poolLikeCounts = buildTopicLikeCounts();
    const initialPoolSize = state.smartFeedSuggestionPool.length;
    state.smartFeedSuggestionPool = state.smartFeedSuggestionPool.filter(v => {
        if (!v.crawledAt || v.crawledAt <= threeDaysAgo) return false;
        const vt = normalizeTopic(v._topic || v.discoveryTopic || "");
        if (vt && isIgnoredTopic(vt, poolLikeCounts)) return false;
        return true;
    });
    if (state.smartFeedSuggestionPool.length !== initialPoolSize) {
        debug(`[Smart Feed] Discarded ${initialPoolSize - state.smartFeedSuggestionPool.length} expired/ignored suggestions.`);
        saveSmartFeedSuggestionPool();
    }

    // Migrate old bad default channel IDs if present
    let migrated = false;
    state.channels = state.channels.map(ch => {
        if (ch.id === "UCsBjURrdUwzDMc21q5cEQcA") { // old Fireship
            migrated = true;
            return { name: "Fireship", id: "UCsBjURrPoezykLs9EqgamOA" };
        }
        if (ch.id === "UCuzc7nC_G-Ssp-kK1335T4Q") { // old The Primeagen
            migrated = true;
            return { name: "The Primeagen", id: "UC8ENHE5xdFSwx71u3fDH5Xw" };
        }
        if (ch.id === "UCSHZKyawb77KJmFMK23ORVg") { // old Lex Fridman
            migrated = true;
            return { name: "Lex Fridman", id: "UCSHZKyawb77ixDdsGog4iWA" };
        }
        return ch;
    });

    if (migrated) {
        saveChannels();
        state.cache = { videos: {}, lastSync: 0 };
        saveCache();
    }
    
    // Save defaults back to storage if they were missing (only for default profile or custom profile with values)
    if (!rawChannels && state.currentProfile === "default") saveChannels();
    if (!rawTopics && state.currentProfile === "default") saveTopics();
    if (!rawBlocked && state.currentProfile === "default") saveBlocked();

    document.getElementById("subscribed-count").textContent = state.channels.length;
    document.getElementById("blocked-count").textContent = state.blockedChannels.length;

    // Set settings toggles UI
    const googleApiToggle = document.getElementById("toggle-use-google-api-search");
    if (googleApiToggle) googleApiToggle.checked = state.settings.useGoogleApiSearch;
    document.getElementById("toggle-use-ytdlp").checked = state.settings.useYtdlp;
    document.getElementById("toggle-mute-shorts").checked = state.settings.muteShorts;
    const groundingToggle = document.getElementById("toggle-grounding");
    if (groundingToggle) groundingToggle.checked = state.settings.groundingEnabled !== false;
    const statsToggle = document.getElementById("toggle-stats-prompt");
    if (statsToggle) statsToggle.checked = state.settings.statsPromptEnabled !== false;
    const directStreamToggle = document.getElementById("toggle-prefer-direct-stream");
    if (directStreamToggle) directStreamToggle.checked = state.settings.preferDirectStream === true;
    const altPlayerInput = document.getElementById("input-alt-player-instance");
    if (altPlayerInput) {
        altPlayerInput.value = state.settings.altPlayerInstance || "https://yewtu.be";
    }
    const weatherCityInput = document.getElementById("input-weather-city");
    if (weatherCityInput) {
        weatherCityInput.value = state.settings.weatherCity || "";
    }
    
    // Update profiles settings UI dropdowns
    renderProfileDropdowns();

    migrateTopicsToGraph();
}

function migrateTopicsToGraph() {
    // Auto-detect broken v2 migration: had nodes but 0 edges = scoring wasn't run
    if (localStorage.getItem(getProfileKey("ontology_v2_migrated")) === "1"
        && Object.keys(state.ontologyGraph.edges || {}).length === 0
        && Object.keys(state.ontologyGraph.nodes || {}).length > 0) {
        debug("[Ontology V2] Detected broken migration (nodes but 0 edges) — re-running...");
        localStorage.removeItem(getProfileKey("ontology_v2_migrated"));
    }
    
    if (localStorage.getItem(getProfileKey("ontology_v2_migrated"))) return;
    
    debug("[Ontology V2] Wiping old graph and rebuilding with proper edge creation...");
    state.ontologyGraph = { nodes: {}, edges: {}, clusters: {} };
    
    // Re-seed from current state
    (state.topics || []).forEach(t => {
        if (t.weight !== 0) graphUpsertNode(state.ontologyGraph, t.phrase, "Topic", t.weight);
    });
    (state.likedTopics || []).forEach(t => graphUpsertNode(state.ontologyGraph, t, "Topic", 4));
    (state.dislikedTopics || []).forEach(t => graphUpsertNode(state.ontologyGraph, t, "Topic", -4));
    
    // Rebuild edges from video ratings history
    // CRITICAL: cached videos don't have matchedTopics — it's computed by getScoreAndMatches()
    // We must run scoring on each video before passing to graphProcessRating()
    const ratings = state.videoRatings || {};
    const cache = state.cache?.videos || {};
    let rebuiltCount = 0;
    Object.entries(ratings).forEach(([videoId, rating]) => {
        for (const channelVideos of Object.values(cache)) {
            const video = channelVideos.find(v => v.id === videoId);
            if (video) {
                // Run scoring to populate matchedTopics (they're not stored in cache)
                const evaluation = getScoreAndMatches(video);
                graphProcessRating(state.ontologyGraph, {
                    ...video,
                    matchedTopics: evaluation.matches
                }, rating > 0 ? 1 : -1);
                rebuiltCount++;
                break;
            }
        }
    });
    
    const nodeCount = Object.keys(state.ontologyGraph.nodes).length;
    const edgeCount = Object.keys(state.ontologyGraph.edges).length;
    debug(`[Ontology V2] Rebuilt graph: ${nodeCount} nodes, ${edgeCount} edges from ${rebuiltCount} ratings`);
    
    saveOntologyGraph();
    localStorage.setItem(getProfileKey("ontology_v2_migrated"), "1");
}

// One place that turns "field -> JSON in this profile's slot" into a write, so
// each saver is a name + a value instead of a copy of the same setItem line.
// (The debounced pool/graph savers below deliberately don't route through it.)
function persistField(key, value) {
    localStorage.setItem(getProfileKey(key), JSON.stringify(value));
}

function saveSettings() { persistField("settings", state.settings); }

function saveBlocked() {
    // Every entry carries `t` so the sync merge is LWW; a (re)block newer
    // than an unblock tombstone retires that tombstone.
    const now = Date.now();
    const tombs = state.blockedChannelTombstones || (state.blockedChannelTombstones = {});
    let tombsChanged = false;
    state.blockedChannels.forEach(bc => {
        if (!bc) return;
        const key = blockedChannelKey(bc);
        const nameKey = String(bc.name || "").trim().toLowerCase();
        if (!bc.t) {
            // A re-block must outrun any matching unblock tombstone so the
            // LWW merge cannot resurrect the old tombstone over this block.
            let t = now;
            Object.entries(tombs).forEach(([k, tomb]) => {
                if (!tomb) return;
                const tombName = String(tomb.name || "").trim().toLowerCase();
                const matches = k === key || k === nameKey || (nameKey && tombName === nameKey);
                if (matches && (tomb.t || 0) >= t) t = (tomb.t || 0) + 1;
            });
            bc.t = t;
        }
        Object.keys(tombs).forEach(k => {
            const tomb = tombs[k];
            if (!tomb) return;
            const tombName = String(tomb.name || "").trim().toLowerCase();
            const matches = k === key || k === nameKey || (nameKey && tombName === nameKey);
            if (matches && (tomb.t || 0) <= bc.t) { delete tombs[k]; tombsChanged = true; }
        });
    });
    persistField("blocked_channels", state.blockedChannels);
    if (tombsChanged) persistField("blocked_channel_tombstones", tombs);
    const countEl = typeof document !== "undefined" && document.getElementById("blocked-count");
    if (countEl) countEl.textContent = state.blockedChannels.length;
    schedulePushRemoteState();
}

/** Sync key of a blocked-channel entry: channelId, else lowercased name. */
function blockedChannelKey(bc) {
    return (bc && (bc.id || String(bc.name || "").trim().toLowerCase())) || "";
}

/**
 * Unblock one entry (already removed from state.blockedChannels by the
 * caller): leave a tombstone so a sync pull cannot resurrect it, and revoke
 * the negative signature the block taught the gossip gate.
 */
function tombstoneBlockedChannel(bc) {
    const key = blockedChannelKey(bc);
    if (!key) return;
    const now = Date.now();
    const t = Math.max(now, (bc.t || 0) + 1);
    if (!state.blockedChannelTombstones) state.blockedChannelTombstones = {};
    state.blockedChannelTombstones[key] = { name: bc.name || "", id: bc.id || "", t };
    // Also tombstone the lowercased-name key: an extension block can arrive
    // name-only, and that older record must not resurrect the channel.
    const nameKey = String(bc.name || "").trim().toLowerCase();
    if (nameKey && nameKey !== key) {
        state.blockedChannelTombstones[nameKey] = { name: bc.name || "", id: bc.id || "", t };
    }
    persistField("blocked_channel_tombstones", state.blockedChannelTombstones);
    // Scan by id and normalized name so a name-only block still revokes the
    // ID-keyed signature recorded from a video.
    revokeChannelNegative(bc.name, bc.id);
}

/** Sync form of the blocklist plus unblock tombstones, keyed by blockedChannelKey. */
function blockedChannelSyncMap() {
    const out = {};
    Object.entries(state.blockedChannelTombstones || {}).forEach(([key, tomb]) => {
        if (tomb && typeof tomb.t === "number") out[key] = { name: tomb.name || "", id: tomb.id || "", t: tomb.t, blocked: false };
    });
    (state.blockedChannels || []).forEach(bc => {
        const key = blockedChannelKey(bc);
        if (!key) return;
        const t = bc.t || 0;
        if (out[key] && out[key].t > t) return;
        out[key] = { name: bc.name || "", id: bc.id || "", t, blocked: true };
    });
    return out;
}

// Save helpers
function saveChannels() {
    persistField("channels", state.channels);
    document.getElementById("subscribed-count").textContent = state.channels.length;
}

// ── One-time migration: drop what the runaway loop invented ─────────
//
// The old /similar path added its results at weight 2, and — called from
// playVideo — added the raw video TITLE as a "topic" at weight 2 as well. Those
// entries never represented a choice the user made. Anything the user actually
// earned is kept: mined-from-a-like (10/6), hand-added, tier-A brainstormed (8),
// and every negative weight (a burn is a decision too).
// v4 retires (demotes to adjacent, keeps the record) instead of deleting.
const TOPIC_PURGE_VERSION = 4;
const TOPIC_RETIRE = { minImpressions: 8, likeFloor: 0.25, weight: 6, retireTtlMs: 30 * 86400e3, probeEvery: 4, maxRetireShare: 0.10, probeCooldownMs: 7 * 86400e3 };

/** Retired and not yet expired: a retirement lapses after retireTtlMs. */
function isTopicRetired(t, now) {
    if (!t || !t.retiredAt) return false;
    // Records retired before TTLs existed carry no retiredUntil; expire them
    // from retiredAt so a legacy retirement is not permanent.
    const until = t.retiredUntil || (t.retiredAt + TOPIC_RETIRE.retireTtlMs);
    return until > (now || Date.now());
}

/**
 * Impression and play totals for a topic from the signal ledger.
 * Delegates to topicSignalTotal() so both readers normalize the phrase key and
 * sum across clients identically.
 */
function topicImpAndPlayTotals(phrase) {
    return {
        imp: topicSignalTotal(phrase, "imp"),
        plays: topicSignalTotal(phrase, "play")
    };
}

/** Mark a topic retired in place: adjacent band, weight capped, record kept. */
function markTopicRetired(t) {
    t.retiredAt = Date.now();
    t.retiredUntil = t.retiredAt + TOPIC_RETIRE.retireTtlMs;
    delete t.retiredExpiredAt;
    t.retiredBy = "broad-v4";
    t.role = "adjacent";
    t.bornRole = "adjacent";
    // clearTopicRetirement gives this back; a re-retirement keeps the original.
    if (!(Number.isFinite(t.weightBeforeRetire) && t.weightBeforeRetire > 0) &&
        Number.isFinite(t.weight) && t.weight > 0) t.weightBeforeRetire = t.weight;
    t.weight = Math.min(t.weight ?? TOPIC_RETIRE.weight, TOPIC_RETIRE.weight);
}

// ── Broad / vague topic detector (category + subcategory contract) ──
// Bare format labels ("music video", "110 minute video", "podcast interview"),
// single bare words ("gardening", "aquascape"), and unanchored umbrella genres
// ("pop music", "hip hop", "comedy performance") pull YouTube slop. Topics
// with >= 1 specific term ("terpene profiles"), a historical era/decade
// ("70's music videos", "1988 japanese city pop"), or 2+ distinct domain
// families paired ("ambient techno", "jazz piano playlist", "horror punk theme
// song") stay.
const BROAD_FORMAT_WORDS = new Set([
    "video", "videos", "music", "audio", "song", "songs", "track", "tracks",
    "album", "albums", "mix", "mixes", "playlist", "playlists", "beat", "beats",
    "remix", "remixes", "official", "visualizer", "live", "full", "hd", "4k",
    "clip", "clips", "short", "shorts", "reel", "reels", "highlight", "highlights",
    "compilation", "compilations", "content", "media", "channel", "youtube",
    "podcast", "podcasts", "interview", "interviews", "vlog", "vlogs",
    "stream", "streamer", "streaming", "commentary", "reaction", "reactions",
    "review", "reviews", "tutorial", "tutorials", "guide", "guides", "tips",
    "tricks", "hacks", "ideas", "basics", "101", "overview", "intro", "introduction",
    "explained", "documentary", "documentaries", "film", "films", "movie", "movies",
    "show", "shows", "series", "television", "tv", "episode", "episodes",
    "special", "specials", "routine", "performance", "performances", "release",
    "roundup", "coverage", "story", "stories", "news", "update", "updates",
    "challenge", "viral", "trending", "exclusive", "anthem", "exposed",
    "minute", "minutes", "hour", "hours", "second", "seconds", "duration",
    "length", "extended", "long", "form", "feature", "part", "parts", "solo",
    "discography", "record", "records", "soundtrack", "soundtracks", "theme",
    "cover", "session", "sessions", "recording", "recordings", "demo"
]);
const BROAD_ERA_MEDIA_WORDS = new Set([
    "music", "video", "videos", "film", "films", "movie", "movies",
    "tv", "television", "song", "songs", "album", "albums", "audio", "mix", "soundtrack",
    "mixes", "soundtracks", "beat", "beats", "track", "tracks"
]);
const BROAD_GENERIC_MODS = new Set([
    "the", "a", "an", "of", "in", "for", "with", "and", "or", "to", "on", "at", "by", "from",
    "best", "top", "new", "old", "good", "great", "big", "small", "high", "low",
    "modern", "classic", "real", "true", "local", "global", "world",
    "general", "basic", "advanced", "simple", "easy", "quick", "fast", "slow", "deep",
    "how", "why", "what", "diy", "home", "daily", "weekly", "popular", "famous",
    "experimental", "instrumental", "indie", "alternative", "mainstream",
    "digital", "online", "social", "public", "free", "open", "personal", "pro",
    "techniques", "technique", "methods", "method", "skills", "skill", "style", "styles",
    "design", "designs", "making", "make", "build", "building", "creation", "development",
    "engineering", "science", "theory", "history", "culture", "art", "arts", "craft",
    "industry", "market", "business", "analysis", "research", "study", "studies",
    "management", "systems", "system", "principles", "fundamentals", "essentials",
    "optimization", "optimizing", "processing", "maintenance", "solutions", "solution",
    "strategy", "strategies", "patterns", "profile", "profiles", "lifestyle", "living",
    "aesthetic", "vibes", "mood", "focus", "relaxing", "chill", "funny", "weird", "crazy",
    "celebrity", "star", "random", "misc", "stuff", "things", "level", "stage",
    "experience", "truth", "impact", "ratio", "comparison", "mishap", "accident",
    "varieties", "variety", "types", "kinds", "way", "ways", "future", "past", "early",
    "sustainable", "eco", "friendly", "minimalist", "outdoor", "indoor", "natural", "fine",
    "fun", "thing", "topic", "anything", "something", "whatever", "ten", "ever", "some",
    "days", "one", "first"
]);
const BROAD_UMBRELLA_FAMILY = new Map([
    ["pop", "pop"], ["rock", "rock"], ["rap", "hiphop"], ["hip", "hiphop"], ["hop", "hiphop"],
    ["jazz", "jazz"], ["blues", "blues"], ["metal", "metal"], ["punk", "punk"], ["folk", "folk"],
    ["country", "country"], ["soul", "soul"], ["funk", "funk"], ["disco", "disco"],
    ["techno", "techno"], ["house", "house"], ["trance", "trance"], ["ambient", "ambient"],
    ["trap", "trap"], ["electronic", "electronic"], ["edm", "electronic"], ["dance", "electronic"],
    ["classical", "classical"], ["reggae", "reggae"], ["club", "club"],
    ["comedy", "comedy"], ["standup", "comedy"], ["stand", "comedy"], ["up", "comedy"],
    ["skit", "comedy"], ["humor", "comedy"], ["satire", "comedy"],
    ["drama", "drama"], ["horror", "horror"], ["action", "action"], ["fantasy", "fantasy"],
    ["anime", "anime"], ["animation", "animation"], ["cartoon", "animation"],
    ["gaming", "gaming"], ["game", "gaming"], ["games", "gaming"], ["esports", "gaming"], ["hero", "gaming"],
    ["tech", "tech"], ["technology", "tech"], ["software", "software"], ["hardware", "hardware"],
    ["computer", "tech"], ["computers", "tech"], ["computing", "tech"],
    ["programming", "software"], ["coding", "software"], ["code", "software"], ["developer", "software"],
    ["ai", "ai"], ["web", "web"], ["app", "software"], ["data", "data"],
    ["gardening", "gardening"], ["garden", "gardening"], ["plants", "plants"], ["plant", "plants"],
    ["cooking", "cooking"], ["cook", "cooking"], ["food", "food"], ["baking", "baking"],
    ["dining", "food"], ["snack", "food"], ["snacks", "food"], ["drink", "drink"], ["drinks", "drink"],
    ["coffee", "coffee"], ["tea", "tea"], ["kitchen", "cooking"], ["recipe", "cooking"], ["recipes", "cooking"],
    ["fitness", "fitness"], ["workout", "fitness"], ["health", "health"], ["wellness", "health"],
    ["sports", "sports"], ["sport", "sports"], ["fishing", "fishing"], ["hunting", "hunting"], ["camping", "camping"],
    ["travel", "travel"], ["fashion", "fashion"], ["beauty", "beauty"], ["makeup", "beauty"],
    ["shopping", "shopping"], ["cars", "cars"], ["car", "cars"], ["auto", "cars"], ["automotive", "cars"],
    ["finance", "finance"], ["investing", "finance"], ["money", "finance"], ["economy", "finance"],
    ["stocks", "finance"], ["stock", "finance"], ["crypto", "crypto"], ["consumer", "finance"],
    ["politics", "politics"], ["political", "politics"], ["law", "law"], ["crime", "crime"],
    ["police", "police"], ["military", "military"], ["war", "war"],
    ["education", "education"], ["learning", "education"], ["math", "math"], ["physics", "physics"],
    ["chemistry", "chemistry"], ["biology", "biology"], ["nature", "nature"], ["animals", "animals"], ["space", "space"],
    ["photography", "photography"], ["writing", "writing"], ["reading", "reading"], ["books", "books"],
    ["painting", "painting"], ["drawing", "drawing"], ["pottery", "pottery"], ["woodworking", "woodworking"],
    ["electronics", "electronics"], ["mechanics", "mechanics"], ["architecture", "architecture"],
    ["aerospace", "aerospace"], ["farm", "farm"], ["equipment", "equipment"],
    ["entertainment", "entertainment"], ["scam", "scam"], ["vinyl", "vinyl"],
    ["grilling", "cooking"], ["bread", "bread"], ["meat", "meat"], ["spice", "spice"]
]);
const BROAD_ERA_FAMILIES = new Set([
    "pop", "rock", "hiphop", "jazz", "blues", "metal", "punk", "folk",
    "country", "soul", "funk", "disco", "techno", "house", "trance", "ambient",
    "trap", "electronic", "classical", "reggae", "club", "comedy", "drama",
    "horror", "action", "fantasy", "anime", "animation", "gaming", "fashion", "cars"
]);
const BROAD_EXEMPT_COMPOUNDS = [/\bhigh[-\s]performance\s+computing\b/];
const BROAD_ERA_TOKEN_RE = /^(\d{2}s|(19|20)\d{2}s?)$/;
const BROAD_DECADE_RE = /^(\d0s|(19|20)\d0s)$/;
const BROAD_HIST_YEAR_RE = /^(19\d{2}|20[0-2]\d)$/;
// Resolution / frame-rate / refresh tokens ("8k", "1080p", "60fps", "120hz")
// describe the format, never the subject.
const BROAD_FORMAT_TOKEN_RE = /^\d+(k|p|fps|hz)$/;
const BROAD_CJK_RE = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]/;

/**
 * True when `phrase` is too broad/vague to serve as a high-signal YouTube query
 * (bare format/duration, single word, or single umbrella category without a
 * subcategory, specific term, or era qualifier on an era-bearing domain).
 */
function isTooBroadTopic(phrase) {
    return broadTopicRule(phrase) !== "";
}

/** Which gate rule rejects `phrase`: "single-token", "no-specific-token", or "" (passes). */
function broadTopicRule(phrase) {
    const norm = normalizeTopic(phrase).replace(/(\d{2})['\u2019]s\b/g, "$1s");
    if (!norm) return "single-token";
    if (BROAD_EXEMPT_COMPOUNDS.some(re => re.test(norm))) return "";
    if (BROAD_CJK_RE.test(norm) && norm.replace(/\s+/g, "").length >= 2) return "";
    const rawTokens = norm.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
    if (rawTokens.length <= 1) return "single-token";

    const hasDecade = rawTokens.some(t => BROAD_DECADE_RE.test(t));
    const hasHistYear = rawTokens.some(t => BROAD_HIST_YEAR_RE.test(t));
    const hasEraMedia = rawTokens.some(t => BROAD_ERA_MEDIA_WORDS.has(t));
    const families = new Set();
    let specificCount = 0;
    for (let i = 0; i < rawTokens.length; i++) {
        const t = rawTokens[i];
        if (/^\d+$/.test(t) || BROAD_ERA_TOKEN_RE.test(t)) continue;
        if (BROAD_FORMAT_WORDS.has(t) || BROAD_GENERIC_MODS.has(t) || BROAD_FORMAT_TOKEN_RE.test(t)) continue;
        if (BROAD_UMBRELLA_FAMILY.has(t)) { families.add(BROAD_UMBRELLA_FAMILY.get(t)); continue; }
        if (t.length > 1) specificCount += 1;
    }
    if (specificCount >= 1) return "";
    // A year anchors an era exactly like its decade does: "1985 ambient" and
    // "1980s ambient" must get the same verdict.
    const hasEraFamily = Array.from(families).some(f => BROAD_ERA_FAMILIES.has(f));
    if ((hasDecade || hasHistYear) && (hasEraMedia || hasEraFamily)) return "";
    if (families.size >= 2) return "";
    return "no-specific-token";
}

/**
 * The one retirement/gating predicate: only "no-specific-token" labels are
 * gated. The single-token rule misfires on real niche vocabulary
 * ("aquascaping"), so a one-word label stays eligible and is never retired.
 */
function isRetirableBroadTopic(phrase) {
    return broadTopicRule(phrase) === "no-specific-token";
}

/**
 * Purge overly broad non-hand topics from state.topics, likedTopics,
 * smartFeedTopicsQueue, and smartFeedSuggestionPool. Pass `dryRun = true` to
 * preview without mutating state.
 */
function retireBroadTopics({ dryRun = false, force = false } = {}) {
    const topics = state.topics || [];
    const before = topics.length;
    const likeCounts = buildTopicLikeCounts();
    const spared = [];
    const candidates = [];   // { t, imp } — every label the sweep would retire
    const graceToStamp = [];
    const now = Date.now();
    let gateFailing = 0;
    topics.forEach(t => {
        if (!t) return;
        const phrase = normalizeTopic(t.phrase);
        const { imp, plays } = topicImpAndPlayTotals(phrase);
        const likes = likeCounts[phrase] || 0;
        let reason;
        const rule = broadTopicRule(phrase);
        const retirable = isRetirableBroadTopic(phrase);
        if (retirable && !isTopicRetired(t, now)) gateFailing += 1;
        // An expired retirement gets a grace window before it can be retired
        // again. The decision is pure: the stamp is written only by a real
        // (non-dry) sweep, so a dry run changes nothing.
        const expiredRetirement = !!(t.retiredAt && !isTopicRetired(t, now));
        const graceStampedAt = Number(t.retiredExpiredAt);
        const graceStamped = Number.isFinite(graceStampedAt) && graceStampedAt > 0;
        // A stamp inside its window spares the label; a stamp older than the
        // window means the grace was spent, so the label may retire again.
        const graceLive = graceStamped && (now - graceStampedAt) < TOPIC_RETIRE.retireTtlMs;
        if (expiredRetirement && (graceLive || !graceStamped)) {
            reason = "grace";
            if (!graceStamped) graceToStamp.push(t);
        }
        else if (isTopicRetired(t, now)) reason = "already-retired"; // idempotent: never re-stamp
        else if (t.weight < 0) reason = "neg-weight";
        // One earned definition, shared with the queue and intake (plays, likes,
        // hand, earnedAt/graduatedAt); the reason names the strongest evidence.
        else if (isBroadTopicEarned(phrase, likeCounts, t)) {
            reason = t.origin === "hand" ? "hand"
                : plays > 0 ? "played"
                : likes >= TOPIC_RETIRE.likeFloor ? "liked" : "earned";
        }
        else if (rule === "") reason = "gate-pass";
        // The single-token rule misfires on real niche vocabulary; never retire on it.
        else if (!retirable) reason = "single-token";
        // (A "qualifier-flips" spare used to sit here: it appended "techniques"
        // and re-ran the gate. "techniques" is a generic modifier, so appending
        // it can never add a specific token, decade, year or family — the
        // verdict could not flip and the branch never fired.)
        else if (imp < TOPIC_RETIRE.minImpressions) reason = "undecided";
        if (reason) { spared.push({ phrase: t.phrase, reason }); return; }
        candidates.push({ t, imp });
    });
    // Budget: one sweep retires at most maxRetireShare of the gate-failing
    // labels (at least one), most-shown first; the rest are deferred to the
    // next sweep instead of refusing the whole run. `force` lifts the cap.
    candidates.sort((a, b) => (b.imp - a.imp) ||
        (normalizeTopic(a.t.phrase) < normalizeTopic(b.t.phrase) ? -1 : normalizeTopic(a.t.phrase) > normalizeTopic(b.t.phrase) ? 1 : 0));
    const cap = force ? candidates.length : Math.max(1, Math.ceil(TOPIC_RETIRE.maxRetireShare * gateFailing));
    const toRetire = candidates.slice(0, cap).map(c => c.t);
    const retired = toRetire.map(t => ({ phrase: t.phrase, reason: "broad-retired" }));
    const deferred = candidates.slice(cap).map(c => ({ phrase: c.t.phrase, reason: "budget-deferred" }));
    const wouldRetire = candidates.map(c => ({ phrase: c.t.phrase, reason: "broad-retired" }));
    if (!dryRun && (toRetire.length > 0 || graceToStamp.length > 0)) {
        // The sweep is actually going to run: only now spend each expired
        // label's one grace window, so a dry run is inert.
        graceToStamp.forEach(t => { t.retiredExpiredAt = now; });
        toRetire.forEach(markTopicRetired);
        // The fetch queue is transient work, not evidence: a retired label must
        // not keep a slot there or it gets fetched anyway. Liked topics and pool
        // videos stay untouched — they are earned evidence.
        if (Array.isArray(state.smartFeedTopicsQueue)) {
            const retiredKeys = new Set(toRetire.map(t => normalizeTopic(t.phrase)));
            state.smartFeedTopicsQueue = state.smartFeedTopicsQueue.filter(p => !retiredKeys.has(normalizeTopic(p)));
        }
        saveTopics();
    }
    return { dryRun: !!dryRun, before, after: topics.length, retired, deferred, wouldRetire, spared };
}

window.wgPurgeBroadTopics = (dryRun = false) => retireBroadTopics({ dryRun });

function looksLikeVideoTitle(phrase) {
    // Real topics are 1-4 words by prompt contract; video titles are longer and
    // carry title-case punctuation the topic vocabulary never uses.
    return phrase.split(/\s+/).length > 5 || /[|\[\]()!?"'#]/.test(phrase);
}

function purgeUnearnedTopics() {
    // getStoredItem is scoped INSIDE loadState — read through the same profile
    // key helper persistField uses instead.
    const done = Number(JSON.parse(localStorage.getItem(getProfileKey("topic_purge_version")) || "0"));
    if (done >= TOPIC_PURGE_VERSION) return;

    const liked = new Set((state.likedTopics || []).map(normalizeTopic));
    const mined = new Set();
    Object.values(state.minedVideos || {}).forEach(m =>
        (m.topics || []).forEach(t => mined.add(normalizeTopic(t)))
    );

    const before = (state.topics || []).length;
    const dropped = [];
    if (done < 2) {
        state.topics = (state.topics || []).filter(t => {
            const phrase = normalizeTopic(t.phrase);
            if (t.weight < 0) return true;                       // burns are decisions
            if (liked.has(phrase) || mined.has(phrase)) return true; // earned via a like
            if (t.origin === "hand" || t.origin === "engaged") return true; // user/play earned
            if (looksLikeVideoTitle(phrase)) { dropped.push(t.phrase); return false; }
            if (t.weight <= 2) { dropped.push(t.phrase); return false; } // /similar spam
            return true;                                          // tier-A/B
        });
    }
    // v4: retire (demote, never delete) broad topics with no earned evidence.
    // The sweep never refuses: over budget it retires the most-shown share and
    // defers the rest, so stamping the version here cannot freeze a refusal.
    const broadRes = retireBroadTopics({ dryRun: false });
    const retiredBroad = broadRes.retired.map(r => r.phrase);
    const deferredBroad = broadRes.deferred.length;

    persistField("topic_purge_version", TOPIC_PURGE_VERSION);
    // Keep the evidence: this is destructive and the user should be able to see
    // exactly what went, rather than take "cleaned up" on faith.
    persistField("topic_purge_log", {
        at: Date.now(), version: TOPIC_PURGE_VERSION, before, after: state.topics.length,
        dropped, retiredBroad, deferred: deferredBroad
    });
    saveTopics();
    console.log(`[Topics] Purged ${dropped.length} unearned topics, retired ${retiredBroad.length} broad, deferred ${deferredBroad} (${before} -> ${state.topics.length}). ` +
                `Inspect with JSON.parse(localStorage.getItem("${getProfileKey("topic_purge_log")}")).`);
}

/**
 * Everything the user actually earned: topics mined from a liked video, topics
 * attached to a like rating, the liked-topic seed list, hand-added topics, and
 * topics played inside the last 90 days. This is the keep-set for a reset.
 */
function earnedTopicPhrases(now) {
    const earned = new Set();
    Object.values(state.minedVideos || {}).forEach(m => {
        (m.topics || []).forEach(t => { const k = normalizeTopic(t); if (k) earned.add(k); });
    });
    Object.values(state.ratingStates || {}).forEach(st => {
        if (!st || st.r !== 5 || !st.v) return;
        const own = normalizeTopic(st.v.discoveryTopic || "");
        if (own) earned.add(own);
        (st.v.matchedTopics || []).forEach(t => {
            if (isTopicMatchLabel(t)) earned.add(normalizeTopic(t));
        });
    });
    (state.likedTopics || []).forEach(t => { const k = normalizeTopic(t); if (k) earned.add(k); });
    (state.topics || []).forEach(t => {
        if (!t || !t.phrase || t.weight <= 0) return;
        const k = normalizeTopic(t.phrase);
        if (t.origin === "hand" || t.origin === "engaged") earned.add(k);
        const rec = (state.topicSignals || {})[k];
        const lastPlayAt = (rec && rec.lastPlayAt) || 0;
        if (lastPlayAt && now - lastPlayAt <= PROVEN_PLAY_TTL_MS) earned.add(k);
    });
    earned.delete("");
    return earned;
}

/**
 * Reset the discovery topic list, keeping likes.
 *
 * Cleared: generated topics, the whole signal ledger, the suggestion pool, the
 * pending queue, the 24h feed-mix ledger and the rendered feed.
 * Preserved: ratings (likes/dislikes), mined topics, likedTopics, avoided videos,
 * rejected facets, blocked channels, burns, disliked topics, queue, playlists,
 * watched history, policies and settings.
 *
 * `resetAt` is pushed to the server (SYNC_FIELDS) so pre-reset impression
 * counters cannot be resurrected by the next pull.
 */
function resetDiscoveryFeed(opts) {
    const now = Date.now();
    const likeCounts = buildTopicLikeCounts(now);
    const earned = earnedTopicPhrases(now);
    const before = (state.topics || []).length;
    const previous = new Map((state.topics || []).map(t => [normalizeTopic(t.phrase), t]));
    const dropped = [];

    (state.topics || []).forEach(t => {
        if (!earned.has(normalizeTopic(t.phrase))) dropped.push(t.phrase);
    });

    const kept = [];
    earned.forEach(k => {
        const prev = previous.get(k);
        const likes = likeCounts[k] || 0;
        const rec = (state.topicSignals || {})[k];
        const playProven = rec && rec.lastPlayAt && (now - rec.lastPlayAt) <= PROVEN_PLAY_TTL_MS;
        // Server-retired evidence: shown >= 8 times, never played, likes decayed
        // below a quarter. Keep the topic (it was earned) but demote it to the
        // adjacent band instead of re-promoting it to core weight >= 10.
        const { imp, plays } = topicImpAndPlayTotals(k);
        const retired = imp >= TOPIC_RETIRE.minImpressions && plays === 0 && likes < TOPIC_RETIRE.likeFloor;
        // Retain the stored role/weight where there is one: the reset is a
        // provenance clean-up, not a re-derivation that erases the ledger.
        let weight = (prev && typeof prev.weight === "number")
            ? prev.weight : Math.max(2, Math.min(16, Math.round(2 + 4 * likes)));
        let role = (prev && TOPIC_ROLES.includes(prev.role)) ? prev.role : "core";
        let bornRole = (prev && prev.bornRole) ? prev.bornRole : role;
        if (likes > 0 && !retired) weight = Math.max(weight, LIKE_MINE_BASE_WEIGHT.A);
        if (playProven) weight = Math.max(weight, 8);
        if (prev && prev.origin === "hand") weight = Math.max(weight, prev.weight || 5);
        if (retired) { role = "adjacent"; bornRole = "adjacent"; weight = 6; }
        const rec2 = {
            phrase: prev ? prev.phrase : k,
            weight,
            addedAt: (prev && prev.addedAt) || now,
            origin: (likes > 0 || (prev && prev.origin === "like-mined")) ? "like-mined"
                : (prev && prev.origin === "hand") ? "hand" : "engaged",
            role,
            bornRole
        };
        // Earned evidence outlives the reset: isBroadTopicEarned reads these
        // stamps, and the play ledger is wiped below, so a play is recorded as
        // earnedAt before it goes.
        if (prev && prev.graduatedAt) rec2.graduatedAt = prev.graduatedAt;
        if (prev && prev.earnedAt) rec2.earnedAt = prev.earnedAt;
        else if (plays > 0) rec2.earnedAt = now;
        if (prev && isTopicRetired(prev)) {
            rec2.retiredAt = prev.retiredAt;
            if (prev.retiredUntil) rec2.retiredUntil = prev.retiredUntil;
            rec2.retiredBy = prev.retiredBy;
            if (prev.retiredExpiredAt) rec2.retiredExpiredAt = prev.retiredExpiredAt;
            if (prev.weightBeforeRetire) rec2.weightBeforeRetire = prev.weightBeforeRetire;
            rec2.role = "adjacent";
            rec2.bornRole = "adjacent";
        }
        kept.push(rec2);
    });

    state.topics = kept;
    // Broad topics are retired in place (signals still present), never dropped.
    const broadRes = retireBroadTopics({ dryRun: false });
    const retiredBroad = broadRes.retired.map(r => r.phrase);
    kept.sort((a, b) => b.weight - a.weight);
    state.topicSignals = {};
    state.smartFeedUsedTopics = [];
    state.smartFeedVideos = [];
    state.smartFeedSuggestionPool = [];
    state.smartFeedInitialized = false;
    state.smartFeedAwaitingDiversity = false;
    _preloadStalledRounds = 0;
    _coldFastFanAttempted = false;
    _firstRowBatchDeferred = false;
    _emptyFallbackAt = 0;
    state.feedMix = { shown: [] };
    // A fresh feed starts a fresh probe cadence: stale cooldowns and a
    // mid-cycle counter would otherwise carry over from the old feed.
    state.topicProbeSeq = 0;
    state.topicProbeLog = {};
    state.topicProbeLastResortAt = 0;
    state.topicProbePending = "";
    persistField("topic_probe_seq", 0);
    persistField("topic_probe_log", {});
    persistField("topic_probe_last_resort_at", 0);
    state.smartFeedTopicsQueue = kept.length
        ? composeTopicQueue(kept, Math.max(QUEUE_COMPOSE.slate, kept.length))
        : [];
    state.resetAt = now;

    persistField("reset_at", state.resetAt);
    persistField("topic_signals", state.topicSignals);
    persistField("feed_mix", state.feedMix);
    persistField("pool_version", "6");
    persistField("topic_purge_version", TOPIC_PURGE_VERSION);
    persistField("topic_purge_log", {
        at: now, before, after: kept.length, dropped, retiredBroad, reset: true,
        kept: kept.map(t => `${t.phrase} (${t.weight}, ${t.origin})`)
    });
    saveTopics();
    flushSmartFeedSuggestionPoolSave();
    // A reset feed starts from fresh fetches, not the old feed's stored fan —
    // nor one an outstanding pre-reset fast fetch writes back later.
    endPreloadGeneration();
    try { localStorage.removeItem(getProfileKey(FAST_FAN_CACHE_KEY)); } catch (e) { /* nothing stored */ }
    invalidateScoreCache();
    schedulePushRemoteState();

    debug(`[Reset] Discovery reset: ${before} -> ${kept.length} topics (${dropped.length} unearned dropped; broad: ${kept.length - retiredBroad.length} kept, ${retiredBroad.length} retired), likes kept.`);
    return { before, after: kept.length, dropped, retiredBroad, kept: kept.map(t => t.phrase) };
}

window.wgResetDiscovery = function (opts) {
    const r = resetDiscoveryFeed(opts || { keepLikes: true });
    console.log(`[Reset] kept ${r.after} topic(s) (${r.retiredBroad.length} broad retired), dropped ${r.dropped.length} unearned. Inspect topic_purge_log.`);
    return r;
};

// ══════════════════════════════════════════════════════════════════════
// SIGNAL LEDGER — browsing counts, it does not generate
// ══════════════════════════════════════════════════════════════════════
//
// Before this, playing a video fired /similar (10 topics) on a 3s timer with no
// in-flight guard, the raw video TITLE was pushed into the pool as a weight-2
// "topic", and the preload loop re-checked a brainstorm gate every 1.5s and
// asked for 100 more topics every 15s. Browsing alone could add hundreds of
// topics nobody asked for.
//
// Now: every browse action increments a COUNTER. Topics are generated only when
// a counter crosses its threshold, or on an outright like. Thresholds differ by
// how much intent the action carries — seeing something in the feed is weak,
// choosing to play it is strong.
const SIGNAL_THRESHOLDS = {
    imp:  10,  // videos from this topic dwelled on 5s+ in the feed (weakest)
    open:  4,  // searched it, or clicked its suggestion pill
    play:  3   // actually played a video that came from it (strongest)
};

// Each browser owns its own counter namespace so the counts can be summed
// across browsers without double-counting. See mergeTopicSignals + the
// _merge_topic_signals docstring in sync-service/main.py for why per-key LWW
// (what every other synced field uses) would silently DISCARD the other
// browser's progress toward a threshold.
function getClientId() {
    let id = localStorage.getItem("wallgarden_client_id");
    if (!id) {
        id = "c" + Math.random().toString(36).slice(2, 10);
        localStorage.setItem("wallgarden_client_id", id);
    }
    return id;
}

// ── Instrumentation: the before/after number ────────────────────────
// There was no historical record of how many LLM calls a browsing session cost
// (the container's logs reset on deploy and the gateway's stats need auth), so this
// counter IS the measurement. Read it from the console with wgCallStats().
function countedFetch(url, opts) {
    const key = String(url).split("?")[0];
    if (!state.llmCallStats) state.llmCallStats = {};
    const rec = state.llmCallStats[key] || (state.llmCallStats[key] = { n: 0, lastAt: 0 });
    rec.n += 1;
    rec.lastAt = Date.now();
    persistField("llm_call_stats", state.llmCallStats);
    debug(`[LLM] ${key} (call #${rec.n} this browser)`);
    return fetch(url, opts);
}

// Error for a non-OK backend response, carrying the first 200 chars of its body.
async function backendStatusError(resp) {
    const errBody = await resp.text().catch(() => "");
    return new Error(`Backend returned ${resp.status}: ${errBody.substring(0, 200)}`);
}

window.wgCallStats = function () {
    const stats = state.llmCallStats || {};
    const total = Object.values(stats).reduce((a, r) => a + r.n, 0);
    console.table(stats);
    console.log(`total LLM calls: ${total}`);
    return { total, stats };
};

window.wgResetCallStats = function () {
    state.llmCallStats = {};
    persistField("llm_call_stats", {});
    console.log("LLM call stats reset");
};

// Surfaced when the feed runs dry. Generation is now opt-in, so an empty queue
// has to ASK rather than silently spending a brainstorm.
let _emptyNoticeShownAt = 0;
function notifyTopicQueueEmpty() {
    if (Date.now() - _emptyNoticeShownAt < 120000) return;
    _emptyNoticeShownAt = Date.now();
    debug("[Smart Feed] Topic queue empty - waiting for a signal or a manual refill.");
    showToast('Out of topics - like something, or press "Brainstorm more"', "warning");
}

function saveTopicSignals() { persistField("topic_signals", state.topicSignals); schedulePushRemoteState(); }

/** Total for one signal kind across ALL browsers. */
function topicSignalTotal(topic, kind) {
    const rec = (state.topicSignals || {})[normalizeTopic(topic)];
    if (!rec || !rec.c) return 0;
    return Object.values(rec.c).reduce((sum, per) => sum + ((per && per[kind]) || 0), 0);
}

/**
 * Record one unit of interest in a topic.
 *
 * `dedupeKey` (a video id, for impressions) makes the increment idempotent —
 * without it, scrolling one topic's eight cards past the viewport would spend
 * eight of the ten impressions a threshold is meant to represent.
 * Returns true if this call crossed a threshold and enqueued work.
 */
function recordTopicSignal(topic, kind, dedupeKey, view) {
    const phrase = normalizeTopic(topic);
    if (!phrase || !SIGNAL_THRESHOLDS[kind]) return false;
    // A topic the user already rejected must never climb back via browsing.
    if (isBurned(phrase) || (state.dislikedTopics || []).includes(phrase)) return false;

    if (!state.topicSignals) state.topicSignals = {};
    const rec = state.topicSignals[phrase] || (state.topicSignals[phrase] = { t: 0, c: {}, f: {} });
    // Where the signal came from ("smart-feed", "search", ...). Impressions
    // used to be unattributable, so "shown today" could not be charged to the
    // feed; this is instrumentation only.
    if (view) { rec.view = String(view); rec.viewAt = Date.now(); }

    if (dedupeKey) {
        if (!rec.seen) rec.seen = {};
        if (rec.seen[dedupeKey]) return false;
        rec.seen[dedupeKey] = 1;
        // Bound the dedupe set — it only has to cover one threshold's worth.
        const keys = Object.keys(rec.seen);
        if (keys.length > 40) delete rec.seen[keys[0]];
    }

    const cid = getClientId();
    const per = rec.c[cid] || (rec.c[cid] = {});
    per[kind] = (per[kind] || 0) + 1;
    rec.t = Date.now();
    if (kind === "imp") {
        rec.impSinceEngage = (rec.impSinceEngage || 0) + 1;
    } else if (kind === "play" || kind === "open") {
        rec.impSinceEngage = 0;
        rec.lastEngagedAt = rec.t;
        // PROVEN-by-play expires (see isProvenTopic); keep the play clock.
        if (kind === "play") {
            rec.lastPlayAt = rec.t;
            // Evidence always lifts the probe cooldown, retired or merely gated.
            if (state.topicProbeLog && state.topicProbeLog[phrase]) { delete state.topicProbeLog[phrase]; saveTopicProbeLog(); }
            // A play is evidence: it revokes a retirement on the same label,
            // whether that retirement is active or already expired.
            const tr = (state.topics || []).find(x => x && x.retiredAt && normalizeTopic(x.phrase) === phrase);
            if (tr) {
                clearTopicRetirement(tr);
                if (!tr.earnedAt) tr.earnedAt = rec.t;
                saveTopics();
            }
        }
    }

    const total = topicSignalTotal(phrase, kind);
    const firedAt = (rec.f && rec.f[kind]) || 0;
    const crossed = total >= firedAt + SIGNAL_THRESHOLDS[kind];

    // Passive impressions ("imp") are recorded for IGNORED-topic detection only
    // and NEVER spawn child topics via /similar. Furthermore, a child topic
    // spawned via /similar (t.parent) cannot spawn grandchildren until it has
    // earned at least 1 play or recent like.
    const canExpand = kind !== "imp" && (() => {
        const entry = findStateTopic(phrase);
        if (entry && entry.parent) {
            const likes = (buildTopicLikeCounts()[phrase] || 0);
            const plays = topicSignalTotal(phrase, "play");
            return likes >= 0.5 || plays >= 1;
        }
        return true;
    })();

    if (crossed && canExpand) {
        // Re-arm from the CURRENT total, so the next expansion needs another
        // full threshold of fresh interest rather than firing on every
        // subsequent increment.
        rec.f[kind] = total;
        enqueueAgentJob("expand_topic", phrase, { topic: phrase, reason: kind, count: total });
    }
    saveTopicSignals();
    // One deliberate play graduates an explore/adjacent topic to core.
    if (kind === "play") promoteTopicRole(phrase, "play");
    return crossed && canExpand;
}

// ══════════════════════════════════════════════════════════════════════
// AGENT WORK QUEUE — the checklist
// ══════════════════════════════════════════════════════════════════════
//
// Work accumulates here and is spent in ONE batched request when the user goes
// idle, instead of firing a call per action while they are still browsing.
const AGENT_QUEUE_MAX = 30;
const AGENT_IDLE_MS = 25000;      // quiet period before a flush is allowed
const AGENT_MIN_GAP_MS = 60000;   // floor between flushes, whatever else happens
const TOPICS_PER_TRIGGER = 2;     // adaptive budget…
const TOPICS_PER_FLUSH_MAX = 15;  // …capped under the measured 25-output ceiling

function saveAgentQueue() { persistField("agent_queue", state.agentQueue); }

function enqueueAgentJob(type, key, payload) {
    if (!state.agentQueue) state.agentQueue = [];
    if (state.agentQueue.some(j => j.type === type && j.key === key)) return false;
    state.agentQueue.push({ type, key, payload: payload || {}, addedAt: Date.now() });
    // Drop the OLDEST on overflow: a queue this full means the user is far
    // ahead of the agent, and the freshest interest is the most relevant.
    if (state.agentQueue.length > AGENT_QUEUE_MAX) state.agentQueue.shift();
    saveAgentQueue();
    updateAgentQueueBadge();
    debug(`[Agent Queue] +${type}:${key} (${state.agentQueue.length} pending)`);
    return true;
}

let _lastUserActivity = Date.now();
let _lastAgentFlush = 0;
let _agentFlushInProgress = false;

function markUserActivity() { _lastUserActivity = Date.now(); }

function updateAgentQueueBadge() {
    const el = document.getElementById("agent-queue-count");
    if (el) el.textContent = String((state.agentQueue || []).length);
}

/** Fires on a timer, but only ACTS when the user has gone quiet. */
function maybeFlushAgentQueue() {
    const q = state.agentQueue || [];
    if (!q.length || _agentFlushInProgress) return;
    const now = Date.now();
    if (now - _lastUserActivity < AGENT_IDLE_MS) return;
    if (now - _lastAgentFlush < AGENT_MIN_GAP_MS) return;
    flushAgentQueue();
}

/**
 * Spend the whole checklist in one pass.
 *
 * Budget scales with accumulated evidence rather than with elapsed time, so one
 * like costs one small call and a long session's worth of signals costs one
 * larger call — never the 8-calls-per-15-seconds the old refill loop spent.
 */
async function flushAgentQueue(force) {
    const q = state.agentQueue || [];
    if (!q.length || _agentFlushInProgress) return;
    _agentFlushInProgress = true;
    _lastAgentFlush = Date.now();

    const jobs = q.slice();
    state.agentQueue = [];
    saveAgentQueue();
    updateAgentQueueBadge();

    const expands = jobs.filter(j => j.type === "expand_topic");
    const budget = Math.min(TOPICS_PER_FLUSH_MAX, Math.max(2, jobs.length * TOPICS_PER_TRIGGER));

    try {
        debug(`[Agent Queue] flushing ${jobs.length} job(s), budget ${budget} topics${force ? " (manual)" : ""}`);
        if (jobs.some(j => j.type === "mine_likes")) {
            await mineLikedVideosIntoTopics();
        }
        if (expands.length) {
            // Strongest evidence first (play > open > impressions, then count):
            // the backend anchors half the expansion on seeds[0], and the
            // strongest reason decides whether the children are born
            // adjacent or explore.
            const strength = { play: 3, open: 2, imp: 1 };
            const ordered = expands.slice().sort((a, b) =>
                ((strength[b.payload.reason] || 0) - (strength[a.payload.reason] || 0)) ||
                ((b.payload.count || 0) - (a.payload.count || 0)));
            const seeds = ordered.map(j => j.payload.topic).filter(Boolean);
            await generateTopicsForSeeds(seeds, budget, ordered[0] && ordered[0].payload.reason);
        }
    } catch (err) {
        console.error("[Agent Queue] flush failed:", err);
        showToast("Topic update failed - will retry later", "error");
        // Put the work back so a failed flush doesn't silently lose the signal.
        state.agentQueue = jobs.concat(state.agentQueue || []).slice(-AGENT_QUEUE_MAX);
        saveAgentQueue();
        updateAgentQueueBadge();
    } finally {
        _agentFlushInProgress = false;
    }
}

function saveTopics()         { persistField("topics", state.topics); }
function saveTopicProbeLog()  {
    // Never let a storage failure abort queue composition or signal recording:
    // the in-memory log keeps the cadence for this session.
    try {
        persistField("topic_probe_log", state.topicProbeLog || {});
        persistField("topic_probe_seq", state.topicProbeSeq || 0);
        persistField("topic_probe_last_resort_at", state.topicProbeLastResortAt || 0);
    } catch (e) { debug(`[Topics] probe log not persisted: ${e && e.message}`); }
}
function saveLikedTopics()    { persistField("liked_topics", state.likedTopics); }
function saveMinedVideos()    { persistField("mined_videos", state.minedVideos); schedulePushRemoteState(); }
function saveTasteProfile()   { persistField("taste_profile", state.tasteProfile); schedulePushRemoteState(); }
function saveGroundingVerdicts() { persistField("grounding_verdicts", state.groundingVerdicts); }
function saveDislikedTopics() { persistField("disliked_topics", state.dislikedTopics); }
function saveTopicPolicies()  { persistField("topic_policies", state.topicPolicies); schedulePushRemoteState(); }
function saveCandidateClassificationCache() { persistField("candidate_classifications", state.candidateClassificationCache); }
function saveCache()          { persistField("cache", state.cache); }
function saveVideoRatings()   { persistField("video_ratings", state.videoRatings); schedulePushRemoteState(); }
function saveAvoidedVideos()  { persistField("avoided_videos", state.avoidedVideos); schedulePushRemoteState(); }
function saveRejectedFacets() { persistField("rejected_facets", state.rejectedFacets); schedulePushRemoteState(); }
function saveNewsRatings()    { persistField("news_ratings", state.newsSourceRatings); }
function saveLikedVideos()    {
    persistField("liked_videos", state.likedVideos);
    invalidateLikedChannelCache();
    scheduleAppStateBroadcast();
    schedulePushRemoteState();
    // Every path that changes likes ends here (card buttons, sidebar, sync
    // rebuild). A like is the one unambiguous "yes" the user gives us, so it
    // enqueues work rather than firing immediately — the flush picks it up once
    // they stop browsing, and carries it alongside everything else pending.
    if (!_syncApplying && collectUnminedLikes().length) {
        enqueueAgentJob("mine_likes", "likes", { pending: collectUnminedLikes().length });
    }
}
function recordSearchHistoryEntry(phrase) {
    const clean = typeof phrase === "string" ? phrase.trim() : "";
    if (!clean) return;
    const lower = clean.toLowerCase();
    state.searchHistory = [clean, ...(state.searchHistory || []).filter(q => String(q || "").toLowerCase() !== lower)].slice(0, 10);
    saveSearchHistory();
}

function saveSearchHistory()  { persistField("search_history", state.searchHistory); }

// The pool and ontology graph are saved from hot paths (scroll batches, watch
// signals), and JSON.stringify of those blocks blocks the main thread — so both
// are debounced. flushPendingSaves() runs before profile switches and on
// pagehide so pending writes land under the right profile key and survive close.
let _poolSaveTimer = null;
function saveSmartFeedSuggestionPool() {
    clearTimeout(_poolSaveTimer);
    _poolSaveTimer = setTimeout(flushSmartFeedSuggestionPoolSave, 1500);
}
function flushSmartFeedSuggestionPoolSave() {
    clearTimeout(_poolSaveTimer);
    _poolSaveTimer = null;
    // Strip the memoized score before persisting. Entries used to serialize
    // with `_score` baked in, and getScoreAndMatches returns the cached value
    // — so a dislike's -15 dislikedTopics penalty and the -50 user-disliked
    // penalty never applied to anything already in the pool: up to 1000
    // videos frozen at fetch-time scores for 14 days.
    const clean = (state.smartFeedSuggestionPool || []).map(v => {
        // `description` is a classifier hint that already did its job before
        // the entry reached the pool; 1000 x 200 chars is dead weight in storage.
        const { _score, _matchedTopics, description, ...rest } = v;
        return rest;
    });
    persistField("smart_feed_pool", clean);
}

function saveBurnedQueries() { persistField("burned_queries", state.burnedQueries); }

function savePlaylists() {
    if (state.playlists) {
        Object.values(state.playlists).forEach(pl => {
            if (pl && !pl.videos) pl.videos = [];
        });
    }
    persistField("playlists", state.playlists);
    scheduleAppStateBroadcast();
    schedulePushRemoteState();
}

// Save discovered channels helper (profile-aware)
function saveDiscovered() { persistField("discovered_channels", state.discoveredChannels); }

function saveQueue() {
    persistField("queue", state.queue);
    scheduleAppStateBroadcast();
    schedulePushRemoteState();
}

// ── Reverse channel: mirror our state to the browser extension ──
// The Wallgarden extension caches this so the YouTube watch-page "Save" button
// can offer a real playlist picker and badge videos we've already saved. The
// extension's bridge content script (running on this same page) picks the
// message up and relays it to the extension's background worker.
let _appStateBroadcastTimer = null;
function scheduleAppStateBroadcast() {
    clearTimeout(_appStateBroadcastTimer);
    _appStateBroadcastTimer = setTimeout(broadcastAppState, 400);
}

function broadcastAppState() {
    clearTimeout(_appStateBroadcastTimer);
    _appStateBroadcastTimer = null;
    try {
        const playlists = Object.values(state.playlists || {}).map(pl => ({
            id: pl.id,
            name: pl.name,
            count: (pl.videos || []).length
        }));
        const savedIds = new Set();
        (state.queue || []).forEach(v => v && v.id && savedIds.add(v.id));
        Object.values(state.playlists || {}).forEach(pl => {
            (pl.videos || []).forEach(v => v && v.id && savedIds.add(v.id));
        });
        (state.likedVideos || []).forEach(v => v && v.id && savedIds.add(v.id));

        window.postMessage({
            type: 'WG_APP_STATE',
            data: {
                playlists,
                savedVideoIds: [...savedIds],
                watchedIds: Object.keys(state.watchedHistory || {})
            }
        }, "*");
    } catch (e) {
        debug("[Wallgarden Sync] broadcastAppState failed:", e && e.message);
    }
}

// ── Cross-browser sync (wallgarden-sync service — one global monolithic store) ──
// localStorage is per-browser, so a like/unlike/dislike in one browser never
// reaches another. This layer mirrors state to a small server-side store that is
// the single source of truth for ALL browsers (no per-profile partitioning).
//
// Ratings are synced as timestamped decisions, not a set: each video carries
// { r: 5|-5|0, t } and the newest `t` wins on merge — so unlike (r→0) and
// dislike (r→-5) PROPAGATE across browsers, which the recommendation algorithm
// depends on. Queue/playlists/watched stay additive. Fails soft if unreachable.
const WG_SYNC_ENABLED = true;
const WG_SYNC_KEY = "global";   // monolith: everyone shares one document
let _syncApplying = false;      // true while applying a remote merge → suppress push echo
let _wgPushTimer = null;
// Shadows of what the LAST stamp actually observed locally. A removal is only
// real if an item was in one of these and then disappeared; without them, an
// item merged in from the server looks identical to a local deletion and gets
// wrongly tombstoned. Null until the first stamp (we can't infer removals that
// happened while this tab was closed — those were tombstoned in that session).
let _lastStampedRatings = null;   // { videoId: rating }
let _lastStampedQueue = null;     // Set(videoId)
let _lastStampedPlaylists = null; // { playlistId: Set(videoId) }

// Minimal video metadata carried with a rating so any browser can render the
// liked list even if it never saw the video in its own feed.
function _wgVideoMeta(videoId) {
    const v = (typeof findVideoById === "function" && findVideoById(videoId)) ||
        (state.likedVideos || []).find(x => x && x.id === videoId);
    if (!v) return { id: videoId };
    return _wgSlim(v);
}

// Reconcile the timestamped ratingStates log against the plain videoRatings map
// the rest of the app mutates, stamping `t` on anything that changed. Captures
// every like/unlike/dislike regardless of which code path made it, without
// touching each call site. Skipped while applying a remote merge (that path
// writes ratingStates directly with the authoritative remote timestamps).
function stampRatingStates() {
    if (_syncApplying) return;
    if (!state.ratingStates) state.ratingStates = {};
    const now = Date.now();
    const vr = state.videoRatings || {};
    // Added or changed ratings
    Object.entries(vr).forEach(([id, r]) => {
        const cur = state.ratingStates[id];
        if (!cur || cur.r !== r) {
            state.ratingStates[id] = { r, t: now, v: _wgVideoMeta(id) };
            if (r === 5) {
                markFeedEvent(id, "like");
                const liked = (typeof findVideoById === "function" && findVideoById(id)) || null;
                const topic = liked && (liked.discoveryTopic || liked._topic);
                if (topic) promoteTopicRole(topic, "like");
            }
        }
    });
    // Cleared ratings (unlike / undislike) → tombstone (r=0) so the removal syncs.
    //
    // Only tombstone ids we OBSERVED locally on a previous pass and that have
    // since disappeared — that is a real local unlike. Deriving removal from
    // "in ratingStates but not in videoRatings" is wrong: a rating merged in
    // from the server lands in ratingStates before/without ever being in this
    // browser's videoRatings, and was being misread as a removal — which
    // silently converted another browser's (or the extension's) fresh like
    // into an unlike and pushed that back to the server.
    if (_lastStampedRatings) {
        Object.keys(_lastStampedRatings).forEach(id => {
            if (id in vr) return;
            const st = state.ratingStates[id];
            if (st && st.r !== 0) state.ratingStates[id] = { r: 0, t: now, v: st.v };
        });
    }
    _lastStampedRatings = { ...vr };
    persistField("rating_states", state.ratingStates);
}

function _wgSlim(v) {
    if (!v || !v.id) return v;
    return {
        id: v.id,
        title: v.title,
        channelName: v.channelName,
        channelId: v.channelId,
        published: v.published,
        thumbnailUrl: v.thumbnailUrl || `https://i.ytimg.com/vi/${v.id}/hqdefault.jpg`,
        duration: v.duration || 0,
        viewCount: v.viewCount || 0
    };
}

// Reconcile the timestamped queue log against state.queue, stamping presence
// tombstones (p=0) for anything removed. Mirrors stampRatingStates.
function stampQueueStates() {
    if (_syncApplying) return;
    if (!state.queueStates) state.queueStates = {};
    const now = Date.now();
    const present = new Set();
    (state.queue || []).forEach(v => {
        if (!v || !v.id) return;
        present.add(v.id);
        const st = state.queueStates[v.id];
        if (!st || st.p !== 1) state.queueStates[v.id] = { p: 1, t: now, v: _wgSlim(v) };
    });
    // Tombstone only ids we saw in the queue on a previous pass (a real local
    // removal) — never one that just arrived from the server. See the note in
    // stampRatingStates().
    if (_lastStampedQueue) {
        _lastStampedQueue.forEach(id => {
            if (present.has(id)) return;
            const st = state.queueStates[id];
            if (st && st.p === 1) state.queueStates[id] = { p: 0, t: now, v: st.v };
        });
    }
    _lastStampedQueue = present;
    persistField("queue_states", state.queueStates);
}

// Reconcile the timestamped playlist log against state.playlists, stamping
// video-removal (p=0) and whole-playlist deletion (deleted) tombstones.
function stampPlaylistStates() {
    if (_syncApplying) return;
    if (!state.playlistStates) state.playlistStates = {};
    const now = Date.now();
    const ps = state.playlistStates;
    const seen = {}; // plId -> Set(videoId) observed this pass
    Object.values(state.playlists || {}).forEach(pl => {
        if (!pl || !pl.id) return;
        let entry = ps[pl.id];
        if (!entry) entry = ps[pl.id] = { name: pl.name, createdAt: pl.createdAt, deleted: false, t: now, videos: {} };
        if (entry.name !== pl.name || entry.deleted) { entry.name = pl.name; entry.deleted = false; entry.t = now; }
        if (!entry.videos) entry.videos = {};
        const present = new Set();
        (pl.videos || []).forEach(v => {
            if (!v || !v.id) return;
            present.add(v.id);
            const vs = entry.videos[v.id];
            if (!vs || vs.p !== 1) entry.videos[v.id] = { p: 1, t: now, v: _wgSlim(v) };
        });
        seen[pl.id] = present;
        // Only tombstone videos we saw in this playlist on a previous pass.
        const before = _lastStampedPlaylists && _lastStampedPlaylists[pl.id];
        if (before) {
            before.forEach(vid => {
                if (present.has(vid)) return;
                const vs = entry.videos[vid];
                if (vs && vs.p === 1) entry.videos[vid] = { p: 0, t: now, v: vs.v };
            });
        }
    });
    // Whole-playlist deletions — again only for playlists we previously observed.
    if (_lastStampedPlaylists) {
        Object.keys(_lastStampedPlaylists).forEach(plid => {
            if (plid in (state.playlists || {})) return;
            const entry = ps[plid];
            if (entry && !entry.deleted) { entry.deleted = true; entry.t = now; }
        });
    }
    _lastStampedPlaylists = seen;
    persistField("playlist_states", ps);
}

// Rebuild state.queue from queueStates (present items, ordered by add time).
function _wgRebuildQueue() {
    const items = Object.values(state.queueStates || {})
        .filter(st => st.p === 1 && st.v)
        .sort((a, b) => (a.t || 0) - (b.t || 0))
        .map(st => st.v);
    state.queue = items;
    saveQueue();
}

// Rebuild state.playlists from playlistStates (non-deleted playlists, present videos).
function _wgRebuildPlaylists() {
    const out = {};
    Object.entries(state.playlistStates || {}).forEach(([plid, entry]) => {
        if (entry.deleted) return;
        const videos = Object.values(entry.videos || {})
            .filter(vs => vs.p === 1 && vs.v)
            .sort((a, b) => (a.t || 0) - (b.t || 0))
            .map(vs => vs.v);
        out[plid] = { id: plid, name: entry.name, createdAt: entry.createdAt, videos };
    });
    state.playlists = out;
    savePlaylists();
}

// Merge an incoming flat LWW map ({key: {t,...}}) into a target in place,
// newest `t` wins. Returns whether anything changed. Used for queue + a
// playlist's nested videos map.
function _wgMergeLwwInto(target, incoming) {
    let changed = false;
    Object.entries(incoming || {}).forEach(([key, rec]) => {
        if (!rec || typeof rec.t !== "number") return;
        const cur = target[key];
        if (!cur || rec.t > (cur.t || 0)) { target[key] = rec; changed = true; }
    });
    return changed;
}

function _wgMergeIncomingPlaylists(incoming) {
    if (!state.playlistStates) state.playlistStates = {};
    let changed = false;
    Object.entries(incoming || {}).forEach(([plid, pl]) => {
        if (!pl) return;
        let entry = state.playlistStates[plid];
        if (!entry) { state.playlistStates[plid] = pl; changed = true; return; }
        // Playlist meta (name/deleted) is LWW on the playlist t
        if ((pl.t || 0) > (entry.t || 0)) {
            entry.name = pl.name;
            entry.deleted = !!pl.deleted;
            entry.createdAt = pl.createdAt != null ? pl.createdAt : entry.createdAt;
            entry.t = pl.t;
            changed = true;
        }
        if (!entry.videos) entry.videos = {};
        if (_wgMergeLwwInto(entry.videos, pl.videos)) changed = true;
    });
    return changed;
}

function _wgSyncSnapshot() {
    stampRatingStates();
    stampQueueStates();
    stampPlaylistStates();
    const snapshot = {
        ratings: state.ratingStates || {},
        queue: state.queueStates || {},
        playlists: state.playlistStates || {},
        watched: state.watchedHistory || {},
        mined: state.minedVideos || {},
        topicSignals: state.topicSignals || {},
        avoided: state.avoidedVideos || {},
        rejectedFacets: state.rejectedFacets || {},
        blocked_channels: blockedChannelSyncMap(),
        channel_negatives: state.channelNegatives || {},
        channel_profiles: state.channelProfiles || {},
        resetAt: state.resetAt || 0
    };
    // Only ship a profile that exists — an empty object would fight the
    // server's LWW merge for no reason.
    if (state.tasteProfile && state.tasteProfile.generatedAt) {
        snapshot.profile = state.tasteProfile;
    }
    return snapshot;
}

// Rebuild the derived videoRatings map + likedVideos list from ratingStates,
// and nudge the ontology graph for anything that flipped.
function _wgRebuildFromRatingStates(changedIds) {
    const newRatings = {};
    const liked = [];
    // Sort by rating time so likedVideos stays chronological — a sync merge
    // hands us Mongo key order, and every consumer of "recent likes" breaks
    // silently on that (slice(-15) becomes an arbitrary 15).
    Object.entries(state.ratingStates)
        .sort((a, b) => (a[1].t || 0) - (b[1].t || 0))
        .forEach(([id, st]) => {
        if (st.r === 5) {
            newRatings[id] = 5;
            const existing = (state.likedVideos || []).find(v => v && v.id === id);
            liked.push(existing || st.v || { id });
        } else if (st.r === -5) {
            newRatings[id] = -5;
        }
    });
    state.videoRatings = newRatings;
    state.likedVideos = liked;
    saveVideoRatings();
    saveLikedVideos();

    // Reflect flips into the ontology graph (mirrors the manual like/dislike paths)
    if (state.ontologyGraph && changedIds && changedIds.size) {
        changedIds.forEach(id => {
            const st = state.ratingStates[id];
            if (!st) return;
            const delta = st.r === 5 ? 1 : (st.r === -5 ? -1 : 0);
            if (delta !== 0) {
                const v = st.v || { id };
                graphProcessRating(state.ontologyGraph, { ...v, matchedTopics: v.matchedTopics || [] }, delta);
            }
        });
        saveOntologyGraph();
    }
}

// Apply a remote field bundle into local state (LWW ratings + additive rest).
/**
 * Merge remote topic signals into the local ledger.
 *
 * Per-CLIENT max, never a sum: the client re-pushes its whole map every 1.5s,
 * so summing would inflate counts on every push. Each browser only ever writes
 * its own sub-counter, and that sub-counter is monotonic, so max is both
 * lossless and idempotent. The effective total is the sum ACROSS clients, taken
 * at read time in topicSignalTotal().
 *
 * This is why topicSignals cannot use _merge_lww_map like every other synced
 * field: whole-record LWW would throw away the other browser's progress toward
 * a threshold every time this browser wrote.
 */
function mergeTopicSignals(local, remote) {
    const out = local && typeof local === "object" ? local : {};
    Object.entries(remote || {}).forEach(([topic, rec]) => {
        if (!rec || typeof rec !== "object") return;
        const cur = out[topic] || (out[topic] = { t: 0, c: {}, f: {} });
        Object.entries(rec.c || {}).forEach(([cid, per]) => {
            if (!per || typeof per !== "object") return;
            const mine = cur.c[cid] || (cur.c[cid] = {});
            Object.entries(per).forEach(([kind, n]) => {
                if (typeof n === "number") mine[kind] = Math.max(mine[kind] || 0, n);
            });
        });
        // Fired-at marks are high-water marks too — take the larger so a
        // threshold already spent elsewhere is not spent a second time here.
        Object.entries(rec.f || {}).forEach(([kind, n]) => {
            if (typeof n === "number") cur.f[kind] = Math.max(cur.f[kind] || 0, n);
        });
        cur.t = Math.max(cur.t || 0, rec.t || 0);
        // Preserve engagement decay & view attribution metadata across sync
        // (monotonic max for timestamps; idempotent impSinceEngage keyed on
        // the newer lastEngagedAt so repeated 1.5 s re-pushes never sum).
        const curPlayAt = typeof cur.lastPlayAt === "number" ? cur.lastPlayAt : 0;
        const recPlayAt = typeof rec.lastPlayAt === "number" ? rec.lastPlayAt : 0;
        const maxPlayAt = Math.max(curPlayAt, recPlayAt);
        if (maxPlayAt > 0) cur.lastPlayAt = maxPlayAt;

        const curEngAt = typeof cur.lastEngagedAt === "number" ? cur.lastEngagedAt : 0;
        const recEngAt = typeof rec.lastEngagedAt === "number" ? rec.lastEngagedAt : 0;
        const curImpSince = typeof cur.impSinceEngage === "number" ? cur.impSinceEngage : 0;
        const recImpSince = typeof rec.impSinceEngage === "number" ? rec.impSinceEngage : 0;
        if (recEngAt > curEngAt) {
            cur.lastEngagedAt = recEngAt;
            cur.impSinceEngage = recImpSince;
        } else if (curEngAt > recEngAt) {
            cur.lastEngagedAt = curEngAt;
            cur.impSinceEngage = curImpSince;
        } else {
            if (curEngAt > 0) cur.lastEngagedAt = curEngAt;
            const maxImpSince = Math.max(curImpSince, recImpSince);
            if (maxImpSince > 0 || "impSinceEngage" in cur || "impSinceEngage" in rec) {
                cur.impSinceEngage = maxImpSince;
            }
        }
        const curViewAt = typeof cur.viewAt === "number" ? cur.viewAt : 0;
        const recViewAt = typeof rec.viewAt === "number" ? rec.viewAt : 0;
        if (rec.view && recViewAt >= curViewAt) {
            cur.view = String(rec.view);
            if (recViewAt > 0) cur.viewAt = recViewAt;
        }
    });
    return out;
}

function countPositiveTopics() {
    return (state.topics || []).filter(t => t && t.weight > 0).length;
}

/** Fresh profile: initSmartFeed ran with no topics, so nothing was fetching.
 *  When a sync pull gives an idle, empty Discovery feed new positive topics,
 *  start the cold fan now instead of leaving the empty state up until
 *  syncFeeds re-renders. Never fires once cards are on screen (in-place feed
 *  is left alone) or while a preload is already running. */
function wakeSmartFeedAfterSync(positiveTopicsBefore) {
    if (state.currentView !== "smart-feed" || (state.smartFeedVideos || []).length > 0 ||
        state.smartFeedPreloadLoading || countPositiveTopics() <= positiveTopicsBefore) return;
    try {
        if (state.smartFeedTopicsQueue.length === 0) state.smartFeedTopicsQueue = composeTopicQueue(state.topics);
        fillSmartFeedPreloadBuffer();
        renderFeed();
    } catch (e) { debug("[Sync] smart-feed wake failed:", e && e.message); }
}

function _wgApplyRemoteFields(fields) {
    if (!fields) return;
    const positiveTopicsBefore = countPositiveTopics();
    _syncApplying = true;
    try {
        // A newer reset epoch voids every pre-reset signal record — locally and
        // in the incoming push. Likes live in ratings/mined and are untouched.
        if (typeof fields.resetAt === "number" && fields.resetAt > (state.resetAt || 0)) {
            state.resetAt = fields.resetAt;
            persistField("reset_at", state.resetAt);
            const signals = state.topicSignals || {};
            Object.keys(signals).forEach(k => {
                if ((signals[k].t || 0) < state.resetAt) delete signals[k];
            });
            persistField("topic_signals", state.topicSignals);
        }
        if (fields.topicSignals) {
            const live = {};
            Object.entries(fields.topicSignals).forEach(([k, rec]) => {
                if (rec && (rec.t || 0) >= (state.resetAt || 0)) live[k] = rec;
            });
            const beforeSignals = JSON.stringify(state.topicSignals || {});
            state.topicSignals = mergeTopicSignals(state.topicSignals, live);
            if (JSON.stringify(state.topicSignals || {}) !== beforeSignals) {
                persistField("topic_signals", state.topicSignals);
            }
        }
        if (fields.ratings) {
            if (!state.ratingStates) state.ratingStates = {};
            const changed = new Set();
            let ratingStatesMutated = false;
            Object.entries(fields.ratings).forEach(([id, rec]) => {
                if (!rec || typeof rec.t !== "number") return;
                const cur = state.ratingStates[id];
                if (!cur || rec.t > (cur.t || 0)) {
                    // Newer decision from elsewhere wins (incl. unlike r=0, dislike r=-5)
                    if (!cur || cur.r !== rec.r) changed.add(id);
                    state.ratingStates[id] = rec;
                    ratingStatesMutated = true;
                }
            });
            if (ratingStatesMutated) {
                persistField("rating_states", state.ratingStates);
                _wgRebuildFromRatingStates(changed);
            }

            // In-place UI update for rating buttons on already-rendered cards
            if (changed && changed.size > 0 && typeof document !== "undefined") {
                changed.forEach(vidId => syncVideoCardRatingUI(vidId));
            }
        }
        if (fields.queue) {
            if (!state.queueStates) state.queueStates = {};
            if (_wgMergeLwwInto(state.queueStates, fields.queue)) {
                persistField("queue_states", state.queueStates);
                _wgRebuildQueue();
            }
        }
        if (fields.playlists) {
            if (_wgMergeIncomingPlaylists(fields.playlists)) {
                persistField("playlist_states", state.playlistStates);
                _wgRebuildPlaylists();
            }
        }
        if (fields.avoided) {
            if (!state.avoidedVideos) state.avoidedVideos = {};
            if (_wgMergeLwwInto(state.avoidedVideos, fields.avoided)) {
                saveAvoidedVideos();
            }
        }
        if (fields.rejectedFacets) {
            if (!state.rejectedFacets) state.rejectedFacets = {};
            if (_wgMergeLwwInto(state.rejectedFacets, fields.rejectedFacets)) {
                persistField("rejected_facets", state.rejectedFacets);
            }
        }
        // Merge learned negatives BEFORE blocks: a block's fallback signature
        // must not stamp over a richer synced signature with the same `t`.
        if (fields.channel_negatives && typeof fields.channel_negatives === "object") {
            if (!state.channelNegatives) state.channelNegatives = {};
            if (_wgMergeLwwInto(state.channelNegatives, fields.channel_negatives)) {
                persistField("channel_negatives", state.channelNegatives);
            }
        }
        if (fields.blocked_channels && typeof fields.blocked_channels === "object") {
            // LWW per channel key: a newer block adds, a newer unblock removes
            // (and becomes the local tombstone so our next push agrees).
            if (!state.blockedChannelTombstones) state.blockedChannelTombstones = {};
            const tombs = state.blockedChannelTombstones;
            let blockedChanged = false;
            let tombsChanged = false;
            Object.entries(fields.blocked_channels).forEach(([key, rec]) => {
                if (!rec || typeof rec.t !== "number") return;
                // Match by key, channel id, or name: older clients sent a
                // lowercased id as the key, which must still cancel the same
                // channel instead of creating a duplicate block.
                const sameChannel = bc => blockedChannelKey(bc) === key
                    || (rec.id && bc.id === rec.id)
                    || ((!rec.id || !bc.id) && rec.name && bc.name
                        && String(bc.name).trim().toLowerCase() === String(rec.name).trim().toLowerCase());
                const idx = state.blockedChannels.findIndex(sameChannel);
                const local = idx >= 0 ? state.blockedChannels[idx] : null;
                const nameKey = String(rec.name || "").trim().toLowerCase();
                const tombKeys = Array.from(new Set([key, rec.id, nameKey].filter(Boolean)));
                const tomb = tombKeys.map(k => tombs[k]).filter(Boolean)
                    .sort((a, b) => (b.t || 0) - (a.t || 0))[0] || null;
                if (rec.blocked === true) {
                    if (tomb && (tomb.t || 0) >= rec.t) return;
                    let learned = false;
                    if (local) {
                        if ((local.t || 0) < rec.t) {
                            local.t = rec.t;
                            if (!local.id && rec.id) local.id = rec.id;
                            blockedChanged = true;
                            learned = true;
                        }
                    } else {
                        state.blockedChannels.push({ name: rec.name || rec.id || key, id: rec.id || "", t: rec.t });
                        blockedChanged = true;
                        learned = true;
                    }
                    tombKeys.forEach(k => {
                        if (tombs[k] && (tombs[k].t || 0) <= rec.t) { delete tombs[k]; tombsChanged = true; }
                    });
                    // A block pulled from another device teaches the gate too.
                    // Use the block's own timestamp and never clobber a richer
                    // synced signature (merged before this block).
                    if (learned) {
                        const negKey = rec.id || key;
                        if (!state.channelNegatives) state.channelNegatives = {};
                        const existing = state.channelNegatives[negKey]
                            || state.channelNegatives[key]
                            || (nameKey && state.channelNegatives[nameKey]);
                        if (existing && existing.revoked && rec.t > (existing.t || 0)) {
                            // A newer remote block re-teaches a signature this
                            // device had unlearned; keep its richer tokens.
                            state.channelNegatives[negKey] = {
                                ...existing,
                                revoked: false,
                                t: Math.max(existing.t || 0, rec.t)
                            };
                            persistField("channel_negatives", state.channelNegatives);
                        } else if (!existing || !Array.isArray(existing.tokens) || existing.tokens.length === 0) {
                            state.channelNegatives[negKey] = {
                                tokens: channelNegativeTokens(rec.name || rec.id || key, []),
                                t: rec.t,
                                source: "block",
                                channelName: rec.name || "",
                                channelId: rec.id || ""
                            };
                            persistField("channel_negatives", state.channelNegatives);
                        }
                    }
                } else if (rec.blocked === false) {
                    if (local && (local.t || 0) >= rec.t) return;
                    if (local) {
                        state.blockedChannels = state.blockedChannels.filter(bc => !sameChannel(bc));
                        blockedChanged = true;
                    }
                    tombKeys.forEach(k => {
                        if (!tombs[k] || (tombs[k].t || 0) < rec.t) {
                            tombs[k] = { name: rec.name || "", id: rec.id || "", t: rec.t };
                            tombsChanged = true;
                        }
                    });
                }
            });
            if (blockedChanged) {
                persistField("blocked_channels", state.blockedChannels);
                const countEl = typeof document !== "undefined" && document.getElementById("blocked-count");
                if (countEl) countEl.textContent = state.blockedChannels.length;
            }
            if (tombsChanged) persistField("blocked_channel_tombstones", tombs);
        }
        if (fields.channel_profiles && typeof fields.channel_profiles === "object") {
            if (!state.channelProfiles) state.channelProfiles = {};
            if (_wgMergeLwwInto(state.channelProfiles, fields.channel_profiles)) {
                persistChannelProfiles();
            }
        }
        if (fields.watched) {
            if (!state.watchedHistory) state.watchedHistory = {};
            let watchedChanged = false;
            Object.entries(fields.watched).forEach(([vid, ts]) => {
                const prev = state.watchedHistory[vid] || 0;
                const next = Math.max(prev, ts || 0);
                if (next !== prev) {
                    state.watchedHistory[vid] = next;
                    watchedChanged = true;
                }
            });
            if (watchedChanged) {
                localStorage.setItem("wallgarden_watched", JSON.stringify(state.watchedHistory));
            }
        }
        if (fields.mined) _wgReplayMinedFields(fields.mined);
        if (fields.profile && fields.profile.generatedAt) {
            if (!state.tasteProfile || (state.tasteProfile.generatedAt || 0) < fields.profile.generatedAt) {
                state.tasteProfile = fields.profile;
                persistField("taste_profile", state.tasteProfile);
                debug("[Sync] Adopted newer taste profile from another browser.");
            }
        }
    } finally {
        _syncApplying = false;
    }
    if (fields.ratings) {
        clearFailedLikeExtractionsOnce();
        const unminedCount = collectUnminedLikes().length;
        if (unminedCount > 0) {
            enqueueAgentJob("mine_likes", "likes", { pending: unminedCount });
            scheduleMining(1500);
        }
    }
    // Refresh views only when not in smart-feed (smart-feed reconciles in-place)
    if (state.currentView !== "smart-feed") {
        try { renderFeed(); } catch (e) { /* view may not be ready */ }
    } else wakeSmartFeedAfterSync(positiveTopicsBefore);
    try { if (typeof renderQueueUI === "function") renderQueueUI(); } catch (e) {}
    try { if (state.currentView === "liked-videos" && typeof renderLikedVideosView === "function") renderLikedVideosView(); } catch (e) {}
    try { if (state.currentView === "playlists" && typeof renderPlaylistsView === "function") renderPlaylistsView(); } catch (e) {}
}

/** Replay another browser's like-mined extractions (sync `mined` field). */
function _wgReplayMinedFields(mined) {
    // Another browser already paid the LLM call — replay its
    // extractions into our local topic pool. applyMinedTopics marks
    // each id in minedVideos, so this is idempotent.
    if (!state.minedVideos) state.minedVideos = {};
    let applied = 0;
    Object.entries(mined).forEach(([vid, rec]) => {
        if (!rec || !Array.isArray(rec.topics)) return;
        const cur = state.minedVideos[vid];
        if (cur && (cur.t || 0) >= (rec.t || 0)) return;
        // Remote entries carry plain labels plus the miner's tier and
        // provenance maps. Replay at the stored tier/class so a like
        // mined in another browser keeps its weight and role; legacy
        // records without `classes` stay primary (no mass demotion).
        applyMinedTopics(vid, rec.topics.map(t2 => ({
            topic: t2,
            tier: (rec.tiers && rec.tiers[t2]) || "B",
            class: (rec.classes && rec.classes[t2]) || "primary"
        })), { quiet: true, skipClusterIndex: true });
        state.minedVideos[vid] = rec; // keep the remote timestamp
        applied++;
    });
    if (applied > 0) {
        pruneTopicPool();
        // One cluster-map revalidation for the whole (pruned) replay,
        // not one rebuild + localStorage round-trip per video.
        try { ensureTopicClusterIndex(); } catch (e) { /* keep last map */ }
        saveTopics();
        saveLikedTopics();
        persistField("mined_videos", state.minedVideos);
        saveOntologyGraph();
        debug(`[Sync] Applied ${applied} mined-video extractions from another browser.`);
    }
}

function schedulePushRemoteState() {
    if (_syncApplying || !WG_SYNC_ENABLED) return;
    clearTimeout(_wgPushTimer);
    _wgPushTimer = setTimeout(pushRemoteState, 1500);
}

let _lastRemoteSyncUpdatedAt = null;
let _initialSyncPushDone = false;

async function pushRemoteState() {
    if (!WG_SYNC_ENABLED) return;
    try {
        const syncResponse = await fetch(`/sync/${WG_SYNC_KEY}`, {
            method: "PUT",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ fields: _wgSyncSnapshot() })
        });
        if (syncResponse.ok) {
            const syncPayload = await syncResponse.json();
            if (syncPayload && syncPayload.updatedAt) {
                _lastRemoteSyncUpdatedAt = syncPayload.updatedAt;
            }
            _wgApplyRemoteFields(syncPayload.fields);  // pick up other browsers' merged changes
        }
    } catch (e) {
        debug("[Sync] push failed:", e && e.message);
    }
}

async function pullRemoteState() {
    if (!WG_SYNC_ENABLED) return;
    try {
        const headers = {};
        if (_lastRemoteSyncUpdatedAt) {
            headers["If-None-Match"] = `"${_lastRemoteSyncUpdatedAt}"`;
        }
        const syncResponse = await fetch(`/sync/${WG_SYNC_KEY}`, { headers });
        if (syncResponse.status === 304) {
            return;
        }
        if (syncResponse.ok) {
            const syncPayload = await syncResponse.json();
            const remoteUpdatedAt = (syncPayload && syncPayload.updatedAt) || null;
            if (remoteUpdatedAt && remoteUpdatedAt === _lastRemoteSyncUpdatedAt) {
                return;
            }
            _lastRemoteSyncUpdatedAt = remoteUpdatedAt;
            _wgApplyRemoteFields(syncPayload.fields);
            // Upload local-only decisions once after initial pull so the server
            // has the full picture without bouncing a PUT on every 45s poll.
            if (!_initialSyncPushDone) {
                _initialSyncPushDone = true;
                schedulePushRemoteState();
            }
        }
    } catch (e) {
        debug("[Sync] pull failed:", e && e.message);
    }
}

function startCrossBrowserSync() {
    if (!WG_SYNC_ENABLED) return;
    // Seed ratingStates from any pre-existing local ratings on first run
    stampRatingStates();
    pullRemoteState();
    // Poll so decisions made in another browser show up without a manual reload
    setInterval(pullRemoteState, 45000);
    // Flush any pending push before the tab goes away
    window.addEventListener("pagehide", () => {
        if (_wgPushTimer) {
            clearTimeout(_wgPushTimer);
            try {
                navigator.sendBeacon(
                    `/sync/${WG_SYNC_KEY}`,
                    new Blob([JSON.stringify({ fields: _wgSyncSnapshot() })], { type: "application/json" })
                );
            } catch (e) { /* best effort */ }
        }
    });
}

let _graphSaveTimer = null;
function saveOntologyGraph() {
    clearTimeout(_graphSaveTimer);
    _graphSaveTimer = setTimeout(flushOntologyGraphSave, 1500);
}
function flushOntologyGraphSave() {
    clearTimeout(_graphSaveTimer);
    _graphSaveTimer = null;
    localStorage.setItem(getProfileKey("ontology_graph"), JSON.stringify(state.ontologyGraph));
}

function flushPendingSaves() {
    if (_poolSaveTimer !== null) flushSmartFeedSuggestionPoolSave();
    if (_graphSaveTimer !== null) flushOntologyGraphSave();
    if (_mixPersistDirty) flushMixPersist();
}
window.addEventListener("pagehide", flushPendingSaves);
document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flushPendingSaves();
});

// Mobile Sidebar Helpers
function closeMobileSidebar() {
    const sidebar = document.querySelector(".sidebar");
    const overlay = document.getElementById("sidebar-overlay");
    if (sidebar) sidebar.classList.remove("open");
    if (overlay) overlay.classList.add("hidden");
}

// Setup Interactive UI Listeners
function setupEventListeners() {
    setupNavListeners();
    setupSettingsModalListeners();
    setupSettingsTabListeners();
    setupChannelListeners();
    setupTopicPrefListeners();
    setupSettingsToggleListeners();
    setupSearchListeners();
    setupProfilesUI();
    setupHeaderAndLikedListeners();
    setupDiscoverEraControls();
    setupKeyboardShortcuts();
}

// Discover view: bind the era window controls (after:/before: years) to
// WGDiscover.setEraRange(). app/eraWindow.js owns parsing/formatting; this
// only turns two year inputs into YYYYMMDD bounds.
function setupDiscoverEraControls() {
    const applyBtn = document.getElementById("discover-era-apply");
    const clearBtn = document.getElementById("discover-era-clear");
    const afterInput = document.getElementById("discover-era-after");
    const beforeInput = document.getElementById("discover-era-before");
    const status = document.getElementById("discover-era-status");
    if (!applyBtn || typeof WGDiscover === "undefined" || !WGDiscover) return;

    const yearBound = (el, endOfPeriod) => {
        const raw = el && el.value ? parseInt(el.value, 10) : NaN;
        if (!Number.isFinite(raw) || raw < 1800 || raw > 2100) return null;
        return `${raw}${endOfPeriod ? "1231" : "0101"}`;
    };
    const apply = () => {
        const range = (typeof WGEraWindow !== "undefined" && WGEraWindow && typeof WGEraWindow.rangeFrom === "function")
            ? WGEraWindow.rangeFrom({ after: yearBound(afterInput, false), before: yearBound(beforeInput, true) })
            : { after: yearBound(afterInput, false), before: yearBound(beforeInput, true) };
        WGDiscover.setEraRange((range.after || range.before) ? range : null);
        if (status) status.textContent = (range.after || range.before) ? (WGEraWindow && WGEraWindow.describe ? WGEraWindow.describe(range) : "Era filtered") : "";
    };
    const clear = () => {
        if (afterInput) afterInput.value = "";
        if (beforeInput) beforeInput.value = "";
        WGDiscover.setEraRange(null);
        if (status) status.textContent = "";
    };
    applyBtn.addEventListener("click", apply);
    if (clearBtn) clearBtn.addEventListener("click", clear);
    [afterInput, beforeInput].forEach(el => {
        if (el) el.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); apply(); } });
    });
}

/** Expose current profile interest signals to WGDiscoverPersonalize. */
window.wgGetDiscoverySignals = function wgGetDiscoverySignals() {
    return {
        topics: Array.isArray(state.topics) ? state.topics : [],
        likedTopics: Array.isArray(state.likedTopics) ? state.likedTopics : [],
        searchHistory: Array.isArray(state.searchHistory) ? state.searchHistory : [],
        likedTitles: Array.isArray(state.likedVideos)
            ? state.likedVideos.slice(-40).map(v => (v && v.title) || "").filter(Boolean)
            : []
    };
};

/**
 * Bridge Discover actions (adding categories/topics/searches, boosting a
 * category, or playing a Discover video) into the Home Discovery feed so user
 * curation shapes Home recommendations over time.
 */
window.wgFeedDiscoverSignal = function wgFeedDiscoverSignal(payload) {
    if (!payload || typeof payload !== "object") return { ok: false };
    const phrase = typeof payload.phrase === "string" ? payload.phrase.trim() : "";
    if (phrase.length < 2) return { ok: false };
    const kind = payload.kind || "boost";
    const key = normalizeTopic(phrase);
    if (!key) return { ok: false };

    if (kind === "play") {
        recordTopicSignal(phrase, "play", payload.videoId || null, "discover-feed");
        return { ok: true, kind: "play" };
    }
    if (kind === "unboost" || kind === "remove_topic") {
        const idx = (state.topics || []).findIndex(t => normalizeTopic(t.phrase) === key && t.src === "discover");
        if (idx !== -1) {
            state.topics.splice(idx, 1);
            saveTopics();
            invalidateScoreCache();
            schedulePushRemoteState();
        }
        return { ok: true, kind };
    }
    if (isBurned(phrase)) return { ok: false, reason: "burned" };
    const weight = typeof payload.weight === "number" ? Math.max(2, Math.min(10, payload.weight)) : 6;
    if (kind === "search") {
        recordSearchHistoryEntry(phrase);
        return { ok: true, kind: "search" };
    }
    const existing = findStateTopic(key) || findNearDuplicateTopic(phrase);
    let canonicalPhrase = phrase;
    if (existing) {
        if ((existing.weight || 0) <= 0) return { ok: false, reason: "hidden" };
        mergeNearDuplicateTopic(existing, { phrase, weight, origin: "hand" });
        canonicalPhrase = existing.phrase;
    } else {
        state.topics.push({
            phrase,
            weight,
            addedAt: Date.now(),
            origin: "hand",
            role: weight >= 8 ? "core" : "adjacent",
            bornRole: "adjacent",
            src: "discover"
        });
    }
    saveTopics();
    invalidateScoreCache();
    schedulePushRemoteState();
    return { ok: true, kind, phrase: canonicalPhrase };
};

function setupNavListeners() {
    // Navigation
    document.querySelectorAll(".nav-item").forEach(item => {
        item.addEventListener("click", (e) => {
            closeMobileSidebar();
            // If watching a video, minimize to floating miniplayer so the new view has full width
            if (state.currentlyPlayingId && document.body.classList.contains("watch-mode")) {
                setMiniplayerMode(true);
            }
            document.querySelectorAll(".nav-item").forEach(btn => btn.classList.remove("active"));
            const btn = e.currentTarget;
            btn.classList.add("active");
            
            // Reset Search Input on Navigation
            state.searchQuery = "";
            state.discoverBatchIndex = 0;
            state.discoverMaxReached = false;
            const searchInput = document.getElementById("input-search-videos");
            if (searchInput) searchInput.value = "";
            const clearBtn = document.getElementById("btn-clear-search");
            if (clearBtn) clearBtn.classList.add("hidden");
            const inputFilterLiked = document.getElementById("input-filter-liked");
            if (inputFilterLiked) inputFilterLiked.value = "";

            state.currentView = btn.dataset.view;
            state.discoverBatchIndex = 0;
            state.discoverMaxReached = false;
            // Leaving a search view drops its era window; Discover owns its own
            // control (setupDiscoverEraControls) and Home uses the era prior.
            state.searchEraRange = null;
            document.getElementById("current-view-title").textContent = btn.querySelector(".nav-label").textContent;
            
            if (state.currentView === "smart-feed") {
                state.smartFeedVideos = [];
                // Do not clear persistent suggestions pool so we can render instantly
                initSmartFeed(); // Repopulates and randomizes topics queue
            } else if (state.currentView === "music-feed") {
                initMusicFeed();
            } else if (state.currentView === "discover-channels") {
                initDiscoverChannels();
            } else if (state.currentView === "discover-feed") {
                if (typeof WGDiscover !== "undefined" && WGDiscover && typeof WGDiscover.mount === "function") {
                    WGDiscover.mount();
                }
            } else if (state.currentView === "subscription-feed" || state.currentView === "subscriptions") {
                const lastSync = (state.cache && state.cache.lastSync) || 0;
                if (!isSyncingFeeds && (!lastSync || (Date.now() - lastSync) >= BOOT_FEED_SYNC_FRESH_MS)) {
                    syncFeeds();
                }
            }
            
            renderFeed();
        });
    });

    // Mobile Sidebar Toggles
    const btnToggle = document.getElementById("btn-sidebar-toggle");
    const btnCloseSidebar = document.getElementById("btn-sidebar-close");
    const sidebarOverlay = document.getElementById("sidebar-overlay");
    const sidebar = document.querySelector(".sidebar");

    if (btnToggle) {
        btnToggle.addEventListener("click", () => {
            if (sidebar) sidebar.classList.add("open");
            if (sidebarOverlay) sidebarOverlay.classList.remove("hidden");
        });
    }

    // Desktop nav collapse to an icon rail. The initial state is applied
    // pre-paint by the inline script in index.html; this only toggles.
    const btnNavCollapse = document.getElementById("btn-nav-collapse");
    if (btnNavCollapse) {
        btnNavCollapse.addEventListener("click", () => {
            const root = document.documentElement;
            const collapsed = root.getAttribute("data-nav-collapsed") === "true";
            if (collapsed) {
                root.removeAttribute("data-nav-collapsed");
                btnNavCollapse.title = "Collapse sidebar";
                btnNavCollapse.setAttribute("aria-label", "Collapse navigation");
            } else {
                root.setAttribute("data-nav-collapsed", "true");
                btnNavCollapse.title = "Expand sidebar";
                btnNavCollapse.setAttribute("aria-label", "Expand navigation");
            }
            localStorage.setItem("nav-collapsed", collapsed ? "0" : "1");
        });
        if (document.documentElement.getAttribute("data-nav-collapsed") === "true") {
            btnNavCollapse.title = "Expand sidebar";
            btnNavCollapse.setAttribute("aria-label", "Expand navigation");
        }
    }
    if (btnCloseSidebar) {
        btnCloseSidebar.addEventListener("click", closeMobileSidebar);
    }
    if (sidebarOverlay) {
        sidebarOverlay.addEventListener("click", closeMobileSidebar);
    }
}

function setupSettingsModalListeners() {
    // Sync button
    const btnSync = document.getElementById("btn-sync-now");
    if (btnSync) {
        btnSync.addEventListener("click", () => syncFeeds());
    }

    // Settings Modal toggles
    const btnOpenSettings = document.getElementById("btn-open-settings");
    const btnCloseSettings = document.getElementById("btn-close-settings");
    const settingsModal = document.getElementById("settings-modal");

    btnOpenSettings.addEventListener("click", () => {
        closeMobileSidebar();
        renderChannelsList();
        renderTopicsList();
        renderBlockedList();
        renderPreferencesLists();
        document.getElementById("search-results-container").classList.add("hidden");
        settingsModal.classList.remove("hidden");
    });
    btnCloseSettings.addEventListener("click", () => {
        settingsModal.classList.add("hidden");
        document.getElementById("search-results-container").classList.add("hidden");
        initSmartFeed(); // Reinitialize topic queue with updated weights
        updateSubCount();
        renderSearchSuggestions();
        renderFeed();
    });

    // Close search results button
    document.getElementById("btn-close-search-results").addEventListener("click", () => {
        document.getElementById("search-results-container").classList.add("hidden");
    });

    const refreshNewsBtn = document.getElementById("btn-refresh-news");
    if (refreshNewsBtn) {
        refreshNewsBtn.addEventListener("click", () => {
            const btnText = refreshNewsBtn.querySelector(".btn-text");
            const spinner = refreshNewsBtn.querySelector(".sync-spinner");
            if (btnText) btnText.textContent = "Refreshing...";
            if (spinner) spinner.style.animation = "spin 1s linear infinite";
            refreshNewsBtn.disabled = true;
            
            renderNewsFeed().finally(() => {
                if (btnText) btnText.textContent = "Refresh News";
                if (spinner) spinner.style.animation = "none";
                refreshNewsBtn.disabled = false;
            });
        });
    }

    const btnCreatePlaylist = document.getElementById("btn-create-playlist");
    if (btnCreatePlaylist) {
        btnCreatePlaylist.addEventListener("click", () => {
            showPlaylistModal(null);
        });
    }

    const btnBackToPlaylists = document.getElementById("btn-back-to-playlists");
    if (btnBackToPlaylists) {
        btnBackToPlaylists.addEventListener("click", () => {
            renderPlaylistsView();
        });
    }
}

function setupSettingsTabListeners() {
    // Settings Tabs toggles
    document.querySelectorAll(".settings-tab-button").forEach(btn => {
        btn.addEventListener("click", (e) => {
            // Instant UI update
            document.querySelectorAll(".settings-tab-button").forEach(b => b.classList.remove("active"));
            document.querySelectorAll(".settings-tab-content").forEach(c => c.classList.remove("active"));
            e.target.classList.add("active");
            document.getElementById(e.target.dataset.tabIdentifier).classList.add("active");

            if (e.target.dataset.tabIdentifier === "tab-ontology") {
                // Defer heavy graph processing to unblock the main thread and fix poor INP
                requestAnimationFrame(() => {
                    setTimeout(() => {
                        // Run smart prune + channel similarity before rendering
                        if (state.ontologyGraph) {
                            graphSmartPrune(state.ontologyGraph);
                            graphBuildChannelSimilarity(state.ontologyGraph);
                            saveOntologyGraph();
                        }
                        renderOntologyView();
                    }, 0);
                });
            }
        });
    });

    const graphFilterWeight = document.getElementById("graph-filter-weight");
    if (graphFilterWeight) {
        graphFilterWeight.addEventListener("change", () => {
            if (document.getElementById("tab-ontology").classList.contains("active")) {
                renderOntologyView();
            }
        });
    }

    const btnPruneGraph = document.getElementById("btn-prune-graph");
    if (btnPruneGraph) {
        btnPruneGraph.addEventListener("click", () => {
            if (!confirm("Are you sure you want to force prune the knowledge graph? This removes dead nodes and edges below thresholds.")) return;
            graphPrune(state.ontologyGraph);
            state.ontologyGraph.lastPruned = Date.now();
            saveOntologyGraph();
            renderOntologyView();
            showToast("Graph successfully pruned", "success");
        });
    }

    const btnResetDiscovery = document.getElementById("btn-reset-discovery");
    if (btnResetDiscovery) {
        btnResetDiscovery.addEventListener("click", () => {
            if (!confirm("Reset the discovery topic list? Every topic that was not earned by a like, a play or a hand edit is dropped. Likes, ratings, burns and blocked channels are kept.")) return;
            const r = resetDiscoveryFeed({ keepLikes: true });
            renderTopicsList();
            renderFeed();
            showToast(`Discovery reset: ${r.after} topic(s) kept, ${r.dropped.length} dropped`, "success");
        });
    }
}

function setupChannelListeners() {
    // Add channel input
    const btnAddChannel = document.getElementById("btn-add-channel");
    const inputChannel = document.getElementById("input-channel-handle");
    
    btnAddChannel.addEventListener("click", async () => {
        const query = inputChannel.value.trim();
        if (!query) return;
        
        btnAddChannel.disabled = true;
        btnAddChannel.textContent = "Searching...";
        
        try {
            await resolveAndAddChannel(query);
            inputChannel.value = "";
            renderChannelsList();
        } catch (err) {
            alert(err.message);
        } finally {
            btnAddChannel.disabled = false;
            btnAddChannel.textContent = "Add Channel";
        }
    });

    // Clear all channels
    document.getElementById("btn-clear-channels").addEventListener("click", () => {
        if (confirm("Are you sure you want to remove all subscribed channels?")) {
            state.channels = [];
            saveChannels();
            renderChannelsList();
        }
    });

    // Drag and Drop OPML
    const dropZone = document.getElementById("opml-drop-zone");
    const fileInput = document.getElementById("input-opml-file");

    dropZone.addEventListener("click", () => fileInput.click());
    
    dropZone.addEventListener("dragover", (e) => {
        e.preventDefault();
        dropZone.classList.add("dragover");
    });
    
    dropZone.addEventListener("dragleave", () => dropZone.classList.remove("dragover"));
    
    dropZone.addEventListener("drop", (e) => {
        e.preventDefault();
        dropZone.classList.remove("dragover");
        if (e.dataTransfer.files.length) {
            handleOPMLFile(e.dataTransfer.files[0]);
        }
    });

    fileInput.addEventListener("change", (e) => {
        if (e.target.files.length) {
            handleOPMLFile(e.target.files[0]);
        }
    });
}

function setupTopicPrefListeners() {
    // LLM Topic Preferences
    document.getElementById("btn-add-liked-topic").addEventListener("click", () => {
        const phrase = document.getElementById("input-liked-topic").value.trim().toLowerCase();
        if (phrase && !state.likedTopics.includes(phrase)) {
            state.likedTopics.push(phrase);
            saveLikedTopics();
            document.getElementById("input-liked-topic").value = "";
            renderPreferencesLists();
        }
    });

    document.getElementById("btn-add-disliked-topic").addEventListener("click", () => {
        const phrase = document.getElementById("input-disliked-topic").value.trim().toLowerCase();
        if (phrase && !state.dislikedTopics.includes(phrase)) {
            state.dislikedTopics.push(phrase);
            saveDislikedTopics();
            document.getElementById("input-disliked-topic").value = "";
            renderPreferencesLists();
        }
    });

    // Save Topic keyword
    document.getElementById("btn-save-topic").addEventListener("click", () => {
        const phrase = document.getElementById("input-topic-phrase").value.trim().toLowerCase();
        const weight = parseInt(document.getElementById("select-topic-weight").value, 10);
        
        if (!phrase) return;
        
        const existingIdx = state.topics.findIndex(t => t.phrase === phrase);
        let targetPhrase = phrase;
        if (existingIdx !== -1) {
            state.topics[existingIdx].weight = weight;
        } else {
            // A3-3: merging a lookalike keeps ONE string in the pool; a hand
            // add wins its origin over generated ones and always takes the
            // max weight.
            const dup = findNearDuplicateTopic(phrase);
            if (dup) {
                mergeNearDuplicateTopic(dup, { phrase, weight, origin: "hand" });
                promoteTopicRole(dup.phrase, "hand add");
                targetPhrase = dup.phrase;
            } else {
                state.topics.push({ phrase, weight, addedAt: Date.now(), origin: "hand", role: "core", bornRole: "core" });
            }
        }
        
        saveTopics();
        document.getElementById("input-topic-phrase").value = "";
        renderTopicsList();
        
        // If a positive topic was added, seed the smart feed pipeline
        if (weight > 0) {
            if (isTooBroadTopic(targetPhrase) && typeof showToast === "function") {
                showToast(`Added "${targetPhrase}" — tip: pair broad topics with an era or subcategory (e.g. "70's music videos") for sharper results.`, "info");
            }
            if (!state.smartFeedTopicsQueue.includes(targetPhrase)) {
                state.smartFeedTopicsQueue.push(targetPhrase);
            }
            // Kick the preloader + brainstormer if this is among the first topics
            fillSmartFeedPreloadBuffer();
            generateBrainstormTopics(true, 1);
        }
    });

    // Block channel input
    const btnBlockChannel = document.getElementById("btn-block-channel");
    const inputBlockChannel = document.getElementById("input-block-channel");
    
    btnBlockChannel.addEventListener("click", () => {
        const query = inputBlockChannel.value.trim();
        if (!query) return;
        
        const isId = /^UC[A-Za-z0-9_-]{22}$/.test(query);
        const name = isId ? "Channel ID: " + query : query;
        const id = isId ? query : "";
        
        if (!state.blockedChannels.some(bc => (id && bc.id === id) || (!id && bc.name.toLowerCase() === query.toLowerCase()))) {
            state.blockedChannels.push({ name, id });
            saveBlocked();
            recordChannelNegative(name, id, "block", []);
            renderBlockedList();
            inputBlockChannel.value = "";
        } else {
            alert("Channel is already blocked!");
        }
    });

    // Clear blocked channels
    document.getElementById("btn-clear-blocked").addEventListener("click", () => {
        if (confirm("Are you sure you want to clear the blocklist?")) {
            state.blockedChannels.forEach(tombstoneBlockedChannel);
            state.blockedChannels = [];
            saveBlocked();
            renderBlockedList();
        }
    });

    // Export/Import settings JSON
    document.getElementById("btn-export-settings").addEventListener("click", exportSettings);
    
    const restoreInput = document.getElementById("input-restore-json");
    restoreInput.addEventListener("change", (e) => {
        if (e.target.files.length) {
            importSettings(e.target.files[0]);
        }
    });
}

function setupSettingsToggleListeners() {
    // Close Inline Player — bound dynamically when player is created by playVideo()

    // Global settings toggles
    const googleApiToggle = document.getElementById("toggle-use-google-api-search");
    if (googleApiToggle) {
        googleApiToggle.addEventListener("change", (e) => {
            state.settings.useGoogleApiSearch = e.target.checked;
            saveSettings();
        });
    }
    document.getElementById("toggle-use-ytdlp").addEventListener("change", (e) => {
        state.settings.useYtdlp = e.target.checked;
        saveSettings();
    });
    document.getElementById("toggle-mute-shorts").addEventListener("change", (e) => {
        state.settings.muteShorts = e.target.checked;
        saveSettings();
        renderFeed();
    });
    const groundingToggleEl = document.getElementById("toggle-grounding");
    if (groundingToggleEl) {
        groundingToggleEl.addEventListener("change", (e) => {
            state.settings.groundingEnabled = e.target.checked;
            saveSettings();
            if (e.target.checked) scheduleGrounding(2000);
        });
    }
    const statsToggleEl = document.getElementById("toggle-stats-prompt");
    if (statsToggleEl) {
        statsToggleEl.addEventListener("change", (e) => {
            state.settings.statsPromptEnabled = e.target.checked;
            saveSettings();
            showToast(e.target.checked
                ? "Prompts will use your measured outcomes"
                : "Prompts back to the flat context - compare with wgPromptAB()", "info");
        });
    }
    const directStreamToggleEl = document.getElementById("toggle-prefer-direct-stream");
    if (directStreamToggleEl) {
        directStreamToggleEl.addEventListener("change", (e) => {
            state.settings.preferDirectStream = e.target.checked;
            saveSettings();
            showToast(e.target.checked
                ? "Player will try direct stream proxy first"
                : "Player will use fast YouTube adaptive embed first", "info");
        });
    }
    const selectLlmModel = document.getElementById("select-llm-model");
    if (selectLlmModel) {
        selectLlmModel.addEventListener("change", (e) => {
            state.settings.llmModel = e.target.value;
            saveSettings();
        });
    }
    const btnRefreshModels = document.getElementById("btn-refresh-models");
    if (btnRefreshModels) {
        btnRefreshModels.addEventListener("click", () => {
            fetchWallgardenModels();
        });
    }
    const altPlayerInput = document.getElementById("input-alt-player-instance");
    if (altPlayerInput) {
        altPlayerInput.addEventListener("input", (e) => {
            state.settings.altPlayerInstance = e.target.value.trim() || "https://yewtu.be";
            saveSettings();
        });
    }
    const weatherCityInput = document.getElementById("input-weather-city");
    if (weatherCityInput) {
        weatherCityInput.addEventListener("change", (e) => {
            state.settings.weatherCity = e.target.value.trim();
            saveSettings();
            fetchWeather();
        });
    }

    const weatherWidget = document.getElementById("weather-widget");
    if (weatherWidget) {
        weatherWidget.addEventListener("click", () => {
            const newCity = prompt("Enter a city name for weather forecast (or leave blank to use your IP location):", state.settings.weatherCity || "");
            if (newCity !== null) {
                state.settings.weatherCity = newCity.trim();
                saveSettings();
                weatherWidget.innerHTML = `<div class="weather-loading" style="font-size: 0.85rem; color: var(--text-muted); padding: 0.5rem 1rem;">Loading weather...</div>`;
                fetchWeather();
            }
        });
    }
}

function setupSearchListeners() {
    // Search input handlers
    const searchForm = document.getElementById("search-form");
    const searchInput = document.getElementById("input-search-videos");
    const clearSearchBtn = document.getElementById("btn-clear-search");

    if (searchForm && searchInput) {
        searchForm.addEventListener("submit", (e) => {
            e.preventDefault();
            const query = searchInput.value.trim();
            if (query) {
                state.discoverBatchIndex = 0;
                state.discoverMaxReached = false;
                triggerGlobalSearch(query);
            }
        });

        searchInput.addEventListener("input", (e) => {
            state.searchQuery = e.target.value.trim();
            if (state.searchQuery) {
                clearSearchBtn.classList.remove("hidden");
            } else {
                clearSearchBtn.classList.add("hidden");
                // If we were in a search view, go back to smart-feed
                if (state.currentView.startsWith("search_")) {
                    state.currentView = "smart-feed";
                    document.querySelectorAll(".nav-item").forEach(btn => {
                        if (btn.dataset.view === "smart-feed") btn.classList.add("active");
                        else btn.classList.remove("active");
                    });
                    document.getElementById("current-view-title").textContent = "Smart Feed";
                }
            }
            clearTimeout(searchDebounceTimeout);
            searchDebounceTimeout = setTimeout(() => {
                renderFeed();
            }, 250);
        });
    }

    if (clearSearchBtn) {
        clearSearchBtn.addEventListener("click", () => {
            searchInput.value = "";
            state.searchQuery = "";
            clearSearchBtn.classList.add("hidden");
            if (state.currentView.startsWith("search_")) {
                state.currentView = "smart-feed";
                document.querySelectorAll(".nav-item").forEach(btn => {
                    if (btn.dataset.view === "smart-feed") btn.classList.add("active");
                    else btn.classList.remove("active");
                });
                document.getElementById("current-view-title").textContent = "Smart Feed";
            }
            state.discoverBatchIndex = 0;
            state.discoverMaxReached = false;
            renderFeed();
        });
    }

    // Recommendation buttons
    document.querySelectorAll(".btn-add-rec").forEach(btn => {
        btn.addEventListener("click", (e) => {
            const name = e.target.dataset.name;
            const id = e.target.dataset.id;
            
            if (!state.channels.some(c => c.id === id)) {
                state.channels.push({ name, id });
                saveChannels();
                renderChannelsList();
                e.target.disabled = true;
                e.target.textContent = "Added";
                syncFeeds(); // Trigger sync for the new channel
            } else {
                alert("Channel is already subscribed!");
            }
        });
    });

    // Brainstorm More button
    const btnBrainstormMore = document.getElementById("btn-brainstorm-more");
    if (btnBrainstormMore) {
        // The explicit escape hatch. Spends anything pending in the checklist
        // first (that work is backed by real signal), and only falls back to a
        // cold brainstorm when there is nothing earned to spend.
        btnBrainstormMore.addEventListener("click", () => {
            if ((state.agentQueue || []).length) return flushAgentQueue(true);
            return generateBrainstormTopics();
        });
    }

    // Topic Search in Settings (LLM Preferences)
    const topicSearchInput = document.getElementById("input-topic-search");
    const clearTopicSearchBtn = document.getElementById("btn-clear-topic-search");
    if (topicSearchInput) {
        topicSearchInput.addEventListener("input", () => {
            const q = topicSearchInput.value.trim().toLowerCase();
            if (q) {
                clearTopicSearchBtn.classList.remove("hidden");
            } else {
                clearTopicSearchBtn.classList.add("hidden");
            }
            renderPreferencesLists(q);
        });
    }
    if (clearTopicSearchBtn) {
        clearTopicSearchBtn.addEventListener("click", () => {
            topicSearchInput.value = "";
            clearTopicSearchBtn.classList.add("hidden");
            renderPreferencesLists();
        });
    }

    // Legacy Topic Search
    const legacyTopicSearchInput = document.getElementById("input-legacy-topic-search");
    const clearLegacyTopicSearchBtn = document.getElementById("btn-clear-legacy-topic-search");
    if (legacyTopicSearchInput) {
        legacyTopicSearchInput.addEventListener("input", () => {
            const q = legacyTopicSearchInput.value.trim().toLowerCase();
            if (q) {
                clearLegacyTopicSearchBtn.classList.remove("hidden");
            } else {
                clearLegacyTopicSearchBtn.classList.add("hidden");
            }
            renderTopicsList(q);
        });
    }
    if (clearLegacyTopicSearchBtn) {
        clearLegacyTopicSearchBtn.addEventListener("click", () => {
            legacyTopicSearchInput.value = "";
            clearLegacyTopicSearchBtn.classList.add("hidden");
            renderTopicsList();
        });
    }
}

function setupHeaderAndLikedListeners() {
    // Passive, rAF-gated scroll class toggle for sticky header (no backdrop-filter blur)
    const feedSection = document.querySelector(".feed-section");
    const mainHeader = document.querySelector(".main-header");
    if (feedSection && mainHeader) {
        let headerScrollRaf = 0;
        let lastScrolled = false;
        feedSection.addEventListener("scroll", () => {
            if (headerScrollRaf) return;
            headerScrollRaf = requestAnimationFrame(() => {
                headerScrollRaf = 0;
                const scrolled = feedSection.scrollTop > 12;
                if (scrolled !== lastScrolled) {
                    lastScrolled = scrolled;
                    mainHeader.classList.toggle("is-scrolled", scrolled);
                }
            });
        }, { passive: true });
    }

    // Liked Videos controls
    const inputFilterLiked = document.getElementById("input-filter-liked");
    if (inputFilterLiked) {
        inputFilterLiked.addEventListener("input", (e) => {
            const query = e.target.value.trim().toLowerCase();
            const cards = document.querySelectorAll("#liked-videos-grid .video-card");
            cards.forEach(card => {
                const title = (card.querySelector(".video-title")?.textContent || "").toLowerCase();
                const channel = (card.querySelector(".channel-link")?.textContent || "").toLowerCase();
                if (title.includes(query) || channel.includes(query)) {
                    card.classList.remove("hidden");
                } else {
                    card.classList.add("hidden");
                }
            });
        });
    }

    const btnClearLiked = document.getElementById("btn-clear-liked-videos");
    if (btnClearLiked) {
        btnClearLiked.addEventListener("click", () => {
            if (!state.likedVideos || state.likedVideos.length === 0) {
                showToast("No liked videos to clear", "info");
                return;
            }
            if (confirm("Are you sure you want to clear all liked videos? This will also revert their weights in the ontology graph.")) {
                // Revert ontology graph weights
                if (state.ontologyGraph) {
                    state.likedVideos.forEach(video => {
                        graphProcessRating(state.ontologyGraph, {
                            ...video,
                            matchedTopics: video._matchedTopics || video.matchedTopics || []
                        }, -1);
                    });
                    saveOntologyGraph();
                }
                
                // Clear state
                state.likedVideos.forEach(v => {
                    delete state.videoRatings[v.id];
                });
                state.likedVideos = [];
                saveLikedVideos();
                saveVideoRatings();
                
                showToast("Cleared all liked videos", "success");
                renderLikedVideosView();
            }
        });
    }
}

// Render profile options inside Settings tab dropdowns
function renderProfileDropdowns() {
    const selectActive = document.getElementById("select-active-profile");
    const selectDelete = document.getElementById("select-delete-profile");
    if (!selectActive || !selectDelete) return;

    selectActive.innerHTML = "";
    selectDelete.innerHTML = "";

    state.profiles.forEach(p => {
        const optActive = document.createElement("option");
        optActive.value = p;
        optActive.textContent = p === "default" ? "Default Profile" : p;
        optActive.selected = (p === state.currentProfile);
        selectActive.appendChild(optActive);

        if (p !== "default") {
            const optDelete = document.createElement("option");
            optDelete.value = p;
            optDelete.textContent = p;
            selectDelete.appendChild(optDelete);
        }
    });
}

// Switch active profile
function switchProfile(profileName) {
    if (!state.profiles.includes(profileName)) return;
    
    debug(`[Profiles] Switching from ${state.currentProfile} to ${profileName}`);
    
    // Save current profile settings/state
    saveSettings();
    saveBlocked();
    saveChannels();
    saveTopics();
    saveLikedTopics();
    saveDislikedTopics();
    saveCache();
    saveVideoRatings();
    saveNewsRatings();
    saveLikedVideos();
    saveSearchHistory();
    saveBurnedQueries();
    savePlaylists();
    saveQueue();
    saveDiscovered();
    // Debounced saves must land under the OLD profile's keys before the switch
    flushSmartFeedSuggestionPoolSave();
    flushOntologyGraphSave();
    flushMixPersist();

    // Outstanding preload fetches belong to the outgoing profile's feed.
    endPreloadGeneration();
    // Set new current profile
    state.currentProfile = profileName;
    localStorage.setItem("wallgarden_current_profile", profileName);

    // Reset Smart Feed transient state
    state.smartFeedVideos = [];
    state.smartFeedSuggestionPool = [];
    state.smartFeedTopicsQueue = [];
    state.smartFeedUsedTopics = [];
    state.smartFeedInitialized = false;

    // Load new profile
    loadState();

    // Reload Discover view's profile-scoped categories/topics/boosts AFTER
    // state.currentProfile and loadState() have switched to the incoming profile.
    if (typeof WGDiscover !== "undefined" && WGDiscover && typeof WGDiscover.onProfileSwitch === "function") {
        WGDiscover.onProfileSwitch();
    }

    // Reset views and clear grid
    state.currentView = "smart-feed";
    state.searchQuery = "";
    const searchInput = document.getElementById("input-search-videos");
    if (searchInput) searchInput.value = "";
    
    document.querySelectorAll(".nav-item").forEach(btn => {
        if (btn.dataset.view === "smart-feed") btn.classList.add("active");
        else btn.classList.remove("active");
    });
    
    const titleEl = document.getElementById("current-view-title");
    if (titleEl) titleEl.textContent = "Smart Feed";

    // Close settings modal to show the fresh feed
    const modal = document.getElementById("settings-modal");
    if (modal) modal.classList.add("hidden");

    showToast(`Switched profile to: ${profileName === "default" ? "Default" : profileName}`, "success");
    
    // Re-render feed and trigger background preload if there are topics
    renderFeed();
    renderSearchSuggestions();
    
    if (state.topics.filter(t => t.weight > 0).length > 0) {
        initSmartFeed();
    }

    // Re-sync against the new profile's shared state (cancel any push still
    // queued from the outgoing profile's flush first).
    clearTimeout(_wgPushTimer);
    pullRemoteState();
}

// Create new profile
function createProfile(profileName) {
    profileName = profileName.trim().replace(/[^a-zA-Z0-9_\s-]/g, "");
    if (!profileName) {
        showToast("Profile name cannot be empty or contain special characters.", "danger");
        return;
    }
    
    const profileKey = profileName.toLowerCase();
    if (state.profiles.includes(profileKey)) {
        showToast(`Profile "${profileName}" already exists.`, "danger");
        return;
    }

    state.profiles.push(profileKey);
    localStorage.setItem("wallgarden_profiles", JSON.stringify(state.profiles));
    
    // Switch to new profile
    switchProfile(profileKey);
    showToast(`Created and switched to profile: ${profileName}`, "success");
}

// Delete profile
function deleteProfile(profileName) {
    if (profileName === "default") {
        showToast("Cannot delete the default profile.", "danger");
        return;
    }

    if (!confirm(`Are you sure you want to permanently delete profile "${profileName}"? This will nuke all its data.`)) {
        return;
    }
    
    // If deleting the active profile, switch to default first
    if (profileName === state.currentProfile) {
        switchProfile("default");
    }

    // Remove from profiles list
    state.profiles = state.profiles.filter(p => p !== profileName);
    localStorage.setItem("wallgarden_profiles", JSON.stringify(state.profiles));

    // Remove all associated keys from localStorage
    const keysToRemove = [
        "channels", "topics", "blocked_channels", "cache", "settings",
        "search_history", "brainstorm_topics", "video_ratings",
        "discovered_channels", "smart_feed_pool", "liked_topics",
        "disliked_topics", "burned_queries", "playlists", "liked_videos",
        "news_ratings", "queue", "ontology_graph",
        "mined_videos", "taste_profile", "grounding_verdicts", "pool_version",
        "channel_profiles", "channel_negatives", "blocked_channel_tombstones",
        "topic_probe_seq", "topic_probe_log", "topic_probe_last_resort_at", "reset_at",
        "topic_signals", "feed_mix", "topic_purge_version", "topic_purge_log",
        "fast_fan_cache",
        "wg_discover_topics_v1", "wg_discover_custom_cats_v1", "wg_discover_boosted_v1"
    ];
    keysToRemove.forEach(k => {
        localStorage.removeItem(`wallgarden_${profileName}_${k}`);
    });

    renderProfileDropdowns();
    showToast(`Deleted profile "${profileName}"`, "info");
}

// Setup Profiles Event Listeners
function setupProfilesUI() {
    const btnSwitch = document.getElementById("btn-switch-profile");
    const btnCreate = document.getElementById("btn-create-profile");
    const btnDelete = document.getElementById("btn-delete-profile");
    const selectActive = document.getElementById("select-active-profile");
    const selectDelete = document.getElementById("select-delete-profile");
    const inputNew = document.getElementById("input-new-profile-name");

    if (btnSwitch) {
        btnSwitch.addEventListener("click", () => {
            if (selectActive) switchProfile(selectActive.value);
        });
    }

    if (btnCreate) {
        btnCreate.addEventListener("click", () => {
            if (inputNew) {
                const name = inputNew.value;
                createProfile(name);
                inputNew.value = "";
            }
        });
    }

    if (btnDelete) {
        btnDelete.addEventListener("click", () => {
            if (selectDelete) deleteProfile(selectDelete.value);
        });
    }
}

// Add/Resolve YouTube Channel via Nginx proxy / scraping
async function resolveAndAddChannel(query) {
    let channelId = "";
    let channelName = "";

    // Case 0: Reddit Subreddit
    if (query.startsWith("r/") || query.startsWith("reddit.com/r/") || query.startsWith("https://www.reddit.com/r/")) {
        const match = query.match(/r\/([a-zA-Z0-9_]+)/);
        if (match && match[1]) {
            const subreddit = match[1].toLowerCase();
            channelId = `reddit:r/${subreddit}`;
            channelName = `r/${subreddit}`;
            
            if (state.channels.some(c => c.id === channelId)) {
                throw new Error("Subreddit is already in your subscription list!");
            }
            state.channels.push({ name: channelName, id: channelId });
            saveChannels();
            syncFeeds();
            return;
        }
    }

    // Case 1: UC... style direct Channel ID
    if (/^UC[A-Za-z0-9_-]{22}$/.test(query)) {
        channelId = query;
        channelName = query.substring(0, 10) + "..."; // Placeholder name, will be fetched in sync
        
        if (state.channels.some(c => c.id === channelId)) {
            throw new Error("Channel is already in your subscription list!");
        }
        state.channels.push({ name: channelName, id: channelId });
        saveChannels();
        syncFeeds(); // Trigger sync for the new channel
    } 
    // Case 2: Handle style, e.g. @fireship
    else if (query.startsWith("@")) {
        const cleanHandle = query.substring(1);
        const resolveUrl = `/youtube/@${cleanHandle}`; // General proxy endpoint
        
        try {
            const resp = await fetch(resolveUrl);
            if (!resp.ok) throw new Error("Could not reach YouTube to resolve handle");
            const text = await resp.text();
            
            const canonicalId = canonicalChannelIdFromHtml(text);
            if (canonicalId) {
                channelId = canonicalId;
                const titleMatch = text.match(/<title>(.*?) - YouTube<\/title>/);
                channelName = titleMatch ? titleMatch[1] : query;
            } else {
                throw new Error("Unable to locate channel ID on YouTube page. Make sure the handle is correct.");
            }
        } catch (err) {
            console.error("Resolve error:", err);
            throw new Error("Failed resolving handle: " + err.message);
        }

        if (state.channels.some(c => c.id === channelId)) {
            throw new Error("Channel is already in your subscription list!");
        }
        state.channels.push({ name: channelName, id: channelId });
        saveChannels();
        syncFeeds(); // Trigger sync for the new channel
    } 
    // Case 3: Fuzzy Search
    else {
        try {
            const channels = await searchChannelsOnYouTube(query);
            renderFuzzySearchResults(channels);
        } catch (err) {
            console.error("Search error:", err);
            throw new Error("Search failed: " + err.message);
        }
    }
}

// Pull the ytInitialData JSON blob out of a YouTube HTML page by scanning its
// <script> tags (search results). Returns null when no script carries a
// parseable blob.
function parseYtInitialDataFromScripts(htmlText) {
    const doc = new DOMParser().parseFromString(htmlText, "text/html");
    for (const script of doc.querySelectorAll("script")) {
        if (!script.textContent.includes("ytInitialData")) continue;
        const text = script.textContent;
        const startIndex = text.indexOf("ytInitialData =");
        if (startIndex === -1) continue;
        const jsonStart = text.indexOf("{", startIndex);
        if (jsonStart === -1) continue;
        let jsonText = text.substring(jsonStart);
        const endIndex = jsonText.lastIndexOf("}");
        if (endIndex !== -1) {
            jsonText = jsonText.substring(0, endIndex + 1);
        }
        try {
            return JSON.parse(jsonText);
        } catch (e) {
            console.error("JSON parse error in ytInitialData", e);
        }
    }
    return null;
}

// Regex variant for channel pages: the first `ytInitialData = {...};` match,
// parsed (throws on malformed JSON); null when the page has none.
function parseYtInitialDataByRegex(html) {
    const match = html.match(/ytInitialData\s*=\s*({.+?});/);
    return match ? JSON.parse(match[1]) : null;
}

const CANONICAL_CHANNEL_LINK_RE = /<link rel="canonical" href="https:\/\/www\.youtube\.com\/channel\/(UC[A-Za-z0-9_-]{22})"/;

/** The UC… id from a channel page's canonical link, or null. */
function canonicalChannelIdFromHtml(html) {
    const match = html.match(CANONICAL_CHANNEL_LINK_RE);
    return match && match[1] ? match[1] : null;
}

/** Resolve "@handle" to its UC… channel id via the proxy; "" when unresolved. */
async function fetchChannelIdForHandle(handle) {
    const resp = await fetch(`/youtube/@${handle.substring(1)}`);
    if (!resp.ok) return "";
    return canonicalChannelIdFromHtml(await resp.text()) || "";
}

// Scrape YouTube search results for channels using the Nginx proxy
async function searchChannelsOnYouTube(query) {
    const url = `/youtube/results?search_query=${encodeURIComponent(query)}`;
    const resp = await fetch(url);
    if (!resp.ok) throw new Error("Search request failed.");
    const htmlText = await resp.text();

    const ytData = parseYtInitialDataFromScripts(htmlText);

    if (!ytData) {
        throw new Error("Could not parse search data from YouTube.");
    }

    const channels = [];
    const seenIds = new Set();

    try {
        const contents = ytData.contents?.twoColumnSearchResultsRenderer?.primaryContents?.sectionListRenderer?.contents || [];
        for (const sec of contents) {
            const items = sec.itemSectionRenderer?.contents || [];
            for (const item of items) {
                // Direct Channel Renderer
                if (item.channelRenderer) {
                    const cr = item.channelRenderer;
                    const chId = cr.channelId;
                    if (chId && !seenIds.has(chId)) {
                        seenIds.add(chId);
                        const title = cr.title?.simpleText || cr.title?.runs?.[0]?.text || "Unknown Channel";
                        const handle = cr.navigationEndpoint?.browseEndpoint?.canonicalBaseUrl || "";
                        const subCount = cr.subscriberCountText?.simpleText || cr.videoCountText?.simpleText || "";
                        channels.push({ id: chId, name: title, handle: handle, subCount: subCount });
                    }
                }
                // Extract owner from Video Renderer
                if (item.videoRenderer) {
                    const vr = item.videoRenderer;
                    const run = vr.ownerText?.runs?.[0];
                    const chId = run?.navigationEndpoint?.browseEndpoint?.browseId;
                    if (chId && !seenIds.has(chId)) {
                        seenIds.add(chId);
                        const title = run.text || "Unknown Channel";
                        const handle = run.navigationEndpoint?.browseEndpoint?.canonicalBaseUrl || "";
                        channels.push({ id: chId, name: title, handle: handle, subCount: "From Video Search" });
                    }
                }
            }
        }
    } catch (e) {
        console.error("Error traversing search JSON", e);
    }

    return channels;
}

// Render search results inline
function renderFuzzySearchResults(channels) {
    const container = document.getElementById("search-results-container");
    const resultsListEl = document.getElementById("search-results-list");
    resultsListEl.innerHTML = "";

    if (channels.length === 0) {
        resultsListEl.innerHTML = `<div class="input-hint" style="padding: 1rem 0;">No matching channels found. Try typing a more specific name.</div>`;
        container.classList.remove("hidden");
        return;
    }

    channels.forEach(ch => {
        const row = document.createElement("div");
        row.className = "search-result-row";

        const isSubscribed = state.channels.some(c => c.id === ch.id);
        const metaText = `${ch.handle ? ch.handle : ch.id}${ch.subCount ? ' • ' + ch.subCount : ''}`;

        row.innerHTML = `
            <div class="search-result-info">
                <span class="search-result-name">${escapeHTML(ch.name)}</span>
                <span class="search-result-meta">${escapeHTML(metaText)}</span>
            </div>
            <button class="btn-add-search-result" data-id="${ch.id}" data-name="${escapeHTML(ch.name)}" ${isSubscribed ? 'disabled' : ''}>
                ${isSubscribed ? 'Added' : 'Subscribe'}
            </button>
        `;

        const btn = row.querySelector(".btn-add-search-result");
        btn.addEventListener("click", () => {
            if (state.channels.some(c => c.id === ch.id)) return;
            state.channels.push({ name: ch.name, id: ch.id });
            saveChannels();
            renderChannelsList();
            btn.disabled = true;
            btn.textContent = "Added";
            syncFeeds(); // Trigger sync for the new channel
        });

        resultsListEl.appendChild(row);
    });

    container.classList.remove("hidden");
}

let isSyncingFeeds = false;

/** syncFeeds' scraper-service (yt-dlp) path for one channel, at the lowest
 *  scraper priority (2): channel sync used to bypass the gate and fill the
 *  scraper's 3 workers before the cold topic fan. The 120 s timeout (time to
 *  fetch the whole channel) starts once the slot is granted, not while queued. */
function collectChannelUploads(channelId) {
    return withScraperSlot(2, async () => {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 120000);
        try {
            const response = await postScraperCollect({
                source: "youtube",
                channels: [channelId],
                limit: 10,
                days_back: 0,
                require_transcript: false,
                sort: "date"
            }, controller.signal);
            return { response, collectResult: response.ok ? await response.json() : null };
        } finally {
            clearTimeout(timeoutId);
        }
    });
}

// Fetch Feeds in parallel via Nginx proxy and parse XML
async function syncFeeds() {
    if (isSyncingFeeds) {
        debug("syncFeeds is already running. Skipping concurrent request.");
        return;
    }
    if (state.channels.length === 0) {
        updateStatusText("No channels to sync.");
        return;
    }
    isSyncingFeeds = true;

    // Clear session topic search cache on sync to fetch fresh results next time, but preserve currently loading ones
    for (const key in sessionTopicSearchCache) {
        if (!topicSearchLoading[key]) {
            delete sessionTopicSearchCache[key];
        }
    }

    const btnSync = document.getElementById("btn-sync-now");
    if (btnSync) btnSync.classList.add("spinning");
    updateStatusText("Syncing RSS Feeds...");
    
    let activeSyncs = 0;
    const maxConcurrency = 4;
    const channelsToSync = [...state.channels];
    const results = {};
    
    // Dynamic parallel chunks worker
    const worker = async () => {
        while (channelsToSync.length > 0) {
            const channel = channelsToSync.shift();
            let videos = [];
            let success = false;

            // Check if it's a Reddit feed
            if (channel.id.startsWith("reddit:")) {
                try {
                    const subreddit = channel.id.split(":")[1].replace("r/", "");
                    const controller = new AbortController();
                    const timeoutId = setTimeout(() => controller.abort(), 8000);
                    const response = await fetch(`/reddit/r/${subreddit}/hot/.rss`, { signal: controller.signal });
                    clearTimeout(timeoutId);
                    if (response.ok) {
                        const xmlText = await response.text();
                        const parser = new DOMParser();
                        const xmlDoc = parser.parseFromString(xmlText, "text/xml");
                        
                        const entries = xmlDoc.querySelectorAll("entry");
                        entries.forEach(entry => {
                            const title = entry.querySelector("title")?.textContent || "";
                            const content = entry.querySelector("content")?.textContent || entry.querySelector("summary")?.textContent || "";
                            const publishedStr = entry.querySelector("published")?.textContent;
                            const published = publishedStr ? Date.parse(publishedStr) : null;
                            
                            const ytMatch = content.match(/href="https:\/\/(?:www\.)?youtube\.com\/watch\?v=([^"&?]+)/) || 
                                            content.match(/href="https:\/\/youtu\.be\/([^"&?]+)/);
                            
                            if (ytMatch && ytMatch[1]) {
                                videos.push({
                                    id: ytMatch[1],
                                    title: title,
                                    channelName: channel.name,
                                    channelId: channel.id,
                                    published: published,
                                    description: content || ""
                                });
                            }
                        });
                        success = true;
                    }
                } catch (err) {
                    console.error(`Reddit sync failed for ${channel.name}:`, err);
                }
            }
            // Try RSS first if useYtdlp setting is not active
            else if (!state.settings.useYtdlp) {
                try {
                    const controller = new AbortController();
                    const timeoutId = setTimeout(() => controller.abort(), 8000);
                    const response = await fetch(`/youtube-feed/?channel_id=${channel.id}`, { signal: controller.signal });
                    clearTimeout(timeoutId);
                    if (response.ok) {
                        const xmlText = await response.text();
                        const parser = new DOMParser();
                        const xmlDoc = parser.parseFromString(xmlText, "text/xml");
                        
                        const feedTitle = xmlDoc.querySelector("feed > title")?.textContent;
                        if (feedTitle && channel.name.includes("...")) {
                            channel.name = feedTitle;
                        }

                        const entries = xmlDoc.querySelectorAll("feed > entry");
                        entries.forEach(entry => {
                            const videoId = entry.querySelector("videoId")?.textContent || 
                                            entry.querySelector("id")?.textContent?.split(":")[2];
                            const title = entry.querySelector("title")?.textContent || "";
                            const publishedStr = entry.querySelector("published")?.textContent || 
                                                 entry.querySelector("updated")?.textContent || null;
                            const published = publishedStr ? Date.parse(publishedStr) : null;
                            
                            const mediaGroup = entry.getElementsByTagName("media:group")[0];
                            const description = mediaGroup ? mediaGroup.getElementsByTagName("media:description")[0]?.textContent : "";
                                                 
                            if (videoId && title) {
                                videos.push({
                                    id: videoId,
                                    title: title,
                                    channelName: feedTitle || channel.name,
                                    channelId: channel.id,
                                    published: published,
                                    description: description || ""
                                });
                            }
                        });
                        success = true;
                    }
                } catch (rssErr) {
                    console.warn(`RSS feed sync failed for channel ${channel.name}, falling back to scraper-service:`, rssErr);
                }
            }

            // Fallback to Scraper Service (yt-dlp) if RSS failed or useYtdlp is true
            if (!success && !channel.id.startsWith("reddit:")) {
                try {
                    debug(`Syncing channel ${channel.name} (${channel.id}) via scraper-service...`);
                    const { response, collectResult } = await collectChannelUploads(channel.id);
                    if (response.ok) {
                        if (collectResult && Array.isArray(collectResult.items)) {
                            collectResult.items.forEach(item => {
                                videos.push({
                                    id: item.video_id,
                                    title: item.title,
                                    channelName: item.channel || channel.name,
                                    channelId: channel.id,
                                    published: item.published_at ? Date.parse(item.published_at) : null,
                                    description: item.description || ""
                                });
                            });
                            
                            if (collectResult.items.length > 0 && collectResult.items[0].channel && channel.name.includes("...")) {
                                channel.name = collectResult.items[0].channel;
                            }
                            success = true;
                        }
                    } else {
                        console.warn(`Scraper-service returned status ${response.status} for ${channel.name}`);
                    }
                } catch (scraperErr) {
                    console.error(`Scraper sync failed for ${channel.name}:`, scraperErr);
                }
            }

            if (success) {
                const existing = state.cache.videos[channel.id] || [];
                const merged = [...videos];
                existing.forEach(ev => {
                    if (!merged.some(nv => nv.id === ev.id)) {
                        merged.push(ev);
                    }
                });
                // Sort by publication date (descending)
                merged.sort((a, b) => (b.published || 0) - (a.published || 0));
                results[channel.id] = merged.slice(0, 50);
            } else {
                console.warn(`All sync methods failed for channel ${channel.name}. Retaining cache.`);
                if (state.cache.videos[channel.id]) {
                    results[channel.id] = state.cache.videos[channel.id];
                }
            }
        }
    };
    
    try {
        const workers = Array(Math.min(maxConcurrency, channelsToSync.length))
            .fill(null)
            .map(() => worker());
            
        await Promise.all(workers);
        
        state.cache.videos = results;
        
        // Auto-suppress channels the graph has learned to avoid
        if (state.ontologyGraph) {
            const graphBlocked = graphGetDislikedChannels(state.ontologyGraph, -6);
            const autoBlockedNames = [];
            graphBlocked.forEach(gc => {
                // gc.id is the channel NAME: graphGetDislikedChannels returns
                // n.label, and every label is overwritten with the human name
                // at upsert. Writing it into `id` as well made auto-blocks
                // match NOTHING — the id compare failed against real UC… ids
                // and the truthy id disabled the old name path. Name-only,
                // matched by equality in isChannelBlocked.
                const already = state.blockedChannels.some(bc =>
                    (bc.name || "").toLowerCase() === String(gc.id).toLowerCase());
                if (!already) {
                    debug(`[Ontology] Auto-suppressing channel ${gc.id} (graph weight: ${gc.weight})`);
                    state.blockedChannels.push({ name: gc.id, id: "", autoBlocked: true });
                    autoBlockedNames.push(String(gc.id));
                }
            });
            saveBlocked();
            autoBlockedNames.forEach(name => recordChannelNegative(name, "", "block", []));
        }

        state.cache.lastSync = Date.now();
        saveCache();
        saveChannels(); // Updates names if they changed
        
        updateStatusText("Synced successfully just now");
        
        renderFeed();
    } catch (err) {
        console.error("Error during syncFeeds:", err);
        updateStatusText("Sync failed");
    } finally {
        isSyncingFeeds = false;
        const btnSync = document.getElementById("btn-sync-now");
        if (btnSync) btnSync.classList.remove("spinning");
    }
}

// Compute custom interest score for a video
/**
 * A dislike now reaches the pool it used to bounce off.
 *
 * Pool entries persisted with a memoized `_score`, and getScoreAndMatches
 * returns the cached value — so the -15 dislikedTopics penalty and the -50
 * user-disliked penalty never applied to anything already queued: up to 1000
 * videos frozen at fetch-time scores for as long as 14 days. Evicting the
 * disliked video's topic- and channel-mates is the direct fix; dropping the
 * frozen scores is the one that makes every remaining entry re-judge itself.
 *
 * Returns the number of evicted entries.
 */
function evictPoolForDislike(topic, channelName) {
    const dislikedTopic = (topic || "").trim().toLowerCase();
    const dislikedChannel = (channelName || "").toLowerCase();
    if (!dislikedTopic && !dislikedChannel) return 0;

    const before = (state.smartFeedSuggestionPool || []).length;
    state.smartFeedSuggestionPool = (state.smartFeedSuggestionPool || []).filter(pv => {
        const pvTopic = (pv.discoveryTopic || pv._topic || pv.topic || "").trim().toLowerCase();
        const pvChannel = (pv.channelName || "").toLowerCase();
        if (dislikedTopic && pvTopic === dislikedTopic) return false;
        if (dislikedChannel && pvChannel === dislikedChannel) return false;
        return true;
    });
    const evicted = before - state.smartFeedSuggestionPool.length;
    if (evicted) {
        debug(`[Learn] Dislike evicted ${evicted} pool entr(ies) sharing topic/channel`);
        saveSmartFeedSuggestionPool();
    }
    invalidateScoreCache();
    return evicted;
}

function invalidateScoreCache() {
    debug("[Performance] Invalidating video score cache...");
    Object.values(state.cache.videos).forEach(channelVideos => {
        channelVideos.forEach(v => {
            delete v._score;
            delete v._matchedTopics;
        });
    });
    if (state.smartFeedVideos) {
        state.smartFeedVideos.forEach(v => {
            delete v._score;
            delete v._matchedTopics;
        });
    }
    // The pool was the blind spot: the one collection that OUTLIVES the
    // session kept its stale scores through every invalidation.
    if (state.smartFeedSuggestionPool) {
        state.smartFeedSuggestionPool.forEach(v => {
            delete v._score;
            delete v._matchedTopics;
        });
    }
}

// ── Discovery ranking (pure helpers) ─────────────────────────
// Parsers for YouTube's human-readable renderer strings, used by the
// /youtube/results HTML fallback so those videos aren't signal-blind.
function parseYtViewsText(text) {
    if (!text) return null;
    return parseAbbreviatedCount(text);
}

// "1,234" / "52.3K" / "1.2M views" -> integer; null when no number is present.
function parseAbbreviatedCount(text) {
    const m = String(text).replace(/,/g, "").match(/([\d.]+)\s*([kmb])?/i);
    if (!m) return null;
    const n = parseFloat(m[1]);
    if (isNaN(n)) return null;
    const multiplier = { k: 1e3, m: 1e6, b: 1e9 }[(m[2] || "").toLowerCase()] || 1;
    return Math.round(n * multiplier);
}

function parseYtDurationText(text) {
    if (!text) return null;
    const parts = String(text).trim().split(":").map(p => parseInt(p, 10));
    if (parts.some(isNaN)) return null;
    return parts.reduce((acc, p) => acc * 60 + p, 0);
}

function parseYtAgeText(text) {
    if (!text) return null;
    const m = String(text).match(/(\d+)\s*(year|month|week|day|hour|minute)/i);
    if (!m) return null;
    const n = parseInt(m[1], 10);
    const unitMs = {
        minute: 60e3, hour: 3600e3, day: 86400e3,
        week: 7 * 86400e3, month: 30 * 86400e3, year: 365 * 86400e3
    }[m[2].toLowerCase()];
    return unitMs ? Date.now() - n * unitMs : null;
}

// Map of channelName(lower) -> like count, from the timestamped rating log.
// Discovery videos carry an empty channelId, so name is the only join key.
/**
 * Is this channel blocked? One predicate for all seven former copy-paste
 * sites. Two deliberate changes from the old inline idiom:
 * - Name matching is EQUALITY, not includes(): a blocked channel called
 *   "Tech" used to hide every channel with "tech" anywhere in its name.
 * - A block that has an id also matches by NAME when the video carries no id
 *   (HTML-fallback discovery) — the old `!bc.id` guard silently disabled the
 *   name path the moment an id was recorded, which is what made auto-blocked
 *   entries (written with id === name) match nothing at all.
 */
function isChannelBlocked(channelId, channelName) {
    const nameLower = (channelName || "").toLowerCase();
    return (state.blockedChannels || []).some(bc => {
        if (bc.id && channelId && bc.id === channelId) return true;
        if (bc.name && nameLower && (!bc.id || !channelId)) {
            return nameLower === bc.name.toLowerCase();
        }
        return false;
    });
}

let _likedChannelCache = null;
function getLikedChannelAffinity() {
    if (_likedChannelCache) return _likedChannelCache;
    const map = new Map();
    Object.values(state.ratingStates || {}).forEach(st => {
        if (!st || st.r !== 5 || !st.v || !st.v.channelName) return;
        const key = st.v.channelName.toLowerCase();
        if (key === "youtube curation") return; // sync placeholder, not a channel
        map.set(key, (map.get(key) || 0) + 1);
    });
    _likedChannelCache = map;
    return map;
}
// The channel-quality map reads the same likes, so it dies with them; B5
// stats refresh invalidates it too.
function invalidateLikedChannelCache() { _likedChannelCache = null; _channelQualityCache = null; }

// ── Finance-trust channel layer (Option B) ────────────────────────────
// A channel earns finance trust only from the user's own likes on it: a
// liked video counts as a finance like when its mined topics hit
// FINANCE_LEXICON (Option A's lexicon). trust = min(1, financeLikes / 2);
// a channel with no finance like is 0. Keyed by channelId (name alias for
// name-only rows) and rebuilt only when the like/mined-topic inputs change,
// never per candidate.
const FINANCE_Q_BONUS = 0.10;
const FINANCE_SUPPLY_MAX_CHANNELS = 5;
const FINANCE_CHANNEL_SHOWN_CAP_7D = 3;
const FINANCE_TRUST_LIKES_FOR_MAX = 2;
let _channelFinanceTrustCache = null;
let _channelFinanceTrustSig = "";

/** Cheap fingerprint of the inputs financeTrust depends on. */
function financeTrustSignature() {
    const likes = [];
    Object.keys(state.ratingStates || {}).forEach(id => {
        const st = state.ratingStates[id];
        if (!st || st.r !== 5 || !st.v) return;
        likes.push(`${id}:${st.v.channelId || ""}:${st.v.channelName || ""}`);
    });
    likes.sort();
    const mined = [];
    Object.keys(state.minedVideos || {}).forEach(id => {
        const rec = state.minedVideos[id];
        mined.push(`${id}:${((rec && rec.topics) || []).join(",")}`);
    });
    mined.sort();
    return `${likes.join("|")}#${mined.join("|")}`;
}

/** Map channelId/name -> { financeLikes, financeTrust }. */
function buildChannelFinanceTrust() {
    const sig = financeTrustSignature();
    if (_channelFinanceTrustCache && sig === _channelFinanceTrustSig) return _channelFinanceTrustCache;
    const map = new Map();
    try {
        const byKey = {};
        Object.keys(state.ratingStates || {}).forEach(id => {
            const st = state.ratingStates[id];
            if (!st || st.r !== 5 || !st.v) return;
            const cid = st.v.channelId || "";
            const nm = (st.v.channelName || "").toLowerCase();
            const key = cid || nm;
            if (!key) return;
            const topics = ((state.minedVideos || {})[id] || {}).topics || [];
            if (!topics.some(t => isFinanceText(t))) return;
            const rec = byKey[key] || { channelId: cid, name: nm, financeLikes: 0, financeTrust: 0 };
            rec.financeLikes += 1;
            if (cid && !rec.channelId) rec.channelId = cid;
            if (nm && !rec.name) rec.name = nm;
            byKey[key] = rec;
        });
        Object.keys(byKey).forEach(key => {
            const rec = byKey[key];
            rec.financeTrust = Math.min(1, rec.financeLikes / FINANCE_TRUST_LIKES_FOR_MAX);
            map.set(key, rec);
            if (rec.channelId && !map.has(rec.channelId)) map.set(rec.channelId, rec);
            if (rec.name && !map.has(rec.name)) map.set(rec.name, rec);
        });
    } catch (err) {
        console.warn("[Finance Trust] build failed:", err && err.message);
    }
    _channelFinanceTrustCache = map;
    _channelFinanceTrustSig = sig;
    return map;
}

/** 0..1 finance trust for a channel, read from the cached map (O(1)). */
function financeTrustForChannel(channelId, channelName, trustMap) {
    const map = trustMap || buildChannelFinanceTrust();
    const nm = (channelName || "").toLowerCase();
    const rec = (channelId && map.get(channelId)) || (nm && map.get(nm)) || null;
    return rec ? rec.financeTrust : 0;
}

// ── Channel quality (plan §5 B1) ──────────────────────────────────────
// There was no channel-level signal anywhere in discovery: authority was
// per-video and the only channel gate was the <100-view spam floor. This map
// aggregates what the ledger already knows per channel:
//   likes/dislikes  <- ratingStates (r === 5 / r <= 1; 2-4 ignored for both)
//   impressions     <- feedMix.shown rows (per channel)
//   plays           <- shown rows that later appear in watched/watchedHistory
//   medianViews     <- the channel's videos in the rendered pool
//   subs/verified   <- state.channelStats (B5), folded as a capped bonus
// Keyed by BOTH channelId and lowercased name (a record with both is one
// entry registered under two keys), so any lookup key finds its channel.
let _channelQualityCache = null;

function medianOf(nums) {
    const sorted = (nums || []).filter(n => Number.isFinite(n)).sort((a, b) => a - b);
    if (!sorted.length) return 0;
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * Refresh rec.financeTrust + the finance term of q on an existing quality
 * map. Called only on a cache hit; the trust map itself is signature-gated,
 * so a like/mined-topic change is the only thing that can move these values.
 */
function refreshChannelQualityFinance(map) {
    const trustMap = buildChannelFinanceTrust();
    map.forEach(rec => {
        const ft = financeTrustForChannel(rec.channelId, rec.name, trustMap);
        if (ft === rec.financeTrust) return;
        rec.financeTrust = ft;
        rec.q = Math.max(-1, Math.min(1, rec.baseQ +
            0.15 * (rec.subs >= 1e5 ? 1 : 0) + 0.05 * (rec.verified ? 1 : 0) +
            FINANCE_Q_BONUS * ft));
    });
}

function buildChannelQuality() {
    if (_channelQualityCache) {
        refreshChannelQualityFinance(_channelQualityCache);
        return _channelQualityCache;
    }
    const map = new Map();
    try {
        const now = Date.now();
        const ensure = (channelId, name) => {
            const cid = channelId || "";
            const nm = (name || "").toLowerCase();
            const primaryKey = cid || nm;
            if (!primaryKey) return null;
            // Look up by BOTH keys first: a channel may have entered the map
            // under only its name (name-only rows) or only its id.
            let rec = (cid && map.get(cid)) || (nm && map.get(nm)) || null;
            if (!rec) {
                rec = { channelId: cid, name: nm, likes: 0, dislikes: 0,
                        plays: 0, impressions: 0, viewCounts: [],
                        subs: null, verified: false, medianViews: 0,
                        unengagedImpressions: 0, baseQ: 0, financeTrust: 0, q: 0 };
                map.set(primaryKey, rec);
                if (cid && nm && !map.has(nm)) map.set(nm, rec);
            }
            if (cid && !rec.channelId) rec.channelId = cid;
            if (nm && !rec.name) rec.name = nm;
            return rec;
        };

        Object.values(state.ratingStates || {}).forEach(st => {
            if (!st || !st.v || (!st.v.channelId && !st.v.channelName)) return;
            const rec = ensure(st.v.channelId, st.v.channelName);
            if (!rec) return;
            if (st.r === 5) rec.likes += 1;
            else if (typeof st.r === "number" && st.r <= 1) rec.dislikes += 1;
        });

        const watchedHist = state.watchedHistory || {};
        const watchedAlt = state.watched || {};
        ((state.feedMix && Array.isArray(state.feedMix.shown) && state.feedMix.shown) || []).forEach(row => {
            if (!row) return;
            const nm = (row.channel || "").toLowerCase();
            const cid = row.channelId || "";
            const rec = ensure(cid, nm);
            if (!rec) return;
            rec.impressions += 1;
            // Best-effort play join: the row's own stamped play (markFeedEvent)
            // or the video surfacing in either watched ledger afterwards.
            if (row.play || watchedHist[row.id] || watchedAlt[row.id]) rec.plays += 1;
        });

        (state.smartFeedVideos || []).forEach(v => {
            if (!v || (!v.channelId && !v.channelName)) return;
            const vc = Number(v.viewCount);
            if (!Number.isFinite(vc)) return;
            const rec = ensure(v.channelId, v.channelName);
            if (rec) rec.viewCounts.push(vc);
        });

        const stats = state.channelStats || {};
        const STATS_TTL_MS = 7 * 86400e3;
        map.forEach(rec => {
            const cs = rec.channelId ? stats[rec.channelId] : null;
            if (cs && Number.isFinite(cs.at) && now - cs.at <= STATS_TTL_MS) {
                if (Number.isFinite(cs.subs)) rec.subs = cs.subs;
                rec.verified = !!cs.verified;
            }
        });

        const trustMap = buildChannelFinanceTrust();
        map.forEach(rec => {
            rec.medianViews = medianOf(rec.viewCounts);
            rec.unengagedImpressions = Math.max(0, rec.impressions - rec.plays);
            const base = 0.45 * Math.min(1, Math.log10(rec.medianViews || 1) / 6.5) +
                0.35 * Math.min(1, rec.likes / 3) -
                0.50 * Math.min(1, rec.dislikes / 2) -
                0.40 * Math.min(1, rec.unengagedImpressions / 8);
            rec.baseQ = Math.max(-1, Math.min(1, base));
            rec.financeTrust = financeTrustForChannel(rec.channelId, rec.name, trustMap);
            // B5 bonus + Option B finance-trust lift folded on top of the
            // base, capped at 1 (and the base at -1).
            rec.q = Math.max(-1, Math.min(1, rec.baseQ +
                0.15 * (rec.subs >= 1e5 ? 1 : 0) + 0.05 * (rec.verified ? 1 : 0) +
                FINANCE_Q_BONUS * rec.financeTrust));
        });
    } catch (err) {
        // Never throw on odd state: an empty map degrades discovery to its
        // pre-B1 behaviour instead of breaking the feed.
        console.warn("[Channel Quality] build failed:", err && err.message);
    }
    _channelQualityCache = map;
    return map;
}
window.wgChannelQuality = buildChannelQuality;

/**
 * The q used for a specific video: cached record (by id, then name) with the
 * live scraper fields (channelSubs / channelVerified from B5's item mapping)
 * preferred over the cached stats.
 */
function channelQualityForVideo(video, ctx) {
    const map = ctx && ctx.channelQuality;
    if (!map || typeof map.get !== "function" || !video) return 0;
    const nm = (video.channelName || "").toLowerCase();
    const rec = (video.channelId && map.get(video.channelId)) || (nm && map.get(nm)) || null;
    if (!rec) return 0;
    const base = typeof rec.baseQ === "number" ? rec.baseQ : (rec.q || 0);
    const subs = typeof video.channelSubs === "number" ? video.channelSubs : (rec.subs || 0);
    const verified = video.channelVerified !== undefined ? !!video.channelVerified : !!rec.verified;
    // Option B: same finance-trust lift as buildChannelQuality, read from the
    // cached record — no per-candidate rebuild.
    const financeTrust = typeof rec.financeTrust === "number" ? rec.financeTrust : 0;
    return Math.max(-1, Math.min(1, base +
        0.15 * (subs >= 1e5 ? 1 : 0) + 0.05 * (verified ? 1 : 0) +
        FINANCE_Q_BONUS * financeTrust));
}

// Finance presets share one facet set. Include facets are the intent-precise
// qualifiers the depth query form can append; the exclude list is capped at
// eight pump/scam phrases so a genuine earnings video is never dropped.
const FINANCE_INCLUDE_FACETS = ["earnings", "guidance", "fomc", "cpi", "etf flows", "supply", "valuation"];
const FINANCE_EXCLUDE_FACETS = ["pump", "moonshot", "signal group", "100x", "airdrop", "presale", "guaranteed returns", "get rich quick"];

function financePolicy(intent) {
    return {
        intent,
        includeFacets: [...FINANCE_INCLUDE_FACETS],
        excludeFacets: [...FINANCE_EXCLUDE_FACETS],
        scope: "broad"
    };
}

// Built-in starter policies for common / polysemous topics.
const BUILTIN_TOPIC_POLICIES = {
    "equities": financePolicy("public equity markets, stock analysis, earnings, valuation"),
    "macro": financePolicy("macroeconomics, monetary policy, inflation and growth data"),
    "commodities": financePolicy("commodity markets, crude oil, metals, supply and demand"),
    "earnings": financePolicy("company earnings reports, guidance and quarterly results"),
    "personal finance": financePolicy("personal budgeting, saving, retirement accounts and debt"),
    "crypto": financePolicy("cryptocurrency markets, bitcoin, blockchain and defi"),
    // Polysemous keys: exact-topic presets keep the lexicon free of bare
    // "market"/"rates"/"oil", so "oil painting" and "flea market" stay clean.
    "market": financePolicy("financial markets, equities, rates and macro commentary"),
    "rates": financePolicy("interest rates, central-bank policy and bond yields"),
    "oil": financePolicy("crude oil markets, opec supply and energy prices"),
    "fish tanks": {
        intent: "aquarium keeping, planted tanks, aquascaping, freshwater and marine fish husbandry",
        includeFacets: ["aquascaping", "planted tank", "reef tank", "fishkeeping", "aquarium setup"],
        excludeFacets: ["lego", "minecraft", "toy", "diorama", "prank", "challenge", "gummy"],
        scope: "broad"
    },
    "aquariums": {
        intent: "aquarium keeping, planted tanks, aquascaping, marine and freshwater care",
        includeFacets: ["aquascaping", "planted aquarium", "freshwater setup", "reef husbandry"],
        excludeFacets: ["lego", "minecraft", "toy", "diorama", "prank"],
        scope: "broad"
    },
    "synthesis": {
        intent: "audio synthesis, modular synthesizers, sound design, analog synths",
        includeFacets: ["modular synth", "sound design", "analog synthesizer", "eurorack", "patch design"],
        excludeFacets: ["organic chemistry", "chemical synthesis", "protein synthesis", "corporate merger", "summary"],
        scope: "broad"
    },
    "restoration": {
        intent: "antique tool, machinery, vintage electronics and furniture restoration",
        includeFacets: ["tool restoration", "antique rescue", "machinery restoration", "woodworking rescue"],
        excludeFacets: ["car crash", "minecraft", "roblox", "speed restoration"],
        scope: "broad"
    }
};

function getTopicPolicy(topic) {
    if (!topic || typeof topic !== "string") return { phrase: "", intent: "", includeFacets: [], excludeFacets: [] };
    const norm = normalizeTopic(topic);
    if (state.topicPolicies && state.topicPolicies[norm]) {
        return { phrase: topic, ...state.topicPolicies[norm] };
    }
    if (BUILTIN_TOPIC_POLICIES[norm]) {
        return { phrase: topic, ...BUILTIN_TOPIC_POLICIES[norm] };
    }
    // Any finance-looking topic the miner produced outside the preset keys
    // ("dividend investing", "fed rate cuts") gets the same facets.
    if (isFinanceText(norm)) {
        return { phrase: topic, ...financePolicy(`${topic} finance coverage`) };
    }
    return {
        phrase: topic,
        intent: topic,
        includeFacets: [],
        excludeFacets: []
    };
}

// 4-axis discovery scorer with semantic intent gating and novelty rejection.
// Pure: reads only its arguments, so it's unit-testable in the VM harness.
const DISCOVERY_WEIGHTS = { intent: 1.0, authority: 0.6, maturity: 0.4, watchability: 0.5 };
const WG_CLICKBAIT_RE = /\b(you won'?t believe|gone wrong|shocking|insane|must (?:see|watch)|top \d+|life hacks?|exposed|destroyed|1 in a million)\b/i;
const WG_NOVELTY_RE = /\b(entirely (?:from|out of) lego|made (?:of|from|out of) lego|lego build|in minecraft|minecraft (?:build|working)|roblox|giant gummy|100 layers|prank|challenge|toy diorama)\b/i;

// ── Era buckets: the calibration target for the feed ─────────────────
// Every discovery video arrived UNDATED until scraper 2026-09-06 (the date
// repair was gated on require_transcript, which the feed never sets), so no
// era logic could work — the maturity axis below read its default on every
// row. Dates are now yt-dlp's approximate_date: month/year real, day-of-month
// = today's, and "N years ago" lands EXACTLY on the N-year edge. The
// tolerance pushes an edge case into the OLDER bucket, which is what
// "N years ago" means on YouTube (N..N+1 years).
const ERA_BUCKETS = ["recent", "mid", "classic", "vintage"];
const ERA_EDGES_YEARS = { recent: 1, mid: 4, classic: 10 };
const ERA_EDGE_TOLERANCE_DAYS = 10;
// Default target mix: 70% within four years keeps the feed current, 30% older
// is the "proven / timeless" share. The user's own dated likes override it as
// they accumulate (deriveEraPrior) — this is Steck's p(c|u).
const ERA_TARGET_MIX = { recent: 0.35, mid: 0.35, classic: 0.25, vintage: 0.05 };
const ERA_PRIOR_SMOOTHING = 12;   // pseudo-likes behind the default before history outweighs it

// "unknown" is a REPORTING bucket only. An undated row means the clock starts
// now, never "this is old" — quota code charges it to "recent".
function eraBucketOf(published, now) {
    if (typeof published !== "number" || !Number.isFinite(published) || published <= 0) return "unknown";
    const at = (typeof now === "number") ? now : Date.now();
    const ageDays = (at - published) / 86400e3 + ERA_EDGE_TOLERANCE_DAYS;
    if (ageDays < ERA_EDGES_YEARS.recent * 365.25) return "recent";
    if (ageDays < ERA_EDGES_YEARS.mid * 365.25) return "mid";
    if (ageDays < ERA_EDGES_YEARS.classic * 365.25) return "classic";
    return "vintage";
}

// p(era | this user): dated likes, smoothed toward the default. With no dated
// likes it IS the default. `likes` is an array of {published}; omitted = the
// user's liked videos from the synced rating log.
function deriveEraPrior(likes, now) {
    const src = likes || Object.values(state.ratingStates || {})
        .filter(st => st && st.r === 5 && st.v && st.v.published)
        .map(st => st.v);
    const counts = {}; let n = 0;
    ERA_BUCKETS.forEach(b => { counts[b] = 0; });
    src.forEach(v => {
        const b = eraBucketOf(v && v.published, now);
        if (b !== "unknown") { counts[b] += 1; n += 1; }
    });
    const p = {};
    ERA_BUCKETS.forEach(b => {
        p[b] = (counts[b] + ERA_PRIOR_SMOOTHING * ERA_TARGET_MIX[b]) / (n + ERA_PRIOR_SMOOTHING);
    });
    return p;
}

// KL(p || q) in nats over p's keys; q is floored so a missing bucket is a
// large finite cost, not Infinity.
function klDivergence(p, q, eps) {
    const floor = eps || 1e-6;
    let kl = 0;
    Object.keys(p).forEach(k => {
        const pk = p[k] || 0;
        if (pk > 0) kl += pk * Math.log(pk / Math.max(q[k] || 0, floor));
    });
    return kl;
}

// ── Feed-mix ledger: what the smart feed SHOWED, and what it earned ─────
// There was no instrument that could see the feed's era/topic/channel mix,
// so the shuffle at the pool could discard the ranking for months unnoticed.
// Every rendered smart-feed batch lands here; play/like are stamped onto the
// row later. Local-only (not synced), capped FIFO. Read with wgFeedMix().
const FEED_MIX_MAX = 600;
// Stamped on each row so two composition strategies can be compared on the
// same ledger ("shuffle" = the pre-2026-09-06 pool shuffle + topic round-robin).
const FEED_COMPOSE_MODE = "slate";

function recordFeedShown(videos, mode) {
    if (!state.feedMix || !Array.isArray(state.feedMix.shown)) state.feedMix = { shown: [] };
    try { ensureTopicClusterIndex(); } catch (e) { /* keep last map */ }
    const now = Date.now();
    const shown = state.feedMix.shown;
    // Positions are the stream clock the gap checks read. Derive from the
    // last retained row, not shown.length: once FEED_MIX_MAX trims the head,
    // length stops growing and would repeat the same pos forever.
    const lastRow = shown[shown.length - 1];
    let nextPos = (lastRow && typeof lastRow.pos === "number") ? lastRow.pos + 1 : shown.length;
    const hist = {};
    (videos || []).forEach(v => {
        if (!v || !v.id) return;
        const era = eraBucketOf(v.published, now);
        hist[era] = (hist[era] || 0) + 1;
        const topic = normalizeTopic(v._topic || v.discoveryTopic || "");
        shown.push({
            id: v.id, era,
            topic,
            // Stream mixer (§4.2): subject cluster, title signature and the
            // emitted position. Backfilled on load for legacy rows.
            cluster: topicClusterOf(topic),
            sig: videoTitleSignature(v.title || topic),
            pos: nextPos++,
            channel: (v.channelName || "").toLowerCase(),
            // Channel-quality (B1) and the cross-slate channel cap (B3) join
            // the ledger by id too — names are only a fallback key.
            channelId: v.channelId || "",
            form: v._form || "", mode: mode || FEED_COMPOSE_MODE, t: now,
            // Finance precision pack instrumentation: same lexicon as the
            // topic policy and the pump gate. Local-only; no sync field.
            finance: isFinanceText(`${topic} ${v.title || ""} ${v.channelName || ""}`)
        });
    });
    const overflow = state.feedMix.shown.length - FEED_MIX_MAX;
    if (overflow > 0) state.feedMix.shown.splice(0, overflow);
    persistField("feed_mix", state.feedMix);
    if (videos && videos.length) debug(`[Feed Mix] ${videos.length} shown (${mode || FEED_COMPOSE_MODE}) eras ${JSON.stringify(hist)}`);
    return hist;
}

// Stamp a play/like onto the most recent shown row for the video. Returns
// false when the video was never shown by the smart feed (a sub-feed play).
function markFeedEvent(videoId, kind) {
    const shown = state.feedMix && state.feedMix.shown;
    if (!shown || !videoId || (kind !== "play" && kind !== "like")) return false;
    for (let i = shown.length - 1; i >= 0; i--) {
        if (shown[i].id !== videoId) continue;
        if (!shown[i][kind]) shown[i][kind] = Date.now();
        persistField("feed_mix", state.feedMix);
        flushMixPersist();
        return true;
    }
    return false;
}

// ── Feed-candidate ledger (server-side yield of the finance arms) ─────
// The finance work was only measurable in this browser's console: the finance
// share of supply, the `liked-channel-finance` form, the explore alternation,
// the pump gate's rejections and the brainstorm focus gate. This ships one row
// per candidate the discovery pipeline evaluated to the sync service, which
// stores it in the SAME Mongo database the Wallgarden collector already writes
// (`wallgarden.feed_candidates`). Read the yield with:
//   python3 sync-service/feed_candidates.py --days 14
// Instrumentation only: no gate, score or ranking path reads these fields.
const FEED_TELEMETRY_ENABLED = true;
const FEED_TELEMETRY_FLUSH_MS = 5000;
const FEED_TELEMETRY_MAX_BUFFER = 500;
const FEED_TELEMETRY_MAX_TICKERS = 8;
let _feedTelemetryBuffer = [];
let _feedTelemetryTimer = null;

/** Tickers a finance title names: $AAPL or (AAPL), deduped and capped. */
function financeTickers(title) {
    const out = [];
    const re = /\$([A-Z]{1,5})\b|\(([A-Z]{1,5})\)/g;
    const text = String(title || "");
    let match;
    while ((match = re.exec(text)) && out.length < FEED_TELEMETRY_MAX_TICKERS) {
        const ticker = match[1] || match[2];
        if (ticker && !out.includes(ticker)) out.push(ticker);
    }
    return out;
}

/** One ledger row for a candidate the pipeline is about to gate. */
function feedCandidateRow(v, topic, trustMap) {
    // The candidate's OWN topic (what it was filed under) is the right text to
    // classify; the pipeline `topic` is just the query that fetched it.
    const ownTopic = v._topic || v.discoveryTopic || topic || "";
    const ownTopicKey = normalizeTopic(ownTopic);
    const drip = state.lastExploreDrip;
    const dripMode = (drip && drip.mode && Array.isArray(drip.topics) &&
        drip.topics.includes(ownTopicKey) &&
        (Date.now() - (drip.t || 0)) < EXPLORE_DRIP_INTERVAL_MS) ? drip.mode : "";
    return {
        video_id: v.id || "",
        title: v.title || "",
        channel_id: v.channelId || "",
        channel_name: v.channelName || "",
        topic: ownTopicKey,
        form: v._form || "",
        finance: isFinanceText(`${ownTopic} ${v.title || ""} ${v.channelName || ""}`),
        // Option B's channel origin: the trust the user's own finance likes
        // earned this channel (0 when it has none).
        finance_trust: financeTrustForChannel(v.channelId, v.channelName, trustMap),
        accepted: false,
        rejected: null,
        scam_pattern: null,
        // Gossip-channel gate verdict when it CAUSED the rejection.
        channel_gate: null,
        channel_score: null,
        channel_evidence: null,
        tickers: financeTickers(v.title),
        drip_mode: dripMode,
        t: Date.now()
    };
}

function flushFeedCandidates() {
    if (_feedTelemetryTimer) { clearTimeout(_feedTelemetryTimer); _feedTelemetryTimer = null; }
    if (!_feedTelemetryBuffer.length) return Promise.resolve(0);
    const rows = _feedTelemetryBuffer;
    _feedTelemetryBuffer = [];
    // Browsers cap keepalive bodies at ~64 KiB; 100 rows stays well under it
    // even with long titles, so a burst can never lose the whole batch.
    const batches = [];
    for (let i = 0; i < rows.length; i += 100) batches.push(rows.slice(i, i + 100));
    return Promise.all(batches.map(batch =>
        fetch("/sync/feed/candidates", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ rows: batch }),
            keepalive: true
        })
    )).then(() => rows.length).catch(err => {
        // Instrumentation must never break the feed.
        debug("[Feed Ledger] flush failed:", err && err.message);
        return 0;
    });
}

function recordFeedCandidates(rows) {
    if (!FEED_TELEMETRY_ENABLED || !Array.isArray(rows) || !rows.length) return;
    _feedTelemetryBuffer.push(...rows);
    if (_feedTelemetryBuffer.length > FEED_TELEMETRY_MAX_BUFFER) {
        _feedTelemetryBuffer = _feedTelemetryBuffer.slice(-FEED_TELEMETRY_MAX_BUFFER);
    }
    if (_feedTelemetryTimer) return;
    _feedTelemetryTimer = setTimeout(() => {
        _feedTelemetryTimer = null;
        flushFeedCandidates();
    }, FEED_TELEMETRY_FLUSH_MS);
}

window.wgFeedCandidates = function () { return _feedTelemetryBuffer.slice(); };
window.wgFlushFeedCandidates = flushFeedCandidates;

// Pure: the report wgFeedMix() prints. Charges "unknown" to "recent" for the
// KL (an undated row is a clock that starts now), reports it separately.
function feedMixReport(shown, target, windowSize) {
    const rows = shown || [];
    const w = windowSize || 12;
    const n = rows.length;
    const eras = {};
    ERA_BUCKETS.concat(["unknown"]).forEach(b => { eras[b] = { target: target[b] || 0, shown: 0, plays: 0, likes: 0 }; });
    rows.forEach(r => {
        const e = eras[r.era] || (eras[r.era] = { target: 0, shown: 0, plays: 0, likes: 0 });
        e.shown += 1; if (r.play) e.plays += 1; if (r.like) e.likes += 1;
    });
    const q = {};
    ERA_BUCKETS.forEach(b => { q[b] = n ? eras[b].shown / n : 0; });
    if (n) q.recent += eras.unknown.shown / n;
    Object.keys(eras).forEach(b => {
        const e = eras[b];
        e.shown_pct = n ? Math.round(1000 * e.shown / n) / 10 : 0;
        e.plays_per_100 = e.shown ? Math.round(1000 * e.plays / e.shown) / 10 : 0;
        e.likes_per_100 = e.shown ? Math.round(1000 * e.likes / e.shown) / 10 : 0;
        e.target = Math.round(1000 * e.target) / 10;
    });
    const share = (key) => {
        const counts = {}; const maxWin = {};
        rows.forEach((r, i) => {
            const k = r[key] || "?";
            counts[k] = (counts[k] || 0) + 1;
            let c = 0;
            for (let j = Math.max(0, i - w + 1); j <= i; j++) if ((rows[j][key] || "?") === k) c += 1;
            if (c > (maxWin[k] || 0)) maxWin[k] = c;
        });
        return Object.keys(counts).sort((a, b) => counts[b] - counts[a]).slice(0, 10)
            .map(k => ({ [key]: k, shown: counts[k], share_pct: Math.round(1000 * counts[k] / n) / 10, max_in_any_12: maxWin[k] }));
    };
    const byMode = {};
    rows.forEach(r => {
        const m = r.mode || "?";
        const b = byMode[m] || (byMode[m] = { n: 0, plays: 0, likes: 0, eras: {} });
        b.n += 1; if (r.play) b.plays += 1; if (r.like) b.likes += 1;
        b.eras[r.era] = (b.eras[r.era] || 0) + 1;
    });
    Object.values(byMode).forEach(b => {
        b.plays_per_100 = b.n ? Math.round(1000 * b.plays / b.n) / 10 : 0;
        b.likes_per_100 = b.n ? Math.round(1000 * b.likes / b.n) / 10 : 0;
    });
    return { n, eras, kl: n ? klDivergence(target, q) : null, topics: n ? share("topic") : [], channels: n ? share("channel") : [], byMode };
}

window.wgFeedMix = function () {
    const target = deriveEraPrior();
    const rep = feedMixReport((state.feedMix && state.feedMix.shown) || [], target);
    console.log(`feed mix over the last ${rep.n} shown (cap ${FEED_MIX_MAX}); KL(target || shown) = ${rep.kl === null ? "n/a" : rep.kl.toFixed(3)}`);
    console.table(rep.eras);
    console.log("by composition mode:"); console.table(rep.byMode);
    console.log("top topics:"); console.table(rep.topics);
    console.log("top channels:"); console.table(rep.channels);
    if (rep.n < 60) console.log(`n=${rep.n} is too small to read the era mix from — browse a few batches first.`);
    return rep;
};

window.wgEraPrior = function () {
    const dated = Object.values(state.ratingStates || {}).filter(st => st && st.r === 5 && st.v && st.v.published).length;
    const out = { default: ERA_TARGET_MIX, derived: deriveEraPrior(), datedLikes: dated };
    console.table({ default: ERA_TARGET_MIX, derived: out.derived });
    console.log(`${dated} dated likes behind the derived prior (smoothing ${ERA_PRIOR_SMOOTHING})`);
    return out;
};

function scoreDiscoveryVideo(video, ctx) {
    const w = (ctx && ctx.weights) || DISCOVERY_WEIGHTS;
    const rawTitle = video.title || "";
    const title = rawTitle.toLowerCase();
    const topic = (ctx && ctx.topic) || "";
    const policy = (ctx && ctx.topicPolicy) || getTopicPolicy(topic);

    // Intent & Semantic Classification:
    let intent = 0.5;
    let classificationPenalty = 0;
    // Same-topic verdicts only — a cross-topic verdict is about a different
    // question (see cachedClassificationFor).
    const cachedRec = video._classification ? null : cachedClassificationFor(video.id, topic);
    const classification = video._classification || (cachedRec && cachedRec.classification);

    if (classification === "ON_TOPIC") {
        intent = 1.0;
    } else if (classification === "ADJACENT") {
        intent = 0.75;
    } else if (classification === "NOVELTY") {
        intent = 0.05;
        classificationPenalty = 0.6;
    } else if (classification === "OFF_TOPIC") {
        intent = 0.0;
        classificationPenalty = 0.8;
    } else {
        const topicTokens = topic.toLowerCase().split(/\s+/).filter(t => t.length > 2);
        let overlap = topicTokens.length
            ? topicTokens.filter(t => title.includes(t)).length / topicTokens.length
            : 0;

        // Boost overlap if title hits an intended positive facet
        if (policy && Array.isArray(policy.includeFacets) && policy.includeFacets.length > 0) {
            const hasFacet = policy.includeFacets.some(f => title.includes(f.toLowerCase()));
            if (hasFacet) overlap = Math.min(1.0, overlap + 0.3);
        }

        // Hard negative match against excluded facets
        if (policy && Array.isArray(policy.excludeFacets) && policy.excludeFacets.length > 0) {
            const hasExcluded = policy.excludeFacets.some(f => title.includes(f.toLowerCase()));
            if (hasExcluded) {
                overlap = 0;
                classificationPenalty += 0.7;
            }
        }

        // Novelty pattern match for non-toy topics
        if (WG_NOVELTY_RE.test(rawTitle)) {
            const isToyTopic = /\b(lego|minecraft|roblox|toy|brick)\b/i.test(topic);
            if (!isToyTopic) {
                overlap = Math.min(overlap, 0.1);
                classificationPenalty += 0.5;
            }
        }

        const rankPrior = Math.max(0, 1 - (video._fetchRank || 0) * 0.08);
        intent = Math.max(0, 0.7 * overlap + 0.3 * rankPrior - classificationPenalty * 0.5);
    }

    // authority: log-scale views + graded like affinity for the topic this
    // video is being fetched for + liked-channel affinity. The topic affinity
    // used to be binary (channel liked or not); a topic the user liked 3+ times
    // now lifts its videos even when the channel is new.
    // Views are clamped so 10M-view novelty videos cannot overcome relevance.
    const views = Math.max(10, video.viewCount || 10);
    const likedChannel = ctx && ctx.likedChannels &&
        ctx.likedChannels.has((video.channelName || "").toLowerCase()) ? 1 : 0;
    const topicLikeAffinity = ctx && ctx.likeCounts
        ? Math.min(1, (ctx.likeCounts[normalizeTopic(topic)] || 0) / 3) : 0;
    // Phase B3: a channel-quality lift (B1's q, live scraper fields preferred
    // over cached stats). ctx.channelQuality is absent for the bare callers
    // (per-topic fetch ranking), so those keep the pre-B3 shape; the slate
    // path always supplies it.
    const channelQ = channelQualityForVideo(video, ctx);
    const authority = Math.max(0, Math.min(1,
        0.35 * Math.min(1, Math.log10(views) / 6.5) +
        0.35 * topicLikeAffinity + 0.30 * likedChannel +
        0.25 * channelQ));

    // maturity: proven beats brand-new
    let maturity = 0.5;
    if (video.published) {
        const ageDays = (Date.now() - video.published) / 86400e3;
        if (ageDays < 7) maturity = 0.3;
        else if (ageDays < 90) maturity = 0.85;
        else if (ageDays < 8 * 365) maturity = 1.0;
        else if (ageDays < 12 * 365) maturity = 0.85;
        // Past ~12 years, age stops being "proven" and starts being "stale
        // thumbnails and dead scenes" — taper below the 90-day tier.
        else maturity = 0.6;
    }

    // watchability: duration fit minus clickbait styling & classification penalty
    let durFit = 0.6;
    const durationSecs = video.duration;
    if (typeof durationSecs === "number" && durationSecs > 0) {
        if (durationSecs < 60) durFit = 0.15;          // Shorts
        else if (durationSecs < 120) durFit = 0.5;
        else if (durationSecs <= 30 * 60) durFit = 1.0;
        else if (durationSecs <= 90 * 60) durFit = 0.7;
        else durFit = 0.4;
    }
    let penalty = classificationPenalty;
    const letters = rawTitle.replace(/[^a-zA-Z]/g, "");
    const caps = rawTitle.replace(/[^A-Z]/g, "");
    if (letters.length > 5 && caps.length / letters.length > 0.6) penalty += 0.2;
    if (/[!?]{2,}/.test(rawTitle) || WG_CLICKBAIT_RE.test(rawTitle)) penalty += 0.3;
    const watchability = Math.max(0, durFit - penalty);

    const score = w.intent * intent + w.authority * authority +
        w.maturity * maturity + w.watchability * watchability;
    return { score, breakdown: { intent, authority, maturity, watchability, classification: classification || "heuristic" } };
}

function getScoreAndMatches(video) {
    if (video._score !== undefined && video._matchedTopics !== undefined) {
        return { score: video._score, matches: video._matchedTopics };
    }
    
    let score = 0;
    const title = video.title.toLowerCase();
    const matches = [];
    
    const ownTopic = normalizeTopic(video.discoveryTopic || video._topic || "");
    state.topics.forEach(topic => {
        const phrase = topic.phrase.toLowerCase();
        // Do not double-count a video's own discoveryTopic in legacy keyword
        // scoring — scoreDiscoveryVideo's intent axis already scores title match
        // against discoveryTopic, and adding topic.weight here gave weight-10
        // topics a permanent +4.0 rankScore edge over weight-4 topics.
        if (ownTopic && normalizeTopic(phrase) === ownTopic) return;
        let matched = false;
        
        if (phrase.length <= 3) {
            const regex = new RegExp(`\\b${escapeRegExp(phrase)}\\b`, "i");
            matched = regex.test(title);
        } else {
            matched = title.includes(phrase);
        }
        
        if (matched) {
            // A like-earned topic carries 1.5x its weight: the user explicitly
            // asked for this, so it must outrank a guess that happens to share
            // the title's words.
            score += topic.weight * (topic.origin === "like-mined" ? 1.5 : 1);
            matches.push(topic.phrase.toLowerCase());
        }
    });
    
    // Add heavy penalty for ALL CAPS spams (heuristic trigger)
    const uppercaseLetters = video.title.replace(/[^A-Z]/g, "").length;
    const totalLetters = video.title.replace(/[^a-zA-Z]/g, "").length;
    if (totalLetters > 5 && (uppercaseLetters / totalLetters) > 0.8) {
        score -= 8;
        matches.push("all-caps");
    }

    // Punctuation trigger (e.g. ??? or !!!)
    if (/(\?{3,}|!{3,})/.test(video.title)) {
        score -= 5;
        matches.push("punctuation");
    }
    
    // Explicit Topic Preferences Penalty
    if (state.dislikedTopics && state.dislikedTopics.length > 0) {
        state.dislikedTopics.forEach(dt => {
            if (title.includes(dt.toLowerCase()) || matches.includes(dt.toLowerCase())) {
                score -= 15;
                matches.push(`disliked:${dt}`);
            }
        });
    }
    
    // NOTE: no vintage bonus here. The discovery scorer's maturity axis
    // already rewards 90d–8y videos at 1.0, and the eval bench measured the
    // old +1 stacking on top of it starving the recent era to 8% of slots
    // against a 35% target (era KL 0.58) — see plan/algorithm_audit.md §4.

    // Viral spam heuristic for post-2023 videos
    const JAN_2023 = 1672531200000; // new Date("2023-01-01").getTime()
    if (video.published && video.published > JAN_2023 && video.viewCount) {
        const ageMs = getVideoAge(video.published);
        const ageMonths = ageMs / (30 * 24 * 60 * 60 * 1000);
        // Suspiciously viral: >10M views in <12 months
        if (video.viewCount > 10000000 && ageMonths < 12) {
            score -= 2;
            matches.push("viral-spam");
        }
    }
    
    // Liked-channel affinity: channels the user has actually liked videos
    // from get a direct boost (the graph channel bonus keys on channelId,
    // which discovery videos don't carry — this works by name).
    const likedFromChannel = getLikedChannelAffinity().get((video.channelName || "").toLowerCase()) || 0;
    if (likedFromChannel > 0) {
        score += Math.min(9, 3 * likedFromChannel);
        matches.push("liked-channel");
    }

    // Add graph-learned bonus
    if (state.ontologyGraph) {
        score += graphScoreVideo(state.ontologyGraph, video);
    }

    // Explicit user rating override
    const userRating = state.videoRatings ? state.videoRatings[video.id] : undefined;
    if (userRating > 0) {
        score += 25;
        matches.push("user-liked");
    } else if (userRating < 0) {
        score -= 50;
        matches.push("user-disliked");
    }

    video._score = score;
    video._matchedTopics = matches;
    return { score, matches };
}

// Navigation & dynamic feed fetching helper functions
function navigateToChannel(channelId, channelName) {
    if (state.currentView !== "discover-channels" && state.currentView !== "subscriptions" && !state.currentView.startsWith("channel_")) {
        state.lastViewBeforeInspect = state.currentView;
    } else if (state.currentView === "discover-channels" || state.currentView === "subscriptions") {
        state.lastViewBeforeInspect = state.currentView;
    }
    state.currentView = "channel_" + channelId;
    document.getElementById("current-view-title").textContent = channelName;
    renderFeed();
}

async function resolveAndInspectChannelByName(channelName) {
    showToast(`Locating channel "${channelName}"...`, "info");
    try {
        let channelId = "";
        if (channelName.startsWith("@")) {
            channelId = await fetchChannelIdForHandle(channelName);
        }
        
        if (!channelId) {
            const channels = await searchChannelsOnYouTube(channelName);
            if (channels && channels.length > 0) {
                channelId = channels[0].id;
            }
        }
        
        if (channelId) {
            navigateToChannel(channelId, channelName);
        } else {
            showToast(`Could not resolve channel ID for "${channelName}"`, "danger");
        }
    } catch (err) {
        console.error("Error resolving channel:", err);
        showToast("Error locating channel: " + err.message, "danger");
    }
}

async function fetchChannelFeedOnDemand(channelId, channelName) {
    try {
        const response = await fetch(`/youtube-feed/?channel_id=${channelId}`);
        if (!response.ok) throw new Error("Failed to fetch RSS feed");
        const xmlText = await response.text();
        const parser = new DOMParser();
        const xmlDoc = parser.parseFromString(xmlText, "text/xml");
        
        const feedTitle = xmlDoc.querySelector("feed > title")?.textContent || channelName;
        const entries = xmlDoc.querySelectorAll("feed > entry");
        const videos = [];
        
        entries.forEach(entry => {
            const videoId = entry.querySelector("videoId")?.textContent || 
                            entry.querySelector("id")?.textContent?.split(":")[2];
            const title = entry.querySelector("title")?.textContent || "";
            const publishedStr = entry.querySelector("published")?.textContent || 
                                 entry.querySelector("updated")?.textContent || null;
            const published = publishedStr ? Date.parse(publishedStr) : null;
                                 
            if (videoId && title) {
                videos.push({
                    id: videoId,
                    title: title,
                    channelName: feedTitle,
                    channelId: channelId,
                    published: published
                });
            }
        });
        
        state.tempChannelFeeds = state.tempChannelFeeds || {};
        state.tempChannelFeeds[channelId] = {
            name: feedTitle,
            videos: videos
        };
        
        navigateToChannel(channelId, feedTitle);
    } catch (err) {
        console.error("Failed to load channel feed dynamically:", err);
        const grid = document.getElementById("video-grid");
        if (grid) {
            grid.innerHTML = `
                <div class="empty-state" style="grid-column: 1 / -1; min-height: 200px;">
                    <div class="empty-icon">${icon("alert", 48)}</div>
                    <h3>Failed to load feed</h3>
                    <p>${escapeHTML(err.message)}</p>
                    <button class="btn btn-secondary btn-sm" id="btn-inspect-error-back">Back</button>
                </div>
            `;
            document.getElementById("btn-inspect-error-back").addEventListener("click", () => {
                restoreViewBeforeInspect();
                renderFeed();
            });
        }
    }
}

/**
 * Thumbnail badge. A liked-channel upload whose title does not carry the
 * channel's mined topic has no topic label, so it names its source channel
 * instead of claiming a topic the video is not about.
 */
function videoCardBadgeHtml(video, categoryText) {
    if (video.isDiscover && video.discoveryTopic) {
        return `<div class="category-badge" style="background:var(--accent);color:var(--accent-contrast)">${icon("sparkles", 11)} ${capitalizePhrase(video.discoveryTopic)}</div>`;
    }
    if (video._source === "liked-channel" && video._sourceChannel) {
        return `<div class="category-badge">${icon("tv", 11)} From ${escapeHTML(video._sourceChannel)}</div>`;
    }
    if (video.isDiscover) return `<div class="search-badge">${icon("search", 11)} Search</div>`;
    return categoryText ? `<div class="category-badge">${categoryText}</div>` : "";
}

// Thumbnails start at mqdefault (320×180, ~15 KB) and upgrade ONCE to
// hqdefault (~120 KB) on hover/focus or when the card is >=50% visible.
// One observer is shared by every card — a per-card instance made scrolling
// pay for hundreds of observers. There is deliberately no downgrade path:
// the src is only ever replaced with the larger image and `data-hq` is
// consumed, so the two paths can never fight.
let thumbnailUpgradeObserver = null;

function upgradeCardThumbnail(card) {
    const img = card && card.querySelector ? card.querySelector(".thumbnail-img") : null;
    if (!img || !img.dataset) return;
    const hq = img.dataset.hq;
    if (!hq) return;   // already upgraded (or no larger image to swap in)
    img.src = hq;
    delete img.dataset.hq;
    if (thumbnailUpgradeObserver && card) {
        try { thumbnailUpgradeObserver.unobserve(card); } catch (e) { /* already gone */ }
    }
}

function getThumbnailUpgradeObserver() {
    if (thumbnailUpgradeObserver || typeof IntersectionObserver === "undefined") return thumbnailUpgradeObserver;
    thumbnailUpgradeObserver = new IntersectionObserver((entries) => {
        entries.forEach(entry => {
            if (entry && entry.isIntersecting) upgradeCardThumbnail(entry.target);
        });
    }, { threshold: 0.5 });
    return thumbnailUpgradeObserver;
}

function wireCardThumbnailUpgrade(card) {
    if (!card || !card.addEventListener) return;
    card.addEventListener("mouseenter", () => upgradeCardThumbnail(card), { once: true });
    card.addEventListener("focusin", () => upgradeCardThumbnail(card), { once: true });
    const observer = getThumbnailUpgradeObserver();
    if (observer) observer.observe(card);
}

// Render Helper Function (declared globally for reuse)
function createVideoCard(video) {
    const card = document.createElement("div");
    card.className = "video-card fade-in";
    if (video.isDiscover) {
        card.classList.add("discover-card");
    }
    
    const userRating = state.videoRatings && state.videoRatings[video.id];
    
    // Publish date removed as requested
    const topMatchedTopic = video.matchedTopics ? video.matchedTopics.find(isTopicMatchLabel) : null;
    const categoryText = topMatchedTopic ? capitalizePhrase(topMatchedTopic) : "";
    
    // Format meta/views/date if available
    let metaHtml = `<span class="channel-link" data-id="${video.channelId || ''}" data-name="${escapeHTML(video.channelName)}">${escapeHTML(video.channelName)}</span>`;
    if (video.viewCount && video.viewCount > 0) {
        metaHtml += ` • ${formatViews(video.viewCount)}`;
    }
    if (video.published) {
        metaHtml += ` • ${getRelativeTime(video.published)}`;
    }
    
    // Check if channel is already subscribed
    const isSubscribed = state.channels && state.channels.some(ch => 
        ch && (
            (ch.id && video.channelId && ch.id === video.channelId) || 
            (ch.name && video.channelName && ch.name.toLowerCase() === video.channelName.toLowerCase())
        )
    );
    
    card.innerHTML = `
        <div class="thumbnail-area">
            <img class="thumbnail-img" src="https://i.ytimg.com/vi/${video.id}/mqdefault.jpg" width="320" height="180" data-hq="https://i.ytimg.com/vi/${video.id}/hqdefault.jpg" alt="${escapeHTML(video.title)}" loading="lazy" decoding="async">
            <div class="thumbnail-play-overlay">
                <div class="play-icon-circle">▶</div>
            </div>
            <div class="thumbnail-actions">
                <button class="thumbnail-action-btn" data-action="inline-add-to-queue" title="Watch Later">
                    <svg class="icon-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>
                </button>
                <button class="thumbnail-action-btn" data-action="inline-add-to-playlist" title="Add to Playlist">
                    <svg class="icon-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path></svg>
                </button>
            </div>
            ${videoCardBadgeHtml(video, categoryText)}
        </div>
        <div class="card-details">
            <div class="video-title-row">
                <h3 class="video-title">${escapeHTML(video.title)}</h3>
                <div class="title-rating-actions">
                    <button class="title-rating-btn thumb-up${userRating === 5 ? ' active' : ''}" data-rating="5" title="Like">
                        <svg class="icon-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="width: 14px; height: 14px;"><path d="M14 9V5a3 3 0 0 0-3-3l-4 9v11h11.28a2 2 0 0 0 2-1.7l1.38-9a2 2 0 0 0-2-2.3zM7 22H4a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2h3"></path></svg>
                    </button>
                    <button class="title-rating-btn thumb-down${userRating === -5 ? ' active' : ''}" data-rating="-5" title="Dislike">
                        <svg class="icon-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="width: 14px; height: 14px;"><path d="M10 15v4a3 3 0 0 0 3 3l4-9V2H5.72a2 2 0 0 0-2 1.7l-1.38 9a2 2 0 0 0 2 2.3zm12-3h3a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-3"></path></svg>
                    </button>
                </div>
                <button type="button" class="card-action-btn" title="Actions">⋮</button>
            </div>
            <p class="video-channel">${metaHtml}</p>
            <p class="video-time">${video.duration ? formatDuration(video.duration) : ""}</p>
        </div>
    `;
    
    const openAction = () => {
        playVideo(video);
    };
    card.querySelector(".thumbnail-play-overlay").addEventListener("click", openAction);
    card.querySelector(".video-title").addEventListener("click", openAction);
    
    // New inline buttons listeners
    card.querySelector('[data-action="inline-add-to-queue"]').addEventListener("click", (ev) => {
        ev.stopPropagation();
        addToQueue(video, false);
    });

    card.querySelector('[data-action="inline-add-to-playlist"]').addEventListener("click", (ev) => {
        ev.stopPropagation();
        showPlaylistModal(video);
    });

    const videoTopicForRating = video.discoveryTopic || (video.matchedTopics ? video.matchedTopics.find(isTopicMatchLabel) : null) || "";

    wireCardRatingButtons(card, video, videoTopicForRating);

    const channelLink = card.querySelector(".channel-link");
    if (channelLink) {
        channelLink.addEventListener("click", (e) => {
            e.stopPropagation();
            const chId = channelLink.dataset.id;
            const chName = channelLink.dataset.name;
            if (chId) {
                navigateToChannel(chId, chName);
            } else {
                resolveAndInspectChannelByName(chName);
            }
        });
    }
    
    // 3-dot action menu
    wireCardActionMenu(card, video, isSubscribed);
    
    // ── Intersection Observer: passive watch signal for graph ──
    const watchObserver = getWatchSignalObserver();
    if (watchObserver) {
        watchSignalVideos.set(card, video);
        watchObserver.observe(card);
    }

    // Upgrade the mqdefault placeholder to hqdefault exactly once: hover,
    // focus, or >=50% visibility (shared observer above).
    wireCardThumbnailUpgrade(card);

    return card;
}

function wireCardRatingButtons(card, video, videoTopicForRating) {
    card.querySelectorAll(".title-rating-btn").forEach(btn => {
        btn.addEventListener("click", (ev) => {
            ev.stopPropagation();
            const rating = parseInt(ev.currentTarget.dataset.rating, 10);
            const isAlreadyActive = ev.currentTarget.classList.contains("active");
            const previousRating = state.videoRatings[video.id];
            
            if (isAlreadyActive) {
                // Toggle OFF
                delete state.videoRatings[video.id];
                if (rating === 5) {
                    state.likedVideos = state.likedVideos.filter(v => v.id !== video.id);
                    saveLikedVideos();
                }
                saveVideoRatings();
                if (rating === -5) revokeChannelNegative(video.channelName, video.channelId || "");
                ev.currentTarget.classList.remove("active");
                showToast(rating > 0 ? 'Removed Like' : 'Removed Dislike', "info");
            } else {
                // Toggle ON or Switch rating
                state.videoRatings[video.id] = rating;
                if (rating === 5) {
                    if (previousRating === -5) revokeChannelNegative(video.channelName, video.channelId || "");
                    if (!state.likedVideos.some(v => v.id === video.id)) {
                        state.likedVideos.push(video);
                    }
                } else {
                    state.likedVideos = state.likedVideos.filter(v => v.id !== video.id);
                }
                saveLikedVideos();
                saveVideoRatings();
                
                if (rating === -5 && videoTopicForRating) {
                    const normalized = videoTopicForRating.trim().toLowerCase();
                    if (!state.dislikedTopics.includes(normalized)) {
                        state.dislikedTopics.push(normalized);
                        saveDislikedTopics();
                    }
                    if (state.likedTopics.includes(normalized)) {
                        state.likedTopics = state.likedTopics.filter(t => t !== normalized);
                        saveLikedTopics();
                    }
                    state.topics = state.topics.filter(t => t.phrase.toLowerCase() !== normalized);
                    saveTopics();
                }
                if (rating === -5) {
                    evictPoolForDislike(videoTopicForRating, video.channelName);
                    recordChannelNegativeFromVideo(video, "dislike");
                }
                
                card.querySelectorAll(".title-rating-btn").forEach(b => b.classList.remove("active"));
                ev.currentTarget.classList.add("active");
                showToast(rating > 0 ? 'Liked' : 'Disliked', rating > 0 ? "success" : "info");
            }

            // ── Ontology Graph Update ──
            if (!isAlreadyActive) {
                graphProcessRating(state.ontologyGraph, {
                    ...video,
                    matchedTopics: video._matchedTopics || video.matchedTopics || []
                }, rating > 0 ? 1 : -1);
            } else {
                // Rating was toggled OFF — reverse the effect
                graphProcessRating(state.ontologyGraph, {
                    ...video,
                    matchedTopics: video._matchedTopics || video.matchedTopics || []
                }, rating > 0 ? -1 : 1);
            }
            saveOntologyGraph();

            // Sync with inline player sidebar if it's currently showing this video
            const activePlayerIframe = document.querySelector(".inline-player iframe");
            if (activePlayerIframe && activePlayerIframe.src.includes(video.id)) {
                const sidebarLike = document.querySelector(".sidebar-btn-like");
                const sidebarDislike = document.querySelector(".sidebar-btn-dislike");
                if (sidebarLike && sidebarDislike) {
                    const currentRating = state.videoRatings[video.id];
                    if (currentRating === 5) {
                        sidebarLike.classList.add("active");
                        sidebarDislike.classList.remove("active");
                    } else if (currentRating === -5) {
                        sidebarLike.classList.remove("active");
                        sidebarDislike.classList.add("active");
                    } else {
                        sidebarLike.classList.remove("active");
                        sidebarDislike.classList.remove("active");
                    }
                }
            }

            // If we are currently in the liked-videos view, refresh the view
            if (state.currentView === "liked-videos") {
                renderLikedVideosView();
            }
        });
    });
}

function wireCardActionMenu(card, video, isSubscribed) {
    const actionBtn = card.querySelector(".card-action-btn");
    actionBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        // Close any existing dropdown
        document.querySelectorAll(".card-action-dropdown").forEach(d => d.remove());
        
        const videoTopic = video.discoveryTopic || (video.matchedTopics ? video.matchedTopics.find(isTopicMatchLabel) : null) || "";
        const dropdown = document.createElement("div");
        dropdown.className = "card-action-dropdown";
        
        dropdown.innerHTML = `
            <button data-action="play-next">
                <svg class="icon-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 16 14"></polyline></svg>
                Play Next
            </button>
            <button data-action="add-to-queue">
                <svg class="icon-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="5" x2="12" y2="19"></line><line x1="5" y1="12" x2="19" y2="12"></line></svg>
                Add to Queue
            </button>
            <button data-action="add-to-playlist">
                <svg class="icon-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path></svg>
                Add to Playlist
            </button>
            <button data-action="play-inline">
                <svg class="icon-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="2" y="3" width="20" height="14" rx="2" ry="2"></rect><line x1="8" y1="21" x2="16" y2="21"></line><line x1="12" y1="17" x2="12" y2="21"></line></svg>
                Play Inline
            </button>
            <button data-action="subscribe">
                ${isSubscribed ? `
                    <svg class="icon-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"></path><circle cx="8.5" cy="7" r="4"></circle><line x1="23" y1="11" x2="17" y2="11"></line></svg>
                    Unsubscribe
                ` : `
                    <svg class="icon-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"></path><circle cx="8.5" cy="7" r="4"></circle><line x1="20" y1="8" x2="20" y2="14"></line><line x1="23" y1="11" x2="17" y2="11"></line></svg>
                    Subscribe to Channel
                `}
            </button>
            <button class="danger" data-action="block">
                <svg class="icon-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><line x1="4.93" y1="4.93" x2="19.07" y2="19.07"></line></svg>
                Block Channel
            </button>
            <button data-action="remove-topic"${videoTopic ? '' : ' disabled'}>
                <svg class="icon-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path><line x1="10" y1="11" x2="10" y2="17"></line><line x1="14" y1="11" x2="14" y2="17"></line></svg>
                Remove Topic${videoTopic ? ': ' + capitalizePhrase(videoTopic) : ''}
            </button>
            ${videoTopic ? `
            <button data-action="exclude-niche">
                <svg class="icon-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><line x1="15" y1="9" x2="9" y2="15"></line><line x1="9" y1="9" x2="15" y2="15"></line></svg>
                Exclude Niche Keywords
            </button>
            ` : ''}
            <button data-action="why-seeing">
                <svg class="icon-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><path d="M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3"></path><line x1="12" y1="17" x2="12.01" y2="17"></line></svg>
                Why Am I Seeing This?
            </button>
            <button data-action="hide">
                <svg class="icon-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"></path><line x1="1" y1="1" x2="23" y2="23"></line></svg>
                Hide Video
            </button>
        `;
        
        dropdown.querySelector('[data-action="play-next"]').addEventListener("click", (ev) => {
            ev.stopPropagation();
            addToQueue(video, true);
            dropdown.remove();
        });

        dropdown.querySelector('[data-action="add-to-queue"]').addEventListener("click", (ev) => {
            ev.stopPropagation();
            addToQueue(video, false);
            dropdown.remove();
        });

        dropdown.querySelector('[data-action="add-to-playlist"]').addEventListener("click", (ev) => {
            ev.stopPropagation();
            dropdown.remove();
            showPlaylistModal(video);
        });

        dropdown.querySelector('[data-action="play-inline"]').addEventListener("click", (ev) => {
            ev.stopPropagation();
            dropdown.remove();
            playVideo(video);
        });
        dropdown.querySelector('[data-action="block"]').addEventListener("click", (ev) => {
            ev.stopPropagation();
            const channelName = video.channelName;
            const channelId = video.channelId || "";
            if (channelName && !state.blockedChannels.some(bc => bc && bc.name && bc.name.toLowerCase() === channelName.toLowerCase())) {
                state.blockedChannels.push({ name: channelName, id: channelId });
                saveBlocked();
                recordChannelNegativeFromVideo(video, "block");
            }
            dropdown.remove();
            showToast(`Blocked ${channelName || 'Channel'}`, "danger");
            // Remove all cards from this channel with fade-out
            if (channelName) {
                document.querySelectorAll(".video-card").forEach(c => {
                    const chEl = c.querySelector(".video-channel");
                    if (chEl && chEl.textContent && chEl.textContent.toLowerCase().includes(channelName.toLowerCase())) {
                        c.classList.add("fade-out-remove");
                        setTimeout(() => c.remove(), 350);
                    }
                });
            }
        });
        
        dropdown.querySelector('[data-action="subscribe"]').addEventListener("click", (ev) => {
            ev.stopPropagation();
            const channelName = video.channelName;
            const channelId = video.channelId || "";
            
            if (isSubscribed) {
                // Unsubscribe
                state.channels = state.channels.filter(ch => 
                    ch && (
                        !(ch.id && video.channelId && ch.id === video.channelId) &&
                        !(ch.name && video.channelName && ch.name.toLowerCase() === video.channelName.toLowerCase())
                    )
                );
                saveChannels();
                updateSubCount();
                dropdown.remove();
                showToast(`Unsubscribed from ${channelName}`, "info");
            } else {
                // Subscribe
                state.channels.push({ name: channelName, id: channelId });
                saveChannels();
                updateSubCount();
                dropdown.remove();
                showToast(`Subscribed to ${channelName}`, "success");
            }
            renderChannelsList();
        });
        
        dropdown.querySelector('[data-action="remove-topic"]').addEventListener("click", (ev) => {
            ev.stopPropagation();
            if (!videoTopic) return;
            dropdown.remove();
            nukeDiscoverTopic(videoTopic);
        });

        const btnExcludeNiche = dropdown.querySelector('[data-action="exclude-niche"]');
        if (btnExcludeNiche) {
            btnExcludeNiche.addEventListener("click", (ev) => {
                ev.stopPropagation();
                dropdown.remove();
                if (!videoTopic) return;
                const normTopic = normalizeTopic(videoTopic);
                if (!state.topicPolicies) state.topicPolicies = {};
                if (!state.topicPolicies[normTopic]) {
                    state.topicPolicies[normTopic] = { ...getTopicPolicy(videoTopic) };
                }
                const policy = state.topicPolicies[normTopic];
                if (!Array.isArray(policy.excludeFacets)) policy.excludeFacets = [];
                
                const topicWords = new Set(normTopic.split(/\s+/));
                const titleWords = (video.title || "").toLowerCase().replace(/[^a-z0-9\s]/g, "").split(/\s+/).filter(w => w.length > 2 && !TOPIC_STOPWORDS.has(w) && !topicWords.has(w));
                const added = [];
                titleWords.slice(0, 3).forEach(w => {
                    if (!policy.excludeFacets.includes(w)) {
                        policy.excludeFacets.push(w);
                        added.push(w);
                    }
                });
                saveTopicPolicies();
                card.classList.add("fade-out-remove");
                setTimeout(() => card.remove(), 350);
                showToast(`Excluded niche keywords [${added.join(", ")}] for "${videoTopic}"`, "info");
            });
        }

        const btnWhy = dropdown.querySelector('[data-action="why-seeing"]');
        if (btnWhy) {
            btnWhy.addEventListener("click", (ev) => {
                ev.stopPropagation();
                dropdown.remove();
                const rb = video._rankBreakdown || {};
                const sem = rb.classification || (video._classification ? video._classification : "heuristic");
                const intent = typeof rb.intent === "number" ? rb.intent.toFixed(2) : "N/A";
                const auth = typeof rb.authority === "number" ? rb.authority.toFixed(2) : "N/A";
                const mat = typeof rb.maturity === "number" ? rb.maturity.toFixed(2) : "N/A";
                const watch = typeof rb.watchability === "number" ? rb.watchability.toFixed(2) : "N/A";
                const whyMsg = `Topic: "${videoTopic || 'feed'}" | Semantic Fit: ${sem} | Intent: ${intent}, Authority: ${auth}, Maturity: ${mat}, Watchability: ${watch}`;
                showToast(whyMsg, "info");
            });
        }
        
        dropdown.querySelector('[data-action="hide"]').addEventListener("click", (ev) => {
            ev.stopPropagation();
            dropdown.remove();
            card.classList.add("fade-out-remove");
            setTimeout(() => card.remove(), 350);
            showToast(`Video hidden`, "info");
        });
        
        // Position absolutely relative to document body to avoid z-index/overflow issues
        const rect = actionBtn.getBoundingClientRect();
        dropdown.style.position = "absolute";
        dropdown.style.top = `${window.scrollY + rect.bottom + 4}px`;
        dropdown.style.right = `${document.documentElement.clientWidth - (window.scrollX + rect.right)}px`;
        dropdown.style.left = "auto";
        dropdown.style.zIndex = "1000";
        document.body.appendChild(dropdown);
        
        // Close dropdown on outside click
        const closeDropdown = (ev) => {
            if (!dropdown.contains(ev.target) && ev.target !== actionBtn) {
                dropdown.remove();
                document.removeEventListener("click", closeDropdown);
            }
        };
        setTimeout(() => document.addEventListener("click", closeDropdown), 0);
    });
}


// One shared observer for all cards' passive watch signals — a per-card
// observer instance made every scroll frame pay for hundreds of observers.
let watchSignalObserver = null;
const watchSignalVideos = new WeakMap();

function getWatchSignalObserver() {
    if (watchSignalObserver || typeof IntersectionObserver === 'undefined') return watchSignalObserver;
    watchSignalObserver = new IntersectionObserver((entries) => {
        entries.forEach(entry => {
            const video = watchSignalVideos.get(entry.target);
            if (!video) {
                watchSignalObserver.unobserve(entry.target);
                return;
            }
            if (entry.isIntersecting) {
                entry.target._watchTimer = setTimeout(() => {
                    if (state.ontologyGraph) {
                        graphProcessWatch(state.ontologyGraph, video);
                        saveOntologyGraph();
                    }
                    // Weakest signal: a card from this topic held the viewport
                    // for 5s. Deduped on the VIDEO id, so ten impressions means
                    // ten different videos — not one topic's grid scrolling by.
                    const impTopic = video.discoveryTopic || video._topic || video.topic;
                    if (impTopic) recordTopicSignal(impTopic, "imp", video.id, state.currentView || "smart-feed");
                    watchSignalVideos.delete(entry.target);
                    watchSignalObserver.unobserve(entry.target);
                }, 5000);
            } else {
                clearTimeout(entry.target._watchTimer);
            }
        });
    }, { threshold: 0.5 });
    return watchSignalObserver;
}

function renderCard(video, targetContainer) {
    const card = createVideoCard(video);
    const topic = (video.discoveryTopic || video._topic || video.topic || "").trim().toLowerCase();
    if (topic) {
        card.setAttribute("data-discover-topic", topic);
    }
    card.setAttribute("data-video-id", video.id);
    targetContainer.appendChild(card);
}

// Leave the channel-inspect view for the view it was opened from.
function restoreViewBeforeInspect() {
    if (state.lastViewBeforeInspect) {
        state.currentView = state.lastViewBeforeInspect;
        state.lastViewBeforeInspect = null;
    } else {
        state.currentView = "subscriptions";
    }
}

// Unhide the feed's empty-state panel with a custom icon (null keeps the
// current one), heading and body text.
function showEmptyStateMessage(emptyState, iconName, heading, body) {
    emptyState.classList.remove("hidden");
    const emptyIcon = iconName ? emptyState.querySelector(".empty-icon") : null;
    const emptyH3 = emptyState.querySelector("h3");
    const emptyP = emptyState.querySelector("p");
    if (emptyIcon) emptyIcon.innerHTML = icon(iconName, 48);
    if (emptyH3) emptyH3.textContent = heading;
    if (emptyP) emptyP.textContent = body;
}

// A cached subscription video with its topic score and matches attached.
function withSubscriptionScore(v) {
    const evaluation = getScoreAndMatches(v);
    return {
        ...v,
        score: evaluation.score,
        matchedTopics: evaluation.matches,
        isDiscover: false
    };
}

function dropBlockedAndLowScore(videos) {
    return videos.filter(video => !isChannelBlocked(video.channelId, video.channelName) && video.score > -10);
}

function compareScoreDesc(a, b) {
    return b.score - a.score;
}

// Videos scoring >= 5 rank ahead of the rest, then by score.
function compareScoreTierThenScore(a, b) {
    if (a.score >= 5 && b.score < 5) return -1;
    if (b.score >= 5 && a.score < 5) return 1;
    return b.score - a.score;
}

// Sort in place: newest first under the "date" sort setting, else `compareScore`.
function sortVideosForFeed(videos, compareScore) {
    if (state.settings.discoverySortOrder === "date") {
        videos.sort((a, b) => (b.published || 0) - (a.published || 0));
    } else {
        videos.sort(compareScore);
    }
}

// Load and Render Video Grid
function renderFeed() {
    clearRenderTimeouts();
    const grid = document.getElementById("video-grid");
    const shortsShelf = document.getElementById("shorts-shelf");
    const shortsGrid = document.getElementById("shorts-grid");
    const redditShelf = document.getElementById("reddit-shelf");
    const redditGrid = document.getElementById("reddit-grid");
    const emptyState = document.getElementById("empty-state");
    const brainstormContainer = document.getElementById("ai-brainstorm-container");
    const discoverChannelsContainer = document.getElementById("discover-channels-container");
    const newsFeedContainer = document.getElementById("news-feed-container");
    const playlistsContainer = document.getElementById("playlists-container");
    const likedVideosContainer = document.getElementById("liked-videos-container");
    const discoverFeedContainer = document.getElementById("discover-feed-container");
    
    // Setup feed sort dropdown if the current view supports sorting
    const topHeaderActions = document.querySelector(".header-actions");
    if (topHeaderActions) {
        topHeaderActions.innerHTML = "";
        // "smart-feed" is deliberately absent: its render branch never read
        // discoverySortOrder, so the dropdown promised a date sort it never did.
        const sortableViews = ["subscription-feed", "channel_", "topic_", "search_"];
        const isSortable = sortableViews.some(v => state.currentView === v || state.currentView.startsWith(v));
        if (isSortable) {
            const selectEl = document.createElement("select");
            selectEl.className = "select-sort";
            selectEl.id = "feed-sort-select";
            selectEl.innerHTML = `
                <option value="relevance" ${state.settings.discoverySortOrder === "relevance" ? "selected" : ""}>Sort: Relevance</option>
                <option value="date" ${state.settings.discoverySortOrder === "date" ? "selected" : ""}>Sort: Date (Newest)</option>
            `;
            selectEl.addEventListener("change", (e) => {
                state.settings.discoverySortOrder = e.target.value;
                saveSettings();
                renderFeed();
            });
            topHeaderActions.appendChild(selectEl);
        }
    }

    if (grid) grid.classList.remove("hidden");
    if (brainstormContainer) brainstormContainer.classList.add("hidden");
    if (discoverChannelsContainer) discoverChannelsContainer.classList.add("hidden");
    if (newsFeedContainer) newsFeedContainer.classList.add("hidden");
    if (playlistsContainer) playlistsContainer.classList.add("hidden");
    if (likedVideosContainer) likedVideosContainer.classList.add("hidden");
    if (discoverFeedContainer) discoverFeedContainer.classList.add("hidden");
    setupInfiniteScroll();
    
    // Discover (category-first) view — app/discoverFeed.js owns its own grid,
    // paging and request cache, so renderFeed only shows the container.
    if (state.currentView === "discover-feed") {
        if (grid) grid.classList.add("hidden");
        if (discoverFeedContainer) discoverFeedContainer.classList.remove("hidden");
        if (typeof WGDiscover !== "undefined" && WGDiscover) {
            if (typeof WGDiscover.mount === "function") WGDiscover.mount();
            if (typeof WGDiscover.render === "function") WGDiscover.render();
        }
        return;
    }

    if (state.currentView === "news-feed") {
        if (grid) grid.classList.add("hidden");
        if (newsFeedContainer) newsFeedContainer.classList.remove("hidden");
        renderNewsFeed();
        return;
    }
    
    if (state.currentView === "discover-channels") {
        if (grid) grid.classList.add("hidden");
        if (discoverChannelsContainer) discoverChannelsContainer.classList.remove("hidden");
        renderDiscoverChannelsView();
        return;
    }
    
    if (state.currentView === "playlists") {
        if (grid) grid.classList.add("hidden");
        if (playlistsContainer) playlistsContainer.classList.remove("hidden");
        renderPlaylistsView();
        return;
    }
    
    if (state.currentView === "liked-videos") {
        if (grid) grid.classList.add("hidden");
        if (likedVideosContainer) likedVideosContainer.classList.remove("hidden");
        renderLikedVideosView();
        return;
    }

    if (state.currentView === "music-feed") {
        if (shortsGrid) shortsGrid.innerHTML = "";
        if (shortsShelf) shortsShelf.classList.add("hidden");
        if (redditGrid) redditGrid.innerHTML = "";
        if (redditShelf) redditShelf.classList.add("hidden");
        if (emptyState) emptyState.classList.add("hidden");

        renderMusicFeed();
        return;
    }
    
    // Handle Smart Feed (Discovery) — Reconcile non-destructively to avoid DOM thrashing & thumbnail flashes
    if (state.currentView === "smart-feed") {
        if (shortsGrid) shortsGrid.innerHTML = "";
        if (shortsShelf) shortsShelf.classList.add("hidden");
        if (redditGrid) redditGrid.innerHTML = "";
        if (redditShelf) redditShelf.classList.add("hidden");

        if (state.topics.filter(t => t.weight > 0).length === 0) {
            grid.innerHTML = "";
            // Show new profile CTA
            showEmptyStateMessage(emptyState, "sprout", "Welcome to your new profile!",
                "Add your first topic in Settings (Topics & Filters) to start discovering videos.");
            return;
        }

        const suggestionsGrid = ensureSmartFeedGrid(grid);

        if (state.smartFeedVideos.length > 0) {
            // Find existing cards currently in the DOM
            const renderedCardMap = new Map();
            suggestionsGrid.querySelectorAll(".video-card[data-video-id]").forEach(card => {
                const vidId = card.getAttribute("data-video-id");
                if (vidId) renderedCardMap.set(vidId, card);
            });

            // Target video set in state
            const targetVideoIds = new Set(state.smartFeedVideos.map(v => v.id));

            // Remove any cards that were removed from state
            renderedCardMap.forEach((cardEl, vidId) => {
                if (!targetVideoIds.has(vidId)) {
                    cardEl.remove();
                }
            });

            // Append only videos that are not yet rendered in the DOM
            const fragment = document.createDocumentFragment();
            state.smartFeedVideos.forEach(video => {
                if (!renderedCardMap.has(video.id)) {
                    renderCard(video, fragment);
                }
            });
            if (fragment.childNodes && fragment.childNodes.length > 0) {
                suggestionsGrid.appendChild(fragment);
            }
        } else {
            loadNextSmartFeedBatch();
        }
        
        // A cold-start preload paints the first row itself; the batch call
        // above returns early (skeletons up) while it runs.
        if (state.smartFeedVideos.length === 0 && !state.smartFeedLoading && !state.smartFeedPreloadLoading) {
            emptyState.classList.remove("hidden");
        } else {
            emptyState.classList.add("hidden");
        }
        return;
    }

    grid.innerHTML = "";
    shortsGrid.innerHTML = "";
    shortsShelf.classList.add("hidden");
    if (redditGrid) redditGrid.innerHTML = "";
    if (redditShelf) redditShelf.classList.add("hidden");
    
    // Handle Subscriptions Management View
    if (state.currentView === "subscriptions") {
        emptyState.classList.add("hidden");
        if (shortsShelf) shortsShelf.classList.add("hidden");
        
        if (state.channels.length === 0) {
            showEmptyStateMessage(emptyState, "tv", "No subscriptions yet",
                "Add channels via Settings or subscribe from video cards.");
            return;
        }
        
        const channelGrid = document.createElement("div");
        channelGrid.className = "channel-card-grid";
        channelGrid.style.gridColumn = "1 / -1";
        
        state.channels.forEach((channel, idx) => {
            const cachedVideos = state.cache.videos[channel.id] || [];
            const card = document.createElement("div");
            card.className = "channel-card fade-in";
            
            card.innerHTML = `
                <div class="channel-card-name">${escapeHTML(channel.name)}</div>
                <div class="channel-card-id">${channel.id}</div>
                <div class="channel-card-meta">${cachedVideos.length} video${cachedVideos.length !== 1 ? 's' : ''} cached</div>
                <div class="channel-card-actions">
                    <button class="btn btn-primary btn-sm btn-view-channel">View Videos</button>
                    <button class="btn btn-danger btn-sm btn-unsub-channel">Unsubscribe</button>
                </div>
            `;
            
            // Click card to view channel videos
            card.querySelector(".btn-view-channel").addEventListener("click", (e) => {
                e.stopPropagation();
                state.currentView = "channel_" + channel.id;
                document.getElementById("current-view-title").textContent = channel.name;
                renderFeed();
            });
            
            // Click card body to view channel
            card.addEventListener("click", (e) => {
                if (e.target.closest(".channel-card-actions")) return;
                state.currentView = "channel_" + channel.id;
                document.getElementById("current-view-title").textContent = channel.name;
                renderFeed();
            });
            
            // Unsubscribe
            card.querySelector(".btn-unsub-channel").addEventListener("click", (e) => {
                e.stopPropagation();
                state.channels.splice(idx, 1);
                saveChannels();
                updateSubCount();
                showToast(`Unsubscribed from ${channel.name}`, "info");
                renderFeed();
            });
            
            channelGrid.appendChild(card);
        });
        
        grid.appendChild(channelGrid);
        return;
    }
    
    // Handle Channel Detail View
    if (state.currentView.startsWith("channel_")) {
        emptyState.classList.add("hidden");
        const channelId = state.currentView.substring(8);
        const isSubscribed = state.channels.some(ch => ch.id === channelId);
        
        let channelVideos = [];
        let channelName = document.getElementById("current-view-title").textContent || "Channel";
        
        if (isSubscribed) {
            channelVideos = state.cache.videos[channelId] || [];
            const channel = state.channels.find(ch => ch.id === channelId);
            if (channel) channelName = channel.name;
        } else {
            const tempFeed = state.tempChannelFeeds && state.tempChannelFeeds[channelId];
            if (tempFeed) {
                channelVideos = tempFeed.videos;
                channelName = tempFeed.name;
            } else {
                fetchChannelFeedOnDemand(channelId, channelName);
                return;
            }
        }
        
        // Back button
        const backRow = document.createElement("div");
        backRow.style.gridColumn = "1 / -1";
        backRow.style.marginBottom = "1rem";
        backRow.style.display = "flex";
        backRow.style.justifyContent = "space-between";
        backRow.style.alignItems = "center";
        
        const backBtn = document.createElement("button");
        backBtn.className = "btn btn-secondary btn-sm";
        backBtn.innerHTML = "← Back";
        backBtn.addEventListener("click", () => {
            restoreViewBeforeInspect();
            document.querySelectorAll(".nav-item").forEach(btn => {
                if (btn.dataset.view === state.currentView) btn.classList.add("active");
                else btn.classList.remove("active");
            });
            const activeNav = document.querySelector(`.nav-item[data-view="${state.currentView}"]`);
            document.getElementById("current-view-title").textContent = activeNav ? activeNav.querySelector(".nav-label").textContent : "Wallgarden";
            renderFeed();
        });
        backRow.appendChild(backBtn);
        
        const headerActions = document.createElement("div");
        headerActions.style.display = "flex";
        headerActions.style.gap = "0.5rem";
        
        if (isSubscribed) {
            headerActions.innerHTML = `
                <button class="btn btn-danger btn-sm btn-header-unsub">
                    <svg class="icon-svg" style="width:14px; height:14px; margin-right:4px;" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"></path><circle cx="8.5" cy="7" r="4"></circle><line x1="23" y1="11" x2="17" y2="11"></line></svg>
                    Unsubscribe
                </button>
                <button class="btn btn-danger btn-sm btn-header-block">
                    <svg class="icon-svg" style="width:14px; height:14px; margin-right:4px;" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><line x1="4.93" y1="4.93" x2="19.07" y2="19.07"></line></svg>
                    Block Channel
                </button>
            `;
            headerActions.querySelector(".btn-header-unsub").addEventListener("click", () => {
                state.channels = state.channels.filter(ch => ch.id !== channelId);
                saveChannels();
                updateSubCount();
                showToast(`Unsubscribed from ${channelName}`, "info");
                navigateToChannel(channelId, channelName);
            });
        } else {
            headerActions.innerHTML = `
                <button class="btn btn-primary btn-sm btn-header-sub" style="background:var(--accent);color:var(--bg-primary);border-color:var(--accent);">
                    <svg class="icon-svg" style="width:14px; height:14px; margin-right:4px;" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"></path><circle cx="8.5" cy="7" r="4"></circle><line x1="20" y1="8" x2="20" y2="14"></line><line x1="23" y1="11" x2="17" y2="11"></line></svg>
                    Subscribe
                </button>
                <button class="btn btn-danger btn-sm btn-header-block">
                    <svg class="icon-svg" style="width:14px; height:14px; margin-right:4px;" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><line x1="4.93" y1="4.93" x2="19.07" y2="19.07"></line></svg>
                    Block Channel
                </button>
            `;
            headerActions.querySelector(".btn-header-sub").addEventListener("click", () => {
                state.channels.push({ name: channelName, id: channelId });
                saveChannels();
                updateSubCount();
                showToast(`Subscribed to ${channelName}`, "success");
                navigateToChannel(channelId, channelName);
            });
        }
        
        headerActions.querySelector(".btn-header-block").addEventListener("click", () => {
            if (!state.blockedChannels.some(bc => bc.id === channelId)) {
                state.blockedChannels.push({ name: channelName, id: channelId });
                saveBlocked();
                recordChannelNegative(channelName, channelId, "block", []);
            }
            showToast(`Blocked ${channelName}`, "danger");
            restoreViewBeforeInspect();
            renderFeed();
        });
        backRow.appendChild(headerActions);
        grid.appendChild(backRow);
        
        if (!isSubscribed) {
            const banner = document.createElement("div");
            banner.className = "channel-inspect-banner";
            banner.innerHTML = `
                <div class="channel-inspect-content">
                    <h3>🌿 Channel Inspection Mode</h3>
                    <p>You are viewing the latest videos of <strong>${escapeHTML(channelName)}</strong>. Subscribe to add them to your Smart Feed, or Block to hide them permanently.</p>
                </div>
            `;
            grid.appendChild(banner);
        }
        
        if (channelVideos.length === 0) {
            showEmptyStateMessage(emptyState, null, "No cached videos",
                "Try syncing feeds to load videos for this channel.");
            return;
        }
        
        let scored = channelVideos.map(withSubscriptionScore);
        
        // Separate shorts
        const shorts = state.settings.muteShorts ? [] : scored.filter(isShortVideo);
        scored = scored.filter(v => !isShortVideo(v));
        
        sortVideosForFeed(scored, compareScoreDesc);
        
        if (shorts.length > 0) {
            shortsShelf.classList.remove("hidden");
            const shortsFragment = document.createDocumentFragment();
            shorts.slice(0, 10).forEach(s => renderCard(s, shortsFragment));
            shortsGrid.appendChild(shortsFragment);
        }
        
        const fragment = document.createDocumentFragment();
        scored.forEach(video => renderCard(video, fragment));
        grid.appendChild(fragment);
        return;
    }
    
    // Handle Subscription Feed
    if (state.currentView === "subscription-feed") {
        let subVideos = [];
        let redditVideos = [];
        Object.values(state.cache.videos).forEach(channelVideos => {
            channelVideos.forEach(v => {
                const enriched = withSubscriptionScore(v);
                if (v.channelId && v.channelId.startsWith("reddit:")) {
                    redditVideos.push(enriched);
                } else {
                    subVideos.push(enriched);
                }
            });
        });
        
        subVideos = dropBlockedAndLowScore(subVideos);
        
        const subShorts = state.settings.muteShorts ? [] : subVideos.filter(isShortVideo);
        subVideos = subVideos.filter(v => !isShortVideo(v));
        
        sortVideosForFeed(subVideos, compareScoreTierThenScore);
        
        const initialSubVideos = subVideos.slice(0, 50);
        
        if (subShorts.length > 0) {
            shortsShelf.classList.remove("hidden");
            const shortsFragment = document.createDocumentFragment();
            subShorts.slice(0, 15).forEach(short => renderCard(short, shortsFragment));
            shortsGrid.appendChild(shortsFragment);
        }

        if (redditVideos.length > 0 && redditShelf && redditGrid) {
            redditShelf.classList.remove("hidden");
            const redditFragment = document.createDocumentFragment();
            redditVideos.sort(compareScoreDesc).slice(0, 15).forEach(vid => renderCard(vid, redditFragment));
            redditGrid.appendChild(redditFragment);
        }
        
        if (initialSubVideos.length > 0) {
            const feedFragment = document.createDocumentFragment();
            initialSubVideos.forEach(video => renderCard(video, feedFragment));
            grid.appendChild(feedFragment);
        } else {
            emptyState.classList.remove("hidden");
        }
        return;
    }
    
    
    // Handle Search View (when state.currentView starts with "search_")
    if (state.currentView.startsWith("search_")) {
        const searchQuery = state.currentView.substring(7);
        const queryTerm = searchQuery.toLowerCase();
        
        let allVideos = [];
        Object.values(state.cache.videos).forEach(channelVideos => {
            channelVideos.forEach(v => allVideos.push(withSubscriptionScore(v)));
        });
        
        allVideos = dropBlockedAndLowScore(allVideos);
        
        allVideos = allVideos.filter(v => 
            (v.title && v.title.toLowerCase().includes(queryTerm)) || 
            (v.channelName && v.channelName.toLowerCase().includes(queryTerm))
        );
        
        sortVideosForFeed(allVideos, compareScoreTierThenScore);
        
        if (sessionTopicSearchCache[queryTerm] === undefined && !topicSearchLoading[queryTerm]) {
            fetchTopicSearchDiscovery(queryTerm);
        }
        
        let discoverVideos = [];
        if (sessionTopicSearchCache[queryTerm]) {
            discoverVideos = sessionTopicSearchCache[queryTerm].map(v => {
                const evaluation = getScoreAndMatches(v);
                return {
                    ...v,
                    score: evaluation.score,
                    matchedTopics: evaluation.matches
                };
            });
            
            discoverVideos = dropBlockedAndLowScore(discoverVideos);
            
            discoverVideos = discoverVideos.filter(dv => !allVideos.some(sv => sv.id === dv.id));
            
            sortVideosForFeed(discoverVideos, compareScoreDesc);
        }
        
        let allShorts = [];
        if (state.settings.muteShorts) {
            allVideos = allVideos.filter(v => !isShortVideo(v));
            discoverVideos = discoverVideos.filter(v => !isShortVideo(v));
        } else {
            const subShorts = allVideos.filter(isShortVideo);
            allVideos = allVideos.filter(v => !isShortVideo(v));
            const discShorts = discoverVideos.filter(isShortVideo);
            discoverVideos = discoverVideos.filter(v => !isShortVideo(v));
            allShorts = [...subShorts, ...discShorts];
        }
        
        const isSearchLoading = topicSearchLoading[queryTerm];
        if (allVideos.length === 0 && discoverVideos.length === 0 && isSearchLoading) {
            grid.innerHTML = `
                <div class="empty-state" style="grid-column: 1 / -1; min-height: 200px;">
                    <div class="loader-spinner" style="margin: 2rem auto;"></div>
                    <h3>Searching YouTube...</h3>
                    <p>Fetching public search results for "${capitalizePhrase(queryTerm)}"</p>
                </div>
            `;
            emptyState.classList.add("hidden");
            return;
        }
        
        if (allVideos.length === 0 && discoverVideos.length === 0 && allShorts.length === 0) {
            emptyState.classList.remove("hidden");
            return;
        }
        emptyState.classList.add("hidden");
        
        if (allShorts.length > 0) {
            shortsShelf.classList.remove("hidden");
            const shortsFragment = document.createDocumentFragment();
            allShorts.forEach(short => renderCard(short, shortsFragment));
            shortsGrid.appendChild(shortsFragment);
        }
        
        const feedFragment = document.createDocumentFragment();
        allVideos.slice(0, 120).forEach(video => renderCard(video, feedFragment));
        grid.appendChild(feedFragment);
        
        if (discoverVideos.length > 0) {
            const divider = document.createElement("div");
            divider.className = "discover-section-header";
            divider.innerHTML = `
                <h2 class="discover-section-title">Public Search Results for "${capitalizePhrase(searchQuery)}"</h2>
                <span class="discover-badge">YouTube Public Search</span>
            `;
            grid.appendChild(divider);
        
        // Render ALL cached discover videos (infinite scroll handles batching)
        if (topicSearchLoading[queryTerm]) {
            // If currently streaming, render already-loaded ones instantly
            const discoverFragment = document.createDocumentFragment();
            discoverVideos.forEach(video => renderCard(video, discoverFragment));
            grid.appendChild(discoverFragment);
        } else {
            // Render the first 18 instantly via fragment, then the rest in chunks
            // of 12 per animation frame — one reflow per chunk instead of per card
            const instantBatch = discoverVideos.slice(0, 18);
            const staggeredBatch = discoverVideos.slice(18);

            const discoverFragment = document.createDocumentFragment();
            instantBatch.forEach(video => renderCard(video, discoverFragment));
            grid.appendChild(discoverFragment);

            let staggerIndex = 0;
            const renderChunk = () => {
                const chunkFragment = document.createDocumentFragment();
                const end = Math.min(staggerIndex + 12, staggeredBatch.length);
                for (; staggerIndex < end; staggerIndex++) {
                    renderCard(staggeredBatch[staggerIndex], chunkFragment);
                }
                grid.appendChild(chunkFragment);
                if (staggerIndex < staggeredBatch.length) {
                    renderRafs.push(requestAnimationFrame(renderChunk));
                }
            };
            if (staggeredBatch.length > 0) {
                renderRafs.push(requestAnimationFrame(renderChunk));
            }
        }

        // Show infinite scroll loader if currently fetching more
        if (topicSearchLoading[queryTerm]) {
            const loader = document.createElement("div");
            loader.className = "infinite-scroll-loader";
            loader.innerHTML = `<div class="loader-spinner"></div><p>Loading more results...</p>`;
            grid.appendChild(loader);
        } else if (state.discoverMaxReached) {
            const endMsg = document.createElement("div");
            endMsg.className = "end-of-results";
            endMsg.textContent = `Showing top ${DISCOVER_MAX_RESULTS} results. Refine your search for more.`;
            grid.appendChild(endMsg);
        }
    }
}
}
let _playRequestSeq = 0;
let _playStatsAbort = null;
let _playStreamAbort = null;
let _ytCurrentVideoId = null;

/** Sync rendered feed card rating button states for a video without rebuilding the grid. */
function syncVideoCardRatingUI(vidId) {
    if (!vidId || typeof document === "undefined") return;
    const rating = state.videoRatings ? state.videoRatings[vidId] : undefined;
    const card = document.querySelector(`.video-card[data-video-id="${vidId}"]`);
    if (!card) return;
    const upBtn = card.querySelector(".thumb-up");
    const downBtn = card.querySelector(".thumb-down");
    if (upBtn) upBtn.classList.toggle("active", rating === 5);
    if (downBtn) downBtn.classList.toggle("active", rating === -5);
}

/** Sync inline player sidebar like/dislike buttons for the active video. */
function syncPlayerSidebarRatingUI(vidId) {
    if (!vidId || state.currentlyPlayingId !== vidId || typeof document === "undefined") return;
    const sidebarLike = document.querySelector(".sidebar-btn-like");
    const sidebarDislike = document.querySelector(".sidebar-btn-dislike");
    if (!sidebarLike || !sidebarDislike) return;
    const currentRating = state.videoRatings ? state.videoRatings[vidId] : undefined;
    sidebarLike.classList.toggle("active", currentRating === 5);
    sidebarDislike.classList.toggle("active", currentRating === -5);
}

/** Fetch YouTube Data API statistics for the active video (sequence & abort guarded). */
function fetchAndRenderVideoStats(video, statsEl, reqSeq) {
    if (!GOOGLE_API_KEY || !video || !video.id) return;
    if (_playStatsAbort) {
        try { _playStatsAbort.abort(); } catch (e) {}
    }
    const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
    _playStatsAbort = controller;
    fetch(`https://www.googleapis.com/youtube/v3/videos?part=statistics,snippet&id=${video.id}&key=${GOOGLE_API_KEY}`, controller ? { signal: controller.signal } : undefined)
        .then(res => res.json())
        .then(data => {
            if (reqSeq !== _playRequestSeq || state.currentlyPlayingId !== video.id) return;
            if (data.items && data.items.length > 0 && statsEl) {
                const stats = data.items[0].statistics;
                const snippet = data.items[0].snippet;
                const views = stats.viewCount ? Number(stats.viewCount).toLocaleString() : 'N/A';
                const likes = stats.likeCount ? Number(stats.likeCount).toLocaleString() : 'N/A';
                const publishedAt = snippet.publishedAt ? new Date(snippet.publishedAt).toLocaleDateString() : 'N/A';
                statsEl.textContent = `${views} views • ${likes} likes • Published ${publishedAt}`;
            }
        })
        .catch(err => {
            if (err && err.name === "AbortError") return;
            console.error("[Google API] Failed to fetch stats:", err);
        });
}

/** Render and wire the inline player sidebar without restarting playback or rebuilding the feed. */
function renderPlayerSidebar(inlinePlayer, video) {
    const sidebar = inlinePlayer && inlinePlayer.querySelector(".inline-player-sidebar");
    if (!sidebar) return;

    const videoChannelId = video.channelId || "";
    const videoChannelName = video.channelName || "Unknown Channel";
    const isSubscribed = state.channels && state.channels.some(ch =>
        ch && (
            (ch.id && videoChannelId && ch.id === videoChannelId) ||
            (ch.name && videoChannelName && ch.name.toLowerCase() === videoChannelName.toLowerCase())
        )
    );
    const videoTopic = video.discoveryTopic || (video.matchedTopics ? video.matchedTopics.find(isTopicMatchLabel) : null) || "";
    const currentRating = state.videoRatings[video.id];
    const isTopicActive = videoTopic ? state.topics.some(t => t.phrase.toLowerCase() === videoTopic.toLowerCase()) : false;

    let topicBtnHtml = '';
    if (videoTopic) {
        if (isTopicActive) {
            topicBtnHtml = `<button type="button" class="btn btn-sm sidebar-btn-topic"><svg class="icon-svg" style="width: 14px; height: 14px; margin-right: 6px;" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path><line x1="10" y1="11" x2="10" y2="17"></line><line x1="14" y1="11" x2="14" y2="17"></line></svg>Remove Topic: ${capitalizePhrase(videoTopic)}</button>`;
        } else {
            topicBtnHtml = `<button type="button" class="btn btn-sm sidebar-btn-topic" disabled style="opacity: 0.5;"><svg class="icon-svg" style="width: 14px; height: 14px; margin-right: 6px;" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"></polyline></svg>Topic Removed</button>`;
        }
    }

    sidebar.innerHTML = buildPlayerSidebarHtml(video, currentRating, isSubscribed, topicBtnHtml);

    const btnAddPlaylist = sidebar.querySelector(".sidebar-btn-playlist");
    if (btnAddPlaylist) {
        btnAddPlaylist.addEventListener("click", (e) => {
            e.preventDefault();
            e.stopPropagation();
            showPlaylistModal(video);
        });
    }

    const btnLike = sidebar.querySelector(".sidebar-btn-like");
    if (btnLike) {
        btnLike.addEventListener("click", (e) => {
            e.preventDefault();
            e.stopPropagation();
            let graphRating;
            const previousRating = state.videoRatings[video.id];
            if (previousRating === 5) {
                delete state.videoRatings[video.id];
                state.likedVideos = state.likedVideos.filter(v => v.id !== video.id);
                graphRating = -1;
            } else {
                if (previousRating === -5) revokeChannelNegative(video.channelName, video.channelId || "");
                state.videoRatings[video.id] = 5;
                if (!state.likedVideos.some(v => v.id === video.id)) {
                    state.likedVideos.push(video);
                }
                graphRating = 1;
            }
            graphProcessRating(state.ontologyGraph, {
                ...video,
                matchedTopics: video._matchedTopics || video.matchedTopics || []
            }, graphRating);
            saveOntologyGraph();
            saveVideoRatings();
            saveLikedVideos();
            syncPlayerSidebarRatingUI(video.id);
            syncVideoCardRatingUI(video.id);
            if (state.currentView === "liked-videos") renderLikedVideosView();
        });
    }

    const btnDislike = sidebar.querySelector(".sidebar-btn-dislike");
    if (btnDislike) {
        btnDislike.addEventListener("click", (e) => {
            e.preventDefault();
            e.stopPropagation();
            let graphRating;
            if (state.videoRatings[video.id] === -5) {
                delete state.videoRatings[video.id];
                revokeChannelNegative(video.channelName, video.channelId || "");
                graphRating = 1;
            } else {
                state.videoRatings[video.id] = -5;
                state.likedVideos = state.likedVideos.filter(v => v.id !== video.id);
                graphRating = -1;
                evictPoolForDislike(
                    video.discoveryTopic || video._topic || video.topic,
                    video.channelName
                );
                recordChannelNegativeFromVideo(video, "dislike");
            }
            graphProcessRating(state.ontologyGraph, {
                ...video,
                matchedTopics: video._matchedTopics || video.matchedTopics || []
            }, graphRating);
            saveOntologyGraph();
            saveVideoRatings();
            saveLikedVideos();
            syncPlayerSidebarRatingUI(video.id);
            syncVideoCardRatingUI(video.id);
            if (state.currentView === "liked-videos") renderLikedVideosView();
        });
    }

    const btnSub = sidebar.querySelector(".sidebar-btn-subscribe");
    if (btnSub) {
        btnSub.addEventListener("click", (e) => {
            e.preventDefault();
            e.stopPropagation();
            if (isSubscribed) {
                state.channels = state.channels.filter(ch => ch.id !== videoChannelId && ch.name !== videoChannelName);
            } else {
                state.channels.push({ id: videoChannelId, name: videoChannelName });
            }
            saveChannels();
            updateSubCount();
            renderChannelsList();
            renderPlayerSidebar(inlinePlayer, video);
        });
    }

    const btnTopic = sidebar.querySelector(".sidebar-btn-topic");
    if (btnTopic && isTopicActive) {
        btnTopic.addEventListener("click", (e) => {
            e.preventDefault();
            e.stopPropagation();
            if (videoTopic) {
                state.topics = state.topics.filter(t => t.phrase.toLowerCase() !== videoTopic.toLowerCase());
                saveTopics();
                renderTopicsList();
                if (typeof renderPreferencesLists === 'function') {
                    renderPreferencesLists(document.getElementById("input-topic-search")?.value || "");
                }
                renderPlayerSidebar(inlinePlayer, video);
            }
        });
    }

    const btnBlock = sidebar.querySelector(".sidebar-btn-block");
    if (btnBlock) {
        btnBlock.addEventListener("click", (e) => {
            e.preventDefault();
            e.stopPropagation();
            if (!state.blockedChannels.some(bc => bc.id === videoChannelId)) {
                state.blockedChannels.push({ id: videoChannelId, name: videoChannelName });
                saveBlocked();
                recordChannelNegativeFromVideo(video, "block");
                renderBlockedList();
            }
            showToast(`Blocked ${videoChannelName}`, "danger");
            closePlayer();
            renderFeed();
        });
    }
    renderQueueUI();
}

// Display Video in Inline Player (above feed, no overlay)
function playVideo(video) {
    // Get or create the inline player element
    const inlinePlayer = ensureInlinePlayer();

    // Use querySelector on the player element - never document.getElementById
    const playerWrapper = inlinePlayer.querySelector(".player-wrapper-box");
    const titleEl = inlinePlayer.querySelector(".player-title");
    const channelEl = inlinePlayer.querySelector(".player-channel");
    const statsEl = inlinePlayer.querySelector(".player-stats");

    if (titleEl) titleEl.textContent = video.title;
    if (channelEl) channelEl.textContent = video.channelName;
    if (statsEl) statsEl.textContent = "";

    const isSameVideo = state.currentlyPlayingId === video.id;
    const reqSeq = ++_playRequestSeq;
    if (_playStreamAbort) {
        try { _playStreamAbort.abort(); } catch (e) {}
        _playStreamAbort = null;
    }

    state.currentlyPlayingId = video.id;
    state.currentlyPlayingVideo = video;

    fetchAndRenderVideoStats(video, statsEl, reqSeq);

    if (playerWrapper && !isSameVideo) {
        if (state.settings && state.settings.preferDirectStream === true) {
            playerWrapper.innerHTML = '<div id="yt-player-element" style="width: 100%; height: 100%; min-height: 360px; display: flex; align-items: center; justify-content: center; background: #000; color: var(--text-muted); font-size: 0.9rem;">Loading player...</div>';
            playViaStreamProxy(video.id, playerWrapper, reqSeq).catch(() => {
                if (reqSeq !== _playRequestSeq) return;
                debug("[Player] Stream proxy failed, falling back to YouTube embed");
                playViaYouTubeEmbed(video.id, playerWrapper, reqSeq);
            });
        } else {
            // Default: YouTube native adaptive embed first (fast start + ABR,
            // reuses existing YT.Player iframe); restricted videos (101/150/152)
            // fall back automatically to /scraper/stream inside onError.
            playViaYouTubeEmbed(video.id, playerWrapper, reqSeq);
        }
    }

    renderPlayerSidebar(inlinePlayer, video);

    // Show and animate in
    state.isMiniplayer = false;
    document.body.classList.remove("miniplayer-mode");
    inlinePlayer.classList.remove("is-miniplayer");
    document.body.classList.add("watch-mode");
    inlinePlayer.classList.remove("hidden", "closing");
    inlinePlayer.style.display = "";
    updateMiniplayerButtonState(false);
    updateMiniplayerPlayButton(true);

    // Scroll the main content area so player is visible & apply custom width if saved
    const mainContent = document.querySelector(".main-content");
    if (mainContent) {
        mainContent.scrollTop = 0;
        const savedWidth = localStorage.getItem("watch-sidebar-width");
        if (savedWidth) {
            mainContent.style.gridTemplateColumns = `1fr 6px ${savedWidth}px`;
        } else {
            mainContent.style.gridTemplateColumns = ""; // Use CSS default
        }
    }

    // Playing a video is the STRONGEST browse signal, but it is still browsing:
    // it counts, it does not generate.
    const playedTopic = video.discoveryTopic || video._topic || video.topic;
    if (playedTopic) recordTopicSignal(playedTopic, "play", undefined, state.currentView || "watch");
    markFeedEvent(video.id, "play");
}

function ensureInlinePlayer() {
    let inlinePlayer = document.getElementById("inline-player");
    if (inlinePlayer) return inlinePlayer;
    // Dynamically create the inline player and insert before feed-section
    inlinePlayer = document.createElement("div");
    inlinePlayer.id = "inline-player";
    inlinePlayer.className = "inline-player";
    inlinePlayer.innerHTML = [
        '<div class="inline-player-inner">',
        '  <div class="inline-player-main">',
        '    <div class="inline-player-video">',
        '      <div class="player-wrapper-box"></div>',
        '      <div class="miniplayer-controls-overlay">',
        '        <div class="miniplayer-top-actions">',
        '          <button type="button" class="btn-miniplayer-expand" title="Expand to Watch Page (i)">' + icon("expand", 14) + '</button>',
        '          <button type="button" class="btn-miniplayer-close" title="Close Player">' + icon("x", 14) + '</button>',
        '        </div>',
        '        <button type="button" class="btn-miniplayer-playpause" title="Play/Pause">' + icon("pause", 20) + '</button>',
        '      </div>',
        '    </div>',
        '    <div class="inline-player-bar">',
        '      <div class="inline-player-meta">',
        '        <h2 class="player-title"></h2>',
        '        <p class="player-channel"></p>',
        '        <p class="player-stats" style="font-size: 0.85rem; color: var(--text-secondary); margin-top: 4px;"></p>',
        '      </div>',
        '      <div class="player-bar-actions" style="display: flex; gap: 0.5rem; align-items: center;">',
        '        <button type="button" class="btn btn-outline btn-sm btn-miniplayer-bar-playpause" title="Play/Pause" style="display: none;">' + icon("pause", 14) + '</button>',
        '        <button type="button" class="btn btn-outline btn-sm btn-toggle-miniplayer" title="Minimize to Miniplayer (i)">' + icon("miniplayer", 14) + ' <span class="btn-miniplayer-text">Miniplayer</span></button>',
        '        <button type="button" class="btn btn-primary btn-sm btn-open-youtube" title="Open Video on YouTube (New Tab)">' + icon("tv") + ' Watch on YouTube</button>',
        '        <button type="button" class="inline-player-close" title="Close Player">' + icon("x", 12) + ' Close</button>',
        '      </div>',
        '    </div>',
        '  </div>',
        '  <div class="inline-player-sidebar">',
        '  </div>',
        '</div>'
    ].join("");
    // Create resizer bar
    const resizer = document.createElement("div");
    resizer.id = "watch-resizer";
    resizer.className = "watch-resizer";

    // Insert before .feed-section inside .main-content
    const feedSection = document.querySelector(".feed-section");
    if (feedSection && feedSection.parentNode) {
        feedSection.parentNode.insertBefore(inlinePlayer, feedSection);
        feedSection.parentNode.insertBefore(resizer, feedSection);
    } else {
        const mainContent = document.querySelector(".main-content");
        if (mainContent) {
            mainContent.appendChild(inlinePlayer);
            mainContent.appendChild(resizer);
        }
    }

    // Setup resizer dragging logic (pointer events, rAF-throttled, persist on pointerup)
    let isDragging = false;
    let resizeRaf = 0;
    let pendingRightWidth = null;
    resizer.addEventListener("pointerdown", (e) => {
        e.preventDefault();
        isDragging = true;
        resizer.classList.add("dragging");
        resizer.setPointerCapture(e.pointerId);
    });

    resizer.addEventListener("pointermove", (e) => {
        if (!isDragging) return;
        const mainContent = document.querySelector(".main-content");
        if (!mainContent) return;

        const rect = mainContent.getBoundingClientRect();
        const minRight = 300; // minimum width of feed-section in px
        const minLeft = 400;  // minimum width of inline-player in px

        let rightWidth = rect.right - e.clientX;
        if (rightWidth < minRight) rightWidth = minRight;
        if (rect.width - rightWidth < minLeft) rightWidth = rect.width - minLeft;

        pendingRightWidth = Math.round(rightWidth);
        if (!resizeRaf) {
            resizeRaf = requestAnimationFrame(() => {
                resizeRaf = 0;
                if (pendingRightWidth !== null) {
                    mainContent.style.gridTemplateColumns = `1fr 6px ${pendingRightWidth}px`;
                }
            });
        }
    });

    const stopDragging = (e) => {
        if (isDragging) {
            isDragging = false;
            resizer.classList.remove("dragging");
            if (pendingRightWidth !== null) {
                localStorage.setItem("watch-sidebar-width", String(pendingRightWidth));
                pendingRightWidth = null;
            }
            try {
                resizer.releasePointerCapture(e.pointerId);
            } catch (err) {}
        }
    };

    resizer.addEventListener("pointerup", stopDragging);
    resizer.addEventListener("pointercancel", stopDragging);

    // Bind close buttons
    inlinePlayer.querySelectorAll(".inline-player-close, .btn-miniplayer-close").forEach(btn => {
        btn.addEventListener("click", (e) => {
            e.stopPropagation();
            closePlayer();
        });
    });

    // Bind toggle miniplayer button
    const btnToggleMini = inlinePlayer.querySelector(".btn-toggle-miniplayer");
    if (btnToggleMini) {
        btnToggleMini.addEventListener("click", (e) => {
            e.stopPropagation();
            toggleMiniplayerMode();
        });
    }

    // Bind expand miniplayer button
    const btnExpandMini = inlinePlayer.querySelector(".btn-miniplayer-expand");
    if (btnExpandMini) {
        btnExpandMini.addEventListener("click", (e) => {
            e.stopPropagation();
            setMiniplayerMode(false);
        });
    }

    // Bind miniplayer play/pause buttons
    inlinePlayer.querySelectorAll(".btn-miniplayer-playpause, .btn-miniplayer-bar-playpause").forEach(btn => {
        btn.addEventListener("click", (e) => {
            e.stopPropagation();
            toggleVideoPlayback();
        });
    });

    // Clicking anywhere on miniplayer (except controls/buttons) expands it back to watch mode
    inlinePlayer.addEventListener("click", (e) => {
        if (!state.isMiniplayer) return;
        if (e.target.closest("button") || e.target.closest("a")) return;
        setMiniplayerMode(false);
    });

    // Bind open on YouTube button
    const btnOpenYoutube = inlinePlayer.querySelector(".btn-open-youtube");
    if (btnOpenYoutube) {
        btnOpenYoutube.addEventListener("click", () => {
            if (state.currentlyPlayingId) {
                window.open(`https://www.youtube.com/watch?v=${state.currentlyPlayingId}`, "_blank");
                if (window.logYouTubeLaunch) window.logYouTubeLaunch(state.currentlyPlayingId);
            }
        });
    }
    return inlinePlayer;
}

function setMiniplayerMode(enable) {
    const inlinePlayer = document.getElementById("inline-player");
    if (!inlinePlayer) return;
    const mainContent = document.querySelector(".main-content");

    if (enable) {
        if (!state.currentlyPlayingId) return;
        document.body.classList.remove("watch-mode");
        document.body.classList.add("miniplayer-mode");
        inlinePlayer.classList.add("is-miniplayer");
        inlinePlayer.classList.remove("hidden");
        inlinePlayer.style.display = "";
        state.isMiniplayer = true;

        if (mainContent) {
            mainContent.style.gridTemplateColumns = ""; // Restore full-width feed
        }
        updateMiniplayerButtonState(true);
        // Miniplayer mode lets background preloading resume while browsing.
        onPlaybackInactive();
    } else {
        document.body.classList.remove("miniplayer-mode");
        inlinePlayer.classList.remove("is-miniplayer");
        state.isMiniplayer = false;

        if (state.currentlyPlayingId) {
            document.body.classList.add("watch-mode");
            if (mainContent) {
                const savedWidth = localStorage.getItem("watch-sidebar-width");
                if (savedWidth) {
                    mainContent.style.gridTemplateColumns = `1fr 6px ${savedWidth}px`;
                } else {
                    mainContent.style.gridTemplateColumns = "";
                }
            }
        }
        updateMiniplayerButtonState(false);
    }
}

function toggleMiniplayerMode() {
    if (!state.currentlyPlayingId) return;
    setMiniplayerMode(!state.isMiniplayer);
}

function updateMiniplayerButtonState(isMiniplayer) {
    const inlinePlayer = document.getElementById("inline-player");
    if (!inlinePlayer) return;
    const toggleBtn = inlinePlayer.querySelector(".btn-toggle-miniplayer");
    if (toggleBtn) {
        if (isMiniplayer) {
            toggleBtn.innerHTML = icon("expand", 14) + ' <span class="btn-miniplayer-text">Expand</span>';
            toggleBtn.setAttribute("title", "Expand to Watch Page (i)");
        } else {
            toggleBtn.innerHTML = icon("miniplayer", 14) + ' <span class="btn-miniplayer-text">Miniplayer</span>';
            toggleBtn.setAttribute("title", "Minimize to Miniplayer (i)");
        }
    }
}

function updateMiniplayerPlayButton(isPlaying) {
    const inlinePlayer = document.getElementById("inline-player");
    if (!inlinePlayer) return;
    const playPauseBtns = inlinePlayer.querySelectorAll(".btn-miniplayer-playpause, .btn-miniplayer-bar-playpause");
    playPauseBtns.forEach(btn => {
        btn.innerHTML = isPlaying ? icon("pause", 18) : icon("play", 18);
        btn.setAttribute("title", isPlaying ? "Pause (k)" : "Play (k)");
    });
}

function toggleVideoPlayback() {
    const inlinePlayer = document.getElementById("inline-player");
    if (!inlinePlayer) return;
    const videoEl = inlinePlayer.querySelector("video");
    if (videoEl) {
        if (videoEl.paused) {
            videoEl.play().catch(() => {});
            updateMiniplayerPlayButton(true);
        } else {
            videoEl.pause();
            updateMiniplayerPlayButton(false);
        }
        return;
    }
    if (window.ytPlayer && typeof window.ytPlayer.getPlayerState === "function") {
        try {
            const playerState = window.ytPlayer.getPlayerState();
            if (playerState === 1) { // playing
                window.ytPlayer.pauseVideo();
                updateMiniplayerPlayButton(false);
            } else {
                window.ytPlayer.playVideo();
                updateMiniplayerPlayButton(true);
            }
        } catch (err) {
            console.warn("Could not toggle YT player playback:", err);
        }
    }
}

function setupKeyboardShortcuts() {
    window.addEventListener("keydown", (e) => {
        const target = e.target;
        if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable || target.tagName === "SELECT")) {
            return;
        }
        if (e.altKey || e.ctrlKey || e.metaKey) return;

        if (e.key === "i" || e.key === "I") {
            if (state.currentlyPlayingId) {
                e.preventDefault();
                toggleMiniplayerMode();
            }
        } else if (e.key === "Escape") {
            if (state.isMiniplayer) {
                e.preventDefault();
                setMiniplayerMode(false);
            }
        }
    });
}

function buildPlayerSidebarHtml(video, currentRating, isSubscribed, topicBtnHtml) {
    return `
            <div class="sidebar-meta" style="font-size: 0.8rem; color: var(--text-muted); margin-bottom: 0.5rem; border-bottom: 1px solid var(--card-border); padding-bottom: 0.5rem; display: none;">
                <!-- Publish date removed -->
            </div>
            <div class="sidebar-description-box">
                ${escapeHTML(video.description || "No description available.").replace(/\n/g, '<br>')}
            </div>
            <div class="sidebar-actions-grid">
                <button type="button" class="btn btn-sm sidebar-btn-like${currentRating === 5 ? ' active' : ''}">
                    <svg class="icon-svg" style="width: 14px; height: 14px; margin-right: 6px;" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 9V5a3 3 0 0 0-3-3l-4 9v11h11.28a2 2 0 0 0 2-1.7l1.38-9a2 2 0 0 0-2-2.3zM7 22H4a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2h3"></path></svg>
                    Like
                </button>
                <button type="button" class="btn btn-sm sidebar-btn-dislike${currentRating === -5 ? ' active' : ''}">
                    <svg class="icon-svg" style="width: 14px; height: 14px; margin-right: 6px;" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 15v4a3 3 0 0 0 3 3l4-9V2H5.72a2 2 0 0 0-2 1.7l-1.38 9a2 2 0 0 0 2 2.3zm12-3h3a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-3"></path></svg>
                    Dislike
                </button>
                <button type="button" class="btn btn-sm sidebar-btn-subscribe${isSubscribed ? ' active' : ''}">
                    ${isSubscribed ? `
                        <svg class="icon-svg" style="width: 14px; height: 14px; margin-right: 6px;" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"></path><circle cx="8.5" cy="7" r="4"></circle><line x1="23" y1="11" x2="17" y2="11"></line></svg>
                        Unsubscribe
                    ` : `
                        <svg class="icon-svg" style="width: 14px; height: 14px; margin-right: 6px;" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"></path><circle cx="8.5" cy="7" r="4"></circle><line x1="20" y1="8" x2="20" y2="14"></line><line x1="23" y1="11" x2="17" y2="11"></line></svg>
                        Subscribe
                    `}
                </button>
                <button type="button" class="btn btn-sm sidebar-btn-playlist">
                    <svg class="icon-svg" style="width: 14px; height: 14px; margin-right: 6px;" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"></path></svg>
                    Save
                </button>
            </div>
            <div class="sidebar-actions-row">
            ${topicBtnHtml}
            <button type="button" class="btn btn-sm btn-danger sidebar-btn-block">
                <svg class="icon-svg" style="width: 14px; height: 14px; margin-right: 6px;" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><line x1="4.93" y1="4.93" x2="19.07" y2="19.07"></line></svg>
                Block Channel
            </button>
            </div>

            <div class="sidebar-queue-section" style="margin-top: 1.25rem; border-top: 1px solid var(--card-border); padding-top: 1rem;">
                <h4 style="font-size: 0.85rem; font-weight: 600; text-transform: uppercase; letter-spacing: 0.05em; color: var(--text-secondary); margin-bottom: 0.75rem; display: flex; justify-content: space-between; align-items: center;">
                    <span style="display: inline-flex; align-items: center; gap: 6px;">
                        <svg class="icon-svg" style="width: 14px; height: 14px; color: var(--accent);" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"></circle><polyline points="12 6 12 12 16 14"></polyline></svg>
                        Play Queue (<span class="queue-count">0</span>)
                    </span>
                    <div style="display: flex; gap: 0.4rem; align-items: center;">
                        <button type="button" class="btn-save-queue btn-primary btn-sm" style="padding: 2px 6px; font-size: 0.7rem; border-radius: 4px; display: none;">Save</button>
                        <button type="button" class="btn-clear-queue btn-danger btn-sm" style="padding: 2px 6px; font-size: 0.7rem; border-radius: 4px; display: none;">Clear</button>
                    </div>
                </h4>
                <div class="sidebar-queue-list" style="display: flex; flex-direction: column; gap: 0.5rem; max-height: 250px; overflow-y: auto; padding-right: 0.25rem;">
                </div>
            </div>
    `;
}

// ── Stream Proxy Player (bypasses age/embed restrictions) ─────────
async function playViaStreamProxy(videoId, playerWrapper, reqSeq) {
    const expectedSeq = typeof reqSeq === "number" ? reqSeq : _playRequestSeq;
    debug(`[Stream Proxy] Attempting direct stream for ${videoId}...`);

    const controller = new AbortController();
    _playStreamAbort = controller;
    const timeoutId = setTimeout(() => controller.abort(), 6000);

    try {
        const response = await fetch(`/scraper/stream/${videoId}`, {
            signal: controller.signal
        });
        clearTimeout(timeoutId);
        if (expectedSeq !== _playRequestSeq) return;

        if (!response.ok) {
            const errText = await response.text().catch(() => "");
            throw new Error(`Stream proxy returned ${response.status}: ${errText.substring(0, 200)}`);
        }

        const streamInfo = await response.json();
        if (expectedSeq !== _playRequestSeq) return;

        if (!streamInfo.url) {
            throw new Error("No stream URL in response");
        }

        debug(`[Stream Proxy] Got direct URL for ${videoId} (${streamInfo.width || "?"}x${streamInfo.height || "?"}, cached: ${streamInfo.cached})`);

        // Destroy any existing YT player
        if (window.ytPlayer) {
            try { window.ytPlayer.destroy(); } catch (e) {}
            window.ytPlayer = null;
        }
        _ytCurrentVideoId = null;

        // Create native HTML5 video player
        playerWrapper.innerHTML = `
            <video id="yt-player-element"
                   src="${streamInfo.url}"
                   autoplay
                   controls
                   playsinline
                   style="width: 100%; height: 100%; min-height: 360px; background: #000; outline: none;"
                   controlsList="nodownload">
                Your browser does not support HTML5 video.
            </video>`;

        const videoEl = playerWrapper.querySelector("video");
        if (videoEl) {
            videoEl.addEventListener("play", () => {
                state.isVideoPlaying = true;
                updateMiniplayerPlayButton(true);
            });
            videoEl.addEventListener("pause", () => {
                state.isVideoPlaying = false;
                updateMiniplayerPlayButton(false);
                onPlaybackInactive();
            });

            // Handle video end -> play next from queue
            videoEl.addEventListener("ended", () => {
                state.isVideoPlaying = false;
                onPlaybackInactive();
                playNextFromQueue();
            });

            // Handle playback errors (likely CORS / 403) -> fall back to YouTube embed
            videoEl.addEventListener("error", (e) => {
                if (expectedSeq !== _playRequestSeq) return;
                console.warn(`[Stream Proxy] Video playback error for ${videoId}:`, e);
                debug("[Stream Proxy] Falling back to YouTube embed due to playback error");
                playViaYouTubeEmbed(videoId, playerWrapper, expectedSeq);
            });

            // Attempt to start playback
            videoEl.play().catch(err => {
                console.warn(`[Stream Proxy] Autoplay blocked for ${videoId}:`, err.message);
            });
        }

        showToast("Playing via direct stream (bypasses restrictions)", "info");

    } catch (err) {
        clearTimeout(timeoutId);
        if (err && err.name === "AbortError" && expectedSeq !== _playRequestSeq) return;
        console.warn(`[Stream Proxy] Failed for ${videoId}:`, err.message);
        throw err; // Propagate so the caller falls back
    } finally {
        if (_playStreamAbort === controller) _playStreamAbort = null;
    }
}

function renderRestrictedVideoFallback(videoId, playerWrapper) {
    const host = (playerWrapper && playerWrapper.querySelector("#yt-player-element")) || playerWrapper;
    if (host) {
        const target = host.id === "yt-player-element" && host.parentNode ? host.parentNode : host;
        target.innerHTML = `
            <div class="restricted-mode-panel" style="display: flex; flex-direction: column; align-items: center; justify-content: center; width: 100%; height: 100%; min-height: 360px; background: var(--bg-elevated); border: 1px solid var(--card-border); border-radius: 8px; text-align: center; padding: 2rem;">
                <div class="empty-icon">${icon("tv", 48)}</div>
                <h3 style="margin-bottom: 0.5rem; color: var(--text-primary);">Playing in New Tab</h3>
                <p style="color: var(--text-muted); margin-bottom: 1.5rem; max-width: 400px;">This video is restricted and has opened in a new tab.</p>
                <button class="btn btn-primary" onclick="window.open('https://www.youtube.com/watch?v=${videoId}', '_blank'); if(window.logYouTubeLaunch) window.logYouTubeLaunch('${videoId}');">Re-open Tab</button>
            </div>
        `;
    }
    if (window.logYouTubeLaunch) window.logYouTubeLaunch(videoId);
    window.open(`https://www.youtube.com/watch?v=${videoId}`, '_blank');
}

// ── YouTube IFrame API Embed (primary adaptive player, reused in-place) ──
function playViaYouTubeEmbed(videoId, playerWrapper, reqSeq) {
    const expectedSeq = typeof reqSeq === "number" ? reqSeq : _playRequestSeq;
    if (expectedSeq !== _playRequestSeq) return;
    debug(`[Player] Using YouTube IFrame embed for ${videoId}`);

    // Clean up any HTML5 video element from a previous direct-stream fallback
    const existingVideo = playerWrapper.querySelector("video");
    if (existingVideo) {
        existingVideo.pause();
        existingVideo.src = "";
    }

    // Reuse existing YT.Player iframe via loadVideoById() instead of destroying
    // and recreating the entire YouTube iframe on every video switch.
    if (
        !existingVideo &&
        window.ytPlayer &&
        typeof window.ytPlayer.loadVideoById === "function" &&
        typeof window.ytPlayer.getIframe === "function"
    ) {
        try {
            const iframe = window.ytPlayer.getIframe();
            const isMounted = iframe && (!playerWrapper.contains || playerWrapper.contains(iframe) || iframe.parentNode === playerWrapper);
            if (isMounted) {
                _ytCurrentVideoId = videoId;
                window.ytPlayer.loadVideoById(videoId);
                return;
            }
        } catch (err) {
            debug("[Player] Could not reuse existing ytPlayer, recreating:", err && err.message);
        }
    }

    playerWrapper.innerHTML = '<div id="yt-player-element" style="width: 100%; height: 100%; min-height: 360px;"></div>';

    loadYouTubeApi().then((YT) => {
        if (expectedSeq !== _playRequestSeq || !YT || !YT.Player) return;
        const playerEl = document.getElementById("yt-player-element");
        if (!playerEl) return;

        // Clean up old player if it existed
        if (window.ytPlayer) {
            try { window.ytPlayer.destroy(); } catch (e) {}
            window.ytPlayer = null;
        }

        _ytCurrentVideoId = videoId;
        window.ytPlayer = new YT.Player('yt-player-element', {
            height: '100%',
            width: '100%',
            videoId: videoId,
            playerVars: {
                autoplay: 1,
                rel: 0,
                modestbranding: 1,
                playsinline: 1
            },
            events: {
                onStateChange: (event) => {
                    if (event.data === YT.PlayerState.ENDED) {
                        state.isVideoPlaying = false;
                        onPlaybackInactive();
                        playNextFromQueue();
                    } else if (event.data === YT.PlayerState.PLAYING) {
                        state.isVideoPlaying = true;
                        updateMiniplayerPlayButton(true);
                    } else if (event.data === YT.PlayerState.PAUSED) {
                        state.isVideoPlaying = false;
                        updateMiniplayerPlayButton(false);
                        onPlaybackInactive();
                    }
                },
                onError: (event) => {
                    const activeId = _ytCurrentVideoId || videoId;
                    const code = event && event.data;
                    console.warn(`[Player] YouTube embed failed with error code ${code} for ${activeId}`);
                    // Codes 101 / 150 / 152 indicate owner embed restriction or age gate:
                    // fall back to /scraper/stream automatically before opening a new tab.
                    if (code === 101 || code === 150 || code === 152) {
                        const fallbackSeq = _playRequestSeq;
                        showToast("Embed restricted — trying direct stream...", "info");
                        playViaStreamProxy(activeId, playerWrapper, fallbackSeq).catch(() => {
                            if (fallbackSeq !== _playRequestSeq) return;
                            showToast("YouTube embed restricted. Opening popup...", "warning");
                            renderRestrictedVideoFallback(activeId, playerWrapper);
                        });
                        return;
                    }
                    showToast("YouTube embed restricted. Opening popup...", "warning");
                    renderRestrictedVideoFallback(activeId, playerWrapper);
                }
            }
        });
    });
}

function closePlayer() {
    const inlinePlayer = document.getElementById("inline-player");
    if (!inlinePlayer) return;
    _playRequestSeq += 1;
    if (_playStatsAbort) { try { _playStatsAbort.abort(); } catch (e) {} _playStatsAbort = null; }
    if (_playStreamAbort) { try { _playStreamAbort.abort(); } catch (e) {} _playStreamAbort = null; }
    _ytCurrentVideoId = null;

    document.body.classList.remove("watch-mode");
    document.body.classList.remove("miniplayer-mode");
    inlinePlayer.classList.remove("is-miniplayer");
    state.isMiniplayer = false;
    state.isVideoPlaying = false;
    
    // Reset gridTemplateColumns on close
    const mainContent = document.querySelector(".main-content");
    if (mainContent) {
        mainContent.style.gridTemplateColumns = "";
    }

    inlinePlayer.classList.add("closing");
    state.currentlyPlayingId = null;
    state.currentlyPlayingVideo = null;
    onPlaybackInactive();
    setTimeout(() => {
        if (state.currentlyPlayingId) return; // A new video started before close animation finished
        inlinePlayer.classList.add("hidden");
        inlinePlayer.classList.remove("closing");
        const pw = inlinePlayer.querySelector(".player-wrapper-box");
        if (pw) pw.innerHTML = ""; // Stops playback
        if (window.ytPlayer) {
            try {
                window.ytPlayer.destroy();
            } catch (e) {
                console.error("Error destroying YT player:", e);
            }
            window.ytPlayer = null;
        }
    }, 250);
}

// ============================================================
//  PLAY QUEUE LOGIC & YT API LOADERS
// ============================================================

let ytApiPromise = null;
function loadYouTubeApi() {
    if (ytApiPromise) return ytApiPromise;
    ytApiPromise = new Promise((resolve) => {
        if (window.YT && window.YT.Player) {
            resolve(window.YT);
            return;
        }
        
        // Define or chain window.onYouTubeIframeAPIReady
        const previousCallback = window.onYouTubeIframeAPIReady;
        window.onYouTubeIframeAPIReady = function() {
            if (previousCallback) previousCallback();
            resolve(window.YT);
        };

        // Check if script already exists
        const scripts = document.getElementsByTagName('script');
        let exists = false;
        for (let i = 0; i < scripts.length; i++) {
            if (scripts[i].src === 'https://www.youtube.com/iframe_api') {
                exists = true;
                break;
            }
        }
        
        if (!exists) {
            const tag = document.createElement('script');
            tag.src = 'https://www.youtube.com/iframe_api';
            const firstScriptTag = document.getElementsByTagName('script')[0];
            if (firstScriptTag && firstScriptTag.parentNode) {
                firstScriptTag.parentNode.insertBefore(tag, firstScriptTag);
            } else {
                document.head.appendChild(tag);
            }
        }
    });
    return ytApiPromise;
}

function playNextFromQueue() {
    if (state.queue && state.queue.length > 0) {
        const nextVideo = state.queue.shift();
        saveQueue();
        playVideo(nextVideo);
        renderQueueUI();
    } else {
        closePlayer();
        showToast("Queue finished", "info");
    }
}

function addToQueue(video, playNext = false) {
    if (state.queue.some(v => v.id === video.id)) {
        showToast("Already in Play Queue", "info");
        return;
    }
    
    // Check if the video is currently playing
    const inlinePlayer = document.getElementById("inline-player");
    const isPlayingCurrent = inlinePlayer && !inlinePlayer.classList.contains("hidden") && window.ytPlayer && window.ytPlayer.getVideoData && window.ytPlayer.getVideoData().video_id === video.id;
    if (isPlayingCurrent) {
        showToast("Currently playing this video", "info");
        return;
    }
    
    if (playNext) {
        state.queue.unshift(video);
        showToast("⏳ Will play next", "success");
    } else {
        state.queue.push(video);
        showToast("⏳ Added to Play Queue", "success");
    }
    
    saveQueue();
    renderQueueUI();
}

function renderQueueUI() {
    const inlinePlayer = document.getElementById("inline-player");
    if (!inlinePlayer) return;
    
    const countEl = inlinePlayer.querySelector(".queue-count");
    const listEl = inlinePlayer.querySelector(".sidebar-queue-list");
    const clearBtn = inlinePlayer.querySelector(".btn-clear-queue");
    const saveBtn = inlinePlayer.querySelector(".btn-save-queue");
    
    if (!listEl) return;
    
    if (countEl) countEl.textContent = state.queue.length;
    
    if (state.queue.length === 0) {
        listEl.innerHTML = `<p style="font-size: 0.75rem; color: var(--text-muted); text-align: center; padding: 1rem 0;">Queue is empty.</p>`;
        if (clearBtn) clearBtn.style.display = "none";
        if (saveBtn) saveBtn.style.display = "none";
        return;
    }
    
    if (clearBtn) {
        clearBtn.style.display = "block";
        if (!clearBtn.dataset.hooked) {
            clearBtn.dataset.hooked = "true";
            clearBtn.onclick = (e) => {
                e.stopPropagation();
                state.queue = [];
                saveQueue();
                renderQueueUI();
                showToast("Play Queue cleared", "info");
            };
        }
    }
    
    if (saveBtn) {
        saveBtn.style.display = "block";
        if (!saveBtn.dataset.hooked) {
            saveBtn.dataset.hooked = "true";
            saveBtn.onclick = (e) => {
                e.stopPropagation();
                showPlaylistModal([...state.queue]);
            };
        }
    }
    
    listEl.innerHTML = "";
    state.queue.forEach((v, index) => {
        const queueItemEl = document.createElement("div");
        queueItemEl.className = "queue-item";
        queueItemEl.style.display = "flex";
        queueItemEl.style.alignItems = "center";
        queueItemEl.style.gap = "0.5rem";
        queueItemEl.style.padding = "0.4rem";
        queueItemEl.style.borderRadius = "4px";
        queueItemEl.style.background = "var(--bg-elevated)";
        queueItemEl.style.border = "1px solid var(--border-subtle)";
        queueItemEl.style.cursor = "pointer";
        queueItemEl.style.position = "relative";
        
        queueItemEl.innerHTML = `
            <img src="https://i.ytimg.com/vi/${v.id}/default.jpg" style="width: 50px; aspect-ratio: 16/9; object-fit: cover; border-radius: 2px; flex-shrink: 0;" alt="${escapeHTML(v.title)}">
            <div style="flex: 1; min-width: 0;">
                <div style="font-size: 0.75rem; font-weight: 500; color: var(--text-primary); display: -webkit-box; -webkit-line-clamp: 2; line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; line-height: 1.3;">
                    ${escapeHTML(v.title)}
                </div>
                <div style="font-size: 0.65rem; color: var(--text-muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; margin-top: 0.15rem;">
                    ${escapeHTML(v.channelName)}
                </div>
            </div>
            <button class="btn-remove-queue" style="background: transparent; border: none; color: var(--text-muted); font-size: 0.85rem; cursor: pointer; padding: 0.2rem 0.4rem; display: flex; align-items: center; justify-content: center; flex-shrink: 0;" title="Remove from Queue">${icon("x", 12)}</button>
        `;
        
        queueItemEl.onclick = (e) => {
            if (e.target.classList.contains("btn-remove-queue")) return;
            state.queue.splice(index, 1);
            saveQueue();
            playVideo(v);
            renderQueueUI();
        };
        
        queueItemEl.querySelector(".btn-remove-queue").onclick = (e) => {
            e.stopPropagation();
            state.queue.splice(index, 1);
            saveQueue();
            renderQueueUI();
            showToast("Removed from Queue", "info");
        };
        
        listEl.appendChild(queueItemEl);
    });
}

function triggerGlobalSearch(query) {
    if (!query) return;

    // `before:2015` / `after:2010` tokens are an era window, not part of the
    // query text. See app/eraWindow.js: the tokens become the scraper's
    // published_after/published_before and are stripped from the search.
    query = query.trim();
    let eraRange = null;
    if (typeof WGEraWindow !== "undefined" && WGEraWindow && typeof WGEraWindow.parse === "function") {
        const parsed = WGEraWindow.parse(query, Date.now());
        if (parsed && (parsed.after || parsed.before)) {
            eraRange = { after: parsed.after, before: parsed.before };
            // Strip the token even when it is the whole search: `before:2015`
            // alone names no topic, and searching the literal token would
            // return results for the operator instead of the era. The guard
            // below asks for a phrase instead.
            query = (parsed.text || "").trim();
        }
    }
    if (!query) {
        updateStatusText("Add a topic with the era window, e.g. \"lofi before:2015\".");
        return;
    }
    state.searchEraRange = eraRange;
    const searchLabel = eraRange && WGEraWindow && typeof WGEraWindow.describe === "function"
        ? `${query} (${WGEraWindow.describe(eraRange)})`
        : query;

    // Session results are cached per phrase, not per window, so a fresh search
    // must drop the old window's page before rendering — otherwise an era
    // change would replay the previous (unbounded or differently bounded)
    // results. Pagination reuses the same phrase key within one search.
    const _phraseKey = query.toLowerCase();
    delete sessionTopicSearchCache[_phraseKey];
    delete topicSearchPageTokens[_phraseKey];
    
    // If watching a video, minimize to floating miniplayer so search results have full width
    if (state.currentlyPlayingId && document.body.classList.contains("watch-mode")) {
        setMiniplayerMode(true);
    }

    // Append to search history, keeping max 10 (shared with Discover search)
    recordSearchHistoryEntry(searchLabel);
    
    // Switch navigation active states (clear active highlight on menu)
    document.querySelectorAll(".nav-item").forEach(btn => btn.classList.remove("active"));
    
    state.currentView = "search_" + query;
    document.getElementById("current-view-title").textContent = `Search: "${searchLabel}"`;
    state.discoverBatchIndex = 0;
    state.discoverMaxReached = false;
    
    // Trigger rendering (which will show loading spinner and fetch discovery)
    renderFeed();
    
    // Searching counts as intent, but one search is not a mandate to generate.
    // The topic expands once the user has come back to it SIGNAL_THRESHOLDS.open
    // times — see recordTopicSignal.
    recordTopicSignal(query, "open", undefined, "search");

    // Auto-sync feeds on search
    syncFeeds();
}

// Parse OPML uploaded file and import channels
function handleOPMLFile(file) {
    const reader = new FileReader();
    reader.onload = (e) => {
        try {
            const parser = new DOMParser();
            const xmlDoc = parser.parseFromString(e.target.result, "text/xml");
            const outlines = xmlDoc.querySelectorAll("outline[xmlUrl]");
            
            let addedCount = 0;
            outlines.forEach(outline => {
                const xmlUrl = outline.getAttribute("xmlUrl");
                const channelTitle = outline.getAttribute("title") || outline.getAttribute("text") || "Unknown Channel";
                
                // Extract channel_id query param
                const match = xmlUrl.match(/[?&]channel_id=(UC[A-Za-z0-9_-]{22})/);
                if (match && match[1]) {
                    const id = match[1];
                    if (!state.channels.some(c => c.id === id)) {
                        state.channels.push({ name: channelTitle, id: id });
                        addedCount++;
                    }
                }
            });
            
            saveChannels();
            renderChannelsList();
            alert(`Imported ${addedCount} new channels successfully!`);
        } catch (err) {
            alert("Failed parsing OPML file: " + err.message);
        }
    };
    reader.readAsText(file);
}

// Settings Rendering lists
function renderChannelsList() {
    const list = document.getElementById("channels-list");
    list.innerHTML = "";
    
    state.channels.forEach((channel, idx) => {
        const row = document.createElement("div");
        row.className = "channel-row";
        row.innerHTML = `
            <div class="channel-info">
                <span class="channel-name">${escapeHTML(channel.name)}</span>
                <span class="channel-id">${channel.id}</span>
            </div>
            <button class="btn-remove" data-idx="${idx}">${icon("x", 12)}</button>
        `;
        
        row.querySelector(".btn-remove").addEventListener("click", (e) => {
            state.channels.splice(e.target.dataset.idx, 1);
            saveChannels();
            renderChannelsList();
        });
        list.appendChild(row);
    });
    
    document.getElementById("subscribed-count").textContent = state.channels.length;
}

// Escaped `text` with the first occurrence of query `q` (already lowercased)
// wrapped in a highlight span.
function highlightSearchMatchHtml(text, q) {
    if (q) {
        const idx = text.toLowerCase().indexOf(q);
        if (idx !== -1) {
            const before = escapeHTML(text.slice(0, idx));
            const match = escapeHTML(text.slice(idx, idx + q.length));
            const after = escapeHTML(text.slice(idx + q.length));
            return `${before}<span class="topic-search-highlight">${match}</span>${after}`;
        }
    }
    return escapeHTML(text);
}

function renderPreferencesLists(filterQuery) {
    const q = (filterQuery || "").trim().toLowerCase();
    
    const renderList = (containerId, topicsArray, deleteCallback) => {
        const container = document.getElementById(containerId);
        container.innerHTML = "";
        
        const filtered = q ? topicsArray.filter(t => t.toLowerCase().includes(q)) : topicsArray;
        
        if (filtered.length === 0) {
            const msg = q ? `No topics matching "${escapeHTML(q)}".` : "No topics added.";
            container.innerHTML = `<span style="color:var(--text-muted);font-size:0.85rem;">${msg}</span>`;
            return;
        }
        filtered.forEach(topic => {
            const row = document.createElement("div");
            row.className = "topic-row";
            row.style.marginBottom = "0.25rem";
            row.style.background = "var(--bg-elevated)";
            
            // Highlight matching text if searching
            const displayText = highlightSearchMatchHtml(topic, q);
            
            row.innerHTML = `
                <span class="topic-phrase" style="font-size:0.85rem;">${displayText}</span>
                <button class="btn-remove" data-phrase="${escapeHTML(topic)}">${icon("x", 12)}</button>
            `;
            row.querySelector(".btn-remove").addEventListener("click", (e) => {
                deleteCallback(e.target.dataset.phrase);
            });
            container.appendChild(row);
        });
    };

    renderList("liked-topics-list", state.likedTopics, (phrase) => {
        // "Remove from my liked list" is NOT "never show me this again" — this
        // used to call nukeDiscoverTopic, which burned the topic and demoted
        // every sibling sharing its identity. Now it just stops protecting the
        // topic from decay; burning stays available on the suggestion pills.
        state.likedTopics = state.likedTopics.filter(t => normalizeTopic(t) !== normalizeTopic(phrase));
        saveLikedTopics();
        renderPreferencesLists(q);
    });

    renderList("disliked-topics-list", state.dislikedTopics, (phrase) => {
        state.dislikedTopics = state.dislikedTopics.filter(t => t !== phrase);
        saveDislikedTopics();
        renderPreferencesLists(q);
    });

    // Burns render as their phrase (with a strike count when > 1); deleting
    // removes the RECORD, which is a full pardon rather than a parole.
    renderList("burned-queries-list",
        state.burnedQueries.map(b => { const r = burnRecord(b); return r.strikes > 1 ? `${r.q} (x${r.strikes})` : r.q; }),
        (label) => {
            const phrase = label.replace(/ \(x\d+\)$/, "");
            state.burnedQueries = state.burnedQueries.filter(b => burnRecord(b).q !== phrase);
            invalidateBurnedSignatures();
            saveBurnedQueries();
            renderPreferencesLists(q);
        });
}

function renderTopicsList(filterQuery) {
    const list = document.getElementById("topics-list");
    list.innerHTML = "";
    const q = (filterQuery || "").trim().toLowerCase();
    
    // Sort topics by weight descending
    let sortedTopics = [...state.topics].sort((a, b) => b.weight - a.weight);
    
    // Filter if search query provided
    if (q) {
        sortedTopics = sortedTopics.filter(t => t.phrase.toLowerCase().includes(q));
    }
    
    if (sortedTopics.length === 0 && q) {
        list.innerHTML = `<span style="color:var(--text-muted);font-size:0.85rem;">No legacy topics matching "${escapeHTML(q)}".</span>`;
        return;
    }
    
    sortedTopics.forEach(topic => {
        const row = document.createElement("div");
        row.className = "topic-row";
        
        const badgeClass = topic.weight >= 0 ? "positive" : "negative";
        const sign = topic.weight >= 0 ? "+" : "";
        
        // Highlight matching text if searching
        const displayText = highlightSearchMatchHtml(topic.phrase, q);
        
        row.innerHTML = `
            <span class="topic-phrase">${displayText}</span>
            <div class="topic-controls" style="display: flex; gap: 0.5rem; align-items: center;">
                <span class="topic-badge-weight ${badgeClass}">${sign}${topic.weight}</span>
                <button class="btn-like-legacy" data-phrase="${escapeHTML(topic.phrase)}" title="Move to Liked Topics" style="background: transparent; border: none; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; color: var(--accent); padding: 4px;">
                    <svg class="icon-svg" style="width: 14px; height: 14px;" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 9V5a3 3 0 0 0-3-3l-4 9v11h11.28a2 2 0 0 0 2-1.7l1.38-9a2 2 0 0 0-2-2.3zM7 22H4a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2h3"></path></svg>
                </button>
                <button class="btn-remove btn-remove-legacy" data-phrase="${escapeHTML(topic.phrase)}" title="Remove Topic">${icon("x", 12)}</button>
            </div>
        `;
        
        row.querySelector(".btn-like-legacy").addEventListener("click", (e) => {
            const phrase = e.target.dataset.phrase;
            state.topics = state.topics.filter(t => t.phrase !== phrase);
            saveTopics();
            
            const normalized = phrase.trim().toLowerCase();
            if (!state.likedTopics.includes(normalized)) {
                state.likedTopics.push(normalized);
                saveLikedTopics();
            }
            // Ensure it's not in disliked
            state.dislikedTopics = state.dislikedTopics.filter(t => t !== normalized);
            saveDislikedTopics();
            
            renderPreferencesLists(document.getElementById("input-topic-search")?.value || "");
            renderTopicsList(document.getElementById("input-legacy-topic-search")?.value || "");
        });

        row.querySelector(".btn-remove-legacy").addEventListener("click", (e) => {
            const phrase = e.target.dataset.phrase;
            nukeDiscoverTopic(phrase);
        });
        list.appendChild(row);
    });
}

// Export Settings to JSON file
function exportSettings() {
    const backup = {
        channels: state.channels,
        topics: state.topics,
        blockedChannels: state.blockedChannels,
        likedTopics: state.likedTopics,
        dislikedTopics: state.dislikedTopics,
        burnedQueries: state.burnedQueries
    };
    
    const blob = new Blob([JSON.stringify(backup, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    
    const a = document.createElement("a");
    a.href = url;
    a.download = "wallgarden-settings.json";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
}

// Import Settings from JSON file
function importSettings(file) {
    const reader = new FileReader();
    reader.onload = (e) => {
        try {
            const backup = JSON.parse(e.target.result);
            if (Array.isArray(backup.channels) && Array.isArray(backup.topics)) {
                state.channels = backup.channels;
                state.topics = backup.topics;
                state.blockedChannels = Array.isArray(backup.blockedChannels) ? backup.blockedChannels : [];
                if (Array.isArray(backup.likedTopics)) { state.likedTopics = backup.likedTopics; saveLikedTopics(); }
                if (Array.isArray(backup.dislikedTopics)) { state.dislikedTopics = backup.dislikedTopics; saveDislikedTopics(); }
                if (Array.isArray(backup.burnedQueries)) { state.burnedQueries = backup.burnedQueries.map(burnRecord); invalidateBurnedSignatures(); saveBurnedQueries(); }
                saveChannels();
                saveTopics();
                saveBlocked();
                
                renderChannelsList();
                renderTopicsList();
                renderBlockedList();
                renderPreferencesLists();
                alert("Settings restored successfully!");
            } else {
                throw new Error("Invalid format. Channels and Topics properties must be arrays.");
            }
        } catch (err) {
            alert("Restoration failed: " + err.message);
        }
    };
    reader.readAsText(file);
}

// Render Blocked Channels List in Settings
function renderBlockedList() {
    const list = document.getElementById("blocked-list");
    list.innerHTML = "";
    
    state.blockedChannels.forEach((bc, idx) => {
        const row = document.createElement("div");
        row.className = "channel-row";
        row.innerHTML = `
            <div class="channel-info">
                <span class="channel-name">${escapeHTML(bc.name)}</span>
                ${bc.id ? `<span class="channel-id">${bc.id}</span>` : ""}
            </div>
            <button class="btn-remove" data-idx="${idx}">${icon("x", 12)}</button>
        `;
        
        row.querySelector(".btn-remove").addEventListener("click", (e) => {
            state.blockedChannels.splice(e.target.dataset.idx, 1).forEach(tombstoneBlockedChannel);
            saveBlocked();
            renderBlockedList();
        });
        list.appendChild(row);
    });
    
    document.getElementById("blocked-count").textContent = state.blockedChannels.length;
}

// String & utility helper functions
function escapeHTML(str) {
    if (str === null || str === undefined) return "";
    return String(str).replace(/[&<>'"]/g, 
        tag => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[tag] || tag)
    );
}

function escapeRegExp(string) {
    return string.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function capitalizePhrase(str) {
    return str.split(' ').map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
}

function parseRelativeTime(str) {
    if (!str || typeof str !== 'string') return 0;
    
    const cleanStr = str.toLowerCase().trim()
        .replace(/^(streamed|premiered)\s+/, '')
        .replace(/s\s+ago$/, ' ago')
        .replace(/\s+ago$/, '');
    
    if (cleanStr === 'yesterday') {
        return Date.now() - 24 * 60 * 60 * 1000;
    }
    if (cleanStr === 'just now' || cleanStr === 'today') {
        return Date.now();
    }
    
    const parsed = Date.parse(cleanStr);
    if (!isNaN(parsed)) {
        return parsed;
    }
    
    const match = cleanStr.match(/^(\d+)\s*(s|sec|second|m|min|minute|h|hr|hour|d|day|w|wk|week|mo|month|y|yr|year)s?$/);
    if (!match) {
        return 0;
    }
    
    const value = parseInt(match[1], 10);
    const unit = match[2];
    
    const second = 1000;
    const minute = 60 * second;
    const hour = 60 * minute;
    const day = 24 * hour;
    const week = 7 * day;
    const month = 30 * day;
    const year = 365 * day;
    
    let msDiff = 0;
    switch (unit) {
        case 's': case 'sec': case 'second': msDiff = value * second; break;
        case 'm': case 'min': case 'minute': msDiff = value * minute; break;
        case 'h': case 'hr': case 'hour': msDiff = value * hour; break;
        case 'd': case 'day': msDiff = value * day; break;
        case 'w': case 'wk': case 'week': msDiff = value * week; break;
        case 'mo': case 'month': msDiff = value * month; break;
        case 'y': case 'yr': case 'year': msDiff = value * year; break;
    }
    
    return Date.now() - msDiff;
}

// Canonical publish timestamps are milliseconds (Date.parse of the feed's
// <published>). Some sync paths historically wrote seconds (Date.now()/1000),
// which renders as "56y ago" (≈1970). Heal those on read: a value in the
// ~1e9–1e12 window is unambiguously seconds — a real millisecond timestamp
// for any actual video is > 1e12 (year 2001+). Scales already-stored bad data
// too, not just newly synced videos.
function normalizeTimestamp(timestamp) {
    if (!timestamp || typeof timestamp !== "number") return timestamp;
    if (timestamp > 1e9 && timestamp < 1e12) return timestamp * 1000;
    return timestamp;
}

function getRelativeTime(timestamp) {
    timestamp = normalizeTimestamp(timestamp);
    if (!timestamp) return "";
    const diffMs = Date.now() - timestamp;
    if (diffMs < 0) return "Just now";
    
    const diffSec = Math.floor(diffMs / 1000);
    const diffMin = Math.floor(diffSec / 60);
    const diffHr = Math.floor(diffMin / 60);
    const diffDays = Math.floor(diffHr / 24);
    
    if (diffDays >= 365) {
        const years = Math.floor(diffDays / 365);
        return `${years}y ago`;
    }
    if (diffDays >= 30) {
        const months = Math.floor(diffDays / 30);
        return `${months}mo ago`;
    }
    if (diffDays >= 7) {
        const weeks = Math.floor(diffDays / 7);
        return `${weeks}w ago`;
    }
    if (diffDays > 0) return `${diffDays}d ago`;
    if (diffHr > 0) return `${diffHr}h ago`;
    if (diffMin > 0) return `${diffMin}m ago`;
    return "Just now";
}

function getVideoAge(timestamp) {
    timestamp = normalizeTimestamp(timestamp);
    if (!timestamp) return 0;
    return Date.now() - timestamp;
}

// Smart date formatting removed
function updateStatusText(text) {
    document.getElementById("dashboard-status-text").textContent = text;
}

// Fetch general YouTube search results for a topic in the background (CORS bypassed)
async function fetchTopicSearchDiscovery(topicPhrase, offset) {
    const cacheKey = topicPhrase.toLowerCase();
    offset = offset || 0;
    // sp=CAI%3D: upload-date sort, encoded exactly once.
    const url = `/youtube/results?search_query=${encodeURIComponent(topicPhrase)}&sp=CAI%3D`;
    if (DEBUG) debug(`[Search Debug] fetchTopicSearchDiscovery initiated for: "${topicPhrase}" (cacheKey: "${cacheKey}", offset: ${offset})`);
    if (topicSearchLoading[cacheKey]) {
        if (DEBUG) debug(`[Search Debug] fetchTopicSearchDiscovery already loading for "${cacheKey}". Aborting duplicate call.`);
        return;
    }
    topicSearchLoading[cacheKey] = true;
    
    updateStatusText(`Searching YouTube for "${topicPhrase}"...`);
    
    let videos = [];
    let success = false;
    
    // --- Google API Search Override ---
    if (state.settings.useGoogleApiSearch && GOOGLE_API_KEY) {
        try {
            updateStatusText(`Searching via Google API for "${topicPhrase}"...`);
            let pageTokenParam = "";
            if (offset > 0 && topicSearchPageTokens[cacheKey]) {
                pageTokenParam = `&pageToken=${topicSearchPageTokens[cacheKey]}`;
            }
            // Era window: the Data API takes RFC3339 instants, inclusive.
            // YYYYMMDD -> YYYY-MM-DDT00:00:00Z (start) / T23:59:59Z (end).
            let eraParam = "";
            if (state.searchEraRange && WGEraWindow && WGEraWindow.isActive(state.searchEraRange)) {
                const isoDay = (ymd, endOfDay) => `${ymd.slice(0, 4)}-${ymd.slice(4, 6)}-${ymd.slice(6, 8)}T${endOfDay ? "23:59:59" : "00:00:00"}Z`;
                if (state.searchEraRange.after) eraParam += `&publishedAfter=${encodeURIComponent(isoDay(state.searchEraRange.after, false))}`;
                if (state.searchEraRange.before) eraParam += `&publishedBefore=${encodeURIComponent(isoDay(state.searchEraRange.before, true))}`;
            }
            
            const searchUrl = `https://www.googleapis.com/youtube/v3/search?part=snippet&q=${encodeURIComponent(topicPhrase)}&type=video&maxResults=${DISCOVER_BATCH_SIZE}&key=${GOOGLE_API_KEY}${pageTokenParam}${eraParam}`;
            debug(`[Google API] Fetching search for "${topicPhrase}"`);
            
            const searchResp = await fetch(searchUrl);
            if (searchResp.status === 403) {
                console.warn("[Google API] Quota Exceeded or Forbidden. Falling back to yt-dlp.");
                state.settings.useGoogleApiSearch = false;
                const toggle = document.getElementById("toggle-use-google-api-search");
                if (toggle) toggle.checked = false;
                saveSettings();
                throw new Error("Quota Exceeded");
            }
            if (!searchResp.ok) throw new Error(`Google API returned ${searchResp.status}`);
            
            const searchData = await searchResp.json();
            topicSearchPageTokens[cacheKey] = searchData.nextPageToken || null;
            
            const items = searchData.items || [];
            if (items.length > 0) {
                const videoIds = items.map(i => i.id.videoId).join(",");
                // Fetch stats and durations
                const statsUrl = `https://www.googleapis.com/youtube/v3/videos?part=statistics,contentDetails&id=${videoIds}&key=${GOOGLE_API_KEY}`;
                const statsResp = await fetch(statsUrl);
                let statsData = { items: [] };
                if (statsResp.ok) statsData = await statsResp.json();
                
                const statsMap = {};
                for (const item of statsData.items || []) {
                    statsMap[item.id] = item;
                }
                
                if (!sessionTopicSearchCache[cacheKey]) {
                    sessionTopicSearchCache[cacheKey] = [];
                }
                const existingIds = new Set(sessionTopicSearchCache[cacheKey].map(v => v.id));
                
                for (const item of items) {
                    const id = item.id.videoId;
                    if (existingIds.has(id)) continue;
                    
                    const statItem = statsMap[id];
                    let durationSecs = 0;
                    if (statItem && statItem.contentDetails && statItem.contentDetails.duration) {
                        // Parse ISO 8601 duration (PT1H2M10S)
                        const match = statItem.contentDetails.duration.match(/PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/);
                        if (match) {
                            const h = parseInt(match[1] || '0');
                            const m = parseInt(match[2] || '0');
                            const s = parseInt(match[3] || '0');
                            durationSecs = h * 3600 + m * 60 + s;
                        }
                    }
                    
                    const video = {
                        id: id,
                        title: item.snippet.title,
                        channelName: item.snippet.channelTitle,
                        channelId: item.snippet.channelId,
                        published: item.snippet.publishedAt ? Date.parse(item.snippet.publishedAt) : null,
                        duration: durationSecs,
                        viewCount: statItem && statItem.statistics ? statItem.statistics.viewCount : null,
                        isDiscover: true
                    };
                    
                    existingIds.add(video.id);
                    sessionTopicSearchCache[cacheKey].push(video);
                    
                    const currentActiveTopic = state.currentView.startsWith("topic_") ? state.currentView.substring(6).toLowerCase() : "";
                    const currentActiveSearch = state.currentView.startsWith("search_") ? state.currentView.substring(7).toLowerCase() : "";
                    if (currentActiveTopic === cacheKey || currentActiveSearch === cacheKey) {
                        appendStreamedDiscoverVideo(video, topicPhrase);
                    }
                }
                
                success = true;
            } else {
                success = true; // empty results
            }

            if (success) {
                // Cards were already appended by appendStreamedDiscoverVideo();
                // clear the loading flag so infinite scroll can fetch the next page
                topicSearchLoading[cacheKey] = false;
                updateStatusText("Ready");
                if (!topicSearchPageTokens[cacheKey]) {
                    state.discoverMaxReached = true;
                }
                finishDiscoverBatch(cacheKey, offset);
            }
        } catch (err) {
            console.error("[Google API Search Error]", err);
        }
    }
    // --- End Google API Search Override ---
    
    if (!success && state.settings.useYtdlp) {
        try {
            if (DEBUG) debug(`[Search Debug] Fetching /scraper/collect stream for "${topicPhrase}" via POST (limit: ${DISCOVER_BATCH_SIZE}, offset: ${offset})...`);
            updateStatusText(`Searching via yt-dlp for "${topicPhrase}"...`);
            // 30s, not 15s: the scraper queues searches behind a 3-wide gate
            // and gives each 25s. Aborting at 15s dropped the stream mid-flight
            // on every queued search and fell back to the HTML scraper — the
            // "search shows 1-2 videos" bug. Same fix fetchVideosForTopic got.
            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), 30000);
            const resp = await postScraperCollect(Object.assign({
                source: "youtube",
                query: topicPhrase,
                limit: DISCOVER_BATCH_SIZE,
                offset: offset,
                days_back: 0,
                require_transcript: false,
                stream: true,
                sort: "relevance"
            }, (state.searchEraRange && typeof WGEraWindow !== "undefined" && WGEraWindow && WGEraWindow.isActive(state.searchEraRange))
                ? WGEraWindow.applyToBody({}, state.searchEraRange)
                : {}), controller.signal);
            clearTimeout(timeoutId);
            if (DEBUG) debug(`[Search Debug] /scraper/collect response status: ${resp.status} (${resp.statusText})`);
            if (resp.ok) {
                if (!sessionTopicSearchCache[cacheKey]) {
                    sessionTopicSearchCache[cacheKey] = [];
                }
                const existingIds = new Set(sessionTopicSearchCache[cacheKey].map(v => v.id));
                success = true;

                const reader = resp.body.getReader();
                const decoder = new TextDecoder();
                let buffer = "";
                if (DEBUG) debug("[Search Debug] Stream reader obtained. Starting read loop...");

                while (true) {
                    if (DEBUG) debug("[Search Debug] Awaiting reader.read()...");
                    const { value, done } = await reader.read();
                    if (DEBUG) debug(`[Search Debug] Reader chunk received. done: ${done}, chunk size: ${value ? value.length : 0} bytes`);
                    if (done) {
                        if (DEBUG) debug("[Search Debug] Done flag is true. Exiting read loop.");
                        break;
                    }

                    buffer += decoder.decode(value, { stream: true });
                    const lines = buffer.split("\n");
                    buffer = lines.pop();
                    if (DEBUG) debug(`[Search Debug] Split buffer into ${lines.length} lines. Remaining buffer size: ${buffer.length} chars`);

                    for (const line of lines) {
                        if (line.trim()) {
                            try {
                                if (DEBUG) debug(`[Search Debug] Parsing NDJSON line: ${line.substring(0, 120)}...`);
                                const streamItem = JSON.parse(line);
                                if (streamItem.error) {
                                    console.warn("[Search Debug] Stream item contains error:", streamItem.error);
                                    continue;
                                }
                                const video = {
                                    id: streamItem.video_id,
                                    title: streamItem.title,
                                    channelName: streamItem.channel,
                                    // UC… id from the scraper (added 2026-08-22).
                                    channelId: streamItem.channel_id || "",
                                    published: streamItem.published_at ? Date.parse(streamItem.published_at) : null,
                                    duration: streamItem.duration_secs,
                                    viewCount: streamItem.view_count,
                                    isDiscover: true
                                };

                                if (!sessionTopicSearchCache[cacheKey]) {
                                    if (DEBUG) debug("[Search Debug] Re-initializing session cache (must have been cleared by sync).");
                                    sessionTopicSearchCache[cacheKey] = [];
                                }
                                // Deduplicate against existing cached results
                                if (!existingIds.has(video.id)) {
                                    existingIds.add(video.id);
                                    sessionTopicSearchCache[cacheKey].push(video);
                                    if (DEBUG) debug(`[Search Debug] Cached video: "${video.title}" (ID: ${video.id})`);

                                    // Append directly if the user is still looking at this topic or search
                                    const currentActiveTopic = state.currentView.startsWith("topic_") ? state.currentView.substring(6).toLowerCase() : "";
                                    const currentActiveSearch = state.currentView.startsWith("search_") ? state.currentView.substring(7).toLowerCase() : "";
                                    if (DEBUG) debug(`[Search Debug] View check - ActiveTopic: "${currentActiveTopic}", ActiveSearch: "${currentActiveSearch}", cacheKey: "${cacheKey}"`);
                                    if (currentActiveTopic === cacheKey || currentActiveSearch === cacheKey) {
                                        if (DEBUG) debug(`[Search Debug] Match! Appending streamed video card directly.`);
                                        appendStreamedDiscoverVideo(video, topicPhrase);
                                    }
                                }
                            } catch (e) {
                                console.error("[Search Debug] Error parsing stream line:", e, line);
                            }
                        }
                    }
                }

                // Stream ended, update status
                if (DEBUG) debug("[Search Debug] Stream ended successfully.");
                updateStatusText("Ready");
                topicSearchLoading[cacheKey] = false;
                
                // Check if we hit the max results cap
                if (sessionTopicSearchCache[cacheKey] && sessionTopicSearchCache[cacheKey].length >= DISCOVER_MAX_RESULTS) {
                    state.discoverMaxReached = true;
                }
                
                finishDiscoverBatch(cacheKey, offset);
            } else {
                console.warn(`[Search Debug] Scraper-service returned status ${resp.status}. Falling back to HTML scraping.`);
            }
        } catch (err) {
            console.error("[Search Debug] Failed fetching discovery search via yt-dlp, falling back to HTML scraper:", err);
        }
    }
    
    // Fallback to raw HTML scraping if yt-dlp is off or failed
    if (!success) {
        try {
            if (DEBUG) debug(`[Search Debug] Executing HTML scraper fallback for: "${topicPhrase}"...`);
            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), 12000);
            const resp = await fetch(url, { signal: controller.signal });
            clearTimeout(timeoutId);
            if (!resp.ok) throw new Error("Search request failed.");
            const htmlText = await resp.text();

            const ytData = parseYtInitialDataFromScripts(htmlText);

            if (!ytData) {
                throw new Error("Could not parse search data.");
            }

            const contents = ytData.contents?.twoColumnSearchResultsRenderer?.primaryContents?.sectionListRenderer?.contents || [];
            for (const sec of contents) {
                const items = sec.itemSectionRenderer?.contents || [];
                for (const item of items) {
                    // Extract Video Renderer
                    if (item.videoRenderer) {
                        const vr = item.videoRenderer;
                        try {
                            const videoId = vr.videoId;
                            const title = vr.title?.runs?.[0]?.text || "";
                            const channelName = vr.ownerText?.runs?.[0]?.text || "Unknown Channel";
                            const channelId = vr.ownerText?.runs?.[0]?.navigationEndpoint?.browseEndpoint?.browseId || "";
                            
                            // Parse duration if available in raw search data
                            let durationSecs = 0;
                            const durationStr = vr.lengthText?.simpleText;
                            if (durationStr) {
                                const parts = durationStr.split(":").map(Number);
                                if (parts.length === 2) {
                                    durationSecs = parts[0] * 60 + parts[1];
                                } else if (parts.length === 3) {
                                    durationSecs = parts[0] * 3600 + parts[1] * 60 + parts[2];
                                }
                            }
                            
                            if (videoId && title) {
                                const publishedText = vr.publishedTimeText?.simpleText || "";
                                const published = publishedText ? parseRelativeTime(publishedText) : null;
                                videos.push({
                                    id: videoId,
                                    title: title,
                                    channelName: channelName,
                                    channelId: channelId,
                                    published: published,
                                    duration: durationSecs,
                                    isDiscover: true
                                });
                            }
                        } catch (err) {
                            // ignore malformed video renderer objects
                        }
                    }
                    
                    // Also parse Short Shelf
                    if (item.reelShelfRenderer) {
                        const items = item.reelShelfRenderer.items || [];
                        items.forEach(reelItem => {
                            if (reelItem.reelItemRenderer) {
                                const ri = reelItem.reelItemRenderer;
                                const videoId = ri.videoId;
                                const title = ri.headline?.simpleText || ri.headline?.runs?.[0]?.text || "";
                                if (videoId && title) {
                                    videos.push({
                                        id: videoId,
                                        title: title,
                                        channelName: "YouTube Shorts",
                                        channelId: "",
                                        duration: 30,
                                        isDiscover: true,
                                        isExplicitShort: true
                                    });
                                }
                            }
                        });
                    }
                }
            }
        } catch (err) {
            console.error("Failed fetching discovery search for topic:", topicPhrase, err);
            updateStatusText(`Search discovery failed: ${err.message}`);
        }
    }
    if (!success) {
        sessionTopicSearchCache[cacheKey] = videos;
        updateStatusText("Ready");
        topicSearchLoading[cacheKey] = false;
        renderFeed();
    }
}

// Post-batch cleanup for discover fetches. Cards are appended incrementally
// by appendStreamedDiscoverVideo() as they arrive — a full renderFeed() here
// would wipe and rebuild the whole grid (re-triggering every thumbnail), so
// it only runs when nothing streamed in, to surface the empty state.
function finishDiscoverBatch(cacheKey, offset) {
    const currentActiveTopic = state.currentView.startsWith("topic_") ? state.currentView.substring(6).toLowerCase() : "";
    const currentActiveSearch = state.currentView.startsWith("search_") ? state.currentView.substring(7).toLowerCase() : "";
    if (currentActiveTopic !== cacheKey && currentActiveSearch !== cacheKey) return;

    const grid = document.getElementById("video-grid");
    if (!grid) return;

    const loader = grid.querySelector(".infinite-scroll-loader");
    if (loader) loader.remove();

    if (state.discoverMaxReached && !grid.querySelector(".end-of-results")) {
        const endMsg = document.createElement("div");
        endMsg.className = "end-of-results";
        endMsg.textContent = `Showing top ${DISCOVER_MAX_RESULTS} results. Refine your search for more.`;
        grid.appendChild(endMsg);
    }

    if (offset === 0 && !grid.querySelector(".video-card")) {
        renderFeed();
    }
}

function appendStreamedDiscoverVideo(video, topicPhrase) {
    const grid = document.getElementById("video-grid");
    const emptyState = document.getElementById("empty-state");
    
    if (emptyState) emptyState.classList.add("hidden");
    
    // Clear search loading spinner if it is the only child of the grid
    const spinnerDiv = grid.querySelector(".empty-state");
    if (spinnerDiv && spinnerDiv.innerHTML.includes("Searching YouTube")) {
        grid.innerHTML = "";
    }
    
    // Evaluate video score and matched topics
    const evaluation = getScoreAndMatches(video);
    const enrichedVideo = {
        ...video,
        score: evaluation.score,
        matchedTopics: evaluation.matches
    };
    
    // Blocked channel/nuke checks
    const isBlockedChannel = isChannelBlocked(enrichedVideo.channelId, enrichedVideo.channelName);
    if (isBlockedChannel || enrichedVideo.score <= -10) {
        // Counted, not silent: "1-2 results" reports need the drop ledger.
        _searchDrops.push({ id: enrichedVideo.id, why: isBlockedChannel ? "blocked_channel" : "score_floor" });
        return; // Filtered out
    }
    
    // Render as standard or short — same full-featured cards renderFeed()
    // produces, so the post-stream re-render is no longer needed
    const isShort = isShortVideo(enrichedVideo);
    if (isShort) {
        if (state.settings.muteShorts) { _searchDrops.push({ id: enrichedVideo.id, why: "short_muted" }); return; }
        const shortsShelf = document.getElementById("shorts-shelf");
        const shortsGrid = document.getElementById("shorts-grid");
        if (shortsShelf) shortsShelf.classList.remove("hidden");

        // Show up to 30 streaming short results
        if (shortsGrid.querySelectorAll(".discover-card").length < DISCOVER_BATCH_SIZE) {
            renderCard(enrichedVideo, shortsGrid);
        }
    } else {
        // Ensure discovery divider exists
        let divider = grid.querySelector(".discover-section-header");
        if (!divider) {
            divider = document.createElement("div");
            divider.className = "discover-section-header";
            const isSearch = state.currentView.startsWith("search_");
            const titleText = isSearch
                ? `Public Search Results for "${capitalizePhrase(topicPhrase)}"`
                : `Discover More on "${capitalizePhrase(topicPhrase)}"`;
            divider.innerHTML = `
                <h2 class="discover-section-title">${titleText}</h2>
                <span class="discover-badge">YouTube Public Search</span>
            `;
            grid.appendChild(divider);
        }

        renderCard(enrichedVideo, grid);
    }
}


function formatViews(num) {
    if (num >= 1000000) {
        return (num / 1000000).toFixed(1).replace(/\.0$/, '') + 'M views';
    }
    if (num >= 1000) {
        return (num / 1000).toFixed(1).replace(/\.0$/, '') + 'K views';
    }
    return num + ' views';
}

function formatDuration(secs) {
    const hrs = Math.floor(secs / 3600);
    const mins = Math.floor((secs % 3600) / 60);
    const seconds = secs % 60;
    
    let parts = [];
    if (hrs > 0) {
        parts.push(hrs);
        parts.push(mins.toString().padStart(2, '0'));
    } else {
        parts.push(mins);
    }
    parts.push(seconds.toString().padStart(2, '0'));
    return parts.join(':');
}

/**
 * Binary spam-shape gate for discovery candidates, applied BEFORE scoring and
 * before the LLM classifier spends a call. Every previous filter here was a
 * soft penalty on a scale where only -10 total mattered — a 45-second
 * ALL-CAPS 0-view short passed every gate. Thresholds for the title rules are
 * the extension's proven ones (content.js failsHeuristics), which until now
 * only protected youtube.com, not the dashboard's own feed.
 *
 * Returns the reason string (for debug counts) or null to keep.
 */
function isAvoidedVideo(video) {
    if (!video || !video.id) return null;
    if (state.avoidedVideos && state.avoidedVideos[video.id]) {
        return "fyp-avoided";
    }
    return null;
}

/**
 * Finance pump/scam shape: the offer-plus-promise titles that no amount of
 * view count should buy into the feed. Narrow on purpose — every branch
 * needs an offer shape, so "bitcoin hits 100k" (news) passes while
 * "bitcoin 100x guaranteed" does not. Liked channels are exempt at the call
 * site, same as the low-views floor.
 */
function financeScamReason(v) {
    if (!v) return null;
    const title = v.title || "";
    if (FINANCE_SCAM_RE.test(title)) return "finance-scam";
    return null;
}

function isSpamShapedVideo(v, likedChannels) {
    const avoidedReason = isAvoidedVideo(v);
    if (avoidedReason) return avoidedReason;

    // Shorts: muteShorts finally applies to the smart feed — it was enforced
    // at four render sites and none of them was the main discovery surface.
    if (state.settings && state.settings.muteShorts && isShortVideo(v)) return "short";

    const title = v.title || "";
    const letters = title.replace(/[^a-zA-Z]/g, "");
    if (letters.length > 5) {
        const caps = title.replace(/[^A-Z]/g, "");
        if (caps.length / letters.length > 0.8) return "all-caps";
    }
    if (/[!?]{3,}/.test(title)) return "punctuation";

    const lc = (v.channelName || "").toLowerCase();
    const likedChannel = !!(likedChannels && likedChannels.has(lc));

    // Pump/scam titles fail BEFORE the low-views floor, so a 500k-view
    // "guaranteed 100x" short is rejected rather than rewarded. The liked
    // channel exemption is the same one the view floor uses.
    if (!likedChannel) {
        const scamReason = financeScamReason(v);
        if (scamReason) return scamReason;
    }

    // Near-zero views is the spam floor. The scorer used to round 0 views UP
    // to 10 and score on. Liked channels are exempt so a followed creator's
    // day-old upload is not punished for being new. Tunable; flagged in the
    // commit for retuning if it costs genuinely new niche videos.
    const views = Number(v.viewCount);
    if (Number.isFinite(views) && views >= 0 && views < 100 && v.viewCount !== undefined && v.viewCount !== null) {
        if (!likedChannel) return "low-views";
    }
    return null;
}

function isShortVideo(video) {
    if (video.isExplicitShort) return true;
    if (video.duration && video.duration > 0 && video.duration < 60) return true;
    
    const titleLower = video.title.toLowerCase();
    if (titleLower.includes("#shorts") || titleLower.includes("/shorts/") || titleLower.includes("youtube short")) return true;
    return false;
}

// ── Music Section: Anti-DJ Mix Gate & Music Taste Seeding ───────────────
const WG_DJ_MIX_RE = /\b(full(\s+[a-z0-9-]+)?\s+mix|dj\s+(mix|set)|live\s+set|club\s+mix|megamix|continuous(\s+[a-z0-9-]+)?\s+mix|compilation|mixtape|radio\s+show|essential\s+mix|boiler\s+room|session\s+mix|hour\s+mix|best\s+of|all\s+songs|full\s+album|discography|jukebox|soundtrack|ost|mashup\s+mix|party\s+mix|workout\s+mix|chillout\s+mix|sleep\s+mix|(lofi|lo-fi|chill|study|relaxing|beats|ambient|hip\s*hop|summer|workout)\s+mix|beat\s+tape)\b/i;
const WG_MIX_TIME_RE = /\b(\d+\s*hours?|\d+\s*hrs?|vol\.\s*\d+|part\s*\d+)\b/i;
const MAX_MUSIC_SONG_DURATION = 14 * 60; // 14 minutes = 840s (max length for a standalone artist song)

function isDjMixOrCompilation(video) {
    if (!video) return null;
    const dur = typeof video.duration === "number" ? video.duration : 0;
    if (dur > MAX_MUSIC_SONG_DURATION) {
        return "mix-duration";
    }

    const title = video.title || "";
    if (WG_DJ_MIX_RE.test(title) || WG_MIX_TIME_RE.test(title)) {
        return "dj-mix-title";
    }

    const channel = (video.channelName || "").toLowerCase();
    if (channel.includes("boiler room") || channel.includes("cercle") || channel.includes("defected radio")) {
        return "dj-mix-channel";
    }

    return null;
}

const WG_MUSIC_GENRE_RE = /\b(synthwave|ambient|techno|house|electronic|hip hop|rap|jazz|funk|soul|indie|rock|metal|reggae|pop|r&b|disco|shoegaze|idm|lofi|folk|classical|punk|trap|edm|dreampop|synthpop|post-punk|downtempo|trance|drum & bass|dnb|garage|dubstep)\b/i;
const WG_MUSIC_TITLE_HINT_RE = /\b(official\s+(audio|music\s+video|video|lyric\s+video)|lyric\s+video|full\s+album)\b|\((official|audio|video|lyric)[^)]*\)/i;
const WG_NON_MUSIC_PREFIX_RE = /\b(how\s+to|how\s+|what\s+is|why\s+|slipcasting|soil\s+biology|cooking\s+show|episode\s*\d+|ep\.?\s*\d+|tutorial|explained|documentary|stock|podcast|interview|lecture|review)\b/i;

// ── Gossip-channel gate (plan/gossip_channel_suppression.md, Steps 1-3) ──
// Gossip is a channel FORMAT, not a topic: the gate scores a channel from its
// name + recent titles + durations and drops the channel, never the topic.
const WG_GOSSIP_TITLE_RE = /\b(respond(s|ed|ing)?\s+to|react(s|ed|ing)?\s+to|claps?\s+back|address(es|ed)|breaks?\s+(?:down|(?:his\s+|her\s+|their\s+)?silence)|sues?|sued|arrest(ed|s)?|jail|court|custody|divorce|ex[- ]|girlfriend|boyfriend|wife|husband|mother|cousin|first\s+words|speaks?|alleged|affair|cheat(s|ed|ing)?|diss(es|ed)?|expos(es|ed)|shade|beef|drama|tea|rumou?rs?|leak(s|ed)?|claims?|accus(es|ed|e)|call(s|ed|ing)?\s+out|unreleased|disturbing|downfall|getting\s+worse|files?|tells?\s+(his|her|their)\s+side|shares?\s+(his|her|their)\s+side|falling\s+out|tried\s+to\s+warn|figured\s+out|was\s+right\s+about|running\s+from|the\s+real\s+reason|inside)\b/i;
// Explicit gossip brands may drop with a small sample. Generic format words
// ("news", "podcast", "clips", ...) are not gossip name evidence; every other
// channel must pass the sample-size and title-hit-rate guards, so
// "Jazz Podcast" is not dropped on its name alone.
const WG_GOSSIP_BRAND_RE = /\b(shade\s*room|say\s+cheese|hot\s*97|xxl|hip\s*hop\s+news|hiphop\s+history|willie\s+d|louaista|akademiks|big\s+ak|djvlad|vlad|tmz|hollywood\s+unlocked|love\s*&\s*hip\s*hop)\b/i;
const WG_GOSSIP_NAME_RE = /\b(gossip|shade|tea|drama|rumou?rs?|exposed|uncensored|akademiks|djvlad|vlad|tmz|hollywood)\b/i;
// Music-media channels whose titles read like gossip (guest names, "vs.")
// but are music talk; never dropped. Compared on lowercased name, with and
// without spaces ("NardwuarServiette", "NPR Music").
const WG_MUSIC_MEDIA_ALLOWLIST = new Set(["nardwuarserviette", "genius", "kexp", "npr music", "pitchfork"]);
const WG_CHANNEL_PROFILE_TTL_MS = 30 * 86400e3;
// localStorage + sync-payload bound for the profile cache (newest kept).
const WG_CHANNEL_PROFILE_MAX = 400;
// Function words carry no channel identity; they would inflate the Jaccard
// overlap between any two English-titled channels.
const WG_CHANNEL_TOKEN_STOPWORDS = new Set(["the", "and", "for", "with", "you", "your", "this", "that", "from", "are", "was", "were", "his", "her", "him", "she", "they", "them", "their", "what", "when", "who", "how", "why", "not", "but", "has", "have", "had", "all", "its", "our", "out", "about", "after", "before", "into", "over", "just", "will"]);

function channelProfileKey(v) {
    return (v && (v.channelId || String(v.channelName || "").trim().toLowerCase())) || "";
}

/**
 * Group candidates by channel into gate profiles. Titles/durations from a
 * fresh cached profile (state.channelProfiles, 30-day TTL, synced) extend
 * the current batch, so a channel seen once now is judged on its history.
 */
function buildChannelProfiles(videos) {
    const profiles = {};
    (videos || []).forEach(v => {
        if (!v) return;
        const key = channelProfileKey(v);
        if (!key) return;
        let p = profiles[key];
        if (!p) {
            p = profiles[key] = {
                key, name: v.channelName || "", channelId: v.channelId || "",
                titles: [], durations: [], subs: null, verified: false,
                topics: [], forms: [], t: Date.now()
            };
        }
        if (!p.name && v.channelName) p.name = v.channelName;
        if (!p.channelId && v.channelId) p.channelId = v.channelId;
        const title = String(v.title || "").trim();
        const dur = v.duration === null || v.duration === undefined || v.duration === "" ? NaN : Number(v.duration);
        if (title && p.titles.length < 10 && !p.titles.includes(title)) {
            p.titles.push(title);
            // Keep durations index-aligned with titles; consumers ignore nulls.
            p.durations.push(Number.isFinite(dur) ? dur : null);
        }
        const subsRaw = v.channelSubs !== undefined && v.channelSubs !== null ? v.channelSubs : v.subs;
        const subs = subsRaw === null || subsRaw === undefined ? NaN : Number(subsRaw);
        if (Number.isFinite(subs) && (p.subs === null || subs > p.subs)) p.subs = subs;
        if (v.channelVerified === true || v.verified === true) p.verified = true;
        const topic = v._topic || v.discoveryTopic;
        if (topic && !p.topics.includes(topic)) p.topics.push(topic);
        if (v._form && !p.forms.includes(v._form)) p.forms.push(v._form);
    });
    const cache = state.channelProfiles || {};
    const now = Date.now();
    Object.values(profiles).forEach(p => {
        const cached = cache[p.key];
        if (!cached || (now - (cached.t || 0)) >= WG_CHANNEL_PROFILE_TTL_MS) return;
        const cachedTitles = Array.isArray(cached.titles) ? cached.titles : [];
        const cachedDurations = Array.isArray(cached.durations) ? cached.durations : [];
        cachedTitles.forEach((title, idx) => {
            if (p.titles.length >= 10 || !title || p.titles.includes(title)) return;
            p.titles.push(title);
            const cachedDuration = cachedDurations[idx];
            p.durations.push(typeof cachedDuration === "number" && Number.isFinite(cachedDuration) ? cachedDuration : null);
        });
        if (p.subs === null && Number.isFinite(Number(cached.subs)) && cached.subs !== null) p.subs = Number(cached.subs);
        if (cached.verified === true) p.verified = true;
    });
    return profiles;
}

/** Persist the profile cache: drop expired entries, keep the newest WG_CHANNEL_PROFILE_MAX. */
function persistChannelProfiles() {
    const now = Date.now();
    const live = Object.entries(state.channelProfiles || {})
        .filter(([, p]) => p && typeof p.t === "number" && (now - p.t) < WG_CHANNEL_PROFILE_TTL_MS)
        .sort((a, b) => b[1].t - a[1].t)
        .slice(0, WG_CHANNEL_PROFILE_MAX);
    state.channelProfiles = Object.fromEntries(live);
    // A quota error must never take the feed gate down with it.
    try { persistField("channel_profiles", state.channelProfiles); } catch (e) {
        debug("[Gossip Gate] channel_profiles persist failed:", e && e.message);
    }
}

/** Merge this batch's profiles into the cached, synced profile map. */
function rememberChannelProfiles(profiles) {
    if (!state.channelProfiles) state.channelProfiles = {};
    Object.values(profiles || {}).forEach(p => {
        if (!p || !p.key) return;
        state.channelProfiles[p.key] = {
            key: p.key, name: p.name, channelId: p.channelId,
            titles: p.titles.slice(0, 10), durations: p.durations.slice(0, 10),
            subs: p.subs, verified: p.verified,
            topics: p.topics.slice(0, 10), forms: p.forms.slice(0, 10), t: p.t
        };
    });
    persistChannelProfiles();
}

function isAllowlistedMusicMedia(name) {
    const lower = String(name || "").trim().toLowerCase();
    return !!lower && (WG_MUSIC_MEDIA_ALLOWLIST.has(lower) || WG_MUSIC_MEDIA_ALLOWLIST.has(lower.replace(/\s+/g, "")));
}

/** Liked (positive channel affinity) or subscribed. */
function isChannelLikedOrSubscribed(name, channelId) {
    const lower = String(name || "").trim().toLowerCase();
    if (lower && getLikedChannelAffinity().has(lower)) return true;
    return (state.channels || []).some(ch => ch && (
        (ch.id && channelId && ch.id === channelId) ||
        (ch.name && lower && String(ch.name).trim().toLowerCase() === lower)));
}

/** Compact artist form: lowercase alphanumerics with " - Topic"/VEVO/official stripped. */
function compactArtistName(name) {
    return String(name || "").toLowerCase()
        .replace(/\s*-\s*topic$/, "")
        .replace(/vevo|official/g, "")
        .replace(/[^\p{L}\p{N}]+/gu, "");
}

/**
 * 0..1 music evidence for a channel. 1 = hard exemption (liked/subscribed,
 * liked-channel supply, allowlisted music media, "- Topic").
 * ctx.musicArtists (Set of compact names) avoids rebuilding the seeds per call.
 */
function channelMusicEvidence(profile, ctx) {
    if (!profile) return 0;
    const c = ctx || {};
    if (c.likedExempt) return 1;
    const forms = profile.forms || [];
    if (forms.includes("liked-channel") || forms.includes("liked-channel-finance")) return 1;
    const name = String(profile.name || "").trim();
    if (isAllowlistedMusicMedia(name)) return 1;
    if (isChannelLikedOrSubscribed(name, profile.channelId)) return 1;
    if (/\s-\sTopic$/i.test(name)) return 1;
    let evidence = 0;
    if (/vevo|records|official/i.test(name)) evidence = Math.max(evidence, 0.8);
    // A single official-video title must not exempt a gossip-heavy channel:
    // scale the hint by the share of titles that look like releases.
    const titles = profile.titles || [];
    const hintShare = titles.length ? titles.filter(t => WG_MUSIC_TITLE_HINT_RE.test(t)).length / titles.length : 0;
    if (hintShare > 0) evidence = Math.max(evidence, 0.8 * hintShare);
    if (evidence < 0.7) {
        const artists = c.musicArtists || new Set((getMusicSeeds().artists || []).map(compactArtistName).filter(Boolean));
        const compact = compactArtistName(name);
        if (compact && artists.has(compact)) evidence = Math.max(evidence, 0.7);
    }
    return evidence;
}

/** Score components + total; positive = gossip-shaped. */
function channelGossipParts(profile, ctx) {
    const titles = profile.titles || [];
    const titleHitRate = titles.length ? titles.filter(t => WG_GOSSIP_TITLE_RE.test(t)).length / titles.length : 0;
    const name = profile.name || "";
    const brandHit = WG_GOSSIP_BRAND_RE.test(name) ? 1 : 0;
    const nameHit = brandHit || WG_GOSSIP_NAME_RE.test(name) ? 1 : 0;
    const durations = (profile.durations || []).filter(d => Number.isFinite(d));
    let formatMismatch = 0;
    if (durations.length) {
        const median = medianOf(durations);
        const longShare = durations.filter(d => d > 600).length / durations.length;
        formatMismatch = (median > 480 || longShare > 0.6) ? 1 : 0;
    }
    const userNegative = isChannelGossipSimilar(profile) ? 1 : 0;
    const musicEvidence = channelMusicEvidence(profile, ctx);
    // The channel NAME is a stronger gossip signal than one title hit; titles
    // still have to agree (or the name has to be explicit) before a drop.
    const score = 0.45 * titleHitRate + 0.30 * nameHit + 0.15 * formatMismatch + 0.10 * userNegative - 0.50 * musicEvidence;
    return { score, titleHitRate, nameHit, brandHit, formatMismatch, userNegative, musicEvidence };
}

function channelGossipScore(profile, ctx) {
    return profile ? channelGossipParts(profile, ctx).score : 0;
}

/**
 * Deterministic channel verdict. Never drops a music-evidenced, allowlisted,
 * liked or subscribed channel. Music topics use the stricter 0.45 threshold
 * (gossip rides hip-hop/pop topics); a drop also needs >=35% gossip titles.
 * ctx: { likedExempt, musicTopic?, musicArtists? }.
 */
function shouldDropGossipChannel(profile, topic, ctx) {
    const c = ctx || {};
    if (!profile) return { drop: false, score: 0, reason: null, evidence: { exempt: false } };
    const parts = channelGossipParts(profile, c);
    // channelMusicEvidence is 1 for likedExempt, liked/subscribed and the
    // allowlist, so this one test covers every exemption.
    const exempt = parts.musicEvidence >= 0.5;
    const musicTopic = typeof c.musicTopic === "boolean" ? c.musicTopic : isMusicDiscoveryTopic(topic);
    const threshold = musicTopic ? 0.45 : 0.60;
    // An explicit gossip BRAND is enough with any sample; a generic name word
    // ("news", "podcast", ...) is not. Every other channel needs at least 4
    // titles and a real title-hit rate before a drop is safe.
    const titleCount = (profile.titles || []).length;
    const enoughSample = parts.brandHit === 1 || titleCount >= 4;
    const drop = !exempt && enoughSample && parts.score >= threshold - 1e-9
        && (parts.brandHit === 1 || parts.titleHitRate >= 0.35);
    return {
        drop,
        score: parts.score,
        reason: drop ? "channel-gossip" : null,
        evidence: {
            score: parts.score,
            titleCount,
            titleHitRate: parts.titleHitRate,
            nameHit: parts.nameHit,
            brandHit: parts.brandHit,
            formatMismatch: parts.formatMismatch,
            userNegative: parts.userNegative,
            musicEvidence: parts.musicEvidence,
            threshold,
            exempt
        }
    };
}

/** Distinctive lowercased tokens (>=3 chars, deduped) from a channel name + titles. */
function channelNegativeTokens(name, titles) {
    const text = [name || "", ...(Array.isArray(titles) ? titles : [titles || ""])].join(" ").toLowerCase();
    const out = [];
    const seen = new Set();
    text.split(/[^\p{L}\p{N}]+/u).forEach(tok => {
        if (tok.length < 3 || WG_CHANNEL_TOKEN_STOPWORDS.has(tok) || seen.has(tok)) return;
        seen.add(tok);
        out.push(tok);
    });
    return out;
}

function jaccardSimilarity(a, b) {
    const setA = a instanceof Set ? a : new Set(a || []);
    const setB = b instanceof Set ? b : new Set(b || []);
    if (!setA.size && !setB.size) return 0;
    let shared = 0;
    setA.forEach(x => { if (setB.has(x)) shared++; });
    return shared / (setA.size + setB.size - shared);
}

/** True when a learned (non-revoked) block signature is Jaccard >=0.6 with >=2 shared tokens. */
function isChannelGossipSimilar(profile) {
    if (!profile) return false;
    const sigs = Object.values(state.channelNegatives || {});
    if (!sigs.length) return false;
    const mine = new Set(channelNegativeTokens(profile.name, profile.titles));
    if (mine.size < 2) return false;
    return sigs.some(sig => {
        if (!sig || sig.revoked || !Array.isArray(sig.tokens)) return false;
        const theirs = new Set(sig.tokens);
        let shared = 0;
        theirs.forEach(x => { if (mine.has(x)) shared++; });
        return shared >= 2 && jaccardSimilarity(mine, theirs) >= 0.6;
    });
}

/** Learn a negative channel signature from a block (synced LWW as channel_negatives). */
function recordChannelNegative(channelName, channelId, reason, titles) {
    const name = String(channelName || "").trim();
    const key = channelId || name.toLowerCase();
    if (!key) return;
    if (!state.channelNegatives) state.channelNegatives = {};
    const nameKey = name.toLowerCase();
    let prevT = 0;
    Object.entries(state.channelNegatives).forEach(([k, sig]) => {
        if (!sig) return;
        const matches = k === key || (channelId && sig.channelId === channelId)
            || (nameKey && (k === nameKey || String(sig.channelName || "").trim().toLowerCase() === nameKey));
        if (matches) prevT = Math.max(prevT, sig.t || 0);
    });
    state.channelNegatives[key] = {
        tokens: channelNegativeTokens(name, titles || []),
        t: Math.max(Date.now(), prevT + 1),
        source: reason || "block",
        channelName: name,
        channelId: channelId || ""
    };
    persistField("channel_negatives", state.channelNegatives);
    schedulePushRemoteState();
}

function recordChannelNegativeFromVideo(v, reason) {
    if (!v) return;
    recordChannelNegative(v.channelName, v.channelId || "", reason, v.title ? [v.title] : []);
}

/** Revoke a learned negative when the user takes the signal back. */
function revokeChannelNegative(channelName, channelId) {
    const negatives = state.channelNegatives;
    if (!negatives) return;
    const nameKey = String(channelName || "").trim().toLowerCase();
    let changed = false;
    Object.entries(negatives).forEach(([key, sig]) => {
        if (!sig || sig.revoked) return;
        const matches = (channelId && (key === channelId || sig.channelId === channelId))
            || (nameKey && (key === nameKey
                || String(sig.channelName || "").trim().toLowerCase() === nameKey));
        if (!matches) return;
        negatives[key] = { ...sig, revoked: true, t: Math.max(Date.now(), (sig.t || 0) + 1) };
        changed = true;
    });
    if (!changed) return;
    persistField("channel_negatives", negatives);
    schedulePushRemoteState();
}

/** Music topic: a genre phrase (not a how-to/podcast/review shape) or a seeded music genre. */
function isMusicDiscoveryTopic(topic) {
    const t = String(topic || "").trim().toLowerCase();
    if (!t) return false;
    if (WG_MUSIC_GENRE_RE.test(t) && !WG_NON_MUSIC_PREFIX_RE.test(t)) return true;
    return (getMusicSeeds().genres || []).includes(t);
}

/**
 * Up to two music-supply queries for a music topic: one liked artist and one
 * liked track; a genre query fills in when either is missing.
 */
function musicSupplyQueriesForTopic(topic) {
    const { artists, genres, tracks } = getMusicSeeds();
    const pick = arr => arr[Math.floor(Math.random() * arr.length)];
    const queries = [];
    if (artists.length) queries.push(`${pick(artists)} official audio`);
    const track = tracks.length ? pick(tracks) : null;
    if (track) queries.push(`${track.artist} ${track.title} official audio`);
    if (queries.length < 2) {
        const t = String(topic || "").trim().toLowerCase();
        const genre = genres.find(g => g === t) || genres.find(g => t.includes(g) || g.includes(t)) || genres[0] || t;
        if (genre) queries.push(`${genre} official audio`);
    }
    return Array.from(new Set(queries)).slice(0, 2);
}

// POST a yt-dlp collect request (search query or channel uploads) to scraper-service.
function postScraperCollect(requestBody, signal) {
    return fetch("/scraper/collect", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(requestBody),
        signal
    });
}

// Client-side scraper concurrency gate shared across Music Feed (priority 0),
// Discovery Feed topic fetches (priority 1) and background channel work —
// subscription sync, liked-channel uploads, grounding (priority 2) — so a
// queued topic form always jumps ahead of channel traffic. Capped at 4 concurrent requests so
// one 4-form topic fetch completes without self-deadlocking while preventing
// multi-topic bursts (12-20 concurrent yt-dlp subprocesses) from overflowing
// scraper-service's 3-worker queue.
const SCRAPER_MAX_CONCURRENT = 4;
let _scraperInFlight = 0;
const _scraperWaitQueue = [];

function withScraperSlot(priority, fn) {
    return new Promise((resolve, reject) => {
        const run = () => {
            _scraperInFlight += 1;
            Promise.resolve()
                .then(fn)
                .then(resolve, reject)
                .finally(() => {
                    _scraperInFlight = Math.max(0, _scraperInFlight - 1);
                    if (_scraperWaitQueue.length > 0 && _scraperInFlight < SCRAPER_MAX_CONCURRENT) {
                        const next = _scraperWaitQueue.shift();
                        next();
                    }
                });
        };
        if (_scraperInFlight < SCRAPER_MAX_CONCURRENT) {
            run();
        } else {
            run.priority = typeof priority === "number" ? priority : 1;
            const idx = _scraperWaitQueue.findIndex(w => w.priority > run.priority);
            if (idx === -1) _scraperWaitQueue.push(run);
            else _scraperWaitQueue.splice(idx, 0, run);
        }
    });
}

let _musicPlayerHydratePromise = null;

async function hydrateMusicPlayerSeeds(force) {
    const cached = state.musicPlayerSeeds;
    if (!force && cached && cached.updatedAt && (Date.now() - cached.updatedAt) < 5 * 60e3) {
        return cached;
    }
    if (_musicPlayerHydratePromise) return _musicPlayerHydratePromise;

    _musicPlayerHydratePromise = (async () => {
        const fetchJson = async (url) => {
            const controller = new AbortController();
            const tid = setTimeout(() => controller.abort(), 4000);
            try {
                const resp = await fetch(url, { signal: controller.signal });
                clearTimeout(tid);
                if (resp && resp.ok) return await resp.json();
            } catch (e) {
                clearTimeout(tid);
            }
            return null;
        };

        try {
            const [favorites, recent, popular, artistStats, discovered] = await Promise.all([
                fetchJson("/music-api/favorites"),
                fetchJson("/music-api/music/history/recent?limit=40"),
                fetchJson("/music-api/music/history/popular?limit=40"),
                fetchJson("/music-api/artists/stats"),
                fetchJson("/music-api/graph/discovered?limit=30")
            ]);

            const blockedArtists = new Set();
            const artists = new Set();
            const tracks = [];
            const seenTracks = new Set();

            const cleanArtist = (raw) => {
                if (!raw || typeof raw !== "string") return "";
                const a = artistKeyFromTopicChannel(raw);
                if (!a || a.length < 2 || a.length > 45) return "";
                if (a === "unknown" || a === "unknown artist" || a === "various artists" || a === "youtube curation") return "";
                if (WG_NON_MUSIC_PREFIX_RE.test(a)) return "";
                return a;
            };

            if (Array.isArray(artistStats)) {
                artistStats.forEach(row => {
                    if (!row || !row.name) return;
                    const a = cleanArtist(row.name);
                    if (!a) return;
                    if (row.is_blocked) blockedArtists.add(a);
                    else if ((row.play_count || 0) > 0 || (row.track_count || 0) > 0) artists.add(a);
                });
            }

            const addTrackRow = (row) => {
                if (!row) return;
                const a = cleanArtist(row.artist || row.channel || row.source_artist || "");
                if (a && !blockedArtists.has(a)) artists.add(a);
                const title = (row.title || "").trim();
                const vid = row.video_id || row.id || "";
                if (a && title && !blockedArtists.has(a) && !WG_NON_MUSIC_PREFIX_RE.test(title)) {
                    const key = `${a}::${title.toLowerCase()}`;
                    if (!seenTracks.has(key)) {
                        seenTracks.add(key);
                        tracks.push({ artist: a, title, videoId: vid });
                    }
                }
            };

            if (Array.isArray(favorites)) favorites.forEach(addTrackRow);
            if (Array.isArray(popular)) popular.forEach(addTrackRow);
            if (Array.isArray(recent)) recent.forEach(addTrackRow);
            const discList = discovered && Array.isArray(discovered.tracks) ? discovered.tracks : (Array.isArray(discovered) ? discovered : []);
            discList.forEach(addTrackRow);

            if (artists.size > 0 || tracks.length > 0) {
                state.musicPlayerSeeds = {
                    artists: Array.from(artists),
                    tracks: tracks.slice(0, 40),
                    blockedArtists: Array.from(blockedArtists),
                    updatedAt: Date.now()
                };
                persistField("music_player_seeds", state.musicPlayerSeeds);
                debug(`[Music Feed] Hydrated ${state.musicPlayerSeeds.artists.length} artists and ${state.musicPlayerSeeds.tracks.length} tracks from music-player.`);
            }
        } catch (err) {
            debug("[Music Feed] music-player seed hydration skipped:", err && err.message);
        } finally {
            _musicPlayerHydratePromise = null;
        }
        return state.musicPlayerSeeds;
    })();

    return _musicPlayerHydratePromise;
}

function getMusicSeeds() {
    const artists = new Set();
    const genres = new Set();
    const tracks = [];
    const blockedArtists = new Set(
        (state.musicPlayerSeeds && Array.isArray(state.musicPlayerSeeds.blockedArtists))
            ? state.musicPlayerSeeds.blockedArtists.map(a => String(a).toLowerCase())
            : []
    );

    if (state.musicPlayerSeeds) {
        (state.musicPlayerSeeds.artists || []).forEach(a => {
            const clean = String(a || "").trim().toLowerCase();
            if (clean && !blockedArtists.has(clean) && !WG_NON_MUSIC_PREFIX_RE.test(clean)) {
                artists.add(clean);
            }
        });
        (state.musicPlayerSeeds.tracks || []).forEach(t => {
            if (t && t.artist && t.title && !blockedArtists.has(String(t.artist).toLowerCase())) {
                tracks.push(t);
            }
        });
    }

    // Extract authentic music artists from liked videos (strictly requiring
    // "- Topic" channels or explicit music video markers so non-music lectures
    // with hyphens in their titles never pollute music seeds).
    const likedSource = [
        ...(state.likedVideos || []),
        ...Object.values(state.ratingStates || {}).filter(st => st && st.r === 5 && st.v).map(st => st.v)
    ];
    likedSource.forEach(v => {
        if (!v) return;
        const ch = (v.channelName || "").trim();
        const title = (v.title || "").trim();
        if (ch.endsWith(" - Topic")) {
            const a = artistKeyFromTopicChannel(ch);
            if (a && !blockedArtists.has(a) && !WG_NON_MUSIC_PREFIX_RE.test(a)) artists.add(a);
        } else if (title && WG_MUSIC_TITLE_HINT_RE.test(title)) {
            if (ch && !ch.toLowerCase().includes("records") && !ch.toLowerCase().includes("music") && !ch.toLowerCase().includes("youtube curation")) {
                const ca = ch.toLowerCase();
                if (!blockedArtists.has(ca) && !WG_NON_MUSIC_PREFIX_RE.test(ca)) artists.add(ca);
            }
            const parts = title.split(/\s+-\s+/);
            if (parts.length >= 2) {
                const candidate = parts[0].trim().toLowerCase();
                if (candidate.length > 1 && candidate.length < 36 &&
                    candidate.split(/\s+/).length <= 5 &&
                    !blockedArtists.has(candidate) &&
                    !WG_NON_MUSIC_PREFIX_RE.test(candidate)) {
                    artists.add(candidate);
                }
            }
        }
    });

    // Extract music genres from active user topics
    (state.topics || []).forEach(t => {
        if (!t || !t.phrase || t.weight <= 0) return;
        const phrase = t.phrase.toLowerCase();
        if (WG_MUSIC_GENRE_RE.test(phrase) && !WG_NON_MUSIC_PREFIX_RE.test(phrase)) {
            genres.add(phrase);
        }
    });

    return {
        artists: Array.from(artists),
        genres: Array.from(genres),
        tracks
    };
}

function getMusicQueryList() {
    const { artists, genres, tracks } = getMusicSeeds();
    const queries = [];
    const seen = new Set();
    const addQ = (q, artistHint) => {
        const key = String(q || "").trim().toLowerCase();
        if (!key || seen.has(key)) return;
        seen.add(key);
        queries.push(artistHint ? { query: q, artist: artistHint } : q);
    };

    // Interleave artist queries, favorite track queries, and genre queries so
    // no single artist dominates the seed list.
    artists.forEach(a => {
        addQ(`${a} official audio`, a);
    });
    (tracks || []).slice(0, 16).forEach(t => {
        addQ(`${t.artist} ${t.title} official audio`, t.artist);
    });
    genres.forEach(g => {
        addQ(`${g} official audio`, "");
    });
    if (queries.length === 0) {
        ["synthwave official audio", "chillwave official audio", "ambient electronic official audio", "indie rock official audio", "electronic idm official audio", "downtempo official audio"].forEach(q => addQ(q, ""));
    }
    return queries.map(item => typeof item === "string" ? item : item.query);
}

// "Artist - Topic" (YouTube's auto-generated artist channel) -> "artist".
function artistKeyFromTopicChannel(channelName) {
    return channelName.replace(/\s*-\s*Topic$/i, "").trim().toLowerCase();
}

function extractMusicArtistKey(video) {
    if (!video) return "unknown";
    const ch = (video.channelName || "").trim();
    if (ch.endsWith(" - Topic")) {
        return artistKeyFromTopicChannel(ch);
    }
    const title = (video.title || "").trim();
    const parts = title.split(/\s+-\s+/);
    if (parts.length >= 2 && parts[0].trim().length > 1 && parts[0].trim().length < 40) {
        return parts[0].trim().toLowerCase();
    }
    return (ch || video.channelId || "unknown").toLowerCase();
}

function scoreMusicVideo(video, knownArtistsSet) {
    if (!video) return -100;
    let score = 0;
    const ch = (video.channelName || "").trim();
    const title = (video.title || "").toLowerCase();
    const artistKey = extractMusicArtistKey(video);
    if (ch.endsWith(" - Topic")) score += 4;
    if (/\b(official\s+audio|official\s+music\s+video|official\s+video|lyric\s+video)\b/i.test(title)) score += 3;
    if (knownArtistsSet && knownArtistsSet.has(artistKey)) score += 5;
    const dur = typeof video.duration === "number" ? video.duration : 0;
    if (dur >= 120 && dur <= 480) score += 2; // 2-8 min standalone song sweet spot
    if (state.videoRatings && state.videoRatings[video.id] === 5) score += 10;
    return score;
}

async function fetchMusicVideosForQuery(rawQuery) {
    const query = typeof rawQuery === "string" ? rawQuery : (rawQuery && rawQuery.query) || "";
    if (!query) return [];
    return withScraperSlot(0, async () => {
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 20000);
        try {
            const resp = await postScraperCollect({
                source: "youtube",
                query,
                limit: 10,
                days_back: 0,
                require_transcript: false,
                sort: "relevance"
            }, controller.signal);
            clearTimeout(timeoutId);
            if (!resp || !resp.ok) return [];
            const collectResult = await resp.json();
            const items = (collectResult && Array.isArray(collectResult.items)) ? collectResult.items : [];
            return items.filter(item => item && item.video_id).map((item, idx) => ({
                id: item.video_id,
                title: item.title || "",
                channelName: item.channel || "",
                channelId: item.channel_id || "",
                published: item.published_at ? Date.parse(item.published_at) : null,
                publishedEstimated: !!item.published_at_estimated,
                description: item.description || "",
                duration: item.duration_secs,
                viewCount: item.view_count,
                isDiscover: true,
                discoveryTopic: query,
                _form: "music",
                _fetchRank: idx
            }));
        } catch (err) {
            clearTimeout(timeoutId);
            console.warn(`[Music Feed] Scraper fetch failed for "${query}":`, err && err.message);
            return [];
        }
    });
}

function initMusicFeed() {
    state.musicFeedVideos = [];
    state.musicFeedLoading = false;
    state.musicFeedSeedIndex = 0;
    state.musicFeedInitialized = true;
    state.musicFeedSeeds = getMusicQueryList();
    state.musicFeedSeeds.sort(() => Math.random() - 0.5);

    const grid = document.getElementById("video-grid");
    if (grid) {
        grid.innerHTML = "";
        const fragment = document.createDocumentFragment();
        for (let i = 0; i < 8; i++) {
            const skel = document.createElement("div");
            skel.className = "skeleton-card";
            fragment.appendChild(skel);
        }
        grid.appendChild(fragment);
    }
    // Hydrate from music-player in parallel and refresh seeds when ready
    hydrateMusicPlayerSeeds(false).then(seeds => {
        if (seeds && Array.isArray(seeds.artists) && seeds.artists.length > 0) {
            const updated = getMusicQueryList();
            updated.sort(() => Math.random() - 0.5);
            state.musicFeedSeeds = updated;
            if (state.currentView === "music-feed" && state.musicFeedVideos.length === 0 && !state.musicFeedLoading) {
                loadNextMusicFeedBatch();
            }
        }
    }).catch(() => {});
    loadNextMusicFeedBatch();
}

function renderMusicFeed() {
    const grid = document.getElementById("video-grid");
    if (!grid) return;
    if (!state.musicFeedInitialized || state.musicFeedVideos.length === 0) {
        initMusicFeed();
    } else {
        grid.innerHTML = "";
        const fragment = document.createDocumentFragment();
        state.musicFeedVideos.forEach(v => renderCard(v, fragment));
        grid.appendChild(fragment);
    }
}

async function loadNextMusicFeedBatch() {
    if (state.musicFeedLoading) return;
    state.musicFeedLoading = true;

    const grid = document.getElementById("video-grid");
    if (!grid) {
        state.musicFeedLoading = false;
        return;
    }

    if (!state.musicPlayerSeeds) {
        try { await hydrateMusicPlayerSeeds(false); } catch (e) {}
    }

    if (!state.musicFeedSeeds || state.musicFeedSeeds.length === 0) {
        state.musicFeedSeeds = getMusicQueryList();
        state.musicFeedSeeds.sort(() => Math.random() - 0.5);
    }

    const queriesToFetch = [];
    const batchQueryCount = Math.min(3, state.musicFeedSeeds.length);
    for (let i = 0; i < batchQueryCount; i++) {
        const q = state.musicFeedSeeds[state.musicFeedSeedIndex % state.musicFeedSeeds.length];
        state.musicFeedSeedIndex++;
        queriesToFetch.push(q);
    }

    try {
        const results = await Promise.all(
            queriesToFetch.map(q => fetchMusicVideosForQuery(q).catch(() => []))
        );
        const candidates = results.flat();
        const existingIds = new Set(state.musicFeedVideos.map(v => v.id));
        const knownArtists = new Set(getMusicSeeds().artists);

        const allowed = candidates.filter(v => {
            if (!v || !v.id || existingIds.has(v.id)) return false;
            if (isChannelBlocked(v.channelId, v.channelName)) return false;
            if (isAvoidedVideo(v)) return false;
            if (isDjMixOrCompilation(v)) return false; // Strictly reject DJ sets, full mixes, compilations, >14min
            if (isSpamShapedVideo(v, knownArtists)) return false;
            if (WG_NON_MUSIC_PREFIX_RE.test(v.title || "")) return false;
            if (state.videoRatings && state.videoRatings[v.id] === -5) return false;
            v._musicScore = scoreMusicVideo(v, knownArtists);
            return true;
        });

        allowed.sort((a, b) => (b._musicScore || 0) - (a._musicScore || 0));

        grid.querySelectorAll(".skeleton-card").forEach(s => s.remove());

        if (allowed.length > 0) {
            const deduped = [];
            const seen = new Set();
            const artistCounts = Object.create(null);
            for (const v of allowed) {
                if (seen.has(v.id)) continue;
                const aKey = extractMusicArtistKey(v);
                if ((artistCounts[aKey] || 0) >= 2) continue; // Max 2 tracks per artist per batch
                seen.add(v.id);
                artistCounts[aKey] = (artistCounts[aKey] || 0) + 1;
                deduped.push(v);
                if (deduped.length >= 12) break;
            }
            state.musicFeedVideos.push(...deduped);
            const fragment = document.createDocumentFragment();
            deduped.forEach(v => renderCard(v, fragment));
            grid.appendChild(fragment);
        } else if (state.musicFeedVideos.length === 0) {
            grid.innerHTML = `<div class="empty-state"><h3>No songs found</h3><p>Try liking some artist tracks or adding music topics!</p></div>`;
        }
    } catch (err) {
        console.error("[Music Feed] Error fetching batch:", err);
    } finally {
        state.musicFeedLoading = false;
    }
}

// Toast notification system
function showToast(message, type) {
    if (typeof document === "undefined" || typeof document.createElement !== "function") return;
    type = type || "info";
    let container = document.querySelector(".toast-container");
    if (!container) {
        container = document.createElement("div");
        container.className = "toast-container";
        document.body.appendChild(container);
    }
    
    const toast = document.createElement("div");
    toast.className = `toast-item ${type}`;
    toast.textContent = message;
    container.appendChild(toast);
    
    setTimeout(() => {
        toast.classList.add("fade-out");
        setTimeout(() => toast.remove(), 300);
    }, 3000);
}

// Infinite scroll for search/topic/brainstorm views
// Dual mechanism: IntersectionObserver (primary) + scroll listener (backup)
let infiniteScrollObserver = null;
let _infiniteScrollObservedTrigger = null;
let _infiniteScrollAttachedSection = null;
let smartFeedScrollThrottle = false;

function setupInfiniteScroll() {
    const trigger = document.getElementById("infinite-scroll-trigger");
    const feedSection = document.querySelector(".feed-section");
    if (!trigger) return;

    // Idempotent: reuse existing observer + scroll listener across renderFeed() calls.
    if (
        infiniteScrollObserver &&
        _infiniteScrollObservedTrigger === trigger &&
        _infiniteScrollAttachedSection === (feedSection || null)
    ) {
        return;
    }

    if (infiniteScrollObserver) {
        infiniteScrollObserver.disconnect();
    }

    // Primary: IntersectionObserver
    infiniteScrollObserver = new IntersectionObserver((entries) => {
        entries.forEach(entry => {
            if (entry.isIntersecting) {
                debug("[Infinite Scroll] IO triggered");
                handleTriggerIntersection();
            }
        });
    }, {
        root: feedSection || null,
        rootMargin: "800px"
    });

    infiniteScrollObserver.observe(trigger);
    _infiniteScrollObservedTrigger = trigger;

    if (feedSection && _infiniteScrollAttachedSection !== feedSection) {
        feedSection.removeEventListener("scroll", handleFeedScroll);
        feedSection.addEventListener("scroll", handleFeedScroll, { passive: true });
    }
    _infiniteScrollAttachedSection = feedSection || null;
}

function handleFeedScroll() {
    if (smartFeedScrollThrottle) return;
    smartFeedScrollThrottle = true;
    setTimeout(() => { smartFeedScrollThrottle = false; }, 200);
    
    const feedSection = document.querySelector(".feed-section");
    if (!feedSection) return;
    
    const distanceFromBottom = feedSection.scrollHeight - feedSection.scrollTop - feedSection.clientHeight;
    if (distanceFromBottom < 800) {
        handleTriggerIntersection();
    }
}

function handleTriggerIntersection() {
    // Handle Smart Feed scroll discovery
    if (state.currentView === "smart-feed") {
        loadNextSmartFeedBatch();
        return;
    }

    if (state.currentView === "music-feed") {
        loadNextMusicFeedBatch();
        return;
    }

    // Only activate for topic/search views
    const isTopicView = state.currentView.startsWith("topic_");
    const isSearchView = state.currentView.startsWith("search_");
    if (!isTopicView && !isSearchView) return;
    
    const queryTerm = isTopicView 
        ? state.currentView.substring(6).toLowerCase() 
        : state.currentView.substring(7).toLowerCase();
    
    // Don't fetch if already loading, max reached
    if (topicSearchLoading[queryTerm]) return;
    if (state.discoverMaxReached) return;
    
    // Don't fetch more if no initial results yet
    const cachedCount = sessionTopicSearchCache[queryTerm] ? sessionTopicSearchCache[queryTerm].length : 0;
    if (cachedCount === 0) return;
    
    // Check if we already hit the cap
    if (cachedCount >= DISCOVER_MAX_RESULTS) {
        state.discoverMaxReached = true;
        // Append end-of-results message without re-rendering
        const grid = document.getElementById("video-grid");
        if (grid && !grid.querySelector(".end-of-results")) {
            const endMsg = document.createElement("div");
            endMsg.className = "end-of-results";
            endMsg.textContent = `Showing top ${DISCOVER_MAX_RESULTS} results. Refine your search for more.`;
            grid.appendChild(endMsg);
        }
        return;
    }
    
    // Add a loading spinner at the bottom of the grid
    const grid = document.getElementById("video-grid");
    if (grid && !grid.querySelector(".infinite-scroll-loader")) {
        const loader = document.createElement("div");
        loader.className = "infinite-scroll-loader";
        loader.innerHTML = `<div class="loader-spinner"></div><p>Loading more results...</p>`;
        grid.appendChild(loader);
    }
    
    // Fetch next batch
    state.discoverBatchIndex++;
    const offset = state.discoverBatchIndex * DISCOVER_BATCH_SIZE;
    debug(`[Infinite Scroll] Fetching batch ${state.discoverBatchIndex + 1} (offset: ${offset}) for "${queryTerm}"`);
    fetchTopicSearchDiscovery(queryTerm, offset);
}

// AI Topic Brainstorming Features — powered by lazy-tool-service backend

async function fetchWallgardenModels() {
    const select = document.getElementById("select-llm-model");
    if (select) select.innerHTML = '<option value="">Loading models...</option>';

    try {
        const resp = await fetch("/api/wallgarden/models");
        if (!resp.ok) throw new Error(`Server returned status ${resp.status}`);
        
        const modelsPayload = await resp.json();
        const boxes = modelsPayload.boxes || [];
        
        if (select) select.innerHTML = '';
        let firstModel = "";
        let foundSelected = false;

        for (const box of boxes) {
            if (box.status !== "online" || !box.model) continue;
            
            const option = document.createElement("option");
            option.value = `${box.id}::${box.model}`;
            option.textContent = `${box.nickname} — ${box.model}`;
            if (select) select.appendChild(option);
            
            if (!firstModel) firstModel = `${box.id}::${box.model}`;
            if (state.settings.llmModel === `${box.id}::${box.model}`) {
                option.selected = true;
                foundSelected = true;
            }
        }

        if (!foundSelected && firstModel) {
            state.settings.llmModel = firstModel;
            saveSettings();
            if (select) select.value = firstModel;
        }
        
        if (boxes.filter(b => b.status === "online").length === 0) {
            if (select) select.innerHTML = '<option value="">No vLLM boxes online</option>';
        }
    } catch (err) {
        console.warn("Failed to fetch models from wallgarden backend:", err);
        if (select) {
            select.innerHTML = `<option value="${state.settings.llmModel || ''}">${state.settings.llmModel || 'Error loading models'}</option>`;
        }
    }
}

// ── Jetson pin ───────────────────────────────────────────────
// Every wallgarden LLM call runs on the Jetson (10.0.0.30:8000). Gold Spark is
// deliberately not used. The backend enforces this and ignores any client hint
// to the contrary; this constant exists for the one path that bypasses the
// backend (the direct /agent/chat channel recommendation below).
//
// Kept in sync with EXPECTED_JETSON_MODEL in lazy-agent-service
// src/services/wallgarden/WallgardenService.ts.
const JETSON_PIN = { provider: "vllm", model: "nemotron35" };

// Prefer whatever the backend actually reports for the Jetson (it discovers the
// live model from /v1/models, so a re-provisioned box heals itself); fall back
// to the pinned constant before the model list has loaded.
function getPinnedModel() {
    const { provider, model } = parseModelSetting(state.settings.llmModel);
    if (provider === JETSON_PIN.provider && model) return { provider, model };
    return { ...JETSON_PIN };
}

// Parse provider::model from settings value
function parseModelSetting(val) {
    if (!val || !val.includes("::")) return { provider: null, model: null };
    const [provider, ...rest] = val.split("::");
    return { provider, model: rest.join("::")};
}

// True-recent liked videos, newest first, from the timestamped ratingStates
// log. state.likedVideos can arrive in Mongo key order after a sync merge, so
// slicing it was an arbitrary subset — ratingStates carries the real times.
// Skips metadata-less sync placeholders ("Liked Video (Synced)").
function getRecentLikedVideos(limit) {
    const fromStates = Object.entries(state.ratingStates || {})
        .filter(([, st]) => st && st.r === 5 && st.v && st.v.title && st.v.title !== "Liked Video (Synced)")
        .sort((a, b) => (b[1].t || 0) - (a[1].t || 0))
        .map(([id, st]) => ({ id, ...st.v }));
    if (fromStates.length) return fromStates.slice(0, limit);
    return (state.likedVideos || []).slice(-limit).reverse();
}

// "Title (Channel)" for LLM prompts; bare title when the channel is unknown or
// the synced-video placeholder.
function videoLabelWithChannel(v) {
    return v.channelName && v.channelName !== "YouTube Curation"
        ? `${v.title} (${v.channelName})` : v.title;
}

// ── Taste profile ────────────────────────────────────────────
// Regenerate the LLM taste profile when likes have moved enough: 5+ new
// likes since the last profile, or the profile is older than a week.
async function refreshTasteProfile() {
    const likedAll = getRecentLikedVideos(Infinity);
    if (likedAll.length < 5) return; // not enough signal to profile yet
    const prof = state.tasteProfile;
    const stale = !prof ||
        (likedAll.length - (prof.likeCount || 0)) >= 5 ||
        (Date.now() - (prof.generatedAt || 0)) > 7 * 86400e3;
    if (!stale) return;

    try {
        const videos = likedAll.map(videoLabelWithChannel).filter(Boolean);
        const interests = state.topics.filter(t => t.weight > 0)
            .sort((a, b) => b.weight - a.weight).slice(0, 20).map(t => t.phrase);
        const resp = await countedFetch("/api/wallgarden/taste-profile", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ videos, interests }),
            signal: AbortSignal.timeout(120000)
        });
        if (!resp.ok) throw new Error(`Backend returned ${resp.status}`);
        const tasteProfilePayload = await resp.json();
        if (tasteProfilePayload && tasteProfilePayload.profile) {
            state.tasteProfile = {
                text: tasteProfilePayload.profile,
                clusters: tasteProfilePayload.clusters || [],
                generatedAt: Date.now(),
                likeCount: likedAll.length
            };
            saveTasteProfile();
            debug(`[Taste Profile] Regenerated from ${likedAll.length} likes (${state.tasteProfile.clusters.length} clusters).`);
        }
    } catch (err) {
        console.warn("[Taste Profile] Refresh failed:", err.message);
        showToast("Taste profile refresh failed", "danger");
    }
}

// Group liked videos into taste clusters so each brainstorm batch can expand
// a DIFFERENT corner of taste. Channels with 2+ likes seed clusters; the
// rest fold in by shared mined topics (tiny union-find over ≤ a few dozen).
function buildLikedClusters() {
    const likedAll = getRecentLikedVideos(Infinity);
    if (likedAll.length < 4) return [];

    // Union-find
    const parent = likedAll.map((_, i) => i);
    const find = i => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
    const union = (a, b) => { const ra = find(a), rb = find(b); if (ra !== rb) parent[rb] = ra; };

    // Same channel -> same cluster
    const byChannel = new Map();
    likedAll.forEach((v, i) => {
        const key = (v.channelName || "").toLowerCase();
        if (!key || key === "youtube curation") return;
        if (byChannel.has(key)) union(byChannel.get(key), i);
        else byChannel.set(key, i);
    });
    // Shared mined topic -> same cluster
    const byTopic = new Map();
    likedAll.forEach((v, i) => {
        const mined = (state.minedVideos || {})[v.id];
        (mined && mined.topics || []).forEach(t => {
            if (byTopic.has(t)) union(byTopic.get(t), i);
            else byTopic.set(t, i);
        });
    });

    const groups = new Map();
    likedAll.forEach((v, i) => {
        const root = find(i);
        if (!groups.has(root)) groups.set(root, []);
        groups.get(root).push(v);
    });

    // Largest clusters first, singleton leftovers pooled into a final mixed one
    const sorted = [...groups.values()].sort((a, b) => b.length - a.length);
    const clusters = [];
    const leftovers = [];
    sorted.forEach(members => {
        if (clusters.length < 5 && members.length >= 2) {
            // Name the cluster after its dominant mined topic, if any
            const counts = new Map();
            members.forEach(v => {
                const mined = (state.minedVideos || {})[v.id];
                (mined && mined.topics || []).forEach(t => counts.set(t, (counts.get(t) || 0) + 1));
            });
            const name = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
            // size = the cluster's real like count (videos is sliced to 10), so
            // the backend and composeTopicQueue can allocate by like share.
            clusters.push({ name, videos: members.slice(0, 10).map(videoLabelWithChannel).filter(Boolean), size: members.length, ids: members.map(v => v.id) });
        } else {
            leftovers.push(...members);
        }
    });
    if (leftovers.length >= 2 && clusters.length < 6) {
        clusters.push({ name: undefined, isLeftover: true, videos: leftovers.slice(0, 10).map(videoLabelWithChannel).filter(Boolean), size: leftovers.length, ids: leftovers.map(v => v.id) });
    }
    return clusters;
}

// Build the common context payload for brainstorm/similar calls
// ══════════════════════════════════════════════════════════════════════
// TOPIC OUTCOMES — closing the loop
// ══════════════════════════════════════════════════════════════════════
//
// Everything the system learned about how a topic PERFORMED used to be thrown
// away: grounding verdicts were computed and discarded, A/B tiers were assigned
// and never fed back, and `failedExamples` was a duplicate slice of
// burnedQueries — so the one prompt field with real instructional leverage
// ("study their SHAPE") was fed data the model had already seen.
//
// The Phase 1 signal ledger gives us the missing half: what the user actually
// DID with each topic. Three verdicts fall out of it, and the middle one is the
// valuable one because it is MEASURED rather than declared:
//
//   PROVEN  — they liked or repeatedly played its videos.
//   IGNORED — shown to them again and again and never once played. A topic that
//             looks right and is not. The user never told us; the counters did.
//   SLOP    — real YouTube results judged generic by the grounding gate.
//
// Kept deliberately small: a handful of labelled examples with real numbers
// beats a dump. Input is cheap (a brainstorm uses ~3% of the Jetson's 65,536
// window) but attention is not.
const OUTCOME_PROVEN_MAX = 12;
const OUTCOME_IGNORED_MAX = 10;
const OUTCOME_IGNORED_MIN_IMPRESSIONS = 8;  // shown this often…
const OUTCOME_PROVEN_MIN_PLAYS = 2;
const LIKE_DECAY_HALF_LIFE_MS = 30 * 86400e3; // 30-day half-life for likes
const OUTCOME_PROVEN_MIN_LIKE_WEIGHT = 0.5;   // 1 like stays >= 0.5 for 30 days

/**
 * Likes attributable to each topic, via the mined/matched topics on the rating
 * record. Each like decays with a 30-day half-life (0.5^(ageDays/30)) so a
 * single old like from months ago does not permanently immunize an ignored
 * topic from retirement. Synthetic small-integer test timestamps (<= 1e11) do
 * not decay so deterministic unit fixtures keep exact integer counts.
 */
function buildTopicLikeCounts(now) {
    const counts = Object.create(null);
    const refNow = typeof now === "number" ? now : Date.now();
    Object.entries(state.ratingStates || {}).forEach(([id, st]) => {
        if (!st || st.r !== 5) return;
        const labels = new Set();
        const v = st.v || {};
        if (v.discoveryTopic) labels.add(normalizeTopic(v.discoveryTopic));
        (v.matchedTopics || []).forEach(t => {
            if (isTopicMatchLabel(t)) labels.add(normalizeTopic(t));
        });
        ((state.minedVideos || {})[id] || {}).topics?.forEach(t => labels.add(normalizeTopic(t)));
        let weight = 1;
        if (typeof st.t === "number" && st.t > 1e11) {
            const ageMs = Math.max(0, refNow - st.t);
            weight = Math.pow(0.5, ageMs / LIKE_DECAY_HALF_LIFE_MS);
        }
        labels.forEach(l => {
            if (l) counts[l] = Math.round(((counts[l] || 0) + weight) * 1000) / 1000;
        });
    });
    return counts;
}

/**
 * Turn the ledger into labelled evidence for the prompt.
 * Pure — takes no arguments, reads state, returns a plain object. Unit-tested.
 */
/**
 * The IGNORED verdict, shared by the prompt (buildTopicOutcomes) and by feed
 * selection (getWeightedRandomTopics) so the two can never drift: shown
 * repeatedly, never once acted on (or likes/engagements have decayed past
 * 30 days while accumulating 8+ unengaged impressions). One fresh open, play
 * or like makes this false — that IS the revival path.
 */
function isIgnoredTopic(phrase, likeCounts) {
    const t = normalizeTopic(phrase);
    if (!t) return false;
    if (likeCounts && (likeCounts[t] || 0) >= OUTCOME_PROVEN_MIN_LIKE_WEIGHT) return false;
    const rec = (state.topicSignals || {})[t];
    if (rec && (rec.impSinceEngage || 0) >= OUTCOME_IGNORED_MIN_IMPRESSIONS &&
        (!rec.lastEngagedAt || (Date.now() - rec.lastEngagedAt) > LIKE_DECAY_HALF_LIFE_MS)) {
        return true;
    }
    return topicSignalTotal(t, "imp") >= OUTCOME_IGNORED_MIN_IMPRESSIONS &&
        topicSignalTotal(t, "play") === 0 &&
        topicSignalTotal(t, "open") === 0;
}

/** The PROVEN verdict — recently liked (decayed weight >= 0.5), or played enough inside the last 90 days. */
function isProvenTopic(phrase, likeCounts) {
    const t = normalizeTopic(phrase);
    if (!t) return false;
    if (likeCounts && (likeCounts[t] || 0) >= OUTCOME_PROVEN_MIN_LIKE_WEIGHT) return true;
    if (topicSignalTotal(t, "play") < OUTCOME_PROVEN_MIN_PLAYS) return false;
    const rec = (state.topicSignals || {})[t];
    const lastPlayAt = (rec && rec.lastPlayAt) || 0;
    // Play evidence expires. It used to be permanent, so a generated topic that
    // got two plays once outranked every fresh like forever.
    return !!lastPlayAt && (Date.now() - lastPlayAt) <= PROVEN_PLAY_TTL_MS;
}

function buildTopicOutcomes() {
    const likeCounts = buildTopicLikeCounts();
    const signals = state.topicSignals || {};
    const proven = [];
    const ignored = [];

    Object.keys(signals).forEach(topic => {
        if (isBurned(topic)) return;   // already a declared failure; burnedQueries covers it
        const imp = topicSignalTotal(topic, "imp");
        const play = topicSignalTotal(topic, "play");
        const open = topicSignalTotal(topic, "open");
        const likes = likeCounts[topic] || 0;

        if (isProvenTopic(topic, likeCounts)) {
            proven.push({ t: topic, likes, plays: play, opens: open });
        } else if (isIgnoredTopic(topic, likeCounts)) {
            // …and never acted on. This is the measured failure.
            ignored.push({ t: topic, shown: imp });
        }
    });

    // A topic can be proven by likes even with no browsing signal yet.
    Object.entries(likeCounts).forEach(([topic, likes]) => {
        if (likes > 0 && !proven.some(p => p.t === topic) && !isBurned(topic)) {
            proven.push({ t: topic, likes, plays: topicSignalTotal(topic, "play"), opens: topicSignalTotal(topic, "open") });
        }
    });

    proven.sort((a, b) => (b.likes - a.likes) || (b.plays - a.plays));
    ignored.sort((a, b) => b.shown - a.shown);

    const slop = Object.entries(state.groundingVerdicts || {})
        .filter(([, v]) => v && (v.verdict === "SLOP" || v.verdict === "DEAD"))
        .sort((a, b) => (b[1].t || 0) - (a[1].t || 0))
        .slice(0, 10)
        .map(([topic]) => topic);

    return {
        proven: proven.slice(0, OUTCOME_PROVEN_MAX),
        ignored: ignored.slice(0, OUTCOME_IGNORED_MAX),
        slop
    };
}

/**
 * Is there enough measured evidence to be worth sending?
 *
 * Below this the block is noise dressed as data — a single "proven" topic tells
 * the model nothing it cannot read off the liked-video list it already gets.
 * This also makes the A/B honest: sessions with no evidence are not counted as
 * "stats enabled".
 */
function hasUsableOutcomes(outcomes) {
    return (outcomes.proven.length + outcomes.ignored.length + outcomes.slop.length) >= 3;
}

function statsPromptEnabled() {
    // Default ON, but a toggle exists so the block can be switched off and the
    // two prompt shapes compared on the same account. Without this the feature
    // is unfalsifiable — see plan/signal_gated_topics.md.
    return state.settings.statsPromptEnabled !== false;
}

function buildLlmContext() {
    const liked = state.topics.filter(t => t.weight > 0).sort((a, b) => b.weight - a.weight).slice(0, 15).map(t => t.phrase);
    const graphTopics = Object.values(state.ontologyGraph?.nodes || {})
        .filter(n => n.type === "Topic" && n.weight > 3)
        .sort((a, b) => b.weight - a.weight)
        .slice(0, 10)
        .map(n => n.label);
    const combinedInterests = Array.from(new Set([...liked, ...graphTopics]));

    const { provider, model } = parseModelSetting(state.settings.llmModel);

    // Strongest taste signals: actual videos the user liked or saved to the
    // watchlist (including ones synced from YouTube via the extension).
    const likedVideos = getRecentLikedVideos(15)
        .map(videoLabelWithChannel).filter(Boolean);
    const watchlist = (state.queue || []).slice(-15)
        .map(videoLabelWithChannel).filter(Boolean);

    return {
        interests: combinedInterests,
        disliked: state.topics.filter(t => t.weight < 0).slice(0, 10).map(t => t.phrase),
        recentUsed: state.smartFeedUsedTopics.slice(-20),
        burnedQueries: activeBurnedPhrases().slice(-30),
        searches: state.searchHistory.slice(-10),
        likedVideos: likedVideos,
        watchlist: watchlist,
        tasteProfile: (state.tasteProfile && state.tasteProfile.text) || undefined,
        likedClusters: buildLikedClusters().map(({ ids, ...c }) => c),
        ...buildOutcomeContext(),
        model: model,
        provider: provider
    };
}

/**
 * The measured half of the context.
 *
 * `failedExamples` used to be `burnedQueries.slice(-10)` — the same array the
 * model already receives as `burnedQueries`, one line further up. It now
 * carries topics the user was SHOWN repeatedly and never touched, which is
 * different data and the only kind that teaches a shape the user has not
 * already had to reject by hand.
 */
function buildOutcomeContext() {
    const outcomes = buildTopicOutcomes();
    const useStats = statsPromptEnabled() && hasUsableOutcomes(outcomes);
    // Stamped onto every topic this request produces, so the two prompt shapes
    // can be compared later on real outcomes instead of on impressions.
    _lastContextVariant = useStats ? "stats" : "flat";
    if (!useStats) {
        return { failedExamples: activeBurnedPhrases().slice(-10), promptVariant: "flat" };
    }
    return {
        topicOutcomes: outcomes,
        failedExamples: outcomes.ignored.map(i => i.t).slice(0, 10),
        promptVariant: "stats"
    };
}

// Which context shape produced the topics currently being applied.
let _lastContextVariant = "flat";

/**
 * Score the two prompt shapes against each other on REAL outcomes.
 *
 * The question is never "does the stats prompt work?" — it is "does it beat the
 * flat context that is free and already on the desk?" So this reports both arms
 * side by side on the same account. Run it from the console: wgPromptAB().
 *
 * Tier-A rate is the cheap proxy (weight 8 = the rater called it well-anchored).
 * The honest metric is the engagement one: of the topics each arm produced, how
 * many did the user actually play or like? That needs the counters to fill in,
 * which is why n is printed — a difference on n=3 is not a difference.
 */
window.wgPromptAB = function () {
    const likeCounts = buildTopicLikeCounts();
    const arms = { stats: [], flat: [], unstamped: [] };
    (state.topics || []).forEach(t => {
        if (t.weight <= 0) return;
        (arms[t.src] || arms.unstamped).push(t);
    });

    const score = list => {
        const n = list.length;
        if (!n) return { n: 0 };
        const tierA = list.filter(t => t.weight >= 8).length;
        const played = list.filter(t => topicSignalTotal(t.phrase, "play") > 0).length;
        const liked = list.filter(t => (likeCounts[normalizeTopic(t.phrase)] || 0) > 0).length;
        const shown = list.filter(t => topicSignalTotal(t.phrase, "imp") > 0).length;
        return {
            n,
            tierA_pct: Math.round((tierA / n) * 100),
            // Of the topics that were actually SHOWN, how many earned a play?
            // Rate over `shown`, not over n — a topic never surfaced cannot have
            // failed, and counting it as a failure would punish whichever arm
            // simply produced more.
            engaged_pct: shown ? Math.round((played / shown) * 100) : null,
            shown,
            liked
        };
    };

    const out = { stats: score(arms.stats), flat: score(arms.flat), unstamped: score(arms.unstamped) };
    console.table(out);
    const s = out.stats, f = out.flat;
    if (!s.n || !f.n) {
        console.log("Need topics from BOTH arms before this means anything. " +
                    "Toggle Settings -> 'Use measured outcomes in prompts' to generate the other arm.");
    } else if (s.n < 20 || f.n < 20) {
        console.log(`n is small (stats=${s.n}, flat=${f.n}) — treat any gap as noise until both pass ~20.`);
    }
    return out;
};

/** What the model is being told about outcomes right now. */
window.wgOutcomes = function () {
    const outcomes = buildTopicOutcomes();
    console.log("proven :", outcomes.proven);
    console.log("ignored:", outcomes.ignored);
    console.log("slop   :", outcomes.slop);
    console.log(`usable: ${hasUsableOutcomes(outcomes)} (needs >= 3 items total)`);
    console.log(`variant this request would use: ${statsPromptEnabled() && hasUsableOutcomes(outcomes) ? "stats" : "flat"}`);
    return outcomes;
};

// ── Liked-video topic mining ─────────────────────────────────
// Turns accumulated likes into topics via the backend LLM extractor, then
// feeds every sink that was starving:
//   1. the topic pool (mined evidence enters ABOVE brainstormed guesses),
//   2. state.likedTopics (the graph-discovery seed, previously manual-only),
//   3. matchedTopics on the rating record -> CO_LIKED edges in the graph
//      (extension-synced likes used to build none),
//   4. minedVideos marker so the whole loop is idempotent (and synced, so a
//      second browser reuses the extraction instead of re-paying the LLM).
const MINE_CHUNK_SIZE = 8; // ×3 topics = 24, under the 25-topic output ceiling
let _miningInProgress = false;
let _miningTimer = null;

function scheduleMining(delayMs) {
    if (_miningTimer) clearTimeout(_miningTimer);
    _miningTimer = setTimeout(() => {
        _miningTimer = null;
        mineLikedVideosIntoTopics();
    }, delayMs);
}

// One-time migration: clear extractionFailed / extractionAttempts on liked
// videos that were poisoned when the Jetson queue was overloaded by
// /classify-candidates and /extract-topics timed out.
function clearFailedLikeExtractionsOnce() {
    if (localStorage.getItem(getProfileKey("mining_retry_v1"))) return 0;
    let cleared = 0;
    Object.entries(state.ratingStates || {}).forEach(([id, st]) => {
        if (!st || st.r !== 5 || !st.v) return;
        if ((state.minedVideos || {})[id]) return;
        if (st.v.extractionFailed || st.v.extractionAttempts) {
            delete st.v.extractionFailed;
            delete st.v.extractionAttempts;
            cleared++;
        }
    });
    if (cleared > 0 || Object.keys(state.ratingStates || {}).length > 0) {
        persistField("mining_retry_v1", Date.now());
        if (cleared > 0) {
            persistField("rating_states", state.ratingStates);
            debug(`[Mining] Cleared extractionFailed on ${cleared} liked videos for retry.`);
        }
    }
    return cleared;
}

function collectUnminedLikes() {
    return Object.entries(state.ratingStates || {})
        .filter(([id, st]) => st && st.r === 5 && st.v && st.v.title &&
            st.v.title !== "Liked Video (Synced)" && !(state.minedVideos || {})[id] &&
            // Videos the extractor has repeatedly returned nothing for are
            // marked failed and never re-sent — they used to be re-paid on
            // every dashboard load, forever.
            !st.v.extractionFailed)
        .sort((a, b) => (b[1].t || 0) - (a[1].t || 0))
        .map(([id, st]) => ({ id, st }));
}

// Apply one extraction result to all sinks. Shared by the mining loop and the
// sync path (remote minedVideos entries replay through here without any LLM
// call). Returns the number of topics that actually entered the pool.
function applyMinedTopics(videoId, ratedTopics, opts) {
    const quiet = opts && opts.quiet;
    let added = 0;
    const acceptedLabels = [];
    const acceptedTiers = {};
    const likeCounts = buildTopicLikeCounts();

    // A fresh like invalidates the pending brainstorm tail: those entries are
    // guesses, and keeping them ahead of like-earned topics is what drowned the
    // likes out. Mined phrases are unshifted below, so filtering here cannot
    // remove them.
    // The drafted probe is the exception: probe labels are usually brainstorm
    // guesses, and dropping one here would erase the probe before its fetch.
    // The pending marker lapses once the phrase has left the queue.
    const probeKey = normalizeTopic(state.topicProbePending || "");
    if (probeKey && !state.smartFeedTopicsQueue.some(p => normalizeTopic(p) === probeKey)) {
        state.topicProbePending = "";
    }
    if (state.smartFeedTopicsQueue.length) {
        state.smartFeedTopicsQueue = state.smartFeedTopicsQueue.filter(p => {
            const k = normalizeTopic(p);
            if (probeKey && k === probeKey) return true;
            const e = state.topics.find(x => normalizeTopic(x.phrase) === k);
            return !e || !isGeneratedTopic(e);
        });
    }

    const title = (opts && opts.title) ||
        ((state.ratingStates && state.ratingStates[videoId] && state.ratingStates[videoId].v &&
          state.ratingStates[videoId].v.title) ||
         (state.cache && state.cache.videos && state.cache.videos[videoId] &&
          state.cache.videos[videoId].title) || "");
    const acceptedClasses = {};

    // Distinct liked videos carrying a phrase, excluding the video being mined.
    // likeCounts is decayed weight; promotion needs "2 liked videos", so count
    // videos instead, then add the current like (which is not written yet).
    const likedVideoCountForPhrase = (phrase, excludeId) => {
        let n = 0;
        Object.entries(state.ratingStates || {}).forEach(([id, st]) => {
            if (id === excludeId || !st || st.r !== 5) return;
            const labels = new Set();
            ((st.v && st.v.matchedTopics) || []).forEach(t => {
                if (isTopicMatchLabel(t)) labels.add(normalizeTopic(t));
            });
            (((state.minedVideos || {})[id] || {}).topics || []).forEach(t => labels.add(normalizeTopic(t)));
            if (labels.has(phrase)) n += 1;
        });
        return n;
    };

    ratedTopics.forEach(rt => {
        const raw = (typeof rt === "string") ? { topic: rt } : (rt || {});
        const phrase = normalizeTopic(raw.topic);
        if (!phrase || isBurned(phrase)) return;
        const existingHand = state.topics.find(t => normalizeTopic(t.phrase) === phrase && t.origin === "hand");
        // Earned evidence outranks the specificity verdict. isBroadTopicEarned
        // is the definition the queue and the sweep use (plays, likes, stamps);
        // intake adds the two signals only it can see — an open, and this like
        // being the phrase's second liked video.
        const prior = state.topics.find(t => normalizeTopic(t.phrase) === phrase);
        const earnedNow = isBroadTopicEarned(phrase, likeCounts, prior) ||
            topicSignalTotal(phrase, "open") > 0 ||
            (likedVideoCountForPhrase(phrase, videoId) + 1) >= 2;
        let intakeEarned = false;
        if (!existingHand && earnedNow) {
            // The queue's earned predicate is the single source of truth; record
            // the intake evidence on the record so both paths agree.
            if (prior) {
                if (isTopicRetired(prior)) clearTopicRetirement(prior);
                if (!prior.earnedAt) prior.earnedAt = Date.now();
            }
            intakeEarned = true;
        }
        if (!existingHand && !earnedNow && isRetirableBroadTopic(phrase)) {
            // Retired on arrival: keep the record so the like stays attributed,
            // but out of core/queue/liked seeds. A single-token label is never
            // retired (the sweep's carve-out); it enters the adjacent band below.
            if (!prior) {
                const t = { phrase, weight: TOPIC_RETIRE.weight, addedAt: Date.now(), src: _lastContextVariant, origin: "like-mined" };
                markTopicRetired(t);
                state.topics.push(t);
                added++;
            }
            const stored = prior ? prior.phrase : phrase;
            acceptedLabels.push(stored);
            acceptedTiers[stored] = raw.tier === "A" ? "A" : "B";
            acceptedClasses[stored] = "side";
            debug(`[Mining] Retired overly broad mined topic "${phrase}" on arrival`);
            return;
        }
        // Missing tier defaults to B (lowest evidence band), never A.
        const tier = raw.tier === "A" ? "A" : "B";
        // Provenance: a side mention of a liked title enters as a low-priority
        // adjacent topic unless evidence (>=2 liked videos, a play or an open)
        // promotes it. The phrase stays in the pool and explore band.
        const evidence = (likedVideoCountForPhrase(phrase, videoId) + 1) >= 2 ||
            topicSignalTotal(phrase, "play") > 0 || topicSignalTotal(phrase, "open") > 0;
        const cls = raw.class || minedTopicClass(phrase, title);
        let primary = cls === "primary" || evidence;
        let existing = state.topics.find(t => normalizeTopic(t.phrase) === phrase);
        let promotedDup = false;
        if (!existing) {
            // A3-3: a near-duplicate string of an existing topic must not
            // become a second entry — the SURVIVOR is promoted to like-mined
            // core with the mined weight, and every downstream sink records
            // the survivor's phrase so replay dedupes the same way. A mined
            // phrase with the SAME token set as an existing topic is that
            // topic (not a side mention of the title), so it keeps core.
            existing = findNearDuplicateTopic(phrase);
            if (existing) {
                const sa = nearDupSignature(phrase), sb = new Set(nearDupSignature(existing.phrase));
                if (sa.length && sa.length === sb.size && sa.every(w => sb.has(w))) primary = true;
                const dupWeight = primary
                    ? Math.min(16, (LIKE_MINE_BASE_WEIGHT[tier] || LIKE_MINE_BASE_WEIGHT.B) + 2 * Math.min(3, likeCounts[phrase] || 0))
                    : 6;
                existing.weight = Math.max(existing.weight || 0, dupWeight);
                if (!EARNED_ORIGINS.includes(existing.origin)) existing.origin = "like-mined";
                if (primary) {
                    existing.role = "core";
                    existing.bornRole = "core";
                    existing.graduatedAt = Date.now();
                    // A near-duplicate that reaches primary evidence is earned:
                    // leaving retiredAt would keep it in the last-resort band.
                    clearTopicRetirement(existing);
                } else if (!TOPIC_ROLES.includes(existing.role)) {
                    existing.role = "adjacent";
                    existing.bornRole = "adjacent";
                }
                promotedDup = true;
                logNearDupMerge(phrase, existing.phrase);
            }
        }
        // Sink 1: topic pool. Primary evidence enters above the brainstorm cap
        // (A=10, B=9) and scales with decayed likes (cap 16); a side mention
        // enters at weight <= 6 so it cannot outrank what the user watches.
        const base = LIKE_MINE_BASE_WEIGHT[tier] || LIKE_MINE_BASE_WEIGHT.B;
        const weight = primary ? Math.min(16, base + 2 * Math.min(3, likeCounts[phrase] || 0)) : 6;
        const storedPhrase = existing ? existing.phrase : phrase;
        acceptedLabels.push(storedPhrase);
        acceptedTiers[storedPhrase] = tier;
        acceptedClasses[storedPhrase] = primary ? "primary" : "side";
        if (!existing) {
            // src = which prompt shape produced it (A/B scoring); origin = where
            // the topic came from (role/weight logic). Two different questions.
            state.topics.push({ phrase, weight, addedAt: Date.now(), src: _lastContextVariant, origin: "like-mined",
                ...(intakeEarned && isTooBroadTopic(phrase) ? { earnedAt: Date.now() } : {}),
                role: primary ? "core" : "adjacent", bornRole: primary ? "core" : "adjacent" });
            added++;
        } else if (existing.weight > 0) {
            if (existing.weight < weight) existing.weight = weight;
            // A like just got mined into this topic: that is core evidence, and
            // it stops being a guess. Preserve an already-earned origin (hand /
            // engaged) rather than downgrading it; a side mention never demotes
            // an existing core topic.
            if (!EARNED_ORIGINS.includes(existing.origin)) existing.origin = "like-mined";
            if (primary && !promotedDup) promoteTopicRole(storedPhrase, "like mined");
        }
        // Place newly mined PRIMARY topics at the FRONT of smartFeedTopicsQueue
        // so fresh likes shape the very next preload pass instead of waiting
        // behind 30+ older queued topics. A side label is not grounded in the
        // liked video, so it is stored (pool + minedVideos) for promotion but
        // never fetched as a query from here.
        if (primary) {
            const existingQueueIdx = state.smartFeedTopicsQueue.indexOf(storedPhrase);
            if (existingQueueIdx > 0) {
                state.smartFeedTopicsQueue.splice(existingQueueIdx, 1);
                state.smartFeedTopicsQueue.unshift(storedPhrase);
            } else if (existingQueueIdx === -1) {
                const usedIdx = state.smartFeedUsedTopics.indexOf(storedPhrase);
                if (usedIdx !== -1) state.smartFeedUsedTopics.splice(usedIdx, 1);
                state.smartFeedTopicsQueue.unshift(storedPhrase);
            }
        }

        // Sink 2: likedTopics — revives graph-based discovery. A-tier primary
        // only, capped so the seed list stays sharp.
        if (tier === "A" && primary && !state.likedTopics.some(t => normalizeTopic(t) === storedPhrase)) {
            state.likedTopics.push(storedPhrase);
            if (state.likedTopics.length > 60) {
                state.likedTopics = state.likedTopics.slice(-60);
            }
        }
    });

    // Sink 3: backfill matchedTopics on the rating record and build CO_LIKED
    // edges. Deliberately does NOT bump st.t — a metadata enrichment must not
    // win last-write-wins against a newer decision made elsewhere.
    const st = state.ratingStates[videoId];
    if (st && st.r === 5 && acceptedLabels.length > 0) {
        const existingMatched = (st.v && st.v.matchedTopics) || [];
        const merged = Array.from(new Set([...existingMatched, ...acceptedLabels]));
        if (st.v) st.v.matchedTopics = merged;
        if (state.ontologyGraph) {
            graphProcessRating(state.ontologyGraph, { ...(st.v || {}), id: videoId, matchedTopics: acceptedLabels }, 1);
        }
    }

    // Sink 4: idempotence marker. `tiers` and `classes` ride along so another
    // browser can replay the extraction at the right weight and provenance
    // instead of forcing tier B / primary.
    state.minedVideos[videoId] = { t: Date.now(), topics: acceptedLabels, tiers: acceptedTiers, classes: acceptedClasses };
    if (!(opts && opts.skipClusterIndex)) try { ensureTopicClusterIndex(); } catch (e) { /* keep last map; a batch replay revalidates once */ }

    if (!quiet && acceptedLabels.length > 0) {
        debug(`[Mining] ${videoId}: ${acceptedLabels.join(", ")}`);
    }
    return added;
}

async function mineLikedVideosIntoTopics() {
    if (_miningInProgress) return;
    const unmined = collectUnminedLikes();
    if (unmined.length === 0) return;
    _miningInProgress = true;
    debug(`[Mining] ${unmined.length} liked videos not yet mined — extracting topics...`);

    let totalAdded = 0;
    let attemptsChanged = false;
    const MAX_EXTRACTION_ATTEMPTS = 3;
    try {
        for (let i = 0; i < unmined.length; i += MINE_CHUNK_SIZE) {
            const chunk = unmined.slice(i, i + MINE_CHUNK_SIZE);
            const payload = chunk.map(({ id, st }) => ({
                id,
                title: st.v.title,
                channel: st.v.channelName || undefined,
                durationSecs: typeof st.v.duration === "number" ? st.v.duration : undefined,
                ageDays: st.v.published ? Math.max(0, (Date.now() - st.v.published) / 86400e3) : undefined
            }));

            const resp = await countedFetch("/api/wallgarden/extract-topics", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ videos: payload }),
                signal: AbortSignal.timeout(120000)
            });
            if (!resp.ok) {
                throw await backendStatusError(resp);
            }
            const extractPayload = await resp.json();
            (extractPayload.extractions || []).forEach(e => {
                if (e && e.id && Array.isArray(e.topics)) {
                    // Provenance is decided HERE, where the liked video's title
                    // is known; the class rides in the mined record so replay
                    // in another browser keeps it without re-classifying.
                    const liked = chunk.find(c => c.id === e.id);
                    const title = (liked && liked.st && liked.st.v && liked.st.v.title) || "";
                    totalAdded += applyMinedTopics(e.id, e.topics.map(t => {
                        const raw = (typeof t === "string") ? { topic: t } : t;
                        return { topic: raw.topic, tier: raw.tier, class: minedTopicClass(raw.topic, title) };
                    }), { title });
                }
            });
            // Do not count strikes when the backend reports `failed: true` (LLM
            // timeout/overload) — that failure is infrastructure, not the video.
            if (!extractPayload || !extractPayload.failed) {
                const extractedIds = new Set((extractPayload.extractions || []).map(e => e && e.id));
                chunk.forEach(({ id, st }) => {
                    if (extractedIds.has(id)) {
                        if (st.v.extractionAttempts) { delete st.v.extractionAttempts; attemptsChanged = true; }
                        return;
                    }
                    st.v.extractionAttempts = (st.v.extractionAttempts || 0) + 1;
                    if (st.v.extractionAttempts >= MAX_EXTRACTION_ATTEMPTS) {
                        st.v.extractionFailed = true;
                        debug(`[Mining] ${id}: giving up after ${st.v.extractionAttempts} failed extraction attempts`);
                    }
                    attemptsChanged = true;
                });
            }
        }

        if (totalAdded > 0 || attemptsChanged || unmined.some(({ id }) => state.minedVideos[id])) {
            pruneTopicPool();
            saveTopics();
            saveLikedTopics();
            saveMinedVideos();
            saveOntologyGraph();
            persistField("rating_states", state.ratingStates);
            invalidateScoreCache();
            debug(`[Mining] Done: ${totalAdded} new topics entered the pool.`);
            if (totalAdded > 0) {
                showToast(`Mined ${totalAdded} topics from your liked videos`, "success");
                if (state.currentView === "smart-feed") {
                    fillSmartFeedPreloadBuffer();
                }
            }
        }
    } catch (err) {
        console.error("[Mining] Liked-video mining failed:", err);
        showToast("Liked-video topic mining failed", "danger");
    }
    _miningInProgress = false;
}

// ── Brainstorm domain focus gate ─────────────────────────────────────
// The backend accepts an OPTIONAL `domainFocus` ("finance") plus
// `seedDomains`; absent, its prompt is byte-identical to before. That option
// must never be a way to inject finance content the user did not ask for, so
// the client opens it only from the user's OWN likes:
//   • the share is weighted, using the topic weights the pool already carries
//     (LIKE_MINE_BASE_WEIGHT band for like-earned topics) — a like counts and
//     a finance topic the user liked carries its own weight;
//   • generated topics (brainstorm/seed/similar) are guesses, not likes, and
//     are excluded — a guess can never open the gate;
//   • seeds are the user's own finance phrases, capped and deduped. Nothing
//     is synthesized here.
// The share must reach FINANCE_MIN_SHARE (0.25, the finance-pack threshold
// the explore drip already uses) before focus is sent.
const FINANCE_FOCUS_SEED_MAX = 5;

/**
 * Weighted finance share over the user's own liked topics.
 * Pure: reads only its argument. Returns { share, total, finance, seeds }
 * where `share` is null when there are no liked topics at all — unknown
 * evidence never opens the gate. `seeds` are the finance phrases ordered by
 * weight, deduped and capped at FINANCE_FOCUS_SEED_MAX.
 */
function financeFocusShare(topics) {
    const liked = (Array.isArray(topics) ? topics : []).filter(t =>
        t && typeof t.weight === "number" && t.weight > 0 &&
        !isGeneratedTopic(t) && normalizeTopic(t.phrase));
    let total = 0;
    let finance = 0;
    const financeTopics = [];
    liked.forEach(t => {
        total += t.weight;
        if (isFinanceText(t.phrase)) {
            finance += t.weight;
            financeTopics.push(t);
        }
    });
    const seeds = [];
    const seen = new Set();
    financeTopics
        .sort((a, b) => b.weight - a.weight)
        .forEach(t => {
            const phrase = normalizeTopic(t.phrase);
            if (!phrase || seen.has(phrase)) return;
            seen.add(phrase);
            if (seeds.length < FINANCE_FOCUS_SEED_MAX) seeds.push(phrase);
        });
    return {
        share: total > 0 ? finance / total : null,
        total,
        finance,
        seeds
    };
}

/**
 * The brainstorm gate: { share, focus, seedDomains }. `focus` is "finance"
 * only when the weighted share is ≥ FINANCE_MIN_SHARE AND the user has at
 * least one finance like-mined topic; otherwise both fields stay empty so the
 * request body is byte-identical to the pre-focus shape.
 */
function brainstormDomainFocus(topics) {
    const { share, seeds } = financeFocusShare(topics);
    if (share === null || share < FINANCE_MIN_SHARE || !seeds.length) {
        return { share, focus: null, seedDomains: [] };
    }
    return { share, focus: "finance", seedDomains: seeds };
}

async function generateBrainstormTopics(append, numRequests = 1) {
    append = append || false;
    if (state.brainstormLoading) return;
    state.brainstormLoading = true;
    state.lastBrainstormAttempt = Date.now();
    
    debug(`[Smart Feed] Background LLM brainstorming via lazy-tool-service...`);
    
    const likedAll = state.topics.filter(t => t.weight > 0).sort((a, b) => b.weight - a.weight);
    if (likedAll.length === 0) {
        debug("[Smart Feed] No positive topics to brainstorm from. Skipping brainstorm.");
        state.brainstormLoading = false;
        return;
    }

    try {
        const ctx = buildLlmContext();
        // 60, not 100: the roles planner turns this into one CORE batch, cluster
        // ADJACENT batches and one EXPLORE batch (≤6 calls + rating), and the
        // composed queue no longer drains the whole pool anyway.
        ctx.numTopics = 60;
        ctx.rateFit = state.settings.fitRatingEnabled !== false;
        // Finance focus is an OPTION earned by the user's own likes, never a
        // default: below FINANCE_MIN_SHARE the body keeps the pre-focus shape
        // (no domainFocus / seedDomains keys at all).
        const focus = brainstormDomainFocus(state.topics);
        if (focus.focus) {
            ctx.domainFocus = focus.focus;
            ctx.seedDomains = focus.seedDomains.slice();
        }
        debug(`[Brainstorm] finance share ${focus.share === null ? "n/a" : focus.share.toFixed(3)} → domainFocus=${focus.focus || "none"} seeds=${focus.seedDomains.length}`);
        
        const resp = await countedFetch("/api/wallgarden/brainstorm", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(ctx),
            signal: AbortSignal.timeout(120000)
        });
        
        if (!resp.ok) {
            throw await backendStatusError(resp);
        }
        
        const brainstormPayload = await resp.json();
        // The backend grades each topic for domain-anchoring and hands back a
        // starting weight: specific topics ("raku reduction firing") outrank
        // broad ones ("chemical reactions"), and floating abstractions
        // ("hazard analysis") are dropped before they ever reach us. Older
        // backends only return `topics`, so fall back to the flat weight.
        const rated = Array.isArray(brainstormPayload.rated) && brainstormPayload.rated.length
            ? brainstormPayload.rated
            : (brainstormPayload.topics || []).map(topic => ({ topic, weight: 5 }));
        // Generation arm, so wgTopicMix can compare v1 (no roles) / v2
        // (roles + fit) / v2-nofit (roles, anchoring only) on outcomes.
        const gen = rated.some(r => TOPIC_ROLES.includes(r.role))
            ? (brainstormPayload.rateFit === false ? "v2-nofit" : "v2")
            : "v1";
        let allAddedPhrases = [];

        rated.forEach(r => {
            const { topic: rawPhrase, weight } = r;
            // Store canonical (lowercase) so the existence check below actually
            // matches an existing entry — a raw Title-Case phrase never equalled
            // its lowercased twin, so every brainstorm duplicated the pool. Cards
            // re-capitalize on render, so nothing is lost visually.
            const phrase = normalizeTopic(rawPhrase);
            if (!phrase) return;

            if (isBurned(phrase)) {
                debug(`[Smart Feed] Skipping burned query "${phrase}" from LLM results.`);
                return;
            }
            if (isTooBroadTopic(phrase)) {
                debug(`[Smart Feed] Skipping overly broad topic "${phrase}" from LLM results.`);
                return;
            }

            const existing = state.topics.find(t => normalizeTopic(t.phrase) === phrase);
            let queuePhrase = phrase;
            if (!existing) {
                // A3-3: collapse against a lookalike already in the pool —
                // merge weight/origin into the survivor instead of minting a
                // second string, and queue the SURVIVOR's phrase so the
                // fetcher spends its budget on the one topic that exists.
                const dup = findNearDuplicateTopic(phrase, { cluster: r.cluster });
                if (dup) {
                    mergeNearDuplicateTopic(dup, {
                        phrase, weight: Math.min(BRAINSTORM_WEIGHT_CAP, weight || 5),
                        origin: "brainstorm"
                    });
                    queuePhrase = dup.phrase;
                } else {
                const role = TOPIC_ROLES.includes(r.role) ? r.role : undefined;
                // src was never stamped on this path (the "unstamped" arm in
                // wgPromptAB); role/cluster/fit/gen are the new stamps.
                // A brainstorm topic is a GUESS: cap its weight below the
                // like-mined band and mark its provenance so topicRole can never
                // give it a core seat on the strength of the backend's label.
                state.topics.push({
                    phrase, weight: Math.min(BRAINSTORM_WEIGHT_CAP, weight || 5), addedAt: Date.now(), src: _lastContextVariant,
                    origin: "brainstorm", role, bornRole: role, cluster: r.cluster || undefined, fit: r.fit || undefined,
                    tier: r.tier || undefined, gen
                });
                }
            }

            const inQueue = state.smartFeedTopicsQueue.includes(queuePhrase);
            const inUsed = state.smartFeedUsedTopics.includes(queuePhrase);
            if (!inQueue && !inUsed) {
                state.smartFeedTopicsQueue.push(queuePhrase);
                allAddedPhrases.push(queuePhrase);
            }
        });

        pruneTopicPool();
        
        if (allAddedPhrases.length > 0) {
            saveTopics();
            debug("[Smart Feed] Successfully brainstormed and queued new topics:", allAddedPhrases);
            if (!append) {
                renderFeed();
            }
        } else {
            console.warn("[Smart Feed] Brainstorming returned no new usable topics.");
        }
        // Backend worked — even "no new usable topics" (all deduped) ends the
        // failure streak so the refill loop returns to its base cadence.
        state.brainstormFailureStreak = 0;
    } catch (err) {
        console.error(`[Smart Feed] Background brainstorming failed:`, err);
        state.brainstormFailureStreak = (state.brainstormFailureStreak || 0) + 1;
        if (state.brainstormFailureStreak === 1) {
            showToast("Topic brainstorm failed — backing off and retrying", "danger");
        }
        state.brainstormLoading = false;
        state.lastBrainstormTime = Date.now();
        updateStatusText("Brainstorm failed — retrying later");
        return;
    }

    state.brainstormLoading = false;
    state.lastBrainstormTime = Date.now();
    updateStatusText("Ready");
}

/**
 * Expand earned seed topics into new ones. The ONLY path that grows the pool
 * from browsing-derived signal, and it runs from the queue flush — never
 * directly from a user action.
 *
 * Replaces generateSimilarTopicsFromSearch, which fired on every video play and
 * every pill click with no in-flight guard, and which pushed the raw search
 * query (a full video TITLE, when called from playVideo) into the pool as a
 * weight-2 topic before it had earned anything.
 */
async function generateTopicsForSeeds(seeds, budget, strongestReason) {
    const cleanSeeds = (seeds || []).map(normalizeTopic).filter(Boolean);
    // Expansions of something the user PLAYED or OPENED are adjacent; ones
    // that only accumulated impressions are the weaker evidence — explore.
    const bornRole = strongestReason === "imp" ? "explore" : "adjacent";
    if (!cleanSeeds.length) return [];

    // The seed itself has now earned its place in the pool — it crossed a
    // threshold, which is exactly the evidence the old auto-add lacked.
    cleanSeeds.forEach(seed => {
        if (isBurned(seed)) return;
        const idx = state.topics.findIndex(t => normalizeTopic(t.phrase) === seed);
        // The seed earned its seat by crossing a threshold, so it is core
        // evidence — not a guess. Marking it "engaged" keeps topicRole honest.
        if (idx === -1) state.topics.push({ phrase: seed, weight: 5, addedAt: Date.now(), origin: "engaged", role: "core", bornRole: "core" });
        else {
            state.topics[idx].weight = Math.max(state.topics[idx].weight, 5);
            if (isGeneratedTopic(state.topics[idx])) state.topics[idx].origin = "engaged";
            // Crossing a seed threshold is engagement evidence: an earned broad
            // phrase is un-retired rather than queued while still retired.
            if (isTopicRetired(state.topics[idx]) && isTooBroadTopic(seed)) {
                clearTopicRetirement(state.topics[idx]);
                state.topics[idx].earnedAt = state.topics[idx].earnedAt || Date.now();
            }
        }
        if (!state.smartFeedTopicsQueue.includes(seed)) state.smartFeedTopicsQueue.push(seed);
    });
    saveTopics();

    const query = cleanSeeds[0];
    try {
        const ctx = buildLlmContext();
        // Capped well under the measured ~25-item output ceiling. /similar is a
        // SINGLE un-batched call on the backend, so unlike brainstorm it has no
        // fan-out to rescue an over-long request that bails mid-array.
        ctx.numTopics = Math.min(TOPICS_PER_FLUSH_MAX, Math.max(2, budget || 2));
        ctx.seeds = cleanSeeds.slice(0, 8);
        ctx.rateFit = state.settings.fitRatingEnabled !== false;

        const resp = await countedFetch("/api/wallgarden/similar", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ ...ctx, query }),
            signal: AbortSignal.timeout(60000)
        });

        if (!resp.ok) {
            throw await backendStatusError(resp);
        }

        const similarPayload = await resp.json();
        const addedPhrases = [];
        // Newer backends rate /similar output too (weight = f(anchoring, fit));
        // a topic the rater dropped is absent from `rated` and is skipped.
        const ratedMap = Array.isArray(similarPayload.rated) && similarPayload.rated.length
            ? new Map(similarPayload.rated.map(r => [normalizeTopic(r.topic), r]))
            : null;
        const gen = ratedMap ? (similarPayload.rateFit === false ? "v2-nofit" : "v2") : "v1";

        (similarPayload.topics || []).forEach(raw => {
            const phrase = normalizeTopic(raw);
            if (!phrase) return;
            const r = ratedMap ? ratedMap.get(phrase) : null;
            if (ratedMap && !r) {
                debug(`[Topics] Rater dropped "${phrase}" from seed expansion.`);
                return;
            }
            // isBurned(), not burnedQueries.includes() — the old path used a raw
            // substring test, so a burn never generalised on this route.
            if (isBurned(phrase)) {
                debug(`[Topics] Skipping burned "${phrase}" from seed expansion.`);
                return;
            }
            if (isTooBroadTopic(phrase)) {
                debug(`[Topics] Skipping overly broad "${phrase}" from seed expansion.`);
                return;
            }
            // normalizeTopic on BOTH sides — the old comparison lowercased only
            // the stored phrase, so a Title-Case reply duplicated the entry.
            let queuePhrase = phrase;
            if (!state.topics.some(t => normalizeTopic(t.phrase) === phrase)) {
                // A3-3: a lookalike of an existing topic merges into it
                // (weight max, earned origin never downgraded to "seed")
                // instead of becoming a second string; queue the survivor.
                const dup = findNearDuplicateTopic(phrase);
                if (dup) {
                    mergeNearDuplicateTopic(dup, {
                        phrase, weight: Math.min(BRAINSTORM_WEIGHT_CAP, (r && r.weight) || 4),
                        origin: "seed"
                    });
                    queuePhrase = dup.phrase;
                } else {
                    state.topics.push({
                        phrase, weight: Math.min(BRAINSTORM_WEIGHT_CAP, (r && r.weight) || 4), addedAt: Date.now(), src: _lastContextVariant,
                        origin: "seed", role: bornRole, bornRole, parent: query,
                        fit: (r && r.fit) || undefined, tier: (r && r.tier) || undefined, gen
                    });
                }
            }
            if (!state.smartFeedTopicsQueue.includes(queuePhrase) && !state.smartFeedUsedTopics.includes(queuePhrase)) {
                state.smartFeedTopicsQueue.push(queuePhrase);
                addedPhrases.push(queuePhrase);
            }
        });

        if (addedPhrases.length) {
            saveTopics();
            pruneTopicPool();
            debug(`[Topics] Seeds [${cleanSeeds.join(", ")}] -> ${addedPhrases.length} new topics`);
            showToast(`Added ${addedPhrases.length} topics from "${query}"`, "success");
            fillSmartFeedPreloadBuffer();
        } else {
            debug("[Topics] Seed expansion returned nothing new.");
        }
        return addedPhrases;
    } catch (err) {
        console.error("[Topics] Seed expansion failed:", err);
        showToast(`Couldn't expand "${query}"`, "danger");
        throw err;
    }
}

// ── Daily explore drip (plan §4.4) ────────────────────────────────────
// Between likes the pool only shrinks: decay takes topics down and eviction
// finishes them. The drip buys ONE lateral batch a day from the strongest
// like-mined seed — uncoupled from every signal threshold, so a quiet week
// does not starve exploration. Awaitable, but never throws into the caller:
// it runs fire-and-forget from the feed init path.
const EXPLORE_DRIP_INTERVAL_MS = 24 * 3600e3;

/**
 * Pick the daily drip seed. Pure so the alternation is testable with a fixed
 * clock. The finance arm only exists when the like-mined set has at least one
 * finance topic AND finance is ≥ FINANCE_MIN_SHARE of it — otherwise today's
 * behaviour (strongest overall) is kept, so no seed is ever invented.
 *
 * Alternation is by day index: at FINANCE_EXPLORE_ALTERNATION = 0.5 every
 * other day seeds from finance, deterministically — a retry on the same day
 * cannot flip the seed, and a failed expansion cannot bias the split.
 */
function pickExploreDripSeed(likeMined, now) {
    if (!Array.isArray(likeMined) || !likeMined.length) return null;
    const strongest = likeMined.reduce((a, b) => (b.weight > a.weight ? b : a));
    const financeMined = likeMined.filter(t => isFinanceText(t.phrase));
    if (!financeMined.length) return { seed: strongest, mode: "overall" };
    const share = financeMined.length / likeMined.length;
    if (share < FINANCE_MIN_SHARE) return { seed: strongest, mode: "overall" };
    const strongestFinance = financeMined.reduce((a, b) => (b.weight > a.weight ? b : a));
    const period = Math.max(1, Math.round(1 / FINANCE_EXPLORE_ALTERNATION)); // 2 at 0.5
    const dayIdx = Math.floor((Number.isFinite(now) ? now : Date.now()) / 86400e3);
    if (dayIdx % period === 0) return { seed: strongestFinance, mode: "finance" };
    return { seed: strongest, mode: "overall" };
}

async function maybeRunExploreDrip() {
    try {
        if (typeof navigator !== "undefined" && navigator.onLine === false) {
            debug("[Explore Drip] offline — skipping.");
            return false;
        }
        const now = Date.now();
        if (now - (state.exploreDripAt || 0) < EXPLORE_DRIP_INTERVAL_MS) return false;
        const likeMined = (state.topics || []).filter(t => t.origin === "like-mined" && t.weight > 0);
        if (!likeMined.length) {
            debug("[Explore Drip] no like-mined seed — skipping.");
            return false;
        }
        const picked = pickExploreDripSeed(likeMined, now);
        const seed = picked.seed;
        // Stamp BEFORE the call: a failed expansion must not turn the 1.5 s
        // preload cadence into a daily retry loop against a dead backend.
        state.exploreDripAt = now;
        persistField("explore_drip_at", now);
        // Ledger: which alternation arm today's drip took. Candidate rows
        // fetched inside the drip window carry this, so the finance arm's
        // supply yield is separable server-side.
        state.lastExploreDrip = { seed: seed.phrase, mode: picked.mode, t: now, topics: [] };
        // strongestReason "imp" makes the children born explore/seed — the
        // weakest evidence tier, exactly what an unearned lateral batch is.
        const added = await generateTopicsForSeeds([seed.phrase], 3, "imp");
        // Only the topics this drip actually added are the finance arm's
        // supply; candidate rows for them carry `drip_mode`.
        if (Array.isArray(added)) state.lastExploreDrip.topics = added.slice(0, 10);
        debug(`[Explore Drip] seeded "${seed.phrase}" (${picked.mode}) -> ${(added || []).length} explore topic(s)`);
        return true;
    } catch (err) {
        debug("[Explore Drip] failed:", err && err.message);
        return false;
    }
}

// The four retrieval forms per topic. YouTube has no "older than" filter
// (it removed sort-by-upload-date in Jan 2026 and never had an age window),
// so older eras come from relevance/popularity results bucketed by their
// (now real) dates; the recent form is the one era YouTube CAN be asked for.
//   recent: sp = popularity + uploaded this year + type:video (CAMSBAgFEAE=,
//           verified live 2026-09-06 — only uploads from the last year came back)
//   broad:  relevance, any era, bucketed by date downstream
//   depth:  relevance on topic + facet/qualifier, intent-precise
//   proven: YouTube "popularity" (blends watch time; not pure views since
//           Jan 2026) — the only supply of classic/vintage uploads
const DISCOVERY_FORMS = {
    recent: { sp: "CAMSBAgFEAE=", limit: 8 },
    broad: { sort: "relevance", limit: 10 },
    depth: { sort: "relevance", limit: 8 },
    proven: { sort: "views", limit: 6 }
};

// Qualifiers for the "depth" query form when topic policy has no specific facets.
const DEPTH_QUALIFIERS = ["documentary", "deep dive", "explained", "full process", "start to finish"];

function getRandomDepthQualifier() {
    return DEPTH_QUALIFIERS[Math.floor(Math.random() * DEPTH_QUALIFIERS.length)];
}

// Interleave arrays round-robin so dedupe treats the query FORMS evenly.
// (This is not era diversity — era balance is composeSlate's job.)
function interleaveArrays(...arrays) {
    const interleaved = [];
    const maxLen = Math.max(...arrays.map(a => a.length));
    for (let i = 0; i < maxLen; i++) {
        for (const arr of arrays) {
            if (i < arr.length) interleaved.push(arr[i]);
        }
    }
    return interleaved;
}

/**
 * Batched semantic classification of candidate videos via lazy-agent-service.
 * Classifies top candidate videos as ON_TOPIC, ADJACENT, NOVELTY, or OFF_TOPIC.
 */
/**
 * A cached classification is only trusted for the topic it was judged
 * against. The cache used to be keyed on video id alone, so one OFF_TOPIC
 * verdict for topic A permanently poisoned that video for topics B, C, D —
 * "military tank battle" is OFF_TOPIC for "fish tanks" and dead-on for
 * "tank museum restorations". A mismatched topic means re-classify.
 */
function cachedClassificationFor(videoId, topic) {
    const rec = state.candidateClassificationCache && state.candidateClassificationCache[videoId];
    if (!rec) return null;
    if (rec.topic && normalizeTopic(rec.topic) !== normalizeTopic(topic)) return null;
    return rec;
}

async function classifyCandidatesWithLLM(topic, candidates) {
    if (!candidates || candidates.length === 0) return candidates;
    if (state.settings && state.settings.semanticFilterEnabled === false) return candidates;

    const policy = getTopicPolicy(topic);
    if (!state.candidateClassificationCache) state.candidateClassificationCache = {};

    const unclassified = candidates.filter(v =>
        !v._classification && !cachedClassificationFor(v.id, topic)
    );

    if (unclassified.length > 0) {
        try {
            const controller = new AbortController();
            // 12s: the slice below can now span two backend batches of 15;
            // the old 6s budget was sized for one.
            const timeoutId = setTimeout(() => controller.abort(), 12000);
            const resp = await countedFetch("/api/wallgarden/classify-candidates", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    topic: topic,
                    intent: policy.intent || topic,
                    includeFacets: policy.includeFacets || [],
                    excludeFacets: policy.excludeFacets || [],
                    candidates: unclassified.slice(0, 30).map(v => ({
                        id: v.id,
                        title: v.title,
                        channel: v.channelName,
                        durationSecs: v.duration,
                        description: (v.description || "").slice(0, 200) || undefined
                    }))
                }),
                signal: controller.signal
            });
            clearTimeout(timeoutId);

            if (resp.ok) {
                const classifyPayload = await resp.json();
                if (classifyPayload && Array.isArray(classifyPayload.classifications)) {
                    classifyPayload.classifications.forEach(c => {
                        state.candidateClassificationCache[c.id] = {
                            classification: c.classification,
                            reason: c.reason,
                            topic: normalizeTopic(topic),
                            t: Date.now()
                        };
                    });
                    saveCandidateClassificationCache();
                }
            }
        } catch (err) {
            debug(`[Semantic Classifier] /classify-candidates failed or timed out for "${topic}":`, err.message);
        }
    }

    // Hydrate all candidates from cache — same-topic verdicts only.
    candidates.forEach(v => {
        const rec = v._classification ? null : cachedClassificationFor(v.id, topic);
        if (rec) {
            v._classification = rec.classification;
            v._classificationReason = rec.reason;
        }
    });

    return candidates;
}

// ── One rank scale ────────────────────────────────────────────────────
// The discovery axes (0..2.5), the classifier verdict and the legacy keyword
// score used to be combined inline at fetch time and never read again. This
// is the single place that combination lives, so the slate composer can
// recompute it from the CURRENT preferences (a dislike or a new liked channel
// changes the order, not only the gate).
function rankScoreFor(v, ctx) {
    const axis = scoreDiscoveryVideo(v, ctx);
    let semanticBonus = 0;
    if (v._classification === "ON_TOPIC") semanticBonus = 8;
    else if (v._classification === "ADJACENT") semanticBonus = 2;
    else if (v._classification === "NOVELTY") semanticBonus = -30;
    else if (v._classification === "OFF_TOPIC") semanticBonus = -40;
    const legacy = (ctx && typeof ctx.legacyScore === "number") ? ctx.legacyScore
        : (typeof v.score === "number" ? v.score : 0);
    const rankScore = axis.score * 10 + semanticBonus + Math.max(-15, Math.min(15, legacy)) * 0.2;
    return {
        rankScore,
        breakdown: { ...axis.breakdown, classification: v._classification || "heuristic", reason: v._classificationReason }
    };
}

// ── Slate composition: calibrated, capped, stochastic-optional ────────
// The pool is a candidate RESERVOIR, not an order. Until 2026-09-06 the ranked
// candidates were shuffled into it and a topic round-robin drew from it, so
// the rank never reached the screen and one channel could fill a batch.
//
// composeSlate is Steck's calibrated re-ranking (RecSys'18) with an MMR-style
// repeat penalty and optional Gumbel-top-k stochastic sampling (temperature > 0
// in buildSlateCtx, 0 in SLATE_DEFAULTS for deterministic callers/tests): each
// slot takes the candidate maximising
//   (1 - λ) · (relevance + Gumbel(0, τ))  −  λ · KL(p_era ‖ q_era)  −  penalty · repeats
// under per-channel and per-topic caps that relax only when nothing else is
// left. One explore slot mid-slate takes the best candidate from a topic the
// user has never been shown.
const SLATE_DEFAULTS = {
    lambda: 0.6,               // KL term is bounded ~ln(1/β); relevance is [0,1]
    beta: 0.01,                // Steck's smoothing so an empty bucket is finite
    caps: { channel: 2, topic: 3 },   // per 12 shown; scaled with the slate size
    perSlate: 12,
    repeatPenalty: 0.08,
    overCapPenalty: 5,         // fallback scan prefers the LEAST over-cap candidate
    exploreSlots: 1,
    temperature: 0             // 0 = deterministic; buildSlateCtx sets 0.15 for live slates
};

/**
 * Hard stream mixer (plan §4.3): seat targets per cluster, a stride/deficit
 * scheduler, and hard rules checked against the trailing window, not just the
 * batch — same cluster / channel / topic label gap >= minGap, title signature
 * gap 50, never a repeat video id, never adjacent. A relaxation ladder
 * (gap6 -> gap3 -> adjacent -> fill) fills only when supply is genuinely
 * short, and every step is counted + logged.
 */
function composeHardSlate(cand, n, o) {
    const rng = typeof o.rng === "function" ? o.rng : Math.random;
    const temperature = (typeof o.temperature === "number" && o.temperature > 0) ? o.temperature : 0;
    const minGap = (typeof o.minGap === "number" && o.minGap > 0) ? o.minGap : MIX_MIN_GAP;
    const mixState = (o.mixState && typeof o.mixState === "object") ? o.mixState : buildMixState(Date.now());
    const window = Array.isArray(o.mixWindow) ? o.mixWindow : (mixState.window || []);
    if (!mixState.deficits || typeof mixState.deficits !== "object") mixState.deficits = {};
    if (!mixState.relaxations || typeof mixState.relaxations !== "object") mixState.relaxations = {};
    MIX_RELAX_STEPS.forEach(k => { if (typeof mixState.relaxations[k] !== "number") mixState.relaxations[k] = 0; });
    const deficits = mixState.deficits;
    const relaxCounts = MIX_RELAX_STEPS.reduce((acc, k) => { acc[k] = 0; return acc; }, {});

    // Local DF fallback across candidates + trailing window so synthetic/unindexed
    // pools drop ubiquitous tokens (e.g. "samelabel" in 100% of topics) cleanly.
    const localTopics = new Set();
    cand.forEach(c => { if (c.topic) localTopics.add(c.topic); });
    window.forEach(r => { if (r && r.topic) localTopics.add(normalizeTopic(r.topic)); });
    const localDf = {};
    localTopics.forEach(t => {
        new Set(subjectTokens(t)).forEach(w => { localDf[w] = (localDf[w] || 0) + 1; });
    });
    const stemsFor = (t) => topicDistinctiveStems(t, localDf, localTopics.size);

    cand.forEach(c => {
        c.cluster = o.clusterOf(c.topic);
        c.sig = videoTitleSignature(c.v && c.v.title);
        c.id = c.v && c.v.id;
        c.stems = stemsFor(c.topic);
    });
    const clusterList = Array.from(new Set(cand.map(c => c.cluster)));

    // ── Seat targets: tempered liked-cluster share, computed ONCE per cluster ──
    // Excludes the synthetic unnamed leftover bucket from buildLikedClusters
    // (which can lump 80%+ of singleton likes into one key) and never multiplies
    // share by candidate video count in `cand`.
    const shares = {};
    const clusterTopics = new Map();
    cand.forEach(c => {
        const topicsInCluster = mapGetOrInit(clusterTopics, c.cluster, () => new Set());
        if (c.topic) topicsInCluster.add(c.topic);
    });
    const namedValues = [];
    try {
        const idx = buildLikedClusterShareIndex();
        const leftovers = (idx && idx.leftoverNames) ? idx.leftoverNames : new Set();
        if (idx && idx.topicToCluster && idx.topicToCluster.size) {
            clusterList.forEach(cl => {
                let bestShare = 0;
                (clusterTopics.get(cl) || []).forEach(tp => {
                    const liked = idx.topicToCluster.get(tp);
                    if (!liked || leftovers.has(liked)) return;
                    const s = idx.share[liked] || 0;
                    if (s > bestShare) bestShare = s;
                });
                if (bestShare > 0) {
                    shares[cl] = bestShare;
                    namedValues.push(bestShare);
                }
            });
        }
    } catch (e) { namedValues.length = 0; }
    if (!namedValues.length) {
        clusterList.forEach(cl => { shares[cl] = 1; });
    } else {
        const sortedVals = namedValues.slice().sort((a, b) => a - b);
        const median = sortedVals[Math.floor(sortedVals.length / 2)];
        const baseline = Math.max(median * 0.5, 1 / Math.max(1, clusterList.length));
        clusterList.forEach(cl => { if (!(shares[cl] > 0)) shares[cl] = baseline; });
    }
    const totalShare = Object.values(shares).reduce((a, b) => a + b, 0) || 1;
    const capShare = 2 / SLATE_DEFAULTS.perSlate;
    const pShare = {};
    clusterList.forEach(cl => { pShare[cl] = Math.sqrt((shares[cl] || 0) / totalShare); });
    const normalize = () => {
        const t = Object.values(pShare).reduce((a, b) => a + b, 0) || 1;
        clusterList.forEach(cl => { pShare[cl] /= t; });
    };
    normalize();
    for (let iter = 0; iter < 8; iter++) {
        const over = clusterList.filter(cl => pShare[cl] > capShare);
        if (!over.length) break;
        let excess = 0;
        over.forEach(cl => { excess += pShare[cl] - capShare; pShare[cl] = capShare; });
        const rest = clusterList.filter(cl => pShare[cl] < capShare);
        const restSum = rest.reduce((a, cl) => a + pShare[cl], 0);
        if (!restSum) break;
        rest.forEach(cl => { pShare[cl] += excess * (pShare[cl] / restSum); });
    }
    normalize();
    // Fractional stride deficits: every cluster accumulates n * pShare[cl]
    // instead of integer largestRemainderSlots, avoiding insertion-order tie
    // starvation when clusterList.length > n.
    const seatCap = Math.max(1, Math.floor((n - 1) / minGap) + 1);
    clusterList.forEach(cl => {
        const target = Math.min(seatCap, n * (pShare[cl] || 0));
        deficits[cl] = MIX_DEFICIT_DECAY * (deficits[cl] || 0) + target;
    });

    // ── Window indexes (gap checks are against the emitted stream) ──
    const initCluster = new Map(), initChannel = new Map(), initTopic = new Map(), initSig = new Map(), initStem = new Map();
    const lastCluster = new Map(), lastChannel = new Map(), lastTopic = new Map(), lastSig = new Map(), lastStem = new Map();
    const topicSeen = new Map(), channelSeen = new Map(), fullClusterSeen = new Map();
    const windowIds = new Set();
    const priorIds = (o.shownIds && typeof o.shownIds.has === "function") ? o.shownIds : null;
    const recentChannels = (o.recentChannels && typeof o.recentChannels === "object") ? o.recentChannels : null;
    const CROSS_CHANNEL_CAP = 3;
    window.forEach(r => {
        initCluster.set(r.cluster, r.pos);
        initChannel.set(r.channel, r.pos);
        initTopic.set(r.topic, r.pos);
        initSig.set(r.sig, r.pos);
        lastCluster.set(r.cluster, r.pos);
        lastChannel.set(r.channel, r.pos);
        lastTopic.set(r.topic, r.pos);
        lastSig.set(r.sig, r.pos);
        const rStems = Array.isArray(r.stems) && r.stems.length ? r.stems : stemsFor(r.topic);
        rStems.forEach(s => { initStem.set(s, r.pos); lastStem.set(s, r.pos); });
        topicSeen.set(r.topic, (topicSeen.get(r.topic) || 0) + 1);
        channelSeen.set(r.channel, (channelSeen.get(r.channel) || 0) + 1);
        fullClusterSeen.set(r.cluster, (fullClusterSeen.get(r.cluster) || 0) + 1);
        if (r.id) windowIds.add(r.id);
    });
    const basePos = window.length ? (window[window.length - 1].pos + 1) : 0;
    const eraCount = {};
    const chosen = [];
    const used = new Set();
    const batchCount = {};
    const batchChannelCount = {};
    const strictOpts = { enforceStem: true, enforceChannelCap: true };
    const noStemOpts = { enforceStem: false, enforceChannelCap: true };
    const noExtraOpts = { enforceStem: false, enforceChannelCap: false };

    const channelOver24h = (c) => {
        if (!recentChannels) return false;
        const chId = c.v && c.v.channelId;
        if (!c.channel && !chId) return false;
        const prev = Math.max(
            c.channel ? (recentChannels[c.channel] || 0) : 0,
            chId ? (recentChannels[chId] || 0) : 0
        );
        const batchCh = c.channel ? (batchChannelCount[c.channel] || 0) : 0;
        return (prev + batchCh) >= CROSS_CHANNEL_CAP;
    };
    const legal = (c, pos, gap, allowAdjacent, opts) => {
        if (used.has(c.i)) return false;
        if (c.id && (windowIds.has(c.id) || (priorIds && priorIds.has(c.id)))) return false;
        const prev = chosen.length ? chosen[chosen.length - 1] : (window.length ? window[window.length - 1] : null);
        if (!allowAdjacent && prev &&
            (prev.cluster === c.cluster || prev.channel === c.channel ||
             prev.topic === c.topic || prev.sig === c.sig)) return false;
        const gapOk = (map, key) => (!map.has(key) || pos - map.get(key) - 1 >= gap);
        if (!gapOk(lastCluster, c.cluster)) return false;
        if (!gapOk(lastChannel, c.channel)) return false;
        if (!gapOk(lastTopic, c.topic)) return false;
        if (lastSig.has(c.sig) && pos - lastSig.get(c.sig) - 1 < MIX_SIG_GAP) return false;
        if (opts && opts.enforceStem && c.stems && c.stems.length) {
            for (let si = 0; si < c.stems.length; si++) {
                if (!gapOk(lastStem, c.stems[si])) return false;
            }
        }
        if (opts && opts.enforceChannelCap && channelOver24h(c)) return false;
        return true;
    };
    const itemScore = (c) => {
        const total = chosen.length + 1;
        const mixed = {};
        ERA_BUCKETS.forEach(b => {
            const q = ((eraCount[b] || 0) + (b === c.era ? 1 : 0)) / total;
            mixed[b] = (1 - o.beta) * q + o.beta * ((o.targetEra || ERA_TARGET_MIX)[b] || 0);
        });
        const repeat = (topicSeen.get(c.topic) || 0) + (channelSeen.get(c.channel) || 0);
        return (1 - o.lambda) * c.relN + o.lambda * (-klDivergence(o.targetEra || ERA_TARGET_MIX, mixed))
            - o.repeatPenalty * repeat;
    };
    const sampleGumbel = () => {
        const u = Math.min(1 - 1e-12, Math.max(1e-12, rng()));
        return -Math.log(-Math.log(u));
    };
    const bestIn = (clusters, pos, gap, allowAdjacent, opts) => {
        let best = null, bestDef = -Infinity, bestScore = -Infinity;
        clusters.forEach(cl => {
            const baseDef = deficits[cl] || 0;
            // Prefer clusters never seen in the trailing 60-card window over
            // already-shown ones that just cleared minGap; cancels out between
            // unseen clusters so Gumbel jitter still shuffles them freely.
            const freshBoost = !fullClusterSeen.has(cl) ? (temperature > 0 ? 2.0 : 0.05) : 0;
            const jitter = temperature > 0 ? temperature * 1.5 * sampleGumbel() : 0;
            const effDef = baseDef + freshBoost + jitter;
            for (const c of cand) {
                if (c.cluster !== cl || !legal(c, pos, gap, allowAdjacent, opts)) continue;
                const sc = itemScore(c);
                if (effDef > bestDef || (effDef === bestDef && sc > bestScore)) {
                    bestDef = effDef; bestScore = sc; best = c;
                }
            }
        });
        return best;
    };
    // Anti-FIFO relaxation picker: when a gap threshold admits only a single
    // cluster (the exact mechanism behind the 7-topic FIFO conveyor belt) and
    // temperature > 0, sample randomly among the oldest non-adjacent clusters
    // so small pools never loop in identical order.
    const pickRelaxed = (pos, stepGap) => {
        const passing = [];
        clusterList.forEach(cl => {
            if (cand.some(c => c.cluster === cl && legal(c, pos, stepGap, false, noExtraOpts))) {
                passing.push(cl);
            }
        });
        if (!passing.length) return null;
        if (temperature > 0 && passing.length === 1) {
            const nonAdj = clusterList.filter(cl =>
                cand.some(c => c.cluster === cl && legal(c, pos, 1, false, noExtraOpts)));
            if (nonAdj.length >= 4) {
                nonAdj.sort((a, b) => (lastCluster.get(a) ?? -Infinity) - (lastCluster.get(b) ?? -Infinity));
                const k = Math.min(3, Math.max(2, Math.floor(nonAdj.length / 2)));
                const pickCl = nonAdj[Math.floor(rng() * k)];
                return bestIn([pickCl], pos, 1, false, noExtraOpts);
            }
        }
        return bestIn(passing, pos, stepGap, false, noExtraOpts);
    };
    const place = (c, pos) => {
        used.add(c.i);
        if (c.id) windowIds.add(c.id);
        chosen.push(c);
        batchCount[c.cluster] = (batchCount[c.cluster] || 0) + 1;
        if (c.channel) batchChannelCount[c.channel] = (batchChannelCount[c.channel] || 0) + 1;
        deficits[c.cluster] = (deficits[c.cluster] || 0) - 1;
        eraCount[c.era] = (eraCount[c.era] || 0) + 1;
        topicSeen.set(c.topic, (topicSeen.get(c.topic) || 0) + 1);
        channelSeen.set(c.channel, (channelSeen.get(c.channel) || 0) + 1);
        fullClusterSeen.set(c.cluster, (fullClusterSeen.get(c.cluster) || 0) + 1);
        lastCluster.set(c.cluster, pos);
        lastChannel.set(c.channel, pos);
        lastTopic.set(c.topic, pos);
        lastSig.set(c.sig, pos);
        (c.stems || []).forEach(s => lastStem.set(s, pos));
    };

    // ── Explore seat: a zero-impression cluster, position jittered ──
    const trailing = new Set(window.slice(-MIX_EXPLORE_TRAILING).map(r => r.cluster));
    let exploreClusters = clusterList.filter(cl => !trailing.has(cl));
    if (!exploreClusters.length) exploreClusters = clusterList.filter(cl => !fullClusterSeen.has(cl));
    exploreClusters = exploreClusters.slice().sort((a, b) =>
        (fullClusterSeen.get(a) || 0) - (fullClusterSeen.get(b) || 0));
    if (temperature > 0 && exploreClusters.length > 1) {
        // Shuffle within equal-impression tiers so the explore seat doesn't
        // deterministically walk clusterList insertion order.
        for (let i = exploreClusters.length - 1; i > 0; i--) {
            const seenI = fullClusterSeen.get(exploreClusters[i]) || 0;
            let lo = i;
            while (lo > 0 && (fullClusterSeen.get(exploreClusters[lo - 1]) || 0) === seenI) lo--;
            const j = lo + Math.floor(rng() * (i - lo + 1));
            [exploreClusters[i], exploreClusters[j]] = [exploreClusters[j], exploreClusters[i]];
        }
    }
    const exploreSlot = Math.min(n - 1, Math.floor(rng() * n));
    let exploreDone = false;

    for (let slot = 0; slot < n; slot++) {
        const pos = basePos + slot;
        if (!exploreDone && slot === exploreSlot && exploreClusters.length) {
            // Exposure first, deficit second: the explore seat exists to show
            // a cluster the stream has not touched, not to feed the scheduler.
            let ex = null;
            for (const cl of exploreClusters) {
                if ((batchCount[cl] || 0) >= seatCap) continue;
                const c = bestIn([cl], pos, minGap, false, strictOpts);
                if (c) { ex = c; break; }
            }
            if (ex) { place(ex, pos); exploreDone = true; continue; }
        }
        const strictClusters = clusterList.filter(cl => (batchCount[cl] || 0) < seatCap);
        const pick = bestIn(strictClusters, pos, minGap, false, strictOpts);
        if (pick) { place(pick, pos); continue; }
        // Relaxation ladder — relax distinctive-stem / 24h channel cap first,
        // before ever shrinking hard cluster/topic/channel minGap.
        let step = null, relaxed = null;
        for (const s of MIX_RELAX_STEPS) {
            if (s === "stem") {
                relaxed = bestIn(strictClusters, pos, minGap, false, noStemOpts)
                    || bestIn(strictClusters, pos, minGap, false, noExtraOpts);
            } else if (s === "gap10") {
                if (minGap <= 10) continue;
                relaxed = pickRelaxed(pos, 10);
            } else if (s === "gap6") {
                relaxed = pickRelaxed(pos, 6);
            } else if (s === "gap3") {
                relaxed = pickRelaxed(pos, 3);
            } else if (s === "adjacent") {
                relaxed = bestIn(clusterList, pos, 1, false, noExtraOpts)
                    || bestIn(clusterList, pos, 1, true, noExtraOpts);
            } else {
                // Try every cluster under the relaxed gap/adjacency rules
                // first; legal() already rejects priorIds (recently shown).
                relaxed = bestIn(clusterList, pos, 0, true, noExtraOpts);
                if (!relaxed) {
                    // Genuine last resort. Prefer an unseen candidate that
                    // still clears the 50-position title-signature gap; only
                    // when no such candidate exists allow a near-identical
                    // title, and only then allow a recently shown video.
                    const sigLegal = (c) => !lastSig.has(c.sig) || pos - lastSig.get(c.sig) - 1 >= MIX_SIG_GAP;
                    const scan = (allowSigRepeat, allowPrior) => {
                        let best = null, bestScore = -Infinity;
                        cand.forEach(c => {
                            if (used.has(c.i) || (c.id && windowIds.has(c.id))) return;
                            if (!allowPrior && c.id && priorIds && priorIds.has(c.id)) return;
                            if (!allowSigRepeat && !sigLegal(c)) return;
                            const sc = itemScore(c);
                            if (sc > bestScore) { bestScore = sc; best = c; }
                        });
                        return best;
                    };
                    relaxed = scan(false, false) || scan(true, false) || scan(true, true);
                }
            }
            if (relaxed) { step = s; break; }
        }
        if (!relaxed) break;
        mixState.relaxations[step] = (mixState.relaxations[step] || 0) + 1;
        relaxCounts[step] += 1;
        debug(`[Mix] relax ${step} reason=supply`);
        place(relaxed, pos);
    }

    // ── Legal batch ordering / shuffle pass (plan §4.4) ──
    // Only active when temperature > 0 (live feed). Rejects any swap that
    // introduces a new adjacency, cluster/channel/topic/sig, or stem violation
    // relative to the initial trailing window and preceding batch slots.
    if (temperature > 0 && chosen.length > 1) {
        const countViolations = (seq) => {
            const lc = new Map(initCluster), lch = new Map(initChannel),
                  lt = new Map(initTopic), lsg = new Map(initSig), lst = new Map(initStem);
            let hard = 0, stemV = 0, minClGap = Infinity;
            const tailWin = window.length ? window[window.length - 1] : null;
            for (let i = 0; i < seq.length; i++) {
                const c = seq[i];
                const pos = basePos + i;
                const p = i > 0 ? seq[i - 1] : tailWin;
                if (p && (p.cluster === c.cluster || p.channel === c.channel ||
                    p.topic === c.topic || p.sig === c.sig)) hard += 100;
                if (lc.has(c.cluster)) {
                    const g = pos - lc.get(c.cluster) - 1;
                    if (g < minClGap) minClGap = g;
                    if (g < minGap) hard += 1;
                }
                if (lch.has(c.channel) && pos - lch.get(c.channel) - 1 < minGap) hard += 1;
                if (lt.has(c.topic) && pos - lt.get(c.topic) - 1 < minGap) hard += 1;
                if (lsg.has(c.sig) && pos - lsg.get(c.sig) - 1 < MIX_SIG_GAP) hard += 10;
                (c.stems || []).forEach(s => {
                    if (lst.has(s) && pos - lst.get(s) - 1 < minGap) stemV += 1;
                });
                lc.set(c.cluster, pos); lch.set(c.channel, pos);
                lt.set(c.topic, pos); lsg.set(c.sig, pos);
                (c.stems || []).forEach(s => lst.set(s, pos));
            }
            return { hard, stemV, minClGap };
        };
        const baseV = countViolations(chosen);
        const minGapFloor = Math.min(baseV.minClGap, 3);
        for (let i = chosen.length - 1; i > 0; i--) {
            const j = Math.floor(rng() * (i + 1));
            if (i === j) continue;
            [chosen[i], chosen[j]] = [chosen[j], chosen[i]];
            const nextV = countViolations(chosen);
            if (nextV.hard > baseV.hard || nextV.stemV > baseV.stemV || nextV.minClGap < minGapFloor) {
                [chosen[i], chosen[j]] = [chosen[j], chosen[i]];
            }
        }
    }

    // Carry the scheduler across batches: deficits decay per batch and the
    // relaxation counters are the guardrail metric, both local-only.
    state.mixDeficits = deficits;
    state.mixRelaxations = mixState.relaxations;
    scheduleMixPersist();
    return { chosen, relaxCounts };
}

// composeHardSlate runs on every paint; its two scheduler fields are carried
// across batches but are local-only guardrail state, so coalesce them into one
// debounced flush instead of two synchronous JSON.stringify + setItem writes
// per paint. State fields are still assigned synchronously before returning.
const MIX_PERSIST_DEBOUNCE_MS = 250;
let _mixPersistTimer = null;
let _mixPersistDirty = false;
function flushMixPersist() {
    clearTimeout(_mixPersistTimer);
    _mixPersistTimer = null;
    if (!_mixPersistDirty) return;
    _mixPersistDirty = false;
    try {
        persistField("mix_deficits", state.mixDeficits);
        persistField("mix_relaxations", state.mixRelaxations);
    } catch (e) { /* storage may be unavailable in tests */ }
}
function scheduleMixPersist() {
    _mixPersistDirty = true;
    if (_mixPersistTimer !== null) return;
    _mixPersistTimer = setTimeout(flushMixPersist, MIX_PERSIST_DEBOUNCE_MS);
}

function composeSlate(pool, n, ctx) {
    const items = Array.isArray(pool) ? pool : [];
    const opts = Object.assign({}, SLATE_DEFAULTS, ctx || {});
    const caps = Object.assign({}, SLATE_DEFAULTS.caps, (ctx && ctx.caps) || {});
    const p = opts.targetEra || ERA_TARGET_MIX;
    const size = Math.min(Math.max(0, n | 0), items.length);
    const empty = { slate: [], breakdown: { era: {}, eraRaw: {}, topic: {}, channel: {}, target: p, kl: null } };
    if (size === 0) return empty;

    const now = (typeof opts.now === "number") ? opts.now : Date.now();
    const relFn = opts.relevance || (v => (typeof v._rankScore === "number" ? v._rankScore : 0));
    const eraOf = opts.eraOf || (v => eraBucketOf(v.published, now));
    const topicOf = opts.topicOf || (v => normalizeTopic(v._topic || v.discoveryTopic || ""));
    const channelOf = opts.channelOf || (v => ((v.channelName || "").toLowerCase() || v.channelId || ""));
    const scale = size / SLATE_DEFAULTS.perSlate;
    const capC = Number.isFinite(caps.channel) ? Math.max(1, Math.ceil(caps.channel * scale)) : Infinity;
    const capT = Number.isFinite(caps.topic) ? Math.max(1, Math.ceil(caps.topic * scale)) : Infinity;
    const clusterOfFn = typeof opts.clusterOf === "function" ? opts.clusterOf : null;
    const capCl = (clusterOfFn && Number.isFinite(caps.cluster)) ? Math.max(1, Math.ceil(caps.cluster * scale)) : Infinity;
    const temperature = (typeof opts.temperature === "number" && opts.temperature > 0) ? opts.temperature : 0;
    const rng = typeof opts.rng === "function" ? opts.rng : Math.random;
    const shownIds = (opts.shownIds && typeof opts.shownIds.has === "function") ? opts.shownIds : null;
    const lastTopTopic = opts.lastTopTopic ? normalizeTopic(opts.lastTopTopic) : "";

    const cand = items.map((v, i) => {
        const raw = eraOf(v);
        const rel = relFn(v);
        return { v, i, rel: Number.isFinite(rel) ? rel : 0, eraRaw: raw,
                 // An undated row is a clock that starts now: it competes as
                 // "recent" and can never satisfy an older bucket's share.
                 era: raw === "unknown" ? "recent" : raw,
                 topic: topicOf(v), channel: channelOf(v),
                 cluster: (clusterOfFn && (Number.isFinite(capCl) || opts.hardMix === true))
                     ? clusterOfFn(topicOf(v)) : "",
                 shownRecently: !!(shownIds && v && v.id && shownIds.has(v.id)) };
    });
    let lo = Infinity, hi = -Infinity;
    cand.forEach(c => { lo = Math.min(lo, c.rel); hi = Math.max(hi, c.rel); });
    // Bounded normalization over a FIXED 10-rank-point span, not pool min-max.
    cand.forEach(c => {
        const baseRelN = Math.max(0, Math.min(1, (c.rel - lo) / 10));
        if (temperature > 0) {
            const u = Math.min(1 - 1e-12, Math.max(1e-12, rng()));
            const gumbel = -Math.log(-Math.log(u));
            c.relN = baseRelN + temperature * gumbel;
        } else {
            c.relN = baseRelN;
        }
    });

    // ── Hard stream mixer (plan §4.3) ──
    // Runs only when the caller supplies clusterOf AND asks for hardMix; the
    // legacy greedy path below stays untouched for every other caller.
    if (opts.hardMix === true && clusterOfFn) {
        const { chosen: hardChosen, relaxCounts } = composeHardSlate(cand, size, opts);
        const eraCount = {}, eraRaw = {}, topicOwn = {}, channelOwn = {}, clusterOwn = {};
        hardChosen.forEach(c => {
            eraCount[c.era] = (eraCount[c.era] || 0) + 1;
            eraRaw[c.eraRaw] = (eraRaw[c.eraRaw] || 0) + 1;
            topicOwn[c.topic] = (topicOwn[c.topic] || 0) + 1;
            channelOwn[c.channel] = (channelOwn[c.channel] || 0) + 1;
            clusterOwn[c.cluster] = (clusterOwn[c.cluster] || 0) + 1;
        });
        const qFinal = {};
        ERA_BUCKETS.forEach(b => { qFinal[b] = hardChosen.length ? (eraCount[b] || 0) / hardChosen.length : 0; });
        return {
            slate: hardChosen.map(c => c.v),
            breakdown: {
                era: eraCount, eraRaw, topic: topicOwn, channel: channelOwn, cluster: clusterOwn,
                relax: relaxCounts, target: p,
                kl: hardChosen.length ? klDivergence(p, qFinal) : null
            }
        };
    }

    const chosen = [];
    const used = new Set();
    const cnt = { era: {}, topic: {}, channel: {}, cluster: {} };
    const own = { topic: {}, channel: {} };
    const prior = (opts.recent && typeof opts.recent === "object") ? opts.recent : {};
    ["topic", "channel"].forEach(k => {
        const src = prior[k] || {};
        Object.keys(src).forEach(key => { if (src[key] > 0) cnt[k][key] = src[key]; });
    });
    // Phase B3 cross-slate cap: at most 3 videos per channel per 24 h across
    // slates (the per-slate caps only ever bounded a single batch). Raw
    // feedMix.shown counts + this slate's own picks; relaxed — like every
    // other cap — only when nothing else remains, via overCapPenalty.
    const recentChannels = (opts.recentChannels && typeof opts.recentChannels === "object") ? opts.recentChannels : null;
    const CROSS_CHANNEL_CAP = 3;
    const overRecentChannel = (c) => !!(recentChannels &&
        ((recentChannels[c.channel] || 0) + (own.channel[c.channel] || 0)) >= CROSS_CHANNEL_CAP);
    const calibWith = (era) => {
        const total = chosen.length + 1;
        const mixed = {};
        ERA_BUCKETS.forEach(b => {
            const q = ((cnt.era[b] || 0) + (b === era ? 1 : 0)) / total;
            mixed[b] = (1 - opts.beta) * q + opts.beta * (p[b] || 0);
        });
        return -klDivergence(p, mixed);
    };
    const underCaps = (c) => (cnt.channel[c.channel] || 0) < capC && (cnt.topic[c.topic] || 0) < capT
        && (cnt.cluster[c.cluster] || 0) < capCl && !c.shownRecently && !overRecentChannel(c);
    const overCapCount = (c) =>
        ((cnt.channel[c.channel] || 0) >= capC ? 1 : 0) +
        ((cnt.topic[c.topic] || 0) >= capT ? 1 : 0) +
        ((cnt.cluster[c.cluster] || 0) >= capCl ? 1 : 0) +
        (c.shownRecently ? 1 : 0) +
        (overRecentChannel(c) ? 1 : 0);
    const take = (c) => {
        used.add(c.i); chosen.push(c);
        cnt.era[c.era] = (cnt.era[c.era] || 0) + 1;
        cnt.topic[c.topic] = (cnt.topic[c.topic] || 0) + 1;
        cnt.channel[c.channel] = (cnt.channel[c.channel] || 0) + 1;
        if (capCl !== Infinity) cnt.cluster[c.cluster] = (cnt.cluster[c.cluster] || 0) + 1;
        own.topic[c.topic] = (own.topic[c.topic] || 0) + 1;
        own.channel[c.channel] = (own.channel[c.channel] || 0) + 1;
    };
    const scan = (strict, slotIdx) => {
        let best = null, bestS = -Infinity;
        for (const c of cand) {
            if (used.has(c.i)) continue;
            // A caller-supplied cluster cap is a HARD cap (fallback renders
            // <=2 of one cluster + skeletons), so it is never relaxed here.
            if (capCl !== Infinity && (cnt.cluster[c.cluster] || 0) >= capCl) continue;
            if (strict && !underCaps(c)) continue;
            const repeat = (cnt.topic[c.topic] || 0) + (cnt.channel[c.channel] || 0);
            const topRepeatPen = (slotIdx === 0 && lastTopTopic && c.topic === lastTopTopic) ? 0.35 : 0;
            const sc = (1 - opts.lambda) * c.relN + opts.lambda * calibWith(c.era)
                - opts.repeatPenalty * repeat - topRepeatPen - (strict ? 0 : opts.overCapPenalty * overCapCount(c));
            if (sc > bestS) { bestS = sc; best = c; }
        }
        return best;
    };

    let exploreLeft = opts.exploreSlots || 0;
    const explorePos = Math.floor(size / 2);
    for (let slot = 0; slot < size; slot++) {
        if (exploreLeft > 0 && slot === explorePos && typeof opts.isUnexploredTopic === "function") {
            let best = null, bestRel = -Infinity;
            for (const c of cand) {
                if (used.has(c.i) || !underCaps(c) || !opts.isUnexploredTopic(c.topic)) continue;
                if (c.relN > bestRel) { bestRel = c.relN; best = c; }
            }
            if (best) { take(best); exploreLeft -= 1; continue; }
        }
        const best = scan(true, slot) || scan(false, slot);
        if (!best) break;
        take(best);
    }

    const eraRaw = {};
    chosen.forEach(c => { eraRaw[c.eraRaw] = (eraRaw[c.eraRaw] || 0) + 1; });
    const qFinal = {};
    ERA_BUCKETS.forEach(b => { qFinal[b] = (cnt.era[b] || 0) / chosen.length; });
    return {
        slate: chosen.map(c => c.v),
        breakdown: { era: cnt.era, eraRaw, topic: own.topic, channel: own.channel, target: p, kl: klDivergence(p, qFinal) }
    };
}

// Everything composeSlate needs from live state, built once per slate.
// RECENT_SLATE_HORIZON: 24 hours so returning across sessions within the same
// day damps recently-shown topics/channels instead of resetting after 15 min.
const RECENT_SLATE_HORIZON_MS = 24 * 3600e3;
const RECENT_SLATE_MAX_ROWS = 200;
const SHOWN_VIDEO_SUPPRESS_MS = 7 * 86400e3;

function buildRecentSlateCounts(now) {
    const rows = (state.feedMix && Array.isArray(state.feedMix.shown))
        ? state.feedMix.shown.slice(-RECENT_SLATE_MAX_ROWS) : [];
    const topics = {}, channels = {};
    rows.forEach(r => {
        const age = now - (r.t || 0);
        if (age < 0 || age > RECENT_SLATE_HORIZON_MS) return;
        const w = 1 - age / RECENT_SLATE_HORIZON_MS;
        if (r.topic) topics[r.topic] = Math.min(2.5, (topics[r.topic] || 0) + w);
        if (r.channel) channels[r.channel] = Math.min(2.5, (channels[r.channel] || 0) + w);
    });
    return { topic: topics, channel: channels };
}

// Phase B3 cross-slate channel cap (composeSlate): RAW shown counts per
// channel inside the 24 h horizon — unlike buildRecentSlateCounts' weighted,
// capped decay prior, the cap needs honest integers. Rows count under both
// their name and channelId so channelOf()'s name-or-id key always lands.
function buildRecentChannelCounts(now) {
    const rows = (state.feedMix && Array.isArray(state.feedMix.shown)) ? state.feedMix.shown : [];
    const counts = {};
    rows.forEach(r => {
        if (!r) return;
        const age = now - (r.t || 0);
        if (age < 0 || age > RECENT_SLATE_HORIZON_MS) return;
        if (r.channel) counts[r.channel] = (counts[r.channel] || 0) + 1;
        if (r.channelId) counts[r.channelId] = (counts[r.channelId] || 0) + 1;
    });
    return counts;
}

function buildRecentShownVideoIds(now) {
    const rows = (state.feedMix && Array.isArray(state.feedMix.shown)) ? state.feedMix.shown : [];
    const ids = new Set();
    let lastTopTopic = "";
    for (let i = 0; i < rows.length; i++) {
        const r = rows[i];
        if (!r) continue;
        const age = now - (r.t || 0);
        if (r.id && age >= 0 && age <= SHOWN_VIDEO_SUPPRESS_MS && !r.play && !r.like) {
            ids.add(r.id);
        }
        if (age >= 0 && age <= RECENT_SLATE_HORIZON_MS && r.topic) {
            lastTopTopic = r.topic;
        }
    }
    return { ids, lastTopTopic };
}

// ══════════════════════════════════════════════════════════════════════
// MIX WINDOW / MIX STATE (plan §4.2) — the stream the mixer is judged on.
// feedMix.shown is the emitted ledger; the window is its last 60 rows with
// cluster/sig/pos backfilled so legacy rows join the same rule set.
// ══════════════════════════════════════════════════════════════════════
const MIX_WINDOW_SIZE = 60;
const MIX_MIN_GAP = 15;             // >= 15 intervening cards (16 consecutive distinct)
const MIX_SIG_GAP = 50;             // same normalized title signature
const MIX_EXPLORE_TRAILING = 30;    // "zero impressions" is measured here
const MIX_DEFICIT_DECAY = 0.5;      // per-batch decay of the carried deficit
const SMART_FEED_BATCH_SIZE = 6;    // 6 cards = 6 distinct clusters per row
// Cold start fires this many topics at once, each in fetchVideosForTopic's
// fast mode (one broad yt-dlp form), so 3 topics are 3 requests: one wave on
// the scraper's 3-wide gate. Later rounds fetch the full 4 forms. It is
// deliberately NOT SMART_FEED_BATCH_SIZE: that 6 is the row/cluster target,
// not a request-concurrency budget.
const COLD_START_TOPIC_FAN = 3;
const LEGACY_SMART_FEED_BATCH_SIZE = 12;
const POOL_KEEP_PER_TOPIC = 4;      // 200-video reservoir holds ~50 distinct topics
const MIX_TARGET_READY_CLUSTERS = 20; // keep parallel preload fan-out active until >= 20 unblocked clusters

/** The mixer is opt-out: only an explicit false restores the legacy feed. */
function topicMixerOn() {
    return !(state.settings && state.settings.topicMixerEnabled === false);
}
const MIX_RELAX_STEPS = ["stem", "gap10", "gap6", "gap3", "adjacent", "fill"];

function buildMixWindow(now) {
    try { ensureTopicClusterIndex(); } catch (e) { /* keep last map */ }
    const rows = (state.feedMix && Array.isArray(state.feedMix.shown)) ? state.feedMix.shown : [];
    const start = Math.max(0, rows.length - MIX_WINDOW_SIZE);
    const out = [];
    for (let i = start; i < rows.length; i++) {
        const r = rows[i] || {};
        const topic = normalizeTopic(r.topic || "");
        // Always derive cluster from the CURRENT topicClusters map when topic
        // is present: cluster IDs ("c1", "c2", ...) renumber whenever the map
        // rebuilds or bumps version, so saved r.cluster values can drift.
        const cluster = topic ? topicClusterOf(topic) : (r.cluster || "solo:");
        let sig = r.sig;
        if (!sig) {
            const cached = (r.id && state.cache && state.cache.videos) ? state.cache.videos[r.id] : null;
            sig = videoTitleSignature((cached && cached.title) || topic);
        }
        out.push({
            id: r.id, topic, cluster,
            stems: topicDistinctiveStems(topic),
            channel: r.channel || r.channelId || "",
            sig, t: r.t || 0,
            pos: typeof r.pos === "number" ? r.pos : i
        });
    }
    return out;
}

function buildMixState(now, precomputedWindow) {
    const window = precomputedWindow || buildMixWindow(now);
    const deficits = {};
    Object.keys(state.mixDeficits || {}).forEach(k => { deficits[k] = state.mixDeficits[k]; });
    if (!state.mixRelaxations || typeof state.mixRelaxations !== "object") {
        state.mixRelaxations = { stem: 0, gap10: 0, gap6: 0, gap3: 0, adjacent: 0, fill: 0 };
    }
    MIX_RELAX_STEPS.forEach(k => {
        if (typeof state.mixRelaxations[k] !== "number") state.mixRelaxations[k] = 0;
    });
    const last = window.length ? window[window.length - 1] : null;
    return {
        window, deficits,
        lastCluster: last ? last.cluster : "",
        lastChannel: last ? last.channel : "",
        lastTopic: last ? last.topic : "",
        relaxations: state.mixRelaxations
    };
}

/** Keep at most `cap` highest-ranked videos per normalized topic in a pool. */
function trimPoolPerTopic(pool, cap) {
    const limit = Math.max(1, cap || POOL_KEEP_PER_TOPIC);
    const byTopic = new Map();
    (pool || []).forEach((v, idx) => {
        if (!v) return;
        const k = normalizeTopic(v._topic || v.discoveryTopic || "");
        mapGetOrInit(byTopic, k, () => []).push({ v, idx });
    });
    const keepIdxs = new Set();
    byTopic.forEach(topicEntries => {
        if (topicEntries.length <= limit) {
            topicEntries.forEach(entry => keepIdxs.add(entry.idx));
            return;
        }
        topicEntries.slice()
            .sort((a, b) => ((typeof b.v._rankScore === "number" ? b.v._rankScore : -Infinity) -
                             (typeof a.v._rankScore === "number" ? a.v._rankScore : -Infinity)) || (a.idx - b.idx))
            .slice(0, limit)
            .forEach(entry => keepIdxs.add(entry.idx));
    });
    return (pool || []).filter((_, idx) => keepIdxs.has(idx));
}

/** Distinct subject clusters in a candidate pool. */
function distinctClusterCount(pool) {
    try { ensureTopicClusterIndex(); } catch (e) { /* keep last map */ }
    return new Set((pool || []).map(v => topicClusterOf(v && (v._topic || v.discoveryTopic || "")))).size;
}

/** Distinct clusters in `pool` that have >= 1 unseen video clearing `minGap` against the emitted window. */
function unblockedClusterCount(pool, now, minGap) {
    const refNow = typeof now === "number" ? now : Date.now();
    const gap = (typeof minGap === "number" && minGap > 0) ? minGap : MIX_MIN_GAP;
    const win = buildMixWindow(refNow);
    const shownIds = buildRecentShownVideoIds(refNow).ids;
    const windowIds = new Set(win.map(r => r.id).filter(Boolean));
    const blocked = new Set(win.slice(-gap).map(r => r.cluster));
    const ready = new Set();
    (pool || []).forEach(v => {
        if (!v) return;
        if (v.id && (windowIds.has(v.id) || shownIds.has(v.id))) return;
        const t = normalizeTopic(v._topic || v.discoveryTopic || "");
        const cl = topicClusterOf(t);
        if (!blocked.has(cl)) ready.add(cl);
    });
    return ready.size;
}

/** True when the user's eligible topic catalog has at least one cluster not blocked or already pooled. */
function canFetchFreshClusters(now, minGap) {
    const refNow = typeof now === "number" ? now : Date.now();
    const gap = (typeof minGap === "number" && minGap > 0) ? minGap : MIX_MIN_GAP;
    try { ensureTopicClusterIndex(); } catch (e) { /* keep last map */ }
    const win = buildMixWindow(refNow);
    const blocked = new Set(win.slice(-gap).map(r => r.cluster));
    const pooled = new Set((state.smartFeedSuggestionPool || []).map(v =>
        topicClusterOf(normalizeTopic(v && (v._topic || v.discoveryTopic || "")))));
    const likeCounts = buildTopicLikeCounts(refNow);
    return (state.topics || []).some(t => {
        if (!t || t.weight <= 0) return false;
        const k = normalizeTopic(t.phrase);
        if (!k || isBurned(k) || isIgnoredTopic(k, likeCounts)) return false;
        // Same gate as composeTopicQueue's eligibility, or this answers "yes"
        // for clusters the composer can never draft (and "no" for niche ones).
        if (isTopicRetired(t, refNow)) return false;
        if (isRetirableBroadTopic(k) && !isBroadTopicEarned(k, likeCounts, t)) return false;
        const cl = topicClusterOf(k);
        return !blocked.has(cl) && !pooled.has(cl);
    });
}

/** First render needs one cluster per card of a batch. */
function canRenderFirstBatch(pool) {
    return distinctClusterCount(pool) >= SMART_FEED_BATCH_SIZE;
}

/** Cluster map readout: sizes, members, oversized flags. */
window.wgClusters = function () {
    const idx = state.topicClusters && state.topicClusters.version === TOPIC_CLUSTER_VERSION
        ? state.topicClusters : buildTopicClusterIndex();
    const clusters = idx.clusters.map(c => ({
        id: c.id, name: c.name, size: c.members.length,
        oversized: !!c.oversized, members: c.members.slice(0, 12)
    }));
    console.table(clusters.map(({ members, ...rest }) => rest));
    console.log(`${clusters.length} clusters over ${Object.keys(idx.byTopic).length} topics; ` +
        `${clusters.filter(c => c.oversized).length} oversized (logged, not split further).`);
    return { version: idx.version, clusters, byTopic: idx.byTopic };
};

/** Max consecutive run of `key` in a row list. */
function mixMaxRun(rows, key) {
    let max = 0, run = 0, prev = null;
    rows.forEach(r => {
        if (prev !== null && r[key] === prev) run += 1; else run = 1;
        prev = r[key];
        if (run > max) max = run;
    });
    return max;
}

/** Minimum gap between two rows sharing `key` (Infinity when none repeats). */
function mixMinGap(rows, key) {
    const last = new Map();
    let min = Infinity;
    rows.forEach((r, i) => {
        if (last.has(r[key])) min = Math.min(min, i - last.get(r[key]));
        last.set(r[key], i);
    });
    return min;
}

/** Gini of cluster exposure across the rows. */
function mixClusterGini(rows) {
    const counts = {};
    rows.forEach(r => { counts[r.cluster] = (counts[r.cluster] || 0) + 1; });
    const vals = Object.values(counts).sort((a, b) => a - b);
    const n = vals.length, total = vals.reduce((a, b) => a + b, 0);
    if (!n || !total) return 0;
    let acc = 0;
    vals.forEach((v, i) => { acc += (2 * (i + 1) - n - 1) * v; });
    return acc / (n * total);
}

/** Minimum stride distance between two rows sharing a distinctive subject stem. */
function mixMinStemGap(rows) {
    const last = new Map();
    let min = Infinity;
    rows.forEach((r, i) => {
        const stems = Array.isArray(r.stems) ? r.stems : topicDistinctiveStems(r.topic || "");
        stems.forEach(s => {
            if (last.has(s)) min = Math.min(min, i - last.get(s));
            last.set(s, i);
        });
    });
    return min;
}

/** Stream-level mixer readout: runs, gaps, density, relaxation counts. */
window.wgMixReport = function () {
    const now = Date.now();
    const window = buildMixWindow(now);
    const last12 = window.slice(-12);
    const last15 = window.slice(-15);
    const relax = state.mixRelaxations || {};
    const rep = {
        shown: (state.feedMix && state.feedMix.shown || []).length,
        window: window.length,
        maxRunCluster: mixMaxRun(window, "cluster"),
        maxRunChannel: mixMaxRun(window, "channel"),
        minGapCluster: mixMinGap(window, "cluster"),
        minGapChannel: mixMinGap(window, "channel"),
        minGapStem: mixMinStemGap(window),
        giniCluster: mixClusterGini(window),
        distinctClustersIn12: new Set(last12.map(r => r.cluster)).size,
        distinctClustersIn15: new Set(last15.map(r => r.cluster)).size,
        unblockedPoolClusters: unblockedClusterCount(state.smartFeedSuggestionPool || [], now),
        relaxations: MIX_RELAX_STEPS.reduce((o, k) => { o[k] = relax[k] || 0; return o; }, {})
    };
    console.table(rep);
    return rep;
};

function buildSlateCtx() {
    try { ensureTopicClusterIndex(); } catch (e) { /* keep last map */ }
    const now = Date.now();
    const likedChannels = new Set(getLikedChannelAffinity().keys());
    const shownInfo = buildRecentShownVideoIds(now);
    const likeCounts = buildTopicLikeCounts(now);
    // Phase B1/B3: channel-level quality (authority lift) + the raw 24 h
    // per-channel shown counts behind composeSlate's cross-slate cap.
    const channelQuality = buildChannelQuality();
    const recentChannels = buildRecentChannelCounts(now);
    // One window scan shared by both ctx.mixWindow and ctx.mixState.
    const mixWindow = buildMixWindow(now);
    return {
        now,
        temperature: 0.15,
        targetEra: deriveEraPrior(undefined, now),
        likedChannels,
        likeCounts,
        channelQuality,
        recentChannels,
        recent: buildRecentSlateCounts(now),
        shownIds: shownInfo.ids,
        lastTopTopic: shownInfo.lastTopTopic,
        // Fresh rank from CURRENT preferences; written back so the render
        // gate and the debug breakdown read the same number.
        relevance: (v) => {
            const topic = v._topic || v.discoveryTopic || "";
            if (topic && isIgnoredTopic(topic, likeCounts)) {
                v._rankScore = -10;
                return -10;
            }
            const legacy = getScoreAndMatches(v).score;
            const r = rankScoreFor(v, { topic, likedChannels, likeCounts, legacyScore: legacy, channelQuality });
            v._rankScore = r.rankScore;
            v._rankBreakdown = r.breakdown;
            return r.rankScore;
        },
        isUnexploredTopic: (t) => topicSignalTotal(t, "imp") === 0,
        // Stream mixer (plan §4.2/4.3): subject clusters, the emitted window,
        // carried deficits and the hard gap rules. topicMixerEnabled defaults
        // ON; setting it to false in state.settings restores the legacy slate.
        clusterOf: (t) => topicClusterOf(t),
        mixWindow,
        mixState: buildMixState(now, mixWindow),
        hardMix: topicMixerOn(),
        minGap: MIX_MIN_GAP
    };
}

// Same mutate-and-return contract the old round-robin picker had: the chosen
// videos leave the pool. Breakdown goes to the console under WG_DEBUG.
// ── Cold-start diversity ──────────────────────────────────────────────
// The preloader absorbs topics AS THEY LAND, so for one round trip the pool
// holds a single topic — and a slate composed from it is the "first 10
// videos are the same topic" bug. Both the first-render trigger and the
// batch entry gate on this.
function distinctTopicCount(pool) {
    return new Set((pool || []).map(v => normalizeTopic(v._topic || v.discoveryTopic || ""))).size;
}

function takeSlate(pool, n, ctx) {
    const { slate, breakdown } = composeSlate(pool, n, ctx || buildSlateCtx());
    const ids = new Set(slate.map(v => v.id));
    for (let i = pool.length - 1; i >= 0; i--) {
        if (ids.has(pool[i].id)) pool.splice(i, 1);
    }
    if (slate.length) debug(`[Slate] ${slate.length} picked — eras ${JSON.stringify(breakdown.era)} (raw ${JSON.stringify(breakdown.eraRaw)}), KL ${breakdown.kl === null ? "n/a" : breakdown.kl.toFixed(3)}, topics ${Object.keys(breakdown.topic).length}, channels ${Object.keys(breakdown.channel).length}`);
    return slate;
}

// ── Late classification: the model's verdict, off the render path ───────
// At most LATE_CLASSIFY_CONCURRENCY calls in flight; the rest queue. Verdicts
// are written onto the candidate objects (the same objects the pool holds),
// and NOVELTY/OFF_TOPIC survivors are evicted from the pool.
const LATE_CLASSIFY_CONCURRENCY = 2;
const _lateClassifyQueue = [];
let _lateClassifyInFlight = 0;

function scheduleLateClassification(topic, candidates) {
    if (!candidates || !candidates.length) return;
    // Default OFF: only run LLM candidate classification when explicitly enabled
    // in settings (semanticFilterEnabled === true).
    if (!state.settings || state.settings.semanticFilterEnabled !== true) return;
    _lateClassifyQueue.push({ topic, candidates });
    pumpLateClassification();
}

function pumpLateClassification() {
    while (_lateClassifyInFlight < LATE_CLASSIFY_CONCURRENCY && _lateClassifyQueue.length) {
        const job = _lateClassifyQueue.shift();
        _lateClassifyInFlight += 1;
        Promise.resolve()
            .then(() => classifyCandidatesWithLLM(job.topic, job.candidates))
            .then(() => applyLateClassifications(job.topic, job.candidates))
            .catch(err => console.warn(`[Classify] late classification failed for "${job.topic}":`, err && err.message))
            .finally(() => { _lateClassifyInFlight -= 1; pumpLateClassification(); });
    }
}

function applyLateClassifications(topic, candidates) {
    const bad = new Set(candidates
        .filter(v => v._classification === "NOVELTY" || v._classification === "OFF_TOPIC")
        .map(v => v.id));
    if (!bad.size) return 0;
    const pool = state.smartFeedSuggestionPool || [];
    const before = pool.length;
    state.smartFeedSuggestionPool = pool.filter(v => !bad.has(v.id));
    const evicted = before - state.smartFeedSuggestionPool.length;
    if (evicted) {
        saveSmartFeedSuggestionPool();
        debug(`[Classify] "${topic}": late verdicts evicted ${evicted} NOVELTY/OFF_TOPIC candidate(s) from the pool`);
    }
    return evicted;
}

// opts.fast === true is the cold-start form: ONE broad(relevance) collect and
// no music-supply queries, so a 3-topic cold fan is 3 requests — one wave on
// the scraper's 3 workers — instead of 12. Everything else stays 4 forms.
async function fetchVideosForTopic(topic, opts) {
    let videos = [];
    let success = false;
    const fetchCountPerRequest = 10;
    const policy = getTopicPolicy(topic);
    const fast = !!(opts && opts.fast === true);
    
    if (state.settings.useYtdlp) {
        try {
            // Era-aware 4-way parallel fetch — see DISCOVERY_FORMS.
            let depthQuery = "";
            if (fast) {
                debug(`[Smart Feed Fetch] fast broad(relevance) only for "${topic}"`);
            } else {
                if (policy && Array.isArray(policy.includeFacets) && policy.includeFacets.length > 0) {
                    const facet = policy.includeFacets[Math.floor(Math.random() * policy.includeFacets.length)];
                    depthQuery = `${topic} ${facet}`;
                } else {
                    depthQuery = `${topic} ${getRandomDepthQualifier()}`;
                }
                debug(`[Smart Feed Fetch] 4-way parallel for "${topic}" — recent(this year) + broad(relevance) + depth(${depthQuery}) + proven(popularity)`);
            }

            const fetchOne = async (query, how, label, limit = fetchCountPerRequest) => {
                return withScraperSlot(1, async () => {
                    const controller = new AbortController();
                    // The scraper queues searches behind a 3-wide gate and gives
                    // each one 25 s; abort a little above that so a queued form
                    // returns instead of being dropped at 15 s and re-asked.
                    const timeoutId = setTimeout(() => controller.abort(), 30000);
                    try {
                        // The scraper's raw `sp` (YouTube results-filter token) wins
                        // over `sort` when both are sent, so send exactly one.
                        const body = {
                            source: "youtube",
                            query: query,
                            limit: limit,
                            days_back: 0,
                            require_transcript: false
                        };
                        if (how && how.sp) body.sp = how.sp; else body.sort = (how && how.sort) || "relevance";
                        const resp = await postScraperCollect(body, controller.signal);
                        clearTimeout(timeoutId);
                        if (resp.ok) {
                            const collectResult = await resp.json();
                            if (collectResult && Array.isArray(collectResult.items)) {
                                debug(`[Smart Feed Fetch] ${label} returned ${collectResult.items.length} videos`);
                                return collectResult.items;
                            }
                        }
                    } catch (err) {
                        clearTimeout(timeoutId);
                        console.warn(`[Smart Feed Fetch] ${label} request failed:`, err.message);
                    }
                    return [];
                });
            };

            // Four forms, fired in parallel. Each is one yt-dlp subprocess on
            // the scraper (hard 10s timeout there), so the cold-start fan-out
            // below was lowered 6 -> 4 topics to keep peak concurrency flat.
            const F = DISCOVERY_FORMS;
            // Core topics deserve more candidates than an explore experiment:
            // scale every form's limit by the topic's role budget (10/8/5).
            const hint = topicFetchHint(topic);
            const lim = base => Math.max(3, Math.round(base * hint.fetchBudget / QUEUE_COMPOSE.fetchBudget.core));
            const [recentItems, broadItems, depthItems, provenItems] = fast
                ? [[], await fetchOne(topic, F.broad, "broad(relevance)", lim(F.broad.limit)), [], []]
                : await Promise.all([
                    fetchOne(topic, F.recent, "recent(this-year+popularity)", lim(F.recent.limit)),
                    fetchOne(topic, F.broad, "broad(relevance)", lim(F.broad.limit)),
                    fetchOne(depthQuery, F.depth, `depth(${depthQuery})`, lim(F.depth.limit)),
                    fetchOne(topic, F.proven, "proven(popularity:capped)", lim(F.proven.limit))
                ]);

            // Map items to video objects, tagging form + in-form rank for the scorer
            const mapItems = (items, form) => {
                const mapped = [];
                items.forEach((item, idx) => {
                    if (item.video_id) {
                        mapped.push({
                            id: item.video_id,
                            title: item.title,
                            channelName: item.channel,
                            // UC… id from the scraper (added 2026-08-22) — empty only on
                            // its DuckDuckGo fallback. Real ids make id-based channel
                            // blocking and graph Channel nodes finally work on discovery.
                            channelId: item.channel_id || "",
                            published: item.published_at ? Date.parse(item.published_at) : null,
                            // Approximate (month/year real, day = today's) — see eraBucketOf.
                            publishedEstimated: !!item.published_at_estimated,
                            // First ~200 chars of the results-card snippet; a classifier
                            // hint, stripped again before the pool is persisted.
                            description: item.description || "",
                            duration: item.duration_secs,
                            viewCount: item.view_count,
                            // Phase B5: yt-dlp flat fields, consumed by the q lookup
                            // ahead of the cached /youtube/channel stats.
                            ...scraperChannelFields(item),
                            isDiscover: true,
                            discoveryTopic: topic,
                            _form: form,
                            _fetchRank: idx
                        });
                    }
                });
                return mapped;
            };

            const recentVideos = mapItems(recentItems, "recent");
            const broadVideos = mapItems(broadItems, "broad");
            const depthVideos = mapItems(depthItems, "depth");
            const provenVideos = mapItems(provenItems, "proven");

            // Interleave forms round-robin so dedupe treats them evenly
            const interleaved = interleaveArrays(recentVideos, broadVideos, depthVideos, provenVideos);

            // Deduplicate by video id
            const seenIds = new Set();
            interleaved.forEach(v => {
                if (!seenIds.has(v.id)) {
                    seenIds.add(v.id);
                    videos.push(v);
                }
            });

            // Music-topic supply shaping: a genre query also surfaces gossip
            // channels, so add up to two artist/track queries from the user's
            // music seeds beside the generic forms (which stay as the
            // exploration fallback). Filed under this topic, tagged "music".
            // Fast (cold-start) fetches skip it: those are extra scraper calls.
            if (!fast && isMusicDiscoveryTopic(topic)) {
                const musicQueries = musicSupplyQueriesForTopic(topic);
                const musicBatches = await Promise.all(musicQueries.map(q => fetchMusicVideosForQuery(q)));
                let musicAdded = 0;
                musicBatches.forEach(batch => (batch || []).forEach(v => {
                    if (!v || !v.id || seenIds.has(v.id)) return;
                    seenIds.add(v.id);
                    v.discoveryTopic = topic;
                    videos.push(v);
                    musicAdded++;
                }));
                debug(`[Smart Feed Fetch] music supply for "${topic}": +${musicAdded} from ${JSON.stringify(musicQueries)}`);
            }

            if (videos.length > 0) {
                success = true;
                const formBreakdown = {
                    recent: videos.filter(v => v._form === "recent").length,
                    broad: videos.filter(v => v._form === "broad").length,
                    depth: videos.filter(v => v._form === "depth").length,
                    proven: videos.filter(v => v._form === "proven").length
                };
                debug(`[Smart Feed Fetch] Total unique videos for "${topic}": ${videos.length} (recent:${formBreakdown.recent}, broad:${formBreakdown.broad}, depth:${formBreakdown.depth}, proven:${formBreakdown.proven})`);
            }
        } catch (err) {
            console.error(`[Smart Feed Fetch] Scraper fetch failed for "${topic}":`, err);
        }
    }
    
    if (!success) {
        try {
            const url = `/youtube/results?search_query=${encodeURIComponent(topic)}`;
            const controller = new AbortController();
            const timeoutId = setTimeout(() => controller.abort(), 12000);
            const resp = await fetch(url, { signal: controller.signal });
            clearTimeout(timeoutId);
            if (resp.ok) {
                const htmlText = await resp.text();
                const ytData = parseYtInitialDataFromScripts(htmlText);
                
                if (ytData) {
                    const contents = ytData.contents?.twoColumnSearchResultsRenderer?.primaryContents?.sectionListRenderer?.contents || [];
                    for (const sec of contents) {
                        const items = sec.itemSectionRenderer?.contents || [];
                        for (const item of items) {
                            if (item.videoRenderer) {
                                const vr = item.videoRenderer;
                                const videoId = vr.videoId;
                                const title = vr.title?.runs?.[0]?.text || "";
                                const channelName = vr.ownerText?.runs?.[0]?.text || "Unknown Channel";
                                if (videoId && title) {
                                    videos.push({
                                        id: videoId,
                                        title: title,
                                        channelName: channelName,
                                        // HTML-scrape fallback: the results page carries no
                                        // stable UC… id worth trusting — name-only.
                                        channelId: "",
                                        published: parseYtAgeText(vr.publishedTimeText?.simpleText),
                                        duration: parseYtDurationText(vr.lengthText?.simpleText),
                                        viewCount: parseYtViewsText(vr.viewCountText?.simpleText),
                                        isDiscover: true,
                                        discoveryTopic: topic,
                                        _form: "broad",
                                        _fetchRank: videos.length
                                    });
                                    if (videos.length >= fetchCountPerRequest) break;
                                }
                            }
                        }
                        if (videos.length >= fetchCountPerRequest) break;
                    }
                    success = true;
                }
            }
        } catch (err) {
            console.error(`[Smart Feed Fetch] HTML search fallback failed for "${topic}":`, err);
        }
    }
    
    if (videos.length > 0) {
        return gateAndRankDiscoveryVideos(videos, topic, policy);
    }

    return [];
}

/**
 * The shared candidate pipeline for every discovery supply form (the four
 * search forms AND the B4 liked-channel form): spam-shape gate, B2 channel
 * gates, legacy scoring, blocked/watched/disliked filters, late
 * classification, rank + sort. Pure over `videos` (mutates the candidates'
 * score fields, touches no state) so a fifth form cannot drift from it.
 * `opts.likedChannelSupply` marks the liked-channel form: its rows are a
 * channel's uploads, not answers to the topic query, so the search-result
 * relevance gate does not apply to them.
 */
function gateAndRankDiscoveryVideos(videos, topic, policy, opts) {
    // Option B instrumentation: liked-channel supply rows that belong to a
    // finance-trusted channel are retagged so the ledger separates the arm.
    // No gate reads _form; the map is built once, not per candidate.
    const trustMap = buildChannelFinanceTrust();
    (videos || []).forEach(v => {
        if (v && v._form === "liked-channel" && financeTrustForChannel(v.channelId, v.channelName, trustMap) > 0) {
            v._form = "liked-channel-finance";
        }
    });
    const spamLikedChannels = new Set(getLikedChannelAffinity().keys());
    const spamDropped = {};
    const gateLog = {};
    // Phase B2: per-channel quality gates beside isSpamShapedVideo. The
    // liked-channel exemption is absolute — a channel the user liked is
    // never dropped for channel history, same rule as the low-views floor.
    const channelQuality = buildChannelQuality();
    const channelPoolStats = buildChannelPoolStats();
    // Gossip-channel gate: one profile per channel in this batch (extended by
    // the cached history), one verdict per channel, seeds built once.
    const channelProfiles = buildChannelProfiles(videos);
    rememberChannelProfiles(channelProfiles);
    const gossipMusicTopic = isMusicDiscoveryTopic(topic);
    const gossipMusicArtists = new Set((getMusicSeeds().artists || []).map(compactArtistName).filter(Boolean));
    const gossipVerdicts = new Map();
    // Search-result relevance: a search row whose title shares no subject
    // token with the query that fetched it is not about the topic it would be
    // labelled with. Skipped for liked-channel supply, music topics (titles
    // name artists/tracks, not the genre), topics under 2 subject tokens and
    // titles under 2 tokens (too little text to judge).
    let topicSubject = subjectTokens(topic || "");
    if (!topicSubject.length) topicSubject = clusterTokens(topic || "");
    const topicSubjectSet = new Set(topicSubject);
    const relevanceGate = !(opts && opts.likedChannelSupply) && !gossipMusicTopic && topicSubjectSet.size >= 2;
    let topicMismatchDropped = 0;
    const isTopicMismatch = (v, likedExempt) => {
        if (!relevanceGate || likedExempt) return false;
        // A semantic verdict outranks the token test. NOVELTY/OFF_TOPIC rows
        // are rejected below under their own reason, so any verdict skips it.
        if (v._classification) return false;
        const titleTokens = clusterTokens(v.title || "");
        if (titleTokens.length < 2) return false;
        return !titleTokens.some(t => topicSubjectSet.has(t));
    };
    // Ledger rows for every candidate this pipeline evaluates. Built here, not
    // in recordFeedShown: the rejected half of the supply is the whole point
    // (the pump gate's yield), and it never reaches the shown ledger.
    const rowByVideo = new Map();
    const rowFor = (v) => {
        let row = rowByVideo.get(v);
        if (!row) {
            row = feedCandidateRow(v, topic, trustMap);
            rowByVideo.set(v, row);
        }
        return row;
    };
    const rejectCandidate = (v, reason, verdict) => {
        const row = rowFor(v);
        row.rejected = reason;
        // The pump gate's pattern string only counts when it CAUSED the
        // rejection; a liked channel is exempt and is not a scam rejection.
        if (reason === "finance-scam") row.scam_pattern = reason;
        if (reason.startsWith("channel-gossip")) {
            row.channel_gate = reason;
            row.channel_score = verdict && typeof verdict.score === "number" ? verdict.score : null;
            row.channel_evidence = (verdict && verdict.evidence) || null;
        }
    };
    const kept = videos.filter(v => {
        // Hard spam-shape gate first — cheaper than scoring, far cheaper
        // than the classifier call the survivors get.
        const spamReason = isSpamShapedVideo(v, spamLikedChannels);
        if (spamReason) {
            spamDropped[spamReason] = (spamDropped[spamReason] || 0) + 1;
            rejectCandidate(v, spamReason);
            return false;
        }

        const chanName = (v.channelName || "").toLowerCase();
        const likedExempt = spamLikedChannels.has(chanName);
        const cq = (v.channelId && channelQuality.get(v.channelId)) ||
            (chanName && channelQuality.get(chanName)) || null;
        if (cq && !likedExempt) {
            if (cq.dislikes >= 2) {
                spamDropped["channel-dislikes"] = (spamDropped["channel-dislikes"] || 0) + 1;
                rejectCandidate(v, "channel-dislikes");
                return false;
            }
            if (cq.impressions >= 8 && cq.plays === 0) {
                spamDropped["channel-unengaged"] = (spamDropped["channel-unengaged"] || 0) + 1;
                rejectCandidate(v, "channel-unengaged");
                return false;
            }
        }

        // Gossip-channel gate. A liked channel is never dropped; a blocked
        // one is left to the blocked-channel rejection below so the ledger
        // keeps that reason.
        const profile = channelProfiles[channelProfileKey(v)];
        if (profile && !likedExempt && !isChannelBlocked(v.channelId, v.channelName)) {
            let verdict = gossipVerdicts.get(profile);
            if (!verdict) {
                verdict = shouldDropGossipChannel(profile, topic, {
                    likedExempt, musicTopic: gossipMusicTopic, musicArtists: gossipMusicArtists
                });
                gossipVerdicts.set(profile, verdict);
            }
            // Outside music topics only an explicit gossip brand may drop:
            // generic "podcast"/"news"/"interview" shapes must not kill a
            // legitimate hobby channel.
            const gossipScope = gossipMusicTopic || verdict.evidence.brandHit === 1;
            if (verdict.drop && gossipScope) {
                spamDropped["channel-gossip"] = (spamDropped["channel-gossip"] || 0) + 1;
                rejectCandidate(v, "channel-gossip", verdict);
                return false;
            }
            // Learned signatures stay inside the gossip scope: a block/dislike
            // teaches a format, and applying it to an unrelated non-gossip
            // channel outside music topics risks false drops.
            if (gossipScope && !verdict.evidence.exempt && verdict.evidence.userNegative) {
                spamDropped["channel-gossip-similar"] = (spamDropped["channel-gossip-similar"] || 0) + 1;
                rejectCandidate(v, "channel-gossip-similar", verdict);
                return false;
            }
        }

        const evaluation = getScoreAndMatches(v);
        v.score = evaluation.score;
        v.matchedTopics = evaluation.matches;

        // Demote (never drop): a channel with >=3 pool videos ALL above 5M
        // views and zero likes/plays is high-view spam — viral slop that is
        // shown constantly and never chosen. No quality record at all means
        // zero evidence too; a liked channel always has likes > 0 there.
        if (!likedExempt) {
            const likes = cq ? cq.likes : 0;
            const plays = cq ? cq.plays : 0;
            if (likes === 0 && plays === 0) {
                const stats = (v.channelId && channelPoolStats[v.channelId]) ||
                    (chanName && channelPoolStats[chanName]) || null;
                if (stats && stats.count >= 3 && stats.allHighView) {
                    v.score -= 2.5;
                    gateLog["channel-highview-demote"] = (gateLog["channel-highview-demote"] || 0) + 1;
                }
            }
        }

        const isBlockedChannel = isChannelBlocked(v.channelId, v.channelName);

        // Never resurface videos already watched (incl. synced from YouTube) or disliked
        const isWatched = state.watchedHistory && state.watchedHistory[v.id];
        const isDisliked = state.videoRatings && state.videoRatings[v.id] < 0;

        // Deterministic hard exclusion: if title matches topic's excludeFacets, rejectedFacets, or novelty pattern
        const titleLower = (v.title || "").toLowerCase();
        const isExcludedFacet = policy.excludeFacets && policy.excludeFacets.some(f => titleLower.includes(f.toLowerCase()));
        const rejectedFacetHit = isRejectedByFacet(v.title || "") || isRejectedByFacet(topic);
        const isHardNovelty = WG_NOVELTY_RE.test(v.title || "") && !/\b(lego|minecraft|roblox|toy|brick)\b/i.test(topic);

        if (isExcludedFacet || rejectedFacetHit || isHardNovelty) {
            v._classification = "NOVELTY";
            v._classificationReason = rejectedFacetHit ? `rejected facet (${rejectedFacetHit})` : (isExcludedFacet ? "excluded facet match" : "novelty pattern match");
        }

        if (isBlockedChannel) { rejectCandidate(v, "blocked-channel"); return false; }
        if (isWatched) { rejectCandidate(v, "watched"); return false; }
        if (isDisliked) { rejectCandidate(v, "disliked"); return false; }
        if (rejectedFacetHit) { rejectCandidate(v, "rejected-facet"); return false; }
        if (v.score <= -10) { rejectCandidate(v, "low-score"); return false; }
        if (isTopicMismatch(v, likedExempt)) {
            topicMismatchDropped += 1;
            rejectCandidate(v, "topic-mismatch");
            return false;
        }
        return true;
    });

    if (Object.keys(spamDropped).length) {
        debug(`[Discovery] "${topic}": dropped spam-shaped ${JSON.stringify(spamDropped)}`);
    }
    if (topicMismatchDropped) {
        debug(`[Discovery] "${topic}": dropped ${topicMismatchDropped} topic-mismatch result(s)`);
    }
    if (Object.keys(gateLog).length) {
        debug(`[Discovery] "${topic}": channel gates ${JSON.stringify(gateLog)}`);
    }

    // The classifier is a ~10 s Jetson call per topic (measured 10.2 s for
    // 30 candidates on 2026-09-06) and it sat on the critical path of every
    // render: nothing appeared until the scraper AND the model had both
    // answered. Candidates now ship on the heuristic rank; the verdicts
    // land in the background and evict NOVELTY/OFF_TOPIC from the pool
    // when they arrive (composeSlate re-ranks from `_classification` at
    // every draw, so a late verdict still orders later slates).
    scheduleLateClassification(topic, kept.slice(0, 30));

    // Rank best-first so the downstream per-topic keep takes the top
    // candidates instead of whatever arrived first.
    const likedChannels = new Set(getLikedChannelAffinity().keys());
    kept.forEach(v => {
        const r = rankScoreFor(v, { topic, topicPolicy: policy, likedChannels, legacyScore: v.score });
        v._rankScore = r.rankScore;
        v._rankBreakdown = r.breakdown;
    });

    // Filter out outright NOVELTY and OFF_TOPIC candidates before feed cap
    const filteredKept = kept.filter(v => {
        if (v._classification === "NOVELTY") { rejectCandidate(v, "novelty"); return false; }
        if (v._classification === "OFF_TOPIC") { rejectCandidate(v, "off-topic"); return false; }
        if (v._rankScore <= -5) { rejectCandidate(v, "low-rank"); return false; }
        return true;
    });

    filteredKept.forEach(v => { rowFor(v).accepted = true; });
    recordFeedCandidates(Array.from(rowByVideo.values()));

    filteredKept.sort((a, b) => b._rankScore - a._rankScore);
    return filteredKept;
}

/**
 * Per-channel stats over the LIVE pool (suggestion reservoir + rendered
 * feed), shared by the B2 high-view demotion: how many pool videos a channel
 * has, and whether ALL of them sit above the 5M-view viral floor. Keyed by
 * channelId AND lowercased name so either lookup lands.
 */
function buildChannelPoolStats() {
    const stats = {};
    const add = (v) => {
        if (!v) return;
        const cid = v.channelId || "";
        const nm = (v.channelName || "").toLowerCase();
        const primaryKey = cid || nm;
        if (!primaryKey) return;
        let s = (cid && stats[cid]) || (nm && stats[nm]) || null;
        if (!s) {
            s = { count: 0, allHighView: true };
            if (cid) stats[cid] = s;
            if (nm) stats[nm] = s;
        }
        s.count += 1;
        const vc = Number(v.viewCount);
        if (!(Number.isFinite(vc) && vc > 5e6)) s.allHighView = false;
    };
    (state.smartFeedSuggestionPool || []).forEach(add);
    (state.smartFeedVideos || []).forEach(add);
    return stats;
}

// ── Liked-channel upload supply (plan §5 B4) ──────────────────────────
// A fifth supply form with quality by construction: uploads from channels the
// user already liked cannot be spam channels. Runs only from the pool-fill
// path (never per topic), max 3 channels per run, 6 h per-channel cache.
const LIKED_CHANNEL_SUPPLY_TTL_MS = 6 * 3600e3;
const LIKED_CHANNEL_SUPPLY_MAX_CHANNELS = 3;
const LIKED_CHANNEL_SUPPLY_MAX_UPLOADS = 6;
// Option B: finance-trusted liked channels get the larger budget (5 channels
// / 8 uploads); every other channel keeps today's 3 x 6.
const FINANCE_SUPPLY_MAX_UPLOADS = 8;
// Ranking scan bound: trust sorts first, so the scan must reach past the
// finance band to find the 3 non-finance channels behind it.
const LIKED_CHANNEL_SUPPLY_SCAN_MAX = 24;
let _likedChannelSupplyInFlight = null;

/** Phase B5: scraper flat-output channel fields normalised for the q lookup. */
function scraperChannelFields(item) {
    const out = {};
    if (item && item.channel_follower_count !== undefined && item.channel_follower_count !== null) {
        const n = Number(item.channel_follower_count);
        if (Number.isFinite(n)) out.channelSubs = n;
    }
    if (item && item.channel_is_verified !== undefined) {
        out.channelVerified = item.channel_is_verified === true || item.channel_is_verified === "true" || item.channel_is_verified === 1;
    }
    return out;
}

/**
 * Top liked channels that carry a channelId and are not blocked. Option B:
 * finance-trust ranks first; affinity breaks ties. Each entry carries the
 * trust so the caller can size the fetch without rebuilding the map.
 */
function topLikedChannelIdsWithId(limit) {
    const aff = getLikedChannelAffinity();
    const trustMap = buildChannelFinanceTrust();
    const ranked = Array.from(aff.entries())
        .map(([nm, affinity]) => ({ nm, affinity, financeTrust: financeTrustForChannel("", nm, trustMap) }))
        .sort((a, b) => (b.financeTrust - a.financeTrust) || (b.affinity - a.affinity));
    const idByName = {};
    Object.values(state.ratingStates || {}).forEach(st => {
        if (!st || st.r !== 5 || !st.v || !st.v.channelName || !st.v.channelId) return;
        const nm = st.v.channelName.toLowerCase();
        if (!idByName[nm]) idByName[nm] = st.v.channelId;
    });
    const out = [];
    ranked.forEach(entry => {
        if (out.length >= limit) return;
        const nm = entry.nm;
        const cid = idByName[nm];
        if (!cid || isChannelBlocked(cid, nm)) return;
        out.push({ channelId: cid, channelName: nm, financeTrust: entry.financeTrust });
    });
    return out;
}

/**
 * Option B supply selection: finance channels first (up to 5), then
 * non-finance ones capped at today's 3. Finance buys more channels; the
 * non-finance budget is untouched.
 */
function selectLikedChannelSupply(ranked) {
    const finance = ranked.filter(c => c.financeTrust > 0).slice(0, FINANCE_SUPPLY_MAX_CHANNELS);
    const rest = ranked.filter(c => !(c.financeTrust > 0)).slice(0, LIKED_CHANNEL_SUPPLY_MAX_CHANNELS);
    return finance.concat(rest);
}

/** Shown count per channel (id + lowercased name) over the last 7 days. */
function channelShownCounts7d(now) {
    const counts = {};
    const horizon = now - 7 * 86400e3;
    ((state.feedMix && Array.isArray(state.feedMix.shown) && state.feedMix.shown) || []).forEach(row => {
        if (!row || !Number.isFinite(row.t) || row.t < horizon) return;
        if (row.channelId) counts[row.channelId] = (counts[row.channelId] || 0) + 1;
        if (row.channel) counts[row.channel] = (counts[row.channel] || 0) + 1;
    });
    return counts;
}

/** Most frequent mined topic across the channel's liked videos, else "". */
function dominantMinedTopicForChannel(channelName) {
    const nm = (channelName || "").toLowerCase();
    if (!nm) return "";
    const counts = {};
    Object.entries(state.ratingStates || {}).forEach(entry => {
        const id = entry[0];
        const st = entry[1];
        if (!st || st.r !== 5 || !st.v) return;
        if ((st.v.channelName || "").toLowerCase() !== nm) return;
        (((state.minedVideos || {})[id] || {}).topics || []).forEach(t => {
            const k = normalizeTopic(t);
            if (k) counts[k] = (counts[k] || 0) + 1;
        });
    });
    let best = "";
    Object.keys(counts).forEach(k => { if (counts[k] > (counts[best] || 0)) best = k; });
    return best;
}

async function fetchLikedChannelUploads() {
    if (typeof navigator !== "undefined" && navigator.onLine === false) return [];
    if (_likedChannelSupplyInFlight) return _likedChannelSupplyInFlight;
    _likedChannelSupplyInFlight = (async () => {
        try {
            if (!state.likedChannelSupplyAt || typeof state.likedChannelSupplyAt !== "object") state.likedChannelSupplyAt = {};
            const now = Date.now();
            const shownCounts = channelShownCounts7d(now);
            const candidates = selectLikedChannelSupply(
                topLikedChannelIdsWithId(LIKED_CHANNEL_SUPPLY_SCAN_MAX)
                    .filter(c => (now - (state.likedChannelSupplyAt[c.channelId] || 0)) >= LIKED_CHANNEL_SUPPLY_TTL_MS)
                    .filter(c => (shownCounts[c.channelId] || shownCounts[c.channelName] || 0) < FINANCE_CHANNEL_SHOWN_CAP_7D)
            );
            if (!candidates.length) return [];
            const knownIds = new Set((state.smartFeedSuggestionPool || []).map(v => v.id));
            (state.smartFeedVideos || []).forEach(v => knownIds.add(v.id));
            const fresh = [];
            const seen = new Set();
            await Promise.all(candidates.map(async c => {
                // Stamp before the call so a failing channel cannot hot-loop
                // every pool-fill tick.
                state.likedChannelSupplyAt[c.channelId] = Date.now();
                const items = await withScraperSlot(2, async () => { // 2: yields to topic fetches (1)
                    const controller = new AbortController();
                    const timeoutId = setTimeout(() => controller.abort(), 30000);
                    try {
                        const resp = await postScraperCollect({
                            source: "youtube",
                            channels: [c.channelId],
                            // Option B: finance-trusted channels get 8
                            // uploads, every other channel keeps 6.
                            limit: c.financeTrust > 0 ? FINANCE_SUPPLY_MAX_UPLOADS : LIKED_CHANNEL_SUPPLY_MAX_UPLOADS,
                            days_back: 0,
                            require_transcript: false,
                            sort: "date"
                        }, controller.signal);
                        clearTimeout(timeoutId);
                        if (resp.ok) {
                            const collectResult = await resp.json();
                            if (collectResult && Array.isArray(collectResult.items)) {
                                debug(`[Liked-Channel Supply] ${c.channelName}: ${collectResult.items.length} uploads`);
                                return collectResult.items;
                            }
                        }
                    } catch (err) {
                        clearTimeout(timeoutId);
                        console.warn(`[Liked-Channel Supply] fetch failed for "${c.channelName}":`, err && err.message);
                    }
                    return [];
                });
                // discoveryTopic: the channel's dominant mined topic — the
                // reason the user liked this channel — but only on an upload
                // whose title carries it. A channel-level claim is not a label
                // for every upload: the rest carry no topic, only provenance.
                const minedTopic = dominantMinedTopicForChannel(c.channelName);
                const minedSubject = new Set(minedTopic ? subjectTokens(minedTopic) : []);
                items.forEach((item, idx) => {
                    if (!item || !item.video_id) return;
                    if (knownIds.has(item.video_id) || seen.has(item.video_id)) return;
                    seen.add(item.video_id);
                    const grounded = minedSubject.size > 0 &&
                        clusterTokens(item.title || "").some(t => minedSubject.has(t));
                    fresh.push({
                        id: item.video_id,
                        title: item.title,
                        channelName: item.channel || c.channelName,
                        channelId: item.channel_id || c.channelId,
                        published: item.published_at ? Date.parse(item.published_at) : null,
                        publishedEstimated: !!item.published_at_estimated,
                        description: item.description || "",
                        duration: item.duration_secs,
                        viewCount: item.view_count,
                        ...scraperChannelFields(item),
                        isDiscover: true,
                        discoveryTopic: grounded ? minedTopic : "",
                        _source: "liked-channel",
                        _sourceChannel: item.channel || c.channelName,
                        _form: "liked-channel",
                        _fetchRank: idx
                    });
                });
            }));
            persistField("liked_channel_supply_at", state.likedChannelSupplyAt);
            if (!fresh.length) return [];
            // Same pool pipeline as the search forms: spam/channel gates,
            // scoring and dedupe all live in gateAndRankDiscoveryVideos.
            // An unlabelled upload is pooled under its channel name (the
            // internal `_topic` bucket key, never rendered as a topic chip).
            const byTopic = new Map();
            fresh.forEach(v => {
                const k = v.discoveryTopic || v._sourceChannel || "";
                if (!byTopic.has(k)) byTopic.set(k, []);
                byTopic.get(k).push(v);
            });
            const added = [];
            const timestamp = Date.now();
            byTopic.forEach((group, topic) => {
                const gated = gateAndRankDiscoveryVideos(group, topic, getTopicPolicy(topic), { likedChannelSupply: true });
                const normTopic = normalizeTopic(topic);
                const chKey = v => (v && (v.channelId || (v.channelName || "").toLowerCase())) || "";
                const existingChCounts = new Map();
                let existingCount = 0;
                (state.smartFeedSuggestionPool || []).forEach(pv => {
                    if (normalizeTopic(pv && (pv._topic || pv.discoveryTopic || "")) !== normTopic) return;
                    existingCount += 1;
                    const ck = chKey(pv);
                    if (ck) existingChCounts.set(ck, (existingChCounts.get(ck) || 0) + 1);
                });
                const distinctIncomingChannels = new Set(gated.map(chKey).filter(Boolean)).size;
                // Cap per-channel uploads (<= 2) so one channel cannot flood a
                // topic, while preserving >= 1 slot per distinct liked channel
                // (e.g. 5 trusted finance channels each contributing 1 upload).
                const topicCap = Math.max(POOL_KEEP_PER_TOPIC, distinctIncomingChannels);
                let room = Math.max(0, topicCap - existingCount);
                const cluster = topicClusterOf(topic);
                gated.forEach(v => {
                    if (room <= 0 || knownIds.has(v.id)) return;
                    const ck = chKey(v);
                    if (ck && (existingChCounts.get(ck) || 0) >= 2) return;
                    knownIds.add(v.id);
                    if (ck) existingChCounts.set(ck, (existingChCounts.get(ck) || 0) + 1);
                    v._topic = topic;
                    v._cluster = cluster;
                    v.crawledAt = timestamp;
                    added.push(v);
                    room -= 1;
                });
            });
            if (added.length) {
                state.smartFeedSuggestionPool.push(...added);
                saveSmartFeedSuggestionPool();
                invalidateScoreCache();
                debug(`[Liked-Channel Supply] added ${added.length} upload(s) from ${candidates.length} liked channel(s)`);
            }
            return added;
        } catch (err) {
            console.warn("[Liked-Channel Supply] failed:", err && err.message);
            return [];
        }
    })();
    try { return await _likedChannelSupplyInFlight; } finally { _likedChannelSupplyInFlight = null; }
}

// ── Subscriber / verified enrichment (plan §5 B5) ─────────────────────
// The backend's /youtube/channel/<id> proxy serves the channel page; we read
// subscriberCountText/videoCountText out of ytInitialData and whether a
// verified badge (CHECK_CIRCLE / BADGE_STYLE_TYPE_VERIFIED) rides in the
// header. Best-effort: absence is "false", errors skip the channel.
const CHANNEL_STATS_TTL_MS = 7 * 86400e3;
const CHANNEL_STATS_MAX_PER_RUN = 20;
const CHANNEL_STATS_CONCURRENCY = 4;
let _channelStatsInFlight = null;
let _channelStatsLastRunAt = 0;

function parseCountText(text) {
    if (typeof text !== "string") return null;
    const count = parseAbbreviatedCount(text);
    return Number.isFinite(count) ? count : null;
}

function extractCountTextValue(node) {
    if (!node) return null;
    if (typeof node === "string") return node;
    if (typeof node.simpleText === "string") return node.simpleText;
    if (Array.isArray(node.runs)) return node.runs.map(r => (r && r.text) || "").join("");
    if (node.content) return extractCountTextValue(node.content);
    return null;
}

function collectChannelStatFields(data) {
    const out = { subs: null, videoCount: null, verified: false };
    const stack = [data];
    const VERIFIED_RE = /CHECK_CIRCLE|BADGE_STYLE_TYPE_VERIFIED/;
    while (stack.length) {
        const node = stack.pop();
        if (!node || typeof node !== "object") continue;
        for (const key in node) {
            const fieldValue = node[key];
            if (key === "subscriberCountText" && out.subs === null) out.subs = parseCountText(extractCountTextValue(fieldValue));
            else if (key === "videoCountText" && out.videoCount === null) out.videoCount = parseCountText(extractCountTextValue(fieldValue));
            else if (VERIFIED_RE.test(key)) out.verified = true;
            else if (key === "verifiedBadge" && fieldValue) out.verified = true;
            else if (typeof fieldValue === "string" && VERIFIED_RE.test(fieldValue)) out.verified = true;
            if (fieldValue && typeof fieldValue === "object") stack.push(fieldValue);
        }
    }
    return out;
}

async function fetchOneChannelStats(channelId) {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 15000);
    try {
        const resp = await fetch(`/youtube/channel/${channelId}`, { signal: controller.signal });
        clearTimeout(timeoutId);
        if (!resp || !resp.ok) return null;
        const html = await resp.text();
        const ytData = parseYtInitialDataByRegex(html);
        if (!ytData) return null;
        const fields = collectChannelStatFields(ytData);
        return { subs: fields.subs, videoCount: fields.videoCount, verified: fields.verified };
    } catch (err) {
        clearTimeout(timeoutId);
        return null;
    }
}

async function fetchChannelStats(channelIds) {
    if (typeof navigator !== "undefined" && navigator.onLine === false) return 0;
    if (_channelStatsInFlight) return _channelStatsInFlight;
    _channelStatsInFlight = (async () => {
        try {
            if (!state.channelStats || typeof state.channelStats !== "object") state.channelStats = {};
            const now = Date.now();
            const ids = Array.from(new Set((channelIds || []).filter(Boolean))).slice(0, CHANNEL_STATS_MAX_PER_RUN);
            const due = ids.filter(id => {
                const rec = state.channelStats[id];
                return !rec || !Number.isFinite(rec.at) || (now - rec.at) > CHANNEL_STATS_TTL_MS;
            });
            if (!due.length) return 0;
            const queue = due.slice();
            let updated = 0;
            const worker = async () => {
                while (queue.length) {
                    const id = queue.shift();
                    const rec = await fetchOneChannelStats(id);
                    if (rec) {
                        state.channelStats[id] = { subs: rec.subs, verified: !!rec.verified, at: Date.now() };
                        updated += 1;
                    }
                }
            };
            await Promise.all(Array.from({ length: CHANNEL_STATS_CONCURRENCY }, () => worker()));
            if (updated) {
                persistField("channel_stats", state.channelStats);
                _channelQualityCache = null;
                invalidateLikedChannelCache();
                debug(`[Channel Stats] refreshed ${updated} channel(s)`);
            }
            return updated;
        } catch (err) {
            debug("[Channel Stats] failed:", err && err.message);
            return 0;
        }
    })();
    try { return await _channelStatsInFlight; } finally { _channelStatsInFlight = null; }
}

/** Channels to enrich opportunistically: most-shown first, then pool-only. */
function topPoolChannelIds(limit) {
    const cap = typeof limit === "number" ? limit : CHANNEL_STATS_MAX_PER_RUN;
    const counts = {};
    ((state.feedMix && Array.isArray(state.feedMix.shown) && state.feedMix.shown) || []).forEach(r => {
        if (r && r.channelId) counts[r.channelId] = (counts[r.channelId] || 0) + 1;
    });
    (state.smartFeedSuggestionPool || []).forEach(v => {
        if (v && v.channelId && !(v.channelId in counts)) counts[v.channelId] = 1;
    });
    return Object.keys(counts).sort((a, b) => counts[b] - counts[a]).slice(0, cap);
}

// ── Grounding gate ───────────────────────────────────────────
// Judge upcoming queue topics by their ACTUAL YouTube results before the
// feed spends a full 3-way fetch on them. Evidence replaces guessing:
// a topic whose top results are unrelated listicle slop gets pulled from
// the queue; one that fronts a real niche gets a weight bump. Fail-open —
// any error just leaves topics ungated.
const GROUNDING_LOOKAHEAD = 1;
let _groundingInProgress = false;
let _groundingTimer = null;

function scheduleGrounding(delayMs) {
    if (!state.settings.groundingEnabled) return;
    if (_groundingTimer) clearTimeout(_groundingTimer);
    _groundingTimer = setTimeout(() => {
        _groundingTimer = null;
        groundNextQueuedTopics();
    }, delayMs);
}

// Per-verdict cache lifetimes. REAL is stable knowledge (30d). SLOP/DEAD are
// short (7d) ON PURPOSE: the candidate filter skips any topic that holds a
// verdict, so under the old flat 30d a first-strike topic could not be
// re-judged — the burn-on-second-strike path was unreachable for a month.
// MIXED also 7d: it takes no action, but it still occupies the filter slot.
const GROUNDING_VERDICT_TTL_MS = {
    REAL: 30 * 86400e3,
    MIXED: 7 * 86400e3,
    SLOP: 7 * 86400e3,
    DEAD: 7 * 86400e3,
};

function sweepGroundingVerdicts() {
    const now = Date.now();
    let removed = 0;
    Object.entries(state.groundingVerdicts || {}).forEach(([k, v]) => {
        const ttl = GROUNDING_VERDICT_TTL_MS[v && v.verdict] || 7 * 86400e3;
        if (now - ((v && v.t) || 0) > ttl) { delete state.groundingVerdicts[k]; removed++; }
    });
    if (removed) saveGroundingVerdicts();
}

let _groundingInterval = null;
function startGroundingInterval() {
    if (_groundingInterval) return;
    _groundingInterval = setInterval(() => {
        if (!state.settings.groundingEnabled) return;
        if (_groundingInProgress) return;
        if (isWatchModePlaying()) return;
        if (!(state.smartFeedTopicsQueue || []).length) return;
        sweepGroundingVerdicts();   // expiry must not wait for a page load
        groundNextQueuedTopics();
    }, 90_000);
}

function applyGroundingVerdict(topic, verdict) {
    const norm = normalizeTopic(topic);
    const prev = state.groundingVerdicts[norm];
    state.groundingVerdicts[norm] = { verdict, t: Date.now() };

    if (verdict === "MIXED") {
        // Some real signal amid filler: no demotion, no bonus. The verdict is
        // stored (7d) so the lookahead moves on, then the topic gets re-judged
        // once YouTube's results have had a week to shift.
        debug(`[Grounding] "${norm}" judged MIXED — leaving weight untouched.`);
        return;
    }
    if (verdict === "REAL") {
        const entry = state.topics.find(t => normalizeTopic(t.phrase) === norm);
        if (entry && entry.weight > 0) entry.weight += 2; // evidence bonus
        return;
    }
    if (verdict === "SLOP" || verdict === "DEAD") {
        state.smartFeedTopicsQueue = state.smartFeedTopicsQueue.filter(t => normalizeTopic(t) !== norm);
        if (prev && (prev.verdict === "SLOP" || prev.verdict === "DEAD")) {
            // Second strike: burn, which generalises the negative signal.
            debug(`[Grounding] Second ${verdict} verdict for "${norm}" — burning.`);
            burnTopic(norm);
        } else {
            // First strike: demote so pruneTopicPool decays it out.
            const entry = state.topics.find(t => normalizeTopic(t.phrase) === norm);
            if (entry) entry.weight = 0.5;
            debug(`[Grounding] "${norm}" judged ${verdict} — demoted and pulled from the queue.`);
        }
    }
}

function groundTopicItemLocally(item) {
    if (!item || !item.topic) return { topic: "", verdict: "MIXED" };
    const topic = normalizeTopic(item.topic);
    if (isRejectedByFacet(topic)) {
        return { topic: item.topic, verdict: "SLOP", reason: "rejected facet" };
    }
    const results = Array.isArray(item.results) ? item.results : [];
    const titles = Array.isArray(item.titles) && item.titles.length
        ? item.titles
        : results.map(r => r && r.title).filter(Boolean);
    if (titles.length === 0) {
        return { topic: item.topic, verdict: "DEAD", reason: "no results" };
    }
    const topicTokens = topicKeyTokens(topic);
    const channels = new Set((item.channels || []).map(c => String(c || "").toLowerCase()).filter(Boolean));
    const views = [];
    const years = [];
    let spamHits = 0;
    let tokenMatches = 0;

    titles.forEach((tStr, idx) => {
        if (WG_CLICKBAIT_RE.test(tStr) || WG_NOVELTY_RE.test(tStr) || isRejectedByFacet(tStr)) {
            spamHits += 1;
        }
        const tSig = new Set(topicKeyTokens(tStr));
        if (topicTokens.length === 0 || topicTokens.some(w => tSig.has(w))) {
            tokenMatches += 1;
        }
        const r = results[idx];
        if (r) {
            if (r.channel) channels.add(String(r.channel).toLowerCase());
            if (typeof r.views === "number") views.push(r.views);
            if (typeof r.year === "number") years.push(r.year);
        }
    });

    const n = titles.length;
    const spamRatio = spamHits / n;
    const matchRatio = tokenMatches / n;
    const sortedViews = views.slice().sort((a, b) => a - b);
    const medianViews = sortedViews.length ? sortedViews[Math.floor(sortedViews.length / 2)] : 5000;
    const currentYear = new Date().getUTCFullYear();
    const maxYear = years.length ? Math.max(...years) : currentYear;

    if (maxYear < currentYear - 10 && medianViews < 300) {
        return { topic: item.topic, verdict: "DEAD", reason: "dormant low-view results" };
    }
    if (spamRatio >= 0.5 || matchRatio < 0.2) {
        return { topic: item.topic, verdict: "SLOP", reason: "high spam or low token match" };
    }
    if (matchRatio >= 0.5 && spamRatio <= 0.25 && (channels.size >= 2 || n < 3)) {
        return { topic: item.topic, verdict: "REAL", reason: "strong lexical match and channel diversity" };
    }
    return { topic: item.topic, verdict: "MIXED", reason: "mixed signal" };
}

async function groundNextQueuedTopics() {
    if (_groundingInProgress || !state.settings.groundingEnabled) return;
    // Next K queue topics without a live verdict; skip core/mined topics that
    // already carry direct user evidence.
    const likedSet = new Set((state.likedTopics || []).map(normalizeTopic));
    const pending = state.smartFeedTopicsQueue
        .filter(t => {
            const norm = normalizeTopic(t);
            if (!norm || state.groundingVerdicts[norm]) return false;
            if (likedSet.has(norm)) return false;
            const entry = findStateTopic(norm);
            if (entry && entry.role === "core") return false;
            return true;
        })
        .slice(0, GROUNDING_LOOKAHEAD);
    if (pending.length === 0) return;
    _groundingInProgress = true;

    try {
        const items = [];
        for (const topic of pending) {
            // One cheap relevance search per topic — sequential, kind to yt-dlp.
            // Priority 2: the gate check never outranks a feed fetch (1).
            try {
                const results = await withScraperSlot(2, async () => {
                    const controller = new AbortController();
                    const timeoutId = setTimeout(() => controller.abort(), 15000);
                    try {
                        const resp = await postScraperCollect({
                            source: "youtube",
                            query: topic,
                            limit: 8,
                            days_back: 0,
                            require_transcript: false,
                            sort: "relevance"
                        }, controller.signal);
                        clearTimeout(timeoutId);
                        const collectResult = resp.ok ? await resp.json() : null;
                        return (collectResult && Array.isArray(collectResult.items)) ? collectResult.items : [];
                    } catch (e) {
                        clearTimeout(timeoutId);
                        throw e;
                    }
                });
                if (results.length === 0) {
                    applyGroundingVerdict(topic, "DEAD");
                } else {
                    items.push({
                        topic,
                        titles: results.map(r => r.title).filter(Boolean).slice(0, 8),
                        channels: [...new Set(results.map(r => r.channel).filter(Boolean))].slice(0, 8),
                        results: results.filter(r => r && r.title).slice(0, 8).map(r => ({
                            title: r.title,
                            channel: r.channel || undefined,
                            views: typeof r.view_count === "number" ? r.view_count : undefined,
                            year: r.published_at ? new Date(r.published_at).getUTCFullYear() : undefined
                        }))
                    });
                }
            } catch (err) {
                debug(`[Grounding] Search failed for "${topic}" — leaving ungated.`, err.message);
            }
        }

        if (items.length > 0) {
            // Algorithmic grounding on NAS CPU (/sync/brain/ground) with local
            // deterministic fallback — 0 LLM calls on the Jetson.
            let verdicts = null;
            try {
                const resp = await fetch("/sync/brain/ground", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ items, rejectedFacets: state.rejectedFacets || {} }),
                    signal: AbortSignal.timeout(5000)
                });
                if (resp && resp.ok) {
                    const groundPayload = await resp.json();
                    if (groundPayload && Array.isArray(groundPayload.verdicts)) verdicts = groundPayload.verdicts;
                }
            } catch (e) {
                // Fall back to deterministic in-browser scorer
            }
            if (!verdicts) {
                verdicts = items.map(groundTopicItemLocally);
            }
            verdicts.forEach(v => {
                if (v && v.topic && v.verdict) applyGroundingVerdict(v.topic, v.verdict);
            });
        }
        saveGroundingVerdicts();
        saveTopics();
    } catch (err) {
        console.warn("[Grounding] Gate pass failed (fail-open):", err.message);
    }
    _groundingInProgress = false;
}

// Pause between preload rounds, to protect the scraper from rate-limiting.
const SMART_FEED_PRELOAD_COOLDOWN_MS = 1500;
let smartFeedPreloadTimeout = null;   // pending cooldown retry; null once it fires
let currentPreloadPromise = null;
let _preloadStalledRounds = 0;
// The one-form fast fan runs once per feed (initSmartFeed/resetDiscoveryFeed
// reset it): if its broad forms land nothing usable, later empty-pool rounds
// fetch all 4 forms instead of retrying broad-only forever.
let _coldFastFanAttempted = false;
// Set when loadNextSmartFeedBatch held its empty-pool on-demand fetch for a
// running preload (or for the cooldown after an empty fallback); the next
// preload's finally runs that batch once it settles.
let _firstRowBatchDeferred = false;
// When the last on-demand fallback came back with no usable video. Inside
// the cooldown after it, an empty-pool batch waits for the next preload round
// instead of firing another 4-form fetch (initSmartFeed/resetDiscoveryFeed reset it).
let _emptyFallbackAt = 0;

// Arm the cooldown retry unless a round is running (its finally arms one) or
// a retry is already pending — re-arming would push a pending retry back.
function armSmartFeedPreloadRetry() {
    if (state.smartFeedPreloadLoading || smartFeedPreloadTimeout) return;
    if (isWatchModePlaying()) {
        _deferredPreloadPending = true;
        return;
    }
    smartFeedPreloadTimeout = setTimeout(() => {
        smartFeedPreloadTimeout = null;
        if (isWatchModePlaying()) {
            _deferredPreloadPending = true;
            return;
        }
        fillSmartFeedPreloadBuffer();
    }, SMART_FEED_PRELOAD_COOLDOWN_MS);
}

// Preloader-only memo: the same normalized topic asked twice in one round (or
// again within 60 s) shares one in-flight promise / resolved result instead of
// re-firing all four /scraper/collect forms for a queue that has 3 slots.
// Empty and rejected rounds are dropped so a scraper miss is retried, not
// pinned for a minute. fetchVideosForTopic itself stays uncached — tests call
// it directly and assert real call counts.
// `fast` asks for the one-form cold-start fetch. A fast ask reuses any live
// entry; a full ask never accepts a fast-only entry — it fetches all four
// forms and replaces it.
const PRELOAD_TOPIC_TTL_MS = 60000;
const _preloadTopicCache = new Map();   // normalized topic -> { at, promise, fast }
let _preloadGeneration = 0;

// A discovery reset or a profile switch ends the preload generation: fetches
// started before it never write the fast-fan store afterwards, and the memo
// never hands their answers to the next generation's asks.
function endPreloadGeneration() {
    _preloadGeneration += 1;
    _preloadTopicCache.clear();
}

// Fast-fan persistence: every fast (one broad form) topic answer is kept per
// profile in localStorage, so a later empty-pool fan — a reload or new visit —
// absorbs those rows at once and paints the first row from storage while the
// same fan refreshes each topic in the background. Only the cold fan reads it
// and it never seeds _preloadTopicCache, so a stored fast answer can never
// satisfy a full (4-form) ask. Rows re-pass the user-state gates on the way
// in (hydrateFastFanTopic), then the round's usual dedupe/slate/cluster path.
// TTL 6 h: blocked/watched/disliked/avoided/facet state is re-checked at
// hydrate, so the TTL only bounds staleness — a relevance search moves little
// within a sitting, while a next-day visit should show the scraper's current
// answer rather than yesterday's (the 3-day pool is the long-lived store).
// Bounded by count, not bytes: at most 12 topics (4 cold fans) × 10 slimmed
// rows (the pool save's strip, plus the rank breakdown).
// A fast fetch persists only within the preload generation and profile it
// started in (endPreloadGeneration), so a late answer can neither refill a
// reset feed's store nor land in the next profile's.
const FAST_FAN_CACHE_KEY = "fast_fan_cache";
const FAST_FAN_CACHE_VERSION = 1;
const FAST_FAN_CACHE_TTL_MS = 6 * 3600e3;
const FAST_FAN_CACHE_MAX_TOPICS = 12;
const FAST_FAN_CACHE_MAX_VIDEOS = 10;

// Live entries only ({ normalized topic: { at, videos } }); a missing, corrupt,
// foreign-shaped or unreadable store is an empty cache, never an error.
function readFastFanCache(now) {
    const live = {};
    let stored = null;
    try { stored = JSON.parse(localStorage.getItem(getProfileKey(FAST_FAN_CACHE_KEY)) || "null"); } catch (e) { return live; }
    if (!stored || stored.v !== FAST_FAN_CACHE_VERSION || !stored.topics || typeof stored.topics !== "object") return live;
    Object.keys(stored.topics).forEach(k => {
        const rec = stored.topics[k];
        if (!rec || !Number.isFinite(rec.at) || !Array.isArray(rec.videos)) return;
        const age = now - rec.at;
        if (age < 0 || age >= FAST_FAN_CACHE_TTL_MS) return;
        live[k] = rec;
    });
    return live;
}

function persistFastFanTopic(topic, videos) {
    const key = normalizeTopic(topic);
    if (!key || !Array.isArray(videos) || !videos.length) return;
    const now = Date.now();
    const topics = readFastFanCache(now);
    topics[key] = {
        at: now,
        videos: videos.slice(0, FAST_FAN_CACHE_MAX_VIDEOS).map(v => {
            // Same strip as the pool save, plus the per-fetch rank breakdown.
            const { _score, _matchedTopics, score, matchedTopics, description, _rankBreakdown, ...rest } = v;
            return rest;
        })
    };
    const kept = {};
    Object.keys(topics)
        .sort((a, b) => topics[b].at - topics[a].at)
        .slice(0, FAST_FAN_CACHE_MAX_TOPICS)
        .forEach(k => { kept[k] = topics[k]; });
    try {
        persistField(FAST_FAN_CACHE_KEY, { v: FAST_FAN_CACHE_VERSION, topics: kept });
    } catch (e) { debug(`[Smart Feed Preload] fast-fan cache not persisted: ${e && e.message}`); }
}

function isRejectedVerdict(c) { return c === "NOVELTY" || c === "OFF_TOPIC"; }

// A live stored answer for `topic`, re-gated against the user's CURRENT state
// (it may have changed since the rows were fetched): blocked channel, watched,
// disliked, rejected facet, the fetch path's spam gate (FYP-avoided, muted
// Shorts, ... with the current liked-channel exemptions), and a NOVELTY/
// OFF_TOPIC verdict — on the row, or one the classifier cached for this topic
// after the answer was stored. Returns { at, videos } (possibly empty videos)
// or null.
function hydrateFastFanTopic(cache, topic, likedChannels) {
    const rec = cache && cache[normalizeTopic(topic)];
    if (!rec || isRejectedByFacet(topic)) return null;
    const videos = rec.videos.filter(v => {
        if (!v || typeof v.id !== "string" || !v.id) return false;
        if (isChannelBlocked(v.channelId, v.channelName)) return false;
        if (state.watchedHistory && state.watchedHistory[v.id]) return false;
        if (state.videoRatings && state.videoRatings[v.id] < 0) return false;
        if (isRejectedByFacet(v.title || "") || isSpamShapedVideo(v, likedChannels)) return false;
        const verdict = cachedClassificationFor(v.id, topic);
        return !isRejectedVerdict(v._classification) && !(verdict && isRejectedVerdict(verdict.classification));
    });
    return { at: rec.at, videos };
}

// The queued topics whose stored answer still has rows after hydration:
// Map topic -> { at, videos }. A malformed stored row must never cost the fan
// its fetches, so a throw only drops that topic.
function hydrateFastFanQueue(cache, queue) {
    const usable = new Map();
    if (!cache || !Object.keys(cache).length) return usable;
    const likedChannels = new Set(getLikedChannelAffinity().keys());
    queue.forEach(topic => {
        if (usable.has(topic)) return;
        try {
            const stored = hydrateFastFanTopic(cache, topic, likedChannels);
            if (stored && stored.videos.length) usable.set(topic, stored);
        } catch (e) {
            debug(`[Smart Feed Preload] stored fast answer for "${topic}" skipped: ${e && e.message}`);
        }
    });
    return usable;
}

// A copy of `queue` with topics holding usable hydrated rows first (stable),
// so a stored answer the gates emptied never takes a fan slot from one that
// can paint.
function storedTopicsFirst(queue, usable) {
    const out = queue.slice();
    if (!usable || !usable.size) return out;
    const storedRank = t => (usable.has(t) ? 0 : 1);
    return out.sort((a, b) => storedRank(a) - storedRank(b));
}

// Hand each fan topic's hydrated stored rows to the round's `absorb`; a throw
// only skips that topic.
function absorbStoredFastFan(usable, topics, absorb) {
    let hydrated = 0;
    topics.forEach(topic => {
        const stored = usable.get(topic);
        if (!stored) return;
        try {
            absorb({ topic, videos: stored.videos, crawledAt: stored.at });
            hydrated += 1;
        } catch (e) {
            debug(`[Smart Feed Preload] stored fast answer for "${topic}" skipped: ${e && e.message}`);
        }
    });
    if (hydrated) debug(`[Smart Feed Preload] Cold fan: ${hydrated} topic(s) absorbed from the fast-fan store`);
}

function _preloadTopicOnce(topic, fast) {
    const key = normalizeTopic(topic);
    const now = Date.now();
    const wantFast = fast === true;
    const hit = _preloadTopicCache.get(key);
    if (hit && now - hit.at < PRELOAD_TOPIC_TTL_MS && (wantFast || !hit.fast)) return hit.promise;

    if (_preloadTopicCache.size > 128) {
        for (const [k, rec] of _preloadTopicCache) {
            if (now - rec.at >= PRELOAD_TOPIC_TTL_MS) _preloadTopicCache.delete(k);
        }
    }

    const profile = state.currentProfile;
    const generation = _preloadGeneration;
    const promise = fetchVideosForTopic(topic, wantFast ? { fast: true } : undefined).then(videos => {
        if (wantFast && generation === _preloadGeneration && profile === state.currentProfile) {
            persistFastFanTopic(topic, videos);
        }
        const rec = _preloadTopicCache.get(key);
        if (rec && rec.promise === promise) {
            if (Array.isArray(videos) && videos.length > 0) rec.at = Date.now();
            else _preloadTopicCache.delete(key);
        }
        return videos;
    }, err => {
        const rec = _preloadTopicCache.get(key);
        if (rec && rec.promise === promise) _preloadTopicCache.delete(key);
        throw err;
    });
    _preloadTopicCache.set(key, { at: now, promise, fast: wantFast });
    return promise;
}

async function fillSmartFeedPreloadBuffer() {
    if (state.smartFeedPreloadLoading) {
        return currentPreloadPromise || Promise.resolve();
    }
    // Pause background Discovery preloading while the user is browsing the
    // Music Feed so Music Feed queries get 100% of scraper capacity.
    if (state.currentView === "music-feed" || state.musicFeedLoading) {
        return Promise.resolve();
    }
    
    // Do not pre-load if there are no positive topics added yet
    if (state.topics.filter(t => t.weight > 0).length === 0) {
        return Promise.resolve();
    }
    
    // Keep a compact 200-suggestion reservoir (~50 distinct topics at 4/topic)
    // so newly mined topics and freshly fetched candidates reach the screen
    // quickly with wide cluster breadth. If full with too few unblocked
    // clusters, trim over-represented topics to reopen headroom instead of deadlocking.
    const targetPreloadCount = 200;
    const mixerOn = topicMixerOn();
    const unblockedBefore = mixerOn ? unblockedClusterCount(state.smartFeedSuggestionPool) : 0;
    if (state.smartFeedSuggestionPool.length >= targetPreloadCount) {
        if (mixerOn && unblockedBefore < MIX_TARGET_READY_CLUSTERS && canFetchFreshClusters()) {
            const trimmed = trimPoolPerTopic(state.smartFeedSuggestionPool, 2);
            if (trimmed.length < state.smartFeedSuggestionPool.length) {
                state.smartFeedSuggestionPool = trimmed;
                saveSmartFeedSuggestionPool();
            }
        }
        if (state.smartFeedSuggestionPool.length >= targetPreloadCount) {
            return Promise.resolve();
        }
    }
    
    // Clear any pending timeout to prevent duplicate schedules
    if (smartFeedPreloadTimeout) {
        clearTimeout(smartFeedPreloadTimeout);
        smartFeedPreloadTimeout = null;
    }
    
    // Check if we need to brainstorm more topics using LLM
    const totalUpcoming = state.smartFeedTopicsQueue.length;

    // DELIBERATELY NO BRAINSTORM HERE.
    //
    // This function re-invokes itself every 1.5s while the video pool is under
    // 1000, and this gate used to ask for 100 fresh topics every 15s — roughly
    // 400 topics/min produced against ~40/min consumed, at 8 LLM calls a pop.
    // That single line was the bulk of the "it spawns topics while I browse"
    // problem. The preloader now only fetches VIDEOS for topics that already
    // earned their place; growing the pool is the queue flush's job alone.
    if (totalUpcoming === 0 && !state.brainstormLoading) {
        notifyTopicQueueEmpty();
    }
    
    if (state.smartFeedTopicsQueue.length === 0) {
        debug("[Smart Feed] Queue is empty! Repopulating from positive topics...");
        // Same burn filter initSmartFeed applies — without it, a mid-session
        // burn's reworded siblings walked straight back into the queue here.
        state.smartFeedTopicsQueue = composeTopicQueue(state.topics);
    }
    
    // If pool is empty, low, or narrow in unblocked distinct clusters, fetch
    // multiple topics in parallel for speed and topic breadth.
    const isPoolLow = state.smartFeedSuggestionPool.length < 24;
    const isPoolEmpty = state.smartFeedSuggestionPool.length === 0;
    const needsBreadth = mixerOn && unblockedBefore < MIX_TARGET_READY_CLUSTERS;
    // Cold start is the latency-critical path: fan out so the first batch
    // renders after ONE queue round-trip instead of several sequential rounds,
    // but cap it at COLD_START_TOPIC_FAN and fetch each in fast mode (3 topics
    // × 1 broad form = 3 requests, one wave on the scraper's 3-wide gate).
    // SMART_FEED_BATCH_SIZE stays the row/cluster readiness target, not a
    // request-concurrency budget. Later rounds fetch the full 4 forms — and
    // so does any empty-pool round after the first fast fan of this feed, so
    // a fan whose broad forms land nothing usable is not retried broad-only.
    const parallelCount = isPoolEmpty
        ? COLD_START_TOPIC_FAN
        : (needsBreadth ? SMART_FEED_BATCH_SIZE : (isPoolLow ? 2 : 1));
    const fastFan = isPoolEmpty && !_coldFastFanAttempted;

    // Phase B4/B5: while the reservoir is low, opportunistically (a) top it
    // up with uploads from the top liked channels and (b) enrich subscriber/
    // verified stats for the most-shown pool channels. Both are guarded by
    // their own in-flight flag + cache TTL, so the 1.5 s refill cadence
    // cannot turn them into a hammer; neither blocks this fill. Started only
    // after this round's topic fetches hold their scraper slots (the cold
    // fan: once it has landed) — priority 2 orders the wait queue, but on an
    // idle gate whoever asks first takes the slot. The cold fan's deferred
    // start rechecks the Music Feed pause: a user who switched views while
    // the fan was in flight leaves it to the next Discovery refill.
    const startPoolSideSupply = () => {
        if (!(isPoolLow || isPoolEmpty)) return;
        if (state.currentView === "music-feed" || state.musicFeedLoading) return;
        fetchLikedChannelUploads().catch(err => debug("[Liked-Channel Supply] skipped:", err && err.message));
        const statsNow = Date.now();
        if (statsNow - _channelStatsLastRunAt > 3600e3) {
            _channelStatsLastRunAt = statsNow;
            fetchChannelStats(topPoolChannelIds()).catch(err => debug("[Channel Stats] skipped:", err && err.message));
        }
    };

    // Round selection (§4.5, tightened for gap-15):
    // Pass 1: <= 1 topic per cluster, preferring clusters not already pooled or
    // blocked by the trailing MIX_MIN_GAP window, and avoiding shared
    // distinctive stems inside the same round (zero-impression seat first).
    // Pass 2: relax stem / in-pool / blocked checks while keeping <= 1/cluster.
    // Pass 3: short-catalog fallback allowing up to <= 2 per cluster.
    // The cold fan walks queued topics whose stored fast answer still has rows
    // after hydration first (stable; every pass rule still applies) so those
    // rows can paint now.
    const fanStored = fastFan
        ? hydrateFastFanQueue(readFastFanCache(Date.now()), state.smartFeedTopicsQueue)
        : null;
    const queue = storedTopicsFirst(state.smartFeedTopicsQueue, fanStored);
    const topicsToFetch = [];
    try { ensureTopicClusterIndex(); } catch (e) { /* keep last map */ }
    if (mixerOn) {
        const clusterImpressions = new Map();
        Object.keys(state.topicSignals || {}).forEach(k => {
            const rec = state.topicSignals[k];
            if (!rec || !rec.c) return;
            let imp = 0;
            Object.values(rec.c).forEach(per => { imp += (per && per.imp) || 0; });
            if (!imp) return;
            const cl = topicClusterOf(k);
            clusterImpressions.set(cl, (clusterImpressions.get(cl) || 0) + imp);
        });
        const zeroImpression = t => !(clusterImpressions.get(topicClusterOf(t)) > 0);
        const recentWin = buildMixWindow(Date.now()).slice(-MIX_MIN_GAP);
        const recentBlockedClusters = new Set(recentWin.map(r => r.cluster));
        const recentBlockedStems = new Set();
        recentWin.forEach(r => (r.stems || []).forEach(s => recentBlockedStems.add(s)));
        const pooledClusters = new Set((state.smartFeedSuggestionPool || []).map(v =>
            topicClusterOf(normalizeTopic(v && (v._topic || v.discoveryTopic || "")))));
        const roundClusters = {};
        const roundStems = new Set();
        const takeRoundTopic = (t, maxPerCluster, avoidPooledAndBlocked, avoidStems) => {
            if (!t || topicsToFetch.includes(t)) return false;
            const cl = topicClusterOf(t);
            if ((roundClusters[cl] || 0) >= maxPerCluster) return false;
            if (avoidPooledAndBlocked && (pooledClusters.has(cl) || recentBlockedClusters.has(cl))) return false;
            const stems = topicDistinctiveStems(t);
            if (avoidStems && stems.some(s => roundStems.has(s) || recentBlockedStems.has(s))) return false;
            roundClusters[cl] = (roundClusters[cl] || 0) + 1;
            stems.forEach(s => roundStems.add(s));
            topicsToFetch.push(t);
            return true;
        };
        const zeroSeat = queue.find(t => zeroImpression(t) &&
            !pooledClusters.has(topicClusterOf(t)) && !recentBlockedClusters.has(topicClusterOf(t)))
            || queue.find(zeroImpression);
        if (zeroSeat) takeRoundTopic(zeroSeat, 1, false, false);
        const passes = [
            [1, true, true],
            [1, true, false],
            [1, false, false],
            [2, false, false]
        ];
        for (const [maxPerCl, avoidPB, avoidSt] of passes) {
            if (topicsToFetch.length >= parallelCount) break;
            for (const t of queue) {
                if (topicsToFetch.length >= parallelCount) break;
                takeRoundTopic(t, maxPerCl, avoidPB, avoidSt);
            }
        }
    } else {
        topicsToFetch.push(...queue.slice(0, parallelCount));
    }
    if (topicsToFetch.length === 0) {
        startPoolSideSupply();
        return Promise.resolve();
    }
    // Flag off: the fetched topics are the queue head, so slice() is the old
    // shift() and keeps duplicate copies. Mixer on: remove every matching
    // entry because takeRoundTopic may have pulled from anywhere in the queue.
    state.smartFeedTopicsQueue = mixerOn
        ? queue.filter(t => !topicsToFetch.includes(t))
        : queue.slice(topicsToFetch.length);
    
    state.smartFeedPreloadLoading = true;
    if (fastFan) _coldFastFanAttempted = true;
    state.smartFeedUsedTopics.push(...topicsToFetch);

    // NO scheduleGrounding here. This loop re-enters every ~1.5s while the
    // video pool is under 1000, and scheduleGrounding is a DEBOUNCE — each
    // pass cancelled the previous 5s timer, so grounding only ever fired when
    // a fetch round happened to take longer than ~3.5s. The gate now runs on
    // its own interval (startGroundingInterval), immune to this loop's pace.
    
    if (isPoolEmpty) {
        debug(`[Smart Feed Preload] Cold start — parallel fetching ${topicsToFetch.length} topics: ${topicsToFetch.join(', ')}`);
    } else {
        debug(`[Smart Feed Preload] Pre-fetching discovery videos for ${topicsToFetch.length} topics: ${topicsToFetch.join(', ')}`);
    }
    
    currentPreloadPromise = (async () => {
        try {
            const timestamp = Date.now();
            let totalAdded = 0;
            let topicsWithVideos = 0;
            // Rows kept per topic this round: a stored answer and its refresh
            // share the topic's POOL_KEEP_PER_TOPIC budget.
            const keptPerTopic = new Map();
            let roundAddedUnblocked = false;
            const blockedAtRoundStart = mixerOn
                ? new Set(buildMixWindow(timestamp).slice(-MIX_MIN_GAP).map(r => r.cluster))
                : new Set();
            const pooledAtRoundStart = mixerOn
                ? new Set((state.smartFeedSuggestionPool || []).map(v =>
                    topicClusterOf(normalizeTopic(v && (v._topic || v.discoveryTopic || "")))))
                : new Set();
            const slateCtx = { now: timestamp, targetEra: deriveEraPrior(undefined, timestamp) };

            // Dedupe against everything already in the pool or rendered in the feed
            const knownIds = new Set(state.smartFeedSuggestionPool.map(v => v.id));
            (state.smartFeedVideos || []).forEach(v => knownIds.add(v.id));

            // Absorb each topic AS IT LANDS. The old Promise.all held every
            // topic's videos until the slowest topic answered, so a cold start
            // painted nothing for the full round trip; now the first topic
            // back is the first chunk on screen and the rest fill the pool.
            // `crawledAt`: a stored answer keeps its fetch time for pool expiry.
            const absorb = ({ topic, videos, crawledAt }) => {
                if (videos.length > 0) {
                    const cluster = topicClusterOf(topic);
                    videos.forEach(v => {
                        v._topic = topic;
                        v._cluster = cluster;
                        v.crawledAt = crawledAt || timestamp;
                    });

                    // Keep at most POOL_KEEP_PER_TOPIC (4) per topic — selected
                    // as a small era-calibrated, channel-capped slate so the
                    // 200-video reservoir holds ~50 distinct topics instead of 25.
                    const keptBefore = keptPerTopic.get(topic) || 0;
                    const room = POOL_KEEP_PER_TOPIC - keptBefore;
                    const fresh = room > 0 ? videos.filter(v => !knownIds.has(v.id)) : [];
                    const limitedVideos = fresh.length ? composeSlate(fresh, room, {
                        ...slateCtx, caps: { channel: 2, topic: Infinity }, exploreSlots: 0
                    }).slate : [];
                    limitedVideos.forEach(v => knownIds.add(v.id));
                    state.smartFeedSuggestionPool.push(...limitedVideos);
                    totalAdded += limitedVideos.length;
                    keptPerTopic.set(topic, keptBefore + limitedVideos.length);
                    if (limitedVideos.length) {
                        if (!keptBefore) topicsWithVideos += 1;
                        if (mixerOn && !blockedAtRoundStart.has(cluster) && !pooledAtRoundStart.has(cluster)) {
                            roundAddedUnblocked = true;
                            pooledAtRoundStart.add(cluster);
                        }
                    }

                    // Progressive render: this topic's videos have landed in
                    // the pool, so ask the existing batch append path to paint
                    // now instead of waiting for this round's slowest topic.
                    // loadNextSmartFeedBatch() keeps its own gates (a full first
                    // batch needs 6 clusters, below that the mixer paints the
                    // first row one card per unblocked cluster as topics land;
                    // later rows wait for a full unblocked cluster batch),
                    // dedupes against state.smartFeedVideos, and runs one
                    // DocumentFragment append — no layout reads inside the loop.
                    if (limitedVideos.length && state.currentView === "smart-feed" && !state.smartFeedLoading) {
                        if (state.smartFeedVideos.length === 0 &&
                            distinctTopicCount(state.smartFeedSuggestionPool) >= 2 &&
                            (!mixerOn || canRenderFirstBatch(state.smartFeedSuggestionPool))) {
                            loadNextSmartFeedBatch();
                        } else if (mixerOn && state.smartFeedVideos.length < SMART_FEED_BATCH_SIZE) {
                            loadNextSmartFeedBatch();
                        } else if (state.smartFeedVideos.length > 0 && state.smartFeedAwaitingDiversity &&
                            unblockedClusterCount(state.smartFeedSuggestionPool) >= SMART_FEED_BATCH_SIZE) {
                            state.smartFeedAwaitingDiversity = false;
                            _preloadStalledRounds = 0;
                            loadNextSmartFeedBatch();
                        }
                    }
                } else {
                    console.warn(`[Smart Feed Preload] No videos found for topic "${topic}".`);
                }
            };

            // Cold fan: stored fast answers land first, synchronously, so the
            // first row paints before any request; the fetches below refresh
            // those topics (and the store) in the background.
            if (fanStored) absorbStoredFastFan(fanStored, topicsToFetch, absorb);

            // Fire all topic fetches in parallel (shared memo: one request set
            // per topic, not one per arm; one broad form on the cold fan).
            const fetchPromises = topicsToFetch.map(topic =>
                _preloadTopicOnce(topic, fastFan)
                    .then(videos => ({ topic, videos: videos || [] }))
                    .catch(err => {
                        console.warn(`[Smart Feed Preload] Failed for "${topic}":`, err.message);
                        return { topic, videos: [] };
                    })
            );
            // Topic forms now hold their slots; side supply queues behind.
            // The cold fan defers it to finally, after the fan has landed.
            if (!fastFan) startPoolSideSupply();
            await Promise.all(fetchPromises.map(p => p.then(absorb)));

            // If every landing failed to reach two topics (scraper misses,
            // single-topic queue), render anyway — waiting forever is worse
            // than one topic's slate. No-op if the first render already fired.
            if (state.currentView === "smart-feed" && state.smartFeedVideos.length === 0 &&
                state.smartFeedSuggestionPool.length > 0) {
                loadNextSmartFeedBatch();
            }

            if (totalAdded > 0) {
                // No shuffle: the pool is a reservoir and composeSlate orders it.
                saveSmartFeedSuggestionPool();
                
                debug(`[Smart Feed Preload] Successfully preloaded ${totalAdded} videos from ${topicsWithVideos} topics. Pool size: ${state.smartFeedSuggestionPool.length}`);
            }
            if (mixerOn) {
                const unblockedAfter = unblockedClusterCount(state.smartFeedSuggestionPool);
                if (roundAddedUnblocked || unblockedAfter > unblockedBefore) {
                    _preloadStalledRounds = 0;
                } else {
                    _preloadStalledRounds += 1;
                }
            }
        } catch (err) {
            console.error(`[Smart Feed Preload] Failed preloading:`, err);
            _preloadStalledRounds += 1;
        } finally {
            state.smartFeedPreloadLoading = false;
            currentPreloadPromise = null;
            const resumeHeldBatch = _firstRowBatchDeferred;
            _firstRowBatchDeferred = false;
            if (state.currentView === "smart-feed") resumeSmartFeedAfterPreload(resumeHeldBatch);

            if (fastFan) startPoolSideSupply();

            // Cooldown between fetches to protect from rate-limiting.
            if (state.smartFeedSuggestionPool.length < targetPreloadCount) {
                armSmartFeedPreloadRetry();
            }
        }
    })();
    
    return currentPreloadPromise;
}

// A preload round settled (loading is false) on the smart-feed view.
// `resumeHeldBatch`: a batch held its on-demand fetch for this round.
function resumeSmartFeedAfterPreload(resumeHeldBatch) {
    const pool = state.smartFeedSuggestionPool;
    const rendered = state.smartFeedVideos.length;
    // If the first render was gated on diversity that never arrived, this is
    // its last trigger — the batch entry gate no longer bounces once loading
    // is false.
    if (rendered === 0 && pool.length > 0) {
        loadNextSmartFeedBatch();
    } else if (rendered > 0 && state.smartFeedAwaitingDiversity && pool.length > 0 &&
        (unblockedClusterCount(pool) >= SMART_FEED_BATCH_SIZE ||
         _preloadStalledRounds >= 2 || !canFetchFreshClusters())) {
        state.smartFeedAwaitingDiversity = false;
        loadNextSmartFeedBatch();
    } else if (resumeHeldBatch && pool.length === 0 && rendered < SMART_FEED_BATCH_SIZE) {
        // Landings paint through absorb; a round that left the pool empty
        // runs the held batch now so an unfinished first row still recovers.
        loadNextSmartFeedBatch();
    }
}

/** Render-time gate for a pooled card: blocked channel, rejected facet, score/rank floors. */
function isSmartFeedCardAllowed(v) {
    const evaluation = getScoreAndMatches(v);
    v.score = evaluation.score;
    v.matchedTopics = evaluation.matches;

    const isBlockedChannel = isChannelBlocked(v.channelId, v.channelName);
    const rejectedFacetHit = isRejectedByFacet(v.title || "") || isRejectedByFacet(v.discoveryTopic || v._topic || "");

    // Both scales gate here: the legacy keyword score (-10 floor) and
    // the unified rank the slate was composed on (-5 floor).
    const rankOk = typeof v._rankScore !== "number" || v._rankScore > -5;
    return !isBlockedChannel && !rejectedFacetHit && v.score > -10 && rankOk;
}

// One DocumentFragment append. While the first row is still filling, real
// cards take the place of loading skeletons one for one; once it is full the
// remaining skeletons go.
function appendSmartFeedCards(grid, fragment, count) {
    const skeletons = Array.from(grid.querySelectorAll(".skeleton-card"));
    if (skeletons.length && state.smartFeedVideos.length < SMART_FEED_BATCH_SIZE) {
        grid.insertBefore(fragment, skeletons[0]);
        skeletons.slice(0, count).forEach(el => el.remove());
    } else {
        skeletons.forEach(el => el.remove());
        grid.appendChild(fragment);
    }
}

// Progressive first row (mixer on): until 6 cards are up, paint each pooled
// topic as it lands instead of waiting for 6 clusters — up to the row's open
// slots, at most one card per subject cluster, only from clusters that are
// unblocked (outside the trailing MIX_MIN_GAP window) and not already in the
// row. An empty feed whose pool already holds 6 clusters is left to the normal
// 6-card batch. Picked videos leave the pool like takeSlate. Synchronous, so
// it cannot interleave with a batch; callers hold state.smartFeedLoading.
// Returns the cards painted.
function paintFirstRowCards(grid) {
    const slots = SMART_FEED_BATCH_SIZE - state.smartFeedVideos.length;
    const pool = state.smartFeedSuggestionPool;
    if (slots <= 0 || !pool.length) return 0;
    if (slots === SMART_FEED_BATCH_SIZE && canRenderFirstBatch(pool)) return 0;
    const now = Date.now();
    const clusterOfVideo = v => topicClusterOf(normalizeTopic(v._topic || v.discoveryTopic || ""));
    const win = buildMixWindow(now);
    const usedClusters = new Set(win.slice(-MIX_MIN_GAP).map(r => r.cluster));
    state.smartFeedVideos.forEach(v => usedClusters.add(clusterOfVideo(v)));
    const skipIds = buildRecentShownVideoIds(now).ids;
    win.forEach(r => { if (r.id) skipIds.add(r.id); });
    state.smartFeedVideos.forEach(v => skipIds.add(v.id));
    const eligible = pool.filter(v => v && v.id && !skipIds.has(v.id) && !usedClusters.has(clusterOfVideo(v)));
    const n = Math.min(slots, new Set(eligible.map(clusterOfVideo)).size);
    if (n === 0) return 0;

    const picked = [];
    composeSlate(eligible, n, buildSlateCtx()).slate.forEach(v => {
        const cl = clusterOfVideo(v);
        if (usedClusters.has(cl)) return;
        usedClusters.add(cl);
        picked.push(v);
    });
    if (!picked.length) return 0;
    const pickedIds = new Set(picked.map(v => v.id));
    for (let i = pool.length - 1; i >= 0; i--) {
        if (pool[i] && pickedIds.has(pool[i].id)) pool.splice(i, 1);
    }
    saveSmartFeedSuggestionPool();

    const allowed = picked.filter(isSmartFeedCardAllowed);
    if (!allowed.length) return 0;
    state.smartFeedVideos.push(...allowed);
    recordFeedShown(allowed);
    const fragment = document.createDocumentFragment();
    allowed.forEach(video => renderCard(video, fragment));
    appendSmartFeedCards(grid, fragment, allowed.length);
    debug(`[Smart Feed Batch] First row: painted ${allowed.length} card(s) (${state.smartFeedVideos.length}/${SMART_FEED_BATCH_SIZE}, pool: ${pool.length})`);
    return allowed.length;
}

// True while a running preload owns the empty-pool first row: nothing painted
// yet, or (mixer on) a landing painted part of the row and drained the pool —
// the same fan paints the rest, so the near-bottom recheck must not start a
// competing on-demand fetch.
function preloadFillsFirstRow() {
    if (!state.smartFeedPreloadLoading) return false;
    const rendered = state.smartFeedVideos.length;
    return rendered === 0 || (topicMixerOn() && rendered < SMART_FEED_BATCH_SIZE);
}

async function loadNextSmartFeedBatch() {
    if (state.smartFeedLoading) return;
    state.smartFeedLoading = true;
    
    // Target the dedicated suggestions grid, fall back to video-grid
    const suggestionsGrid = document.getElementById("suggestions-grid") || document.getElementById("video-grid");
    if (!suggestionsGrid) {
        state.smartFeedLoading = false;
        return;
    }
    
    // Check if we have suggestions in our persistent pool
    if (state.smartFeedSuggestionPool.length > 0) {
        // While the preloader is still landing topics, a single-topic pool
        // would render a wall of that topic. Wait — absorb or the post-fetch
        // fallback re-triggers this batch once diversity exists (or fails to).
        // The cluster gate is the real one: a 6-card batch needs 6 distinct
        // clusters to satisfy the gap-10 rule. Only the FIRST render waits;
        // later batches render one card per available cluster.
        const mixerOn = topicMixerOn();
        // Progressive first row (see paintFirstRowCards); painting nothing
        // falls through to the gates below unchanged.
        if (mixerOn && paintFirstRowCards(suggestionsGrid) > 0) {
            state.smartFeedLoading = false;
            updateStatusText("Ready");
            fillSmartFeedPreloadBuffer();
            loadAnotherSmartFeedBatchIfNearBottom(true);
            return;
        }
        if (state.smartFeedPreloadLoading && state.smartFeedVideos.length === 0 &&
            (distinctTopicCount(state.smartFeedSuggestionPool) < 2 ||
             (mixerOn && !canRenderFirstBatch(state.smartFeedSuggestionPool)))) {
            state.smartFeedLoading = false;
            return;
        }
        // Subsequent rows: do NOT silently relax into a repeating FIFO loop on
        // the requestAnimationFrame self-feed while the user's catalog still
        // holds unfetched distinct clusters. Pause with a compact loader and
        // let fillSmartFeedPreloadBuffer() wake us once a full unblocked row
        // lands (or escape immediately if the catalog is exhausted / stalled).
        const batchSize = mixerOn ? SMART_FEED_BATCH_SIZE : LEGACY_SMART_FEED_BATCH_SIZE;
        const unblockedClusters = mixerOn ? unblockedClusterCount(state.smartFeedSuggestionPool) : 0;
        if (mixerOn && state.smartFeedVideos.length > 0 &&
            unblockedClusters < batchSize && _preloadStalledRounds < 2 && canFetchFreshClusters()) {
            state.smartFeedAwaitingDiversity = true;
            const parentContainer = suggestionsGrid.parentNode || suggestionsGrid;
            if (!document.getElementById("smart-feed-scroll-loader")) {
                const loader = document.createElement("div");
                loader.id = "smart-feed-scroll-loader";
                loader.className = "infinite-scroll-loader";
                loader.innerHTML = `<div class="loader-spinner"></div><p>Discovering more diverse topics...</p>`;
                if (suggestionsGrid.nextSibling) parentContainer.insertBefore(loader, suggestionsGrid.nextSibling);
                else parentContainer.appendChild(loader);
            }
            state.smartFeedLoading = false;
            updateStatusText("Discovering more topics...");
            fillSmartFeedPreloadBuffer();
            return;
        }
        state.smartFeedAwaitingDiversity = false;
        const staleLoader = document.getElementById("smart-feed-scroll-loader");
        if (staleLoader) staleLoader.remove();

        const renderCount = mixerOn
            ? Math.min(batchSize, Math.max(1, unblockedClusters >= batchSize ? batchSize : distinctClusterCount(state.smartFeedSuggestionPool)))
            : Math.min(batchSize, state.smartFeedSuggestionPool.length);
        const videosToRender = takeSlate(state.smartFeedSuggestionPool, renderCount);
        
        saveSmartFeedSuggestionPool();
        
        // Dynamic check against active preferences/blocks on-the-fly
        const allowedVideos = videosToRender.filter(isSmartFeedCardAllowed);
        
        const existingIds = new Set(state.smartFeedVideos.map(v => v.id));
        const deduplicated = allowedVideos.filter(v => !existingIds.has(v.id));
        
        if (deduplicated.length > 0) {
            state.smartFeedVideos.push(...deduplicated);
            recordFeedShown(deduplicated);
            
            const fragment = document.createDocumentFragment();
            deduplicated.forEach(video => {
                renderCard(video, fragment);
            });
            appendSmartFeedCards(suggestionsGrid, fragment, deduplicated.length);
        }
        
        state.smartFeedLoading = false;
        updateStatusText("Ready");
        
        debug(`[Smart Feed Batch] Rendered ${deduplicated.length} cards (pool: ${state.smartFeedSuggestionPool.length}, total rendered: ${state.smartFeedVideos.length})`);
        
        // Trigger preloader asynchronously in background to replenish pool
        fillSmartFeedPreloadBuffer();
        
        // Re-check: if the user is still near the bottom after rendering,
        // schedule another batch immediately. This self-feeds until content
        // fills the viewport, then stops naturally.
        loadAnotherSmartFeedBatchIfNearBottom(true);
        return;
    }
    
    // Fallback if buffer is empty
    let scrollLoader = null;
    if (state.smartFeedVideos.length === 0) {
        if (suggestionsGrid.querySelectorAll(".skeleton-card").length === 0) {
            const fragment = document.createDocumentFragment();
            for (let i = 0; i < 12; i++) {
                const skeleton = document.createElement("div");
                skeleton.className = "video-card skeleton-card";
                skeleton.innerHTML = `
                    <div class="skeleton-thumbnail"></div>
                    <div class="skeleton-details">
                        <div class="skeleton-text title" style="width: 90%;"></div>
                        <div class="skeleton-text title" style="width: 70%;"></div>
                        <div class="skeleton-text meta" style="width: 40%; margin-top: 1rem;"></div>
                    </div>
                `;
                fragment.appendChild(skeleton);
            }
            suggestionsGrid.appendChild(fragment);
        }
    }
    // Cold start: the preloader's fan is already fetching and paints the
    // first row from absorb/finally as topics land. An on-demand topic here
    // would queue 4 more forms behind that fan on the scraper and paint one
    // lone card, so keep the skeletons and let it paint. The preload's
    // finally runs this batch if it leaves the pool empty.
    if (preloadFillsFirstRow()) {
        _firstRowBatchDeferred = true;
        state.smartFeedLoading = false;
        return;
    }
    // The last fallback found nothing usable: inside the cooldown, hold this
    // batch for the next preload round (armed here if none is pending)
    // instead of firing another 4-form fetch back to back.
    if (Date.now() - _emptyFallbackAt < SMART_FEED_PRELOAD_COOLDOWN_MS) {
        _firstRowBatchDeferred = true;
        armSmartFeedPreloadRetry();
        state.smartFeedLoading = false;
        return;
    }
    if (state.smartFeedVideos.length > 0) {
        const parentContainer = suggestionsGrid.parentNode || suggestionsGrid;
        scrollLoader = document.getElementById("smart-feed-scroll-loader");
        if (!scrollLoader) {
            scrollLoader = document.createElement("div");
            scrollLoader.id = "smart-feed-scroll-loader";
            scrollLoader.className = "infinite-scroll-loader";
            scrollLoader.innerHTML = `<div class="loader-spinner"></div><p>Discovering more videos...</p>`;
            if (suggestionsGrid.nextSibling) {
                parentContainer.insertBefore(scrollLoader, suggestionsGrid.nextSibling);
            } else {
                parentContainer.appendChild(scrollLoader);
            }
        }
    }
    
    if (state.smartFeedTopicsQueue.length === 0) {
        const positiveTopics = state.topics.filter(t => t.weight > 0);
        if (positiveTopics.length > 0) {
            debug("[Smart Feed] Queue is empty! Repopulating from positive topics...");
            // The generateBrainstormTopics(true) that used to sit here was the
            // last surviving automatic 100-topic brainstorm — unreachable only
            // because this branch requires an empty queue AND a non-empty
            // positive pool, and the line above always refilled the queue
            // first. Deleted rather than left one edit from resurrection.
            state.smartFeedTopicsQueue = composeTopicQueue(state.topics);
        }
    }
    
    const topic = state.smartFeedTopicsQueue.shift();
    if (!topic) {
        removeSmartFeedLoadingPlaceholders(suggestionsGrid, scrollLoader);
        state.smartFeedLoading = false;
        return;
    }
    state.smartFeedUsedTopics.push(topic);
    
    debug(`[Smart Feed] Fetching discovery videos for topic: "${topic}" (on-demand fallback)...`);
    updateStatusText(`Smart Feed: Discovering "${capitalizePhrase(topic)}"...`);
    
    let progressed = false;
    try {
        const videos = await fetchVideosForTopic(topic);
        const existingIds = new Set(state.smartFeedVideos.map(v => v.id));
        const deduplicated = videos.filter(v => !existingIds.has(v.id));
        // Empty-pool fallback: with the mixer on, one topic's fetch is one
        // cluster, so render ONE card (no adjacent repeat, no recently shown
        // video) and let the preloader fetch other clusters. Flag off keeps
        // the legacy 8-card fallback.
        const fallbackMixerOn = topicMixerOn();
        const fallbackShown = buildRecentShownVideoIds(Date.now()).ids;
        const fallbackCtx = {
            targetEra: deriveEraPrior(),
            caps: { channel: 2, topic: Infinity, cluster: fallbackMixerOn ? 1 : 2 },
            exploreSlots: 0, clusterOf: topicClusterOf, shownIds: fallbackShown
        };
        if (fallbackMixerOn) {
            // Respect the stream gaps even for one card: a recently emitted
            // cluster/channel/topic must not return inside the 10-card window.
            fallbackCtx.hardMix = true;
            fallbackCtx.minGap = MIX_MIN_GAP;
            fallbackCtx.mixWindow = buildMixWindow(Date.now());
            fallbackCtx.mixState = buildMixState(Date.now());
        }
        const limited = composeSlate(deduplicated, fallbackMixerOn ? 1 : 8, fallbackCtx).slate;
        const limitedIds = new Set(limited.map(v => v.id));
        
        if (limited.length > 0) {
            progressed = true;
            const cluster = topicClusterOf(topic);
            limited.forEach(v => { v._topic = topic; v._cluster = cluster; });
            state.smartFeedVideos.push(...limited);
            recordFeedShown(limited);
            
            // Also add remaining videos to the pool for future batches
            const remainingForPool = deduplicated.filter(v => !limitedIds.has(v.id));
            if (remainingForPool.length > 0) {
                const timestamp = Date.now();
                remainingForPool.forEach(v => {
                    v._topic = topic;
                    v.crawledAt = timestamp;
                });
                state.smartFeedSuggestionPool.push(...remainingForPool);
                saveSmartFeedSuggestionPool();
            }
            
            const fragment = document.createDocumentFragment();
            limited.forEach(video => {
                renderCard(video, fragment);
            });
            suggestionsGrid.appendChild(fragment);
        }
    } catch (err) {
        console.error(`[Smart Feed] Fallback fetch failed for "${topic}":`, err);
    } finally {
        removeSmartFeedLoadingPlaceholders(suggestionsGrid, scrollLoader);
        
        state.smartFeedLoading = false;
        updateStatusText("Ready");
        
        if (progressed) {
            _emptyFallbackAt = 0;
            fillSmartFeedPreloadBuffer();
        } else {
            // Nothing usable: an immediate refill would cancel the cooldown
            // and start another full round back to back. Restart the
            // cooldown from now; the recheck below is held until it expires.
            _emptyFallbackAt = Date.now();
            clearTimeout(smartFeedPreloadTimeout);
            smartFeedPreloadTimeout = null;
            armSmartFeedPreloadRetry();
        }
        
        // Re-check: if user is still near the bottom, load another batch
        loadAnotherSmartFeedBatchIfNearBottom(false);
    }
}

// Next frame: keep loading Smart Feed batches while the user is still within
// 1200px of the bottom, so content fills the viewport.
function loadAnotherSmartFeedBatchIfNearBottom(logRecheck) {
    requestAnimationFrame(() => {
        const feedSection = document.querySelector(".feed-section");
        if (feedSection && state.currentView === "smart-feed" && !state.smartFeedLoading) {
            const distFromBottom = feedSection.scrollHeight - feedSection.scrollTop - feedSection.clientHeight;
            if (distFromBottom < 1200) {
                if (logRecheck) debug(`[Smart Feed Batch] Still near bottom (${distFromBottom}px), loading another batch...`);
                loadNextSmartFeedBatch();
            }
        }
    });
}

function removeSmartFeedLoadingPlaceholders(suggestionsGrid, scrollLoader) {
    suggestionsGrid.querySelectorAll(".skeleton-card").forEach(el => el.remove());
    if (scrollLoader) scrollLoader.remove();
    const existingLoader = document.getElementById("smart-feed-scroll-loader");
    if (existingLoader) existingLoader.remove();
}

// Replenish Smart Feed with diverse suggestions from pool when topics are removed
async function replenishSmartFeed(count, appendToDom = true) {
    if (count <= 0) return;
    
    const pool = state.smartFeedSuggestionPool;
    if (pool.length < count) {
        // Pool is low! We need to preload more videos right now and wait for them.
        await fillSmartFeedPreloadBuffer();
    }
    
    if (pool.length > 0) {
        const videosToRender = takeSlate(pool, count);
        saveSmartFeedSuggestionPool();
        
        // Filter allowed videos on-the-fly
        const allowedVideos = videosToRender.filter(v => {
            const evaluation = getScoreAndMatches(v);
            v.score = evaluation.score;
            v.matchedTopics = evaluation.matches;
            
            const isBlockedChannel = isChannelBlocked(v.channelId, v.channelName);
            
            // Both scales gate here: the legacy keyword score (-10 floor) and
            // the unified rank the slate was composed on (-5 floor).
            const rankOk = typeof v._rankScore !== "number" || v._rankScore > -5;
            return !isBlockedChannel && v.score > -10 && rankOk;
        });
        
        const existingIds = new Set(state.smartFeedVideos.map(v => v.id));
        const deduplicated = allowedVideos.filter(v => !existingIds.has(v.id));
        
        if (deduplicated.length > 0) {
            state.smartFeedVideos.push(...deduplicated);
            recordFeedShown(deduplicated);
            
            if (appendToDom) {
                const suggestionsGrid = document.getElementById("suggestions-grid") || document.getElementById("video-grid");
                if (suggestionsGrid) {
                    const fragment = document.createDocumentFragment();
                    deduplicated.forEach(video => {
                        renderCard(video, fragment);
                    });
                    suggestionsGrid.appendChild(fragment);
                }
            }
        }
        
        // Kick off buffer preloader in background
        fillSmartFeedPreloadBuffer();
        
        // If we got fewer than the requested count (due to filters), try to replenish more
        const actualAdded = deduplicated.length;
        if (actualAdded < count && pool.length > 0) {
            await replenishSmartFeed(count - actualAdded, appendToDom);
        }
    } else {
        await fillSmartFeedPreloadBuffer();
    }
}

// Mute and remove a discovery topic completely
function nukeDiscoverTopic(topic) {
    if (!topic) return;
    
    const normalizedTopic = topic.trim().toLowerCase();

    // Count the rendered cards BEFORE burning — burnTopic filters
    // smartFeedVideos itself now, so counting afterwards always reads 0 and
    // the replenish below would never fire.
    const removedCount = (state.smartFeedVideos || []).filter(v =>
        ((v.discoveryTopic || v._topic || v.topic || "").trim().toLowerCase()) === normalizedTopic
    ).length;

    // 1-2. Burn it: blacklist (with parole), mark disliked, drive it negative
    // in the graph so its neighbours cool off, and demote its siblings. Also
    // clears the queue, pool, rendered videos, ledger and verdict records.
    burnTopic(normalizedTopic);

    // 3-4. Queue/pool/video cleanup now lives INSIDE burnTopic — it used to be
    // open-coded here only, so every AUTOMATIC burn (grounding second strike,
    // suggestion delete) left the burned topic's videos in the persisted pool.

    // 5. Locate and remove DOM elements
    const elements = [
        ...Array.from(document.querySelectorAll('.discover-section-header')),
        ...Array.from(document.querySelectorAll('.video-card'))
    ].filter(el => {
        const tAttr = el.getAttribute('data-discover-topic');
        return tAttr && tAttr.toLowerCase() === normalizedTopic;
    });
    
    elements.forEach(el => {
        el.classList.add("fade-out-remove");
        setTimeout(() => el.remove(), 350);
    });
    
    showToast(`Burned query "${capitalizePhrase(topic)}" — LLM won't suggest this again`, "info");
    
    // 6. Replenish and load next batch in background
    setTimeout(async () => {
        if (removedCount > 0 && state.currentView === "smart-feed") {
            await replenishSmartFeed(removedCount, true);
        }
        fillSmartFeedPreloadBuffer();
    }, 400);
    
    // 7. Update settings list views if they are currently drawn
    if (typeof renderPreferencesLists === "function") {
        const inputTopicSearch = document.getElementById("input-topic-search");
        renderPreferencesLists(inputTopicSearch ? inputTopicSearch.value : "");
    }
    if (typeof renderTopicsList === "function") {
        const inputLegacyTopicSearch = document.getElementById("input-legacy-topic-search");
        renderTopicsList(inputLegacyTopicSearch ? inputLegacyTopicSearch.value : "");
    }
}

// Edit a discovery topic and replace its contents inline
async function editDiscoverTopic(topic) {
    if (!topic) return;
    
    const normalizedTopic = topic.trim().toLowerCase();
    const newTopic = prompt(`Edit topic "${capitalizePhrase(normalizedTopic)}" keyphrase:`, normalizedTopic);
    if (newTopic === null) return;
    
    const newTopicClean = newTopic.trim().toLowerCase();
    if (!newTopicClean) {
        showToast("Topic keyphrase cannot be empty.", "warning");
        return;
    }
    
    if (newTopicClean === normalizedTopic) return;
    
    // 1. Update/Add in state.topics (replace old topic with new one)
    state.topics = state.topics.filter(t => t.phrase.toLowerCase() !== normalizedTopic);
    const existingNewIndex = state.topics.findIndex(t => t.phrase.toLowerCase() === newTopicClean);
    if (existingNewIndex !== -1) {
        state.topics[existingNewIndex].weight = Math.max(state.topics[existingNewIndex].weight, 5); // Ensure not muted
    } else {
        // A3-3: the edited name may be a lookalike of a topic that already
        // exists — merge into it (hand origin wins over generated) instead of
        // inserting a second string for the same idea.
        const dup = findNearDuplicateTopic(newTopicClean);
        if (dup) {
            mergeNearDuplicateTopic(dup, { phrase: newTopicClean, weight: 5, origin: "hand" });
            promoteTopicRole(dup.phrase, "hand add");
        } else {
            state.topics.push({ phrase: newTopicClean, weight: 5, addedAt: Date.now(), origin: "hand", role: "core", bornRole: "core" });
        }
    }
    saveTopics();
    
    // 2. Update used topics
    state.smartFeedUsedTopics = state.smartFeedUsedTopics.map(t => t === normalizedTopic ? newTopicClean : t);
    
    // 3. Find header and show inline loading spinner
    const headerEl = Array.from(document.querySelectorAll('.discover-section-header'))
        .find(el => el.getAttribute('data-discover-topic') === normalizedTopic);
        
    if (headerEl) {
        const titleTextEl = headerEl.querySelector(".discover-topic-text");
        if (titleTextEl) {
            titleTextEl.innerHTML = `${escapeHTML(capitalizePhrase(newTopicClean))} <span class="loader-spinner" style="width: 12px; height: 12px; border-width: 2px; display: inline-block; margin-left: 0.5rem;"></span>`;
        }
    }
    
    // 4. Animate and remove old cards for this topic from DOM and state
    const oldCards = Array.from(document.querySelectorAll('.video-card'))
        .filter(el => el.getAttribute('data-discover-topic') === normalizedTopic);
        
    oldCards.forEach(card => {
        card.classList.add("fade-out-remove");
        setTimeout(() => card.remove(), 350);
    });
    
    state.smartFeedVideos = state.smartFeedVideos.filter(v => (v.discoveryTopic || "").toLowerCase() !== normalizedTopic);
    
    showToast(`Updating topic to "${capitalizePhrase(newTopicClean)}"...`, "info");
    
    try {
        const videos = await fetchVideosForTopic(newTopicClean);
        const existingIds = new Set(state.smartFeedVideos.map(v => v.id));
        const deduplicated = videos.filter(v => !existingIds.has(v.id));
        
        // Find updated/current header element (in case DOM changed)
        const currentHeaderEl = Array.from(document.querySelectorAll('.discover-section-header'))
            .find(el => el.getAttribute('data-discover-topic') === normalizedTopic);
            
        if (currentHeaderEl) {
            // Update attributes and HTML of header
            currentHeaderEl.setAttribute("data-discover-topic", newTopicClean);
            
            currentHeaderEl.innerHTML = `
                <h2 class="discover-section-title" style="font-size: 1.1rem; font-weight: 700; margin: 0; display: flex; align-items: center; gap: 0.5rem;">
                    <span>Discover:</span>
                    <span class="discover-topic-text" style="color: var(--accent);">${escapeHTML(capitalizePhrase(newTopicClean))}</span>
                    <div class="discover-topic-actions">
                        <button class="discover-action-btn edit-btn" title="Edit Topic" data-topic="${escapeHTML(newTopicClean)}"><svg class="icon-svg" style="width: 12px; height: 12px;" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg></button>
                        <button class="discover-action-btn remove-btn" title="Remove Topic" data-topic="${escapeHTML(newTopicClean)}">${icon("x", 12)}</button>
                    </div>
                </h2>
                <span class="discover-badge" style="font-size: 0.7rem; opacity: 0.6;">Smart Feed Suggestion</span>
            `;
            
            // Bind new listeners
            currentHeaderEl.querySelector(".edit-btn").addEventListener("click", (e) => {
                e.stopPropagation();
                editDiscoverTopic(newTopicClean);
            });
            currentHeaderEl.querySelector(".remove-btn").addEventListener("click", (e) => {
                e.stopPropagation();
                nukeDiscoverTopic(newTopicClean);
            });
            
            if (deduplicated.length > 0) {
                state.smartFeedVideos.push(...deduplicated);
                recordFeedShown(deduplicated);
                
                const fragment = document.createDocumentFragment();
                deduplicated.forEach(video => {
                    renderCard(video, fragment);
                    const card = fragment.lastElementChild;
                    if (card) {
                        card.setAttribute("data-discover-topic", newTopicClean);
                    }
                });
                
                currentHeaderEl.after(fragment);
                showToast(`Loaded new videos for "${capitalizePhrase(newTopicClean)}"`, "success");
            } else {
                showToast(`No videos found for "${capitalizePhrase(newTopicClean)}"`, "warning");
                currentHeaderEl.classList.add("fade-out-remove");
                setTimeout(() => currentHeaderEl.remove(), 350);
            }
        }
    } catch (err) {
        console.error(`[Edit Topic] Fetch failed for "${newTopicClean}":`, err);
        showToast(`Failed fetching videos for "${capitalizePhrase(newTopicClean)}"`, "danger");
        
        const currentHeaderEl = Array.from(document.querySelectorAll('.discover-section-header'))
            .find(el => el.getAttribute('data-discover-topic') === normalizedTopic);
        if (currentHeaderEl) {
            currentHeaderEl.classList.add("fade-out-remove");
            setTimeout(() => currentHeaderEl.remove(), 350);
        }
    } finally {
        fillSmartFeedPreloadBuffer();
    }
}

// ============================================================
//  DYNAMIC CHANNEL DISCOVERY SYSTEM
// ============================================================
// (saveDiscovered lives with the other persistence helpers near loadState.)

function initDiscoverChannels() {
    const btnRefresh = document.getElementById("btn-refresh-discover");
    if (btnRefresh && !btnRefresh.dataset.hooked) {
        btnRefresh.dataset.hooked = "true";
        btnRefresh.addEventListener("click", () => {
            generateDiscoverChannels(true);
        });
    }
    generateDiscoverChannels(false);
}

// Walk a ytInitialData tree and collect every channel reference ({id, name,
// handle}) it carries, skipping `excludeChannelId` (the page's own channel).
function collectChannelRefsDeep(ytData, excludeChannelId) {
    const channels = [];
    function findChannelsRecursive(obj) {
        if (!obj || typeof obj !== "object") return;
        if (obj.channelId && (obj.title || obj.displayName)) {
            const name = obj.title?.simpleText || obj.title?.runs?.[0]?.text || obj.displayName?.runs?.[0]?.text || "";
            const handle = obj.navigationEndpoint?.browseEndpoint?.canonicalBaseUrl || "";
            if (obj.channelId !== excludeChannelId) {
                channels.push({
                    id: obj.channelId,
                    name: name,
                    handle: handle.startsWith("/@") ? handle.replace("/", "") : ""
                });
            }
        }
        for (const key in obj) {
            if (obj.hasOwnProperty(key)) {
                findChannelsRecursive(obj[key]);
            }
        }
    }
    findChannelsRecursive(ytData);
    return channels;
}

async function scrapeFeaturedChannels(channelId) {
    try {
        const resp = await fetch(`/youtube/channel/${channelId}`);
        if (!resp.ok) return [];
        const html = await resp.text();
        
        const ytData = parseYtInitialDataByRegex(html);
        if (!ytData) return [];
        return collectChannelRefsDeep(ytData, channelId);
    } catch (e) {
        console.warn("Featured channels scraping error:", e);
        return [];
    }
}

async function searchTopicsForChannels(topic) {
    try {
        const url = `/youtube/results?search_query=${encodeURIComponent(topic)}&sp=EgIQAg%3D%3D`;
        const resp = await fetch(url);
        if (!resp.ok) return [];
        const html = await resp.text();
        
        const ytData = parseYtInitialDataByRegex(html);
        if (!ytData) return [];
        return collectChannelRefsDeep(ytData, null);
    } catch (e) {
        console.warn("Topic channel search error:", e);
        return [];
    }
}

async function generateDiscoverChannels(force = false) {
    if (state.discoverChannelsLoading) return;
    
    if (!force && state.discoveredChannels && state.discoveredChannels.length > 0) {
        renderDiscoverChannelsView();
        return;
    }
    
    state.discoverChannelsLoading = true;
    
    const loadingState = document.getElementById("discover-loading-state");
    const grid = document.getElementById("discover-channels-grid");
    const btnRefresh = document.getElementById("btn-refresh-discover");
    
    if (loadingState) loadingState.classList.remove("hidden");
    if (grid) grid.classList.add("hidden");
    if (btnRefresh) btnRefresh.classList.add("spinning");
    
    let allRecommendations = [];
    const seenIds = new Set();
    const currentSubscribedIds = new Set(state.channels.map(c => c.id).filter(Boolean));
    const currentBlockedNames = new Set(state.blockedChannels.map(bc => bc.name.toLowerCase()));
    const currentBlockedIds = new Set(state.blockedChannels.map(bc => bc.id).filter(Boolean));
    
    const addRecommendation = (rec) => {
        if (!rec.id && !rec.handle) return;
        
        const key = rec.id || rec.handle;
        if (seenIds.has(key)) return;
        
        if (rec.id && currentSubscribedIds.has(rec.id)) return;
        if (rec.id && currentBlockedIds.has(rec.id)) return;
        if (rec.name && currentBlockedNames.has(rec.name.toLowerCase())) return;
        
        seenIds.add(key);
        allRecommendations.push(rec);
    };
    
    const promises = [];
    
    // 1. vLLM Suggestion through the Wallgarden backend. The browser never
    // talks to Prism directly: the backend owns Jetson discovery, completion
    // validation, and stale-model rejection.
    const vllmPromise = (async () => {
        if (state.channels.length === 0) return;
        try {
            const { provider, model } = getPinnedModel();
            const resp = await fetch("/api/wallgarden/recommend-channels", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    channels: state.channels.slice(0, 15).map(c => c.name),
                    likedVideos: getRecentLikedVideos(15).map(videoLabelWithChannel).filter(Boolean),
                    interests: state.topics.filter(t => t.weight > 0)
                        .sort((a, b) => b.weight - a.weight).slice(0, 15).map(t => t.phrase),
                    model,
                    provider
                })
            });
            
            if (resp.ok) {
                const recommendPayload = await resp.json();
                if (Array.isArray(recommendPayload.channels)) {
                    recommendPayload.channels.forEach(ch => {
                        if (ch.name) {
                            addRecommendation({
                                name: ch.name,
                                handle: ch.handle ? (ch.handle.startsWith("@") ? ch.handle : "@" + ch.handle) : "",
                                id: ch.id || "",
                                reason: ch.reason || "Suggested based on your subscription style.",
                                source: "vllm",
                                sourceLabel: "AI Suggestion"
                            });
                        }
                    });
                }
            } else if (resp.status === 409) {
                // An old tab kept a model that is no longer served. Refresh
                // discovery and let the next explicit refresh retry safely.
                await fetchWallgardenModels();
            }
        } catch (e) {
            console.error("vLLM channel recommendation failed:", e);
        }
    })();
    promises.push(vllmPromise);
    
    // 2. Featured channels scraper
    const featuredPromise = (async () => {
        if (state.channels.length === 0) return;
        try {
            const shuffled = [...state.channels].sort(() => 0.5 - Math.random());
            const selected = shuffled.slice(0, 3);
            
            for (const ch of selected) {
                if (!ch.id || ch.id.startsWith("reddit:")) continue;
                const results = await scrapeFeaturedChannels(ch.id);
                results.forEach(rec => {
                    if (rec.name) {
                        addRecommendation({
                            id: rec.id,
                            name: rec.name,
                            handle: rec.handle,
                            reason: `Featured on ${ch.name}`,
                            source: "featured",
                            sourceLabel: `Featured by ${ch.name}`
                        });
                    }
                });
            }
        } catch (e) {
            console.error("Featured channels scraper failed:", e);
        }
    })();
    promises.push(featuredPromise);
    
    // 3. Topic searches
    const topicPromise = (async () => {
        try {
            const topTopics = state.topics
                .filter(t => t.weight > 0)
                .sort((a, b) => b.weight - a.weight)
                .slice(0, 3)
                .map(t => t.phrase);
                
            if (topTopics.length > 0) {
                for (const topic of topTopics) {
                    const results = await searchTopicsForChannels(topic);
                    results.forEach(rec => {
                        if (rec.name) {
                            addRecommendation({
                                id: rec.id,
                                name: rec.name,
                                handle: rec.handle,
                                reason: `Top matching creator for "${topic}"`,
                                source: "topic",
                                sourceLabel: `Topic: ${capitalizePhrase(topic)}`
                            });
                        }
                    });
                }
            }
        } catch (e) {
            console.error("Topic search discovery failed:", e);
        }
    })();
    promises.push(topicPromise);
    
    await Promise.allSettled(promises);
    
    state.discoveredChannels = allRecommendations;
    saveDiscovered();
    
    state.discoverChannelsLoading = false;
    
    if (loadingState) loadingState.classList.add("hidden");
    if (grid) grid.classList.remove("hidden");
    if (btnRefresh) btnRefresh.classList.remove("spinning");
    
    renderDiscoverChannelsView();
}

function renderDiscoverChannelsView() {
    const grid = document.getElementById("discover-channels-grid");
    if (!grid) return;
    grid.innerHTML = "";
    
    if (!state.discoveredChannels || state.discoveredChannels.length === 0) {
        grid.innerHTML = `
            <div class="empty-state" style="grid-column: 1 / -1; min-height: 200px;">
                <div class="empty-icon">${icon("bulb", 48)}</div>
                <h3>No recommendations yet</h3>
                <p>Click "Refresh Suggestions" to run the dynamic discovery pipeline.</p>
            </div>
        `;
        return;
    }
    
    const sorted = [...state.discoveredChannels].sort((a, b) => {
        const order = { vllm: 0, featured: 1, topic: 2 };
        return (order[a.source] || 3) - (order[b.source] || 3);
    });
    
    sorted.forEach(rec => {
        const card = document.createElement("div");
        card.className = "discover-channel-card fade-in";
        
        let badgeClass = "vllm";
        if (rec.source === "featured") badgeClass = "featured";
        if (rec.source === "topic") badgeClass = "topic";
        
        card.innerHTML = `
            <div class="discover-channel-info">
                <span class="discover-source-badge ${badgeClass}">${escapeHTML(rec.sourceLabel)}</span>
                <h3>${escapeHTML(rec.name)}</h3>
                ${rec.handle ? `<div class="discover-channel-handle">${escapeHTML(rec.handle)}</div>` : ''}
                <div class="discover-channel-reason">${escapeHTML(rec.reason)}</div>
            </div>
            <div class="discover-channel-actions">
                <button class="btn btn-secondary btn-sm btn-inspect-rec">${icon("search")} Inspect Feed</button>
                <button class="btn btn-primary btn-sm btn-sub-rec" style="background:var(--accent);color:var(--bg-primary);border-color:var(--accent);">
                    <svg class="icon-svg" style="width:14px; height:14px; margin-right:4px;" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"></path><circle cx="8.5" cy="7" r="4"></circle><line x1="20" y1="8" x2="20" y2="14"></line><line x1="23" y1="11" x2="17" y2="11"></line></svg>
                    Subscribe
                </button>
            </div>
        `;
        
        card.querySelector(".btn-inspect-rec").addEventListener("click", () => {
            if (rec.id) {
                navigateToChannel(rec.id, rec.name);
            } else if (rec.handle) {
                resolveAndInspectChannelByName(rec.handle);
            } else {
                resolveAndInspectChannelByName(rec.name);
            }
        });
        
        card.querySelector(".btn-sub-rec").addEventListener("click", async (e) => {
            const btn = e.target;
            btn.disabled = true;
            btn.textContent = "Subscribing...";
            
            try {
                let channelId = rec.id;
                if (!channelId) {
                    const nameToResolve = rec.handle || rec.name;
                    if (nameToResolve.startsWith("@")) {
                        channelId = await fetchChannelIdForHandle(nameToResolve);
                    }
                    if (!channelId) {
                        const searchResults = await searchChannelsOnYouTube(rec.name);
                        if (searchResults && searchResults.length > 0) {
                            channelId = searchResults[0].id;
                        }
                    }
                }
                
                if (channelId) {
                    if (!state.channels.some(ch => ch.id === channelId)) {
                        state.channels.push({ name: rec.name, id: channelId });
                        saveChannels();
                        updateSubCount();
                        showToast(`Subscribed to ${rec.name}`, "success");
                        btn.textContent = "Subscribed";
                        btn.style.background = "transparent";
                        btn.style.color = "var(--text-muted)";
                        btn.style.borderColor = "var(--card-border)";
                        
                        state.discoveredChannels = state.discoveredChannels.filter(c => c.id !== rec.id && c.name !== rec.name);
                        saveDiscovered();
                        
                        syncFeeds();
                    } else {
                        showToast("Already subscribed!", "info");
                        btn.textContent = "Subscribed";
                    }
                } else {
                    throw new Error("Could not resolve channel ID");
                }
            } catch (err) {
                showToast("Failed to subscribe: " + err.message, "danger");
                btn.disabled = false;
                btn.innerHTML = `<svg class="icon-svg" style="width:14px; height:14px; margin-right:4px;" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"></path><circle cx="8.5" cy="7" r="4"></circle><line x1="20" y1="8" x2="20" y2="14"></line><line x1="23" y1="11" x2="17" y2="11"></line></svg>Subscribe`;
            }
        });
        
        grid.appendChild(card);
    });
}

async function fetchWeather() {
    try {
        let latitude, longitude, cityDisplay;
        
        if (state.settings.weatherCity && state.settings.weatherCity.trim() !== "") {
            const cityQuery = encodeURIComponent(state.settings.weatherCity.trim());
            const geoRes = await fetch(`https://geocoding-api.open-meteo.com/v1/search?name=${cityQuery}&count=1&language=en&format=json`);
            if (!geoRes.ok) throw new Error("Geocoding failed");
            const geoData = await geoRes.json();
            if (!geoData.results || geoData.results.length === 0) throw new Error("City not found");
            
            latitude = geoData.results[0].latitude;
            longitude = geoData.results[0].longitude;
            cityDisplay = geoData.results[0].name;
        } else {
            const geoRes = await fetch("https://ipapi.co/json/");
            if (!geoRes.ok) throw new Error("IP Geolocation failed");
            const geoData = await geoRes.json();
            latitude = geoData.latitude;
            longitude = geoData.longitude;
            cityDisplay = geoData.city;
        }
        
        const weatherRes = await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${latitude}&longitude=${longitude}&current_weather=true`);
        if (!weatherRes.ok) throw new Error("Weather fetch failed");
        const weatherData = await weatherRes.json();
        
        const widget = document.getElementById("weather-widget");
        if (widget) {
            const temperatureC = Math.round(weatherData.current_weather.temperature);
            widget.innerHTML = `<div style="font-size: 0.85rem; color: var(--text-muted); padding: 0.5rem 1rem; border-top: 1px solid var(--card-border); border-bottom: 1px solid var(--card-border); margin: 0.5rem 0;">
                🌤️ ${cityDisplay}: ${temperatureC}°C
            </div>`;
        }
    } catch (e) {
        console.error("Weather fetch failed:", e);
        const widget = document.getElementById("weather-widget");
        if (widget) {
            widget.innerHTML = `<div style="font-size: 0.85rem; color: var(--danger-bright); padding: 0.5rem 1rem; border-top: 1px solid var(--card-border); border-bottom: 1px solid var(--card-border); margin: 0.5rem 0;">
                🌤️ Weather unavailable
            </div>`;
        }
    }
}

// RSS fields are attacker-controlled: any feed (or the allorigins relay) can
// put markup in <title>, <link> or <description>. Only http(s) links become
// anchors; everything else renders as plain text.
function safeHttpUrl(link) {
    const trimmed = String(link ?? "").trim();
    return /^https?:\/\//i.test(trimmed) ? trimmed : "";
}

function newsDescriptionText(raw) {
    // Plain text for display; the result is still escaped on render. A
    // DOMParser document is inert (no script, no image loads) and decodes
    // entities such as &amp; and &nbsp; that innerHTML used to decode.
    const rawText = String(raw ?? "");
    let text;
    if (typeof DOMParser !== "undefined") {
        text = new DOMParser().parseFromString(rawText, "text/html").body?.textContent ?? "";
    } else {
        text = rawText.replace(/<[^>]*>?/g, '');
    }
    return text.substring(0, 200) + "...";
}

function newsCardHeaderHTML(news) {
    const href = safeHttpUrl(news.link);
    const title = escapeHTML(news.title);
    const titleHtml = href
        ? `<a href="${escapeHTML(href)}" target="_blank" rel="noopener noreferrer" style="color: var(--text-primary); text-decoration: none;">${title}</a>`
        : title;
    return `<div class="video-title" style="margin-bottom: 0.5rem;">${titleHtml}</div>
                    <div class="video-channel" style="color: var(--accent); margin-bottom: 0.5rem;">${escapeHTML(news.channelName)}</div>
                    <div class="video-meta" style="margin-bottom: 0.5rem;">${escapeHTML(getRelativeTime(news.published))}</div>
                    <div style="font-size: 0.8rem; color: var(--text-muted); line-height: 1.4; margin-bottom: 0.75rem;">${escapeHTML(news.description)}</div>`;
}

async function renderNewsFeed() {
    const newsGrid = document.getElementById("news-feed-grid");
    if (!newsGrid) return;
    newsGrid.innerHTML = `<div class="loader-spinner" style="margin: 2rem auto;"></div><p style="text-align:center; color: var(--text-muted);">Fetching news...</p>`;
    
    const ALL_NEWS_SOURCES = [
        { name: "BBC News", url: "http://feeds.bbci.co.uk/news/rss.xml" },
        { name: "CNN", url: "http://rss.cnn.com/rss/cnn_topstories.rss" },
        { name: "NYT Home", url: "https://rss.nytimes.com/services/xml/rss/nyt/HomePage.xml" },
        { name: "NPR News", url: "https://feeds.npr.org/1001/rss.xml" },
        { name: "Fox News", url: "http://feeds.foxnews.com/foxnews/latest" },
        { name: "Al Jazeera", url: "https://www.aljazeera.com/xml/rss/all.xml" },
        { name: "WSJ World", url: "https://feeds.a.dj.com/rss/RSSWorldNews.xml" },
        { name: "The Guardian", url: "https://www.theguardian.com/world/rss" },
        { name: "NBC News", url: "https://feeds.nbcnews.com/nbcnews/public/news" }
    ];
    
    // Filter out disliked
    const validSources = ALL_NEWS_SOURCES.filter(s => state.newsSourceRatings[s.name] !== -1);
    
    // Prioritize liked sources, random others
    validSources.sort((a, b) => {
        const ratingA = state.newsSourceRatings[a.name] === 1 ? 1 : 0;
        const ratingB = state.newsSourceRatings[b.name] === 1 ? 1 : 0;
        if (ratingA !== ratingB) return ratingB - ratingA;
        return 0.5 - Math.random(); // shuffle the rest
    });
    
    // Pick top 4 sources to avoid slow load times
    const newsSources = validSources.slice(0, 4);
    
    let allNews = [];
    
    try {
        for (const source of newsSources) {
            // Using allorigins to bypass CORS for public RSS feeds
            const rssProxyResponse = await fetch(`https://api.allorigins.win/get?url=${encodeURIComponent(source.url)}`);
            if (!rssProxyResponse.ok) continue;
            const rssProxyPayload = await rssProxyResponse.json();
            const parser = new DOMParser();
            const xmlDoc = parser.parseFromString(rssProxyPayload.contents, "text/xml");
            
            const items = xmlDoc.querySelectorAll("item");
            items.forEach(item => {
                const title = item.querySelector("title")?.textContent || "";
                const link = item.querySelector("link")?.textContent || "";
                const pubDateStr = item.querySelector("pubDate")?.textContent || "";
                const description = item.querySelector("description")?.textContent || "";
                const pubDate = new Date(pubDateStr).getTime() / 1000;
                
                allNews.push({
                    id: link,
                    title: title,
                    channelName: source.name,
                    channelId: source.name,
                    published: pubDate,
                    thumbnailUrl: "",
                    description: newsDescriptionText(description),
                    link: link,
                    isNews: true
                });
            });
        }
        
        allNews.sort((a, b) => b.published - a.published);
        newsGrid.innerHTML = "";
        
        if (allNews.length === 0) {
            newsGrid.innerHTML = `<div class="empty-state"><h3>No news found</h3></div>`;
            return;
        }
        
        const fragment = document.createDocumentFragment();
        allNews.slice(0, 30).forEach(news => {
            const card = document.createElement("div");
            card.className = "video-card fade-in";
            card.innerHTML = `
                <div class="video-info" style="padding: 1rem;">
                    ${newsCardHeaderHTML(news)}
                    <div class="news-actions" style="display: flex; gap: 0.5rem;">
                        <button class="btn btn-sm btn-news-like ${state.newsSourceRatings[news.channelName] === 1 ? 'active' : ''}" data-source="${escapeHTML(news.channelName)}">
                            <svg class="icon-svg" style="width: 12px; height: 12px; margin-right: 4px;" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M14 9V5a3 3 0 0 0-3-3l-4 9v11h11.28a2 2 0 0 0 2-1.7l1.38-9a2 2 0 0 0-2-2.3zM7 22H4a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2h3"></path></svg>
                            Like Source
                        </button>
                        <button class="btn btn-sm btn-news-dislike" data-source="${escapeHTML(news.channelName)}">
                            <svg class="icon-svg" style="width: 12px; height: 12px; margin-right: 4px;" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10 15v4a3 3 0 0 0 3 3l4-9V2H5.72a2 2 0 0 0-2 1.7l-1.38 9a2 2 0 0 0 2 2.3zm12-3h3a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-3"></path></svg>
                            Dislike Source
                        </button>
                    </div>
                </div>
            `;
            
            card.querySelector(".btn-news-like").addEventListener("click", (e) => {
                const source = e.target.getAttribute("data-source");
                if (state.newsSourceRatings[source] === 1) {
                    delete state.newsSourceRatings[source];
                    e.target.classList.remove("active");
                } else {
                    state.newsSourceRatings[source] = 1;
                    e.target.classList.add("active");
                }
                saveNewsRatings();
            });

            card.querySelector(".btn-news-dislike").addEventListener("click", (e) => {
                const source = e.target.getAttribute("data-source");
                state.newsSourceRatings[source] = -1;
                saveNewsRatings();
                // Remove all cards from this source in the UI
                document.querySelectorAll(".btn-news-dislike").forEach(btn => {
                    if (btn.getAttribute("data-source") === source) {
                        const c = btn.closest(".video-card");
                        if (c) c.remove();
                    }
                });
            });

            fragment.appendChild(card);
        });
        newsGrid.appendChild(fragment);
    } catch (e) {
        newsGrid.innerHTML = `<div class="empty-state"><h3>Error fetching news</h3><p>${escapeHTML(e.message)}</p></div>`;
    }
}

// PLAYLISTS LOGIC
function renderPlaylistsView() {
    const grid = document.getElementById("playlists-grid");
    const header = document.getElementById("playlist-videos-header");
    const videoGrid = document.getElementById("playlist-videos-grid");
    const title = document.getElementById("current-playlist-title");
    
    grid.innerHTML = "";
    header.classList.add("hidden");
    videoGrid.classList.add("hidden");
    videoGrid.innerHTML = "";
    grid.style.display = "grid";
    
    const playlists = Object.values(state.playlists);
    if (playlists.length === 0) {
        grid.innerHTML = `<div class="empty-state" style="grid-column: 1/-1;"><h3>No Playlists</h3><p>Create a playlist or add a video to get started.</p></div>`;
        return;
    }
    
    playlists.forEach(pl => {
        const card = document.createElement("div");
        card.className = "playlist-card fade-in";

        // Render the playlist as a stack of thumbnails, so you can see what is
        // inside it without opening it. The two cards peeking out behind the
        // cover are the next videos in the list — they give the stack depth and
        // hint at how much is in there.
        const videos = (pl.videos || []).filter(Boolean);
        const cover = videos[0];
        const behind = videos.slice(1, 3);

        const layers = behind
            .map((v, i) => `<div class="playlist-stack-layer layer-${i + 1}"
                    style="background-image:url('https://i.ytimg.com/vi/${v.id}/hqdefault.jpg')"></div>`)
            .reverse()
            .join("");

        const coverInner = cover
            ? `<img class="playlist-cover-img" src="https://i.ytimg.com/vi/${cover.id}/hqdefault.jpg"
                    alt="${escapeHTML(cover.title || pl.name)}" loading="lazy" decoding="async">`
            : `<div class="playlist-cover-empty">Empty</div>`;

        card.innerHTML = `
            <div class="playlist-stack">
                ${layers}
                <div class="playlist-cover">
                    ${coverInner}
                    <div class="playlist-count">
                        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 6h11v2H4V6zm0 5h11v2H4v-2zm0 5h7v2H4v-2zm13-4 5 3-5 3v-6z"/></svg>
                        <span>${videos.length}</span>
                    </div>
                    <div class="playlist-play">
                        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>
                    </div>
                </div>
            </div>
            <div class="playlist-info">
                <div class="playlist-name">${escapeHTML(pl.name)}</div>
                <div class="playlist-meta">
                    <svg class="playlist-yt-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M23 12s0-3.9-.5-5.8c-.3-1-1.1-1.8-2.1-2.1C18.5 3.6 12 3.6 12 3.6s-6.5 0-8.4.5c-1 .3-1.8 1.1-2.1 2.1C1 8.1 1 12 1 12s0 3.9.5 5.8c.3 1 1.1 1.8 2.1 2.1 1.9.5 8.4.5 8.4.5s6.5 0 8.4-.5c1-.3 1.8-1.1 2.1-2.1.5-1.9.5-5.8.5-5.8zM9.9 15.5v-7l6.1 3.5-6.1 3.5z"/></svg>
                    <span>${videos.length} ${videos.length === 1 ? "video" : "videos"}</span>
                </div>
            </div>
            <button class="btn btn-danger btn-sm btn-delete-playlist">Delete</button>
        `;

        card.addEventListener("click", (e) => {
            if (e.target.classList.contains("btn-delete-playlist")) {
                e.stopPropagation();
                if (confirm(`Delete playlist "${pl.name}"?`)) {
                    delete state.playlists[pl.id];
                    savePlaylists();
                    renderPlaylistsView();
                }
                return;
            }
            // Open playlist
            grid.style.display = "none";
            header.classList.remove("hidden");
            videoGrid.classList.remove("hidden");
            title.textContent = pl.name;
            
            const videosList = pl.videos || [];
            videoGrid.innerHTML = "";
            if (videosList.length === 0) {
                videoGrid.innerHTML = `<div class="empty-state" style="grid-column: 1/-1;"><p>This playlist is empty.</p></div>`;
            } else {
                const fragment = document.createDocumentFragment();
                videosList.forEach((video, index) => {
                    if (!video) return;
                    const vCard = createVideoCard(video);
                    
                    // Add remove button overlay
                    const removeBtn = document.createElement("button");
                    removeBtn.className = "btn btn-danger btn-sm";
                    removeBtn.innerHTML = icon("x", 12);
                    removeBtn.style.position = "absolute";
                    removeBtn.style.top = "5px";
                    removeBtn.style.right = "5px";
                    removeBtn.style.zIndex = "10";
                    removeBtn.style.padding = "2px 6px";
                    removeBtn.onclick = (ev) => {
                        ev.stopPropagation();
                        pl.videos.splice(index, 1);
                        savePlaylists();
                        card.click(); // re-render
                    };
                    vCard.style.position = "relative";
                    vCard.appendChild(removeBtn);
                    
                    fragment.appendChild(vCard);
                });
                videoGrid.appendChild(fragment);
            }
        });
        
        grid.appendChild(card);
    });
}

function showPlaylistModal(videoOrVideos) {
    const modal = document.getElementById("playlist-modal");
    const list = document.getElementById("playlist-modal-list");
    const input = document.getElementById("input-new-playlist");
    const createBtn = document.getElementById("btn-submit-new-playlist");
    const closeBtn = document.getElementById("btn-close-playlist-modal");
    
    modal.classList.remove("hidden");
    input.value = "";
    
    // Support passing either a single video object or an array of videos (like queue)
    const videos = Array.isArray(videoOrVideos) ? videoOrVideos : (videoOrVideos ? [videoOrVideos] : []);
    
    function renderList() {
        list.innerHTML = "";
        const playlists = Object.values(state.playlists);
        if (playlists.length === 0) {
            list.innerHTML = `<p style="color: var(--text-muted); font-size: 0.9rem;">No existing playlists.</p>`;
        } else {
            playlists.forEach(pl => {
                const btn = document.createElement("button");
                // Show the playlist's cover and size here too — picking a
                // destination out of a column of identical name-only buttons
                // meant remembering what was in each one.
                btn.className = "playlist-row";
                const first = (pl.videos || []).filter(Boolean)[0];
                const count = (pl.videos || []).length;
                btn.innerHTML = `
                    <span class="playlist-row-thumb">${first
                        ? `<img src="https://i.ytimg.com/vi/${first.id}/default.jpg" alt="" loading="lazy" decoding="async">`
                        : ""}</span>
                    <span class="playlist-row-text">
                        <span class="playlist-row-name">${escapeHTML(pl.name)}</span>
                        <span class="playlist-row-count">${count} ${count === 1 ? "video" : "videos"}</span>
                    </span>
                    <span class="playlist-row-add">+</span>
                `;
                btn.onclick = () => {
                    if (videos.length > 0) {
                        let addedCount = 0;
                        videos.forEach(video => {
                            if (!pl.videos.find(v => v.id === video.id)) {
                                pl.videos.push(video);
                                addedCount++;
                            }
                        });
                        savePlaylists();
                        if (addedCount > 0) {
                            showToast(`Added ${addedCount} video(s) to ${pl.name}`, "success");
                        } else {
                            showToast(`Videos already in ${pl.name}`, "info");
                        }
                    }
                    modal.classList.add("hidden");
                    if (state.currentView === "playlists") renderPlaylistsView();
                };
                list.appendChild(btn);
            });
        }
    }
    
    renderList();
    
    createBtn.onclick = () => {
        const name = input.value.trim();
        if (!name) return;
        const id = "pl_" + Date.now() + "_" + Math.floor(Math.random()*1000);
        const newPl = { id, name, createdAt: Date.now(), videos: [] };
        if (videos.length > 0) {
            newPl.videos.push(...videos);
        }
        state.playlists[id] = newPl;
        savePlaylists();
        showToast(videos.length > 0 ? `Created ${name} and added video(s)` : `Created ${name}`, "success");
        modal.classList.add("hidden");
        if (state.currentView === "playlists") renderPlaylistsView();
    };
    
    closeBtn.onclick = () => modal.classList.add("hidden");
}

function renderLikedVideosView() {
    const introEl = document.getElementById("liked-videos-intro");
    const likedCount = state.likedVideos ? state.likedVideos.length : 0;
    if (introEl) {
        introEl.textContent = `Videos you have liked (${likedCount})`;
    }

    const grid = document.getElementById("liked-videos-grid");
    if (!grid) return;
    grid.innerHTML = "";
    
    if (!state.likedVideos || state.likedVideos.length === 0) {
        grid.innerHTML = `<div class="empty-state" style="grid-column: 1/-1;"><h3>No Liked Videos</h3><p>Videos you like will appear here.</p></div>`;
        return;
    }
    
    const fragment = document.createDocumentFragment();
    state.likedVideos.forEach(video => {
        if (!video) return;
        const vCard = createVideoCard(video);
        
        // Add a small unlike button overlay inside thumbnail actions
        const unlikeBtn = document.createElement("button");
        unlikeBtn.className = "thumbnail-action-btn unlike-card-btn";
        unlikeBtn.title = "Remove from Liked Videos";
        unlikeBtn.innerHTML = `
            <svg class="icon-svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="width: 14px; height: 14px;">
                <polyline points="3 6 5 6 21 6"></polyline>
                <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path>
            </svg>
        `;
        unlikeBtn.onclick = (ev) => {
            ev.stopPropagation();
            
            // Add card fade-out class for animation
            vCard.classList.add("card-fade-out");
            
            vCard.addEventListener("animationend", () => {
                // Revert ontology graph impact
                if (state.ontologyGraph) {
                    graphProcessRating(state.ontologyGraph, {
                        ...video,
                        matchedTopics: video._matchedTopics || video.matchedTopics || []
                    }, -1);
                    saveOntologyGraph();
                }

                state.likedVideos = state.likedVideos.filter(v => v.id !== video.id);
                delete state.videoRatings[video.id];
                saveLikedVideos();
                saveVideoRatings();
                renderLikedVideosView(); // re-render
            }, { once: true });
        };
        
        const actionsContainer = vCard.querySelector(".thumbnail-actions");
        if (actionsContainer) {
            actionsContainer.appendChild(unlikeBtn);
        } else {
            unlikeBtn.style.position = "absolute";
            unlikeBtn.style.top = "5px";
            unlikeBtn.style.right = "5px";
            unlikeBtn.style.zIndex = "10";
            vCard.appendChild(unlikeBtn);
        }
        
        fragment.appendChild(vCard);
    });

    // Re-apply filter if search query exists
    const inputFilterLiked = document.getElementById("input-filter-liked");
    if (inputFilterLiked && inputFilterLiked.value.trim()) {
        const query = inputFilterLiked.value.trim().toLowerCase();
        const cards = fragment.querySelectorAll(".video-card");
        cards.forEach(card => {
            const title = (card.querySelector(".video-title")?.textContent || "").toLowerCase();
            const channel = (card.querySelector(".channel-link")?.textContent || "").toLowerCase();
            if (!title.includes(query) && !channel.includes(query)) {
                card.classList.add("hidden");
            }
        });
    }
    
    grid.appendChild(fragment);
}

// ── Session Tracking & Reconciliation (Phase 2) ─────────────
window.logYouTubeLaunch = function(videoId) {
    debug(`[Session Tracking] Launched video ${videoId} to YouTube`);
    state.launchedVideoId = videoId;
    state.launchTimestamp = Date.now();
};

window.addEventListener('focus', () => {
    if (state.launchedVideoId && state.launchTimestamp) {
        const timeAway = Date.now() - state.launchTimestamp;
        // If they were away for more than 10 seconds, ask about the video
        if (timeAway > 10000) {
            const vId = state.launchedVideoId;
            setTimeout(() => {
                showReconciliationPrompt(vId);
            }, 500);
        }
        // Clear state so we don't prompt again for this launch
        state.launchedVideoId = null;
        state.launchTimestamp = null;
    }
});

function showReconciliationPrompt(videoId) {
    // Look up the video from cache if possible
    const cachedVideo = findCachedVideo(videoId);
    const videoTitle = cachedVideo ? `"${cachedVideo.title}"` : "the video";

    // Only show if the inline player is still open for THIS video
    const inlinePlayer = document.getElementById("inline-player");
    if (!inlinePlayer || inlinePlayer.classList.contains("hidden") || state.currentlyPlayingId !== videoId) {
        return;
    }

    // Remove existing banner if any
    const existing = inlinePlayer.querySelector(".reconciliation-banner");
    if (existing) existing.remove();

    // Create a banner inside the inline player
    const banner = document.createElement("div");
    banner.className = "reconciliation-banner";
    banner.style.cssText = "background: var(--accent-subtle); border: 1px solid var(--accent); padding: 1rem; border-radius: var(--radius-lg); margin: 1rem 2rem; display: flex; justify-content: space-between; align-items: center; animation: fadeIn 0.3s ease;";
    banner.innerHTML = `
        <div>
            <h4 style="margin: 0 0 0.25rem 0; color: var(--accent);">Welcome back!</h4>
            <p style="margin: 0; font-size: 0.9rem; color: var(--text-primary);">Did you finish watching ${escapeHTML(videoTitle)} on YouTube?</p>
        </div>
        <div style="display: flex; gap: 0.5rem;">
            <button class="btn btn-primary btn-sm btn-mark-watched" style="padding: 0.4rem 0.8rem;">${icon("check")} Mark Watched</button>
            <button class="btn btn-secondary btn-sm btn-dismiss" style="padding: 0.4rem 0.8rem;">Dismiss</button>
        </div>
    `;

    banner.querySelector(".btn-mark-watched").onclick = () => {
        markVideoWatched(videoId);
        showToast("Marked as watched in Wallgarden", "success");
        banner.remove();
    };

    banner.querySelector(".btn-dismiss").onclick = () => {
        banner.remove();
    };

    // Insert after the player main area
    const playerInner = inlinePlayer.querySelector(".inline-player-main");
    if (playerInner) {
        playerInner.appendChild(banner);
    }
}

function markVideoWatched(videoId) {
    if (!state.watchedHistory) state.watchedHistory = {};
    state.watchedHistory[videoId] = Date.now();
    localStorage.setItem("wallgarden_watched", JSON.stringify(state.watchedHistory));
}

/** The subscription-cache copy of a video, or null. */
function findCachedVideo(videoId) {
    if (state.cache && state.cache.videos) {
        for (const channelId in state.cache.videos) {
            const v = state.cache.videos[channelId].find(vid => vid.id === videoId);
            if (v) return v;
        }
    }
    return null;
}

// ── Extension Sync Listener (Phase 4) ─────────────
function findVideoById(videoId) {
    if (!videoId) return null;
    
    // 1. Search in cache
    const cachedVideo = findCachedVideo(videoId);
    if (cachedVideo) return cachedVideo;
    
    // 2. Search in smartFeedVideos
    if (state.smartFeedVideos) {
        const v = state.smartFeedVideos.find(vid => vid.id === videoId);
        if (v) return v;
    }
    
    // 3. Search in sessionTopicSearchCache
    if (sessionTopicSearchCache) {
        for (const query in sessionTopicSearchCache) {
            const videos = sessionTopicSearchCache[query];
            if (Array.isArray(videos)) {
                const v = videos.find(vid => vid.id === videoId);
                if (v) return v;
            }
        }
    }
    
    // 4. Search in queue
    if (state.queue) {
        const v = state.queue.find(vid => vid.id === videoId);
        if (v) return v;
    }
    
    // 5. Search in likedVideos
    if (state.likedVideos) {
        const v = state.likedVideos.find(vid => vid.id === videoId);
        if (v) return v;
    }
    
    return null;
}

// Placeholder video for a synced action on a video this browser has never seen.
function syncedVideoStub(payload, defaultTitle, description) {
    return {
        id: payload.videoId,
        title: payload.title || defaultTitle,
        channelName: payload.channelName || "YouTube Curation",
        channelId: payload.channelId || "",
        published: Date.now(),
        thumbnailUrl: `https://i.ytimg.com/vi/${payload.videoId}/hqdefault.jpg`,
        description,
        duration: payload.duration || 0,
        viewCount: payload.viewCount || 0
    };
}

function recordPositiveGraphRating(video) {
    if (state.ontologyGraph) {
        graphProcessRating(state.ontologyGraph, {
            ...video,
            matchedTopics: video.matchedTopics || []
        }, 1);
        saveOntologyGraph();
    }
}

/** Append to the watchlist queue unless already there; true when added. */
function enqueueIfAbsent(video) {
    if (state.queue.some(v => v.id === video.id)) return false;
    state.queue.push(video);
    saveQueue();
    renderQueueUI();
    return true;
}

function persistAndRerenderSyncedRating(includeLikedVideos) {
    saveVideoRatings();
    if (includeLikedVideos) saveLikedVideos();
    renderFeed();
    if (state.currentView === "liked-videos") {
        renderLikedVideosView();
    }
}

function handleExtensionSyncEvent(payload) {
    if (!payload || !payload.action) return;

    if (payload.action === 'FYP_AVOID_BATCH') {
        if (!state.avoidedVideos) state.avoidedVideos = {};
        const items = Array.isArray(payload.items) ? payload.items : [];
        let added = false;
        items.forEach(item => {
            if (item && item.videoId) {
                state.avoidedVideos[item.videoId] = {
                    t: item.t || Date.now(),
                    title: item.title || "",
                    channelName: item.channelName || "",
                    reason: "fyp_unclicked"
                };
                added = true;
            }
        });
        if (added) {
            saveAvoidedVideos();
            if (state.smartFeedVideos) {
                state.smartFeedVideos = state.smartFeedVideos.filter(v => !state.avoidedVideos[v.id]);
            }
            if (state.smartFeedSuggestionPool) {
                state.smartFeedSuggestionPool = state.smartFeedSuggestionPool.filter(v => !state.avoidedVideos[v.id]);
            }
        }
        return;
    }

    if (payload.action === 'NOT_INTERESTED') {
        if (!payload.videoId) return;
        if (!state.avoidedVideos) state.avoidedVideos = {};
        state.avoidedVideos[payload.videoId] = {
            t: payload.syncedAt || Date.now(),
            channelName: payload.channelName || "",
            reason: "not_interested"
        };
        saveAvoidedVideos();

        if (!state.videoRatings) state.videoRatings = {};
        state.videoRatings[payload.videoId] = -5;
        if (state.likedVideos) {
            state.likedVideos = state.likedVideos.filter(v => v.id !== payload.videoId);
        }

        if (state.ontologyGraph) {
            graphProcessRating(state.ontologyGraph, { id: payload.videoId, channelName: payload.channelName }, -1);
            saveOntologyGraph();
        }

        saveVideoRatings();
        if (typeof saveLikedVideos === "function") saveLikedVideos();

        if (state.smartFeedVideos) {
            state.smartFeedVideos = state.smartFeedVideos.filter(v => v.id !== payload.videoId);
        }
        if (state.smartFeedSuggestionPool) {
            state.smartFeedSuggestionPool = state.smartFeedSuggestionPool.filter(v => !state.avoidedVideos[v.id]);
        }

        if (typeof renderFeed === "function" && state.currentView === "smart-feed") {
            renderFeed();
        }
        if (typeof showToast === "function") {
            showToast("Video marked Not Interested (synced)", "info");
        }
        return;
    }

    if (payload.action === 'BLOCK_CHANNEL') {
        if (payload.channelName) {
            const lc = payload.channelName.toLowerCase();
            if (!state.blockedChannels.some(bc => (bc.name || "").toLowerCase() === lc)) {
                state.blockedChannels.push({ name: payload.channelName, id: payload.channelId || "" });
                saveBlocked();
                recordChannelNegative(payload.channelName, payload.channelId || "", "block", payload.title ? [payload.title] : []);
                if (typeof renderFeed === "function") renderFeed();
                if (typeof showToast === "function") {
                    showToast(`Blocked channel ${payload.channelName} (synced)`, "info");
                }
            }
        }
        return;
    }

    if (!payload.videoId) return;

    debug("[Wallgarden Sync] Received extension event:", payload);

    if (payload.action === 'LIKE') {
        state.videoRatings[payload.videoId] = 5;
        
        // Full video metadata when known, else a stub from the payload.
        const likedVideo = findVideoById(payload.videoId) ||
            syncedVideoStub(payload, "Liked Video (Synced)", payload.description || "Synced from YouTube Likes.");
        if (!state.likedVideos.some(v => v.id === likedVideo.id)) {
            state.likedVideos.push(likedVideo);
        }

        recordPositiveGraphRating(likedVideo);
        persistAndRerenderSyncedRating(true);
        
        showToast("Synced Like from YouTube", "success");
        if (state.currentlyPlayingId === payload.videoId) {
            const likeBtn = document.querySelector(".sidebar-btn-like");
            const dislikeBtn = document.querySelector(".sidebar-btn-dislike");
            if (likeBtn) likeBtn.classList.add("active");
            if (dislikeBtn) dislikeBtn.classList.remove("active");
        }
    } else if (payload.action === 'UNLIKE') {
        delete state.videoRatings[payload.videoId];
        state.likedVideos = state.likedVideos.filter(v => v.id !== payload.videoId);
        
        if (state.ontologyGraph) {
            graphProcessRating(state.ontologyGraph, { id: payload.videoId }, -1); // Reverse like
            saveOntologyGraph();
        }
        
        persistAndRerenderSyncedRating(true);
        
        showToast("Removed Like synced from YouTube", "info");
        if (state.currentlyPlayingId === payload.videoId) {
            const likeBtn = document.querySelector(".sidebar-btn-like");
            if (likeBtn) likeBtn.classList.remove("active");
        }
    } else if (payload.action === 'DISLIKE') {
        state.videoRatings[payload.videoId] = -5;
        state.likedVideos = state.likedVideos.filter(v => v.id !== payload.videoId);

        if (state.ontologyGraph) {
            graphProcessRating(state.ontologyGraph, { id: payload.videoId }, -1);
            saveOntologyGraph();
        }
        
        persistAndRerenderSyncedRating(true);
        
        showToast("Synced Dislike from YouTube", "info");
        if (state.currentlyPlayingId === payload.videoId) {
            const likeBtn = document.querySelector(".sidebar-btn-like");
            const dislikeBtn = document.querySelector(".sidebar-btn-dislike");
            if (likeBtn) likeBtn.classList.remove("active");
            if (dislikeBtn) dislikeBtn.classList.add("active");
        }
    } else if (payload.action === 'UNDISLIKE') {
        delete state.videoRatings[payload.videoId];
        
        if (state.ontologyGraph) {
            graphProcessRating(state.ontologyGraph, { id: payload.videoId }, 1); // Reverse dislike
            saveOntologyGraph();
        }
        
        persistAndRerenderSyncedRating(false);
        
        showToast("Removed Dislike synced from YouTube", "info");
        if (state.currentlyPlayingId === payload.videoId) {
            const dislikeBtn = document.querySelector(".sidebar-btn-dislike");
            if (dislikeBtn) dislikeBtn.classList.remove("active");
        }
    } else if (payload.action === 'WATCHED') {
        markVideoWatched(payload.videoId);
        showToast("Synced Watch Completion from YouTube", "success");
    } else if (payload.action === 'WATCHLIST_ADD' || payload.action === 'PLAYLIST_SAVE') {
        // User saved a video to Watch Later / a playlist on YouTube —
        // mirror it into the wallgarden queue and treat it as a positive
        // taste signal for the ontology graph.
        const video = findVideoById(payload.videoId) ||
            syncedVideoStub(payload, "Saved Video (Synced)", payload.playlistName
                ? `Synced from YouTube playlist "${payload.playlistName}".`
                : "Synced from YouTube Watch Later.");

        const alreadyQueued = !enqueueIfAbsent(video);
        recordPositiveGraphRating(video);

        const label = payload.action === 'WATCHLIST_ADD'
            ? "⏳ Synced Watch Later from YouTube"
            : `Synced save to "${payload.playlistName || 'playlist'}" from YouTube`;
        showToast(alreadyQueued ? "Already in Watchlist (synced)" : label, alreadyQueued ? "info" : "success");
    } else if (payload.action === 'WATCHLIST_REMOVE') {
        const before = state.queue.length;
        state.queue = state.queue.filter(v => v.id !== payload.videoId);
        if (state.queue.length !== before) {
            saveQueue();
            renderQueueUI();
            showToast("Removed from Watchlist (synced from YouTube)", "info");
        }
    } else if (payload.action === 'WALLGARDEN_SAVE') {
        // Explicit save from the extension's on-page "Save to Wallgarden"
        // button. Routes into a specific playlist when one was chosen from the
        // picker, otherwise into the watchlist/queue.
        const video = findVideoById(payload.videoId) ||
            syncedVideoStub(payload, "Saved Video (Synced)", payload.playlistName
                ? `Saved from YouTube to "${payload.playlistName}".`
                : "Saved from YouTube via Wallgarden button.");

        const targetPlaylist = payload.playlistId ? state.playlists[payload.playlistId] : null;
        if (targetPlaylist) {
            if (!targetPlaylist.videos) targetPlaylist.videos = [];
            const already = targetPlaylist.videos.some(v => v && v.id === video.id);
            if (!already) {
                targetPlaylist.videos.push(video);
                savePlaylists();
                if (state.currentView === "playlists") renderPlaylistsView();
            }
            showToast(already
                ? `Already in "${targetPlaylist.name}"`
                : `🌿 Saved to "${targetPlaylist.name}" from YouTube`, already ? "info" : "success");
        } else {
            const already = !enqueueIfAbsent(video);
            showToast(already
                ? "Already in Watchlist"
                : "🌿 Saved to Watchlist from YouTube", already ? "info" : "success");
        }

        recordPositiveGraphRating(video);
    }
}

window.addEventListener("message", (event) => {
    // Make sure we only accept messages from our own domain/content script
    if (event.source !== window || !event.data || event.data.type !== 'WG_EXT_SYNC') return;
    handleExtensionSyncEvent(event.data.data);
});

// ── Ontology Graph Rendering (lazy-loads ontologyRenderer.js on demand) ──
let _ontologyRendererLoadPromise = null;
function ensureOntologyRendererLoaded() {
    if (typeof OntologyGraphCanvas === "function") return Promise.resolve();
    if (_ontologyRendererLoadPromise) return _ontologyRendererLoadPromise;
    _ontologyRendererLoadPromise = new Promise((resolve, reject) => {
        if (typeof document === "undefined" || !document.head) {
            reject(new Error("document unavailable"));
            return;
        }
        const ver = (document.documentElement && document.documentElement.getAttribute("data-asset-version")) || "";
        const script = document.createElement("script");
        script.src = ver ? `ontologyRenderer.js?v=${encodeURIComponent(ver)}` : "ontologyRenderer.js";
        script.onload = () => resolve();
        script.onerror = (err) => {
            _ontologyRendererLoadPromise = null;
            reject(err);
        };
        document.head.appendChild(script);
    });
    return _ontologyRendererLoadPromise;
}

function renderOntologyView() {
    const container = document.getElementById('ontology-graph-container');
    const statsEl = document.getElementById('ontology-stats');
    if (!container || !state.ontologyGraph) return;

    if (typeof OntologyGraphCanvas !== "function") {
        ensureOntologyRendererLoaded()
            .then(() => renderOntologyView())
            .catch(err => console.warn("[Ontology] Failed to load renderer:", err));
        return;
    }

    const gNodes = state.ontologyGraph.nodes || {};
    const gEdges = state.ontologyGraph.edges || {};

    const nodeCount = Object.keys(gNodes).length;
    const edgeCount = Object.keys(gEdges).length;

    if (statsEl) {
        statsEl.innerHTML = `Nodes: <strong>${nodeCount}</strong> | Edges: <strong>${edgeCount}</strong> | Last Pruned: <em>${state.ontologyGraph.lastPruned ? new Date(state.ontologyGraph.lastPruned).toLocaleString() : 'Never'}</em>`;
    }

    const weightSelect = document.getElementById("graph-filter-weight");
    const minEdgeWeight = weightSelect ? parseInt(weightSelect.value, 10) : 0;

    const nodesArr = Object.values(gNodes);
    const edgesArr = Object.values(gEdges).filter(e => e.weight >= minEdgeWeight);

    if (!window.ontologyCanvas) {
        window.ontologyCanvas = new OntologyGraphCanvas(container, function(node) {
            const detailEl = document.getElementById("ontology-node-detail");
            if (node) {
                if (detailEl) {
                    detailEl.style.display = "block";
                    detailEl.innerHTML = `
                        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom: 0.5rem;">
                            <h4 style="margin:0; font-size:1rem;">${escapeHTML(node.label || node.id)}</h4>
                            <span style="font-size:0.75rem; background:var(--card-bg); padding:2px 6px; border-radius:4px; border:1px solid var(--card-border);">${node.type || 'default'}</span>
                        </div>
                        <div style="font-size:0.85rem; color:var(--text-secondary); display:grid; grid-template-columns: 1fr 1fr; gap: 0.5rem;">
                            <div>Weight: <strong style="${(node.weight || 0) > 0 ? 'color:var(--success)' : 'color:var(--danger)'}">${(node.weight || 0).toFixed(2)}</strong></div>
                            <div>Total Hits: <strong>${node.hitCount || node.hits || 0}</strong></div>
                            <div>Last Updated: <strong>${new Date(node.lastUpdated || node.lastSeen || node.createdAt || Date.now()).toLocaleDateString()}</strong></div>
                        </div>
                        <button class="btn btn-sm btn-danger" style="margin-top:0.75rem; width:100%;" onclick="deleteNodeFromGraph('${node.id}')">Delete Node</button>
                    `;
                }
            } else {
                if (detailEl) detailEl.style.display = "none";
            }
        });
        window.ontologyCanvas.setData(nodesArr, edgesArr);
    } else {
        window.ontologyCanvas.updateData(nodesArr, edgesArr);
    }
}

// Global helper for the delete button
window.deleteNodeFromGraph = function(nodeId) {
    if (!confirm("Are you sure you want to delete this node from the knowledge graph?")) return;
    delete state.ontologyGraph.nodes[nodeId];
    // Clean up orphan edges
    for (const [eId, e] of Object.entries(state.ontologyGraph.edges)) {
        if (e.source === nodeId || e.target === nodeId) {
            delete state.ontologyGraph.edges[eId];
        }
    }
    saveOntologyGraph();
    renderOntologyView(); // Refresh
};
