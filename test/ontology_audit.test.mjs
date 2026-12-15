// Invariants for the ontology graph engine + canvas layout helpers.
import fs from "node:fs";
import vm from "node:vm";
import assert from "node:assert";

const ontologySrc = fs.readFileSync(new URL("../app/ontology.js", import.meta.url), "utf8");
const rendererSrc = fs.readFileSync(new URL("../app/ontologyRenderer.js", import.meta.url), "utf8");

const ctx = { console, Math, Date, Set, Map, Object, Array, Number, Infinity };
ctx.globalThis = ctx;
vm.createContext(ctx);
vm.runInContext(ontologySrc, ctx);
vm.runInContext(rendererSrc, ctx);
const get = (name) => vm.runInContext(name, ctx);

const graphUpsertNode = get("graphUpsertNode");
const graphUpsertEdge = get("graphUpsertEdge");
const graphProcessRating = get("graphProcessRating");
const graphProcessWatch = get("graphProcessWatch");
const graphPropagateNegative = get("graphPropagateNegative");
const graphBuildChannelSimilarity = get("graphBuildChannelSimilarity");
const graphSmartPrune = get("graphSmartPrune");
const graphScoreVideo = get("graphScoreVideo");
const graphGetRelatedForDiscovery = get("graphGetRelatedForDiscovery");
const makeNodeId = get("makeNodeId");
const makeEdgeId = get("makeEdgeId");
const isTopicLabel = get("isTopicLabel");
const collectVideoTopicLabels = get("collectVideoTopicLabels");
const initLayout = get("initLayout");
const physicsTick = get("physicsTick");
const buildDegreeMap = get("buildDegreeMap");

const blankGraph = () => ({ nodes: {}, edges: {}, clusters: {} });

// 1. Topic label filtering + dedupe
assert.strictEqual(isTopicLabel("all-caps"), false);
assert.strictEqual(isTopicLabel(" All-Caps "), false);
assert.strictEqual(isTopicLabel("disliked:foo"), false);
assert.strictEqual(isTopicLabel(" DISLIKED:foo "), false);
assert.strictEqual(isTopicLabel("Health"), true);
assert.strictEqual(isTopicLabel(null), false);
assert.deepStrictEqual(
    Array.from(collectVideoTopicLabels({
        discoveryTopic: " Health ",
        matchedTopics: ["health", "ALL-CAPS", "fitness", "fitness", "disliked:x"]
    })),
    ["health", "fitness"]
);

// 2. Rating builds Topic/Channel/ContentPattern nodes and edges; watch dedupes
{
    const g = blankGraph();
    graphProcessRating(g, {
        channelId: "UC123",
        channelName: "Garden Lab",
        discoveryTopic: "Composting",
        matchedTopics: ["composting", "soil", "all-caps", "all-caps"]
    }, 1);
    assert.ok(g.nodes[makeNodeId("composting")]);
    assert.ok(g.nodes[makeNodeId("soil")]);
    assert.ok(g.nodes[makeNodeId("UC123")]);
    assert.strictEqual(g.nodes[makeNodeId("UC123")].label, "garden lab");
    assert.ok(g.nodes[makeNodeId("all-caps")]);
    // 4 unique involved nodes -> 6 pairwise edges, no self-loops or duplicates
    assert.strictEqual(Object.keys(g.edges).length, 6);
    assert.ok(Object.values(g.edges).every(e => e.source !== e.target));

    const beforeEdges = Object.keys(g.edges).length;
    const compostId = makeNodeId("composting");
    const compostWeightBefore = g.nodes[compostId].weight;
    graphProcessWatch(g, {
        channelId: "UC123",
        channelName: "Garden Lab",
        discoveryTopic: "Composting",
        matchedTopics: ["composting", "soil", "soil"]
    });
    // Same 3 nodes -> same 3 pairwise edge ids, weight just grows; no self-loop
    assert.strictEqual(Object.keys(g.edges).length, beforeEdges);
    assert.ok(Object.values(g.edges).every(e => e.source !== e.target));
    // discoveryTopic is collected by watch too (+0.3), exactly once
    assert.ok(Math.abs(g.nodes[compostId].weight - (compostWeightBefore + 0.3)) < 1e-9);
}

// 2b. A later like promotes passive CO_VIEWED edges; later watches preserve it
{
    const g = blankGraph();
    const video = {
        channelId: "UC999",
        channelName: "Pottery Lab",
        discoveryTopic: "Kiln Firing",
        matchedTopics: ["kiln firing", "ceramic glaze"]
    };
    const edgeId = makeEdgeId(makeNodeId("kiln firing"), makeNodeId("ceramic glaze"));
    graphProcessWatch(g, video);
    assert.strictEqual(g.edges[edgeId].type, "CO_VIEWED");
    graphProcessRating(g, video, 1);
    assert.strictEqual(g.edges[edgeId].type, "CO_LIKED");
    assert.ok(graphGetRelatedForDiscovery(g, ["kiln firing"]).includes("ceramic glaze"));
    graphProcessWatch(g, video);
    assert.strictEqual(g.edges[edgeId].type, "CO_LIKED", "a later watch must not downgrade a strong edge");
}

// 3. Negative propagation penalty = |edge weight| * 0.5
{
    const g = blankGraph();
    const a = graphUpsertNode(g, "alpha", "Topic", 2);
    const b = graphUpsertNode(g, "beta", "Topic", 2);
    graphUpsertEdge(g, a, b, "CO_LIKED", 3);
    graphPropagateNegative(g, a);
    assert.strictEqual(g.nodes[b].weight, 0.5);
}

// 4. Similarity is idempotent across repeated tab builds
{
    const g = blankGraph();
    const ch1 = graphUpsertNode(g, "UC1", "Channel", 5);
    const ch2 = graphUpsertNode(g, "UC2", "Channel", 5);
    for (const ch of [ch1, ch2]) {
        for (const t of ["t1", "t2", "t3"]) {
            const tid = graphUpsertNode(g, t, "Topic", 1);
            graphUpsertEdge(g, ch, tid, "CO_LIKED", 1);
        }
    }
    graphBuildChannelSimilarity(g);
    const simId = makeEdgeId(ch1, ch2);
    assert.ok(g.edges[simId]);
    assert.strictEqual(g.edges[simId].type, "SIMILAR_TO");
    assert.strictEqual(g.edges[simId].weight, 1.5);
    graphBuildChannelSimilarity(g);
    assert.strictEqual(g.edges[simId].weight, 1.5);

    // Similarity is restored after prune decay, not accumulated
    g.edges[simId].weight = 1.0;
    graphBuildChannelSimilarity(g);
    assert.strictEqual(g.edges[simId].weight, 1.5);

    // An existing non-SIMILAR_TO edge under the same flat id is left untouched
    const g2 = blankGraph();
    const c1 = graphUpsertNode(g2, "UC1", "Channel", 5);
    const c2 = graphUpsertNode(g2, "UC2", "Channel", 5);
    for (const ch of [c1, c2]) {
        for (const t of ["t1", "t2", "t3"]) {
            const tid = graphUpsertNode(g2, t, "Topic", 1);
            graphUpsertEdge(g2, ch, tid, "CO_LIKED", 1);
        }
    }
    const protectedId = makeEdgeId(c1, c2);
    graphUpsertEdge(g2, c1, c2, "CO_LIKED", 2);
    graphBuildChannelSimilarity(g2);
    assert.strictEqual(g2.edges[protectedId].type, "CO_LIKED");
    assert.strictEqual(g2.edges[protectedId].weight, 2);
}

// 5. Prune removes negative orphan and cleans cluster membership
{
    const g = blankGraph();
    const orphan = graphUpsertNode(g, "orphan", "Topic", -1);
    const kept = graphUpsertNode(g, "kept", "Topic", 1);
    g.clusters = { c1: [orphan, kept] };
    const stats = graphSmartPrune(g);
    assert.strictEqual(stats.killedOrphans, 1);
    assert.strictEqual(g.nodes[orphan], undefined);
    assert.ok(g.nodes[kept]);
    assert.deepStrictEqual(g.clusters.c1, [kept]);
}

// 6. Scoring dedupes discoveryTopic/matchedTopics and ignores markers
{
    const g = blankGraph();
    graphUpsertNode(g, "health", "Topic", 5);
    const score = graphScoreVideo(g, {
        discoveryTopic: "Health",
        matchedTopics: ["health", "all-caps", "disliked:x"]
    });
    assert.strictEqual(score, 5);
}

// 7. Renderer layout/physics helpers stay finite and consistent
{
    const nodes = [
        { id: "node_a", label: "a", type: "Topic", weight: 10, createdAt: 1 },
        { id: "node_b", label: "b", type: "Channel", weight: 0, createdAt: 1 }
    ];
    const edges = [{ id: "e", source: "node_a", target: "node_b", type: "CO_LIKED", weight: 1 }];
    const degreeMap = buildDegreeMap(nodes, edges);
    assert.deepStrictEqual({ ...degreeMap }, { node_a: 1, node_b: 1 });

    const laid = initLayout(nodes, edges, 800, 600);
    assert.strictEqual(laid.length, 2);
    assert.ok(laid.every(n => Number.isFinite(n.x) && Number.isFinite(n.y) && n.radius >= 5));
    assert.ok(laid[0].radius > laid[1].radius); // weight drives radius

    const map = Object.fromEntries(laid.map(n => [n.id, n]));
    for (let i = 0; i < 5; i++) physicsTick(laid, edges, map, 0.5);
    assert.ok(laid.every(n =>
        Number.isFinite(n.x) && Number.isFinite(n.y) && Number.isFinite(n.vx) && Number.isFinite(n.vy)));
    assert.ok(Number.isFinite(get("computeNodeRadius")(-5, 3)));
}

console.log("ontology_audit: all invariant checks passed");
