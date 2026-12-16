"""Per-phase summary and markdown table for tools/bench_cold_load.py.

Pure functions over the probe snapshots and the recorded request log, so the
statistics can be checked without a browser. Every "to6" stat is taken at the
phase cutoff: the 6-card mark if reached, else the deadline snapshot time.
"""
import statistics

CARD_MARKS = (1, 3, 4, 5, 6)
# Collects answered faster than this are counted as "fast": a response-time
# heuristic for scraper cache hits, not a cache signal.
FAST_COLLECT_MS = 100
SYNC_WRITE_PATH = "/sync/global"


def relative_requests(requests, time_origin):
    reqs = []
    for r in requests:
        rel = round(r["wall_start"] - time_origin)
        reqs.append(dict(r, start=rel, end=rel + r["dur"]))
    return reqs


def median_or_none(vals):
    return statistics.median(vals) if vals else None


def peak_concurrency(reqs, cutoff):
    peak = 0
    for r in reqs:
        peak = max(peak, sum(1 for o in reqs if o["start"] <= r["start"] < min(o["end"], cutoff)))
    return peak


def collect_stats(reqs, cutoff):
    """/scraper/collect stats up to the cutoff. Durations and completion use
    only collects that returned <400 by the cutoff; the rest are counted."""
    pre = [r for r in reqs if r["path"] == "/scraper/collect" and r["start"] <= cutoff]
    done = [r for r in pre if r["outcome"] != "pending" and r["end"] <= cutoff]
    ok = [r for r in done if r["outcome"] == "ok"]
    slow = [r for r in ok if r["dur"] >= FAST_COLLECT_MS]
    channel = [r for r in pre if r.get("kind") == "channel"]
    return {
        "collects_to6": len(pre),
        "collects_ok_to6": len(ok),
        "collects_error_to6": len(done) - len(ok),
        "collects_open_at_cutoff": len(pre) - len(done),
        "collects_unclassified_to6": sum(1 for r in pre if r.get("kind") == "unknown"),
        "collect_fast_to6": len(ok) - len(slow),
        "collect_peak_concurrency_to6": peak_concurrency(pre, cutoff),
        "collect_first_start": min((r["start"] for r in pre), default=None),
        "collect_last_end_to6": max((r["end"] for r in ok), default=None),
        "collect_median_dur_to6": median_or_none([r["dur"] for r in ok]),
        "collect_slow_median_dur_to6": median_or_none([r["dur"] for r in slow]),
        "channel_collects_to6": len(channel),
        "channel_slot_ms_to6": sum(min(r["end"], cutoff) - r["start"] for r in channel),
    }


def sync_get_stats(reqs, cutoff):
    """First GET /sync/global started by the cutoff, with completion stats
    only when it finished by the cutoff. Eventual outcome/timing stay in the
    raw request log."""
    gets = [r for r in reqs
            if r["path"] == SYNC_WRITE_PATH and r["method"] == "GET" and r["start"] <= cutoff]
    first = gets[0] if gets else {}
    finished = (bool(first) and first.get("outcome") != "pending"
                and first.get("end") is not None and first["end"] <= cutoff)
    ok = finished and first.get("outcome") == "ok"
    return {"sync_global_get_outcome": (first.get("outcome") if finished else "pending") if first else None,
            "sync_global_get_dur": first["dur"] if ok else None,
            "sync_global_get_end": first["end"] if ok else None}


def gate_stats(samples, cutoff):
    pre = [s for s in samples if s["t"] <= cutoff]
    return {"gate_inflight_peak_to6": max((s.get("inflight") or 0 for s in pre), default=None),
            "gate_queued_peak_to6": max((s.get("queued") or 0 for s in pre), default=None)}


def longtask_stats(lt, cutoff):
    before = [d for s, d in lt if s <= cutoff]
    return {"longtask_total_to6": sum(before), "longtask_count_to6": len(before),
            "longtask_max_to6": max(before, default=0)}


def summarize_phase(cut, late, requests):
    """Phase summary at the cutoff: the 6-card mark if reached, else the
    moment the deadline snapshot was taken."""
    cards = {int(k): v for k, v in (cut.get("cards") or {}).items()}
    late_cards = {int(k): v for k, v in (late.get("cards") or {}).items()}
    six = cards.get(6)
    cutoff = six if six is not None else cut["now"]
    reqs = relative_requests(requests, cut.get("timeOrigin") or 0)
    out = {
        "reached_6": six is not None,
        "cutoff": cutoff,
        "cutoff_by": "6 cards" if six is not None else "deadline",
        "skeleton": cut.get("skeleton"),
        "cards": {k: cards.get(k) for k in CARD_MARKS},
        # First seen during the settle window after the cutoff; never in latency stats.
        "cards_after_cutoff": {k: late_cards[k] for k in CARD_MARKS if k in late_cards and k not in cards},
        "longtask_total_incl_settle": sum(d for _, d in late.get("lt") or []),
        "inpage_blocked_sync_writes": len(late.get("guarded") or []),
    }
    out.update(longtask_stats(cut.get("lt") or [], cutoff))
    out.update(collect_stats(reqs, cutoff))
    out.update(sync_get_stats(reqs, cutoff))
    out.update(gate_stats(cut.get("samples") or [], cutoff))
    if six is not None and out["collect_last_end_to6"] is not None:
        out["client_wait_after_last_collect"] = six - out["collect_last_end_to6"]
    return out, reqs


METRICS = [
    ("cold", "skeleton", "skeleton"),
    ("cold", ("cards", 1), "1 card"),
    ("cold", ("cards", 3), "3 cards"),
    ("cold", ("cards", 4), "4 cards"),
    ("cold", ("cards", 5), "5 cards"),
    ("cold", ("cards", 6), "6 cards"),
    ("cold", "sync_global_get_end", "/sync/global GET done (ok only)"),
    ("cold", "collect_first_start", "first collect start"),
    ("cold", "collect_last_end_to6", "last ok collect end (<=cutoff)"),
    ("cold", "client_wait_after_last_collect", "6-card minus last ok collect end"),
    ("cold", "collects_to6", "collects started by cutoff (n)"),
    ("cold", "collects_ok_to6", "collects ok by cutoff (n)"),
    ("cold", "collects_error_to6", "collects failed/HTTP>=400 by cutoff (n)"),
    ("cold", "collects_open_at_cutoff", "collects still open at cutoff (n)"),
    ("cold", "collects_unclassified_to6", "collects with unparsed body (n)"),
    ("cold", "collect_fast_to6", "ok collects <100ms, fast-response heuristic (n)"),
    ("cold", "collect_peak_concurrency_to6", "collect peak concurrency (n)"),
    ("cold", "collect_median_dur_to6", "ok collect median dur"),
    ("cold", "collect_slow_median_dur_to6", "ok collect median dur, >=100ms"),
    ("cold", "channel_collects_to6", "channel-upload collects by cutoff (n)"),
    ("cold", "channel_slot_ms_to6", "channel-upload slot-ms by cutoff"),
    ("cold", "gate_queued_peak_to6", "gate queued peak (n)"),
    ("cold", "longtask_total_to6", "longtask total to cutoff"),
    ("cold", "longtask_count_to6", "longtask count to cutoff (n)"),
    ("cold", "longtask_max_to6", "longtask max to cutoff"),
    ("warm", ("cards", 1), "1 card"),
    ("warm", ("cards", 6), "6 cards"),
    ("warm", "longtask_total_to6", "longtask total to cutoff"),
    ("warm", "longtask_max_to6", "longtask max to cutoff"),
]


def metric_values(results, phase, key):
    vals = []
    for r in results:
        v = r[phase]
        v = v[key[0]].get(key[1]) if isinstance(key, tuple) else v.get(key)
        if v is not None:
            vals.append(v)
    return vals


def markdown(results, arms, meta):
    lines = [f"Wallgarden cold-load bench - {meta['url']} - {meta['runs']} runs/arm - {meta['started']}",
             "", "Times in ms from navigation start (250 ms poll granularity); (n) rows are counts.",
             "Cutoff = 6-card mark, or the phase deadline when 6 cards never arrived; all marks and",
             "request stats are taken at the cutoff (later marks: cards_after_cutoff in the JSON).",
             f"Warm = {meta['warm_mode']}", f"Sync writes: {meta['write_guard']}", ""]
    for a in arms:
        runs = [r for r in results if r["arm"] == a]
        lines.append(f"- {a}: reached 6 cards cold {sum(r['cold']['reached_6'] for r in runs)}/{len(runs)}, "
                     f"warm {sum(r['warm']['reached_6'] for r in runs)}/{len(runs)}")
    head = "| phase | metric | " + " | ".join(f"{a} median | {a} min | {a} max | {a} n" for a in arms) + " |"
    lines += ["", head, "|" + "---|" * (2 + 4 * len(arms))]
    for phase, key, label in METRICS:
        cells = []
        for a in arms:
            vals = metric_values([r for r in results if r["arm"] == a], phase, key)
            if vals:
                cells += [f"{statistics.median(vals):.0f}", f"{min(vals):.0f}", f"{max(vals):.0f}", str(len(vals))]
            else:
                cells += ["-", "-", "-", "0"]
        lines.append(f"| {phase} | {label} | " + " | ".join(cells) + " |")
    lines += ["", "Per run (ms):", "",
              "| run | arm | skel | 1 | 3 | 4 | 5 | 6 | collects | ok | err | open | fast<100 | channel "
              "| longtask | warm 1 | warm 6 |",
              "|" + "---|" * 17]
    for r in results:
        c, w = r["cold"], r["warm"]
        cells = [c["skeleton"], *(c["cards"][k] for k in CARD_MARKS), c["collects_to6"], c["collects_ok_to6"],
                 c["collects_error_to6"], c["collects_open_at_cutoff"], c["collect_fast_to6"],
                 c["channel_collects_to6"], c["longtask_total_to6"], w["cards"][1], w["cards"][6]]
        lines.append(f"| {r['run']} | {r['arm']} | " + " | ".join("-" if v is None else str(v) for v in cells) + " |")
    return "\n".join(lines) + "\n"
