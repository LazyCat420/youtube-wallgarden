// Channel gossip gate (plan/gossip_channel_suppression.md Steps 1-3): gossip
// is a channel FORMAT, not a topic. Pins the profile builder, the music
// evidence exemption, the deterministic score/threshold, the ledger reasons
// (`channel-gossip`, `channel-gossip-similar`) and the fixture precision on
// the labelled channel set in fixtures/channel_gossip.json.
import assert from "node:assert";
import fs from "node:fs";
import { boot, plain } from "./_boot.mjs";

const fixture = JSON.parse(fs.readFileSync(new URL("./fixtures/channel_gossip.json", import.meta.url), "utf8"));

const { get, state, ctx } = boot();

const buildChannelProfiles = get("buildChannelProfiles");
const channelGossipScore = get("channelGossipScore");
const shouldDropGossipChannel = get("shouldDropGossipChannel");
const channelMusicEvidence = get("channelMusicEvidence");
const isMusicDiscoveryTopic = get("isMusicDiscoveryTopic");
const recordChannelNegative = get("recordChannelNegative");
const revokeChannelNegative = get("revokeChannelNegative");
const isChannelGossipSimilar = get("isChannelGossipSimilar");
const gate = get("gateAndRankDiscoveryVideos");
const applyRemote = get("_wgApplyRemoteFields");
const syncSnapshot = get("_wgSyncSnapshot");
const blockedSyncMap = get("blockedChannelSyncMap");
const tombstoneBlockedChannel = get("tombstoneBlockedChannel");
const saveBlocked = get("saveBlocked");
const policyFor = get("getTopicPolicy");
const invalidateLiked = get("invalidateLikedChannelCache");
const flush = ctx.window.wgFlushFeedCandidates;
const buffered = ctx.window.wgFeedCandidates;
const DAY = 86400e3;
const now = Date.now();

// Every block of tests starts from a bare profile; the profile cache and the
// learned negatives are state, not fixtures.
const resetState = () => {
    state.channelProfiles = {};
    state.channelNegatives = {};
    state.ratingStates = {};
    state.channels = [];
    state.blockedChannels = [];
    state.blockedChannelTombstones = {};
    invalidateLiked();
};

const likeChannel = (channelName, channelId) => {
    state.ratingStates = {
        like1: { r: 5, t: Date.now(), v: { id: "like1", channelId, channelName } },
    };
    invalidateLiked();
};

const video = (id, channelName, channelId, title) => ({
    id, title, channelName, channelId,
    duration: 700, viewCount: 250000, published: now - 2 * DAY,
    _form: "broad", _topic: "hip hop",
});

console.log("Running Channel Gossip Gate Tests...\n");

// 1. buildChannelProfiles: keyed by channelId or lowercased name, titles and
// durations capped at 10, duplicates collapsed, subs/verified/topics/forms kept.
{
    resetState();
    const videos = [];
    for (let i = 1; i <= 12; i++) {
        videos.push({
            id: `p${i}`,
            // i=2 repeats i=1's title: dedupe, then the cap at 10.
            title: i === 2 ? "Trap House 1" : `Trap House ${i}`,
            channelName: "Project Pat - Topic",
            channelId: "UCpat",
            duration: 180 + i * 10,
            channelSubs: 1000 * i,
            channelVerified: i === 1,
            _topic: "hip hop",
            _form: i % 2 ? "recent" : "broad",
        });
    }
    videos.push({ id: "k1", title: "Raku kiln firing start to finish", channelName: "Kiln Works", duration: 1200, _topic: "joinery", _form: "depth" });
    videos.push({ id: "k2", title: "Raku kiln firing start to finish", channelName: "Kiln Works", duration: 900, _form: "depth" });

    const profiles = plain(buildChannelProfiles(videos));
    assert.deepStrictEqual(Object.keys(profiles).sort(), ["UCpat", "kiln works"], "keyed by channelId, else lowercased name");

    const pat = profiles.UCpat;
    assert.strictEqual(pat.name, "Project Pat - Topic");
    assert.strictEqual(pat.channelId, "UCpat");
    assert.strictEqual(pat.titles.length, 10, "titles capped at 10");
    assert.strictEqual(new Set(pat.titles).size, 10, "duplicate titles collapsed");
    assert.strictEqual(pat.durations.length, 10, "durations capped at 10");
    assert.ok(pat.durations.every(d => typeof d === "number" && Number.isFinite(d)));
    assert.strictEqual(pat.subs, 12000, "largest subscriber count kept");
    assert.strictEqual(pat.verified, true);
    assert.deepStrictEqual(pat.topics, ["hip hop"]);
    assert.deepStrictEqual(pat.forms.sort(), ["broad", "recent"]);
    assert.ok(typeof pat.t === "number" && pat.t > 0);

    const kiln = profiles["kiln works"];
    assert.strictEqual(kiln.name, "Kiln Works");
    assert.strictEqual(kiln.channelId, "", "name-only channel has no id");
    assert.strictEqual(kiln.titles.length, 1, "same-title batch deduped");
    assert.deepStrictEqual(kiln.topics, ["joinery"]);
    assert.deepStrictEqual(kiln.forms, ["depth"]);
    console.log("✅ buildChannelProfiles: grouping, 10-title/duration cap, dedupe, subs/verified/topics/forms");
}

// 2. channelMusicEvidence: the hard exemptions are 1, title/name hints 0.8,
// a plain gossip channel 0.
{
    resetState();
    const topic = { name: "Project Pat - Topic", titles: ["Trap House"], durations: [180], forms: [] };
    assert.strictEqual(channelMusicEvidence(topic, {}), 1, '"- Topic" is hard music evidence');

    const hint = { name: "Some Channel", titles: ["Song Name (Official Audio)"], durations: [], forms: [] };
    assert.strictEqual(channelMusicEvidence(hint, {}), 0.8, "WG_MUSIC_TITLE_HINT_RE title = 0.8");

    likeChannel("The Shade Room", "UCshade");
    const liked = { name: "The Shade Room", titles: ["Nicki Minaj Responds to Rumors"], durations: [], forms: [] };
    assert.strictEqual(channelMusicEvidence(liked, {}), 1, "liked channel = 1");
    assert.strictEqual(channelMusicEvidence(liked, { likedExempt: true }), 1, "ctx.likedExempt = 1");

    const allow = { name: "NPR Music", titles: ["Tiny Desk Concert: Juvenile"], durations: [], forms: [] };
    assert.strictEqual(channelMusicEvidence(allow, {}), 1, "music-media allowlist = 1");
    assert.strictEqual(channelMusicEvidence({ name: "NardwuarServiette", titles: ["Nardwuar vs. Kendrick Lamar"], durations: [], forms: [] }, {}), 1, "allowlist matches with spaces removed");

    resetState();
    const gossip = {
        name: "The Shade Room",
        titles: ["Nicki Minaj Responds to Rumors", "Drake and Kendrick Beef Explained"],
        durations: [700, 700], forms: [],
    };
    assert.strictEqual(channelMusicEvidence(gossip, {}), 0, "gossip channel has no music evidence");
    console.log("✅ channelMusicEvidence: - Topic/liked/allowlist = 1, title hint = 0.8, gossip = 0");
}

// 3. channelGossipScore: gossip high, music channels <= 0.
{
    resetState();
    const gossip = {
        name: "The Shade Room",
        titles: [
            "Nicki Minaj Responds to Rumors",
            "Drake and Kendrick Beef Explained",
            "Cardi B Claps Back at Fan",
            "Offset Addresses Breakup Drama",
            "Megan Thee Stallion Breaks Silence",
            "Lil Baby Accused of Shade",
        ],
        durations: [700, 700, 700, 700, 700, 700], forms: [],
    };
    const gossipScore = channelGossipScore(gossip, {});
    assert.ok(gossipScore > 0.45, `gossip channel scores high (got ${gossipScore})`);

    const music = { name: "Project Pat - Topic", titles: ["Trap House"], durations: [180], forms: [] };
    assert.ok(channelGossipScore(music, {}) <= 0, "music-evidenced channel scores low");

    const allow = { name: "Genius", titles: ["Kendrick Lamar Not Like Us Lyrics Breakdown"], durations: [300], forms: [] };
    assert.ok(channelGossipScore(allow, {}) <= 0, "allowlisted channel scores low");
    console.log("✅ channelGossipScore: gossip > 0.45, music/allowlist <= 0");
}

// 4. shouldDropGossipChannel: drop gossip on a music topic, never drop music,
// liked or a neutral channel with no gossip signal.
{
    resetState();
    const gossip = {
        name: "Say Cheese",
        titles: [
            "Chris Brown Reacts to Leaked Track",
            "Saweetie Calls Out Ex on Podcast",
            "GloRilla Addresses Beef With Rival",
            "Summer Walker Breaks Silence on Drama",
            "Ari Fletcher Exposes DMs",
        ],
        durations: [700, 700, 700, 700, 700], forms: [],
    };
    const onMusic = plain(shouldDropGossipChannel(gossip, "hip hop", {}));
    assert.strictEqual(onMusic.drop, true);
    assert.strictEqual(onMusic.reason, "channel-gossip");
    assert.strictEqual(onMusic.evidence.threshold, 0.45, "music topic uses the 0.45 threshold");
    assert.strictEqual(onMusic.evidence.exempt, false);
    assert.ok(onMusic.evidence.titleHitRate > 0.25);

    const music = { name: "Project Pat - Topic", titles: ["Trap House"], durations: [180], forms: [] };
    const musicVerdict = plain(shouldDropGossipChannel(music, "hip hop", {}));
    assert.strictEqual(musicVerdict.drop, false, "a - Topic channel is never dropped");
    assert.strictEqual(musicVerdict.evidence.exempt, true);

    const liked = { name: "The Shade Room", titles: ["Nicki Minaj Responds to Rumors"], durations: [700], forms: [] };
    assert.strictEqual(plain(shouldDropGossipChannel(liked, "hip hop", { likedExempt: true })).drop, false, "liked channel is never dropped");

    const neutral = { name: "Kiln Works", titles: ["Raku kiln firing start to finish"], durations: [1200], forms: [] };
    const neutralVerdict = plain(shouldDropGossipChannel(neutral, "joinery", {}));
    assert.strictEqual(neutralVerdict.drop, false, "no gossip signal means no drop");
    assert.ok(neutralVerdict.score < 0.45, `a long-format neutral channel stays under the music threshold (got ${neutralVerdict.score})`);
    assert.strictEqual(neutralVerdict.evidence.titleHitRate, 0);
    console.log("✅ shouldDropGossipChannel: gossip drops, music/liked/neutral kept");
}

// 5. isMusicDiscoveryTopic: genres are music topics; crafts and hobbies are not.
{
    for (const topic of ["hip hop", "rap", "synthwave"]) {
        assert.strictEqual(isMusicDiscoveryTopic(topic), true, `"${topic}" is a music topic`);
    }
    for (const topic of ["joinery", "fish tanks"]) {
        assert.strictEqual(isMusicDiscoveryTopic(topic), false, `"${topic}" is not a music topic`);
    }
    console.log("✅ isMusicDiscoveryTopic: genres true, joinery/fish tanks false");
}

// 6. gateAndRankDiscoveryVideos: gossip rows carry `channel-gossip` in the
// ledger, music rows survive, a liked gossip-shaped channel survives.
{
    resetState();
    likeChannel("The Shade Room", "UCshade");
    await flush();
    const videos = [
        video("g1", "Say Cheese", "UCsay", "Chris Brown Reacts to Leaked Track"),
        video("g2", "Say Cheese", "UCsay", "Ari Fletcher Exposes DMs"),
        video("g3", "Big Ak News", "UCak", "Rapper Claims Label Stole Album"),
        video("g4", "The Shade Room", "UCshade", "Nicki Minaj Responds to Rumors"),
        video("m1", "Project Pat - Topic", "UCpat", "Trap House"),
        video("m2", "Project Pat - Topic", "UCpat", "Chicken Heads"),
        video("m3", "Sia", "UCsia", "Sia - Chandelier (Official Video)"),
        video("m4", "Sia", "UCsia", "Sia - Cheap Thrills (Official Audio)"),
    ];
    const ranked = gate(videos, "hip hop", policyFor("hip hop"));
    const ids = new Set(ranked.map(v => v.id));
    assert.ok(!ids.has("g1") && !ids.has("g2") && !ids.has("g3"), "gossip candidates do not reach the ranked output");
    for (const id of ["g4", "m1", "m2", "m3", "m4"]) {
        assert.ok(ids.has(id), `${id} survives the gate`);
    }

    const rows = buffered().filter(r => videos.some(v => v.id === r.video_id));
    const byId = Object.fromEntries(rows.map(r => [r.video_id, r]));
    for (const id of ["g1", "g2", "g3"]) {
        const row = byId[id];
        assert.ok(row, `${id} has a ledger row`);
        assert.strictEqual(row.rejected, "channel-gossip");
        assert.strictEqual(row.channel_gate, "channel-gossip", "the gate reason is stamped on the row");
        assert.strictEqual(row.accepted, false);
        assert.ok(typeof row.channel_score === "number" && row.channel_score > 0.45, `channel_score recorded (${row.channel_score})`);
        assert.ok(row.channel_evidence && typeof row.channel_evidence.titleHitRate === "number", "channel evidence recorded");
    }
    for (const id of ["g4", "m1", "m2", "m3", "m4"]) {
        const row = byId[id];
        assert.ok(row, `${id} has a ledger row`);
        assert.strictEqual(row.accepted, true, `${id} accepted`);
        assert.strictEqual(row.rejected, null);
        assert.strictEqual(row.channel_gate, null);
    }
    await flush();
    console.log("✅ gateAndRankDiscoveryVideos: gossip rejected `channel-gossip`, music + liked kept");
}

// 7. Learned negative: a block teaches a signature; an unseen channel sharing
// the signature is `channel-gossip-similar`; liked and music channels sharing
// the same tokens are kept.
{
    resetState();
    const titles = [
        "Nicki Minaj and Drake studio session",
        "Kendrick Lamar album rollout",
        "Lil Wayne tour announcement",
    ];
    recordChannelNegative("The Shade Room", "UCshade", "block", titles);
    const sig = state.channelNegatives.UCshade;
    assert.ok(sig && Array.isArray(sig.tokens) && sig.tokens.length >= 2, "block records a token signature");
    assert.strictEqual(sig.source, "block");
    assert.strictEqual(sig.channelName, "The Shade Room");

    const similarVideos = titles.map((title, i) => ({ id: `c${i}`, title, channelName: "Culture Desk", channelId: "UCculture" }));
    const similarProfile = plain(buildChannelProfiles(similarVideos)).UCculture;
    assert.strictEqual(isChannelGossipSimilar(similarProfile), true, "unseen channel matches the learned signature");

    const similarVerdict = plain(shouldDropGossipChannel(similarProfile, "hip hop", {}));
    assert.strictEqual(similarVerdict.drop, false, "the signature alone is not a deterministic gossip score");
    assert.strictEqual(similarVerdict.evidence.userNegative, 1);
    assert.ok(similarVerdict.score < 0.45);

    // Same tokens on an exempt channel: liked and - Topic must both survive.
    likeChannel("The Shade Room", "UCshade");
    await flush();
    const videos = [
        ...titles.map((title, i) => video(`s${i}`, "Culture Desk", "UCculture", title)),
        ...titles.map((title, i) => video(`l${i}`, "The Shade Room", "UCshade", title)),
        ...titles.map((title, i) => video(`m${i}`, "Culture Desk - Topic", "UCculturetopic", title)),
    ];
    const ranked = gate(videos, "hip hop", policyFor("hip hop"));
    const ids = new Set(ranked.map(v => v.id));
    for (let i = 0; i < titles.length; i++) {
        assert.ok(!ids.has(`s${i}`), `s${i} (similar unseen gossip) is rejected`);
        assert.ok(ids.has(`l${i}`), `l${i} (liked) is kept`);
        assert.ok(ids.has(`m${i}`), `m${i} (- Topic) is kept`);
    }

    const rows = buffered().filter(r => videos.some(v => v.id === r.video_id));
    const byId = Object.fromEntries(rows.map(r => [r.video_id, r]));
    for (let i = 0; i < titles.length; i++) {
        assert.strictEqual(byId[`s${i}`].rejected, "channel-gossip-similar");
        assert.strictEqual(byId[`s${i}`].channel_gate, "channel-gossip-similar");
        assert.strictEqual(byId[`l${i}`].accepted, true);
        assert.strictEqual(byId[`m${i}`].accepted, true);
    }
    await flush();
    console.log("✅ learned negative: similar unseen channel rejected, liked/- Topic tokens kept");
}

// 7b. Learned-negative exemption: with nothing liked, channels that share the
// blocked signature but carry music evidence ("- Topic" name, music-media
// allowlist) are accepted on a music topic and never `channel-gossip-similar`.
{
    resetState();
    const titles = [
        "Nicki Minaj and Drake studio session",
        "Kendrick Lamar album rollout",
        "Lil Wayne tour announcement",
    ];
    recordChannelNegative("The Shade Room", "UCshade", "block", titles);
    await flush();

    const exempt = [
        ["t", "Culture Desk - Topic", "UCculturetopic"],
        ["a", "NPR Music", "UCnpr"],
    ];
    const videos = [
        ...titles.map((title, i) => video(`x${i}`, "Culture Desk", "UCculture", title)),
        ...exempt.flatMap(([p, name, id]) => titles.map((title, i) => video(`${p}${i}`, name, id, title))),
    ];
    const profiles = plain(buildChannelProfiles(videos));
    for (const [, name, id] of exempt) {
        assert.strictEqual(isChannelGossipSimilar(profiles[id]), true, `${name} shares the blocked signature`);
        const verdict = plain(shouldDropGossipChannel(profiles[id], "hip hop", {}));
        assert.strictEqual(verdict.evidence.exempt, true, `${name} has music evidence`);
        assert.strictEqual(verdict.drop, false);
    }

    const ranked = gate(videos, "hip hop", policyFor("hip hop"));
    const ids = new Set(ranked.map(v => v.id));
    const rows = buffered().filter(r => videos.some(v => v.id === r.video_id));
    const byId = Object.fromEntries(rows.map(r => [r.video_id, r]));
    for (let i = 0; i < titles.length; i++) {
        // Control: the same tokens without music evidence are still rejected.
        assert.strictEqual(byId[`x${i}`].rejected, "channel-gossip-similar");
        for (const [p, name] of exempt) {
            const row = byId[`${p}${i}`];
            assert.ok(ids.has(`${p}${i}`), `${p}${i} (${name}) survives the gate`);
            assert.ok(row, `${p}${i} has a ledger row`);
            assert.strictEqual(row.accepted, true, `${p}${i} (${name}) accepted`);
            assert.notStrictEqual(row.rejected, "channel-gossip-similar");
            assert.strictEqual(row.rejected, null);
            assert.strictEqual(row.channel_gate, null);
        }
    }
    await flush();
    console.log("✅ learned-negative exemption: - Topic and allowlisted channels accepted on a music topic");
}

// 7c. Dislike-to-like revocation: revoking marks the stored signature
// `revoked` with a strictly newer timestamp, and a repeat call never lowers it.
{
    resetState();
    const titles = ["Nicki Minaj and Drake studio session", "Kendrick Lamar album rollout"];
    recordChannelNegative("The Shade Room", "UCshade", "dislike", titles);
    // A clock that has not advanced past the record must still move `t` forward.
    const originalT = Date.now() + 60e3;
    state.channelNegatives.UCshade.t = originalT;
    const tokens = plain(state.channelNegatives.UCshade.tokens);

    revokeChannelNegative("The Shade Room", "UCshade");
    const first = plain(state.channelNegatives.UCshade);
    assert.strictEqual(first.revoked, true, "signature is revoked");
    assert.ok(first.t > originalT, `revocation t is strictly newer (${first.t} > ${originalT})`);
    assert.deepStrictEqual(first.tokens, tokens, "revocation keeps the tokens");

    revokeChannelNegative("The Shade Room", "UCshade");
    const second = plain(state.channelNegatives.UCshade);
    assert.strictEqual(second.revoked, true, "still revoked after a second call");
    assert.ok(second.t >= first.t, `second revocation does not lower t (${second.t} >= ${first.t})`);

    const profile = plain(buildChannelProfiles(titles.map((title, i) => (
        { id: `r${i}`, title, channelName: "Culture Desk", channelId: "UCculture" }
    )))).UCculture;
    assert.strictEqual(isChannelGossipSimilar(profile), false, "a revoked signature no longer matches");

    // Name-keyed signature (no channel id) revokes through the lowercased name.
    recordChannelNegative("Say Cheese", "", "dislike", titles);
    const nameT = state.channelNegatives["say cheese"].t;
    revokeChannelNegative("Say Cheese", "");
    assert.strictEqual(state.channelNegatives["say cheese"].revoked, true, "name-keyed signature revoked");
    assert.ok(state.channelNegatives["say cheese"].t > nameT, "name-keyed revocation t is strictly newer");
    console.log("✅ dislike-to-like revocation: revoked, t strictly newer, monotonic on repeat");
}

// 8. Remote sync: an older lowercased-id key still cancels the same channel,
// a newer tombstone cannot be resurrected, and a newer block clears it.
{
    resetState();
    state.blockedChannels = [{ name: "TMZ", id: "UCtmz", t: 100 }];
    state.blockedChannelTombstones = {};
    applyRemote({ blocked_channels: { uctmz: { name: "TMZ", id: "UCtmz", t: 50, blocked: true } } });
    assert.strictEqual(state.blockedChannels.length, 1, "legacy lowercased key does not duplicate the block");
    assert.strictEqual(state.blockedChannels[0].t, 100, "older remote block does not lower the timestamp");

    applyRemote({ blocked_channels: { uctmz: { name: "TMZ", id: "UCtmz", t: 200, blocked: false } } });
    assert.strictEqual(state.blockedChannels.length, 0, "newer tombstone removes the block");
    assert.strictEqual(state.blockedChannelTombstones.UCtmz.t, 200, "tombstone keyed by channel id");

    applyRemote({ blocked_channels: { uctmz: { name: "TMZ", id: "UCtmz", t: 150, blocked: true } } });
    assert.strictEqual(state.blockedChannels.length, 0, "stale block cannot resurrect a tombstoned channel");

    applyRemote({ blocked_channels: { uctmz: { name: "TMZ", id: "UCtmz", t: 300, blocked: true } } });
    assert.strictEqual(state.blockedChannels.length, 1, "newer block wins");
    assert.strictEqual(state.blockedChannels[0].id, "UCtmz");
    assert.strictEqual(state.blockedChannelTombstones.UCtmz, undefined, "newer block retires the tombstone");

    const snap = syncSnapshot();
    assert.deepStrictEqual(plain(blockedSyncMap()), plain(snap.blocked_channels), "snapshot carries the same map");
    assert.strictEqual(snap.blocked_channels.UCtmz.blocked, true);
    console.log("✅ remote sync: legacy key match, tombstone, stale resurrection blocked, newer block wins");
}

// 8b. Name-only remote blocks cannot bypass an ID-keyed tombstone, and
// unblocking a channel also tombstones its lowercased-name key.
{
    resetState();
    state.blockedChannelTombstones = { tmz: { name: "TMZ", id: "UCtmz", t: 200 } };
    applyRemote({ blocked_channels: { tmz: { name: "TMZ", id: "", t: 100, blocked: true } } });
    assert.strictEqual(state.blockedChannels.length, 0, "name-only block is cancelled by the name tombstone");

    resetState();
    state.blockedChannels = [{ name: "TMZ", id: "UCtmz", t: 100 }];
    state.blockedChannelTombstones = {};
    tombstoneBlockedChannel(state.blockedChannels[0]);
    assert.strictEqual(state.blockedChannelTombstones.UCtmz.t > 100, true, "id tombstone written");
    assert.strictEqual(state.blockedChannelTombstones.tmz.t > 100, true, "lowercased-name tombstone written");

    resetState();
    state.blockedChannelTombstones = { UCtmz: { name: "TMZ", id: "UCtmz", t: 100 }, tmz: { name: "TMZ", id: "UCtmz", t: 100 } };
    state.blockedChannels = [{ name: "TMZ", id: "UCtmz", t: 200 }];
    saveBlocked();
    assert.strictEqual(state.blockedChannelTombstones.UCtmz, undefined, "local re-block retires id tombstone");
    assert.strictEqual(state.blockedChannelTombstones.tmz, undefined, "local re-block retires name tombstone");

    resetState();
    state.channelNegatives = {
        UCtmz: { tokens: ["tmz", "drama"], t: 100, source: "block", channelName: "TMZ", channelId: "UCtmz" },
    };
    state.blockedChannels = [{ name: "TMZ", id: "", t: 100 }];
    tombstoneBlockedChannel(state.blockedChannels[0]);
    assert.strictEqual(state.channelNegatives.UCtmz.revoked, true, "name-only unblock revokes the ID-keyed signature");
    console.log("✅ name-only remote block blocked by name tombstone; unblock tombstones both keys; re-block retires both; name-only unblock revokes ID signature");
}

// 8c. A remote block must not clobber a richer synced negative signature
// with a title-less fallback stamped Date.now().
{
    resetState();
    state.channelNegatives = {
        UCtmz: { tokens: ["tmz", "drama", "exclusive"], t: 100, source: "block", channelName: "TMZ", channelId: "UCtmz" },
    };
    applyRemote({ blocked_channels: { UCtmz: { name: "TMZ", id: "UCtmz", t: 150, blocked: true } } });
    assert.deepStrictEqual(state.channelNegatives.UCtmz.tokens, ["tmz", "drama", "exclusive"], "richer signature preserved");
    assert.strictEqual(state.channelNegatives.UCtmz.t, 100, "timestamp not replaced by Date.now()");

    resetState();
    applyRemote({ blocked_channels: { UCtmz: { name: "TMZ", id: "UCtmz", t: 150, blocked: true } } });
    assert.ok(state.channelNegatives.UCtmz, "remote block still teaches a fallback signature");
    assert.strictEqual(state.channelNegatives.UCtmz.t, 150, "fallback uses the block timestamp");
    assert.ok(state.channelNegatives.UCtmz.tokens.length >= 1, "fallback has name tokens");

    resetState();
    applyRemote({
        channel_negatives: {
            UCtmz: { tokens: ["tmz", "drama", "exclusive"], t: 150, source: "block", channelName: "TMZ", channelId: "UCtmz" },
        },
        blocked_channels: { UCtmz: { name: "TMZ", id: "UCtmz", t: 150, blocked: true } },
    });
    assert.deepStrictEqual(state.channelNegatives.UCtmz.tokens, ["tmz", "drama", "exclusive"], "equal-timestamp synced signature wins over fallback");

    resetState();
    state.channelNegatives = {
        UCtmz: { tokens: ["tmz", "drama"], t: 100, source: "block", revoked: true, channelName: "TMZ", channelId: "UCtmz" },
    };
    applyRemote({ blocked_channels: { UCtmz: { name: "TMZ", id: "UCtmz", t: 150, blocked: true } } });
    assert.strictEqual(state.channelNegatives.UCtmz.revoked, false, "remote re-block re-teaches a revoked signature");
    assert.deepStrictEqual(state.channelNegatives.UCtmz.tokens, ["tmz", "drama"], "re-taught signature keeps richer tokens");

    resetState();
    state.channelNegatives = {
        UCtmz: { tokens: ["tmz", "drama"], t: 200, source: "block", revoked: true, channelName: "TMZ", channelId: "UCtmz" },
    };
    applyRemote({ blocked_channels: { UCtmz: { name: "TMZ", id: "UCtmz", t: 150, blocked: true } } });
    assert.strictEqual(state.channelNegatives.UCtmz.revoked, true, "older remote block cannot undo a newer revocation");
    console.log("✅ remote block preserves richer negatives and stamps fallback with block time");
}

// 8d. Generic name words do not bypass sample/title guards; explicit brands do.
{
    resetState();
    const generic = { name: "Jazz Podcast", titles: ["Live at the Village Vanguard"], durations: [1200], forms: [] };
    const genericVerdict = plain(shouldDropGossipChannel(generic, "hip hop", { musicTopic: true }));
    assert.strictEqual(genericVerdict.drop, false, "generic name word + 0% gossip titles does not drop");
    assert.strictEqual(genericVerdict.evidence.brandHit, 0);

    const news = {
        name: "BBC News",
        titles: ["Election results explained", "Budget statement live", "Storm damage report", "Court ruling today", "Market update"],
        durations: [700, 700, 700, 700, 700], forms: [],
    };
    assert.strictEqual(plain(shouldDropGossipChannel(news, "hip hop", { musicTopic: true })).drop, false, "generic news channel with no gossip titles does not drop");

    const brand = { name: "THE SHADE ROOM", titles: ["Chris Brown Reacts to Leaked Track"], durations: [700], forms: [] };
    const brandVerdict = plain(shouldDropGossipChannel(brand, "hip hop", { musicTopic: true }));
    assert.strictEqual(brandVerdict.drop, true, "explicit gossip brand drops with a small sample");
    assert.strictEqual(brandVerdict.evidence.brandHit, 1);
    console.log("✅ generic names need title hits; explicit brands keep the small-sample drop");
}

// 8e. Outside music topics only explicit brands drop; a legitimate podcast
// whose titles contain gossip-shaped words is kept.
{
    resetState();
    const videos = [
        video("jp1", "Jazz Podcast", "UCjazzpod", "Artist responds to fan questions"),
        video("jp2", "Jazz Podcast", "UCjazzpod", "Artist responds to criticism"),
        video("jp3", "Jazz Podcast", "UCjazzpod", "Artist responds to rumours"),
    ];
    const ranked = gate(videos, "joinery", policyFor("joinery"));
    assert.strictEqual(ranked.length, 3, "generic podcast is not dropped outside music topics");

    recordChannelNegative("Jazz Podcast", "UCjazzpod", "dislike", ["Artist responds to fan questions"]);
    const learnedRanked = gate(videos, "joinery", policyFor("joinery"));
    assert.strictEqual(learnedRanked.length, 3, "learned signature does not drop a non-gossip channel outside music topics");

    const brandVideos = [
        video("tmz1", "TMZ", "UCtmz", "Artist responds to fan questions"),
        video("tmz2", "TMZ", "UCtmz", "Artist responds to criticism"),
        video("tmz3", "TMZ", "UCtmz", "Artist responds to rumours"),
    ];
    const brandRanked = gate(brandVideos, "joinery", policyFor("joinery"));
    assert.strictEqual(brandRanked.length, 0, "explicit gossip brand still drops outside music topics");
    await flush();
    console.log("✅ non-music scope: generic podcast kept, explicit brand dropped");
}

// 8f. Name-only local blocks merge with ID-carrying remote records; revoke
// resolves signatures by id and normalized name.
{
    resetState();
    state.blockedChannels = [{ name: "TMZ", id: "", t: 100 }];
    applyRemote({ blocked_channels: { UCtmz: { name: "TMZ", id: "UCtmz", t: 150, blocked: true } } });
    assert.strictEqual(state.blockedChannels.length, 1, "name-only local block is matched by remote id record");
    assert.strictEqual(state.blockedChannels[0].id, "UCtmz", "local block backfills the remote channel id");
    assert.strictEqual(state.blockedChannels[0].t, 150, "newer remote block wins");

    resetState();
    state.channelNegatives = {
        tmz: { tokens: ["tmz"], t: 100, channelName: "TMZ", channelId: "" },
        UCtmz: { tokens: ["tmz", "drama"], t: 110, channelName: "TMZ", channelId: "UCtmz" },
    };
    revokeChannelNegative("TMZ", "UCtmz");
    assert.strictEqual(state.channelNegatives.tmz.revoked, true, "name-key signature revoked");
    assert.strictEqual(state.channelNegatives.UCtmz.revoked, true, "id-key signature revoked");
    assert.ok(state.channelNegatives.UCtmz.t > 110, "revocation timestamp is newer");

    resetState();
    recordChannelNegative("TMZ", "", "dislike", ["TMZ drama"]);
    revokeChannelNegative("TMZ", "UCtmz");
    assert.strictEqual(state.channelNegatives.tmz.revoked, true, "name-only signature revoked when the video has an id");
    console.log("✅ name-only block/id merge and cross-key revocation");
}

// 8g. Cached durations are added only with their new title, so repeated
// gating passes cannot duplicate a duration.
{
    resetState();
    state.channelProfiles = {
        UCcache: { titles: ["Trap House"], durations: [700], t: now, name: "Cached", channelId: "UCcache" },
    };
    const videos = [{ id: "c1", title: "Trap House", channelName: "Cached", channelId: "UCcache", duration: 700 }];
    const profile = plain(buildChannelProfiles(videos)).UCcache;
    assert.deepStrictEqual(profile.titles, ["Trap House"], "cached title deduped");
    assert.deepStrictEqual(profile.durations, [700], "cached duration not duplicated");
    console.log("✅ cached profile keeps titles and durations aligned");
}

// 8h. Re-block/re-negative timestamps outrun tombstones and revocations;
// duplicate titles cannot add a second duration.
{
    resetState();
    state.blockedChannelTombstones = {
        UCtmz: { name: "TMZ", id: "UCtmz", t: now + 1000 },
        tmz: { name: "TMZ", id: "UCtmz", t: now + 1000 },
        Ucold: { name: "Cold", id: "Ucold", t: now + 500 },
    };
    state.blockedChannels = [{ name: "TMZ", id: "", t: 0 }];
    saveBlocked();
    assert(state.blockedChannels[0].t > now + 1000, "re-block stamp outruns the tombstone");
    assert.strictEqual(state.blockedChannelTombstones.UCtmz, undefined, "name-only re-block retires the ID tombstone");
    assert.strictEqual(state.blockedChannelTombstones.tmz, undefined, "name-only re-block retires the name tombstone");
    assert(state.blockedChannelTombstones.Ucold, "unrelated tombstone kept");

    resetState();
    state.channelNegatives = {
        UCtmz: { tokens: ["tmz", "drama"], t: now + 5000, revoked: true, channelName: "TMZ", channelId: "UCtmz" },
    };
    recordChannelNegative("TMZ", "UCtmz", "block", ["TMZ drama"]);
    assert(state.channelNegatives.UCtmz.t > now + 5000, "re-negative stamp outruns the revocation");
    assert.strictEqual(state.channelNegatives.UCtmz.revoked, undefined, "re-negative replaces the revoked signature");

    resetState();
    const dup = plain(buildChannelProfiles([
        { id: "d1", title: "Same", channelName: "Dup", channelId: "UCdup", duration: 700 },
        { id: "d2", title: "Same", channelName: "Dup", channelId: "UCdup", duration: 900 },
    ])).UCdup;
    assert.deepStrictEqual(dup.titles, ["Same"], "duplicate title deduped");
    assert.deepStrictEqual(dup.durations, [700], "duplicate title adds no duration");
    console.log("✅ re-block/re-negative timestamps monotonic; duplicate titles stay duration-aligned");
}

// 9. Fixture smoke: >=20 labelled positives mostly drop, zero negative drops,
// mixed channels abstain.
{
    resetState();
    const profileFor = (entry, group, idx) => {
        const videos = entry.titles.map((title, i) => ({
            id: `fx-${group}-${idx}-${i}`,
            title,
            channelName: entry.name,
            channelId: `fx-${group}-${idx}`,
        }));
        return plain(buildChannelProfiles(videos))[`fx-${group}-${idx}`];
    };

    assert.ok(fixture.positives.length >= 20, `positives >= 20 (got ${fixture.positives.length})`);
    assert.ok(fixture.negatives.length >= 20, `negatives >= 20 (got ${fixture.negatives.length})`);
    assert.ok(fixture.mixed.length >= 1, "mixed set present");
    for (const group of ["positives", "negatives", "mixed"]) {
        fixture[group].forEach((entry, idx) => {
            assert.ok(entry.titles.length >= 5 && entry.titles.length <= 10, `${entry.name}: 5-10 titles`);
        });
    }

    let posDrops = 0;
    fixture.positives.forEach((entry, idx) => {
        const profile = profileFor(entry, "positives", idx);
        assert.strictEqual(profile.titles.length, entry.titles.length, `${entry.name}: all titles profiled`);
        const verdict = shouldDropGossipChannel(profile, "hip hop", { musicTopic: true });
        if (verdict.drop) posDrops++;
        else console.log(`   · missed positive: ${entry.name} (score ${verdict.score.toFixed(2)})`);
    });
    const recall = posDrops / fixture.positives.length;
    assert.ok(recall >= 0.8, `positives drop at >=80% (got ${(recall * 100).toFixed(0)}%)`);

    fixture.negatives.forEach((entry, idx) => {
        const profile = profileFor(entry, "negatives", idx);
        const verdict = shouldDropGossipChannel(profile, "hip hop", { musicTopic: true });
        assert.strictEqual(verdict.drop, false, `negative channel ${entry.name} must never drop`);
    });

    fixture.mixed.forEach((entry, idx) => {
        const profile = profileFor(entry, "mixed", idx);
        const verdict = shouldDropGossipChannel(profile, "hip hop", { musicTopic: true });
        assert.strictEqual(verdict.drop, false, `mixed channel ${entry.name} abstains`);
        assert.ok(verdict.score < 0.45, `mixed channel ${entry.name} stays under the threshold (${verdict.score.toFixed(2)})`);
    });
    console.log(`✅ fixture smoke: ${posDrops}/${fixture.positives.length} positives drop, 0/${fixture.negatives.length} negatives, ${fixture.mixed.length} mixed abstain`);
}

console.log("\nAll channel gossip gate tests passed.");
