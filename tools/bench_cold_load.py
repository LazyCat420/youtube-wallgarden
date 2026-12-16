#!/usr/bin/env python3
"""
Cold/warm first-row latency bench for the Wallgarden Discovery Feed.

Each run opens a FRESH browser context (empty localStorage/IndexedDB/cache =
cold), loads the dashboard, and records - relative to navigation start - when
the first skeleton card and the 1st/3rd/4th/5th/6th real cards appear in
#suggestions-grid (in-page 250 ms poll), plus PerformanceObserver('longtask')
entries and the scraper gate state (_scraperInFlight / _scraperWaitQueue).
It then reloads the same page once (warm: same context, so localStorage,
IndexedDB AND the browser HTTP cache are warm) and records the same marks.
Every /scraper/* and /sync/* request is logged with its start offset,
duration, HTTP status and outcome (ok / http_error / failed / pending).

Cutoff: each phase is snapshotted once, when 6 cards appear or the phase
deadline (--cold-timeout / --warm-timeout) passes. reached_6, every mark and
every "to6" request/long-task stat come from that one snapshot; marks first
seen during the following settle window are reported apart as
cards_after_cutoff and never enter the latency stats. Collect durations and
completion counts use only requests that returned a <400 status by the
cutoff; failed, HTTP-error and still-open collects are counted separately.
"fast" collects (<100 ms) are a response-time heuristic for scraper cache
hits, not a cache signal.

Arms (--arms, comma-separated, interleaved per run so backend drift hits all
arms alike):
  live      the deployed bundle exactly as served by --url
  <gitref>  the live index.html, with its scripts/styles replaced by that
            commit's app/ files (app.js served unminified in place of
            app.min.js, app.css in place of app.min.css), so /scraper, /sync,
            /api still hit the live backend. A warning is printed when the
            ref's index.html differs from live beyond ?v= pins, and a run
            that served no ref asset fails instead of silently measuring the
            deployed bundle. Service workers are blocked for ref arms.

--url is resolved (redirects followed) before the bench starts; ref assets
are substituted on that origin only, and a run whose page lands on any other
origin fails. Writes to the shared /sync/global document (PUT/POST) are
answered 503 locally on EVERY origin unless --allow-sync-writes, so
benchmarking never mutates the real profile: an in-page fetch/sendBeacon shim
plus a CDP Fetch interception on the page. Playwright's own route() is not
used because it disables the browser HTTP cache for the whole context; the
CDP session pauses only the /sync/global and ref-asset URLs, so the live
arm's warm reload uses the HTTP cache as a returning visitor would. Ref-arm
app assets are re-served by interception on every load (no HTTP/V8 code
cache for them), so warm live-vs-ref deltas include that difference.

Run (from the youtube-wallgarden dir):
  /home/lazycat/github/projects/sun/.agents/bin/testrun --max-time 20m -- \
      .venv/bin/python tools/bench_cold_load.py --runs 5 --out /tmp/wg-bench.json
  ... --arms ff514a7,ece6a19      # A/B two commits against the live backend
Outputs <out> (raw JSON) and <out minus .json>.md (median/min/max table).
"""
import argparse
import base64
import json
import os
import pathlib
import re
import subprocess
import sys
import time
import urllib.parse
import urllib.request

from playwright.sync_api import Error as PlaywrightError
from playwright.sync_api import sync_playwright

from bench_cold_report import CARD_MARKS, FAST_COLLECT_MS, SYNC_WRITE_PATH, markdown, summarize_phase

REPO = pathlib.Path(__file__).resolve().parent.parent
COLLECT_FIELDS = ("query", "channels", "sort", "sp", "limit", "stream")
SYNC_WRITE_METHODS = ("PUT", "POST")

# Installed before any page script on every navigation (cold load and reload).
PROBE_JS = r"""
(() => {
  const T = window.__wgBench = { skeleton: null, cards: {}, samples: [], lt: [], ltErr: null, guarded: [] };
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

# In-page half of the sync-write guard (installed after PROBE_JS). It also
# catches the pagehide sendBeacon, a keepalive request that can outlive the
# document; NetGuard below is the network-level backstop.
GUARD_JS = r"""
(() => {
  const PATH = %s, METHODS = %s;
  const isWrite = (url, method) => {
    try {
      return new URL(String(url), location.href).pathname === PATH
        && METHODS.includes(String(method || "GET").toUpperCase());
    } catch (e) { return false; }
  };
  const note = (via, method) => {
    if (window.__wgBench) window.__wgBench.guarded.push([Math.round(performance.now()), via, method]);
  };
  const origFetch = window.fetch;
  window.fetch = function (input, init) {
    const isReq = typeof Request !== "undefined" && input instanceof Request;
    const method = (init && init.method) || (isReq ? input.method : "GET");
    if (isWrite(isReq ? input.url : input, method)) {
      note("fetch", method);
      return Promise.resolve(new Response("{}", { status: 503, headers: { "Content-Type": "application/json" } }));
    }
    return origFetch.apply(this, arguments);
  };
  if (navigator.sendBeacon) {
    const origBeacon = navigator.sendBeacon.bind(navigator);
    navigator.sendBeacon = (url, data) => {
      if (isWrite(url, "POST")) { note("beacon", "POST"); return true; }
      return origBeacon(url, data);
    };
  }
})();
""" % (json.dumps(SYNC_WRITE_PATH), json.dumps(list(SYNC_WRITE_METHODS)))

SNAPSHOT_JS = ("() => Object.assign({ timeOrigin: performance.timeOrigin, now: Math.round(performance.now()) },"
               " window.__wgBench || {})")


DEFAULT_PORTS = {"http": 80, "https": 443}


def origin_of(url):
    """Canonical origin: lowercase scheme/host, trailing dot stripped, default
    port omitted (matching Chromium's serialization) and IPv6 bracketed."""
    parts = urllib.parse.urlsplit(url)
    scheme = parts.scheme.lower()
    host = (parts.hostname or "").lower().rstrip(".")
    if not scheme or not host:
        return f"{scheme}://{parts.netloc.lower()}"
    try:
        port = parts.port
    except ValueError:
        port = None
    if port is None or port == DEFAULT_PORTS.get(scheme):
        netloc = host
    else:
        netloc = f"{host}:{port}"
    if ":" in host:
        netloc = f"[{host}]" + netloc[len(host):]
    return f"{scheme}://{netloc}"


def fetch_dashboard(url):
    """Final URL (after redirects) and body of the dashboard index, so the
    substitution origin is the dashboard's real origin, not just --url's."""
    with urllib.request.urlopen(url, timeout=15) as resp:
        return resp.geturl(), resp.read().decode("utf-8", "replace")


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


def check_index_matches(live_index, ref, files):
    """Ref arms keep the live index.html, so warn when the ref's index differs
    from it beyond the ?v= asset pins (the A/B would then be mixed)."""
    strip = lambda text: re.sub(r"\?v=[^\"'&]+", "", text)
    if strip(live_index) != strip(files.get("index.html", b"").decode("utf-8", "replace")):
        print(f"WARNING: {ref}:app/index.html differs from the live index beyond ?v= pins; "
              "the ref arm still loads the live index.html", file=sys.stderr)


CONTENT_TYPES = {".js": "application/javascript", ".css": "text/css", ".html": "text/html",
                 ".json": "application/json", ".png": "image/png", ".txt": "text/plain"}


def _fetch_pattern(text):
    """Escape CDP Fetch urlPattern wildcards ('*', '?') and the escape char."""
    return re.sub(r"([*?\\])", r"\\\1", text)


def _fulfill(status, content_type, body, immutable=False):
    headers = [{"name": "Content-Type", "value": content_type}]
    if immutable:
        headers.append({"name": "Cache-Control", "value": "public, max-age=31536000, immutable"})
    return {"responseCode": status, "responseHeaders": headers,
            "body": base64.b64encode(body).decode("ascii")}


class NetGuard:
    """Network-level sync-write guard and ref-arm asset substitution on a raw
    CDP Fetch session for the page. Unlike Playwright's route(), this leaves
    the browser HTTP cache enabled: only the patterns below are paused. The
    write pattern has no origin, so a redirect elsewhere cannot escape it;
    ref assets are substituted only on the resolved dashboard origin."""

    def __init__(self, page, origin, files, block_writes):
        self.origin = origin
        self.files = files or {}
        self.block_writes = block_writes
        self.phase = None
        self.blocked = []  # [phase, method, url] of writes answered 503
        self.served = []   # [phase, name] of ref assets fulfilled
        self.errors = []
        patterns = [{"urlPattern": "*" + _fetch_pattern(SYNC_WRITE_PATH) + "*"}] if block_writes else []
        patterns += [{"urlPattern": f"{_fetch_pattern(origin)}/{_fetch_pattern(name)}*"} for name in self.files]
        self.cdp = None
        if patterns:
            self.cdp = page.context.new_cdp_session(page)
            self.cdp.on("Fetch.requestPaused", self._paused)
            self.cdp.send("Fetch.enable", {"patterns": patterns})

    def _paused(self, event):
        req = event["request"]
        try:
            reply = self._reply(req["method"], req["url"], event.get("resourceType"))
            if reply is None:
                self.cdp.send("Fetch.continueRequest", {"requestId": event["requestId"]})
            else:
                self.cdp.send("Fetch.fulfillRequest", dict(reply, requestId=event["requestId"]))
        except PlaywrightError as err:  # page torn down while the request was paused
            self.errors.append(f"{req['method']} {req['url']}: {str(err)[:200]}")

    def _reply(self, method, url, resource_type):
        parts = urllib.parse.urlsplit(url)
        if self.block_writes and parts.path == SYNC_WRITE_PATH and method in SYNC_WRITE_METHODS:
            self.blocked.append([self.phase, method, url])
            return _fulfill(503, "application/json", b"{}")
        # Subresources only: a fulfilled *document* has no IP address space, so
        # Chromium's private-network checks would block its fetches to the
        # 10.x backend. The live index.html loads; its scripts/styles come
        # from the ref (see check_index_matches).
        name = parts.path.lstrip("/")
        if method == "GET" and resource_type != "Document" and origin_of(url) == self.origin and name in self.files:
            self.served.append([self.phase, name])
            return _fulfill(200, CONTENT_TYPES.get(os.path.splitext(name)[1], "application/octet-stream"),
                            self.files[name], immutable=True)
        return None


def classify_collect(request):
    """Collect form from the POST body. A body that is not a JSON object is
    kept as kind 'unknown' with the parse error, so the summary counts it."""
    try:
        raw = request.post_data
        body = json.loads(raw) if raw else None
    except ValueError as err:  # malformed JSON or a non-UTF-8 body
        return {"kind": "unknown", "parse_error": f"{type(err).__name__}: {str(err)[:200]}"}
    if not isinstance(body, dict):
        return {"kind": "unknown", "parse_error": f"body is {type(body).__name__}, not a JSON object"}
    # Channel-upload collects (syncFeeds / liked-channel supply) vs topic search forms.
    return {"kind": "channel" if body.get("channels") else "topic",
            "body": {k: body.get(k) for k in COLLECT_FIELDS if body.get(k) is not None}}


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
        if path == "/scraper/collect":
            entry.update(classify_collect(request))
        self._open[id(request)] = entry
        self.requests.append(entry)

    def response(self, response):
        entry = self._open.get(id(response.request))
        if entry is not None:
            entry["status"] = response.status

    def finish(self, request, failed=False):
        entry = self._open.pop(id(request), None)
        if entry is None:
            return
        if failed:
            entry["outcome"] = "failed"
            entry["failure"] = request.failure
        else:
            status = entry.get("status")
            entry["outcome"] = "ok" if status is not None and status < 400 else "http_error"
        timing = request.timing
        if timing and timing.get("startTime", -1) > 0:
            entry["wall_start"] = timing["startTime"]
            if timing.get("responseEnd", -1) >= 0:
                entry["dur"] = round(timing["responseEnd"])
        if "dur" not in entry:
            entry["dur"] = round(time.time() * 1000.0 - entry["wall_start"])

    def close_open(self):
        """Requests still in flight at teardown: duration so far, outcome pending."""
        now = time.time() * 1000.0
        for entry in self._open.values():
            entry["outcome"] = "pending"
            entry["dur"] = round(now - entry["wall_start"])
        self._open.clear()


def wait_for_marks(page, deadline_s, want=6):
    end = time.time() + deadline_s
    while time.time() < end:
        page.wait_for_timeout(250)
        try:
            done = page.evaluate(f"() => !!(window.__wgBench && window.__wgBench.cards[{want}] !== undefined)")
        except PlaywrightError:  # navigation in flight
            done = False
        if done:
            return


def require_origin(page, origin):
    """Fail the run rather than measure a page that left the dashboard origin."""
    actual = origin_of(page.url)
    if actual != origin:
        raise RuntimeError(f"page is on {page.url}, expected origin {origin}")


def measure(page, deadline_s, settle_ms, origin):
    """Wait for 6 cards up to the deadline and snapshot once at that cutoff
    (success and every mark come from this snapshot), then settle and
    snapshot again for the raw trace and the separate after-cutoff marks."""
    wait_for_marks(page, deadline_s)
    cut = page.evaluate(SNAPSHOT_JS)
    page.wait_for_timeout(settle_ms)
    late = page.evaluate(SNAPSHOT_JS)
    require_origin(page, origin)
    return cut, late


def one_run(browser, arm, args, files_by_arm):
    rec = RunRecorder()
    block_sw = arm != "live" or args.block_sw
    ctx = browser.new_context(service_workers="block" if block_sw else "allow")
    ctx.add_init_script(PROBE_JS)
    if not args.allow_sync_writes:
        ctx.add_init_script(GUARD_JS)
    errors = []
    snaps = {}
    try:
        page = ctx.new_page()
        guard = NetGuard(page, args.origin, files_by_arm.get(arm), not args.allow_sync_writes)
        page.on("request", rec.watch)
        page.on("response", rec.response)
        page.on("requestfinished", rec.finish)
        page.on("requestfailed", lambda r: rec.finish(r, failed=True))
        page.on("pageerror", lambda e: errors.append(str(e)[:200]))
        for phase, timeout_s, settle_ms in (("cold", args.cold_timeout, args.settle_ms),
                                            ("warm", args.warm_timeout, 500)):
            rec.phase = guard.phase = phase
            if phase == "cold":
                page.goto(args.url, wait_until="commit", timeout=30000)
            else:
                page.reload(wait_until="commit", timeout=30000)
            require_origin(page, args.origin)
            snaps[phase] = measure(page, timeout_s, settle_ms, args.origin)
        # Leave the dashboard while the guard is still installed, so its
        # pagehide sync beacon is caught too and not sent at context close.
        rec.phase = guard.phase = "teardown"
        page.goto("about:blank", timeout=30000)
        page.wait_for_timeout(300)
    finally:
        rec.close_open()
        ctx.close()
    if guard.files and not guard.served:
        raise RuntimeError(f"ref arm {arm} served no ref asset; it would have measured the deployed bundle")

    result = {"arm": arm, "page_errors": errors, "blocked_sync_writes": guard.blocked,
              "ref_assets_served": guard.served, "guard_errors": guard.errors}
    for phase, (cut, late) in snaps.items():
        summary, reqs = summarize_phase(cut, late, [r for r in rec.requests if r["phase"] == phase])
        result[phase] = summary
        result[phase + "_raw"] = {"cutoff": summary["cutoff"], "samples": late.get("samples"),
                                  "longtasks": late.get("lt"), "guarded": late.get("guarded"),
                                  "requests": reqs}
    return result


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
    ap.add_argument("--settle-ms", type=int, default=1500, help="idle time after the cold cutoff before reload")
    ap.add_argument("--block-sw", action="store_true", help="block service workers on the live arm too")
    ap.add_argument("--allow-sync-writes", action="store_true", help="let PUT/POST /sync/global reach the server")
    ap.add_argument("--chromium", default=os.environ.get("SMOKE_CHROMIUM"), help="Chromium executable override")
    args = ap.parse_args()

    requested_url = args.url
    args.url, live_index = fetch_dashboard(requested_url)
    args.origin = origin_of(args.url)
    if args.url != requested_url:
        print(f"note: {requested_url} redirects to {args.url}; benchmarking origin {args.origin}", file=sys.stderr)
    arms = [a.strip() for a in args.arms.split(",") if a.strip()]
    files_by_arm = {a: ref_files(a) for a in arms if a != "live"}
    for ref, files in files_by_arm.items():
        check_index_matches(live_index, ref, files)
    meta = {"url": args.url, "url_requested": requested_url, "origin": args.origin, "runs": args.runs, "arms": arms,
            "started": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
            "warm_mode": ("same-context reload: storage and browser HTTP cache warm; ref-arm app assets are "
                          "re-served by interception each load (no HTTP/V8 code cache for them)"),
            "write_guard": ("allowed (--allow-sync-writes)" if args.allow_sync_writes else
                            "PUT/POST /sync/global answered 503 locally on every origin "
                            "(in-page fetch/sendBeacon shim + CDP Fetch)"),
            "fast_collect_ms": FAST_COLLECT_MS,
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
                          f"reached6={c['reached_6']} collects={c['collects_to6']} "
                          f"(ok {c['collects_ok_to6']}, err {c['collects_error_to6']}, "
                          f"open {c['collects_open_at_cutoff']}) lt={c['longtask_total_to6']} | "
                          f"warm 1={w['cards'][1]} 6={w['cards'][6]} reached6={w['reached_6']}", flush=True)
        finally:
            browser.close()

    out.write_text(json.dumps({"meta": meta, "results": results}, indent=1))
    table = markdown(results, arms, meta)
    out.with_suffix(".md").write_text(table)
    print(table)
    return 0


if __name__ == "__main__":
    sys.exit(main())
