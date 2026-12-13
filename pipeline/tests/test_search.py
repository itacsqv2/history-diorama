"""The static search index, `search/<bucket>.json` (issue #150; design 3.5; PRD-SRC-01, SRC-02).

The contract (every bucket passes the validator, all 28 exist), findability (every published ID is in the
bucket of each of its names and matches it), the Italian names Firenze and Milano, the record shape and the
#150 plan's decisions D1 to D4, the guard and its failures, B6 (the barred-ID scan covers `search/`, and no
file holds Q468883), the size line, the bucket limit and the reserve, and determinism.
"""

import json
import random
import re
import shutil
from pathlib import Path

import pytest

from pipeline import build
from pipeline.fetch.sources import FIXTURES, read_fixtures_lock
from pipeline.publish import budget, guard, search, shards
from pipeline.schema import validate_document

from .test_publish_events import assert_previous_output, previous_output

FLORENCE_REPUBLIC = "wd:Q148540"  # it "Repubblica di Firenze"
FLORENCE_DUCHY = "wd:Q2252973"  # it "Ducato di Firenze", published as an event
MILAN_DUCHY = "wd:Q153529"  # it "Ducato di Milano"
EXCLUDED = "Q468883"  # the living person decision B6 keeps out (#49)


ID_TEXT = re.compile(r"wd:|noaa-eq:|cliopatria:|test:|Q[0-9]")


def assert_no_id(message: str) -> None:
    """The #118 rule, for decision B6: an error names counts, never a record ID."""
    assert not ID_TEXT.search(message), message


def bucket(out: Path, key: str) -> list[dict]:
    return json.loads((out / search.path_of(key)).read_text(encoding="utf-8"))["records"]


def index(out: Path) -> dict[str, dict]:
    return {r["id"]: r for b in search.BUCKETS for r in bucket(out, b)}


def find(out: Path, query: str) -> set[str]:
    """The IDs the reference matcher finds for `query` in the one bucket it loads."""
    key = search.query_bucket(query)
    return {r["id"] for r in bucket(out, key) if search.matches(r, query)} if key else set()


def copy_build(out: Path, tmp_path: Path) -> Path:
    """The details and search index of the fixture build, copied so a test may change them."""
    copy = tmp_path / "data"
    for folder in (shards.FOLDER, search.FOLDER):
        shutil.copytree(out / folder, copy / folder)
    return copy


def rewrite(out: Path, key: str, records: list[dict]) -> None:
    (out / search.path_of(key)).write_text(
        json.dumps({"schemaVersion": 1, "kind": "SearchEntry", "records": records}, ensure_ascii=False), encoding="utf-8")


# --- Folding and buckets ----------------------------------------------------------------------------


@pytest.mark.parametrize("text, folded, words", [
    ("Città di Castello", "citta di castello", ["citta", "di", "castello"]),
    ("L'Aquila", "l'aquila", ["l", "aquila"]),
    ("Saint-Denis", "saint-denis", ["saint", "denis"]),
    ("Straße", "strasse", ["strasse"]),
    ("Łódź", "lodz", ["lodz"]),
    ("Ærø", "aero", ["aero"]),
    ("İstanbul", "istanbul", ["istanbul"]),
    ("ΣΟΦΟΚΛΗΣ", "σοφοκλησ", ["σοφοκλησ"]),
    ("東京", "東京", ["東京"]),
    ("ﬁnale", "finale", ["finale"]),
    ("Aḥmad ʿOrābī", "ahmad orabi", ["ahmad", "orabi"]),  # U+02BF is a letter (Lm): folding deletes it
    ("ʿAyn Temūshent", "ayn temushent", ["ayn", "temushent"]),
    ("Adolʹfovich", "adolfovich", ["adolfovich"]),
    ("ĳssel", "ijssel", ["ijssel"]),
    ("١٩٤٥", "١٩٤٥", ["١٩٤٥"]),
])
def test_folding_removes_accents_and_case_and_splits_words(text, folded, words):
    assert search.fold(text) == folded and search.tokens(text) == words


def test_a_name_goes_into_the_buckets_of_its_words_but_not_of_stopwords_or_single_letters():
    assert search.name_buckets("Repubblica di Firenze") == ["f", "r"]
    assert search.name_buckets("La Scala") == ["l", "s"]  # the first word always counts
    assert search.name_buckets("St. Peter's Basilica") == ["b", "p", "s"]  # `s` of "Peter's" adds nothing
    assert search.name_buckets("1556 Shaanxi earthquake") == ["0", "e", "s"]
    assert search.name_buckets("東京") == ["_"] and search.name_buckets("Москва") == ["_"]
    assert search.name_buckets("La 2") == ["0", "l"]  # the first word after the stopwords, whatever its length
    assert search.name_buckets("la la") == ["l"] and search.name_buckets(" - ") == []


def test_a_query_drops_its_leading_stopwords_unless_it_is_only_stopwords():
    assert search.query_bucket("la scala") == "s" and search.query_bucket("L'Aquila") == "a"
    assert search.query_bucket("la") == "l" and search.query_bucket("the") == "t"
    assert search.query_bucket("  ") is None and search.query_bucket("") is None


def test_orabi_finds_ahmad_orabi_through_the_fold_and_query_path():
    """#150 review: a modifier-letter apostrophe (U+02BF) must not stay inside the word, or start it."""
    entry = {"id": "wd:Q1", "k": 3, "n": {"en": "Aḥmad ʿOrābī"}, "t": 1911}
    docs = search.documents([entry])
    assert search.query_bucket("orabi") == "o" and [r["id"] for r in docs["o"]["records"]] == ["wd:Q1"]
    assert search.matches(docs["o"]["records"][0], "orabi") and search.matches(entry, "Ahmad Orabi")
    ayn = {"id": "wd:Q2", "k": 2, "n": {"en": "ʿAyn Temūshent"}}
    assert search.entry_buckets(ayn) == ["a", "t"] and search.matches(ayn, "ayn")
    assert search.matches({"n": {"en": "Adolʹfovich"}}, "adolfovich")


def test_the_reference_matcher_takes_a_run_of_words_with_a_prefix_last():
    entry = {"n": {"it": "Repubblica di Firenze"}, "alt": ["Florentine Republic"]}
    for query in ("Firenze", "firen", "di firenze", "Repubblica di F", "florentine rep"):
        assert search.matches(entry, query), query
    for query in ("irenze", "Repubblica Firenze", "", "republic florentine"):
        assert not search.matches(entry, query), query


def test_the_shared_fold_table_is_current(fixture_build):
    """`python -m pipeline.publish.search --write-table` after `npm run data:fixtures` rewrites it."""
    expected = search.table_text(search.table(search.indexed_names(fixture_build[0])))
    assert search.TABLE.read_text(encoding="utf-8").replace("\r\n", "\n") == expected


# --- The fixture build ------------------------------------------------------------------------------


def test_every_bucket_is_written_and_valid_and_the_guard_passes(fixture_build):
    out, written = fixture_build
    assert sorted(w for w in written if w.startswith("search/")) == sorted(search.path_of(b) for b in search.BUCKETS)
    for b in search.BUCKETS:
        doc = json.loads((out / search.path_of(b)).read_text(encoding="utf-8"))
        assert doc["kind"] == "SearchEntry" and validate_document(doc) == [], b
    assert guard.check_search(out) == len(search.read_details(out)) == 5_759


def test_every_published_id_is_found_by_each_of_its_names(fixture_build):
    out = fixture_build[0]
    entries = index(out)
    assert set(entries) == {d["id"] for d in search.read_details(out)}
    buckets = {b: {r["id"] for r in bucket(out, b)} for b in search.BUCKETS}
    missing = [(i, name) for i, e in entries.items() for name in (*e["n"].values(), *e.get("alt", ()))
               if i not in buckets[search.query_bucket(name)] or not search.matches(e, name)]
    assert missing == []


def test_italian_names_find_florence_and_milan(fixture_build):
    """The lead's test words: neither starts a fixture name, so only the later-word buckets find them."""
    out = fixture_build[0]
    for query in ("Firenze", "firenze", "FIRENZE", "Fìrenze", "firen"):
        assert {FLORENCE_REPUBLIC, FLORENCE_DUCHY} <= find(out, query), query
    assert MILAN_DUCHY in find(out, "Milano") and MILAN_DUCHY in find(out, "ducato di milano")
    entries = index(out)
    assert entries[FLORENCE_REPUBLIC]["n"]["it"] == "Repubblica di Firenze"
    assert entries[MILAN_DUCHY]["n"]["it"] == "Ducato di Milano"


def test_the_record_shape_follows_the_published_records(fixture_build):
    out = fixture_build[0]
    entries = index(out)
    details = {d["id"]: d for d in search.read_details(out)}
    wars = entries["wd:Q273348"]  # AC-23: [1494, 1560)
    assert (wars["k"], wars["f"], wars["t"]) == (0, 1494, 1560) and wars["p"] == details["wd:Q273348"]["record"]["precisionYears"]
    # AC-32: Catanauan has no it or en title, only mul and zh: mul is kept, zh is not indexed.
    assert entries["wd:Q103872#P571"]["n"] == {"mul": details["wd:Q103872#P571"]["record"]["title"]["mul"]}
    for i, e in entries.items():
        record = details[i]["record"]
        labels = record["title"] if details[i]["kind"] == "event" else record["names"]
        assert e["k"] == search.KINDS.index(details[i]["kind"])
        assert e["n"] == search.names_of(labels) and ("mul" not in e["n"] or e["n"]["mul"] != e["n"].get("en"))
        if details[i]["kind"] == "place":
            assert e["x"] == [round(c, 4) for c in record["point"]["coordinates"]]
    # A person dated birth "1500" and death "1500" at century precision keeps only the death.
    yakovlev = entries["wd:Q2106252"]
    assert "f" not in yakovlev and (yakovlev["t"], yakovlev["p"]) == (1500, 100)


def test_entities_carry_their_other_cliopatria_names_and_a_label_point(fixture_build):
    """D2 and D4: Makuria's rows also say "Makuria Kingdom"; "(Kingdom of Bohemia)" has the same words as
    "Kingdom of Bohemia", so it adds nothing."""
    entries = index(fixture_build[0])
    makuria, bohemia = entries["wd:Q829356"], entries["wd:Q42585"]
    assert {makuria["n"]["en"], *makuria["alt"]} == {"Makuria", "Makuria Kingdom"}
    assert "alt" not in bohemia
    polities = [e for e in entries.values() if e["k"] == 1]
    assert all("x" in e for e in polities) and all("alt" not in e for e in entries.values() if e["k"] != 1)


def test_a_person_flies_to_the_death_place_else_the_birth_place():
    places = {"test:pd": {"id": "test:pd", "point": {"coordinates": [10.123456, 45.0]}},
              "test:pb": {"id": "test:pb", "point": {"coordinates": [1.0, 2.0]}}}
    points = {k: search._point(v["point"]["coordinates"]) for k, v in places.items()}
    person = {"kind": "person", "record": {"id": "test:h", "names": {"en": "Someone"},
                                           "death": {"value": 1500.5, "precisionYears": 1}, "birthPlaceId": "test:pb"}}
    assert search.entry(person, points, {}, {})["x"] == [1.0, 2.0]
    person["record"]["deathPlaceId"] = "test:pd"
    assert search.entry(person, points, {}, {})["x"] == [10.1235, 45.0]
    person["record"]["deathPlaceId"] = person["record"]["birthPlaceId"] = "test:unstaged"
    assert "x" not in search.entry(person, points, {}, {})


def test_a_record_without_it_en_or_mul_keeps_its_one_label():
    """D1: the published cut leaves such a record exactly one label."""
    assert search.names_of({"ru": "Москва"}) == {"ru": "Москва"}
    assert search.names_of({"en": "Rome", "mul": "Rome", "fr": "Rome"}) == {"en": "Rome"}
    assert search.names_of({"it": "Roma", "mul": "Roma", "fr": "Rome"}) == {"it": "Roma", "mul": "Roma"}


def test_no_search_file_holds_the_excluded_person(fixture_build):
    out = fixture_build[0]
    assert all(EXCLUDED.encode() not in (out / search.path_of(b)).read_bytes() for b in search.BUCKETS)


# --- Guards -----------------------------------------------------------------------------------------


def test_the_barred_id_scan_covers_the_search_index(fixture_build, tmp_path):
    out = copy_build(fixture_build[0], tmp_path)
    records = bucket(out, "q")
    rewrite(out, "q", [*records, {"id": f"wd:{EXCLUDED}", "k": 3, "n": {"en": "x"}, "t": 2000}])
    with pytest.raises(guard.GuardError, match=r"search/q.json holds 1 link values without a linked-humans row"):
        guard.scan_barred(out, {EXCLUDED})


def test_a_person_entry_outside_the_allowed_people_fails_the_allowlist(fixture_build, tmp_path):
    out = tmp_path / "data"
    shutil.copytree(fixture_build[0] / search.FOLDER, out / search.FOLDER)
    people = {e["id"] for e in index(out).values() if e["k"] == 3}
    guard.check_allowlist(out, people)
    with pytest.raises(guard.GuardError, match=r"people outside the allowed set.*search/"):
        guard.check_allowlist(out, set(sorted(people)[1:]))


@pytest.mark.parametrize("change, message", [
    ("drop-bucket", r"search/: missing \['search/x.json'\]"),
    ("extra-file", r"unexpected \['search/index.json'\]"),
    ("unpublished", r"0 published records not indexed, 1 indexed records not published"),
    ("unindexed", r"1 published records not indexed, 0 indexed records not published"),
    ("misplaced", r"1 search entries are not in exactly the buckets of their names"),
    ("order", r"search/f.json: records are not in ID order"),
    ("differs", r"an entry differs from its copy in another bucket"),
    ("kind", r"1 search entries carry another kind than their detail"),
    ("invalid", r"search/f.json is not a valid SearchEntry file: 1 errors of kinds \['coordinate-range'\]"),
])
def test_the_search_guard_fails_on_a_broken_index(fixture_build, tmp_path, change, message):
    out = copy_build(fixture_build[0], tmp_path)
    f = bucket(out, "f")
    republic = next(r for r in f if r["id"] == FLORENCE_REPUBLIC)
    if change == "drop-bucket":
        (out / search.path_of("x")).unlink()
    elif change == "extra-file":
        (out / search.FOLDER / "index.json").write_text("{}", encoding="utf-8")
    elif change == "unpublished":
        rewrite(out, "f", sorted([*f, {"id": "wd:Q999999999", "k": 2, "n": {"en": "Fake"}}],
                                 key=lambda r: search.id_key(r["id"])))
    elif change == "unindexed":
        for key in search.entry_buckets(republic):
            rewrite(out, key, [r for r in bucket(out, key) if r["id"] != FLORENCE_REPUBLIC])
    elif change == "misplaced":
        rewrite(out, "f", [r for r in f if r["id"] != FLORENCE_REPUBLIC])
    elif change == "order":
        rewrite(out, "f", list(reversed(f)))
    elif change == "differs":
        rewrite(out, "f", [{**r, "n": {"it": "Repubblica di Firenze!"}} if r is republic else r for r in f])
    elif change == "kind":
        for key in search.entry_buckets(republic):
            rewrite(out, key, [{**r, "k": 2} if r["id"] == FLORENCE_REPUBLIC else r for r in bucket(out, key)])
    elif change == "invalid":
        rewrite(out, "f", [{**r, "x": [200, 0]} if r is republic else r for r in f])
    with pytest.raises(guard.GuardError, match=message) as e:
        guard.check_search(out)
    assert_no_id(str(e.value))


def test_the_search_guard_fails_on_a_bucket_over_the_limit(fixture_build, tmp_path, monkeypatch):
    out = copy_build(fixture_build[0], tmp_path)
    monkeypatch.setattr(search, "MAX_GZ_BYTES", 1_000)
    with pytest.raises(guard.GuardError, match=r"search/.\.json is over the 1,000 B gzipped bucket limit"):
        guard.check_search(out)


# --- Failures in the writer -------------------------------------------------------------------------


def test_a_record_with_no_word_to_index_fails():
    entries = [{"id": "wd:Q1", "k": 2, "n": {"en": "Rome"}}, {"id": "wd:Q2", "k": 2, "n": {"en": "–"}}]
    with pytest.raises(search.SearchError, match=r"^1 published records have no name with a letter or digit to index$") as e:
        search.documents(entries)
    assert_no_id(str(e.value))


def test_a_rounding_that_breaks_from_before_to_fails():
    event = {"kind": "event", "record": {"id": "wd:Q1", "title": {"en": "x"}, "interval": {"start": 1500.00001, "end": 1500.00003},
                                         "precisionYears": 1, "geometry": {"type": "Area", "ref": "wd:Q2"}}}
    with pytest.raises(search.SearchError, match="a search entry of kind event: from 1500.0 is not before to 1500.0") as e:
        search.entry(event, {}, {}, {})
    assert_no_id(str(e.value))


def test_a_bucket_over_the_limit_fails_the_build_and_keeps_the_previous_output(tmp_path, stub_tiles, monkeypatch):
    out = previous_output(tmp_path)
    monkeypatch.setattr(search, "MAX_GZ_BYTES", 1_000)
    with pytest.raises(search.SearchError, match=r"search/.\.json is .* B gzipped, over the 1,000 B bucket limit"):
        build.build(read_fixtures_lock(), FIXTURES, out, tmp_path / "stage")
    assert_previous_output(tmp_path, out)


def test_an_index_over_its_reserve_fails_the_size_check(fixture_build, monkeypatch):
    out = fixture_build[0]
    size = sum(budget.sizes(out / search.FOLDER).values())
    assert budget.check(out)["total"] > size > 0
    monkeypatch.setattr(budget, "SEARCH_RESERVE", size - 1)
    with pytest.raises(budget.BudgetError, match=rf"search/ is {size:,} B, over its {size - 1:,} B reserve"):
        budget.check(out)


def test_the_build_prints_the_index_size(fixture_build, capsys, tmp_path, stub_tiles):
    build.build(read_fixtures_lock(), FIXTURES, tmp_path / "data", tmp_path / "stage")
    out = capsys.readouterr().out.splitlines()
    line = next(l for l in out if l.startswith("search/: "))
    raw = sum(budget.sizes(tmp_path / "data" / search.FOLDER).values())
    assert line.startswith(f"search/: {raw:,} B (") and " in 28 buckets, " in line and "; largest bucket " in line
    total = next(l for l in out if l.startswith("public/data: "))
    assert f"search/ {raw:,} B of its {budget.SEARCH_RESERVE:,} B reserve; " in total


# --- Determinism ------------------------------------------------------------------------------------


def test_the_writer_gives_the_same_bytes_twice_and_from_any_input_order(fixture_build, tmp_path, stub_tiles):
    """A build of its own, with its own stage folder, so no other test's stage is read. The tiles are stubbed;
    the label points the polity points come from are still written."""
    out, stage_dir = tmp_path / "data", tmp_path / "stage" / "wikidata"
    build.build(read_fixtures_lock(), FIXTURES, out, stage_dir)
    before = {b: (out / search.path_of(b)).read_bytes() for b in search.BUCKETS}
    assert before == {b: (fixture_build[0] / search.path_of(b)).read_bytes() for b in search.BUCKETS}
    from pipeline.polities import era
    from pipeline.fetch.sources import CLIOPATRIA_FILE, find_file
    rows = era.read_rows(find_file(FIXTURES, CLIOPATRIA_FILE))
    places = json.loads((stage_dir / "places.json").read_text(encoding="utf-8"))["records"]
    shutil.rmtree(out / search.FOLDER)
    search.publish(out, places, rows)
    assert {b: (out / search.path_of(b)).read_bytes() for b in search.BUCKETS} == before
    entries = list(index(out).values())
    shuffled = entries[:]
    random.Random(150).shuffle(shuffled)
    assert search.documents(shuffled) == search.documents(entries)
