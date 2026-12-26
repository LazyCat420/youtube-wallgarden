"""
Unit tests for the sync-service merge logic — the most critical, subtle code in
the system (a wrong merge silently corrupts likes across every browser).

Runs with plain asserts so no pytest install is needed:
    python test_merge.py
...but the functions are also pytest-discoverable:
    pytest test_merge.py
"""

import math
import os
import time

# main.py requires MONGO_URI at import and constructs a MongoClient (lazy — it
# does not connect here), so hand it a dummy so we can import the pure mergers.
os.environ.setdefault("MONGO_URI", "mongodb://localhost:27017/?serverSelectionTimeoutMS=1")

from main import (  # noqa: E402
    _merge_blocked_channels,
    _merge_channel_profiles,
    _merge_fields,
    _merge_lww_map,
    _merge_playlists,
    _merge_reset_at,
    _merge_topic_signals,
    _merge_watched,
)
from brain_graph import (  # noqa: E402
    classify_music_video,
    extract_discriminating_facets,
    extract_music_likes_feed,
    ground_topics_algorithmically,
    is_rejected_by_facets,
    rank_brain_topics,
)


# ── channel profiles: LWW plus client-matching TTL and cap ──────────────────

def test_channel_profiles_expire_after_30_days():
    now = 1_800_000_000_000
    day = 86_400_000
    out = _merge_channel_profiles(
        {"old": {"t": now - 31 * day}, "fresh": {"t": now - day}},
        {},
        now_ms=now,
    )
    assert set(out) == {"fresh"}


def test_channel_profiles_cap_at_400_newest():
    now = 1_800_000_000_000
    incoming = {f"c{i}": {"t": now - i} for i in range(450)}
    out = _merge_channel_profiles({}, incoming, now_ms=now)
    assert len(out) == 400
    assert "c0" in out and "c399" in out and "c400" not in out


def test_channel_profiles_ignore_missing_timestamps():
    out = _merge_channel_profiles({"bad": {"name": "no t"}}, {}, now_ms=1_800_000_000_000)
    assert out == {}


# ── ratings / queue: per-key last-write-wins ────────────────────────────────

def test_lww_newer_wins():
    base = {"A": {"r": 5, "t": 100}}
    inc = {"A": {"r": -5, "t": 200}}
    assert _merge_lww_map(base, inc)["A"] == {"r": -5, "t": 200}


def test_lww_stale_ignored():
    base = {"A": {"r": 5, "t": 100}}
    inc = {"A": {"r": 5, "t": 50}}  # older → must not overwrite
    assert _merge_lww_map(base, inc)["A"]["t"] == 100


def test_lww_tombstone_propagates():
    # unlike (r=0) / queue-removal (p=0) with a newer t must win
    base = {"A": {"r": 5, "t": 100}}
    inc = {"A": {"r": 0, "t": 200}}
    assert _merge_lww_map(base, inc)["A"]["r"] == 0

    baseq = {"V": {"p": 1, "t": 100}}
    incq = {"V": {"p": 0, "t": 200}}
    assert _merge_lww_map(baseq, incq)["V"]["p"] == 0


def test_lww_disjoint_keys_union():
    base = {"A": {"r": 5, "t": 1}}
    inc = {"B": {"r": 5, "t": 1}}
    out = _merge_lww_map(base, inc)
    assert set(out) == {"A", "B"}


def test_lww_equal_t_takes_incoming():
    base = {"A": {"r": 5, "t": 100}}
    inc = {"A": {"r": -5, "t": 100}}  # tie → incoming (>=)
    assert _merge_lww_map(base, inc)["A"]["r"] == -5


def test_lww_avoided_merges_by_timestamp():
    base = {"vid1": {"t": 100, "channelName": "ch1", "reason": "fyp_unclicked"}}
    inc = {"vid1": {"t": 200, "channelName": "ch1", "reason": "not_interested"}}
    merged = _merge_lww_map(base, inc)
    assert merged["vid1"]["t"] == 200
    assert merged["vid1"]["reason"] == "not_interested"


def test_lww_ignores_non_dict():
    base = {"A": {"r": 5, "t": 1}}
    assert _merge_lww_map(base, {"A": "garbage"})["A"] == {"r": 5, "t": 1}


def test_lww_handles_none():
    assert _merge_lww_map(None, None) == {}
    assert _merge_lww_map(None, {"A": {"r": 5, "t": 1}}) == {"A": {"r": 5, "t": 1}}


def test_lww_tolerates_legacy_list_shape():
    # v2 stored queue as a list; the new map merge must not crash on it
    assert _merge_lww_map([{"id": "x"}], {"V": {"p": 1, "t": 1}}) == {"V": {"p": 1, "t": 1}}


def test_playlists_tolerate_legacy_shape():
    # v2 stored playlists as {id: {videos: [...]}}; must not crash
    legacy = {"p1": {"name": "Old", "videos": [{"id": "a"}]}}
    inc = {"p2": {"name": "New", "t": 1, "videos": {}}}
    out = _merge_playlists(legacy, inc)
    assert "p2" in out


# ── watched: max timestamp union ────────────────────────────────────────────

def test_watched_keeps_max():
    assert _merge_watched({"A": 500}, {"A": 200})["A"] == 500
    assert _merge_watched({"A": 200}, {"A": 500})["A"] == 500
    assert _merge_watched({"A": 1}, {"B": 2}) == {"A": 1, "B": 2}


# ── playlists: nested LWW (meta + per-video) ────────────────────────────────

def test_playlist_video_removal_propagates():
    base = {"p1": {"name": "Fav", "t": 10, "videos": {"V": {"p": 1, "t": 10}}}}
    inc = {"p1": {"name": "Fav", "t": 10, "videos": {"V": {"p": 0, "t": 20}}}}
    assert _merge_playlists(base, inc)["p1"]["videos"]["V"]["p"] == 0


def test_playlist_deletion_propagates():
    base = {"p1": {"name": "Fav", "deleted": False, "t": 10, "videos": {}}}
    inc = {"p1": {"name": "Fav", "deleted": True, "t": 20, "videos": {}}}
    assert _merge_playlists(base, inc)["p1"]["deleted"] is True


def test_playlist_stale_delete_ignored():
    base = {"p1": {"name": "Fav", "deleted": False, "t": 30, "videos": {}}}
    inc = {"p1": {"name": "Fav", "deleted": True, "t": 20, "videos": {}}}  # older
    assert _merge_playlists(base, inc)["p1"]["deleted"] is False


def test_playlist_video_add_and_rename():
    base = {"p1": {"name": "Old", "t": 10, "videos": {"A": {"p": 1, "t": 10}}}}
    inc = {"p1": {"name": "New", "t": 20, "videos": {"B": {"p": 1, "t": 20}}}}
    out = _merge_playlists(base, inc)["p1"]
    assert out["name"] == "New"
    assert set(out["videos"]) == {"A", "B"}


def test_playlist_new_playlist_added():
    base = {"p1": {"name": "A", "t": 1, "videos": {}}}
    inc = {"p2": {"name": "B", "t": 1, "videos": {}}}
    assert set(_merge_playlists(base, inc)) == {"p1", "p2"}


# ── topicSignals: per-client high-water, NOT last-write-wins ────────────────
#
# These are the counters that decide when a topic has earned expansion. The
# whole point of the custom merger is that the two obvious implementations are
# both wrong: LWW loses a browser's progress, and sum inflates it on every
# 1.5s re-push of the same map.

def _total(merged, topic, kind="imp"):
    return sum(per.get(kind, 0) for per in merged[topic]["c"].values())


def test_signals_sum_across_browsers():
    """Chrome saw it 5x and Vivaldi 5x — the threshold of 10 must be reached."""
    chrome = {"kiln": {"t": 1, "c": {"cA": {"imp": 5}}, "f": {}}}
    vivaldi = {"kiln": {"t": 2, "c": {"cB": {"imp": 5}}, "f": {}}}
    merged = _merge_topic_signals(_merge_topic_signals({}, chrome), vivaldi)
    assert _total(merged, "kiln") == 10  # LWW would give 5


def test_signals_idempotent_under_republish():
    """The client re-pushes its whole map every 1.5s; sum() would inflate."""
    vivaldi = {"kiln": {"t": 2, "c": {"cB": {"imp": 5}}, "f": {}}}
    merged = _merge_topic_signals({}, vivaldi)
    for _ in range(5):
        merged = _merge_topic_signals(merged, vivaldi)
    assert _total(merged, "kiln") == 5  # sum would give 30


def test_signals_growth_lands():
    merged = _merge_topic_signals({}, {"k": {"t": 1, "c": {"cB": {"imp": 5}}, "f": {}}})
    merged = _merge_topic_signals(merged, {"k": {"t": 2, "c": {"cB": {"imp": 9}}, "f": {}}})
    assert _total(merged, "k") == 9


def test_signals_stale_lower_payload_cannot_reduce():
    """An out-of-order push from a browser that was behind must not roll back."""
    merged = _merge_topic_signals({}, {"k": {"t": 2, "c": {"cB": {"imp": 9}}, "f": {}}})
    merged = _merge_topic_signals(merged, {"k": {"t": 3, "c": {"cB": {"imp": 2}}, "f": {}}})
    assert _total(merged, "k") == 9


def test_signals_fired_marks_take_max():
    """A threshold already spent on one browser must not be spent again."""
    merged = _merge_topic_signals({}, {"k": {"t": 1, "c": {}, "f": {"imp": 10}}})
    merged = _merge_topic_signals(merged, {"k": {"t": 2, "c": {}, "f": {"imp": 3}}})
    assert merged["k"]["f"]["imp"] == 10


def test_signals_tolerate_garbage():
    assert _merge_topic_signals({}, {"x": "not a dict"}) == {}
    assert _merge_topic_signals({}, {"x": {"c": {"cA": "nope"}}})["x"]["c"] == {}


def test_signals_preserve_engagement_metadata_idempotently():
    """lastPlayAt, lastEngagedAt, impSinceEngage, view/viewAt survive sync without summing."""
    legacy = _merge_topic_signals({}, {"kiln": {"t": 100, "c": {"cA": {"imp": 2}}, "f": {}}})
    assert set(legacy["kiln"].keys()) == {"t", "c", "f"}

    b1 = {
        "gpu": {
            "t": 2000,
            "c": {"cA": {"imp": 12, "open": 1}},
            "f": {},
            "lastPlayAt": 1000,
            "lastEngagedAt": 1500,
            "impSinceEngage": 9,
            "view": "smart-feed",
            "viewAt": 2000,
        }
    }
    merged = _merge_topic_signals({}, b1)
    for _ in range(4):
        merged = _merge_topic_signals(merged, b1)
    assert merged["gpu"]["lastPlayAt"] == 1000
    assert merged["gpu"]["lastEngagedAt"] == 1500
    assert merged["gpu"]["impSinceEngage"] == 9  # idempotent max, never summed
    assert merged["gpu"]["view"] == "smart-feed"

    # Equal lastEngagedAt takes max(impSinceEngage); newer lastEngagedAt resets it.
    same_eng = {"gpu": {"t": 2500, "c": {"cA": {"imp": 14, "open": 1}}, "f": {}, "lastEngagedAt": 1500, "impSinceEngage": 11}}
    merged = _merge_topic_signals(merged, same_eng)
    assert merged["gpu"]["impSinceEngage"] == 11

    fresh_play = {"gpu": {"t": 3000, "c": {"cB": {"play": 1}}, "f": {}, "lastPlayAt": 3000, "lastEngagedAt": 3000, "impSinceEngage": 0, "view": "search", "viewAt": 3000}}
    merged = _merge_topic_signals(merged, fresh_play)
    assert merged["gpu"]["lastPlayAt"] == 3000
    assert merged["gpu"]["lastEngagedAt"] == 3000
    assert merged["gpu"]["impSinceEngage"] == 0
    assert merged["gpu"]["view"] == "search"

    # Out-of-order stale push cannot regress lastPlayAt or resurrect old impSinceEngage.
    merged = _merge_topic_signals(merged, b1)
    assert merged["gpu"]["lastPlayAt"] == 3000
    assert merged["gpu"]["lastEngagedAt"] == 3000
    assert merged["gpu"]["impSinceEngage"] == 0
    assert merged["gpu"]["view"] == "search"


# ── resetAt: "purge topics, keep likes" epoch ───────────────────────────────
#
# A monotonic scalar (max, never LWW) that voids every topicSignals record
# older than it. Likes (ratings/mined) and every other field must survive.

RESET = 1_700_000_000_000


def test_reset_at_merges_to_max_not_incoming():
    """A browser that has not pulled the reset re-pushes an older epoch."""
    assert _merge_reset_at(RESET, RESET - 5000) == RESET
    assert _merge_reset_at(RESET - 5000, RESET) == RESET
    assert _merge_reset_at(None, RESET) == RESET
    assert _merge_reset_at(RESET, None) == RESET
    assert _merge_reset_at("garbage", None) == 0
    merged = _merge_fields({"resetAt": RESET}, {"resetAt": RESET - 5000})
    assert merged["resetAt"] == RESET


def test_reset_at_absent_stays_absent():
    """No reset ever happened: the field must not appear out of nowhere."""
    merged = _merge_fields({"ratings": {}}, {"ratings": {"A": {"r": 5, "t": 1}}})
    assert "resetAt" not in merged


def test_signals_drop_records_older_than_reset():
    base = {
        "old_stored": {"t": RESET - 1, "c": {"cA": {"imp": 20}}, "f": {"imp": 10}},
        "new_stored": {"t": RESET + 1, "c": {"cA": {"imp": 2}}, "f": {}},
        "garbage": "not a dict",
    }
    incoming = {
        "old_pushed": {"t": RESET - 1000, "c": {"cB": {"imp": 9}}, "f": {}},
        "at_reset": {"t": RESET, "c": {"cB": {"imp": 1}}, "f": {}},
        "new_pushed": {"t": RESET + 5, "c": {"cB": {"play": 1}}, "f": {}},
    }
    merged = _merge_topic_signals(base, incoming, RESET)
    assert set(merged) == {"new_stored", "at_reset", "new_pushed"}
    assert _total(merged, "new_stored") == 2
    assert _total(merged, "at_reset") == 1
    assert _total(merged, "new_pushed", "play") == 1


def test_signals_reset_voids_stored_counters_of_reused_topic():
    """A post-reset record for a topic must start fresh, not inherit the
    purged pre-reset counters still sitting in the stored map."""
    base = {"kiln": {"t": RESET - 1, "c": {"cA": {"imp": 20}}, "f": {"imp": 10}}}
    incoming = {"kiln": {"t": RESET + 1, "c": {"cA": {"imp": 1}}, "f": {}}}
    merged = _merge_topic_signals(base, incoming, RESET)
    assert _total(merged, "kiln") == 1
    assert merged["kiln"]["f"] == {}


def test_reset_push_purges_stored_signals_but_keeps_likes():
    existing = {
        "ratings": {"v1": {"r": 5, "t": RESET - 10, "v": {"discoveryTopic": "kiln"}}},
        "mined": {"v1": {"t": RESET - 10, "topics": ["kiln firing"]}},
        "queue": {"q1": {"p": 1, "t": RESET - 10}},
        "watched": {"v1": RESET - 10},
        "avoided": {"v9": {"t": RESET - 10, "reason": "fyp"}},
        "rejectedFacets": {"vegan": {"facet": "vegan", "t": RESET - 10, "permanent": True}},
        "topicSignals": {"kiln": {"t": RESET - 1, "c": {"cA": {"imp": 20}}, "f": {}}},
    }
    merged = _merge_fields(existing, {"resetAt": RESET, "topicSignals": {}})
    assert merged["resetAt"] == RESET
    assert merged["topicSignals"] == {}
    for field in ("ratings", "mined", "queue", "watched", "avoided", "rejectedFacets"):
        assert merged[field] == existing[field], field


def test_stale_browser_cannot_resurrect_purged_signals():
    """After the reset landed, a browser still holding the old map pushes it
    (with no or an older resetAt): the epoch holds and old records stay void."""
    existing = {"resetAt": RESET, "topicSignals": {}}
    stale = {
        "resetAt": RESET - 99_999,
        "topicSignals": {"kiln": {"t": RESET - 1, "c": {"cA": {"imp": 20}}, "f": {}}},
    }
    merged = _merge_fields(existing, stale)
    assert merged["resetAt"] == RESET
    assert merged["topicSignals"] == {}
    merged = _merge_fields(existing, {"topicSignals": stale["topicSignals"]})
    assert merged["topicSignals"] == {}


# ── brain_graph: discriminating facets, PPR + Thompson, algorithmic grounding ──

def test_vegan_bbq_extracts_vegan_and_protects_bbq():
    doc = {
        "ratings": {
            "v1": {
                "r": 5,
                "t": 1700000000000,
                "v": {"title": "Texas Brisket BBQ Smoking Guide", "discoveryTopic": "texas brisket bbq"},
            }
        }
    }
    facets = extract_discriminating_facets("vegan bbq", doc=doc, now_ms=1700000000000)
    assert facets["protectedAnchors"] == ["bbq"]
    assert "vegan" in facets["rejectedFacets"]
    assert "bbq" not in facets["rejectedFacets"]
    facets = facets["rejectedFacets"]
    assert is_rejected_by_facets("vegan bbq", facets) == "vegan"
    assert is_rejected_by_facets("vegan ribs", facets) == "vegan"
    assert is_rejected_by_facets("plant-based brisket", facets) == "vegan"
    assert is_rejected_by_facets("seitan smoker", facets) == "vegan"
    assert is_rejected_by_facets("texas brisket bbq", facets) is None
    assert is_rejected_by_facets("offset smoker bbq", facets) is None


def test_rank_brain_topics_decays_stale_likes_and_excludes_ignored():
    now_ms = 1700000000000
    ninety_days_ago = now_ms - 90 * 86400 * 1000
    doc = {
        "ratings": {
            "v_stale": {
                "r": 5,
                "t": ninety_days_ago,
                "v": {"discoveryTopic": "oklo stock", "matchedTopics": ["oklo stock"]},
            },
            "v_fresh": {
                "r": 5,
                "t": now_ms - 86400 * 1000,
                "v": {"discoveryTopic": "ceramic glaze chemistry", "matchedTopics": ["ceramic glaze chemistry", "kiln firing"]},
            },
        },
        "mined": {
            "v_fresh": {"t": now_ms, "topics": ["ceramic glaze chemistry", "kiln glaze"]},
        },
        "topicSignals": {
            "oklo stock": {"t": now_ms, "c": {"cA": {"imp": 20, "play": 0, "open": 0}}, "f": {}},
            "ceramic glaze chemistry": {"t": now_ms, "c": {"cA": {"imp": 4, "play": 3, "open": 1}}, "f": {}},
            "ash glaze": {"t": now_ms, "c": {"cA": {"imp": 3, "play": 0, "open": 0}}, "f": {}},
        },
    }
    ranking = rank_brain_topics(doc, n=10, now_ms=now_ms, deterministic=True)
    rec_topics = [r["topic"] for r in ranking["recommendations"]]
    assert "oklo stock" not in rec_topics, "stale 90d single-like topic with 20 unplayed impressions must be excluded"
    assert rec_topics[0] == "ceramic glaze chemistry"
    frontier_topics = [r["topic"] for r in ranking["exploreFrontier"]]
    assert "ash glaze" in frontier_topics, "co-mined low-impression (3 < 8) unengaged topic should appear in exploreFrontier via PPR"


def test_rank_brain_topics_ignores_pre_reset_signals_but_keeps_likes():
    day = 86400 * 1000
    now_ms = RESET + day
    doc = {
        "resetAt": RESET,
        "ratings": {
            "v1": {
                "r": 5,
                "t": RESET - day,  # liked BEFORE the reset: must survive it
                "v": {"discoveryTopic": "ceramic glaze chemistry"},
            },
        },
        "mined": {"v1": {"t": RESET - day, "topics": ["ceramic glaze chemistry", "kiln firing"]}},
        "topicSignals": {
            "crypto memes": {"t": RESET - 1000, "c": {"cA": {"imp": 3, "play": 2, "open": 1}}, "f": {}},
            "ceramic glaze chemistry": {"t": RESET - 1000, "c": {"cA": {"imp": 20}}, "f": {}},
            "kiln firing": {"t": RESET + 1000, "c": {"cA": {"imp": 1, "play": 1}}, "f": {}},
        },
    }
    ranking = rank_brain_topics(doc, n=10, now_ms=now_ms, deterministic=True)
    by_topic = {r["topic"]: r for r in ranking["recommendations"]}
    frontier = {r["topic"] for r in ranking["exploreFrontier"]}
    assert "crypto memes" not in by_topic and "crypto memes" not in frontier, "pre-reset signal-only topic must vanish"
    assert "ceramic glaze chemistry" in by_topic, "like-derived topic must survive the reset"
    assert by_topic["ceramic glaze chemistry"]["likes"] >= 0.5
    assert by_topic["ceramic glaze chemistry"]["impressions"] == 0, "pre-reset impressions are void"
    assert by_topic["kiln firing"]["plays"] == 1 and by_topic["kiln firing"]["impressions"] == 1

    # Control: without the epoch the same stale signals DO count.
    no_reset = {k: v for k, v in doc.items() if k != "resetAt"}
    ranking = rank_brain_topics(no_reset, n=10, now_ms=now_ms, deterministic=True)
    by_topic = {r["topic"]: r for r in ranking["recommendations"]}
    assert "crypto memes" in by_topic
    assert by_topic["ceramic glaze chemistry"]["impressions"] == 20


def test_ground_topics_algorithmically_classifies_real_dead_slop():
    verdicts = ground_topics_algorithmically([
        {
            "topic": "ceramic glaze chemistry",
            "results": [
                {"title": "Understanding Ceramic Glaze Chemistry", "channel": "Pottery Lab", "views": 15000, "year": 2025},
                {"title": "Ceramic Glaze Chemistry: Silica and Alumina", "channel": "Kiln Craft", "views": 8200, "year": 2024},
                {"title": "Glaze Chemistry Basics for Potters", "channel": "Earth Studio", "views": 24000, "year": 2025},
            ],
        },
        {
            "topic": "empty niche xyz",
            "results": [],
        },
        {
            "topic": "shocking clickbait",
            "results": [
                {"title": "YOU WON'T BELIEVE WHAT HAPPENED!!! GONE WRONG", "channel": "SlopCh", "views": 90000, "year": 2025},
                {"title": "TOP 10 INSANE SHOCKING MOMENTS EXPOSED!!!", "channel": "SlopCh2", "views": 50000, "year": 2025},
            ],
        },
    ])
    by_topic = {v["topic"]: v["verdict"] for v in verdicts}
    assert by_topic["ceramic glaze chemistry"] == "REAL"
    assert by_topic["empty niche xyz"] == "DEAD"
    assert by_topic["shocking clickbait"] == "SLOP"


def test_classify_topic_channel_is_music():
    item = classify_music_video("vid1", {
        "r": 5,
        "t": 1000,
        "v": {"title": "Weightless", "channelName": "Marconi Union - Topic", "duration": 300},
    })
    assert item["isMusic"] is True
    assert item["reason"] == "topic_or_ytm"
    assert item["isTopicChannel"] is True
    assert item["artist"] == "Marconi Union"
    assert item["artistKey"] == "marconi union"
    assert item["isDjMix"] is False


def test_classify_artist_dash_title_official_video():
    item = classify_music_video("vid2", {
        "r": 5,
        "t": 1000,
        "v": {"title": "Bonobo - Kerala (Official Video)", "channelName": "Bonobo", "duration": 230},
    })
    assert item["isMusic"] is True
    assert item["reason"] == "title_hint"
    assert item["artist"] == "Bonobo"
    assert item["title"] == "Kerala", item["title"]
    assert item["isDjMix"] is False


def test_classify_artist_dash_title_without_hint():
    item = classify_music_video("vid3", {
        "r": 5,
        "t": 1000,
        "v": {"title": "Khruangbin - August 10", "channelName": "Khruangbin", "duration": 250},
    })
    assert item["isMusic"] is True
    assert item["reason"] == "artist_dash_title"
    assert item["artist"] == "Khruangbin"
    assert item["title"] == "August 10"


def test_classify_rejects_tutorial():
    item = classify_music_video("vid4", {
        "r": 5,
        "t": 1000,
        "v": {"title": "How to make a ceramic mug", "channelName": "Pottery Lab", "duration": 900},
    })
    assert item["isMusic"] is False
    assert item["reason"] == "non_music_marker"


def test_classify_rejects_coding_vlog():
    item = classify_music_video("vid5", {
        "r": 5,
        "t": 1000,
        "v": {"title": "Building a Rust parser from scratch", "channelName": "Devlog", "duration": 1200},
    })
    assert item["isMusic"] is False
    assert item["reason"] == "non_music_marker"


def test_classify_detects_dj_mix_by_duration_and_title():
    long_item = classify_music_video("vid6", {
        "r": 5,
        "t": 1000,
        "v": {"title": "Bonobo - Late Night Tales", "channelName": "Bonobo", "duration": 3600},
    })
    assert long_item["isDjMix"] is True, "over 14 minutes is a mix"

    titled = classify_music_video("vid7", {
        "r": 5,
        "t": 1000,
        "v": {"title": "Kerri Chandler - Boiler Room Set", "channelName": "Kerri Chandler", "duration": 700},
    })
    assert titled["isDjMix"] is True, "Boiler Room in the title is a DJ mix"
    assert titled["isMusic"] is True


def test_classify_ytm_surface_and_credits():
    item = classify_music_video("vid8", {
        "r": 5,
        "t": 1000,
        "v": {
            "title": "Anything At All",
            "channelName": "Some Uploader",
            "duration": 200,
            "surface": "ytm",
            "musicCredits": {"song": "Redbone", "artist": "Childish Gambino", "album": "Awaken"},
        },
    })
    assert item["isMusic"] is True
    assert item["reason"] == "topic_or_ytm"
    assert item["artist"] == "Childish Gambino"
    assert item["title"] == "Redbone"


def test_extract_music_likes_feed_since_cursor_and_tombstones():
    doc = {
        "ratings": {
            "old": {"r": 5, "t": 100, "v": {"title": "Weightless", "channelName": "Marconi Union - Topic", "duration": 300}},
            "unliked": {"r": 0, "t": 200, "v": {"title": "Random clip", "channelName": "Someone", "duration": 60}},
            "tutorial": {"r": 5, "t": 300, "v": {"title": "How to glaze a bowl", "channelName": "Pottery Lab", "duration": 800}},
        },
    }
    feed = extract_music_likes_feed(doc, since=150)
    assert feed["count"] == 1, feed
    assert feed["items"][0]["videoId"] == "unliked"
    assert feed["items"][0]["rating"] == 0
    assert feed["cursor"] == 300

    # The tombstone can be suppressed when only live likes are wanted.
    no_tombstones = extract_music_likes_feed(doc, since=150, include_unliked=False)
    assert no_tombstones["count"] == 0

    # since=0 returns the music like, ordered by ratedAt.
    full = extract_music_likes_feed(doc)
    assert [it["videoId"] for it in full["items"]] == ["old", "unliked"]
    assert full["cursor"] == 300


def test_extract_music_likes_feed_tombstone_of_music_video():
    doc = {
        "ratings": {
            "song": {"r": 0, "t": 500, "v": {"title": "Kerala", "channelName": "Bonobo - Topic", "duration": 230}},
        },
    }
    feed = extract_music_likes_feed(doc)
    assert feed["count"] == 1
    assert feed["items"][0]["isMusic"] is True
    assert feed["items"][0]["rating"] == 0


# ── frontier: "low impressions AND high PPR" (plan §4.5) ────────────────────
#
# The old predicate was `imp == 0`, so a topic shown even once was never
# exploration material. The contract now: imp < 8 (same threshold as the
# client's OUTCOME_IGNORED_MIN_IMPRESSIONS) AND ppr > 0 AND decayed likes
# < 0.5, and the frontier must respect the existing hard skip
# (likes < 0.5 && imp >= 8 && play == 0 && open == 0). Ordering is
# (-ppr, imp, topic) so a never-shown high-PPR topic still leads.

NOW = 1_700_000_000_000


def _frontier_doc():
    """One fresh like seeds 'ceramic glaze chemistry'. Two signal-only topics
    bridge into that cluster through the shared 'glaze' token (token-overlap
    PPR edges), so both have ppr > 0 and zero decayed likes:
      * 'soda ash glaze' — 5 unengaged impressions: under the old predicate
        this was NOT frontier; under the new contract it must be.
      * 'oklo glaze' — 9 unengaged impressions (>= 8) across two browsers:
        the hard skip must keep it out of recommendations AND the frontier.
    """
    return {
        "ratings": {
            "v1": {
                "r": 5,
                "t": NOW,
                "v": {"discoveryTopic": "ceramic glaze chemistry"},
            },
        },
        "mined": {"v1": {"t": NOW, "topics": ["ceramic glaze chemistry"]}},
        "topicSignals": {
            "soda ash glaze": {
                "t": NOW,
                "c": {"cA": {"imp": 5, "play": 0, "open": 0}},
                "f": {},
            },
            "oklo glaze": {
                "t": NOW,
                "c": {
                    "cB": {"imp": 5, "play": 0, "open": 0},
                    "cC": {"imp": 4, "play": 0, "open": 0},
                },
                "f": {},
            },
        },
    }


def test_frontier_includes_low_imp_high_ppr_topic():
    ranking = rank_brain_topics(_frontier_doc(), n=10, now_ms=NOW, deterministic=True)
    rec = {r["topic"] for r in ranking["recommendations"]}
    frontier = {r["topic"] for r in ranking["exploreFrontier"]}
    assert "soda ash glaze" in rec
    assert "soda ash glaze" in frontier, (
        "low-imp (5 < 8) unengaged topic bridged into the liked cluster by PPR must be frontier"
    )


def test_frontier_excludes_high_imp_dead_topic_even_with_ppr():
    # 'oklo glaze' shares the 'glaze' token with the liked cluster so its PPR
    # is non-zero; only the hard skip may keep it out — and it must.
    ranking = rank_brain_topics(_frontier_doc(), n=10, now_ms=NOW, deterministic=True)
    by_topic = {r["topic"]: r for r in ranking["recommendations"]}
    frontier = {r["topic"] for r in ranking["exploreFrontier"]}
    assert "oklo glaze" not in by_topic, "9 unengaged impressions + no likes = hard skip"
    assert "oklo glaze" not in frontier, "the frontier must respect the same hard skip (imp >= 8)"


def test_frontier_never_shown_ranks_above_shown_low_ppr():
    """Sort key (-ppr, imp, topic): the never-shown (imp 0) topic riding the
    fresh-like cluster must lead the shown-once (imp 1) topic that only
    bridges through a 60-day-old like (decayed weight 0.25 = weak PPR)."""
    doc = _frontier_doc()
    doc["ratings"]["v_old"] = {
        "r": 5,
        "t": NOW - 60 * 86400 * 1000,
        "v": {"discoveryTopic": "oklo kiln firing"},
    }
    doc["mined"]["v_old"] = {"t": NOW, "topics": ["oklo kiln firing"]}
    doc["topicSignals"]["wood kiln shelf"] = {
        "t": NOW,
        "c": {"cA": {"imp": 1, "play": 0, "open": 0}},
        "f": {},
    }
    ranking = rank_brain_topics(doc, n=10, now_ms=NOW, deterministic=True)
    frontier = [r["topic"] for r in ranking["exploreFrontier"]]
    assert "soda ash glaze" in frontier and "wood kiln shelf" in frontier
    assert frontier.index("soda ash glaze") < frontier.index("wood kiln shelf"), (
        "never-shown high-PPR topic must lead a shown-once low-PPR topic"
    )


# ── GET /sync/brain/frontier-seeds ───────────────────────────────────────────


def test_frontier_seeds_endpoint_payload_shape():
    """Payload contract: {profile, resetAt, seeds[{topic, ppr, impressions}]},
    capped at 15, mirroring rank_brain_topics' exploreFrontier. Mongo is
    patched out — no network paths are exercised."""
    import main as sync_main
    from fastapi.testclient import TestClient

    doc = _frontier_doc()
    doc["resetAt"] = RESET
    doc["profile"] = {"text": "ceramics enthusiast", "generatedAt": 123, "likeCount": 1}

    class _FakeState:
        def __init__(self):
            self.calls = []

        def find_one(self, flt):
            self.calls.append(flt)
            return dict(doc)

    fake = _FakeState()
    original = sync_main._state
    sync_main._state = fake
    try:
        client = TestClient(sync_main.app)
        resp = client.get("/sync/brain/frontier-seeds")
        assert resp.status_code == 200
        body = resp.json()
        assert set(body) == {"profile", "resetAt", "seeds"}
        assert fake.calls == [{"_id": "global"}], "must read the one global document"
        assert body["resetAt"] == RESET
        assert body["profile"] == doc["profile"]
        assert isinstance(body["seeds"], list) and 0 < len(body["seeds"]) <= 15
        for seed in body["seeds"]:
            assert set(seed) == {"topic", "ppr", "impressions"}
            assert isinstance(seed["topic"], str)
            assert isinstance(seed["ppr"], float)
            assert isinstance(seed["impressions"], int)
        seeds_by_topic = {s["topic"]: s for s in body["seeds"]}
        assert "soda ash glaze" in seeds_by_topic
        assert seeds_by_topic["soda ash glaze"]["impressions"] == 5
        assert "oklo glaze" not in seeds_by_topic, "hard-skipped topic must not be a seed"
        # Same list rank_brain_topics produces, projected to the seed shape.
        expected = [
            {"topic": s["topic"], "ppr": s["ppr"], "impressions": s["impressions"]}
            for s in rank_brain_topics(doc)["exploreFrontier"][:15]
        ]
        assert body["seeds"] == expected
    finally:
        sync_main._state = original


def test_frontier_seeds_endpoint_empty_doc_returns_no_seeds():
    """No brain document at all -> {"seeds": []} (with neutral profile/resetAt)."""
    import main as sync_main
    from fastapi.testclient import TestClient

    class _EmptyState:
        def find_one(self, flt):
            return None

    original = sync_main._state
    sync_main._state = _EmptyState()
    try:
        client = TestClient(sync_main.app)
        body = client.get("/sync/brain/frontier-seeds").json()
        assert body["seeds"] == []
        assert body["resetAt"] == 0
        assert body["profile"] is None
    finally:
        sync_main._state = original


# ── blocked_channels: per-key LWW with surviving tombstones ─────────────────

def test_blocked_channels_newer_wins():
    base = {"UCabc": {"name": "Chan", "id": "UCabc", "t": 100, "blocked": True}}
    inc = {"UCabc": {"name": "Chan", "id": "UCabc", "t": 200, "blocked": False}}
    out = _merge_blocked_channels(base, inc)
    assert out["UCabc"]["blocked"] is False
    assert out["UCabc"]["t"] == 200


def test_blocked_channels_stale_ignored():
    base = {"UCabc": {"name": "Chan", "id": "UCabc", "t": 100, "blocked": True}}
    inc = {"UCabc": {"name": "Chan", "id": "UCabc", "t": 50, "blocked": False}}
    out = _merge_blocked_channels(base, inc)
    assert out["UCabc"]["blocked"] is True
    assert out["UCabc"]["t"] == 100


def test_blocked_channels_tombstone_propagates():
    base = {"ucx": {"name": "Chan", "id": "ucx", "t": 100, "blocked": True}}
    inc = {"ucx": {"name": "Chan", "id": "ucx", "t": 300, "blocked": False}}
    assert _merge_blocked_channels(base, inc)["ucx"]["blocked"] is False


def test_blocked_channels_disjoint_union():
    base = {"a": {"name": "A", "id": "a", "t": 1, "blocked": True}}
    inc = {"b": {"name": "B", "id": "b", "t": 1, "blocked": True}}
    assert set(_merge_blocked_channels(base, inc)) == {"a", "b"}


def test_blocked_channels_equal_t_takes_incoming():
    base = {"a": {"name": "A", "id": "a", "t": 100, "blocked": True}}
    inc = {"a": {"name": "A", "id": "a", "t": 100, "blocked": False}}
    assert _merge_blocked_channels(base, inc)["a"]["blocked"] is False


def test_blocked_channels_tolerates_garbage():
    base = {"a": {"name": "A", "id": "a", "t": 1, "blocked": True}}
    out = _merge_blocked_channels(base, {"a": "garbage", "b": None, "c": 5})
    assert out == base
    assert _merge_blocked_channels(None, {"x": {"name": "X", "id": "x", "t": 1, "blocked": True}})["x"]["blocked"] is True
    assert _merge_blocked_channels("garbage", {}) == {}


# ── channel_negatives / channel_profiles: per-key LWW ───────────────────────

def test_channel_negatives_lww():
    base = {"ucx": {"tokens": ["a"], "t": 100, "source": "x", "channelName": "Chan", "channelId": "ucx"}}
    inc = {"ucx": {"tokens": ["a", "b"], "t": 200, "source": "y", "channelName": "Chan", "channelId": "ucx"}}
    merged = _merge_lww_map(base, inc)
    assert merged["ucx"]["tokens"] == ["a", "b"]
    assert merged["ucx"]["source"] == "y"
    stale = {"ucx": {"tokens": [], "t": 50, "source": "z", "channelName": "Chan", "channelId": "ucx"}}
    assert _merge_lww_map(base, stale)["ucx"]["source"] == "x"


def test_channel_profiles_lww():
    base = {"p1": {"key": "p1", "name": "Chan", "channelId": "ucx", "titles": ["t1"],
                   "durations": [10], "subs": 5, "verified": False, "topics": ["a"], "forms": ["f"], "t": 100}}
    inc = {"p1": {"key": "p1", "name": "Chan", "channelId": "ucx", "titles": ["t1", "t2"],
                  "durations": [10, 20], "subs": 6, "verified": True, "topics": ["a", "b"], "forms": ["f"], "t": 200}}
    merged = _merge_lww_map(base, inc)
    assert merged["p1"]["subs"] == 6
    assert merged["p1"]["titles"] == ["t1", "t2"]
    stale = {"p1": {"key": "p1", "name": "Chan", "channelId": "ucx", "titles": [], "durations": [],
                    "subs": 1, "verified": False, "topics": [], "forms": [], "t": 50}}
    assert _merge_lww_map(base, stale)["p1"]["subs"] == 5


def test_merge_fields_carries_gossip_fields():
    blocked = {"ucx": {"name": "Chan", "id": "ucx", "t": 100, "blocked": True}}
    negatives = {"ucx": {"tokens": ["a"], "t": 100, "source": "x", "channelName": "Chan", "channelId": "ucx"}}
    profiles = {"p1": {"key": "p1", "name": "Chan", "channelId": "ucx", "titles": ["t1"], "durations": [10],
                       "subs": 5, "verified": False, "topics": ["a"], "forms": ["f"], "t": int(time.time() * 1000)}}
    existing = {}
    incoming = {"blocked_channels": blocked, "channel_negatives": negatives, "channel_profiles": profiles}
    merged = _merge_fields(existing, incoming)
    assert merged["blocked_channels"] == blocked
    assert merged["channel_negatives"] == negatives
    assert merged["channel_profiles"] == profiles


def test_merge_fields_keeps_gossip_fields_when_absent():
    blocked = {"ucx": {"name": "Chan", "id": "ucx", "t": 100, "blocked": True}}
    existing = {"blocked_channels": blocked, "channel_negatives": {}, "channel_profiles": {}}
    merged = _merge_fields(existing, {"ratings": {"A": {"r": 5, "t": 1}}})
    assert merged["blocked_channels"] == blocked
    assert merged["channel_negatives"] == {}
    assert merged["channel_profiles"] == {}


# ── malformed-input hardening (browser JSON is untrusted) ───────────────────

def test_lww_tolerates_non_dict_incoming_and_garbage_timestamps():
    assert _merge_lww_map({"A": {"r": 5, "t": 100}}, ["garbage"]) == {"A": {"r": 5, "t": 100}}
    inc = {"A": {"r": -5, "t": "200"}, "B": {"r": 5, "t": True}}
    out = _merge_lww_map({"A": {"r": 5, "t": 100}}, inc)
    assert out["A"]["r"] == -5  # coerced "200" > 100
    assert out["B"]["t"] is True  # malformed bool reads as epoch 0


def test_watched_coerces_garbage_without_raising():
    assert _merge_watched(None, ["garbage"]) == {}
    assert _merge_watched({"A": 500}, {"A": "200", "B": "x"}) == {"A": 500, "B": 0}


def test_playlists_tolerate_non_dict_incoming():
    base = {"p1": {"name": "Fav", "t": 10, "videos": {}}}
    assert _merge_playlists(base, "garbage") == base
    merged = _merge_playlists(base, {"p1": {"name": "New", "t": "20", "videos": {}}})
    assert merged["p1"]["name"] == "New"


def test_signals_tolerate_garbage_timestamps_and_shapes():
    assert _merge_topic_signals({}, ["not", "a", "dict"]) == {}
    merged = _merge_topic_signals({}, {"k": {"t": "not-a-number", "c": {"cA": {"imp": 2}}, "f": {}}})
    assert merged["k"]["t"] == 0
    assert _total(merged, "k") == 2
    # Garbage in a stored record must not crash the t comparison.
    assert _merge_topic_signals({"x": "garbage"}, {"x": "also garbage"}) == {}
    assert _merge_topic_signals(
        {"k": {"t": "bad", "c": {"cA": "nope"}, "f": {}}},
        {"k": {"t": 5, "c": {"cA": {"imp": 3}}, "f": {}}},
    )["k"]["t"] == 5


def test_profile_generated_at_coercion():
    from main import _merge_profile

    base = {"text": "old", "generatedAt": 100}
    newer = {"text": "new", "generatedAt": "200"}
    assert _merge_profile(base, newer)["text"] == "new"
    assert _merge_profile(newer, base)["text"] == "new"


def test_rank_brain_topics_handles_garbage_doc_and_normalized_signal_keys():
    assert rank_brain_topics("not a dict")["totalActiveTopics"] == 0
    doc = {
        "ratings": "garbage",
        "topicSignals": {
            "  Kiln Firing  ": {"t": 100, "c": {"cA": {"imp": 2}}, "f": {}},
            "bad": "not a dict",
        },
    }
    ranking = rank_brain_topics(doc, deterministic=True)
    by_topic = {r["topic"]: r for r in ranking["recommendations"]}
    assert by_topic["kiln firing"]["impressions"] == 2
    assert "bad" not in by_topic


def test_rank_brain_topics_merges_colliding_signal_keys_per_client():
    doc = {
        "topicSignals": {
            "Kiln Firing": {
                "t": 100,
                "c": {"cA": {"imp": 2, "play": 1, "open": 0}},
                "f": {},
            },
            " kiln firing ": {
                "t": 200,
                "c": {
                    "cA": {"imp": 1, "play": 3, "open": 2},
                    "cB": {"imp": 4, "play": 0, "open": 0},
                },
                "f": {},
            },
        },
    }
    ranking = rank_brain_topics(doc, deterministic=True)
    item = {r["topic"]: r for r in ranking["recommendations"]}["kiln firing"]
    # Per-client high-water: cA imp=max(2,1)=2, plays=max(1,3)=3, opens=max(0,2)=2;
    # cB adds imp=4. Using only the newest record would report 5 impressions.
    assert item["impressions"] == 6
    assert item["plays"] == 3


def test_music_feed_normalizes_since_and_non_string_topics():
    doc = {
        "ratings": {
            "song": {
                "r": 5,
                "t": 500,
                "v": {
                    "title": "Just a song",
                    "channelName": "Uploader",
                    "matchedTopics": [123],
                },
            },
        },
    }
    feed = extract_music_likes_feed(doc, since="500")
    assert feed["count"] == 0 and feed["cursor"] == 500
    item = classify_music_video("song", doc["ratings"]["song"])
    assert item["isMusic"] is False
    assert item["reason"] != "non_music_marker"


def test_ground_topics_tolerates_non_list_results_and_titles():
    verdicts = ground_topics_algorithmically([
        {"topic": "kiln firing", "results": {"title": "bad shape"}},
        {"topic": "glaze chemistry", "titles": "not a list", "results": []},
    ])
    assert [v["verdict"] for v in verdicts] == ["DEAD", "DEAD"]


def test_ground_topics_uses_result_titles_when_titles_list_is_empty():
    year = time.gmtime().tm_year
    verdicts = ground_topics_algorithmically([{
        "topic": "kiln firing",
        "titles": [],
        "results": [
            {"title": "Kiln Firing Basics", "channel": "Pottery Lab", "views": 15000, "year": year},
            {"title": "Kiln Firing Temperatures", "channel": "Glaze Studio", "views": 12000, "year": year},
        ],
    }])
    assert verdicts[0]["verdict"] == "REAL", verdicts[0]


def test_ground_topics_keeps_result_metadata_aligned_with_fallback_titles():
    year = time.gmtime().tm_year
    verdicts = ground_topics_algorithmically([{
        "topic": "kiln firing",
        "titles": [],
        "results": [
            {"title": "", "channel": "", "views": 1, "year": year - 20},
            {"title": "Kiln Firing Basics", "channel": "Solo Studio", "views": 12000, "year": year},
            {"title": "Kiln Firing Temperatures", "channel": "Solo Studio", "views": 9000, "year": year},
            {"title": "Kiln Firing Guide", "channel": "Glaze Studio", "views": 11000, "year": year},
        ],
    }])
    # Correct pairing sees Solo Studio + Glaze Studio (2 channels) -> REAL.
    # Index-compacted titles would score r0/r1/r2 and see only one channel -> MIXED.
    assert verdicts[0]["verdict"] == "REAL", verdicts[0]


def test_infinity_timestamps_do_not_crash_mergers():
    # JSON accepts Infinity; int(float("inf")) raises OverflowError.
    assert _merge_reset_at(float("inf"), 5) == 5
    out = _merge_lww_map({"A": {"r": 5, "t": 100}}, {"A": {"r": -5, "t": float("inf")}})
    assert out["A"]["r"] == 5, "non-finite timestamp coerces to epoch 0"


def test_signals_drop_non_finite_counters_from_base_and_incoming():
    merged = _merge_topic_signals({}, {
        "k": {
            "t": float("inf"),
            "c": {"cA": {"imp": float("inf"), "play": 3}},
            "f": {"x": float("inf"), "y": 2},
        },
    })
    assert merged["k"]["t"] == 0
    assert merged["k"]["c"]["cA"] == {"play": 3}
    assert merged["k"]["f"] == {"y": 2}

    stored = {
        "k": {
            "t": 1,
            "c": {"cA": {"imp": float("inf"), "open": 1}},
            "f": {"x": float("-inf"), "y": 2},
        },
    }
    sanitized = _merge_topic_signals(stored, {})
    assert sanitized["k"]["c"]["cA"] == {"open": 1}
    assert sanitized["k"]["f"] == {"y": 2}

    with_incoming = _merge_topic_signals(stored, {
        "k": {"t": 2, "c": {"cB": {"imp": float("inf")}}, "f": {}},
    })
    assert with_incoming["k"]["c"] == {"cA": {"open": 1}}
    assert with_incoming["k"]["f"] == {"y": 2}


def test_ranking_with_infinite_signal_values_stays_finite():
    doc = {
        "ratings": {
            "v": {
                "r": 5,
                "t": float("inf"),
                "v": {"discoveryTopic": "kiln firing"},
            },
        },
        "topicSignals": {
            "kiln firing": {
                "t": float("inf"),
                "c": {"cA": {"imp": float("inf"), "play": float("inf")}},
                "f": {"imp": float("inf")},
            },
        },
    }
    ranking = rank_brain_topics(doc, deterministic=True, now_ms=1_700_000_000_000)
    by_topic = {r["topic"]: r for r in ranking["recommendations"]}
    assert "kiln firing" in by_topic
    item = by_topic["kiln firing"]
    assert item["impressions"] == 0
    assert item["plays"] == 0
    for key in ("score", "ppr", "posteriorMean", "likes"):
        assert math.isfinite(item[key]), key
    for seed in ranking["exploreFrontier"]:
        for key in ("score", "ppr", "posteriorMean", "likes"):
            assert math.isfinite(seed[key]), key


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
    from brain_graph import _video_topic_labels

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
    # Non-string title/channelName must not crash.
    bad = classify_music_video("v_bad", {"r": 5, "t": 100, "v": {"title": 123, "channelName": ["x"]}})
    assert bad["isMusic"] is False
    assert bad["rawTitle"] == ""

    # Audit markers / non-strings in matchedTopics must not block artist_dash_title.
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
    from signal_merge import _merge_max_dict

    out = _merge_max_dict(
        {"bad_str": "x", "bad_bool": True, "bad_nan": float("nan"), "neg": -5, "ok": 3},
        {"neg": -2, "ok": 1, "inc_neg": -4, "inc_inf": float("inf"), "inc_ok": 7},
    )
    assert out == {"neg": 0, "ok": 3, "inc_neg": 0, "inc_ok": 7}


def _run_all():
    fns = [v for k, v in sorted(globals().items()) if k.startswith("test_") and callable(v)]
    for fn in fns:
        fn()
        print(f"  ✅ {fn.__name__}")
    print(f"\nAll {len(fns)} merge tests passed.")


if __name__ == "__main__":
    _run_all()
