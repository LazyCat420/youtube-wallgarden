# Wallgarden engineering audit & roadmap — 2026-12-14

Scope: YouTube Wallgarden (`apps/youtube/youtube-wallgarden`), worktree `wt-audit-cleanup` based on `ff9f5b4`, with the audit/cleanup slices applied on top. Paths are relative to the repo root. The architecture summary that used to live only in `HANDOFF.md` is now embedded at the top of `app/app.js:27-84`.

---

## 1. Home / Smart Feed pipeline end-to-end

**Entry:** `initSmartFeed()` (`app/app.js:1305`) builds the fetch queue, injects graph-discovered topics, starts preloading and kicks the daily explore drip. At boot, `loadState() → purgeUnearnedTopics() → pruneTopicPool() → initSmartFeed() → renderFeed()` (`app/app.js:1358-1371`).

1. **Queue composition — `composeTopicQueue()` (`app/app.js:910`)**
   - `QUEUE_COMPOSE` (`app/app.js:307-317`): 60-slide slate, `core .60 / adjacent .25 / explore .15`, explore band `[.05, .25]` adapted by `adaptiveExploreShare()` (`app/app.js:888`), per-role fetch budgets `10/8/5`.
   - Role quota via `largestRemainderSlots()`, liked-cluster calibration, recency damping via `lastPlayAt` (not passive `rec.t`), cluster caps and probe cadence (`state.topicProbeSeq % TOPIC_RETIRE.probeEvery`).
   - Queue is a `string[]` in `state.smartFeedTopicsQueue`.
2. **Four fetch forms — `fetchVideosForTopic()` (`app/app.js:13336`)**
   - `DISCOVERY_FORMS` (`app/app.js:12216-12221`):
     - `recent`: `sp: "CAMSBAgFEAE="` (popularity + uploaded this year), limit 8
     - `broad`: `sort: "relevance"`, limit 10
     - `depth`: `sort: "relevance"` on `topic + facet/qualifier` (`getRandomDepthQualifier()` / policy facet), limit 8
     - `proven`: `sort: "views"`, limit 6
   - Forms fan out in parallel through `Promise.all` + scraper slots, each POSTing `/scraper/collect` (30 s abort). Limits are scaled by role budget `topicFetchHint()` (`app/app.js:1260`).
   - Additional supply: liked-channel uploads via `fetchLikedChannelUploads()` (`app/app.js:13935`); music topics add artist/track queries via `musicSupplyQueriesForTopic()` (`app/app.js:10306`).
3. **Gates & ranking — `gateAndRankDiscoveryVideos()` (`app/app.js:13587`)**
   - Hard spam-shape gate, channel-quality gates (`channel-dislikes`, `channel-unengaged`), channel gossip (`channel-gossip*`), search-result relevance/topic-mismatch (`topicSubjectSet`), blocked/watched/disliked/facet gates, finance-scam gate, burn filter, and opt-in LLM classification (`classifyCandidatesWithLLM()`, ~`app/app.js:12260`, cached by video+topic via `cachedClassificationFor()`).
   - Per-candidate ledger rows are built here (`feedCandidateRow`) so rejected supply is measurable; rejected rows carry `rejected` reason.
   - Scoring: `scoreDiscoveryVideo()` (`app/app.js:6478`) → 4-axis intent/authority/maturity/watchability, then `rankScoreFor()` (`app/app.js:12335`) folds classifier verdict (`ON_TOPIC +8`, `ADJACENT +2`, `NOVELTY −30`, `OFF_TOPIC −40`) with legacy score.
4. **Pool — `state.smartFeedSuggestionPool`**
   - Survivors enter the pool; `fillSmartFeedPreloadBuffer()` (`app/app.js:14497`) refills it; `trimPoolPerTopic()` (`app/app.js:13059`) caps per-topic supply; pool version/topic hygiene runs in `loadState()` (`app/app.js:2562-2590`).
5. **Slate composition — `loadNextSmartFeedBatch()` (`app/app.js:14814`) → `takeSlate()` (`app/app.js:13281`) → `composeSlate()` (`app/app.js:12766`) / `composeHardSlate()` (`app/app.js:12383`)**
   - `composeSlate` implements Steck-style calibrated re-ranking: era KL calibration against `ERA_TARGET_MIX`, repeat penalty, channel/topic/cluster caps, Gumbel-top-k when `temperature > 0` (`SLATE_DEFAULTS` at `app/app.js:12360-12370`).
   - `composeHardSlate` is the stream mixer (plan §4.3): per-cluster seat targets, stride/deficit scheduler, trailing-window cluster/channel/topic gaps, title-signature gap, relaxation ladder; selected when `hardMix === true`.
6. **Render & ledger — `renderFeed()` (`app/app.js:7341`) / `renderCard()` (`app/app.js:7330`)**
   - Emitted cards are recorded in `state.feedMix.shown` by `recordFeedShown()` (`app/app.js:6253`): `{id, era, topic, cluster, sig, pos, channel, channelId, form, mode, t, finance}`.
   - `playVideo()` (`app/app.js:8011`) and like/dislike wiring stamp rows via `markFeedEvent()` (`app/app.js:6296`).
7. **Signals ledger — `recordTopicSignal()` (`app/app.js:3381`)**
   - `SIGNAL_THRESHOLDS` (`app/app.js:3305`): `imp: 10` (5 s dwell impressions), `open: 4` (search/pill open), `play: 3`.
   - Per-client counters `state.topicSignals[topic].c[clientId] = {imp, open, play}`; threshold crossings enqueue agent jobs (`enqueueAgentJob("expand_topic", …)`) and are flushed after idle by `maybeFlushAgentQueue()` (`app/app.js:3498`).
   - Impressions are deduped by video id; passive impressions never expand; `play` promotes role, clears retirement and probe cooldown.
   - Sync merge: `mergeTopicSignals()` (`app/app.js:3979`) ↔ `sync-service/signal_merge.py:_merge_topic_signals()` (per-client high-water max, reset-epoch filtering).

---

## 2. Topic data model, provenance, roles, weights, retirement & probe cadence

Documented at `app/app.js:27-84`.

**Record shape (`state.topics[]`):**
`{ phrase, weight, origin, role?, bornRole?, cluster?, parent?, src?, addedAt?, earnedAt?, graduatedAt?, retiredAt?, retiredUntil?, retiredBy?, retiredExpiredAt?, weightBeforeRetire?, fit?, tier?, gen? }`

- `phrase` always compared through `normalizeTopic()` (`app/app.js:1467`, trim + lowercase).
- **Provenance (`origin`)** (`app/app.js:2015`):
  - `like-mined` — mined from liked videos (`applyMinedTopics`, `app/app.js:11492`)
  - `hand` — user-added topic (exempt from broad-topic retirement, probing, and mined-origin downgrade; still removed by an explicit `burnTopic()` and its siblings can be demoted by that burn path)
  - `brainstorm` / `seed` — generated guesses (`GENERATED_TOPIC_ORIGINS`, `app/app.js:1956`)
  - `similar` — legacy `/similar` origin, still treated as generated
  - `engaged` — a generated topic that earned a like/play/graduation (`promoteTopicRole`, `app/app.js:433`)
- **Weights:** `LIKE_MINE_BASE_WEIGHT = { A: 10, B: 9 }`, `BRAINSTORM_WEIGHT_CAP = 6`, `PROVEN_PLAY_TTL_MS = 90 d` (`app/app.js:1957-1959`); negatives are burns (`burnTopic`, `app/app.js:1811`).
- **Roles:** `TOPIC_ROLES = ["core", "adjacent", "explore"]` (`app/app.js:306`); `topicRole()` (`app/app.js:329`) / `baseTopicRole()` (`app/app.js:341`):
  - generated topics are adjacent at best (or explore if `role`/`bornRole` is explore) until evidence promotes them;
  - retired topics return `"adjacent"`;
  - broad phrases need earned evidence (`isBroadTopicEarned`, `app/app.js:318`) to stay core;
  - legacy entries derive `core` from proven/like-count or `weight >= 10`, else `adjacent`.
- **Retirement:** `TOPIC_RETIRE` (`app/app.js:2806`):
  `{ minImpressions: 8, likeFloor: 0.25, weight: 6, retireTtlMs: 30 d, probeEvery: 4, maxRetireShare: 0.10, probeCooldownMs: 7 d }`.
  `isTopicRetired()` (`app/app.js:2809`), `markTopicRetired()` (`app/app.js:2830`), `clearTopicRetirement()` (`app/app.js:354`).
  Retirement is time-limited (`retiredUntil`); retired labels stay in a 30-day probe pool.
- **Probe cadence:** every 4th `composeTopicQueue()` attempt (`probeEvery: 4`) drafts one eligible probe label; per-label cooldown 7 days; empty-feed last resort at most once per day (`TOPIC_PROBE_LAST_RESORT_MS = 24 h`, `app/app.js:379`). Helpers: `isProbeCandidate()` (`app/app.js:388`), `pickProbeCandidate()` (`app/app.js:395`), `recordTopicProbe()` (`app/app.js:407`), `sanitizeTopicProbeLog()` (`app/app.js:422`). Persisted in `topic_probe_log` / `topic_probe_seq` / `topic_probe_last_resort_at` (`app/app.js:3558-3565`), **client-local only** (see roadmap).

---

## 3. Every topic source / generation path

| Path | Entry point | Notes |
|---|---|---|
| Default seeds | `DEFAULT_TOPICS` (`app/app.js:96-100`) | Three negative seeds: `gossip`, `drama`, `brainrot`, weight `-10` (burns). |
| Hand adds | topic preference listeners (`setupTopicPrefListeners`, `app/app.js:4698`) | User-entered topics, `origin: "hand"`; exempt from broad gate/probing/retirement and mined-origin downgrade, but explicit `burnTopic()` can remove them and sibling demotion still applies. |
| Liked-video mining | `mineLikedVideosIntoTopics()` (`app/app.js:11702`) → `applyMinedTopics()` (`app/app.js:11492`) | Batched extraction of unmined likes; tier A/B, primary vs side, near-dup collapse (`findNearDuplicateTopic` `app/app.js:1526`, `mergeNearDuplicateTopic` `app/app.js:1561`); keeps existing `hand`/`engaged` origins. |
| Brainstorm | `generateBrainstormTopics()` (`app/app.js:11858`) → `/api/wallgarden/brainstorm` | Sends `buildLlmContext()` (`app/app.js:11141`) with `numTopics=60`, role planner, finance domain focus when earned (`brainstormDomainFocus`, `app/app.js:11850`); caps generated weight and stores `origin: "brainstorm"`; failure streak at `app/app.js:11986-11993`. |
| Seed expansion | `generateTopicsForSeeds()` (`app/app.js:12014`) → `/api/wallgarden/similar` | Triggered by threshold crossings via agent queue (`app/app.js:3543`) or manual flows; seeds're bornRole `explore` for `imp` reason else `adjacent`; stores `origin: "seed"`, `parent`; weight capped at 6; burned/broad filtered; near-dup merge. |
| Daily explore drip | `maybeRunExploreDrip()` (`app/app.js:12169`), `pickExploreDripSeed()` (`app/app.js:12155`) | Once per 24 h (`EXPLORE_DRIP_INTERVAL_MS`), picks strongest like-mined seed (alternating finance when finance share ≥ 25%, `FINANCE_EXPLORE_ALTERNATION = 0.5`), expands via `generateTopicsForSeeds([seed], 3, "imp")`; stamp written before call so failures don't loop. |
| Graph discovery | `graphGetRelatedForDiscovery()` (`app/ontology.js`) invoked in `initSmartFeed()` (`app/app.js:1326`) | 1-hop `CO_LIKED` neighbours from recent likes, capped at 2, burn-filtered and injected into `smartFeedTopicsQueue`. |
| Grounding / retirement cleanup | `groundTopicItemLocally()` (`app/app.js:14290`), `groundNextQueuedTopics()` (`app/app.js:14346`), `applyGroundingVerdict()` (`app/app.js:14258`), `retireBroadTopics()` (`app/app.js:3004`), `purgeUnearnedTopics()` (`app/app.js:3093`) | Grounding verdicts `REAL/MIXED/SLOP/DEAD`; broad-topic sweep with budget/retire TTL; purge runs once per version (`TOPIC_PURGE_VERSION = 4`) at boot. |
| Server ranking | `rank_brain_topics()` (`sync-service/brain_graph.py:378`) | PPR over like/signal co-occurrence + token-overlap graph, Beta-Bernoulli Thompson sampling, explore frontier capped at 15 (`EXPLORE_FRONTIER_LIMIT`). Consumed by `get_brain_recommendations` / `get_brain_frontier_seeds` (`sync-service/main.py:313-341`). |

Related durable collections: `state.likedTopics`, `state.minedVideos`, `state.topicSignals`, `state.feedMix.shown`, `state.topicClusters`, `state.topicPolicies`, `state.groundingVerdicts`, `state.rejectedFacets`.

---

## 4. Topic inventory

### 4.1 `DEFAULT_TOPICS` — negative seeds (`app/app.js:96-100`)
- `gossip` weight −10
- `drama` weight −10
- `brainrot` weight −10

### 4.2 Built-in topic policies (`BUILTIN_TOPIC_POLICIES`, `app/app.js:6116-6152`)
`getTopicPolicy()` (`app/app.js:6154`) resolves user `state.topicPolicies` first, then built-ins, then a finance-lexicon fallback (`isFinanceText`).

- **Finance presets (9 keys, all via `financePolicy(...)`):**
  `equities`, `macro`, `commodities`, `earnings`, `personal finance`, `crypto`, `market`, `rates`, `oil`.
- **Non-finance presets (4 keys):**
  `fish tanks`, `aquariums`, `synthesis`, `restoration` — each with `intent`, `includeFacets`, `excludeFacets`, `scope: "broad"`.

### 4.3 Discover taxonomy (`app/taxonomy.js`, `WG_TAXONOMY` version 1)
Verified: **11 categories, 55 subcategories, 123 unique curated queries** (5 subs per category, 2–3 queries per sub, every query ≥ 2 words enforced by `WGTaxonomy.validate()`).

| Category id | Label | Subs | Queries |
|---|---|---:|---:|
| `music-videos` | Music | 5 | 14 |
| `sports` | Sports | 5 | 10 |
| `video-games` | Video Games | 5 | 10 |
| `science` | Science | 5 | 13 |
| `stock-market` | Stock Market | 5 | 12 |
| `cannabis` | Cannabis | 5 | 11 |
| `film-and-tv` | Film & TV | 5 | 10 |
| `history` | History | 5 | 10 |
| `technology` | Technology | 5 | 13 |
| `food` | Food | 5 | 10 |
| `education` | Education | 5 | 10 |

`DiscoverFeed` (`app/discoverFeed.js`) adds per-category user topics persisted in `wg_discover_topics_v1` (max 25/category, case-insensitive dedupe) and fetches query slates through `/scraper/collect` with optional era bounds.

---

## 5. Duplicate / similar findings: consolidated vs intentionally left

### Consolidated in this audit
- **app/app.js**: near-duplicate Jaccard inlined block → shared `jaccardSimilarity()` (`app/app.js:1539`); median math → `medianOf()` (`app/app.js:10147` region); `_wgVideoMeta()` delegates to `_wgSlim()` (`app/app.js:3708`); `topicSignalTotals()` delegates to `topicSignalTotal()` (`app/app.js:2822-2829`) so key normalization and client summation cannot drift; matched-topic audit-marker filters unified under `AUDIT_MATCH_MARKERS` + `isTopicMatchLabel()` (`app/app.js:1480`), reused in `collectPositiveAnchorTokens` (:1630/:1639), `earnedTopicPhrases` (:3152), `createVideoCard` (:6872), rating wiring (:6943), action menu (:7084), `playVideo` (:8068), `buildTopicLikeCounts` (:11187), `applyMinedTopics` (:11535).
- **app/discoverFeed.js**: `STAMP_RE` → `COMPACT_STAMP_RE` + `toCompactStamp()`/`pad2()` (`app/discoverFeed.js:45-52`, `:832-840`); magic literals replaced by `COLLECT_LIMIT`, `FETCH_TIMEOUT_MS`, `SKELETON_COUNT`, `DEFAULT_CATEGORY_ID` (`:45-53`).
- **app/eraWindow.js**: Gregorian `daysInMonth` via `isLeapYear` (`app/eraWindow.js:31-39`); `utcStamp()` reused for numeric and parsed epoch dates (`:174-189`); `validDate()` for YYYY-MM-DD bounds.
- **app/ontology.js**: `normalizeTopicLabel()` + `collectVideoTopicLabels()` (`app/ontology.js:80-100`) shared by `graphProcessRating`, `graphProcessWatch`, `graphScoreVideo`; `CONTENT_PATTERN_MARKERS` shared with `NON_TOPIC_MARKERS` (`:57-64`); dead `_getConnectedTopics()` removed; self-loop guard in `graphUpsertEdge()` (`:137`).
- **app/ontologyRenderer.js**: `TYPE_CLUSTER_OFFSETS`, `TYPE_CLUSTER_SPACING`, `NODE_SPRING_DURATION_MS`, `EDGE_ANIM_DURATION_MS` constants; `computeNodeActivation()`, `computeNodeRadius()`, `buildDegreeMap()`, `createPhysicsNode()` shared between `initLayout()` and `updateData()` (`app/ontologyRenderer.js:15-60`); duplicate O(n²) pair sweep merged into one loop in `physicsTick()`.
- **sync-service**: `_video_topic_labels()` shared by `collect_positive_corpus()` and `rank_brain_topics()` (`sync-service/brain_graph.py:160-199`); `_signal_counts()` shared (`:236-248`); `EXPLORE_FRONTIER_LIMIT`/PPR constants hoisted (`:91-95`); `_as_int` moved to a single top-level definition; `main.py` reuses `EXPLORE_FRONTIER_LIMIT`; `signal_merge.py` centralizes `_as_epoch_ms`/client counter merges.
- **extension**: `normalizeBlocklist()`/`defaultBlocklist()` in `extension/popup/popup.js:25-43`, `emptyBlocklist()`/`normalizeBlocklist()` in `extension/scripts/content.js:53-66`; `WG_CARD_CHANNEL_SELECTOR`/`WG_CARD_MENU_SELECTOR` and `channelIdFromHref()`/`readCardChannelName()` in `extension/scripts/content.js:78-104`; bridge helpers in `extension/scripts/wallgarden-bridge.js:14-67`.

### Intentionally left (contract / isolation safety)
- **`isTopicMatchLabel` (app.js) vs `isTopicLabel` (ontology.js)** — both classic scripts share global scope (`app/index.html:967-972`); the distinct names prevent the top-level function declarations from colliding. `ontology.js:65` owns the ontology graph marker set; `app.js:1480` owns `normalizeTopic`-based filtering. Do not rename either without a cross-script contract change.
- **Client `normalizeTopic` / `normalizeTopicLabel` vs server `normalize_phrase`** — JS/Python separation; both trim + lowercase/whitespace-collapse, but each module owns its normalizer.
- **`discoverFeed.js` fallback `DEFAULT_CATEGORIES` and local IIFE helpers** — the module must boot standalone under `node:vm` without `taxonomy.js`; the fallback stays.
- **Standalone classic scripts (`taxonomy.js`, `eraWindow.js`, `discoverFeed.js`, `ontology.js`, `ontologyRenderer.js`)** — no import/build step; duplicate globals are the module boundary.
- **Per-service `_as_int` in `feed_candidates.py` vs `brain_graph.py`** — `feed_candidates.py` is a standalone CLI module; keeping its coercion helper local avoids a new cross-module dependency. Same for `signal_merge._as_epoch_ms`.
- **`makeNodeId`/`makeEdgeId` format** (`app/ontology.js:72-78`) — left unchanged for persisted-graph compatibility; migration is a roadmap item (below).
- **`DEFAULT_TOPICS` and `DEFAULT_CHANNELS`** — data constants, not duplicates.

---

## 6. Bugs fixed per slice

### Slice 1 — `app/app.js` (+ `test/core_audit.test.mjs`)
- Added architecture map header (`app/app.js:27-84`).
- Unified audit-marker filtering under `isTopicMatchLabel()` (`:1480`) and applied it everywhere matched topics feed topic logic (`:1630`, `:1639`, `:3152`, `:6872`, `:6943`, `:7084`, `:8068`, `:11187`, `:11535`) — previously diagnostic markers like `vintage`/`liked-channel` could leak in as topics.
- `topicSignalTotals()` now delegates to `topicSignalTotal()` (`:2822-2829`), fixing phrase-normalization/key drift.
- `_wgVideoMeta()` reuses `_wgSlim()` (`:3708`), keeping synced video metadata shape consistent.
- `applyMinedTopics()` preserves already-earned origins (`hand`/`engaged`) instead of downgrading to `like-mined` (`:11535`, `:11607`, `:11645`).
- `buildRecentShownVideoIds()` still updates `lastTopTopic` for rows without ids while only suppressing by id (`:12969-12973`).
- Removed duplicate inline Jaccard and median implementations (`:1539`, `:10147`).

### Slice 2 — `app/discoverFeed.js`, `app/taxonomy.js`, `app/eraWindow.js`, `test/discover_feed.test.mjs` (plus `app/sw.js`)
- `discoverFeed.loadTopics()` sanitizes stored topics: trims/normalizes, case-insensitive dedupe, caps at `MAX_TOPICS_PER_CATEGORY` (`app/discoverFeed.js:342-356`).
- `loadCategory()` resets `selectedSub` when the category changes so a stale subcategory can't filter the new category (`app/discoverFeed.js:971-978`).
- Fixed incremental grid collection: appended results into `collected` instead of overwriting with `dedupeVideos(collected, videos)` (`app/discoverFeed.js:1012-1015`).
- Consolidated stamp helpers (`toCompactStamp`/`pad2`/`COMPACT_STAMP_RE`) and named constants (`app/discoverFeed.js:45-53`, `:832-840`).
- `eraWindow.daysInMonth()` no longer uses `Date.UTC(year, month, 0)` (which maps years 0–99 to 1900–1999); pure Gregorian `isLeapYear()` added (`app/eraWindow.js:31-39`); `utcStamp()`/`validDate()` dedupe date normalization.
- `taxonomy.js` documented representation/inventory contract; `WGTaxonomy` still returns copies/immutable queries (`app/taxonomy.js:191-196`).
- Service worker (`app/sw.js:26`, `:63-88`): cache name bumped `wallgarden-v4 → v5`; network-first cache writes chained through `event.waitUntil`; missing assets no longer fall back to the HTML app shell. (This file carries the app-shell cache-bust for the slice.)

### Slice 3 — `app/ontology.js`, `app/ontologyRenderer.js`, new `test/ontology_audit.test.mjs`
- `ontology.js`: label dedupe via `collectVideoTopicLabels()`; `isTopicLabel()` type-hardened (`:65-68`); content-pattern markers deduped (`:57-64`); self-loop guard in `graphUpsertEdge` (`:137`); `graphProcessWatch` now computes edges with `watchDelta` and includes `discoveryTopic` via shared collector; `graphBuildChannelSimilarity` is idempotent (adjusts delta to target instead of accumulating) (`:330-341`); `graphSmartPrune` uses `graphDeleteNode` to clean cluster memberships and guards missing `lastSeen`; dead `_getConnectedTopics` removed; `graphScoreVideo` reuses shared collector.
- `ontologyRenderer.js`: extracted node activation/radius/degree/physics helpers and animation constants; fixed empty-graph transform reset (avoiding NaN layout) (`:336-349`); `updateData()` clears selected/hover/drag state for removed nodes and updates existing nodes in place without resetting physics; single O(n²) pair sweep in `physicsTick()`; animation durations unified.
- `test/ontology_audit.test.mjs` added for graph IDs, dedupe, similarity idempotency, pruning, renderer helpers.

### Slice 4 — `sync-service/main.py`, `brain_graph.py`, `feed_candidates.py`, `signal_merge.py` + tests
- `brain_graph.py`: module + ranking docs; malformed-input hardening (`normalize_phrase`, `_video_topic_labels`, `_live_topic_signals`, `collect_positive_corpus`, `rank_brain_topics`, `ground_topics_algorithmically`, `extract_music_likes_feed`); topic labels shared between corpus construction and ranking; signal keys normalized once; constants hoisted; `classify_music_video` filters non-string topics before regex checks.
- `main.py`: `_as_epoch_ms` coercion in LWW merges (`_merge_lww_map`, `_merge_watched`, `_merge_blocked_channels`, `_merge_playlists`, `_merge_profile`); `_merge_fields` sanitizes non-dict incoming payloads; `ground`/`reject-facet` validate list/string bodies; `get_brain_recommendations` docstring; response reading uses context manager in music notification; `EXPLORE_FRONTIER_LIMIT` shared with `get_brain_frontier_seeds`.
- `feed_candidates.py`: bool rejection in `_as_int`/`_as_float`/`_clean_evidence`, `OverflowError` and non-finite handling, dropped-count accounting for rows past `MAX_ROWS_PER_REQUEST` (so `stored + dropped == received`).
- `signal_merge.py`: malformed input tolerance in max/client-counter merges; `_drop_pre_reset` sanitizes malformed entries; reset-epoch semantics documented; non-finite counters filtered.
- Tests: `sync-service/test_feed_candidates.py` (+40 lines), `sync-service/test_merge.py` (+88 lines).

### Slice 5 — extension (`popup/popup.js`, `popup/popup.css`, `scripts/background.js`, `scripts/content.js`, `scripts/wallgarden-bridge.js`) + tooling tests
- `background.js`: documented end-to-end sync flow (`:16-41`); added `withPendingLock()` (`:78`) to serialize `wg_pending_sync` read-modify-write cycles; `queuePendingEvent()` uses the lock (`:93`); `flushPendingToServer()` re-reads under the lock and removes only actually delivered events (`:239-281`).
- `popup.js`: shared `defaultBlocklist()`/`normalizeBlocklist()` (`:25-43`) used by load/save/remove; removed dead setting/text key reads; `popup.css` removed invalid CSS block.
- `content.js`: shared blocklist normalizers (`:53-66`); shared card selectors (`:78-83`) and `channelIdFromHref()`/`readCardChannelName()` (`:85-104`); `escapeAttr()` used for block-label HTML (`:2431`); invalid `:contains`-style CSS removed from `applyBlockingCSS()` (`:715`) in favor of the JS fallback; SPA video observer and batch dedupe fixes (`processVideos` `:1597`, observer `:1519`).
- `wallgarden-bridge.js`: unified `isExtensionContextAlive()`, `sendToBackground()` (ignores invalidated-context races), `postSyncToPage()`, and the app-ready flush trigger (`WALLGARDEN_APP_READY`); the background flushes queued events to the server while the dashboard pulls server state, and any legacy `pending` response entries are still forwarded (`:14-67`).
- Tests touched: `test/music_filter.test.mjs`, `test/comment_filter_e2e.py`, `test/popup_layout_e2e.py`, new `test/extension_sync_audit.test.mjs` (plus extension-side behavior covered by these suites).

---

## 7. Prioritized improvement roadmap

Ordered by risk × payoff. Each item names the concrete anchor in this worktree.

1. **P1 — Pool-distance / embedding novelty gate.**
   Similarity is lexical only: token-Jaccard clustering (`CLUSTER_JACCARD = 0.5`, `app/app.js:507`) and near-duplicate Jaccard 0.8 (`NEAR_DUP_JACCARD`, `app/app.js:1513`); no embedding model exists in `sync-service/requirements.txt`. Generation paths (`generateBrainstormTopics` `app/app.js:11858`, `generateTopicsForSeeds` `app/app.js:12014`) dedupe only against pool near-duplicates; no distance-to-shown/served-pool novelty gate. Add a pool-distance check (embedding or distributional proxy) before enqueueing generated topics, and bound recent-used coverage beyond the current in-call set.
2. **P1 — Topics / topic-probe sync contract.**
   `state.topics`, `state.topicPolicies`, and probe state (`topic_probe_log`/`topic_probe_seq`/`topic_probe_last_resort_at`) are not in `_wgSyncSnapshot()` (`app/app.js:3900-3925`) or `SYNC_FIELDS` (`sync-service/main.py:125-139`), so retirement/cooldown/policies are device-local. Define merge semantics (probably LWW per phrase/timestamp plus probe-log monotonic max with reset-at handling) and extend docs/tests.
3. **P1 — `brainstormFailureStreak` backoff wiring.**
   It is initialized (`app/app.js:159`) and written on success/failure (`app/app.js:11986-11993`), but never read — the toast claims backing off, yet callers (`app/app.js:4759`, `:4974`, preload path) retry on the normal cadence. Wire an exponential backoff gate into the brainstorm/refill trigger using `state.brainstormFailureStreak`.
4. **P2 — `eval_bench` topic metrics.**
   `test/eval_bench.mjs:75-113` measures coverage, exposure Gini, ILD, max run, era KL, and novelty over `composeSlate`/`takeSlate` only; `composeTopicQueue` and retirement are never exercised. Add topic-pipeline metrics: narrow-distinct topic count, broad-label exposure share, retired-label share, probe-cadence conformance, and composition yield floors.
5. **P2 — sync-service broad-topic gate.**
   Broad-label gating is client-only (`broadTopicRule` `app/app.js:2961`, `isRetirableBroadTopic` `app/app.js:2995`). `brain_graph.py` rejects via facets/spam heuristics but has no specificity gate, so server recommendations/frontier can surface broad labels the client suppresses. Mirror a compact broad-topic predicate server-side (or expose a shared token contract) and add fixtures.
6. **P2 — `/similar` lost params.**
   `generateTopicsForSeeds()` sends `{...buildLlmContext(), seeds, query}` (`app/app.js:12044-12055`), but the backend `/api/wallgarden/similar` route drops `likedClusters` / `promptVariant` (per `plan/topics_audit_2026-12-10.md:39`). Restore those fields in the route's request/context contract so seed expansion sees the same user model as brainstorm, and test the payload round-trip.
7. **P2 — Edge-id type migration.**
   `makeNodeId()` is label-derived (`node_<slug>`, `app/ontology.js:72-74`) and `makeEdgeId()` is ordered (`edge_<source>__<target>`, `:76-78`), so edge identity doesn't encode node type or canonical undirected orientation; loops can collide or duplicate under reversed insertion. Migrate to type-qualified, canonically ordered edge ids with a read-time compatibility normalizer for existing persisted graphs.
8. **P2 — Playlist sync field parity.**
   Align playlist fields across `_wgSyncSnapshot()`/`stampPlaylistStates()` (`app/app.js:3799`, `:3900`), `_merge_playlists()` (`sync-service/main.py:208-232`) and extension `buildSyncFields()` (`extension/scripts/background.js:127`): ensure `name`, `createdAt`, `deleted`, `t`, and per-item `{p,t,v}` all round-trip; add explicit merge tests for deletion tombstones and per-item removal.
9. **P3 — Modularize `app/app.js` (16,688 lines).**
   Split along already-labeled sections: topic store (`state.topics` CRUD/merge/burn/dedupe ~`app/app.js:1460-2160`), mining (`applyMinedTopics`/`mineLikedVideosIntoTopics` ~`:11492-11850`), supply/generation (`generateBrainstormTopics`/`generateTopicsForSeeds`/`maybeRunExploreDrip` ~`:11858-12210`), gating (`gateAndRankDiscoveryVideos` ~`:13587`), slate composition (`rankScoreFor`/`composeHardSlate`/`composeSlate`/`takeSlate` ~`:12335-13330`), and UI rendering (`renderFeed`/`renderCard` ~`:7330+`). Keep classic-script load order and `node:vm` test harness (`test/_boot.mjs`) working; extract incrementally with re-export shims to avoid a big-bang rewrite.

---

## 8. Tests & verification commands

All test/build commands must run through the shared budget wrapper in the worktree:

```bash
cd /home/lazycat/github/projects/sun/apps/youtube/youtube-wallgarden/.worktrees/wt-audit-cleanup

# Full Node suite (includes core_audit.test.mjs and ontology_audit.test.mjs;
# see package.json "test" for the full ordered list of ~41 suites incl. eval_bench)
/home/lazycat/github/projects/sun/.agents/bin/testrun --max-time 8m -- npm test

# Python sync-service tests + merge script
/home/lazycat/github/projects/sun/.agents/bin/testrun --max-time 8m -- bash -lc 'cd sync-service && python3 -m pytest -q'
/home/lazycat/github/projects/sun/.agents/bin/testrun --max-time 8m -- bash -lc 'cd sync-service && python3 test_merge.py'

# Focused suites changed/added in this audit
/home/lazycat/github/projects/sun/.agents/bin/testrun --max-time 8m -- node test/core_audit.test.mjs
/home/lazycat/github/projects/sun/.agents/bin/testrun --max-time 8m -- node test/ontology_audit.test.mjs
/home/lazycat/github/projects/sun/.agents/bin/testrun --max-time 8m -- node test/discover_feed.test.mjs
/home/lazycat/github/projects/sun/.agents/bin/testrun --max-time 8m -- node test/era_window.test.mjs

# Extension / Playwright E2E (Playwright workers <= 2 per policy)
/home/lazycat/github/projects/sun/.agents/bin/testrun --max-time 8m -- .venv/bin/python test/comment_filter_e2e.py
/home/lazycat/github/projects/sun/.agents/bin/testrun --max-time 8m -- .venv/bin/python test/popup_layout_e2e.py
/home/lazycat/github/projects/sun/.agents/bin/testrun --max-time 8m -- .venv/bin/python test/smoke.py

# Bundle check before deploy
/home/lazycat/github/projects/sun/.agents/bin/testrun --max-time 8m -- npm run build
```

Baseline before this audit: `npm test` and `cd sync-service && python3 -m pytest -q` were green at `ff9f5b4`. This audit doc slice makes no code changes and runs no tests itself; the worktree also contains gate/tooling updates (`app/asset-version.json`, `app/index.html`, `nginx.conf`, `package.json`, `supervisord.conf`) landed by sibling slices.
