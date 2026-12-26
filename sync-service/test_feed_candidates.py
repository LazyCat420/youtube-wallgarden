"""
Unit tests for the feed-candidate ledger and its --days aggregate.

Pure functions only: no Mongo, no network. Runs with plain asserts so no
pytest install is needed:
    python3 test_feed_candidates.py
...and is pytest-discoverable too.
"""

from feed_candidates import aggregate_feed, normalize_row

DAY = 86_400_000
NOW = 1_800_000_000_000


def row(video_id, **over):
    base = {
        "video_id": video_id,
        "topic": "equities",
        "form": "broad",
        "channel_id": "",
        "channel_name": "",
        "title": "",
        "finance": False,
        "finance_trust": 0.0,
        "accepted": True,
        "rejected": None,
        "scam_pattern": None,
        "tickers": [],
        "drip_mode": "",
        "t": NOW - DAY,
    }
    base.update(over)
    return base


# ── normalize_row: untrusted browser input ─────────────────────────────────

def test_normalize_drops_a_row_without_video_id():
    assert normalize_row({"title": "no id"}) is None
    assert normalize_row({"video_id": "   "}) is None
    assert normalize_row("not a dict") is None


def test_normalize_clamps_and_types_fields():
    doc = normalize_row({
        "video_id": "v1",
        "title": "x" * 500,
        "finance": "yes",
        "finance_trust": 4.2,
        "accepted": 0,
        "tickers": ["aapl", "AAPL", "msft", 7, "!!"],
        "t": "123",
        "junk": "ignored",
    })
    assert doc["title"] == "x" * 240
    assert doc["finance"] is True
    assert doc["finance_trust"] == 1.0  # clamped into 0..1
    assert doc["accepted"] is False
    assert doc["tickers"] == ["AAPL", "MSFT"]  # upper, deduped, alnum only
    assert doc["t"] == 123
    assert "junk" not in doc


def test_normalize_retains_channel_gate_fields():
    doc = normalize_row({
        "video_id": "v1",
        "channel_gate": "channel-gossip",
        "channel_score": 0.81,
        "channel_evidence": {
            "score": 0.81, "titleCount": 5, "titleHitRate": 0.8,
            "nameHit": 1, "brandHit": 0, "formatMismatch": 1,
            "userNegative": 0, "musicEvidence": 0.0, "threshold": 0.45,
            "exempt": False, "junk": "ignored",
        },
    })
    assert doc["channel_gate"] == "channel-gossip"
    assert doc["channel_score"] == 0.81
    assert doc["channel_evidence"]["score"] == 0.81
    assert doc["channel_evidence"]["titleCount"] == 5.0
    assert doc["channel_evidence"]["exempt"] is False
    assert "junk" not in doc["channel_evidence"]


def test_normalize_cleans_bad_channel_evidence():
    doc = normalize_row({"video_id": "v1", "channel_gate": 7, "channel_score": "high",
                         "channel_evidence": {"score": "x", "exempt": "yes", "titleCount": True}})
    assert doc["channel_gate"] is None
    assert doc["channel_score"] is None
    assert doc["channel_evidence"] == {}


def test_clean_evidence_rejects_numeric_exempt_and_non_finite():
    doc = normalize_row({
        "video_id": "v1",
        "channel_evidence": {"exempt": 1, "score": float("nan"), "titleCount": 5},
    })
    assert doc["channel_evidence"] == {"titleCount": 5.0}


def test_normalize_keeps_negative_and_null_scores():
    assert normalize_row({"video_id": "v1"})["channel_score"] is None
    assert normalize_row({"video_id": "v1", "channel_score": -0.25})["channel_score"] == -0.25
    assert normalize_row({"video_id": "v1", "channel_score": 2})["channel_score"] == 1.0
    assert normalize_row({"video_id": "v1", "channel_score": True})["channel_score"] is None
    assert normalize_row({"video_id": "v1", "channel_score": float("nan")})["channel_score"] is None


def test_normalize_caps_tickers():
    doc = normalize_row({"video_id": "v1", "tickers": [f"T{i}" for i in range(20)]})
    assert len(doc["tickers"]) == 8


def test_normalize_rejects_bool_and_non_finite_numbers():
    doc = normalize_row({
        "video_id": "v1",
        "finance_trust": float("nan"),
        "t": True,
        "channel_score": 10 ** 400,
        "channel_evidence": {"score": 10 ** 400, "titleCount": 2},
    })
    assert doc["finance_trust"] == 0.0
    assert doc["t"] == 0
    assert doc["channel_score"] is None
    assert doc["channel_evidence"] == {"titleCount": 2.0}


def test_record_candidates_counts_overflow_as_dropped():
    import feed_candidates as fc

    class _FakeCollection:
        def __init__(self):
            self.ops = []

        def create_index(self, keys, **kwargs):
            pass

        def bulk_write(self, ops, ordered=False):
            self.ops.extend(ops)

    fake = _FakeCollection()
    original = fc._get_collection
    fc._get_collection = lambda: fake
    try:
        rows = [{"video_id": f"v{i}"} for i in range(fc.MAX_ROWS_PER_REQUEST + 2)]
        out = fc.record_candidates(rows)
    finally:
        fc._get_collection = original
    assert out == {
        "received": fc.MAX_ROWS_PER_REQUEST + 2,
        "stored": fc.MAX_ROWS_PER_REQUEST,
        "dropped": 2,
    }
    assert len(fake.ops) == fc.MAX_ROWS_PER_REQUEST


# ── aggregate_feed: the --days yield ───────────────────────────────────────

def test_empty_window_is_zero_not_an_error():
    out = aggregate_feed([], 14, now_ms=NOW)
    assert out["candidates"] == 0
    assert out["finance_share"] == 0.0
    assert out["distinct_finance_channels"] == 0
    assert out["accepted_finance_videos"] == 0
    assert out["distinct_tickers"] == 0


def test_window_bounds_each_row():
    rows = [
        row("old", finance=True, t=NOW - 20 * DAY),
        row("in", finance=True, t=NOW - 2 * DAY),
    ]
    out = aggregate_feed(rows, 7, now_ms=NOW)
    assert out["candidates"] == 1
    assert out["finance_candidates"] == 1
    assert out["finance_share"] == 1.0


def test_finance_share_counts_supply_not_only_accepted():
    rows = [
        row("f1", finance=True, accepted=True, channel_id="c1", tickers=["AAPL"]),
        row("f2", finance=True, accepted=False, rejected="finance-scam",
            scam_pattern="finance-scam", channel_id="c2"),
        row("f3", finance=True, accepted=True, channel_id="c1", tickers=["MSFT"]),
        row("n1", finance=False, accepted=True, channel_id="c3"),
        row("n2", finance=False, accepted=False, rejected="low-views", channel_id="c4"),
    ]
    out = aggregate_feed(rows, 14, now_ms=NOW)
    assert out["candidates"] == 5
    assert out["finance_candidates"] == 3
    assert out["finance_share"] == 0.6
    assert out["distinct_finance_channels"] == 2  # c1 counted once, c2 once
    assert out["accepted_finance_videos"] == 2  # f1, f3
    assert out["tickers"] == ["AAPL", "MSFT"]
    assert out["distinct_tickers"] == 2
    assert out["scam_rejections"] == {"finance-scam": 1}
    assert out["rejections"] == {"finance-scam": 1, "low-views": 1}
    assert out["forms"] == {"broad": 5}


def test_channels_fall_back_to_name_and_ignore_empty_keys():
    rows = [
        row("f1", finance=True, channel_name="Market Desk"),
        row("f2", finance=True, channel_name="Market Desk"),
        row("f3", finance=True),
    ]
    out = aggregate_feed(rows, 14, now_ms=NOW)
    assert out["distinct_finance_channels"] == 1  # the name, not the empty key


def test_drip_modes_and_forms_are_separated():
    rows = [
        row("a", form="liked-channel-finance", drip_mode="finance"),
        row("b", form="broad", drip_mode="finance"),
        row("c", form="broad", drip_mode="overall"),
    ]
    out = aggregate_feed(rows, 14, now_ms=NOW)
    assert out["forms"] == {"broad": 2, "liked-channel-finance": 1}
    assert out["drip_modes"] == {"finance": 2, "overall": 1}


def test_tickers_only_from_accepted_finance_rows():
    rows = [
        row("f1", finance=True, accepted=True, tickers=["AAPL"]),
        row("f2", finance=True, accepted=False, rejected="finance-scam",
            scam_pattern="finance-scam", tickers=["SCAM"]),
        row("n1", finance=False, accepted=True, tickers=["NOTFIN"]),
    ]
    out = aggregate_feed(rows, 14, now_ms=NOW)
    assert out["tickers"] == ["AAPL"]
    assert out["distinct_tickers"] == 1


def test_normalize_clamps_negative_and_rejects_int64_overflow():
    assert normalize_row({"video_id": "v1", "t": -500})["t"] == 0
    assert normalize_row({"video_id": "v1", "t": 2**63})["t"] == 0
    assert normalize_row({"video_id": "v1", "t": -(2**63) - 1})["t"] == 0
    assert normalize_row({"video_id": "v1", "t": 2**63 - 1})["t"] == 2**63 - 1


def test_record_candidates_deduplicates_batch_keeping_latest():
    import feed_candidates as fc

    class _FakeCollection:
        def __init__(self):
            self.ops = []

        def create_index(self, keys, **kwargs):
            pass

        def bulk_write(self, ops, ordered=False):
            self.ops.extend(ops)

    fake = _FakeCollection()
    original = fc._get_collection
    fc._get_collection = lambda: fake
    try:
        rows = [
            {"video_id": "v1", "topic": "equities", "form": "broad", "title": "first", "t": 100},
            {"video_id": "v1", "topic": "equities", "form": "broad", "title": "latest", "t": 200},
            {"video_id": "v2", "topic": "equities", "form": "broad", "title": "other", "t": 150},
        ]
        out = fc.record_candidates(rows)
    finally:
        fc._get_collection = original
    assert out == {"received": 3, "stored": 2, "dropped": 1}
    assert len(fake.ops) == 2
    by_vid = {op._filter["video_id"]: op._doc["$set"] for op in fake.ops}
    assert by_vid["v1"]["title"] == "latest"
    assert by_vid["v1"]["t"] == 200


def test_get_collection_read_only_and_ensure_indexes_retry_and_dup():
    import feed_candidates as fc
    from pymongo.errors import DuplicateKeyError

    class _FakeCol:
        def __init__(self, fail_mode=None, docs=None):
            self.fail_mode = fail_mode
            self.indexes = []
            self.create_calls = 0
            self.ops = []
            self.docs = list(docs or [])
            self.deleted_ids = []

        def create_index(self, keys, **kwargs):
            self.create_calls += 1
            if self.fail_mode == "dup_unique" and kwargs.get("unique"):
                raise DuplicateKeyError("legacy duplicate key")
            if self.fail_mode == "transient":
                raise RuntimeError("transient network timeout")
            self.indexes.append((keys, kwargs))

        def find(self, flt, proj=None):
            return list(self.docs)

        def delete_many(self, flt):
            ids = set(flt.get("_id", {}).get("$in", []))
            self.deleted_ids.extend(ids)
            self.docs = [d for d in self.docs if d.get("_id") not in ids]

        def bulk_write(self, ops, ordered=False):
            self.ops.extend(ops)

    class _FakeClient:
        def __init__(self, col):
            self._col = col

        def __getitem__(self, name):
            return {fc.COLLECTION: self._col}

    orig_client = fc._client
    orig_ensured = set(fc._ensured_indexes)
    try:
        # Read-only load_candidates must issue 0 create_index calls.
        col = _FakeCol()
        fc._client = _FakeClient(col)
        fc._ensured_indexes.clear()
        assert fc.load_candidates(7, now_ms=NOW) == []
        assert col.create_calls == 0

        # Write path record_candidates creates both indexes once.
        fc.record_candidates([{"video_id": "v1", "t": NOW}])
        fc.record_candidates([{"video_id": "v2", "t": NOW}])
        assert col.indexes == [
            ([("video_id", 1), ("topic", 1), ("form", 1)], {"unique": True}),
            ([("t", -1)], {}),
        ]
        assert col.create_calls == 2

        # Permanent DuplicateKeyError skips unique index permanently while creating t_desc.
        dup_col = _FakeCol(fail_mode="dup_unique")
        fc._client = _FakeClient(dup_col)
        fc._ensured_indexes.clear()
        fc.record_candidates([{"video_id": "v1", "t": NOW}])
        fc.record_candidates([{"video_id": "v2", "t": NOW}])
        assert dup_col.indexes == [([("t", -1)], {})]
        assert dup_col.create_calls == 2

        # Transient error blocks unindexed bulk_write and retries cleanly on recovery.
        tr_col = _FakeCol(fail_mode="transient")
        fc._client = _FakeClient(tr_col)
        fc._ensured_indexes.clear()
        res_fail = fc.record_candidates([{"video_id": "v1", "t": NOW}])
        assert res_fail == {"received": 1, "stored": 0, "dropped": 1}
        assert tr_col.ops == []
        assert tr_col.indexes == []
        tr_col.fail_mode = None
        res_ok = fc.record_candidates([{"video_id": "v1", "t": NOW}])
        assert res_ok == {"received": 1, "stored": 1, "dropped": 0}
        assert len(tr_col.ops) == 1
        assert tr_col.indexes == [
            ([("video_id", 1), ("topic", 1), ("form", 1)], {"unique": True}),
            ([("t", -1)], {}),
        ]

        # deduplicate_candidates removes older duplicate rows and re-creates unique index.
        legacy_col = _FakeCol(
            docs=[
                {"_id": "old", "video_id": "v1", "topic": "eq", "form": "broad", "t": 100},
                {"_id": "new", "video_id": "v1", "topic": "eq", "form": "broad", "t": 200},
                {"_id": "solo", "video_id": "v2", "topic": "eq", "form": "broad", "t": 150},
            ]
        )
        fc._ensured_indexes.add("video_topic_form_unique")
        dedup_res = fc.deduplicate_candidates(legacy_col)
        assert dedup_res == {"deleted": 1, "indexes_ready": True}
        assert legacy_col.deleted_ids == ["old"]
        assert {d["_id"] for d in legacy_col.docs} == {"new", "solo"}
        assert any(kwargs.get("unique") for _, kwargs in legacy_col.indexes)
    finally:
        fc._client = orig_client
        fc._ensured_indexes.clear()
        fc._ensured_indexes.update(orig_ensured)


if __name__ == "__main__":
    tests = [v for k, v in sorted(globals().items()) if k.startswith("test_") and callable(v)]
    for test in tests:
        test()
        print(f"ok {test.__name__}")
    print(f"\n{len(tests)} feed-candidate tests passed")
