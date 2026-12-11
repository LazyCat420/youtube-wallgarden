# Home / Discover split + era windows + feed latency — 2026-12-10

Scope: YouTube Wallgarden. Two feeds, one taxonomy, era-scoped search, cold-start latency.

## Answers this change closes

### Are we using embeddinggemma2 for topic associations?
No. There is no embedding model anywhere in the repo or its services. `sync-service/requirements.txt` is FastAPI + pymongo only; greps for torch/transformers/onnx/sentence-transformers/faiss/pgvector return nothing. Topic similarity is lexical:

- token Jaccard clustering (`clusterSimilarity`, `CLUSTER_JACCARD = 0.5` in `app/app.js`),
- near-duplicate Jaccard 0.8 (`findNearDuplicateTopic`),
- co-like graph edges + token buckets in `sync-service/brain_graph.py` (Personalized PageRank + Thompson sampling),
- regex lexicons for domain gates (finance, music, junk).

Plans already record this: `plan/feed_topic_mixing.md:109`, `plan/algorithm_audit.md:24`. Embeddings remain a NEXT-SESSION item, not part of this change.

### How are new topics made and associated?
| Path | Entry | Association signal |
|---|---|---|
| Brainstorm | `generateBrainstormTopics` → `POST /api/wallgarden/brainstorm` | LLM returns `{topic, weight, role, cluster, fit, tier}` |
| Seed expansion / explore drip | `generateTopicsForSeeds` → `POST /api/wallgarden/similar` | LLM reuses a seed phrase, weighted 6 max |
| Like mining | `mineLikedVideosIntoTopics` → `POST /api/wallgarden/extract-topics` | `minedTopicClass` title-token coverage, A/B tiers |
| Graph discovery | `graphGetRelatedForDiscovery` (app/ontology.js) | co-like edge weights, 1-hop |
| Server ranking | `rank_brain_topics` (brain_graph.py) | PPR + Beta-Bernoulli posterior |

Topic records carry `{phrase, weight, role, bornRole, origin, gen, earnedAt, cluster, parent, fit, tier}`; retirement/cooldown is client-local (sync-service `SYNC_FIELDS` excludes topics).

### Do era-scoped searches (`before:2015`) work?
No, before this change. `before:`/`after:` appeared only as JavaScript loop variables. The collector accepted `days_back` only, and the search passed `sort`/`sp`/`limit`/`offset`. Era support is added end-to-end here:

- `WGEraWindow.parse()` turns `before:YYYY[-MM[-DD]]` / `after:...` tokens into `published_after` / `published_before` (compact `YYYYMMDD`), strips them from the query text, and `matches()` enforces them against a video's date.
- The collector (`trading-service/app/scraper`) gains `published_after` / `published_before` on `CollectRequest`, threads them through the collect routes into `YouTubeCollector.search`/`search_generator`, filters on yt-dlp's approximate `upload_date`, and over-fetches `min(300, max_results*5)` so a bounded window can still fill a page. Undated rows are dropped inside a window. The search cache key includes the window.
- No new yt-dlp flags: YouTube has no arbitrary `before:` operator, so filtering is ours and stays cheap (single request per form).

### Two feeds
- **Home** (`data-view="smart-feed"`): unchanged behaviour, renamed from "Discovery Feed". Topic queue + clustering + era prior.
- **Discover** (`data-view="discover-feed"`): new, category-first. `app/taxonomy.js` owns the tree (music-videos, sports, video-games, science, stock-market, cannabis, film-and-tv, history, technology, food, education; each with subcategories and concrete query phrases). `app/discoverFeed.js` renders the category rail, subcategory chips, per-category user-added topics (persisted in `wg_discover_topics_v1`, 25/category, deduped) and incrementally fetched video grids; adding a topic immediately fetches and prepends its videos.

### Feed latency
- Cold start fans out 3 topics instead of 6 (`COLD_START_TOPIC_FAN`); `SMART_FEED_BATCH_SIZE` keeps its cluster-readiness meaning.
- Each topic renders as soon as its own fetch resolves, instead of waiting for the slowest of the batch.
- Preloader memoizes a topic's fetch (in-flight share + 60 s result cache) so duplicate arms do not re-issue `/scraper/collect`.
- Grid thumbnails start at `mqdefault` (320×180) with explicit dimensions and upgrade to `hqdefault` only when the card is half-visible or hovered; appends use one `DocumentFragment` with no layout reads.

## Files
- `app/taxonomy.js`, `app/eraWindow.js`, `app/discoverFeed.js` (new classic scripts, loaded before `app.min.js`)
- `app/app.js` (nav/render wiring, era parse at search submit, preloader memo, thumbnails, progressive batch)
- `app/index.html` (nav items, container, script pins), `app/app.css` (discover classes), `app/asset-version.json`
- `trading-service/app/scraper/{api/schemas.py,api/routes/collect.py,collectors/youtube_collector.py}` + `tests/test_youtube_era_window.py`
- tests: `test/taxonomy.test.mjs`, `test/era_window.test.mjs`, `test/discover_feed.test.mjs`, plus latency assertions in `test/feed_latency.test.mjs`

## Verification
- `npm test` (node suites), focused: `asset_version`, `feed_latency`, `feed_mix`, `queue_playback`, `scroll_stability`, `compose_slate`.
- `pytest tests/test_youtube_era_window.py` in trading-service.
- Superseded `agents/scraper-service` draft removed; that repo's `/app` is a build copy.
- Live smoke: serve `app/`, navigate Home → Discover, pick a category, add a topic, set era window.

## Landed
- youtube-wallgarden `master` `f40d4ad` (commits 2651781, 945f9a4, 02c21cc, 9a60942, 747d611, f40d4ad), deployed to the NAS container `f40d4ad`; page serves `v=20261210-v80`, nav has Home/Discover, `#discover-feed-container` present.
- trading-service `master` `2ebdb025` (15eb5e88 + 2ebdb025), scraper-service redeployed from it (`main@79543a9`).
- Docs: `apps/doc-client` 9511147c/a600041c (wallgarden chapters + index) and 571d3bae/b7405df7/47bbef2c (scraper era-window decision in the agent project + hub index).

## Post-landing audit fixes (747d611, f40d4ad)
- `mount()` binds through one `AbortController`, aborted in `resetState()`; re-mount no longer double re-binds listeners.
- `addCustomTopic()`/`prependFreshVideos()` drop responses whose load sequence or selected category changed.
- `normalizeStamp()` accepts YYYYMMDD, YYYY-MM-DD, ISO instants and epoch numbers; collect body normalized via `WGEraWindow.rangeFrom()`.
- Failed/timeout/aborted collects are no longer cached as an empty slate; cache sweeps expired keys, capped at 200.
- `mapItem()` publishes epoch ms; `slateFor()` reserves up to `limit-1` slots for custom topics so a saved topic is still fetched on category reload.

## Live verification (deployed scraper, 2026-12-11)
- `published_before=20100101` + "official music video" -> Linkin Park "In The End" (2009-12-11, `published_at_estimated: true`).
- `published_after=20240101&published_before=20250101` + "live performance" -> three 2024-12-11 rows.
- `published_before="20xx"` -> HTTP 422 "must be an 8-digit YYYYMMDD date (e.g. 20150331)".
- Local: `npm test` exit 0, playwright smoke 21/21, `test/era_search_wiring.test.mjs` exit 0.

## Known limits
- yt-dlp `upload_date` is approximate (about a year), so `before:2015` is a soft boundary; every affected row is flagged `published_at_estimated`.
- No embeddings anywhere in the pipeline: topic similarity is lexical (token overlap, Jaccard) plus the co-like `brain_graph` personalization; an embedding-based topic model is a future upgrade, not part of this change.
