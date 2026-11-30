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
console.log("\nAll topic cluster tests passed.");
