"""Pure per-client high-water merge for Wallgarden topicSignals records.

Each browser writes only its own sub-counter under `c[clientId]`, which is
monotonic, so per-key max is both lossless and idempotent under repeated 1.5 s
re-pushes. Optional engagement-decay and view-attribution metadata
(`lastPlayAt`, `lastEngagedAt`, `impSinceEngage`, `view`, `viewAt`) are merged
with small helpers to stay low-complexity and omit absent keys on legacy rows.
"""


def _as_epoch_ms(value):
    """Coerce a stored/pushed epoch to a non-negative int; garbage reads as 0."""
    if isinstance(value, bool):
        return 0
    try:
        return max(0, int(value or 0))
    except (TypeError, ValueError):
        return 0


def _merge_max_dict(base, incoming):
    """Numeric high-water max per key, skipping non-numeric values."""
    out = dict(base or {})
    for key, val in (incoming or {}).items():
        if isinstance(val, (int, float)) and not isinstance(val, bool):
            out[key] = max(out.get(key, 0) or 0, val)
    return out


def _merge_client_counters(cur_clients, rec_clients):
    """Merge per-client `{clientId: {kind: count}}` maps by per-key max."""
    merged = dict(cur_clients or {})
    for cid, per in (rec_clients or {}).items():
        if isinstance(per, dict):
            merged[cid] = _merge_max_dict(merged.get(cid), per)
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
    """Drop stored topic signal entries stamped before `reset_at`."""
    out = dict(records) if isinstance(records, dict) else {}
    if not reset_at:
        return out
    return {
        topic: rec
        for topic, rec in out.items()
        if isinstance(rec, dict) and _as_epoch_ms(rec.get("t")) >= reset_at
    }


def _merge_topic_signals(base, incoming, reset_at=0):
    """Per-CLIENT high-water merge of topic interest counters and decay metadata."""
    epoch = _as_epoch_ms(reset_at)
    out = _drop_pre_reset(base, epoch)
    for topic, rec in (incoming or {}).items():
        if not isinstance(rec, dict):
            continue
        if epoch and _as_epoch_ms(rec.get("t")) < epoch:
            continue
        cur = out.get(topic)
        if not isinstance(cur, dict):
            cur = {"t": 0, "c": {}, "f": {}}
        entry = {
            "t": max(cur.get("t", 0) or 0, rec.get("t", 0) or 0),
            "c": _merge_client_counters(cur.get("c"), rec.get("c")),
            "f": _merge_max_dict(cur.get("f"), rec.get("f")),
        }
        _merge_engagement_meta(cur, rec, entry)
        _merge_view_meta(cur, rec, entry)
        out[topic] = entry
    return out
