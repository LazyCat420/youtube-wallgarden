"""Unit tests for shared Playwright Chromium fallback launcher."""
import os
import pathlib
import sys
from unittest.mock import Mock

import pytest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import _playwright_chromium as launcher


def test_launch_uses_explicit_or_env_override(monkeypatch):
    p = Mock()
    monkeypatch.setenv("SMOKE_CHROMIUM", "/env/chrome")
    launcher.launch_chromium(p)
    p.chromium.launch.assert_called_once_with(executable_path="/env/chrome")

    p.reset_mock()
    launcher.launch_chromium(p, executable="/cli/chrome")
    p.chromium.launch.assert_called_once_with(executable_path="/cli/chrome")


def test_launch_tries_default_first_and_retries_with_newest_shell(tmp_path, monkeypatch):
    monkeypatch.delenv("SMOKE_CHROMIUM", raising=False)
    monkeypatch.setenv("PLAYWRIGHT_BROWSERS_PATH", str(tmp_path))
    old_shell = tmp_path / "chromium_headless_shell-999/chrome-headless-shell-linux64/chrome-headless-shell"
    new_shell = tmp_path / "chromium_headless_shell-1248/chrome-headless-shell-linux64/chrome-headless-shell"
    for f in (old_shell, new_shell):
        f.parent.mkdir(parents=True, exist_ok=True)
        f.write_text("")

    sentinel = object()
    p = Mock()
    p.chromium.launch.side_effect = [RuntimeError("Executable doesn't exist at /missing/headless_shell"), sentinel]
    assert launcher.launch_chromium(p) is sentinel
    assert p.chromium.launch.call_count == 2
    assert p.chromium.launch.call_args_list[0].kwargs == {}
    assert p.chromium.launch.call_args_list[1].kwargs == {"executable_path": str(new_shell)}


def test_launch_falls_back_to_full_chromium_when_no_shell_installed(tmp_path, monkeypatch):
    monkeypatch.delenv("SMOKE_CHROMIUM", raising=False)
    monkeypatch.setenv("PLAYWRIGHT_BROWSERS_PATH", str(tmp_path))
    full_bin = tmp_path / "chromium-1248/chrome-linux64/chrome"
    full_bin.parent.mkdir(parents=True, exist_ok=True)
    full_bin.write_text("")

    sentinel = object()
    p = Mock()
    # Even when executable_path points at the installed full binary, Playwright's
    # default headless launch still fails if headless_shell was skipped (--no-shell).
    p.chromium.executable_path = str(full_bin)
    p.chromium.launch.side_effect = [RuntimeError("Executable doesn't exist at /missing/headless_shell"), sentinel]
    assert launcher.launch_chromium(p) is sentinel
    assert p.chromium.launch.call_args_list[1].kwargs == {"executable_path": str(full_bin)}


def test_launch_reraises_non_missing_executable_errors(monkeypatch):
    monkeypatch.delenv("SMOKE_CHROMIUM", raising=False)
    p = Mock()
    p.chromium.launch.side_effect = RuntimeError("sandbox permission denied")
    with pytest.raises(RuntimeError, match="sandbox permission denied"):
        launcher.launch_chromium(p)


def test_find_cached_chromium_honors_xdg_cache_home(tmp_path, monkeypatch):
    monkeypatch.delenv("PLAYWRIGHT_BROWSERS_PATH", raising=False)
    monkeypatch.setenv("XDG_CACHE_HOME", str(tmp_path))
    full_bin = tmp_path / "ms-playwright/chromium-1248/chrome-linux64/chrome"
    full_bin.parent.mkdir(parents=True, exist_ok=True)
    full_bin.write_text("")
    assert launcher.find_cached_chromium() == str(full_bin)


def test_find_cached_chromium_supports_linux_arm64_headless_shell(tmp_path):
    arm_shell = tmp_path / "chromium_headless_shell-1248/chrome-headless-shell-linux-arm64/chrome-headless-shell"
    arm_shell.parent.mkdir(parents=True, exist_ok=True)
    arm_shell.write_text("")
    assert launcher.find_cached_chromium(str(tmp_path)) == str(arm_shell)
