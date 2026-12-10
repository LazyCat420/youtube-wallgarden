# Topics audit — 2026-12-10

Scope: YouTube Wallgarden topic-quality pipeline (broad-topic gate, retirement, probe cadence) at origin/master `ec79b5f`. Line numbers refer to `app/app.js` at `ec79b5f` unless stated.

# What works

- Full test suite is green at HEAD (37 suites).
- `eval_bench` metrics are well above their floors (see Evidence).
- Deployment is current: the served `app.min.js` is byte-identical to a terser build of `ec79b5f`.

# Findings

| Severity | File:line | Claim | Fix / status |
|---|---|---|---|
| P0 | `app/index.html:928`, `nginx.conf:39-43` | Cache-bust dead: script pinned `app.min.js?v=20261206-v77`; index.html last changed in `6259be5` (Dec 6) while ~26 topic commits landed Dec 6–8; nginx serves `*.js` `max-age=31536000, immutable`, so returning browsers never load the new bundle. | Fixed: pin bumped to `?v=20261210-v78`; `app/sw.js` `CACHE_NAME` → `wallgarden-v2`. |
| P1 | 217, 2891-2904, 10887-10899, 1136-1138, 848 | Probe unreachable on a live feed: both probe pick sites feed `getWeightedRandomTopics`, which filters `isIgnoredTopic`; retirement criteria (`imp>=8`, `plays===0`, `likes<0.25`) equal `isIgnoredTopic`, so `probes[0]` is always undefined and `pool.filter(offCooldown)` is always empty. Commit `ee5b3b4` never held live. | Fix wave (wt-topics-audit). |
| P1 | 855-858, 14125-14127, 14369-14371 | Dead-feed probe fallback `if (due && !out.length && pool.length)` ignores cooldown; buffer refill recomposes on empty queue and re-arms every 1.5 s → probes ≈ every 6 s instead of every 7 days. | Fix wave. |
| P1 | 2906-2907, 2937-2970 | `purgeUnearnedTopics` persists `topic_purge_version` and saves even when `retireBroadTopics` returned `blocked:"budget"`; sweep runs once per profile, so the refusal never retries. | Fix wave. |
| P1 | 254-264, 3052-3069, 3086 | `resetDiscoveryFeed` rebuilds topics from a literal, dropping `earnedAt`/`graduatedAt` (played broad labels demoted to probe-only); leaves `topic_probe_seq`/`topic_probe_log` intact so a fresh feed starts mid-cadence. | Fix wave. |
| P1 | 2893 vs 827-830, ~11226, 11586, 11743, 12771 | Single-token carve-out is sweep-only; queue eligibility, intake retirement, brainstorm/seed/fresh-cluster paths treat single-token labels as gated. Same phrase, two verdicts. | Fix wave. |
| P2 | `specificCount`, `BROAD_DECADE_RE`, 2896-2898 | Gate false-passes (`fun stuff`, `top ten`, `some random thing`, `8k video`); decade regex rejects `2020s`/`2029`/`2030s`; year branch takes era-media only while decade branch also takes era-family; era-media plurals (`mixes`, `soundtracks`, `beats`, `tracks`) missing; `qualifier-flips` is dead (`techniques` ∈ `BROAD_GENERIC_MODS`). | Fix wave. |
| P2 | `retireBroadTopics`, `applyMinedTopics` | Evidence disagreement: sweep spares on raw plays/likes/hand and ignores `earnedAt`/`graduatedAt`; intake uses its own `earnedNow` and no `likeCounts`. | Fix wave (shared predicate). |
| P2 | 1969-2003 | Eviction/cap lack an `isTopicRetired` guard; retired labels decay and are evicted after 21 stale days and can never be probed again. | Fix wave. |
| P2 | 11177-11182 | `generateMinedTopics` like-mine filter drops every `isGeneratedTopic` phrase from `state.smartFeedTopicsQueue`; brainstorm-origin probe labels can be erased before fetch. | Fix wave. |

# Evidence

- Test suite green at HEAD `ec79b5f`: 37 suites.
- `eval_bench`: coverage 1.000, gini 0.060, ILD 0.938, max run 1, KL 0.000, novelty 0.250 — floors 0.5 / 0.6 / 0.6 / 4 / 0.1 / 0.1.
- Served `app.min.js` md5 `a891bbbe6eeec728ef47faaf15bbe9d5` equals a terser@5.27.0 build of HEAD → deployment is current; `deploy-kit/.deploy-state/youtube-wallgarden.sha` is stale.

# NEXT-SESSION (non-blocking)

- (a) Generation has no pool-distance/embedding gate (`plan/algorithm_audit.md` §2.1 still open; dedupe is an in-call `Set`; `recentUsed` covers the last 20 only).
- (b) `topics` and probe state are not in the sync contract (`sync-service/main.py` SYNC_FIELDS 123-137), so retirement is device-local.
- (c) `brainstormFailureStreak` is written but never read — the claimed backoff does not exist.
- (d) `eval_bench` never exercises `composeTopicQueue`/retirement, so no metric guards subcategory share. Proposed: narrow-distinct count, broad-label exposure share, probe-cadence conformance.
- (e) sync-service has no broad-topic gate at all (client-only).
- (f) `/similar` route drops `likedClusters`/`promptVariant`.
- (g) `retiredBy` is write-only.
- (h) Measuring subcategory quality of retired records needs the live `wgTopicMix()` instrument extended with a broad/narrow split.
