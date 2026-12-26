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
const graphRevertRating = get("graphRevertRating");
const graphProcessWatch = get("graphProcessWatch");
const graphPropagateNegative = get("graphPropagateNegative");
const graphBuildChannelSimilarity = get("graphBuildChannelSimilarity");
const graphSmartPrune = get("graphSmartPrune");
const graphMigrateNodeIds = get("graphMigrateNodeIds");
const graphScoreVideo = get("graphScoreVideo");
const graphGetRelatedForDiscovery = get("graphGetRelatedForDiscovery");
const makeNodeId = get("makeNodeId");
const makeEdgeId = get("makeEdgeId");
const isTopicLabel = get("isTopicLabel");
const collectVideoTopicLabels = get("collectVideoTopicLabels");
const initLayout = get("initLayout");
const physicsTick = get("physicsTick");
const buildDegreeMap = get("buildDegreeMap");
const OntologyGraphCanvas = get("OntologyGraphCanvas");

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
    assert.strictEqual(g.nodes[makeNodeId("UC123")].channelId, "UC123");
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

// 8. Canonical edge IDs, legacy reverse edge merge, and cumulative rating sign
{
    assert.strictEqual(makeEdgeId("node_z", "node_a"), "edge_node_a__node_z");
    assert.strictEqual(makeEdgeId("node_a", "node_z"), makeEdgeId("node_z", "node_a"));

    const g = blankGraph();
    g.edges["edge_node_z__node_a"] = {
        id: "edge_node_z__node_a", source: "node_z", target: "node_a",
        type: "CO_LIKED", weight: 4, createdAt: Date.now(), lastUpdated: Date.now()
    };
    // Dislike on net-positive edge merges legacy reverse key and keeps CO_LIKED since 4 - 2 = 2 >= 0
    const id = graphUpsertEdge(g, "node_z", "node_a", "CO_DISLIKED", -2);
    assert.strictEqual(id, "edge_node_a__node_z");
    assert.strictEqual(g.edges["edge_node_z__node_a"], undefined);
    assert.strictEqual(g.edges[id].source, "node_a");
    assert.strictEqual(g.edges[id].target, "node_z");
    assert.strictEqual(g.edges[id].weight, 2);
    assert.strictEqual(g.edges[id].type, "CO_LIKED");

    // Flipping below zero switches to CO_DISLIKED
    graphUpsertEdge(g, "node_a", "node_z", "CO_DISLIKED", -3);
    assert.strictEqual(g.edges[id].weight, -1);
    assert.strictEqual(g.edges[id].type, "CO_DISLIKED");

    // Legacy reverse edges are also normalized during graphSmartPrune
    const g2 = blankGraph();
    graphUpsertNode(g2, "alpha", "Topic", 2);
    graphUpsertNode(g2, "zeta", "Topic", 2);
    g2.edges["edge_node_zeta__node_alpha"] = {
        id: "edge_node_zeta__node_alpha", source: "node_zeta", target: "node_alpha",
        type: "CO_LIKED", weight: 2, createdAt: Date.now(), lastUpdated: Date.now()
    };
    graphSmartPrune(g2);
    assert.strictEqual(g2.edges["edge_node_zeta__node_alpha"], undefined);
    assert.strictEqual(g2.edges["edge_node_alpha__node_zeta"].weight, 2);
    assert.strictEqual(g2.edges["edge_node_alpha__node_zeta"].source, "node_alpha");

    // Merging opposite-sign legacy reverse edges recomputes rating type from combined weight
    const g3 = blankGraph();
    const nAlpha = graphUpsertNode(g3, "alpha", "Topic", 3);
    const nZeta = graphUpsertNode(g3, "zeta", "Topic", 3);
    g3.edges["edge_node_alpha__node_zeta"] = {
        id: "edge_node_alpha__node_zeta", source: nAlpha, target: nZeta,
        type: "CO_DISLIKED", weight: -1, createdAt: Date.now(), lastUpdated: Date.now()
    };
    g3.edges["edge_node_zeta__node_alpha"] = {
        id: "edge_node_zeta__node_alpha", source: nZeta, target: nAlpha,
        type: "CO_LIKED", weight: 3, createdAt: Date.now(), lastUpdated: Date.now()
    };
    graphSmartPrune(g3);
    const merged = g3.edges["edge_node_alpha__node_zeta"];
    assert.strictEqual(merged.weight, 2);
    assert.strictEqual(merged.type, "CO_LIKED", "net-positive merged legacy reverse edge becomes CO_LIKED");
    assert.deepStrictEqual(Array.from(graphGetRelatedForDiscovery(g3, ["alpha"])), ["zeta"]);
}

// 8b. graphMigrateNodeIds rekeys legacy punctuated/non-Latin nodes, merges collisions, preserves channels
{
    const g = blankGraph();
    g.nodes["node_c"] = { id: "node_c", label: "c++", type: "Topic", weight: 3, hitCount: 2, createdAt: 10, lastSeen: 20 };
    g.nodes["node_legacy_cpp"] = { id: "node_legacy_cpp", label: "C++", type: "Topic", weight: 2, hitCount: 1, createdAt: 5, lastSeen: 30 };
    g.nodes["node_"] = { id: "node_", label: "日本語", type: "Topic", weight: 4, hitCount: 1, createdAt: 12, lastSeen: 15 };
    g.nodes["node_uc123"] = { id: "node_uc123", label: "garden lab", type: "Channel", weight: 5, hitCount: 2, createdAt: 1, lastSeen: 10 };
    g.edges["edge_node_c__node_"] = {
        id: "edge_node_c__node_", source: "node_c", target: "node_",
        type: "CO_LIKED", weight: 2, createdAt: 10, lastUpdated: 20
    };
    g.edges["edge_node_legacy_cpp__node_"] = {
        id: "edge_node_legacy_cpp__node_", source: "node_legacy_cpp", target: "node_",
        type: "CO_LIKED", weight: 1, createdAt: 10, lastUpdated: 25
    };
    g.clusters = { cl1: ["node_c", "node_legacy_cpp", "node_"] };

    assert.strictEqual(graphMigrateNodeIds(g), true);
    const cppId = makeNodeId("c++");
    const jpId = makeNodeId("日本語");
    assert.ok(g.nodes[cppId], "legacy c++ rekeyed to canonical v3 ID");
    assert.strictEqual(g.nodes[cppId].weight, 5, "colliding c++ nodes merge weight");
    assert.strictEqual(g.nodes[cppId].hitCount, 3, "colliding c++ nodes merge hitCount");
    assert.strictEqual(g.nodes[cppId].createdAt, 5);
    assert.strictEqual(g.nodes[cppId].lastSeen, 30);
    assert.ok(g.nodes[jpId], "legacy non-Latin node rekeyed to Unicode ID");
    assert.ok(g.nodes["node_uc123"], "existing canonical Channel ID preserved");
    assert.strictEqual(g.nodes["node_"], undefined);
    const edgeId = makeEdgeId(cppId, jpId);
    assert.strictEqual(g.edges[edgeId].weight, 3, "incident edges remapped and merged");
    assert.deepStrictEqual(Array.from(g.clusters.cl1), [cppId, jpId]);
    assert.strictEqual(graphMigrateNodeIds(g), false, "migration is idempotent");

    // Hyphenated legacy channel ID migrates via knownChannelIds and remaps incident edges
    const gCh = blankGraph();
    gCh.nodes["node_ucabcd"] = { id: "node_ucabcd", label: "hyphen channel", type: "Channel", weight: 4, hitCount: 2, createdAt: 10, lastSeen: 20 };
    gCh.nodes["node_optics"] = { id: "node_optics", label: "optics", type: "Topic", weight: 2, hitCount: 1, createdAt: 10, lastSeen: 20 };
    gCh.edges["edge_node_optics__node_ucabcd"] = {
        id: "edge_node_optics__node_ucabcd", source: "node_optics", target: "node_ucabcd",
        type: "CO_LIKED", weight: 2, createdAt: 10, lastUpdated: 20
    };
    gCh.clusters = { cCh: ["node_ucabcd", "node_optics"] };
    assert.strictEqual(graphMigrateNodeIds(gCh, new Set(["UCab-cd"])), true);
    const chV3Id = makeNodeId("UCab-cd");
    assert.strictEqual(gCh.nodes["node_ucabcd"], undefined);
    assert.ok(gCh.nodes[chV3Id], "legacy hyphenated channel rekeyed to makeNodeId('UCab-cd')");
    assert.strictEqual(gCh.nodes[chV3Id].channelId, "UCab-cd", "migrated channel preserves raw channelId");
    assert.strictEqual(gCh.nodes[chV3Id].label, "hyphen channel");
    const chEdgeId = makeEdgeId("node_optics", chV3Id);
    assert.strictEqual(gCh.edges[chEdgeId].weight, 2, "incident channel edge remapped");
    assert.deepStrictEqual(Array.from(gCh.clusters.cCh), [chV3Id, "node_optics"]);
    assert.strictEqual(graphMigrateNodeIds(gCh, new Set(["UCab-cd"])), false, "channel migration is idempotent");
}

// 9. graphRevertRating reverses likes and dislikes without negative propagation
{
    const g = blankGraph();
    const external = graphUpsertNode(g, "neighbor_topic", "Topic", 5);
    const video = {
        channelId: "UC42", channelName: "Lab",
        discoveryTopic: "optics", matchedTopics: ["optics", "lasers"]
    };
    graphProcessRating(g, video, 1);
    graphUpsertEdge(g, makeNodeId("optics"), external, "CO_LIKED", 4);
    assert.strictEqual(g.nodes[makeNodeId("optics")].weight, 2);
    assert.strictEqual(g.edges[makeEdgeId(makeNodeId("optics"), makeNodeId("lasers"))].weight, 1);

    graphRevertRating(g, video, 1);
    assert.strictEqual(g.nodes[makeNodeId("optics")].weight, 0);
    assert.strictEqual(g.nodes[makeNodeId("lasers")].weight, 0);
    assert.strictEqual(g.edges[makeEdgeId(makeNodeId("optics"), makeNodeId("lasers"))].weight, 0);
    assert.strictEqual(g.nodes[external].weight, 5, "reverting a like must not propagate negatively");

    graphProcessRating(g, video, -1);
    const extWeightAfterDislike = g.nodes[external].weight;
    assert.ok(extWeightAfterDislike < 5, "dislike propagates to external CO_LIKED neighbor");
    graphRevertRating(g, video, -1);
    assert.strictEqual(g.nodes[makeNodeId("optics")].weight, 0);
    assert.strictEqual(g.nodes[makeNodeId("lasers")].weight, 0);
    assert.strictEqual(g.edges[makeEdgeId(makeNodeId("optics"), makeNodeId("lasers"))].weight, 0);
    assert.strictEqual(g.nodes[external].weight, extWeightAfterDislike, "reverting dislike must not propagate negatively");
}

// 10. Negative propagation skips CO_DISLIKED / non-positive edges and excluded nodes
{
    const g = blankGraph();
    const a = graphUpsertNode(g, "topic_a", "Topic", 5);
    const b = graphUpsertNode(g, "topic_b", "Topic", 5);
    const c = graphUpsertNode(g, "topic_c", "Topic", 5);
    graphUpsertEdge(g, a, b, "CO_DISLIKED", -2);
    graphUpsertEdge(g, a, c, "CO_LIKED", 4);
    graphPropagateNegative(g, a, new Set([c]));
    assert.strictEqual(g.nodes[b].weight, 5, "CO_DISLIKED edge must not propagate");
    assert.strictEqual(g.nodes[c].weight, 5, "excluded neighbor must not propagate");

    // Disliking a video with two topics must not double-penalize the co-rated topic
    const g2 = blankGraph();
    graphProcessRating(g2, { discoveryTopic: "x", matchedTopics: ["x", "y"] }, -1);
    assert.strictEqual(g2.nodes[makeNodeId("x")].weight, -3);
    assert.strictEqual(g2.nodes[makeNodeId("y")].weight, -3);
}

// 11. makeNodeId preserves plain ASCII, Unicode, punctuation hashes, and non-strings
{
    assert.strictEqual(makeNodeId("composting"), "node_composting");
    assert.strictEqual(makeNodeId("UC123"), "node_uc123");
    assert.strictEqual(makeNodeId("c"), "node_c");
    const cpp = makeNodeId("c++");
    const csharp = makeNodeId("c#");
    assert.notStrictEqual(cpp, "node_c");
    assert.notStrictEqual(csharp, "node_c");
    assert.notStrictEqual(cpp, csharp);
    const jp = makeNodeId("日本語");
    const kr = makeNodeId("한국어");
    assert.strictEqual(jp, "node_日本語");
    assert.strictEqual(kr, "node_한국어");
    assert.notStrictEqual(jp, kr);
    assert.notStrictEqual(makeNodeId("!!!"), makeNodeId("???"));
    assert.strictEqual(typeof makeNodeId(null), "string");
    assert.strictEqual(typeof makeNodeId(12345), "string");

    const g = blankGraph();
    const t1 = graphUpsertNode(g, "composting", "Topic", 2);
    const t2 = graphUpsertNode(g, "soil", "Topic", 2);
    graphUpsertEdge(g, t1, t2, "CO_LIKED", 2);
    assert.deepStrictEqual(
        Array.from(graphGetRelatedForDiscovery(g, [null, 42, "composting"])),
        ["soil"]
    );
}

// 12. Renderer physics: coincident nodes separate and >500 nodes stay spread via spatial grid
{
    const coincident = [
        { id: "n1", label: "n1", type: "Topic", x: 100, y: 100, vx: 0, vy: 0, radius: 10 },
        { id: "n2", label: "n2", type: "Topic", x: 100, y: 100, vx: 0, vy: 0, radius: 10 }
    ];
    const cmap = { n1: coincident[0], n2: coincident[1] };
    physicsTick(coincident, [], cmap, 1.0);
    const sep = Math.hypot(coincident[0].x - coincident[1].x, coincident[0].y - coincident[1].y);
    assert.ok(sep > 0.1, "coincident nodes must separate on physicsTick");

    const largeNodes = [];
    for (let i = 0; i < 520; i++) {
        largeNodes.push({
            id: "big_" + i, label: "b" + i, type: "Topic",
            x: (i % 5) * 2, y: Math.floor(i / 5) % 5 * 2, vx: 0, vy: 0, radius: 8
        });
    }
    const largeMap = Object.fromEntries(largeNodes.map(n => [n.id, n]));
    for (let t = 0; t < 10; t++) physicsTick(largeNodes, [], largeMap, 0.8);
    const xs = largeNodes.map(n => n.x);
    const spanX = Math.max(...xs) - Math.min(...xs);
    assert.ok(spanX > 40, "large graph (>500 nodes) must spread via spatial grid repulsion");
}

// 13. Renderer Canvas: setData/updateData state hygiene + negative edge styling + future _addedAt clamp
{
    const strokes = [];
    let rafCount = 0;
    const mockCtx = {
        clearRect() {}, save() {}, restore() {}, setTransform() {},
        fillRect() {}, beginPath() {}, moveTo() {}, lineTo() {}, arc() {},
        arcTo() {}, closePath() {}, fill() {},
        stroke() { strokes.push({ style: this.strokeStyle, width: this.lineWidth }); },
        measureText: (t) => ({ width: String(t).length * 6 }),
        fillText() {},
        strokeStyle: "", fillStyle: "", lineWidth: 1, globalAlpha: 1,
        font: "", textAlign: "", textBaseline: ""
    };
    const mockCanvas = {
        width: 800, height: 600, style: {},
        getContext: () => mockCtx,
        addEventListener() {}, removeEventListener() {},
        getBoundingClientRect: () => ({ left: 0, top: 0 })
    };
    const mockContainer = {
        clientWidth: 800, clientHeight: 600, offsetWidth: 800, offsetHeight: 600,
        innerHTML: "", getClientRects: () => [{}], appendChild() {}
    };
    ctx.document = { createElement: () => mockCanvas };
    ctx.ResizeObserver = class { observe() {} disconnect() {} };
    ctx.requestAnimationFrame = () => ++rafCount;
    ctx.cancelAnimationFrame = () => {};

    const selections = [];
    const graphCanvas = new OntologyGraphCanvas(mockContainer, (n) => selections.push(n));

    // updateData on empty canvas delegates to setData
    const initialNodes = [
        { id: "a", label: "a", type: "Topic", weight: 2, createdAt: 1 },
        { id: "b", label: "b", type: "Topic", weight: 2, createdAt: 1 }
    ];
    const initialEdges = [
        { id: "edge_a__b", source: "a", target: "b", type: "CO_DISLIKED", weight: -5, createdAt: 1 }
    ];
    graphCanvas.updateData(initialNodes, initialEdges);
    assert.strictEqual(graphCanvas.nodes.length, 2);

    // setData resets hoveredNodeId, dragState, and clears stale selectedNodeId
    graphCanvas.selectedNodeId = "a";
    graphCanvas.hoveredNodeId = "a";
    graphCanvas.dragState = { dragging: true, nodeId: "a", isPan: false, panStartX: 0, panStartY: 0 };
    graphCanvas.setData([{ id: "b", label: "b", type: "Topic", weight: 1, createdAt: 1 }], []);
    assert.strictEqual(graphCanvas.selectedNodeId, null);
    assert.strictEqual(graphCanvas.hoveredNodeId, null);
    assert.strictEqual(graphCanvas.dragState.dragging, false);
    assert.strictEqual(selections[selections.length - 1], null);

    // Negative edge renders with terracotta RGB and future _addedAt does not loop animations
    graphCanvas.setData(initialNodes, initialEdges);
    graphCanvas.alpha = 0;
    const future = Date.now() + 60000;
    graphCanvas.nodes.forEach(n => { n._addedAt = future; n.activation = 0; });
    graphCanvas.edges.forEach(e => { e._addedAt = future; });
    strokes.length = 0;
    const rafBefore = rafCount;
    graphCanvas.render();
    assert.ok(strokes.some(s => s.style.includes("198, 123, 92")), "negative-weight edge uses reddish/terracotta stroke");
    assert.strictEqual(rafCount, rafBefore, "future _addedAt must not schedule animation frames");
}

console.log("ontology_audit: all invariant checks passed");
