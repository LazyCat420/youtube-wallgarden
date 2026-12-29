import assert from "node:assert";
import { boot } from "./_boot.mjs";

console.log("Running Music Player Hydration Tests...\n");

// 1. Exclusive artistStats + exclusive graph link + track ordering with missing avg_completion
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
            { artist: "StatsOnlyArtist", track_count: 14, tasteScore: 0.92, youtubeLikes: 5 },
            { artist: "Boards of Canada", track_count: 9, tasteScore: 0.85, youtubeLikes: 3 },
          ],
        }),
      };
    }
    if (u.includes("/music-api/graph/discovered")) {
      return {
        ok: true,
        json: async () => ({
          nodes: [{ id: "n1", name: "Autechre", genre: "IDM" }],
          links: [{ source: "Autechre", target: "LinkedOnlyArtist" }],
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
          { youtube_id: "ytPopLow", artist: "Aphex Twin", title: "Pulsewidth", play_count: 2 },
          { youtube_id: "ytPopHigh", artist: "Aphex Twin", title: "Xtal", play_count: 20 },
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
  assert.ok(artistNames.includes("statsonlyartist"), "exclusive artists/stats entry hydrated");
  assert.ok(artistNames.includes("linkedonlyartist"), "exclusive graph link target hydrated");
  assert.ok(artistNames.includes("autechre"), "graph node hydrated");
  const trackIds = (seeds.tracks || []).map(t => t.videoId);
  assert.strictEqual(trackIds[0], "ytPopHigh", "omitted avg_completion still sorts higher play_count first");
  assert.ok(trackIds.includes("ytFav001"), "favorite youtube_id preserved");
}

// 2. Blocked-only authoritative music response clears stale positive seeds
{
  const { get, state, ctx } = boot();
  state.musicPlayerSeeds = {
    artists: ["Stale Artist"],
    tracks: [{ artist: "Stale Artist", title: "Old Track", videoId: "old1" }],
    blockedArtists: [],
    updatedAt: 1,
  };
  const origFetch = ctx.fetch;
  ctx.fetch = async (url) => {
    const u = String(url);
    if (u.includes("/music-api/artists/stats")) {
      return {
        ok: true,
        json: async () => ({
          artists: [{ artist: "Stale Artist", is_blocked: true }],
        }),
      };
    }
    return { ok: true, json: async () => ([]) };
  };

  await get("hydrateMusicPlayerSeeds")(true);
  ctx.fetch = origFetch;

  assert.deepStrictEqual(Array.from(state.musicPlayerSeeds.artists), [], "blocked-only response clears stale positive artists");
  assert.deepStrictEqual(Array.from(state.musicPlayerSeeds.tracks), [], "blocked-only response clears stale positive tracks");
  assert.ok(state.musicPlayerSeeds.blockedArtists.includes("stale artist"), "blocked-only response records blocked artist");
}

// 3. Real /music-api shapes: genre ID/name exclusion, generic id vs track_id, scored nodes, and v2 cache invalidation
{
  const { get, state, ctx, store } = boot();
  ctx.fetch = async (url) => {
    const u = String(url);
    if (u.includes("/music-api/music/history/recent")) {
      return {
        ok: true,
        json: async () => ([
          { id: 42, track_id: "youtube://iTu7cPQ1X4s", artist: "Cecil Payne", title: "Slide Hampton", source: "youtube" },
          { id: 99, artist: "Sun Ra", title: "Round Midnight" },
        ]),
      };
    }
    if (u.includes("/music-api/graph/discovered")) {
      return {
        ok: true,
        json: async () => ({
          nodes: [
            { id: "synthwave", name: "synthwave", group: "genre", tasteScore: 0 },
            { id: "hip-hop", name: "Hip Hop", group: "genre", tasteScore: 0 },
            { id: "Unplayed Manual", name: "Unplayed Manual", group: "artist", tasteScore: 0, youtubeLikes: 0 },
            { id: "MF Doom", name: "MF Doom", group: "artist", tasteScore: 0.45, youtubeLikes: 2 },
          ],
          links: [
            { source: "synthwave", target: "Timecop1983" },
            { source: "MF Doom", target: "hip-hop" },
          ],
        }),
      };
    }
    return { ok: true, json: async () => ([]) };
  };

  // Pre-v2 cached seeds without `v: 2` must NOT short-circuit fresh hydration.
  state.musicPlayerSeeds = { artists: ["hip-hop", "stale"], tracks: [], blockedArtists: [], updatedAt: Date.now() };
  await get("hydrateMusicPlayerSeeds")(false);
  const seeds = state.musicPlayerSeeds;
  assert.strictEqual(seeds.v, 2, "hydrated seeds stamped with schema v:2");
  assert.ok(seeds.artists.includes("mf doom"), "scored artist node retained");
  assert.ok(!seeds.artists.includes("synthwave") && !seeds.artists.includes("hip hop") && !seeds.artists.includes("hip-hop"), "genre IDs and names must not leak into artists");
  assert.ok(!seeds.artists.includes("unplayed manual"), "zero-score manual node skipped when scored artist nodes exist");
  const cecil = seeds.tracks.find((t) => t.artist === "cecil payne");
  const sunRa = seeds.tracks.find((t) => t.artist === "sun ra");
  assert.strictEqual(cecil && cecil.videoId, "iTu7cPQ1X4s", "youtube:// track_id wins over generic numeric row id");
  assert.strictEqual(sunRa && sunRa.videoId, "", "non-YouTube numeric id does not populate videoId");

  // loadState drops pre-v2 stored music_player_seeds.
  store.set("wallgarden_default_music_player_seeds", JSON.stringify({ artists: ["hip-hop"], tracks: [], updatedAt: Date.now() }));
  store.set("wallgarden_default_channels", "[]");
  store.set("wallgarden_default_topics", "[]");
  store.set("wallgarden_default_blocked_channels", "[]");
  ctx.hydrateBootSettingsUI = () => {};
  ctx.migrateTopicsToGraph = () => {};
  get("loadState")();
  assert.strictEqual(state.musicPlayerSeeds, null, "loadState invalidates pre-v2 cached music seeds");
}

console.log("All Music Player Hydration Tests passed!");
