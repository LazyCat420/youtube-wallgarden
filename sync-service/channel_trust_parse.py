"""Pure HTML, RSS, Hacker News, and Reddit parsers for Channel Web-of-Trust."""

from __future__ import annotations

import json
import re
import time
import urllib.error
import urllib.parse
import xml.etree.ElementTree as ET
from datetime import datetime

from brain_graph import _PLACEHOLDER_CHANNEL_NAMES, _video_meta, _video_topic_labels, normalize_phrase

_USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
)
_RSS_HEADERS = {
    "User-Agent": "WallgardenFeedReader/1.0 (+https://github.com/LazyCat420)",
    "Accept": "application/atom+xml,application/xml;q=0.9,*/*;q=0.8",
}
_PROMO_BADGE_RE = re.compile(
    r"\bS\d+\s*E\d+\b"
    r"|^(?:HBO Max|STARZ|Showtime|Paramount\+|Fox Nation|Peacock|Prime Video|Apple TV\+|Crunchyroll|AMC\+|MGM\+|Discovery\+|Max)(?:\s*[•·|—-]|\s*$)"
    r"|^(?:Drama|Comedy|Documentary|Action|Thriller|Horror|Sci-Fi|Animation)\s*[•·]\s*(?:S\d+|19\d\d|20\d\d|\d+\s*(?:min|hr|h|m)\b)",
    re.IGNORECASE,
)
_INVISIBLE_NAME_RE = re.compile(r"[\u200B-\u200F\u2060\u3164\uFEFF\s]+")
_REAL_CHAR_RE = re.compile(r"[^\W_]", re.UNICODE)
_JOINED_YEAR_RE = re.compile(r"Joined\s+[A-Z][a-z]{2}\s+\d{1,2},\s*(\d{4})")
_YOUTUBE_HANDLE_OR_ID_RE = re.compile(
    r"youtube\.com/(@[^\s/?#\"'<>]+|channel/(UC[A-Za-z0-9_-]{20,}))",
    re.IGNORECASE,
)
_HANDLE_TRAIL_PUNCT_RE = re.compile(r"[.,;:!?)}\]]+$")
_YOUTUBE_VIDEO_ID_RE = re.compile(r"(?:youtube\.com/watch\?v=|youtu\.be/)([A-Za-z0-9_-]{11})")
_CANONICAL_LINK_RE = re.compile(
    r'<link[^>]+rel=["\']canonical["\'][^>]+href=["\']https?://(?:www\.)?youtube\.com/channel/(UC[A-Za-z0-9_-]{20,})["\']'
    r'|<link[^>]+href=["\']https?://(?:www\.)?youtube\.com/channel/(UC[A-Za-z0-9_-]{20,})["\'][^>]+rel=["\']canonical["\']',
    re.IGNORECASE,
)
_META_IDENTIFIER_RE = re.compile(
    r'<meta[^>]+itemprop=["\']identifier["\'][^>]+content=["\'](UC[A-Za-z0-9_-]{20,})["\']'
    r'|<meta[^>]+content=["\'](UC[A-Za-z0-9_-]{20,})["\'][^>]+itemprop=["\']identifier["\']',
    re.IGNORECASE,
)
_EXTERNAL_ID_RE = re.compile(r'"externalId"\s*:\s*"(UC[A-Za-z0-9_-]{20,})"')
_CANONICAL_UC_RE = re.compile(r'"channelId":"(UC[A-Za-z0-9_-]{20,})"')
_OG_TITLE_RE = re.compile(r'<meta\s+property="og:title"\s+content="([^"]+)"', re.IGNORECASE)
_FEATURED_RENDERER_RE = re.compile(r'"(?:gridChannelRenderer|channelRenderer)"\s*:\s*(?=\{)')
_CLIP_FARM_RE = re.compile(r"\b(?:clips?|highlights?|shorts?|reactions?|podcast clips?)\s*$", re.IGNORECASE)
_FACELESS_SLOP_NAME_RE = re.compile(r"\b(?:nutshell|insight|solutions|nutrition|addiction|untold|predictive)\b", re.IGNORECASE)
_SYNTHETIC_CHANNEL_NAMES = _PLACEHOLDER_CHANNEL_NAMES | frozenset({"hacker news pick", "unknown"})
_NET_PARSE_ERRORS = (OSError, urllib.error.URLError, TimeoutError, ValueError, ET.ParseError, json.JSONDecodeError)


def normalize_channel_name(name: str) -> str:
    return normalize_phrase(name)


def clean_display_channel_name(name: str, fallback_handle: str = "") -> str:
    """Return usable display name, falling back to `@handle` when a name is invisible filler."""
    raw = str(name or "").strip()
    stripped = _INVISIBLE_NAME_RE.sub("", raw)
    if len(_REAL_CHAR_RE.findall(stripped)) >= 2:
        return raw
    handle = str(fallback_handle or "").strip()
    return handle if handle.startswith("@") else ""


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


def _norm_channel_id(cid: str) -> str:
    clean = str(cid or "").strip()
    return clean.lower() if clean.startswith("@") else clean


def encode_handle_about_url(handle: str) -> str:
    """Percent-encode international YouTube @handles without double encoding."""
    clean = urllib.parse.unquote(str(handle or "").strip())
    encoded = urllib.parse.quote(clean, safe="@A-Za-z0-9_.-")
    return f"https://www.youtube.com/{encoded}/about"


def is_blocked_channel(channel_id: str, channel_name: str, blocked_map: dict | list | None) -> bool:
    if not blocked_map:
        return False
    cid = _norm_channel_id(channel_id)
    cname = normalize_channel_name(channel_name)
    for key, rec in _iter_blocked_records(blocked_map):
        if rec.get("blocked") is False or rec.get("deleted") is True:
            continue
        rid = _norm_channel_id(rec.get("id") or "")
        key_norm = _norm_channel_id(key)
        if not rid and (key.startswith("UC") or key.startswith("@")):
            rid = key_norm
        rname = normalize_channel_name(rec.get("name") or ("" if (key.startswith("UC") or key.startswith("@")) else key))
        if cid and rid:
            if cid == rid:
                return True
            continue
        if cid and cid == key_norm:
            return True
        if cname and rname and cname == rname:
            return True
    return False


def is_record_blocked(rec: dict, blocked_map: dict | list | None) -> bool:
    """Check canonical UC ID, retained @handle aliases, key, and display name against blocked_map."""
    if not blocked_map or not isinstance(rec, dict):
        return False
    cname = str(rec.get("name") or "")
    candidates: list[str] = []
    for raw in (rec.get("channelId"), rec.get("handle"), *(rec.get("aliases") or ())):
        val = str(raw or "").strip()
        if val and val not in candidates:
            candidates.append(val)
    key = str(rec.get("key") or "").strip()
    if (key.startswith("UC") or key.startswith("@")) and key not in candidates:
        candidates.append(key)
    if not candidates:
        return is_blocked_channel("", cname, blocked_map)
    return any(is_blocked_channel(cid, cname, blocked_map) for cid in candidates)


def _strip_featured_renderer_spans(html: str) -> str:
    decoder = json.JSONDecoder()
    spans: list[tuple[int, int]] = []
    for m in _FEATURED_RENDERER_RE.finditer(html):
        try:
            _, end = decoder.raw_decode(html, m.end())
            spans.append((m.start(), end))
        except json.JSONDecodeError:
            continue
    if not spans:
        return html
    parts: list[str] = []
    pos = 0
    for start, end in spans:
        if start > pos:
            parts.append(html[pos:start])
        pos = max(pos, end)
    if pos < len(html):
        parts.append(html[pos:])
    return "".join(parts)


def extract_canonical_uc_id(html: str) -> str:
    """Extract the page owner's canonical UC channel ID, avoiding featured-channel IDs."""
    if not isinstance(html, str) or not html:
        return ""
    for pattern in (_CANONICAL_LINK_RE, _META_IDENTIFIER_RE):
        m = pattern.search(html)
        if m:
            return m.group(1) or m.group(2) or ""
    m_ext = _EXTERNAL_ID_RE.search(html)
    if m_ext:
        return m_ext.group(1)
    owner_only = _strip_featured_renderer_spans(html)
    m_fb = _CANONICAL_UC_RE.search(owner_only)
    return m_fb.group(1) if m_fb else ""


def is_valid_atom_feed(rss_xml: str) -> bool:
    """Return True only when `rss_xml` parses as a valid Atom `<feed>` document."""
    if not isinstance(rss_xml, str) or not rss_xml.strip():
        return False
    try:
        root = ET.fromstring(rss_xml)
    except ET.ParseError:
        return False
    return root.tag == "feed" or root.tag.endswith("}feed")


def parse_channel_about_html(html: str) -> dict:
    """Extract joined_year and verified hint from a YouTube /about page."""
    if not isinstance(html, str) or not html:
        return {"joinedYear": None, "verified": False}
    m = _JOINED_YEAR_RE.search(html)
    joined_year = int(m.group(1)) if m else None
    verified = '"BADGE_STYLE_TYPE_VERIFIED"' in html or '"tooltip":"Verified"' in html
    return {"joinedYear": joined_year, "verified": verified}


def _extract_renderer_title(title_obj) -> str:
    if not isinstance(title_obj, dict):
        return ""
    simple = title_obj.get("simpleText")
    if isinstance(simple, str) and simple.strip():
        return simple.strip()
    runs = title_obj.get("runs")
    if isinstance(runs, list):
        return "".join(str(r.get("text") or "") for r in runs if isinstance(r, dict)).strip()
    return ""


def parse_featured_channels_html(html: str, self_channel_id: str = "") -> list[dict]:
    """Extract featured channel {id, name} pairs from YouTube channel HTML via JSON decoding."""
    if not isinstance(html, str) or not html:
        return []
    found: list[dict] = []
    seen: set[str] = set()
    decoder = json.JSONDecoder()
    for m in _FEATURED_RENDERER_RE.finditer(html):
        try:
            obj, _ = decoder.raw_decode(html, m.end())
        except json.JSONDecodeError:
            continue
        if not isinstance(obj, dict):
            continue
        cid = str(obj.get("channelId") or "").strip()
        name = _extract_renderer_title(obj.get("title"))
        if (
            not cid.startswith("UC")
            or len(cid) < 22
            or cid == self_channel_id
            or cid in seen
            or is_promo_badge_channel(name)
            or normalize_channel_name(name) in _SYNTHETIC_CHANNEL_NAMES
        ):
            continue
        seen.add(cid)
        found.append({"id": cid, "name": name})
        if len(found) >= 25:
            break
    return found


def _decode_description_handle(raw_handle: str) -> str:
    raw_seg = _HANDLE_TRAIL_PUNCT_RE.sub("", raw_handle or "")
    if not raw_seg.startswith("@") or len(raw_seg) > 365:
        return ""
    body = _HANDLE_TRAIL_PUNCT_RE.sub("", urllib.parse.unquote(raw_seg[1:])).strip()
    if not body or len(body) > 30 or not _REAL_CHAR_RE.search(body):
        return ""
    if len(body) < 3 and not any(ord(ch) > 127 for ch in body):
        return ""
    return f"@{body}"


def extract_description_channel_refs(rss_xml: str, self_channel_id: str = "") -> list[str]:
    """Extract unique @handles and UC channel IDs linked in recent RSS video descriptions."""
    if not isinstance(rss_xml, str) or not rss_xml:
        return []
    refs: list[str] = []
    seen: set[str] = set()
    for m in _YOUTUBE_HANDLE_OR_ID_RE.finditer(rss_xml):
        raw = m.group(2) if m.group(2) else _decode_description_handle(m.group(1) or "")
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
    entry = {
        "key": key, "channelId": cid, "name": cname, "likes": 0, "topics": set(),
        "tier": "seed", "provenance": [provenance_label], "joinedYear": None, "verified": False,
    }
    if cid.startswith("@"):
        entry["handle"] = cid
    return entry


def _merge_subscribed_seeds(by_key: dict[str, dict], channels: list | None, blocked: dict | list | None) -> None:
    if not isinstance(channels, list):
        return
    for ch in channels:
        if not isinstance(ch, dict):
            continue
        cid = str(ch.get("id") or ch.get("channelId") or "").strip()
        raw_name = str(ch.get("name") or ch.get("channelName") or "").strip()
        cname = clean_display_channel_name(raw_name, cid)
        if not cname or normalize_channel_name(cname) in _SYNTHETIC_CHANNEL_NAMES or is_promo_badge_channel(cname) or is_blocked_channel(cid, cname, blocked):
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
        raw_name = str(v.get("channelName") or "").strip()
        cname = clean_display_channel_name(raw_name, cid)
        if not cname or normalize_channel_name(cname) in _SYNTHETIC_CHANNEL_NAMES or is_promo_badge_channel(cname) or is_blocked_channel(cid, cname, blocked):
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


def _merge_seed_pair(dst: dict, src: dict) -> dict:
    """Merge duplicate seed entry `src` into canonical survivor `dst`."""
    dst["likes"] = int(dst.get("likes") or 0) + int(src.get("likes") or 0)
    topics = set(dst.get("topics") or ()) | set(src.get("topics") or ())
    dst["topics"] = topics if isinstance(dst.get("topics"), set) else sorted(topics)[:15]
    dst["provenance"] = list(dict.fromkeys(list(dst.get("provenance") or ()) + list(src.get("provenance") or ())))
    aliases = set(dst.get("aliases") or ()) | set(src.get("aliases") or ())
    for raw in (dst.get("handle"), src.get("handle"), dst.get("key"), src.get("key"), dst.get("channelId"), src.get("channelId")):
        val = str(raw or "").strip()
        if val.startswith(("@", "UC")) and val != dst.get("key"):
            aliases.add(val)
    if not dst.get("handle") and src.get("handle"):
        dst["handle"] = src["handle"]
    if aliases:
        dst["aliases"] = sorted(aliases)
    if dst.get("joinedYear") is None and src.get("joinedYear") is not None:
        dst["joinedYear"] = src["joinedYear"]
    dst["verified"] = bool(dst.get("verified") or src.get("verified"))
    if not dst.get("recentVideos") and src.get("recentVideos"):
        dst["recentVideos"] = src["recentVideos"]
    if not dst.get("refreshedAt") and src.get("refreshedAt"):
        dst["refreshedAt"] = src["refreshedAt"]
    return dst


def compute_channel_trust_record(entry: dict, preserve_updated_at: bool = False) -> dict:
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
    updated_at = int(entry["updatedAt"]) if (preserve_updated_at and entry.get("updatedAt")) else int(time.time() * 1000)
    rec = {
        "key": entry["key"], "channelId": entry.get("channelId") or "", "name": name, "tier": tier,
        "trustScore": round(max(0.0, min(1.0, score)), 3), "joinedYear": joined_year,
        "verified": bool(entry.get("verified")), "likes": likes, "endorsements": endorsements,
        "topics": topic_list[:15], "provenance": prov[:5],
        "recentVideos": (entry.get("recentVideos") or [])[:6], "updatedAt": updated_at,
    }
    if entry.get("handle"):
        rec["handle"] = str(entry["handle"])
    aliases = sorted({str(a).strip() for a in (entry.get("aliases") or ()) if str(a or "").strip()})
    if aliases:
        rec["aliases"] = aliases
    if entry.get("refreshedAt"):
        rec["refreshedAt"] = int(entry["refreshedAt"])
    if entry.get("refreshPartial"):
        rec["refreshPartial"] = True
    if entry.get("endorsedBy"):
        rec["endorsedBy"] = sorted(set(entry["endorsedBy"]))
    return rec


def same_cache_owner(seed: dict, prev_seed: dict | None) -> bool:
    if not prev_seed:
        return False
    cur_uc, prev_uc = str(seed.get("channelId") or ""), str(prev_seed.get("channelId") or "")
    return not (cur_uc.startswith("UC") and prev_uc.startswith("UC") and cur_uc != prev_uc)


def merge_cached_seed_row(live_seed: dict, row: dict) -> dict:
    merged_seed = dict(live_seed)
    if str(merged_seed.get("channelId") or "").startswith("@") and str(row.get("channelId") or "").startswith("UC"):
        merged_seed["handle"] = merged_seed["channelId"]
        merged_seed["channelId"] = row["channelId"]
    if row.get("handle") and not merged_seed.get("handle"):
        merged_seed["handle"] = row["handle"]
    elif str(row.get("key") or "").startswith("@") and not merged_seed.get("handle"):
        merged_seed["handle"] = str(row["key"])
    if row.get("aliases"):
        merged_seed["aliases"] = list(row["aliases"])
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


def is_preserved_subscribed_seed(row: dict) -> bool:
    return row.get("tier") == "seed" and "Subscribed channel" in (row.get("provenance") or [])


def rebuild_preserved_subscribed_seed(row: dict) -> dict:
    rec = {
        "key": str(row["key"]), "channelId": str(row.get("channelId") or ""), "name": str(row.get("name") or ""),
        "likes": 0, "topics": [], "tier": "seed", "provenance": ["Subscribed channel"],
        "joinedYear": row.get("joinedYear"), "verified": bool(row.get("verified")),
        "recentVideos": row.get("recentVideos") or [], "refreshedAt": row.get("refreshedAt"),
        "refreshPartial": bool(row.get("refreshPartial")),
    }
    if row.get("handle"):
        rec["handle"] = row["handle"]
    if row.get("aliases"):
        rec["aliases"] = list(row["aliases"])
    return compute_channel_trust_record(rec)


def dedupe_loaded_seeds_by_uc(by_key: dict[str, dict], active_seed_keys: set[str]) -> dict[str, str]:
    """Collapse handle+UC duplicates into one canonical UC seed and return alias->survivor map."""
    by_uc: dict[str, list[str]] = {}
    for k in active_seed_keys:
        cid = str((by_key.get(k) or {}).get("channelId") or "")
        if cid.startswith("UC"):
            by_uc.setdefault(cid, []).append(k)
    remap: dict[str, str] = {}
    for cid, keys in by_uc.items():
        if len(keys) < 2:
            continue
        primary = cid if cid in keys else keys[0]
        for dup in keys:
            if dup == primary:
                continue
            merged = _merge_seed_pair(dict(by_key[primary]), by_key.pop(dup))
            by_key[primary] = compute_channel_trust_record(merged, preserve_updated_at=True)
            active_seed_keys.discard(dup)
            remap[dup] = primary
    return remap


def make_blocked_alias_row(row: dict, now_ms: int, verified_at: int | None = None) -> dict | None:
    """Build a minimal persisted identity record so blocked handle/UC aliases survive refresh."""
    ids: list[str] = []
    for raw in (row.get("key"), row.get("channelId"), row.get("handle"), *(row.get("aliases") or ())):
        text = str(raw or "").strip()
        if not text or text.startswith("blocked_alias:"):
            continue
        norm = _norm_channel_id(text)
        if norm and norm not in ids:
            ids.append(norm)
    if not ids:
        return None
    primary = next((x for x in ids if x.startswith("UC")), ids[0])
    handle = next((x for x in ids if x.startswith("@")), "")
    v_ts = int(verified_at if verified_at is not None else (row.get("verifiedAt") or row.get("refreshedAt") or row.get("updatedAt") or now_ms))
    u_ts = int(verified_at if verified_at is not None else (row.get("updatedAt") or now_ms))
    return {
        "key": f"blocked_alias:{primary}",
        "tier": "blocked_alias",
        "channelId": primary if primary.startswith("UC") else "",
        "handle": handle,
        "aliases": sorted(ids),
        "name": str(row.get("name") or ""),
        "verifiedAt": v_ts,
        "updatedAt": u_ts,
    }


def record_blocked_alias(
    rec: dict, blocked_aliases: set[str], blocked_rows: dict[str, dict], now_ms: int,
    verified_at: int | None = None,
) -> None:
    """Extract normalized blocked identities once and merge into blocked_aliases and blocked_rows."""
    row = make_blocked_alias_row(rec, now_ms, verified_at=verified_at)
    if not row:
        return
    blocked_aliases.update(row["aliases"])
    cur = blocked_rows.get(row["key"])
    if not cur:
        blocked_rows[row["key"]] = row
        return
    cur["aliases"] = sorted(set(cur.get("aliases") or ()) | set(row["aliases"]))
    if not cur.get("handle") and row.get("handle"):
        cur["handle"] = row["handle"]
    if not cur.get("name") and row.get("name"):
        cur["name"] = row["name"]
    cur["verifiedAt"] = max(int(cur.get("verifiedAt") or 0), int(row.get("verifiedAt") or 0))
    cur["updatedAt"] = max(int(cur.get("updatedAt") or 0), int(row.get("updatedAt") or 0))


def active_blocked_aliases(blocked_rows: dict[str, dict], now_ms: int, revalidate_ms: int) -> set[str]:
    """Return canonical UC blocks plus inferred @handles verified within revalidate_ms."""
    active: set[str] = set()
    for row in blocked_rows.values():
        v_ts = int(row.get("verifiedAt") or row.get("updatedAt") or 0)
        is_fresh = bool(v_ts and (now_ms - v_ts) < revalidate_ms)
        for alias in (row.get("aliases") or ()):
            norm = _norm_channel_id(alias)
            if norm and (not norm.startswith("@") or is_fresh):
                active.add(norm)
    return active


def split_recheck_blocked_seeds(
    seeds: dict[str, dict], blocked_aliases: set[str], blocked_rows: dict[str, dict],
    now_ms: int, revalidate_ms: int,
) -> set[str]:
    """Suppress freshly blocked alias seeds, expire stale inferred handles, and return seed keys to revalidate."""
    if not blocked_aliases:
        return set()
    active = active_blocked_aliases(blocked_rows, now_ms, revalidate_ms)
    stale_handles = {x for x in blocked_aliases if x.startswith("@") and x not in active}
    blocked_aliases.difference_update(stale_handles)
    recheck_keys: set[str] = set()
    for key in list(seeds.keys()):
        s = seeds[key]
        ids = [_norm_channel_id(x or "") for x in (key, s.get("channelId"), s.get("handle"), *(s.get("aliases") or ())) if x]
        if any(i in blocked_aliases for i in ids):
            del seeds[key]
        elif any(i in stale_handles for i in ids):
            if str(s.get("channelId") or "").startswith("@"):
                recheck_keys.add(key)
            else:
                del seeds[key]
    return recheck_keys


def detach_handle_from_blocked_rows(blocked_rows: dict[str, dict], handle: str) -> None:
    """Detach a reassigned @handle from persisted canonical-UC blocked alias rows."""
    norm_h = _norm_channel_id(handle)
    if not norm_h.startswith("@"):
        return
    for key in list(blocked_rows.keys()):
        row = blocked_rows[key]
        aliases = [a for a in (row.get("aliases") or ()) if _norm_channel_id(a) != norm_h]
        if len(aliases) == len(row.get("aliases") or ()) and _norm_channel_id(row.get("handle") or "") != norm_h:
            continue
        row["aliases"] = aliases
        if _norm_channel_id(row.get("handle") or "") == norm_h:
            row["handle"] = next((a for a in aliases if a.startswith("@")), "")
        if not aliases:
            del blocked_rows[key]


def load_cache_state(col, blocked, cutoff: int, now_ms: int = 0) -> tuple[dict[str, dict], set[str], dict[str, dict]]:
    if col is None:
        return {}, set(), {}
    try:
        rows = col.find({"$or": [{"updatedAt": {"$gte": cutoff}}, {"tier": "blocked_alias"}]}, {"_id": 0})
    except (OSError, RuntimeError, LookupError, TypeError, ValueError):
        return {}, set(), {}
    valid: dict[str, dict] = {}
    blocked_aliases: set[str] = set()
    blocked_rows: dict[str, dict] = {}
    ts = int(now_ms or time.time() * 1000)
    for r in rows:
        if not isinstance(r, dict) or not r.get("key"):
            continue
        is_alias_doc = r.get("tier") == "blocked_alias"
        if not is_alias_doc and int(r.get("updatedAt") or 0) < cutoff:
            continue
        if is_record_blocked(r, blocked):
            record_blocked_alias(r, blocked_aliases, blocked_rows, ts)
            continue
        if is_alias_doc:
            continue
        if normalize_channel_name(str(r.get("name") or "")) not in _SYNTHETIC_CHANNEL_NAMES:
            valid[str(r["key"])] = r
    return valid, blocked_aliases, blocked_rows


def filter_blocked_alias_seeds(seeds: dict[str, dict], blocked_aliases: set[str]) -> None:
    if not blocked_aliases:
        return
    for key in list(seeds.keys()):
        s = seeds[key]
        ids = (key, s.get("channelId"), s.get("handle"), *(s.get("aliases") or ()))
        if any(_norm_channel_id(x or "") in blocked_aliases for x in ids if x):
            del seeds[key]


def index_cached_seed_aliases(cached_by_key: dict[str, dict]) -> dict[str, dict]:
    by_alias: dict[str, dict] = {}
    for row in cached_by_key.values():
        if row.get("tier") != "seed":
            continue
        raw_key = str(row.get("key") or "")
        candidates = (
            row.get("channelId"),
            row.get("handle"),
            raw_key if raw_key.startswith(("UC", "@")) else "",
            *(row.get("aliases") or ()),
        )
        for alias in candidates:
            norm_a = _norm_channel_id(alias or "")
            if norm_a and norm_a not in by_alias:
                by_alias[norm_a] = row
    return by_alias


def lookup_cached_seed(
    seed: dict, cached_by_key: dict[str, dict], cached_by_alias: dict[str, dict], *, seeds_only: bool = True,
) -> dict | None:
    row = cached_by_key.get(seed["key"]) or cached_by_alias.get(_norm_channel_id(seed["key"]))
    if not row and seed.get("channelId"):
        row = cached_by_key.get(str(seed["channelId"])) or cached_by_alias.get(_norm_channel_id(seed["channelId"]))
    if not row:
        return None
    return row if (not seeds_only or row.get("tier") == "seed") else None


def attach_cached_peers(
    cached_by_key: dict[str, dict], by_key: dict[str, dict], active_seed_keys: set[str], remap: dict[str, str],
) -> None:
    active_cids = {str(by_key[k].get("channelId") or "") for k in active_seed_keys if k in by_key}
    active_cids.discard("")
    for key, row in cached_by_key.items():
        row_cid = str(row.get("channelId") or "")
        if key in active_seed_keys or key in remap or row.get("tier") == "seed" or (row_cid and row_cid in active_cids):
            continue
        endorsed_by = row.get("endorsedBy")
        if isinstance(endorsed_by, list) and endorsed_by:
            active_endorsers = sorted({remap.get(s, s) for s in endorsed_by if remap.get(s, s) in active_seed_keys})
            if not active_endorsers:
                continue
            peer = dict(row)
            peer["endorsedBy"] = active_endorsers
            peer["endorsements"] = len(active_endorsers)
            peer["topics"] = sorted({t for s in active_endorsers for t in (by_key.get(s, {}).get("topics") or []) if t})[:15]
            by_key[key] = compute_channel_trust_record(peer, preserve_updated_at=True)
        else:
            by_key[key] = row
