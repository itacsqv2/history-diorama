"""The geologic time scale snapshot (issue #197): Macrostrat intervals, the Hadean from the ICS chart.

No test reaches Macrostrat. The five answers in `fixtures/raw/geologic/macrostrat/` are real, fetched once with
`python -m pipeline.fetch.geologic`; the fetch tests serve them from `loopback.py`. The ICS values below are
written here from the ICS chart v2026/06 (its machine-readable form, `chart.ttl` at commit 6c565a0 of
https://github.com/i-c-stratigraphy/chart: `gts:rank`, `gtsd:inMYA`, `schema:color`), not read from the fixture,
so the build is checked against a second source. Ediacaran and Cryogenian bases are left out: the chart's
machine-readable form does not state them (they follow the chart's printed 635 and 720 Ma).
"""

import json
import shutil

import pytest

from pipeline import geologic
from pipeline.fetch import geologic as fetch
from pipeline.fetch.http import USER_AGENT, FetchError, PoliteClient, RequestCap, sha256_file
from pipeline.fetch.sources import FIXTURES
from pipeline.tests.loopback import Loopback

RAW = FIXTURES / "geologic"

# ICS chart v2026/06: (rank, name) -> (base Ma, top Ma).
ICS_AGES = {
    ("eon", "Hadean"): (4567, 4031),
    ("eon", "Archean"): (4031, 2500),
    ("eon", "Proterozoic"): (2500, 538.8),
    ("eon", "Phanerozoic"): (538.8, 0),
    ("era", "Cenozoic"): (66, 0),
    ("era", "Mesozoic"): (251.902, 66),
    ("era", "Paleozoic"): (538.8, 251.902),
    ("era", "Neoproterozoic"): (1000, 538.8),
    ("era", "Mesoproterozoic"): (1600, 1000),
    ("era", "Paleoproterozoic"): (2500, 1600),
    ("era", "Neoarchean"): (2800, 2500),
    ("era", "Mesoarchean"): (3200, 2800),
    ("era", "Paleoarchean"): (3600, 3200),
    ("era", "Eoarchean"): (4031, 3600),
    ("period", "Quaternary"): (2.58, 0),
    ("period", "Neogene"): (23.04, 2.58),
    ("period", "Paleogene"): (66, 23.04),
    ("period", "Cretaceous"): (143.1, 66),
    ("period", "Jurassic"): (201.4, 143.1),
    ("period", "Triassic"): (251.902, 201.4),
    ("period", "Permian"): (298.9, 251.902),
    ("period", "Carboniferous"): (358.86, 298.9),
    ("period", "Devonian"): (419.62, 358.86),
    ("period", "Silurian"): (443.1, 419.62),
    ("period", "Ordovician"): (486.85, 443.1),
    ("period", "Cambrian"): (538.8, 486.85),
    ("period", "Stenian"): (1200, 1000),
    ("period", "Ectasian"): (1400, 1200),
    ("period", "Calymmian"): (1600, 1400),
    ("period", "Statherian"): (1800, 1600),
    ("period", "Orosirian"): (2050, 1800),
    ("period", "Rhyacian"): (2300, 2050),
    ("period", "Siderian"): (2500, 2300),
    ("epoch", "Holocene"): (0.0117, 0),
    ("epoch", "Pleistocene"): (2.58, 0.0117),
    ("epoch", "Pliocene"): (5.333, 2.58),
}
# ICS chart colours of the units whose Macrostrat colour is the chart's. The Precambrian ones differ (Macrostrat
# draws its own pink run), so only the Hadean is listed from there.
ICS_COLOURS = {
    ("eon", "Hadean"): "#AE027E",
    ("eon", "Phanerozoic"): "#9AD9DD",
    ("era", "Cenozoic"): "#F2F91D",
    ("era", "Mesozoic"): "#67C5CA",
    ("era", "Paleozoic"): "#99C08D",
    ("period", "Quaternary"): "#F9F97F",
    ("period", "Neogene"): "#FFE619",
    ("period", "Paleogene"): "#FD9A52",
    ("period", "Cretaceous"): "#7FC64E",
    ("period", "Jurassic"): "#34B2C9",
    ("period", "Triassic"): "#812B92",
    ("period", "Permian"): "#F04028",
    ("period", "Carboniferous"): "#67A599",
    ("period", "Devonian"): "#CB8C37",
    ("period", "Silurian"): "#B3E1B6",
    ("period", "Ordovician"): "#009270",
    ("period", "Cambrian"): "#7FA056",
}


@pytest.fixture(scope="module")
def scale(tmp_path_factory):
    return geologic.build(RAW)


def by_key(doc: dict) -> dict:
    return {(i["rank"], i["name"]): i for i in doc["intervals"]}


@pytest.fixture
def raw(tmp_path):
    """A copy of the committed fixture a test may damage; `damage` rewrites a file and re-locks it."""
    shutil.copytree(RAW, tmp_path / "geologic")
    return tmp_path / "geologic"


def damage(raw, rank: str, change) -> None:
    path = raw / fetch.timescale_file(rank)
    body = json.loads(path.read_text(encoding="utf-8"))
    change(body)
    path.write_text(json.dumps(body), encoding="utf-8")
    relock(raw)


def relock(raw) -> None:
    lock = json.loads((raw / fetch.LOCK_FILE).read_text(encoding="utf-8"))
    for e in lock["sources"]:
        for f in e["files"]:
            f["sha256"], f["bytes"] = sha256_file(raw / f["path"]), (raw / f["path"]).stat().st_size
    (raw / fetch.LOCK_FILE).write_text(json.dumps(lock), encoding="utf-8")


def fails(raw, message: str) -> None:
    with pytest.raises(geologic.GeologicError, match=message):
        geologic.build(raw)


# --- The values -------------------------------------------------------------------------------------


def test_every_checked_boundary_age_equals_the_ics_chart(scale):
    found = by_key(scale)
    wrong = {k: (found[k]["bAge"], found[k]["tAge"]) for k, ages in ICS_AGES.items()
             if k not in found or (found[k]["bAge"], found[k]["tAge"]) != tuple(map(float, ages))}
    assert wrong == {}


def test_the_colours_the_ics_chart_and_macrostrat_share_are_kept(scale):
    found = by_key(scale)
    assert {k: found[k]["color"] for k in ICS_COLOURS} == ICS_COLOURS


def test_the_hadean_comes_from_the_ics_chart_and_everything_else_from_macrostrat(scale):
    origins = {}
    for i in scale["intervals"]:
        origins.setdefault(i["origin"], []).append(i["name"])
    assert origins["src:ics-chart"] == ["Hadean"]
    assert len(origins["src:macrostrat-intervals"]) == 170
    hadean = by_key(scale)[("eon", "Hadean")]
    assert "macrostratId" not in hadean
    assert hadean["tAge"] == by_key(scale)[("eon", "Archean")]["bAge"]


def test_the_snapshot_holds_every_rank_once_and_every_interval_has_what_a_reader_needs(scale):
    ranks = {}
    for i in scale["intervals"]:
        ranks[i["rank"]] = ranks.get(i["rank"], 0) + 1
        assert i["bAge"] > i["tAge"] >= 0 and len(i["color"]) == 7 and i["color"].startswith("#")
    assert ranks == {"eon": 4, "era": 10, "period": 22, "epoch": 34, "age": 101}
    ids = [i["id"] for i in scale["intervals"]]
    assert len(set(ids)) == len(ids) == 171
    assert scale["intervals"][0]["name"] == "Hadean"  # oldest first
    assert [i["bAge"] for i in scale["intervals"]] == sorted((i["bAge"] for i in scale["intervals"]), reverse=True)


def test_the_two_sources_and_their_versions_are_recorded(scale):
    sources = {s["id"]: s for s in scale["sources"]}
    assert sorted(sources) == ["src:ics-chart", "src:macrostrat-intervals"]
    assert sources["src:macrostrat-intervals"]["license"] == "CC-BY-4.0"
    assert sources["src:macrostrat-intervals"]["version"] == "defs/intervals API, retrieved 2026-12-17"
    assert sources["src:ics-chart"]["version"] == "v2026/06" == scale["icsVersion"]
    assert "stratigraphy.org/chart" in sources["src:ics-chart"]["attribution"]
    assert "doi.org/10.18814/epiiugs/2025/025001" in sources["src:ics-chart"]["citation"]


def test_the_build_publishes_the_scale_from_the_fixture(tmp_path):
    assert geologic.publish(tmp_path).read_bytes() == geologic.write(RAW, tmp_path / "again").read_bytes()
    assert [e["id"] for e in geologic.source_entries()] == ["src:macrostrat-intervals", "src:ics-chart"] or \
        sorted(e["id"] for e in geologic.source_entries()) == ["src:ics-chart", "src:macrostrat-intervals"]


def test_two_builds_write_the_same_bytes(tmp_path):
    a = geologic.write(RAW, tmp_path / "a").read_bytes()
    b = geologic.write(RAW, tmp_path / "b").read_bytes()
    assert a == b and a.endswith(b"\n")


# --- Failures ---------------------------------------------------------------------------------------


def test_a_missing_macrostrat_licence_fails_the_build(raw, tmp_path):
    damage(raw, "era", lambda b: b["success"].pop("license"))
    fails(raw, "intervals-era.json: licence is None")
    assert geologic.main(["--raw", str(raw), "--out", str(tmp_path / "out")]) == 1
    assert not (tmp_path / "out" / geologic.OUTPUT).exists()


def test_another_licence_fails_the_build(raw):
    damage(raw, "eon", lambda b: b["success"].update(license="CC-BY-NC 4.0"))
    fails(raw, "licence is 'CC-BY-NC 4.0'")


def test_a_lock_without_the_licence_or_attribution_fails(raw):
    lock = json.loads((raw / fetch.LOCK_FILE).read_text(encoding="utf-8"))
    lock["sources"][0].pop("attribution")
    (raw / fetch.LOCK_FILE).write_text(json.dumps(lock), encoding="utf-8")
    fails(raw, "has no attribution")
    lock = json.loads((raw / fetch.LOCK_FILE).read_text(encoding="utf-8"))
    lock["sources"][0]["attribution"], lock["sources"][0]["license"] = "x", " "
    (raw / fetch.LOCK_FILE).write_text(json.dumps(lock), encoding="utf-8")
    fails(raw, "has no license")


def test_a_licence_other_than_cc_by_4_in_the_lock_fails(raw):
    lock = json.loads((raw / fetch.LOCK_FILE).read_text(encoding="utf-8"))
    next(e for e in lock["sources"] if e["id"] == "src:macrostrat-intervals")["license"] = "CC0-1.0"
    (raw / fetch.LOCK_FILE).write_text(json.dumps(lock), encoding="utf-8")
    fails(raw, "expected CC-BY-4.0")


@pytest.mark.parametrize("colour", [None, "", "green", "#12345"])
def test_an_interval_without_a_colour_fails_and_none_is_made_up(raw, colour):
    damage(raw, "period", lambda b: b["success"]["data"][3].update(color=colour))
    fails(raw, "has no #RRGGBB colour")


def test_an_interval_with_a_missing_or_reversed_age_fails(raw):
    damage(raw, "epoch", lambda b: b["success"]["data"][0].pop("b_age"))
    fails(raw, "no boundary ages")


def test_a_gap_between_two_boundaries_fails(raw):
    def gap(body):
        rows = sorted(body["success"]["data"], key=lambda r: r["t_age"])
        rows[2]["t_age"] += 1  # the row above no longer meets it, and it still ends above its top
    damage(raw, "period", gap)
    fails(raw, "intervals-period.json: .* ends at .* Ma and .* starts at")


def test_an_edited_file_no_longer_matches_its_lock(raw):
    path = raw / fetch.timescale_file("age")
    path.write_bytes(path.read_bytes() + b" ")
    fails(raw, "does not match its lock entry")


def test_macrostrat_listing_the_hadean_fails_until_the_ics_row_is_dropped(raw):
    damage(raw, "eon", lambda b: b["success"]["data"].append(
        {"int_id": 9999, "name": "Hadean", "abbrev": "Had", "t_age": 4031, "b_age": 4567, "int_type": "eon", "color": "#AE027E"}))
    fails(raw, "Macrostrat now lists the Hadean")


def test_eons_that_do_not_end_where_the_hadean_ends_fail(raw):
    def lower(body):
        for r in body["success"]["data"]:
            if r["name"] == "Archean":
                r["b_age"] = 4000
    damage(raw, "eon", lower)
    fails(raw, "the ICS Hadean ends at 4031.0 Ma")


def test_one_interval_with_two_rows_fails(raw):
    def change(body):
        next(r for r in body["success"]["data"] if r["name"] == "Pridoli")["color"] = "#000001"
    damage(raw, "age", change)
    fails(raw, "two different rows across timescales")


def test_a_missing_file_or_lock_names_the_command(raw):
    (raw / fetch.timescale_file("eon")).unlink()
    fails(raw, "is missing")
    (raw / fetch.LOCK_FILE).unlink()
    fails(raw, "python -m pipeline.fetch.geologic")


# --- The fetch --------------------------------------------------------------------------------------


def test_the_fetch_asks_one_timescale_per_rank_and_stores_the_bodies_byte_for_byte(tmp_path):
    bodies = [(RAW / fetch.timescale_file(rank)).read_bytes() for rank in fetch.TIMESCALES]
    with Loopback({"/api/v2/defs/intervals": [(200, {}, b) for b in bodies]}) as server:
        http = fetch.client(sleep=lambda s: None)
        files = fetch.fetch(tmp_path, http, log=lambda m: None, api=f"{server.url}/api/v2/defs/intervals")
    assert [r["query"] for r in server.requests] == [f"timescale=international+{n.split()[1]}" for n in fetch.TIMESCALES.values()]
    assert all(r["headers"]["User-Agent"] == USER_AGENT for r in server.requests)
    assert http.counts[fetch.KIND] == 5
    locked = json.loads((RAW / fetch.LOCK_FILE).read_text(encoding="utf-8"))["sources"]
    macrostrat = next(e for e in locked if e["id"] == "src:macrostrat-intervals")
    assert [{k: f[k] for k in ("path", "sha256", "bytes")} for f in files] == \
        [{k: f[k] for k in ("path", "sha256", "bytes")} for f in macrostrat["files"]]
    assert all(f["url"] == f"{fetch.API}?timescale=international+{n.split()[1]}"
               for f, n in zip(macrostrat["files"], fetch.TIMESCALES.values()))


def test_the_fetch_stops_at_its_request_cap_and_on_an_oversized_body(tmp_path):
    http = PoliteClient(limits={fetch.KIND: 2}, counts={fetch.KIND: 0}, sleep=lambda s: None)
    body = (RAW / fetch.timescale_file("eon")).read_bytes()
    with Loopback({"/i": [(200, {}, body)]}) as server:
        with pytest.raises(RequestCap):
            fetch.fetch(tmp_path, http, log=lambda m: None, api=f"{server.url}/i")
    assert http.counts[fetch.KIND] == 2
    with Loopback({"/i": [(200, {}, b'{"x":"' + b"a" * fetch.BODY_CAP + b'"}')]}) as server:
        with pytest.raises(FetchError, match="over the 2000000 byte cap"):
            fetch.fetch(tmp_path, fetch.client(sleep=lambda s: None), log=lambda m: None, api=f"{server.url}/i")


def test_the_committed_lock_is_the_one_the_fetch_would_write():
    lock = json.loads((RAW / fetch.LOCK_FILE).read_text(encoding="utf-8"))
    macrostrat = next(e for e in lock["sources"] if e["id"] == "src:macrostrat-intervals")
    assert lock == fetch.lock_document(macrostrat["files"], "2026-12-17")
    assert {e["id"]: e["license"] for e in lock["sources"]} == {
        "src:macrostrat-intervals": "CC-BY-4.0", "src:ics-chart": "LicenseRef-AllRightsReserved"}
