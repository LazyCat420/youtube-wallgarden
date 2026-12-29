"""Edge-case regression tests for sync-service/channel_trust.py and brain_graph.py."""

from __future__ import annotations

import sys
import time
import urllib.error
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import brain_graph as bg  # noqa: E402 — sibling module import after sys.path setup
import channel_trust as ct  # noqa: E402 — sibling module import after sys.path setup
from test_channel_trust import FakeCollection  # noqa: E402 — sibling test helper


def test_canonical_id_rejects_featured_only_html():
    featured_only = '{"gridChannelRenderer":{"channelId":"UC12345678901234567890ab","title":{"simpleText":"Peer"}}}'
    assert ct.extract_canonical_uc_id(featured_only) == ""
    channel_only = '{"channelRenderer":{"channelId":"UC12345678901234567890ab","title":{"simpleText":"Peer"}}}'
    assert ct.extract_canonical_uc_id(channel_only) == ""


def test_blocked_resolved_handle_excluded_both_directions():
    now_ms = int(time.time() * 1000)
    uc = "UC" + "1" * 22
    row = {
        "key": "@abc", "handle": "@abc", "channelId": uc, "name": "Maker",
        "tier": "seed", "provenance": ["Subscribed channel"], "updatedAt": now_ms,
    }
    col = FakeCollection([row])
    assert ct.build_trust_summary({"blocked_channels": {"@abc": {"id": "@abc", "blocked": True}}}, col=col)["seeds"] == 0
    assert ct.build_trust_summary({"blocked_channels": {"@ABC": {"id": "@ABC", "blocked": True}}}, col=col)["seeds"] == 0
    assert ct.build_trust_summary({"blocked_channels": {uc: {"id": uc, "blocked": True}}}, col=col)["seeds"] == 0


def test_handle_and_uc_same_creator_merge_to_one_seed_and_endorser():
    uc = "UC" + "1" * 22
    peer_uc = "UC" + "2" * 22
    doc = {"channels": [{"id": "@abc", "name": "Maker"}, {"id": uc, "name": "Maker"}]}
    orig_http = ct._http_get_text
    col = FakeCollection()
    try:
        def fake_http(url, timeout=5):
            if "/feeds/videos.xml" in url:
                return "<feed xmlns='http://www.w3.org/2005/Atom'><title>Maker</title></feed>"
            return (
                f'{{"externalId":"{uc}",'
                f'"channelRenderer":{{"channelId":"{peer_uc}","title":{{"simpleText":"Peer"}}}}}}'
            )

        ct._http_get_text = fake_http
        out = ct.refresh_trust_graph(doc, col=col, force=True, budget_s=4.0)
        assert out["seeds"] == 1
        assert col.docs[peer_uc]["endorsements"] == 1
        assert col.docs[peer_uc]["endorsedBy"] == [uc]
        # Cached load also collapses duplicate handle + UC seeds cleanly.
        summary = ct.build_trust_summary(doc, col=col)
        assert summary["seeds"] == 1 and summary["endorsed1Hop"] == 1
    finally:
        ct._http_get_text = orig_http


def test_unresolved_handle_and_reassigned_handle_and_malformed_rss():
    now_ms = int(time.time() * 1000)
    old_uc = "UC" + "3" * 22
    new_uc = "UC" + "4" * 22
    old_ts = now_ms - 500_000
    col = FakeCollection([{
        "key": "@creator", "handle": "@creator", "channelId": old_uc, "name": "Creator",
        "tier": "seed", "joinedYear": 2014, "verified": True, "likes": 1,
        "recentVideos": [{"id": "oldVid00001", "channelId": old_uc, "title": "Old"}],
        "updatedAt": old_ts, "refreshedAt": old_ts,
    }, {
        "key": "UCpeerOld000000000000000", "channelId": "UCpeerOld000000000000000",
        "name": "Old Peer", "tier": "endorsed_1hop", "trustScore": 0.78,
        "endorsedBy": ["@creator"], "updatedAt": old_ts, "refreshedAt": old_ts,
    }])
    doc = {"ratings": {"v1": {"r": 5, "v": {"channelId": "@creator", "channelName": "Creator", "discoveryTopic": "rust"}}}}
    orig_http = ct._http_get_text
    try:
        # 1. Interstitial /about with no canonical UC keeps cached UC + videos and stays partial.
        ct._http_get_text = lambda url, timeout=5: "<html>interstitial</html>"
        out_unres = ct.refresh_trust_graph(doc, col=col, force=True, budget_s=4.0)
        assert out_unres["partial"] is True
        assert col.docs["@creator"]["channelId"] == old_uc
        assert col.docs["@creator"]["recentVideos"][0]["id"] == "oldVid00001"
        assert col.docs["@creator"].get("refreshPartial") is True

        # 2. Malformed RSS (HTML 200) keeps cached videos and marks partial.
        def html_rss(url, timeout=5):
            if "/about" in url:
                return f'<link rel="canonical" href="https://www.youtube.com/channel/{old_uc}">{{"joinedDateText":{{"content":"Joined Jan 1, 2014"}}}}'
            return "<html>not atom</html>"

        ct._http_get_text = html_rss
        out_bad_rss = ct.refresh_trust_graph(doc, col=col, force=True, budget_s=4.0)
        assert out_bad_rss["partial"] is True
        assert col.docs["@creator"]["recentVideos"][0]["id"] == "oldVid00001"

        # 3. Reassigned handle (old_uc -> new_uc) whose new RSS fails must NOT inherit old_uc's videos or endorsements.
        def reassigned_http(url, timeout=5):
            if "/about" in url:
                return f'<link rel="canonical" href="https://www.youtube.com/channel/{new_uc}">'
            if old_uc in url:
                return "<feed xmlns='http://www.w3.org/2005/Atom' xmlns:yt='http://www.youtube.com/xml/schemas/2015'><title>Old</title><entry><yt:videoId>staleOld001</yt:videoId><title>Stale</title></entry></feed>"
            raise TimeoutError("new owner RSS timeout")

        ct._http_get_text = reassigned_http
        out_reassigned = ct.refresh_trust_graph(doc, col=col, force=True, budget_s=0.35)
        assert out_reassigned["partial"] is True
        assert col.docs["@creator"]["channelId"] == new_uc
        assert col.docs["@creator"]["recentVideos"] == []
        assert "UCpeerOld000000000000000" not in col.docs
    finally:
        ct._http_get_text = orig_http


def test_preserved_endorsement_keeps_original_updated_at():
    old_ts = 1_700_000_000_000
    cached = {
        "UCp000000000000000000000": {
            "key": "UCp000000000000000000000", "channelId": "UCp000000000000000000000",
            "name": "Peer", "tier": "endorsed_1hop", "endorsedBy": ["UCs000000000000000000000"],
            "updatedAt": old_ts, "refreshedAt": old_ts,
        },
    }
    seeds = {"UCs000000000000000000000": {"key": "UCs000000000000000000000", "channelId": "UCs000000000000000000000", "topics": {"rust"}}}
    preserved = ct._merge_incomplete_cached_endorsements(cached, seeds, {}, {"UCs000000000000000000000"})
    assert len(preserved) == 1 and preserved[0]["updatedAt"] == old_ts


def test_rss_retries_transport_timeout_and_skips_404_and_exhausted_deadline():
    orig_http = ct._http_get_text
    try:
        calls = []

        def timeout_then_ok(url, timeout=5):
            calls.append(url)
            if len(calls) == 1:
                raise TimeoutError("transient timeout")
            return "<feed xmlns='http://www.w3.org/2005/Atom'><title>OK</title></feed>"

        ct._http_get_text = timeout_then_ok
        st, xml = ct._safe_http_get_rss("https://www.youtube.com/feeds/videos.xml?channel_id=UC1", deadline=time.monotonic() + 3.0)
        assert st == "ok" and "<feed" in (xml or "") and len(calls) == 2

        calls.clear()

        def not_found(url, timeout=5):
            calls.append(url)
            raise urllib.error.HTTPError(url, 404, "Not Found", {}, None)

        ct._http_get_text = not_found
        st404, _ = ct._safe_http_get_rss("https://www.youtube.com/feeds/videos.xml?channel_id=UC2", deadline=time.monotonic() + 3.0)
        assert st404 == "missing" and len(calls) == 1

        calls.clear()
        ct._http_get_text = lambda url, timeout=5: calls.append(url) or (_ for _ in ()).throw(TimeoutError())
        st_exp, _ = ct._safe_http_get_rss("https://www.youtube.com/feeds/videos.xml?channel_id=UC3", deadline=time.monotonic() + 0.1)
        assert st_exp == "error" and len(calls) == 1
    finally:
        ct._http_get_text = orig_http


def test_international_handle_url_encoding_and_reliked_cleared_mined():
    url_ko = ct.encode_handle_about_url("@한국어")
    assert url_ko == "https://www.youtube.com/@%ED%95%9C%EA%B5%AD%EC%96%B4/about"
    assert ct.encode_handle_about_url("@%ED%95%9C%EA%B5%AD%EC%96%B4") == url_ko, "avoid double encoding"

    # End-to-end seed crawl requests percent-encoded URL for international @handle.
    seen_urls: list[str] = []
    orig_http = ct._http_get_text
    try:
        def ko_http(url, timeout=5):
            seen_urls.append(url)
            if "/about" in url:
                return '<link rel="canonical" href="https://www.youtube.com/channel/UCko00000000000000000000">'
            return "<feed xmlns='http://www.w3.org/2005/Atom'><title>KO</title></feed>"

        ct._http_get_text = ko_http
        col = FakeCollection()
        ct.refresh_trust_graph({"channels": [{"id": "@한국어", "name": "한국어 채널"}]}, col=col, force=True, budget_s=4.0)
        assert url_ko in seen_urls
        assert col.docs["@한국어"]["channelId"] == "UCko00000000000000000000"
    finally:
        ct._http_get_text = orig_http

    # Re-liked video (rating.t > mined.t) with explicitly cleared mined topics=[] must stay cleared.
    now_ms = int(time.time() * 1000)
    rec = {"r": 5, "t": now_ms, "v": {"title": "Clip", "matchedTopics": ["k-pop animated parodies"], "discoveryTopic": "standup comedy"}}
    cleared_mined = {"t": now_ms - 10_000, "topics": []}
    assert bg._video_topic_labels(rec, cleared_mined) == ["standup comedy"]


def test_alias_blocking_alias_endorsements_refresh_recovery_and_direct_uc_dedupe():
    now_ms = int(time.time() * 1000)
    uc = "UC" + "1" * 22
    alpha_uc = "UC" + "2" * 22
    peer_uc = "UC" + "5" * 22
    col = FakeCollection([
        {
            "key": uc, "channelId": uc, "handle": "@abc", "aliases": ["@abc"],
            "tier": "seed", "name": "Maker", "provenance": ["Subscribed channel"],
            "recentVideos": [{"id": "cachedVid01", "title": "Cached"}], "joinedYear": 2016,
            "updatedAt": now_ms, "refreshedAt": now_ms - 5000,
        },
        {
            "key": peer_uc, "channelId": peer_uc, "tier": "endorsed_1hop", "name": "Peer",
            "endorsedBy": [uc], "updatedAt": now_ms, "refreshedAt": now_ms - 5000,
        },
    ])
    live_doc = {"channels": [{"id": "@abc", "name": "Maker"}], "blocked_channels": {}}
    # Alias-matched live @handle seed retains peer endorsed under cached UC key.
    s_ok = ct.build_trust_summary(live_doc, col=col)
    assert s_ok["seeds"] == 1 and s_ok["endorsed1Hop"] == 1

    # Blocking canonical UC excludes live @handle seed and its endorsed peer too.
    s_blk = ct.build_trust_summary({**live_doc, "blocked_channels": {uc: {"id": uc, "blocked": True}}}, col=col)
    assert s_blk["seeds"] == 0 and s_blk["endorsed1Hop"] == 0

    # Refresh recovers cached UC + recentVideos + endorsements via alias when handle fetch fails.
    orig_http = ct._http_get_text
    try:
        ct._http_get_text = lambda url, timeout=5: (_ for _ in ()).throw(TimeoutError("offline"))
        col_rec = FakeCollection(list(col.docs.values()))
        ct.refresh_trust_graph(live_doc, col=col_rec, force=True, budget_s=0.3)
        assert col_rec.docs["@abc"]["channelId"] == uc
        assert col_rec.docs["@abc"]["recentVideos"][0]["id"] == "cachedVid01"
        assert peer_uc in col_rec.docs and col_rec.docs[peer_uc]["endorsedBy"] == ["@abc"]

        # Direct UC mention from another seed must not duplicate a handle seed restored from cache.
        def direct_mention_http(url, timeout=5):
            if alpha_uc in url and "/about" in url:
                return '{"joinedDateText":{"content":"Joined Jan 1, 2015"}}'
            if alpha_uc in url and "/feeds/videos.xml" in url:
                return (
                    f"<feed xmlns='http://www.w3.org/2005/Atom' xmlns:yt='http://www.youtube.com/xml/schemas/2015'"
                    f" xmlns:media='http://search.yahoo.com/mrss/'><title>Alpha</title>"
                    f"<entry><yt:videoId>aVid0000001</yt:videoId><title>T</title>"
                    f"<media:group><media:description>https://youtube.com/channel/{uc}</media:description></media:group></entry></feed>"
                )
            raise TimeoutError("beta offline")

        ct._http_get_text = direct_mention_http
        col_dup = FakeCollection([{
            "key": "@beta", "channelId": uc, "handle": "@beta", "tier": "seed", "name": "Beta",
            "updatedAt": now_ms, "refreshedAt": now_ms - 1000,
        }])
        doc_dup = {"channels": [{"id": alpha_uc, "name": "Alpha"}, {"id": "@beta", "name": "Beta"}]}
        ct.refresh_trust_graph(doc_dup, col=col_dup, force=True, budget_s=0.35)
        assert col_dup.docs["@beta"]["channelId"] == uc
        assert uc not in col_dup.docs, "direct UC mention must not duplicate cache-restored handle seed"
    finally:
        ct._http_get_text = orig_http


def test_blocked_alias_survives_refresh_bidirectional_uc_lookup_pending_block_and_intl_refs():
    now_ms = int(time.time() * 1000)
    cid = "UC" + "1" * 22
    alpha_uc = "UC" + "2" * 22
    peer_uc = "UC" + "6" * 22
    friend_uc = "UC" + "7" * 22

    # 1. Blocking canonical UC keeps @handle seed excluded before and after refresh, and unblocks cleanly.
    col_blk = FakeCollection([{
        "key": "@maker", "handle": "@maker", "channelId": cid, "tier": "seed",
        "name": "Maker", "updatedAt": now_ms, "refreshedAt": now_ms - 5000,
    }])
    doc_blk = {
        "channels": [{"id": "@maker", "name": "Maker"}],
        "blocked_channels": {cid: {"id": cid, "blocked": True}},
    }
    orig_http = ct._http_get_text
    try:
        ct._http_get_text = lambda *a, **k: None
        assert ct.build_trust_summary(doc_blk, col=col_blk)["seeds"] == 0
        res_blk = ct.refresh_trust_graph(doc_blk, col=col_blk, force=True, budget_s=1.0)
        assert res_blk["seeds"] == 0 and res_blk["stored"] == 0
        assert ct.build_trust_summary(doc_blk, col=col_blk)["seeds"] == 0, "blocked alias must survive refresh"
        assert ct.build_trust_summary({"channels": doc_blk["channels"], "blocked_channels": {}}, col=col_blk)["seeds"] == 1

        # 2. UC-only live seed recovers cached handle-keyed row, handle, recentVideos, and endorsed peer.
        col_dir = FakeCollection([
            {
                "key": "@maker", "handle": "@maker", "channelId": cid, "tier": "seed",
                "name": "Maker", "recentVideos": [{"id": "hv000000001", "title": "V"}],
                "joinedYear": 2014, "updatedAt": now_ms, "refreshedAt": now_ms - 4000,
            },
            {
                "key": peer_uc, "channelId": peer_uc, "tier": "endorsed_1hop", "name": "Peer",
                "endorsedBy": ["@maker"], "updatedAt": now_ms, "refreshedAt": now_ms - 4000,
            },
        ])
        uc_doc = {"channels": [{"id": cid, "name": "Maker"}]}
        recs = ct.load_cached_trust_records(uc_doc, col=col_dir)
        by_k = {r["key"]: r for r in recs}
        assert by_k[cid]["recentVideos"][0]["id"] == "hv000000001"
        assert by_k[cid]["handle"] == "@maker"
        assert by_k[peer_uc]["endorsedBy"] == [cid]

        ct._http_get_text = lambda *a, **k: (_ for _ in ()).throw(TimeoutError("offline"))
        col_dir_ref = FakeCollection(list(col_dir.docs.values()))
        ct.refresh_trust_graph(uc_doc, col=col_dir_ref, force=True, budget_s=0.3)
        assert col_dir_ref.docs[cid]["recentVideos"][0]["id"] == "hv000000001"
        assert col_dir_ref.docs[cid]["handle"] == "@maker"
        assert col_dir_ref.docs[peer_uc]["endorsedBy"] == [cid]

        # 3. Pending-handle resolver checks original @handle block and preserves handle for future blocks,
        #    and skips duplicating a sibling seed referenced by @handle in RSS.
        def handle_http(url, timeout=5):
            if "@maker" in url:
                return f'{{"externalId":"{cid}"}}<meta property="og:title" content="Maker">'
            if "@friend" in url:
                return f'{{"externalId":"{friend_uc}"}}<meta property="og:title" content="Friend">'
            if "@sibling" in url:
                return f'{{"externalId":"{peer_uc}"}}<meta property="og:title" content="Sibling">'
            return None

        ct._http_get_text = handle_http
        seed_a = {"key": alpha_uc, "channelId": alpha_uc, "name": "Alpha", "topics": {"pottery"}}
        seed_sib = {"key": peer_uc, "channelId": peer_uc, "name": "Sibling", "topics": set()}
        peers: dict = {}
        ct._resolve_pending_handles(
            [(seed_a, "@maker"), (seed_a, "@friend"), (seed_a, "@sibling")],
            {alpha_uc: seed_a, peer_uc: seed_sib},
            {"@maker": {"id": "@maker", "blocked": True}},
            peers, set(), time.monotonic() + 2,
        )
        assert cid not in peers, "blocked @handle must not return as endorsed UC peer"
        assert peer_uc not in peers, "sibling seed mentioned by @handle must not become 1-hop duplicate"
        assert friend_uc in peers and peers[friend_uc]["handle"] == "@friend"
        peer_rec = ct.compute_channel_trust_record(peers[friend_uc])
        assert peer_rec["handle"] == "@friend"
        col_peer = FakeCollection([
            {"key": alpha_uc, "channelId": alpha_uc, "tier": "seed", "name": "Alpha", "updatedAt": now_ms, "refreshedAt": now_ms},
            peer_rec,
        ])
        s_future_blk = ct.build_trust_summary(
            {"channels": [{"id": alpha_uc, "name": "Alpha"}], "blocked_channels": {"@friend": {"id": "@friend", "blocked": True}}},
            col=col_peer,
        )
        assert s_future_blk["endorsed1Hop"] == 0, "preserved peer handle must enforce future handle block"
    finally:
        ct._http_get_text = orig_http

    # 4. International description handle extraction keeps 1-char Han/Hangul and long percent-encoded handles intact.
    rss_intl = (
        "<feed><entry><media:description>"
        "Check https://www.youtube.com/@山 and "
        "https://www.youtube.com/@%ED%95%9C%EA%B5%AD%EC%96%B4%EC%9D%8C%EC%95%85%EB%B0%A9%EC%86%A1 and "
        "https://www.youtube.com/@한국어음악방송 and https://www.youtube.com/@ab"
        "</media:description></entry></feed>"
    )
    refs = ct.extract_description_channel_refs(rss_intl)
    assert refs == ["@山", "@한국어음악방송"], f"unexpected intl refs: {refs}"


def test_reassigned_handle_revalidates_after_ttl_while_explicit_handle_block_persists():
    now_ms = int(time.time() * 1000)
    uc_old = "UC" + "8" * 22
    uc_new = "UC" + "9" * 22
    fresh_ts = now_ms - 60_000
    stale_ts = now_ms - ct.TRUST_TTL_MS - 60_000

    col = FakeCollection([{
        "key": "@maker", "handle": "@maker", "channelId": uc_old, "tier": "seed",
        "name": "Old Maker", "updatedAt": fresh_ts, "refreshedAt": fresh_ts,
    }])
    doc_uc_blk = {
        "channels": [{"id": "@maker", "name": "Maker"}],
        "blocked_channels": {uc_old: {"id": uc_old, "blocked": True}},
    }
    orig_http = ct._http_get_text
    try:
        # Fresh blocked alias suppresses @maker across multiple refreshes without bumping verifiedAt.
        calls: list[str] = []
        ct._http_get_text = lambda url, timeout=5: calls.append(url) or None
        ct.refresh_trust_graph(doc_uc_blk, col=col, force=True, budget_s=1.0)
        ct.refresh_trust_graph(doc_uc_blk, col=col, force=True, budget_s=1.0)
        assert calls == [], "fresh blocked alias must not waste HTTP fetches"
        alias_doc = col.docs[f"blocked_alias:{uc_old}"]
        assert alias_doc["verifiedAt"] == fresh_ts
        assert ct.build_trust_summary(doc_uc_blk, col=col)["seeds"] == 0

        # Once stale past TRUST_TTL_MS, offline check fails closed; same owner refreshes verifiedAt.
        alias_doc["verifiedAt"] = stale_ts
        alias_doc["updatedAt"] = stale_ts
        ct._http_get_text = lambda url, timeout=5: (_ for _ in ()).throw(TimeoutError("offline"))
        ct.refresh_trust_graph(doc_uc_blk, col=col, force=True, budget_s=0.3)
        assert ct.build_trust_summary(doc_uc_blk, col=col)["seeds"] == 0
        assert col.docs[f"blocked_alias:{uc_old}"]["verifiedAt"] == stale_ts

        ct._http_get_text = lambda url, timeout=5: f'{{"externalId":"{uc_old}"}}' if "/about" in url else None
        ct.refresh_trust_graph(doc_uc_blk, col=col, force=True, budget_s=1.0)
        assert ct.build_trust_summary(doc_uc_blk, col=col)["seeds"] == 0
        assert col.docs[f"blocked_alias:{uc_old}"]["verifiedAt"] > stale_ts

        # Once stale again and reassigned to unblocked uc_new, refresh detaches @maker and admits new creator.
        col.docs[f"blocked_alias:{uc_old}"]["verifiedAt"] = stale_ts
        col.docs[f"blocked_alias:{uc_old}"]["updatedAt"] = stale_ts
        def new_owner_http(url, timeout=5):
            if "/about" in url:
                return f'<link rel="canonical" href="https://www.youtube.com/channel/{uc_new}">{{"joinedDateText":{{"content":"Joined Jan 1, 2020"}}}}'
            return "<feed xmlns='http://www.w3.org/2005/Atom'><title>New Maker</title></feed>"

        ct._http_get_text = new_owner_http
        out = ct.refresh_trust_graph(doc_uc_blk, col=col, force=True, budget_s=2.0)
        assert out["seeds"] == 1
        assert col.docs["@maker"]["channelId"] == uc_new
        assert "@maker" not in (col.docs.get(f"blocked_alias:{uc_old}", {}).get("aliases") or [])
        assert ct.build_trust_summary(doc_uc_blk, col=col)["seeds"] == 1

        # Explicitly blocked @handle stays excluded even after TTL and reassignment.
        doc_handle_blk = {
            "channels": [{"id": "@maker", "name": "Maker"}],
            "blocked_channels": {"@maker": {"id": "@maker", "blocked": True}},
        }
        assert ct.refresh_trust_graph(doc_handle_blk, col=col, force=True, budget_s=1.0)["seeds"] == 0
        assert ct.build_trust_summary(doc_handle_blk, col=col)["seeds"] == 0

        # Expired inferred blocked alias mentioned in another seed's RSS revalidates and endorses verified new owner.
        alpha_uc = "UC" + "4" * 22
        rss_mention = (
            "<feed xmlns='http://www.w3.org/2005/Atom' xmlns:yt='http://www.youtube.com/xml/schemas/2015'"
            " xmlns:media='http://search.yahoo.com/mrss/'><title>Alpha</title>"
            "<entry><yt:videoId>mVid0000001</yt:videoId><title>Rec</title>"
            "<media:group><media:description>Check https://www.youtube.com/@maker</media:description></media:group></entry></feed>"
        )
        col_rss = FakeCollection([{
            "key": f"blocked_alias:{uc_old}", "tier": "blocked_alias", "channelId": uc_old,
            "handle": "@maker", "aliases": ["@maker", uc_old], "name": "Old Maker",
            "verifiedAt": stale_ts, "updatedAt": stale_ts,
        }])
        doc_rss = {
            "channels": [{"id": alpha_uc, "name": "Alpha"}],
            "blocked_channels": {uc_old: {"id": uc_old, "blocked": True}},
        }

        def rss_reval_http(url, timeout=5):
            if alpha_uc in url and "/about" in url:
                return '{"joinedDateText":{"content":"Joined Jan 1, 2015"}}'
            if alpha_uc in url and "/feeds/videos.xml" in url:
                return rss_mention
            if "@maker" in url:
                return f'<link rel="canonical" href="https://www.youtube.com/channel/{uc_new}"><meta property="og:title" content="New Creator">'
            return None

        ct._http_get_text = rss_reval_http
        out_rss = ct.refresh_trust_graph(doc_rss, col=col_rss, force=True, budget_s=2.0)
        assert out_rss["endorsed1Hop"] == 1
        assert uc_new in col_rss.docs and col_rss.docs[uc_new]["handle"] == "@maker"
        assert "@maker" not in (col_rss.docs.get(f"blocked_alias:{uc_old}", {}).get("aliases") or [])

        # Explicitly blocked @handle in RSS remains excluded even when reassigned.
        col_rss_exp = FakeCollection()
        doc_rss_exp = {
            "channels": [{"id": alpha_uc, "name": "Alpha"}],
            "blocked_channels": {"@maker": {"id": "@maker", "blocked": True}},
        }
        assert ct.refresh_trust_graph(doc_rss_exp, col=col_rss_exp, force=True, budget_s=2.0)["endorsed1Hop"] == 0
    finally:
        ct._http_get_text = orig_http


if __name__ == "__main__":
    test_canonical_id_rejects_featured_only_html()
    test_blocked_resolved_handle_excluded_both_directions()
    test_handle_and_uc_same_creator_merge_to_one_seed_and_endorser()
    test_unresolved_handle_and_reassigned_handle_and_malformed_rss()
    test_preserved_endorsement_keeps_original_updated_at()
    test_rss_retries_transport_timeout_and_skips_404_and_exhausted_deadline()
    test_international_handle_url_encoding_and_reliked_cleared_mined()
    test_alias_blocking_alias_endorsements_refresh_recovery_and_direct_uc_dedupe()
    test_blocked_alias_survives_refresh_bidirectional_uc_lookup_pending_block_and_intl_refs()
    test_reassigned_handle_revalidates_after_ttl_while_explicit_handle_block_persists()
    print("All channel_trust edge tests passed!")
