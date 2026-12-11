"""Wikidata fetching: batching, request parameters, etiquette, missing entities (issue #4), and the
event snapshot from the query service (issue #49, decisions B3 and B6).

The API and the query service are played by a loopback server or a fake service; nothing here
reaches Wikidata.
"""

import json
import re
from pathlib import Path
from urllib.parse import parse_qs

import pytest

from pipeline.fetch import events, sparql, wikidata
from pipeline.fetch.bodies import BodyStore
from pipeline.fetch.http import USER_AGENT, FetchError, PoliteClient, QueryTimeout, RequestCap, retry_after_seconds
from pipeline.tests.loopback import Loopback

DATA = Path(__file__).parent / "data"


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


# Issue #49: the event snapshot (query service, decisions B3 and B6).

E = sparql.ENTITY


def results(rows: list[dict]) -> bytes:
    """A query-service JSON body with these rows; every value a literal, as the tests read only `value`."""
    variables = sorted({k for r in rows for k in r})
    bindings = [{k: {"type": "literal", "value": v} for k, v in r.items()} for r in rows]
    return json.dumps({"head": {"vars": variables}, "results": {"bindings": bindings}}).encode()


class FakeService:
    """Plays the query service and `wbgetentities` from tables; records every request. No network."""

    def __init__(self, items=(), claims=None, people=None, supers=None, entities=None, timeouts=(), claim_timeout=None,
                 humans=None, humans_timeout=None):
        self.claim_timeout = claim_timeout or (lambda qids, props: False)
        self.humans_timeout = humans_timeout or (lambda qids, props: False)
        # Linked human QID -> True (one normal-rank P570 date), False (no P570), or the P570 statements
        # as `(rank, time or None)` pairs, returned as the shape 3 linked-humans query returns them.
        self.humans = humans or {}
        self.items, self.claims, self.people = list(items), claims or {}, people or {}
        self.supers, self.entities, self.timeouts = supers or {}, entities or {}, set(timeouts)
        self.requests: list[dict] = []
        self.counts = {"api": 0, "sparql": 0}
        self.limits: dict = {}

    def get_json(self, url, params, *, kind="api", **kw):
        self.counts[kind] += 1
        self.requests.append({"url": url, "params": params, "kind": kind})
        if params.get("action") == "wbgetentities":
            ids = params["ids"].split("|")
            body = json.dumps({"entities": {q: self.entities.get(q, {"id": q, "missing": ""}) for q in ids}}).encode()
            return body, json.loads(body)
        q = params["query"]
        values = re.findall(r"wd:(Q\d+)", q.split("VALUES ?prop")[0]) if "VALUES ?" in q else []
        if "?superclass" in q:
            rows = [{"class": E + c, "superclass": E + s} for c in values for s in self.supers.get(c, [])]
        elif "?person" in q:
            rows = [r for p in values for r in self.people.get(p, [])]
        elif "SELECT DISTINCT ?value ?deadHuman" in q:
            # Shape 4, as the query service applies it: every entity value, except a human whose P570
            # does not count (`events.is_death_date`), which gets no row.
            props = re.findall(r"wd:(P\d+)", q.split("VALUES ?prop")[1].split("}")[0])
            if self.humans_timeout(values, props):
                raise QueryTimeout("timed out")
            found = {sparql.qid(r["value"]) for i in values for r in self.claims.get(i, [])
                     if r["prop"].removeprefix(E) in props and sparql.qid(r.get("value", ""))}
            rows = [{"value": E + v, "deadHuman": str(v in self.humans).lower()} for v in sparql.sorted_qids(found)
                    if v not in self.humans or human_counts(self.humans[v])]
        elif "?item ?prop ?rank ?value" in q:
            props = re.findall(r"wd:(P\d+)", q.split("VALUES ?prop")[1].split("}")[0])
            if self.claim_timeout(values, props):
                raise QueryTimeout("timed out")
            rows = [r for i in values for r in self.claims.get(i, []) if r["prop"].removeprefix(E) in props]
        else:
            m0, m1 = re.findall(r'\?time >= "([^"]+)".*?\?time < "([^"]+)"', q)[0]
            if (m0, m1) in self.timeouts:
                raise QueryTimeout("timed out")
            rows = [r for r in self.items if m0 <= r["time"] < m1]
        body = results(rows)
        return body, json.loads(body)


NORMAL = "http://wikiba.se/ontology#NormalRank"
SOMEVALUE = "http://www.wikidata.org/.well-known/genid/0123456789abcdef"


def human_counts(statements) -> bool:
    """For the fake service: True (one normal-rank P570 date), False (no P570), or `(rank, time or None)` pairs."""
    if statements in (True, False):
        return statements
    return any(events.is_death_date(rank, time) for rank, time in statements)


def human_rows_v3(q, statements) -> list[dict]:
    """Rows of the shape 3 linked-humans query (rank, time and statement id per P570), for `check_people`."""
    if not statements:
        return [{"value": E + q}]
    rows = []
    for i, (rank, time) in enumerate(statements):
        row = {"value": E + q, "death": f"{E}statement/{q}-{i}", "deathRank": rank}
        if time:
            row["deathTime"] = time
        rows.append(row)
    return rows


def death_row(q, time="1519-05-02T00:00:00Z", rank=NORMAL):
    return {**claim(q, "P570", "x", var="person"), "value": time, "time": time, "rank": rank,
            "precision": "11", "calendar": E + "Q1985727"}


def item_row(q, time="1498-09-29T00:00:00Z", prop="P585", sitelinks="40", via=None):
    row = {"item": E + q, "sitelinks": sitelinks, "prop": prop, "rank": "http://wikiba.se/ontology#NormalRank",
           "time": time, "precision": "11", "calendar": E + "Q1985786",
           "coordRank": "http://wikiba.se/ontology#NormalRank", "lat": "34.0", "lon": "138.0"}
    if via:
        row["via"] = E + via
    return row


def claim(subject, prop, value, var="item"):
    return {var: E + subject, "prop": E + prop, "rank": "http://wikiba.se/ontology#NormalRank", "value": E + value}


def make_run(tmp_path, service, date="2026-12-10"):
    saved = []
    return events.Run(tmp_path / "raw", service, date, {}, saved.append, log=lambda *a: None), saved


def test_queries_follow_b3():
    events_q = sparql.items_query("events", sparql.month_index(1490), sparql.month_index(1500), "2026-12-11T00:00:00Z")
    inception_q = sparql.items_query("inception", sparql.month_index(1490), sparql.month_index(1500), "2026-12-11T00:00:00Z")
    # Events: point in time or start time, 2 or more sitelinks. Inceptions: 4 or more.
    assert '("P585" psv:P585 p:P585) ("P580" psv:P580 p:P580)' in events_q and "?sitelinks >= 2" in events_q
    assert '("P571" psv:P571 p:P571)' in inception_q and "?sitelinks >= 4" in inception_q
    for q in (events_q, inception_q):
        assert '?time >= "1490-01-01T00:00:00Z"^^xsd:dateTime && ?time < "1500-01-01T00:00:00Z"' in q
        assert '?time < "2026-12-11T00:00:00Z"' in q
        # A coordinate of its own or through a P276 location, on Earth only.
        assert "{ ?item p:P625 ?cs . } UNION { ?item wdt:P276 ?via . ?via p:P625 ?cs . }" in q
        assert "wikibase:geoGlobe wd:Q2" in q
        # Rank, time, precision and calendar are kept; humans are never items (B6).
        for var in ("?rank", "?time", "?precision", "?calendar", "?coordRank"):
            assert var in q.split("WHERE")[0]
        assert "VALUES ?excluded { wd:Q5 wd:Q13406463 }" in q
    # 3400 BCE (astronomical -3399) to the snapshot date: centuries before 1000, decades to 1800, then years.
    s = sparql.slices(2026, 12)
    assert sparql.iso(s[0][0]) == "-3399-01-01T00:00:00Z" and sparql.iso(s[1][0]) == "-3300-01-01T00:00:00Z"
    assert sparql.iso(s[-1][1]) == "2027-01-01T00:00:00Z"
    widths = {sparql.iso(a)[:5]: (b - a) // 12 for a, b in s}
    assert widths["0900-"] == 100 and widths["1790-"] == 10 and widths["1800-"] == 1 and widths["2026-"] == 1
    assert all(b == c for (_, b), (c, _) in zip(s, s[1:]))
    assert events.until_literal("2026-12-10") == "2026-12-11T00:00:00Z"
    assert sparql.iso(sparql.month_index(0)) == "0000-01-01T00:00:00Z"


def test_link_and_people_queries():
    links = sparql.links_query(["Q2", "Q1"])
    assert "VALUES ?item { wd:Q2 wd:Q1 }" in links
    for p in ("P276", "P17", "P710", "P170", "P50", "P84", "P361", "P155", "P156", "P1343", "P1435", "P1120",
              "P1082", "P2046", "P31", "P1366", "P582"):
        assert f"wd:{p} " in links or f"wd:{p} }}" in links
    assert "wikibase:quantityUnit ?unit" in links and "wikibase:timeCalendarModel ?calendar" in links
    # Query shape 2: no per-row EXISTS, which scanned every human when a statement had no value.
    assert "EXISTS" not in links and "?human" not in links and "?died" not in links
    humans = sparql.linked_humans_query(["Q2", "Q1"])
    assert "VALUES ?item { wd:Q2 wd:Q1 }" in humans and "wd:P31 " not in humans.split("VALUES ?prop")[1].split("}")[0]
    # Shape 4: the rule runs in the query, which selects only the value and one boolean; a human whose
    # P570 does not count is filtered out.
    assert humans.startswith("SELECT DISTINCT ?value ?deadHuman WHERE")
    assert ("OPTIONAL { ?value p:P570 ?death . ?death wikibase:rank ?deathRank ; psv:P570 ?deathNode . "
            "?deathNode wikibase:timeValue ?deathTime . FILTER(?deathRank != wikibase:DeprecatedRank) }") in humans
    assert "FILTER(!BOUND(?isHuman) || BOUND(?deathTime))" in humans
    people = sparql.people_query(["Q762"])
    # B6: a person row exists only for a human with a P570 value.
    assert "?person wdt:P31 wd:Q5 ." in people
    # Shape 3: only a date value (psv with a time) of a rank other than deprecated counts.
    assert ("FILTER EXISTS { ?person p:P570 ?death . ?death wikibase:rank ?deathRank ; psv:P570 ?deathNode . "
            "?deathNode wikibase:timeValue ?deathTime . FILTER(?deathRank != wikibase:DeprecatedRank) }") in people


def test_sparql_requests_are_polite_and_a_timeout_is_not_retried(monkeypatch):
    clock = Clock()
    timeout_body = b"java.util.concurrent.TimeoutException\n\tat ..."
    ok = results([item_row("Q4549898")])
    with Loopback({"/sparql": [(500, {}, timeout_body), (429, {"Retry-After": "3"}, b"slow"), (200, {}, ok)]}) as server:
        c = client(clock)
        with pytest.raises(QueryTimeout):
            c.get_json(f"{server.url}/sparql", sparql.params("SELECT"), kind="sparql", split_on_timeout=True)
        c.get_json(f"{server.url}/sparql", sparql.params("SELECT"), kind="sparql", split_on_timeout=True)
        assert [parse_qs(r["query"])["format"] for r in server.requests] == [["json"]] * 3
        assert all(r["headers"]["User-Agent"] == USER_AGENT for r in server.requests)
    # One wait for the 1 s spacing, the 3 s Retry-After, then the spacing; the timeout itself is never retried.
    assert clock.waits == [1.0, 3.0] and c.counts == {"api": 0, "sparql": 3}


def test_timeout_splits_slice(tmp_path, monkeypatch):
    m0 = sparql.month_index(1498)
    monkeypatch.setattr(sparql, "slices", lambda *a: [(m0, m0 + 4)])
    monkeypatch.setattr(sparql, "ITEM_KINDS", {"events": sparql.ITEM_KINDS["events"]})
    rows = [item_row("Q1", "1498-01-10T00:00:00Z"), item_row("Q2", "1498-03-10T00:00:00Z")]
    service = FakeService(rows, timeouts={(sparql.iso(m0), sparql.iso(m0 + 4)), (sparql.iso(m0), sparql.iso(m0 + 2))})
    run, _ = make_run(tmp_path, service)
    store = events.fetch_items(run)
    # 4 months timed out, then its first half (2 months) timed out too, so 1, 1 and 2 months were asked.
    asked = [re.findall(r'"([^"]+)"\^\^xsd:dateTime', r["params"]["query"])[:2] for r in service.requests]
    assert asked == [["1498-01-01T00:00:00Z", "1498-05-01T00:00:00Z"], ["1498-01-01T00:00:00Z", "1498-03-01T00:00:00Z"],
                     ["1498-01-01T00:00:00Z", "1498-02-01T00:00:00Z"], ["1498-02-01T00:00:00Z", "1498-03-01T00:00:00Z"],
                     ["1498-03-01T00:00:00Z", "1498-05-01T00:00:00Z"]]
    assert events.scan_items(store)[0] == {"Q1", "Q2"}
    assert len(run.state["split"]) == 2
    # A resumed run goes straight to the stored halves: no request at all.
    service2 = FakeService(rows)
    run2 = events.Run(tmp_path / "raw", service2, "2026-12-10", dict(run.state), lambda s: None, log=lambda *a: None)
    events.fetch_items(run2)
    assert service2.requests == []


def test_a_one_month_slice_that_times_out_fails(tmp_path, monkeypatch):
    m0 = sparql.month_index(1498)
    monkeypatch.setattr(sparql, "slices", lambda *a: [(m0, m0 + 1)])
    monkeypatch.setattr(sparql, "ITEM_KINDS", {"events": sparql.ITEM_KINDS["events"]})
    run, _ = make_run(tmp_path, FakeService(timeouts={(sparql.iso(m0), sparql.iso(m0 + 1))}))
    with pytest.raises(FetchError, match="one-month slice still times out"):
        events.fetch_items(run)


def test_request_cap_fails(monkeypatch):
    # Every attempt counts; past the cap nothing is sent.
    clock = Clock()
    with Loopback({"/sparql": [(503, {}, b"busy"), (200, {}, results([]))]}) as server:
        c = client(clock, interval=0, limits={"sparql": 1})
        with pytest.raises(RequestCap, match="sparql request cap of 1"):
            c.get_json(f"{server.url}/sparql", sparql.params("SELECT"), kind="sparql")
        assert len(server.requests) == 1
    assert c.counts["sparql"] == 1


def test_a_stage_that_cannot_fit_under_the_cap_stops_before_sending(tmp_path):
    service = FakeService()
    service.limits = {"sparql": 6000}
    service.counts["sparql"] = 5999
    run, _ = make_run(tmp_path, service)
    with pytest.raises(RequestCap, match="links needs at least 2 sparql requests, but only 1"):
        events.fetch_batches(run, run.store("links"), "links", [f"Q{n}" for n in range(1, 151)], sparql.links_query)
    assert service.requests == []


def test_superclass_depth_4(tmp_path):
    chain = {f"Q{n}": [f"Q{n + 1}"] for n in range(10, 16)}
    service = FakeService(supers=chain)
    run, _ = make_run(tmp_path, service)
    _, supers = events.fetch_superclasses(run, {"Q10"})
    assert supers == {"Q11", "Q12", "Q13", "Q14"}
    assert len(service.requests) == 4


def test_living_people_not_fetched(tmp_path, monkeypatch):
    """B6: a linked human without a recorded death date is never queried or looked up; the link keeps only the QID."""
    monkeypatch.setattr(sparql, "slices", lambda *a: [(sparql.month_index(1498), sparql.month_index(1499))])
    monkeypatch.setattr(sparql, "ITEM_KINDS", {"events": sparql.ITEM_KINDS["events"]})
    living, dead, org = "Q900001", "Q762", "Q900003"
    claims = {"Q1": [claim("Q1", "P170", dead), claim("Q1", "P710", living),
                     claim("Q1", "P710", org), claim("Q1", "P31", "Q16970")]}
    people = {dead: [claim(dead, "P19", "Q154184", var="person"), death_row(dead)]}
    ents = {q: {"id": q, "labels": {"en": {"language": "en", "value": q}}} for q in ("Q1", dead, org, "Q16970", "Q154184")}
    service = FakeService([item_row("Q1")], claims=claims, people=people, entities=ents, humans={dead: True, living: False})
    run, _ = make_run(tmp_path, service)
    files, summary = events.fetch_events(run, fallback_left=500)
    # No request ever names the living person: not the people query, not wbgetentities.
    assert all(living not in json.dumps(r["params"]) for r in service.requests)
    people_q = next(r for r in service.requests if "?person" in r["params"].get("query", ""))
    assert f"wd:{dead}" in people_q["params"]["query"]
    ids = set("|".join(r["params"]["ids"] for r in service.requests if r["kind"] == "api").split("|"))
    assert ids == {"Q1", dead, org, "Q16970", "Q154184"}
    assert summary["humansNotFetched"] == 1 and summary["people"] == 1
    assert all(f.startswith("wikidata/events/") for f in files)


def test_rows_group_per_item():
    """Real repeated rows (recorded from the query service) become one record per item, each row once."""
    recorded = json.loads((DATA / "wdqs-rows.json").read_text(encoding="utf-8"))
    rows = [r for body in recorded["bodies"] for r in sparql.rows(body)]
    grouped = sparql.group_rows(rows + rows, "item")
    assert list(grouped) == sparql.sorted_qids(grouped)
    for q, item_rows in grouped.items():
        distinct = {tuple(sorted(r.items())) for r in rows if sparql.qid(r["item"]) == q}
        assert len(item_rows) == len(distinct) and item_rows == sorted(item_rows, key=lambda r: sorted(r.items()))
    assert recorded["expect"] == {q: len(v) for q, v in grouped.items()}


def test_body_store_resumes_after_a_cut_line(tmp_path):
    store = BodyStore(tmp_path, "wikidata/events", "items", per_file=2).load()
    for k in ("a", "b", "c"):
        store.add(k, f"https://example.org/{k}", json.dumps({"k": k}).encode())
    last = tmp_path / "wikidata/events/items-0002.jsonl"
    with open(last, "ab") as fh:
        fh.write(b'{"body":"{\\"k\\": \\"d')  # a crash in the middle of a line
    again = BodyStore(tmp_path, "wikidata/events", "items", per_file=2).load()
    assert again.keys == {"a", "b", "c"}
    assert last.read_bytes().endswith(b"\n")
    assert not any(again.want(k) for k in ("a", "b", "c"))
    again.add("d", "https://example.org/d", b'{"k": "d"}')
    assert again.files() == ["wikidata/events/items-0001.jsonl", "wikidata/events/items-0002.jsonl"]
    got = [(k, body) for k, _, body in events.iter_bodies(tmp_path / f for f in again.files())]
    assert got == [("a", {"k": "a"}), ("b", {"k": "b"}), ("c", {"k": "c"}), ("d", {"k": "d"})]
    # The body is stored as the exact text the service sent.
    line = json.loads((tmp_path / "wikidata/events/items-0001.jsonl").read_bytes().splitlines()[0])
    assert line["body"].encode() == json.dumps({"k": "a"}).encode()


# Hardening from the #49 re-review (issue #53, PR H): a resumed run archives only the keys of its plan.

def stored_keys(tmp_path, name="items"):
    return [json.loads(line)["key"] for f in sorted((tmp_path / "wikidata/events").glob(f"{name}-*.jsonl"))
            for line in f.read_bytes().splitlines()]


def test_files_keeps_only_the_planned_keys_of_a_resumed_store(tmp_path):
    first = BodyStore(tmp_path, "wikidata/events", "items", per_file=2).load()
    for k in ("a", "b", "c", "d", "e"):
        first.add(k, f"https://example.org/{k}", json.dumps({"k": k}).encode())
    logs = []
    again = BodyStore(tmp_path, "wikidata/events", "items", per_file=2, log=logs.append).load()
    assert not again.want("b") and not again.want("d") and again.want("f")
    again.add("f", "https://example.org/f", b'{"k": "f"}')
    # Before the plan is complete, reads see the planned bodies and leave the files as they are.
    assert [k for k, _, _ in again.planned_bodies()] == ["b", "d", "f"]
    assert stored_keys(tmp_path) == ["a", "b", "c", "d", "e", "f"]
    assert again.files() == ["wikidata/events/items-0001.jsonl", "wikidata/events/items-0002.jsonl"]
    got = [(k, body) for k, _, body in events.iter_bodies(tmp_path / f for f in again.files())]
    assert got == [("b", {"k": "b"}), ("d", {"k": "d"}), ("f", {"k": "f"})]
    assert logs == ["  items: dropped 3 stored bodies the plan does not ask for"]
    # The stale bodies are gone from disk, and the store goes on where the kept lines end.
    assert not (tmp_path / "wikidata/events/items-0003.jsonl").exists()
    assert again.keys == {"b", "d", "f"}
    again.add("g", "https://example.org/g", b'{"k": "g"}')
    assert stored_keys(tmp_path) == ["b", "d", "f", "g"]
    assert BodyStore(tmp_path, "wikidata/events", "items", per_file=2).load().keys == {"b", "d", "f", "g"}
    assert not list((tmp_path / "wikidata/events").glob("*.compact"))


def test_files_of_a_store_with_no_planned_key_is_empty(tmp_path):
    first = BodyStore(tmp_path, "wikidata/events", "items", per_file=2).load()
    for k in ("a", "b", "c"):
        first.add(k, "u", b"{}")
    again = BodyStore(tmp_path, "wikidata/events", "items", per_file=2).load()
    assert again.files() == [] and again.keys == set()
    assert not list((tmp_path / "wikidata/events").glob("items-*"))


def test_files_without_stale_keys_leaves_the_store_untouched(tmp_path):
    store = BodyStore(tmp_path, "wikidata/events", "items", per_file=2).load()
    for k in ("a", "b", "c"):
        store.add(k, "u", b"{}")
    before = {f: (tmp_path / f).read_bytes() for f in store.files()}
    again = BodyStore(tmp_path, "wikidata/events", "items", per_file=2).load()
    for k in ("c", "a", "b"):
        again.want(k)
    assert {f: (tmp_path / f).read_bytes() for f in again.files()} == before


def test_files_keeps_one_line_of_a_key_stored_twice(tmp_path):
    """A crash while `files()` rewrites a store can leave a key in two files; the next call removes one."""
    store = BodyStore(tmp_path, "wikidata/events", "items", per_file=2).load()
    for k in ("a", "b", "c"):
        store.add(k, "u", json.dumps({"k": k}).encode())
    first = (tmp_path / "wikidata/events/items-0001.jsonl").read_bytes()
    with open(tmp_path / "wikidata/events/items-0002.jsonl", "ab") as fh:
        fh.write(first.splitlines(keepends=True)[0])
    again = BodyStore(tmp_path, "wikidata/events", "items", per_file=2).load()
    for k in ("a", "b", "c"):
        again.want(k)
    again.files()
    assert stored_keys(tmp_path) == ["a", "b", "c"]


def test_a_resume_never_archives_or_reads_stale_batches(tmp_path, monkeypatch):
    """Batches of an item that a resumed run no longer selects stay out of the archive and the plan.

    Q2 was an item of an earlier run; its stale batches name a human (Q900040, a test-only QID) that the
    current item set never links. The refresh must not ask for that human, and no archived file holds them.
    """
    from pipeline.fetch import archive, check_people
    monkeypatch.setattr(sparql, "slices", lambda *a: [(sparql.month_index(1498), sparql.month_index(1499))])
    monkeypatch.setattr(sparql, "ITEM_KINDS", {"events": sparql.ITEM_KINDS["events"]})
    stale = "Q900040"
    raw = tmp_path / "raw"
    for store, key, body in [
            (events.LINKS_STORE, f"{events.LINKS_STAGE}:Q2:Q2:1", results([claim("Q2", "P710", stale)])),
            (events.HUMANS_STORE, f"{events.HUMANS_STAGE}:Q2:Q2:1", allowed_rows(**{stale: True})),
            (events.PEOPLE_STORE, f"{events.PEOPLE_STAGE}:{stale}:{stale}:1", results([death_row(stale)])),
            (events.ENTITIES_STORE, f"{events.ENTITIES_STORE}:{stale}:{stale}:1", entity_body(stale))]:
        BodyStore(raw, events.EVENTS_DIR, store).load().add(key, "u", body)
    ents = {q: {"id": q, "labels": {"en": {"language": "en", "value": q}}} for q in ("Q1", "Q38")}
    service = FakeService([item_row("Q1")], claims={"Q1": [claim("Q1", "P17", "Q38")]}, entities=ents,
                          people={stale: [death_row(stale)]})
    run, _ = make_run(tmp_path, service)
    files, summary = events.fetch_events(run, fallback_left=500)
    assert not any(stale in json.dumps(r["params"]) for r in service.requests)
    assert summary["people"] == 0 and summary["entities"] == 2
    for f in files:
        text = (raw / f).read_text(encoding="utf-8")
        assert stale not in text and ":Q2:Q2:" not in text, f
    assert not any(stale in p.read_text(encoding="utf-8") for p in (raw / events.EVENTS_DIR).glob("*.jsonl"))
    dest = tmp_path / "snapshot.tar.zst"
    archive.create(raw, files, dest)
    assert check_people.check(dest)["failures"] == []


def test_a_complete_resume_sends_nothing_and_archives_the_same_bytes(tmp_path, monkeypatch):
    """Every stage puts the keys it reuses in its plan, so a resume keeps them. That covers per-property
    queries, the label fallback and its revisions, and superclasses of depth 2 and more, which the store
    holds before the stage's plan is complete."""
    monkeypatch.setattr(sparql, "slices", lambda *a: [(sparql.month_index(1498), sparql.month_index(1499))])
    monkeypatch.setattr(sparql, "ITEM_KINDS", {"events": sparql.ITEM_KINDS["events"]})
    dead, unlabelled = "Q762", "Q20"
    claims = {"Q1": [claim("Q1", "P170", dead), claim("Q1", "P31", "Q10"), claim("Q1", "P17", unlabelled)]}
    people = {dead: [claim(dead, "P19", "Q154184", var="person"), death_row(dead)]}
    ents = {q: {"id": q, "labels": {"en": {"language": "en", "value": q}}}
            for q in ("Q1", dead, "Q154184", "Q10", "Q11", "Q12", "Q13", "Q14")}
    ents[unlabelled] = {"id": unlabelled, "labels": {"xh": {"language": "xh", "value": "x"}}, "sitelinks": {
        "xhwiki": {"site": "xhwiki", "title": "x", "url": "https://xh.wikipedia.org/wiki/x"}}}
    assert wikidata.needs_fallback(ents[unlabelled])
    supers = {f"Q{n}": [f"Q{n + 1}"] for n in range(10, 16)}

    def service():
        fake = FakeService([item_row("Q1")], claims=claims, people=people, entities=ents, humans={dead: True},
                           supers=supers, claim_timeout=lambda qids, props: len(props) > 1)
        play = fake.get_json

        def get_json(url, params, **kw):
            if params.get("prop") == "revisions":
                fake.requests.append({"url": url, "params": params, "kind": "api"})
                body = json.dumps({"query": {"pages": [{"revisions": [{"timestamp": "2004-01-01T00:00:00Z"}]}]}})
                return body.encode(), json.loads(body)
            return play(url, params, **kw)
        fake.get_json = get_json
        return fake

    first = service()
    run, _ = make_run(tmp_path, first)
    files, _ = events.fetch_events(run, fallback_left=500)
    assert sum(1 for r in first.requests if "?superclass" in r["params"].get("query", "")) == 4
    assert sum(1 for r in first.requests if r["params"].get("prop") == "revisions") == 1
    assert f"{events.LINKS_STAGE}:Q1:Q1:1" in run.state["split"]  # the links of Q1 were asked per property
    before = {f: (tmp_path / "raw" / f).read_bytes() for f in files}
    assert any(f"{events.LINKS_STAGE}:Q1:P17" in t.decode() for t in before.values())
    again = service()
    run_again, _ = make_run(tmp_path, again)
    run_again.state.update(run.state)
    files_again, summary = events.fetch_events(run_again, fallback_left=500)
    assert again.requests == []
    assert {f: (tmp_path / "raw" / f).read_bytes() for f in files_again} == before
    assert summary["people"] == 1 and summary["superclasses"] == 4 and summary["fallback"]["lookups"] == 1

def test_a_stale_class_row_adds_no_superclass_on_a_resume(tmp_path):
    """A classes batch the resumed run does not ask for is not read between depths either."""
    raw = tmp_path / "raw"
    BodyStore(raw, events.EVENTS_DIR, "classes").load().add(
        "classes1:Q50:Q50:1", "u", results([{"class": E + "Q10", "superclass": E + "Q99"}]))
    service = FakeService(supers={"Q10": ["Q11"]})
    run, _ = make_run(tmp_path, service)
    store, supers = events.fetch_superclasses(run, {"Q10"})
    assert supers == {"Q11"}
    assert not any("Q99" in r["params"]["query"] for r in service.requests)
    assert all(":Q50:" not in (raw / f).read_text(encoding="utf-8") for f in store.files())


def test_the_event_fallback_stops_over_the_lookup_cap(tmp_path):
    ents = {"Q1": {"id": "Q1", "labels": {}, "sitelinks": {
        f"l{i}wiki": {"site": f"l{i}wiki", "title": "t", "url": f"https://l{i}.wikipedia.org/wiki/t"} for i in range(3)}}}
    run, _ = make_run(tmp_path, FakeService(entities=ents))
    store = events.fetch_entities(run, "entities", ["Q1"], events.ENTITY_PROPS, languages=True)
    with pytest.raises(FetchError, match="takes 3 lookups; 2 are left"):
        events.fetch_fallback(run, store, limit=2)


def test_a_living_persons_birth_and_death_places_never_enter_the_snapshot(tmp_path, monkeypatch):
    """B6: P19 and P20 come only from the people query, which never names a living person.

    The item's links, its linked humans and the dead creator's rows are recorded (`data/wdqs-claims.json`). The living
    participant (Q900001) and the places the fake service would give for them (Q900002, Q900003) are
    test-only QIDs: Wikidata is never asked about a living person, so no real row of one can be recorded.
    """
    recorded = json.loads((DATA / "wdqs-claims.json").read_text(encoding="utf-8"))
    monkeypatch.setattr(sparql, "slices", lambda *a: [(sparql.month_index(1495), sparql.month_index(1496))])
    monkeypatch.setattr(sparql, "ITEM_KINDS", {"inception": sparql.ITEM_KINDS["inception"]})
    living, birthplace, deathplace = "Q900001", "Q900002", "Q900003"
    bodies = recorded["bodies"]
    links = sparql.rows(bodies["links-Q128910"]) + [claim("Q128910", "P710", living)]
    humans = {h["value"].removeprefix(E): h["died"] == "true" for h in sparql.rows(bodies["linkedHumans-Q128910"])}
    assert humans == {"Q762": True}
    recorded_people = sparql.rows(bodies["people-Q762"])
    people = {"Q762": recorded_people,
              living: [claim(living, "P19", birthplace, var="person"), claim(living, "P20", deathplace, var="person")]}
    wanted = {sparql.qid(r["value"]) for r in links + recorded_people if sparql.qid(r.get("value", ""))}
    ents = {q: {"id": q, "labels": {"en": {"language": "en", "value": q}}} for q in wanted | {"Q128910"}}
    service = FakeService([item_row("Q128910", "1495-01-01T00:00:00Z", "P571", "90", via="Q244952")],
                          claims={"Q128910": links}, people=people, entities=ents, humans={**humans, living: False})
    run, _ = make_run(tmp_path, service)
    files, summary = events.fetch_events(run, fallback_left=500)
    # No request names the living person or their places, apart from the item's own link query result.
    for r in service.requests:
        text = json.dumps(r["params"])
        assert living not in text and birthplace not in text and deathplace not in text, r
    # No stored body holds their places, and the living person appears only as a link value.
    stored = {f: (tmp_path / "raw" / f).read_text(encoding="utf-8") for f in files}
    for f, text in stored.items():
        assert birthplace not in text and deathplace not in text, f
        if not f.startswith((f"wikidata/events/{events.LINKS_STORE}-", f"wikidata/events/{events.HUMANS_STORE}-")):
            assert living not in text, f
    people_rows = list(events.store_rows([tmp_path / "raw" / f for f in files if "/people-" in f], "person"))
    assert {sparql.qid(r["person"]) for r in people_rows} == {"Q762"}
    assert {sparql.qid(r["value"]) for r in people_rows if r["prop"].endswith(("/P19", "/P20"))} == {
        "Q154184", "Q205116", "Q1122731"}
    assert summary["humansNotFetched"] == 1



# Issue #49, amended B3: the sitelink threshold applied on read, 200-QID link batches, and the
# per-property fallback with its `skipped` list.

def threshold_store(tmp_path):
    recorded = json.loads((DATA / "wdqs-threshold-items.json").read_text(encoding="utf-8"))
    store = BodyStore(tmp_path, "wikidata/events", "items").load()
    for body in recorded["bodies"]:
        store.add(body["key"], "https://query.wikidata.org/sparql", json.dumps({"results": body["results"]}).encode())
    return store, recorded["items"]


def test_threshold_choice():
    """N is the smallest threshold that keeps at most 60,000 items of the 2026-12-10 items stage."""
    table = json.loads((DATA / "threshold-table-2026-12-10.json").read_text(encoding="utf-8"))["table"]
    assert events.choose_threshold(table) == sparql.THRESHOLD_N == 18
    row = {n: total for n, _, _, total in table}
    assert row[18] == 57_990 <= sparql.MAX_ITEMS < row[17] == 61_475
    assert sparql.KEEP_SITELINKS == {"events": 18, "inception": 20}
    with pytest.raises(FetchError):
        events.choose_threshold(table, limit=10)


def test_threshold_table_counts_each_kind_at_n_and_n_plus_2(tmp_path):
    store, items = threshold_store(tmp_path)
    table = {n: (e, i, t) for n, e, i, t in events.threshold_table(store, range(17, 20))}
    # Recorded: events with 17 and 18 sitelinks, inceptions with 19 and 20, and Q4549898 (an event, 11).
    assert table[17] == (2, 2, 4) and table[18] == (1, 1, 2) and table[19] == (0, 0, 0)


def test_filter_on_read_keeps_the_ac_items(tmp_path):
    store, items = threshold_store(tmp_path)
    kept, _ = events.scan_items(store)
    expected = {q for q, (kind, links) in items.items() if (kind == "ev" and links >= 18) or (kind == "inc" and links >= 20)}
    assert kept == expected | {"Q4549898"}
    assert items["Q4549898"] == ["ac", 11]  # below the threshold, kept because AC-26 names it
    # The stored bodies are unchanged: the filter is applied on read only.
    assert sum(1 for _ in events.store_rows(store, "item")) == sum(len(b["results"]["bindings"])
                                                                   for b in json.loads((DATA / "wdqs-threshold-items.json").read_text(encoding="utf-8"))["bodies"])


def test_links_are_asked_200_at_a_time_and_a_timeout_halves_the_batch(tmp_path):
    qids = [f"Q{n}" for n in range(1, 251)]
    # The first 200 time out together; each half of 100 answers.
    service = FakeService(claims={q: [claim(q, "P17", "Q38")] for q in qids},
                          claim_timeout=lambda values, props: len(values) == 200)
    run, _ = make_run(tmp_path, service)
    store = run.store(events.LINKS_STORE)
    events.fetch_batches(run, store, events.LINKS_STAGE, qids, sparql.links_query, size=sparql.LINKS_BATCH,
                         per_property=(sparql.LINK_PROPERTIES, lambda q, p: sparql.claims_query("item", [q], (p,))))
    sizes = [len(re.findall(r"wd:Q\d+", r["params"]["query"].split("VALUES ?prop")[0])) for r in service.requests]
    assert sizes == [200, 100, 100, 50]
    assert sum(1 for _ in events.store_rows(store, "item")) == 250
    assert all(r["kind"] == "sparql" for r in service.requests)


def test_a_single_qid_that_times_out_is_asked_per_property_and_a_lost_property_is_skipped(tmp_path):
    q = "Q29267"
    links = [claim(q, "P17", "Q30"), claim(q, "P31", "Q178561"), claim(q, "P710", "Q142")]
    service = FakeService(claims={q: links}, claim_timeout=lambda values, props: len(props) > 1 or props == ["P710"])
    run, _ = make_run(tmp_path, service)
    store = run.store(events.LINKS_STORE)
    make = (sparql.LINK_PROPERTIES, lambda qid, p: sparql.claims_query("item", [qid], (p,)))
    events.fetch_batches(run, store, events.LINKS_STAGE, [q], sparql.links_query, per_property=make, skip_limit=1)
    # One request for all properties, then one per property; P710 alone still timed out.
    assert len(service.requests) == 1 + len(sparql.LINK_PROPERTIES)
    got = {r["prop"].removeprefix(E) for r in events.store_rows(store, "item")}
    assert got == {"P17", "P31"}
    assert [(s["qid"], s["property"]) for s in run.state["skipped"]] == [(q, "P710")]
    # A resumed run asks nothing again: the stored properties are done and the skipped one stays skipped.
    service2 = FakeService(claims={q: links}, claim_timeout=lambda values, props: True)
    run2 = events.Run(run.raw, service2, run.date, run.state, lambda s: None, log=lambda *a: None)
    events.fetch_batches(run2, run2.store(events.LINKS_STORE), events.LINKS_STAGE, [q], sparql.links_query,
                         per_property=make, skip_limit=1)
    assert service2.requests == []


def test_more_skipped_items_than_the_limit_stop_the_fetch(tmp_path):
    service = FakeService(claim_timeout=lambda values, props: props == ["P710"] or len(props) > 1)
    run, _ = make_run(tmp_path, service)
    with pytest.raises(FetchError, match="1 QIDs have skipped properties, over the limit of 0"):
        events.fetch_batches(run, run.store(events.LINKS_STORE), events.LINKS_STAGE, ["Q29267"], sparql.links_query,
                             per_property=(sparql.LINK_PROPERTIES, lambda q, p: sparql.claims_query("item", [q], (p,))),
                             skip_limit=0)


def test_a_skipped_item_appears_in_the_manifest_and_the_release_notes(tmp_path, monkeypatch):
    from pipeline.fetch import refresh
    monkeypatch.setattr(sparql, "slices", lambda *a: [(sparql.month_index(1498), sparql.month_index(1499))])
    monkeypatch.setattr(sparql, "ITEM_KINDS", {"events": sparql.ITEM_KINDS["events"]})
    qids = [f"Q{n}" for n in range(1, 1001)]  # 1,000 kept items: 0.1% allows one skipped QID
    ents = {q: {"id": q, "labels": {"en": {"language": "en", "value": q}}} for q in qids + ["Q38"]}
    service = FakeService([item_row(q) for q in qids], claims={q: [claim(q, "P17", "Q38")] for q in qids},
                          entities=ents,
                          claim_timeout=lambda values, props: "Q7" in values and (len(values) > 1 or len(props) > 1
                                                                                   or props == ["P17"]))
    run, _ = make_run(tmp_path, service)
    files, summary = events.fetch_events(run, fallback_left=500)
    assert events.MANIFEST_FILE in files
    manifest = json.loads((run.raw / events.MANIFEST_FILE).read_text(encoding="utf-8"))
    assert manifest["skipped"] == [{"qid": "Q7", "property": "P17", "stage": "item-links-v2",
                                    "reason": manifest["skipped"][0]["reason"]}]
    assert "timed out" in manifest["skipped"][0]["reason"]
    assert manifest["threshold"]["events"] == 18 and manifest["threshold"]["keptItems"] == 1000
    assert summary["skipped"] == manifest["skipped"]
    notes = refresh.release_notes([], {"asset": "a", "bytes": 1, "sha256": "0" * 64, "id": "x"}, summary["skipped"])
    assert "## Skipped queries" in notes and "- Q7 P17 (item-links-v2): " in notes and "(1 in all)" in notes
    assert "\nSkipped queries: 1\n" in notes


# The fixture floor (design 3.5): top k items per region and century, whatever the threshold.

class LonIndex:
    """A region lookup by longitude only: west of 0 is "latin-america-caribbean", east is "oceania"."""

    def region_of(self, lon, lat):
        return "latin-america-caribbean" if lon < 0 else "oceania"


def floor_rows():
    rows = []
    for n, (lon, year, links) in enumerate([(-70, 1450, 30), (-70, 1460, 3), (-70, 1470, 4), (-70, 1480, 5),
                                            (-70, 1490, 6), (-70, 1495, 7), (-70, 1550, 2),
                                            (150, 1450, 2), (150, 1650, 3)], start=1):
        r = item_row(f"Q{n}", f"{year}-01-01T00:00:00Z", sitelinks=str(links))
        r["lon"] = str(lon)
        rows.append(r)
    return rows


def test_the_floor_picks_the_top_k_per_region_and_century(tmp_path):
    store = BodyStore(tmp_path, "wikidata/events", "items").load()
    store.add("items:0", "https://query.wikidata.org/sparql", results(floor_rows()))
    facts = events.item_facts(store)
    floor = events.region_floor(facts, LonIndex(), k=5)
    # 14th-century Latin America has six items: the five with the most sitelinks win (Q2, 3 sitelinks, loses).
    assert floor == {("latin-america-caribbean", 14): ["Q1", "Q6", "Q5", "Q4", "Q3"],
                     ("latin-america-caribbean", 15): ["Q7"], ("oceania", 14): ["Q8"], ("oceania", 16): ["Q9"]}
    items, _, _ = events.select_items(facts, LonIndex())
    # Q1 passes the threshold (30 sitelinks); the others are below N = 18 and are kept by the floor only.
    assert items == {"Q1", "Q3", "Q4", "Q5", "Q6", "Q7", "Q8", "Q9"}
    assert events.scan_items(store)[0] == {"Q1"}  # without a region lookup there is no floor


def test_floor_items_below_n_get_their_links_and_the_manifest_records_them(tmp_path, monkeypatch):
    monkeypatch.setattr(sparql, "slices", lambda *a: [(sparql.month_index(1400), sparql.month_index(1700))])
    monkeypatch.setattr(sparql, "ITEM_KINDS", {"events": sparql.ITEM_KINDS["events"]})
    rows = floor_rows()
    qids = [sparql.qid(r["item"]) for r in rows]
    ents = {q: {"id": q, "labels": {"en": {"language": "en", "value": q}}} for q in qids + ["Q38"]}
    service = FakeService(rows, claims={q: [claim(q, "P17", "Q38")] for q in qids}, entities=ents)
    run = events.Run(tmp_path / "raw", service, "2026-12-10", {}, lambda s: None, log=lambda *a: None,
                     region_index=LonIndex())
    files, summary = events.fetch_events(run, fallback_left=500)
    links_q = [r["params"]["query"] for r in service.requests if "?item ?prop ?rank ?value" in r["params"].get("query", "")]
    asked = set(re.findall(r"wd:(Q\d+)", " ".join(q.split("VALUES ?prop")[0] for q in links_q)))
    assert asked == {"Q1", "Q3", "Q4", "Q5", "Q6", "Q7", "Q8", "Q9"}  # Q2 is below N and outside the floor
    manifest = json.loads((run.raw / events.MANIFEST_FILE).read_text(encoding="utf-8"))
    floor = manifest["floor"]
    assert floor["k"] == 5 and floor["items"] == 8 and floor["addedBelowThreshold"] == 7
    assert floor["addedByRegion"] == {"latin-america-caribbean": 5, "oceania": 2}
    assert floor["groups"]["oceania:14"] == ["Q8"]
    assert manifest["threshold"]["keptItems"] == 8 and summary["floor"] == 7


# Query shape 2 (issue #49): the links query has no per-row human flags; a separate query from the
# items gives them; bodies of shape 1 are never mixed in.

def test_a_statement_without_a_value_comes_back_in_shape_2(tmp_path):
    """Q29267's P155 has no value; with shape 1 that row timed out. The recorded shape 2 bodies hold it."""
    bodies = json.loads((DATA / "wdqs-claims.json").read_text(encoding="utf-8"))["bodies"]
    rows = sparql.rows(bodies["links-Q29267"])
    assert [r for r in rows if r["prop"] == E + "P155"] == [
        {"item": E + "Q29267", "prop": E + "P155", "rank": "http://wikiba.se/ontology#NormalRank"}]
    run, _ = make_run(tmp_path, FakeService())
    links = run.store(events.LINKS_STORE)
    links.add("k", "u", json.dumps(bodies["links-Q29267"]).encode())
    # Every entity value of Q29267 is allowed and none is a human with a death date (Q29267's recorded
    # shape 2 answer listed no humans).
    assert sparql.rows(bodies["linkedHumans-Q29267"]) == []
    allowed = {sparql.qid(r["value"]): False for r in rows
               if r["prop"] != E + "P31" and sparql.qid(r.get("value", ""))}
    linked = events.scan_claims(links, "item", allowed)
    assert linked["dead"] == linked["excluded"] == linked["unchecked"] == set()
    assert linked["classes"] == {"Q114609228", "Q167170"} and {"Q987", "Q668", "Q6025916"} <= linked["other"]


def test_resume_ignores_bodies_and_state_of_older_query_shapes(tmp_path, monkeypatch):
    """Shape 4: links of shape 2 are reused; linked humans of shapes 2 and 3, and people and entities of
    shapes 1 and 2, are never read or archived, and are asked again."""
    monkeypatch.setattr(sparql, "slices", lambda *a: [(sparql.month_index(1498), sparql.month_index(1499))])
    monkeypatch.setattr(sparql, "ITEM_KINDS", {"events": sparql.ITEM_KINDS["events"]})
    living = "Q900001"
    ents = {q: {"id": q, "labels": {"en": {"language": "en", "value": q}}} for q in ("Q1", "Q38")}
    service = FakeService([item_row("Q1")], claims={"Q1": [claim("Q1", "P17", "Q38"), claim("Q1", "P710", living)]},
                          entities=ents, humans={living: [(sparql.DEPRECATED, "1900-01-01T00:00:00Z")]})
    state = {"split": ["item-links:Q1:Q1:1", "linked-humans-v2:Q1:Q1:1", "linked-humans-v3:Q1:Q1:1", "items:x"],
             "skipped": [{"key": "item-links:Q1:P155", "qid": "Q1", "property": "P155", "stage": "item-links",
                          "reason": "timed out"},
                         {"key": "people-v2:Q2:P19", "qid": "Q2", "property": "P19", "stage": "people-v2",
                          "reason": "timed out"}]}
    raw = tmp_path / "raw"
    BodyStore(raw, events.EVENTS_DIR, "item-links").load().add("item-links:Q1:Q1:1", "u", results([]))
    # Shape 2 said the living participant had died (any P570 counted); shape 3 must not read it.
    BodyStore(raw, events.EVENTS_DIR, "linked-humans-v2").load().add(
        "linked-humans-v2:Q1:Q1:1", "u", results([{"value": E + living, "died": "true"}]))
    # Shape 3 stored the living participant's deprecated P570; shape 4 must not read or archive it.
    BodyStore(raw, events.EVENTS_DIR, "linked-humans-v3").load().add(
        "linked-humans-v3:Q1:Q1:1", "u", results(human_rows_v3(living, [(sparql.DEPRECATED, "1900-01-01T00:00:00Z")])))
    BodyStore(raw, events.EVENTS_DIR, "people-v2").load().add("people-v2:x", "u", results([death_row(living)]))
    BodyStore(raw, events.EVENTS_DIR, "entities").load().add("entities:x", "u",
                                                              json.dumps({"entities": {living: {"id": living}}}).encode())
    # The shape 2 links are kept: the refresh does not ask for them again.
    links = BodyStore(raw, events.EVENTS_DIR, "item-links-v2").load()
    links.add("item-links-v2:Q1:Q1:1", "u", results([claim("Q1", "P17", "Q38"), claim("Q1", "P710", living)]))
    logs = []
    run = events.Run(raw, service, "2026-12-10", state, lambda s=None: None, log=logs.append)
    files, summary = events.fetch_events(run, fallback_left=500)
    assert not any("?item ?prop ?rank ?value" in r["params"].get("query", "") for r in service.requests)
    assert any("SELECT DISTINCT ?value ?deadHuman" in r["params"].get("query", "") for r in service.requests)
    for old in ("item-links-0", "linked-humans-v2-", "linked-humans-v3-", "people-v2-", "entities-0"):
        assert not any(f"/{old}" in f for f in files), old
    assert {f.rsplit("/", 1)[1].rsplit("-", 1)[0] for f in files if f.endswith(".jsonl")} >= {
        "item-links-v2", "linked-humans-v4", "entities-v3"}
    assert summary["humansNotFetched"] == 1 and summary["people"] == 0 and summary["skipped"] == []
    assert state["split"] == ["items:x"] and state["skipped"] == []
    assert any("ignoring 5 body files of older shapes" in line for line in logs)
    ids = set("|".join(r["params"]["ids"] for r in service.requests if r["kind"] == "api").split("|"))
    assert living not in ids
    manifest = json.loads((run.raw / events.MANIFEST_FILE).read_text(encoding="utf-8"))
    assert manifest["queryShape"] == 4 and manifest["linksStore"] == "item-links-v2"
    assert manifest["linkedHumansStore"] == "linked-humans-v4" and manifest["peopleStore"] == "people-v3"
    assert manifest["humanRule"] == events.HUMAN_RULE
    assert manifest["entitiesStore"] == "entities-v3"


def test_values_whose_human_check_was_skipped_are_never_fetched(tmp_path, monkeypatch):
    """B6: when the linked-humans query for one item and property times out, its values could be living people."""
    monkeypatch.setattr(sparql, "slices", lambda *a: [(sparql.month_index(1498), sparql.month_index(1499))])
    monkeypatch.setattr(sparql, "ITEM_KINDS", {"events": sparql.ITEM_KINDS["events"]})
    qids = [f"Q{n}" for n in range(1, 1001)]  # 0.1% allows one skipped QID
    claims = {q: [claim(q, "P17", "Q38")] for q in qids}
    claims["Q7"].append(claim("Q7", "P710", "Q900007"))
    ents = {q: {"id": q, "labels": {"en": {"language": "en", "value": q}}} for q in qids + ["Q38", "Q900007"]}
    service = FakeService([item_row(q) for q in qids], claims=claims, entities=ents,
                          humans_timeout=lambda values, props: "Q7" in values and (len(values) > 1 or "P710" in props))
    run, _ = make_run(tmp_path, service)
    files, summary = events.fetch_events(run, fallback_left=500)
    assert summary["skipped"] == [{"qid": "Q7", "property": "P710", "stage": "linked-humans-v4",
                                   "reason": summary["skipped"][0]["reason"]}]
    assert summary["unchecked"] == 1 and summary["humansNotFetched"] == 1
    ids = set("|".join(r["params"]["ids"] for r in service.requests if r["kind"] == "api").split("|"))
    assert "Q900007" not in ids and "Q38" in ids


# Decision B6: a P570 counts only as a date value whose rank is not deprecated (query shape 3), and the
# linked-humans query applies that rule itself, returning no row for a human whose P570 does not count
# (shape 4). The fake service applies the rule as the query does, with `events.is_death_date`.

P570_CASES = {
    "normal date": ([(NORMAL, "1519-05-02T00:00:00Z")], True),
    "deprecated only": ([(sparql.DEPRECATED, "1519-05-02T00:00:00Z")], False),
    "somevalue": ([(NORMAL, None)], False),  # the statement has a value node but no time
    "novalue": ([(NORMAL, None)], False),  # the statement has no value at all
    "deprecated and somevalue": ([(sparql.DEPRECATED, "1519-05-02T00:00:00Z"), (NORMAL, None)], False),
    "deprecated and a normal date": ([(sparql.DEPRECATED, "1500-01-01T00:00:00Z"), (NORMAL, "1519-05-02T00:00:00Z")], True),
    "no P570": ([], False),
}


def person_rows(q, statements, case=""):
    rows = [claim(q, "P19", "Q90", var="person")]
    for rank, time in statements:
        row = {**claim(q, "P570", "x", var="person"), "rank": rank}
        if time:
            row.update(value=time, time=time)
        elif case == "novalue":
            del row["value"]
        else:
            row["value"] = SOMEVALUE
        rows.append(row)
    return rows


@pytest.mark.parametrize("case", P570_CASES)
def test_the_p570_rule(case):
    statements, dead = P570_CASES[case]
    assert any(events.is_death_date(r, t) for r, t in statements) is dead
    assert events.has_death_date(person_rows("Q900020", statements, case)) is dead


def test_the_linked_humans_store_holds_only_allowed_values(tmp_path):
    store = BodyStore(tmp_path, events.EVENTS_DIR, events.HUMANS_STORE).load()
    store.add("k", "u", results([{"value": E + "Q762", "deadHuman": "true"}, {"value": E + "Q38", "deadHuman": "false"}]))
    assert events.read_allowed(store) == {"Q762": True, "Q38": False}
    links = BodyStore(tmp_path, events.EVENTS_DIR, events.LINKS_STORE).load()
    links.add("k", "u", results([claim("Q1", "P170", "Q762"), claim("Q1", "P17", "Q38"), claim("Q1", "P710", "Q900023"),
                                 claim("Q1", "P31", "Q16970")]))
    linked = events.scan_claims(links, "item", events.read_allowed(store))
    assert linked["dead"] == {"Q762"} and linked["other"] == {"Q38"} and linked["excluded"] == {"Q900023"}
    assert linked["classes"] == {"Q16970"}


LIVING_CASES = ("deprecated only", "somevalue", "novalue", "no P570")


@pytest.mark.parametrize("case", ["deprecated only", "somevalue", "novalue", "normal date"])
def test_a_linked_human_whose_p570_does_not_count_is_never_queried_or_labelled(tmp_path, monkeypatch, case):
    monkeypatch.setattr(sparql, "slices", lambda *a: [(sparql.month_index(1498), sparql.month_index(1499))])
    monkeypatch.setattr(sparql, "ITEM_KINDS", {"events": sparql.ITEM_KINDS["events"]})
    statements, dead = P570_CASES[case]
    person = "Q900021"
    ents = {q: {"id": q, "labels": {"en": {"language": "en", "value": q}}} for q in ("Q1", person, "Q90")}
    service = FakeService([item_row("Q1")], claims={"Q1": [claim("Q1", "P170", person)]}, entities=ents,
                          humans={person: statements},
                          people={person: [claim(person, "P19", "Q90", var="person"), death_row(person)]})
    run, _ = make_run(tmp_path, service)
    files, summary = events.fetch_events(run, fallback_left=500)
    people_q = [r for r in service.requests if "?person" in r["params"].get("query", "")]
    ids = set("|".join(r["params"]["ids"] for r in service.requests if r["kind"] == "api").split("|"))
    if dead:
        assert people_q and summary["people"] == 1 and person in ids
    else:
        assert not people_q and summary["people"] == 0 and summary["humansNotFetched"] == 1
        assert all(person not in json.dumps(r["params"]) for r in service.requests)


def test_no_stage_stores_anything_of_a_human_outside_the_people_set_but_a_link_qid(tmp_path, monkeypatch):
    """The B6 rule (`events.HUMAN_RULE`): a human without a P570 that counts appears in the stored files
    only as a bare QID, as a link value in item-links. No rank, time, statement, label or place."""
    monkeypatch.setattr(sparql, "slices", lambda *a: [(sparql.month_index(1498), sparql.month_index(1499))])
    monkeypatch.setattr(sparql, "ITEM_KINDS", {"events": sparql.ITEM_KINDS["events"]})
    living = {f"Q90004{i}": case for i, case in enumerate(LIVING_CASES)}
    dead = "Q900049"
    claims = {"Q1": [claim("Q1", "P710", q) for q in living] + [claim("Q1", "P170", dead), claim("Q1", "P17", "Q38")]}
    ents = {q: {"id": q, "labels": {"en": {"language": "en", "value": q}}} for q in ["Q1", "Q38", dead, "Q90", *living]}
    people = {q: [claim(q, "P19", "Q90", var="person"), death_row(q)] for q in [dead, *living]}
    service = FakeService([item_row("Q1")], claims=claims, entities=ents, people=people,
                          humans={dead: True, **{q: P570_CASES[c][0] for q, c in living.items()}})
    run, _ = make_run(tmp_path, service)
    files, summary = events.fetch_events(run, fallback_left=500)
    assert summary["people"] == 1 and summary["humansNotFetched"] == len(living)
    for f in files:
        text = (run.raw / f).read_text(encoding="utf-8")
        if not f.startswith(f"{events.EVENTS_DIR}/{events.LINKS_STORE}-"):
            for q in living:
                assert q not in text, (f, q)
            continue
        for row in events.store_rows([run.raw / f], "item"):
            for k, v in row.items():
                if any(q in v for q in living):
                    assert k == "value" and sparql.qid(v) in living and row["prop"] == E + "P710", row
    humans_rows = list(events.store_rows([run.raw / f for f in files if f"/{events.HUMANS_STORE}-" in f], "value"))
    assert humans_rows and all(set(r) == {"value", "deadHuman"} for r in humans_rows)
    # Only the dead person, and only in the people store, has a rank or time.
    for f in files:
        if f"/{events.PEOPLE_STORE}-" in f:
            assert {sparql.qid(r["person"]) for r in events.store_rows([run.raw / f], "person")} == {dead}


def test_people_rows_without_a_p570_that_counts_are_dropped(tmp_path, monkeypatch):
    """The guard in the people query applies the rule; the refresh checks the rows again."""
    monkeypatch.setattr(sparql, "slices", lambda *a: [(sparql.month_index(1498), sparql.month_index(1499))])
    monkeypatch.setattr(sparql, "ITEM_KINDS", {"events": sparql.ITEM_KINDS["events"]})
    person = "Q900022"
    ents = {q: {"id": q, "labels": {"en": {"language": "en", "value": q}}} for q in ("Q1", person)}
    service = FakeService([item_row("Q1")], claims={"Q1": [claim("Q1", "P170", person)]}, entities=ents,
                          humans={person: True},
                          people={person: [death_row(person, rank=sparql.DEPRECATED)]})
    run, _ = make_run(tmp_path, service)
    _, summary = events.fetch_events(run, fallback_left=500)
    assert summary["people"] == 0 and summary["humansNotFetched"] == 1
    assert all(person not in r["params"].get("ids", "") for r in service.requests if r["kind"] == "api")


def archive_of(tmp_path, name, stores: dict, manifest_skipped=None, query_shape=None):
    """A `.tar.zst` with these stores (`{store: [body bytes]}`) and, when given, a manifest."""
    from pipeline.fetch import archive
    raw = tmp_path / name
    paths = []
    for store, bs in stores.items():
        st = BodyStore(raw, events.EVENTS_DIR, store).load()
        for i, body in enumerate(bs):
            st.add(f"{store}:{i}", "u", body)
        paths += st.files()
    if manifest_skipped is not None:
        manifest = {"skipped": manifest_skipped} | ({"queryShape": query_shape} if query_shape is not None else {})
        (raw / events.MANIFEST_FILE).write_text(json.dumps(manifest), encoding="utf-8")
        paths.append(events.MANIFEST_FILE)
    dest = tmp_path / f"{name}.tar.zst"
    archive.create(raw, paths, dest)
    return dest


def entity_body(*qids):
    return json.dumps({"entities": {q: {"id": q} for q in qids}}).encode()


def allowed_rows(**flags):
    return results([{"value": E + q, "deadHuman": str(d).lower()} for q, d in flags.items()])


def test_the_archive_check_passes_a_recorded_dead_person(tmp_path):
    from pipeline.fetch import check_people
    bodies = json.loads((DATA / "wdqs-claims.json").read_text(encoding="utf-8"))["bodies"]
    good = archive_of(tmp_path, "good", {
        events.LINKS_STORE: [results([claim("Q128910", "P170", "Q762"), claim("Q128910", "P710", "Q900030"),
                                      claim("Q128910", "P276", "Q244952")])],
        events.HUMANS_STORE: [allowed_rows(Q762=True, Q244952=False)],
        events.PEOPLE_STORE: [json.dumps(bodies["people-Q762"]).encode()],
        events.ENTITIES_STORE: [entity_body("Q762", "Q244952", "Q128910")]}, manifest_skipped=[])
    result = check_people.check(good)
    assert result["failures"] == [] and result["people"] == result["peopleWithDeathDate"] == 1
    assert result["barredValues"] == 1  # Q900030: a bare QID in item-links, nothing else
    assert check_people.main([str(good)]) == 0


@pytest.mark.parametrize("case", ["deprecated only", "somevalue", "novalue", "no P570"])
def test_the_archive_check_fails_a_person_record_without_a_p570_that_counts(tmp_path, case):
    from pipeline.fetch import check_people
    q = "Q900031"
    bad = archive_of(tmp_path, "bad", {events.PEOPLE_STORE: [results(person_rows(q, P570_CASES[case][0], case))]})
    assert check_people.check(bad)["failures"] == [f"{q}: person record without a P570 that counts"]
    assert check_people.main([str(bad)]) == 1


@pytest.mark.parametrize("case", ["deprecated only", "somevalue", "novalue"])
def test_the_archive_check_fails_a_linked_humans_row_with_a_rank_time_or_statement(tmp_path, case):
    """A shape 3 row: the rank, and for a deprecated date the time, of a human whose P570 does not count."""
    from pipeline.fetch import check_people
    q = "Q900032"
    bad = archive_of(tmp_path, "bad", {events.HUMANS_STORE: [results(human_rows_v3(q, P570_CASES[case][0]))]})
    assert check_people.check(bad)["failures"] == [f"{q}: linked-humans row with a rank, time or statement field"]


def test_the_archive_check_fails_a_record_of_a_value_that_may_not_be_fetched(tmp_path):
    from pipeline.fetch import check_people
    q = "Q900034"
    bad = archive_of(tmp_path, "bad", {
        events.LINKS_STORE: [results([claim("Q1", "P710", q), claim("Q1", "P17", "Q38")])],
        events.HUMANS_STORE: [allowed_rows(Q38=False)],
        events.PEOPLE_STORE: [results([death_row(q)])],
        events.ENTITIES_STORE: [entity_body("Q38", q)]})
    assert check_people.check(bad)["failures"] == [
        f"{q}: link value that may not be fetched, with a person record",
        f"{q}: link value that may not be fetched, with an entity record"]


def test_the_archive_check_fails_an_entity_record_of_an_unchecked_link_value(tmp_path):
    from pipeline.fetch import check_people
    skipped = [{"qid": "Q1", "property": "P710", "stage": events.HUMANS_STAGE, "reason": "timed out"}]
    links = results([claim("Q1", "P710", "Q900033"), claim("Q1", "P17", "Q38")])
    bad = archive_of(tmp_path, "bad", {events.LINKS_STORE: [links], events.HUMANS_STORE: [allowed_rows(Q38=False)],
                                       events.ENTITIES_STORE: [entity_body("Q1", "Q38", "Q900033")]}, skipped)
    result = check_people.check(bad)
    assert result["uncheckedValues"] == 1
    assert result["failures"] == ["Q900033: link value that may not be fetched, with an entity record",
                                  "Q900033: link value whose human check was skipped, with an entity record"]
    ok = archive_of(tmp_path, "ok", {events.LINKS_STORE: [links], events.HUMANS_STORE: [allowed_rows(Q38=False)],
                                     events.ENTITIES_STORE: [entity_body("Q1", "Q38")]}, skipped)
    assert check_people.check(ok)["failures"] == []


def test_the_archive_check_fails_a_shape_4_archive_without_linked_humans_rows(tmp_path):
    """An empty allowlist on a shape 4 archive is a failure, never the shape 2 rule (#49 re-review)."""
    from pipeline.fetch import check_people
    q = "Q900035"
    stores = {events.LINKS_STORE: [results([claim("Q1", "P710", q)])], events.ENTITIES_STORE: [entity_body("Q1", q)]}
    bad = archive_of(tmp_path, "bad", stores, manifest_skipped=[], query_shape=4)
    result = check_people.check(bad)
    assert result["failures"] == ["query shape 4 archive without linked-humans rows: the allowlist is empty",
                                  f"{q}: link value that may not be fetched, with an entity record"]
    assert result["barredValues"] == 1
    assert check_people.main([str(bad)]) == 1
    # An empty linked-humans store is the same as none.
    empty = archive_of(tmp_path, "empty", {**stores, events.HUMANS_STORE: [results([])]}, [], query_shape=4)
    assert check_people.check(empty)["failures"][0].endswith("the allowlist is empty")
    # A link to no human at all still needs the allowlist on shape 4.
    no_humans = archive_of(tmp_path, "no-humans", {events.ENTITIES_STORE: [entity_body("Q1")]}, [], query_shape=4)
    assert check_people.check(no_humans)["failures"] == [
        "query shape 4 archive without linked-humans rows: the allowlist is empty"]
    # A later shape keeps the rule.
    later = archive_of(tmp_path, "later", stores, manifest_skipped=[], query_shape=5)
    assert check_people.check(later)["failures"] == [
        "query shape 5 archive without linked-humans rows: the allowlist is empty",
        f"{q}: link value that may not be fetched, with an entity record"]


def test_the_archive_check_passes_a_shape_4_archive_with_its_allowlist(tmp_path):
    from pipeline.fetch import check_people
    good = archive_of(tmp_path, "good", {
        events.LINKS_STORE: [results([claim("Q1", "P710", "Q900036"), claim("Q1", "P17", "Q38")])],
        events.HUMANS_STORE: [allowed_rows(Q38=False)],
        events.ENTITIES_STORE: [entity_body("Q1", "Q38")]}, manifest_skipped=[], query_shape=4)
    result = check_people.check(good)
    assert result["failures"] == [] and result["barredValues"] == 1


def test_an_archive_without_a_query_shape_keeps_the_shape_2_rule(tmp_path):
    """Older archives carry no `queryShape`; with no linked-humans rows they are read by the shape 2 rule."""
    from pipeline.fetch import check_people
    old = archive_of(tmp_path, "old", {
        events.LINKS_STORE: [results([claim("Q1", "P710", "Q900037")])],
        events.ENTITIES_STORE: [entity_body("Q1", "Q900037")]}, manifest_skipped=[])
    result = check_people.check(old)
    assert result["failures"] == [] and result["barredValues"] == 0


# `mul` labels (design 3.10, issue #84): Wikidata's multilingual label is in the chain after `it` and `en`.

def test_a_mul_only_item_has_a_label_and_mul_is_requested():
    """Angola (Q916) as the refresh recorded it on 2026-12-10 (a polity body, all languages): no `it` or
    `en` label, an English-script `mul` one. It needs no fallback, and the cut keeps the `mul` label."""
    from pipeline.fetch import event_sample
    angola = json.loads((DATA / "wbgetentities-Q916.json").read_text(encoding="utf-8"))["entities"]["Q916"]
    assert not {"it", "en"} & set(angola["labels"]) and angola["labels"]["mul"]["value"] == "Angola"
    assert wikidata.LABEL_LANGUAGES[:3] == ("it", "en", "mul")
    assert not wikidata.needs_fallback(angola)
    assert "mul" in events.entity_params(["Q916"], events.ENTITY_PROPS, languages=True)["languages"].split("|")
    cut = event_sample.cut_entity(angola, None)
    assert cut["labels"]["mul"] == angola["labels"]["mul"] and set(cut["labels"]) <= set(wikidata.LABEL_LANGUAGES)
