# Smart Feed topic mixing — audit, algorithm survey, and build plan

Date: 2026-11-30. Status: **APPROVED — implementation in progress on `wt-topic-mixer`.**
Scope: `apps/youtube/youtube-wallgarden` (client `app/app.js`, `sync-service/brain_graph.py`,
`agents/lazy-agent-service/src/services/wallgarden/WallgardenService.ts`) and the live
instance at `http://10.0.0.16:8007` (read-only probes).

Audit inputs (reports are session artifacts; findings are inlined here):
`local://TopicProvenance.md`, `local://FeedComposition.md`, `local://LiveState.md`,
`local://MixingAlgorithms.md`.

**Decisions locked by the user (2026-11-30):**
1. **No repeats on the list.** A second video from the same channel, topic label, or
   topic cluster may only reappear after 10 other cards. This replaces the plan's
   "<=2 per 12" cluster cap; the hard rule is min-gap 10 for channel and cluster,
   plus no adjacency. Relaxation ladder only when supply is genuinely short, logged.
2. **Side mentions stay low-priority, not removed.** A mined phrase that is a side
   idea in a liked title enters at weight <= 6 (adjacent) unless it appears in >= 2
   liked videos or has a play/open. It remains in the pool and the explore band, so
   unseen topics/channels keep being peppered into discovery (no circular loop).
3. **Exploration is preserved and strengthened.** One explore seat per batch drawn
   from clusters/channels with zero plays; the explore drip and frontier seeds stay;
   each preload round must include at least one zero-impression cluster when one exists.

**Deliverable status: audit + plan complete; implementation now executing.**
Every requested question is answered in §0–§3 (how the feed works, whether it mixes,
pool quality, whether videos arrive mixed, the 20-in-a-row mechanism, "peat bog
survival" provenance, the graph/node association, current-vs-improved algorithm, and
the industry survey).

---

## 0. Answers to the three questions

**1. Does the feed mix concepts today?**
Partially, and only at the *label* level inside one batch. A 12-card batch is a
calibrated slate with soft caps of 3 per topic *string* and 2 per channel per 12
(`SLATE_DEFAULTS.caps`, `app.js:10218`), one explore slot, and an era-KL term.
There is **no cross-batch or window-level mixing**: successive 12-card batches are
independent slates drawn from one pool, appended in pick order
(`loadNextSmartFeedBatch`, `app.js:11731`), with only a soft 24 h repeat penalty
(max 2.5) and a `lastTopTopic` penalty applied to slot 0 only
(`app.js:10318`). Topic identity is the string label (`app.js:10239`), not a
semantic cluster, so "raised bed gardening", "tomato pruning", "compost tea" are
three different topics each allowed 3 slots.

**2. Do we have a good collection of different topics?**
Yes on breadth, no on usage. The live synced pool has 494 phrases forming 432
lexical clusters (token-set Jaccard >= 0.5); the largest cluster has 8 members
(1.6%) and the top 3 clusters hold 3.8%. The problem is starvation: of 352 shown
topics, 325 (92%) were shown and never played; only 27 were ever played
(impression Gini 0.475). Music is the dominant theme (~26 phrases across hip hop,
Project Pat, Memphis rap, trap, jazz fusion) followed by grow topics
(cannabis/hydroponics/gardening). Breadth is not the limit: 300+ distinct lexical
clusters could fill a 20-slot window several times over.

**3. Are videos loading in a mix now?**
Inside a batch, mostly yes; across a scroll session, no. Verified mechanisms that
still produce runs:
- label-only caps with no ordering pass (slate output = greedy pick order);
- caps relax to a 5-point penalty when the pool is skewed (`scan(false)`,
  `app.js:10320`), so a 2-3-label pool can fill 12 slots with one subject;
- independent batches: the 24 h prior is capped at 2.5 and decays linearly, and
  only slot 0 sees `lastTopTopic`;
- near-synonym labels bypass the cap (no cluster key);
- cold-start gate only requires 2 distinct *labels* (`app.js:11659`, `11725`);
- the empty-pool fallback renders 8 cards from one topic with `topic: Infinity`
  (`app.js:11858`);
- liked-channel uploads are attached to the channel's dominant mined topic
  (`fetchLikedChannelUploads`, `app.js:11020`), bypassing topic balance.

**"Peat bog survival" provenance (exact).** It is not a brainstorm hallucination
and has nothing to do with gardening. On 2026-07-20 video `MdMHIwh_Lss` —
*"Hide Tanning- Traditional Scottish Methods & Peat Bog Survival Uses"*
(Fandabi Dozi) — was rated 5 stars. The like-mining extractor
(`WallgardenService.ts`, prompt: "This is extraction, not brainstorming: name what
IS there, grounded in the title") returned
`["traditional hide tanning", "peat bog survival"]`, stored under
`fields.mined.MdMHIwh_Lss` on 2026-07-28. The client then inserted both as
`origin: "like-mined"`, `role: "core"`, weight `min(16, 10 + 2*likes)` — 12 for one
like — and unshifted them to the **front** of the fetch queue
(`app.js:9520`, `app.js:1088`, `app.js:2749`). A secondary phrase in the title
became a first-class core topic. `resetDiscoveryFeed` keeps it forever because it
is "earned" (every mined topic is in `earnedTopicPhrases`, `app.js:1855`) and
re-promotes it to core weight >= 10 (`app.js:1893-1920`). Signals: 15 impressions, 0 plays, 0 opens.

**Graph/node association between topics.** There are three separate graphs, and
none of them connects "peat bog survival" to gardening:
1. **Client liked-video clusters** (`buildLikedClusters`, `app.js:9052`):
   union-find over liked videos that share a channel or a mined topic. It names up
   to 5 clusters, maps mined topics to cluster names (`buildClusterIndex`,
   `app.js:273`), and is used **only** by `composeTopicQueue` calibration — never
   by `composeSlate`.
2. **Server brain graph** (`brain_graph.py`): co-engagement edges, lineage edges
   and token-Jaccard edges; Personalized PageRank (alpha = 0.25, 15 iterations),
   then Thompson sampling (`alpha_post = 1 + 2*likes + 1.2*play + 0.5*open`,
   `beta_post = 1 + 0.15*unengaged_imps + 3*dislikes`), final score
   `0.55*sample + 0.45*min(1, 15*ppr)`. It is rebuilt per request from
   `wallgarden.state`, nothing persisted. Peat-bog has no token neighbours ("peat",
   "bog", "survival" appear nowhere else), its only co-engagement neighbours are
   from the same video ("hide tanning", "traditional hide tanning", "scottish
   heritage"), and the server already retires it: 8+ impressions and no plays ⇒
   hard skip; absent from `/sync/brain/recommendations` and
   `/sync/brain/frontier-seeds`.
3. **Ontology graph** (`app/ontology.js`, `ontologyRenderer.js`): a watch-history
   concept graph used for neighbour injection (at most 2 topics per queue) and
   rendering; it is not the topic-selection graph.

**No embeddings exist anywhere.** Topic similarity is lexical only.

---

## 1. Current pipeline (verified)

| Stage | Code | What happens |
|---|---|---|
| Topic queue | `composeTopicQueue` `app.js:337` | 30 topics, role mix 60/25/15 (core/adjacent/explore), adaptive explore share in [5%, 25%], core calibrated across liked clusters by like share, like-earned topics get half the core band; output interleaves roles, but core topics are grouped by cluster. Queue order affects fetch order only. |
| Fetch | `fetchVideosForTopic` `app.js:10512` | 4 forms in parallel (recent/broad/depth/proven), per-form limit scaled by role budget (10/8/5), 30 s per form, 4-wide scraper semaphore, HTML fallback. Cold start fetches 3 topics, then 2 if pool < 24, else 1; loop until pool >= 200. Per-topic keep = 8 via `composeSlate(..., {topic: Infinity})`. |
| Gate | `gateAndRankDiscoveryVideos` `app.js:10742` | avoidance, shorts, caps/punctuation, finance scam, views < 100, channel dislikes/unengaged drops, watched/disliked/blocked/rejected-facet drops, legacy score <= -10, rank <= -5. Late LLM classification default OFF. |
| Rank | `rankScoreFor` `app.js:10186`, `scoreDiscoveryVideo` `app.js:4920` | `axis.score*10 + semanticBonus + clamp(legacy, ±15)*0.2`; axes intent 1.0, authority 0.6, maturity 0.4, watchability 0.5; channel quality q enters authority at 0.25. |
| Compose | `composeSlate` `app.js:10226` | Greedy per slot: `(1-lambda)*relN + lambda*(-KL(era)) - 0.08*repeats - topRepeatPen - overCapPenalty`; caps channel 2 / topic 3 per 12 (scaled), soft relax; one explore slot at position `floor(n/2)`; live temperature 0.15 Gumbel. Output is pick order. |
| Render | `renderFeed` `app.js:5720`, `loadNextSmartFeedBatch` `app.js:11720` | Append-only 12-card batches; after render it self-feeds another batch while < 1200 px from bottom; `recordFeedShown` writes the ledger after the fact. No interleave, no window state. |
| Ledger | `recordFeedShown` `app.js:4711` | `feedMix.shown` rows: id, era, topic label, channel, channelId, form, mode, t. Local-only, not synced; 24 h weighted prior caps at 2.5/key. |

Bench: `test/eval_bench.mjs` passes today (coverage 1.000, Gini 0.097, ILD 0.958,
max run 1.000, era KL 0.009, novelty 0.167) but its supply is 20 balanced,
semantically unrelated labels replenished to 8 videos each. It never exercises a
skewed pool, cold start, near-synonym labels, or rapid batch append.

---

## 2. Why the same subject still fills the screen

| # | Mechanism | Evidence |
|---|---|---|
| 1 | Topic key = label string; no cluster/subject key | `app.js:10239` |
| 2 | No ordering/spacing pass after greedy selection | `app.js:10328-10351` |
| 3 | Caps relax to a penalty under supply skew | `app.js:10320`, `overCapPenalty: 5` |
| 4 | Batches independent; 24 h prior soft, capped 2.5 | `app.js:10359-10372`, `11731` |
| 5 | `lastTopTopic` penalty only on slot 0 | `app.js:10318` |
| 6 | Rank normalization saturates (fixed 10-point span), so 0.08 repeat penalty cannot demote a dominant topic | `app.js:10262-10270` |
| 7 | Cold-start gate requires 2 labels, not 2 clusters; 3 topics x 8 videos can still be one subject | `app.js:11659`, `11725` |
| 8 | Empty-pool fallback = 8 cards of one topic (`topic: Infinity`) | `app.js:11858` |
| 9 | Liked-channel supply attaches uploads to one dominant mined topic | `app.js:11020` |
| 10 | Near-synonym families survive as separate topics (6 "project pat" variants, 8 "hip hop" variants) | live pool |

A 20-in-a-row run therefore does not require a bug: 3 slots per label x several
near-synonym labels in adjacent independent batches, plus a relaxed or fallback
path, reproduces it. The cluster-level fix is the missing piece.

---

## 3. Industry standard algorithms (survey summary)

Full survey with citations: `local://MixingAlgorithms.md`. The relevant families:

| Family | Mechanism | Guarantee | Fit |
|---|---|---|---|
| MMR (Carbonell & Goldstein 1998) | greedy `lambda*rel - (1-lambda)*max sim` to selected | none (soft) | works only if similarity is cluster-aware; degenerates on sparse token Jaccard |
| xQuAD / IA-Select | aspect coverage with diminishing returns | none | needs aspect taxonomy; soft |
| PM-2 (Dang & Croft 2012) | Sainte-Lague seat allocation per slot | proportional | good; the seat/deficit scheduler streams across batches |
| Submodular coverage / matroid caps | concave coverage objective | set-level caps | good for batch selection, order-blind |
| DPP (Kulesza & Taskar; Chen et al. 2018; YouTube CIKM 2018) | `max det(L)`, `L_ij = alpha*q_i*q_j*exp(-D_ij/2sigma^2)` | none (soft) | best-evidenced at scale; needs trustworthy pairwise distance + logged tuning; Jaccard distances were good enough at YouTube |
| Calibrated recommendations (Steck, RecSys 2018) | KL between history distribution and slate | none | already used for eras; should be cluster-level and **tempered/capped** |
| Stride / deficit round-robin (Waldspurger & Weihl 1995) | largest deficit gets the next slot | bounded discrepancy | the scheduling core of the recommended design |
| Balanced shuffle (Spotify 2014) | spread each group evenly with jitter | even spacing | ordering pass |
| Window/run-length caps (radio "artist separation"; TikTok consecutive-creator rule; YouTube uploader caps) | <= c per W, no adjacency | **hard** | exactly the user's stated constraint |

Published practice supports a hard stream rule: TikTok avoids two consecutive
videos from the same creator/sound and announced topic-level diversity; YouTube
caps uploader contributions; Spotify's shuffle spreads artists; Instagram
round-robins by seed; X/Twitter runs author-diversity and fatigue filters.
YouTube's own measurement (CIKM 2018) found hard heuristics lost to DPP on
satisfaction at population scale — but this user has stated the constraint
explicitly, so hard caps are the right tool, kept configurable and measured.

---

## 4. Proposed design — WG Mixer v1 (stream-level, cluster-aware)

Principle: **clusters decide where; deficits decide how much; hard caps guarantee
the floor.** No embeddings required in v1.

### 4.1 Cluster map (prerequisite)

- Build `state.topicClusterIndex` at load and after topic changes:
  nodes = every topic phrase in `state.topics`, `state.minedVideos`, `topicSignals`
  and the suggestion pool.
  Edges = token-set Jaccard >= 0.5 after stopword/filler removal
  (`official`, `video`, `music`, `audio`, ...), plus same-liked-video co-mining
  edges, plus (optional) server graph edges.
  Components = union-find with complete/average linkage, not single linkage, to
  avoid chain-merging unrelated topics.
- Guard: if a component exceeds 15% of the node set, re-run that component with a
  higher threshold (0.65) and split it. Two-level hierarchy is optional later:
  super-cluster for adjacency, sub-cluster for variety.
- Persist `{version, byTopic, clusters:[{id,name,members}]}` in localStorage;
  version-bump invalidates stale maps. Cluster name = most frequent distinctive
  token.
- Stamp `v._cluster` on every video at absorb/fetch time; ledger rows gain
  `cluster` and `sig` (normalized title signature) for old rows, derived from the
  map on load.
- **Contract:** `composeSlate` and the renderer consume only `cluster` and
  `sig`; the map can later be backed by embeddings without changing callers.

### 4.2 Stream state

`state.mixState` (local, derived from `feedMix.shown`; no new sync field needed):
- `window`: last 60 emitted rows `{id, topic, cluster, channel, sig, t, position}`;
- `deficits`: per-cluster fractional deficit carried across batches;
- `lastCluster`, `lastChannel`, `lastTopic`;
- `relaxations`: counters per rule for the guardrail metric.

`recordFeedShown` appends position and cluster. On load, backfill cluster/sig for
existing rows.

### 4.3 Batch selection (6 slots)

Inputs: eligible pool items (post gate/rank), cluster map, stream window, per-cluster
interest share `p_c` from `buildClusterIndex` (liked-cluster share), era prior.

1. **Targets:** temper `p_c` with `T = 2` (`p̃ ∝ p_c^(1/T)`), cap at one seat per
   batch (`cap_share = 1/6`), redistribute excess proportionally. Allocate 6 seats
   by largest remainder (existing `largestRemainderSlots`). Add 1 reserved explore
   seat taken from the lowest-exposure clusters (0 impressions in trailing 30).
   With `minGap = 10`, `floor((n-1)/minGap)+1 = 1`, so a 6-card batch is 6
   distinct clusters by construction.
2. **Deficit scheduler:** `deficit[c] += target_c`; repeatedly pick the cluster
   with the largest deficit that still has an eligible item under the hard rules;
   decrement its deficit and emit its best remaining item (by `_rankScore` with
   Gumbel jitter). This is stride/PM-2 and carries state across batches.
3. **Hard rules (checked against the trailing window, not just the batch):**
   - same cluster: min gap 10 (never within the previous 10 emitted cards), no adjacency;
   - same channel: min gap 10, no adjacency; <= 3 per 24 h;
   - same topic label: min gap 10;
   - same title signature: <= 1 per any 50;
   - video id: never repeat (7 d unengaged suppression stays).
4. **Relaxation ladder** when no cluster satisfies the rules:
   (a) gap 6, (b) gap 3, (c) allow adjacency, (d) fill from the largest cluster.
   Each step increments a counter and logs `[Mix] relax <step> reason=<supply>`.
   Under-fill with skeletons is preferred to a silent wall.
5. **Explore seat:** position jittered across slots 2..5; candidate clusters must
   have zero/low exposure in the trailing 30 and preferably channels with zero
   plays; obeys the same hard rules.

### 4.4 Ordering pass

Selection is already legal (min-gap checked at placement), so the ordering pass is
a legal shuffle:
- group items by cluster; sort clusters by descending deficit at batch start;
- balanced-shuffle within each cluster (even spacing with jitter, random offset);
- stride-interleave so the first item of each cluster appears early;
- final adjacency fix pass (swap with the nearest legal position).
This is the Spotify-shuffle pattern applied per batch.

### 4.5 Topic queue changes

- Cluster-aware queue: cap any cluster at 20% of a 30-topic queue, no more than 2
  consecutive topics from one cluster; calibrate core over **clusters** (already
  done) and sample within cluster.
- Preload round: do not fetch two near-synonym topics in the same round; pick at
  most 2 topics per cluster per round.
- Cold start: require 6 distinct clusters before the first 6-card render (raise
  from 2 labels); cold-start fan-out is 6 topics, one per cluster target.
- Fallback path: render one card per available cluster (<=6) plus skeletons, and
  fetch additional clusters before the next batch; never `topic: Infinity`.

### 4.6 Provenance hygiene (the "weird topic" fix)

1. Like-mining extractor returns ranked topics; keep a mined topic as `core` only
   if it is the dominant subject (appears in the video title as the primary noun
   phrase) or appears in >= 2 liked videos or has a play. Secondary title phrases
   enter as `adjacent`, weight <= 6. "Peat bog survival" would be adjacent at 6.
2. Missing `tier` must default to `B` (lowest), not `A` (`app.js:2749`).
3. Reset should not promote every earned topic to core at weight 10+; keep the
   earned origin but retain the stored role/weight and demote topics the server
   graph has retired (`imp >= 8 && plays == 0 && decayed likes < 0.25`).
4. Instrument `topicSignals.imp` provenance: impressions are currently recorded by
   any card held 5 s in the viewport (`app.js:5697`), not only Smart Feed, so
   "shown today" cannot be attributed to the feed. Add `view` to the signal record.
   This also explains the open contradiction: peat-bog has 15 impressions and 0
   plays, is ignored by `isIgnoredTopic` (threshold 8), and is absent from the
   server recommendations, yet a signal was recorded today.

---

## 5. Metrics and test plan

### 5.1 Metrics (measured on the emitted stream, across batch boundaries)

| Metric | Window | Target |
|---|---|---|
| Max run, same cluster | stream | <= 1 (no adjacency) |
| Max run, same channel | stream | <= 1 |
| Max per-cluster count | any 10 | <= 1 |
| Max per-channel count | any 10 | <= 1 |
| Distinct clusters | any 12 | >= 10 (6-card batches; one repeat at positions 1/12 allowed) |
| Min gap, same cluster | stream | >= 10 |
| Min gap, same channel | stream | >= 10 |
| Cluster exposure entropy (normalized) | trailing 30 | >= 0.75 |
| Cluster Gini | trailing 60 | <= 0.5 |
| Calibration KL vs tempered/capped target | trailing 60 | <= 0.15 nats |
| Explore share | trailing 60 | configured +/- 5 points |
| Duplicate video ids | all time | 0 |
| Relaxation rate | per batch | < 1% of slots |
| Under-filled batches | per batch | < 1% |

### 5.2 Bench upgrades (`test/eval_bench.mjs`)

Add scenarios the current bench cannot see:
1. **Skewed supply:** 80% of the pool in one cluster, 20% across 5 others; assert
   cluster cap and no adjacency.
2. **Cold start:** one cluster lands first, second lands 2 s later; assert no
   wall and first render waits for 6 clusters.
3. **Near-synonym labels:** 8 gardening strings in one cluster; assert cluster
   cap (today they are 8 distinct labels).
4. **Rapid append:** 6 batches back-to-back from one pool; assert run length and
   window density across batch boundaries.
5. **Fallback:** empty pool + one topic; assert cluster cap 1 + skeletons, not 8.
6. **Provenance:** a like whose title has a secondary phrase; assert secondary
   topic is adjacent/weight <= 6, not core/12.

New test files: `test/topic_mixer.test.mjs` (selection + ordering),
`test/topic_cluster.test.mjs` (map build, over-merge guard, backfill),
`test/mix_state.test.mjs` (deficits, relaxation ladder, window backfill).

---

## 6. Phased build plan

**Phase 0 — Instrument (no behaviour change).**
- Add `cluster`/`sig`/`position` to `feedMix.shown`; add `view` to
  `recordTopicSignal`; add `wgMixReport()` console helper (max run, window
  density, cluster Gini, relaxation counts).
- Extend bench with the six scenarios as failing tests (they may fail until
  Phase 2; mark them `todo` until the mixer lands).
- Acceptance: report shows today's max run and cluster density on real data;
  no ranking change.

**Phase 1 — Cluster map.**
- `buildTopicClusterIndex`, persistence, version bump, stamping at absorb and
  ledger backfill. No selection change yet; expose `wgClusters()`.
- Acceptance: live map has no component > 15%; peat-bog is a singleton; the 6
  Project Pat variants and 8 hip-hop variants collapse into their families.

**Phase 2 — Stream mixer (selection + ordering).**
- Replace `composeSlate`'s greedy loop with the deficit scheduler + hard rules +
  ordering pass, behind `settings.topicMixerEnabled` (default on after bench is
  green). Keep the old path as a test-only arm for A/B.
- Wire the stream window from `feedMix.shown`.
- Acceptance: all six bench scenarios pass; live `wgMixReport()` shows max run
  <= 1 and <= 2 per cluster per 12 after 200 shown cards.

**Phase 3 — Cold start, fallback, queue, provenance.**
- 6-cluster cold-start gate (6 distinct clusters); fallback cluster cap 1 + skeletons; queue cluster
  caps; provenance rules from §4.6.
- Acceptance: cold-start bench scenario passes; a synthetic like with a secondary
  title phrase does not mint a core topic; reset keeps the topic but not core
  weight 10+.

**Phase 4 — Optional, after v1 is stable.**
- Embeddings (small CPU model) as an extra edge source into the cluster map; then
  MMR or windowed DPP over cluster-aware similarity. No caller contract change.
- Server-side: export the brain graph edges / cluster ids so client and server
  agree; keep Thompson sampling at cluster level (arms = clusters, topics sampled
  within).

**Rollback:** each phase is independently revertable; Phase 2 is flag-gated; the
old composer remains in the bundle until the bench and a 7-day live ledger pass.

---

## 7. Risks / non-goals / open questions

Risks:
- Cluster over-merge starves the feed (giant component) — guarded by the 15% split
  rule and the relaxation ladder.
- Hard caps are quality-blind; a great item can be demoted by its cluster. Mitigate
  by keeping caps configurable and measuring plays per impression by position.
- The relaxation ladder can silently recreate walls; counters + logs are mandatory.
- Concurrent/prefetched batches could race on window state; state is written only
  at render/record time, single-threaded, keyed to emitted order.
- `buildTopicLikeCounts` decays likes; provenance rules must not fight the existing
  ignore/proven thresholds.

Non-goals for v1: LLM-per-batch re-ranking, embeddings, server-side slate
optimisation, changes to finance/gate/era logic.

Open questions to settle with data, not opinion:
- Does `topicSignals.imp` need per-view attribution before judging "peat bog was
  served"? (Yes — instrument first.)
- Is `p_c` from liked-cluster share the right calibration target, or should it be
  plays-per-impression by cluster? (Measure both for 7 days.)
- Do we want a two-level hierarchy (gardening > raised beds/tomato/compost) in v1,
  or is one level sufficient? (Start one level; add super-clusters only if the
  bench's near-synonym scenario shows sub-cluster clumping.)

---

## 8. Citations

- Steck, *Calibrated Recommendations*, RecSys 2018. https://dl.acm.org/doi/10.1145/3240323.3240372
- Wilhelm et al., *Practical Diversified Recommendations on YouTube with Determinantal Point Processes*, CIKM 2018. https://jgillenw.com/cikm2018.pdf
- Carbonell & Goldstein, *The Use of MMR, Diversity-Based Reranking*, SIGIR 1998. https://dl.acm.org/doi/10.1145/290941.291025
- Dang & Croft, *Diversity by Proportionality (PM-2)*, SIGIR 2012. https://dl.acm.org/doi/10.1145/2348283.2348296
- Chen et al., *Fast Greedy MAP Inference for DPP*, NeurIPS 2018. https://arxiv.org/abs/1709.05135
- Waldspurger & Weihl, *Stride Scheduling*, MIT/LCS/TM-528, 1995. https://www.waldspurger.org/carl/papers/stride-mit-tm528.pdf
- Spotify, *How we fixed shuffle*, 2014 (balanced shuffle). http://keyj.emphy.de/balanced-shuffle/
- Instagram/Meta, *Diversifying candidate sourcing*, 2020 engineering post.
- X/Twitter `home-mixer` README (author diversity, fatigue, dedupe).
- TikTok newsroom, *How TikTok recommends videos* / diversification update.
- Traag, Waltman, van Eck, *From Louvain to Leiden*, Scientific Reports 2019. https://www.nature.com/articles/s41598-019-41695-z
- Wu et al., *Result Diversification in Search and Recommendation: A Survey*. https://arxiv.org/abs/2212.14464
