"""Shared Chromium binary resolution for Wallgarden Playwright E2E scripts.

Honors SMOKE_CHROMIUM when set; otherwise uses Playwright's default binary when
installed, falling back to the newest cached ms-playwright Chromium shell so
minor playwright package/cache revision skew does not break local runs.
"""
import glob
import os
import pathlib
import re

_REV_RE = re.compile(r"-(\d+)(?:[/\\]|$)")


def _revision_key(path):
    match = _REV_RE.search(path)
    return (int(match.group(1)) if match else -1, path)


def resolve_chromium_executable(playwright):
    override = os.environ.get("SMOKE_CHROMIUM")
    if override:
        return override
    default_path = getattr(playwright.chromium, "executable_path", None)
    if default_path and os.path.exists(default_path):
        return None
    cache_root = pathlib.Path(
        os.environ.get("PLAYWRIGHT_BROWSERS_PATH") or (pathlib.Path.home() / ".cache" / "ms-playwright")
    )
    patterns = (
        "chromium_headless_shell-*/chrome-headless-shell-linux64/chrome-headless-shell",
        "chromium_headless_shell-*/chrome-linux/headless_shell",
        "chromium-*/chrome-linux/chrome",
        "chromium-*/chrome-linux64/chrome",
    )
    for pattern in patterns:
        matches = sorted(glob.glob(str(cache_root / pattern)), key=_revision_key)
        if matches:
            return matches[-1]
    return None


def launch_chromium(playwright):
    return playwright.chromium.launch(executable_path=resolve_chromium_executable(playwright))
