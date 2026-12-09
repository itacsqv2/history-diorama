"""Wikidata fetching (issue #4): batching, request parameters, etiquette, missing entities.

The API is played by a loopback server; nothing here reaches Wikidata.
"""

import json
from urllib.parse import parse_qs

import pytest

from pipeline.fetch import wikidata
from pipeline.fetch.http import USER_AGENT, FetchError, PoliteClient, retry_after_seconds
from pipeline.tests.loopback import Loopback


class Clock:
    """A fake clock: `sleep` advances it and records each wait."""

    def __init__(self):
        self.now, self.waits = 0.0, []

    def sleep(self, s):
        self.waits.append(s)
        self.now += s

    def time(self):
        return self.now


def client(clock: Clock, **kw) -> PoliteClient:
    return PoliteClient(sleep=clock.sleep, clock=clock.time, **kw)


def entities_body(ids, missing=()):
    ents = {q: ({"id": q, "missing": ""} if q in missing else {"id": q, "type": "item", "labels": {}, "sitelinks": {}})
            for q in ids}
    return json.dumps({"entities": ents, "success": 1}).encode()


def test_user_agent_is_the_public_repository_only():
    # Issue #4, answer 2: no person, no email.
    assert USER_AGENT == "DIORAMA-data-refresh/1.0 (+https://github.com/itacsqv2/history-diorama)"
    assert "@" not in USER_AGENT


def test_qids_are_batched_50_at_a_time_in_numeric_order():
    qids = [f"Q{n}" for n in range(120, 0, -1)] + ["Q5", "Q5"]
    got = wikidata.batches(qids)
    assert [len(b) for b in got] == [50, 50, 20]
    assert got[0][:3] == ["Q1", "Q2", "Q3"] and got[-1][-1] == "Q120"
    with pytest.raises(ValueError):
        wikidata.batches(["Q1", "P31"])


def test_requests_carry_maxlag_and_are_one_second_apart(monkeypatch):
    clock = Clock()
    seen = []

    def answer(ids):
        return (200, {"Content-Type": "application/json"}, entities_body(ids))

    qids = [f"Q{n}" for n in range(1, 61)]
    with Loopback({"/w/api.php": [answer(qids[:50]), answer(qids[50:])]}) as server:
        monkeypatch.setattr(wikidata, "API", f"{server.url}/w/api.php")
        responses = wikidata.fetch_entities(qids, client(clock))
        seen = server.requests
    assert len(responses) == 2
    params = [parse_qs(r["query"]) for r in seen]
    assert params[0]["ids"] == ["|".join(qids[:50])]
    for p in params:
        assert p["action"] == ["wbgetentities"] and p["props"] == ["labels|sitelinks"]
        assert p["maxlag"] == ["5"] and p["format"] == ["json"] and p["formatversion"] == ["2"]
    assert all(r["headers"]["User-Agent"] == USER_AGENT for r in seen)
    assert clock.waits == [1.0]


def test_retry_after_is_honoured_on_429_503_and_maxlag(monkeypatch):
    clock = Clock()
    maxlag = json.dumps({"error": {"code": "maxlag", "info": "Waiting for a database server: 6 seconds lagged"}}).encode()
    answers = [
        (429, {"Retry-After": "7"}, b"slow down"),
        (503, {"Retry-After": "11"}, b"busy"),
        (200, {"Retry-After": "13"}, maxlag),
        (200, {}, entities_body(["Q1"])),
    ]
    with Loopback({"/w/api.php": answers}) as server:
        monkeypatch.setattr(wikidata, "API", f"{server.url}/w/api.php")
        wikidata.fetch_entities(["Q1"], client(clock, interval=0))
        assert len(server.requests) == 4
    assert clock.waits == [7.0, 11.0, 13.0]


def test_a_retry_after_over_300_seconds_fails_instead_of_waiting(monkeypatch):
    clock = Clock()
    with Loopback({"/w/api.php": [(429, {"Retry-After": "301"}, b"later"), (200, {}, entities_body(["Q1"]))]}) as server:
        monkeypatch.setattr(wikidata, "API", f"{server.url}/w/api.php")
        with pytest.raises(FetchError, match="retry after 301 s, over the 300 s limit"):
            wikidata.fetch_entities(["Q1"], client(clock, interval=0))
        assert len(server.requests) == 1
    assert clock.waits == []


def test_a_retry_after_of_exactly_300_seconds_is_waited_out(monkeypatch):
    clock = Clock()
    with Loopback({"/w/api.php": [(503, {"Retry-After": "300"}, b"busy"), (200, {}, entities_body(["Q1"]))]}) as server:
        monkeypatch.setattr(wikidata, "API", f"{server.url}/w/api.php")
        wikidata.fetch_entities(["Q1"], client(clock, interval=0))
    assert clock.waits == [300.0]


def test_without_retry_after_it_backs_off_and_gives_up_after_five_tries(monkeypatch):
    clock = Clock()
    with Loopback({"/w/api.php": [(503, {}, b"busy")]}) as server:
        monkeypatch.setattr(wikidata, "API", f"{server.url}/w/api.php")
        with pytest.raises(FetchError, match="gave up after 5 tries"):
            wikidata.fetch_entities(["Q1"], client(clock, interval=0))
        assert len(server.requests) == 5
    assert clock.waits == [5.0, 10.0, 20.0, 40.0]


def test_an_api_error_other_than_maxlag_fails_at_once(monkeypatch):
    body = json.dumps({"error": {"code": "no-such-entity", "info": "Could not find Q0"}}).encode()
    with Loopback({"/w/api.php": [(200, {}, body)]}) as server:
        monkeypatch.setattr(wikidata, "API", f"{server.url}/w/api.php")
        with pytest.raises(FetchError, match="no-such-entity"):
            wikidata.fetch_entities(["Q1"], client(Clock()))
        assert len(server.requests) == 1


def test_missing_entities_are_kept_and_listed(monkeypatch):
    with Loopback({"/w/api.php": [(200, {}, entities_body(["Q1", "Q2"], missing={"Q2"}))]}) as server:
        monkeypatch.setattr(wikidata, "API", f"{server.url}/w/api.php")
        responses = wikidata.fetch_entities(["Q2", "Q1"], client(Clock()))
    entities = wikidata.merged_entities(responses)
    assert wikidata.missing_qids(entities) == ["Q2"]
    assert not wikidata.needs_fallback(entities["Q2"])


def test_a_response_that_leaves_out_a_requested_qid_fails(monkeypatch):
    with Loopback({"/w/api.php": [(200, {}, entities_body(["Q1"]))]}) as server:
        monkeypatch.setattr(wikidata, "API", f"{server.url}/w/api.php")
        with pytest.raises(FetchError, match="left out Q2"):
            wikidata.fetch_entities(["Q1", "Q2"], client(Clock()))


def test_the_fallback_applies_only_without_any_chain_label():
    assert wikidata.needs_fallback({"labels": {"ko": {"value": "x"}}, "sitelinks": {}})
    assert not wikidata.needs_fallback({"labels": {"ar": {"value": "x"}}})
    assert wikidata.needs_fallback({"labels": {}})


def test_first_revisions_are_fetched_from_the_sitelink_urls_wikidata_gives(monkeypatch):
    clock = Clock()
    urls = {"entities": {"Q1": {"id": "Q1", "sitelinks": {
        "kowiki": {"site": "kowiki", "title": "가", "url": "https://ko.wikipedia.org/wiki/%EA%B0%80"},
        "commonswiki": {"site": "commonswiki", "title": "C", "url": "https://commons.wikimedia.org/wiki/C"},
    }}}}
    revision = {"query": {"pages": [{"revisions": [{"timestamp": "2005-01-02T03:04:05Z"}]}]}}
    answers = [(200, {}, json.dumps(urls).encode()), (200, {}, json.dumps(revision).encode())]
    with Loopback({"/w/api.php": answers}) as server:
        # The loopback server plays both hosts: Wikidata for the URLs, then the sitelink's wiki.
        real = PoliteClient.get_json

        def via_loopback(self, url, params):
            return real(self, f"{server.url}/w/api.php", params)

        monkeypatch.setattr(PoliteClient, "get_json", via_loopback)
        _, revisions = wikidata.fetch_first_revisions({"Q1": {"labels": {"ko": {"value": "가"}}}}, client(clock))
        titles = [parse_qs(r["query"]).get("titles") for r in server.requests]
    # Only the Wikipedia sitelink is looked up; Commons is not a language edition.
    assert revisions == {"Q1": {"kowiki": "2005-01-02T03:04:05Z"}}
    assert titles == [None, ["가"]]


def test_the_fallback_refuses_to_exceed_its_lookup_limit(monkeypatch):
    links = {f"l{i}wiki": {"site": f"l{i}wiki", "title": "t", "url": f"https://l{i}.wikipedia.org/wiki/t"} for i in range(3)}
    body = json.dumps({"entities": {"Q1": {"id": "Q1", "sitelinks": links}}}).encode()
    with Loopback({"/w/api.php": [(200, {}, body)]}) as server:
        monkeypatch.setattr(wikidata, "API", f"{server.url}/w/api.php")
        with pytest.raises(FetchError, match="limit is 2"):
            wikidata.fetch_first_revisions({"Q1": {"labels": {}}}, client(Clock()), limit=2)


def test_retry_after_reads_seconds_and_http_dates():
    from datetime import UTC, datetime
    now = datetime(2026, 12, 9, 12, 0, 0, tzinfo=UTC)
    assert retry_after_seconds("120", now) == 120.0
    assert retry_after_seconds("Wed, 09 Dec 2026 12:00:30 GMT", now) == 30.0
    assert retry_after_seconds("soon", now) is None and retry_after_seconds(None, now) is None
