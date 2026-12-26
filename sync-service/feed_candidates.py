"""
feed_candidates.py — server-side ledger for the discovery feed's supply.
========================================================================

The finance-feed work (Options A/B, the brainstorm focus gate) could only be
judged in the browser console: the `liked-channel-finance` form, the
`FINANCE_EXPLORE_ALTERNATION` drip arm, the `financeScamReason()` pump gate and
the `domainFocus` decision were all console/localStorage-only.

The dashboard's discovery pipeline now posts one row per candidate it evaluated
to `POST /sync/feed/candidates`. This module persists those rows in the
`feed_candidates` collection of the SAME MongoDB database the Wallgarden
collector/sync already writes to (`WALLGARDEN_MONGO_DB`, default `wallgarden`)
— no new database and no new env var — and exposes the read-only aggregate:

    python3 feed_candidates.py --days 14

The aggregate is pure over a list of rows (`aggregate_feed`), so it is unit
tested without Mongo or a network. `--days` bounds the window on each row's
`t` (client epoch ms).

Rows are untrusted browser input: every field is type-checked and length-capped
before it is stored, and the upsert key (video_id, topic, form) keeps a
re-evaluated candidate from duplicating itself.
"""

from __future__ import annotations

import argparse
import json
import logging
import math
import os
import sys
import threading
import time
from collections import Counter
from datetime import datetime, timezone

from signal_merge import _as_epoch_ms, _as_int, _finite_float

DB_NAME = os.environ.get("WALLGARDEN_MONGO_DB", "wallgarden")
COLLECTION = "feed_candidates"
MAX_ROWS_PER_REQUEST = 500
MAX_TICKERS = 8
_INDEX_SPECS = (
    ("video_topic_form_unique", [("video_id", 1), ("topic", 1), ("form", 1)], {"unique": True}),
    ("t_desc", [("t", -1)], {}),
)

_client = None
_client_lock = threading.Lock()
_ensured_indexes: set[str] = set()
_skipped_duplicate_indexes: set[str] = set()


def _get_collection():
    """Lazy read-only Mongo handle: importing or reading must not create indexes."""
    global _client
    with _client_lock:
        if _client is None:
            from pymongo import MongoClient

            uri = os.environ.get("MONGO_URI")
            if not uri:
                raise RuntimeError("MONGO_URI is required to persist feed candidates")
            _client = MongoClient(uri, serverSelectionTimeoutMS=5000)
        return _client[DB_NAME][COLLECTION]


def _ensure_indexes(col, *, strict: bool = False) -> bool:
    """Create feed_candidates indexes once on the write path.

    In normal mode (`strict=False`), permanent duplicate-key errors are recorded
    in `_skipped_duplicate_indexes` so writes continue, while transient errors
    return False to block unindexed writes. In `strict=True` repair mode, every
    index not in `_ensured_indexes` is retried and any failure returns False.
    """
    from pymongo.errors import DuplicateKeyError

    with _client_lock:
        for name, keys, kwargs in _INDEX_SPECS:
            if name in _ensured_indexes:
                continue
            if not strict and name in _skipped_duplicate_indexes:
                continue
            try:
                col.create_index(keys, **kwargs)
                _ensured_indexes.add(name)
                _skipped_duplicate_indexes.discard(name)
            except Exception as exc:
                is_dup = isinstance(exc, DuplicateKeyError) or getattr(exc, "code", None) == 11000
                if is_dup and not strict:
                    _skipped_duplicate_indexes.add(name)
                    logging.getLogger(__name__).warning(
                        "feed_candidates index %s creation skipped (duplicates): %s", keys, exc
                    )
                else:
                    if is_dup:
                        _skipped_duplicate_indexes.discard(name)
                    logging.getLogger(__name__).warning(
                        "feed_candidates index %s creation failed (will retry): %s", keys, exc
                    )
                    return False
        return all(name in _ensured_indexes for name, _, _ in _INDEX_SPECS) if strict else True


def _scan_duplicate_losers(target) -> list[tuple[object, object, object]]:
    """Return `(doc_id, observed_t, observed_received_at)` tuples for older duplicate rows."""
    winners: dict[tuple[str, str, str], tuple[int, str, object, object, object]] = {}
    losers: list[tuple[object, object, object]] = []
    for doc in target.find({}, {"video_id": 1, "topic": 1, "form": 1, "t": 1, "received_at": 1}):
        key = (
            _clean_str(doc.get("video_id"), 32),
            _clean_str(doc.get("topic"), 120),
            _clean_str(doc.get("form"), 40),
        )
        obs_t = doc.get("t")
        obs_ra = doc.get("received_at")
        entry = (_as_epoch_ms(obs_t), str(obs_ra or ""), doc.get("_id"), obs_t, obs_ra)
        prev = winners.get(key)
        if prev is None:
            winners[key] = entry
        elif entry[:2] >= prev[:2]:
            losers.append((prev[2], prev[3], prev[4]))
            winners[key] = entry
        else:
            losers.append((entry[2], entry[3], entry[4]))
    return losers


def deduplicate_candidates(col=None, max_passes: int = 3) -> dict:
    """Conditionally delete older duplicate (video_id, topic, form) rows and strictly ensure indexes."""
    target = col if col is not None else _get_collection()
    total_deleted = 0
    indexes_ready = False
    missed_delete = False
    for _ in range(max(1, max_passes)):
        losers = _scan_duplicate_losers(target)
        missed_delete = False
        for doc_id, obs_t, obs_ra in losers:
            res = target.delete_one({"_id": doc_id, "t": obs_t, "received_at": obs_ra})
            deleted = getattr(res, "deleted_count", 0)
            total_deleted += deleted
            if deleted == 0:
                missed_delete = True
        if missed_delete:
            continue
        if _ensure_indexes(target, strict=True):
            indexes_ready = True
            break
    if not indexes_ready and missed_delete:
        indexes_ready = _ensure_indexes(target, strict=True)
    return {"deleted": total_deleted, "indexes_ready": indexes_ready}


def _as_unit_float(value, default: float = 0.0) -> float:
    """Finite float clamped to [0, 1]; invalid input yields `default`."""
    number = _finite_float(value)
    if number is None:
        return default
    return max(0.0, min(1.0, number))


def _as_score(value):
    """Nullable channel score in [-0.5, 1.0]; absent/invalid stays None."""
    number = _finite_float(value)
    if number is None:
        return None
    return max(-0.5, min(1.0, number))


def _clean_str(value, limit: int = 200) -> str:
    if not isinstance(value, str):
        return ""
    return value.strip()[:limit]


_EVIDENCE_KEYS = (
    "score", "titleCount", "titleHitRate", "nameHit", "brandHit",
    "formatMismatch", "userNegative", "musicEvidence", "threshold", "exempt",
)


def _clean_evidence(value) -> dict:
    """Keep only the bounded numeric/boolean channel-gate evidence fields."""
    if not isinstance(value, dict):
        return {}
    evidence = {}
    for key in _EVIDENCE_KEYS:
        field_value = value.get(key)
        if key == "exempt":
            if isinstance(field_value, bool):
                evidence[key] = field_value
        elif isinstance(field_value, int) and not isinstance(field_value, bool):
            # float(huge_int) raises OverflowError; treat that as non-finite.
            if field_value.bit_length() <= 1023:
                numeric = float(field_value)
                if math.isfinite(numeric):
                    evidence[key] = numeric
        elif isinstance(field_value, float) and math.isfinite(field_value):
            evidence[key] = field_value
    return evidence


def _clean_tickers(value) -> list[str]:
    if not isinstance(value, list):
        return []
    tickers: list[str] = []
    for raw_ticker in value:
        ticker = _clean_str(raw_ticker, 8).upper()
        if ticker and ticker.isalnum() and ticker not in tickers:
            tickers.append(ticker)
        if len(tickers) >= MAX_TICKERS:
            break
    return tickers


def normalize_row(row, received_at: datetime | None = None) -> dict | None:
    """Validate one browser row; None when it has no usable identity."""
    if not isinstance(row, dict):
        return None
    video_id = _clean_str(row.get("video_id"), 32)
    if not video_id:
        return None
    topic = _clean_str(row.get("topic"), 120)
    form = _clean_str(row.get("form"), 40)
    rejected = _clean_str(row.get("rejected"), 60) or None
    scam_pattern = _clean_str(row.get("scam_pattern"), 60) or None
    return {
        "video_id": video_id,
        "topic": topic,
        "form": form,
        "channel_id": _clean_str(row.get("channel_id"), 64),
        "channel_name": _clean_str(row.get("channel_name"), 120),
        "title": _clean_str(row.get("title"), 240),
        "finance": bool(row.get("finance")),
        "finance_trust": _as_unit_float(row.get("finance_trust")),
        "accepted": bool(row.get("accepted")),
        "rejected": rejected,
        "scam_pattern": scam_pattern,
        "channel_gate": _clean_str(row.get("channel_gate"), 60) or None,
        "channel_score": _as_score(row.get("channel_score")),
        "channel_evidence": _clean_evidence(row.get("channel_evidence")),
        "tickers": _clean_tickers(row.get("tickers")),
        "drip_mode": _clean_str(row.get("drip_mode"), 20),
        "t": _as_epoch_ms(row.get("t")),
        "received_at": received_at or datetime.now(timezone.utc),
    }


def record_candidates(rows, now: datetime | None = None) -> dict:
    """Upsert candidate rows into the Wallgarden feed ledger.

    Returns {"received", "stored", "dropped"} — instrumentation must never
    break the feed, so malformed rows are dropped rather than raising. Rows
    past `MAX_ROWS_PER_REQUEST` and duplicate `(video_id, topic, form)` rows
    superseded within the same batch are counted in `dropped`, keeping
    `stored + dropped == received`.
    """
    from pymongo import UpdateOne

    if not isinstance(rows, list):
        rows = []
    received_at = now or datetime.now(timezone.utc)
    by_key: dict[tuple[str, str, str], dict] = {}
    dropped = max(0, len(rows) - MAX_ROWS_PER_REQUEST)
    for row in rows[:MAX_ROWS_PER_REQUEST]:
        clean_row = normalize_row(row, received_at=received_at)
        if clean_row is None:
            dropped += 1
            continue
        dedup_key = (clean_row["video_id"], clean_row["topic"], clean_row["form"])
        if dedup_key in by_key:
            dropped += 1
        by_key[dedup_key] = clean_row
    ops = [
        UpdateOne(
            {"video_id": k[0], "topic": k[1], "form": k[2]},
            {"$set": clean_row},
            upsert=True,
        )
        for k, clean_row in by_key.items()
    ]
    if ops:
        col = _get_collection()
        if not _ensure_indexes(col):
            return {"received": len(rows), "stored": 0, "dropped": len(rows)}
        col.bulk_write(ops, ordered=False)
    return {"received": len(rows), "stored": len(ops), "dropped": dropped}


def load_candidates(days: int, now_ms: int | None = None) -> list[dict]:
    """Read the rows inside the `days` window (read-only)."""
    now_ms = _as_int(now_ms if now_ms is not None else time.time() * 1000)
    since = now_ms - max(0, _as_int(days)) * 86_400_000
    cursor = _get_collection().find({"t": {"$gte": since}})
    return list(cursor)


def aggregate_feed(rows, days: int, now_ms: int | None = None) -> dict:
    """The yield of the finance-feed arms over a `days` window.

    Pure: reads only its arguments. `finance_share` is the share of the feed
    supply (evaluated candidate rows) the lexicon flagged as finance; accepted
    finance videos and their tickers come from rows that survived every gate.
    """
    now_ms = _as_int(now_ms if now_ms is not None else time.time() * 1000)
    days = max(0, _as_int(days))
    since = now_ms - days * 86_400_000
    window = [row for row in (rows or []) if isinstance(row, dict) and _as_int(row.get("t")) >= since]

    finance_rows = [row for row in window if row.get("finance")]
    accepted_finance = [row for row in finance_rows if row.get("accepted")]
    channels = {
        (_clean_str(row.get("channel_id")) or _clean_str(row.get("channel_name")).lower())
        for row in finance_rows
    } - {""}
    tickers = sorted({ticker for row in accepted_finance for ticker in _clean_tickers(row.get("tickers"))})
    videos = {_clean_str(row.get("video_id")) for row in accepted_finance} - {""}

    total = len(window)
    return {
        "window_days": days,
        "since": datetime.fromtimestamp(since / 1000, timezone.utc).isoformat(),
        "candidates": total,
        "finance_candidates": len(finance_rows),
        "finance_share": round(len(finance_rows) / total, 4) if total else 0.0,
        "distinct_finance_channels": len(channels),
        "accepted_finance_videos": len(videos),
        "distinct_tickers": len(tickers),
        "tickers": tickers,
        "scam_rejections": dict(
            sorted(Counter(row["scam_pattern"] for row in window if row.get("scam_pattern")).items())
        ),
        "rejections": dict(
            sorted(Counter(_clean_str(row.get("rejected")) for row in window if row.get("rejected")).items())
        ),
        "forms": dict(sorted(Counter(_clean_str(row.get("form")) for row in window).items())),
        "drip_modes": dict(
            sorted(Counter(_clean_str(row.get("drip_mode")) for row in window).items())
        ),
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description=(
            "Report finance-feed yield from the Wallgarden discovery-candidate ledger "
            "(read-only by default; --dedup modifies the collection)."
        )
    )
    parser.add_argument("--days", type=int, default=14, help="window in days (default 14)")
    parser.add_argument(
        "--dedup",
        action="store_true",
        help="DESTRUCTIVE: permanently delete older duplicate documents and create indexes",
    )
    args = parser.parse_args(argv)
    if args.dedup:
        try:
            result = deduplicate_candidates()
        except RuntimeError as exc:
            print(f"error: {exc}", file=sys.stderr)
            return 2
        print(json.dumps(result, indent=2, sort_keys=True))
        return 0 if result["indexes_ready"] else 1
    if args.days < 0:
        parser.error("--days must be >= 0")
    try:
        rows = load_candidates(args.days)
    except RuntimeError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2
    print(json.dumps(aggregate_feed(rows, args.days), indent=2, sort_keys=True))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
