"""Shared Chromium launcher for Wallgarden Playwright E2E scripts and benchmarks.

Tries explicit executable / SMOKE_CHROMIUM first, then Playwright's default
launch; when Playwright's pinned build (such as the headless shell) is absent,
retries with the newest cached Chromium binary under PLAYWRIGHT_BROWSERS_PATH
or ~/.cache/ms-playwright.
"""
import glob
import os
import pathlib
import re

_REV_RE = re.compile(r"chromium(?:_headless_shell)?-(\d+)(?:[/\\]|$)")
_CACHE_PATTERNS = (
    "chromium_headless_shell-*/chrome-headless-shell-linux*/chrome-headless-shell",
    "chromium_headless_shell-*/chrome-linux/headless_shell",
    "chromium-*/chrome-linux*/chrome",
)


def _revision_key(path):
    match = _REV_RE.search(path)
    return (int(match.group(1)) if match else -1, path)


def find_cached_chromium(cache_root=None):
    if cache_root:
        root = pathlib.Path(cache_root)
    elif os.environ.get("PLAYWRIGHT_BROWSERS_PATH"):
        root = pathlib.Path(os.environ["PLAYWRIGHT_BROWSERS_PATH"])
    else:
        xdg = os.environ.get("XDG_CACHE_HOME")
        base_cache = pathlib.Path(xdg) if xdg else (pathlib.Path.home() / ".cache")
        root = base_cache / "ms-playwright"
    for pattern in _CACHE_PATTERNS:
        matches = sorted(glob.glob(str(root / pattern)), key=_revision_key)
        if matches:
            return matches[-1]
    return None


def launch_chromium(playwright, executable=None):
    override = executable or os.environ.get("SMOKE_CHROMIUM")
    if override:
        return playwright.chromium.launch(executable_path=override)
    try:
        return playwright.chromium.launch()
    except Exception as err:
        if "Executable doesn't exist" not in str(err):
            raise
    cached = find_cached_chromium()
    if cached:
        return playwright.chromium.launch(executable_path=cached)
    raise SystemExit("no Chromium found: run `playwright install chromium` or pass SMOKE_CHROMIUM/--chromium")
