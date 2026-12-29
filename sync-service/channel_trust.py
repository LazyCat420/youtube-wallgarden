"""Channel Web-of-Trust graph and high-signal supply discovery for Wallgarden.

Connected graph sources:
1. Seed trusted channels from the user's liked videos and subscribed channels.
2. YouTube channel join-year longevity (/about -> "Joined ... YYYY"), Featured
   Channels, and RSS video description cross-channel mentions (UC... and
   @handle links resolved to canonical UC IDs within a bounded budget).
3. Cached Hacker News Algolia YouTube stories (points > 30) for tech/science
   topics, with real channel metadata resolved via YouTube oEmbed before
   admission.

Also provides a standalone passive Reddit YouTube link extractor helper
(`extract_reddit_youtube_channels`) with no outbound Reddit crawling.
Cached in MongoDB (`wallgarden.trusted_channels`, 7-day TTL) via the
collection injected from `main.py`.
"""

from __future__ import annotations

import json
import re
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor, wait as cf_wait
from datetime import datetime

from brain_graph import _PLACEHOLDER_CHANNEL_NAMES, _video_meta, _video_topic_labels, normalize_phrase

COLLECTION = "trusted_channels"
TRUST_TTL_MS = 7 * 86_400_000
HTTP_TIMEOUT_S = 5
MAX_REFRESH_BUDGET_S = 16.0
MAX_SEED_CRAWL = 8
MAX_HANDLE_RESOLVES = 6
MAX_HN_QUERIES = 4
HN_CACHE_TTL_MS = 30 * 60_000
HN_CACHE_MAX = 100
OEMBED_CACHE_TTL_MS = 24 * 3600_000
OEMBED_CACHE_MAX = 500
MIN_REFRESH_GAP_MS = 5 * 60_000

_USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
)
_PROMO_BADGE_RE = re.compile(
    r"\bS\d+\s*E\d+\b"
    r"|^(?:HBO Max|STARZ|Showtime|Paramount\+|Fox Nation|Peacock|Prime Video|Apple TV\+|Crunchyroll|AMC\+|MGM\+|Discovery\+|Max)(?:\s*[•·|—-]|\s*$)"
    r"|^(?:Drama|Comedy|Documentary|Action|Thriller|Horror|Sci-Fi|Animation)\s*[•·]\s*(?:S\d+|19\d\d|20\d\d|\d+\s*(?:min|hr|h|m)\b)",
    re.IGNORECASE,
)
_JOINED_YEAR_RE = re.compile(r"Joined\s+[A-Z][a-z]{2}\s+\d{1,2},\s*(\d{4})")
_YOUTUBE_HANDLE_OR_ID_RE = re.compile(
    r"youtube\.com/(@[A-Za-z0-9_.-]{2,40}|channel/(UC[A-Za-z0-9_-]{20,}))",
    re.IGNORECASE,
)
_YOUTUBE_VIDEO_ID_RE = re.compile(r"(?:youtube\.com/watch\?v=|youtu\.be/)([A-Za-z0-9_-]{11})")
_CANONICAL_UC_RE = re.compile(r'"channelId":"(UC[A-Za-z0-9_-]{20,})"')
_OG_TITLE_RE = re.compile(r'<meta\s+property="og:title"\s+content="([^"]+)"', re.IGNORECASE)
_CLIP_FARM_RE = re.compile(r"\b(?:clips?|highlights?|shorts?|reactions?|podcast clips?)\s*$", re.IGNORECASE)
_FACELESS_SLOP_NAME_RE = re.compile(r"\b(?:nutshell|insight|solutions|nutrition|addiction|untold|predictive)\b", re.IGNORECASE)
_TECH_HN_HINT_RE = re.compile(
    r"\b(rust|linux|unix|gpu|vulkan|shader|graphics|rendering|webgl|llm|ai|semiconductor|chip|cpu|compiler|kernel|programming|software|database|hardware|retro computing|security|math|physics|engineering)\b",
    re.IGNORECASE,
)
_UNICODE_TOKEN_RE = re.compile(r"[^\W_]{2,}", re.UNICODE)
_SYNTHETIC_CHANNEL_NAMES = _PLACEHOLDER_CHANNEL_NAMES | frozenset({"hacker news pick", "unknown"})

_refresh_lock = threading.Lock()
_last_refresh_ms = 0
_hn_cache: dict[str, tuple[int, list[dict]]] = {}
_oembed_cache: dict[str, tuple[int, dict | None]] = {}
_cache_lock = threading.Lock()

_NET_PARSE_ERRORS = (OSError, urllib.error.URLError, TimeoutError, ValueError, ET.ParseError, json.JSONDecodeError)


def normalize_channel_name(name: str) -> str:
    return normalize_phrase(name)


def is_promo_badge_channel(name: str) -> bool:
    clean = str(name or "").strip()
    return not clean or bool(_PROMO_BADGE_RE.search(clean))


def _iter_blocked_records(blocked_map: dict | list | None):
    if isinstance(blocked_map, dict):
        for key, rec in blocked_map.items():
            if isinstance(rec, dict):
                yield str(key), rec
    elif isinstance(blocked_map, list):
        for rec in blocked_map:
            if isinstance(rec, dict):
                yield str(rec.get("id") or rec.get("name") or ""), rec


def is_blocked_channel(channel_id: str, channel_name: str, blocked_map: dict | list | None) -> bool:
    if not blocked_map:
        return False
    cid = str(channel_id or "").strip()
    cname = normalize_channel_name(channel_name)
    for key, rec in _iter_blocked_records(blocked_map):
        if rec.get("blocked") is False or rec.get("deleted") is True:
            continue
        rid = str(rec.get("id") or "").strip()
        if not rid and key.startswith("UC"):
            rid = key
        rname = normalize_channel_name(rec.get("name") or ("" if key.startswith("UC") else key))
        if cid and rid:
            if cid == rid:
                return True
            continue
        if cid and cid == key:
            return True
        if cname and rname and cname == rname:
            return True
    return False


def parse_channel_about_html(html: str) -> dict:
    """Extract joined_year and verified hint from a YouTube /about page."""
    if not isinstance(html, str) or not html:
        return {"joinedYear": None, "verified": False}
    m = _JOINED_YEAR_RE.search(html)
    joined_year = int(m.group(1)) if m else None
    verified = '"BADGE_STYLE_TYPE_VERIFIED"' in html or '"tooltip":"Verified"' in html
    return {"joinedYear": joined_year, "verified": verified}


def parse_featured_channels_html(html: str, self_channel_id: str = "") -> list[dict]:
    """Extract featured channel {id, name} pairs from YouTube channel HTML."""
    if not isinstance(html, str) or not html:
        return []
    found: list[dict] = []
    seen: set[str] = set()
    pattern = re.compile(
        r'"(?:gridChannelRenderer|channelRenderer)":\{"channelId":"(UC[A-Za-z0-9_-]{20,})"[^}]{0,400}?"title":\{"(?:simpleText":"([^"]+)"|runs":\[\{"text":"([^"]+)")'
    )
    for m in pattern.finditer(html):
        cid = m.group(1)
        name = (m.group(2) or m.group(3) or "").strip()
        if not cid or cid == self_channel_id or cid in seen or is_promo_badge_channel(name):
            continue
        seen.add(cid)
        found.append({"id": cid, "name": name})
    return found[:25]


def extract_description_channel_refs(rss_xml: str, self_channel_id: str = "") -> list[str]:
    """Extract unique @handles and UC channel IDs linked in recent RSS video descriptions."""
    if not isinstance(rss_xml, str) or not rss_xml:
        return []
    refs: list[str] = []
    seen: set[str] = set()
    for m in _YOUTUBE_HANDLE_OR_ID_RE.finditer(rss_xml):
        raw = m.group(2) if m.group(2) else m.group(1)
        if not raw or raw == self_channel_id:
            continue
        key = raw.lower()
        if key in seen:
            continue
        seen.add(key)
        refs.append(raw)
    return refs[:20]


def parse_rss_videos(rss_xml: str, channel_id: str, channel_name: str, limit: int = 6) -> list[dict]:
    """Parse recent videos from a YouTube Atom RSS feed."""
    if not isinstance(rss_xml, str) or not rss_xml.strip():
        return []
    try:
        root = ET.fromstring(rss_xml)
    except ET.ParseError:
        return []
    ns = {"atom": "http://www.w3.org/2005/Atom", "yt": "http://www.youtube.com/xml/schemas/2015", "media": "http://search.yahoo.com/mrss/"}
    feed_title = (root.findtext("atom:title", default="", namespaces=ns) or channel_name or "").strip()
    out: list[dict] = []
    for entry in root.findall("atom:entry", ns):
        vid = (entry.findtext("yt:videoId", default="", namespaces=ns) or "").strip()
        title = (entry.findtext("atom:title", default="", namespaces=ns) or "").strip()
        pub_str = (entry.findtext("atom:published", default="", namespaces=ns) or "").strip()
        desc = (entry.findtext("media:group/media:description", default="", namespaces=ns) or "").strip()
        if not vid or not title:
            continue
        pub_ms = None
        if pub_str:
            try:
                pub_ms = int(datetime.fromisoformat(pub_str.replace("Z", "+00:00")).timestamp() * 1000)
            except ValueError:
                pub_ms = None
        out.append({"id": vid, "title": title, "channelId": channel_id, "channelName": feed_title or channel_name, "published": pub_ms, "description": desc[:240]})
        if len(out) >= limit:
            break
    return out


def extract_hn_youtube_videos(hits: list[dict], min_points: int = 30) -> list[dict]:
    """Extract high-signal YouTube videos from Hacker News Algolia story hits."""
    out: list[dict] = []
    seen: set[str] = set()
    for hit in hits or []:
        if not isinstance(hit, dict):
            continue
        points = int(hit.get("points") or 0)
        if points < min_points:
            continue
        m = _YOUTUBE_VIDEO_ID_RE.search(f"{hit.get('url') or ''} {hit.get('story_text') or ''}")
        if not m or m.group(1) in seen:
            continue
        vid = m.group(1)
        seen.add(vid)
        created_i = hit.get("created_at_i")
        pub_ms = int(created_i) * 1000 if isinstance(created_i, (int, float)) else None
        out.append({"id": vid, "title": str(hit.get("title") or "").strip(), "points": points, "published": pub_ms, "provenance": f"HN {points}pts"})
    return out


def extract_reddit_youtube_channels(posts: list[dict], min_score: int = 10) -> list[dict]:
    """Pure passive parser for Reddit post dicts/RSS entries carrying YouTube links."""
    out: list[dict] = []
    seen: set[str] = set()
    for post in posts or []:
        if not isinstance(post, dict):
            continue
        raw_score = post.get("score")
        score = min_score if raw_score is None else int(raw_score)
        if score < min_score:
            continue
        for m in _YOUTUBE_VIDEO_ID_RE.finditer(f"{post.get('url', '')} {post.get('content', '')}"):
            vid = m.group(1)
            if vid in seen:
                continue
            seen.add(vid)
            out.append({"id": vid, "title": str(post.get("title") or "").strip(), "subreddit": str(post.get("subreddit") or "").strip(), "score": score})
    return out


def longevity_bonus(joined_year: int | None, endorsed: bool) -> float:
    if not isinstance(joined_year, int):
        return 0.0
    if joined_year <= 2019:
        return 0.20
    if joined_year <= 2022:
        return 0.15
    if joined_year >= 2024 and not endorsed:
        return -0.15
    return 0.0


def _new_seed_entry(key: str, cid: str, cname: str, provenance_label: str) -> dict:
    return {
        "key": key, "channelId": cid, "name": cname, "likes": 0, "topics": set(),
        "tier": "seed", "provenance": [provenance_label], "joinedYear": None, "verified": False,
    }


def _merge_subscribed_seeds(by_key: dict[str, dict], channels: list | None, blocked: dict | list | None) -> None:
    if not isinstance(channels, list):
        return
    for ch in channels:
        if not isinstance(ch, dict):
            continue
        cid = str(ch.get("id") or ch.get("channelId") or "").strip()
        cname = str(ch.get("name") or ch.get("channelName") or "").strip()
        if normalize_channel_name(cname) in _SYNTHETIC_CHANNEL_NAMES or is_promo_badge_channel(cname) or is_blocked_channel(cid, cname, blocked):
            continue
        key = cid or normalize_channel_name(cname)
        if not key:
            continue
        entry = by_key.get(key)
        if not entry:
            by_key[key] = _new_seed_entry(key, cid, cname, "Subscribed channel")
        else:
            if cid and not entry["channelId"]:
                entry["channelId"] = cid
            if "Subscribed channel" not in entry["provenance"]:
                entry["provenance"].append("Subscribed channel")


def seed_trusted_channels(doc: dict, subscribed_channels: list | None = None) -> dict[str, dict]:
    """Extract clean liked and subscribed seed channels from the Wallgarden sync doc."""
    ratings = doc.get("ratings") if isinstance(doc.get("ratings"), dict) else {}
    mined = doc.get("mined") if isinstance(doc.get("mined"), dict) else {}
    rejected_facets = doc.get("rejectedFacets") if isinstance(doc.get("rejectedFacets"), dict) else {}
    blocked = doc.get("blocked_channels") if isinstance(doc.get("blocked_channels"), (dict, list)) else {}

    by_key: dict[str, dict] = {}
    for vid, rec in ratings.items():
        if not isinstance(rec, dict) or rec.get("r") != 5:
            continue
        v = _video_meta(rec)
        cid = str(v.get("channelId") or "").strip()
        cname = str(v.get("channelName") or "").strip()
        if normalize_channel_name(cname) in _SYNTHETIC_CHANNEL_NAMES or is_promo_badge_channel(cname) or is_blocked_channel(cid, cname, blocked):
            continue
        key = cid or normalize_channel_name(cname)
        if not key:
            continue
        entry = by_key.get(key)
        if not entry:
            entry = _new_seed_entry(key, cid, cname, "Liked channel")
            by_key[key] = entry
        entry["likes"] += 1
        if cid and not entry["channelId"]:
            entry["channelId"] = cid
        for t in _video_topic_labels(rec, mined.get(vid), rejected_facets=rejected_facets):
            if t:
                entry["topics"].add(t)

    _merge_subscribed_seeds(by_key, doc.get("channels"), blocked)
    _merge_subscribed_seeds(by_key, subscribed_channels, blocked)
    return by_key


def compute_channel_trust_record(entry: dict) -> dict:
    """Compute bounded [0, 1] trustScore for one channel record."""
    tier = entry.get("tier") or "seed"
    base = {"seed": 0.85, "endorsed_1hop": 0.70, "community_vetted": 0.72, "cold_start": 0.55}.get(tier, 0.50)
    likes, endorsements, joined_year = int(entry.get("likes") or 0), int(entry.get("endorsements") or 0), entry.get("joinedYear")
    endorsed = tier in ("seed", "endorsed_1hop", "community_vetted") or endorsements > 0
    score = (
        base + min(0.15, 0.04 * max(0, likes - 1)) + min(0.15, 0.07 * endorsements)
        + longevity_bonus(joined_year, endorsed) + (0.05 if entry.get("verified") else 0.0)
    )
    name = str(entry.get("name") or "")
    if tier != "seed" and (_CLIP_FARM_RE.search(name) or _FACELESS_SLOP_NAME_RE.search(name)):
        score -= 0.35
    topics = entry.get("topics")
    topic_list = sorted(topics) if isinstance(topics, set) else list(topics or [])
    prov = list(dict.fromkeys(entry.get("provenance") or []))
    if isinstance(joined_year, int) and joined_year <= 2022 and f"Since {joined_year}" not in prov:
        prov.append(f"Since {joined_year}")
    rec = {
        "key": entry["key"], "channelId": entry.get("channelId") or "", "name": name, "tier": tier,
        "trustScore": round(max(0.0, min(1.0, score)), 3), "joinedYear": joined_year,
        "verified": bool(entry.get("verified")), "likes": likes, "endorsements": endorsements,
        "topics": topic_list[:15], "provenance": prov[:5],
        "recentVideos": (entry.get("recentVideos") or [])[:6], "updatedAt": int(time.time() * 1000),
    }
    if entry.get("refreshedAt"):
        rec["refreshedAt"] = int(entry["refreshedAt"])
    if entry.get("refreshPartial"):
        rec["refreshPartial"] = True
    if entry.get("endorsedBy"):
        rec["endorsedBy"] = sorted(set(entry["endorsedBy"]))
    return rec


def _http_get_text(url: str, timeout: float = HTTP_TIMEOUT_S) -> str:
    req = urllib.request.Request(url, headers={"User-Agent": _USER_AGENT})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read().decode("utf-8", errors="ignore")


def _safe_http_get(url: str, timeout: float = HTTP_TIMEOUT_S) -> str | None:
    try:
        return _http_get_text(url, timeout=timeout)
    except _NET_PARSE_ERRORS:
        return None


def _budget_timeout(deadline: float | None) -> float | None:
    if deadline is None:
        return float(HTTP_TIMEOUT_S)
    rem = deadline - time.monotonic()
    return None if rem <= 0.05 else max(0.1, min(float(HTTP_TIMEOUT_S), rem))


def _run_bounded_batch(tasks: dict, deadline: float, max_workers: int = 4) -> tuple[dict, bool]:
    """Run {key: callable(timeout)} concurrently, hard-capped by wall-clock `deadline`."""
    if not tasks:
        return {}, False
    t_out = _budget_timeout(deadline)
    if t_out is None:
        return {}, True
    pool = ThreadPoolExecutor(max_workers=min(max_workers, len(tasks)))
    futures = {pool.submit(fn, t_out): key for key, fn in tasks.items()}
    rem = max(0.01, deadline - time.monotonic())
    done, pending = cf_wait(futures, timeout=rem)
    pool.shutdown(wait=False, cancel_futures=True)
    results = {}
    for fut in done:
        try:
            results[futures[fut]] = fut.result()
        except _NET_PARSE_ERRORS:
            results[futures[fut]] = None
    return results, bool(pending) or (time.monotonic() >= deadline)


def _resolve_handle_with_status(handle: str, timeout: float = HTTP_TIMEOUT_S) -> tuple[str, dict | None]:
    """Resolve a YouTube @handle, distinguishing fetch errors ('error') from confirmed absence ('missing')."""
    clean = str(handle or "").strip()
    if not clean.startswith("@"):
        return "missing", None
    html = _safe_http_get(f"https://www.youtube.com/{clean}/about", timeout=timeout)
    if html is None:
        return "error", None
    m_id = _CANONICAL_UC_RE.search(html)
    if not m_id:
        return "missing", None
    cid = m_id.group(1)
    m_title = _OG_TITLE_RE.search(html)
    name = (m_title.group(1) if m_title else clean).strip()
    about = parse_channel_about_html(html)
    return "ok", {"id": cid, "name": name, "joinedYear": about["joinedYear"], "verified": about["verified"]}


def _resolve_handle_channel(handle: str, timeout: float = HTTP_TIMEOUT_S) -> dict | None:
    """Resolve a YouTube @handle to canonical UC channelId, display name, and longevity."""
    return _resolve_handle_with_status(handle, timeout=timeout)[1]


def _resolve_youtube_video_channel(video_id: str) -> dict | None:
    """Resolve real channelName (and UC channelId if present) for a YouTube video via oEmbed."""
    now_ms = int(time.time() * 1000)
    with _cache_lock:
        cached = _oembed_cache.get(video_id)
        if cached and (now_ms - cached[0]) < OEMBED_CACHE_TTL_MS:
            return cached[1]
    result = None
    try:
        params = urllib.parse.urlencode({"url": f"https://www.youtube.com/watch?v={video_id}", "format": "json"})
        data = json.loads(_http_get_text(f"https://www.youtube.com/oembed?{params}", timeout=4))
        author_name = str(data.get("author_name") or "").strip()
        author_url = str(data.get("author_url") or "").strip()
        if author_name and not is_promo_badge_channel(author_name) and normalize_channel_name(author_name) not in _SYNTHETIC_CHANNEL_NAMES:
            cid_match = re.search(r"/channel/(UC[A-Za-z0-9_-]{20,})", author_url)
            result = {"channelName": author_name, "channelId": cid_match.group(1) if cid_match else ""}
    except _NET_PARSE_ERRORS:
        result = None
    with _cache_lock:
        if len(_oembed_cache) >= OEMBED_CACHE_MAX:
            _oembed_cache.clear()
        _oembed_cache[video_id] = (now_ms, result)
    return result


def _fetch_hn_supply_for_topic(topic: str, limit: int = 6, timeout: float = HTTP_TIMEOUT_S) -> list[dict]:
    if not _TECH_HN_HINT_RE.search(topic or ""):
        return []
    cache_key, now_ms = normalize_channel_name(topic), int(time.time() * 1000)
    with _cache_lock:
        cached = _hn_cache.get(cache_key)
        if cached and (now_ms - cached[0]) < HN_CACHE_TTL_MS:
            return cached[1][:limit]
    found: list[dict] = []
    try:
        params = urllib.parse.urlencode({"query": f"youtube {topic}", "tags": "story", "numericFilters": "points>30", "hitsPerPage": 40})
        data = json.loads(_http_get_text(f"https://hn.algolia.com/api/v1/search?{params}", timeout=timeout))
        found = extract_hn_youtube_videos(data.get("hits") or [], min_points=30)
    except _NET_PARSE_ERRORS:
        found = []
    with _cache_lock:
        if len(_hn_cache) >= HN_CACHE_MAX:
            _hn_cache.clear()
        _hn_cache[cache_key] = (now_ms, found)
    return found[:limit]


def _add_1hop_endorsement(
    discovered_1hop: dict[str, dict], cid: str, name: str, seed: dict,
    provenance_label: str, joined_year: int | None = None, verified: bool = False,
) -> None:
    rec = discovered_1hop.setdefault(cid, {
        "key": cid, "channelId": cid, "name": name, "likes": 0, "endorsements": 0,
        "topics": set(seed["topics"]), "tier": "endorsed_1hop", "provenance": [],
        "endorsedBy": set(), "joinedYear": joined_year, "verified": verified,
    })
    if name and (rec["name"] == cid or not rec["name"]):
        rec["name"] = name
    if joined_year is not None and rec["joinedYear"] is None:
        rec["joinedYear"] = joined_year
    if verified:
        rec["verified"] = True
    rec["endorsements"] += 1
    rec["provenance"].append(provenance_label)
    rec["endorsedBy"].add(seed["key"])
    rec["topics"].update(seed["topics"])


def _apply_seed_about(seed: dict, about_html: str, seeds: dict, blocked, discovered_1hop: dict) -> None:
    cid = seed["channelId"]
    about_info = parse_channel_about_html(about_html)
    seed["joinedYear"] = about_info["joinedYear"]
    seed["verified"] = about_info["verified"]
    for feat in parse_featured_channels_html(about_html, self_channel_id=cid):
        if not is_blocked_channel(feat["id"], feat["name"], blocked) and feat["id"] not in seeds:
            _add_1hop_endorsement(discovered_1hop, feat["id"], feat["name"], seed, f"Featured by {seed['name']}")


def _collect_seed_rss_and_handles(
    seed: dict, rss_xml: str, seeds: dict, blocked, discovered_1hop: dict, pending_handles: list[tuple[dict, str]],
) -> None:
    cid = seed["channelId"]
    seed["recentVideos"] = parse_rss_videos(rss_xml, cid, seed["name"], limit=6)
    for ref in extract_description_channel_refs(rss_xml, self_channel_id=cid):
        if ref.startswith("UC"):
            if ref not in seeds and not is_blocked_channel(ref, "", blocked):
                _add_1hop_endorsement(discovered_1hop, ref, ref, seed, f"Mentioned by {seed['name']}")
        elif ref.startswith("@") and len(pending_handles) < MAX_HANDLE_RESOLVES:
            pending_handles.append((seed, ref))


def _load_valid_cache_map(col, blocked, cutoff: int) -> dict[str, dict]:
    if col is None:
        return {}
    try:
        rows = col.find({"updatedAt": {"$gte": cutoff}}, {"_id": 0})
    except (OSError, RuntimeError, LookupError, TypeError, ValueError):
        return {}
    return {
        str(r["key"]): r for r in rows
        if isinstance(r, dict) and r.get("key")
        and normalize_channel_name(str(r.get("name") or "")) not in _SYNTHETIC_CHANNEL_NAMES
        and not is_blocked_channel(str(r.get("channelId") or ""), str(r.get("name") or ""), blocked)
    }


def _merge_incomplete_cached_endorsements(
    cached_by_key: dict[str, dict], seeds: dict[str, dict], discovered_1hop: dict[str, dict], incomplete_keys: set[str],
) -> list[dict]:
    preserved: list[dict] = []
    for key, row in cached_by_key.items():
        if row.get("tier") != "endorsed_1hop" or key in seeds:
            continue
        raw_by = row.get("endorsedBy")
        if not isinstance(raw_by, list) or not raw_by:
            continue
        keep_by = [s for s in raw_by if s in incomplete_keys]
        if not keep_by:
            continue
        if key in discovered_1hop:
            discovered_1hop[key]["endorsedBy"].update(keep_by)
            for s in keep_by:
                discovered_1hop[key]["topics"].update(seeds[s].get("topics") or ())
        else:
            kept = dict(row)
            kept["endorsedBy"] = sorted(set(keep_by))
            kept["topics"] = sorted({t for s in keep_by for t in (seeds[s].get("topics") or ()) if t})[:15]
            preserved.append(kept)
    return preserved


def _persist_trust_records(col, eligible: list[dict], default_refreshed_at: int) -> int:
    if col is None:
        return 0
    from pymongo import UpdateOne

    active_keys = [r["key"] for r in eligible]
    if not active_keys:
        if hasattr(col, "delete_many"):
            col.delete_many({})
        return 0
    ops = [
        UpdateOne({"key": r["key"]}, {"$set": {**r, "refreshedAt": int(r.get("refreshedAt") or default_refreshed_at)}}, upsert=True)
        for r in eligible
    ]
    col.bulk_write(ops, ordered=False)
    if hasattr(col, "delete_many"):
        col.delete_many({"key": {"$nin": active_keys}})
    return len(ops)


def _crawl_seeds_and_handles(
    seeds: dict[str, dict], uc_seeds: list[dict], blocked, cached_by_key: dict[str, dict], deadline: float, now_ms: int,
) -> tuple[dict[str, dict], set[str], int, bool, bool]:
    targets = uc_seeds[:MAX_SEED_CRAWL]
    target_keys = {s["key"] for s in targets}
    page_tasks = {}
    for seed in targets:
        cid = seed["channelId"]
        page_tasks[(cid, "about")] = lambda t, c=cid: _safe_http_get(f"https://www.youtube.com/channel/{c}/about", timeout=t)
        page_tasks[(cid, "rss")] = lambda t, c=cid: _safe_http_get(f"https://www.youtube.com/feeds/videos.xml?channel_id={c}", timeout=t)
    pages, budget_exhausted = _run_bounded_batch(page_tasks, deadline, max_workers=4)

    discovered_1hop: dict[str, dict] = {}
    pending_handles: list[tuple[dict, str]] = []
    crawled, incomplete_keys = 0, set()
    for seed in seeds.values():
        cid, prev = seed["channelId"], cached_by_key.get(seed["key"])
        prev_seed = prev if (prev and prev.get("tier") == "seed") else None
        about_html, rss_xml = pages.get((cid, "about")), pages.get((cid, "rss"))
        if about_html is not None:
            _apply_seed_about(seed, about_html, seeds, blocked, discovered_1hop)
        elif prev_seed:
            seed["joinedYear"] = prev_seed.get("joinedYear")
            seed["verified"] = bool(prev_seed.get("verified"))
        if rss_xml is not None:
            _collect_seed_rss_and_handles(seed, rss_xml, seeds, blocked, discovered_1hop, pending_handles)
        elif prev_seed and prev_seed.get("recentVideos"):
            seed["recentVideos"] = prev_seed["recentVideos"]
        if about_html is not None or rss_xml is not None:
            crawled += 1
        if about_html is not None and rss_xml is not None:
            seed["refreshedAt"] = now_ms
        else:
            incomplete_keys.add(seed["key"])
            if prev_seed and prev_seed.get("refreshedAt"):
                seed["refreshedAt"] = prev_seed["refreshedAt"]

    handle_tasks = {idx: (lambda t, r=ref: _resolve_handle_with_status(r, timeout=t)) for idx, (_, ref) in enumerate(pending_handles)}
    handle_res, h_timed_out = _run_bounded_batch(handle_tasks, deadline, max_workers=3)
    if h_timed_out:
        budget_exhausted = True
    for idx, (seed, _ref) in enumerate(pending_handles):
        status, resolved = handle_res.get(idx, ("error", None))
        if status == "error":
            incomplete_keys.add(seed["key"])
            continue
        if status != "ok" or not resolved:
            continue
        rcid, rname = resolved["id"], resolved["name"]
        if rcid != seed["channelId"] and rcid not in seeds and not is_promo_badge_channel(rname) and not is_blocked_channel(rcid, rname, blocked):
            _add_1hop_endorsement(
                discovered_1hop, rcid, rname, seed, f"Mentioned by {seed['name']}",
                joined_year=resolved["joinedYear"], verified=resolved["verified"],
            )
    target_incomplete = False
    for key in target_keys:
        if key in incomplete_keys:
            seeds[key]["refreshPartial"] = True
            target_incomplete = True
    return discovered_1hop, incomplete_keys, crawled, budget_exhausted, target_incomplete


def refresh_trust_graph(
    doc: dict,
    topic_hints: list[str] | None = None,
    subscribed_channels: list | None = None,
    col=None,
    force: bool = False,
    budget_s: float = MAX_REFRESH_BUDGET_S,
) -> dict:
    """Refresh trusted channels within a bounded wall-clock budget under the nginx proxy timeout."""
    global _last_refresh_ms
    now_ms = int(time.time() * 1000)
    if not force and not _refresh_lock.acquire(blocking=False):
        return {"skipped": True, "reason": "in_progress"}
    if force:
        _refresh_lock.acquire()
    try:
        if not force and _last_refresh_ms and (now_ms - _last_refresh_ms) < MIN_REFRESH_GAP_MS:
            return {"skipped": True, "reason": "cooldown"}
        deadline = time.monotonic() + max(0.1, float(budget_s))
        blocked = doc.get("blocked_channels") if isinstance(doc.get("blocked_channels"), (dict, list)) else {}
        seeds = seed_trusted_channels(doc, subscribed_channels=subscribed_channels)
        cached_by_key = _load_valid_cache_map(col, blocked, now_ms - TRUST_TTL_MS)
        uc_seeds = sorted(
            [e for e in seeds.values() if e["channelId"].startswith("UC")],
            key=lambda e: (-e["likes"], e["name"]),
        )
        discovered_1hop, incomplete_keys, crawled, budget_exhausted, target_incomplete = _crawl_seeds_and_handles(
            seeds, uc_seeds, blocked, cached_by_key, deadline, now_ms
        )
        preserved_1hop = _merge_incomplete_cached_endorsements(cached_by_key, seeds, discovered_1hop, incomplete_keys)
        fresh_records = [compute_channel_trust_record(e) for e in list(seeds.values()) + list(discovered_1hop.values())]
        for rec in fresh_records:
            if rec["tier"] != "seed" and not rec.get("refreshedAt"):
                rec["refreshedAt"] = now_ms
        eligible = [r for r in fresh_records if r["tier"] == "seed" or r["trustScore"] >= 0.45] + preserved_1hop
        stored = _persist_trust_records(col, eligible, 0)
        hn_topics = [t for t in (topic_hints or []) if isinstance(t, str) and _TECH_HN_HINT_RE.search(t)][:MAX_HN_QUERIES]
        hn_tasks = {t: (lambda tout, topic=t: _fetch_hn_supply_for_topic(topic, limit=4, timeout=tout)) for t in hn_topics}
        hn_res, hn_timed_out = _run_bounded_batch(hn_tasks, deadline, max_workers=2)
        hn_found = sum(len(v) for v in hn_res.values() if isinstance(v, list))
        budget_exhausted = bool(budget_exhausted or hn_timed_out or time.monotonic() >= deadline)
        partial = bool(budget_exhausted or target_incomplete)
        if not partial:
            _last_refresh_ms = now_ms
        return {
            "seeds": len(seeds), "crawled": crawled, "endorsed1Hop": len(discovered_1hop) + len(preserved_1hop),
            "stored": stored, "hnVideosProbed": hn_found, "budgetExhausted": budget_exhausted, "partial": partial,
        }
    finally:
        _refresh_lock.release()


def _merge_cached_seed_row(live_seed: dict, row: dict) -> dict:
    merged_seed = dict(live_seed)
    prov = list(live_seed.get("provenance") or [])
    for tag in (row.get("provenance") or []):
        if tag not in prov and (tag == "Subscribed channel" or str(tag).startswith(("Featured by ", "Mentioned by "))):
            prov.append(tag)
    merged_seed["provenance"] = prov
    if row.get("endorsements"):
        merged_seed["endorsements"] = int(row.get("endorsements") or 0)
    if row.get("endorsedBy"):
        merged_seed["endorsedBy"] = list(row.get("endorsedBy") or [])
    if merged_seed.get("joinedYear") is None:
        merged_seed["joinedYear"] = row.get("joinedYear")
    merged_seed["verified"] = bool(merged_seed.get("verified") or row.get("verified"))
    if row.get("recentVideos"):
        merged_seed["recentVideos"] = row["recentVideos"]
    if row.get("refreshedAt"):
        merged_seed["refreshedAt"] = row["refreshedAt"]
    if row.get("refreshPartial"):
        merged_seed["refreshPartial"] = True
    return compute_channel_trust_record(merged_seed)


def _is_preserved_subscribed_seed(row: dict) -> bool:
    return row.get("tier") == "seed" and "Subscribed channel" in (row.get("provenance") or [])


def _rebuild_preserved_subscribed_seed(row: dict) -> dict:
    return compute_channel_trust_record({
        "key": str(row["key"]), "channelId": str(row.get("channelId") or ""), "name": str(row.get("name") or ""),
        "likes": 0, "topics": [], "tier": "seed", "provenance": ["Subscribed channel"],
        "joinedYear": row.get("joinedYear"), "verified": bool(row.get("verified")),
        "recentVideos": row.get("recentVideos") or [], "refreshedAt": row.get("refreshedAt"),
        "refreshPartial": bool(row.get("refreshPartial")),
    })


def load_cached_trust_records(doc: dict, col=None, subscribed_channels: list | None = None) -> list[dict]:
    """Return live cached trusted_channels merged with in-doc seed channels."""
    now_ms = int(time.time() * 1000)
    blocked = doc.get("blocked_channels") if isinstance(doc.get("blocked_channels"), (dict, list)) else {}
    live_seeds = seed_trusted_channels(doc, subscribed_channels=subscribed_channels)
    by_key: dict[str, dict] = {k: compute_channel_trust_record(seed) for k, seed in live_seeds.items()}

    cached_by_key = _load_valid_cache_map(col, blocked, now_ms - TRUST_TTL_MS)
    if cached_by_key:
        active_seed_keys = set(live_seeds.keys())
        for key, row in cached_by_key.items():
            if key in live_seeds:
                by_key[key] = _merge_cached_seed_row(live_seeds[key], row)
            elif subscribed_channels is None and _is_preserved_subscribed_seed(row):
                active_seed_keys.add(key)
                by_key[key] = _rebuild_preserved_subscribed_seed(row)
        for key, row in cached_by_key.items():
            if key in active_seed_keys or row.get("tier") == "seed":
                continue
            endorsed_by = row.get("endorsedBy")
            if isinstance(endorsed_by, list) and endorsed_by:
                active_endorsers = [s for s in endorsed_by if s in active_seed_keys]
                if not active_endorsers:
                    continue
                peer = dict(row)
                peer["endorsedBy"] = sorted(set(active_endorsers))
                peer["topics"] = sorted({t for s in active_endorsers for t in (by_key.get(s, {}).get("topics") or []) if t})[:15]
                by_key[key] = peer
            else:
                by_key[key] = row
    return sorted(by_key.values(), key=lambda r: (-float(r.get("trustScore") or 0), r.get("name") or ""))


def _topic_tokens(text: str) -> set[str]:
    return set(_UNICODE_TOKEN_RE.findall(normalize_channel_name(text)))


def query_trusted_channels(doc: dict, topic: str = "", limit: int = 12, include_hn: bool = True, col=None) -> dict:
    """Return trusted channels and cached recent/HN supply videos matching `topic`."""
    records = load_cached_trust_records(doc, col=col)
    blocked = doc.get("blocked_channels") if isinstance(doc.get("blocked_channels"), (dict, list)) else {}
    norm_topic = normalize_channel_name(topic)
    tokens = _topic_tokens(norm_topic) if norm_topic else set()

    matched: list[dict] = []
    for rec in records:
        if not norm_topic:
            matched.append(rec)
            continue
        blob_text = " ".join([rec.get("name") or ""] + list(rec.get("topics") or []))
        norm_blob = normalize_channel_name(blob_text)
        blob_tokens = _topic_tokens(norm_blob)
        if (tokens and (tokens & blob_tokens)) or (not tokens and norm_topic in norm_blob):
            matched.append(rec)

    top_channels = matched[: max(1, min(limit, 30))]
    videos: list[dict] = []
    seen_vids: set[str] = set()
    for ch in top_channels:
        for v in (ch.get("recentVideos") or [])[:3]:
            vid = v.get("id")
            if not vid or vid in seen_vids:
                continue
            seen_vids.add(vid)
            videos.append({
                **v,
                "trustScore": ch.get("trustScore", 0.7),
                "trustTier": ch.get("tier", "seed"),
                "trustProvenance": ch.get("provenance", []),
            })

    if include_hn and norm_topic and _TECH_HN_HINT_RE.search(norm_topic):
        for hv in _fetch_hn_supply_for_topic(norm_topic, limit=4):
            if hv["id"] in seen_vids:
                continue
            resolved = _resolve_youtube_video_channel(hv["id"])
            if not resolved:
                continue
            if is_blocked_channel(resolved["channelId"], resolved["channelName"], blocked):
                continue
            seen_vids.add(hv["id"])
            videos.append({
                "id": hv["id"],
                "title": hv["title"],
                "channelId": resolved["channelId"],
                "channelName": resolved["channelName"],
                "published": hv["published"],
                "description": "",
                "trustScore": 0.78,
                "trustTier": "community_vetted",
                "trustProvenance": [hv["provenance"]],
            })

    return {
        "topic": topic,
        "channels": [{k: v for k, v in ch.items() if k != "recentVideos"} for ch in top_channels],
        "videos": videos[:20],
    }


def build_trust_summary(doc: dict, col=None) -> dict:
    """Compact summary for /sync/trust/graph consumed by the dashboard."""
    records = load_cached_trust_records(doc, col=col)
    seeds = sum(1 for r in records if r.get("tier") == "seed")
    endorsed = sum(1 for r in records if r.get("tier") == "endorsed_1hop")
    last_refreshed_at = max((int(r.get("refreshedAt") or 0) for r in records), default=0)
    uc_seeds = sorted(
        [r for r in records if r.get("tier") == "seed" and str(r.get("channelId") or "").startswith("UC")],
        key=lambda r: (-int(r.get("likes") or 0), r.get("name") or ""),
    )[:MAX_SEED_CRAWL]
    incomplete = any(r.get("refreshPartial") or not int(r.get("refreshedAt") or 0) for r in uc_seeds)
    return {
        "totalTrusted": len(records), "seeds": seeds, "endorsed1Hop": endorsed,
        "lastRefreshedAt": last_refreshed_at, "incomplete": bool(incomplete),
        "topChannels": [{k: v for k, v in r.items() if k != "recentVideos"} for r in records[:40]],
    }
