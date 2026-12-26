"""NOAA redirects in `redirects.json` (issue #118; design 3.3, 3.5).

A NOAA row that `dedupe` merges into a Wikidata earthquake keeps its old link: `noaa-eq:<id>` redirects to
the event it merged into. The two-build test runs the real stage on the committed fixtures. Synthetic
records use `test:`-style placeholders or NOAA numbers that are not a claim about real rows.
"""

import dataclasses
import json
from pathlib import Path

import pytest

from pipeline import build, canonical, publish
from pipeline.events import read, region, stage
from pipeline.events import noaa as noaa_events
from pipeline.fetch.sources import FIXTURES, NOAA_ID, read_fixtures_lock
from pipeline.publish import budget
from pipeline.publish import guard, journeys, redirects
from pipeline.tests.test_publish_events import ids_in, outputs, write_eras

MEIO = "wd:Q4549898"  # AC-26: the 1498 Meio earthquake, which NOAA 7383 merges into


def staged_event(event_id: str, *locators: str) -> dict:
    """The fields `noaa_pairs` reads: the ID and the sources."""
    wd = [] if event_id.startswith("noaa-eq:") else [{"sourceId": "src:wikidata", "locator": event_id[3:].partition("#")[0]}]
    return {"id": event_id, "sources": wd + [{"sourceId": NOAA_ID, "locator": n} for n in locators]}


def run_build(stores: read.Stores, out: Path) -> tuple[list[dict], list[dict]]:
    """Stages the fixtures from `stores`, then publishes the redirect map into `out` as the build does.
    Returns `(staged events, published redirects)`."""
    clio, entity_ids = stage.cliopatria(FIXTURES)
    envelopes, _ = stage.build(stores, clio, entity_ids, region.load(FIXTURES), noaa_events.read_rows(FIXTURES))
    targets = set(entity_ids)
    for name in ("events", "places", "people"):
        targets |= {r["id"].partition("#")[0] for r in envelopes[name]["records"]}
    events = envelopes["events"]["records"]
    redirects.publish(FIXTURES, out, targets, events)
    return events, json.loads((out / redirects.PATH).read_text(encoding="utf-8"))["records"]


def test_a_noaa_row_shipped_alone_then_merged_keeps_its_link(tmp_path):
    """Build 1 lacks the Wikidata item, so NOAA 7383 has no candidate and ships alone as `noaa-eq:7383`.
    Build 2 is the full fixture stage: the row merges into `wd:Q4549898`. Build 2's map sends the old ID
    there, and every event ID of build 1 is a record of build 2 or resolves to one in one lookup."""
    stores = read.read_fixtures()
    qid = MEIO.removeprefix("wd:")
    alone = dataclasses.replace(stores, items={q: r for q, r in stores.items.items() if q != qid},
                                links={q: r for q, r in stores.links.items() if q != qid})
    first, first_map = run_build(alone, tmp_path / "build1")
    second, second_map = run_build(stores, tmp_path / "build2")

    first_ids = {e["id"] for e in first}
    assert "noaa-eq:7383" in first_ids and not any(i.startswith(MEIO) for i in first_ids)
    assert {"from": "noaa-eq:7383", "to": MEIO} not in first_map

    second_ids = {e["id"] for e in second}
    assert "noaa-eq:7383" not in second_ids and MEIO in second_ids
    assert {"from": "noaa-eq:7383", "to": MEIO} in second_map
    mapping = {r["from"]: r["to"] for r in second_map}
    assert all((i if i in second_ids else mapping.get(i)) in second_ids for i in first_ids)


def test_an_unmerged_row_gives_no_pair():
    """A row that ships alone (never merged, or no longer matching) is a record, not a redirect."""
    assert redirects.noaa_pairs([staged_event("noaa-eq:653", "653"), staged_event("wd:Q1")]) == []


def test_a_property_event_target_keeps_its_suffix():
    """The detail shard is keyed by the full event ID, so the pair points at `wd:Q1#P585`, not `wd:Q1`."""
    assert redirects.noaa_pairs([staged_event("wd:Q1#P585", "10")]) == [{"from": "noaa-eq:10", "to": "wd:Q1#P585"}]


def test_wikidata_and_noaa_pairs_publish_together(tmp_path):
    raw = tmp_path / "raw"
    canonical.write(raw / redirects.SOURCE / "a.json", {"entities": {"Q4": {"id": "Q2", "redirects": {"from": "Q4", "to": "Q2"}}}})
    counts = redirects.publish(raw, tmp_path / "out", {"wd:Q2", "wd:Q3"}, [staged_event("wd:Q2"), staged_event("wd:Q3", "10")])
    assert counts["redirects"] == 2 and counts["noaa"] == 1 and counts["notes"] == 1
    doc = json.loads((tmp_path / "out" / redirects.PATH).read_text(encoding="utf-8"))
    assert doc["records"] == [{"from": "wd:Q4", "to": "wd:Q2"}, {"from": "noaa-eq:10", "to": "wd:Q3"}]
    assert redirects.report_line(counts).endswith("; 1 from NOAA merges")


@pytest.mark.parametrize("events, problem", [
    ([staged_event("wd:Q1", "10"), staged_event("wd:Q2", "10")], "1 NOAA IDs merged into two events"),
    ([staged_event("wd:Q1", "10", "11")], "1 merged events with two NOAA sources"),
    ([staged_event("wd:Q1", "x1")], "1 NOAA locators that are not a row number"),
    ([staged_event("wd:Q1", "10"), staged_event("noaa-eq:10", "10")], "1 NOAA IDs both merged and staged alone"),
], ids=["collision", "two-sources", "bad-locator", "merged-and-alone"])
def test_a_broken_noaa_merge_fails_the_build_with_a_count(events, problem):
    with pytest.raises(redirects.RedirectError, match=f"^redirects.json: {problem}$") as e:
        redirects.noaa_pairs(events)
    assert "Q1" not in str(e.value) and "noaa-eq" not in str(e.value)  # counts only, never an ID


def test_a_noaa_target_that_is_also_a_source_fails_as_a_chain(tmp_path):
    """No real build makes one, because a Wikidata pair whose source is staged is dropped; `document` still
    guards the joined map."""
    with pytest.raises(redirects.RedirectError, match="redirect-chain 1"):
        redirects.document([{"from": "wd:Q1", "to": "wd:Q2"}, *redirects.noaa_pairs([staged_event("wd:Q1", "10")])])


# --- #190: a pair whose target the events cap did not publish -------------------------------------


def write_map(out: Path, pairs: list[tuple[str, str]]) -> None:
    canonical.write(out / redirects.PATH, redirects.document([{"from": a, "to": b} for a, b in pairs]))


def test_a_target_is_published_by_its_exact_id_or_its_item():
    ids = {"wd:Q1#P585", "wd:Q2", "wd:Q3#P580"}
    items = {i.partition("#")[0] for i in ids}
    published = lambda t: redirects.target_published(t, ids, items)  # noqa: E731
    assert published("wd:Q2") and published("wd:Q1#P585")
    # A bare target serves two links: `sel=wd:Q9` asks for `wd:Q3` and `sel=wd:Q9#P580` asks for `wd:Q3#P580`
    # (`resolveItemId` keeps the suffix). When only `wd:Q3#P580` is published, the second link works, so the
    # pair stays; pruning it would break a link that works today.
    assert published("wd:Q3")
    assert not published("wd:Q1#P580")  # a suffixed target must be that exact record
    assert not published("wd:Q9") and not published("wd:Q2#P585")


def test_prune_drops_the_pairs_whose_target_is_not_published(tmp_path):
    write_map(tmp_path, [("noaa-eq:1", "wd:Q1"), ("noaa-eq:2", "wd:Q2"), ("wd:Q4", "wd:Q3#P585")])
    assert redirects.prune(tmp_path, {"wd:Q1", "wd:Q3#P585"}) == 1
    doc = json.loads((tmp_path / redirects.PATH).read_text(encoding="utf-8"))
    assert {(r["from"], r["to"]) for r in doc["records"]} == {("noaa-eq:1", "wd:Q1"), ("wd:Q4", "wd:Q3#P585")}


def test_prune_leaves_a_map_with_no_dropped_pair_byte_identical(tmp_path):
    write_map(tmp_path, [("noaa-eq:1", "wd:Q1"), ("noaa-eq:2", "wd:Q2")])
    before = (tmp_path / redirects.PATH).read_bytes()
    assert redirects.prune(tmp_path, {"wd:Q1", "wd:Q2"}) == 0
    assert (tmp_path / redirects.PATH).read_bytes() == before


def test_the_report_line_counts_the_pairs_pruned_after_the_cap():
    counts = {"redirects": 76, "notes": 0, "collapsed": 0, "cycles": 0, "sourceIsRecord": 0, "targetNotRecord": 0,
              "targetNotPublished": 36, "noaa": 112}
    line = redirects.report_line(counts)
    assert "0 whose target is not staged and 36 whose target is not published; 112 from NOAA merges" in line


def test_a_bare_target_with_only_its_property_record_published_keeps_the_pair_for_the_suffixed_link(tmp_path):
    """`wd:Q9 -> wd:Q3`, and only `wd:Q3#P580` is published. The link `wd:Q9#P580` resolves to `wd:Q3#P580`, which
    exists; the link `wd:Q9` resolves to `wd:Q3`, which does not (the app shows the unknown-ID note, as it would
    with no pair). Pruning the pair would break the first link, so `prune` keeps it."""
    write_map(tmp_path, [("wd:Q9", "wd:Q3"), ("noaa-eq:1", "wd:Q4#P585")])
    assert redirects.prune(tmp_path, {"wd:Q3#P580", "wd:Q4#P580"}) == 1
    doc = json.loads((tmp_path / redirects.PATH).read_text(encoding="utf-8"))
    assert doc["records"] == [{"from": "wd:Q9", "to": "wd:Q3"}]  # `wd:Q4#P585` is not published: pruned


def test_pruning_every_pair_leaves_a_valid_empty_map(tmp_path):
    """The file is still written, as `{records: []}`: `loadRedirects` reads it on every `sel` link."""
    write_map(tmp_path, [("noaa-eq:1", "wd:Q1"), ("noaa-eq:2", "wd:Q2")])
    assert redirects.prune(tmp_path, set()) == 2
    doc = json.loads((tmp_path / redirects.PATH).read_text(encoding="utf-8"))
    assert doc == {"kind": "Redirect", "records": [], "schemaVersion": 1}
    assert redirects.document([]) == doc
    guard_ok = guard.published_ids  # noqa: F841 - the guard reads the shards; an empty map has nothing to check
    assert redirects.prune(tmp_path, set()) == 0


def small_cap_stage(tmp_path):
    """The fixture stage published twice into one folder each: with the real cap and with a cap that drops
    events. Returns `(small output, ids the cap dropped)`."""
    folder = tmp_path / "stage" / "wikidata"
    stage.run(FIXTURES, folder)
    big, small = tmp_path / "big", tmp_path / "small"
    for out, cap in ((big, None), (small, 1_000_000)):
        write_eras(out)
        publish.run(folder, out, events_cap=cap)
    dropped = ids_in(big) - ids_in(small)
    assert dropped, "the small cap must drop at least one event"
    return small, dropped


def test_a_redirect_to_an_event_the_cap_dropped_is_pruned_and_the_guard_catches_it(tmp_path):
    """A NOAA merge into an event that the events cap drops (it is published under the real cap, not under the
    small one) must not ship a redirect; a merge into a kept event must (#190)."""
    out, dropped_ids = small_cap_stage(tmp_path)
    dropped = sorted(i for i in dropped_ids if "#" not in i)[0]
    kept = next(i for i in sorted(ids_in(out)) if "#" not in i and i.startswith("wd:"))
    write_map(out, [("noaa-eq:900001", dropped), ("noaa-eq:900002", kept)])
    with pytest.raises(guard.GuardError, match=r"^redirects.json: 1 of 2 redirects point at a record that is not published$") as e:
        guard.check_redirects(out)
    assert dropped not in str(e.value) and kept not in str(e.value)  # counts only, never an ID
    assert redirects.prune(out, guard.published_ids(out)) == 1
    assert json.loads((out / redirects.PATH).read_text(encoding="utf-8"))["records"] == [{"from": "noaa-eq:900002", "to": kept}]
    guard.check_redirects(out)


def test_the_build_prunes_after_the_selection_so_only_redirects_json_differs(tmp_path, monkeypatch):
    """#190: `prune` runs after `publish.run`. The events cap reads the size of the files written so far,
    `redirects.json` included, so a prune before the selection would change the cap and the events. Two real
    builds under a cap that drops events, one with `prune` and one with it replaced by a no-op, publish the same
    bytes in every file except `redirects.json`, whose pruned map is a strict subset. The guard is replaced too in
    the second build, because it fails a build that kept a redirect to an unpublished record."""
    monkeypatch.setattr(budget, "events_cap", lambda other_bytes: 1_000_000)
    # A cap this small may drop an event the fixture journey cites, which fails the build: publish no journey here.
    (tmp_path / "journeys").mkdir()
    monkeypatch.setattr(journeys, "journeys_dir", lambda snapshot: tmp_path / "journeys")
    # The fixtures' three NOAA merges point at protected events the cap keeps, so add a pair to every staged
    # Wikidata event: the cap drops some of those targets, and the pruned build must lose exactly their pairs.
    real_pairs = redirects.noaa_pairs
    monkeypatch.setattr(redirects, "noaa_pairs", lambda events: real_pairs(events) + [
        {"from": f"noaa-eq:9{i:05d}", "to": e["id"]} for i, e in enumerate(events) if e["id"].startswith("wd:")])
    pruned = build.build(read_fixtures_lock(), FIXTURES, tmp_path / "pruned", tmp_path / "stage1")
    with monkeypatch.context() as m:
        m.setattr(redirects, "prune", lambda out, ids: 0)
        m.setattr(guard, "check_redirects", lambda folder: None)  # the tripwire would fail the unpruned build
        unpruned = build.build(read_fixtures_lock(), FIXTURES, tmp_path / "unpruned", tmp_path / "stage2")
    assert pruned == unpruned
    a, b = outputs(tmp_path / "pruned"), outputs(tmp_path / "unpruned")
    assert {p for p in a if a[p] != b[p]} == {redirects.PATH}
    kept = {(r["from"], r["to"]) for r in json.loads(a[redirects.PATH])["records"]}
    full = {(r["from"], r["to"]) for r in json.loads(b[redirects.PATH])["records"]}
    assert kept < full  # a strict subset: the cap dropped at least one merge target
    guard.check_redirects(tmp_path / "pruned")
