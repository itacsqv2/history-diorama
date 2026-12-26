"""The review file (#152, design 3.3, PRD-TRU-04): `pipeline/review.py` and its use by the stage and the build.

The unit tests use synthetic events with `test:` IDs; no person reviewed them, and their digests are test
values. The stage and build tests run on the committed fixtures with temporary review files, because the
shipped files are empty: only the owner adds real reviews.
"""

import json
import re
from pathlib import Path

import pytest

from pipeline import atomic, build, review
from pipeline.events import stage
from pipeline.fetch import events as fetch_events
from pipeline.fetch.sources import FIXTURES, read_fixtures_lock
from pipeline.publish import guard
from pipeline.tests.test_credits import load_inventory, uncovered_data_files

ID_TEXT = re.compile(r"wd:|noaa-eq:|cliopatria:|test:|Q[0-9]")
SANDBOX = "Q4115189"  # the Wikidata sandbox item: a placeholder barred value, passed in the barred set
# The same placeholder in other spellings a URL can carry: lower case, percent-encoded `Q`, encoded twice.
SPELLINGS = ["q4115189", "%514115189", "%25514115189"]
ITALIAN_WARS = "wd:Q273348"  # AC-23, unreviewed in the fixture stage
MEIO = "wd:Q4549898"  # AC-26, cross-checked against NOAA 7383 in the fixture stage


def assert_no_id(message: str) -> None:
    """The #118 rule, for decision B6: an error names counts and positions, never a record ID."""
    assert not ID_TEXT.search(message), message


def event(event_id: str, verification: str = "unreviewed", start: float = 1500) -> dict:
    return {"id": event_id, "interval": {"start": start, "end": start + 1}, "precisionYears": 1,
            "geometry": {"type": "Point", "coordinates": [9.17, 45.47]}, "verification": verification}


def entry(ev: dict, **changes) -> dict:
    return {"id": ev["id"], "date": "2026-12-14", "basis": "https://example.org/review-basis", "role": "owner",
            "digest": review.digest(ev)} | changes


def write_file(path: Path, records: list[dict]) -> Path:
    path.write_bytes(review.canonical_bytes(records))
    return path


# The format


def test_the_shipped_files_are_empty_and_valid():
    assert review.read(review.PATH) == []
    assert review.read(review.FIXTURES_PATH) == []
    assert review.PATH.read_bytes() == review.FIXTURES_PATH.read_bytes() == review.canonical_bytes([])


def test_a_missing_file_fails(tmp_path):
    with pytest.raises(review.ReviewError, match="missing") as e:
        review.read(tmp_path / "reviewed.json")
    assert_no_id(str(e.value))


def test_an_empty_list_passes(tmp_path):
    assert review.read(write_file(tmp_path / "reviewed.json", [])) == []


def test_records_are_one_per_line_in_id_order(tmp_path):
    a, b = event("test:a"), event("test:b")
    data = review.canonical_bytes([entry(a), entry(b)])
    assert data.decode().count("\n") == 4  # opening, two records, closing
    assert review.check(data) == [entry(a), entry(b)]


@pytest.mark.parametrize("change, kind", [
    ({"reviewer": "someone"}, "schema"),  # no name field, nor any other extra key
    ({"basis": "http://example.org/review-basis"}, "url-not-https"),
    ({"role": "historian"}, "schema"),
    ({"digest": "XYZ"}, "schema"),
    ({"date": "14/12/2026"}, "schema"),
    ({"id": "not an id"}, "schema"),
])
def test_a_schema_error_fails_with_its_kind_and_position(change, kind):
    good, bad = event("test:a"), event("test:b")
    data = review.canonical_bytes([entry(good), entry(bad, **change)])
    with pytest.raises(review.ReviewError, match=rf"kinds {kind} at positions 1") as e:
        review.check(data)
    assert_no_id(str(e.value))


def test_a_date_that_is_no_calendar_day_fails():
    data = review.canonical_bytes([entry(event("test:a"), date="2026-02-30")])
    with pytest.raises(review.ReviewError, match="not a calendar day \\(positions 0\\)") as e:
        review.check(data)
    assert_no_id(str(e.value))


def test_records_out_of_order_or_repeated_fail():
    a, b = event("test:a"), event("test:b")
    with pytest.raises(review.ReviewError, match="1 review entries are out of ID order \\(positions 1\\)") as e:
        review.check(review.canonical_bytes([entry(b), entry(a)]))
    assert_no_id(str(e.value))
    with pytest.raises(review.ReviewError, match="duplicate-id at positions 1") as e:
        review.check(review.canonical_bytes([entry(a), entry(a)]))
    assert_no_id(str(e.value))


def test_wikidata_ids_sort_by_number():
    nine, ten = event("wd:Q9"), event("wd:Q10")
    assert review.check(review.canonical_bytes([entry(nine), entry(ten)]))
    with pytest.raises(review.ReviewError, match="out of ID order"):
        review.check(review.canonical_bytes([entry(ten), entry(nine)]))


def test_a_file_not_in_canonical_form_fails():
    a = event("test:a")
    pretty = json.dumps(review.document([entry(a)]), indent=2).encode()
    with pytest.raises(review.ReviewError, match="canonical form") as e:
        review.check(pretty)
    assert_no_id(str(e.value))


def test_other_envelopes_and_broken_json_fail():
    with pytest.raises(review.ReviewError, match="not a ReviewEntry envelope"):
        review.check(b'{"kind":"Redirect","records":[],"schemaVersion":1}\n')
    with pytest.raises(review.ReviewError, match="not UTF-8 JSON"):
        review.check(b'{"kind":')


@pytest.mark.parametrize("where", ["id", "basis"])
def test_a_barred_value_fails_with_the_count_only(where):
    ev = event(f"wd:{SANDBOX}") if where == "id" else event("test:a")
    rec = entry(ev) if where == "id" else entry(ev, basis=f"https://example.org/{SANDBOX}")
    with pytest.raises(review.ReviewError, match="holds 1 link values without a linked-humans row") as e:
        review.check(review.canonical_bytes([rec]), {SANDBOX})
    assert_no_id(str(e.value))
    assert "position" not in str(e.value)


@pytest.mark.parametrize("spelling", SPELLINGS)
def test_a_barred_value_in_another_spelling_fails_too(spelling):
    rec = entry(event("test:a"), basis=f"https://example.org/wiki/{spelling}")
    with pytest.raises(review.ReviewError, match="holds 1 link values without a linked-humans row") as e:
        review.check(review.canonical_bytes([rec]), {SANDBOX})
    assert_no_id(str(e.value))


WIKIDATA_HOSTS = ["wikidata.org", "www.wikidata.org", "m.wikidata.org", "WikiData.org", "M.WIKIDATA.ORG",
                  "www.wikidata.org.", "wikidata.org."]  # a trailing dot names the same host
LOOKALIKE_HOSTS = ["notwikidata.org", "wikidata.org.example.com", "wikidata.org-mirror.example.com"]


@pytest.mark.parametrize("host", WIKIDATA_HOSTS)
def test_a_basis_on_wikidata_fails(host):
    data = review.canonical_bytes([entry(event("test:a"), basis=f"https://{host}/wiki/Special:Search")])
    with pytest.raises(review.ReviewError, match=r"1 review entries cite a Wikidata page as their basis \(positions 0\)") as e:
        review.check(data)
    assert_no_id(str(e.value))


@pytest.mark.parametrize("host", LOOKALIKE_HOSTS)
def test_a_lookalike_host_is_another_site(host):
    """The host check matches the parsed host name, not a substring: a lookalike is a separate site, allowed
    like any other, and its QIDs still go through the barred scan."""
    assert review.check(review.canonical_bytes([entry(event("test:a"), basis=f"https://{host}/page")]))
    with pytest.raises(review.ReviewError, match="holds 1 link values"):
        review.check(review.canonical_bytes([entry(event("test:a"), basis=f"https://{host}/{SANDBOX}")]), {SANDBOX})


def encoded(text: str, depth: int) -> str:
    """`text` with its `Q` percent-encoded once, then the `%` encoded `depth - 1` more times."""
    out = text.replace("Q", "%51", 1)
    for _ in range(depth - 1):
        out = out.replace("%", "%25")
    return out


def test_a_barred_value_encoded_seven_deep_is_found():
    basis = f"https://example.org/wiki/{encoded(SANDBOX, 7)}"
    assert "%25252525252551" in basis
    with pytest.raises(review.ReviewError, match="holds 1 link values") as e:
        review.check(review.canonical_bytes([entry(event("test:a"), basis=basis)]), {SANDBOX})
    assert_no_id(str(e.value))


def test_text_encoded_past_the_cap_is_refused_without_echo():
    basis = f"https://example.org/wiki/{encoded(SANDBOX, review.DECODE_ROUNDS + 2)}"
    with pytest.raises(review.ReviewError, match="cannot be checked for QIDs") as e:
        review.check(review.canonical_bytes([entry(event("test:a"), basis=basis)]), {SANDBOX})
    assert_no_id(str(e.value))
    assert "%" not in str(e.value)


def test_a_failed_write_leaves_no_temporary_file_and_the_old_file(tmp_path, monkeypatch):
    file = write_file(tmp_path / "reviewed.json", [])
    before = file.read_bytes()

    def fail(src, dest):
        raise PermissionError("held")
    monkeypatch.setattr(atomic, "replace", fail)
    with pytest.raises(PermissionError):
        review.write(file, [entry(event("test:a"))])
    assert file.read_bytes() == before
    assert sorted(p.name for p in tmp_path.iterdir()) == ["reviewed.json"]


def test_a_published_review_file_fails_the_guard_and_the_credits_check(tmp_path):
    (tmp_path / "review").mkdir()
    write_file(tmp_path / "review" / "reviewed.json", [])
    with pytest.raises(guard.GuardError, match="1 files hold a kind that is never published: review/reviewed.json"):
        guard.check_unpublished(tmp_path)
    assert uncovered_data_files(["review/reviewed.json"], load_inventory()) == ["review/reviewed.json"]


def test_the_guard_passes_published_kinds(tmp_path):
    (tmp_path / "redirects.json").write_text('{"kind":"Redirect","records":[],"schemaVersion":1}', encoding="utf-8")
    guard.check_unpublished(tmp_path)


# Applying it


def test_a_review_sets_reviewed_over_unreviewed_and_cross_checked_and_nothing_else():
    plain, checked, other = event("test:a"), event("test:b", "cross-checked"), event("test:c")
    out, counts = review.apply([plain, checked, other], [entry(plain), entry(checked)])
    assert [e["verification"] for e in out] == ["reviewed", "reviewed", "unreviewed"]
    assert [{k: v for k, v in e.items() if k != "verification"} for e in out] == [
        {k: v for k, v in e.items() if k != "verification"} for e in (plain, checked, other)]
    assert out[2] is other
    assert counts == {"entries": 2, "applied": 2, "stale": 0}


def test_no_entries_change_nothing():
    events = [event("test:a"), event("test:b", "cross-checked")]
    assert review.apply(events, []) == (events, {"entries": 0, "applied": 0, "stale": 0})


def test_an_unknown_id_fails_with_count_and_positions():
    known = event("test:a")
    entries = [entry(known), entry(event("test:gone")), entry(event("wd:Q1#P571"))]
    with pytest.raises(review.ReviewError, match=r"^2 review entries name no staged event \(positions 1, 2\)$") as e:
        review.apply([known, event("wd:Q1")], entries)
    assert_no_id(str(e.value))


def test_positions_stop_after_five():
    entries = [entry(event(f"test:gone-{i}")) for i in range(7)]
    with pytest.raises(review.ReviewError, match=r"7 review entries name no staged event \(positions 0, 1, 2, 3, 4, \.\.\.\)"):
        review.apply([], entries)


def test_a_disputed_event_fails():
    disputed = event("test:a", "disputed")
    with pytest.raises(review.ReviewError, match=r"1 review entries name a disputed event.*\(positions 0\)") as e:
        review.apply([disputed], [entry(disputed)])
    assert_no_id(str(e.value))


@pytest.mark.parametrize("verification", ["unreviewed", "cross-checked"])
@pytest.mark.parametrize("moved", [
    {"interval": {"start": 1501, "end": 1502}},
    {"precisionYears": 10},
    {"geometry": {"type": "Point", "coordinates": [9.18, 45.47]}},
])
def test_a_stale_digest_demotes_and_counts_and_never_fails(verification, moved):
    then = event("test:a", verification)
    now = then | moved
    out, counts = review.apply([now], [entry(then)])
    assert out == [now]
    assert counts == {"entries": 1, "applied": 0, "stale": 1}
    assert "1 stale" in review.report_line(counts)


def test_a_title_edit_keeps_the_review():
    then = event("test:a")
    out, counts = review.apply([then | {"title": {"en": "Renamed (fixture)"}}], [entry(then)])
    assert out[0]["verification"] == "reviewed" and counts["stale"] == 0


# The command line


@pytest.fixture
def staged(tmp_path) -> Path:
    path = tmp_path / "events.json"
    events = [event("wd:Q2"), event("wd:Q10#P571", "cross-checked"), event("test:d", "disputed")]
    path.write_text(json.dumps({"schemaVersion": 1, "kind": "HistoricalEvent", "records": events}), encoding="utf-8")
    return path


def cli(file: Path, *args: str) -> int:
    return review.main(["--file", str(file), *args])


def test_add_inserts_in_order_replaces_and_remove_deletes(tmp_path, staged, capsys):
    file = write_file(tmp_path / "reviewed.json", [])
    basis = "https://example.org/book#p12"
    assert cli(file, "add", "wd:Q10#P571", "--basis", basis, "--role", "editor", "--date", "2026-12-14",
               "--events", str(staged)) == 0
    assert cli(file, "add", "wd:Q2", "--basis", f"https://example.org/Q2", "--role", "owner", "--date", "2026-12-14",
               "--events", str(staged)) == 0
    records = review.read(file)
    assert [r["id"] for r in records] == ["wd:Q2", "wd:Q10#P571"]
    assert records[1] == {"id": "wd:Q10#P571", "date": "2026-12-14", "basis": basis, "role": "editor",
                          "digest": review.digest(event("wd:Q10#P571", "cross-checked"))}
    assert cli(file, "add", "wd:Q2", "--basis", basis, "--role", "subject-expert", "--date", "2026-12-15",
               "--events", str(staged)) == 0
    records = review.read(file)
    assert len(records) == 2 and records[0]["role"] == "subject-expert" and records[0]["date"] == "2026-12-15"
    assert cli(file, "remove", "wd:Q2") == 0
    assert [r["id"] for r in review.read(file)] == ["wd:Q10#P571"]
    assert "the file holds 1 entries" in capsys.readouterr().out


@pytest.mark.parametrize("args, message", [
    (["test:unknown", "--basis", "https://example.org/x", "--role", "owner"], "not a staged event"),
    (["test:d", "--basis", "https://example.org/x", "--role", "owner"], "disputed"),
    (["wd:Q2", "--basis", f"https://example.org/{SANDBOX}", "--role", "owner"], "1 QIDs other than the event's own"),
    (["wd:Q2", "--basis", "http://example.org/x", "--role", "owner"], "https"),
    (["wd:Q2", "--basis", "https://example.org/x", "--role", "owner", "--date", "2026-13-01"], "calendar day"),
    *[(["wd:Q2", "--basis", f"https://{h}/wiki/Q2", "--role", "owner"], "Wikidata page") for h in WIKIDATA_HOSTS],
    *[(["wd:Q2", "--basis", f"https://example.org/wiki/{s}", "--role", "owner"], "1 QIDs other than the event's own")
      for s in SPELLINGS],
    (["wd:Q2", "--basis", f"https://example.org/wiki/{encoded(SANDBOX, 7)}", "--role", "owner"],
     "1 QIDs other than the event's own"),
    (["wd:Q2", "--basis", f"https://example.org/wiki/{encoded(SANDBOX, 22)}", "--role", "owner"],
     "cannot be checked for QIDs"),
])
def test_add_refuses_and_leaves_the_file_alone(tmp_path, staged, capsys, args, message):
    file = write_file(tmp_path / "reviewed.json", [])
    before = file.read_bytes()
    assert cli(file, "add", *args, "--events", str(staged)) == 1
    err = capsys.readouterr().err
    assert message in err
    assert_no_id(err)
    assert file.read_bytes() == before


@pytest.mark.parametrize("host", LOOKALIKE_HOSTS)
def test_add_accepts_a_lookalike_host(tmp_path, staged, host):
    file = write_file(tmp_path / "reviewed.json", [])
    assert cli(file, "add", "wd:Q2", "--basis", f"https://{host}/page", "--role", "owner", "--events", str(staged)) == 0
    assert review.read(file)[0]["basis"] == f"https://{host}/page"


def test_the_basis_help_gives_the_rule_and_its_reason(capsys):
    with pytest.raises(SystemExit):
        review.main(["add", "--help"])
    out = " ".join(capsys.readouterr().out.split())
    assert "independent of the event's own" in out and "*.wikidata.org host is refused" in out


def test_add_refuses_a_role_outside_the_list(tmp_path, staged, capsys):
    file = write_file(tmp_path / "reviewed.json", [])
    with pytest.raises(SystemExit) as e:
        cli(file, "add", "wd:Q2", "--basis", "https://example.org/x", "--role", "historian", "--events", str(staged))
    assert e.value.code == 2 and "invalid choice" in capsys.readouterr().err
    assert review.read(file) == []


def test_the_own_qid_in_any_spelling_is_allowed(tmp_path, staged):
    file = write_file(tmp_path / "reviewed.json", [])
    assert cli(file, "add", "wd:Q2", "--basis", "https://example.org/wiki/q2", "--role", "owner",
               "--events", str(staged)) == 0


@pytest.mark.parametrize("report", [None, {"snapshot": False}, {"other": 1}])
def test_add_without_events_refuses_a_stage_not_from_a_snapshot(tmp_path, staged, monkeypatch, capsys, report):
    monkeypatch.setattr(review, "STAGE_EVENTS", staged)
    if report is not None:
        (staged.parent / "report.json").write_text(json.dumps(report), encoding="utf-8")
    file = write_file(tmp_path / "reviewed.json", [])
    assert cli(file, "add", "wd:Q2", "--basis", "https://example.org/x", "--role", "owner") == 1
    err = capsys.readouterr().err
    assert "not from a snapshot" in err
    assert_no_id(err)
    assert review.read(file) == []


def test_add_without_events_reads_a_snapshot_stage(tmp_path, staged, monkeypatch):
    monkeypatch.setattr(review, "STAGE_EVENTS", staged)
    (staged.parent / "report.json").write_text(json.dumps({"snapshot": True}), encoding="utf-8")
    file = write_file(tmp_path / "reviewed.json", [])
    assert cli(file, "add", "wd:Q2", "--basis", "https://example.org/x", "--role", "owner") == 0
    assert [r["id"] for r in review.read(file)] == ["wd:Q2"]


def test_add_and_remove_need_the_file(tmp_path, staged, capsys):
    missing = tmp_path / "reviewed.json"
    assert cli(missing, "add", "wd:Q2", "--basis", "https://example.org/x", "--role", "owner", "--events", str(staged)) == 1
    assert cli(missing, "remove", "wd:Q2") == 1
    assert "missing" in capsys.readouterr().err
    assert not missing.exists()


def test_remove_of_an_absent_entry_fails(tmp_path, capsys):
    file = write_file(tmp_path / "reviewed.json", [])
    assert cli(file, "remove", "wd:Q2") == 1
    err = capsys.readouterr().err
    assert "no entry" in err
    assert_no_id(err)


# The stage and the build, on the committed fixtures


@pytest.fixture(scope="module")
def plain_stage(tmp_path_factory) -> tuple[Path, dict]:
    """The fixture stage with no review: `(folder, report)`."""
    out = tmp_path_factory.mktemp("stage-plain") / "wikidata"
    return out, stage.run(FIXTURES, out)[0]


def staged_events(folder: Path) -> dict[str, dict]:
    return {e["id"]: e for e in json.loads((folder / "events.json").read_text(encoding="utf-8"))["records"]}


def test_the_stage_applies_reviews_and_counts_stale_ones(plain_stage, tmp_path):
    folder, _ = plain_stage
    before = staged_events(folder)
    assert before[ITALIAN_WARS]["verification"] == "unreviewed" and before[MEIO]["verification"] == "cross-checked"
    stale_id = next(i for i in sorted(before) if before[i]["verification"] == "unreviewed" and i != ITALIAN_WARS)
    entries = sorted([entry(before[ITALIAN_WARS]), entry(before[MEIO]), entry(before[stale_id], digest="0" * 16)],
                     key=lambda r: review.id_key(r["id"]))
    out = tmp_path / "wikidata"
    rep, _ = stage.run(FIXTURES, out, write_file(tmp_path / "reviewed.json", entries))
    after = staged_events(out)
    assert after[ITALIAN_WARS]["verification"] == after[MEIO]["verification"] == "reviewed"
    assert after[stale_id]["verification"] == "unreviewed"
    assert rep["review"] == {"entries": 3, "applied": 2, "stale": 1}
    changed = {i for i in before if before[i] != after[i]}
    assert changed == {ITALIAN_WARS, MEIO}
    for name in ("places.json", "people.json", "relationships.json"):
        assert (out / name).read_bytes() == (folder / name).read_bytes()


def test_the_stage_with_reviews_is_deterministic(plain_stage, tmp_path):
    folder, plain_report = plain_stage
    assert plain_report["snapshot"] is False
    before = staged_events(folder)
    stale_id = next(i for i in sorted(before) if before[i]["verification"] == "unreviewed" and i != ITALIAN_WARS)
    entries = sorted([entry(before[ITALIAN_WARS]), entry(before[MEIO]), entry(before[stale_id], digest="0" * 16)],
                     key=lambda r: review.id_key(r["id"]))
    file = write_file(tmp_path / "reviewed.json", entries)
    one, two = tmp_path / "one" / "wikidata", tmp_path / "two" / "wikidata"
    stage.run(FIXTURES, one, file)
    stage.run(FIXTURES, two, file)
    for name in ("events.json", "report.json"):
        assert (one / name).read_bytes() == (two / name).read_bytes()


def test_the_stage_with_the_shipped_empty_file_writes_the_same_bytes(plain_stage, tmp_path):
    folder, plain_report = plain_stage
    out = tmp_path / "wikidata"
    rep, _ = stage.run(FIXTURES, out, review.FIXTURES_PATH)
    assert rep == plain_report and rep["review"] == {"entries": 0, "applied": 0, "stale": 0}
    for name in ("events.json", "places.json", "people.json", "relationships.json", "report.json", "selection.json"):
        assert (out / name).read_bytes() == (folder / name).read_bytes()


@pytest.mark.parametrize("case", ["unknown", "disputed", "missing"])
def test_the_stage_fails_and_keeps_the_previous_output(plain_stage, tmp_path, monkeypatch, case):
    folder, _ = plain_stage
    events = staged_events(folder)
    file = tmp_path / "reviewed.json"
    if case == "unknown":
        write_file(file, [entry(event("noaa-eq:7383"))])  # merged into Meio, so never staged on its own
    elif case == "disputed":
        write_file(file, [entry(events[ITALIAN_WARS])])
        apply = review.apply
        monkeypatch.setattr(review, "apply", lambda evs, entries: apply(
            [e | {"verification": "disputed"} if e["id"] == ITALIAN_WARS else e for e in evs], entries))
    out = tmp_path / "wikidata"
    with pytest.raises(review.ReviewError) as e:
        stage.run(FIXTURES, out, file)
    assert_no_id(str(e.value))
    assert not out.exists()


def all_records(out: Path, event_id: str) -> list[tuple[str, dict]]:
    """Every copy of `event_id` in the published chunks and detail shards."""
    found = []
    for path in sorted((out / "events").glob("*.json")) + sorted((out / "details").glob("*.json")):
        for r in json.loads(path.read_text(encoding="utf-8"))["records"]:
            if r.get("id") == event_id:
                found.append((path.relative_to(out).as_posix(), r.get("record", r)))
    return found


def test_the_build_publishes_reviewed_and_changes_nothing_else(stub_tiles, tmp_path, capsys):
    plain = tmp_path / "plain"
    build.build(read_fixtures_lock(), FIXTURES, plain, tmp_path / "stage-plain")
    assert "review: 0 entries, 0 applied, 0 stale" in capsys.readouterr().out
    events = staged_events(tmp_path / "stage-plain")
    reviewed = tmp_path / "reviewed"
    file = write_file(tmp_path / "reviewed.json", [entry(events[ITALIAN_WARS])])
    build.build(read_fixtures_lock(), FIXTURES, reviewed, tmp_path / "stage-reviewed", file)
    assert "review: 1 entries, 1 applied, 0 stale" in capsys.readouterr().out
    copies = all_records(reviewed, ITALIAN_WARS)
    assert {p.split("/")[0] for p, _ in copies} == {"events", "details"}
    assert all(r["verification"] == "reviewed" for _, r in copies)
    files = sorted(p.relative_to(plain).as_posix() for p in plain.rglob("*") if p.is_file())
    assert files == sorted(p.relative_to(reviewed).as_posix() for p in reviewed.rglob("*") if p.is_file())
    differ = {f for f in files if (plain / f).read_bytes() != (reviewed / f).read_bytes()}
    # The event can sit in several chunks (chunks are assigned by overlap; the Italian Wars span two) and in
    # its detail shard. Those files change, and the chunk index, which records each chunk's gzipped size,
    # changes only the `gzBytes` of those chunks. The region density moves the event from estimate to certain
    # when the review makes a year-precise date checked, and keeps every cell's total. Every other file is byte-identical.
    chunks = {p for p, _ in copies if p.startswith("events/")}
    shards = {p for p, _ in copies if p.startswith("details/")}
    assert chunks and shards
    assert differ <= chunks | shards | {"events/index.json", "events/density-regions.json", "events/region-links.json"}
    assert differ >= chunks | shards | {"events/index.json"}

    def totals(root):
        doc = json.loads((root / "events" / "density-regions.json").read_text(encoding="utf-8"))
        return [(r["region"], [(c[0], c[1], c[2] + c[3]) for c in r["buckets"]]) for r in doc["records"]]
    assert totals(plain) == totals(reviewed)
    index = {name: json.loads((root / "events" / "index.json").read_text(encoding="utf-8"))
             for name, root in (("plain", plain), ("reviewed", reviewed))}
    assert {k: v for k, v in index["plain"].items() if k != "records"} == \
        {k: v for k, v in index["reviewed"].items() if k != "records"}
    assert len(index["plain"]["records"]) == len(index["reviewed"]["records"])
    for before, after in zip(index["plain"]["records"], index["reviewed"]["records"]):
        same = {k: v for k, v in before.items() if k != "gzBytes"} == {k: v for k, v in after.items() if k != "gzBytes"}
        assert same and (before["gzBytes"] == after["gzBytes"]) == (before["path"] not in chunks), before["path"]
    assert not (reviewed / "review").exists() and not any("reviewed.json" in f for f in files)


def test_the_build_fails_on_a_missing_review_file(stub_tiles, tmp_path, capsys):
    out = tmp_path / "data"
    code = build.main(["--fixtures", "--out", str(out), "--stage", str(tmp_path / "stage"),
                       "--review", str(tmp_path / "reviewed.json")])
    assert code == 1
    err = capsys.readouterr().err
    assert "data:fixtures FAILED: the review file reviewed.json is missing" in err
    assert_no_id(err)
    assert not out.exists()


def test_the_default_review_file_follows_the_snapshot_manifest(tmp_path):
    """The fixtures and any copy of them read the fixture file; only an extracted snapshot reads the real one,
    so a test that copies the fixtures never meets the owner's reviews."""
    assert build.review_file(FIXTURES) == review.FIXTURES_PATH
    copy = tmp_path / "copy"
    (copy / "wikidata").mkdir(parents=True)  # a copied fixture folder: no event manifest
    assert build.review_file(copy) == review.FIXTURES_PATH
    snapshot = tmp_path / "snapshot"
    (snapshot / fetch_events.MANIFEST_FILE).parent.mkdir(parents=True)
    (snapshot / fetch_events.MANIFEST_FILE).write_text("{}", encoding="utf-8")
    assert build.review_file(snapshot) == review.PATH
