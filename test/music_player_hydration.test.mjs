import assert from "node:assert";
import { boot } from "./_boot.mjs";

console.log("Running Music Player Hydration Tests...\n");

{
  const { get, state, ctx } = boot();
  const hydrateMusicPlayerSeeds = get("hydrateMusicPlayerSeeds");
  assert.strictEqual(typeof hydrateMusicPlayerSeeds, "function");

  const origFetch = ctx.fetch;
  ctx.fetch = async (url) => {
    const u = String(url);
    if (u.includes("/music-api/artists/stats")) {
      return {
        ok: true,
        json: async () => ({
          artists: [
            { artist: "Boards of Canada", track_count: 14, tasteScore: 0.92, youtubeLikes: 5 },
            { artist: "Aphex Twin", track_count: 9, tasteScore: 0.85, youtubeLikes: 3 },
          ],
        }),
      };
    }
    if (u.includes("/music-api/graph/discovered")) {
      return {
        ok: true,
        json: async () => ({
          nodes: [
            { id: "n1", name: "Autechre", genre: "IDM" },
            { id: "n2", name: "Squarepusher", genre: "Electronic" },
          ],
          links: [{ source: "Autechre", target: "Squarepusher" }],
        }),
      };
    }
    if (u.includes("/music-api/favorites")) {
      return {
        ok: true,
        json: async () => ([
          { youtube_id: "ytFav001", artist: "Boards of Canada", title: "Roygbiv", rating: 5 },
        ]),
      };
    }
    if (u.includes("/music-api/music/history/popular")) {
      return {
        ok: true,
        json: async () => ([
          { youtube_id: "ytPop001", artist: "Aphex Twin", title: "Xtal", play_count: 18, avg_completion: 0.95 },
        ]),
      };
    }
    if (u.includes("/music-api/music/history/recent")) {
      return { ok: true, json: async () => ([]) };
    }
    return { ok: false, json: async () => ({}) };
  };

  await hydrateMusicPlayerSeeds(true);
  ctx.fetch = origFetch;

  const seeds = state.musicPlayerSeeds;
  assert.ok(seeds, "musicPlayerSeeds populated");
  const artistNames = (seeds.artists || []).map(a => String(a).toLowerCase());
  assert.ok(artistNames.includes("boards of canada"), "parsed artists/stats wrapper object");
  assert.ok(artistNames.includes("aphex twin"), "parsed second artists/stats entry");
  assert.ok(artistNames.includes("autechre"), "parsed graph/discovered nodes");
  assert.ok(artistNames.includes("squarepusher"), "parsed graph/discovered linked artist");
  const trackIds = (seeds.tracks || []).map(t => t.videoId);
  assert.ok(trackIds.includes("ytFav001"), "parsed favorites youtube_id into videoId");
  assert.ok(trackIds.includes("ytPop001"), "parsed popular track youtube_id into videoId");
}

console.log("All Music Player Hydration Tests passed!");
