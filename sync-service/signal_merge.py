"""Pure per-client high-water merge for Wallgarden topicSignals records.

Each browser writes only its own sub-counter under `c[clientId]`, which is
monotonic, so per-key max is both lossless and idempotent under repeated 1.5 s
re-pushes. Optional engagement-decay and view-attribution metadata
(`lastPlayAt`, `lastEngagedAt`, `impSinceEngage`, `view`, `viewAt`) are merged
with small helpers to stay low-complexity and omit absent keys on legacy rows.
"""

import math

_BSON_INT64_MIN = -(2**63)
_BSON_INT64_MAX = 2**63 - 1


def _as_int(value, default: int = 0) -> int:
    """Coerce browser/stored JSON to signed int64, falling back to `default`."""
    if isinstance(value, bool):
        return default
    try:
        parsed = int(value)
    except (TypeError, ValueError, OverflowError):
        return default
    if parsed < _BSON_INT64_MIN or parsed > _BSON_INT64_MAX:
        return default
    return parsed


def _as_epoch_ms(value) -> int:
    """Coerce a stored/pushed epoch to a non-negative int64; garbage or overflow reads as 0."""
    return max(0, _as_int(value, 0))


def _finite_float(value):
    """Parse `value` as a finite float; None for bools, non-numbers, overflow, and inf/nan."""
    if isinstance(value, bool):
        return None
    try:
        number = float(value)
    except (TypeError, ValueError, OverflowError):
        return None
    return number if math.isfinite(number) else None


def _is_finite_number(value):
    """True for finite int/float (bool excluded); huge ints stay valid."""
    return (
        isinstance(value, (int, float))
        and not isinstance(value, bool)
        and (not isinstance(value, float) or math.isfinite(value))
    )


def _merge_max_dict(base, incoming):
    """Numeric high-water max per key, dropping non-numeric/non-finite values and clamping negatives."""
    base = base if isinstance(base, dict) else {}
    incoming = incoming if isinstance(incoming, dict) else {}
    out = {
        key: max(0, val)
        for key, val in base.items()
        if _is_finite_number(val)
    }
    for key, val in incoming.items():
        if _is_finite_number(val):
            out[key] = max(out.get(key, 0), max(0, val))
    return out


def _merge_client_counters(cur_clients, rec_clients):
    """Merge per-client `{clientId: {kind: count}}` maps by per-key max."""
    cur_clients = cur_clients if isinstance(cur_clients, dict) else {}
    rec_clients = rec_clients if isinstance(rec_clients, dict) else {}
    merged = {}
    for cid, per in cur_clients.items():
        if isinstance(per, dict):
            clean = _merge_max_dict(per, {})
            if clean:
                merged[cid] = clean
    for cid, per in rec_clients.items():
        if isinstance(per, dict):
            clean = _merge_max_dict(merged.get(cid), per)
            if clean:
                merged[cid] = clean
    return merged


def _merge_engagement_meta(cur, rec, entry):
    """Carry monotonic lastPlayAt/lastEngagedAt and idempotent impSinceEngage."""
    max_play = max(_as_epoch_ms(cur.get("lastPlayAt")), _as_epoch_ms(rec.get("lastPlayAt")))
    if max_play:
        entry["lastPlayAt"] = max_play

    cur_eng = _as_epoch_ms(cur.get("lastEngagedAt"))
    rec_eng = _as_epoch_ms(rec.get("lastEngagedAt"))
    cur_imp = _as_epoch_ms(cur.get("impSinceEngage"))
    rec_imp = _as_epoch_ms(rec.get("impSinceEngage"))
    if rec_eng > cur_eng:
        entry["lastEngagedAt"] = rec_eng
        entry["impSinceEngage"] = rec_imp
        return
    if cur_eng > rec_eng:
        entry["lastEngagedAt"] = cur_eng
        entry["impSinceEngage"] = cur_imp
        return
    if cur_eng:
        entry["lastEngagedAt"] = cur_eng
    max_imp = max(cur_imp, rec_imp)
    if max_imp or "impSinceEngage" in cur or "impSinceEngage" in rec:
        entry["impSinceEngage"] = max_imp


def _merge_view_meta(cur, rec, entry):
    """Carry LWW view attribution keyed on viewAt."""
    cur_at = _as_epoch_ms(cur.get("viewAt"))
    rec_at = _as_epoch_ms(rec.get("viewAt"))
    rec_view = rec.get("view")
    cur_view = cur.get("view")
    if isinstance(rec_view, str) and rec_view and rec_at >= cur_at:
        entry["view"] = rec_view
        if rec_at:
            entry["viewAt"] = rec_at
    elif isinstance(cur_view, str) and cur_view:
        entry["view"] = cur_view
        if cur_at:
            entry["viewAt"] = cur_at


def _drop_pre_reset(records, reset_at):
    """Drop malformed entries and stored entries stamped before `reset_at`."""
    out = records if isinstance(records, dict) else {}
    return {
        topic: rec
        for topic, rec in out.items()
        if isinstance(rec, dict)
        and (not reset_at or _as_epoch_ms(rec.get("t")) >= reset_at)
    }


def _sanitize_signal_record(record):
    """Copy a stored record, coercing t and dropping non-finite counters."""
    return {
        **record,
        "t": _as_epoch_ms(record.get("t")),
        "c": _merge_client_counters(record.get("c"), {}),
        "f": _merge_max_dict(record.get("f"), {}),
    }


def _merge_topic_signals(base, incoming, reset_at=0):
    """Per-CLIENT high-water merge of topic interest counters and decay metadata.

    `reset_at` is the document's monotonic topic-purge epoch: records stamped
    before it are dropped from both base and incoming, so a stale browser
    cannot resurrect purged counters. Incoming records are field-validated
    because they originate in browser JSON.
    """
    epoch = _as_epoch_ms(reset_at)
    out = {
        topic: _sanitize_signal_record(rec)
        for topic, rec in _drop_pre_reset(base, epoch).items()
    }
    incoming = incoming if isinstance(incoming, dict) else {}
    for topic, rec in incoming.items():
        if not isinstance(rec, dict):
            continue
        if epoch and _as_epoch_ms(rec.get("t")) < epoch:
            continue
        cur = out.get(topic)
        if not isinstance(cur, dict):
            cur = {"t": 0, "c": {}, "f": {}}
        entry = {
            "t": max(_as_epoch_ms(cur.get("t")), _as_epoch_ms(rec.get("t"))),
            "c": _merge_client_counters(cur.get("c"), rec.get("c")),
            "f": _merge_max_dict(cur.get("f"), rec.get("f")),
        }
        _merge_engagement_meta(cur, rec, entry)
        _merge_view_meta(cur, rec, entry)
        out[topic] = entry
    return out
