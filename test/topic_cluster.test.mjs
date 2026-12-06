// Topic cluster index: near-synonym collapse, co-mining edges, solo fallback,
// over-merge guard. Contract: plan/feed_topic_mixing.md §4.1.
import assert from "node:assert";
import { boot, plain } from "./_boot.mjs";

const now = Date.now();
const topic = (phrase, over = {}) => ({ phrase, weight: 5, addedAt: now, ...over });
console.log("Running Topic Cluster Tests...\n");

// 1. Near-synonym labels collapse into one cluster; unrelated topics do not.
{
  const { get, state } = boot();
  state.topics = ["hip hop", "underground hip hop", "southern hip hop", "jazz fusion", "raised bed gardening"].map(p => topic(p));
  const idx = plain(get("buildTopicClusterIndex")());
  assert.ok(idx.version !== undefined && idx.byTopic && Array.isArray(idx.clusters), "index shape {version,byTopic,clusters}");
  const of = get("topicClusterOf");
  const a = of("hip hop"), b = of("underground hip hop"), c = of("southern hip hop");
  assert.ok(a === b && b === c, `hip hop family must share a cluster: ${a} ${b} ${c}`);
  assert.notStrictEqual(of("jazz fusion"), a);
  assert.notStrictEqual(of("raised bed gardening"), a);
  const cl = idx.clusters.find(x => x.id === a);
  assert.ok(cl && ["hip hop", "underground hip hop", "southern hip hop"].every(m => cl.members.includes(m)), "cluster members list the family");
  console.log("✅ near-synonym collapse");
}

// 2. "peat bog survival" groups with the co-mined topics of its liked video.
{
  const { get, state } = boot();
  state.topics = ["traditional hide tanning", "peat bog survival", "hide tanning", "jazz fusion", "kiln building"].map(p => topic(p));
  state.minedVideos = { MdMHIwh_Lss: { t: now, topics: ["traditional hide tanning", "peat bog survival"], tiers: {} } };
  get("buildTopicClusterIndex")();
  const of = get("topicClusterOf");
  assert.strictEqual(of("peat bog survival"), of("traditional hide tanning"), "co-mined topics share a cluster");
  assert.strictEqual(of("hide tanning"), of("traditional hide tanning"));
  assert.notStrictEqual(of("peat bog survival"), of("jazz fusion"));
  console.log("✅ co-mined topic grouped with its liked video's topics");
}

// 2b. Without co-mining it is a singleton.
{
  const { get, state } = boot();
  state.topics = ["traditional hide tanning", "peat bog survival", "jazz fusion"].map(p => topic(p));
  const idx = plain(get("buildTopicClusterIndex")());
  const of = get("topicClusterOf");
  const id = of("peat bog survival");
  assert.notStrictEqual(id, of("traditional hide tanning"));
  const cl = idx.clusters.find(x => x.id === id);
  assert.ok(!cl || cl.members.length === 1, "singleton cluster");
  console.log("✅ no co-mining -> singleton");
}

// 3. Unknown topic -> solo:<topic>.
{
  const { get, state } = boot();
  state.topics = [topic("jazz fusion")];
  get("buildTopicClusterIndex")();
  assert.strictEqual(get("topicClusterOf")("never seen phrase"), "solo:never seen phrase");
  console.log("✅ unknown topic -> solo:");
}

// 4. Oversized component (>15% of nodes) is re-split at Jaccard 0.65.
{
  const { get, state } = boot();
  const words = ["alpha","bravo","charlie","delta","echo","foxtrot","golf","hotel","india","juliet","kilo","lima"];
  const chain = words.map(w => `guitar chords ${w}`); // pairwise Jaccard 0.5: merges at 0.5, splits at 0.65
  const filler = Array.from({ length: 28 }, (_, i) => `qz${i}a wy${i}b`);
  state.topics = [...chain, ...filler].map(p => topic(p));
  const idx = plain(get("buildTopicClusterIndex")());
  const total = state.topics.length;
  const biggest = Math.max(...idx.clusters.map(c => c.members.length));
  assert.ok(biggest <= 0.15 * total, `oversized cluster not split: ${biggest}/${total}`);
  console.log("✅ oversized guard splits at 0.65");
}

// 4b. A small family under the guard stays merged.
{
  const { get, state } = boot();
  const fam = ["guitar chords alpha", "guitar chords bravo", "guitar chords charlie"];
  const filler = Array.from({ length: 37 }, (_, i) => `qz${i}a wy${i}b`);
  state.topics = [...fam, ...filler].map(p => topic(p));
  get("buildTopicClusterIndex")();
  const of = get("topicClusterOf");
  assert.ok(of(fam[0]) === of(fam[1]) && of(fam[1]) === of(fam[2]), "family under 15% stays merged");
  console.log("✅ small family stays merged");
}

// 5. topicTitleSignature is stable under case/punctuation.
{
  const { get } = boot();
  const s = get("topicTitleSignature");
  assert.strictEqual(s("Hide Tanning- Traditional Methods!"), s("hide tanning traditional methods"));
  assert.notStrictEqual(s("Hide Tanning Methods"), s("Raku Firing Basics"));
  console.log("✅ title signature normalised");
}

// 6. Agglomerative averageLinkageSplit does NOT shatter lexical twins bridged by co-mining.
{
  const { get, state } = boot();
  const patFamily = [
    "project pat",
    "project pat official video",
    "project pat songs",
    "project pat solo track",
    "project pat discography",
  ];
  const bridge = [
    "southern hip hop", "underground hip hop", "memphis rap 2014",
    "buckethead performance art", "experimental rock", "guitar battle",
  ];
  state.topics = [...patFamily, ...bridge].map(p => topic(p));
  state.minedVideos = {
    m1: { t: now, topics: ["project pat official video", "southern hip hop"] },
    m2: { t: now, topics: ["southern hip hop", "experimental rock"] },
    m3: { t: now, topics: ["experimental rock", "buckethead performance art"] },
    m4: { t: now, topics: ["buckethead performance art", "guitar battle"] },
  };
  get("buildTopicClusterIndex")();
  const of = get("topicClusterOf");
  const patIds = new Set(patFamily.map(of));
  assert.strictEqual(patIds.size, 1, `all 5 project pat twins must share 1 cluster, got ${JSON.stringify(patFamily.map(p => [p, of(p)]))}`);
  assert.notStrictEqual(of("project pat"), of("guitar battle"), "bridged unrelated topic stays separate");
  console.log("✅ agglomerative averageLinkageSplit keeps project pat twins together without chain-merging");
}

// 7. Modifier stopwords merge gpu compute subcategories; distinctive stems link terpene subcategories.
{
  const { get, state } = boot();
  state.topics = [
    "gpu compute optimization",
    "gpu compute market analysis",
    "terpene profiles",
    "cannabis terpene extraction",
    "atmospheric liquid dnb",
    "soil brix",
    "raku kiln reduction",
    "sourdough fermentation",
  ].map(p => topic(p));
  get("buildTopicClusterIndex")();
  const of = get("topicClusterOf");
  assert.strictEqual(of("gpu compute optimization"), of("gpu compute market analysis"),
    "gpu compute variants share a cluster after modifier stopword removal");
  const stems = get("topicDistinctiveStems");
  const sA = plain(stems("terpene profiles"));
  const sB = plain(stems("cannabis terpene extraction"));
  assert.ok(sA.includes("terpene") && sB.includes("terpene"),
    `terpene variants share distinctive stem: ${JSON.stringify(sA)} vs ${JSON.stringify(sB)}`);
  console.log("✅ gpu compute variants merge and terpene variants share distinctive stem");
}

console.log("\nAll topic cluster tests passed.");
