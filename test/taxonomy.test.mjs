// Taxonomy shape/API tests. Boots app/taxonomy.js in a bare node:vm context:
// no DOM, no other app globals, which is exactly how the file has to load in
// the browser as a classic deferred script.
import assert from "node:assert";
import fs from "node:fs";
import vm from "node:vm";

const src = fs.readFileSync(new URL("../app/taxonomy.js", import.meta.url), "utf8");

function boot(extra = {}) {
  const ctx = { console, ...extra };
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  vm.runInContext(src, ctx);
  return ctx;
}

const ctx = boot();
const T = vm.runInContext("WGTaxonomy", ctx);
// JSON round-trip crosses the vm realm and materialises the category `queries`
// getter, so host-side deepStrictEqual works on plain values.
const TAX = JSON.parse(vm.runInContext("JSON.stringify(WG_TAXONOMY)", ctx));

const words = (q) => q.trim().split(/\s+/).filter(Boolean).length;

console.log("Running Taxonomy Tests...\n");

// 1. The shape is valid: unique ids, labels, >=2-word queries everywhere.
{
  assert.strictEqual(TAX.version, 1, "taxonomy version must be 1");
  assert.ok(Array.isArray(TAX.categories) && TAX.categories.length > 0, "categories must be a non-empty array");
  const result = vm.runInContext("JSON.stringify(WGTaxonomy.validate())", ctx);
  const verdict = JSON.parse(result);
  assert.ok(verdict.ok, `validate() must pass, got: ${verdict.errors.join("; ")}`);
  console.log("✅ validate().ok — shape, unique ids, wordy queries");
}

// 2. Every category the Discover feed promises is present.
{
  const required = ["music-videos", "sports", "video-games", "science", "stock-market", "cannabis"];
  const ids = TAX.categories.map((c) => c.id);
  for (const id of required) assert.ok(ids.includes(id), `missing required category: ${id}`);
  for (const cat of TAX.categories) {
    assert.ok(cat.label && cat.icon && cat.blurb, `category ${cat.id} needs label/icon/blurb`);
    assert.ok(Array.isArray(cat.queries) && cat.queries.length > 0, `category ${cat.id} has no queries`);
  }
  console.log(`✅ all ${required.length} required categories present (${TAX.categories.length} total)`);
}

// 3. Each category has >=3 subs, each sub >=1 query, every query >=2 words.
{
  for (const cat of TAX.categories) {
    assert.ok(cat.subs.length >= 3, `category ${cat.id} needs >=3 subs, has ${cat.subs.length}`);
    const seen = new Set();
    for (const sub of cat.subs) {
      assert.ok(sub.id && sub.label, `category ${cat.id} has a sub without id/label`);
      assert.ok(!seen.has(sub.id), `duplicate sub id ${sub.id} in ${cat.id}`);
      seen.add(sub.id);
      assert.ok(Array.isArray(sub.queries) && sub.queries.length >= 1, `sub ${cat.id}/${sub.id} has no queries`);
      for (const q of sub.queries) {
        assert.strictEqual(typeof q, "string", `query in ${cat.id}/${sub.id} is not a string`);
        assert.ok(words(q) >= 2, `query too generic in ${cat.id}/${sub.id}: "${q}"`);
      }
    }
  }
  console.log("✅ >=3 subs per category, every sub query >=2 words, no duplicate sub ids");
}

// 4. The named subs from the contract exist with real queries.
{
  const named = {
    "music-videos": ["live-sessions", "music-documentaries", "vinyl-collecting", "covers-and-remixes"],
    science: ["astronomy", "physics", "biology"],
    "stock-market": ["news", "deep-dives", "earnings"],
    cannabis: ["growing", "culture", "news", "science"],
    technology: ["coding", "hardware", "retro-computing"],
  };
  for (const [catId, subIds] of Object.entries(named)) {
    const cat = TAX.categories.find((c) => c.id === catId);
    const have = cat.subs.map((s) => s.id);
    for (const subId of subIds) {
      assert.ok(have.includes(subId), `${catId} is missing sub ${subId}`);
      const sub = cat.subs.find((s) => s.id === subId);
      assert.ok(sub.queries.length >= 1 && sub.queries.every((q) => words(q) >= 2), `${catId}/${subId} queries weak`);
    }
  }
  console.log("✅ named subs exist with concrete queries");
}

// 5. categoryQueries is the deduped, stable union of sub queries.
{
  for (const cat of TAX.categories) {
    const expected = [];
    for (const sub of cat.subs) for (const q of sub.queries) if (!expected.includes(q)) expected.push(q);
    const got = Array.from(T.categoryQueries(cat.id));
    assert.deepStrictEqual(got, expected, `categoryQueries(${cat.id}) mismatch`);
    assert.deepStrictEqual(Array.from(cat.queries), expected, `category.queries getter mismatch for ${cat.id}`);
    const again = Array.from(T.categoryQueries(cat.id));
    assert.deepStrictEqual(again, got, `categoryQueries(${cat.id}) is not stable across calls`);
  }
  console.log("✅ categoryQueries = deduped stable union of sub queries");
}

// 6. defaultSlate: min(subs, limit) items, all from that category, deterministic.
{
  for (const cat of TAX.categories) {
    const pool = new Set(Array.from(T.categoryQueries(cat.id)));
    for (const limit of [1, 2, 3, cat.subs.length]) {
      const slate = Array.from(T.defaultSlate(cat.id, limit));
      assert.strictEqual(slate.length, Math.min(cat.subs.length, limit),
        `defaultSlate(${cat.id}, ${limit}) length`);
      assert.strictEqual(new Set(slate).size, slate.length, `defaultSlate(${cat.id}, ${limit}) repeats a query`);
      for (const q of slate) assert.ok(pool.has(q), `defaultSlate(${cat.id}) leaked foreign query: ${q}`);
      assert.deepStrictEqual(Array.from(T.defaultSlate(cat.id, limit)), slate, `defaultSlate(${cat.id}, ${limit}) is not deterministic`);
    }
  }
  console.log("✅ defaultSlate caps at min(subs, limit), stays in category, deterministic");
}

// 7. Unknown ids fall off cleanly instead of throwing.
{
  assert.strictEqual(T.categoryById("nope"), null);
  assert.strictEqual(T.subById("nope", "nope"), null);
  assert.strictEqual(T.subById("science", "nope"), null);
  assert.deepStrictEqual(Array.from(T.queriesFor("nope", "nope")), []);
  assert.deepStrictEqual(Array.from(T.queriesFor("science", "nope")), []);
  assert.deepStrictEqual(Array.from(T.defaultSlate("nope", 3)), []);
  const sub = T.subById("science", "astronomy");
  assert.strictEqual(sub.id, "astronomy");
  assert.deepStrictEqual(Array.from(T.queriesFor("science", "astronomy")), Array.from(sub.queries));
  console.log("✅ unknown ids → null / empty, known ids resolve");
}

// 8. Loads as a classic script: window gets both globals, no DOM needed.
{
  const windowObj = {};
  boot({ window: windowObj });
  assert.ok(windowObj.WG_TAXONOMY, "window.WG_TAXONOMY must be published");
  assert.ok(windowObj.WGTaxonomy && typeof windowObj.WGTaxonomy.validate === "function", "window.WGTaxonomy must expose validate");
  assert.ok(Array.isArray(windowObj.WG_TAXONOMY.categories), "window.WG_TAXONOMY must carry categories");
  console.log("✅ classic script publishes window.WG_TAXONOMY and window.WGTaxonomy without DOM");
}

console.log("\nAll Taxonomy Tests Passed.");
