// ============================================================
//  Wallgarden Ontology Engine (v2)
//  Three-signal knowledge graph with smart pruning & spreading
//
//  Graph model (persisted in localStorage via getProfileKey("ontology_graph"):
//  wallgarden_default_ontology_graph or wallgarden_<profile>_ontology_graph):
//    nodes[id] = { id, label, type, weight, hitCount, createdAt, lastSeen }
//      type "Topic"          — normalized lowercase topic phrase (from a
//                              video's discoveryTopic / matchedTopics, except
//                              audit markers in NON_TOPIC_MARKERS)
//      type "Channel"        — keyed by node_<channelId>; label holds the
//                              lowercase human channel name (feed auto-block
//                              matches on that label)
//      type "ContentPattern" — heuristic markers all-caps / punctuation /
//                              viral-spam detected by getScoreAndMatches()
//    edges[id] = { id, source, target, type, weight, description, timestamps }
//      CO_LIKED / CO_DISLIKED — pairwise between all nodes involved in a
//                              rated video (strong signal)
//      CO_VIEWED              — pairwise between topics + channel after a
//                              card stayed in the viewport (weak signal)
//      SIMILAR_TO             — Channel↔Channel edge rebuilt on tab open when
//                              they share >= MIN_SHARED_TOPICS_FOR_SIMILARITY
//                              Topic neighbors (idempotent strength)
//
//  Feed bridges (app.js):
//    getScoreAndMatches() -> graphScoreVideo() adds node-weight bonus
//    initSmartFeed()      -> graphGetRelatedForDiscovery() injects up to 2
//                            CO_LIKED neighbor topics (burn filter applied)
//    channel sync         -> graphGetDislikedChannels(graph, -6) auto-blocks
//    burn / dislike       -> graphUpsertNode(-8) + graphPropagateNegative()
//    tab open / force prune -> graphSmartPrune(), graphBuildChannelSimilarity()
// ============================================================

// ── Lifecycle Classification ─────────────────────────────────
const PERMANENT_NODE_TYPES = new Set(["Channel"]);

// ── Pruning Constants ────────────────────────────────────────
const CO_VIEWED_DECAY_DAYS = 14;       // CO_VIEWED edges decay after 14 days
const CO_LIKED_DECAY_DAYS = 30;        // CO_LIKED/CO_DISLIKED edges decay after 30 days
const DECAY_RATE = 0.05;               // 5% weight loss per prune cycle
const EDGE_KILL_THRESHOLD = 0.1;       // Edges with |weight| below this are deleted
const NODE_KILL_THRESHOLD = -6;        // Ephemeral nodes below this weight are deleted
const GRAPH_MAX_NODES = 2000;          // Hard cap (down from 10K — localStorage safe)
const GRAPH_MAX_EDGES = 5000;          // Hard cap (down from 20K)

// ── Rating-to-prune scheduling ───────────────────────────────
const RATINGS_PER_PRUNE = 10;
let _ratingsSincePrune = 0;

// ── Negative Propagation ─────────────────────────────────────
const PROPAGATION_FACTOR = 0.5;        // Neighbors lose edge_weight × 0.5

// ── Channel Similarity ───────────────────────────────────────
const MIN_SHARED_TOPICS_FOR_SIMILARITY = 3;

// ── Score-marker strings that are NOT topics ─────────────────
// getScoreAndMatches pushes these into matchedTopics as audit markers;
// none of them may become Topic nodes. ("vintage" used to leak through.)
// The first three are ContentPattern nodes when produced by a rating.
const CONTENT_PATTERN_MARKERS = new Set(["all-caps", "punctuation", "viral-spam"]);
const NON_TOPIC_MARKERS = new Set([
    ...CONTENT_PATTERN_MARKERS, "vintage",
    "liked-channel", "user-liked", "user-disliked"
]);
function isTopicLabel(label) {
    if (typeof label !== "string") return false;
    const normalized = normalizeTopicLabel(label);
    return normalized.length > 0
        && !NON_TOPIC_MARKERS.has(normalized) && !normalized.startsWith("disliked:");
}

// ── Helpers ─────────────────────────────────────────────────

function shortHashHex(text) {
    let h = 2166136261;
    for (let i = 0; i < text.length; i++) {
        h ^= text.charCodeAt(i);
        h = Math.imul(h, 16777619);
    }
    return (h >>> 0).toString(16).padStart(8, "0");
}

function makeNodeId(label) {
    const raw = String(label == null ? "" : label).trim().toLowerCase();
    const underscored = raw.replace(/\s+/g, "_");
    const cleaned = underscored.replace(/[^\p{L}\p{N}_]/gu, "");
    if (cleaned.length > 0 && cleaned === underscored) {
        return "node_" + cleaned;
    }
    const suffix = shortHashHex(raw);
    return cleaned.length > 0 ? `node_${cleaned}_${suffix}` : `node_${suffix}`;
}

function canonicalEdgeEndpoints(sourceId, targetId) {
    return sourceId <= targetId ? [sourceId, targetId] : [targetId, sourceId];
}

function makeEdgeId(sourceId, targetId) {
    const [s, t] = canonicalEdgeEndpoints(sourceId, targetId);
    return "edge_" + s + "__" + t;
}

function normalizeTopicLabel(label) {
    return typeof label === "string" ? label.trim().toLowerCase() : "";
}

// Normalized, deduped topic labels for one video. Shared by rating, watch and
// scoring so discoveryTopic + matchedTopics behave identically in all three.
function collectVideoTopicLabels(video) {
    const labels = [];
    const seen = new Set();
    const addLabel = raw => {
        if (!isTopicLabel(raw)) return;
        const normalized = normalizeTopicLabel(raw);
        if (!normalized || seen.has(normalized)) return;
        seen.add(normalized);
        labels.push(normalized);
    };
    if (video.discoveryTopic) addLabel(video.discoveryTopic);
    (video.matchedTopics || []).forEach(addLabel);
    return labels;
}

// ── Node CRUD ────────────────────────────────────────────────

function graphUpsertNode(graph, label, type, weightDelta) {
    const cleanLabel = String(label == null ? "" : label).trim().toLowerCase();
    const id = makeNodeId(cleanLabel);
    if (!graph.nodes[id]) {
        graph.nodes[id] = {
            id, label: cleanLabel, type,
            weight: 0, hitCount: 0,
            createdAt: Date.now(), lastSeen: Date.now()
        };
    }
    graph.nodes[id].weight += weightDelta;
    graph.nodes[id].hitCount += 1;
    graph.nodes[id].lastSeen = Date.now();
    return id;
}

function graphDeleteNode(graph, nodeId) {
    delete graph.nodes[nodeId];
    // Cascade: remove all edges referencing this node
    Object.keys(graph.edges).forEach(edgeId => {
        const edge = graph.edges[edgeId];
        if (edge.source === nodeId || edge.target === nodeId) {
            delete graph.edges[edgeId];
        }
    });
    // Remove from clusters
    if (graph.clusters) {
        Object.values(graph.clusters).forEach(members => {
            const memberIndex = members.indexOf(nodeId);
            if (memberIndex > -1) members.splice(memberIndex, 1);
        });
    }
}

// ── Edge CRUD ────────────────────────────────────────────────

const RATING_EDGE_TYPES = new Set(["CO_LIKED", "CO_DISLIKED"]);

function mergeEdgeIntoCanonical(graph, edge, sourceId, targetId, canonicalId) {
    if (!graph.edges[canonicalId]) {
        graph.edges[canonicalId] = {
            ...edge,
            id: canonicalId,
            source: sourceId,
            target: targetId
        };
        return;
    }
    const target = graph.edges[canonicalId];
    target.source = sourceId;
    target.target = targetId;
    target.weight = (target.weight || 0) + (edge.weight || 0);
    target.lastUpdated = Math.max(target.lastUpdated || 0, edge.lastUpdated || 0);
    if (RATING_EDGE_TYPES.has(target.type) || RATING_EDGE_TYPES.has(edge.type)) {
        target.type = target.weight >= 0 ? "CO_LIKED" : "CO_DISLIKED";
    } else if (target.type === "CO_VIEWED" && edge.type && edge.type !== "CO_VIEWED") {
        target.type = edge.type;
    }
}

function mergeLegacyReverseEdge(graph, sourceId, targetId, canonicalId) {
    const legacyId = "edge_" + targetId + "__" + sourceId;
    if (legacyId === canonicalId || !graph.edges[legacyId]) return;
    const legacy = graph.edges[legacyId];
    delete graph.edges[legacyId];
    mergeEdgeIntoCanonical(graph, legacy, sourceId, targetId, canonicalId);
}

function normalizeGraphEdges(graph) {
    Object.keys(graph.edges).forEach(edgeKey => {
        const edge = graph.edges[edgeKey];
        if (!edge) return;
        if (edge.source === edge.target) {
            delete graph.edges[edgeKey];
            return;
        }
        const [s, t] = canonicalEdgeEndpoints(edge.source, edge.target);
        const canonicalId = "edge_" + s + "__" + t;
        if (edgeKey === canonicalId) {
            edge.source = s;
            edge.target = t;
            return;
        }
        delete graph.edges[edgeKey];
        mergeEdgeIntoCanonical(graph, edge, s, t, canonicalId);
    });
}

function buildLegacyChannelMap(knownChannelIds) {
    const legacyMap = new Map();
    if (!knownChannelIds) return legacyMap;
    for (const raw of knownChannelIds) {
        if (typeof raw !== "string") continue;
        const trimmed = raw.trim();
        if (!trimmed) continue;
        const legacyKey = "node_" + trimmed.toLowerCase().replace(/\s+/g, "_").replace(/[^a-z0-9_]/g, "");
        if (!legacyMap.has(legacyKey)) legacyMap.set(legacyKey, trimmed);
    }
    return legacyMap;
}

function targetNodeIdForMigration(key, node, legacyChannelMap) {
    if (!node || typeof node !== "object") return { targetId: key, rawChannelId: null };
    if (node.type === "Channel") {
        const rawChannelId = node.channelId || legacyChannelMap.get(key) || null;
        if (rawChannelId) return { targetId: makeNodeId(rawChannelId), rawChannelId };
        if (key.startsWith("node_")) {
            const raw = key.slice(5);
            const canonical = makeNodeId(raw);
            return { targetId: canonical === key ? key : canonical, rawChannelId: null };
        }
        return { targetId: key, rawChannelId: null };
    }
    if (node.label != null && String(node.label).trim() !== "") {
        return { targetId: makeNodeId(node.label), rawChannelId: null };
    }
    return { targetId: key, rawChannelId: null };
}

function mergeMigratedNode(nextNodes, targetId, node, rawChannelId) {
    if (!nextNodes[targetId]) {
        nextNodes[targetId] = { ...node, id: targetId };
        if (rawChannelId) nextNodes[targetId].channelId = rawChannelId;
        return false;
    }
    const dest = nextNodes[targetId];
    dest.weight = (dest.weight || 0) + (node.weight || 0);
    dest.hitCount = (dest.hitCount || 0) + (node.hitCount || 0);
    if (rawChannelId && !dest.channelId) dest.channelId = rawChannelId;
    const cA = typeof dest.createdAt === "number" ? dest.createdAt : Infinity;
    const cB = typeof node.createdAt === "number" ? node.createdAt : Infinity;
    dest.createdAt = isFinite(Math.min(cA, cB)) ? Math.min(cA, cB) : Date.now();
    dest.lastSeen = Math.max(dest.lastSeen || 0, node.lastSeen || 0);
    return true;
}

function remapMigratedEdgesAndClusters(graph, idRemap) {
    if (graph.edges && typeof graph.edges === "object") {
        Object.values(graph.edges).forEach(edge => {
            if (!edge) return;
            edge.source = idRemap[edge.source] || edge.source;
            edge.target = idRemap[edge.target] || edge.target;
        });
        normalizeGraphEdges(graph);
    }
    if (graph.clusters && typeof graph.clusters === "object") {
        Object.keys(graph.clusters).forEach(clusterId => {
            const members = graph.clusters[clusterId];
            if (Array.isArray(members)) {
                graph.clusters[clusterId] = [...new Set(members.map(id => idRemap[id] || id))];
            }
        });
    }
}

// Rekeys legacy nodes whose canonical v3 node ID differs from their stored key,
// merges collisions, and rewrites incident edges & cluster references.
function graphMigrateNodeIds(graph, knownChannelIds) {
    if (!graph || !graph.nodes || typeof graph.nodes !== "object") return false;
    const legacyChannelMap = buildLegacyChannelMap(knownChannelIds);
    const idRemap = {};
    const nextNodes = {};
    let modified = false;

    Object.entries(graph.nodes).forEach(([key, node]) => {
        if (!node || typeof node !== "object") return;
        const { targetId, rawChannelId } = targetNodeIdForMigration(key, node, legacyChannelMap);
        idRemap[key] = targetId;
        if (node.id && node.id !== key) idRemap[node.id] = targetId;
        if (targetId !== key || node.id !== targetId || (rawChannelId && node.channelId !== rawChannelId)) {
            modified = true;
        }
        if (mergeMigratedNode(nextNodes, targetId, node, rawChannelId)) {
            modified = true;
        }
    });

    if (!modified) return false;
    graph.nodes = nextNodes;
    remapMigratedEdgesAndClusters(graph, idRemap);
    return true;
}

function graphUpsertEdge(graph, sourceId, targetId, type, weightDelta, descriptionFn) {
    if (sourceId === targetId) return null; // never create self-loops
    const [s, t] = canonicalEdgeEndpoints(sourceId, targetId);
    const id = "edge_" + s + "__" + t;
    mergeLegacyReverseEdge(graph, s, t, id);
    if (!graph.edges[id]) {
        graph.edges[id] = {
            id, source: s, target: t,
            type, weight: 0,
            description: "",
            createdAt: Date.now(), lastUpdated: Date.now()
        };
    }
    const edge = graph.edges[id];
    edge.source = s;
    edge.target = t;
    edge.weight += weightDelta;
    // Rating edges derive their sign from cumulative weight so a net-positive
    // pair is not flipped to CO_DISLIKED and a watch never downgrades a rating.
    if (type === "CO_LIKED" || type === "CO_DISLIKED") {
        edge.type = edge.weight >= 0 ? "CO_LIKED" : "CO_DISLIKED";
    } else if (type !== "CO_VIEWED" && edge.type !== type) {
        edge.type = type;
    }
    edge.lastUpdated = Date.now();
    if (descriptionFn) {
        edge.description = descriptionFn(edge.weight);
    }
    return id;
}

// Upserts one Topic node per video topic label, then the Channel node (keyed
// by channelId, relabeled with the lowercase human channel name). Returns the
// touched node ids as an insertion-ordered Set.
function upsertVideoNodes(graph, video, weightDelta) {
    const nodeIds = new Set();
    collectVideoTopicLabels(video).forEach(label => {
        nodeIds.add(graphUpsertNode(graph, label, "Topic", weightDelta));
    });
    if (video.channelId) {
        const rawChannelId = String(video.channelId).trim();
        const channelNodeId = graphUpsertNode(graph, rawChannelId, "Channel", weightDelta);
        if (graph.nodes[channelNodeId]) {
            graph.nodes[channelNodeId].channelId = rawChannelId;
            graph.nodes[channelNodeId].label = String(video.channelName || rawChannelId).toLowerCase();
        }
        nodeIds.add(channelNodeId);
    }
    return nodeIds;
}

function upsertRatingNodes(graph, video, nodeDelta) {
    const involvedIdSet = upsertVideoNodes(graph, video, nodeDelta);
    const markers = new Set([...(video.matchedTopics || []), ...(video.contentPatterns || [])]);
    markers.forEach(marker => {
        if (CONTENT_PATTERN_MARKERS.has(marker)) {
            involvedIdSet.add(graphUpsertNode(graph, marker, "ContentPattern", nodeDelta));
        }
    });
    return involvedIdSet;
}

function describeRatingEdge(graph, sourceId, targetId) {
    const sourceLabel = graph.nodes[sourceId]?.label || sourceId;
    const targetLabel = graph.nodes[targetId]?.label || targetId;
    return (weight) => `'${sourceLabel}' and '${targetLabel}' co-${weight >= 0 ? "liked" : "disliked"} ${Math.abs(weight)} time(s)`;
}

// Upserts an edge for every (i < j) pair of nodeIds. describePair, when given,
// returns the descriptionFn for that pair's edge.
function linkNodePairs(graph, nodeIds, edgeType, weightDelta, describePair) {
    for (let i = 0; i < nodeIds.length; i++) {
        for (let j = i + 1; j < nodeIds.length; j++) {
            const sourceId = nodeIds[i];
            const targetId = nodeIds[j];
            graphUpsertEdge(
                graph, sourceId, targetId, edgeType, weightDelta,
                describePair ? describePair(sourceId, targetId) : undefined
            );
        }
    }
}

// ── Signal 1: Rating Handler (Strong Signal) ─────────────────
// Call this whenever thumbs up/down is fired.

function graphProcessRating(graph, video, rating) {
    console.log("[Ontology] graphProcessRating called:", {
        videoId: video?.id, channelId: video?.channelId, channelName: video?.channelName,
        matchedTopics: video?.matchedTopics, rating
    });
    // rating: +1 = like, -1 = dislike
    const isLike = rating > 0;
    const nodeDelta = isLike ? 2 : -3;     // Dislikes punish harder
    const edgeDelta = isLike ? 1 : -2;
    const edgeType = isLike ? "CO_LIKED" : "CO_DISLIKED";

    const involvedIdSet = upsertRatingNodes(graph, video, nodeDelta);

    // Create pairwise edges between ALL involved nodes
    const involvedIds = [...involvedIdSet];
    linkNodePairs(graph, involvedIds, edgeType, edgeDelta, (sourceId, targetId) =>
        describeRatingEdge(graph, sourceId, targetId)
    );

    // ── Negative propagation: penalize connected topics on dislike ──
    if (!isLike) {
        involvedIds.forEach(nodeId => {
            if (graph.nodes[nodeId]?.type === "Topic") {
                graphPropagateNegative(graph, nodeId, involvedIdSet);
            }
        });
    }

    // Prune every Nth rating (not every single one)
    _ratingsSincePrune++;
    if (_ratingsSincePrune >= RATINGS_PER_PRUNE) {
        graphSmartPrune(graph);
        _ratingsSincePrune = 0;
    }
}

function graphRevertRating(graph, video, previousRating) {
    if (!previousRating) return;
    const wasLike = previousRating > 0;
    const nodeDelta = wasLike ? -2 : 3;
    const edgeDelta = wasLike ? -1 : 2;
    const edgeType = wasLike ? "CO_LIKED" : "CO_DISLIKED";

    const involvedIds = [...upsertRatingNodes(graph, video, nodeDelta)];
    linkNodePairs(graph, involvedIds, edgeType, edgeDelta, (sourceId, targetId) =>
        describeRatingEdge(graph, sourceId, targetId)
    );
}

// ── Signal 2: Watch Handler (Weak/Passive Signal) ────────────
// Fires when a video card has been in the viewport for >5 seconds.

function graphProcessWatch(graph, video) {
    const watchDelta = 0.3;  // Weak positive signal

    // Same topic + channel nodes as a rating (discoveryTopic + matchedTopics)
    const involvedIds = [...upsertVideoNodes(graph, video, watchDelta)];

    // Pairwise CO_VIEWED edges (weaker than ratings)
    linkNodePairs(graph, involvedIds, "CO_VIEWED", watchDelta);
}

// ── Signal 3: Channel Similarity (On-Demand Batch) ───────────
// Runs when Knowledge Graph tab is opened.

function graphBuildChannelSimilarity(graph) {
    const channelNodes = Object.values(graph.nodes).filter(node => node.type === "Channel");

    // Pre-calculate connected topics for all channels in O(E) time
    const channelToTopicsMap = {};
    channelNodes.forEach(channel => { channelToTopicsMap[channel.id] = []; });

    Object.values(graph.edges).forEach(edge => {
        const sourceNode = graph.nodes[edge.source];
        const targetNode = graph.nodes[edge.target];
        if (!sourceNode || !targetNode) return;

        if (sourceNode.type === "Channel" && targetNode.type === "Topic") {
            if (channelToTopicsMap[edge.source]) {
                channelToTopicsMap[edge.source].push(edge.target);
            }
        } else if (targetNode.type === "Channel" && sourceNode.type === "Topic") {
            if (channelToTopicsMap[edge.target]) {
                channelToTopicsMap[edge.target].push(edge.source);
            }
        }
    });

    // Convert arrays to Sets for O(1) lookups
    const channelToTopicsSets = {};
    for (const channelId in channelToTopicsMap) {
        channelToTopicsSets[channelId] = new Set(channelToTopicsMap[channelId]);
    }

    // Compare channel pairs
    for (let i = 0; i < channelNodes.length; i++) {
        const idI = channelNodes[i].id;
        const topicsI = channelToTopicsSets[idI];
        if (!topicsI || topicsI.size < MIN_SHARED_TOPICS_FOR_SIMILARITY) continue;

        for (let j = i + 1; j < channelNodes.length; j++) {
            const idJ = channelNodes[j].id;
            const topicsJ = channelToTopicsSets[idJ];
            if (!topicsJ || topicsJ.size < MIN_SHARED_TOPICS_FOR_SIMILARITY) continue;

            // Count shared topics by iterating over the smaller set
            let sharedCount = 0;
            const smallerSet = topicsI.size < topicsJ.size ? topicsI : topicsJ;
            const largerSet = smallerSet === topicsI ? topicsJ : topicsI;

            for (const topicId of smallerSet) {
                if (largerSet.has(topicId)) {
                    sharedCount++;
                }
            }

            if (sharedCount >= MIN_SHARED_TOPICS_FOR_SIMILARITY) {
                // Rebuilt whenever the tab opens: treat the computed strength as
                // the target rather than accumulating it. A flat edge id can be
                // owned by a non-SIMILAR_TO edge, so leave those alone. Stale
                // SIMILAR_TO rows for pairs that no longer meet the threshold are
                // left for graphSmartPrune to age out.
                const targetStrength = sharedCount * 0.5;
                const edgeId = makeEdgeId(idI, idJ);
                const existing = graph.edges[edgeId];
                if (existing && existing.type !== "SIMILAR_TO") continue;
                const existingWeight = existing ? existing.weight : 0;
                const weightDelta = targetStrength - existingWeight;
                if (weightDelta !== 0) {
                    graphUpsertEdge(
                        graph, idI, idJ,
                        "SIMILAR_TO", weightDelta,
                        (weight) => `${sharedCount} shared topics (strength: ${weight.toFixed(1)})`
                    );
                }
            }
        }
    }
}

// ── Negative Spreading Activation (1-Hop) ────────────────────
// When a user dislikes a topic, connected topics lose weight
// proportional to edge strength × PROPAGATION_FACTOR.
// E.g. disliking "health management" with edge weight 3 to "wellness"
// penalizes "wellness" by 3 × 0.5 = 1.5. Fully reversible.

function graphPropagateNegative(graph, nodeId, excludeIds) {
    Object.values(graph.edges).forEach(edge => {
        if (edge.weight <= 0 || edge.type === "CO_DISLIKED") return;
        let neighborId = null;
        if (edge.source === nodeId) neighborId = edge.target;
        else if (edge.target === nodeId) neighborId = edge.source;
        if (!neighborId) return;
        if (excludeIds && excludeIds.has(neighborId)) return;

        const neighbor = graph.nodes[neighborId];
        if (!neighbor) return;
        if (neighbor.type !== "Topic") return; // Only propagate to topics

        // Penalty = |edge weight| × propagation factor
        // Strong connections get penalized more (that's the point)
        const penalty = Math.abs(edge.weight) * PROPAGATION_FACTOR;
        neighbor.weight -= penalty;
        neighbor.lastSeen = Date.now();
    });
}

// ── 4-Tier Smart Pruning ─────────────────────────────────────
// Tier 1: Time decay on stale edges
// Tier 2: Kill dead edges/nodes below thresholds
// Tier 3: Orphan cleanup (negative-weight only — unpicked topics are KEPT)
// Tier 4: Hard caps

function graphSmartPrune(graph) {
    normalizeGraphEdges(graph);
    const now = Date.now();
    const stats = { decayedEdges: 0, killedEdges: 0, killedNodes: 0, killedOrphans: 0 };

    // ── Tier 1: Time decay on ephemeral edges ──
    Object.values(graph.edges).forEach(edge => {
        const ageMs = now - (edge.lastUpdated || edge.createdAt || now);
        const ageDays = ageMs / (1000 * 60 * 60 * 24);
        const decayThreshold = edge.type === "CO_VIEWED" ? CO_VIEWED_DECAY_DAYS : CO_LIKED_DECAY_DAYS;

        if (ageDays > decayThreshold) {
            edge.weight = edge.weight > 0
                ? Math.max(0, edge.weight - DECAY_RATE)
                : Math.min(0, edge.weight + DECAY_RATE);
            stats.decayedEdges++;
        }
    });

    // ── Tier 2a: Kill dead edges (|weight| below threshold) ──
    Object.keys(graph.edges).forEach(edgeId => {
        if (Math.abs(graph.edges[edgeId].weight) < EDGE_KILL_THRESHOLD) {
            delete graph.edges[edgeId];
            stats.killedEdges++;
        }
    });

    // ── Tier 2b: Kill ephemeral nodes below weight threshold ──
    Object.keys(graph.nodes).forEach(nodeId => {
        const node = graph.nodes[nodeId];
        if (PERMANENT_NODE_TYPES.has(node.type)) return; // Never prune permanent nodes
        if (node.weight <= NODE_KILL_THRESHOLD) {
            graphDeleteNode(graph, nodeId);
            stats.killedNodes++;
        }
    });

    // ── Tier 3: Kill orphan ephemeral nodes ONLY if negative weight ──
    // IMPORTANT: Unpicked topics (0 edges, positive weight) are NOT orphans.
    // They are waiting to be discovered. Only prune nodes that are both:
    //   (a) disconnected (0 edges), AND
    //   (b) have negative weight (user actively disliked them)
    const activeNodeIds = new Set();
    Object.values(graph.edges).forEach(edge => {
        activeNodeIds.add(edge.source);
        activeNodeIds.add(edge.target);
    });

    Object.keys(graph.nodes).forEach(nodeId => {
        const node = graph.nodes[nodeId];
        if (PERMANENT_NODE_TYPES.has(node.type)) return;
        if (node.weight >= 0) return; // Positive/zero weight = keep even without edges

        if (!activeNodeIds.has(nodeId)) {
            graphDeleteNode(graph, nodeId); // also cleans stale cluster memberships
            stats.killedOrphans++;
        }
    });

    // ── Tier 4: Hard caps ──
    const nodeEntries = Object.values(graph.nodes);
    if (nodeEntries.length > GRAPH_MAX_NODES) {
        const excessNodes = nodeEntries.length - GRAPH_MAX_NODES;
        // Evict lowest-weight ephemeral nodes first
        nodeEntries
            .filter(node => !PERMANENT_NODE_TYPES.has(node.type))
            .sort((a, b) => a.weight - b.weight || (a.lastSeen || 0) - (b.lastSeen || 0))
            .slice(0, excessNodes)
            .forEach(node => graphDeleteNode(graph, node.id));
    }

    const edgeEntries = Object.values(graph.edges);
    if (edgeEntries.length > GRAPH_MAX_EDGES) {
        const excessEdges = edgeEntries.length - GRAPH_MAX_EDGES;
        edgeEntries
            .sort((a, b) => Math.abs(a.weight) - Math.abs(b.weight))
            .slice(0, excessEdges)
            .forEach(edge => delete graph.edges[edge.id]);
    }

    graph.lastPruned = now;
    console.log("[Ontology] graphSmartPrune completed:", stats,
        `| nodes: ${Object.keys(graph.nodes).length}, edges: ${Object.keys(graph.edges).length}`);
    return stats;
}

// ── Force Prune entry point (wraps the smart prune tiers) ────
function graphPrune(graph) {
    console.log("[Ontology] graphPrune (Force Prune) triggered");
    return graphSmartPrune(graph);
}

// ── Graph Queries ────────────────────────────────────────────

function graphGetDislikedChannels(graph, threshold = -3) {
    return Object.values(graph.nodes)
        .filter(node => node.type === "Channel" && node.weight <= threshold)
        .map(node => ({ id: node.label, weight: node.weight })); // label holds channelId
}

// ── Graph-Based Topic Discovery for Smart Feed ───────────────
// Uses 1-hop CO_LIKED edges to find topics connected to recently
// liked topics. Returns topic labels sorted by connection strength.

function graphGetRelatedForDiscovery(graph, recentLikedTopics, maxResults = 5) {
    const candidates = {};
    const likedList = Array.isArray(recentLikedTopics) ? recentLikedTopics : [];
    const likedNodeIds = new Set(
        likedList
            .filter(topic => typeof topic === "string" && topic.trim().length > 0)
            .map(topic => makeNodeId(topic))
    );

    Object.values(graph.edges).forEach(edge => {
        if (edge.type !== "CO_LIKED" || edge.weight < 1) return;

        let neighborId = null;
        if (likedNodeIds.has(edge.source)) neighborId = edge.target;
        else if (likedNodeIds.has(edge.target)) neighborId = edge.source;
        if (!neighborId) return;

        const neighborNode = graph.nodes[neighborId];
        if (!neighborNode || neighborNode.type !== "Topic") return;
        if (likedNodeIds.has(neighborId)) return; // Skip already-liked topics

        if (!candidates[neighborId]) {
            candidates[neighborId] = { label: neighborNode.label, score: 0 };
        }
        candidates[neighborId].score += edge.weight;
    });

    return Object.values(candidates)
        .sort((a, b) => b.score - a.score)
        .slice(0, maxResults)
        .map(candidate => candidate.label);
}

// ── Graph-Aware Video Scoring ────────────────────────────────

function graphScoreVideo(graph, video) {
    let bonus = 0;

    // Score ALL matched topics once each (not just the first one)
    collectVideoTopicLabels(video).forEach(label => {
        const node = graph.nodes[makeNodeId(label)];
        if (node) bonus += Math.min(node.weight, 10); // cap bonus contribution
    });

    if (video.channelId) {
        const channelNode = graph.nodes[makeNodeId(video.channelId)];
        if (channelNode) bonus += Math.min(channelNode.weight, 10);
    }
    return bonus;
}
