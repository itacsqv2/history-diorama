"""NOAA redirects in `redirects.json` (issue #118; design 3.3, 3.5).

A NOAA row that `dedupe` merges into a Wikidata earthquake keeps its old link: `noaa-eq:<id>` redirects to
the event it merged into. The two-build test runs the real stage on the committed fixtures. Synthetic
records use `test:`-style placeholders or NOAA numbers that are not a claim about real rows.
"""

import dataclasses
import json
from pathlib import Path

import pytest

from pipeline import canonical, publish
from pipeline.events import read, region, stage
from pipeline.events import noaa as noaa_events
from pipeline.fetch.sources import FIXTURES, NOAA_ID
from pipeline.publish import guard, redirects
from pipeline.tests.test_publish_events import ids_in, write_eras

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
    assert published("wd:Q3")  # an item-level target holds when a property record of the item is published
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


def test_a_redirect_to_an_event_the_cap_dropped_is_pruned_and_the_guard_catches_it(tmp_path):
    """Over a small events cap the selection drops events. A NOAA merge into a dropped event must not ship a
    redirect; a merge into a kept event must (#190)."""
    folder = tmp_path / "stage" / "wikidata"
    stage.run(FIXTURES, folder)
    out = tmp_path / "out"
    write_eras(out)
    events = publish.read_records(folder / "events.json")
    publish.run(folder, out, events_cap=1_000_000)
    kept_ids = ids_in(out)
    dropped = next(e["id"] for e in events if e["id"] not in kept_ids and "#" not in e["id"])
    kept = next(i for i in sorted(kept_ids) if "#" not in i and i.startswith("wd:"))
    write_map(out, [("noaa-eq:900001", dropped), ("noaa-eq:900002", kept)])
    with pytest.raises(guard.GuardError, match=r"^redirects.json: 1 of 2 redirects point at a record that is not published$") as e:
        guard.check_redirects(out)
    assert dropped not in str(e.value) and kept not in str(e.value)  # counts only, never an ID
    assert redirects.prune(out, guard.published_ids(out)) == 1
    assert json.loads((out / redirects.PATH).read_text(encoding="utf-8"))["records"] == [{"from": "noaa-eq:900002", "to": kept}]
    guard.check_redirects(out)
