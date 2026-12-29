"""
Wallgarden Sync Service
=======================

A tiny shared state store so the YouTube Wallgarden dashboard's curation is the
same in every browser instead of being trapped in each browser's localStorage.

The dashboard is otherwise a static site: user data lives in localStorage, which
is per-browser even on the same URL. This service is the single source of truth,
so a like/unlike/dislike made anywhere shows up everywhere.

MONOLITH: one global document (no per-profile partitioning — profiles were a
per-browser footgun, since sharing silently depended on both browsers picking the
same profile name). Storage: MongoDB, database `wallgarden`, collection `state`,
document `_id = "global"`.

Merge model — signals are EVENTS, not a set:

* `ratings`: a map { videoId: { r, t, v } } where `r` is the rating (5 = like,
  -5 = dislike, 0 = cleared) and `t` is when it changed (ms). Merge is per-video
  LAST-WRITE-WINS on `t`. This makes unlike (r→0) and dislike (r→-5) first-class
  and *propagating* — the newest decision wins, so removals are no longer lost.
  `v` carries minimal video metadata so any browser can render the liked list.
* `queue`: a map { videoId: { p, t, v } } — `p` is presence (1 in / 0 removed),
  per-item LWW on `t`. Removing from the watchlist propagates.
* `playlists`: { plId: { name, createdAt, deleted, t, videos: { vId: {p,t,v} } } }.
  Playlist meta (name / delete) is LWW on the playlist `t`; each video is per-item
  LWW. Deleting a playlist and removing a video from one both propagate.
* `watched`: additive map, max-timestamp.
"""

import json
import math
import os
import re
import threading
import urllib.request
from datetime import datetime, timezone

from fastapi import Body, FastAPI, HTTPException, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from pymongo import MongoClient
from pymongo.errors import DuplicateKeyError

from brain_graph import (
    EXPLORE_FRONTIER_LIMIT,
    classify_music_video,
    extract_discriminating_facets,
    extract_music_likes_feed,
    ground_topics_algorithmically,
    rank_brain_topics,
)
from channel_trust import (
    COLLECTION as TRUST_COLLECTION,
    build_trust_summary,
    query_trusted_channels,
    refresh_trust_graph,
)
from feed_candidates import record_candidates
from signal_merge import _as_epoch_ms, _merge_topic_signals

MONGO_URI = os.environ.get("MONGO_URI")
DB_NAME = os.environ.get("WALLGARDEN_MONGO_DB", "wallgarden")
DOC_ID = "global"  # single monolithic document
CHANNEL_PROFILE_TTL_MS = 30 * 86_400_000
CHANNEL_PROFILE_MAX = 400
_BSON_INT64_MIN = -(2**63)
_BSON_INT64_MAX = 2**63 - 1
_STATE_MUTATION_MAX_RETRIES = 8
_DROP_VALUE = object()

_state_lock = threading.Lock()

# The music player's sync webhook: called after ratings change so the player
# pulls the new likes without waiting for its own poll interval.
MUSIC_PLAYER_SYNC_URL = os.environ.get(
    "MUSIC_PLAYER_SYNC_URL", "http://10.0.0.16:8002/api/youtube/wallgarden/sync"
)

if not MONGO_URI:
    raise RuntimeError("MONGO_URI is required (set it in the deploy env)")

_client = MongoClient(MONGO_URI, serverSelectionTimeoutMS=5000)
_db = _client[DB_NAME]
_state = _db["state"]
_trust_collection = _db[TRUST_COLLECTION]

app = FastAPI(title="Wallgarden Sync", version="2.0.0")

# The dashboard calls us same-origin through its own nginx (/sync/*), but keep
# CORS permissive so it also works if hit directly on the LAN.
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=["ETag"],
)


def _notify_music_player_async(updated_at: int) -> None:
    """Tell the music player that ratings changed, off the request thread.

    Fire-and-forget: the player is a separate service and may be down or
    restarting, and a failed ping must never fail the sync write itself (the
    player also polls on its own).
    """
    def _post_sync_ping():
        try:
            ping_request = urllib.request.Request(
                MUSIC_PLAYER_SYNC_URL,
                data=json.dumps({"updatedAt": updated_at}).encode(),
                headers={"Content-Type": "application/json"},
                method="POST",
            )
            with urllib.request.urlopen(ping_request, timeout=3) as resp:
                resp.read()
        except Exception:
            pass

    threading.Thread(target=_post_sync_ping, daemon=True).start()


# Fields we sync. Anything not listed here stays browser-local by design
# (e.g. the ontology graph, which each browser rebuilds from merged ratings).
#
# * `mined`: { videoId: { t, topics: [..] } } — liked videos already mined into
#   topics by the LLM. Per-video LWW so a second browser reuses the extraction
#   instead of re-paying the LLM call.
# * `profile`: { text, clusters, generatedAt, likeCount } — the LLM-written
#   taste profile. Whole-value LWW on `generatedAt`.
# * `topicSignals`: { topic: { t, c: {clientId: {imp,open,play}}, f: {...} } } —
#   how much interest each topic has accumulated. NOT last-write-wins; see
#   _merge_topic_signals.
# * `avoided`: { videoId: { t, channelName, title, reason } } — unclicked
#   YouTube FYP recommendations or rejected videos to avoid in feeds.
# * `rejectedFacets`: { facet: { facet, fromTopic, protectedAnchors, aliases, t, permanent } } —
#   discriminating negative modifiers extracted when burning compound topics.
# * `resetAt`: int epoch ms — the last "purge topics, keep likes" reset. Merges
#   by scalar max (a stale push can never rewind it); topicSignals records with
#   `t < resetAt` are void and dropped. Likes/mined/queue/etc. are untouched.
SYNC_FIELDS = [
    "ratings",
    "queue",
    "playlists",
    "watched",
    "mined",
    "profile",
    "topicSignals",
    "avoided",
    "rejectedFacets",
    "resetAt",
    "blocked_channels",
    "channel_negatives",
    "channel_profiles",
]


def _sanitize_bson_value(value):
    """Recursively drop non-finite floats and ints outside 64-bit signed BSON range."""
    if isinstance(value, bool):
        return value
    if isinstance(value, float):
        return value if math.isfinite(value) else _DROP_VALUE
    if isinstance(value, int):
        return value if _BSON_INT64_MIN <= value <= _BSON_INT64_MAX else _DROP_VALUE
    if isinstance(value, dict):
        cleaned = {}
        for k, v in value.items():
            if not isinstance(k, str) or "\x00" in k:
                continue
            sv = _sanitize_bson_value(v)
            if sv is not _DROP_VALUE:
                cleaned[k] = sv
        return cleaned
    if isinstance(value, list):
        cleaned_list = []
        for item in value:
            sv = _sanitize_bson_value(item)
            if sv is not _DROP_VALUE:
                cleaned_list.append(sv)
        return cleaned_list
    return value


def _sanitize_fields(fields):
    """Sanitize an incoming fields dict so BSON encoding never fails."""
    if not isinstance(fields, dict):
        return {}
    cleaned = _sanitize_bson_value(fields)
    return cleaned if isinstance(cleaned, dict) else {}


def _merge_lww_map(base, incoming):
    """Per-key last-write-wins on `t`. Newest decision wins — so a tombstone
    (rating r=0, or queue p=0) with a newer timestamp overrides an older add.
    Used for `ratings`, `queue`, `mined`, `avoided`, `rejectedFacets` and
    `channel_negatives`. Timestamps are coerced through `_as_epoch_ms` before
    comparison so malformed browser values read as epoch 0 (never crash)."""
    merged = dict(base) if isinstance(base, dict) else {}  # tolerate legacy/garbage shapes
    incoming = incoming if isinstance(incoming, dict) else {}
    for key, rec in incoming.items():
        if not isinstance(rec, dict):
            continue
        existing = merged.get(key)
        if not isinstance(existing, dict) or _as_epoch_ms(rec.get("t")) >= _as_epoch_ms(existing.get("t")):
            merged[key] = rec
    return merged


def _merge_watched(base, incoming):
    """Union of {videoId: timestamp}, keeping the most recent watch time."""
    base = base if isinstance(base, dict) else {}
    incoming = incoming if isinstance(incoming, dict) else {}
    merged = dict(base)
    for vid, ts in incoming.items():
        merged[vid] = max(_as_epoch_ms(merged.get(vid)), _as_epoch_ms(ts))
    return merged


def _merge_blocked_channels(base, incoming):
    """Per-key LWW over { key: { name, id, t, blocked } }. The newest record
    wins, so a `blocked:false` tombstone with a newer `t` overrides an older
    active block instead of resurrecting it. Garbage keys/records are skipped
    and a non-dict base is tolerated."""
    return _merge_lww_map(base, incoming)


def _merge_channel_profiles(base, incoming, now_ms=None):
    """LWW channel profiles, bounded like the client: drop entries older than
    30 days and keep only the 400 newest. A profile is a cache, not a record;
    unbounded growth would bloat the single global sync document."""
    merged = _merge_lww_map(base, incoming)
    if now_ms is None:
        now_ms = int(datetime.now(timezone.utc).timestamp() * 1000)
    live = []
    for key, rec in merged.items():
        if not isinstance(rec, dict):
            continue
        updated_ms = rec.get("t")
        if (
            isinstance(updated_ms, bool)
            or not isinstance(updated_ms, (int, float))
            or not math.isfinite(updated_ms)
            or not (0 <= updated_ms <= _BSON_INT64_MAX)
        ):
            continue
        if now_ms - updated_ms > CHANNEL_PROFILE_TTL_MS:
            continue
        live.append((updated_ms, key, rec))
    live.sort(key=lambda item: (item[0], item[1]), reverse=True)
    return {key: rec for _, key, rec in live[:CHANNEL_PROFILE_MAX]}


def _merge_playlists(base, incoming):
    """Merge { plId: { name, createdAt, deleted, t, videos: {vId:{p,t,v}} } }.
    Playlist meta (name/deleted/createdAt) is LWW on the playlist `t`; the
    nested videos map is per-item LWW — so a video removal (p=0) or a whole
    playlist deletion (deleted=true) with a newer timestamp propagates."""
    base = base if isinstance(base, dict) else {}  # tolerate legacy/garbage shapes
    incoming = incoming if isinstance(incoming, dict) else {}
    merged_playlists = {pid: dict(pl) for pid, pl in base.items() if isinstance(pl, dict)}
    for pid, incoming_pl in incoming.items():
        if not isinstance(incoming_pl, dict):
            continue
        existing_pl = merged_playlists.get(pid)
        if not existing_pl:
            merged_playlists[pid] = incoming_pl
            continue
        merged_pl = dict(existing_pl)
        if _as_epoch_ms(incoming_pl.get("t")) >= _as_epoch_ms(existing_pl.get("t")):
            merged_pl["name"] = incoming_pl.get("name", existing_pl.get("name"))
            merged_pl["deleted"] = incoming_pl.get("deleted", existing_pl.get("deleted", False))
            merged_pl["createdAt"] = incoming_pl.get("createdAt", existing_pl.get("createdAt"))
            merged_pl["t"] = incoming_pl.get("t", existing_pl.get("t"))
        merged_pl["videos"] = _merge_lww_map(existing_pl.get("videos"), incoming_pl.get("videos"))
        merged_playlists[pid] = merged_pl
    return merged_playlists


def _merge_profile(base, incoming):
    """Whole-value LWW on `generatedAt` — the newest taste profile wins."""
    if not isinstance(incoming, dict) or not incoming:
        return base
    if not isinstance(base, dict) or not base:
        return incoming
    base_t = _as_epoch_ms(base.get("generatedAt"))
    inc_t = _as_epoch_ms(incoming.get("generatedAt"))
    return incoming if inc_t >= base_t else base


def _merge_reset_at(base, incoming):
    """Scalar max of the reset epoch. NOT last-write-wins: a browser that has
    not pulled the reset yet re-pushes its older (or absent) value, and that
    stale push must never rewind the epoch and resurrect purged signals."""
    return max(_as_epoch_ms(base), _as_epoch_ms(incoming))


_MERGERS = {
    "ratings": _merge_lww_map,
    "queue": _merge_lww_map,
    "playlists": _merge_playlists,
    "watched": _merge_watched,
    "mined": _merge_lww_map,
    "topicSignals": _merge_topic_signals,
    "profile": _merge_profile,
    "avoided": _merge_lww_map,
    "rejectedFacets": _merge_lww_map,
    "resetAt": _merge_reset_at,
    "blocked_channels": _merge_blocked_channels,
    "channel_negatives": _merge_lww_map,
    "channel_profiles": _merge_channel_profiles,
}


def _merge_fields(existing, incoming):
    """Merge one pushed `fields` payload into the stored document (pure).

    Order matters: `resetAt` is resolved FIRST (max of stored and pushed) and
    then fed into the `topicSignals` merge, so pre-reset records are dropped
    from both the stored map and the push — even when this push carries only
    `resetAt`, or only stale signals. Every other field (ratings, mined, queue,
    avoided, rejectedFacets, watched, ...) merges as before: a reset keeps likes.
    """
    existing = _sanitize_fields(existing) if isinstance(existing, dict) else {}
    incoming = _sanitize_fields(incoming) if isinstance(incoming, dict) else {}
    merged = {}
    if "resetAt" in incoming or "resetAt" in existing:
        merged["resetAt"] = _merge_reset_at(existing.get("resetAt"), incoming.get("resetAt"))
    reset_at = merged.get("resetAt", 0)

    for field in SYNC_FIELDS:
        if field == "resetAt":
            continue
        if field == "topicSignals":
            if field in incoming or field in existing:
                merged[field] = _merge_topic_signals(existing.get(field), incoming.get(field), reset_at)
        elif field in incoming:
            merged[field] = _MERGERS[field](existing.get(field), incoming[field])
        elif field in existing:
            merged[field] = existing[field]
    return merged


def _load_state_doc():
    """Return the single global sync document, or `{}` when none exists yet."""
    return _state.find_one({"_id": DOC_ID}) or {}


def _mutate_state_doc(mutator):
    """Atomically read-modify-write the global doc with optimistic `_rev` CAS.

    `mutator(existing)` returns `(updates, result)`. Returning `updates=None`
    skips writing. Serializes in-process threads via `_state_lock` and retries
    on cross-process `_rev` conflicts or concurrent initial inserts.
    """
    with _state_lock:
        for _ in range(_STATE_MUTATION_MAX_RETRIES):
            doc = _state.find_one({"_id": DOC_ID})
            existing = doc if isinstance(doc, dict) else {}
            updates, result = mutator(existing)
            if updates is None:
                return result
            if doc is None:
                try:
                    _state.insert_one({**updates, "_id": DOC_ID, "_rev": 1})
                    return result
                except DuplicateKeyError:
                    continue
            prev_rev = doc.get("_rev")
            if isinstance(prev_rev, int) and not isinstance(prev_rev, bool):
                flt = {"_id": DOC_ID, "_rev": prev_rev}
                next_rev = prev_rev + 1
            else:
                flt = {"_id": DOC_ID, "_rev": {"$exists": False}}
                next_rev = 1
            write_res = _state.update_one(flt, {"$set": {**updates, "_rev": next_rev}})
            if getattr(write_res, "matched_count", 0) > 0:
                return result
    raise HTTPException(status_code=409, detail="Concurrent state update conflict")


def _should_notify_music_player(existing: dict, merged: dict) -> bool:
    """True only when ratings changed or mined topics changed for a rated video."""
    if (merged.get("ratings") or {}) != (existing.get("ratings") or {}):
        return True
    old_mined = existing.get("mined") if isinstance(existing.get("mined"), dict) else {}
    new_mined = merged.get("mined") if isinstance(merged.get("mined"), dict) else {}
    if old_mined == new_mined:
        return False
    ratings = merged.get("ratings") if isinstance(merged.get("ratings"), dict) else {}
    return any(new_mined.get(vid) != old_mined.get(vid) for vid in ratings)


def _syncable_fields(doc):
    """Return only the sanitized syncable fields present in a stored document."""
    raw = {field: doc[field] for field in SYNC_FIELDS if field in doc}
    return _sanitize_fields(raw)


@app.get("/health")
def health():
    try:
        _client.admin.command("ping")
        return {"ok": True, "db": DB_NAME}
    except Exception as exc:  # noqa: BLE001 — report, don't crash the probe
        return {"ok": False, "error": str(exc)}


@app.get("/sync/brain/recommendations")
def get_brain_recommendations(n: int = 30):
    """Ranked topics + explore frontier computed from the global doc.

    Response shape: `{recommendations, exploreFrontier, rejectedFacets,
    totalActiveTopics}` from `brain_graph.rank_brain_topics` (PPR over the
    like/signal association graph + Thompson-sampled Beta posteriors).
    """
    doc = _load_state_doc()
    return rank_brain_topics(doc, n=n)


@app.get("/sync/brain/frontier-seeds")
def get_brain_frontier_seeds(profile: str = "global"):
    """Exploration seeds for the daily explore drip (plan §4.4-4.5): the same
    `exploreFrontier` list `rank_brain_topics` already returns, lifted out of
    the recommendations payload so the drip does not have to re-rank 30 topics.

    Like every other `/sync/*` endpoint this reads the one global document and
    has no auth; the `profile` segment is accepted for URL/nginx compatibility
    only and, as elsewhere, ignored. Empty document (or one with no live
    signals) yields `{"seeds": []}`.
    """
    doc = _load_state_doc()
    ranked = rank_brain_topics(doc)
    seeds = [
        {"topic": seed["topic"], "ppr": seed["ppr"], "impressions": seed["impressions"]}
        for seed in (ranked.get("exploreFrontier") or [])[:EXPLORE_FRONTIER_LIMIT]
    ]
    return {
        "profile": doc.get("profile"),
        "resetAt": _as_epoch_ms(doc.get("resetAt")),
        "seeds": seeds,
    }


@app.post("/sync/brain/ground")
def post_brain_ground(body: dict = Body(default={})):
    doc = _load_state_doc()
    items = (body or {}).get("items")
    items = items if isinstance(items, list) else []
    rejected_facets = (body or {}).get("rejectedFacets") or doc.get("rejectedFacets")
    rejected_facets = rejected_facets if isinstance(rejected_facets, dict) else {}
    verdicts = ground_topics_algorithmically(items, rejected_facets=rejected_facets)
    return {"verdicts": verdicts, "count": len(verdicts), "failed": False}


@app.post("/sync/brain/reject-facet")
def post_brain_reject_facet(body: dict = Body(default={})):
    raw_phrase = (body or {}).get("phrase")
    phrase = raw_phrase if isinstance(raw_phrase, str) else ""
    raw_positive = (body or {}).get("positivePhrases")
    positive_phrases = (
        [p for p in raw_positive if isinstance(p, str)]
        if isinstance(raw_positive, list)
        else []
    )

    def _apply_reject(existing):
        facet_result = extract_discriminating_facets(
            phrase, doc=existing, extra_positive_phrases=positive_phrases
        )
        if not facet_result.get("rejectedFacets"):
            return None, facet_result
        merged_facets = _merge_lww_map(
            existing.get("rejectedFacets") or {}, facet_result["rejectedFacets"]
        )
        facet_result["mergedRejectedFacets"] = merged_facets
        updates = {
            "rejectedFacets": merged_facets,
            "updatedAt": datetime.now(timezone.utc).isoformat(),
        }
        return updates, facet_result

    return _mutate_state_doc(_apply_reject)


@app.get("/sync/trust/graph")
def get_trust_graph():
    """Return cached Channel Web-of-Trust summary + top trusted channels."""
    with _state_lock:
        doc = _load_state_doc()
    return build_trust_summary(doc, col=_trust_collection)


@app.get("/sync/trust/channels")
def get_trust_channels(topic: str = "", limit: int = 12, hn: bool = True):
    """Return trusted channels and cached/HN high-signal videos for `topic`."""
    with _state_lock:
        doc = _load_state_doc()
    return query_trusted_channels(doc, topic=topic, limit=limit, include_hn=hn, col=_trust_collection)


@app.post("/sync/trust/refresh")
def post_trust_refresh(body: dict = Body(default={})):
    """Trigger a bounded refresh of the Channel Web-of-Trust cache."""
    with _state_lock:
        doc = _load_state_doc()
    payload = body if isinstance(body, dict) else {}
    raw_topics = payload.get("topics")
    topics = [t for t in raw_topics if isinstance(t, str)] if isinstance(raw_topics, list) else []
    raw_subs = payload.get("subscribedChannels")
    subscribed = [c for c in raw_subs if isinstance(c, dict)] if isinstance(raw_subs, list) else None
    force = bool(payload.get("force"))
    return refresh_trust_graph(
        doc,
        topic_hints=topics,
        subscribed_channels=subscribed,
        col=_trust_collection,
        force=force,
    )


# Discovery-feed candidate ledger. The dashboard posts one row per candidate
# its pipeline evaluated (form, finance score/trust, gate rejection, scam
# pattern, tickers); rows land in the `feed_candidates` collection of this same
# database. Declared BEFORE the generic /sync/{profile} POST route so it is not
# swallowed as profile="feed". Read the yield with:
#   python3 feed_candidates.py --days 14
@app.post("/sync/feed/candidates")
def post_feed_candidates(body: dict = Body(default={})):
    rows = (body or {}).get("rows") or []
    return record_candidates(rows)


def _if_none_match_matches(header_value: str, current_etag: str) -> bool:
    """RFC 9110 §13.1.2 & §5.6.1.2 weak comparison for If-None-Match (handles '*', quoted lists, empty elements)."""
    raw = (header_value or "").strip()
    if not raw:
        return False
    if raw == "*":
        return True
    target_match = re.fullmatch(r'(?:W/)?"([^"]*)"', current_etag.strip())
    target_opaque = target_match.group(1) if target_match else current_etag.strip().strip('"')
    pos = 0
    matched = False
    for m in re.finditer(r'(?:W/)?"([^"]*)"', raw):
        between = raw[pos:m.start()]
        if not re.fullmatch(r'[\s,]*', between):
            return False
        if pos > 0 and "," not in between:
            return False
        if m.group(1) == target_opaque:
            matched = True
        pos = m.end()
    if pos == 0 or not re.fullmatch(r'[\s,]*', raw[pos:]):
        return False
    return matched


# The {profile} segment is accepted for URL/nginx compatibility but ignored:
# there is one global document. Old per-profile clients therefore all converge
# onto the same shared state.
@app.get("/sync/{profile}")
def get_state(profile: str = "global", request: Request = None, response: Response = None):
    doc = _load_state_doc()
    updated_at = doc.get("updatedAt")
    if updated_at:
        etag = f'"{updated_at}"'
        if request is not None:
            if hasattr(request.headers, "getlist"):
                inm_header = ", ".join(request.headers.getlist("if-none-match"))
            else:
                inm_header = request.headers.get("if-none-match") or ""
            if _if_none_match_matches(inm_header, etag):
                return Response(
                    status_code=304,
                    headers={"ETag": etag, "Cache-Control": "no-cache"},
                )
        if response is not None:
            response.headers["ETag"] = etag
            response.headers["Cache-Control"] = "no-cache"
    return {"fields": _syncable_fields(doc), "updatedAt": updated_at}


# Music-player feed: only the ratings that classify as music, with the artist /
# title split the player needs. The extra path segments mean this cannot be
# swallowed by the single-segment /sync/{profile} route regardless of order.
@app.get("/sync/music/likes")
@app.get("/sync/{profile}/music/likes")
def get_music_likes(profile: str = "global", since: int = 0, include_unliked: bool = True):
    doc = _load_state_doc()
    return extract_music_likes_feed(doc, since=since, include_unliked=include_unliked)


# PUT is the normal path; POST is accepted too so the dashboard's unload-flush
# via navigator.sendBeacon() (which can only POST) lands as well.
@app.api_route("/sync/{profile}", methods=["PUT", "POST"])
def put_state(profile: str = "global", body: dict = Body(default={})):
    raw_fields = (body or {}).get("fields")
    incoming = _sanitize_fields(raw_fields) if isinstance(raw_fields, dict) else {}

    def _apply_put(existing):
        merged = _merge_fields(existing, incoming)
        merged["updatedAt"] = datetime.now(timezone.utc).isoformat()
        should_notify = _should_notify_music_player(existing, merged)
        return merged, (merged, should_notify)

    merged, should_notify = _mutate_state_doc(_apply_put)

    # Nudge the music player only when ratings or mined topics for rated videos changed.
    if should_notify:
        _notify_music_player_async(int(datetime.now(timezone.utc).timestamp() * 1000))

    return {"fields": _syncable_fields(merged), "updatedAt": merged["updatedAt"]}
