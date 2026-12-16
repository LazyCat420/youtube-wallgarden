#!/usr/bin/env python3
"""
Cold/warm first-row latency bench for the Wallgarden Discovery Feed.

Each run opens a FRESH browser context (empty localStorage/IndexedDB/cache =
cold), loads the dashboard, and records - relative to navigation start - when
the first skeleton card and the 1st/3rd/4th/5th/6th real cards appear in
#suggestions-grid (in-page 250 ms poll), plus PerformanceObserver('longtask')
entries and the scraper gate state (_scraperInFlight / _scraperWaitQueue).
It then reloads the same page once (warm) and records the same marks.
Every /scraper/* and /sync/* request is logged with its start offset and
duration from Playwright request timing.

Arms (--arms, comma-separated, interleaved per run so backend drift hits all
arms alike):
  live      the deployed bundle exactly as served by --url
  <gitref>  the live index.html, with its scripts/styles replaced by that
            commit's app/ files (app.js served unminified in place of
            app.min.js, app.css in place of app.min.css), so /scraper, /sync,
            /api still hit the live backend. A warning is printed when the
            ref's index.html differs from live beyond ?v= pins. Service
            workers are blocked for ref arms (SW fetches bypass routing).

Writes to the shared /sync/global document (PUT/POST) are answered 503 locally
unless --allow-sync-writes, so benchmarking never mutates the real profile.

Run (from the youtube-wallgarden dir):
  /home/lazycat/github/projects/sun/.agents/bin/testrun --max-time 20m -- \
      .venv/bin/python tools/bench_cold_load.py --runs 5 --out /tmp/wg-bench.json
  ... --arms ff514a7,ece6a19      # A/B two commits against the live backend
Outputs <out> (raw JSON) and <out minus .json>.md (median/min/max table).
"""
import argparse
import json
import os
import pathlib
import re
import statistics
import subprocess
import sys
import time
import urllib.parse
import urllib.request

from playwright.sync_api import sync_playwright

REPO = pathlib.Path(__file__).resolve().parent.parent
CARD_MARKS = (1, 3, 4, 5, 6)

# Installed before any page script on every navigation (cold load and reload).
PROBE_JS = r"""
(() => {
  const T = window.__wgBench = { skeleton: null, cards: {}, samples: [], lt: [], ltErr: null };
  try {
    new PerformanceObserver(list => {
      for (const e of list.getEntries()) T.lt.push([Math.round(e.startTime), Math.round(e.duration)]);
    }).observe({ type: "longtask", buffered: true });
  } catch (e) { T.ltErr = String(e); }
  const MARKS = %s;
  let last = "";
  const tick = () => {
    const now = Math.round(performance.now());
    const grid = document.getElementById("suggestions-grid");
    const sk = grid ? grid.querySelectorAll(".skeleton-card").length : 0;
    const n = grid ? grid.querySelectorAll(".video-card:not(.skeleton-card)").length : 0;
    if (sk > 0 && T.skeleton === null) T.skeleton = now;
    for (const k of MARKS) if (n >= k && T.cards[k] === undefined) T.cards[k] = now;
    const s = { t: now, skel: sk, cards: n };
    try {
      s.pool = state.smartFeedSuggestionPool.length;
      s.preload = !!state.smartFeedPreloadLoading;
      s.loading = !!state.smartFeedLoading;
    } catch (e) {}
    try { s.inflight = _scraperInFlight; s.queued = _scraperWaitQueue.length; } catch (e) {}
    const key = JSON.stringify(Object.assign({}, s, { t: 0 }));
    if (key !== last) { T.samples.push(s); last = key; }
  };
  setInterval(tick, 250);
})();
""" % json.dumps(list(CARD_MARKS))

SNAPSHOT_JS = "() => Object.assign({ timeOrigin: performance.timeOrigin }, window.__wgBench || {})"


def ref_files(ref):
    """app/ file bytes at a git ref, keyed by served basename."""
    names = subprocess.run(["git", "-C", str(REPO), "ls-tree", "--name-only", f"{ref}:app"],
                           check=True, capture_output=True, text=True).stdout.split()
    files = {}
    for name in names:
        blob = subprocess.run(["git", "-C", str(REPO), "show", f"{ref}:app/{name}"],
                              check=True, capture_output=True).stdout
        files[name] = blob
    # Docker minifies app.js/app.css into app.min.*; serve the source instead.
    if "app.js" in files:
        files["app.min.js"] = files["app.js"]
    if "app.css" in files:
        files["app.min.css"] = files["app.css"]
    return files


def check_index_matches(url, ref, files):
    """Ref arms keep the live index.html, so warn when the ref's index differs
    from it beyond the ?v= asset pins (the A/B would then be mixed)."""
    strip = lambda text: re.sub(r"\?v=[^\"'&]+", "", text)
    with urllib.request.urlopen(url, timeout=15) as resp:
        live = resp.read().decode("utf-8", "replace")
    if strip(live) != strip(files.get("index.html", b"").decode("utf-8", "replace")):
        print(f"WARNING: {ref}:app/index.html differs from the live index beyond ?v= pins; "
              "the ref arm still loads the live index.html", file=sys.stderr)


CONTENT_TYPES = {".js": "application/javascript", ".css": "text/css", ".html": "text/html",
                 ".json": "application/json", ".png": "image/png", ".txt": "text/plain"}


class RunRecorder:
    """Logs /scraper/* and /sync/* requests for the current phase."""

    def __init__(self):
        self.phase = None
        self.requests = []
        self._open = {}

    def watch(self, request):
        path = urllib.parse.urlsplit(request.url).path
        if not (path.startswith("/scraper/") or path.startswith("/sync/")):
            return
        entry = {"phase": self.phase, "method": request.method, "path": path,
                 "wall_start": time.time() * 1000.0}
        if path == "/scraper/collect" and request.post_data:
            try:
                body = json.loads(request.post_data)
                entry["body"] = {k: body.get(k) for k in ("query", "channels", "sort", "sp", "limit", "stream")
                                 if body.get(k) is not None}
                # Channel-upload collects (syncFeeds / liked-channel supply) vs topic search forms.
                entry["kind"] = "channel" if body.get("channels") else "topic"
            except ValueError:
                pass
        self._open[id(request)] = entry
        self.requests.append(entry)

    def finish(self, request, failed=False):
        entry = self._open.pop(id(request), None)
        if entry is None:
            return
        timing = request.timing
        entry["failed"] = failed or None
        if failed:
            entry["failure"] = request.failure
        if timing and timing.get("startTime", -1) > 0:
            entry["wall_start"] = timing["startTime"]
            if timing.get("responseEnd", -1) >= 0:
                entry["dur"] = round(timing["responseEnd"])
        if "dur" not in entry:
            entry["dur"] = round(time.time() * 1000.0 - entry["wall_start"])

    def close_open(self):
        """Requests still in flight at teardown: duration so far, flagged pending."""
        now = time.time() * 1000.0
        for entry in self._open.values():
            entry["pending"] = True
            entry["dur"] = round(now - entry["wall_start"])
        self._open.clear()


def wait_for_marks(page, deadline_s, want=6):
    end = time.time() + deadline_s
    while time.time() < end:
        page.wait_for_timeout(250)
        try:
            done = page.evaluate(f"() => !!(window.__wgBench && window.__wgBench.cards[{want}] !== undefined)")
        except Exception:  # navigation in flight
            done = False
        if done:
            return True
    return False


def summarize_phase(snap, requests):
    origin = snap.get("timeOrigin") or 0
    cards = {int(k): v for k, v in (snap.get("cards") or {}).items()}
    six = cards.get(6)
    horizon = six if six is not None else float("inf")
    lt = snap.get("lt") or []
    lt_before = [d for s, d in lt if s <= horizon]
    reqs = []
    for r in requests:
        rel = round(r["wall_start"] - origin)
        reqs.append(dict(r, start=rel, end=rel + r["dur"]))
    collects = [r for r in reqs if r["path"] == "/scraper/collect"]
    pre6 = [r for r in collects if r["start"] <= horizon]
    peak = 0
    for r in pre6:
        peak = max(peak, sum(1 for o in pre6 if o["start"] <= r["start"] < o["end"]))
    gets = [r for r in reqs if r["path"] == "/sync/global" and r["method"] == "GET"]
    samples = snap.get("samples") or []
    gate_peak = max((s.get("inflight") or 0 for s in samples if s["t"] <= horizon), default=None)
    gate_q_peak = max((s.get("queued") or 0 for s in samples if s["t"] <= horizon), default=None)
    done6 = [r for r in pre6 if r["end"] <= horizon]
    channel6 = [r for r in pre6 if r.get("kind") == "channel"]
    # A collect answered in <100 ms is a scraper-side cache hit, not a yt-dlp run.
    misses = [r for r in done6 if r["dur"] >= 100]
    out = {
        "skeleton": snap.get("skeleton"),
        "cards": {k: cards.get(k) for k in CARD_MARKS},
        "longtask_total_to6": sum(lt_before),
        "longtask_count_to6": len(lt_before),
        "longtask_max_to6": max(lt_before, default=0),
        "longtask_total": sum(d for _, d in lt),
        "collects_to6": len(pre6),
        "collects_done_to6": len(done6),
        "collect_cache_hits_to6": len(done6) - len(misses),
        "collect_peak_concurrency_to6": peak,
        "collect_first_start": min((r["start"] for r in pre6), default=None),
        "collect_last_end_to6": max((r["end"] for r in done6), default=None),
        "collect_median_dur_to6": statistics.median([r["dur"] for r in pre6]) if pre6 else None,
        "collect_miss_median_dur_to6": statistics.median([r["dur"] for r in misses]) if misses else None,
        "channel_collects_to6": len(channel6),
        "channel_slot_ms_to6": sum(min(r["end"], horizon) - r["start"] for r in channel6),
        "sync_global_get_dur": gets[0]["dur"] if gets else None,
        "sync_global_get_end": gets[0]["end"] if gets else None,
        "gate_inflight_peak_to6": gate_peak,
        "gate_queued_peak_to6": gate_q_peak,
    }
    if six is not None and out["collect_last_end_to6"] is not None:
        out["client_wait_after_last_collect"] = six - out["collect_last_end_to6"]
    return out, reqs


def one_run(browser, arm, args, files_by_arm):
    rec = RunRecorder()
    block_sw = arm != "live" or args.block_sw
    ctx = browser.new_context(service_workers="block" if block_sw else "allow")
    ctx.add_init_script(PROBE_JS)
    origin = "{0.scheme}://{0.netloc}".format(urllib.parse.urlsplit(args.url))
    files = files_by_arm.get(arm)

    def route(r):
        req = r.request
        path = urllib.parse.urlsplit(req.url).path
        if path == "/sync/global" and req.method in ("PUT", "POST") and not args.allow_sync_writes:
            r.fulfill(status=503, content_type="application/json", body="{}")
            return
        # Subresources only: a fulfilled *document* has no IP address space, so
        # Chromium's private-network checks would block its fetches to the
        # 10.x backend. The live index.html loads; its scripts/styles come
        # from the ref (see check_index_matches).
        if files is not None and req.method == "GET" and req.resource_type != "document":
            name = path.lstrip("/")
            if "/" not in name and name in files:
                r.fulfill(status=200, body=files[name],
                          content_type=CONTENT_TYPES.get(os.path.splitext(name)[1], "application/octet-stream"),
                          headers={"Cache-Control": "public, max-age=31536000, immutable"})
                return
        r.continue_()

    ctx.route(f"{origin}/**", route)
    page = ctx.new_page()
    page.on("request", rec.watch)
    page.on("requestfinished", lambda r: rec.finish(r))
    page.on("requestfailed", lambda r: rec.finish(r, failed=True))
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)[:200]))

    result = {"arm": arm}
    try:
        rec.phase = "cold"
        page.goto(args.url, wait_until="commit", timeout=30000)
        cold_ok = wait_for_marks(page, args.cold_timeout)
        page.wait_for_timeout(args.settle_ms)
        cold_snap = page.evaluate(SNAPSHOT_JS)
        rec.phase = "warm"
        page.reload(wait_until="commit", timeout=30000)
        warm_ok = wait_for_marks(page, args.warm_timeout)
        page.wait_for_timeout(500)
        warm_snap = page.evaluate(SNAPSHOT_JS)
    finally:
        rec.close_open()
        ctx.close()
    for phase, snap, ok in (("cold", cold_snap, cold_ok), ("warm", warm_snap, warm_ok)):
        summary, reqs = summarize_phase(snap, [r for r in rec.requests if r["phase"] == phase])
        summary["reached_6"] = ok
        result[phase] = summary
        result[phase + "_raw"] = {"samples": snap.get("samples"), "longtasks": snap.get("lt"),
                                  "requests": reqs}
    result["page_errors"] = errors
    return result


METRICS = [
    ("cold", "skeleton", "skeleton"),
    ("cold", ("cards", 1), "1 card"),
    ("cold", ("cards", 3), "3 cards"),
    ("cold", ("cards", 4), "4 cards"),
    ("cold", ("cards", 5), "5 cards"),
    ("cold", ("cards", 6), "6 cards"),
    ("cold", "sync_global_get_end", "/sync/global GET done"),
    ("cold", "collect_first_start", "first collect start"),
    ("cold", "collect_last_end_to6", "last collect end (<=6)"),
    ("cold", "client_wait_after_last_collect", "6-card minus last collect end"),
    ("cold", "collects_to6", "collects started before 6 (n)"),
    ("cold", "collect_cache_hits_to6", "collects <100ms cache hits (n)"),
    ("cold", "collect_peak_concurrency_to6", "collect peak concurrency (n)"),
    ("cold", "collect_median_dur_to6", "collect median dur"),
    ("cold", "collect_miss_median_dur_to6", "collect median dur, misses"),
    ("cold", "channel_collects_to6", "channel-upload collects before 6 (n)"),
    ("cold", "channel_slot_ms_to6", "channel-upload slot-ms before 6"),
    ("cold", "gate_queued_peak_to6", "gate queued peak (n)"),
    ("cold", "longtask_total_to6", "longtask total to 6"),
    ("cold", "longtask_count_to6", "longtask count to 6 (n)"),
    ("cold", "longtask_max_to6", "longtask max to 6"),
    ("warm", ("cards", 1), "1 card"),
    ("warm", ("cards", 6), "6 cards"),
    ("warm", "longtask_total_to6", "longtask total to 6"),
    ("warm", "longtask_max_to6", "longtask max to 6"),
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
             "", "Times in ms from navigation start (250 ms poll granularity); (n) rows are counts.", ""]
    head = "| phase | metric | " + " | ".join(f"{a} median | {a} min | {a} max | {a} n" for a in arms) + " |"
    lines += [head, "|" + "---|" * (2 + 4 * len(arms))]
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
              "| run | arm | skel | 1 | 3 | 4 | 5 | 6 | collects | cache hits | channel | longtask | warm 1 | warm 6 |",
              "|" + "---|" * 14]
    for r in results:
        c, w = r["cold"], r["warm"]
        cells = [c["skeleton"], *(c["cards"][k] for k in CARD_MARKS), c["collects_to6"],
                 c["collect_cache_hits_to6"], c["channel_collects_to6"], c["longtask_total_to6"],
                 w["cards"][1], w["cards"][6]]
        lines.append(f"| {r['run']} | {r['arm']} | " + " | ".join("-" if v is None else str(v) for v in cells) + " |")
    return "\n".join(lines) + "\n"


def launch_chromium(p, executable):
    """Launch headless Chromium; if the pinned Playwright build is not
    downloaded, fall back to the newest build in the ms-playwright cache."""
    if executable:
        return p.chromium.launch(executable_path=executable)
    try:
        return p.chromium.launch()
    except Exception as err:
        if "Executable doesn't exist" not in str(err):
            raise
    cache = pathlib.Path.home() / ".cache" / "ms-playwright"
    build = lambda x: int(x.parts[-3].rsplit("-", 1)[1])
    for pattern in ("chromium_headless_shell-*/chrome-headless-shell-linux64/chrome-headless-shell",
                    "chromium-*/chrome-linux*/chrome"):
        found = sorted(cache.glob(pattern), key=build)
        if found:
            return p.chromium.launch(executable_path=str(found[-1]))
    raise SystemExit("no Chromium found: run `playwright install chromium` or pass --chromium")


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--url", default="http://10.0.0.16:8007/")
    ap.add_argument("--runs", type=int, default=5, help="fresh contexts per arm")
    ap.add_argument("--out", default="bench-cold-load.json", help="raw JSON path; table goes to <out>.md")
    ap.add_argument("--arms", default="live", help="comma list of 'live' and/or git refs")
    ap.add_argument("--cold-timeout", type=float, default=45.0, help="seconds to wait for 6 cold cards")
    ap.add_argument("--warm-timeout", type=float, default=20.0, help="seconds to wait for 6 warm cards")
    ap.add_argument("--settle-ms", type=int, default=1500, help="idle time after cold 6 cards before reload")
    ap.add_argument("--block-sw", action="store_true", help="block service workers on the live arm too")
    ap.add_argument("--allow-sync-writes", action="store_true", help="let PUT/POST /sync/global reach the server")
    ap.add_argument("--chromium", default=os.environ.get("SMOKE_CHROMIUM"), help="Chromium executable override")
    args = ap.parse_args()

    arms = [a.strip() for a in args.arms.split(",") if a.strip()]
    files_by_arm = {a: ref_files(a) for a in arms if a != "live"}
    for ref, files in files_by_arm.items():
        check_index_matches(args.url, ref, files)
    meta = {"url": args.url, "runs": args.runs, "arms": arms,
            "started": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
            "refs": {a: subprocess.run(["git", "-C", str(REPO), "rev-parse", "--short", a],
                                       capture_output=True, text=True).stdout.strip() for a in files_by_arm}}
    meta["failed_runs"] = []
    results = []
    out = pathlib.Path(args.out)
    with sync_playwright() as p:
        browser = launch_chromium(p, args.chromium)
        try:
            for i in range(args.runs):
                # Rotate arm order each run: the scraper caches collects, so a
                # fixed order would always hand the later arm a warmer cache.
                for arm in arms[i % len(arms):] + arms[:i % len(arms)]:
                    try:
                        r = one_run(browser, arm, args, files_by_arm)
                    except Exception as err:  # one bad run (nav timeout) must not lose the rest
                        meta["failed_runs"].append({"run": i, "arm": arm, "error": str(err)[:300]})
                        print(f"[{arm} run {i}] FAILED: {str(err)[:200]}", file=sys.stderr, flush=True)
                        continue
                    r["run"] = i
                    results.append(r)
                    # Rewrite after every run so a killed bench keeps its partial data.
                    out.write_text(json.dumps({"meta": meta, "results": results}, indent=1))
                    c, w = r["cold"], r["warm"]
                    print(f"[{arm} run {i}] cold skel={c['skeleton']} cards={c['cards']} "
                          f"collects={c['collects_to6']} lt={c['longtask_total_to6']} | "
                          f"warm 1={w['cards'][1]} 6={w['cards'][6]}", flush=True)
        finally:
            browser.close()

    out.write_text(json.dumps({"meta": meta, "results": results}, indent=1))
    table = markdown(results, arms, meta)
    out.with_suffix(".md").write_text(table)
    print(table)
    return 0


if __name__ == "__main__":
    sys.exit(main())
