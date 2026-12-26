"""Regression tests for sync-service CAS, BSON sanitization, brain_graph, and signal_merge."""

import json
import os
import time

import bson

os.environ.setdefault("MONGO_URI", "mongodb://localhost:27017/?serverSelectionTimeoutMS=1")

from brain_graph import (
    _video_topic_labels,
    classify_music_video,
    extract_discriminating_facets,
    extract_music_likes_feed,
    ground_topics_algorithmically,
    is_broad_or_noisy_topic,
    rank_brain_topics,
)
from main import _merge_channel_profiles, _merge_fields, _syncable_fields
from signal_merge import _as_epoch_ms, _merge_max_dict


def test_mutate_state_doc_cas_insert_legacy_and_retry():
    import main as sync_main
    from fastapi import HTTPException
    from pymongo.errors import DuplicateKeyError

    class _FakeWriteResult:
        def __init__(self, matched_count):
            self.matched_count = matched_count

    class _FakeState:
        def __init__(self, initial=None):
            self.doc = dict(initial) if initial is not None else None
            self.fail_first_insert = False
            self.fail_updates = 0
            self.last_filter = None

        def find_one(self, flt):
            return dict(self.doc) if self.doc is not None else None

        def insert_one(self, doc):
            if self.fail_first_insert:
                self.fail_first_insert = False
                self.doc = {"_id": "global", "_rev": 1, "ratings": {"v0": {"r": 5, "t": 1}}}
                raise DuplicateKeyError("dup")
            self.doc = dict(doc)

        def update_one(self, flt, update):
            self.last_filter = flt
            if self.fail_updates > 0:
                self.fail_updates -= 1
                self.doc["_rev"] = self.doc.get("_rev", 0) + 1
                self.doc.setdefault("ratings", {})["concurrent"] = {"r": 5, "t": 50}
                return _FakeWriteResult(0)
            self.doc.update(update["$set"])
            return _FakeWriteResult(1)

    orig_state = sync_main._state
    orig_notify = sync_main._notify_music_player_async
    sync_main._notify_music_player_async = lambda ts: None
    try:
        # Insert race: DuplicateKeyError retries and merges with winner.
        fake = _FakeState(None)
        fake.fail_first_insert = True
        sync_main._state = fake
        out = sync_main.put_state("global", {"fields": {"ratings": {"v1": {"r": 5, "t": 10}}}})
        assert set(out["fields"]["ratings"]) == {"v0", "v1"}
        assert fake.doc["_rev"] == 2

        # Legacy doc without _rev uses {"$exists": False} filter and sets _rev=1.
        fake_legacy = _FakeState({"_id": "global", "ratings": {"v0": {"r": 5, "t": 1}}})
        sync_main._state = fake_legacy
        sync_main.put_state("global", {"fields": {"ratings": {"v2": {"r": 5, "t": 20}}}})
        assert fake_legacy.last_filter == {"_id": "global", "_rev": {"$exists": False}}
        assert fake_legacy.doc["_rev"] == 1

        # CAS conflict retries and preserves concurrent writes on both put_state & reject-facet.
        fake_cas = _FakeState({"_id": "global", "_rev": 3, "ratings": {}})
        fake_cas.fail_updates = 1
        sync_main._state = fake_cas
        sync_main.post_brain_reject_facet({"phrase": "vegan bbq", "positivePhrases": ["texas bbq"]})
        assert "concurrent" in fake_cas.doc["ratings"]
        assert "vegan" in fake_cas.doc["rejectedFacets"]
        assert fake_cas.doc["_rev"] == 5

        # Exhausting retries raises 409.
        fake_exhaust = _FakeState({"_id": "global", "_rev": 1})
        fake_exhaust.fail_updates = 20
        sync_main._state = fake_exhaust
        try:
            sync_main.put_state("global", {"fields": {"ratings": {"v3": {"r": 5, "t": 30}}}})
            assert False, "expected HTTPException 409"
        except HTTPException as exc:
            assert exc.status_code == 409
    finally:
        sync_main._state = orig_state
        sync_main._notify_music_player_async = orig_notify


def test_put_state_sanitizes_bson_and_guards_non_dict_and_notify():
    import main as sync_main

    class _FakeWriteResult:
        matched_count = 1

    class _FakeState:
        def __init__(self):
            self.doc = None

        def find_one(self, flt):
            return dict(self.doc) if self.doc is not None else None

        def insert_one(self, doc):
            self.doc = dict(doc)

        def update_one(self, flt, update):
            self.doc.update(update["$set"])
            return _FakeWriteResult()

    fake = _FakeState()
    notify_calls = []
    orig_state = sync_main._state
    orig_notify = sync_main._notify_music_player_async
    sync_main._state = fake
    sync_main._notify_music_player_async = lambda ts: notify_calls.append(ts)
    try:
        # Non-dict fields does not crash and does not notify.
        out = sync_main.put_state("global", {"fields": ["not-a-dict"]})
        assert out["fields"] == {}
        assert notify_calls == []

        # Non-finite floats & >64-bit ints are stripped recursively; ratings change notifies.
        sync_main.put_state("global", {
            "fields": {
                "ratings": {
                    "v1": {
                        "r": 5,
                        "t": 100,
                        "bad_nan": float("nan"),
                        "bad_inf": float("inf"),
                        "bad_big": 2**63,
                        "ok_bool": True,
                        "nested": [1, float("nan"), -(2**63) - 1, 2**63 - 1],
                    }
                }
            }
        })
        saved = fake.doc["ratings"]["v1"]
        assert "bad_nan" not in saved and "bad_inf" not in saved and "bad_big" not in saved
        assert saved["ok_bool"] is True
        assert saved["nested"] == [1, 2**63 - 1]
        assert len(notify_calls) == 1

        # Re-pushing identical ratings must NOT notify again.
        sync_main.put_state("global", {"fields": {"ratings": {"v1": saved}}})
        assert len(notify_calls) == 1

        # Mined update for an unrated video must NOT notify.
        sync_main.put_state("global", {"fields": {"mined": {"unrated": {"t": 200, "topics": ["jazz"]}}}})
        assert len(notify_calls) == 1

        # Mined update for a rated video MUST notify.
        sync_main.put_state("global", {"fields": {"mined": {"v1": {"t": 300, "topics": ["jazz"]}}}})
        assert len(notify_calls) == 2
    finally:
        sync_main._state = orig_state
        sync_main._notify_music_player_async = orig_notify


def test_channel_profiles_reject_non_finite_and_out_of_range_timestamps():
    now = 1_800_000_000_000
    out = _merge_channel_profiles(
        {},
        {
            "nan": {"t": float("nan")},
            "inf": {"t": float("inf")},
            "neg": {"t": -5},
            "huge": {"t": 2**63},
            "bool": {"t": True},
            "ok": {"t": now},
        },
        now_ms=now,
    )
    assert set(out) == {"ok"}


def test_audit_markers_and_case_insensitive_disliked_dropped_from_labels():
    rec = {
        "r": 5,
        "t": 1000,
        "v": {
            "matchedTopics": [
                "ALL-CAPS",
                "punctuation",
                "Viral-Spam",
                "vintage",
                "liked-channel",
                "user-liked",
                "user-disliked",
                "Disliked: jazz",
                "  DISLIKED: rock",
                "ceramic glaze",
            ],
        },
    }
    assert _video_topic_labels(rec, None) == ["ceramic glaze"]


def test_classify_music_video_handles_non_string_meta_and_audit_markers():
    bad = classify_music_video("v_bad", {"r": 5, "t": 100, "v": {"title": 123, "channelName": ["x"]}})
    assert bad["isMusic"] is False
    assert bad["rawTitle"] == ""

    song = classify_music_video(
        "v_song",
        {
            "r": 5,
            "t": 100,
            "v": {
                "title": "Khruangbin - August 10",
                "channelName": "Some Channel",
                "duration": 240,
                "matchedTopics": ["viral-spam", "user-liked", 999],
            },
        },
    )
    assert song["isMusic"] is True
    # one-value: allow — verifies the exact reason string emitted by classify_music_video
    assert song["reason"] == "artist_dash_title"


def test_extract_music_likes_feed_tracks_mined_t_and_excludes_music_tombstone():
    doc = {
        "ratings": {
            "v_mined": {"r": 5, "t": 100, "v": {"title": "Untitled", "channelName": "Uploader"}},
            "v_unliked_music": {
                "r": 0,
                "t": 250,
                "v": {"title": "Weightless", "channelName": "Marconi Union - Topic"},
            },
        },
        "mined": {
            "v_mined": {"t": 300, "topics": ["ambient jazz"]},
        },
    }
    feed = extract_music_likes_feed(doc, since=200, include_unliked=False)
    assert [it["videoId"] for it in feed["items"]] == ["v_mined"]
    assert feed["cursor"] == 300


def test_extract_discriminating_facets_excludes_burned_phrase_from_corpus():
    doc = {
        "ratings": {
            "v1": {"r": 5, "t": 1700000000000, "v": {"discoveryTopic": "texas brisket bbq"}},
        },
        "topicSignals": {
            "vegan bbq": {"t": 1700000000000, "c": {"cA": {"imp": 2, "play": 1}}, "f": {}},
        },
    }
    res = extract_discriminating_facets("vegan bbq", doc=doc, now_ms=1700000000000)
    assert res["protectedAnchors"] == ["bbq"]
    assert "vegan" in res["rejectedFacets"]


def test_ground_topics_single_bad_hit_and_malformed_metrics():
    year = time.gmtime().tm_year
    rejected = {"vegan": {"facet": "vegan", "aliases": ["vegan"], "permanent": True}}
    # 1 title hits BOTH spam regex and rejected facet out of 3 -> bad_hits=1, spam_ratio=0.33 (not SLOP).
    verdicts = ground_topics_algorithmically(
        [
            {
                "topic": "bbq smoking",
                "channels": "not-a-list",
                "results": [
                    {"title": "TOP 10 SHOCKING vegan bbq GONE WRONG!!!", "channel": "Ch1", "views": True, "year": True},
                    {"title": "Texas BBQ Smoking Guide", "channel": "Ch2", "views": 10**400, "year": year},
                    {"title": "Offset BBQ Smoking Basics", "channel": "Ch3", "views": float("nan"), "year": year},
                ],
            }
        ],
        rejected_facets=rejected,
    )
    assert verdicts[0]["verdict"] == "MIXED", verdicts[0]


def test_merge_max_dict_sanitizes_base_and_clamps_negatives():
    out = _merge_max_dict(
        {"bad_str": "x", "bad_bool": True, "bad_nan": float("nan"), "neg": -5, "ok": 3},
        {"neg": -2, "ok": 1, "inc_neg": -4, "inc_inf": float("inf"), "inc_ok": 7},
    )
    assert out == {"neg": 0, "ok": 3, "inc_neg": 0, "inc_ok": 7}


def test_epoch_ms_rejects_int64_overflow_and_bson_encodes():
    assert _as_epoch_ms(1e20) == 0
    assert _as_epoch_ms(1e21) == 0
    assert _as_epoch_ms("9223372036854775808") == 0
    assert _as_epoch_ms(-10) == 0
    assert _as_epoch_ms(2**63 - 1) == 2**63 - 1

    merged = _merge_fields(
        {},
        {
            "watched": {"v1": 1e20, "v2": "9223372036854775808", "v3": 500},
            "resetAt": "9223372036854775808",
            "topicSignals": {
                "jazz": {"t": 1e21, "c": {"cA": {"imp": 2}}, "f": {}},
            },
        },
    )
    assert merged["watched"] == {"v1": 0, "v2": 0, "v3": 500}
    assert merged["resetAt"] == 0
    assert merged["topicSignals"]["jazz"]["t"] == 0
    assert bson.encode(merged)


def test_legacy_stored_doc_sanitized_for_bson_and_strict_json():
    legacy = {
        "ratings": {
            "v1": {"r": 5, "t": 100, "bad_nan": float("nan"), "bad_inf": float("inf")},
            "bad\x00key": {"r": 5, "t": 200},
        },
        "watched": {"v1": 100},
    }
    merged = _merge_fields(legacy, {"watched": {"v2": 200}})
    assert "bad\x00key" not in merged["ratings"]
    assert "bad_nan" not in merged["ratings"]["v1"]
    assert "bad_inf" not in merged["ratings"]["v1"]
    assert bson.encode(merged)
    assert json.dumps(merged, allow_nan=False)

    synced = _syncable_fields(legacy)
    assert "bad\x00key" not in synced["ratings"]
    assert "bad_nan" not in synced["ratings"]["v1"]
    assert json.dumps(synced, allow_nan=False)


def test_extract_music_likes_feed_reclassification_both_directions():
    # v_to_music: non-music -> music via mined jazz topic at t=300
    # v_to_non_music: artist-dash-title music -> non-music via mined cooking topic at t=400
    doc = {
        "ratings": {
            "v_to_music": {"r": 5, "t": 100, "v": {"title": "Untitled", "channelName": "Uploader"}},
            "v_to_non_music": {
                "r": 5,
                "t": 100,
                "v": {"title": "Chef - Special", "channelName": "Chef", "duration": 200},
            },
        },
        "mined": {
            "v_to_music": {"t": 300, "topics": ["ambient jazz"]},
            "v_to_non_music": {"t": 400, "topics": ["cooking recipe"]},
        },
    }
    # Full sync (since=0) stays music-only: emits v_to_music, not v_to_non_music.
    full = extract_music_likes_feed(doc, since=0, include_unliked=True)
    assert [it["videoId"] for it in full["items"]] == ["v_to_music"]
    assert full["cursor"] == 400

    # Incremental sync (since=200) emits both: v_to_music (isMusic=True) AND v_to_non_music (isMusic=False)
    # so the music player deletes its stale mirror row for v_to_non_music.
    inc = extract_music_likes_feed(doc, since=200, include_unliked=True)
    by_id = {it["videoId"]: it for it in inc["items"]}
    assert set(by_id) == {"v_to_music", "v_to_non_music"}
    assert by_id["v_to_music"]["isMusic"] is True
    assert by_id["v_to_non_music"]["isMusic"] is False

    # With include_unliked=False, reclassified-out item is suppressed.
    inc_no_unliked = extract_music_likes_feed(doc, since=200, include_unliked=False)
    assert [it["videoId"] for it in inc_no_unliked["items"]] == ["v_to_music"]


def test_extract_music_likes_feed_two_mining_passes_reclassify_untitled():
    # Pass 1 mined "ambient jazz" (music) at t=200; pass 2 replaced it with "cooking recipe" at t=300.
    doc = {
        "ratings": {
            "v_untitled": {"r": 5, "t": 100, "v": {"title": "Untitled", "channelName": "Uploader"}},
        },
        "mined": {
            "v_untitled": {"t": 300, "topics": ["cooking recipe"]},
        },
    }
    full = extract_music_likes_feed(doc, since=0, include_unliked=True)
    assert full["items"] == []
    inc = extract_music_likes_feed(doc, since=250, include_unliked=True)
    assert len(inc["items"]) == 1
    assert inc["items"][0]["videoId"] == "v_untitled"
    assert inc["items"][0]["isMusic"] is False
    assert inc["cursor"] == 300


def test_shared_as_int_identical_across_modules():
    import brain_graph
    import feed_candidates
    import signal_merge

    samples = [True, None, "123", -1, 1e20, 2**63 - 1, 2**63]
    expected = [0, 0, 123, -1, 0, 2**63 - 1, 0]
    for mod in (signal_merge, feed_candidates, brain_graph):
        assert [mod._as_int(v) for v in samples] == expected


def test_extract_discriminating_facets_excludes_burned_from_extra_positive():
    res = extract_discriminating_facets(
        "vegan bbq",
        extra_positive_phrases=["texas bbq", "Vegan BBQ"],
        now_ms=1700000000000,
    )
    assert res["protectedAnchors"] == ["bbq"]
    assert "vegan" in res["rejectedFacets"]


def test_bridge_stop_tokens_block_false_niche_bridges():
    now_ms = 1_700_000_000_000
    doc = {
        "ratings": {
            "v1": {
                "r": 5,
                "t": now_ms,
                "v": {"discoveryTopic": "ceramic glaze live", "channelId": "UCceramics"},
            },
            "v2": {
                "r": 5,
                "t": now_ms,
                "v": {"discoveryTopic": "ceramic glaze shorts", "channelId": "UCceramics"},
            },
            "v3": {
                "r": 5,
                "t": now_ms,
                "v": {"discoveryTopic": "ceramic glaze live-stream", "channelId": "UCceramics"},
            },
            "v4": {
                "r": 5,
                "t": now_ms,
                "v": {"discoveryTopic": "raku firing 1080p", "channelId": "UCceramics"},
            },
            "v5": {
                "r": 5,
                "t": now_ms,
                "v": {"discoveryTopic": "ceramic glaze 4k-60fps", "channelId": "UCceramics"},
            },
        },
        "topicSignals": {
            "skateboard tricks live": {"t": now_ms, "c": {"cA": {"imp": 1}}, "f": {}},
            "skateboard tricks shorts": {"t": now_ms, "c": {"cA": {"imp": 1}}, "f": {}},
            "skateboard live-stream": {"t": now_ms, "c": {"cA": {"imp": 1}}, "f": {}},
            "skateboard 1080p": {"t": now_ms, "c": {"cA": {"imp": 1}}, "f": {}},
            "skateboard 4k-60fps": {"t": now_ms, "c": {"cA": {"imp": 1}}, "f": {}},
            "wood ash glaze": {"t": now_ms, "c": {"cA": {"imp": 1}}, "f": {}},
        },
    }
    ranking = rank_brain_topics(doc, n=20, now_ms=now_ms, deterministic=True)
    by_topic = {r["topic"]: r for r in ranking["recommendations"]}
    frontier = {r["topic"] for r in ranking["exploreFrontier"]}
    assert by_topic["wood ash glaze"]["ppr"] > 0
    assert "wood ash glaze" in frontier
    for bad in ("skateboard tricks live", "skateboard tricks shorts", "skateboard live-stream", "skateboard 1080p", "skateboard 4k-60fps"):
        assert by_topic[bad]["ppr"] == 0.0, bad
        assert bad not in frontier, bad


def test_channel_cooccurrence_edges_bridge_topics_from_same_channel():
    now_ms = 1_700_000_000_000
    day = 86400 * 1000

    def _run(v1_meta, v2_meta):
        doc = {
            "ratings": {
                "v1": {"r": 5, "t": now_ms, "v": {"discoveryTopic": "raku firing", **v1_meta}},
                "v2": {"r": 5, "t": now_ms - 180 * day, "v": {"discoveryTopic": "sourdough hydration", **v2_meta}},
            },
            "topicSignals": {
                "sourdough starter": {"t": now_ms, "c": {"cA": {"imp": 1}}, "f": {}},
            },
        }
        return {r["topic"]: r for r in rank_brain_topics(doc, n=10, now_ms=now_ms, deterministic=True)["recommendations"]}

    # Same channelId propagates PPR from fresh like -> stale co-channel topic -> frontier neighbor.
    same_id = _run({"channelId": "UCmaker"}, {"channelId": "UCmaker"})
    diff_id = _run({"channelId": "UCmaker"}, {"channelId": "UCother"})
    assert same_id["sourdough hydration"]["ppr"] > diff_id["sourdough hydration"]["ppr"]
    assert same_id["sourdough starter"]["ppr"] > diff_id["sourdough starter"]["ppr"]

    # Same channelName fallback (no channelId) also propagates PPR vs different channelName.
    same_name = _run({"channelName": "Craft House"}, {"channelName": "Craft House"})
    diff_name = _run({"channelName": "Craft House"}, {"channelName": "Other House"})
    assert same_name["sourdough hydration"]["ppr"] > diff_name["sourdough hydration"]["ppr"]
    assert same_name["sourdough starter"]["ppr"] > diff_name["sourdough starter"]["ppr"]

    # Prefixing prevents a channelId from colliding with an identically-named channelName.
    cross_ns = _run({"channelId": "studio"}, {"channelName": "studio"})
    assert cross_ns["sourdough hydration"]["ppr"] == diff_id["sourdough hydration"]["ppr"]

    # Synthetic placeholder channel names do not create false co-occurrence edges.
    no_ch = _run({}, {})
    for placeholder in ("YouTube Curation", "Unknown Channel"):
        ph = _run({"channelName": placeholder}, {"channelName": placeholder})
        assert ph["sourdough hydration"]["ppr"] == no_ch["sourdough hydration"]["ppr"]
        assert ph["sourdough starter"]["ppr"] == no_ch["sourdough starter"]["ppr"]


def test_broad_and_noisy_topics_excluded_from_rank_and_frontier():
    for bad in (
        "pop music",
        "trap music",
        "electronic dance music",
        "comedy performance",
        "gardening",
        "software engineering",
        "music video",
        "hip hop",
        "video games",
        "official audio",
        "prince official video",
        "official lyrics video",
        "lyric video",
        "adele hello lyrics",
        "adele hello (lyrics)",
        "adele hello (music video)",
        "hello (music video hd)",
        "adele hello (audio)",
        "hello (visualizer)",
        "adele hello [video]",
        "adele hello lyrics hd",
        "prince purple rain music video",
        "prince purple rain music video hd",
        "pixar vs dreamworks",
        "rust vs. go",
        "rust-vs-go",
        "rust vs.go",
        "c++ vs rust",
        "日本 vs 韓国",
        "beatles queen mashup",
        "beatles queen mash-up",
        "seinfeld pilot clip",
        "seinfeld pilot clip hd",
        "seinfeld clip (hd)",
        "seinfeld pilot (clip)",
        "seinfeld [clip] hd",
        "seinfeld (clip) [hd]",
        "seinfeld best clips",
        "twitch streamer clips",
        "seinfeld part #2",
        "seinfeld episode #12",
        "seinfeld ep 12",
        "one piece s01e100",
        "short form",
        "video game commentary",
        "large language model development",
        "solo track",
        "jazz standard",
        "90s anthem",
        "seinfeld bloopers",
        "alternate takes",
        "streamer clips",
        "coffee",
        "stocks",
    ):
        assert is_broad_or_noisy_topic(bad) is True, bad
    for good in (
        "ceramic glaze chemistry",
        "raku kiln reduction",
        "ambient techno",
        "70s music videos",
        "90s music videos",
        "music video editing",
        "vs code extensions",
        "vintage hair clips",
        "90s skate clips",
        "90s horror movie clips",
        "70s kung-fu movie clips",
        "lo-fi hip hop",
        "music theory",
        "rust game development",
        "aquascaping",
        "fermentation",
        "high performance computing",
        "керамическая глазурь",
    ):
        assert is_broad_or_noisy_topic(good) is False, good

    now_ms = 1_700_000_000_000
    doc = {
        "ratings": {
            "v1": {
                "r": 5,
                "t": now_ms,
                "v": {
                    "discoveryTopic": "ceramic glaze chemistry",
                    "matchedTopics": ["ceramic glaze chemistry", "pop music", "prince official audio", "pixar vs dreamworks"],
                },
            },
        },
        "topicSignals": {
            "trap music": {"t": now_ms, "c": {"cA": {"imp": 1}}, "f": {}},
            "streamer clips": {"t": now_ms, "c": {"cA": {"imp": 1}}, "f": {}},
            "wood ash glaze": {"t": now_ms, "c": {"cA": {"imp": 1}}, "f": {}},
        },
    }
    ranking = rank_brain_topics(doc, n=20, now_ms=now_ms, deterministic=True)
    rec_topics = {r["topic"] for r in ranking["recommendations"]}
    frontier_topics = {r["topic"] for r in ranking["exploreFrontier"]}
    for bad in ("pop music", "prince official audio", "pixar vs dreamworks", "trap music", "streamer clips"):
        assert bad not in rec_topics
        assert bad not in frontier_topics
    assert "ceramic glaze chemistry" in rec_topics
    assert "wood ash glaze" in frontier_topics


def test_single_video_unengaged_spike_dampened_below_engaged_or_multi_like():
    now_ms = 1_700_000_000_000
    day = 86400 * 1000
    # Branch 1: engaged (plays > 0) outranks 1-video unengaged spike.
    doc_engaged = {
        "ratings": {
            "v_spike": {"r": 5, "t": now_ms, "v": {"discoveryTopic": "fidget spinner tricks"}},
            "v_engaged": {"r": 5, "t": now_ms, "v": {"discoveryTopic": "ceramic glaze chemistry"}},
        },
        "topicSignals": {
            "ceramic glaze chemistry": {"t": now_ms, "c": {"cA": {"imp": 2, "play": 1, "open": 0}}, "f": {}},
        },
    }
    by_eng = {r["topic"]: r for r in rank_brain_topics(doc_engaged, n=10, now_ms=now_ms, deterministic=True)["recommendations"]}
    assert by_eng["ceramic glaze chemistry"]["ppr"] > by_eng["fidget spinner tricks"]["ppr"]
    assert by_eng["ceramic glaze chemistry"]["score"] > by_eng["fidget spinner tricks"]["score"]

    # Branch 2: >=2 likes with 0 plays/opens (2x 30d-decayed = 1.0 total weight) outranks
    # 1 fresh unengaged like of identical total weight (1.0) because 2.0x > 1.1x seed multiplier.
    # Include enough background topics so PPR stays below the 1/15 saturation cap.
    doc_multi = {
        "ratings": {
            "v_spike": {"r": 5, "t": now_ms, "v": {"discoveryTopic": "fidget spinner tricks"}},
            "v_m1": {"r": 5, "t": now_ms - 30 * day, "v": {"discoveryTopic": "raku kiln reduction"}},
            "v_m2": {"r": 5, "t": now_ms - 30 * day, "v": {"discoveryTopic": "raku kiln reduction"}},
            **{f"v_bg{i}": {"r": 5, "t": now_ms, "v": {"discoveryTopic": f"orchard pruning topic {i}"}} for i in range(25)},
        },
    }
    by_multi = {r["topic"]: r for r in rank_brain_topics(doc_multi, n=30, now_ms=now_ms, deterministic=True)["recommendations"]}
    assert by_multi["raku kiln reduction"]["ppr"] > by_multi["fidget spinner tricks"]["ppr"]
    assert by_multi["raku kiln reduction"]["score"] > by_multi["fidget spinner tricks"]["score"]


def test_plural_show_clips_rejected():
    for bad in ("seinfeld pilot clips", "sitcom scene clips", "standup clips", "late night monologue clips"):
        assert is_broad_or_noisy_topic(bad) is True, bad
    for good in ("vintage hair clips", "90s skate clips", "90s horror movie clips", "70s kung-fu movie clips"):
        assert is_broad_or_noisy_topic(good) is False, good


def test_finale_and_bracketed_plural_clips_rejected():
    for bad in ("seinfeld finale clips", "seinfeld pilot (clips)", "sitcom outtakes clips", "season deleted clips"):
        assert is_broad_or_noisy_topic(bad) is True, bad
    for good in ("vintage hair clips", "90s skate clips", "90s horror movie clips", "70s kung-fu movie clips"):
        assert is_broad_or_noisy_topic(good) is False, good


def test_raw_channel_handles_excluded_from_rank_and_frontier():
    for bad in ("@bigabonus", "@aswathdamodaranonvaluation", "@big_a_bonus", "check @channel", "@陶芸", "@陶芸教室"):
        assert is_broad_or_noisy_topic(bad) is True, bad
    assert is_broad_or_noisy_topic("ceramic glaze chemistry") is False

    now_ms = 1_700_000_000_000
    doc = {
        "ratings": {
            "v1": {
                "r": 5,
                "t": now_ms,
                "v": {"discoveryTopic": "ceramic glaze chemistry", "matchedTopics": ["@bigabonus", "@陶芸"]},
            },
        },
        "topicSignals": {
            "@bigabonus": {"t": now_ms, "c": {"cA": {"imp": 1}}, "f": {}},
            "@aswathdamodaranonvaluation": {"t": now_ms, "c": {"cA": {"imp": 1}}, "f": {}},
            "@陶芸": {"t": now_ms, "c": {"cA": {"imp": 1}}, "f": {}},
            "wood ash glaze": {"t": now_ms, "c": {"cA": {"imp": 1}}, "f": {}},
        },
    }
    ranking = rank_brain_topics(doc, n=20, now_ms=now_ms, deterministic=True)
    rec_topics = {r["topic"] for r in ranking["recommendations"]}
    frontier_topics = {r["topic"] for r in ranking["exploreFrontier"]}
    assert "@bigabonus" not in rec_topics
    assert "@aswathdamodaranonvaluation" not in rec_topics
    assert "@陶芸" not in rec_topics
    assert "@bigabonus" not in frontier_topics
    assert "@陶芸" not in frontier_topics
    assert "ceramic glaze chemistry" in rec_topics
    assert "wood ash glaze" in frontier_topics


if __name__ == "__main__":
    fns = [v for k, v in sorted(globals().items()) if k.startswith("test_") and callable(v)]
    for fn in fns:
        fn()
        print(f"ok {fn.__name__}")
    print(f"\nAll {len(fns)} sync-audit tests passed.")
