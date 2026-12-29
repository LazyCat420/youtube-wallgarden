"""Smart Brain Graph & Algorithmic Facet Engine for YouTube Wallgarden.

Runs on NAS CPU inside `sync-service` (< 10ms per call, zero LLM tokens):
1. Contrastive discriminating-facet extraction (`extract_discriminating_facets`).
2. Personalized PageRank (PPR, alpha=0.25, 15 iters) + Beta-Bernoulli Thompson
   sampling (`rank_brain_topics`) over decayed likes (30d half-life), signals,
   and `resetAt`-filtered impressions.
3. Algorithmic grounding (`ground_topics_algorithmically`) and music-like feed
   classification (`classify_music_video`, `extract_music_likes_feed`).
"""

from __future__ import annotations

import math
import random
import re
import time
from collections import defaultdict

from signal_merge import _as_int, _finite_float, _merge_topic_signals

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

STOPWORDS = frozenset("the a an of and for in on to with at by from into over under long term new best top how diy advanced basic modern high low big small good great guide tutorial video videos full process".split())

# Generic YouTube/format tokens that must never bridge unrelated niches via token-overlap edges.
_BROAD_FORMAT_WORDS = frozenset("video videos music audio song songs track tracks album albums mix mixes playlist playlists beat beats remix remixes official visualizer live full hd 4k clip clips short shorts reel reels highlight highlights compilation compilations content media channel youtube podcast podcasts interview interviews vlog vlogs stream streamer streaming commentary reaction reactions review reviews tutorial tutorials guide guides tips tricks hacks ideas basics 101 overview intro introduction explained documentary documentaries film films movie movies show shows series television tv episode episodes special specials routine performance performances release roundup coverage story stories news update updates challenge viral trending exclusive anthem exposed minute minutes hour hours second seconds duration length extended long form feature part parts solo discography record records soundtrack soundtracks theme cover session sessions recording recordings demo".split())
BRIDGE_STOP_TOKENS = _BROAD_FORMAT_WORDS | frozenset("guide review live music game code show clip clips part alternate takes method methods analysis techniques beginner intro tutorial explained comparison vs standard anthem single singles remix track 2000s 90s 80s 2014".split())
CHANNEL_COOCCURRENCE_CAP = 20
_NOISY_ARTIFACT_TOPIC_RE = re.compile(r"(?:(?:^|\s)@[\w.-]+|\bofficial(?:\s+(?:audio|video|music\s+video|lyrics?\s+video))?\b|\blyrics?\s+video\b|[\(\[]\s*(?:official\s+)?(?:audio|video|music\s+video|lyrics?\s+video|visualizer|lyrics?)(?:\s+(?:hd|4k|hq))?\s*[\)\]]|\blyrics?(?:\s*(?:[\(\[]\s*)?(?:hd|4k|hq|audio|video)(?:\s*[\)\]])?)?\s*$|\S+\s+vs(?:\.(?=\s+\S)|\s+\S)|[^\s\-\/]+[\s\-\/]+vs(?:\.[\s\-\/]*|[\s\-\/]+)[^\s\-\/]+|\bmash[-\s]?ups?\b|\bsolo\s+track\b|\bjazz\s+standard\b|\banthem\b|\bbloopers?\b|\balternate\s+takes?\b|\bsource\s+code\s+comments?\b|\bstreamer\s+clips?\b|(?:\b(?:clip|(?:best|funny|top|hilarious|twitch|streamer|podcast|stream|pilot|episode|scene|scenes|sitcom|interview|monologue|standup|moment|moments|finale|premiere|season|outtake|outtakes|deleted)\s+clips)|[\(\[]\s*clips?(?:\s+(?:hd|4k|hq))?\s*[\)\]])(?:\s*(?:[\(\[]\s*)?(?:hd|4k|hq)(?:\s*[\)\]])?)?\s*$|\bpart\s+#?\d+\b|\bepisode\s+#?\d+\b|\bep\.?\s*#?\d+\b|\bs\d{1,2}e\d{1,4}\b|\bshort\s+form\b|^.+\bmusic\s+video(?:\s*(?:[\(\[]\s*)?(?:hd|4k|hq)(?:\s*[\)\]])?)?\s*$)", re.IGNORECASE)
_PLACEHOLDER_CHANNEL_NAMES = frozenset({"youtube curation", "unknown channel"})
_NOISY_ACADEMIC_SUFFIX_RE = re.compile(r"\b(?:analysis|theory|development|management|methodology|methodologies|fundamentals|principles|practices|studies|methods|techniques|protocols|instrumentation|commentary|interviews|optimization)\s*$", re.IGNORECASE)
_NOISY_ARTIFACT_ALLOWLIST = ("finite element analysis", "technical analysis", "game development", "web development", "software development", "music theory", "color theory", "state management", "film analysis")
_BROAD_ERA_MEDIA_WORDS = frozenset("music video videos film films movie movies tv television song songs album albums audio mix soundtrack mixes soundtracks beat beats track tracks".split())
_BROAD_GENERIC_MODS = frozenset("the a an of in for with and or to on at by from best top new old good great big small high low modern classic real true local global world general basic advanced simple easy quick fast slow deep how why what diy home daily weekly popular famous experimental instrumental indie alternative mainstream digital online social public free open personal pro techniques technique methods method skills skill style styles design designs making make build building creation development engineering science theory history culture art arts craft industry market business analysis research study studies management systems system principles fundamentals essentials optimization optimizing processing maintenance solutions solution strategy strategies patterns profile profiles lifestyle living aesthetic vibes mood focus relaxing chill funny weird crazy celebrity star random misc stuff things level stage experience truth impact ratio comparison mishap accident varieties variety types kinds way ways future past early sustainable eco friendly minimalist outdoor indoor natural fine fun thing topic anything something whatever ten ever some days one first".split())
_BROAD_UMBRELLA_FAMILY: dict[str, str] = {k: v for pair in "pop:pop rock:rock rap:hiphop hip:hiphop hop:hiphop jazz:jazz blues:blues metal:metal punk:punk folk:folk country:country soul:soul funk:funk disco:disco techno:techno house:house trance:trance ambient:ambient trap:trap electronic:electronic edm:electronic dance:electronic classical:classical reggae:reggae club:club comedy:comedy standup:comedy stand:comedy up:comedy skit:comedy humor:comedy satire:comedy drama:drama horror:horror action:action fantasy:fantasy anime:anime animation:animation cartoon:animation gaming:gaming game:gaming games:gaming esports:gaming hero:gaming tech:tech technology:tech software:software hardware:hardware computer:tech computers:tech computing:tech programming:software coding:software code:software developer:software ai:ai web:web app:software data:data gardening:gardening garden:gardening plants:plants plant:plants cooking:cooking cook:cooking food:food baking:baking dining:food snack:food snacks:food drink:drink drinks:drink coffee:coffee tea:tea kitchen:cooking recipe:cooking recipes:cooking fitness:fitness workout:fitness health:health wellness:health sports:sports sport:sports fishing:fishing hunting:hunting camping:camping travel:travel fashion:fashion beauty:beauty makeup:beauty shopping:shopping cars:cars car:cars auto:cars automotive:cars finance:finance investing:finance money:finance economy:finance stocks:finance stock:finance crypto:crypto consumer:finance politics:politics political:politics law:law crime:crime police:police military:military war:war education:education learning:education math:math physics:physics chemistry:chemistry biology:biology nature:nature animals:animals space:space photography:photography writing:writing reading:reading books:books painting:painting drawing:drawing pottery:pottery woodworking:woodworking electronics:electronics mechanics:mechanics architecture:architecture aerospace:aerospace farm:farm equipment:equipment entertainment:entertainment scam:scam vinyl:vinyl grilling:cooking bread:bread meat:meat spice:spice".split() for k, v in [pair.split(":")]}
_BROAD_ERA_FAMILIES = frozenset("pop rock hiphop jazz blues metal punk folk country soul funk disco techno house trance ambient trap electronic classical reggae club comedy drama horror action fantasy anime animation gaming fashion cars".split())
_BROAD_ERA_TOKEN_RE = re.compile(r"^(\d{2}s|(19|20)\d{2}s?)$")
_BROAD_DECADE_RE = re.compile(r"^(\d0s|(19|20)\d0s)$")
_BROAD_HIST_YEAR_RE = re.compile(r"^(19\d{2}|20[0-2]\d)$")
_BROAD_FORMAT_TOKEN_RE = re.compile(r"^\d+(k|p|fps|hz)$")
_BROAD_CJK_RE = re.compile(r"[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]")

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
    "kpop": ["kpop", "k-pop", "bts", "blackpink"], "creepypasta": ["creepypasta", "backrooms", "scp foundation"],
    "gossip": ["gossip", "celebrity gossip", "shade room"], "drama": ["drama", "youtube drama", "streamer drama"],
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


def is_broad_or_noisy_topic(phrase: str) -> bool:
    """True when `phrase` is a bare umbrella/format label or single-song/clip/academic artifact."""
    norm = re.sub(r"(\d{2})['\u2019]s\b", r"\1s", normalize_phrase(phrase))
    if not norm or _NOISY_ARTIFACT_TOPIC_RE.search(norm):
        return True
    if any(norm == a or norm.endswith(" " + a) for a in _NOISY_ARTIFACT_ALLOWLIST) or re.search(r"\bhigh[-\s]performance\s+computing\b", norm):
        return False
    if _NOISY_ACADEMIC_SUFFIX_RE.search(norm):
        return True
    if _BROAD_CJK_RE.search(norm) and len(re.sub(r"\s+", "", norm)) >= 2:
        return False
    raw_tokens = re.findall(r"[^\W_]+", norm, re.UNICODE)
    if not raw_tokens:
        return True
    has_era = any(_BROAD_DECADE_RE.match(t) or _BROAD_HIST_YEAR_RE.match(t) for t in raw_tokens)
    has_era_media = any(t in _BROAD_ERA_MEDIA_WORDS for t in raw_tokens)
    families: set[str] = set()
    specific = 0
    for tok in raw_tokens:
        if tok.isdigit() or _BROAD_ERA_TOKEN_RE.match(tok) or tok in _BROAD_FORMAT_WORDS or tok in _BROAD_GENERIC_MODS or _BROAD_FORMAT_TOKEN_RE.match(tok):
            continue
        fam = _BROAD_UMBRELLA_FAMILY.get(tok)
        if fam:
            families.add(fam)
        elif len(tok) > 1:
            specific += 1
    if specific >= 1 or (has_era and (has_era_media or any(f in _BROAD_ERA_FAMILIES for f in families))):
        return False
    return len(families) < 2


def _channel_key(video_meta: dict) -> str:
    for prefix, field in (("id:", "channelId"), ("name:", "channelName")):
        raw = video_meta.get(field)
        key = normalize_phrase(raw) if isinstance(raw, str) and raw.strip() else ""
        if key and not (field == "channelName" and key in _PLACEHOLDER_CHANNEL_NAMES):
            return prefix + key
    return ""


def _add_channel_cooccurrence_edges(adj: dict[str, dict[str, float]], counts: dict[str, int], weights: dict[str, dict[str, float]]) -> None:
    for ch_key, tw in weights.items():
        if counts.get(ch_key, 0) < 2 or len(tw) < 2:
            continue
        capped = sorted(tw.items(), key=lambda kv: (-kv[1], kv[0]))[:CHANNEL_COOCCURRENCE_CAP]
        for i, (a, wa) in enumerate(capped):
            for b, wb in capped[i + 1:]:
                ew = 0.6 * min(wa, wb)
                if ew > 0:
                    adj[a][b] += ew
                    adj[b][a] += ew


def _add_token_overlap_edges(adj: dict[str, dict[str, float]], all_topics: set[str]) -> None:
    by_token: dict[str, list[str]] = defaultdict(list)
    for topic in all_topics:
        for tok in tokenize_topic(topic):
            if tok in BRIDGE_STOP_TOKENS or _BROAD_FORMAT_TOKEN_RE.match(tok) or ("-" in tok and all(p in BRIDGE_STOP_TOKENS or p in STOPWORDS or _BROAD_FORMAT_TOKEN_RE.match(p) for p in tok.split("-") if p)):
                continue
            by_token[tok].append(topic)
    for members in by_token.values():
        if 2 <= len(members) <= 25:
            ew = 0.35 / math.sqrt(len(members))
            for i, a in enumerate(members):
                for b in members[i + 1:]:
                    adj[a][b] += ew
                    adj[b][a] += ew


def _build_rating_graph(ratings: dict, mined: dict, signals: dict, rejected_facets: dict, now: float):
    adj: dict[str, dict[str, float]] = defaultdict(lambda: defaultdict(float))
    topic_likes: dict[str, float] = defaultdict(float)
    topic_like_count: dict[str, int] = defaultdict(int)
    topic_dislikes: dict[str, float] = defaultdict(float)
    ch_counts: dict[str, int] = defaultdict(int)
    ch_weights: dict[str, dict[str, float]] = defaultdict(lambda: defaultdict(float))
    for vid, rec in ratings.items():
        if not isinstance(rec, dict) or rec.get("r", 0) not in (5, -5):
            continue
        topics = _video_topic_labels(rec, mined.get(vid), rejected_facets)
        if not topics:
            continue
        if rec["r"] == 5:
            w = _decayed_like_weight(rec.get("t"), now)
            ch_key = _channel_key(_video_meta(rec))
            if ch_key:
                ch_counts[ch_key] += 1
            for t in topics:
                topic_likes[t] += w
                topic_like_count[t] += 1
                if ch_key:
                    ch_weights[ch_key][t] += w
            for i, a in enumerate(topics):
                for b in topics[i + 1:]:
                    adj[a][b] += w
                    adj[b][a] += w
        else:
            for t in topics:
                topic_dislikes[t] += 1.0
    # Single unengaged likes get 0.6x; >=2 likes or >=1 like plus play/open get 2.0x.
    seed_weights = {
        t: tw * (2.0 if (topic_like_count[t] >= 2 or (topic_like_count[t] >= 1 and sum(_signal_counts(signals.get(t) or {})[1:]) >= 1)) else 0.6)
        for t, tw in topic_likes.items()
    }
    _add_channel_cooccurrence_edges(adj, ch_counts, ch_weights)
    return adj, seed_weights, topic_likes, topic_dislikes, topic_like_count


def _run_ppr(all_topics: set[str], adj: dict[str, dict[str, float]], seed_weights: dict[str, float]) -> dict[str, float]:
    total_seed = sum(max(0.0, seed_weights.get(t, 0.0)) for t in all_topics)
    if total_seed <= 0 and all_topics:
        p0 = {t: 1.0 / len(all_topics) for t in all_topics}
    else:
        p0 = {t: max(0.0, seed_weights.get(t, 0.0)) / max(1e-9, total_seed) for t in all_topics}
    ppr = dict(p0)
    for _ in range(PPR_ITERATIONS):
        nxt = {t: PPR_RESTART_ALPHA * p0.get(t, 0.0) for t in all_topics}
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
    return ppr


def _video_meta(rec: dict) -> dict:
    """Return the video metadata dict `rec["v"]`, or `{}` when absent/malformed."""
    meta = rec.get("v")
    return meta if isinstance(meta, dict) else {}


AUDIT_MATCH_MARKERS = frozenset({"all-caps", "punctuation", "viral-spam", "vintage", "liked-channel", "user-liked", "user-disliked"})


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
    mined_topics = mined_entry.get("topics") if isinstance(mined_entry, dict) else None
    cleared = isinstance(mined_topics, list) and not mined_topics and _as_int(mined_entry.get("t")) > _as_int(rec.get("t"))
    matched = video_meta.get("matchedTopics")
    if isinstance(matched, list) and not cleared:
        for mt in matched:
            if not isinstance(mt, str):
                continue
            norm_mt = normalize_phrase(mt)
            if norm_mt and not norm_mt.startswith("disliked:") and norm_mt not in AUDIT_MATCH_MARKERS:
                raw_labels.append(norm_mt)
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
        if norm_p and (not excluded_norm or norm_p != excluded_norm):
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
    for w in unprotected:
        if w in FACET_ASSOCIATION_GRAPH:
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
    """Build the co-like / signal association graph, run PPR + Beta-Bernoulli Thompson sampling."""
    now = now_ms if now_ms is not None else time.time() * 1000.0
    doc = doc if isinstance(doc, dict) else {}
    ratings = doc.get("ratings") if isinstance(doc.get("ratings"), dict) else {}
    mined = doc.get("mined") if isinstance(doc.get("mined"), dict) else {}
    rejected_facets = doc.get("rejectedFacets") if isinstance(doc.get("rejectedFacets"), dict) else {}
    signals = _merged_topic_signals(doc)

    adj, seed_weights, topic_likes, topic_dislikes, topic_like_count = _build_rating_graph(ratings, mined, signals, rejected_facets, now)
    all_topics = {normalize_phrase(t) for t in (set(seed_weights) | set(signals) | set(adj)) if t and not is_rejected_by_facets(t, rejected_facets) and not is_broad_or_noisy_topic(t)}
    all_topics.discard("")
    _add_token_overlap_edges(adj, all_topics)
    ppr = _run_ppr(all_topics, adj, seed_weights)

    rng = random.Random(42) if deterministic else random
    ranked, explore_frontier = [], []
    for topic in sorted(all_topics):
        imp, play, open_c = _signal_counts(signals.get(topic) or {})
        likes, dislikes = topic_likes.get(topic, 0.0), topic_dislikes.get(topic, 0.0)
        if likes < 0.5 and imp >= FRONTIER_MAX_IMPRESSIONS and play == 0 and open_c == 0:
            continue
        unengaged_imp = max(0, imp - play - open_c)
        like_cnt = int(topic_like_count.get(topic, 0))
        corroborated = like_cnt >= 2 or play >= 2 or (like_cnt >= 1 and (play >= 1 or open_c >= 1))
        alpha_post = 1.0 + (2.0 if corroborated else 0.75) * likes + 1.2 * play + 0.5 * open_c
        beta_post = 1.0 + 0.15 * unengaged_imp + 3.0 * dislikes
        mean_post = alpha_post / (alpha_post + beta_post)
        ts_draw = mean_post if deterministic else rng.betavariate(alpha_post, beta_post)
        ppr_score = ppr.get(topic, 0.0)
        combined = 0.55 * ts_draw + 0.45 * min(1.0, ppr_score * 15.0)
        item = {
            "topic": topic, "score": round(combined, 4), "ppr": round(ppr_score, 5),
            "posteriorMean": round(mean_post, 4), "likes": round(likes, 3),
            "likeCount": like_cnt, "corroborated": bool(corroborated),
            "plays": int(play), "impressions": int(imp),
            "role": "core" if corroborated else ("explore" if imp == 0 and likes < 0.5 else "adjacent"),
        }
        ranked.append(item)
        if imp < FRONTIER_MAX_IMPRESSIONS and ppr_score > 0 and likes < 0.5:
            explore_frontier.append(item)

    ranked.sort(key=lambda row: (-row["score"], row["topic"]))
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
    if isinstance(views, (int, float)):
        finite_views = _finite_float(views)
        if finite_views is not None:
            views_list.append(finite_views)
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

WG_MUSIC_GENRE_RE = re.compile(r"\b(hip hop|rap|boom bap|lo-fi|lofi|jazz|bebop|soul|funk|r&b|neo-soul|electronic|synthwave|house|techno|ambient|downtempo|drum and bass|jungle|breakbeat|idm|dubstep|garage|trance|disco|rock|indie|post-punk|shoegaze|metal|punk|grunge|math rock|midwest emo|folk|acoustic|bluegrass|country|americana|classical|piano|orchestral|cello|violin|soundtrack|ost|score|reggae|dub|ska|afrobeat|bossa nova|samba|salsa|cumbia|flamenco|city pop|k-pop|j-pop|vaporwave|chillwave|phonk|beats|instrumental|tiny desk|kexp|boiler room|colorsxstudios|mahogany session|audiotree)\b", re.I)
WG_NON_MUSIC_PREFIX_RE = re.compile(r"(?:^(?:how to|why |what |when |where |who |if you |review|unboxing|tutorial|lecture|course|podcast|interview|debate|explained|documentary|history of|building |making |fixing |restoring |testing |i tried|i built|i bought|my |day in the life|vlog|easy ))|(?:\b(?:recipe|cooking|baking|gardening|woodworking|welding|machining|3d print|arduino|raspberry pi|linux|programming|coding|python|rust|javascript|workout|exercise|stretching|yoga|meditation|news|politics|economy|stock market|stocks?\b|crypto|gameplay|walkthrough|speedrun|let's play|patch notes|tier list|diy\b|dupe\b|pottery|ceramic|brisket|sandwich|seitan|vegan|bbq|charcuterie|meat curing|server|supermicro|gpu|nvidia|mobilization|military|war analysis|standup|comedy|norm macdonald)\b)", re.I)
WG_MUSIC_TITLE_HINT_RE = re.compile(r"\b(official (music )?video|official audio|lyric video|visualizer|audio|full album|live at|live session|tiny desk|kexp|colors show|in the studio|boiler room|remix|bootleg|flip|edit|vip mix|prod\.?\s*by|feat\.?|ft\.?)\b", re.I)
WG_DJ_MIX_RE = re.compile(r"\b(full set|dj set|live set|mixtape|megamix|continuous mix|hour mix|1 hour|2 hours|3 hours|boiler room|hor berlin|hör berlin|cercle|lot radio|nts radio|rinse fm|essential mix|tracklist|compilation|best of|non-stop|24/7|radio stream|study beats|sleep music|relaxing music)\b", re.I)
WG_TITLE_JUNK_RE = re.compile(r"\s*[\(\[](?:official\s*(?:music\s*)?(?:video|audio|lyric\s*video|visualizer)|lyrics?|audio|hd|hq|4k|remastered.*?|visualiser|explicit|clean|prod\.?.*?)[\)\]]", re.I)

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
        "videoId": video_id, "rating": rating, "ratedAt": rated_at,
        "isMusic": is_music, "isDjMix": is_dj_mix, "artist": artist,
        "artistKey": normalize_artist_key(artist), "title": clean_title or raw_title,
        "rawTitle": raw_title, "channelName": channel_name,
        "channelId": video_meta.get("channelId") or "", "duration": duration,
        "isTopicChannel": is_topic_channel,
        "thumbnailUrl": video_meta.get("thumbnailUrl") or f"https://i.ytimg.com/vi/{video_id}/hqdefault.jpg",
        "topics": string_topics, "reason": reason,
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
        reclassified_out = include_unliked and since_ms > 0 and mined_t > since_ms and item["rating"] > 0 and not item["isMusic"]
        if (item["isMusic"] and item["rating"] > 0) or (include_unliked and item["rating"] <= 0) or reclassified_out:
            items.append(item)

    items.sort(key=lambda it: it["ratedAt"])
    return {"items": items, "cursor": cursor, "count": len(items)}
