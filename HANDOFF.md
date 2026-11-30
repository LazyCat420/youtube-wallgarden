# Handoff — Smart Feed topic mixer (clusters, 6-card batches, provenance), 2026-11-30

**The feed no longer spams one subject.** `plan/feed_topic_mixing.md` (audit +
design) shipped; implementation is in `app/app.js`, assets `v76`.

- **Topic clusters.** `buildTopicClusterIndex()` groups mined/queued phrases by
  token-set Jaccard >= 0.5 (stopwords/filler stripped) plus co-mining edges
  (phrases extracted from the same liked video), union-find, persisted as
  `state.topicClusters` (version 2). Oversized clusters re-run at 0.65 and are
  flagged; unknown phrases fall back to `solo:<phrase>`.
- **6-card slate.** `SMART_FEED_BATCH_SIZE = 6`; `composeSlate(pool, n, ctx)`
  with `hardMix` builds tempered (T=2) capped cluster targets, largest-remainder
  quotas, a deficit/stride scheduler, earliest legal placement and one explore
  seat from a cluster absent from the trailing 30 cards. Hard gaps: **10** for cluster, channel and
  topic label; video ids never repeat while an unseen candidate exists (last resort only when supply is exhausted). Relaxation ladder gap 6 -> gap 3 ->
  adjacent -> fill is logged and counted (`breakdown.relax`,
  `mixState.relaxations`), and under-fill is last resort.
- **Cold start.** First render and batch load gate on
  `distinctClusterCount(pool) >= 6` (`canRenderFirstBatch`). Preload fans out
  6 topics on an empty pool and includes at least one zero-impression cluster;
  fallback renders one card per available cluster plus skeletons.
- **Mined-topic provenance.** `minedTopicClass(phrase, title)` (coverage >= 0.5)
  marks primary vs side; side topics enter `adjacent` at weight <= 6 and stay
  in the pool/explore band, promoting only on a second like or a play/open.
  Remote replay (no title) defaults to primary. Missing tier falls back to "B".
- **Ledger.** `recordFeedShown` rows gain `cluster`, `sig`, `pos`; `mixWindow`
  is built from the ledger, `buildMixState` carries deficits across batches.
  Local-only (`feedMix` is not in `SYNC_FIELDS`).
- **Flag scope.** `topicMixerEnabled === false` restores the previous greedy
  slate, 12-card batch, fan-out 3, 8-card fallback and queue cluster caps.
  Provenance (`minedTopicClass`, side weighting, second-like promotion), the
  tier-B default and reset demotion are feature-wide and stay active: they
  fix topic sourcing, not slate composition. The near-duplicate signature
  (stopword-preserving) is likewise feature-wide.

Tests: `npm test` green (new `topic_cluster`, `mix_state`, `topic_mixer`,
`coldstart_fallback`, `provenance` suites; `feed_latency` and `finance_pack`
updated for 6-card fan-out and the wider ledger row). `node test/eval_bench.mjs`
passes: main scorecard coverage 1.0, Gini 0.049, ILD 0.931, era KL 0.011;
skewed/cold-start/near-synonym/append scenarios min gap 11, max run 1,
relaxation 0; provenance bench `peat bog survival` -> adjacent weight 6.

Traps: the cluster map is validated by node signature at batch boundaries
(`buildSlateCtx`, preload round, ledger write, mining) and rebuilt when topics,
mined videos or the pool change — synthetic tests must seed `state.topics` /
`state.minedVideos`, not a hand-written `state.topicClusters`, or call
`ensureTopicClusterIndex()` after mutating. `composeTopicQueue`'s cluster cap
must use the same key calibration used (stored `cluster` stamp first), or a
20% cap on a 10-topic queue defers the calibrated majority and randomises the
first 6. `finance_pack` drip alternation depends on day parity — pin
`Date.now` in any integration test.

---

# Handoff — Finance-feed measurement (server-side ledger + brainstorm telemetry), 2026-11-21

**Measurement only; no ranking, threshold or prompt change.** The finance-feed
work (Options A/B + the brainstorm focus gate) was live but judgeable only in the
browser console. Three surfaces are now server-side:

- **Brainstorm log line.** `lazy-agent-service` `POST /wallgarden/brainstorm`
  emits one structured line per request:
  `[WallgardenRoutes] /brainstorm {"finance_share":…,"domain_focus":…,"seed_domains":…}`.
  `finance_share` is the unweighted share of the request's `interests` that hit
  the client's finance lexicon (mirrored in `WallgardenService.FINANCE_LEXICON`);
  paired with `domain_focus` it shows whether the own-likes gate opened.
- **Feed-candidate ledger.** `gateAndRankDiscoveryVideos` builds one row per
  evaluated candidate — `form` (incl. `liked-channel-finance`), `finance`,
  `finance_trust` (Option B channel origin), `accepted`/`rejected`, the
  `financeScamReason()` `scam_pattern` on the rejected half, title tickers and
  the explore-drip arm (`drip_mode`, stamped by `maybeRunExploreDrip`). Rows are
  batched to `POST /sync/feed/candidates` and upserted by
  `(video_id, topic, form)` into `wallgarden.feed_candidates` — the same Mongo
  database the Wallgarden collector/sync already writes (`MONGO_URI` /
  `WALLGARDEN_MONGO_DB`); no new database, no new env var.
- **One-command aggregate (read-only).**
  `python3 sync-service/feed_candidates.py --days 14` prints finance share of
  feed supply, distinct finance channels, accepted finance videos, distinct
  tickers, scam rejections by pattern, forms and drip arms over the window.

Tests: `npm test` green (new `test/feed_candidates.test.mjs` +
`sync-service/test_feed_candidates.py`, 9 aggregate cases); the lazy-agent-service
route test `WallgardenBrainstormTelemetry.test.ts` (6 cases) plus its typecheck
and eslint are green.

---

# Handoff — Anti-stickiness (A3) + channel-quality layer (B), 2026-11-15

**Discovery feed, second batch.** Completes `plan/discovery_reset_and_channel_quality.md`.

- **Near-duplicate collapse (A3-3).** `findNearDuplicateTopic` (token-set Jaccard >= 0.8,
  cluster-guarded, negatives never merged) + `mergeNearDuplicateTopic` applied at every
  insert site: brainstorm, seed expansion, hand add/edit, and like-mining. A mined lookalike
  promotes the survivor to `like-mined` core at the mined weight and records the survivor
  phrase in `minedVideos`, so replay dedupes identically; earned origins are never
  downgraded by a generated insert.
- **Daily explore drip (A3-4).** `maybeRunExploreDrip`: once per 24h (`explore_drip_at`),
  expands the highest-weight like-mined seed by 3 topics with the weakest evidence tier.
  Stamps before the call so a dead backend cannot hot-loop the preload cadence.
- **Server frontier (A3-5).** `brain_graph.py` frontier is now "impressions < 8 AND PPR > 0
  AND likes < 0.5" (the hard-skip still runs first), sorted by `(-ppr, impressions, topic)`.
  New `GET /sync/brain/frontier-seeds` returns `{profile, resetAt, seeds:[{topic, ppr,
  impressions}]}` from the same `exploreFrontier` list (cap 15).
- **Channel quality (B1).** `buildChannelQuality()` (cached, invalidated with the liked-channel
  cache, `window.wgChannelQuality`): likes/dislikes from ratings, impressions/plays from
  `feedMix.shown` + watched ledgers, median views from the pool, plus subscriber/verified
  bonuses. `q = 0.45·medianViews + 0.35·likes − 0.50·dislikes − 0.40·unengagedImpressions`,
  clamped, `+0.15` for >=100k subs, `+0.05` verified.
- **Gates (B2).** In the fetch filter: drop channels with >=2 dislikes or >=8 impressions with
  0 plays; demote (score −2.5) channels with >=3 pool videos all >5M views and no likes/plays.
  Liked channels stay exempt. Drops log as `channel-dislikes` / `channel-unengaged`.
- **Scoring + cap (B3).** `authority += 0.25·q` (clamped), and composeSlate enforces 3 videos
  per channel per 24h across slates from `feedMix.shown`, relaxing only when nothing else fits.
- **Liked-channel supply (B4).** Fifth form `fetchLikedChannelUploads`: top 3 liked channels
  with a channelId, 6 uploads each, 6h per-channel cache, pool-fill only, same gate/score
  pipeline; `discoveryTopic` = the channel's dominant mined topic.
- **Subscriber/verified (B5).** `fetchChannelStats` parses `/youtube/channel/<id>` for
  subscriber counts and verified badges (7d TTL, 20 channels/run, 4 concurrent), and scraper
  items carrying `channel_follower_count` / `channel_is_verified` are consumed directly.

Tests: `npm test` 23 suites green (new `test/channel_quality.test.mjs`, `test/topic_dedupe.test.mjs`);
`sync-service` pytest 46/46 (5 new frontier/endpoint cases). Assets `?v=20261115-v75`.
Browser smoke: spam channel (2 dislikes, 8 unengaged impressions) dropped, liked kiln channel
kept and authority lifted, reset still keeps only earned topics.

---

# Handoff — Discovery reset (keep likes), like-first topic roles, expiring play evidence (2026-11-15)

**Discovery feed reset + like dominance.** The discovery feed kept re-seeding old generated
clusters while likes were drowned out. Four mechanisms caused it, all fixed here:

- **No reset affordance.** New Settings → Topics & Filters → **Reset topics (keep likes)**
  (`resetDiscoveryFeed` / `window.wgResetDiscovery`): keeps topics mined from a liked video,
  topics on a like rating, `likedTopics`, hand-added topics and topics played in the last 90
  days; drops every other (generated) topic and clears the signal ledger, suggestion pool,
  pending queue, 24h feed-mix ledger and rendered feed. Likes, dislikes, mined topics, burns,
  avoided videos, rejected facets, blocked channels, queue/playlists/watched are untouched.
- **Sync resurrection.** `topics` are browser-local, but `topicSignals` are synced, so a local
  wipe was undone by the next pull. The reset stamps `resetAt` (new `SYNC_FIELDS` entry) and
  both sides drop signal records older than that epoch: client in `_wgApplyRemoteFields`
  (+ filtering incoming pushes), server in `_merge_fields` → `_merge_topic_signals(reset_at)`
  and `brain_graph._live_topic_signals`. Likes (ratings/mined) are never filtered.
- **Generated topics took core seats.** `topicRole` honoured the backend planner's `role:"core"`
  for a whole brainstorm batch and derived core from `weight >= 10`. Every topic now carries
  `origin` (`like-mined | hand | engaged | brainstorm | seed | similar`); generated topics are
  capped at `adjacent` (or their `explore` birth role), brainstorm weight is capped at 6, and
  half of the core quota is reserved for like/hand-earned topics. A like also drops pending
  brainstorm entries from the queue before fronting the mined topic.
- **Weights and evidence.** Like-mined topics enter at A=10 / B=9 (+2 per decayed like, cap 16)
  — strictly above the brainstorm cap; `mined` records now carry a `tiers` map so a like mined
  in another browser replays at the right tier instead of being forced to B/4. Play-proven
  evidence expires after 90 days (`lastPlayAt`), and only like/hand-earned topics keep the
  decay/eviction/cap exemptions. `getScoreAndMatches` gives like-mined topics a 1.5x weight
  bonus and `scoreDiscoveryVideo` grades topic like-affinity (0.35 of authority) instead of the
  binary liked-channel flag.

Tests: `npm test` — 21 suites including the new `test/reset.test.mjs` (7 cases) all pass;
`sync-service` pytest 41/41 (6 new reset/merge cases). Assets bumped to `?v=20261115-v73`.
The wider channel-quality layer from `plan/discovery_reset_and_channel_quality.md` (Phase B)
is **not** implemented yet.

---

# Handoff — Dependency security refresh of the sync-service Python pins (2026-10-22)

**Dependency security refresh 2026-10-22.** `sync-service/requirements.txt` is what the Docker image installs
(`python:3.12-slim`). `pip-audit` on the old pins reported 18 advisories: `starlette` 0.41.3 (14, pulled in by
`fastapi==0.115.6`) and `pymongo` 4.10.1 (4). New pins: `fastapi` 0.115.6 -> 0.161.0, `starlette` 1.9.0 (now pinned
explicitly), `uvicorn[standard]` 0.34.0 -> 0.54.0, `pymongo` 4.10.1 -> 4.19.0. The set resolves under Python 3.11 and 3.12,
`pip-audit -r sync-service/requirements.txt` reports no known vulnerabilities, and `sync-service/test_merge.py` passes
25/25 before and after. `main.py` uses only `FastAPI`, `Body` and `CORSMiddleware`, so no code change was needed.
Needs a NAS redeploy to reach the container.

---

# Handoff — Discovery Feed Decay & Stochastic Slate, Smart Brain Graph (PPR + Thompson Sampling), Contrastive Facet Burn, Jetson Gate (`nemotron35`) & Music-Player Integration (2026-10-20)

Fixes the Discovery Feed stagnation (`"oklo stock"` monopoly and unresponsiveness to likes/watches), builds a server-side algorithmic Smart Brain Graph (`sync-service/brain_graph.py`) so the Jetson (`nemotron35`) is reserved strictly for creative topic generation, implements contrastive discriminating-facet blocking so burning `"vegan bbq"` blocks `"vegan"` + its cluster while protecting `"bbq"`, and repairs the Music Feed (`sw.js` syntax error, nginx `502 Bad Gateway` buffer overflow, `music-player` API integration, and single-query throttled fetching). Assets bumped to `?v=20261020-v71`.

## What changed
- **Discovery Feed Engagement Responsiveness & Decay (`app/app.js`, commits `37f827a`, `646c284`)**:
  - **30-Day Exponential Like Decay**: `getTopicEngagement(topic)` computes `decayedLikes` with a 30-day half-life (`0.5^(ageDays / 30)`). `isIgnoredTopic(topic, eng)` uses `(eng.decayedLikes ?? eng.likes) < 0.25` so stale 1-like topics (`"oklo stock"`, 89 days old with 20 unplayed impressions) lose permanent `PROVEN` immunity and retire after 6 unengaged impressions.
  - **Self-Match Double-Bonus Removal**: `getScoreAndMatches()` skips `vTopic === normTopic` so an unliked `discoveryTopic` tag no longer awards a synthetic `+30` match score.
  - **Stochastic Slate Sampling & 24h Cross-Slate Memory**: `composeSlate()` adds Gumbel-top-$k$ noise (`temperature: 0.15` in `buildSlateCtx`), enforces `lastTopTopic` anti-repeat on slot 0, widens cross-slate topic decay to `RECENT_SLATE_HORIZON_MS = 24h`, and suppresses unengaged shown videos for 7 days (`SHOWN_VIDEO_SUPPRESS_MS`).
  - **Fast Pool Turnover & Priority-0 Mined Topics**: `smartFeedSuggestionPool` shrunk from `1000` (14d TTL) to `200` (3d TTL), `WG_POOL_VERSION = "4"` flushes stale pool state, and newly mined topics from watched/liked videos are `unshift`ed to index 0 of `smartFeedTopicsQueue` with immediate incremental pool eviction.
  - **Engagement-Gated Expansion**: `recordTopicOutcome(topic, "imp")` never triggers `expandLovedTopic`; child topics with `parentTopic` require $\ge 1$ play or like before spawning grandchildren.
- **Contrastive Discriminating-Facet Blocking (`app/app.js`, commit `4cbbd2b`)**:
  - Burning a compound topic (e.g. `"vegan bbq"`) calls `computeContrastiveFacetBlock(topic, ctx)`, extracting protected positive heads (`"bbq"`, `"grilling"`, `"smoking"`, `"brisket"`) from liked/custom/played history and blocking only the discriminating modifier (`"vegan"`) plus its semantic cluster (`"plant-based"`, `"meatless"`, `"seitan"`, `"tofu"`, `"tempeh"`, `"veganism"`, `"dairy-free"`) in `blockedFacets` (synced via `sync-service/main.py`).
- **Music Feed Repair & `music-player` Integration (`app/sw.js`, `nginx.conf`, `app/app.js`, commit `e5b547e`)**:
  - Fixed top-level `return;` syntax error in `app/sw.js`.
  - Fixed nginx `502 Bad Gateway` (`upstream sent too big header`) on `/youtube/results` by adding `proxy_buffer_size 32k; proxy_buffers 8 32k; proxy_busy_buffers_size 64k;`, and added `/music-api/` reverse proxy to `music-player` (`http://10.0.0.16:5009/api/`).
  - Hydrates music seeds from `music-player` (`/music-api/favorites`, `/music-api/music/history/recent`, `/music-api/music/history/popular`, `/music-api/artists/stats`, `/music-api/graph/discovered`), tightens hyphenated video title splits so non-music titles (`"How Slipcasting Works"`, `"A Coupla Fat Guys Cooking Show"`) are rejected, replaces 4-way `fetchVideosForTopic` with single-query `fetchMusicVideosForQuery` through a shared 4-slot client semaphore (`withScraperSlot`), and caps each artist at 2 tracks per batch.
- **Smart Brain Graph (`sync-service/brain_graph.py`, `sync-service/main.py`, `Dockerfile`, commit `bc27cd9`)**:
  - Runs Personalized PageRank ($\alpha = 0.85$) over a multi-edge co-engagement/lineage/token-Jaccard topic graph combined with Beta-Bernoulli Thompson Sampling ($\text{Beta}(1 + \text{plays} + 2\cdot\text{likes}_{\text{decayed}}, 1 + 0.35\cdot\text{ignored\_imps})$), deterministic `<5ms` grounding (`POST /sync/brain/ground`), and frontier novelty detection (`GET /sync/brain/recommendations`, `GET /sync/brain/frontier-seeds`).
- **Jetson `nemotron35` Gate (`lazy-agent-service@320bd24`)**:
  - Pinned `EXPECTED_JETSON_MODEL = "nemotron35"`, added 2-slot priority semaphore (`maxInFlight = 2`, 90s queue TTL for $\ge \text{P1}$), and disabled `POST /wallgarden/classify-candidates` (returns `{ classifications: [], disabled: true }` with 0 LLM calls).
- **Validation**:
  - 19/19 Node test suites (`npm test`) and 25/25 Python `sync-service` + `brain_graph` tests passing.
  - Both `lazy-agent-service` (`320bd24`) and `youtube-wallgarden` (`bc27cd9`) deployed and verified on Synology NAS.

---

# Handoff — Music Feed, Anti-DJ Mix Gate, Queue Autoplay Fix & FYP Avoidance Loop (2026-09-16)

Fixes the queue/play-next autoplay bug, introduces a dedicated algorithmic Music Feed strictly filtering out DJ mixes and compilations in favor of standalone artist tracks, and creates a two-way recommendation avoidance feedback loop between regular YouTube browsing and Wallgarden. Assets bumped to `?v=20260916-v70`.

## What changed
- **Queue & Play Next Autoplay Fix**:
  - `addToQueue(video, playNext)` in `app/app.js`: eliminated flawed `!isWatchMode` condition that forcibly stopped active playback and autoplayed the new video when floating in Miniplayer or browsing the feed. Active playback is strictly preserved uninterrupted.
  - Video card 3-dot dropdown menu updated with "Play Next" (inserts at head of queue), "Add to Queue" (appends to queue), and "Add to Playlist" options with SVG icons and click handlers.
  - Test suite: `test/queue_playback.test.mjs` verifying queue preservation during watch mode, miniplayer mode, idle state, FIFO playback, and dropdown action availability.
- **Dedicated Music Feed & Anti-DJ Mix Gate**:
  - Dedicated "Music Feed" sidebar navigation button in `app/index.html` and view orchestration in `app/app.js` (`renderMusicFeed()`, `loadNextMusicFeedBatch()`).
  - Binary Anti-DJ Mix gate (`isDjMixOrCompilation(video)`) strictly eliminating tracks $> 14$ minutes and matching regex for full mixes, DJ sets, club mixes, live sets, megamixes, compilations, mixtapes, boiler rooms, soundtracks, discographies, and album streams.
  - Automatic music taste seeding (`getMusicSeeds()`): extracts verified artist channels (including `- Topic` channels), liked track artist splits, and music genre topics from the user's active preferences.
  - Test suite: `test/music_filter.test.mjs` validating rejection of mixes/compilations, pass-through of authentic artist songs, and music seed extraction.
- **Two-Way Extension FYP Avoidance Loop**:
  - `extension/scripts/content.js`: observes YouTube recommendation cards (`ytd-rich-item-renderer`, `ytd-video-renderer`, etc.) entering the viewport. Cards seen for $\ge 15$ seconds that are NOT clicked are marked as skipped/uninteresting and dispatched in batches via `FYP_AVOID_BATCH`.
  - Rejection handler (`handleRejection`): clicking YouTube's native "Not interested" sends `NOT_INTERESTED` (recording avoidance and setting $-5$ rating in Wallgarden), while "Don't recommend channel" sends `BLOCK_CHANNEL`.
  - `extension/scripts/background.js`: persists `NOT_INTERESTED` and `FYP_AVOID_BATCH` events to the server's `PUT /sync/global` endpoint under `avoided` and relays `WG_EXT_SYNC` to open Wallgarden tabs.
  - `sync-service/main.py`: added `avoided` to `SYNC_FIELDS` and LWW map mergers. Verified with `test_lww_avoided_merges_by_timestamp` in `test_merge.py`.
  - `app/app.js`: added `avoidedVideos` state, `isAvoidedVideo(video)` gate hooked at the top of `isSpamShapedVideo`, snapshot persistence in `_wgSyncSnapshot()`, and `handleExtensionSyncEvent` handling `FYP_AVOID_BATCH`, `NOT_INTERESTED`, and `BLOCK_CHANNEL`.
  - Fixed binary null byte in `extension/scripts/content.js` (`commentKey`) replacing with `\u0000`.
  - Test suite: `test/fyp_avoidance.test.mjs` verifying avoidance gates, message ingestion, and feed eviction.
- **Validation**:
  - All 18 unit test suites in `npm test` passing cleanly.
  - All 22 server sync merge tests in `sync-service` passing cleanly.

---

# Handoff — floating bottom-right miniplayer & full feed discovery (2026-09-16)

Adds floating bottom-right Miniplayer (Picture-in-Picture) support so users can continuously watch YouTube videos while browsing and scrolling the discovery feed at 100% full width. Assets bumped to `?v=20260916-v69`.

## What changed
- **Zero-reload miniplayer mode**: `#inline-player` transitions seamlessly via `body.miniplayer-mode` to a fixed floating window on the bottom right (`380px`, `bottom: 24px`, `right: 24px`) without detaching, re-inserting, or restarting the playing iframe or `<video>` stream.
- **Feed restoration**: In miniplayer mode, `.main-content` clears grid column splits, restoring `.feed-section` to full viewport width for unrestricted browsing, filtering, and infinite scrolling.
- **Quick controls**:
  - Minimize button in inline player action bar (`.btn-toggle-miniplayer`, labeled `Miniplayer (i)`).
  - Hover overlay on video with Expand to Watch View, Close, and Play/Pause toggle.
  - Compact bottom strip displaying video title, channel, expand, play/pause, and close.
  - Clicking miniplayer outside buttons expands it back to the full side-by-side watch mode.
- **Keyboard shortcuts**: `i` toggles between watch mode and miniplayer mode (ignoring input/textarea targets); `Escape` restores watch mode.
- **Auto-minimize**: Navigating sidebar views (Smart Feed, Subscriptions, Liked Videos) or submitting a search while watching a video automatically minimizes the player into the corner so the new feed has full width.
- **Test suite**: Added `test/miniplayer.test.mjs` covering state transitions, DOM preservation, keyboard gating, auto-minimization, and cleanup. All 15 unit test suites pass.

---

# Handoff — the calibrated feed: dated rows, a composed slate, topic roles (2026-09-06)

Four commits on this repo (`6f8215c` era buckets + ledger, `cfaf6d2` slate,
`ab26c4c` topic roles, `4316e65` plan), plus `trading-service@631935ab`
(scraper dates, redeployed as scraper-service) and
`lazy-agent-service@5955b89` (roles + FIT). All three containers deployed to
synology and live-verified. Assets at `?v=20260906-v68`.

The blueprint with the full audit was `plan/calibrated_feed.md` — built
(`4316e65`, `7132c5a`, `4621985`/`7b5e220`) and purged from `plan/` on
2026-11-14; its history lives in git.

## Why

"Random topics pulling random videos" was five mechanisms, each reasonable:
every discovery video arrived UNDATED (the scraper's date repair was gated on
`require_transcript`), the per-topic rank was computed and then the whole pool
was SHUFFLED (`_rankScore` was never read again), retrieval never asked
YouTube for any era, the brainstorm prompt told 75% of every batch to leave
the user's scene, and topic selection was a full-pool shuffle where weight
decided WHEN a topic was fetched, never WHETHER.

## What is live

- **Dates.** Every scraper row now carries `published_at` (approximate:
  month/year real, day = today's) plus `published_at_estimated` and a
  `description` snippet. Probe after deploy: 90/90 dated across three forms,
  upload years 2009–2026. Pool version 3 flushed the undated pool.
- **Era buckets + prior.** `eraBucketOf` (recent <1y / mid 1–4y / classic
  4–10y / vintage >10y, 10-day edge tolerance; undated = unknown, charged to
  recent). `deriveEraPrior` = dated likes smoothed toward 35/35/25/5.
- **Four retrieval forms** (`DISCOVERY_FORMS`): recent (`sp=CAMSBAgFEAE=`,
  popularity + this year), broad, depth, proven. Limits scale with the topic's
  role budget (10/8/5). Cold-start fan-out 6 → 4 topics.
- **One rank scale** (`rankScoreFor`) recomputed at composition time.
- **`composeSlate`** — Steck-calibrated, MMR-penalised, channel/topic-capped,
  one explore slot, deterministic. `takeSlate` at both draw sites; the shuffle
  and `pickDiverseBatch` are gone. Per-topic keep of 8 is itself a slate.
- **Topic roles** (core / adjacent / explore) stamped at birth, derived for
  legacy entries; `composeTopicQueue` builds 30-topic slates at 60/25/15 with
  core calibrated across liked clusters by like share and an explore share
  that adapts to its hit-rate; graduation on play/like; explore expiry on
  IGNORED. Brainstorm asks for 60 topics and sends `rateFit`.
- **Backend**: roles decided per batch (one blended CORE at 0.6, ADJACENT
  by cluster share, EXPLORE at 0.9), FIT rubric next to ANCHORING, `/similar`
  sees all seeds and the failed-shape line and is rated, `promptVariant`
  echoed, grounding evidence carries views + years and may return DEAD.
  Live probe: 20 topics → roles 7/8/5, fits 18 HIGH / 2 MED, variant echoed.

## Instruments — this is how the change gets judged

```
wgFeedMix()   // era shown vs target, KL, plays/likes per 100 shown, top channels with max-in-any-12, per-mode shuffle/slate
wgEraPrior()  // default vs derived era prior, dated-like count
wgTopicMix()  // topics by role (engaged % of shown), core fetched share vs like share per cluster, explore hit-rate, v1/v2/v2-nofit arms
wgPromptAB()  // unchanged; the brainstorm path finally stamps src
WG_DEBUG = 1  // logs each composed slate's era/topic/channel breakdown
```

Acceptance after ≥ 7 days of ledger and ≥ 20 shown topics per role was written
in `plan/calibrated_feed.md` (built; purged 2026-11-14, recoverable from git).
**Do not edit prompts or constants before that
horizon** — this repo has learned twice that an eyeball read does not survive
n = 30.

## Same evening: why it took so long to load (`381660d`, assets `v68`)

The user asked why the feed took so long and why "discovering more" never
ended. Three measured causes, none of them the ranking math:

| measured | value |
|---|---|
| classify 30 candidates on the Jetson | **10.2 s**, and `fetchVideosForTopic` AWAITED it before returning — nothing rendered until the scraper AND the model had answered |
| cold start | every topic's videos held behind one `Promise.all` until the slowest topic came back |
| 16 parallel scraper searches (4 topics x 4 forms) on the 4-core NAS | **14.7 s wall, 13 of 16 EMPTY** (10 s subprocess timeout, no fallback) — the preloader got `[]` and asked again every 1.5 s |

Fixed: `scheduleLateClassification` (verdicts land in the background, at most
two in flight, NOVELTY/OFF_TOPIC evicted from the pool when they arrive);
the preloader absorbs each topic as it lands and renders the first batch from
the first topic back; cold-start fan-out 3; per-form timeout 30 s. Scraper
side (`trading-service@7c7c6a58`, redeployed): a 3-wide gate on yt-dlp
subprocesses, 25 s each, and a 30-minute search cache. Re-probed after the
deploy: the same 16-wide burst returned **0 empties** (was 13), and a repeated
single search answers in ~0.1 s. The scraper runs two uvicorn workers, so the
cache is per worker — a repeated burst still misses about half the time.

`test/feed_latency.test.mjs` pins all three client changes.

## Traps for the next session

- Bump every `?v=` (now `20260906-v67`) or the immutable cache serves the
  old bundle; three bumps happened in one session for three deploys.
- `window.wgX` helpers live on the VM's `window` in tests: `get("window").wgX`.
  Copy VM arrays out with `plain()` before `deepStrictEqual` (test/_boot.mjs).
- YouTube's this-year window is honoured on most calls but not all: one
  "raku kiln firing" call through the container returned 2015/2020/2021 rows
  while the same request direct and a retry were all 2025–2026. The slate
  charges rows by their REAL date, so a leaky window costs nothing but one
  wasted form.
- `sort:"date"` is relevance order since YouTube's Jan 2026 change; the
  channel-sync fallback still asks for it. Documented, not fixed.
- The Jetson currently reports model `nemotron35`; the backend pins the box,
  discovers the model, and only warns when it is not the expected Qwen.
- `test:smoke` needs `.venv` (gitignored) — from a worktree run
  `../youtube-wallgarden/.venv/bin/python test/smoke.py` (12/12 today).

---

# Handoff — pinned to the Jetson, and the AI channel suggestion never ran (2026-08-22)

Commit `b29bdf0` (this repo) + `lazy-agent-service@8456371`. Both containers
deployed to synology and live-verified. Assets at `?v=20260822-v61`.

## Why

All wallgarden LLM work now runs on the **Jetson** (10.0.0.30:8000,
`cyankiwi/Qwen3.6-35B-A3B-AWQ-4bit`). Gold Spark is shared with the trading
stack and is deliberately no longer used — not even as a fallback. The backend
enforces the pin; see `lazy-agent-service/HANDOFF.md` for the resolver change
and the GPU-counter evidence.

The 07-28 note in this file said *"Provider resolution still prefers Gold Spark
(`vllm-2`, gemma-4-26B) over Jetson's Qwen — unchanged behavior"*. That is now
resolved, and Gold Spark has since been swapped to `deepseek-v4-flash-0731`.

## The trap this repo contributed

The dashboard persists its dropdown pick as `provider::model` in localStorage
(`state.settings.llmModel`) and `buildLlmContext()` (`app.js`) sends it on
**every** `/api/wallgarden/*` request. The old backend took that hint verbatim
and skipped resolution entirely — so the browser, not the server, chose the box.

**Changing only the server default would have looked fixed on a clean profile
and changed nothing in an existing tab.** The backend now ignores non-Jetson
hints. Existing tabs also self-heal: `/wallgarden/models` returns only the
Jetson, so `fetchWallgardenModels()` finds the saved value missing and
re-selects.

## The bug that was hiding behind a `catch`

The channel-recommendation call (`app.js`, the `vllmPromise` block) is the ONE
path that skips the wallgarden backend and hits prism directly. It did:

```js
const resp = await fetch("/prism/chat", { … });
const data = await resp.json();
```

**Prism's `/chat` streams SSE unless you pass `?stream=false`.** The body was
`data: {…}` frames, `resp.json()` threw at character 0 on every single run, and
the surrounding `catch` turned that into a `console.error`. The "AI Suggestion"
source silently never appeared in the recommendations list — for as long as the
call has existed.

Measured through this container's own nginx proxy:

```
POST /prism/chat                  -> body starts 'data: {"type":"user_message"…'
                                     JSONDecodeError at char 0
POST /prism/chat?stream=false     -> {"text":"OK"}
```

Same call also sent snake_case `max_tokens`, which prism's `/chat` silently
drops (already noted in the 07-28 handoff below) — so its 1000-token cap was
never applied. Now `maxTokens`.

## Qwen3.6 reasons by default

The Jetson's model puts everything in a separate `reasoning` field and leaves
`content: null`. Probed directly: a 16-token budget returned `content: null`,
`finish_reason: "length"`, all tokens spent reasoning. Any direct call from this
repo must send `thinkingEnabled: false` — it is mandatory, not a tuning knob.
The backend's `callPrismChat` already sent it; the direct `/prism/chat` call did
not, and now does.

`getPinnedModel()` (next to `parseModelSetting`) is the single client-side
identity helper: it prefers whatever the backend reports for the Jetson — so a
re-provisioned box heals itself — and falls back to the pinned constant only
before the model list has loaded.

## Verified

- `npm test` — 5 suites pass. `npm run build` — clean. `npm run test:smoke` — 12/12.
- Live: `/api/wallgarden/models` returns only the Jetson; the minified bundle
  serving from the container contains both the pin and `?stream=false`.
- Every backend LLM route exercised live (brainstorm, similar, taste-profile,
  extract-topics, judge-topics, classify-candidates) — all HTTP 200, and the
  Jetson's `vllm:request_success_total` moved while Gold Spark's never did.

## Traps for the next session

- **Bump every `?v=` string** (now `20260822-v61`) or the change silently does
  not ship — `app.min.js`/`.css` are gitignored and the Dockerfile re-minifies.
- The settings "LLM Configuration" dropdown is now informational: only the
  Jetson is ever offered, and the backend refuses anything else.
- If you add another direct-to-prism call, it needs all three:
  `?stream=false`, `maxTokens` (camelCase), and `thinkingEnabled: false`.

---

# Handoff — "Editorial Garden" UI retheme shipped (2026-07-28)

Commit `8b87871`, deployed to synology, live-verified (v55 assets serving,
Fraunces loading, smoke 12/12, popup e2e 14/14).

## What changed

Full visual redesign replacing the generic Tailwind-blue/glassmorphism look
with an editorial magazine style on a moss/sage garden palette:

- **Tokens are single-source** in `app/index.html` `:root` (inline critical
  CSS) — app.css no longer defines any. OKLCH moss accent kit
  (base/hover/deep/subtle/contrast), 3-step warm surfaces, 4-step text ramp,
  alpha hairline border ramp, terracotta danger / dry-gold warning. Legacy
  names (`--card-border`, `--theme-blue-*`, …) are ALIASES to new tokens —
  migrate off them, don't redefine.
- **Fraunces** (Google Fonts) is the display face: wordmark, view titles,
  video/card titles, modal headers, empty states. Inter stays for UI.
- **Compact buttons**: `.btn` 26px / `.btn-sm` 22px, hairline quiet variants,
  solid moss primary with dark-ink text. No glows, no press-scale, no lifts.
- **Editorial cards**: `.video-card` has no box chrome — rounded thumbnail +
  serif title + 11px meta on the page surface. Hover = thumb brightness, not
  translateY.
- **Emoji → SVG**: `icon(name, size)` helper + `ICONS` map at top of app.js;
  index.html emoji buttons are inline Lucide-style SVGs. 🌿 stays as the brand
  mark; 🌤 stays in the weather widget. Toast emoji prefixes stripped.
- Inline styles consolidated: index.html 117 → 49 (rest are token-refs/layout);
  new utility classes at the bottom of app.css (`.input-field`, `.filter-input`,
  `.stat-box`, `.settings-section-card`, `.icon-14`, …).
- `extension/popup/popup.css` rewritten on mirrored token values (extension
  can't import app css — keep in sync manually). Old #4CAF50 theme is gone.
- `ontologyRenderer.js` canvas colors moved to the garden palette
  (TYPE_COLORS + stage/tooltip/edge colors near their draw sites).

## Follow-up (same day): watch-page compaction + nav collapse (`68e9545`)

- Player sidebar actions are compact auto-width `btn-sm` chips in wrap rows
  (`.sidebar-actions-grid` is now flex-wrap; `.sidebar-actions-row` added).
- FIXED a v55 regression: `ensureInlinePlayer` builds its HTML from a
  joined array of PLAIN strings — `${icon(...)}` rendered literally. Any
  future icon substitution there must use `' + icon("x") + '` concatenation.
- `.btn` now has `white-space: nowrap`.
- Desktop nav collapse — REDONE in `df1d169` to match prism-client's
  NavigationSidebarComponent (the first cut hid the sidebar entirely,
  which was wrong):
  - Collapsed = **52px icon rail**, not `display:none`. Icons stay
    visible; `.nav-label`, `.nav-count`, `.brand-name`, `.brand-icon`,
    `.btn-sidebar-label`, `.weather-widget` hide inside the rail.
  - Toggle lives IN the sidebar brand row (`#btn-nav-collapse`), not the
    header. Right-aligned when expanded; centered + `scaleX(-1)` when
    collapsed so it reads as "expand". Header burger is mobile-only again.
  - State is `html[data-nav-collapsed="true"]`, applied **pre-paint** by
    an inline `<script>` in index.html — app.min.js is deferred, so a
    JS-only restore flashed the full sidebar on every load.
  - The rail CSS is DUPLICATED in the index.html critical block and in
    app.css (app.min.css loads later and wins) — edit both or the
    collapsed state changes after CSS load.
  - Footer button labels are wrapped in `.btn-sidebar-label` spans; they
    were bare text nodes that CSS could not hide.

## Traps for the next session

- **Tokens live ONLY in index.html** — do not re-add a `:root` to app.css
  (app.min.css loads after the inline block and would win the cascade).
- `npm run build` + bump ALL `?v=` strings (now `20260728-v55`) or the theme
  silently doesn't ship. min files are gitignored; deploy copies working tree.
- `.ontology-node-detail` display toggling is JS `style.display` over a class
  default of `display:none` — works, don't "fix" it.
- Verification gates that must stay at zero: `rgba(74, 222, 128`,
  `#3B82F6|#60A5FA|#1E40AF|#4CAF50`, `backdrop-filter` in app.css.

## Open / follow-ups

- app.js still has 97 inline styles in template strings (all token-referencing
  or dynamic) — further consolidation is polish, not correctness.
- A light theme is now a ~25-token override block under
  `[data-theme="light"]` in index.html + a toggle; structure is ready.
- Fraunces weight is set via `font-weight: 520/550` (variable axis); if a
  fallback serif renders (offline), weights round to 500 — acceptable.

---

# Handoff — topic pipeline actually reaches the model now (2026-07-28)

Commit `d73599f` (this repo) + `lazy-agent-service@33f9b05`. Both containers
deployed to synology and live-verified (curl probe: 25 rated topics in 7.2s).

## Why — every single topic call was failing, deterministically

The 07-27 likes→topics engine shipped against a broken LLM path. NAS logs +
prism source showed:

- `callPrismAgent` hit prism **`/agent`** with no `agent` field and
  `enabledTools: []`. Prism ignores an empty array (`AgenticToolResolver`
  requires `length > 0`) and defaults to the **full CODING persona**: 17K-token
  system prompt + **361 tool schemas ≈ 106K tokens** on a 100K-context vLLM
  model.
- Budget went negative before the request started; output clamped to 1024 <
  the 4096 viable minimum, so prism's ContextExhaustionGuard **skipped the
  model call on every request and returned an empty HTTP 200**. Wallgarden
  parsed nothing, retried 3× per batch × 4 batches — 15 doomed calls plus
  ~80 memory-retrieval embedding calls per user action (the "embedding spam").
- The infamous "0 output tokens remain out of a 0 token window" message is a
  prism **display bug** (`ReActHarness.ts:425-426` hardcodes 0); the real
  window was 100000. The `memory:extract` entries in the request log are a
  co-traced background hook, not the failure.
- The frontend swallowed every error (`console.error`, status "Ready") and the
  preload refill loop refired every 15s forever.

prism-service is READ-ONLY for us, so everything is fixed caller-side.

## What shipped

**lazy-agent-service `33f9b05`**
- `callPrismAgent` → `callPrismChat`: **`POST /chat?stream=false`** — prism's
  plain server-to-server completion path. No persona, no tool schemas, no
  memory-retrieval embeddings. Gotchas encoded in the code: `maxTokens` must be
  camelCase (`max_tokens` is silently dropped by `/chat`), and
  `skipConversation: true` or every call persists a conversation doc.
- Attribution header is now `x-project: youtube-wallgarden` (was
  `lazy-tool-service`) — dashboard files wallgarden traffic correctly.
- Empty response text now **throws** (it's a gateway failure, never valid
  output) instead of laundering into "no topics" fake-success.
- Retry ladders got 1s/4s backoff. `rateTopics` / `judgeTopicGrounding` no
  longer return `{}` on a failed LLM call: one retry, `logger.error`, and both
  now return `{ …, failedBatches, totalBatches }`; the routes expose
  `degraded: true` (`topics`/`rated`/`verdicts` shapes unchanged — old clients
  fine).

**youtube-wallgarden `d73599f`**
- Failures toast + set status text (brainstorm/similar/mining/taste).
- Refill loop: 15s cooldown **doubles per consecutive brainstorm failure**
  (cap 5min), gated on `max(lastBrainstormTime, lastBrainstormAttempt)` — the
  attempt stamp was written-but-never-read before.
- Mining: per-video strike counter on the synced rating record
  (`st.v.extractionAttempts`); after 3 strikes → `st.v.extractionFailed`,
  never re-sent. (The 13/54 likes that never extract were being re-paid on
  every dashboard load.) Network/HTTP errors don't count strikes — only a
  successful response that omitted the video.
- nginx `/api/` timeouts 120s → 110s: stack staggers prism 100s < nginx 110s
  < browser 120s, so each layer sees a real error instead of racing timers.

## Verified live

- `curl :5591/wallgarden/brainstorm` (3 interests, numTopics 25) → 25 on-taste
  topics, `17A 8B 0C`, 7.2s total.
- prism logs during the probe: clean `[chat]` acquire/release pairs tagged
  `[youtube-wallgarden/admin]`, **zero** ContextExhaustionGuard /
  OutputTokenClamp / embedding lines.
- `docker ps` after deploy: both containers Up + healthy.

## Notes / not done

- Provider resolution still prefers Gold Spark (`vllm-2`, gemma-4-26B) over
  Jetson's Qwen — unchanged behavior, just now visible in logs.
- The prism-side bugs (empty-200 on guard skip, hardcoded 0/0 message,
  `enabledTools: []` ignored) are documented here but NOT fixed — Rod's code.
  Any other caller of `/agent` without an explicit lightweight agent will hit
  the same 106K wall.
- Frontend doesn't yet render the new `degraded` flag anywhere; it's in the
  responses when wanted.

---

# Handoff — likes → topics engine + ranked discovery (2026-07-27)

Commit `cd6b57b` (this repo) + `lazy-agent-service@5f1ab29` + `trading-service@038d365,652cdf9`
(scraper source). All three containers deployed to synology and live-verified.

*(superseded sections trimmed — see git history for the full 07-27 handoff;
its "13/54 likes retry every load" note is fixed by the 07-28 strike counter
above)*
