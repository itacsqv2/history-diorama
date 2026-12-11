"""The licence inventory matches what the build ships (AC-15, M1 part; issue #14).

`app/src/credits/inventory.json` lists, per source and font, its licence, attribution, bundled files and
where each fact was checked. The credits view reads it with `sources.json`. These tests fail when:

- a file the data build writes under `app/public/data` matches no shipped dataset of the inventory;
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

from pipeline.fetch.sources import FIXTURES, LOCK, ROOT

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


def load_inventory() -> dict:
    return json.loads(INVENTORY.read_text(encoding="utf-8"))


def matches(path: str, pattern: str) -> bool:
    """Glob match on `/`-separated paths, where `dir/**` matches everything under `dir/`."""
    if pattern.endswith("/**"):
        return path.startswith(pattern[:-2])
    parts, globs = path.split("/"), pattern.split("/")
    return len(parts) == len(globs) and all(fnmatchcase(p, g) for p, g in zip(parts, globs))


def uncovered_data_files(files: list[str], inventory: dict) -> list[str]:
    """Data files that are neither the build's own files nor bundled by a shipped dataset."""
    patterns = [p for d in inventory["datasets"] if d["status"] == "shipped" for p in d["files"]]
    return [f for f in files if f not in inventory["ownFiles"] and not any(matches(f, p) for p in patterns)]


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


def test_a_planned_source_does_not_cover_files():
    inventory = load_inventory()
    for d in inventory["datasets"]:
        if d["id"] == "src:naturalearth":
            d["status"] = "planned"
    assert uncovered_data_files(["basemap/land.geojson"], inventory) == ["basemap/land.geojson"]


@pytest.mark.parametrize("lock_path", [LOCK, FIXTURES / "fixtures.lock.json"], ids=["snapshot", "fixtures"])
def test_shipped_datasets_are_exactly_the_lock_sources(lock_path):
    lock = json.loads(lock_path.read_text(encoding="utf-8"))
    shipped = sorted(d["id"] for d in load_inventory()["datasets"] if d["status"] == "shipped")
    assert shipped == sorted(s["id"] for s in lock["sources"])


@pytest.mark.parametrize("lock_path", [LOCK, FIXTURES / "fixtures.lock.json"], ids=["snapshot", "fixtures"])
def test_every_lock_licence_has_a_name_and_https_link(lock_path):
    licences = load_inventory()["licences"]
    for source in json.loads(lock_path.read_text(encoding="utf-8"))["sources"]:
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
            assert e["files"] == [], f"{e['id']} is planned but lists bundled files"
        if "license" not in e:  # a shipped dataset: its licence and attribution come from the lock
            assert e["status"] == "shipped" and e["id"].startswith("src:"), e["id"]
        elif e["license"] is not None:
            assert e["license"] in inventory["licences"] and e["attribution"].strip(), e["id"]
        else:
            assert e.get("licenseNote", "").strip(), f"{e['id']} has no licence and no note saying why"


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
    assert entry["licenseUrl"] == SOURCES[NOAA_ID]["licenseUrl"]
    assert "licenseUrl" not in next(d for d in load_inventory()["datasets"] if d["id"] == "src:naturalearth")
