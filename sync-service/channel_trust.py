"""Channel Web-of-Trust graph and high-signal supply discovery for Wallgarden.

Connected graph sources:
1. Seed trusted channels from the user's liked videos and subscribed channels.
2. YouTube channel join-year longevity (/about -> "Joined ... YYYY"), Featured
   Channels, and RSS video description cross-channel mentions (UC... and
   @handle links resolved to canonical UC IDs within a bounded budget).
3. Cached Hacker News Algolia YouTube stories (points > 30) for tech/science
   topics, with real channel metadata resolved via YouTube oEmbed before
   admission.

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
from concurrent.futures import ThreadPoolExecutor, wait as cf_wait

from channel_trust_parse import (
    _NET_PARSE_ERRORS,
    _OG_TITLE_RE,
    _RSS_HEADERS,
    _SYNTHETIC_CHANNEL_NAMES,
    _USER_AGENT,
    _merge_seed_pair,
    _norm_channel_id,
    attach_cached_peers,
    compute_channel_trust_record,
    dedupe_loaded_seeds_by_uc,
    detach_handle_from_blocked_rows,
    encode_handle_about_url,
    extract_canonical_uc_id,
    extract_description_channel_refs,
    extract_hn_youtube_videos,
    extract_reddit_youtube_channels as extract_reddit_youtube_channels,
    filter_blocked_alias_seeds,
    index_cached_seed_aliases,
    is_blocked_channel,
    is_preserved_subscribed_seed,
    is_promo_badge_channel,
    is_record_blocked,
    is_valid_atom_feed,
    load_cache_state,
    longevity_bonus as longevity_bonus,
    lookup_cached_seed,
    merge_cached_seed_row,
    normalize_channel_name,
    parse_channel_about_html,
    parse_featured_channels_html,
    parse_rss_videos,
    rebuild_preserved_subscribed_seed,
    record_blocked_alias,
    same_cache_owner,
    seed_trusted_channels,
    split_recheck_blocked_seeds,
)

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
_RSS_RETRY_DELAY_S = 0.25

_TECH_HN_HINT_RE = re.compile(
    r"\b(rust|linux|unix|gpu|vulkan|shader|graphics|rendering|webgl|llm|ai|semiconductor|chip|cpu|compiler|kernel|programming|software|database|hardware|retro computing|security|math|physics|engineering)\b",
    re.IGNORECASE,
)
_UNICODE_TOKEN_RE = re.compile(r"[^\W_]{2,}", re.UNICODE)

_refresh_lock = threading.Lock()
_last_refresh_ms = 0
_hn_cache: dict[str, tuple[int, list[dict]]] = {}
_oembed_cache: dict[str, tuple[int, dict | None]] = {}
_cache_lock = threading.Lock()


def _http_get_text(url: str, timeout: float = HTTP_TIMEOUT_S) -> str:
    headers = _RSS_HEADERS if "/feeds/videos.xml" in url else {"User-Agent": _USER_AGENT}
    req = urllib.request.Request(url, headers=headers)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read().decode("utf-8", errors="ignore")


def _safe_http_get(url: str, timeout: float = HTTP_TIMEOUT_S) -> str | None:
    try:
        return _http_get_text(url, timeout=timeout)
    except _NET_PARSE_ERRORS:
        return None


def _retry_delay_ok(deadline: float | None, timeout: float) -> float | None:
    rem = (deadline - time.monotonic()) if deadline is not None else timeout
    if rem <= _RSS_RETRY_DELAY_S + 0.4:
        return None
    time.sleep(_RSS_RETRY_DELAY_S)
    return min(timeout, max(0.2, rem - _RSS_RETRY_DELAY_S))


def _safe_http_get_rss(url: str, timeout: float = HTTP_TIMEOUT_S, deadline: float | None = None) -> tuple[str, str | None]:
    """Fetch Atom RSS, validating XML and retrying transient HTTP/transport failures once."""
    for attempt in range(2):
        try:
            body = _http_get_text(url, timeout=timeout)
            return ("ok", body) if (isinstance(body, str) and is_valid_atom_feed(body)) else ("error", None)
        except urllib.error.HTTPError as exc:
            if exc.code in (404, 410):
                return "missing", None
            if attempt == 0 and exc.code in (429, 500, 502, 503, 504):
                next_t = _retry_delay_ok(deadline, timeout)
                if next_t is not None:
                    timeout = next_t
                    continue
            return "error", None
        except (TimeoutError, urllib.error.URLError, OSError):
            if attempt == 0:
                next_t = _retry_delay_ok(deadline, timeout)
                if next_t is not None:
                    timeout = next_t
                    continue
            return "error", None
        except _NET_PARSE_ERRORS:
            return "error", None
    return "error", None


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
    html = _safe_http_get(encode_handle_about_url(clean), timeout=timeout)
    if html is None:
        return "error", None
    cid = extract_canonical_uc_id(html)
    if not cid:
        return "missing", None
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
    provenance_label: str, joined_year: int | None = None, verified: bool = False, handle: str = "",
) -> None:
    rec = discovered_1hop.setdefault(cid, {
        "key": cid, "channelId": cid, "name": name, "likes": 0, "endorsements": 0,
        "topics": set(seed["topics"]), "tier": "endorsed_1hop", "provenance": [],
        "endorsedBy": set(), "joinedYear": joined_year, "verified": verified, "aliases": set(),
    })
    if name and (rec["name"] == cid or not rec["name"]):
        rec["name"] = name
    if joined_year is not None and rec["joinedYear"] is None:
        rec["joinedYear"] = joined_year
    if verified:
        rec["verified"] = True
    if handle:
        if not rec.get("handle"):
            rec["handle"] = handle
        rec.setdefault("aliases", set()).add(handle)
    rec["endorsedBy"].add(seed["key"])
    rec["endorsements"] = len(rec["endorsedBy"])
    rec["provenance"].append(provenance_label)
    rec["topics"].update(seed["topics"])


def _seed_identity_set(seeds: dict[str, dict]) -> set[str]:
    ids: set[str] = set()
    for key, s in seeds.items():
        ids.add(_norm_channel_id(key))
        for raw in (s.get("channelId"), s.get("handle"), *(s.get("aliases") or ())):
            val = _norm_channel_id(raw or "")
            if val:
                ids.add(val)
    return ids


def _apply_seed_about(
    seed: dict, about_html: str, seed_ids: set[str], blocked, discovered_1hop: dict,
    blocked_aliases: set[str] | None = None,
) -> None:
    cid = seed["channelId"]
    b_aliases = blocked_aliases or set()
    about_info = parse_channel_about_html(about_html)
    seed["joinedYear"] = about_info["joinedYear"]
    seed["verified"] = about_info["verified"]
    for feat in parse_featured_channels_html(about_html, self_channel_id=cid):
        fid = feat["id"]
        if _norm_channel_id(fid) not in b_aliases and not is_blocked_channel(fid, feat["name"], blocked) and fid not in seed_ids:
            _add_1hop_endorsement(discovered_1hop, fid, feat["name"], seed, f"Featured by {seed['name']}")


def _collect_seed_rss_and_handles(
    seed: dict, rss_xml: str, seed_ids: set[str], blocked, discovered_1hop: dict,
    pending_handles: list[tuple[dict, str]], blocked_aliases: set[str] | None = None,
) -> None:
    cid = seed["channelId"]
    b_aliases = blocked_aliases or set()
    seed["recentVideos"] = parse_rss_videos(rss_xml, cid, seed["name"], limit=6)
    for ref in extract_description_channel_refs(rss_xml, self_channel_id=cid):
        norm_ref = _norm_channel_id(ref)
        if norm_ref in b_aliases:
            continue
        if ref.startswith("UC"):
            if ref not in seed_ids and not is_blocked_channel(ref, "", blocked):
                _add_1hop_endorsement(discovered_1hop, ref, ref, seed, f"Mentioned by {seed['name']}")
        elif ref.startswith("@") and len(pending_handles) < MAX_HANDLE_RESOLVES:
            if ref.lower() != str(seed.get("handle") or "").lower() and not is_blocked_channel(ref, "", blocked):
                pending_handles.append((seed, ref))


def _merge_incomplete_cached_endorsements(
    cached_by_key: dict[str, dict], seeds: dict[str, dict], discovered_1hop: dict[str, dict],
    incomplete_keys: set[str], reassigned_keys: set[str] | None = None,
    cache_to_live_key: dict[str, str] | None = None,
) -> list[dict]:
    seed_ids = _seed_identity_set(seeds)
    reassigned, key_map = reassigned_keys or set(), cache_to_live_key or {}
    preserved: list[dict] = []
    for key, row in cached_by_key.items():
        if row.get("tier") != "endorsed_1hop" or _norm_channel_id(key) in seed_ids or _norm_channel_id(row.get("channelId") or "") in seed_ids:
            continue
        raw_by = row.get("endorsedBy")
        if not isinstance(raw_by, list) or not raw_by:
            continue
        keep_by = sorted({
            key_map.get(s, s) for s in raw_by
            if key_map.get(s, s) in incomplete_keys and key_map.get(s, s) not in reassigned and key_map.get(s, s) in seeds
        })
        if not keep_by:
            continue
        if key in discovered_1hop:
            discovered_1hop[key]["endorsedBy"].update(keep_by)
            discovered_1hop[key]["endorsements"] = len(discovered_1hop[key]["endorsedBy"])
            for s in keep_by:
                discovered_1hop[key]["topics"].update(seeds[s].get("topics") or ())
        else:
            kept = dict(row)
            kept["endorsedBy"] = keep_by
            kept["endorsements"] = len(keep_by)
            kept["topics"] = sorted({t for s in keep_by for t in (seeds[s].get("topics") or ()) if t})[:15]
            preserved.append(compute_channel_trust_record(kept, preserve_updated_at=True))
    return preserved


def _persist_trust_records(
    col, eligible: list[dict], default_refreshed_at: int, extra_docs: list[dict] | None = None,
) -> int:
    if col is None:
        return 0
    from pymongo import ReplaceOne

    extras = list(extra_docs or ())
    active_keys = [r["key"] for r in eligible] + [r["key"] for r in extras]
    if not active_keys:
        if hasattr(col, "delete_many"):
            col.delete_many({})
        return 0
    ops = [
        ReplaceOne({"key": r["key"]}, {**r, "refreshedAt": int(r.get("refreshedAt") or default_refreshed_at)}, upsert=True)
        for r in eligible
    ] + [ReplaceOne({"key": r["key"]}, dict(r), upsert=True) for r in extras]
    col.bulk_write(ops, ordered=False)
    if hasattr(col, "delete_many"):
        col.delete_many({"key": {"$nin": active_keys}})
    return len(eligible)


def _is_crawlable_seed_record(rec: dict) -> bool:
    cid = str(rec.get("channelId") or "")
    key = str(rec.get("key") or "")
    return cid.startswith(("UC", "@")) or key.startswith("@")


def _select_crawl_targets(records: list[dict]) -> list[dict]:
    crawlable = [r for r in records if _is_crawlable_seed_record(r)]
    return sorted(crawlable, key=lambda r: (-int(r.get("likes") or 0), r.get("name") or ""))[:MAX_SEED_CRAWL]


def _resolve_target_about_and_rss(
    targets: list[dict], cached_by_key: dict[str, dict], cached_by_alias: dict[str, dict], deadline: float,
) -> tuple[dict, set[str], bool, set[str], set[str]]:
    page_tasks = {}
    for seed in targets:
        key, cid = seed["key"], seed["channelId"]
        prev = lookup_cached_seed(seed, cached_by_key, cached_by_alias)
        cached_uc = str(prev.get("channelId") or "") if prev else ""
        if cid.startswith("UC"):
            page_tasks[(key, "about")] = lambda t, c=cid: _safe_http_get(f"https://www.youtube.com/channel/{c}/about", timeout=t)
            page_tasks[(key, "rss")] = lambda t, c=cid, d=deadline: _safe_http_get_rss(f"https://www.youtube.com/feeds/videos.xml?channel_id={c}", timeout=t, deadline=d)
        elif cid.startswith("@"):
            page_tasks[(key, "about")] = lambda t, h=cid: _safe_http_get(encode_handle_about_url(h), timeout=t)
            if cached_uc.startswith("UC"):
                page_tasks[(key, "rss")] = lambda t, c=cached_uc, d=deadline: _safe_http_get_rss(f"https://www.youtube.com/feeds/videos.xml?channel_id={c}", timeout=t, deadline=d)
    pages, budget_exhausted = _run_bounded_batch(page_tasks, deadline, max_workers=4)

    extra_rss_tasks, unresolved_keys, reassigned_keys = {}, set(), set()
    for seed in targets:
        key, cid = seed["key"], seed["channelId"]
        if not cid.startswith("@"):
            continue
        about_html = pages.get((key, "about"))
        if about_html is None:
            continue
        canonical_uc = extract_canonical_uc_id(about_html)
        if not canonical_uc:
            unresolved_keys.add(key)
            continue
        prev = lookup_cached_seed(seed, cached_by_key, cached_by_alias)
        cached_uc = str(prev.get("channelId") or "") if prev else ""
        seed["handle"] = cid
        seed["channelId"] = canonical_uc
        if cached_uc.startswith("UC") and canonical_uc != cached_uc:
            pages.pop((key, "rss"), None)
            reassigned_keys.add(key)
        if (key, "rss") not in pages:
            extra_rss_tasks[key] = lambda t, c=canonical_uc, d=deadline: _safe_http_get_rss(f"https://www.youtube.com/feeds/videos.xml?channel_id={c}", timeout=t, deadline=d)
    if extra_rss_tasks:
        extra_rss, extra_timed_out = _run_bounded_batch(extra_rss_tasks, deadline, max_workers=4)
        budget_exhausted = budget_exhausted or extra_timed_out
        for key, res in extra_rss.items():
            pages[(key, "rss")] = res
    return pages, {s["key"] for s in targets}, budget_exhausted, unresolved_keys, reassigned_keys


def _filter_reconciled_blocked_seeds(
    seeds: dict[str, dict], target_keys: set[str], blocked,
    b_aliases: set[str], b_rows: dict[str, dict], ts: int, recheck: set[str],
) -> None:
    for key in list(seeds.keys()):
        s = seeds[key]
        cid = str(s.get("channelId") or "")
        if key in recheck:
            if not cid.startswith("UC"):
                del seeds[key]
                target_keys.discard(key)
            elif is_record_blocked(s, blocked) or _norm_channel_id(cid) in b_aliases:
                record_blocked_alias(s, b_aliases, b_rows, ts, verified_at=ts)
                del seeds[key]
                target_keys.discard(key)
            else:
                detach_handle_from_blocked_rows(b_rows, key)
                b_aliases.discard(_norm_channel_id(key))
            continue
        ids = (key, cid, s.get("handle"), *(s.get("aliases") or ()))
        if is_record_blocked(s, blocked) or any(_norm_channel_id(x or "") in b_aliases for x in ids if x):
            record_blocked_alias(s, b_aliases, b_rows, ts, verified_at=ts if cid.startswith("UC") else None)
            del seeds[key]
            target_keys.discard(key)


def _reconcile_resolved_seeds(
    seeds: dict[str, dict], target_keys: set[str], pages: dict,
    unresolved_keys: set[str], reassigned_keys: set[str], blocked,
    blocked_aliases: set[str] | None = None, blocked_rows: dict[str, dict] | None = None, now_ms: int = 0,
    recheck_keys: set[str] | None = None,
) -> dict[str, str]:
    _filter_reconciled_blocked_seeds(
        seeds, target_keys, blocked,
        blocked_aliases if blocked_aliases is not None else set(),
        blocked_rows if blocked_rows is not None else {},
        int(now_ms or time.time() * 1000),
        recheck_keys or set(),
    )
    by_uc: dict[str, list[str]] = {}
    for key, seed in seeds.items():
        cid = str(seed.get("channelId") or "")
        if cid.startswith("UC"):
            by_uc.setdefault(cid, []).append(key)
    merged_remap: dict[str, str] = {}
    for cid, keys in by_uc.items():
        if len(keys) < 2:
            continue
        primary = cid if cid in keys else keys[0]
        for dup in keys:
            if dup == primary:
                continue
            _merge_seed_pair(seeds[primary], seeds.pop(dup))
            merged_remap[dup] = primary
            if dup in target_keys:
                target_keys.discard(dup)
                target_keys.add(primary)
            for kind in ("about", "rss"):
                if (primary, kind) not in pages and (dup, kind) in pages:
                    pages[(primary, kind)] = pages.pop((dup, kind))
            if dup in unresolved_keys:
                unresolved_keys.discard(dup)
                unresolved_keys.add(primary)
            if dup in reassigned_keys:
                reassigned_keys.discard(dup)
                reassigned_keys.add(primary)
    return merged_remap


def _apply_seed_crawl_result(
    seed: dict, pages: dict, prev_seed: dict | None, seed_ids: set[str], blocked,
    discovered_1hop: dict[str, dict], pending_handles: list[tuple[dict, str]], now_ms: int,
    unresolved_keys: set[str] | None = None, blocked_aliases: set[str] | None = None,
) -> tuple[bool, bool]:
    key = seed["key"]
    about_html = pages.get((key, "about"))
    rss_pair = pages.get((key, "rss"))
    rss_status, rss_xml = rss_pair if isinstance(rss_pair, tuple) else ("error", None)
    same_owner = same_cache_owner(seed, prev_seed)
    if key in (unresolved_keys or ()):
        if prev_seed and same_owner:
            seed["joinedYear"] = prev_seed.get("joinedYear")
            seed["verified"] = bool(prev_seed.get("verified"))
            if str(seed.get("channelId") or "").startswith("@") and str(prev_seed.get("channelId") or "").startswith("UC"):
                seed["handle"] = seed["channelId"]
                seed["channelId"] = prev_seed["channelId"]
            if prev_seed.get("recentVideos"):
                seed["recentVideos"] = prev_seed["recentVideos"]
            if prev_seed.get("refreshedAt"):
                seed["refreshedAt"] = prev_seed["refreshedAt"]
        return True, True
    if about_html is not None:
        _apply_seed_about(seed, about_html, seed_ids, blocked, discovered_1hop, blocked_aliases)
    elif same_owner:
        seed["joinedYear"] = prev_seed.get("joinedYear")
        seed["verified"] = bool(prev_seed.get("verified"))
        if str(seed.get("channelId") or "").startswith("@") and str(prev_seed.get("channelId") or "").startswith("UC"):
            seed["handle"] = seed["channelId"]
            seed["channelId"] = prev_seed["channelId"]
    if rss_status == "ok" and rss_xml is not None:
        _collect_seed_rss_and_handles(seed, rss_xml, seed_ids, blocked, discovered_1hop, pending_handles, blocked_aliases)
    elif rss_status == "error" and same_owner and prev_seed.get("recentVideos"):
        seed["recentVideos"] = prev_seed["recentVideos"]
    did_crawl = about_html is not None or rss_status == "ok"
    if about_html is not None and rss_status in ("ok", "missing"):
        seed["refreshedAt"] = now_ms
        return did_crawl, False
    if same_owner and prev_seed.get("refreshedAt"):
        seed["refreshedAt"] = prev_seed["refreshedAt"]
    return did_crawl, True


def _resolve_pending_handles(
    pending_handles: list[tuple[dict, str]], seeds: dict[str, dict], blocked,
    discovered_1hop: dict[str, dict], incomplete_keys: set[str], deadline: float,
    blocked_aliases: set[str] | None = None, blocked_rows: dict[str, dict] | None = None, now_ms: int = 0,
) -> bool:
    handle_tasks = {idx: (lambda t, r=ref: _resolve_handle_with_status(r, timeout=t)) for idx, (_, ref) in enumerate(pending_handles)}
    handle_res, h_timed_out = _run_bounded_batch(handle_tasks, deadline, max_workers=3)
    seed_ids = _seed_identity_set(seeds)
    b_aliases = blocked_aliases if blocked_aliases is not None else set()
    b_rows = blocked_rows if blocked_rows is not None else {}
    ts = int(now_ms or time.time() * 1000)
    for idx, (seed, ref) in enumerate(pending_handles):
        status, resolved = handle_res.get(idx, ("error", None))
        if status == "error":
            incomplete_keys.add(seed["key"])
            continue
        if status != "ok" or not resolved:
            continue
        rcid, rname = resolved["id"], resolved["name"]
        candidate = {"channelId": rcid, "handle": ref, "name": rname}
        if is_record_blocked(candidate, blocked) or _norm_channel_id(rcid) in b_aliases or _norm_channel_id(ref) in b_aliases:
            record_blocked_alias(candidate, b_aliases, b_rows, ts, verified_at=ts)
            continue
        detach_handle_from_blocked_rows(b_rows, ref)
        if rcid != seed["channelId"] and rcid not in seed_ids and not is_promo_badge_channel(rname):
            _add_1hop_endorsement(
                discovered_1hop, rcid, rname, seed, f"Mentioned by {seed['name']}",
                joined_year=resolved["joinedYear"], verified=resolved["verified"], handle=ref,
            )
    return h_timed_out


def _crawl_seeds_and_handles(
    seeds: dict[str, dict], targets: list[dict], blocked, cached_by_key: dict[str, dict], deadline: float, now_ms: int,
    cached_by_alias: dict[str, dict] | None = None,
    blocked_aliases: set[str] | None = None, blocked_rows: dict[str, dict] | None = None,
    recheck_keys: set[str] | None = None,
) -> tuple[dict[str, dict], set[str], int, bool, bool, set[str], dict[str, str]]:
    alias_map = cached_by_alias if cached_by_alias is not None else index_cached_seed_aliases(cached_by_key)
    b_aliases = blocked_aliases if blocked_aliases is not None else set()
    b_rows = blocked_rows if blocked_rows is not None else {}
    pages, target_keys, budget_exhausted, unresolved_keys, reassigned_keys = _resolve_target_about_and_rss(
        targets, cached_by_key, alias_map, deadline
    )
    cache_to_live: dict[str, str] = {}
    for seed in seeds.values():
        prev_seed = lookup_cached_seed(seed, cached_by_key, alias_map)
        if prev_seed:
            cache_to_live[str(prev_seed["key"])] = seed["key"]
            if str(seed.get("channelId") or "").startswith("@") and str(prev_seed.get("channelId") or "").startswith("UC"):
                seed["handle"] = seed["channelId"]
                seed["channelId"] = prev_seed["channelId"]
            elif same_cache_owner(seed, prev_seed):
                prev_h = prev_seed.get("handle") or (prev_seed["key"] if str(prev_seed.get("key") or "").startswith("@") else "")
                if prev_h and not seed.get("handle"):
                    seed["handle"] = prev_h
                if prev_seed.get("aliases"):
                    seed.setdefault("aliases", set()).update(prev_seed["aliases"])
    merged_remap = _reconcile_resolved_seeds(
        seeds, target_keys, pages, unresolved_keys, reassigned_keys, blocked, b_aliases, b_rows, now_ms, recheck_keys
    )
    cache_to_live = {ck: merged_remap.get(lk, lk) for ck, lk in cache_to_live.items()} | merged_remap

    seed_ids = _seed_identity_set(seeds)
    discovered_1hop: dict[str, dict] = {}
    pending_handles: list[tuple[dict, str]] = []
    crawled, incomplete_keys = 0, set()
    for seed in seeds.values():
        prev_seed = lookup_cached_seed(seed, cached_by_key, alias_map)
        did_crawl, is_incomplete = _apply_seed_crawl_result(
            seed, pages, prev_seed, seed_ids, blocked, discovered_1hop, pending_handles, now_ms, unresolved_keys, b_aliases
        )
        if did_crawl:
            crawled += 1
        if is_incomplete:
            incomplete_keys.add(seed["key"])

    if _resolve_pending_handles(pending_handles, seeds, blocked, discovered_1hop, incomplete_keys, deadline, b_aliases, b_rows, now_ms):
        budget_exhausted = True
    final_seed_ids = _seed_identity_set(seeds)
    for k in [k for k in discovered_1hop if _norm_channel_id(k) in final_seed_ids]:
        del discovered_1hop[k]
    target_incomplete = False
    for key in target_keys:
        if key in incomplete_keys:
            seeds[key]["refreshPartial"] = True
            target_incomplete = True
    return discovered_1hop, incomplete_keys, crawled, budget_exhausted, target_incomplete, reassigned_keys, cache_to_live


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
        cached_by_key, blocked_aliases, blocked_rows = load_cache_state(col, blocked, now_ms - TRUST_TTL_MS, now_ms)
        recheck_keys = split_recheck_blocked_seeds(seeds, blocked_aliases, blocked_rows, now_ms, TRUST_TTL_MS)
        cached_by_alias = index_cached_seed_aliases(cached_by_key)
        targets = _select_crawl_targets(list(seeds.values()))
        discovered_1hop, incomplete_keys, crawled, budget_exhausted, target_incomplete, reassigned_keys, cache_to_live = _crawl_seeds_and_handles(
            seeds, targets, blocked, cached_by_key, deadline, now_ms, cached_by_alias, blocked_aliases, blocked_rows, recheck_keys
        )
        preserved_1hop = _merge_incomplete_cached_endorsements(
            cached_by_key, seeds, discovered_1hop, incomplete_keys, reassigned_keys, cache_to_live
        )
        fresh_records = [compute_channel_trust_record(e) for e in list(seeds.values()) + list(discovered_1hop.values())]
        for rec in fresh_records:
            if rec["tier"] != "seed" and not rec.get("refreshedAt"):
                rec["refreshedAt"] = now_ms
        eligible = [r for r in fresh_records if r["tier"] == "seed" or r["trustScore"] >= 0.45] + preserved_1hop
        stored = _persist_trust_records(col, eligible, 0, extra_docs=list(blocked_rows.values()))
        hn_topics = [t for t in (topic_hints or []) if isinstance(t, str) and _TECH_HN_HINT_RE.search(t)][:MAX_HN_QUERIES]
        hn_tasks = {t: (lambda tout, topic=t: _fetch_hn_supply_for_topic(topic, limit=4, timeout=tout)) for t in hn_topics}
        hn_res, hn_timed_out = _run_bounded_batch(hn_tasks, deadline, max_workers=2)
        hn_found = sum(len(v) for v in hn_res.values() if isinstance(v, list))
        budget_exhausted = bool(budget_exhausted or hn_timed_out or time.monotonic() >= deadline)
        partial = bool(budget_exhausted or target_incomplete)
        if not partial:
            _last_refresh_ms = now_ms
        return {
            "seeds": len(seeds), "crawled": crawled,
            "endorsed1Hop": sum(1 for r in eligible if r.get("tier") == "endorsed_1hop"),
            "stored": stored, "hnVideosProbed": hn_found, "budgetExhausted": budget_exhausted, "partial": partial,
        }
    finally:
        _refresh_lock.release()


def load_cached_trust_records(doc: dict, col=None, subscribed_channels: list | None = None) -> list[dict]:
    """Return live cached trusted_channels merged with in-doc seed channels."""
    now_ms = int(time.time() * 1000)
    blocked = doc.get("blocked_channels") if isinstance(doc.get("blocked_channels"), (dict, list)) else {}
    live_seeds = seed_trusted_channels(doc, subscribed_channels=subscribed_channels)
    cached_by_key, blocked_aliases, _ = load_cache_state(col, blocked, now_ms - TRUST_TTL_MS, now_ms)
    filter_blocked_alias_seeds(live_seeds, blocked_aliases)
    by_key: dict[str, dict] = {k: compute_channel_trust_record(seed) for k, seed in live_seeds.items()}

    if cached_by_key:
        cached_by_alias = index_cached_seed_aliases(cached_by_key)
        active_seed_keys = set(live_seeds.keys())
        matched_cache_keys: set[str] = set()
        alias_remap: dict[str, str] = {}
        for key, live in live_seeds.items():
            row = lookup_cached_seed(live, cached_by_key, cached_by_alias, seeds_only=False)
            if row:
                by_key[key] = merge_cached_seed_row(live, row)
                rk = str(row["key"])
                matched_cache_keys.add(rk)
                if rk != key:
                    alias_remap[rk] = key
        for key, row in cached_by_key.items():
            if key not in live_seeds and key not in matched_cache_keys and subscribed_channels is None and is_preserved_subscribed_seed(row):
                active_seed_keys.add(key)
                by_key[key] = rebuild_preserved_subscribed_seed(row)
        dedup_remap = dedupe_loaded_seeds_by_uc(by_key, active_seed_keys)
        full_remap = {ck: dedup_remap.get(lk, lk) for ck, lk in alias_remap.items()} | dedup_remap
        attach_cached_peers(cached_by_key, by_key, active_seed_keys, full_remap)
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
    targets = _select_crawl_targets([r for r in records if r.get("tier") == "seed"])
    incomplete = any(r.get("refreshPartial") or not int(r.get("refreshedAt") or 0) for r in targets)
    return {
        "totalTrusted": len(records), "seeds": seeds, "endorsed1Hop": endorsed,
        "lastRefreshedAt": last_refreshed_at, "incomplete": bool(incomplete),
        "topChannels": [{k: v for k, v in r.items() if k != "recentVideos"} for r in records[:40]],
    }
