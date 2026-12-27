"""The licence inventory matches what the build ships (AC-15, M1 part; issue #14).

`app/src/credits/inventory.json` lists, per source and font, its licence, attribution, the artifacts it feeds and
where each fact was checked. The credits view reads it with `sources.json`. These tests fail when:

- a file the data build writes under `app/public/data` is in no artifact of the inventory, or in two, or in
  an artifact no shipped dataset feeds (#157);
- a published file cites a source (a `sourceId`, a record ID's prefix, a region grid's `sources`) that is not
  a shipped dataset feeding the file's artifact (#157). An unknown source ID or ID prefix fails, which keeps out
  records from OpenStreetMap or GVP. Aligned Cliopatria would share Cliopatria's `geo:` and `cliopatria:`
  prefixes, so this check cannot see it: the lock checks keep it out (`test_lock.py`,
  `test_only_the_four_licensed_sources_are_locked`, and `test_no_lock_holds_aligned_cliopatria` below). The check
  reads only the sources a file names; a file that names none is covered by the artifact checks alone;
- an artifact has no published file or no shipped dataset, or a shipped dataset feeds no artifact (#157);
- the curated ranking signals differ from the curated lists `pipeline/events/relevance.py` reads (#157);
- the app imports a font package, or holds a font file, that no shipped font entry covers;
- the inventory and `data/sources.lock.json` (or the fixtures lock) disagree on the dataset sources;
- a licence in a lock has no name and link in the inventory;
- a font's attribution is not copied word for word from the installed package's LICENSE;
- the third-party software notices file (issue #38) is not a root text file, or a licence text kept in the
  repository no longer matches the installed package.
"""

import json
import re
from fnmatch import fnmatchcase
from pathlib import Path

import pytest

import mapbox_vector_tile

from pipeline import cosmos, flows, roads
from pipeline.fetch import roads as roads_fetch
from pipeline.fetch.sources import FIXTURES, LOCK, NOAA_ID, ROOT
from pipeline.publish import guard

INVENTORY = ROOT / "app" / "src" / "credits" / "inventory.json"
APP_SRC = ROOT / "app" / "src"
APP_PUBLIC = ROOT / "app" / "public"
NODE_MODULES = ROOT / "node_modules"
FONT_SUFFIXES = {".woff", ".woff2", ".ttf", ".otf", ".pbf"}
# `@fontsource/<pkg>`, `@fontsource-variable/<pkg>`, bare (its `index.css`) or with a CSS file.
# `@fontsource/<pkg>`, `@fontsource-variable/<pkg>`, bare (its `index.css`), with a CSS file, or a font file imported
# directly from its `files/` folder (`@fontsource/inter/files/inter-latin-600-normal.woff2?url`, issue #10).
FONTSOURCE_IMPORT = re.compile(
    r"""['"](@fontsource(?:-variable)?/[a-z0-9-]+)(?:/([A-Za-z0-9._-]+\.css|files/[A-Za-z0-9._-]+\.(?:woff2?|ttf|otf))(?:\?[a-z]+)?)?['"]""")
CSS_URL = re.compile(r"url\(\s*['\"]?\./files/([^'\")]+)['\"]?\s*\)")
DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
LICENCE_FILE = re.compile(r"^(licen[sc]e|copying)(\.|-|$)", re.IGNORECASE)
# The source of a record by its ID prefix (issue #157). `geo:` keys are Cliopatria geometry rows (`ids.geo_key`).
# A prefix not listed here fails the provenance guard, so a record with a new prefix cannot ship uncredited. A
# source that reuses these prefixes, such as Aligned Cliopatria, is kept out by the lock checks instead.
ID_SOURCES = {"wd": "src:wikidata", "geo": "src:cliopatria", "cliopatria": "src:cliopatria", "noaa-eq": NOAA_ID}


def flows_sources() -> list[dict]:
    return [s for lock in flows.read_locks() for s in lock["sources"]]


def roads_lock() -> dict:
    return json.loads((roads.SOURCE_DIR / roads.LOCK_FILE).read_text(encoding="utf-8"))


def cosmos_lock() -> dict:
    return json.loads((cosmos.SOURCE_DIR / cosmos.LOCK_FILE).read_text(encoding="utf-8"))


def load_inventory() -> dict:
    return json.loads(INVENTORY.read_text(encoding="utf-8"))


def matches(path: str, pattern: str) -> bool:
    """Glob match on `/`-separated paths, where `dir/**` matches everything under `dir/`."""
    if pattern.endswith("/**"):
        return path.startswith(pattern[:-2])
    parts, globs = path.split("/"), pattern.split("/")
    return len(parts) == len(globs) and all(fnmatchcase(p, g) for p, g in zip(parts, globs))


def artifacts_of(path: str, inventory: dict) -> list[str]:
    """The IDs of the inventory artifacts whose file patterns match `path` (issue #157)."""
    return [a["id"] for a in inventory["artifacts"] if any(matches(path, p) for p in a["files"])]


def unmapped_data_files(files: list[str], inventory: dict) -> list[str]:
    """Data files, other than the build's own, that match no artifact or more than one."""
    return [f for f in files if f not in inventory["ownFiles"] and len(artifacts_of(f, inventory)) != 1]


def uncovered_data_files(files: list[str], inventory: dict) -> list[str]:
    """Data files that are neither the build's own files nor part of an artifact a shipped dataset feeds."""
    fed = {a for d in inventory["datasets"] if d["status"] == "shipped" for a in d["artifacts"]}
    return [f for f in files if f not in inventory["ownFiles"] and not set(artifacts_of(f, inventory)) & fed]


def imported_font_css(src: Path = APP_SRC) -> dict[str, set[str]]:
    """`{package: {css file or files/<font file>}}` for every `@fontsource` import under `app/src`."""
    found: dict[str, set[str]] = {}
    for path in src.rglob("*"):
        if path.suffix in {".ts", ".tsx", ".css"} and path.is_file():
            for package, css in FONTSOURCE_IMPORT.findall(path.read_text(encoding="utf-8")):
                found.setdefault(package, set()).add(css or "index.css")
    return found


def uncovered_fonts(imports: dict[str, set[str]], font_files: list[str], inventory: dict) -> list[str]:
    """Font packages and loose font files that no shipped font entry covers."""
    shipped = [f for f in inventory["fonts"] if f["status"] == "shipped"]
    packages = {f["package"] for f in shipped}
    missing = [p for p in sorted(imports) if p not in packages]
    # A font file imported directly must also match its package entry's file patterns.
    for f in shipped:
        for imported in sorted(imports.get(f["package"], ())):
            if imported.startswith("files/") and not any(fnmatchcase(imported[6:], p) for p in f["files"]):
                missing.append(f"{f['package']}/{imported}")
    patterns = [p for f in shipped for p in f["files"]]
    missing += [f for f in font_files if not any(fnmatchcase(Path(f).name, p) for p in patterns)]
    return missing


def _source_ids(value, found: set[str]) -> None:
    """Adds every `sourceId` under `value`, at any depth."""
    if isinstance(value, dict):
        if isinstance(value.get("sourceId"), str):
            found.add(value["sourceId"])
        for v in value.values():
            _source_ids(v, found)
    elif isinstance(value, list):
        for v in value:
            _source_ids(v, found)


NO_PREFIX = "an ID with no prefix"


def id_source(record_id: str) -> str:
    """The source a record ID comes from, by its prefix; `prefix <p>:` for a prefix no source owns, and
    `NO_PREFIX` for an ID without one, so a message never holds a whole ID."""
    prefix, colon, _ = record_id.partition(":")
    if not colon:
        return NO_PREFIX
    return ID_SOURCES.get(prefix, f"prefix {prefix}:")


def tile_feature_ids(path: Path) -> set[str]:
    """The `id` property of every feature in every tile of a `.pmtiles` archive."""
    texts = guard.file_texts(path)
    next(texts, None)  # the metadata
    return {f["properties"]["id"] for data in texts for layer in mapbox_vector_tile.decode(data).values()
            for f in layer["features"] if isinstance(f["properties"].get("id"), str)}


def cited_sources(folder: Path, files: list[str], own: list[str] | None = None) -> dict[str, set[str]]:
    """`{file: sources}`: the sources each published file cites (issue #157). A file cites
    - every `sourceId` it holds (event and detail records);
    - the `sources` of a `RegionGrid` record;
    - the source of every record's own ID, by prefix (`ID_SOURCES`): an envelope record's `id`, a redirect's
      `from` and `to`, a GeoJSON or tile feature's `id` property;
    - for a search entry, the sources its detail record cites.
    IDs a record only points at (`entityIds`, `relatedIds` and the like) cite nothing.

    The build's own files (`own`, default the inventory's `ownFiles`) are skipped. `ownFiles` holds only
    `sources.json`, the credit list itself: its `Source` records carry `src:` IDs that name sources rather than
    cite them (`test_own_files_are_only_the_credit_list` pins this). A file added to `ownFiles` must not carry
    records from a source, or this skip would hide them."""
    own = load_inventory()["ownFiles"] if own is None else own
    details: dict[str, set[str]] = {}
    for f in files:
        if f.startswith("details/"):
            for d in json.loads((folder / f).read_text(encoding="utf-8"))["records"]:
                _source_ids(d["record"], details.setdefault(d["record"]["id"], set()))
    out: dict[str, set[str]] = {}
    for f in files:
        if f in own:
            continue
        path, found = folder / f, set()
        if path.suffix == ".pmtiles":
            found |= {id_source(i) for i in tile_feature_ids(path)}
        elif path.suffix in {".json", ".geojson"}:
            doc = json.loads(path.read_text(encoding="utf-8"))
            _source_ids(doc, found)
            if isinstance(doc, dict) and doc.get("kind") in ("Roads", "Flows"):  # both list their sources as `sources[].id` (#270); a trade flow takes its points from two that no segment cites
                found |= {s["id"] for s in doc["sources"]}
            if isinstance(doc, dict) and doc.get("type") == "FeatureCollection":
                found |= {id_source(ft["properties"]["id"]) for ft in doc["features"]
                          if isinstance((ft.get("properties") or {}).get("id"), str)}
            elif isinstance(doc, dict) and "kind" in doc and isinstance(doc.get("records"), list):
                for _, r in guard.flatten(doc):
                    found |= {id_source(r[k]) for k in ("id", "from", "to") if isinstance(r.get(k), str)}
                    if doc["kind"] == "RegionGrid":
                        found |= set(r["sources"])
                    if doc["kind"] == "SearchEntry":
                        found |= details.get(r["id"], set())
        out[f] = found
    return out


def artifact_of(path: str, inventory: dict) -> str:
    """The artifact a published file belongs to, for messages; its top folder when it matches none."""
    found = artifacts_of(path, inventory)
    return found[0] if found else path.split("/")[0]


def uncredited(cited: dict[str, set[str]], inventory: dict) -> list[str]:
    """One line per source that files cite without the inventory crediting it for them: a source that is not
    a shipped dataset, or one that does not list the file's artifact. Grouped by artifact with file counts,
    never a record ID."""
    shipped = {d["id"]: d for d in inventory["datasets"] if d["status"] == "shipped"}
    missing: dict[str, dict[str, int]] = {}
    for f, sources in cited.items():
        artifact = artifact_of(f, inventory)
        for s in sources:
            if s not in shipped or artifact not in shipped[s]["artifacts"]:
                counts = missing.setdefault(s, {})
                counts[artifact] = counts.get(artifact, 0) + 1
    return [f"{s} is cited by files it is not credited for: "
            + ", ".join(f"{a} ({n} {'file' if n == 1 else 'files'})" for a, n in sorted(counts.items()))
            for s, counts in sorted(missing.items())]


def font_files_in_app() -> list[str]:
    """Font or glyph files kept in the app's own sources or public folder (none in M1)."""
    roots = [APP_SRC, APP_PUBLIC]
    return sorted(p.relative_to(ROOT).as_posix() for r in roots if r.is_dir() for p in r.rglob("*")
                  if p.suffix in FONT_SUFFIXES)


# --- Datasets ---------------------------------------------------------------------------------------


def test_every_published_data_file_belongs_to_a_shipped_source(fixture_build):
    _, written = fixture_build
    assert written, "the fixture build wrote nothing"
    assert uncovered_data_files(written, load_inventory()) == []


def test_a_data_file_without_a_source_is_reported():
    files = ["basemap/land.geojson", "sources.json", "mystery/new-layer.json", "basemap/deeper/x.geojson"]
    assert uncovered_data_files(files, load_inventory()) == ["mystery/new-layer.json", "basemap/deeper/x.geojson"]


def test_every_published_data_file_is_in_exactly_one_artifact(fixture_build):
    """Issue #157: each file has one artifact, so the view can say what each source is used for."""
    _, written = fixture_build
    assert unmapped_data_files(written, load_inventory()) == []


def test_a_data_file_in_no_artifact_or_in_two_is_reported():
    inventory = load_inventory()
    inventory["artifacts"].append({"id": "twice", "files": ["events/**"]})
    files = ["sources.json", "regions.json", "mystery/new.pmtiles", "events/index.json"]
    assert unmapped_data_files(files, inventory) == ["mystery/new.pmtiles", "events/index.json"]


def test_the_review_file_is_in_no_artifact_and_credited_to_no_source():
    """Issue #157 with #152: the review file is a build input, never published. Were a copy of it written under
    `public/data`, it would be in no artifact, so the artifact check would fail before any credit."""
    inventory = load_inventory()
    files = ["review/reviewed.json", "reviewed.json", "data/review/reviewed.json"]
    assert unmapped_data_files(files, inventory) == files
    assert uncovered_data_files(files, inventory) == files


def test_every_artifact_has_published_files(fixture_build):
    """Issue #157: an artifact whose patterns match nothing the build writes is stale."""
    _, written = fixture_build
    inventory = load_inventory()
    found = {a for f in written for a in artifacts_of(f, inventory)}
    # `reference` is the OpenStreetMap extract (#61), which only a snapshot holds: the fixtures carry no OpenStreetMap
    # data. `test_osm.py` builds it from a lock that has the source.
    assert [a["id"] for a in inventory["artifacts"] if a["id"] not in found] == ["reference"]


def test_artifacts_and_the_datasets_feeding_them_agree():
    """Issue #157: every artifact has a shipped dataset, every shipped dataset feeds an artifact, and a dataset
    names only known artifacts, each once. A planned dataset feeds none."""
    inventory = load_inventory()
    ids = [a["id"] for a in inventory["artifacts"]]
    assert len(set(ids)) == len(ids)
    fed = set()
    for d in inventory["datasets"]:
        assert set(d["artifacts"]) <= set(ids), d["id"]
        assert len(set(d["artifacts"])) == len(d["artifacts"]), d["id"]
        if d["status"] == "shipped":
            assert d["artifacts"], f"{d['id']} is shipped but feeds no artifact"
            fed |= set(d["artifacts"])
        else:
            assert d["artifacts"] == [], f"{d['id']} is planned but feeds artifacts"
    assert fed == set(ids)


def test_a_planned_source_does_not_cover_files():
    inventory = load_inventory()
    for d in inventory["datasets"]:
        if d["id"] == "src:naturalearth":
            d["status"] = "planned"
    assert uncovered_data_files(["basemap/land.geojson"], inventory) == ["basemap/land.geojson"]


def test_every_source_a_published_file_cites_is_credited_for_that_file(fixture_build):
    """Issue #157, AC-15 complete for M3: a source that feeds a file must be credited for it, not only some
    source. NOAA feeds events, details, search and the redirect map."""
    out, written = fixture_build
    cited = cited_sources(out, written)
    inventory = load_inventory()
    noaa_artifacts = {artifact_of(f, inventory) for f, sources in cited.items() if NOAA_ID in sources}
    assert noaa_artifacts == {"events", "details", "search", "redirects"}, "the fixture build ships no NOAA record"
    assert uncredited(cited, inventory) == []


def test_the_cosmology_files_are_credited_to_planck_and_each_shipped_image(fixture_build):
    """Issue #196: `cosmos/epochs.json` cites Planck for its rows and each image's source for the image, and the
    inventory credits each of them for the `cosmos` artifact."""
    out, written = fixture_build
    cosmos_files = [f for f in written if f.startswith("cosmos/")]
    assert "cosmos/epochs.json" in cosmos_files
    cited = cited_sources(out, cosmos_files)
    doc = json.loads((out / "cosmos" / "epochs.json").read_text(encoding="utf-8"))
    assert cited["cosmos/epochs.json"] == {cosmos.PLANCK_ID, *(i["sourceId"] for i in doc["images"])}
    assert uncredited(cited, load_inventory()) == []
    fed = {d["id"] for d in load_inventory()["datasets"] if "cosmos" in d["artifacts"]}
    assert fed == {s["id"] for s in cosmos_lock()["sources"]}


def test_the_cosmology_table_is_outside_the_critical_data():
    """Issue #196, D1: the table loads lazily. The app's eager data list is `app/src/data/*.ts`; none names `cosmos/`."""
    for path in (APP_SRC / "data").rglob("*.ts"):
        if path.name.endswith(".test.ts"):
            continue  # tests are not shipped; fileGuards.test.ts names cosmos fixtures (#255)
        assert "cosmos/" not in path.read_text(encoding="utf-8"), path.name


def _write(folder: Path, rel: str, doc) -> None:
    (folder / rel).parent.mkdir(parents=True, exist_ok=True)
    (folder / rel).write_text(json.dumps(doc), encoding="utf-8")


def test_the_provenance_scan_reads_source_ids_id_prefixes_and_search_details(tmp_path):
    event = {"id": "noaa-eq:1", "entityIds": ["cliopatria:Pointed%20At"], "sources": [{"sourceId": NOAA_ID, "locator": "1"}]}
    _write(tmp_path, "events/1500-1550.json", {"kind": "HistoricalEvent", "records": [event]})
    _write(tmp_path, "details/00.json", {"kind": "DetailShard", "records": [
        {"kind": "entity", "record": {"id": "wd:Q1", "sources": [{"sourceId": "src:cliopatria"}]}}]})
    _write(tmp_path, "search/q.json", {"kind": "SearchEntry", "records": [{"id": "wd:Q1", "k": 1, "n": {"en": "X"}}]})
    _write(tmp_path, "redirects.json", {"kind": "Redirect", "records": [{"from": "noaa-eq:2", "to": "wd:Q2#P585"}]})
    _write(tmp_path, "regions.json", {"kind": "RegionGrid", "records": [{"sources": ["src:naturalearth"]}]})
    _write(tmp_path, "polities/era_0_1000.labels.json", {"type": "FeatureCollection", "features": [
        {"type": "Feature", "properties": {"id": "geo:0123456789abcdef", "e": "wd:Q3"}}]})
    files = ["events/1500-1550.json", "details/00.json", "search/q.json", "redirects.json", "regions.json",
             "polities/era_0_1000.labels.json"]
    assert cited_sources(tmp_path, files) == {
        "events/1500-1550.json": {NOAA_ID},  # the entity it points at cites nothing
        "details/00.json": {"src:cliopatria", "src:wikidata"},
        "search/q.json": {"src:cliopatria", "src:wikidata"},
        "redirects.json": {NOAA_ID, "src:wikidata"},
        "regions.json": {"src:naturalearth"},
        "polities/era_0_1000.labels.json": {"src:cliopatria"},
    }


def test_own_files_are_only_the_credit_list():
    """`cited_sources` skips `ownFiles`; that is safe only while it holds `sources.json` alone (#157)."""
    assert load_inventory()["ownFiles"] == ["sources.json"]


def test_the_credit_list_cites_nothing_but_a_src_id_elsewhere_still_fails(tmp_path):
    """#157: `sources.json` names every source by its `src:` ID, so it is skipped. The same record anywhere else
    is an unknown `src:` prefix and fails."""
    doc = {"schemaVersion": 1, "kind": "Source", "records": [{"id": "src:cliopatria", "title": "Cliopatria"}]}
    _write(tmp_path, "sources.json", doc)
    _write(tmp_path, "events/x.json", doc)
    cited = cited_sources(tmp_path, ["sources.json", "events/x.json"])
    assert cited == {"events/x.json": {"prefix src:"}}
    assert uncredited(cited, load_inventory()) == ["prefix src: is cited by files it is not credited for: events (1 file)"]


def test_a_source_cited_where_it_is_not_credited_is_reported_by_artifact():
    inventory = load_inventory()
    for d in inventory["datasets"]:
        if d["id"] == "src:wikidata":
            d["artifacts"].remove("redirects")
    cited = {"redirects.json": {"src:wikidata"}, "events/a.json": {"src:wikidata"}, "polities/x.pmtiles": {"src:cliopatria"},
             "events/b.json": {"src:osm-protomaps"}, "events/c.json": {"src:osm-protomaps", "prefix test:"}}
    assert uncredited(cited, inventory) == [
        "prefix test: is cited by files it is not credited for: events (1 file)",
        "src:osm-protomaps is cited by files it is not credited for: events (2 files)",
        "src:wikidata is cited by files it is not credited for: redirects (1 file)",
    ]


def test_an_id_is_mapped_to_its_source_without_leaking_into_messages():
    assert [id_source(i) for i in ("wd:Q1#P585", "geo:0123456789abcdef", "noaa-eq:7", "test:x", "Q1")] == [
        "src:wikidata", "src:cliopatria", NOAA_ID, "prefix test:", NO_PREFIX]
    assert uncredited({"events/a.json": {id_source("Q1")}}, load_inventory()) == [
        "an ID with no prefix is cited by files it is not credited for: events (1 file)"]


@pytest.mark.parametrize("lock_path", [LOCK, FIXTURES / "fixtures.lock.json"], ids=["snapshot", "fixtures"])
def test_no_lock_holds_aligned_cliopatria(lock_path):
    """Issue #157: Aligned Cliopatria would share Cliopatria's ID prefixes, so the provenance check cannot see it.
    The locks are what keep it out until its terms are confirmed (design 3.4, open question 2)."""
    text = lock_path.read_text(encoding="utf-8").lower()
    assert "aligned" not in text


@pytest.mark.parametrize("lock_path", [LOCK, FIXTURES / "fixtures.lock.json"], ids=["snapshot", "fixtures"])
def test_shipped_datasets_are_exactly_the_lock_sources(lock_path):
    """The cosmology snapshot (#196) has its own committed lock, so its sources are added to either lock's."""
    lock = json.loads(lock_path.read_text(encoding="utf-8"))
    shipped = sorted(d["id"] for d in load_inventory()["datasets"] if d["status"] == "shipped")
    # The ICS chart has its own lock until a snapshot release carries it (issue #199); Macrostrat is in both, since
    # the snapshot of #202 holds it, and counts once.
    geologic = json.loads(GEOLOGIC_LOCK.read_text(encoding="utf-8"))["sources"]
    # An optional source (photos, #130) may be missing from a lock written before it; the inventory still ships it.
    from pipeline.fetch.sources import OPTIONAL_SOURCES
    expected = sorted({*(s["id"] for s in lock["sources"]), *(s["id"] for s in geologic),
                       *(s["id"] for s in cosmos_lock()["sources"]), *(s["id"] for s in flows_sources()),
                       *(s["id"] for s in roads_lock()["sources"])})
    assert [s for s in shipped if s not in OPTIONAL_SOURCES] == [s for s in expected if s not in OPTIONAL_SOURCES]
    assert [s for s in shipped if s in OPTIONAL_SOURCES and s in expected] == [s for s in expected if s in OPTIONAL_SOURCES]


@pytest.mark.parametrize("lock_path", [LOCK, FIXTURES / "fixtures.lock.json"], ids=["snapshot", "fixtures"])
def test_every_lock_licence_has_a_name_and_https_link(lock_path):
    licences = load_inventory()["licences"]
    for source in [*json.loads(lock_path.read_text(encoding="utf-8"))["sources"], *cosmos_lock()["sources"]]:
        entry = licences.get(source["license"])
        assert entry, f"{source['id']}: licence {source['license']} is not in the inventory"
        assert entry["name"].strip() and entry["url"].startswith("https://")


# --- Fonts ------------------------------------------------------------------------------------------


def test_every_imported_font_and_font_file_has_a_shipped_entry():
    imports = imported_font_css()
    assert imports, "no @fontsource import found: the scan is broken"
    assert uncovered_fonts(imports, font_files_in_app(), load_inventory()) == []


def test_the_scan_finds_bare_and_variable_fontsource_imports(tmp_path):
    (tmp_path / "a.ts").write_text("import '@fontsource/roboto';\nimport '@fontsource-variable/inter/wght.css';\n",
                                   encoding="utf-8")
    (tmp_path / "b.css").write_text("@import '@fontsource/inter/400.css';\n", encoding="utf-8")
    assert imported_font_css(tmp_path) == {
        "@fontsource/roboto": {"index.css"}, "@fontsource-variable/inter": {"wght.css"}, "@fontsource/inter": {"400.css"}}
    assert uncovered_fonts(imported_font_css(tmp_path), [], load_inventory()) == [
        "@fontsource-variable/inter", "@fontsource/roboto"]


def test_the_scan_finds_font_files_imported_directly(tmp_path):
    (tmp_path / "fonts.ts").write_text(
        "import latin from '@fontsource/inter/files/inter-latin-600-normal.woff2?url';\n"
        "import x from '@fontsource/roboto/files/roboto-latin-400-normal.woff2';\n", encoding="utf-8")
    imports = imported_font_css(tmp_path)
    assert imports == {"@fontsource/inter": {"files/inter-latin-600-normal.woff2"},
                       "@fontsource/roboto": {"files/roboto-latin-400-normal.woff2"}}
    assert uncovered_fonts(imports, [], load_inventory()) == ["@fontsource/roboto"]


def test_a_directly_imported_file_outside_the_entry_patterns_is_reported():
    imports = {"@fontsource/inter": {"files/other-latin-600-normal.woff2", "files/inter-latin-600-normal.woff2"}}
    assert uncovered_fonts(imports, [], load_inventory()) == ["@fontsource/inter/files/other-latin-600-normal.woff2"]


def test_the_map_label_fonts_are_found_by_the_scan():
    """`app/src/map/fonts.ts` imports Inter files directly; the scan must see them (review of #37)."""
    files = imported_font_css().get("@fontsource/inter", set())
    assert "files/inter-latin-600-normal.woff2" in files


def test_an_unlisted_font_is_reported():
    imports = {"@fontsource/inter": {"400.css"}, "@fontsource/roboto": {"400.css"}}
    assert uncovered_fonts(imports, ["app/public/fonts/Noto Sans Regular/0-255.pbf"], load_inventory()) == [
        "@fontsource/roboto", "app/public/fonts/Noto Sans Regular/0-255.pbf"]


def test_every_shipped_font_is_imported_and_its_files_match_the_entry():
    imports = imported_font_css()
    for font in (f for f in load_inventory()["fonts"] if f["status"] == "shipped"):
        assert font["package"] in imports, f"{font['id']} is listed as shipped but never imported"
        package = NODE_MODULES / font["package"]
        assert package.is_dir(), f"{package} is missing: run npm ci"
        for css in imports[font["package"]]:
            if css.startswith("files/"):
                # A font file imported directly: it must exist and match the entry's patterns.
                assert (package / css).is_file(), f"{package / css} is missing"
                assert any(fnmatchcase(css[6:], p) for p in font["files"]), f"{css} is not in {font['id']} files"
                continue
            files = CSS_URL.findall((package / css).read_text(encoding="utf-8"))
            assert files, f"{font['package']}/{css} names no font file"
            for name in files:
                assert any(fnmatchcase(name, p) for p in font["files"]), f"{name} is not in {font['id']} files"


def test_font_licence_and_attribution_are_copied_from_the_package():
    for font in (f for f in load_inventory()["fonts"] if f["status"] == "shipped"):
        package = NODE_MODULES / font["package"]
        meta = json.loads((package / "package.json").read_text(encoding="utf-8"))
        assert meta["license"] == font["license"]
        assert font["attribution"] in (package / "LICENSE").read_text(encoding="utf-8")


# --- Third-party software (issue #38) ---------------------------------------------------------------


def test_the_software_notices_file_is_a_root_text_file_no_one_else_writes():
    inventory = load_inventory()
    name = inventory["software"]["file"]
    # At the site root: outside /assets (cached as immutable) and /data (data rules), served as text/plain.
    assert re.fullmatch(r"[a-z0-9-]+\.txt", name), name
    assert not (APP_PUBLIC / name).exists(), f"app/public/{name} would hide the file the build writes"
    assert name not in inventory["ownFiles"]


def test_the_software_allowlist_is_the_decided_one():
    assert load_inventory()["software"]["allowed"] == ["MIT", "ISC", "BSD-2-Clause", "BSD-3-Clause", "Apache-2.0"]


def test_every_kept_licence_text_is_for_the_installed_version_of_a_package_without_one():
    texts = load_inventory()["software"]["texts"]
    assert texts, "no kept licence text: pmtiles ships none, so the scan or the inventory is broken"
    for name, kept in texts.items():
        package = NODE_MODULES / name
        meta = json.loads((package / "package.json").read_text(encoding="utf-8"))
        assert meta["version"] == kept["version"], f"{name} is now {meta['version']}: check its licence again"
        shipped = [p.name for p in package.iterdir() if LICENCE_FILE.match(p.name)]
        assert shipped == [], f"{name} now ships {shipped}: remove its kept text"
        assert (ROOT / kept["file"]).read_text(encoding="utf-8").strip(), kept["file"]
        assert kept["fact"].strip() and kept["url"].startswith("https://") and DATE.match(kept["checked"]), name


# --- Inventory --------------------------------------------------------------------------------------


def test_every_entry_says_where_its_facts_come_from():
    inventory = load_inventory()
    entries = inventory["datasets"] + inventory["fonts"]
    assert len({e["id"] for e in entries}) == len(entries)
    for e in entries:
        assert e["status"] in {"shipped", "planned"}
        assert e["evidence"], f"{e['id']} has no evidence"
        for ev in e["evidence"]:
            assert ev["fact"].strip() and ev["url"].startswith("https://") and DATE.match(ev["checked"]), e["id"]
        if e["status"] == "planned":
            assert e.get("files", e.get("artifacts")) == [], f"{e['id']} is planned but lists bundled files"
        if "license" not in e:  # a shipped dataset: its licence and attribution come from the lock
            assert e["status"] == "shipped" and e["id"].startswith("src:"), e["id"]
        elif e["license"] is not None:
            assert e["license"] in inventory["licences"] and e["attribution"].strip(), e["id"]
        else:
            assert e.get("licenseNote", "").strip(), f"{e['id']} has no licence and no note saying why"


def test_the_signals_are_the_curated_lists_relevance_reads():
    """Issue #157: the view lists every curated-inclusion input of `relevance` (design 3.7): each property in
    `CURATED_PROPERTIES` and NOAA's significant list. A new curated property fails here until it is credited.
    Each signal takes its licence from the lock source it comes through."""
    from pipeline.events.relevance import CURATED_PROPERTIES
    inventory = load_inventory()
    signals = inventory["signals"]
    assert [s["id"] for s in signals] == [*CURATED_PROPERTIES, "noaa-significant"]
    lock = {s["id"]: s for s in json.loads(LOCK.read_text(encoding="utf-8"))["sources"]}
    shipped = {d["id"] for d in inventory["datasets"] if d["status"] == "shipped"}
    for s in signals:
        assert s["via"] in shipped and s["license"] == lock[s["via"]]["license"], s["id"]
        # The shown name is the source's own words: in its lock title or attribution.
        assert s["viaName"] in lock[s["via"]]["title"] + " " + lock[s["via"]]["attribution"], s["id"]
        assert s["title"].strip() and s["url"].startswith("https://"), s["id"]
        assert s["evidence"], s["id"]
        for ev in s["evidence"]:
            assert ev["fact"].strip() and ev["url"].startswith("https://") and DATE.match(ev["checked"]), s["id"]


def test_noaa_is_credited_with_its_licence_citation_and_own_terms(fixture_build):
    """Issue #52, AC-15: sources.json lists NOAA NCEI with its licence and citation, and the credits view links
    its public-domain licence to NCEI's Open Data Policy, not to the Natural Earth terms the ID shares."""
    from pipeline.fetch.sources import NOAA_ID, SOURCES, noaa_citation
    records = {r["id"]: r for r in json.loads((fixture_build[0] / "sources.json").read_text(encoding="utf-8"))["records"]}
    noaa = records[NOAA_ID]
    assert noaa["license"] == "LicenseRef-PublicDomain"
    assert noaa["citation"] == noaa_citation(noaa["retrieved"])
    assert noaa["title"] == "NCEI/WDS Global Significant Earthquake Database"
    entry = next(d for d in load_inventory()["datasets"] if d["id"] == NOAA_ID)
    assert entry["status"] == "shipped"
    assert entry["artifacts"] == ["events", "details", "search", "redirects"]  # #157
    assert entry["licenseUrl"] == SOURCES[NOAA_ID]["licenseUrl"]
    assert "licenseUrl" not in next(d for d in load_inventory()["datasets"] if d["id"] == "src:naturalearth")


# --- The plate models (issue #200) ---------------------------------------------------------------------------


def test_the_two_plate_models_are_credited_for_the_slices_with_cc_by_4_0(fixture_build):
    """Done when: the credits list Müller 2019 and Merdith 2021 (CC BY 4.0). Every slice and the index cite the model
    they come from, and the inventory credits that model for the `paleogeography` artifact."""
    out, written = fixture_build
    inventory = load_inventory()
    datasets = {d["id"]: d for d in inventory["datasets"]}
    for source_id in ("src:gplates-muller2019", "src:gplates-merdith2021"):
        assert datasets[source_id]["status"] == "shipped" and "paleogeography" in datasets[source_id]["artifacts"]
        assert datasets[source_id]["evidence"], "a shipped source says where its licence was checked"
    sources = {r["id"]: r for r in json.loads((out / "sources.json").read_text(encoding="utf-8"))["records"]}
    for source_id in ("src:gplates-muller2019", "src:gplates-merdith2021"):
        assert sources[source_id]["license"] == "CC-BY-4.0" and sources[source_id]["citation"]
        assert sources[source_id]["changes"] == ["fixture_cut", "plate_reconstructed", "paleo_simplified"]
    paleo_files = [f for f in written if f.startswith("paleo/")]
    assert len(paleo_files) == 6
    cited = cited_sources(out, paleo_files)
    assert cited["paleo/muller2019/0.json"] == {"src:gplates-muller2019"}
    assert cited["paleo/merdith2021/260.json"] == {"src:gplates-merdith2021"}
    assert cited["paleo/index.json"] == {"src:gplates-muller2019", "src:gplates-merdith2021"}
    assert uncredited(cited, inventory) == []


# --- The fossil occurrences (issue #202) -----------------------------------------------------------------------


def test_the_fossil_counts_credit_pbdb_cc0_macrostrat_and_the_two_plate_models(fixture_build):
    """Done when: the credits list the Paleobiology Database (CC0) and Macrostrat (CC BY 4.0). The one published file
    cites the three sources it draws on, and the inventory credits each of them for the `pbdb` artifact."""
    out, written = fixture_build
    inventory = load_inventory()
    datasets = {d["id"]: d for d in inventory["datasets"]}
    assert "pbdb" in {a["id"] for a in inventory["artifacts"]}
    for source_id in ("src:pbdb", "src:macrostrat-intervals", "src:gplates-muller2019", "src:gplates-merdith2021"):
        assert datasets[source_id]["status"] == "shipped" and "pbdb" in datasets[source_id]["artifacts"]
        assert datasets[source_id]["evidence"], "a shipped source says where its licence was checked"
    sources = {r["id"]: r for r in json.loads((out / "sources.json").read_text(encoding="utf-8"))["records"]}
    assert sources["src:pbdb"]["license"] == "CC0-1.0"
    assert sources["src:pbdb"]["changes"] == ["fixture_cut", "occurrences_binned", "first_appearance_derived"]
    assert sources["src:commons"]["changes"] == ["fixture_cut", "photo_resized"], "the photo credit says the thumbnails are scaled copies"
    assert sources["src:macrostrat-intervals"]["license"] == "CC-BY-4.0"
    assert "changes" not in sources["src:macrostrat-intervals"]  # its files are the real ones, not a cut
    files = [f for f in written if f.startswith("pbdb/")]
    assert files == ["pbdb/occurrences.json"]
    cited = cited_sources(out, files)
    assert cited["pbdb/occurrences.json"] == {"src:pbdb", "src:macrostrat-intervals", "src:gplates-muller2019",
                                              "src:gplates-merdith2021"}
    assert uncredited(cited, inventory) == []


def test_the_flows_file_cites_its_sources_which_the_inventory_credits_for_it(fixture_build):
    """Issue #270: `flows/flows.json` lists five sources: Wikidata for the voyages, the foundations and some harbours (CC0), the
    Dutch-Asiatic Shipping register and the GLOBALISE gazetteer (CC BY 4.0). The inventory credits each for the `flows` artifact and
    `sources.json` says what DIORAMA changed."""
    out, written = fixture_build
    inventory = load_inventory()
    datasets = {d["id"]: d for d in inventory["datasets"]}
    assert "flows" in {a["id"] for a in inventory["artifacts"]}
    sources = {r["id"]: r for r in json.loads((out / "sources.json").read_text(encoding="utf-8"))["records"]}
    listed = {"src:wikidata-expeditions": ("CC0-1.0", ["great_circle_arc", "points_rounded"]), "src:wikidata-mother-houses": ("CC0-1.0", ["great_circle_arc", "points_rounded"]),
              "src:das-voyages": ("CC-BY-4.0", ["voyages_grouped", "great_circle_arc"]), "src:globalise-places": ("CC-BY-4.0", ["points_rounded"]),
              "src:wikidata-harbours": ("CC0-1.0", ["points_rounded"])}
    for source_id, (licence, changes) in listed.items():
        assert datasets[source_id]["status"] == "shipped" and datasets[source_id]["artifacts"] == ["flows"]
        assert datasets[source_id]["evidence"], "a shipped source says where its licence was checked"
        assert sources[source_id]["license"] == licence
        assert sources[source_id]["changes"] == changes
    files = [f for f in written if f.startswith("flows/")]
    assert files == ["flows/flows.json"]
    cited = cited_sources(out, files)
    assert cited["flows/flows.json"] == set(listed)
    assert uncredited(cited, inventory) == []
    # The two sources of the ports' points are cited by no segment. The file's own list must still ask for their credit.
    doc = json.loads((out / "flows" / "flows.json").read_text(encoding="utf-8"))
    points = {"src:globalise-places", "src:wikidata-harbours"}
    assert {s["sourceId"] for f in doc["flows"] for s in f["segments"]} == set(listed) - points
    for source_id in points:
        without = {**inventory, "datasets": [d for d in inventory["datasets"] if d["id"] != source_id]}
        assert [line.split(" ")[0] for line in uncredited(cited, without)] == [source_id]


def decimals(value) -> int:
    """The most decimals of any number in nested lists of coordinates."""
    if isinstance(value, list):
        return max(map(decimals, value))
    return len(repr(float(value)).partition(".")[2].rstrip("0"))


def test_the_credits_state_the_precision_of_the_published_coordinates(fixture_build):
    """Issues #270 and #378: `points_rounded` and `lines_rounded` name the precision of the pipeline's own constant, and the published
    coordinates have it. `rounded` speaks of the borders' label points."""
    out, _ = fixture_build
    flows_doc, roads_doc = (json.loads((out / f / f"{f}.json").read_text(encoding="utf-8")) for f in ("flows", "roads"))
    points = [f[end]["point"] for f in flows_doc["flows"] for end in ("from", "to")]
    lines = [road[roads_doc["columns"].index("lines")] for road in roads_doc["roads"]]
    for code, digits, published in (("points_rounded", flows.POSITION_DIGITS, points), ("lines_rounded", roads_fetch.POSITION_DIGITS, lines)):
        assert decimals(published) == digits, code
        degrees = f"{10 ** -digits:.{digits}f}"
        metres = float(f"{111_195 * 10 ** -digits:.2g}")  # one degree of a great circle on a sphere of 6,371 km
        size = f"{metres / 1000:.0f} km" if metres >= 1000 else f"{metres:.0f} m"
        for lang, words in (("en", f"{degrees} degree (about {size})"), ("it", f"{degrees.replace('.', ',')} gradi (circa {size})")):
            catalogue = json.loads((ROOT / "app" / "src" / "i18n" / f"{lang}.json").read_text(encoding="utf-8"))
            assert words in catalogue[f"credits.change.{code}"], (code, lang)


def test_the_credits_state_the_tolerance_the_roads_are_simplified_to():
    """Issue #378: `lines_simplified` names the tolerance of the pipeline's constant, with which the committed roads were reduced.
    `simplified` speaks of the borders' tiles."""
    assert roads.read_lock()["origin"]["simplifyMetres"] == roads_fetch.SIMPLIFY_METRES
    for lang, words in (("en", "at most {} m."), ("it", "massimo di {} m.")):
        catalogue = json.loads((ROOT / "app" / "src" / "i18n" / f"{lang}.json").read_text(encoding="utf-8"))
        assert words.format(f"{roads_fetch.SIMPLIFY_METRES:.0f}") in catalogue["credits.change.lines_simplified"], lang


def test_the_roads_file_cites_itinere_which_the_inventory_credits_for_it(fixture_build):
    """Issue #270 PR 3: `roads/roads.json` lists its one source, `src:itinere` (CC BY 4.0, which asks for attribution). The
    inventory credits that source for the `roads` artifact with where the licence was checked, and `sources.json` says
    what DIORAMA changed: simplified, rounded, astronomical years, and the span given to undated roads."""
    out, written = fixture_build
    inventory = load_inventory()
    datasets = {d["id"]: d for d in inventory["datasets"]}
    assert "roads" in {a["id"] for a in inventory["artifacts"]}
    assert datasets["src:itinere"]["status"] == "shipped" and datasets["src:itinere"]["artifacts"] == ["roads"]
    assert datasets["src:itinere"]["evidence"], "a shipped source says where its licence was checked"
    sources = {r["id"]: r for r in json.loads((out / "sources.json").read_text(encoding="utf-8"))["records"]}
    assert sources["src:itinere"]["license"] == "CC-BY-4.0" and "10.1038/s41597-025-06140-z" in sources["src:itinere"]["citation"]
    assert sources["src:itinere"]["changes"] == ["bce_to_astronomical", "lines_rounded", "lines_simplified", "dated_by_span"]
    files = [f for f in written if f.startswith("roads/")]
    assert files == ["roads/roads.json"]
    doc = json.loads((out / "roads" / "roads.json").read_text(encoding="utf-8"))
    assert {s["id"] for s in doc["sources"]} == {"src:itinere"}
    cited = cited_sources(out, files)
    assert cited["roads/roads.json"] == {"src:itinere"}
    assert uncredited(cited, inventory) == []


def test_pygplates_is_a_pinned_build_only_tool_the_notices_do_not_ship():
    """The owner's ruling on #200: GPL-2.0 is fine for a build tool that does not ship, recorded as build-only."""
    tools = {t["name"]: t for t in load_inventory()["software"]["buildTools"]}
    pin = next(line for line in (ROOT / "pipeline" / "requirements.txt").read_text(encoding="utf-8").splitlines()
               if line.startswith("pygplates=="))
    # No environment marker: 1.1.0 has wheels for every platform the build runs on, so each venv checks the pin.
    assert tools["pygplates"]["version"] == pin.strip().removeprefix("pygplates==")
    assert tools["pygplates"]["license"] == "GPL-2.0-only" and "never shipped" in tools["pygplates"]["fact"]
    assert "GPL-2.0-only" not in load_inventory()["software"]["allowed"]

def test_the_photos_are_credited_to_commons_for_media_and_details(fixture_build):
    """#130, AC-15: `media/**` is its own artifact, credited to Wikimedia Commons with the per-file licence."""
    from pipeline.fetch.sources import COMMONS_ID
    records = {r["id"]: r for r in json.loads((fixture_build[0] / "sources.json").read_text(encoding="utf-8"))["records"]}
    assert records[COMMONS_ID]["license"] == "LicenseRef-WikimediaCommons-PerFile"
    entry = next(d for d in load_inventory()["datasets"] if d["id"] == COMMONS_ID)
    assert entry["artifacts"] == ["media", "details"]
    assert load_inventory()["licences"][records[COMMONS_ID]["license"]]["url"].startswith("https://")
    assert (fixture_build[0] / "media").is_dir()


# --- Geologic time scale (issue #197) ----------------------------------------------------------------


GEOLOGIC_LOCK = FIXTURES / "geologic" / "geologic.lock.json"


def test_the_geologic_sources_are_credited_with_licence_attribution_and_version():
    """Macrostrat and the ICS chart (both CC BY 4.0, #211; the chart itself is not redistributed) are shipped datasets of the `geologic`
    artifact (and Macrostrat of `pbdb` too, #202), with the text the fixture lock records. Their lock is `fixtures/raw/geologic/geologic.lock.json`
    until a snapshot release carries them in `data/sources.lock.json` (issue #199)."""
    inventory = load_inventory()
    datasets = {d["id"]: d for d in inventory["datasets"]}
    lock = {e["id"]: e for e in json.loads(GEOLOGIC_LOCK.read_text(encoding="utf-8"))["sources"]}
    assert sorted(lock) == ["src:ics-chart", "src:macrostrat-intervals"]
    for source_id, entry in lock.items():
        dataset = datasets[source_id]
        assert dataset["status"] == "shipped" and dataset["artifacts"] == (["geologic", "pbdb", "life"] if source_id == "src:macrostrat-intervals" else ["geologic"])  # life: #247
        assert dataset["license"] == entry["license"] and dataset["attribution"] == entry["attribution"]
        assert dataset["url"] == entry["url"] and dataset["evidence"]
        assert all(e["fact"] and e["url"].startswith("https://") and DATE.match(e["checked"]) for e in dataset["evidence"])
        known = inventory["licences"][entry["license"]]
        assert known["name"].strip() and known["url"].startswith("https://")
    assert lock["src:macrostrat-intervals"]["license"] == "CC-BY-4.0"
    assert "CC-BY 4.0" in lock["src:macrostrat-intervals"]["attribution"]
    assert "International Chronostratigraphic Chart v2026/06" in lock["src:ics-chart"]["attribution"]
    assert lock["src:ics-chart"]["version"] == "v2026/06"
    # #211: the chart's data repository licenses it CC BY 4.0 and asks for its copyright line; D1 keeps the note
    # that the chart itself is not redistributed.
    assert lock["src:ics-chart"]["license"] == "CC-BY-4.0"
    assert "International Commission on Stratigraphy, 2026" in lock["src:ics-chart"]["attribution"]
    assert "not redistributed" in lock["src:ics-chart"]["attribution"]


def test_the_geologic_scale_is_published_and_credited_in_sources_json(fixture_build):
    out, written = fixture_build
    assert "geologic-scale.json" in written
    records = {r["id"]: r for r in json.loads((out / "sources.json").read_text(encoding="utf-8"))["records"]}
    assert records["src:macrostrat-intervals"]["license"] == "CC-BY-4.0"
    assert records["src:ics-chart"]["version"] == "v2026/06" and records["src:ics-chart"]["citation"]
    for path in (LOCK, FIXTURES / "fixtures.lock.json"):
        text = path.read_text(encoding="utf-8")
        assert "src:macrostrat-intervals" in text and "src:ics-chart" not in text


# --- Licence clearance (issue #211) ------------------------------------------------------------------

# The licences a shipped dataset may carry. Anything else, share-alike or non-commercial included, needs an
# owner decision first: add it here in the commit that records the decision. Fonts are checked on their own (OFL-1.1).
# The Commons photos (#130) carry one licence each, so the dataset record holds the per-file reference; the licence
# of every photo is checked on its own below (`photo_problems`), against CC0, public domain, CC BY and CC BY-SA only
# (owner decision D2 on #211). A share-alike licence is allowed for a photo and for nothing else.
PHOTO_DATASET_LICENCE = "LicenseRef-WikimediaCommons-PerFile"
ALLOWED_DATA_LICENCES = {"CC-BY-4.0", "CC0-1.0", "LicenseRef-PublicDomain", "LicenseRef-PublishedFacts", PHOTO_DATASET_LICENCE}
# The owner accepted ODbL 1.0 for one dataset, the OpenStreetMap extract of Milan (#61, decision of 2026-12-25). It
# stays its own file: no other source may carry ODbL or name OpenStreetMap.
ODBL_DATASET = ("src:osm-protomaps", "ODbL-1.0")
REFERENCE_FILES = ("osm/milan.pmtiles", "osm/NOTICE.txt")
# What the owner keeps out (#211, D4): any other OpenStreetMap or ODbL data and the Smithsonian
# Global Volcanism Program. The scan reads the serialized entry, every field. "cosmos", "cosmology" and the like are
# cut out first, because they hold "osm" without being OpenStreetMap. A planned font entry may name the Protomaps
# glyph repository; only shipped entries are scanned.
BLOCKED_SOURCE = re.compile(r"osm|gvp|openstreetmap|odbl|protomaps|global volcanism|volcano\.si\.edu|smithsonian", re.IGNORECASE)
COSMO = re.compile(r"[ck]osm\w*", re.IGNORECASE)
# The `.pmtiles` archives the build writes: the places and one per era of polities. Any other one is a basemap that
# no lock names.
KNOWN_PMTILES = re.compile(r"^(places\.pmtiles|polities/[\w.-]+\.pmtiles)$")
LOCKS = [LOCK, FIXTURES / "fixtures.lock.json", GEOLOGIC_LOCK, cosmos.SOURCE_DIR / cosmos.LOCK_FILE]


def all_lock_sources() -> list[dict]:
    return [s for path in LOCKS for s in json.loads(path.read_text(encoding="utf-8"))["sources"]]


def is_blocked(text: str) -> bool:
    return bool(BLOCKED_SOURCE.search(COSMO.sub("", text)))


def blocked_sources(entries: list[dict]) -> list[str]:
    """The IDs of the entries that name a blocked source anywhere in their serialized fields."""
    return sorted(e.get("id", "?") for e in entries
                  if (e.get("id"), e.get("license", ODBL_DATASET[1])) != ODBL_DATASET
                  and is_blocked(json.dumps(e, ensure_ascii=False)))


def blocked_files(paths: list[str]) -> list[str]:
    """Published files whose name or folder names a blocked source, and `.pmtiles` archives the build does not know."""
    return sorted(p for p in paths if is_blocked(p) or (p.endswith(".pmtiles") and not KNOWN_PMTILES.match(p)))


def licence_problems(records: list[dict], licences: dict) -> list[str]:
    """What is wrong with the licence of each `sources.json` record: outside the allow-list, no attribution or link."""
    out = []
    for r in records:
        if r["license"] not in ALLOWED_DATA_LICENCES and (r["id"], r["license"]) != ODBL_DATASET:
            out.append(f"{r['id']}: licence {r['license']} needs an owner decision")
        elif not (licences[r["license"]]["name"].strip() and licences[r["license"]]["url"].startswith("https://")):
            out.append(f"{r['id']}: licence {r['license']} has no name or https link in the inventory")
        if not r.get("attribution", "").strip() or not r.get("url", "").startswith("https://"):
            out.append(f"{r['id']}: no attribution or no https source link")
    return out


def photo_problems(photos: list[dict]) -> list[str]:
    """What is wrong with the credit of each published photo: a licence outside CC0, public domain, CC BY and CC BY-SA,
    no author, or a licence or Commons page link that is not https."""
    from pipeline.events.photos import spdx_allowed
    out = []
    for p in photos:
        if not spdx_allowed(p.get("license", "")):
            out.append(f"{p.get('file')}: licence {p.get('license')} is not allowed for a photo")
        if not str(p.get("author", "")).strip():
            out.append(f"{p.get('file')}: no author")
        if not str(p.get("licenseUrl", "")).startswith("https://creativecommons.org/"):
            out.append(f"{p.get('file')}: no creativecommons.org licence link")
        if not str(p.get("page", "")).startswith("https://commons.wikimedia.org/wiki/File:"):
            out.append(f"{p.get('file')}: no Commons file page link")
    return out


def published_photos(out: Path) -> list[dict]:
    """Every `photo` object in the detail shards of a build."""
    found = []

    def walk(node):
        if isinstance(node, dict):
            if isinstance(node.get("photo"), dict):
                found.append(node["photo"])
            for v in node.values():
                walk(v)
        elif isinstance(node, list):
            for v in node:
                walk(v)

    for shard in sorted((out / "details").glob("*.json")):
        walk(json.loads(shard.read_text(encoding="utf-8")))
    return found


def test_every_published_photo_has_an_allowed_licence_an_author_and_links_and_an_nc_photo_fails(fixture_build):
    """#130, D2 on #211: the photos are the one place a share-alike licence ships, file by file. Each carries CC0,
    public domain, CC BY or CC BY-SA, its author, the licence link and the Commons page, and a file in `media/`."""
    out, _ = fixture_build
    photos = published_photos(out)
    assert len(photos) == 4 and all((out / p["file"]).is_file() for p in photos)
    assert photo_problems(photos) == []
    good = photos[0]
    for bad in ("CC-BY-NC-4.0", "CC-BY-NC-SA-4.0", "CC-BY-ND-4.0", "GFDL-1.2-or-later", "LicenseRef-AllRightsReserved", ""):
        assert photo_problems([{**good, "license": bad}]) == [f"{good['file']}: licence {bad} is not allowed for a photo"]
    assert photo_problems([{**good, "author": " "}]) == [f"{good['file']}: no author"]
    assert photo_problems([{**good, "licenseUrl": "http://creativecommons.org/x"}]) == [f"{good['file']}: no creativecommons.org licence link"]
    assert photo_problems([{**good, "page": "https://example.org/File:A.jpg"}]) == [f"{good['file']}: no Commons file page link"]


def test_the_per_file_reference_is_allowed_for_the_photo_dataset_only():
    """A share-alike licence is not allowed for any other dataset: the per-file reference does not open that door."""
    licences = load_inventory()["licences"]
    ok = {"id": "src:commons", "license": PHOTO_DATASET_LICENCE, "attribution": "x", "url": "https://commons.wikimedia.org/"}
    assert licence_problems([ok], licences) == []
    assert licence_problems([{**ok, "license": "CC-BY-SA-4.0"}], licences) == [
        "src:commons: licence CC-BY-SA-4.0 needs an owner decision"]


def test_every_shipped_dataset_has_an_allowed_licence_an_attribution_and_links(fixture_build):
    out, _ = fixture_build
    inventory = load_inventory()
    records = json.loads((out / "sources.json").read_text(encoding="utf-8"))["records"]
    assert records
    assert licence_problems(records, inventory["licences"]) == []
    for d in inventory["datasets"]:
        if d["status"] == "shipped" and "license" in d:
            assert d["license"] in ALLOWED_DATA_LICENCES or (d["id"], d["license"]) == ODBL_DATASET, d["id"]
    for font in inventory["fonts"]:
        assert font["license"] == "OFL-1.1", font["id"]


def test_a_share_alike_or_odbl_record_is_reported_by_the_same_check():
    licences = load_inventory()["licences"]
    good = {"id": "src:ok", "license": "CC-BY-4.0", "attribution": "x", "url": "https://example.org/"}
    for bad in ("CC-BY-SA-4.0", "ODbL-1.0", "CC-BY-NC-4.0", "GPL-3.0", "LicenseRef-AllRightsReserved"):
        assert licence_problems([{**good, "id": "src:bad", "license": bad}], licences) == [
            f"src:bad: licence {bad} needs an owner decision"]
    assert licence_problems([good, {**good, "attribution": " "}, {**good, "url": "http://x"}], licences) == [
        "src:ok: no attribution or no https source link", "src:ok: no attribution or no https source link"]
    assert licence_problems([good], licences) == []


def test_no_blocked_source_is_in_any_lock_sources_json_or_the_inventory(fixture_build):
    """#211, D4: OSM/ODbL data other than the accepted Milan extract (#61), and GVP, stay out. A blocked source in a lock, in `sources.json` or
    in the inventory, or a published file that names one or is a basemap no lock names, fails here until the owner
    decides otherwise."""
    out, written = fixture_build
    assert blocked_sources(all_lock_sources()) == []
    assert blocked_sources(json.loads((out / "sources.json").read_text(encoding="utf-8"))["records"]) == []
    inventory = load_inventory()
    shipped = [e for e in [*inventory["datasets"], *inventory["fonts"]] if e["status"] == "shipped"]
    assert blocked_sources([*shipped, *inventory["signals"]]) == []
    assert blocked_files(written) == []
    assert [f for f in written if f.startswith("osm/")] == []  # the fixtures' archive is synthetic and never published
    on_disk = [p.relative_to(APP_PUBLIC / "data").as_posix() for p in (APP_PUBLIC / "data").rglob("*") if p.is_file()]
    # A full build of a snapshot with the extract writes these two; a fixture build writes neither (above).
    assert blocked_files([f for f in on_disk if f not in REFERENCE_FILES]) == []


def test_the_blocked_source_check_catches_every_way_a_source_can_hide_and_passes_cosmos():
    def entry(**fields):
        return {"id": "src:x", "title": "T", "license": "CC0-1.0", "url": "https://example.org/", "attribution": "A", **fields}
    for hidden in (entry(id="src:mapOSM"), entry(id="src:milanosm"), entry(id="src:osm-milan"),
                   entry(attribution="(c) OpenStreetMap contributors"), entry(attribution="© OpenStreetMap contributors"),
                   entry(license="ODbL-1.0"), entry(title="Smithsonian volcano data"),
                   entry(id="src:volcanoes", title="Global Volcanism Program"), entry(url="https://volcano.si.edu/x"),
                   entry(id="src:eruptions", attribution="GVP, Smithsonian Institution"), entry(url="https://protomaps.com/x")):
        assert blocked_sources([hidden]) == [hidden["id"]], hidden
    for fine in (entry(id="src:planck-2018-vi", title="Cosmological parameters", attribution="Cosmology epochs, cosmos"),
                 entry(id="src:cosmos-images"), entry(title="Cosmopolitan Kosmos")):
        assert blocked_sources([fine]) == [], fine
    assert blocked_files(["osm/milan.pmtiles", "data/OpenStreetMap/x.json", "basemap/osm_land.geojson", "world.pmtiles",
                          "basemap/ref.pmtiles"]) == sorted(
        ["osm/milan.pmtiles", "data/OpenStreetMap/x.json", "basemap/osm_land.geojson", "world.pmtiles", "basemap/ref.pmtiles"])
    accepted = entry(id="src:osm-protomaps", license="ODbL-1.0", attribution="© OpenStreetMap contributors")
    assert blocked_sources([accepted]) == []
    assert blocked_sources([{**accepted, "id": "src:osm-other"}]) == ["src:osm-other"]
    assert blocked_sources([{**accepted, "license": "CC0-1.0"}]) == ["src:osm-protomaps"]
    assert blocked_files(["places.pmtiles", "polities/era_1000_1100.pmtiles", "cosmos/epochs.json", "cosmos/img/hudf-2004.webp"]) == []


def parse_notice(text: str) -> dict[str, dict[str, str]]:
    """`LICENSES/ATTRIBUTION.md`: `{title: {"Licence": ..., "Attribution": ...}}`."""
    sections: dict[str, dict[str, str]] = {}
    title = ""
    for line in text.splitlines():
        if line.startswith("## "):
            title = line[3:]
            sections[title] = {}
        elif title and line.startswith("- ") and ": " in line:
            key, value = line[2:].split(": ", 1)
            sections[title][key] = value
    return sections


def test_the_fixtures_notice_lists_every_source_of_the_fixtures_lock_as_sources_json_does(fixture_build):
    out, _ = fixture_build
    notice = parse_notice((FIXTURES / "LICENSES" / "ATTRIBUTION.md").read_text(encoding="utf-8"))
    lock_ids = {s["id"] for s in json.loads((FIXTURES / "fixtures.lock.json").read_text(encoding="utf-8"))["sources"]}
    records = {r["id"]: r for r in json.loads((out / "sources.json").read_text(encoding="utf-8"))["records"]}
    assert lock_ids <= set(records)
    assert sorted(notice) == sorted(records[i]["title"] for i in lock_ids)
    for i in lock_ids:
        section = notice[records[i]["title"]]
        assert section["Attribution"] == records[i]["attribution"], i
        assert f"({records[i]['license']})" in section["Licence"], i


def test_notice_text_made_from_the_snapshot_lock_lists_every_source_of_the_lock():
    """`refresh` writes `LICENSES/ATTRIBUTION.md` into a release archive with `notice_text(entries, ...)`. The
    refresh itself needs the network, so the archive file is not rebuilt here: this checks the function on the
    committed lock, which is the entry list of the next release. The 2026-12-09 archive predates three sources."""
    from pipeline.fetch.sources import notice_text, with_citations
    lock = json.loads(LOCK.read_text(encoding="utf-8"))
    text = parse_notice(notice_text(lock["sources"], "Sources"))
    assert sorted(text) == sorted(s["title"] for s in lock["sources"])
    assert len(text) == len(lock["sources"]) >= 6
    for s in with_citations(lock["sources"]):
        assert text[s["title"]]["Attribution"] == s["attribution"], s["id"]
        assert f"({s['license']})" in text[s["title"]]["Licence"], s["id"]


def test_every_source_in_sources_json_is_in_the_release_lock_or_a_lock_committed_in_the_repo(fixture_build):
    """A source is in `data/sources.lock.json`, so in the release and its notice, or ships from a lock committed in
    the repository (geologic, cosmology). Only Macrostrat is in both, and none is in neither; the fixtures lock names the same
    sources as the release lock."""
    out, _ = fixture_build
    ids = {r["id"] for r in json.loads((out / "sources.json").read_text(encoding="utf-8"))["records"]}
    released = {s["id"] for s in json.loads(LOCK.read_text(encoding="utf-8"))["sources"]}
    fixtures = {s["id"] for s in json.loads((FIXTURES / "fixtures.lock.json").read_text(encoding="utf-8"))["sources"]}
    committed = {s["id"] for s in [*json.loads(GEOLOGIC_LOCK.read_text(encoding="utf-8"))["sources"], *cosmos_lock()["sources"], *flows_sources(), *roads_lock()["sources"]]}
    # The photos (#130) are an optional source: the fixtures lock holds them, a release lock written before the first
    # photo refresh does not, and a later refresh puts them in it.
    from pipeline.fetch.sources import OPTIONAL_SOURCES
    assert fixtures - set(OPTIONAL_SOURCES) == released - set(OPTIONAL_SOURCES)
    # The OpenStreetMap extract (#61) is the other way round: a release lock may hold it, the fixtures never do.
    assert ODBL_DATASET[0] not in fixtures
    assert released & set(OPTIONAL_SOURCES) - {ODBL_DATASET[0]} <= fixtures
    # Macrostrat is in both: the snapshot holds its stage table (#202) and the geologic lock its intervals (#199). The
    # build keeps one record of it, so `ids` below counts it once.
    assert released & committed == {"src:macrostrat-intervals"}
    # The clothing shard (#280) is committed in `fixtures/dress/` with its own two records, in no lock.
    from pipeline.fetch.sources import DRESS_IDS
    assert ids == (released - {ODBL_DATASET[0]}) | committed | (fixtures & set(OPTIONAL_SOURCES)) | set(DRESS_IDS)
