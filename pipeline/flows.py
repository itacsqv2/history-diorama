"""The flows file: voyages on the map, `flows/flows.json` (issue #270, design 3.4 and 3.5).

The build reads the committed snapshot `data/flows/` (`pipeline.fetch.flows` writes it from Wikidata, CC0), checks it
against its lock, and writes one file. Nothing is fetched here.

A flow has one or more segments. Each segment says how sure the drawing is, and why:

- `certainty`: `certain` (shape and dates are the source's own, documented), `estimate` (the source gives the shape or
  the dates with a stated margin) or `reconstruction` (the shape is inferred, by a model or by us from endpoints).
- `basis`: `source`, `endpoints` or `model`. It is the reason, so the screen can write it in words.
- `sourceId` and `ref`: the source in the file's `sources`, and the item in it (a QID).

**The rule that never bends:** a segment whose basis is `endpoints` or `model` is never `certain`. `check_segments` raises
on it and so do the two file validators (`certainty-basis`), so a later source cannot ship a drawn guess as a fact.

**Voyages from Wikidata.** An expedition item becomes one flow with one segment: a great-circle arc between its start
point (P1427) and its destination point (P1444), `reconstruction` on `endpoints`. Wikidata holds no route, so the arc
is ours. The selection, in the order it is applied, with each dropped item counted once under the first reason that
applies:

0. `return-port`: the item is in `data/flows/excluded.json`, the reviewed list of items whose P1444 is the port a round trip
   came back to, not where it went (Cook's third voyage is Plymouth to Sheerness in Wikidata). Each entry has a one-line
   reason and the evidence (the item's description or its article naming the real destination). There is no rule such as
   "same country": it drops real trips. `test_flows.py` pins the list.
1. `no-start`: no start time is left after the date rule of `pipeline.events.dates` (deprecated rank dropped, preferred
   rank kept, finest precision, earliest value). `coarse-date`: a start or end coarser than a year.
2. `no-endpoint`: no start or no destination place; `ambiguous-endpoint`: two or more places are left after dropping
   deprecated ranks and keeping the preferred ones, so which one is meant is not known and we do not choose. The rows
   hold every P1427 and P1444 statement whether or not its place has a coordinate, so a place without one counts here.
   `area-endpoint`: the place is a country, a sovereign state, a continent or a geographic region (`areas.json`), so the
   only point we could draw is its centroid, and a centroid is never drawn as a place.
3. `no-coordinate`: a place has no non-deprecated Earth coordinate. The coordinate rule is the one of the events
   (preferred rank, then the smallest `(lon, lat)`).
4. `no-label`: no English, multilingual or Italian label to name the voyage.
5. `end-before-start`: the end bucket does not end after the start bucket starts.
6. `too-short`: the two points are less than `MIN_KM` (200 km) apart. A circumnavigation starts where it ends, so it has
   no arc to draw and lands here.

`t0` is the start of the start date's bucket and `t1` the end of the end date's bucket (as an event interval); a voyage
with no end time has `t1: null`. A date flagged Julian in Wikidata gives the segment `calendarNote: "julian"`, as it does an
event. Years are the project's astronomical decimal years, rounded to `YEAR_DIGITS`.

**The arc.** Points of the great circle, one every `STEP_DEGREES` of arc, at least 2 and at most `MAX_VERTICES` (64), rounded
to 0.01 degree. The first vertex is the start point and the last the destination, as rounded. Longitude is continuous: the
first vertex is in [-180, 180] and each later one is within 180 degrees of the one before, so an arc across the
antimeridian runs past 180 instead of jumping the map. A vertex's longitude is therefore in [-360, 360], and `line[-1][0]`
may differ from `to.point[0]` by 360 (the same place on another copy of the world). The renderer draws with world copies
(PR 2); `from.point` and `to.point` stay in [-180, 180].

The file is at most `budget.FLOWS_CAP` (150,000 B), a page budget: the data lives on R2, but the app loads this file in one
request. The build fails above it.
"""

import json
import math
import re
from pathlib import Path

from pipeline import canonical
from pipeline.events import dates
from pipeline.fetch import flows as source
from pipeline.fetch import sparql
from pipeline.fetch.sources import LockError, source_record, verify_files
from pipeline.schema import validate_document, validate_file
from pipeline.time_model import bucket_of, precision_from_wikidata

SOURCE_DIR = source.DIR
LOCK_FILE = source.LOCK_FILE
FOLDER = "flows"
OUTPUT = f"{FOLDER}/flows.json"
SOURCE_ID = source.SOURCE_ID
CHANGES = tuple(source.SOURCE["changes"])
MIN_KM = 200.0
EARTH_RADIUS_KM = 6371.0088
STEP_DEGREES = 1.5
MAX_VERTICES = 64
POSITION_DIGITS = 2
YEAR_DIGITS = 4
YEAR_PRECISION = 9  # Wikidata precision of one year
CERTAINTIES = ("certain", "estimate", "reconstruction")
BASES = ("source", "endpoints", "model")
# A basis that is only a guess about the shape can never be `certain`.
GUESS_BASES = ("endpoints", "model")
DROP_ORDER = ("return-port", "no-start", "coarse-date", "no-endpoint", "ambiguous-endpoint", "area-endpoint", "no-coordinate",
              "no-label", "end-before-start", "too-short")
EXCLUDED_FILE = "excluded.json"
DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


class FlowsError(Exception):
    pass


def read_json(path: Path):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as e:
        raise FlowsError(f"{path}: {e}") from e


def read_lock(src: Path = SOURCE_DIR) -> dict:
    """The checked lock of `src`: one CC0 source with its two files, their hashes and a retrieval date."""
    path = src / LOCK_FILE
    if not path.is_file():
        raise FlowsError(f"{path} is missing: run `python -m pipeline.fetch.flows`")
    lock = read_json(path)
    entries = lock.get("sources")
    if lock.get("lockVersion") != 1 or not isinstance(entries, list) or len(entries) != 1 or entries[0].get("id") != SOURCE_ID:
        raise FlowsError(f"{path}: not a flows lock for {SOURCE_ID}")
    entry = entries[0]
    if entry.get("license") != "CC0-1.0":
        raise FlowsError(f"{path}: {SOURCE_ID} has licence {entry.get('license')!r}, the build takes CC0-1.0 only")
    if not isinstance(entry.get("retrieved"), str) or not DATE.match(entry["retrieved"]):
        raise FlowsError(f"{path}: {SOURCE_ID} has no retrieved date")
    wanted = sorted((source.ROWS_FILE, source.LABELS_FILE, source.AREAS_FILE))
    if sorted(f.get("path") for f in entry.get("files", [])) != wanted:
        raise FlowsError(f"{path}: {SOURCE_ID} must list {', '.join(wanted)}")
    errors = validate_document({"schemaVersion": 1, "kind": "Source", "records": [source_record(entry)]})
    if errors:
        raise FlowsError(f"{path}: invalid Source record: " + "; ".join(f"{e['path']} {e['message']}" for e in errors))
    try:
        verify_files(src, entries)
    except LockError as e:
        raise FlowsError(str(e)) from e
    return lock


def read_excluded(src: Path, items: set[str]) -> dict[str, dict]:
    """`{QID: entry}` of `excluded.json`: the items whose destination in Wikidata is the return port. Each entry has a
    `qid` of an item in the snapshot, a `name`, a one-line `reason` and an https `evidence` link; a QID is listed once."""
    path = src / EXCLUDED_FILE
    doc = read_json(path)
    entries = doc.get("excluded") if isinstance(doc, dict) else None
    if not isinstance(entries, list):
        raise FlowsError(f"{path}: expected {{\"excluded\": [...]}}")
    found: dict[str, dict] = {}
    for e in entries:
        qid = e.get("qid") if isinstance(e, dict) else None
        if not isinstance(qid, str) or not re.fullmatch(r"Q[1-9][0-9]*", qid):
            raise FlowsError(f"{path}: an entry has no QID")
        if qid in found:
            raise FlowsError(f"{path}: {qid} is listed twice")
        for key in ("name", "reason"):
            if not isinstance(e.get(key), str) or not e[key].strip():
                raise FlowsError(f"{path}: {qid} has no {key}")
        if not isinstance(e.get("evidence"), str) or not e["evidence"].startswith("https://"):
            raise FlowsError(f"{path}: {qid} has no https evidence link")
        if qid not in items:
            raise FlowsError(f"{path}: {qid} is not an item of the snapshot")
        found[qid] = e
    return found


def source_records(lock: dict) -> list[dict]:
    """The `Source` records for `sources.json`."""
    return [source_record(e) for e in lock["sources"]]


# --- Geometry ---------------------------------------------------------------------------------------

def haversine_km(a: tuple[float, float], b: tuple[float, float]) -> float:
    """Great-circle distance between two `(lng, lat)` points, in kilometres."""
    (lo1, la1), (lo2, la2) = ((math.radians(x), math.radians(y)) for x, y in (a, b))
    h = math.sin((la2 - la1) / 2) ** 2 + math.cos(la1) * math.cos(la2) * math.sin((lo2 - lo1) / 2) ** 2
    return 2 * EARTH_RADIUS_KM * math.asin(min(1.0, math.sqrt(h)))


def vertex_count(arc_degrees: float) -> int:
    return max(2, min(MAX_VERTICES, math.ceil(arc_degrees / STEP_DEGREES) + 1))


def arc(a: tuple[float, float], b: tuple[float, float]) -> list[list[float]]:
    """The great circle from `a` to `b` (`(lng, lat)`) as `[lng, lat]` vertices rounded to `POSITION_DIGITS`, with a
    continuous longitude (module text). The ends are the two points themselves, as rounded."""
    (lo1, la1), (lo2, la2) = ((math.radians(x), math.radians(y)) for x, y in (a, b))
    p = (math.cos(la1) * math.cos(lo1), math.cos(la1) * math.sin(lo1), math.sin(la1))
    q = (math.cos(la2) * math.cos(lo2), math.cos(la2) * math.sin(lo2), math.sin(la2))
    omega = math.acos(max(-1.0, min(1.0, sum(x * y for x, y in zip(p, q)))))
    n = vertex_count(math.degrees(omega))
    out: list[list[float]] = []
    previous = None
    for i in range(n):
        t = i / (n - 1)
        if i == 0:
            lng, lat = a
        elif i == n - 1:
            lng, lat = b
        else:
            k1, k2 = math.sin((1 - t) * omega) / math.sin(omega), math.sin(t * omega) / math.sin(omega)
            x, y, z = (k1 * u + k2 * v for u, v in zip(p, q))
            lng, lat = math.degrees(math.atan2(y, x)), math.degrees(math.atan2(z, math.hypot(x, y)))
        if previous is not None:
            while lng - previous > 180:
                lng -= 360
            while lng - previous < -180:
                lng += 360
        previous = lng
        out.append([lng, lat])
    return [[round_position(lng), round_position(lat)] for lng, lat in out]


def round_position(x: float) -> float:
    r = round(x, POSITION_DIGITS)
    return 0.0 if r == 0 else r


# --- Selection --------------------------------------------------------------------------------------

def expand(row: dict) -> dict:
    """The row as the query service sent it: the prefixes `pipeline.fetch.flows.shorten` cut are put back."""
    out = dict(row)
    for k in source.IRI_FIELDS:
        if k in out:
            out[k] = sparql.ENTITY + out[k]
    for k in source.RANK_FIELDS:
        if k in out:
            out[k] = f"{source.WIKIBASE}{out[k]}Rank"
    return out


def date_of(rows: list[dict], prefix: str) -> dates.DateValue | None:
    """The kept `start` or `end` value by the date rule of the events, or None when there is none."""
    values = sorted({dates.DateValue(r[prefix], int(r[f"{prefix}Precision"]), r[f"{prefix}Calendar"], r[f"{prefix}Rank"])
                     for r in rows if prefix in r})
    return dates.select_date(values)[0]


def place_of(rows: list[dict], prefix: str) -> tuple[str | None, str | None]:
    """`(QID, reason)`: the one place of `from` or `to` after dropping deprecated ranks and keeping the preferred, or
    the reason there is none (`no-endpoint`) or more than one (`ambiguous-endpoint`)."""
    ranked = {(sparql.qid(r[prefix]), r[f"{prefix}Rank"]) for r in rows}
    candidates = [(q, rank) for q, rank in ranked if rank != dates.DEPRECATED]
    preferred = [(q, rank) for q, rank in candidates if rank == dates.PREFERRED]
    places = sorted({q for q, _ in (preferred or candidates)})
    if not places:
        return None, "no-endpoint"
    return (places[0], None) if len(places) == 1 else (None, "ambiguous-endpoint")


def point_of(rows: list[dict], prefix: str, qid: str) -> tuple[float, float] | None:
    """The `(lng, lat)` of place `qid` by the coordinate rule of the events, or None when it has no coordinate or every
    one is deprecated. A row of a place without a coordinate has no `Lon`, `Lat` or `CoordRank`."""
    found = [dates.Coordinate(float(r[f"{prefix}Lon"]), float(r[f"{prefix}Lat"]), r[f"{prefix}CoordRank"], None)
             for r in rows if sparql.qid(r[prefix]) == qid and f"{prefix}Lon" in r]
    kept = dates.select_coordinate(sorted(set(found), key=dates.Coordinate.key))[0]
    return None if kept is None else (kept.lon, kept.lat)


def unwiki(label: str) -> str:
    """A label that is a wiki title (underscores, no spaces) gets spaces: `Mission_Lancrenon,_1905-1906`."""
    return label.replace("_", " ") if "_" in label and " " not in label else label


def names_of(labels: dict, qid: str) -> dict | None:
    """`{en, it?}`: English, else the multilingual label, else Italian, for `en`. None when there is no label."""
    have = {k: unwiki(v) for k, v in labels.get(qid, {}).items()}
    en = have.get("en") or have.get("mul") or have.get("it")
    if not en:
        return None
    return {"en": en, **({"it": have["it"]} if have.get("it") and have["it"] != en else {})}


def year_of(value: float) -> float:
    return round(value, YEAR_DIGITS)


def voyage(qid: str, rows: list[dict], labels: dict, areas: dict | None = None,
           excluded: dict | None = None) -> tuple[dict | None, str | None]:
    """`(flow, None)` for a voyage that passes the selection, else `(None, reason)`. `areas` is `areas.json` and
    `excluded` the entries of `excluded.json`, both by QID."""
    if qid in (excluded or {}):
        return None, "return-port"
    start = date_of(rows, "start")
    if start is None:
        return None, "no-start"
    end = date_of(rows, "end")
    if min(start.precision, end.precision if end else YEAR_PRECISION) < YEAR_PRECISION:
        return None, "coarse-date"
    ends, points = {}, {}
    for prefix in ("from", "to"):
        ends[prefix], reason = place_of(rows, prefix)
        if reason:
            return None, reason
    if any(ends[p] in (areas or {}) for p in ends):
        return None, "area-endpoint"
    for prefix in ("from", "to"):
        points[prefix] = point_of(rows, prefix, ends[prefix])
        if points[prefix] is None:
            return None, "no-coordinate"
    names = names_of(labels, qid)
    places = {p: names_of(labels, ends[p]) for p in ends}
    if names is None or any(v is None for v in places.values()):
        return None, "no-label"
    lo, hi = bucket_of(start.date.value, precision_from_wikidata(start.date.precision))
    t1 = None
    if end is not None:
        e_hi = bucket_of(end.date.value, precision_from_wikidata(end.date.precision))[1]
        if e_hi <= lo:
            return None, "end-before-start"
        t1 = year_of(e_hi)
    if haversine_km(points["from"], points["to"]) < MIN_KM:
        return None, "too-short"
    note = start.date.calendar_note or (end.date.calendar_note if end else None)
    flow_id = f"flow:wd:{qid}"

    def place(p: str) -> dict:
        return {"qid": ends[p], "names": places[p], "point": [round_position(points[p][0]), round_position(points[p][1])]}

    return {
        "id": flow_id, "kind": "voyage", "qid": qid, "names": names, "from": place("from"), "to": place("to"),
        "segments": [{"id": f"{flow_id}#1", "line": arc(points["from"], points["to"]), "t0": year_of(lo), "t1": t1,
                      "certainty": "reconstruction", "basis": "endpoints", "sourceId": SOURCE_ID, "ref": qid,
                      **({"calendarNote": note} if note else {})}],
    }, None


def select(rows: list[dict], labels: dict, areas: dict | None = None,
           excluded: dict | None = None) -> tuple[list[dict], dict[str, int]]:
    """The flows, ordered by `t0` then id, and how many items each drop reason removed."""
    by_item: dict[str, list[dict]] = {}
    for r in map(expand, rows):
        by_item.setdefault(sparql.qid(r["item"]), []).append(r)
    flows, dropped = [], dict.fromkeys(DROP_ORDER, 0)
    for qid in sorted(by_item, key=sparql.qid_key):
        flow, reason = voyage(qid, by_item[qid], labels, areas, excluded)
        if flow is None:
            dropped[reason] += 1
        else:
            flows.append(flow)
    flows.sort(key=lambda f: (f["segments"][0]["t0"], f["id"]))
    return flows, dropped


def check_segments(flows: list[dict], source_ids: set[str]) -> None:
    """The build's own rules, in plain words (the schema and the two validators check them again): a segment's
    certainty and basis are known; `endpoints` and `model` are never `certain`; its source is in the file's `sources`."""
    for f in flows:
        for s in f["segments"]:
            if s["certainty"] not in CERTAINTIES or s["basis"] not in BASES:
                raise FlowsError(f"{s['id']} has certainty {s['certainty']!r} and basis {s['basis']!r}, outside the known words")
            if s["certainty"] == "certain" and s["basis"] in GUESS_BASES:
                raise FlowsError(f"{s['id']} is certain on the basis {s['basis']!r}: a shape guessed from endpoints or a "
                                 "model is never certain")
            if s["sourceId"] not in source_ids:
                raise FlowsError(f"{s['id']} cites {s['sourceId']!r}, which is not in the file's sources")


def document(lock: dict, rows: list[dict], labels: dict, areas: dict | None = None,
             excluded: dict | None = None) -> tuple[dict, dict[str, int]]:
    """`flows/flows.json` and the drop counts. Pure: the same snapshot gives the same bytes."""
    entry = lock["sources"][0]
    flows, dropped = select(rows, labels, areas, excluded)
    sources = [{"id": entry["id"], "licence": "CC0-1.0", "attribution": entry["attribution"], "url": entry["url"],
                "retrieved": entry["retrieved"]}]
    check_segments(flows, {s["id"] for s in sources})
    doc = {"schemaVersion": 1, "kind": "Flows", "sources": sources, "flows": flows}
    errors = validate_file("Flows", doc)
    if errors:
        raise FlowsError("flows/flows.json breaks its Flows schema: " + "; ".join(f"{e['path']} {e['message']}" for e in errors[:3]))
    return doc, dropped


def publish(out: Path, src: Path = SOURCE_DIR) -> dict:
    """Writes `flows/flows.json` under `out`. Returns the counts for the report."""
    lock = read_lock(src)
    rows = read_json(src / source.ROWS_FILE)["rows"]
    excluded = read_excluded(src, {r["item"] for r in rows})
    doc, dropped = document(lock, rows, read_json(src / source.LABELS_FILE), read_json(src / source.AREAS_FILE), excluded)
    canonical.write(out / OUTPUT, doc)
    segments = [s for f in doc["flows"] for s in f["segments"]]
    return {"items": len({r["item"] for r in rows}), "flows": len(doc["flows"]), "segments": len(segments),
            "before1700": sum(1 for s in segments if s["t0"] < 1700), "dropped": dropped,
            "bytes": (out / OUTPUT).stat().st_size}


def report_line(counts: dict) -> str:
    dropped = ", ".join(f"{n} {why}" for why, n in counts["dropped"].items() if n)
    return (f"{OUTPUT}: {counts['flows']} flows of {counts['items']} items, {counts['segments']} segments "
            f"({counts['before1700']} before 1700), {counts['bytes']:,} B; dropped {dropped or 'none'}")
