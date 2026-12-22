"""The roads file: the Roman road network on the map, `roads/roads.json` (issue #270 PR 3, design 3.4 and 3.5).

The build reads the committed snapshot `data/roads/` (`pipeline.fetch.roads` writes it from Itiner-e, CC BY 4.0), checks it
against its lock, and writes one file. Nothing is fetched here.

Roads are not voyages. A voyage is one movement with a start and a destination; a road is one section of a network that stood
for centuries. So the roads have their own file, their own schema (`Roads`), their own legend line and their own size cap
(`budget.ROADS_CAP`, 5 MB: the data lives on R2, this is the page budget).

**Certainty is the source's own grade of the course.** Itiner-e grades each section `Certain` (digitised to 50 m in the
mountains and 200 m in the plains), `Conjectured` (a lower accuracy) or `Hypothetical` (identified but not located, or
speculated). They become `certain`, `estimate` and `reconstruction`, which the screen draws as solid, long-dashed and
short-dashed lines. 90 % of the network is conjectured and 2.7 % certain: the picture says so.

**Dating is honest about what the source does not know.** Itiner-e dates few sections: of 14,769, `Lower_Date` (start) is
known for 477 and `Upper_Date` (end) for 198 (the source writes 9999 for none). The rule, with `dating` saying which case a
road is:

- a start and an end: `dating` is `both`; `t0` is the start year and `t1` the year after the end (the end year is drawn). A start
  and an end in the same year (a desert road attested at one date) are drawn for that year. An end before the start is an error;
- a start only: `start`; `t0` is the start year and `t1` the end of the span (the road is not known to have ended before it), or
  one year after `t0` when the start is after the span (the source gives no end, so nothing more is claimed). The panel says the
  road is drawn from its start for that many years, and that the end is not known;
- an end only: `end`; `t1` is the year after it, `t0` the start of the span;
- neither, but a construction period (`Cons_per_e`, kept as the source writes it, for example "Claudius (46 CE)" or "Manius
  Aquilius (129-126 BCE)") that `construction_years` can read: `construction`; `t0` is the first year of the period and `t1` as
  for a start only. The road is drawn from the year it was begun, which is when the source says it was made, not when it ended;
- nothing usable: `span`, and the road carries the dataset's whole span, `SPAN_START` to `SPAN_END` (c. 300 BCE to 300 CE, the
  scope the dataset states). The road is not known to be off the map in those years; it is not claimed to have been built at the
  start of them. A period the parser cannot read ("Byzantine", "Tetrarchy or later") leaves the road here, and the panel names
  the period anyway. The legend and the panel say so.

Dates are the source's: negative values are years BCE (`-200` is 200 BCE), converted to the project's astronomical years
(200 BCE is -199; there is no year 0 in the source). Itiner-e's error margins (`Low_Date_E`, `Up_Date_E`) are not used.

The construction period is always carried, as `period` (text or null), so the panel can name the magistrate or the emperor.

The file is one array per road in the order of `columns`, `ROAD_COLUMNS` in the schema.
"""

import json
import re
from pathlib import Path

from pipeline import canonical
from pipeline.fetch import roads as source
from pipeline.fetch.sources import LockError, source_record, verify_files
from pipeline.schema import validate_document, validate_file

SOURCE_DIR = source.DIR
LOCK_FILE = source.LOCK_FILE
FOLDER = "roads"
OUTPUT = f"{FOLDER}/roads.json"
SOURCE_ID = source.SOURCE_ID
CHANGES = tuple(source.SOURCE["changes"])
NO_DATE = source.NO_DATE
#: 300 BCE is the astronomical year -299; the span ends with the last year of 300 CE, so `t1` is the year after it.
SPAN_START = -299
SPAN_END = 301
COLUMNS = ["id", "name", "class", "certainty", "dating", "t0", "t1", "lines", "period"]
GRADES = {"certain": "certain", "conjectured": "estimate", "hypothetical": "reconstruction"}


class RoadsError(Exception):
    pass


def read_json(path: Path):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as e:
        raise RoadsError(f"{path}: {e}") from e


def read_lock(src: Path = SOURCE_DIR) -> dict:
    """The checked lock of `src`: one CC BY 4.0 source with its one file, the hash of it and a retrieval date, and the origin
    it was reduced from (the pinned Zenodo version and its licence)."""
    path = src / LOCK_FILE
    if not path.is_file():
        raise RoadsError(f"{path} is missing: run `python -m pipeline.fetch.roads`")
    lock = read_json(path)
    entries = lock.get("sources")
    if lock.get("lockVersion") != 1 or not isinstance(entries, list) or len(entries) != 1 or entries[0].get("id") != SOURCE_ID:
        raise RoadsError(f"{path}: not a roads lock for {SOURCE_ID}")
    entry = entries[0]
    if entry.get("license") != "CC-BY-4.0" or (lock.get("origin") or {}).get("rights") != source.RIGHTS_URI:
        raise RoadsError(f"{path}: {SOURCE_ID} has licence {entry.get('license')!r}, the build takes CC-BY-4.0 only")
    if not isinstance(entry.get("retrieved"), str) or len(entry["retrieved"]) != 10:
        raise RoadsError(f"{path}: {SOURCE_ID} has no retrieved date")
    if [f.get("path") for f in entry.get("files", [])] != [source.SECTIONS_FILE]:
        raise RoadsError(f"{path}: {SOURCE_ID} must list {source.SECTIONS_FILE}")
    errors = validate_document({"schemaVersion": 1, "kind": "Source", "records": [source_record(entry)]})
    if errors:
        raise RoadsError(f"{path}: invalid Source record: " + "; ".join(f"{e['path']} {e['message']}" for e in errors))
    try:
        verify_files(src, entries)
    except LockError as e:
        raise RoadsError(str(e)) from e
    return lock


def source_records(lock: dict) -> list[dict]:
    """The `Source` records for `sources.json`."""
    return [source_record(e) for e in lock["sources"]]


def astronomical(year: int) -> int:
    """The astronomical year of a source year: BCE is negative and has no year 0 (-1 is 1 BCE, astronomical 0)."""
    return year + 1 if year < 0 else year


def known(date: int) -> bool:
    return date not in (NO_DATE, 0)  # the source writes 9999 for none; 0 would be "uncertain" in its field guide


#: The closing "(46 CE)", "(129-126 BCE)", "(293-305 CE)", "(1 CE-50 CE)" or "(200-100 BC)" of a construction period; each end may carry its
#: own era, and a range with one era at the end has it on both ends.
_ERA = r"(CE|AD|BCE|BC)"
_PERIOD = re.compile(rf"\(\s*(\d{{1,4}})\s*{_ERA}?\s*(?:-\s*(\d{{1,4}})\s*{_ERA}?)?\s*\)\s*$")


def _year(n: str, era: str | None) -> int:
    return astronomical(-int(n) if era in ("BCE", "BC") else int(n))


def construction_years(period: str | None) -> tuple[int, int] | None:
    """`(first, last)` astronomical years of a construction period such as "Claudius (46 CE)", "Manius Aquilius (129-126 BCE)" or
    "Tetrarchy (293-305 CE)", or `None` when the text carries no years the build can read ("Byzantine", "Julius Caesar", a
    pair of ranges, a range that runs backwards in time). A range lists the years as the source writes them: the first is the year
    the work began, and a range whose end is before its start ("Commodus (183-85 CE)", "Lepidus (189-187 CE)", which is 187 BCE in
    fact) is a mistake in the source, so it is not read and not swapped. A bare number has no era only inside a range whose other
    end names it (`129-126 BCE`); a single bare number is not read."""
    m = _PERIOD.search(period or "")
    if not m:
        return None
    a, era_a, b, era_b = m.groups()
    if b is None:
        return None if era_a is None else (_year(a, era_a), _year(a, era_a))
    era_a = era_a or era_b
    if era_a is None:
        return None
    first, last = _year(a, era_a), _year(b, era_b or era_a)
    return (first, last) if first <= last else None


def dates(lower: int, upper: int, period: str | None = None) -> tuple[int, int, str]:
    """`(t0, t1, dating)` of a road section from its two source dates and its construction period, by the rule in the module
    docstring. Raises `RoadsError` for an end before the start."""
    if known(lower) or known(upper):
        t0 = astronomical(lower) if known(lower) else SPAN_START
        if known(upper):
            t1 = astronomical(upper) + 1
            if t1 <= t0:
                raise RoadsError(f"a road ends in {astronomical(upper)}, before it starts in {t0}")
            return t0, t1, "both" if known(lower) else "end"
        return t0, max(SPAN_END, t0 + 1), "start"
    years = construction_years(period)
    if years is not None:
        return years[0], max(SPAN_END, years[0] + 1), "construction"
    return SPAN_START, SPAN_END, "span"


def row(r: list) -> list:
    fid, name, kind, grade, lower, upper, period, lines = r
    if grade not in GRADES:
        raise RoadsError(f"road section {fid} has certainty {grade!r}")
    try:
        t0, t1, dating = dates(lower, upper, period)
    except RoadsError as e:
        raise RoadsError(f"road section {fid}: {e}") from e
    return [fid, name, kind, GRADES[grade], dating, t0, t1, lines, period]


def document(lock: dict, sections: dict) -> dict:
    """`roads/roads.json`. Pure: the same snapshot gives the same bytes."""
    if sections.get("columns") != source.COLUMNS:
        raise RoadsError(f"{source.SECTIONS_FILE} has columns {sections.get('columns')}, expected {source.COLUMNS}")
    entry = lock["sources"][0]
    sources = [{"id": entry["id"], "licence": "CC-BY-4.0", "attribution": entry["attribution"], "url": entry["url"],
                "retrieved": entry["retrieved"]}]
    roads = [row(r) for r in sections["rows"]]
    doc = {"schemaVersion": 1, "kind": "Roads", "sources": sources, "span": {"t0": SPAN_START, "t1": SPAN_END},
           "columns": COLUMNS, "roads": roads}
    errors = validate_file("Roads", doc)
    if errors:
        raise RoadsError("roads/roads.json breaks its Roads schema: " + "; ".join(f"{e['path']} {e['message']}" for e in errors[:3]))
    return doc


def publish(out: Path, src: Path = SOURCE_DIR) -> dict:
    """Writes `roads/roads.json` under `out`. Returns the counts for the report."""
    lock = read_lock(src)
    doc = document(lock, read_json(src / source.SECTIONS_FILE))
    canonical.write(out / OUTPUT, doc)
    roads = doc["roads"]
    return {"roads": len(roads), "dated": sum(1 for r in roads if r[4] in ("start", "end", "both")), "construction": sum(1 for r in roads if r[4] == "construction"),
            "span": sum(1 for r in roads if r[4] == "span"),
            "certain": sum(1 for r in roads if r[3] == "certain"), "bytes": (out / OUTPUT).stat().st_size,
            "leftOut": lock["origin"]["leftOut"]}


def report_line(counts: dict) -> str:
    return (f"{OUTPUT}: {counts['roads']} road sections ({counts['dated']} dated by the source, {counts['construction']} by the construction period, {counts['span']} by the span; "
            f"{counts['certain']} certain; {counts['leftOut']} stubs left out), {counts['bytes']:,} B")
