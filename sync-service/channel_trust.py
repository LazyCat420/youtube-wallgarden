"""Channel Web-of-Trust graph and high-signal supply discovery for Wallgarden.

Builds a per-subject trusted-channel graph from real human endorsement signals:
1. Seed trusted channels (user's liked & subscribed channels, excluding promo badges).
2. YouTube channel join-year longevity (/about -> "Joined ... YYYY").
3. YouTube RSS description cross-channel mentions (@handle, channel/UC...) +
   Featured Channels from channel ytInitialData.
4. Hacker News Algolia YouTube stories (points > 30) for tech/science/graphics/AI.
5. Passive/circuit-broken Reddit YouTube link extractor (no burst crawling).

Cached in MongoDB (`wallgarden.trusted_channels`, 7-day TTL) so browser tabs
get sub-10ms trust lookups without CORS or startup latency.
"""

from __future__ import annotations

import json
import os
import re
import threading
import time
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from datetime import datetime, timezone

from signal_merge import _as_epoch_ms

DB_NAME = os.environ.get("WALLGARDEN_MONGO_DB", "wallgarden")
COLLECTION = "trusted_channels"
TRUST_TTL_MS = 7 * 86_400_000
HTTP_TIMEOUT_S = 6
MAX_SEED_CRAWL = 8
MAX_HN_QUERIES = 4
REDDIT_CIRCUIT_BREAKER_MS = 30 * 60_000

_USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
_PROMO_BADGE_RE = re.compile(
    r"[•·]|\bS\d+\s*E\d+\b|^(?:HBO Max|STARZ|Showtime|Paramount\+|Fox Nation|Peacock|Drama|Comedy|Documentary)\b",
    re.IGNORECASE,
)
_JOINED_YEAR_RE = re.compile(r"Joined\s+[A-Z][a-z]{2}\s+\d{1,2},\s*(\d{4})")
_YOUTUBE_HANDLE_OR_ID_RE = re.compile(r"youtube\.com/(@[A-Za-z0-9_.-]{2,40}|channel/(UC[A-Za-z0-9_-]{20,}))", re.IGNORECASE)
_YOUTUBE_VIDEO_ID_RE = re.compile(r"(?:youtube\.com/watch\?v=|youtu\.be/)([A-Za-z0-9_-]{11})")
_CLIP_FARM_RE = re.compile(r"\b(?:clips?|highlights?|shorts?|reactions?|podcast clips?)\s*$", re.IGNORECASE)
_FACELESS_SLOP_NAME_RE = re.compile(r"\b(?:nutshell|insight|solutions|nutrition|addiction|untold|predictive)\b", re.IGNORECASE)
_TECH_HN_HINT_RE = re.compile(
    r"\b(rust|linux|unix|gpu|vulkan|shader|graphics|rendering|webgl|llm|ai|semiconductor|chip|cpu|compiler|kernel|programming|software|database|hardware|retro computing|security|math|physics|engineering)\b",
    re.IGNORECASE,
)

_client = None
_client_lock = threading.Lock()
_reddit_backoff_until_ms = 0


def _get_collection():
    global _client
    with _client_lock:
        if _client is None:
            from pymongo import MongoClient

            uri = os.environ.get("MONGO_URI")
            if not uri:
                raise RuntimeError("MONGO_URI is required for trusted_channels")
            _client = MongoClient(uri, serverSelectionTimeoutMS=5000)
        return _client[DB_NAME][COLLECTION]


def normalize_channel_name(name: str) -> str:
    return re.sub(r"\s+", " ", str(name or "").strip().lower())


def is_promo_badge_channel(name: str) -> bool:
    clean = str(name or "").strip()
    return not clean or bool(_PROMO_BADGE_RE.search(clean))


def is_blocked_channel(channel_id: str, channel_name: str, blocked_map: dict | None) -> bool:
    if not isinstance(blocked_map, dict) or not blocked_map:
        return False
    cid = str(channel_id or "").strip()
    cname = normalize_channel_name(channel_name)
    for key, rec in blocked_map.items():
        if not isinstance(rec, dict) or rec.get("blocked") is False:
            continue
        rid = str(rec.get("id") or "").strip()
        rname = normalize_channel_name(rec.get("name") or key)
        if cid and (cid == rid or cid == key):
            return True
        if cname and rname and (cname == rname or cname.startswith(rname + " and ")):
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
    ns = {
        "atom": "http://www.w3.org/2005/Atom",
        "yt": "http://www.youtube.com/xml/schemas/2015",
        "media": "http://search.yahoo.com/mrss/",
    }
    feed_title = (root.findtext("atom:title", default="", namespaces=ns) or channel_name or "").strip()
    out: list[dict] = []
    for entry in root.findall("atom:entry", ns)[:limit]:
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
        out.append({
            "id": vid,
            "title": title,
            "channelId": channel_id,
            "channelName": feed_title or channel_name,
            "published": pub_ms,
            "description": desc[:240],
        })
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
        url = str(hit.get("url") or "")
        m = _YOUTUBE_VIDEO_ID_RE.search(url)
        if not m:
            continue
        vid = m.group(1)
        if vid in seen:
            continue
        seen.add(vid)
        created_i = hit.get("created_at_i")
        pub_ms = int(created_i) * 1000 if isinstance(created_i, (int, float)) else None
        out.append({
            "id": vid,
            "title": str(hit.get("title") or "").strip(),
            "points": points,
            "published": pub_ms,
            "provenance": f"HN {points}pts",
        })
    return out


def extract_reddit_youtube_channels(posts: list[dict], min_score: int = 10) -> list[dict]:
    """Pure passive parser for Reddit post dicts/RSS entries carrying YouTube links."""
    out: list[dict] = []
    seen: set[str] = set()
    for post in posts or []:
        if not isinstance(post, dict):
            continue
        score = int(post.get("score") or min_score)
        if score < min_score:
            continue
        blob = f"{post.get('url', '')} {post.get('content', '')}"
        for m in _YOUTUBE_VIDEO_ID_RE.finditer(blob):
            vid = m.group(1)
            if vid in seen:
                continue
            seen.add(vid)
            out.append({
                "id": vid,
                "title": str(post.get("title") or "").strip(),
                "subreddit": str(post.get("subreddit") or "").strip(),
                "score": score,
            })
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


def seed_trusted_channels(doc: dict) -> dict[str, dict]:
    """Extract clean liked seed channels from the global Wallgarden sync doc."""
    ratings = doc.get("ratings") if isinstance(doc.get("ratings"), dict) else {}
    mined = doc.get("mined") if isinstance(doc.get("mined"), dict) else {}
    blocked = doc.get("blocked_channels") if isinstance(doc.get("blocked_channels"), dict) else {}

    by_key: dict[str, dict] = {}
    for vid, rec in ratings.items():
        if not isinstance(rec, dict) or rec.get("r") != 5:
            continue
        v = rec.get("v") if isinstance(rec.get("v"), dict) else {}
        cid = str(v.get("channelId") or "").strip()
        cname = str(v.get("channelName") or "").strip()
        if is_promo_badge_channel(cname) or is_blocked_channel(cid, cname, blocked):
            continue
        key = cid or normalize_channel_name(cname)
        if not key:
            continue
        entry = by_key.get(key)
        if not entry:
            entry = {
                "key": key,
                "channelId": cid,
                "name": cname,
                "likes": 0,
                "topics": set(),
                "tier": "seed",
                "provenance": ["Liked channel"],
                "joinedYear": None,
                "verified": False,
            }
            by_key[key] = entry
        entry["likes"] += 1
        if cid and not entry["channelId"]:
            entry["channelId"] = cid
        m_topics = (mined.get(vid) or {}).get("topics") if isinstance(mined.get(vid), dict) else []
        for t in m_topics or []:
            if isinstance(t, str) and t.strip():
                entry["topics"].add(t.strip().lower())
    return by_key


def compute_channel_trust_record(entry: dict) -> dict:
    """Compute bounded [0, 1] trustScore for one channel record."""
    tier = entry.get("tier") or "seed"
    base = {
        "seed": 0.85,
        "endorsed_1hop": 0.70,
        "community_vetted": 0.72,
        "cold_start": 0.55,
    }.get(tier, 0.50)
    likes = int(entry.get("likes") or 0)
    endorsements = int(entry.get("endorsements") or 0)
    joined_year = entry.get("joinedYear")
    endorsed = tier in ("seed", "endorsed_1hop", "community_vetted") or endorsements > 0
    score = (
        base
        + min(0.15, 0.04 * max(0, likes - 1))
        + min(0.15, 0.07 * endorsements)
        + longevity_bonus(joined_year, endorsed)
        + (0.05 if entry.get("verified") else 0.0)
    )
    name = str(entry.get("name") or "")
    if tier != "seed" and (_CLIP_FARM_RE.search(name) or _FACELESS_SLOP_NAME_RE.search(name)):
        score -= 0.35
    topics = entry.get("topics")
    topic_list = sorted(topics) if isinstance(topics, set) else list(topics or [])
    prov = list(dict.fromkeys(entry.get("provenance") or []))
    if isinstance(joined_year, int) and joined_year <= 2022:
        tag = f"Since {joined_year}"
        if tag not in prov:
            prov.append(tag)
    return {
        "key": entry["key"],
        "channelId": entry.get("channelId") or "",
        "name": name,
        "tier": tier,
        "trustScore": round(max(0.0, min(1.0, score)), 3),
        "joinedYear": joined_year,
        "verified": bool(entry.get("verified")),
        "likes": likes,
        "endorsements": endorsements,
        "topics": topic_list[:15],
        "provenance": prov[:5],
        "recentVideos": (entry.get("recentVideos") or [])[:6],
        "updatedAt": int(time.time() * 1000),
    }


def _http_get_text(url: str, timeout: int = HTTP_TIMEOUT_S) -> str:
    req = urllib.request.Request(url, headers={"User-Agent": _USER_AGENT})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read().decode("utf-8", errors="ignore")


def _fetch_hn_supply_for_topic(topic: str, limit: int = 6) -> list[dict]:
    if not _TECH_HN_HINT_RE.search(topic or ""):
        return []
    try:
        q = urllib.parse.quote(f"youtube.com {topic}")
        url = f"https://hn.algolia.com/api/v1/search?query={q}&tags=story&numericFilters=points>30&hitsPerPage={limit * 2}"
        data = json.loads(_http_get_text(url))
        return extract_hn_youtube_videos(data.get("hits") or [], min_points=30)[:limit]
    except Exception:
        return []


def refresh_trust_graph(doc: dict, topic_hints: list[str] | None = None, col=None) -> dict:
    """Refresh trusted channels from seeds, YouTube /about, RSS mentions, and featured tabs."""
    target = col if col is not None else _get_collection()
    blocked = doc.get("blocked_channels") if isinstance(doc.get("blocked_channels"), dict) else {}
    seeds = seed_trusted_channels(doc)
    now_ms = int(time.time() * 1000)

    # Sort UC seed channels by like count desc and enrich up to MAX_SEED_CRAWL per refresh.
    uc_seeds = sorted(
        [e for e in seeds.values() if e["channelId"].startswith("UC")],
        key=lambda e: (-e["likes"], e["name"]),
    )
    crawled = 0
    discovered_1hop: dict[str, dict] = {}
    for seed in uc_seeds[:MAX_SEED_CRAWL]:
        cid = seed["channelId"]
        try:
            about_html = _http_get_text(f"https://www.youtube.com/channel/{cid}/about")
            about_info = parse_channel_about_html(about_html)
            seed["joinedYear"] = about_info["joinedYear"]
            seed["verified"] = about_info["verified"]
            for feat in parse_featured_channels_html(about_html, self_channel_id=cid):
                if is_blocked_channel(feat["id"], feat["name"], blocked) or feat["id"] in seeds:
                    continue
                rec = discovered_1hop.setdefault(feat["id"], {
                    "key": feat["id"],
                    "channelId": feat["id"],
                    "name": feat["name"],
                    "likes": 0,
                    "endorsements": 0,
                    "topics": set(seed["topics"]),
                    "tier": "endorsed_1hop",
                    "provenance": [],
                    "joinedYear": None,
                    "verified": False,
                })
                rec["endorsements"] += 1
                rec["provenance"].append(f"Featured by {seed['name']}")
                rec["topics"].update(seed["topics"])
        except Exception:
            pass

        try:
            rss_xml = _http_get_text(f"https://www.youtube.com/feeds/videos.xml?channel_id={cid}")
            seed["recentVideos"] = parse_rss_videos(rss_xml, cid, seed["name"], limit=6)
            for ref in extract_description_channel_refs(rss_xml, self_channel_id=cid):
                if ref.startswith("UC") and ref not in seeds and not is_blocked_channel(ref, "", blocked):
                    rec = discovered_1hop.setdefault(ref, {
                        "key": ref,
                        "channelId": ref,
                        "name": ref,
                        "likes": 0,
                        "endorsements": 0,
                        "topics": set(seed["topics"]),
                        "tier": "endorsed_1hop",
                        "provenance": [],
                        "joinedYear": None,
                        "verified": False,
                    })
                    rec["endorsements"] += 1
                    rec["provenance"].append(f"Mentioned by {seed['name']}")
                    rec["topics"].update(seed["topics"])
        except Exception:
            pass
        crawled += 1

    records = [compute_channel_trust_record(e) for e in list(seeds.values()) + list(discovered_1hop.values())]
    from pymongo import UpdateOne

    ops = [
        UpdateOne({"key": r["key"]}, {"$set": {**r, "refreshedAt": now_ms}}, upsert=True)
        for r in records
        if r["trustScore"] >= 0.45
    ]
    if ops:
        target.bulk_write(ops, ordered=False)

    hn_topics = [t for t in (topic_hints or []) if isinstance(t, str) and _TECH_HN_HINT_RE.search(t)][:MAX_HN_QUERIES]
    hn_found = sum(len(_fetch_hn_supply_for_topic(t, limit=4)) for t in hn_topics)
    return {
        "seeds": len(seeds),
        "crawled": crawled,
        "endorsed1Hop": len(discovered_1hop),
        "stored": len(ops),
        "hnVideosProbed": hn_found,
    }


def load_cached_trust_records(doc: dict, col=None) -> list[dict]:
    """Return live cached trusted_channels merged with in-doc seed channels."""
    now_ms = int(time.time() * 1000)
    cutoff = now_ms - TRUST_TTL_MS
    by_key: dict[str, dict] = {}
    for seed in seed_trusted_channels(doc).values():
        rec = compute_channel_trust_record(seed)
        by_key[rec["key"]] = rec
    try:
        target = col if col is not None else _get_collection()
        for row in target.find({"updatedAt": {"$gte": cutoff}}, {"_id": 0}):
            key = str(row.get("key") or "")
            if key:
                by_key[key] = row
    except Exception:
        pass
    return sorted(by_key.values(), key=lambda r: (-float(r.get("trustScore") or 0), r.get("name") or ""))


def query_trusted_channels(doc: dict, topic: str = "", limit: int = 12, include_hn: bool = True, col=None) -> dict:
    """Return trusted channels and cached recent/HN supply videos matching `topic`."""
    records = load_cached_trust_records(doc, col=col)
    norm_topic = normalize_channel_name(topic)
    tokens = {w for w in re.findall(r"[a-z0-9]{3,}", norm_topic)} if norm_topic else set()

    matched: list[dict] = []
    for rec in records:
        if not tokens:
            matched.append(rec)
            continue
        blob = " ".join([rec.get("name") or ""] + list(rec.get("topics") or [])).lower()
        if norm_topic in blob or any(tok in blob for tok in tokens):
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
                "trustProvenance": ch.get("provenance") or [],
            })

    if include_hn and norm_topic:
        for hv in _fetch_hn_supply_for_topic(norm_topic, limit=4):
            if hv["id"] in seen_vids:
                continue
            seen_vids.add(hv["id"])
            videos.append({
                "id": hv["id"],
                "title": hv["title"],
                "channelId": "",
                "channelName": "Hacker News Pick",
                "published": hv.get("published"),
                "description": "",
                "trustScore": 0.78,
                "trustProvenance": [hv["provenance"]],
            })

    return {
        "topic": norm_topic,
        "channels": top_channels,
        "videos": videos[: max(1, min(limit * 2, 24))],
        "totalTrusted": len(records),
    }


def build_trust_summary(doc: dict, col=None) -> dict:
    records = load_cached_trust_records(doc, col=col)
    tiers = {"seed": 0, "endorsed_1hop": 0, "community_vetted": 0, "cold_start": 0}
    for r in records:
        t = r.get("tier") or "seed"
        tiers[t] = tiers.get(t, 0) + 1
    return {
        "totalTrusted": len(records),
        "tiers": tiers,
        "topChannels": [
            {
                "key": r["key"],
                "channelId": r.get("channelId") or "",
                "name": r.get("name") or "",
                "tier": r.get("tier") or "seed",
                "trustScore": r.get("trustScore", 0),
                "joinedYear": r.get("joinedYear"),
                "provenance": r.get("provenance") or [],
                "topics": (r.get("topics") or [])[:6],
            }
            for r in records[:40]
        ],
    }
