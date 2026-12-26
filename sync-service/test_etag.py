"""Tests for ETag / If-None-Match 304 Not Modified on GET /sync/{profile}."""

import os
from fastapi import Response


class _FakeReq:
    def __init__(self, headers=None):
        self.headers = headers or {}


def test_get_state_etag_and_304_not_modified():
    os.environ.setdefault("MONGO_URI", "mongodb://localhost:27017/?serverSelectionTimeoutMS=1")
    import main as sync_main
    fake_doc = {
        "updatedAt": "2026-12-25T02:00:00+00:00",
        "ratings": {"vid1": {"r": 5, "t": 100}},
    }
    orig_loader = sync_main._load_state_doc
    try:
        sync_main._load_state_doc = lambda: fake_doc

        resp = Response()
        body = sync_main.get_state("global", request=_FakeReq(), response=resp)
        assert isinstance(body, dict)
        assert body["updatedAt"] == "2026-12-25T02:00:00+00:00"
        assert body["fields"]["ratings"] == {"vid1": {"r": 5, "t": 100}}
        assert resp.headers.get("etag") == '"2026-12-25T02:00:00+00:00"'

        r304 = sync_main.get_state(
            "global",
            request=_FakeReq({"if-none-match": '"2026-12-25T02:00:00+00:00"'}),
            response=Response(),
        )
        assert isinstance(r304, Response) and r304.status_code == 304
        assert r304.headers.get("etag") == '"2026-12-25T02:00:00+00:00"'

        r304_weak = sync_main.get_state(
            "global",
            request=_FakeReq({"if-none-match": 'W/"2026-12-25T02:00:00+00:00"'}),
            response=Response(),
        )
        assert isinstance(r304_weak, Response) and r304_weak.status_code == 304

        r304_list = sync_main.get_state(
            "global",
            request=_FakeReq({"if-none-match": '"old-tag", W/"2026-12-25T02:00:00+00:00"'}),
            response=Response(),
        )
        assert isinstance(r304_list, Response) and r304_list.status_code == 304

        r304_star = sync_main.get_state(
            "global",
            request=_FakeReq({"if-none-match": "*"}),
            response=Response(),
        )
        assert isinstance(r304_star, Response) and r304_star.status_code == 304

        # Comma inside a distinct quoted entity tag must NOT cause a false 304
        r200_comma = sync_main.get_state(
            "global",
            request=_FakeReq({"if-none-match": '"other,2026-12-25T02:00:00+00:00"'}),
            response=Response(),
        )
        assert isinstance(r200_comma, dict) and r200_comma["updatedAt"] == "2026-12-25T02:00:00+00:00"

        # RFC 9110 §5.6.1.2 empty comma-separated list members outside quotes are ignored
        r304_empty_members = sync_main.get_state(
            "global",
            request=_FakeReq({"if-none-match": ', "old", , "2026-12-25T02:00:00+00:00", '}),
            response=Response(),
        )
        assert isinstance(r304_empty_members, Response) and r304_empty_members.status_code == 304

        fake_doc = {
            "updatedAt": "2026-12-25T02:05:00+00:00",
            "ratings": {"vid1": {"r": 5, "t": 200}},
        }
        resp2 = Response()
        body2 = sync_main.get_state(
            "global",
            request=_FakeReq({"if-none-match": '"2026-12-25T02:00:00+00:00"'}),
            response=resp2,
        )
        assert isinstance(body2, dict)
        assert body2["updatedAt"] == "2026-12-25T02:05:00+00:00"
        assert resp2.headers.get("etag") == '"2026-12-25T02:05:00+00:00"'
    finally:
        sync_main._load_state_doc = orig_loader


class _MultiHeaderHeaders:
    def __init__(self, values):
        self._values = list(values)

    def getlist(self, key):
        return self._values if key.lower() == "if-none-match" else []

    def get(self, key, default=None):
        return self._values[0] if key.lower() == "if-none-match" and self._values else default


def test_get_state_joins_multiple_if_none_match_headers():
    os.environ.setdefault("MONGO_URI", "mongodb://localhost:27017/?serverSelectionTimeoutMS=1")
    import main as sync_main

    fake_doc = {
        "updatedAt": "2026-12-25T02:00:00+00:00",
        "ratings": {"vid1": {"r": 5, "t": 100}},
    }
    orig_loader = sync_main._load_state_doc
    try:
        sync_main._load_state_doc = lambda: fake_doc
        req = _FakeReq(_MultiHeaderHeaders(['"old-tag"', '"2026-12-25T02:00:00+00:00"']))
        r304 = sync_main.get_state("global", request=req, response=Response())
        assert isinstance(r304, Response) and r304.status_code == 304
    finally:
        sync_main._load_state_doc = orig_loader


def test_nginx_sync_location_allows_if_none_match_and_16m_body():
    conf_path = os.path.join(os.path.dirname(__file__), "..", "nginx.conf")
    with open(conf_path, encoding="utf-8") as fh:
        text = fh.read()
    start = text.index("location /sync/ {")
    end = text.index("location /vllm/ {", start)
    sync_block = text[start:end]
    assert "client_max_body_size 16m;" in sync_block
    allow_lines = [
        line for line in sync_block.splitlines() if "Access-Control-Allow-Headers" in line and "add_header" in line
    ]
    assert len(allow_lines) == 2
    assert all("If-None-Match" in line for line in allow_lines)


if __name__ == "__main__":
    test_get_state_etag_and_304_not_modified()
    test_get_state_joins_multiple_if_none_match_headers()
    test_nginx_sync_location_allows_if_none_match_and_16m_body()
    print("All ETag tests passed.")
