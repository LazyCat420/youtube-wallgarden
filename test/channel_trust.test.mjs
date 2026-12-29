import assert from "node:assert";
import { boot } from "./_boot.mjs";

console.log("Running Channel Trust Client Tests...\n");

{
  const { get, ctx } = boot();
  const CT = get("WGChannelTrust");
  assert.ok(CT, "WGChannelTrust loaded in boot context");
  CT.resetCache();

  const origFetch = ctx.fetch;
  ctx.fetch = async (url) => {
    const u = String(url);
    if (u.includes("/sync/trust/graph")) {
      return {
        ok: true,
        json: async () => ({
          totalTrusted: 2,
          tiers: { seed: 1, endorsed_1hop: 1 },
          topChannels: [
            {
              key: "UCgardener1",
              channelId: "UCgardener1",
              name: "Charles Dowding",
              tier: "seed",
              trustScore: 0.92,
              joinedYear: 2009,
              provenance: ["Liked channel", "Since 2009"],
              topics: ["no till gardening", "composting"],
            },
          ],
        }),
      };
    }
    if (u.includes("/sync/trust/channels")) {
      return {
        ok: true,
        json: async () => ({
          topic: "no till gardening",
          channels: [
            {
              key: "UCrust1",
              channelId: "UCrust1",
              name: "Jon Gjengset",
              tier: "community_vetted",
              trustScore: 0.88,
              joinedYear: 2012,
              provenance: ["HN 180pts"],
            },
          ],
          videos: [
            {
              id: "vidTrust001",
              title: "No-Till Bed Prep Full Walkthrough",
              channelId: "UCgardener1",
              channelName: "Charles Dowding",
              published: 1700000000000,
              trustScore: 0.92,
              trustProvenance: ["Liked channel", "Since 2009"],
            },
          ],
        }),
      };
    }
    return { ok: false, json: async () => ({}) };
  };

  await CT.loadTrustGraph(true);

  const byId = CT.getChannelTrust("UCgardener1", "");
  assert.strictEqual(byId.trustScore, 0.92, "lookup by channelId returns trustScore");
  assert.strictEqual(byId.joinedYear, 2009, "lookup returns joinedYear");

  const byName = CT.getChannelTrust("", "  charles dowding  ");
  assert.strictEqual(byName.trustScore, 0.92, "lookup by normalized name succeeds");

  const miss = CT.getChannelTrust("UCunknown", "Unknown Channel");
  assert.strictEqual(miss.trustScore, 0, "unknown channel returns trustScore 0");
  assert.strictEqual(miss.tier, "unknown", "unknown channel returns tier 'unknown'");

  const videos = await CT.fetchTrustedSupplyForTopic("no till gardening", 5);
  assert.strictEqual(videos.length, 1, "fetched 1 trusted supply video");
  assert.strictEqual(videos[0]._form, "trusted-channel", "video tagged with trusted-channel form");
  assert.strictEqual(videos[0]._trustScore, 0.92, "video preserves trust score");
  const hydrated = CT.getChannelTrust("UCrust1", "");
  assert.strictEqual(hydrated.trustScore, 0.88, "topic fetch populates channel trust cache");

  ctx.fetch = origFetch;
}

console.log("All Channel Trust Client Tests passed!");
