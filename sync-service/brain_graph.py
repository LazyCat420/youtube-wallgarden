"""
Smart Brain Graph & Algorithmic Facet Engine for YouTube Wallgarden
===================================================================

Runs on NAS CPU inside `sync-service` (< 10ms per call, zero LLM tokens) so the
Jetson (`nemotron35`) is reserved strictly for creative topic generation and
liked-video topic mining.

Provides:
1. Contrastive discriminating-facet extraction (`extract_discriminating_facets`):
   Burning a compound topic like "vegan bbq" protects positive anchors ("bbq")
   while permanently blocking the discriminating modifier ("vegan") and its
   semantic association cluster ("plant-based", "meatless", "seitan", "tofu", ...).
2. Personalized PageRank (PPR) + Beta-Bernoulli Thompson Sampling (`rank_brain_topics`):
   Ranks topics from time-decayed likes (30-day half-life), plays, opens,
   unengaged impressions, and negative signals.
3. Algorithmic Grounding (`ground_topics_algorithmically`):
   Replaces LLM `/wallgarden/judge-topics` with a deterministic < 5ms scorer over
   scraped YouTube result titles, channel diversity, views, and spam markers.

Topic representation and ranking pipeline
-----------------------------------------
* A **topic** is a normalized phrase: lowercase, whitespace collapsed
  (`normalize_phrase`). Its matching tokens are alphanumeric/hyphenated words
  longer than 2 chars minus `STOPWORDS` (`tokenize_topic`).
* Topic labels come from three server-visible sources:
  - liked/disliked video metadata on `ratings[vid].v`: `discoveryTopic`,
    `matchedTopics` (entries prefixed `disliked:` are ignored);
  - LLM mined labels in `mined[vid].topics`;
  - per-browser counters in `topicSignals[topic] = {t, c:{clientId:{imp,open,play}},
    f:{...}, lastPlayAt?, lastEngagedAt?, impSinceEngage?, view?, viewAt?}`.
  `resetAt` (epoch ms) voids any topicSignals record with `t < resetAt`; likes
  and mined topics survive resets.
* **Positive corpus** (`collect_positive_corpus`): labels from fresh likes
  (weight = 0.5^(age/LIKE_HALF_LIFE_MS)), legacy likes count as weight 1; plus
  signal topics with plays > 0 or opens >= 2 weighted `plays + 0.35*opens`, plus
  explicit `extra_positive_phrases` (weight >= 1). Tokens from likes younger
  than 0.25 weight are protected anchors; older likes still add topic weight but
  do not protect tokens.
* **Facet rejection** (`extract_discriminating_facets`): burning a phrase splits
  it into protected tokens present in the positive corpus and unprotected tokens.
  Every unprotected token is rejected if there is a protected anchor or it has
  a curated `FACET_ASSOCIATION_GRAPH` cluster; aliases containing protected
  tokens are spared. `is_rejected_by_facets` matches facets/aliases on word
  boundaries; deleted facets are ignored.
* **Association graph** (`rank_brain_topics`): nodes are non-rejected normalized
  topics (likes, dislikes, signals, graph endpoints). Edges are:
  - co-occurrence on a like: weight = decayed like weight for every pair of
    labels mined on that video;
  - token overlap: `0.35 / sqrt(len(members))` between each pair of topics
    sharing a non-stopword token, only for tokens appearing in 2..25 topics.
* **PPR**: restart probability alpha = 0.25 for 15 power iterations. The
  personalization vector is normalized like seed weight (a like contributes
  `2 * decayed_weight` per topic); with no seed weight it falls back to a
  uniform distribution over all topics. Dangling nodes (no positive edges)
  retain `(1-alpha)` of their mass rather than teleporting it.
* **Ranking**: each topic's Beta-Bernoulli posterior is
  `alpha = 1 + 2*likes + 1.2*plays + 0.5*opens`,
  `beta = 1 + 0.15*unengaged_imp + 3*dislikes` where
  `unengaged_imp = max(0, imp - play - open)`. `deterministic=True` uses the
  posterior mean; otherwise a Thompson sample is drawn. The combined score is
  `0.55 * sample + 0.45 * min(1, ppr * 15)` (rounding: score 4dp, ppr 5dp).
  Roles: `core` when likes >= 0.5 or plays >= 2, `explore` when imp == 0,
  otherwise `adjacent`. Topics with likes < 0.5, impressions >=
  `FRONTIER_MAX_IMPRESSIONS` and zero plays/opens are hard-skipped.
* **Explore frontier**: among ranked (non-skipped) topics, those with
  `imp < FRONTIER_MAX_IMPRESSIONS`, positive PPR and likes < 0.5; ordered by
  `(-ppr, impressions, topic)` and capped at `EXPLORE_FRONTIER_LIMIT` (15).
  Recommendations are ordered by `(-score, topic)` and truncated to `n`.
* **Signals merge** lives in `signal_merge._merge_topic_signals`: per-client
  counters high-water max, `f` max, engagement metadata monotonic/LWW, never
  summed, so repeated 1.5 s pushes are idempotent.
"""

from __future__ import annotations

import math
import random
import re
import time
from collections import defaultdict

from signal_merge import _merge_topic_signals

LIKE_HALF_LIFE_MS = 30 * 86400 * 1000

# Frontier membership threshold: a topic with fewer impressions than this is
# still "low impressions" (unproven) and stays eligible for exploration as
# long as PPR carries it. Also equals the client's
# OUTCOME_IGNORED_MIN_IMPRESSIONS: at/above this impression count with no
# plays/opens and weak likes, the server retires the topic exactly when the
# client starts ignoring it.
FRONTIER_MAX_IMPRESSIONS = 8
EXPLORE_FRONTIER_LIMIT = 15
PPR_RESTART_ALPHA = 0.25
PPR_ITERATIONS = 15


def _as_int(value, default: int = 0) -> int:
    """Coerce browser/stored JSON to int, falling back to `default`."""
    if isinstance(value, bool):
        return default
    try:
        return int(value)
    except (TypeError, ValueError, OverflowError):
        return default

STOPWORDS = {
    "the", "a", "an", "of", "and", "for", "in", "on", "to", "with", "at", "by",
    "from", "into", "over", "under", "long", "term", "new", "best", "top",
    "how", "diy", "advanced", "basic", "modern", "high", "low", "big", "small",
    "good", "great", "guide", "tutorial", "video", "videos", "full", "process",
}

# Curated association clusters for polarizing modifiers. When a user burns a
# topic containing one of these modifiers (and the modifier is not itself in
# the user's positive corpus), its associated terms are blocked alongside it
# while sparing the positive subject (e.g. "bbq", "cooking", "gardening").
FACET_ASSOCIATION_GRAPH: dict[str, list[str]] = {
    "vegan": ["vegan", "plant-based", "plant based", "meatless", "seitan", "tofu", "tempeh", "veganism", "dairy-free"],
    "plant-based": ["plant-based", "plant based", "vegan", "meatless", "seitan", "tofu", "tempeh"],
    "vegetarian": ["vegetarian", "meatless", "ovo-lacto", "plant-based"],
    "meatless": ["meatless", "vegan", "plant-based", "plant based", "seitan"],
    "keto": ["keto", "ketogenic", "carnivore diet", "low carb keto"],
    "asmr": ["asmr", "whispering", "tingles", "mukbang asmr"],
    "mukbang": ["mukbang", "eating show", "food challenge"],
    "prank": ["prank", "pranks", "social experiment prank"],
    "reaction": ["reaction", "reacts to", "first time reacting"],
    "reacts": ["reacts", "reaction", "reacts to"],
    "unboxing": ["unboxing", "haul", "mystery box"],
    "crypto": ["crypto", "cryptocurrency", "bitcoin", "altcoin", "web3", "memecoin", "nft"],
    "nft": ["nft", "nfts", "web3", "crypto art", "metaverse"],
    "forex": ["forex", "day trading", "binary options", "scalping signals"],
    "astrology": ["astrology", "horoscope", "zodiac sign", "natal chart", "tarot"],
    "tarot": ["tarot", "tarot reading", "astrology", "horoscope", "manifestation"],
    "manifestation": ["manifestation", "law of attraction", "subliminal", "chakra"],
    "chakra": ["chakra", "chakras", "reiki", "crystal healing", "aura cleansing"],
    "roblox": ["roblox", "brookhaven", "robux", "blox fruits"],
    "fortnite": ["fortnite", "vbucks", "battle royale montage"],
}

SPAM_TITLE_RE = re.compile(
    r"(\b(you won't believe|gone wrong|must watch|shocking|insane|exposed|tier list|"
    r"reacts to|first time hearing|try not to|top 10|top 5|ranked worst to best)\b|"
    r"[!?]{3,}|#shorts\b)",
    re.IGNORECASE,
)


def normalize_phrase(text: str) -> str:
    if not isinstance(text, str):
        text = "" if text is None else str(text)
    return re.sub(r"\s+", " ", text.strip().lower())


def tokenize_topic(phrase: str) -> list[str]:
    norm = normalize_phrase(phrase)
    tokens = [w for w in re.split(r"[^a-z0-9-]+", norm) if len(w) > 2 and w not in STOPWORDS]
    return tokens


def _video_meta(rec: dict) -> dict:
    """Return the video metadata dict `rec["v"]`, or `{}` when absent/malformed."""
    meta = rec.get("v")
    return meta if isinstance(meta, dict) else {}


AUDIT_MATCH_MARKERS = frozenset({
    "all-caps",
    "punctuation",
    "viral-spam",
    "vintage",
    "liked-channel",
    "user-liked",
    "user-disliked",
})


def _video_topic_labels(
    rec: dict,
    mined_entry: dict | None,
    rejected_facets: dict | None = None,
) -> list[str]:
    """Return normalized, de-duplicated topic labels for one rated video.

    Shared by corpus collection and ranking so both derive identical labels
    from `ratings[vid].v` (`discoveryTopic`, `matchedTopics`) and
    `mined[vid].topics`. `disliked:` and audit-marker matchedTopics are
    metadata flags rather than topic labels, so they are dropped here.
    Rejected facets are filtered only when `rejected_facets` is supplied.
    """
    if not isinstance(rec, dict):
        return []
    video_meta = _video_meta(rec)
    raw_labels: list[str] = []
    if isinstance(video_meta.get("discoveryTopic"), str):
        raw_labels.append(video_meta["discoveryTopic"])
    matched = video_meta.get("matchedTopics")
    if isinstance(matched, list):
        for mt in matched:
            if not isinstance(mt, str):
                continue
            norm_mt = normalize_phrase(mt)
            if not norm_mt or norm_mt.startswith("disliked:") or norm_mt in AUDIT_MATCH_MARKERS:
                continue
            raw_labels.append(norm_mt)
    if isinstance(mined_entry, dict):
        mined_topics = mined_entry.get("topics")
        if isinstance(mined_topics, list):
            raw_labels.extend(mt for mt in mined_topics if isinstance(mt, str))

    labels: list[str] = []
    seen: set[str] = set()
    for raw_label in raw_labels:
        label = normalize_phrase(raw_label)
        if not label or label in seen:
            continue
        seen.add(label)
        if rejected_facets and is_rejected_by_facets(label, rejected_facets):
            continue
        labels.append(label)
    return labels


def _decayed_like_weight(ts_ms: float | int | None, now_ms: float) -> float:
    if not ts_ms or not isinstance(ts_ms, (int, float)) or isinstance(ts_ms, bool):
        return 1.0
    if isinstance(ts_ms, float) and not math.isfinite(ts_ms):
        return 1.0
    if ts_ms <= 1e11:
        return 1.0
    try:
        ts_float = float(ts_ms)
    except OverflowError:
        return 1.0
    age_ms = max(0.0, now_ms - ts_float)
    return math.pow(0.5, age_ms / LIKE_HALF_LIFE_MS)


def _live_topic_signals(doc: dict | None) -> dict:
    """Return `doc.topicSignals` minus records voided by the `resetAt` epoch.

    A "purge topics, keep likes" reset stamps `resetAt` (epoch ms); any signal
    record with `t < resetAt` holds pre-reset impression counters and must not
    feed ranking or the positive corpus. Ratings/mined are NOT filtered here —
    they carry the likes that survive a reset.
    """
    if not isinstance(doc, dict):
        return {}
    signals = doc.get("topicSignals") or {}
    if not isinstance(signals, dict):
        return {}
    reset_at = max(0, _as_int(doc.get("resetAt"), 0))
    if not reset_at:
        return {
            topic: rec for topic, rec in signals.items() if isinstance(rec, dict)
        }
    return {
        topic: rec
        for topic, rec in signals.items()
        if isinstance(rec, dict) and _as_int(rec.get("t"), 0) >= reset_at
    }


def _merged_topic_signals(doc: dict | None) -> dict[str, dict]:
    """Return live signals keyed by normalized phrase, merging key collisions.

    Distinct stored keys like ``"Kiln Firing"`` and ``" kiln firing "`` refer
    to the same topic. Merge their per-client counters with the same high-water
    semantics as ``signal_merge._merge_topic_signals`` instead of dropping all
    but the newest record.
    """
    grouped: dict[str, dict] = {}
    for raw_topic, rec in _live_topic_signals(doc).items():
        topic = normalize_phrase(raw_topic)
        if not topic:
            continue
        base = {topic: grouped[topic]} if topic in grouped else {}
        merged = _merge_topic_signals(base, {topic: rec})
        if topic in merged:
            grouped[topic] = merged[topic]
    return grouped


def _signal_counts(record: dict) -> tuple[int, int, int]:
    """Return summed `(imp, play, open)` counters from one topicSignals record."""
    if not isinstance(record, dict):
        return 0, 0, 0
    c_map = record.get("c") if isinstance(record.get("c"), dict) else {}
    imp = play = opens = 0
    for per_client in c_map.values():
        if not isinstance(per_client, dict):
            continue
        imp += _as_int(per_client.get("imp"))
        play += _as_int(per_client.get("play"))
        opens += _as_int(per_client.get("open"))
    return imp, play, opens


def collect_positive_corpus(
    doc: dict,
    extra_positive_phrases: list[str] | None = None,
    now_ms: float | None = None,
    exclude_phrase: str | None = None,
) -> tuple[dict[str, float], set[str]]:
    """Return (topic_weights, positive_token_set) from liked videos, mined topics,
    played topics, and explicit positive phrases."""
    now = now_ms if now_ms is not None else time.time() * 1000.0
    excluded_norm = normalize_phrase(exclude_phrase) if exclude_phrase else ""
    topic_weights: dict[str, float] = defaultdict(float)
    pos_tokens: set[str] = set()

    doc = doc if isinstance(doc, dict) else {}
    ratings = doc.get("ratings") if isinstance(doc.get("ratings"), dict) else {}
    mined = doc.get("mined") if isinstance(doc.get("mined"), dict) else {}
    signals = _merged_topic_signals(doc)

    for vid, rec in ratings.items():
        if not isinstance(rec, dict) or rec.get("r") != 5:
            continue
        w = _decayed_like_weight(rec.get("t"), now)
        video_meta = _video_meta(rec)
        labels = _video_topic_labels(rec, mined.get(vid))
        for label in labels:
            if excluded_norm and label == excluded_norm:
                continue
            topic_weights[label] += w
            if w >= 0.25:
                pos_tokens.update(tokenize_topic(label))
        if w >= 0.25 and isinstance(video_meta.get("title"), str) and video_meta["title"] != "Liked Video (Synced)":
            pos_tokens.update(tokenize_topic(video_meta["title"]))

    for topic, srec in signals.items():
        _, plays, opens = _signal_counts(srec)
        if plays > 0 or opens >= 2:
            norm_t = normalize_phrase(topic)
            if norm_t and (not excluded_norm or norm_t != excluded_norm):
                topic_weights[norm_t] += plays * 1.0 + opens * 0.35
                pos_tokens.update(tokenize_topic(norm_t))

    if isinstance(extra_positive_phrases, str):
        extra_positive_phrases = [extra_positive_phrases]
    elif not isinstance(extra_positive_phrases, (list, tuple)):
        extra_positive_phrases = []
    for p in extra_positive_phrases:
        norm_p = normalize_phrase(p)
        if norm_p:
            topic_weights[norm_p] = max(topic_weights[norm_p], 1.0)
            pos_tokens.update(tokenize_topic(norm_p))

    return dict(topic_weights), pos_tokens


def extract_discriminating_facets(
    burned_phrase: str,
    doc: dict | None = None,
    extra_positive_phrases: list[str] | None = None,
    now_ms: float | None = None,
) -> dict:
    """Decompose a burned phrase into protected positive anchors vs permanent
    rejected facets + semantic association aliases.

    Example:
      burned_phrase = "vegan bbq", positive corpus contains "texas brisket bbq"
      -> protected = ["bbq"]
      -> rejected_facets = {"vegan": {"facet": "vegan", "fromTopic": "vegan bbq",
                            "aliases": ["vegan", "plant-based", ...], "permanent": True}}
    """
    now = int(now_ms if now_ms is not None else time.time() * 1000)
    norm = normalize_phrase(burned_phrase)
    tokens = tokenize_topic(norm)
    _, pos_tokens = collect_positive_corpus(
        doc or {}, extra_positive_phrases, now, exclude_phrase=norm
    )

    protected = [w for w in tokens if w in pos_tokens]
    unprotected = [w for w in tokens if w not in pos_tokens]

    extracted: dict[str, dict] = {}
    has_positive_anchor = len(protected) > 0

    for w in unprotected:
        is_known_modifier = w in FACET_ASSOCIATION_GRAPH
        if has_positive_anchor or is_known_modifier:
            raw_aliases = FACET_ASSOCIATION_GRAPH.get(w, [w])
            safe_aliases = []
            for al in raw_aliases:
                al_norm = normalize_phrase(al)
                al_tokens = tokenize_topic(al_norm)
                if al_norm and not any(tok in pos_tokens for tok in al_tokens):
                    if al_norm not in safe_aliases:
                        safe_aliases.append(al_norm)
            if w not in safe_aliases:
                safe_aliases.insert(0, w)
            extracted[w] = {
                "facet": w,
                "fromTopic": norm,
                "protectedAnchors": protected,
                "aliases": safe_aliases,
                "t": now,
                "permanent": True,
            }

    return {
        "burnedPhrase": norm,
        "protectedAnchors": protected,
        "rejectedFacets": extracted,
    }


def is_rejected_by_facets(text: str, rejected_facets: dict | None) -> str | None:
    """Return the matching rejected facet key if `text` matches any active
    rejected facet or its aliases on word boundaries."""
    if not text or not isinstance(rejected_facets, dict) or not rejected_facets:
        return None
    norm = normalize_phrase(text)
    if not norm:
        return None
    for facet, rec in rejected_facets.items():
        if not isinstance(rec, dict) or rec.get("deleted"):
            continue
        aliases = rec.get("aliases")
        if isinstance(aliases, str):
            aliases = [aliases]
        elif not isinstance(aliases, list) or not aliases:
            aliases = [facet]
        for al in aliases:
            al_norm = normalize_phrase(al)
            if not al_norm:
                continue
            pattern = r"(?:^|[^a-z0-9])" + re.escape(al_norm) + r"(?:$|[^a-z0-9])"
            if re.search(pattern, norm):
                return facet
    return None


def rank_brain_topics(doc: dict, n: int = 30, now_ms: float | None = None, deterministic: bool = False) -> dict:
    """Build the co-like / signal association graph from `doc`, run Personalized
    PageRank (PPR, restart alpha=0.25, 15 iterations), and combine with
    Beta-Bernoulli Thompson sampling to rank candidate topics and surface an
    exploration frontier. See the module docstring for the full pipeline."""
    now = now_ms if now_ms is not None else time.time() * 1000.0
    doc = doc if isinstance(doc, dict) else {}
    ratings = doc.get("ratings") if isinstance(doc.get("ratings"), dict) else {}
    mined = doc.get("mined") if isinstance(doc.get("mined"), dict) else {}
    rejected_facets = doc.get("rejectedFacets")
    rejected_facets = rejected_facets if isinstance(rejected_facets, dict) else {}

    # Signal topic keys are untrusted strings; normalize and merge colliding
    # keys once so graph nodes and counter lookups agree with like labels.
    signals = _merged_topic_signals(doc)

    adj: dict[str, dict[str, float]] = defaultdict(lambda: defaultdict(float))
    seed_weights: dict[str, float] = defaultdict(float)
    topic_likes: dict[str, float] = defaultdict(float)
    topic_dislikes: dict[str, float] = defaultdict(float)

    for vid, rec in ratings.items():
        if not isinstance(rec, dict):
            continue
        rating = rec.get("r", 0)
        if rating not in (5, -5):
            continue
        topics = _video_topic_labels(rec, mined.get(vid), rejected_facets)
        if not topics:
            continue

        if rating == 5:
            w = _decayed_like_weight(rec.get("t"), now)
            for topic in topics:
                topic_likes[topic] += w
                seed_weights[topic] += w * 2.0
            for i in range(len(topics)):
                for j in range(i + 1, len(topics)):
                    a, b = topics[i], topics[j]
                    adj[a][b] += w
                    adj[b][a] += w
        elif rating == -5:
            for topic in topics:
                topic_dislikes[topic] += 1.0

    all_topics = set(seed_weights) | set(signals) | set(adj)
    all_topics = {
        normalize_phrase(topic)
        for topic in all_topics
        if topic and not is_rejected_by_facets(topic, rejected_facets)
    }
    all_topics.discard("")

    # Add token-overlap edges between topics sharing distinctive tokens so
    # multi-hop Personalized PageRank bridges related niches.
    by_token: dict[str, list[str]] = defaultdict(list)
    for topic in all_topics:
        for tok in tokenize_topic(topic):
            by_token[tok].append(topic)
    for members in by_token.values():
        if 2 <= len(members) <= 25:
            edge_w = 0.35 / math.sqrt(len(members))
            for i in range(len(members)):
                for j in range(i + 1, len(members)):
                    a, b = members[i], members[j]
                    adj[a][b] += edge_w
                    adj[b][a] += edge_w

    # Personalized PageRank: p0 seeds from decayed like weight, falling back
    # to uniform when nothing is liked. Dangling nodes keep (1-alpha) mass.
    total_seed = sum(max(0.0, seed_w) for seed_w in seed_weights.values())
    if total_seed <= 0 and all_topics:
        p0 = {topic: 1.0 / len(all_topics) for topic in all_topics}
    else:
        p0 = {topic: max(0.0, seed_weights.get(topic, 0.0)) / max(1e-9, total_seed) for topic in all_topics}

    ppr = dict(p0)
    for _ in range(PPR_ITERATIONS):
        nxt = {topic: PPR_RESTART_ALPHA * p0.get(topic, 0.0) for topic in all_topics}
        for u in all_topics:
            nbrs = adj.get(u)
            out_w = sum(w for nb, w in nbrs.items() if nb in all_topics and w > 0) if nbrs else 0
            if out_w <= 0:
                nxt[u] += (1.0 - PPR_RESTART_ALPHA) * ppr.get(u, 0.0)
                continue
            share = (1.0 - PPR_RESTART_ALPHA) * ppr.get(u, 0.0) / out_w
            for nb, w in nbrs.items():
                if nb in all_topics and w > 0:
                    nxt[nb] = nxt.get(nb, 0.0) + share * w
        ppr = nxt

    rng = random.Random(42) if deterministic else random
    ranked = []
    explore_frontier = []

    for topic in sorted(all_topics):
        srec = signals.get(topic) or {}
        imp, play, open_c = _signal_counts(srec)
        likes = topic_likes.get(topic, 0.0)
        dislikes = topic_dislikes.get(topic, 0.0)

        # Hard-skip IGNORED topics: enough impressions, no engagement, weak likes.
        if (
            likes < 0.5
            and imp >= FRONTIER_MAX_IMPRESSIONS
            and play == 0
            and open_c == 0
        ):
            continue

        unengaged_imp = max(0, imp - play - open_c)
        alpha_post = 1.0 + 2.0 * likes + 1.2 * play + 0.5 * open_c
        beta_post = 1.0 + 0.15 * unengaged_imp + 3.0 * dislikes
        mean_post = alpha_post / (alpha_post + beta_post)
        ts_draw = mean_post if deterministic else rng.betavariate(alpha_post, beta_post)
        ppr_score = ppr.get(topic, 0.0)

        combined = 0.55 * ts_draw + 0.45 * min(1.0, ppr_score * 15.0)
        role = "core" if (likes >= 0.5 or play >= 2) else ("explore" if imp == 0 else "adjacent")
        item = {
            "topic": topic,
            "score": round(combined, 4),
            "ppr": round(ppr_score, 5),
            "posteriorMean": round(mean_post, 4),
            "likes": round(likes, 3),
            "plays": int(play),
            "impressions": int(imp),
            "role": role,
        }
        ranked.append(item)
        # Frontier = "low impressions AND high PPR" (plan §4.5), not `imp == 0`:
        # a topic shown a few times but never engaged is still unexplored. The
        # hard-skip `continue` above (likes < 0.5, imp >= FRONTIER_MAX_IMPRESSIONS,
        # 0 plays/opens) already ran, so dead topics can never reach the frontier.
        if imp < FRONTIER_MAX_IMPRESSIONS and ppr_score > 0 and likes < 0.5:
            explore_frontier.append(item)

    ranked.sort(key=lambda row: (-row["score"], row["topic"]))
    # Highest PPR leads; ties break toward fewer impressions so a never-shown
    # topic stays ahead of an equally-ranked topic that was already shown,
    # then alphabetical for determinism.
    explore_frontier.sort(key=lambda row: (-row["ppr"], row["impressions"], row["topic"]))

    return {
        "recommendations": ranked[: max(1, n)],
        "exploreFrontier": explore_frontier[:EXPLORE_FRONTIER_LIMIT],
        "rejectedFacets": rejected_facets,
        "totalActiveTopics": len(ranked),
    }


def _grounding_title_result_pairs(item: dict) -> list[tuple[str, dict | None]]:
    """Return `(title, matching result row)` pairs for grounding.

    Supplied titles keep their original result index so filtering an empty
    entry never shifts later metadata. If no usable supplied title exists, fall
    back to titles found on validated result rows.
    """
    results = item.get("results")
    if not isinstance(results, list):
        results = []
    raw_titles = item.get("titles")
    pairs: list[tuple[str, dict | None]] = []
    if isinstance(raw_titles, list):
        for idx, raw in enumerate(raw_titles):
            if not raw:
                continue
            row = results[idx] if idx < len(results) and isinstance(results[idx], dict) else None
            pairs.append((str(raw), row))
    if pairs:
        return pairs
    return [
        (str(row.get("title")), row)
        for row in results
        if isinstance(row, dict) and row.get("title")
    ]


def _collect_result_row_metrics(
    result_row: dict,
    channels: set[str],
    views_list: list[float],
    years_list: list[int],
) -> None:
    """Extract validated channel, finite views, and integer year from one result row."""
    if result_row.get("channel"):
        channels.add(str(result_row["channel"]).strip().lower())
    views = result_row.get("views")
    if not isinstance(views, bool):
        if isinstance(views, int) and views.bit_length() <= 1023:
            views_list.append(float(views))
        elif isinstance(views, float) and math.isfinite(views):
            views_list.append(views)
    year = result_row.get("year")
    if isinstance(year, int) and not isinstance(year, bool):
        years_list.append(year)


def ground_topics_algorithmically(items: list[dict], rejected_facets: dict | None = None) -> list[dict]:
    """Deterministic < 5ms grounding scorer replacing `/wallgarden/judge-topics`
    on the Jetson. Returns `{ topic, verdict, reason, metrics }` for each item.
    """
    verdicts = []
    current_year = time.gmtime().tm_year

    for item in items or []:
        if not isinstance(item, dict) or not item.get("topic"):
            continue
        topic = normalize_phrase(str(item["topic"]))
        rejected_hit = is_rejected_by_facets(topic, rejected_facets)
        if rejected_hit:
            verdicts.append({
                "topic": item["topic"],
                "verdict": "SLOP",
                "reason": f"matches rejected facet '{rejected_hit}'",
            })
            continue

        title_pairs = _grounding_title_result_pairs(item)
        if not title_pairs:
            verdicts.append({"topic": item["topic"], "verdict": "DEAD", "reason": "no search results"})
            continue

        topic_tokens = set(tokenize_topic(topic))
        channels: set[str] = set()
        views_list: list[float] = []
        years_list: list[int] = []
        bad_hits = 0
        token_matches = 0

        for title, result_row in title_pairs:
            if SPAM_TITLE_RE.search(title) or is_rejected_by_facets(title, rejected_facets):
                bad_hits += 1
            title_tokens = set(tokenize_topic(title))
            if not topic_tokens or (topic_tokens & title_tokens):
                token_matches += 1
            if isinstance(result_row, dict):
                _collect_result_row_metrics(result_row, channels, views_list, years_list)

        raw_channels = item.get("channels")
        if isinstance(raw_channels, list):
            for ch in raw_channels:
                if ch:
                    channels.add(str(ch).strip().lower())

        n_res = len(title_pairs)
        spam_ratio = bad_hits / n_res
        match_ratio = token_matches / n_res
        median_views = sorted(views_list)[len(views_list) // 2] if views_list else 5000.0
        max_year = max(years_list) if years_list else current_year

        if max_year < current_year - 10 and median_views < 300:
            verdict = "DEAD"
            reason = "dormant results with negligible views"
        elif spam_ratio >= 0.5 or match_ratio < 0.2:
            verdict = "SLOP"
            reason = f"spam_ratio={spam_ratio:.2f}, match_ratio={match_ratio:.2f}"
        elif match_ratio >= 0.5 and spam_ratio <= 0.25 and (len(channels) >= 2 or n_res < 3):
            verdict = "REAL"
            reason = f"match_ratio={match_ratio:.2f}, channels={len(channels)}"
        else:
            verdict = "MIXED"
            reason = f"match_ratio={match_ratio:.2f}, spam_ratio={spam_ratio:.2f}"

        verdicts.append({
            "topic": item["topic"],
            "verdict": verdict,
            "reason": reason,
        })

    return verdicts


# ── Music classification: which likes belong in the music player ───────────
#
# The sync document is a flat ratings map — a like is a like, whether it was a
# jazz track or a woodworking tutorial. The music player needs only the music,
# so the server decides per video from the metadata the extension sends
# (surface, topic channels, title shape, credits) plus mined topics.

WG_MUSIC_GENRE_RE = re.compile(
    r"\b(hip hop|rap|boom bap|lo-fi|lofi|jazz|bebop|soul|funk|r&b|neo-soul|electronic|"
    r"synthwave|house|techno|ambient|downtempo|drum and bass|jungle|breakbeat|idm|dubstep|"
    r"garage|trance|disco|rock|indie|post-punk|shoegaze|metal|punk|grunge|math rock|"
    r"midwest emo|folk|acoustic|bluegrass|country|americana|classical|piano|orchestral|"
    r"cello|violin|soundtrack|ost|score|reggae|dub|ska|afrobeat|bossa nova|samba|salsa|"
    r"cumbia|flamenco|city pop|k-pop|j-pop|vaporwave|chillwave|phonk|beats|instrumental|"
    r"tiny desk|kexp|boiler room|colorsxstudios|mahogany session|audiotree)\b",
    re.I,
)

WG_NON_MUSIC_PREFIX_RE = re.compile(
    r"(?:^(?:how to|why |what |when |where |who |if you |review|unboxing|tutorial|lecture|course|"
    r"podcast|interview|debate|explained|documentary|history of|building |making |fixing |"
    r"restoring |testing |i tried|i built|i bought|my |day in the life|vlog|easy ))"
    r"|(?:\b(?:recipe|cooking|baking|gardening|woodworking|welding|machining|3d print|arduino|"
    r"raspberry pi|linux|programming|coding|python|rust|javascript|workout|exercise|"
    r"stretching|yoga|meditation|news|politics|economy|stock market|stocks?\b|crypto|gameplay|"
    r"walkthrough|speedrun|let's play|patch notes|tier list|diy\b|dupe\b|pottery|ceramic|"
    r"brisket|sandwich|seitan|vegan|bbq|charcuterie|meat curing|server|supermicro|gpu|nvidia|"
    r"mobilization|military|war analysis|standup|comedy|norm macdonald)\b)",
    re.I,
)

WG_MUSIC_TITLE_HINT_RE = re.compile(
    r"\b(official (music )?video|official audio|lyric video|visualizer|audio|full album|"
    r"live at|live session|tiny desk|kexp|colors show|in the studio|boiler room|remix|"
    r"bootleg|flip|edit|vip mix|prod\.?\s*by|feat\.?|ft\.?)\b",
    re.I,
)

WG_DJ_MIX_RE = re.compile(
    r"\b(full set|dj set|live set|mixtape|megamix|continuous mix|hour mix|1 hour|2 hours|"
    r"3 hours|boiler room|hor berlin|hör berlin|cercle|lot radio|nts radio|rinse fm|"
    r"essential mix|tracklist|compilation|best of|non-stop|24/7|radio stream|study beats|"
    r"sleep music|relaxing music)\b",
    re.I,
)

WG_TITLE_JUNK_RE = re.compile(
    r"\s*[\(\[](?:official\s*(?:music\s*)?(?:video|audio|lyric\s*video|visualizer)|lyrics?|"
    r"audio|hd|hq|4k|remastered.*?|visualiser|explicit|clean|prod\.?.*?)[\)\]]",
    re.I,
)

MUSIC_TITLE_MAX_ARTIST_DASH_LEN = 110
MAX_SONG_DURATION_SECONDS = 840  # 14 minutes — longer is a mix / compilation


def clean_channel_artist(channel_name: str) -> str:
    """Turn a YouTube channel name into an artist name.

    Topic channels ("Bonobo - Topic"), VEVO channels ("BonoboVEVO") and label
    uploads ("Bonobo Official", "Ninja Tune Records") all carry the artist in
    the channel name with a suffix that is not part of it.
    """
    name = (channel_name or "").strip()
    name = re.sub(r"\s*-\s*Topic$", "", name, flags=re.I)
    name = re.sub(
        r"\s*(?:Official\s+Youtube\s+Page|Official\s+Channel|Official\s+Music|VEVO|Official|Music|Records|Recordings)$",
        "",
        name,
        flags=re.I,
    )
    return name.strip(" -–—")


def normalize_artist_key(name: str) -> str:
    """Collapse an artist name to a comparison key (dedupe across channels)."""
    key = (name or "").lower()
    key = re.split(r"\s+(?:feat\.?|ft\.?|featuring)\s+", key)[0]
    key = re.sub(r"[^a-z0-9\s]+", " ", key)
    key = re.sub(r"\s+", " ", key).strip()
    if key.startswith("the "):
        key = key[4:]
    return key.strip()


def classify_music_video(video_id: str, rec: dict, mined_entry: dict | None = None) -> dict:
    """Decide whether one liked video belongs in the music player, and split it
    into artist / title.

    The signals, strongest first:
      * YouTube Music surface or a music credits card — always music.
      * Topic / VEVO channels and "Provided to YouTube by" — licensed music.
      * Mined topics containing a music genre.
      * Title markers ("Official Audio", "Lyric Video", ...).
      * "Artist - Title" shape within a plausible song duration.
    A non-music marker (tutorial, vlog, programming, ...) vetoes everything
    except the definitive signals above.
    """
    rec = rec if isinstance(rec, dict) else {}
    video_meta = _video_meta(rec)
    mined_entry = mined_entry if isinstance(mined_entry, dict) else {}

    rating = _as_int(rec.get("r"), 0)
    rated_at = _as_int(rec.get("t"), 0)

    raw_title_val = video_meta.get("title")
    raw_title = raw_title_val.strip() if isinstance(raw_title_val, str) else ""
    channel_name_val = video_meta.get("channelName")
    channel_name = channel_name_val.strip() if isinstance(channel_name_val, str) else ""
    duration = _as_int(video_meta.get("duration"), 0)

    string_topics = _video_topic_labels(rec, mined_entry)
    is_topic_channel = (
        bool(video_meta.get("isTopicChannel"))
        or channel_name.lower().endswith(" - topic")
        or bool(re.search(r"vevo$", channel_name, re.I))
    )
    has_non_music_marker = bool(WG_NON_MUSIC_PREFIX_RE.search(raw_title)) or (
        bool(string_topics)
        and all(bool(WG_NON_MUSIC_PREFIX_RE.search(t)) for t in string_topics)
    )
    has_music_hint = bool(WG_MUSIC_TITLE_HINT_RE.search(raw_title))
    has_artist_dash_title = (
        (" - " in raw_title or " – " in raw_title or " — " in raw_title)
        and len(raw_title) < MUSIC_TITLE_MAX_ARTIST_DASH_LEN
    )
    has_music_topic = any(WG_MUSIC_GENRE_RE.search(t) for t in string_topics)
    credits = video_meta.get("musicCredits") if isinstance(video_meta.get("musicCredits"), dict) else None
    is_ytm = (video_meta.get("surface") == "ytm") or bool(credits)

    # Check if the left side of "Artist - Title" matches the uploader channel
    left_matches_channel = False
    if has_artist_dash_title and channel_name:
        for sep in (" - ", " – ", " — "):
            if sep in raw_title:
                left_candidate = normalize_artist_key(raw_title.split(sep, 1)[0])
                ch_candidate = normalize_artist_key(clean_channel_artist(channel_name))
                if left_candidate and ch_candidate and (
                    left_candidate == ch_candidate
                    or left_candidate in ch_candidate
                    or ch_candidate in left_candidate
                ):
                    left_matches_channel = True
                break

    is_music = False
    reason = "unclassified"
    if has_non_music_marker and not is_topic_channel and not is_ytm:
        is_music = False
        reason = "non_music_marker"
    elif is_ytm or is_topic_channel:
        is_music = True
        reason = "topic_or_ytm"
    elif has_music_topic:
        is_music = True
        reason = "music_topic"
    elif has_music_hint:
        is_music = True
        reason = "title_hint"
    elif (
        has_artist_dash_title
        and (not string_topics or left_matches_channel)
        and (duration == 0 or 60 <= duration <= MAX_SONG_DURATION_SECONDS)
    ):
        is_music = True
        reason = "artist_dash_title"

    is_dj_mix = bool(
        (duration and duration > MAX_SONG_DURATION_SECONDS) or WG_DJ_MIX_RE.search(raw_title)
    )

    # Artist / title: the credits card is authoritative; otherwise the
    # "Artist - Title" shape, with a Topic channel beating a noisy left side.
    artist = ""
    clean_title = raw_title
    m_quote = re.match(r'^([A-Za-z0-9 .&\'_-]{2,40}?)\s+["“]([^"”]{2,80})["”](.*)$', raw_title)
    if credits:
        artist = str(credits.get("artist") or "").strip()
        clean_title = str(credits.get("song") or "").strip() or raw_title
    elif m_quote and is_music:
        artist = m_quote.group(1).strip()
        clean_title = m_quote.group(2).strip()
    if not artist and has_artist_dash_title:
        for sep in (" - ", " – ", " — "):
            if sep in raw_title:
                left, right = raw_title.split(sep, 1)
                artist = left.strip()
                clean_title = right.strip()
                break
        if is_topic_channel:
            topic_artist = clean_channel_artist(channel_name)
            if topic_artist:
                artist = topic_artist

    clean_title = WG_TITLE_JUNK_RE.sub("", clean_title)
    clean_title = clean_title.strip().strip("\"'“”‘’").strip()
    if not artist:
        artist = clean_channel_artist(channel_name) or "Unknown Artist"

    return {
        "videoId": video_id,
        "rating": rating,
        "ratedAt": rated_at,
        "isMusic": is_music,
        "isDjMix": is_dj_mix,
        "artist": artist,
        "artistKey": normalize_artist_key(artist),
        "title": clean_title or raw_title,
        "rawTitle": raw_title,
        "channelName": channel_name,
        "channelId": video_meta.get("channelId") or "",
        "duration": duration,
        "isTopicChannel": is_topic_channel,
        "thumbnailUrl": video_meta.get("thumbnailUrl") or f"https://i.ytimg.com/vi/{video_id}/hqdefault.jpg",
        "topics": string_topics,
        "reason": reason,
    }


def extract_music_likes_feed(doc: dict, since: int = 0, include_unliked: bool = True) -> dict:
    """Project a sync document's ratings map into a music-player feed.

    `since` is an exclusive ratedAt cursor (ms): only entries changed after it
    are returned, so the player can poll incrementally. Unliked tombstones
    (rating <= 0) are included by default so a removed like disappears from the
    player too.
    """
    doc = doc if isinstance(doc, dict) else {}
    ratings = doc.get("ratings") if isinstance(doc.get("ratings"), dict) else {}
    mined = doc.get("mined") if isinstance(doc.get("mined"), dict) else {}

    items = []
    since_ms = _as_int(since, 0)
    cursor = since_ms
    for vid, rec in ratings.items():
        if not isinstance(rec, dict):
            continue
        rated_at = _as_int(rec.get("t"), 0)
        mined_entry = mined.get(vid)
        mined_t = _as_int(mined_entry.get("t"), 0) if isinstance(mined_entry, dict) else 0
        changed_at = max(rated_at, mined_t)
        if changed_at > cursor:
            cursor = changed_at
        if changed_at <= since_ms:
            continue
        item = classify_music_video(vid, rec, mined_entry)
        if (item["isMusic"] and item["rating"] > 0) or (include_unliked and item["rating"] <= 0):
            items.append(item)

    items.sort(key=lambda it: it["ratedAt"])
    return {"items": items, "cursor": cursor, "count": len(items)}
