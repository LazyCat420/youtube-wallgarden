import assert from "node:assert";
import { boot } from "./_boot.mjs";

console.log("Running Channel Trust Client Tests...\n");

// 1. Lookup, same-name different-ID guard, getVideoTrust, and topicCache invalidation on refresh
{
  const { get, ctx, store } = boot();
  const CT = get("WGChannelTrust");
  assert.ok(CT, "WGChannelTrust loaded in boot context");
  CT.resetCache();

  let channelsFetchCount = 0;
  let refreshPosted = null;
  const origFetch = ctx.fetch;
  ctx.fetch = async (url, opts) => {
    const u = String(url);
    if (u.includes("/sync/trust/graph")) {
      return {
        ok: true,
        json: async () => ({
          totalTrusted: 2,
          seeds: 1,
          endorsed1Hop: 1,
          lastRefreshedAt: 0,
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
      channelsFetchCount += 1;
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
    if (u.includes("/sync/trust/refresh")) {
      refreshPosted = JSON.parse(opts.body);
      return { ok: true, json: async () => ({ seeds: 1, crawled: 1, endorsed1Hop: 1 }) };
    }
    return { ok: false, json: async () => ({}) };
  };

  await CT.loadTrustGraph(true, "profileA");

  const byId = CT.getChannelTrust("UCgardener1", "");
  assert.strictEqual(byId.trustScore, 0.92, "lookup by channelId returns trustScore");
  assert.strictEqual(byId.joinedYear, 2009, "lookup returns joinedYear");

  const byName = CT.getChannelTrust("", "  charles dowding  ");
  assert.strictEqual(byName.trustScore, 0.92, "lookup by normalized name succeeds when candidate has no ID");

  // Same display name, different known channelId must NOT inherit trust.
  const impostor = CT.getChannelTrust("UCimpostor999", "Charles Dowding");
  assert.strictEqual(impostor.trustScore, 0, "same-name different-ID channel must not inherit trust");

  // Community-vetted video preserves supplied _trustScore via getVideoTrust.
  const hnTrust = CT.getVideoTrust({
    id: "hnVid1",
    channelId: "UCunindexed123",
    channelName: "Systems Speaker",
    _form: "trusted-channel",
    _trustScore: 0.78,
    _trustProvenance: ["HN 210pts"],
  });
  assert.strictEqual(hnTrust.trustScore, 0.78, "getVideoTrust honors supplied _trustScore for trusted-channel video");

  // Profile-namespaced localStorage key.
  assert.ok(store.has("wg_channel_trust_v2:profileA"), "trust cache stored under profile-scoped key");

  const videos = await CT.fetchTrustedSupplyForTopic("no till gardening", 5);
  assert.strictEqual(videos.length, 1, "fetched 1 trusted supply video");
  assert.strictEqual(CT.getChannelTrust("UCrust1", "").trustScore, 0.88, "topic fetch populates incidental lookup");

  // Refresh invalidates topic cache and clears incidental records.
  await CT.triggerBackgroundRefresh(["no till gardening"], [{ id: "UCsub1", name: "Sub Creator" }], { force: true });
  assert.ok(refreshPosted && refreshPosted.subscribedChannels.length === 1, "background refresh sends subscribedChannels");
  assert.strictEqual(CT.getChannelTrust("UCrust1", "").trustScore, 0, "graph refresh clears stale incidental records");
  await CT.fetchTrustedSupplyForTopic("no till gardening", 5);
  assert.strictEqual(channelsFetchCount, 2, "graph refresh invalidates cached topic supply");

  ctx.fetch = origFetch;
}

// 2. Startup initSmartFeed triggers background trust refresh on cold/stale graph with subscribedChannels
{
  const scheduled = [];
  let refreshBody = null;
  const { get, state, ctx } = boot({
    setTimeout: (fn, ms) => { scheduled.push({ fn, ms }); return scheduled.length; },
    fetch: async (url, opts) => {
      const u = String(url);
      if (u.includes("/sync/trust/graph")) {
        return { ok: true, json: async () => ({ totalTrusted: 0, seeds: 0, endorsed1Hop: 0, lastRefreshedAt: 0, topChannels: [] }) };
      }
      if (u.includes("/sync/trust/refresh")) {
        refreshBody = JSON.parse(opts.body);
        return { ok: true, json: async () => ({ seeds: 1, crawled: 1, endorsed1Hop: 1 }) };
      }
      return { ok: true, json: async () => ({}) };
    },
  });
  get("WGChannelTrust").resetCache();
  state.channels = [{ id: "UCsubStart00000000000000", name: "Starter Specialist" }];
  state.topics = [{ phrase: "kiln firing", weight: 10, role: "core" }];
  ctx.fillSmartFeedPreloadBuffer = () => {};
  get("initSmartFeed")();
  const trustTimer = scheduled.find(t => t.ms === 500);
  assert.ok(trustTimer, "initSmartFeed schedules trust graph load");
  await trustTimer.fn();
  await new Promise(r => setTimeout(r, 20));
  assert.ok(refreshBody && refreshBody.subscribedChannels.some(c => c.id === "UCsubStart00000000000000"),
    "startup initSmartFeed triggers background trust refresh with subscribedChannels");
}

// 3. Delayed topic response arriving after graph refresh or profile switch is discarded
{
  let resolveStale = null;
  const { get } = boot({
    fetch: async (url) => {
      const u = String(url);
      if (u.includes("/sync/trust/channels")) {
        return {
          ok: true,
          json: () => new Promise((r) => { resolveStale = r; }),
        };
      }
      if (u.includes("/sync/trust/graph")) {
        return { ok: true, json: async () => ({ totalTrusted: 0, seeds: 0, endorsed1Hop: 0, lastRefreshedAt: Date.now(), topChannels: [] }) };
      }
      return { ok: false, json: async () => ({}) };
    },
  });
  const CT = get("WGChannelTrust");
  CT.resetCache();

  const inflight = CT.fetchTrustedSupplyForTopic("pottery", 5);
  await Promise.resolve();
  await CT.loadTrustGraph(true);
  resolveStale({
    channels: [{ channelId: "UCstaleCh", name: "Stale Channel", trustScore: 0.9 }],
    videos: [{ id: "staleVid", title: "Stale Video", channelId: "UCstaleCh", channelName: "Stale Channel" }],
  });
  const staleRes = await inflight;
  assert.deepStrictEqual(Array.from(staleRes), [], "stale topic response returns empty after graph refresh");
  assert.strictEqual(CT.getChannelTrust("UCstaleCh", "").trustScore, 0, "stale topic response must not repopulate incidental channel trust");
}

// 4. Failed refresh does not lock out automatic refresh for 6 hours
{
  let refreshAttempts = 0;
  let shouldFail = true;
  let fakeNow = 1_700_000_000_000;
  const { get, ctx } = boot({
    fetch: async (url) => {
      const u = String(url);
      if (u.includes("/sync/trust/refresh")) {
        refreshAttempts += 1;
        if (shouldFail) return { ok: false, status: 504, json: async () => ({}) };
        return { ok: true, json: async () => ({ seeds: 1, crawled: 1, endorsed1Hop: 0 }) };
      }
      if (u.includes("/sync/trust/graph")) {
        return { ok: true, json: async () => ({ totalTrusted: 1, seeds: 1, endorsed1Hop: 0, lastRefreshedAt: fakeNow, topChannels: [] }) };
      }
      return { ok: false, json: async () => ({}) };
    },
  });
  const VmDate = get("Date");
  const origDateNow = VmDate.now;
  VmDate.now = () => fakeNow;
  try {
    const CT = get("WGChannelTrust");
    CT.resetCache();

    await CT.triggerBackgroundRefresh(["rust"], []);
    assert.strictEqual(refreshAttempts, 1, "first failed refresh attempted");
    // Immediate retry suppressed during short retry window.
    await CT.triggerBackgroundRefresh(["rust"], []);
    assert.strictEqual(refreshAttempts, 1, "immediate retry throttled during 5-minute backoff");

    // Advance 6 minutes (well under 6 hours) and succeed.
    fakeNow += 6 * 60 * 1000;
    shouldFail = false;
    await CT.triggerBackgroundRefresh(["rust"], []);
    assert.strictEqual(refreshAttempts, 2, "failed refresh allows retry after 5-minute backoff instead of 6 hours");

    // After success, suppressed for 6 hours.
    fakeNow += 60 * 60 * 1000;
    await CT.triggerBackgroundRefresh(["rust"], []);
    assert.strictEqual(refreshAttempts, 2, "successful refresh suppresses retries for 6 hours");

    // Partial/budgetExhausted refresh reloads graph but retries after 5 minutes instead of 6 hours.
    CT.resetCache();
    let partialCount = 0;
    const prevFetch = ctx.fetch;
    ctx.fetch = async (url) => {
      const u = String(url);
      if (u.includes("/sync/trust/refresh")) {
        partialCount += 1;
        return { ok: true, json: async () => ({ seeds: 2, crawled: 1, partial: true, budgetExhausted: true }) };
      }
      if (u.includes("/sync/trust/graph")) {
        return { ok: true, json: async () => ({ totalTrusted: 2, seeds: 2, endorsed1Hop: 0, lastRefreshedAt: fakeNow, topChannels: [] }) };
      }
      return { ok: false, json: async () => ({}) };
    };
    try {
      await CT.triggerBackgroundRefresh(["rust"], []);
      assert.strictEqual(partialCount, 1, "first partial refresh attempted");
      fakeNow += 6 * 60 * 1000;
      await CT.triggerBackgroundRefresh(["rust"], []);
      assert.strictEqual(partialCount, 2, "partial refresh retries after 5-minute backoff");
    } finally {
      ctx.fetch = prevFetch;
    }
  } finally {
    VmDate.now = origDateNow;
  }
}

// 5. Home initSmartFeed retries when graph summary reports incomplete despite fresh lastRefreshedAt
{
  const scheduled = [];
  let refreshCount = 0;
  let incompleteFlag = true;
  const { get, state, ctx } = boot({
    setTimeout: (fn, ms) => { scheduled.push({ fn, ms }); return scheduled.length; },
    fetch: async (url) => {
      const u = String(url);
      if (u.includes("/sync/trust/graph")) {
        return {
          ok: true,
          json: async () => ({
            totalTrusted: 2, seeds: 2, endorsed1Hop: 0,
            lastRefreshedAt: Date.now(), incomplete: incompleteFlag, topChannels: [],
          }),
        };
      }
      if (u.includes("/sync/trust/refresh")) {
        refreshCount += 1;
        incompleteFlag = false;
        return { ok: true, json: async () => ({ seeds: 2, crawled: 2, partial: false }) };
      }
      return { ok: true, json: async () => ({}) };
    },
  });
  get("WGChannelTrust").resetCache();
  state.channels = [{ id: "UCsubHome000000000000000", name: "Home Specialist" }];
  state.topics = [{ phrase: "kiln firing", weight: 10, role: "core" }];
  ctx.fillSmartFeedPreloadBuffer = () => {};

  get("initSmartFeed")();
  const trustTimer = scheduled.find(t => t.ms === 500);
  await trustTimer.fn();
  await new Promise(r => setTimeout(r, 20));
  assert.strictEqual(refreshCount, 1, "Home retries refresh when summary.incomplete is true despite fresh lastRefreshedAt");

  // After refresh completes and updates cached summary to incomplete:false, Home skips refresh.
  scheduled.length = 0;
  get("WGChannelTrust").resetCache();
  get("initSmartFeed")();
  const trustTimer2 = scheduled.find(t => t.ms === 500);
  await trustTimer2.fn();
  await new Promise(r => setTimeout(r, 20));
  assert.strictEqual(refreshCount, 1, "Home skips refresh when summary is complete and fresh");
}

// 6. Case-insensitive @handle lookup, server-shaped unresolved handle row, canonical UC extractor, and RSS retry
{
  const { get, ctx } = boot({
    fetch: async (url) => {
      if (String(url).includes("/sync/trust/graph")) {
        return {
          ok: true,
          json: async () => ({
            totalTrusted: 2, seeds: 2, endorsed1Hop: 0, lastRefreshedAt: Date.now(), incomplete: false,
            topChannels: [
              {
                key: "UC1LpsuAUaKoMzzJSEt5WImw", handle: "@Asianometry", aliases: ["@Asianometry"],
                channelId: "UC1LpsuAUaKoMzzJSEt5WImw", name: "Asianometry", tier: "seed", trustScore: 0.94,
              },
              {
                key: "@UnresolvedMaker", channelId: "@UnresolvedMaker",
                name: "Unresolved Maker", tier: "seed", trustScore: 0.85,
              },
            ],
          }),
        };
      }
      return { ok: false, json: async () => ({}) };
    },
  });
  const CT = get("WGChannelTrust");
  CT.resetCache();
  await CT.loadTrustGraph(true);
  assert.strictEqual(CT.getChannelTrust("@Asianometry", "").trustScore, 0.94, "lookup by exact @handle hits resolved seed");
  assert.strictEqual(CT.getChannelTrust("@asianometry", "").trustScore, 0.94, "case-insensitive @handle hits resolved seed");
  assert.strictEqual(CT.getChannelTrust("UC1LpsuAUaKoMzzJSEt5WImw", "").trustScore, 0.94, "lookup by canonical UC hits resolved seed");
  assert.strictEqual(CT.getChannelTrust("@unresolvedmaker", "").trustScore, 0.85, "server-shaped handle-only seed hits case-insensitively");

  // Browser canonical ID extraction handles reversed link attributes, externalId, and ignores featured-only HTML.
  const canFn = get("canonicalChannelIdFromHtml");
  assert.strictEqual(canFn("<link href='https://www.youtube.com/channel/UC12345678901234567890ab' rel='canonical'>"), "UC12345678901234567890ab");
  assert.strictEqual(canFn('{"gridChannelRenderer":{"channelId":"UCfeat000000000000000000","title":{"simpleText":"F"}}}{"externalId":"UCown0000000000000000000"}'), "UCown0000000000000000000");
  assert.strictEqual(canFn('{"gridChannelRenderer":{"channelId":"UCfeat000000000000000000","title":{"simpleText":"F"}}}'), null);
  assert.strictEqual(CT.encodeHandlePath("@한국어"), "@%ED%95%9C%EA%B5%AD%EC%96%B4");

  // Browser RSS helper retries initial 503 once and does not retry terminal 404.
  let calls = 0;
  const r503 = await CT.fetchRssWithRetry("/youtube-feed/?channel_id=UC1", {
    retryDelayMs: 0,
    fetch: async () => { calls += 1; return calls === 1 ? { ok: false, status: 503 } : { ok: true, status: 200, text: async () => "<feed/>" }; },
  });
  assert.strictEqual(r503.ok, true);
  assert.strictEqual(calls, 2, "503 retried once and succeeded");

  calls = 0;
  const r404 = await CT.fetchRssWithRetry("/youtube-feed/?channel_id=UC2", {
    retryDelayMs: 0,
    fetch: async () => { calls += 1; return { ok: false, status: 404 }; },
  });
  assert.strictEqual(r404.status, 404);
  assert.strictEqual(calls, 1, "404 terminal absence not retried");

  // Body read rejection inside timed attempt triggers retry and returns completed text.
  calls = 0;
  const rBody = await CT.fetchRssWithRetry("/youtube-feed/?channel_id=UC3", {
    retryDelayMs: 0,
    fetch: async () => {
      calls += 1;
      if (calls === 1) return { ok: true, status: 200, text: async () => { throw new Error("stream stall"); } };
      return { ok: true, status: 200, text: async () => "<feed><title>Recovered</title></feed>" };
    },
  });
  assert.strictEqual(calls, 2, "body read failure retried once inside timed attempt");
  assert.strictEqual(await rBody.text(), "<feed><title>Recovered</title></feed>");

  // Verify real browser RSS callers (fetchChannelFeedOnDemand + syncFeeds) retry initial 503 via fetchRssWithRetry.
  let onDemandCalls = 0;
  let syncCalls = 0;
  const atomXml =
    '<feed xmlns="http://www.w3.org/2005/Atom" xmlns:yt="http://www.youtube.com/xml/schemas/2015">' +
    "<title>Pottery</title><entry><yt:videoId>vidOnDem001</yt:videoId><title>Kiln Test</title>" +
    "<published>2026-01-01T00:00:00Z</published></entry></feed>";
  const fakeDomParser = class {
    parseFromString(xml) {
      const mId = xml.match(/<yt:videoId>([^<]+)<\/yt:videoId>/);
      const mTitle = xml.match(/<entry>[\s\S]*?<title>([^<]+)<\/title>/);
      const entry = {
        querySelector: (sel) => (sel === "videoId" ? { textContent: mId?.[1] || "" } : sel === "title" ? { textContent: mTitle?.[1] || "" } : sel === "published" ? { textContent: "2026-01-01T00:00:00Z" } : null),
        getElementsByTagName: () => [],
      };
      return {
        querySelector: (sel) => (sel === "feed > title" ? { textContent: "Pottery" } : null),
        querySelectorAll: (sel) => (sel === "feed > entry" && mId ? [entry] : []),
      };
    }
  };
  const hDom = boot({
    fetch: async (url) => {
      if (String(url).includes("/youtube-feed/?channel_id=UCondemand00000000000000")) {
        onDemandCalls += 1;
        return onDemandCalls === 1
          ? { ok: false, status: 503, text: async () => "" }
          : { ok: true, status: 200, text: async () => atomXml };
      }
      if (String(url).includes("/youtube-feed/?channel_id=UCsyncfeed00000000000000")) {
        syncCalls += 1;
        return syncCalls === 1
          ? { ok: false, status: 503, text: async () => "" }
          : { ok: true, status: 200, text: async () => atomXml };
      }
      return { ok: true, status: 200, json: async () => ({}), text: async () => "" };
    },
  });
  hDom.ctx.DOMParser = fakeDomParser;
  hDom.ctx.graphGetDislikedChannels = () => [];
  hDom.ctx.navigateToChannel = () => {};
  hDom.ctx.updateStatusText = () => {};
  hDom.ctx.renderAll = () => {};
  hDom.ctx.renderFeed = () => {};
  hDom.ctx.renderChannelList = () => {};
  const origSetTimeout = hDom.ctx.setTimeout;
  hDom.ctx.setTimeout = (fn) => origSetTimeout(fn, 0);
  await hDom.get("fetchChannelFeedOnDemand")("UCondemand00000000000000", "Pottery");
  assert.strictEqual(onDemandCalls, 2, "fetchChannelFeedOnDemand retries initial 503");
  assert.strictEqual(hDom.state.tempChannelFeeds["UCondemand00000000000000"]?.videos?.[0]?.id, "vidOnDem001");
  hDom.state.channels = [{ id: "UCsyncfeed00000000000000", name: "Pottery" }];
  await hDom.get("syncFeeds")(true);
  assert.strictEqual(syncCalls, 2, "syncFeeds retries initial 503");
  assert.strictEqual(hDom.state.cache.videos["UCsyncfeed00000000000000"]?.[0]?.id, "vidOnDem001");

  // Verify nginx /youtube-feed/ proxy sends feed-reader User-Agent and Atom Accept header.
  const fs = await import("node:fs");
  const nginxSrc = fs.readFileSync(new URL("../nginx.conf", import.meta.url), "utf8");
  const feedBlock = nginxSrc.match(/location \/youtube-feed\/ \{[\s\S]*?\n    \}/);
  assert.ok(feedBlock && feedBlock[0].includes("WallgardenFeedReader") && feedBlock[0].includes("application/atom+xml"),
    "nginx /youtube-feed/ proxy sets feed-reader User-Agent and Atom Accept header");
}

console.log("All Channel Trust Client Tests passed!");
