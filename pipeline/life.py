"""First appearances and extinction events (issue #247, part a, design 3.74).

    life/first-appearances.json   the phyla and classes with the stage they first appear in, the place of their oldest
                                  occurrence on each paleogeography slice the stage meets, and the extinction events
                                  that fall on an ICS boundary

Three sources, all in the snapshot and all CC0: the Paleobiology Database's taxon list and the oldest occurrence of each
taxon (`pipeline.fetch.life`), Wikidata's extinction events, and Macrostrat's interval table for the stages. The build
runs with the network blocked, on files the lock checks.

1. **Stage.** A taxon goes to the stage that holds most of its first-appearance range (`firstapp_max_ma` to
   `firstapp_min_ma`), the older one on a tie: the rule of `pipeline.pbdb.stage_of`. A taxon whose range lies mostly
   before the Phanerozoic goes to the Precambrian period that holds most of it, by the same rule. A taxon that fits no
   period is left out and counted. The age range is kept as PBDB publishes it: the file says *when the database first
   sees the group*, not when it began.
2. **Place.** The oldest occurrence's present-day point is moved with the project's own plate models to every slice the
   stage meets (`pipeline.pbdb`: static polygons, rotation), rounded to 0.1 degree. PBDB's own paleocoordinates are not used. A
   slice where the point lies in no static polygon, or its plate has no rotation, gets no point, and a taxon with no
   slice has no place. A stage that ends at or before the oldest slice (1000 Ma) has no slices, so no place.
3. **Events.** A Wikidata extinction event with a date takes the ICS boundary within `TOLERANCE_MA` of it, the nearest,
   the coarser rank on a tie. An event with no date, one younger than `MIN_EVENT_MA`, with two different dates, with no
   English label, or with no boundary that close is left out and counted. The Wikidata date is never shown.

The build stops, and writes nothing, when a licence is not CC0, a file differs from the lock, a value is not a number, or
the file is over `budget.LIFE_CAP`.
"""

import csv
import json
import math
import re
from collections import Counter
from pathlib import Path

from . import canonical, geologic, paleo, pbdb
from .fetch import life as source
from .fetch.sources import PBDB_ID
from .schema import validate_file

FOLDER = "life"
OUTPUT = f"{FOLDER}/first-appearances.json"
CHANGES_PBDB = ("first_appearance_derived",)
CHANGES_WIKIDATA = ("event_date_from_ics",)
TOLERANCE_MA = 0.8  # owner decision, #247: Wikidata dates are rounded, ICS boundaries move by up to this much
MIN_EVENT_MA = 1.0  # an event younger than this is not deep time
DECIMALS = 1  # 0.1 degree is about 11 km: far finer than a point drawn on a world map, and 4 KB less
ORIG_NO = re.compile(r"[1-9][0-9]*")
QID = re.compile(r"http://www\.wikidata\.org/entity/(Q[1-9][0-9]*)")
YEAR = re.compile(r"(-?[0-9]+)-[0-9]{2}-[0-9]{2}T")
ENGLISH = re.compile(r"https://en\.wikipedia\.org/wiki/[^\s]+")


class LifeError(Exception):
    pass


def number(value: str, what: str, where: str) -> float:
    try:
        out = float(value)
    except ValueError:
        raise LifeError(f"{where}: {what} {value!r} is not a number") from None
    if not math.isfinite(out):
        raise LifeError(f"{where}: {what} {value!r} is not finite")
    return out


def table(raw: Path, rel: str, columns: tuple[str, ...]) -> list[dict]:
    path = raw / rel
    if not path.is_file():
        raise LifeError(f"{path} is missing: the first-appearance files are part of the snapshot")
    with open(path, encoding="utf-8", newline="") as fh:
        reader = csv.reader(fh)
        if next(reader, None) != list(columns):
            raise LifeError(f"{rel}: the header is not {list(columns)}")
        rows = []
        for i, row in enumerate(reader, 2):
            if len(row) != len(columns):
                raise LifeError(f"{rel} row {i}: {len(row)} columns, expected {len(columns)}")
            rows.append(dict(zip(columns, row)))
    return rows


def read_info(raw: Path) -> dict:
    path = raw / source.INFO_FILE
    if not path.is_file():
        raise LifeError(f"{path} is missing: the first-appearance files are part of the snapshot")
    info = json.loads(path.read_text(encoding="utf-8"))
    if info.get("dataLicense") != source.LICENCE or info.get("licenseUrl") != source.LICENCE_URL:
        raise LifeError(f"{path.name}: the service's licence is {info.get('dataLicense')!r}, expected {source.LICENCE!r}")
    return info


def present(raw: Path) -> bool:
    """Whether the snapshot holds the first-appearance files. A snapshot cut before #247 does not, and builds without
    `life/`."""
    return all((raw / p).is_file() for p in source.FILES)


# --- Taxa -------------------------------------------------------------------------------------------

def read_taxa(raw: Path) -> list[dict]:
    """The taxa of `pbdb/taxa.csv` in file order: `id`, `name`, `rank`, `extant` (None when PBDB does not say), and the
    age range or None for both."""
    out, seen = [], set()
    for i, r in enumerate(table(raw, source.TAXA_FILE, source.TAXA_COLUMNS), 2):
        where = f"{source.TAXA_FILE} row {i}"
        if not ORIG_NO.fullmatch(r["orig_no"]) or r["orig_no"] in seen:
            raise LifeError(f"{where}: orig_no {r['orig_no']!r} is not a new taxon number")
        seen.add(r["orig_no"])
        if r["taxon_rank"] not in source.RANKS or not r["taxon_name"].strip():
            raise LifeError(f"{where}: rank {r['taxon_rank']!r} or name {r['taxon_name']!r} is not accepted")
        if r["is_extant"] not in ("", "extant", "extinct"):
            raise LifeError(f"{where}: is_extant {r['is_extant']!r} is none of blank, 'extant' and 'extinct'")
        top = bottom = None
        if r["firstapp_max_ma"] != "":
            top, bottom = number(r["firstapp_max_ma"], "firstapp_max_ma", where), number(r["firstapp_min_ma"], "firstapp_min_ma", where)
            if top < bottom or bottom < 0:
                raise LifeError(f"{where}: the age range {top} to {bottom} Ma runs backwards or below 0")
        out.append({"id": f"txn:{r['orig_no']}", "no": r["orig_no"], "name": r["taxon_name"], "rank": r["taxon_rank"],
                    "extant": {"extant": True, "extinct": False}.get(r["is_extant"]), "max": top, "min": bottom,
                    "parent": r["parent_name"].strip()})
    return out


def read_oldest(raw: Path) -> dict[str, dict]:
    """`orig_no` to the oldest occurrence: `collection`, `lng`, `lat`, `max`, `min`."""
    out = {}
    for i, r in enumerate(table(raw, source.OLDEST_FILE, source.OLDEST_COLUMNS), 2):
        where = f"{source.OLDEST_FILE} row {i}"
        if r["orig_no"] in out:
            raise LifeError(f"{where}: two rows for the taxon {r['orig_no']}")
        lng, lat = number(r["lng"], "lng", where), number(r["lat"], "lat", where)
        top, bottom = number(r["max_ma"], "max_ma", where), number(r["min_ma"], "min_ma", where)
        if not (-180 <= lng <= 180 and -90 <= lat <= 90) or top < bottom or not r["collection_no"].isdigit():
            raise LifeError(f"{where}: a coordinate, an age range or the collection number is out of range")
        out[r["orig_no"]] = {"collection": r["collection_no"], "lng": lng, "lat": lat, "max": top, "min": bottom}
    return out


def precambrian_periods(raw: Path) -> list[dict]:
    """The periods that end at or before the Phanerozoic's base, oldest first, in the shape of `pbdb.read_stages`."""
    try:
        eons = geologic.read_rows(raw / pbdb.GEOLOGIC, "eon")
        periods = geologic.read_rows(raw / pbdb.GEOLOGIC, "period")
    except (geologic.GeologicError, OSError, json.JSONDecodeError) as e:
        raise LifeError(f"the period table cannot be read: {e}") from e
    base = next(e["b_age"] for e in eons if e["name"] == "Phanerozoic")
    rows = [{"id": f"gts:period:{geologic.slug(p['name'])}", "name": p["name"], "bAge": float(p["b_age"]),
             "tAge": float(p["t_age"])} for p in periods if p["t_age"] >= base]
    rows.sort(key=lambda s: -s["bAge"])
    return rows


def stage_of(top: float, bottom: float, stages: list[dict], older: list[dict]) -> dict | None:
    """The stage of an age range: a Phanerozoic stage, else a Precambrian period, else None."""
    found, _ = pbdb.stage_of(top, bottom, stages)
    if found is not None:
        return found
    found, _ = pbdb.stage_of(top, bottom, older) if older else (None, 0)
    return found


def scale_id(stage: dict, scale: dict[str, dict]) -> str:
    """The ID the stage has in `geologic-scale.json`. A Macrostrat row that sits in two timescales (the Pridoli is an
    age and an epoch) is published once, under the coarser rank, so `gts:age:pridoli` would point at nothing: the
    interval with the stage's name and both boundaries is the one."""
    if stage["id"] in scale:
        return stage["id"]
    same = [i["id"] for i in scale.values() if i["name"] == stage["name"] and i["bAge"] == stage["bAge"] and i["tAge"] == stage["tAge"]]
    if len(same) != 1:
        raise LifeError(f"the stage {stage['name']} ({stage['id']}) matches {len(same)} intervals of the geologic time scale")
    return same[0]


def place(point: dict, stage: dict, regions: list, plates: dict, raw: Path, last_age: int) -> list[list[float]]:
    """`[ageMa, lng, lat]` for each slice `stage` meets where the plate model can place the point, youngest first."""
    if stage["tAge"] >= last_age:
        return []
    slices = []
    for age, model_key in pbdb.stage_slices(stage, regions):
        model = plates.get(model_key)
        if model is None:
            model = plates[model_key] = pbdb.Plates(raw, pbdb.models()[model_key]["source"])
        plate = model.plate(point["lng"], point["lat"])
        moved = None if plate is None else model.move(point["lng"], point["lat"], plate, float(age))
        if moved is not None:
            slices.append([age, round(moved[0], DECIMALS), round(moved[1], DECIMALS)])
    return slices


# --- Events -----------------------------------------------------------------------------------------

def read_extinctions(raw: Path) -> tuple[list[dict], dict]:
    """The events of `wikidata/extinctions.json`, one per item, sorted by QID, and the count of rows left out here.

    An item with two different dates is left out (`two dates`); the label chain is English, then Italian when the
    item has one; an item with no English label (the service then answers with its QID) is left out."""
    body = json.loads((raw / source.EXTINCTIONS_FILE).read_text(encoding="utf-8"))
    items: dict[str, dict] = {}
    for b in body["results"]["bindings"]:
        m = QID.fullmatch(b["item"]["value"])
        if not m:
            raise LifeError(f"{source.EXTINCTIONS_FILE}: {b['item']['value']!r} is not a Wikidata item")
        item = items.setdefault(m[1], {"qid": m[1], "dates": set(), "articles": set(), "en": None, "it": None})
        item["en"] = b.get("itemLabel", {}).get("value")
        item["it"] = b.get("itemLabel_it", {}).get("value") or item["it"]
        if "date" in b:
            year = YEAR.match(b["date"]["value"])
            if not year:
                raise LifeError(f"{source.EXTINCTIONS_FILE}: the date {b['date']['value']!r} of {m[1]} has no year")
            item["dates"].add(int(year[1]))
        if "article" in b and ENGLISH.fullmatch(b["article"]["value"]):
            item["articles"].add(b["article"]["value"])
    counts = {"events": len(items), "no label": 0, "no date": 0, "two dates": 0}
    out = []
    for qid in sorted(items, key=lambda q: int(q[1:])):
        e = items[qid]
        if not e["en"] or e["en"] == qid:
            counts["no label"] += 1
        elif not e["dates"]:
            counts["no date"] += 1
        elif len(e["dates"]) > 1:
            counts["two dates"] += 1
        else:
            out.append({"qid": qid, "en": e["en"], "it": e["it"], "year": next(iter(e["dates"])),
                        "article": min(e["articles"]) if e["articles"] else None})
    return out, counts


def boundaries(raw: Path) -> list[dict]:
    """Every interval base of the ICS scale in Macrostrat's table: `id`, `rank`, `ageMa`."""
    out = []
    for rank in geologic.RANKS:
        try:
            rows = geologic.read_rows(raw / pbdb.GEOLOGIC, rank)
        except (geologic.GeologicError, OSError, json.JSONDecodeError) as e:
            raise LifeError(f"the {rank} table cannot be read: {e}") from e
        out += [{"id": geologic.interval(r)["id"], "rank": rank, "ageMa": float(r["b_age"])} for r in rows]
    return out


def match_boundary(age: float, scale: list[dict]) -> dict | None:
    """The boundary within `TOLERANCE_MA` of `age`: the nearest, the coarser rank on a tie, then the lower ID."""
    near = [b for b in scale if round(abs(b["ageMa"] - age), 6) <= TOLERANCE_MA]
    return min(near, key=lambda b: (round(abs(b["ageMa"] - age), 6), geologic.RANKS.index(b["rank"]), b["id"]), default=None)


def match_events(events: list[dict], scale: list[dict]) -> tuple[list[dict], list[dict], dict]:
    """`(kept, dropped, counts)`. Each kept event has `ageMa` and `boundaryId`; each dropped one has a `reason`."""
    kept, dropped = [], []
    counts = {"too recent": 0, "no boundary": 0, "shipped": 0}
    for e in events:
        age = -e["year"] / 1e6  # the year is astronomical and the tolerance is far larger than the 1950 or 2000 epoch
        if age < MIN_EVENT_MA:
            counts["too recent"] += 1
            dropped.append({**e, "ageMa": age, "reason": "too recent"})
            continue
        found = match_boundary(age, scale)
        if found is None:
            counts["no boundary"] += 1
            dropped.append({**e, "ageMa": age, "reason": "no boundary"})
            continue
        kept.append({**e, "dateMa": age, "ageMa": found["ageMa"], "boundaryId": found["id"]})
    counts["shipped"] = len(kept)
    return kept, dropped, counts


# --- The file ---------------------------------------------------------------------------------------

def label_homonyms(rows: list[dict], parents: dict[str, str]) -> None:
    """Two published taxa can share a name (a phylum and a class, or two groups of different parents): both rows then
    show "Name (Parent)", so the list never has two lines that read the same. Rows that still read the same (one parent for both)
    add their rank, "Name (Parent, class)", and then their taxon number, "Name (Parent, class, #722)". A row whose parent is unknown keeps its name; `check_document` stops the build if two rows still read the same."""
    count = Counter(r["name"] for r in rows)
    for r in rows:
        if count[r["name"]] > 1 and parents.get(r["id"]):
            r["name"] = f"{r['name']} ({parents[r['id']]})"
    # The same name under the same parent (Spirotrichea, a phylum and a class of Intramacronucleata): add the rank.
    count = Counter(r["name"] for r in rows)
    for r in rows:
        if count[r["name"]] > 1 and r["name"].endswith(")") and "rank" in r:
            r["name"] = f"{r['name'][:-1]}, {r['rank']})"
    # The same name, parent and rank (two classes Spirotrichea): the PBDB taxon number, the only thing left that differs.
    count = Counter(r["name"] for r in rows)
    for r in rows:
        if count[r["name"]] > 1 and r["name"].endswith(")"):
            r["name"] = f"{r['name'][:-1]}, #{r['id'].removeprefix('txn:')})"


def build(raw: Path, retrieved: str | None = None) -> tuple[dict, dict]:
    """`(document, report)`. Raises `LifeError`, or `pbdb.PbdbError` for a stage or plate model that cannot be read."""
    info = read_info(raw)
    retrieved = retrieved or retrieved_date(raw)
    taxa, oldest = read_taxa(raw), read_oldest(raw)
    stages, older = pbdb.read_stages(raw), precambrian_periods(raw)
    scale = {i["id"]: i for i in geologic.build(geologic.RAW)["intervals"]}  # the file the app reads the stages from
    slices = pbdb.slice_schedule(raw)
    regions = pbdb.slice_regions(slices)
    last_age = slices[-1][0]
    plates: dict[str, pbdb.Plates] = {}
    totals = {"taxa": len(taxa), "no age": 0, "no stage": 0, "no occurrence": 0, "no slice": 0, "placed": 0,
              "appearances": 0, "slices": 0}
    appearances = []
    for t in taxa:
        if t["max"] is None:
            totals["no age"] += 1
            continue
        stage = stage_of(t["max"], t["min"], stages, older)
        if stage is None:
            totals["no stage"] += 1
            continue
        row = {"id": t["id"], "name": t["name"], "rank": t["rank"], "firstMaxMa": t["max"], "firstMinMa": t["min"],
               "stageId": scale_id(stage, scale), **({} if t["extant"] is None else {"extant": t["extant"]})}
        point = oldest.get(t["no"])
        if point is None:
            totals["no occurrence"] += 1
        else:
            where = place(point, stage, regions, plates, raw, last_age)
            if where:
                row["place"] = {"collection": point["collection"], "rangeMa": [point["max"], point["min"]], "slices": where}
                totals["placed"] += 1
                totals["slices"] += len(where)
            else:
                totals["no slice"] += 1
        appearances.append(row)
        totals["appearances"] += 1
    label_homonyms(appearances, {t["id"]: t["parent"] for t in taxa})
    appearances.sort(key=lambda a: (-a["firstMaxMa"], -a["firstMinMa"], a["id"]))
    events, event_counts = read_extinctions(raw)
    kept, dropped, matched = match_events(events, boundaries(raw))
    extinctions = [{"id": f"wd:{e['qid']}", "label": {"en": e["en"], **({"it": e["it"]} if e["it"] else {})},
                    "ageMa": e["ageMa"], "boundaryId": e["boundaryId"], **({"url": e["article"]} if e["article"] else {})}
                   for e in kept]
    extinctions.sort(key=lambda e: (-e["ageMa"], e["id"]))
    used = sorted({m for a in appearances for s in a.get("place", {}).get("slices", []) for m in [dict(slices)[s[0]]]})
    meta = {m: {"name": paleo.MODELS[m]["name"], "version": paleo.MODELS[m]["version"],
                "rangeMa": list(paleo.MODELS[m]["range"]), "sourceId": paleo.MODELS[m]["source"]} for m in used}
    doc = {"schemaVersion": 1, "kind": "FirstAppearances", "sourceId": PBDB_ID, "licence": "CC0-1.0",
           "eventSourceId": "src:wikidata", "stageTable": {"sourceId": pbdb.MACROSTRAT_ID, "scale": "international ages of the "
                                                            "Phanerozoic and periods of the Precambrian"},
           "retrieved": retrieved,
           "rule": ("each taxon goes to the stage that holds most of its first-appearance range; a tie goes to the older "
                    "stage; the range is the one PBDB publishes, the first time the database sees the group"),
           "occurrenceRule": source.OCCURRENCE_RULE,
           "positions": ("the present-day point of the oldest occurrence, moved by the plate model named in `models` to "
                         "the exact age of each slice the stage meets; no point where the point lies in no static polygon"),
           "eventRule": (f"an event takes the ICS boundary within {TOLERANCE_MA} Ma of its Wikidata date, the nearest, the "
                         f"coarser rank on a tie; the Wikidata date itself is never shown"),
           "models": meta, "appearances": appearances, "extinctions": extinctions}
    check_document(doc)
    errors = validate_file("FirstAppearances", doc)
    if errors:
        raise LifeError(f"{OUTPUT} breaks its FirstAppearances schema: " + "; ".join(f"{e['path']} {e['message']}" for e in errors[:3]))
    return doc, {**totals, **event_counts, **matched, "dropped": dropped}


DOCUMENT_KEYS = {"schemaVersion", "kind", "sourceId", "licence", "eventSourceId", "stageTable", "retrieved", "rule",
                 "occurrenceRule", "positions", "eventRule", "models", "appearances", "extinctions"}


def check_document(doc: dict) -> None:
    """Fails with `LifeError` unless `doc` has the keys, orders and unique IDs the reader relies on."""
    if set(doc) != DOCUMENT_KEYS:
        raise LifeError(f"{OUTPUT}: the document has the keys {sorted(doc)}, expected {sorted(DOCUMENT_KEYS)}")
    ids = [a["id"] for a in doc["appearances"]] + [e["id"] for e in doc["extinctions"]]
    if len(set(ids)) != len(ids):
        raise LifeError(f"{OUTPUT}: an ID is used twice")
    names = Counter(a["name"] for a in doc["appearances"])
    twice = sorted(n for n, c in names.items() if c > 1)
    if twice:
        raise LifeError(f"{OUTPUT}: two taxa read the same, {twice[:3]}: PBDB gives no parent that tells them apart")
    keys = [(-a["firstMaxMa"], -a["firstMinMa"], a["id"]) for a in doc["appearances"]]
    if keys != sorted(keys):
        raise LifeError(f"{OUTPUT}: the appearances are not sorted by age, oldest first")
    events = [(-e["ageMa"], e["id"]) for e in doc["extinctions"]]
    if events != sorted(events):
        raise LifeError(f"{OUTPUT}: the extinctions are not sorted by age, oldest first")
    for a in doc["appearances"]:
        ages = [s[0] for s in a.get("place", {}).get("slices", [])]
        if ages != sorted(set(ages)):
            raise LifeError(f"{OUTPUT}: {a['id']} has slices that are repeated or not youngest first")


def retrieved_date(raw: Path) -> str:
    """The date of the first PBDB answer of the first-appearance fetch, from the access times of
    `pbdb/taxa-datainfo.json` (not the date of the collection files, which another fetch wrote). A date is the word
    `YYYY-MM-DD` of a stamp such as "Fri 2026-12-18 01:24:09 GMT"."""
    stamps = read_info(raw).get("accessTimes") or {}
    dates = sorted(w for s in stamps.values() if isinstance(s, str) for w in s.split()
                   if len(w) == 10 and w[4] == "-" and w[7] == "-")
    if not dates:
        raise LifeError(f"{source.INFO_FILE}: the access times {stamps!r} hold no date")
    return dates[0]


def publish(raw: Path, out: Path) -> dict | None:
    """Writes `out/life/first-appearances.json`; returns the report, or None when the snapshot has no first-appearance
    files. A failure writes nothing."""
    if not present(raw):
        return None
    doc, report = build(raw)
    canonical.write(out / OUTPUT, doc)
    report["bytes"] = (out / OUTPUT).stat().st_size
    return report


def report_line(report: dict | None) -> str:
    if report is None:
        return f"{FOLDER}/: no first-appearance files in this snapshot, not written"
    left = ", ".join(f"{report[k]} {k}" for k in ("no age", "no stage"))
    drop = ", ".join(f"{report[k]} {k}" for k in ("no label", "no date", "two dates", "too recent", "no boundary"))
    return (f"{FOLDER}/: {report['bytes']:,} B, {report['appearances']:,} of {report['taxa']:,} taxa ({left} left out), "
            f"{report['placed']:,} with a place on {report['slices']:,} slices ({report['no occurrence']} with no "
            f"occurrence, {report['no slice']} on no slice); {report['shipped']} of {report['events']} extinction "
            f"events ({drop} left out)")
