# Topic↔video mismatch — provenance audit, 2026-12-10

Question: "sometimes the topic doesn't match the video — are the agents labelling the videos, or is autolabelling from metadata wrong?"

Answer: **both, but neither is a metadata bug.** The card chip is `discoveryTopic` — the query that fetched the video, not a content claim. Mismatches came from four writers:

| Source | What the chip shows | Verdict | Fix |
|---|---|---|---|
| Search forms (recent/broad/depth/proven, HTML fallback) | the query that fetched the row | results entered the pool with **no topical relevance test** | `gateAndRankDiscoveryVideos` rejects `topic-mismatch` when the title shares no subject token with the query (exempt: liked-channel supply, liked channels, music topics, <2-token topics/titles, classified rows) |
| Liked-channel uploads | `dominantMinedTopicForChannel(channel) \|\| channelName` | a channel-level claim stamped on every upload | label only when the title carries a subject token; otherwise `From <channel>` badge (`_sourceChannel`) |
| Liked-video mining (`/extract-topics`) | LLM topic → search query → chip | LLM output was filtered for specificity only; side labels were queued, and 0/0 tokenisations returned `primary` | `minedTopicClass` requires ≥1 shared token and empty → `side`; `applyMinedTopics` queues only `primary` |
| Manual topic search | query results | double-encoded `sp=CAI%253D` silently disabled the sort filter | `sp=CAI%3D` |

`/similar` and the sync service are not mismatch sources: both are topic generators (gated by specificity/near-duplicate), and `sync-service` never re-derives labels.

Residual gaps (not landed, tracked): the semantic classifier is dead by default (`semanticFilterEnabled` false), side labels can still re-enter through promoted/adjacent state after an engagement, and there is no embedding/pool-distance novelty gate (see `plan/topics_audit_2026-12-10.md`).
