"""Unit tests for sync-service/channel_trust.py (pure parsers & scoring, no network/Mongo)."""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from channel_trust import (
    build_trust_summary,
    compute_channel_trust_record,
    extract_description_channel_refs,
    extract_hn_youtube_videos,
    extract_reddit_youtube_channels,
    is_blocked_channel,
    is_promo_badge_channel,
    longevity_bonus,
    parse_channel_about_html,
    parse_featured_channels_html,
    parse_rss_videos,
    query_trusted_channels,
    seed_trusted_channels,
)


def test_parse_channel_about_html():
    html = '{"joinedDateText":{"runs":[{"text":"Joined Mar 14, 2011"}]},"tooltip":"Verified"}'
    info = parse_channel_about_html(html)
    assert info["joinedYear"] == 2011
    assert info["verified"] is True
    assert parse_channel_about_html("no date here") == {"joinedYear": None, "verified": False}


def test_parse_featured_channels_html():
    html = (
        '"gridChannelRenderer":{"channelId":"UCaaaaaaaaaaaaaaaaaaaaaa","title":{"simpleText":"Self"}}'
        '"channelRenderer":{"channelId":"UCbbbbbbbbbbbbbbbbbbbbbb","title":{"simpleText":"Charles Dowding"}}'
        '"channelRenderer":{"channelId":"UCcccccccccccccccccccccc","title":{"simpleText":"HBO Max • S1 E1"}}'
    )
    found = parse_featured_channels_html(html, self_channel_id="UCaaaaaaaaaaaaaaaaaaaaaa")
    assert found == [{"id": "UCbbbbbbbbbbbbbbbbbbbbbb", "name": "Charles Dowding"}]


def test_extract_description_channel_refs():
    xml = (
        "<entry><media:description>Check out https://www.youtube.com/@CharlesDowding and "
        "https://www.youtube.com/channel/UC1234567890123456789012 for more!</media:description></entry>"
    )
    refs = extract_description_channel_refs(xml)
    assert "@CharlesDowding" in refs
    assert "UC1234567890123456789012" in refs


def test_parse_rss_videos():
    xml = """<?xml version="1.0" encoding="UTF-8"?>
    <feed xmlns="http://www.w3.org/2005/Atom" xmlns:yt="http://www.youtube.com/xml/schemas/2015" xmlns:media="http://search.yahoo.com/mrss/">
      <title>Charles Dowding</title>
      <entry>
        <yt:videoId>abc12345678</yt:videoId>
        <title>No Dig Composting</title>
        <published>2026-01-10T12:00:00Z</published>
        <media:group><media:description>Compost bed prep</media:description></media:group>
      </entry>
    </feed>"""
    vids = parse_rss_videos(xml, "UCgardener1", "Charles Dowding")
    assert len(vids) == 1
    assert vids[0]["id"] == "abc12345678"
    assert vids[0]["channelName"] == "Charles Dowding"


def test_extract_hn_and_reddit_youtube_links():
    hits = [
        {"objectID": "101", "title": "Deep Rust Talk", "url": "https://www.youtube.com/watch?v=dQw4w9WgXcQ", "points": 180, "created_at_i": 1700000000},
        {"objectID": "102", "title": "Low score", "url": "https://youtu.be/abc12345678", "points": 12},
        {"objectID": "103", "title": "Non YT", "url": "https://example.com/blog", "points": 300},
    ]
    parsed = extract_hn_youtube_videos(hits, min_points=30)
    assert len(parsed) == 1
    assert parsed[0]["id"] == "dQw4w9WgXcQ"
    assert parsed[0]["points"] == 180

    posts = [
        {"title": "Good talk", "url": "https://youtu.be/abcdefghijk", "subreddit": "rust", "score": 55},
        {"title": "Low score", "url": "https://youtu.be/zzzzzzzzzzz", "subreddit": "rust", "score": 2},
    ]
    reddit = extract_reddit_youtube_channels(posts, min_score=10)
    assert len(reddit) == 1
    assert reddit[0]["id"] == "abcdefghijk"


def test_longevity_and_trust_scoring_and_blocking():
    assert longevity_bonus(2015, True) == 0.20
    assert longevity_bonus(2025, False) == -0.15
    assert is_promo_badge_channel("HBO Max • S1 E1") is True
    assert is_promo_badge_channel("Charles Dowding") is False

    blocked = {"jack": {"name": "Jack's Dining Room ", "id": "", "blocked": True}}
    assert is_blocked_channel("", "Jack's Dining Room", blocked) is True
    assert is_blocked_channel("", "Clean Channel", blocked) is False

    doc = {
        "ratings": {
            "v1": {"r": 5, "v": {"channelId": "UCseed111111111111111111", "channelName": "Charles Dowding"}},
            "v2": {"r": 5, "v": {"channelId": "UCseed111111111111111111", "channelName": "Charles Dowding"}},
            "v3": {"r": 5, "v": {"channelId": "", "channelName": "Jack's Dining Room"}},
            "v4": {"r": 5, "v": {"channelId": "", "channelName": "HBO Max • S1 E1"}},
        },
        "mined": {"v1": {"topics": ["no till gardening"]}},
        "blocked_channels": blocked,
    }
    seeds = seed_trusted_channels(doc)
    assert len(seeds) == 1
    rec = compute_channel_trust_record(next(iter(seeds.values())))
    assert rec["trustScore"] >= 0.85
    assert "no till gardening" in rec["topics"]

    summary = build_trust_summary(doc, col=None)
    assert summary["totalTrusted"] == 1
    q = query_trusted_channels(doc, topic="no till gardening", include_hn=False, col=None)
    assert len(q["channels"]) == 1


if __name__ == "__main__":
    test_parse_channel_about_html()
    test_parse_featured_channels_html()
    test_extract_description_channel_refs()
    test_parse_rss_videos()
    test_extract_hn_and_reddit_youtube_links()
    test_longevity_and_trust_scoring_and_blocking()
    print("All channel_trust.py tests passed!")
