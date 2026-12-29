import assert from "node:assert";
import { boot } from "./_boot.mjs";

console.log("Running Quality Scoring & Channel Trust Gate Tests...\n");

// 1. Clickbait vs Practitioner scoring + hardReject
{
  const { get } = boot();
  const Q = get("WGQuality");
  assert.ok(Q, "WGQuality loaded in boot context");

  const slop = Q.analyzeClickbait({
    title: "STOP Doing This!! 10 Things Nobody Talks About (SHOCKING)",
    channelName: "AI Wealth Mastery Clips",
    duration: 420,
    viewCount: 3000000,
  });
  assert.ok(slop.score >= 0.75, `expected high clickbait score, got ${slop.score}`);
  assert.strictEqual(slop.hardReject, true, "stacked clickbait + clip farm should hard-reject");

  const practitioner = Q.analyzeClickbait({
    title: "Building a Zero-Allocation ECS in Rust — Memory Layout & Benchmarks",
    channelName: "Jon Gjengset",
    duration: 2400,
    viewCount: 45000,
  });
  assert.strictEqual(practitioner.hardReject, false, "practitioner talk must not hard-reject");
  assert.strictEqual(practitioner.score, 0, "clean practitioner title has 0 clickbait score");

  const usefulPractitioner = Q.scoreUsefulness(
    { title: "No-Till Living Soil Compost Teardown & Walkthrough", description: "00:00 Intro\nhttps://github.com/example", duration: 1500, viewCount: 28000 },
    { trust: { trustScore: 0.85, joinedYear: 2015 } }
  );
  const usefulSlop = Q.scoreUsefulness(
    { title: "YOU WON'T BELIEVE This 1 Gardening Trick!!", description: "In this video, we delve into gardening. Link in bio!", duration: 180, viewCount: 4500000 },
    { trust: { trustScore: 0, joinedYear: 2025 } }
  );
  assert.ok(usefulPractitioner.bonus > usefulSlop.bonus, "practitioner video must outscore clickbait video");
}

// 2. Non-mineable & standalone music like checks
{
  const { get } = boot();
  const Q = get("WGQuality");

  assert.strictEqual(Q.stripInvisibleTitle("\u3164\u3164"), "", "Hangul filler U+3164 strips to empty");
  assert.strictEqual(Q.isNonMineableLike({ title: "\u3164", duration: 120 }, [], 0), "blank-title", "invisible title is non-mineable");
  assert.strictEqual(Q.isNonMineableLike({ title: "Quick gag", duration: 45 }, [], 1), "short-clip", "sub-90s short from 1-like channel is non-mineable");
  assert.strictEqual(Q.isNonMineableLike({ title: "Short tip", duration: 45 }, [], 2), null, "sub-90s short from >=2-like channel allowed");

  assert.strictEqual(
    Q.isStandaloneMusicLike({ title: "Artist - Song Name (Official Audio)", channelName: "Artist - Topic", duration: 215 }),
    true,
    "single-track Topic upload is standalone music"
  );
  assert.strictEqual(
    Q.isStandaloneMusicLike({ title: "Tiny Desk Concert — Full Live Session", channelName: "NPR Music", duration: 1100 }),
    false,
    "live session concert stays eligible for Home"
  );
}

// 3. Channel clickbait gate (clip farm, hype farm, trusted exemption)
{
  const { get } = boot();
  const Q = get("WGQuality");

  const clipGate = Q.channelClickbaitGate({
    name: "Podcast Moments Clips",
    titles: ["Best Moment 1", "Best Moment 2", "Best Moment 3"],
  });
  assert.strictEqual(clipGate.drop, true, "clip farm dropped");
  assert.strictEqual(clipGate.reason, "channel-clip-farm");

  const slopGate = Q.channelClickbaitGate({
    name: "Tech Slop Daily",
    titles: [
      "STOP Using Python! 10 Things Nobody Talks About!!",
      "You Won't Believe This SHOCKING Trick!!",
      "The Dark Truth About AI Nobody Tells You!!",
    ],
  });
  assert.strictEqual(slopGate.drop, true, "high clickbait channel dropped");
  assert.strictEqual(slopGate.reason, "channel-clickbait");

  const trustedGate = Q.channelClickbaitGate(
    {
      name: "Trusted Clips",
      titles: ["STOP Using This!!", "INSANE Secret!!", "SHOCKING!!"],
    },
    { trustedExempt: true }
  );
  assert.strictEqual(trustedGate.drop, false, "trusted channel is exempt from hard drop");
}

// 4. isChannelBlocked trims trailing whitespace and splits collab names
{
  const { get, state } = boot();
  const isChannelBlocked = get("isChannelBlocked");
  state.blockedChannels = [
    { name: "Jack's Dining Room ", id: "" },
    { name: "Blocked Creator", id: "UCblk1" },
  ];
  assert.strictEqual(isChannelBlocked("", "Jack's Dining Room"), true, "trimmed whitespace matches blocked channel");
  assert.strictEqual(isChannelBlocked("", "Other Creator and Blocked Creator"), true, "collab name matches blocked channel");
  assert.strictEqual(isChannelBlocked("", "Clean Channel"), false, "unrelated channel not blocked");
}

console.log("All Quality Scoring & Channel Trust Gate Tests passed!");
