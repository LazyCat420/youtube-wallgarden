/**
 * Music-player seed hydration parser for `/music-api/*` endpoints.
 * Publishes `WGMusicSeeds` with: `parseMusicPlayerPayloads`, `fetchAndParseMusicPlayerSeeds`.
 * Field units: `play_count` is a non-negative integer; `avg_completion` is a 0..1 float.
 */
{
    "use strict";

    function unwrapList(data, key) {
        if (Array.isArray(data)) return data;
        if (data && Array.isArray(data[key])) return data[key];
        return [];
    }

    function finiteNonNeg(val) {
        const n = Number(val);
        return Number.isFinite(n) && n > 0 ? n : 0;
    }

    function clampUnit(val) {
        const n = Number(val);
        if (!Number.isFinite(n) || n <= 0) return 0;
        return n > 1 ? 1 : n;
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
            const plays = finiteNonNeg(row.play_count);
            const ytLikes = finiteNonNeg(row.youtubeLikes);
            const taste = finiteNonNeg(row.tasteScore);
            const trackCnt = finiteNonNeg(row.track_count);
            if (plays > 0 || ytLikes > 0 || taste > 0 || trackCnt > 0) {
                scored.push({ a, score: plays * 5 + ytLikes * 4 + taste * 3 + Math.log10(trackCnt + 1) });
            }
        });
        scored.sort((x, y) => (y.score - x.score) || x.a.localeCompare(y.a))
            .slice(0, 120)
            .forEach((item) => artists.add(item.a));
    }

    function extractVideoId(row) {
        const direct = row.youtube_id || row.video_id || row.id || "";
        if (direct) return String(direct);
        const ref = String(row.track_id || row.path || "");
        const m = ref.match(/^youtube:\/\/([A-Za-z0-9_-]{11})$/i);
        return m ? m[1] : "";
    }

    function addDiscoveredGraph(discovered, cleanArtist, blockedArtists, artists, addTrackRow) {
        unwrapList(discovered, "tracks").forEach((r) => addTrackRow(r, false));
        const nodes = discovered && Array.isArray(discovered.nodes) ? discovered.nodes : [];
        const genreNames = new Set();
        const artistNodes = [];
        nodes.forEach((node) => {
            if (!node) return;
            const nm = cleanArtist(node.name || node.id || "");
            if (!nm) return;
            if (String(node.group || "").toLowerCase() === "genre") {
                genreNames.add(nm);
                return;
            }
            if (blockedArtists.has(nm)) return;
            const score = finiteNonNeg(node.play_count) * 5 + finiteNonNeg(node.youtubeLikes) * 4 + finiteNonNeg(node.tasteScore) * 3;
            artistNodes.push({ a: nm, score });
        });
        const scored = artistNodes.filter((n) => n.score > 0).sort((x, y) => (y.score - x.score) || x.a.localeCompare(y.a));
        const chosen = scored.length > 0 ? scored.slice(0, 60) : artistNodes.slice(0, 40);
        chosen.forEach((item) => artists.add(item.a));

        const links = discovered && Array.isArray(discovered.links) ? discovered.links : [];
        const seedSet = new Set(Array.from(artists));
        let linkedAdded = 0;
        links.forEach((link) => {
            if (!link || linkedAdded >= 40) return;
            const s = cleanArtist(link.source || "");
            const t = cleanArtist(link.target || "");
            if (!s || !t || genreNames.has(s) || genreNames.has(t)) return;
            if (seedSet.has(s) && !blockedArtists.has(t) && !artists.has(t)) {
                artists.add(t);
                linkedAdded += 1;
            } else if (seedSet.has(t) && !blockedArtists.has(s) && !artists.has(s)) {
                artists.add(s);
                linkedAdded += 1;
            }
        });
    }

    function parseMusicPlayerPayloads(payloads, cleanArtist, nonMusicRe) {
        if (!payloads || typeof payloads !== "object") return null;
        const hasAnyPayload = payloads.favorites != null || payloads.popular != null ||
            payloads.recent != null || payloads.artistStats != null || payloads.discovered != null;
        if (!hasAnyPayload) return null;

        const blockedArtists = new Set();
        const artists = new Set();
        const tracks = [];
        const seenTracks = new Set();

        scoreArtistStats(payloads.artistStats, cleanArtist, blockedArtists, artists);

        const addTrackRow = (row, isFavorite) => {
            if (!row) return;
            const a = cleanArtist(row.artist || row.channel || row.source_artist || "");
            if (a && !blockedArtists.has(a)) artists.add(a);
            const title = (row.title || "").trim();
            const vid = extractVideoId(row);
            const playCount = finiteNonNeg(row.play_count);
            const completion = clampUnit(row.avg_completion);
            if (a && title && !blockedArtists.has(a) && !(nonMusicRe && nonMusicRe.test(title))) {
                const key = `${a}::${title.toLowerCase()}`;
                if (!seenTracks.has(key)) {
                    seenTracks.add(key);
                    const score = playCount * (0.5 + completion) + (isFavorite ? 2 : 0);
                    tracks.push({ artist: a, title, videoId: vid, playCount, completion, score });
                }
            }
        };

        unwrapList(payloads.favorites, "favorites").forEach((r) => addTrackRow(r, true));
        unwrapList(payloads.popular, "tracks").forEach((r) => addTrackRow(r, false));
        unwrapList(payloads.recent, "tracks").forEach((r) => addTrackRow(r, false));
        addDiscoveredGraph(payloads.discovered, cleanArtist, blockedArtists, artists, addTrackRow);

        tracks.sort((x, y) => (y.score - x.score) || (y.playCount - x.playCount));
        return {
            artists: Array.from(artists),
            tracks: tracks.slice(0, 40).map(({ artist, title, videoId, playCount, completion }) => ({
                artist, title, videoId, playCount, completion
            })),
            blockedArtists: Array.from(blockedArtists),
            updatedAt: Date.now()
        };
    }

    async function fetchAndParseMusicPlayerSeeds(fetchFn, cleanArtist, nonMusicRe) {
        if (typeof fetchFn !== "function") return null;
        const fetchJson = async (url) => {
            const controller = typeof AbortController !== "undefined" ? new AbortController() : null;
            const tid = controller ? setTimeout(() => controller.abort(), 4000) : null;
            try {
                const host = typeof window !== "undefined" ? window : globalThis;
                const resp = await fetchFn.call(host, url, controller ? { signal: controller.signal } : undefined);
                if (tid) clearTimeout(tid);
                if (resp && resp.ok) return await resp.json();
            } catch (_e) {
                if (tid) clearTimeout(tid);
            }
            return null;
        };
        const [favorites, recent, popular, artistStats, discovered] = await Promise.all([
            fetchJson("/music-api/favorites"),
            fetchJson("/music-api/music/history/recent?limit=40"),
            fetchJson("/music-api/music/history/popular?limit=40"),
            fetchJson("/music-api/artists/stats"),
            fetchJson("/music-api/graph/discovered?limit=30")
        ]);
        return parseMusicPlayerPayloads({ favorites, recent, popular, artistStats, discovered }, cleanArtist, nonMusicRe);
    }

    const api = { parseMusicPlayerPayloads, fetchAndParseMusicPlayerSeeds };
    if (typeof window !== "undefined") window.WGMusicSeeds = api;
    if (typeof globalThis !== "undefined") globalThis.WGMusicSeeds = api;
}
