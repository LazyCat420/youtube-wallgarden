"""Unit tests for sync-service/channel_trust.py and brain_graph.py corroboration (no network/Mongo)."""

from __future__ import annotations

import json
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import brain_graph as bg  # noqa: E402 — sibling module import after sys.path setup
import channel_trust as ct  # noqa: E402 — sibling module import after sys.path setup


class FakeCollection:
    """In-memory Mongo collection stub so tests never touch a real database."""

    def __init__(self, initial: list[dict] | None = None):
        self.docs: dict[str, dict] = {d["key"]: dict(d) for d in (initial or []) if d.get("key")}

    def find(self, query=None, _proj=None):
        cutoff = 0
        if isinstance(query, dict) and isinstance(query.get("updatedAt"), dict):
            cutoff = int(query["updatedAt"].get("$gte") or 0)
        return [dict(d) for d in self.docs.values() if int(d.get("updatedAt") or 0) >= cutoff]

    def bulk_write(self, ops, ordered=False):
        for op in ops:
            key = op._filter["key"]
            if isinstance(op._doc, dict) and "$set" in op._doc:
                existing = dict(self.docs.get(key) or {})
                existing.update(op._doc["$set"])
                self.docs[key] = existing
            else:
                self.docs[key] = dict(op._doc)

    def delete_many(self, flt):
        if not flt:
            self.docs.clear()
            return
        nin = set(((flt.get("key") or {}).get("$nin")) or [])
        for k in list(self.docs.keys()):
            if k not in nin:
                del self.docs[k]


def test_parse_about_and_featured():
    thumb = '{"thumbnails":[{"url":"//yt3.googleusercontent.com/abc=s88","width":88,"height":88},{"url":"//yt3.googleusercontent.com/def=s176","width":176,"height":176}]}'
    html = (
        '<link rel="canonical" href="https://www.youtube.com/channel/UCself000000000000000000">'
        '{"aboutChannelViewModel":{"joinedDateText":{"content":"Joined Apr 14, 2010"}}}'
        '{"tooltip":"Verified"}'
        '{"gridChannelRenderer":{"channelId":"UC12345678901234567890ab","thumbnail":' + thumb + ',"title":{"simpleText":"Charles Dowding"}}}'
        '{"gridChannelRenderer":{"channelId":"UC98765432109876543210cd","thumbnail":' + thumb + ',"title":{"runs":[{"text":"Paste Magazine"}]}}}'
        '{"gridChannelRenderer":{"channelId":"UCself000000000000000000","title":{"simpleText":"Self"}}}'
    )
    assert ct.extract_canonical_uc_id(html) == "UCself000000000000000000"
    info = ct.parse_channel_about_html(html)
    assert info["joinedYear"] == 2010
    assert info["verified"] is True
    featured = ct.parse_featured_channels_html(html, self_channel_id="UCself000000000000000000")
    assert [(f["id"], f["name"]) for f in featured] == [
        ("UC12345678901234567890ab", "Charles Dowding"),
        ("UC98765432109876543210cd", "Paste Magazine"),
    ]
    # Canonical ID extraction ignores an earlier featured channelId in favor of canonical link / externalId.
    featured_first_html = (
        '{"gridChannelRenderer":{"channelId":"UCfeat000000000000000000","title":{"simpleText":"Featured"}}}'
        '<link rel="canonical" href="https://www.youtube.com/channel/UCowner00000000000000000">'
        '{"externalId":"UCowner00000000000000000"}'
    )
    assert ct.extract_canonical_uc_id(featured_first_html) == "UCowner00000000000000000"


def test_promo_badge_narrowing_and_blocked_polarity():
    assert ct.is_promo_badge_channel("Comedy Central") is False
    assert ct.is_promo_badge_channel("Drama") is False
    assert ct.is_promo_badge_channel("Kurzgesagt · In a Nutshell") is False
    assert ct.is_promo_badge_channel("Drama • S1 E2") is True
    assert ct.is_promo_badge_channel("HBO Max • Drama") is True
    assert ct.is_promo_badge_channel("STARZ") is True

    blocked = {
        "jack": {"id": "", "name": "Jack", "blocked": True},
        "UCunblk00000000000000000": {"id": "UCunblk00000000000000000", "name": "Unblocked Chan", "blocked": False},
        "UCblk0000000000000000000": {"id": "UCblk0000000000000000000", "name": "Blocked Real", "blocked": True},
    }
    assert ct.is_blocked_channel("", "Jack and Jill Gardening", blocked) is False
    assert ct.is_blocked_channel("", "Jack", blocked) is True
    assert ct.is_blocked_channel("UCunblk00000000000000000", "Unblocked Chan", blocked) is False
    assert ct.is_blocked_channel("UCblk0000000000000000000", "Blocked Real", blocked) is True


def test_parse_rss_skips_incomplete_before_limit():
    rss = """<?xml version="1.0" encoding="UTF-8"?>
    <feed xmlns:yt="http://www.youtube.com/xml/schemas/2015"
          xmlns:media="http://search.yahoo.com/mrss/"
          xmlns="http://www.w3.org/2005/Atom">
      <title>Living Soil Lab</title>
      <entry><title>Scheduled item without videoId</title></entry>
      <entry>
        <yt:videoId>dQw4w9WgXcQ</yt:videoId>
        <title>No-Till Compost Bed Walkthrough</title>
        <published>2026-05-01T12:00:00+00:00</published>
        <media:group><media:description>Check https://youtube.com/@CharlesDowding and https://youtube.com/channel/UC99999999999999999999ab</media:description></media:group>
      </entry>
    </feed>"""
    vids = ct.parse_rss_videos(rss, "UCsoil000000000000000000", "Living Soil Lab", limit=1)
    assert len(vids) == 1
    assert vids[0]["id"] == "dQw4w9WgXcQ"
    refs = ct.extract_description_channel_refs(rss, self_channel_id="UCsoil000000000000000000")
    assert "@CharlesDowding" in refs
    assert "UC99999999999999999999ab" in refs


def test_reddit_zero_score_rejected():
    posts = [
        {"title": "Zero point spam", "score": 0, "url": "https://youtube.com/watch?v=zzzzzzzzzzz", "subreddit": "gardening"},
        {"title": "Good guide", "score": 25, "url": "https://youtu.be/aaaaaaaaaaa", "subreddit": "gardening"},
    ]
    res = ct.extract_reddit_youtube_channels(posts, min_score=10)
    assert [r["id"] for r in res] == ["aaaaaaaaaaa"]


def test_seed_extraction_uses_discovery_topic_subscriptions_and_rejected_facets():
    doc = {
        "ratings": {
            "v1": {
                "r": 5,
                "v": {
                    "channelId": "UCpotter0000000000000000",
                    "channelName": "Stoneware Studio",
                    "discoveryTopic": "kiln firing",
                    "matchedTopics": ["wood ash glaze"],
                },
            },
            "v2": {"r": 5, "v": {"channelId": "", "channelName": "Drama • S1 E2"}},
        },
        "mined": {"v1": {"topics": ["vegan pottery"]}},
        "rejectedFacets": {"vegan": {"facet": "vegan", "aliases": ["vegan"]}},
        "channels": [{"id": "UCsub0000000000000000000", "name": "Subscribed Specialist"}],
        "blocked_channels": {},
    }
    seeds = ct.seed_trusted_channels(doc)
    assert "UCpotter0000000000000000" in seeds
    assert "kiln firing" in seeds["UCpotter0000000000000000"]["topics"]
    assert "wood ash glaze" in seeds["UCpotter0000000000000000"]["topics"]
    assert "vegan pottery" not in seeds["UCpotter0000000000000000"]["topics"]
    assert "UCsub0000000000000000000" in seeds
    assert "Subscribed channel" in seeds["UCsub0000000000000000000"]["provenance"]


def test_cache_merge_blocks_stale_seeds_and_preserves_live_updates():
    now_ms = int(time.time() * 1000)
    col = FakeCollection([
        {
            "key": "UCpotter0000000000000000",
            "channelId": "UCpotter0000000000000000",
            "name": "Stoneware Studio",
            "tier": "seed",
            "trustScore": 0.90,
            "joinedYear": 2012,
            "verified": True,
            "likes": 1,
            "topics": ["old topic"],
            "recentVideos": [{"id": "rv1", "title": "Kiln Build", "channelId": "UCpotter0000000000000000", "channelName": "Stoneware Studio"}],
            "updatedAt": now_ms,
            "refreshedAt": now_ms,
        },
        {
            "key": "UCremoved000000000000000",
            "channelId": "UCremoved000000000000000",
            "name": "Unliked Seed",
            "tier": "seed",
            "trustScore": 0.85,
            "updatedAt": now_ms,
        },
        {
            "key": "UCblocked000000000000000",
            "channelId": "UCblocked000000000000000",
            "name": "Blocked Slop",
            "tier": "endorsed_1hop",
            "trustScore": 0.70,
            "updatedAt": now_ms,
        },
    ])
    doc = {
        "ratings": {
            "v1": {"r": 5, "v": {"channelId": "UCpotter0000000000000000", "channelName": "Stoneware Studio", "discoveryTopic": "kiln firing"}},
            "v2": {"r": 5, "v": {"channelId": "UCpotter0000000000000000", "channelName": "Stoneware Studio", "discoveryTopic": "glaze chemistry"}},
        },
        "blocked_channels": {"UCblocked000000000000000": {"id": "UCblocked000000000000000", "name": "Blocked Slop", "blocked": True}},
    }
    summary = ct.build_trust_summary(doc, col=col)
    assert summary["totalTrusted"] == 1
    assert summary["lastRefreshedAt"] == now_ms
    top = summary["topChannels"][0]
    assert top["likes"] == 2
    assert top["joinedYear"] == 2012
    assert "glaze chemistry" in top["topics"]

    # Promoting a cached endorsed_1hop channel to a live seed preserves endorsements and provenance.
    col_prom = FakeCollection([{
        "key": "UCprom000000000000000000", "channelId": "UCprom000000000000000000", "name": "Promoted Peer",
        "tier": "endorsed_1hop", "trustScore": 0.78, "endorsements": 2, "endorsedBy": ["UCa", "UCb"],
        "provenance": ["Featured by Seed A"], "joinedYear": 2015, "updatedAt": now_ms, "refreshedAt": now_ms,
    }])
    doc_prom = {"ratings": {"vp": {"r": 5, "v": {"channelId": "UCprom000000000000000000", "channelName": "Promoted Peer", "discoveryTopic": "pottery"}}}}
    prom_top = ct.build_trust_summary(doc_prom, col=col_prom)["topChannels"][0]
    assert prom_top["tier"] == "seed" and prom_top["endorsements"] == 2 and prom_top["endorsedBy"] == ["UCa", "UCb"]
    assert "Featured by Seed A" in prom_top["provenance"], "promoted endorsed_1hop seed retains endorsement provenance"


def test_query_short_and_non_latin_topics_and_oembed_hn():
    col = FakeCollection()
    doc = {
        "ratings": {
            "v1": {"r": 5, "v": {"channelId": "UCpotter0000000000000000", "channelName": "Stoneware Studio", "discoveryTopic": "керамика"}},
        },
        "blocked_channels": {"blocked_hn": {"id": "", "name": "Blocked Tech", "blocked": True}},
    }
    res_ai = ct.query_trusted_channels(doc, topic="AI", include_hn=False, col=col)
    assert res_ai["channels"] == [], "short topic AI must not match unrelated potter seed"

    res_cyr = ct.query_trusted_channels(doc, topic="керамика", include_hn=False, col=col)
    assert len(res_cyr["channels"]) == 1

    orig_http = ct._http_get_text
    ct._hn_cache.clear()
    ct._oembed_cache.clear()
    try:
        def fake_http(url, timeout=6):
            if "hn.algolia.com" in url:
                assert "numericFilters=points%3E30" in url
                return json.dumps({
                    "hits": [
                        {"title": "Rust GPU Talk", "url": "https://youtube.com/watch?v=rustTalk001", "points": 180, "created_at_i": 1700000000},
                        {"title": "Blocked Video", "url": "https://youtube.com/watch?v=blkVid00001", "points": 90, "created_at_i": 1700000000},
                    ]
                })
            if "rustTalk001" in url:
                return json.dumps({"author_name": "Jon Gjengset", "author_url": "https://www.youtube.com/channel/UCjon0000000000000000000"})
            if "blkVid00001" in url:
                return json.dumps({"author_name": "Blocked Tech", "author_url": "https://www.youtube.com/@blockedtech"})
            return "{}"

        ct._http_get_text = fake_http
        res_hn = ct.query_trusted_channels(doc, topic="rust gpu", include_hn=True, col=col)
        assert len(res_hn["videos"]) == 1
        assert res_hn["videos"][0]["channelName"] == "Jon Gjengset"
        assert res_hn["videos"][0]["channelId"] == "UCjon0000000000000000000"
        assert res_hn["videos"][0]["trustProvenance"] == ["HN 180pts"]
    finally:
        ct._http_get_text = orig_http
        ct._hn_cache.clear()
        ct._oembed_cache.clear()


def test_refresh_resolves_handle_endorsements_and_prunes_stale():
    col = FakeCollection([{"key": "UCstale00000000000000000", "tier": "seed", "updatedAt": int(time.time() * 1000)}])
    doc = {
        "ratings": {
            "v1": {"r": 5, "v": {"channelId": "UCseed000000000000000000", "channelName": "Seed Gardener", "discoveryTopic": "no till"}},
        },
        "blocked_channels": {},
    }
    orig_http = ct._http_get_text
    try:
        def fake_http(url, timeout=6):
            if "UCseed000000000000000000/about" in url:
                return '{"joinedDateText":{"content":"Joined Jan 1, 2014"}}'
            if "feeds/videos.xml" in url:
                return """<?xml version="1.0" encoding="UTF-8"?>
                <feed xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns:media="http://search.yahoo.com/mrss/" xmlns="http://www.w3.org/2005/Atom">
                  <title>Seed Gardener</title>
                  <entry>
                    <yt:videoId>seedVid0001</yt:videoId>
                    <title>Bed Prep</title>
                    <published>2026-06-01T00:00:00Z</published>
                    <media:group><media:description>Inspired by https://youtube.com/@CharlesDowding</media:description></media:group>
                  </entry>
                </feed>"""
            if "@CharlesDowding/about" in url:
                return '<meta property="og:title" content="Charles Dowding">{"channelId":"UCcdowd00000000000000000","joinedDateText":{"content":"Joined Apr 14, 2010"}}'
            return ""

        ct._http_get_text = fake_http
        out = ct.refresh_trust_graph(doc, col=col, force=True)
        assert out["endorsed1Hop"] == 1
        assert "UCcdowd00000000000000000" in col.docs
        assert col.docs["UCcdowd00000000000000000"]["name"] == "Charles Dowding"
        assert "UCstale00000000000000000" not in col.docs

        # Subscribed-only channel survives subsequent GET summary without doc['channels'] and drops if blocked.
        ct.refresh_trust_graph(
            {"ratings": {}, "blocked_channels": {}},
            subscribed_channels=[{"id": "UCsubonly000000000000000", "name": "Subscribed Only"}],
            col=col,
            force=True,
        )
        summary_sub = ct.build_trust_summary({"ratings": {}, "blocked_channels": {}}, col=col)
        assert any(c["channelId"] == "UCsubonly000000000000000" for c in summary_sub["topChannels"])
        summary_blk = ct.build_trust_summary(
            {"ratings": {}, "blocked_channels": {"UCsubonly000000000000000": {"id": "UCsubonly000000000000000", "name": "Subscribed Only", "blocked": True}}},
            col=col,
        )
        assert summary_blk["totalTrusted"] == 0
    finally:
        ct._http_get_text = orig_http


def test_brain_graph_corroboration_and_long_topic():
    now_ms = int(time.time() * 1000)
    doc = {
        "ratings": {
            "v1": {"r": 5, "t": now_ms, "v": {"discoveryTopic": "wood ash ceramic glaze chemistry"}},
            "v2": {"r": 5, "t": now_ms, "v": {"discoveryTopic": "wood ash ceramic glaze chemistry"}},
            "v3": {"r": 5, "t": now_ms, "v": {"discoveryTopic": "kefir grains"}},
            "v4": {"r": 5, "t": now_ms, "v": {"discoveryTopic": "raku firing"}},
        },
        "topicSignals": {
            "kiln building": {"t": now_ms, "c": {"c1": {"imp": 2, "play": 1}}},
            "wheel throwing": {"t": now_ms, "c": {"c1": {"imp": 3, "play": 2}}},
            "raku firing": {"t": now_ms, "c": {"c1": {"imp": 2, "play": 1}}},
        },
    }
    res = bg.rank_brain_topics(doc, n=20, now_ms=now_ms, deterministic=True)
    by_topic = {r["topic"]: r for r in res["recommendations"]}
    assert "wood ash ceramic glaze chemistry" in by_topic
    assert by_topic["wood ash ceramic glaze chemistry"]["role"] == "core"
    assert by_topic["kefir grains"]["role"] == "adjacent"
    assert by_topic["raku firing"]["role"] == "core"
    assert by_topic["kiln building"]["role"] == "adjacent", "0 likes + 1 play must not be core"
    assert by_topic["wheel throwing"]["role"] == "core", "0 likes + 2 plays is core"


def test_placeholder_channels_excluded_from_seeds_and_cache():
    now_ms = int(time.time() * 1000)
    doc = {
        "ratings": {
            "v1": {"r": 5, "v": {"channelId": "", "channelName": "YouTube Curation", "discoveryTopic": "pottery"}},
            "v2": {"r": 5, "v": {"channelId": "", "channelName": "Unknown Channel", "discoveryTopic": "pottery"}},
            "v3": {"r": 5, "v": {"channelId": "UCreal000000000000000000", "channelName": "Real Maker", "discoveryTopic": "pottery"}},
        },
        "blocked_channels": {},
    }
    seeds = ct.seed_trusted_channels(doc)
    assert list(seeds.keys()) == ["UCreal000000000000000000"]

    col = FakeCollection([
        {"key": "youtube curation", "channelId": "", "name": "YouTube Curation", "tier": "seed", "trustScore": 0.9, "updatedAt": now_ms},
    ])
    summary = ct.build_trust_summary(doc, col=col)
    assert [c["name"] for c in summary["topChannels"]] == ["Real Maker"]


def test_unliking_last_video_preserves_continuing_subscription_and_endorsement():
    now_ms = int(time.time() * 1000)
    col = FakeCollection([
        {
            "key": "UCsublike000000000000000",
            "channelId": "UCsublike000000000000000",
            "name": "Subscribed Maker",
            "tier": "seed",
            "trustScore": 0.95,
            "joinedYear": 2014,
            "verified": True,
            "likes": 1,
            "topics": ["woodworking"],
            "provenance": ["Liked channel", "Subscribed channel", "Since 2014"],
            "updatedAt": now_ms,
            "refreshedAt": now_ms,
        },
        {
            "key": "UCendorsed00000000000000",
            "channelId": "UCendorsed00000000000000",
            "name": "Endorsed Peer",
            "tier": "endorsed_1hop",
            "trustScore": 0.78,
            "topics": ["woodworking"],
            "endorsedBy": ["UCsublike000000000000000"],
            "provenance": ["Featured by Subscribed Maker"],
            "updatedAt": now_ms,
        },
    ])
    # Last like removed (ratings empty), but channel was subscribed.
    empty_doc = {"ratings": {}, "blocked_channels": {}}
    summary = ct.build_trust_summary(empty_doc, col=col)
    by_id = {c["channelId"]: c for c in summary["topChannels"]}
    assert "UCsublike000000000000000" in by_id, "continuing subscription survives last-like removal"
    assert by_id["UCsublike000000000000000"]["likes"] == 0
    assert by_id["UCsublike000000000000000"]["topics"] == [], "removed-like topics must not stay attached to subscription-only seed"
    assert "Liked channel" not in by_id["UCsublike000000000000000"]["provenance"]
    assert "Subscribed channel" in by_id["UCsublike000000000000000"]["provenance"]
    assert "UCendorsed00000000000000" in by_id, "1-hop endorsement from continuing subscription survives"
    assert by_id["UCendorsed00000000000000"]["topics"] == [], "endorsed peer must drop stale topics inherited from removed likes"
    q_wood = ct.query_trusted_channels(empty_doc, topic="woodworking", include_hn=False, col=col)
    assert q_wood["channels"] == [] and q_wood["videos"] == [], "removed-like topic must not match subscription-only seed or endorsed peer"


def test_partial_crawl_preserves_valid_cache_and_prunes_inactive():
    now_ms = int(time.time() * 1000)
    old_ts = now_ms - 3600_000
    col = FakeCollection([
        {
            "key": "UCfast000000000000000000", "channelId": "UCfast000000000000000000",
            "name": "Fast Seed", "tier": "seed", "trustScore": 0.9, "joinedYear": 2015,
            "verified": False, "likes": 2, "recentVideos": [{"id": "oldFast"}],
            "updatedAt": old_ts, "refreshedAt": old_ts,
        },
        {
            "key": "UCslow000000000000000000", "channelId": "UCslow000000000000000000",
            "name": "Slow Seed", "tier": "seed", "trustScore": 0.9, "joinedYear": 2011,
            "verified": True, "likes": 1, "recentVideos": [{"id": "keepSlowVid", "title": "Still Valid"}],
            "updatedAt": old_ts, "refreshedAt": old_ts,
        },
        {
            "key": "UCendSlow000000000000000", "channelId": "UCendSlow000000000000000",
            "name": "Endorsed By Slow", "tier": "endorsed_1hop", "trustScore": 0.78,
            "endorsedBy": ["UCslow000000000000000000"], "updatedAt": old_ts, "refreshedAt": old_ts,
        },
        {
            "key": "UCgone000000000000000000", "channelId": "UCgone000000000000000000",
            "name": "Removed Seed", "tier": "seed", "trustScore": 0.85, "updatedAt": old_ts,
        },
        {
            "key": "UCendGone000000000000000", "channelId": "UCendGone000000000000000",
            "name": "Orphan Endorsement", "tier": "endorsed_1hop", "trustScore": 0.75,
            "endorsedBy": ["UCgone000000000000000000"], "updatedAt": old_ts,
        },
    ])
    doc = {
        "ratings": {
            "v1": {"r": 5, "v": {"channelId": "UCfast000000000000000000", "channelName": "Fast Seed", "discoveryTopic": "rust"}},
            "v2": {"r": 5, "v": {"channelId": "UCslow000000000000000000", "channelName": "Slow Seed", "discoveryTopic": "pottery"}},
        },
        "blocked_channels": {},
    }
    orig_http = ct._http_get_text
    ct._last_refresh_ms = 0
    try:
        def partial_http(url, timeout=5):
            if "UCslow000000000000000000" in url:
                time.sleep(0.5)
                return ""
            if "UCfast000000000000000000/about" in url:
                return '{"joinedDateText":{"content":"Joined Jan 1, 2016"}}'
            if "UCfast000000000000000000" in url:
                return """<?xml version="1.0" encoding="UTF-8"?>
                <feed xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns="http://www.w3.org/2005/Atom">
                  <title>Fast Seed</title>
                  <entry><yt:videoId>freshFast01</yt:videoId><title>New Video</title><published>2026-06-01T00:00:00Z</published></entry>
                </feed>"""
            return ""

        ct._http_get_text = partial_http
        out = ct.refresh_trust_graph(doc, col=col, force=True, budget_s=0.18)
        assert out["budgetExhausted"] is True and out["partial"] is True
        assert ct._last_refresh_ms == 0, "partial crawl must not stamp server cooldown"
        assert "UCgone000000000000000000" not in col.docs, "removed seed pruned"
        assert "UCendGone000000000000000" not in col.docs, "orphaned endorsement pruned"
        assert col.docs["UCslow000000000000000000"]["joinedYear"] == 2011, "unfinished seed keeps cached metadata"
        assert col.docs["UCslow000000000000000000"]["recentVideos"][0]["id"] == "keepSlowVid", "unfinished seed keeps cached videos"
        assert col.docs["UCslow000000000000000000"]["refreshedAt"] == old_ts, "unfinished seed keeps prior refreshedAt"
        assert "UCendSlow000000000000000" in col.docs, "valid cached endorsement of unfinished seed preserved"
        assert col.docs["UCfast000000000000000000"]["recentVideos"][0]["id"] == "freshFast01", "completed seed updated"
        summary = ct.build_trust_summary(doc, col=col)
        assert summary["lastRefreshedAt"] > old_ts, "completed seed updates lastRefreshedAt"
        assert summary["incomplete"] is True, "summary reports incomplete while unfinished seed has refreshPartial"
    finally:
        ct._http_get_text = orig_http


def test_failed_handle_lookup_before_deadline_preserves_cached_endorsement():
    now_ms = int(time.time() * 1000)
    col = FakeCollection([
        {
            "key": "UCseedH00000000000000000", "channelId": "UCseedH00000000000000000",
            "name": "Seed With Handle", "tier": "seed", "trustScore": 0.9, "likes": 1,
            "topics": ["gardening"], "updatedAt": now_ms, "refreshedAt": now_ms,
        },
        {
            "key": "UCpeerH00000000000000000", "channelId": "UCpeerH00000000000000000",
            "name": "Cached Handle Peer", "tier": "endorsed_1hop", "trustScore": 0.78,
            "topics": ["gardening"], "endorsedBy": ["UCseedH00000000000000000"],
            "updatedAt": now_ms, "refreshedAt": now_ms,
        },
    ])
    doc = {
        "ratings": {
            "v1": {"r": 5, "v": {"channelId": "UCseedH00000000000000000", "channelName": "Seed With Handle", "discoveryTopic": "gardening"}},
        },
        "blocked_channels": {},
    }
    orig_http = ct._http_get_text
    ct._last_refresh_ms = 0
    try:
        def failing_handle_http(url, timeout=5):
            if "@PeerHandle/about" in url:
                raise TimeoutError("simulated early handle timeout")
            if "UCseedH00000000000000000/about" in url:
                return '{"joinedDateText":{"content":"Joined Jan 1, 2015"}}'
            if "feeds/videos.xml" in url:
                return """<?xml version="1.0" encoding="UTF-8"?>
                <feed xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns:media="http://search.yahoo.com/mrss/" xmlns="http://www.w3.org/2005/Atom">
                  <title>Seed With Handle</title>
                  <entry>
                    <yt:videoId>vidH0000001</yt:videoId><title>Soil</title><published>2026-06-01T00:00:00Z</published>
                    <media:group><media:description>Check https://youtube.com/@PeerHandle</media:description></media:group>
                  </entry>
                </feed>"""
            return ""

        ct._http_get_text = failing_handle_http
        out = ct.refresh_trust_graph(doc, col=col, force=True, budget_s=2.0)
        assert out["partial"] is True, "early handle failure marks refresh partial"
        assert ct._last_refresh_ms == 0, "early handle failure does not stamp server cooldown"
        assert "UCpeerH00000000000000000" in col.docs, "cached endorsement preserved when handle lookup fails before deadline"
        assert ct.build_trust_summary(doc, col=col)["incomplete"] is True
    finally:
        ct._http_get_text = orig_http


def test_handle_and_hn_requests_respect_wall_clock_deadline():
    col = FakeCollection()
    doc = {
        "ratings": {
            "v1": {"r": 5, "v": {"channelId": "UCseed000000000000000000", "channelName": "Seed Chan", "discoveryTopic": "rust"}},
        },
        "blocked_channels": {},
    }
    orig_http = ct._http_get_text
    ct._hn_cache.clear()
    try:
        # 1. Slow handle response that ignores timeout parameter
        def slow_handle_http(url, timeout=5):
            if "@SlowHandle/about" in url:
                time.sleep(0.6)
                return ""
            if "UCseed000000000000000000/about" in url:
                return '{"joinedDateText":{"content":"Joined Jan 1, 2015"}}'
            if "feeds/videos.xml" in url:
                return """<?xml version="1.0" encoding="UTF-8"?>
                <feed xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns:media="http://search.yahoo.com/mrss/" xmlns="http://www.w3.org/2005/Atom">
                  <title>Seed Chan</title>
                  <entry>
                    <yt:videoId>vid00000001</yt:videoId><title>Talk</title><published>2026-06-01T00:00:00Z</published>
                    <media:group><media:description>See https://youtube.com/@SlowHandle</media:description></media:group>
                  </entry>
                </feed>"""
            return ""

        ct._http_get_text = slow_handle_http
        t0 = time.monotonic()
        out_h = ct.refresh_trust_graph(doc, col=col, force=True, budget_s=0.18)
        elapsed_h = time.monotonic() - t0
        assert elapsed_h < 0.45, f"slow handle exceeded wall-clock deadline: {elapsed_h:.2f}s"
        assert out_h["budgetExhausted"] is True

        # 2. Slow Hacker News response that ignores timeout parameter
        def slow_hn_http(url, timeout=5):
            if "hn.algolia.com" in url:
                time.sleep(0.6)
                return "{}"
            if "UCseed000000000000000000/about" in url:
                return '{"joinedDateText":{"content":"Joined Jan 1, 2015"}}'
            return "<feed xmlns='http://www.w3.org/2005/Atom'><title>Seed Chan</title></feed>"

        ct._http_get_text = slow_hn_http
        t1 = time.monotonic()
        out_hn = ct.refresh_trust_graph(doc, topic_hints=["rust gpu"], col=col, force=True, budget_s=0.18)
        elapsed_hn = time.monotonic() - t1
        assert elapsed_hn < 0.45, f"slow HN exceeded wall-clock deadline: {elapsed_hn:.2f}s"
        assert out_hn["budgetExhausted"] is True
    finally:
        ct._http_get_text = orig_http
        ct._hn_cache.clear()


def test_refresh_respects_wall_clock_budget():
    col = FakeCollection()
    doc = {
        "ratings": {
            f"v{i}": {"r": 5, "v": {"channelId": f"UCseed{i:018d}", "channelName": f"Seed {i}", "discoveryTopic": "rust"}}
            for i in range(4)
        },
        "blocked_channels": {},
    }
    orig_http = ct._http_get_text
    try:
        def slow_http(url, timeout=5):
            time.sleep(0.5)
            return ""

        ct._http_get_text = slow_http
        t0 = time.monotonic()
        out = ct.refresh_trust_graph(doc, col=col, force=True, budget_s=0.15)
        elapsed = time.monotonic() - t0
        assert elapsed < 0.45, f"refresh exceeded budget bound: {elapsed:.2f}s"
        assert out["budgetExhausted"] is True
        assert out["stored"] == 4, "base seeds still persisted when crawl hits budget"
    finally:
        ct._http_get_text = orig_http


def test_handle_seed_crawl_rss_retry_and_partial_clear():
    import urllib.error

    col = FakeCollection()
    doc = {
        "ratings": {
            "v1": {"r": 5, "v": {"channelId": "@Asianometry", "channelName": "Asianometry", "discoveryTopic": "semiconductor lithography"}},
            "v2": {"r": 5, "v": {"channelId": "UCgone404000000000000000", "channelName": "No Feed Creator", "discoveryTopic": "optics"}},
        },
        "blocked_channels": {},
    }
    orig_http = ct._http_get_text
    ct._last_refresh_ms = 0
    rss_calls = {"UC1LpsuAUaKoMzzJSEt5WImw": 0}
    fail_all_rss = [True]
    try:
        def fake_http(url, timeout=5):
            if "@Asianometry/about" in url:
                return (
                    '{"gridChannelRenderer":{"channelId":"UCbGy2YOZaQ2ZqCkixSokTKQ","thumbnail":{"thumbnails":[{"url":"x"}]},"title":{"simpleText":"Sharp Tech Podcast"}}}'
                    '<link rel="canonical" href="https://www.youtube.com/channel/UC1LpsuAUaKoMzzJSEt5WImw">'
                    '{"joinedDateText":{"content":"Joined May 1, 2017"}}'
                )
            if "UCgone404000000000000000/about" in url:
                return '{"joinedDateText":{"content":"Joined Feb 1, 2018"}}'
            if "UCgone404000000000000000" in url:
                raise urllib.error.HTTPError(url, 404, "Not Found", {}, None)
            if "UC1LpsuAUaKoMzzJSEt5WImw" in url:
                rss_calls["UC1LpsuAUaKoMzzJSEt5WImw"] += 1
                if fail_all_rss[0]:
                    raise urllib.error.HTTPError(url, 503, "Unavailable", {}, None)
                return """<?xml version="1.0" encoding="UTF-8"?>
                <feed xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns="http://www.w3.org/2005/Atom">
                  <title>Asianometry</title>
                  <entry><yt:videoId>asmlVid0001</yt:videoId><title>EUV Optics</title><published>2026-06-01T00:00:00Z</published></entry>
                </feed>"""
            return ""

        ct._http_get_text = fake_http
        out1 = ct.refresh_trust_graph(doc, col=col, force=True, budget_s=4.0)
        assert out1["partial"] is True and out1["endorsed1Hop"] == 1
        assert col.docs["@Asianometry"]["channelId"] == "UC1LpsuAUaKoMzzJSEt5WImw"
        assert col.docs["@Asianometry"]["handle"] == "@Asianometry"
        assert col.docs["@Asianometry"].get("refreshPartial") is True
        assert "refreshPartial" not in col.docs["UCgone404000000000000000"], "404 RSS is terminal absence, not partial"
        assert "UCbGy2YOZaQ2ZqCkixSokTKQ" in col.docs, "featured channel discovered from @handle seed"
        assert ct.build_trust_summary(doc, col=col)["incomplete"] is True

        # Second refresh succeeds on RSS -> ReplaceOne removes sticky refreshPartial and clears incomplete.
        fail_all_rss[0] = False
        out2 = ct.refresh_trust_graph(doc, col=col, force=True, budget_s=4.0)
        assert out2["partial"] is False
        assert "refreshPartial" not in col.docs["@Asianometry"], "successful refresh must clear prior refreshPartial in Mongo"
        summary2 = ct.build_trust_summary(doc, col=col)
        assert summary2["incomplete"] is False
        assert summary2["endorsed1Hop"] == 1
    finally:
        ct._http_get_text = orig_http


def test_cleared_mined_topics_and_corroborated_ranking():
    now_ms = int(time.time() * 1000)
    doc = {
        "ratings": {
            "halluc": {"r": 5, "t": now_ms - 5000, "v": {"title": "Comedy Clip", "matchedTopics": ["k-pop animated parodies"]}},
            "c1": {"r": 5, "t": now_ms - 2000, "v": {"discoveryTopic": "rust memory layout"}},
            "c2": {"r": 5, "t": now_ms - 1000, "v": {"discoveryTopic": "rust memory layout"}},
            "s1": {"r": 5, "t": now_ms - 1000, "v": {"discoveryTopic": "single like novelty"}},
        },
        "mined": {
            "halluc": {"t": now_ms, "topics": []},
        },
    }
    res = bg.rank_brain_topics(doc, n=10, now_ms=now_ms, deterministic=True)
    by_topic = {r["topic"]: r for r in res["recommendations"]}
    assert "k-pop animated parodies" not in by_topic, "explicitly cleared mined entry must suppress stale matchedTopics"
    assert by_topic["rust memory layout"]["score"] > by_topic["single like novelty"]["score"], "corroborated topic must outrank single unengaged like"

    # Recomputing endorsed_1hop score when one of two endorsers is unliked.
    col = FakeCollection([
        {"key": "UCpeer000000000000000000", "channelId": "UCpeer000000000000000000", "name": "Peer", "tier": "endorsed_1hop",
         "trustScore": 0.99, "endorsements": 2, "endorsedBy": ["UCa000000000000000000000", "UCb000000000000000000000"], "updatedAt": now_ms},
    ])
    doc_one = {"ratings": {"v1": {"r": 5, "v": {"channelId": "UCa000000000000000000000", "channelName": "Seed A", "discoveryTopic": "rust"}}}}
    recs = ct.load_cached_trust_records(doc_one, col=col)
    peer = next(r for r in recs if r["key"] == "UCpeer000000000000000000")
    assert peer["endorsements"] == 1 and peer["trustScore"] < 0.85, "shrinking active endorsers recomputes endorsements and trustScore"


if __name__ == "__main__":
    test_parse_about_and_featured()
    test_promo_badge_narrowing_and_blocked_polarity()
    test_parse_rss_skips_incomplete_before_limit()
    test_reddit_zero_score_rejected()
    test_seed_extraction_uses_discovery_topic_subscriptions_and_rejected_facets()
    test_cache_merge_blocks_stale_seeds_and_preserves_live_updates()
    test_query_short_and_non_latin_topics_and_oembed_hn()
    test_refresh_resolves_handle_endorsements_and_prunes_stale()
    test_brain_graph_corroboration_and_long_topic()
    test_placeholder_channels_excluded_from_seeds_and_cache()
    test_unliking_last_video_preserves_continuing_subscription_and_endorsement()
    test_partial_crawl_preserves_valid_cache_and_prunes_inactive()
    test_failed_handle_lookup_before_deadline_preserves_cached_endorsement()
    test_handle_and_hn_requests_respect_wall_clock_deadline()
    test_refresh_respects_wall_clock_budget()
    test_handle_seed_crawl_rss_retry_and_partial_clear()
    test_cleared_mined_topics_and_corroborated_ranking()
    print("All channel_trust and brain_graph tests passed!")
