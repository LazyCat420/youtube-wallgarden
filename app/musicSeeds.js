/**
 * Music-player seed hydration parser for `/music-api/*` endpoints.
 * Classic script (zero DOM access), publishing `WGMusicSeeds`.
 */
{
    "use strict";

    function unwrapList(data, key) {
        if (Array.isArray(data)) return data;
        if (data && Array.isArray(data[key])) return data[key];
        return [];
    }

    function scoreArtistStats(artistStats, cleanArtist, blockedArtists, artists) {
        const statsList = unwrapList(artistStats, "artists");
        const scored = [];
        statsList.forEach((row) => {
            if (!row) return;
            const a = cleanArtist(row.artist || row.name || "");
            if (!a) return;
            if (row.is_blocked) {
                blockedArtists.add(a);
                return;
            }
            const plays = Number(row.play_count || 0);
            const ytLikes = Number(row.youtubeLikes || 0);
            const taste = Number(row.tasteScore || 0);
            const trackCnt = Number(row.track_count || 0);
            if (plays > 0 || ytLikes > 0 || taste > 0 || trackCnt > 0) {
                scored.push({ a, score: plays * 5 + ytLikes * 4 + taste * 3 + Math.log10(trackCnt + 1) });
            }
        });
        scored.sort((x, y) => y.score - x.score).slice(0, 120).forEach((item) => artists.add(item.a));
    }

    function addDiscoveredGraph(discovered, cleanArtist, blockedArtists, artists, addTrackRow) {
        unwrapList(discovered, "tracks").forEach(addTrackRow);
        const nodes = discovered && Array.isArray(discovered.nodes) ? discovered.nodes : [];
        nodes.slice(0, 80).forEach((node) => {
            if (!node) return;
            const a = cleanArtist(node.name || node.id || "");
            if (a && !blockedArtists.has(a)) artists.add(a);
        });
        const links = discovered && Array.isArray(discovered.links) ? discovered.links : [];
        const seedSet = new Set(Array.from(artists));
        links.forEach((link) => {
            if (!link) return;
            const s = cleanArtist(link.source || "");
            const t = cleanArtist(link.target || "");
            if (s && t && seedSet.has(s) && !blockedArtists.has(t)) artists.add(t);
            else if (s && t && seedSet.has(t) && !blockedArtists.has(s)) artists.add(s);
        });
    }

    function parseMusicPlayerPayloads(payloads, cleanArtist, nonMusicRe) {
        const blockedArtists = new Set();
        const artists = new Set();
        const tracks = [];
        const seenTracks = new Set();

        scoreArtistStats(payloads.artistStats, cleanArtist, blockedArtists, artists);

        const addTrackRow = (row) => {
            if (!row) return;
            const a = cleanArtist(row.artist || row.channel || row.source_artist || "");
            if (a && !blockedArtists.has(a)) artists.add(a);
            const title = (row.title || "").trim();
            const vid = row.youtube_id || row.video_id || row.id || "";
            const playCount = Number(row.play_count || 0);
            const completion = Number(row.avg_completion || 0);
            if (a && title && !blockedArtists.has(a) && !(nonMusicRe && nonMusicRe.test(title))) {
                const key = `${a}::${title.toLowerCase()}`;
                if (!seenTracks.has(key)) {
                    seenTracks.add(key);
                    tracks.push({ artist: a, title, videoId: vid, playCount, completion });
                }
            }
        };

        unwrapList(payloads.favorites, "favorites").forEach(addTrackRow);
        unwrapList(payloads.popular, "tracks").forEach(addTrackRow);
        unwrapList(payloads.recent, "tracks").forEach(addTrackRow);
        addDiscoveredGraph(payloads.discovered, cleanArtist, blockedArtists, artists, addTrackRow);

        tracks.sort((x, y) => ((y.playCount || 0) * (0.5 + (y.completion || 0))) - ((x.playCount || 0) * (0.5 + (x.completion || 0))));
        if (artists.size === 0 && tracks.length === 0) return null;
        return {
            artists: Array.from(artists),
            tracks: tracks.slice(0, 40),
            blockedArtists: Array.from(blockedArtists),
            updatedAt: Date.now()
        };
    }

    const api = { parseMusicPlayerPayloads };
    if (typeof window !== "undefined") window.WGMusicSeeds = api;
    if (typeof globalThis !== "undefined") globalThis.WGMusicSeeds = api;
}
