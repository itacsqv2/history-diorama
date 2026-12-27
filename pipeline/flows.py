"""The flows file: voyages, monastic foundations and Dutch East India voyages on the map, `flows/flows.json` (issue #270, design 3.4 and 3.5).

The build reads the committed snapshots in `data/flows/` (`pipeline.fetch.flows` and `pipeline.fetch.foundations` write them
from Wikidata, CC0, and `pipeline.fetch.voc` from the Dutch-Asiatic Shipping register, CC BY 4.0), checks each against its lock, and writes one file. Nothing is fetched here.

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

**Monastic foundations from Wikidata.** A house with a mother house (P612) becomes one flow of kind `foundation`: an arc
from the mother house to the daughter, `reconstruction` on `endpoints`, with `t0` the founding year of the daughter and `t1`
null: the source gives no end, and the app draws the line for 100 years (`FOUNDATION_YEARS`, a display rule). The line means
"daughter house of X, founded in Y". It is not a road travelled, and it is not the spread of a religion. The snapshot
(`pipeline.fetch.foundations`) holds only pairs of monasteries, so no Shinto shrine and no person is in it. The selection,
per daughter house, each one counted once under the first reason that applies:

0. The review of the Wikipedia articles, before any rule. `womens-house`: a women's house, for which "mother house" often
   means supervision, unless its article says that nuns of the named mother house settled it (`foundations-womens-houses.json`
   lists both). `not-daughter-at-founding`: the house existed before it joined the mother house, or the date or the mother
   house belongs to another foundation. `unsettled`: the articles say only "probably", disagree, or do not exist. The last two
   are in `foundations-excluded.json`.
1. `no-mother`, `ambiguous-mother`: none, or two or more, after the rank rule. We do not choose.
2. `not-shown-christian`: neither house has a Christian class (abbey, priory, christian monastery), order or religion
   (`CHRISTIAN`), or one of them has a religion that is not Christian. One of the two is enough: the daughter house of a
   Christian house is Christian.
3. `unreferenced-mother`: the P612 statement has no reference.
4. `no-date`, `coarse-date` (coarser than a year), `unreferenced-date`, `ambiguous-date` (another date of the same rank that
   does not overlap the kept one). A reference may be Wikidata's own "imported from Wikipedia".
5. `mother-later`: the mother house has a founding date, and it is later than the daughter's.
6. `no-coordinate`, `no-label`: the rules of the voyages.
7. `too-short`: the houses are less than `MIN_FOUNDATION_KM` (1 km) apart.

**Voyages of the Dutch East India Company.** The register's voyages that arrived, grouped (`pipeline.fetch.voc`), become flows of kind
`trade`: one per direction, start, destination and dated call at the Cape. Its one segment carries `periods`: `[t0, t1, voyages]`
for each decade of departure with voyages, from the first year of departure to the end of the last year of arrival. The line is
`reconstruction` on `endpoints`: a great-circle arc from start to destination, or two arcs that meet at the Cape when the register dates a
call there for every voyage of the group. It is never a route sailed. `ref` is the register's id of the first voyage of the flow. The
selection counts voyages, each once, under the first reason that applies (`TRADE_DROP_ORDER`), after those of the refresh:

1. `area-endpoint`: a region, a coast, a river, a country or a large island (`voc-places.json`): Ceylon, China, Bengal, Zeeland.
2. `unmatched-place`: no sure point for the place.
3. `rare-route`: a flow of fewer than `MIN_VOYAGES` (5) voyages in the two centuries. The file has no room for them all.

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
from pipeline.fetch import foundations as houses
from pipeline.fetch import sparql, voc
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
FOUNDATIONS_EXCLUDED_FILE = "foundations-excluded.json"
WOMENS_HOUSES_FILE = "foundations-womens-houses.json"
REVIEW_DROPS = ("womens-house", "not-daughter-at-founding", "unsettled")
MIN_FOUNDATION_KM = 1.0
#: The orders (P611) and religions (P140) that show a house is Christian. A value outside the list proves nothing, so a new
#: one drops a house until it is added here. Orders: Cistercians, Trappists, Benedictines, Carthusians, Premonstratensians,
#: Augustinians, Dominicans, Franciscans. Religions: Catholicism and the Catholic Church, Eastern Orthodoxy, Coptic
#: Orthodox Church, Lutheranism, Anglicanism and the Church of England, Protestantism.
CHRISTIAN = {"Q166861", "Q276223", "Q131132", "Q220979", "Q339332", "Q29075", "Q131479", "Q913972",
             "Q1841", "Q9592", "Q3333484", "Q198998", "Q75809", "Q6423963", "Q82708", "Q23540"}
FOUNDATION_DROP_ORDER = (*REVIEW_DROPS, "no-mother", "ambiguous-mother", "not-shown-christian", "unreferenced-mother", "no-date", "coarse-date",
                         "unreferenced-date", "ambiguous-date", "mother-later", "no-coordinate", "no-label", "too-short")
#: The Dutch East India voyages: a flow of fewer voyages is left out, and the step of its arcs (`STEP_DEGREES` is for the others).
MIN_VOYAGES = 5
TRADE_STEP_DEGREES = 5.0
TRADE_DROP_ORDER = (*voc.DROP_ORDER, "area-endpoint", "unmatched-place", "rare-route")
DATE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


class FlowsError(Exception):
    pass


def read_json(path: Path):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as e:
        raise FlowsError(f"{path}: {e}") from e


def read_lock(src: Path = SOURCE_DIR, of=source) -> dict:
    """The checked lock of one snapshot in `src`, the voyages' or (`of=houses`) the foundations': one CC0 source with its
    files, their hashes and a retrieval date."""
    path = src / of.LOCK_FILE
    if not path.is_file():
        raise FlowsError(f"{path} is missing: run `python -m {of.__name__}`")
    lock = read_json(path)
    entries = lock.get("sources")
    if lock.get("lockVersion") != 1 or not isinstance(entries, list) or len(entries) != 1 or entries[0].get("id") != of.SOURCE_ID:
        raise FlowsError(f"{path}: not a flows lock for {of.SOURCE_ID}")
    entry = entries[0]
    if entry.get("license") != "CC0-1.0":
        raise FlowsError(f"{path}: {of.SOURCE_ID} has licence {entry.get('license')!r}, the build takes CC0-1.0 only")
    if not isinstance(entry.get("retrieved"), str) or not DATE.match(entry["retrieved"]):
        raise FlowsError(f"{path}: {of.SOURCE_ID} has no retrieved date")
    wanted = sorted(of.FILES)
    if sorted(f.get("path") for f in entry.get("files", [])) != wanted:
        raise FlowsError(f"{path}: {of.SOURCE_ID} must list {', '.join(wanted)}")
    errors = validate_document({"schemaVersion": 1, "kind": "Source", "records": [source_record(entry)]})
    if errors:
        raise FlowsError(f"{path}: invalid Source record: " + "; ".join(f"{e['path']} {e['message']}" for e in errors))
    try:
        verify_files(src, entries)
    except LockError as e:
        raise FlowsError(str(e)) from e
    return lock


def read_excluded(src: Path, items: set[str], name: str = EXCLUDED_FILE, key: str = "excluded") -> dict[str, dict]:
    """`{QID: entry}` of the list `key` in a reviewed file: `excluded.json`, the items whose destination in Wikidata is the return port, or
    `foundations-excluded.json`, the houses that were not daughters of their mother house when founded. Each entry has a
    `qid` of an item in the snapshot, a `name`, a one-line `reason` and an https `evidence` link; a QID is listed once."""
    path = src / name
    doc = read_json(path)
    entries = doc.get(key) if isinstance(doc, dict) else None
    if not isinstance(entries, list):
        raise FlowsError(f"{path}: expected {{\"{key}\": [...]}}")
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


def read_reviewed(src: Path, items: set[str]) -> dict[str, dict]:
    """`{QID: entry}` of every daughter house the review of the articles drops, each with its `drop` reason: the houses of
    `foundations-excluded.json`, and the women's houses that `foundations-womens-houses.json` does not keep."""
    found = read_excluded(src, items, FOUNDATIONS_EXCLUDED_FILE)
    for qid, e in found.items():
        if e.get("drop") not in REVIEW_DROPS[1:]:
            raise FlowsError(f"{src / FOUNDATIONS_EXCLUDED_FILE}: {qid} has drop {e.get('drop')!r}, expected {' or '.join(REVIEW_DROPS[1:])}")
    women = read_excluded(src, items, WOMENS_HOUSES_FILE)
    kept = read_excluded(src, items, WOMENS_HOUSES_FILE, "kept")
    twice = sorted((set(found) & set(women)) | ((set(found) | set(women)) & set(kept)))
    if twice:
        raise FlowsError(f"{src / WOMENS_HOUSES_FILE}: {', '.join(twice)} is on two lists")
    return found | {qid: {**e, "drop": REVIEW_DROPS[0]} for qid, e in women.items()}


def read_voc_lock(src: Path = SOURCE_DIR) -> dict:
    """The checked lock of the Dutch East India voyages: its three sources, each with its licence, its files and their hashes."""
    path = src / voc.LOCK_FILE
    if not path.is_file():
        raise FlowsError(f"{path} is missing: run `python -m {voc.__name__}`")
    lock = read_json(path)
    entries = lock.get("sources")
    wanted = {s["id"]: s["license"] for s in voc.SOURCES}
    if lock.get("lockVersion") != 1 or not isinstance(entries, list) or [e.get("id") for e in entries] != list(wanted):
        raise FlowsError(f"{path}: not a flows lock for {', '.join(wanted)}")
    if lock.get("origins", {}).get(voc.SOURCE_ID, {}).get("permission", {}).get("quote") != voc.PERMISSION:
        raise FlowsError(f"{path}: the permission to use {voc.SOURCE_ID} under CC BY 4.0 is not quoted")
    for e in entries:
        if e.get("license") != wanted[e["id"]]:
            raise FlowsError(f"{path}: {e['id']} has licence {e.get('license')!r}, the build takes {wanted[e['id']]} only")
        if not isinstance(e.get("retrieved"), str) or not DATE.match(e["retrieved"]):
            raise FlowsError(f"{path}: {e['id']} has no retrieved date")
        if [f.get("path") for f in e.get("files", [])] != voc.FILES[e["id"]]:
            raise FlowsError(f"{path}: {e['id']} must list {', '.join(voc.FILES[e['id']])}")
    errors = validate_document({"schemaVersion": 1, "kind": "Source", "records": [source_record(e) for e in entries]})
    if errors:
        raise FlowsError(f"{path}: invalid Source record: " + "; ".join(f"{e['path']} {e['message']}" for e in errors))
    try:
        verify_files(src, entries)
    except LockError as e:
        raise FlowsError(str(e)) from e
    return lock


def read_locks(src: Path = SOURCE_DIR) -> list[dict]:
    return [read_lock(src), read_lock(src, houses), read_voc_lock(src)]


def source_records(locks: list[dict]) -> list[dict]:
    """The `Source` records for `sources.json`."""
    return [source_record(e) for lock in locks for e in lock["sources"]]


# --- Geometry ---------------------------------------------------------------------------------------

def haversine_km(a: tuple[float, float], b: tuple[float, float]) -> float:
    """Great-circle distance between two `(lng, lat)` points, in kilometres."""
    (lo1, la1), (lo2, la2) = ((math.radians(x), math.radians(y)) for x, y in (a, b))
    h = math.sin((la2 - la1) / 2) ** 2 + math.cos(la1) * math.cos(la2) * math.sin((lo2 - lo1) / 2) ** 2
    return 2 * EARTH_RADIUS_KM * math.asin(min(1.0, math.sqrt(h)))


def vertex_count(arc_degrees: float, step: float = STEP_DEGREES) -> int:
    return max(2, min(MAX_VERTICES, math.ceil(arc_degrees / step) + 1))


def arc(a: tuple[float, float], b: tuple[float, float], step: float = STEP_DEGREES) -> list[list[float]]:
    """The great circle from `a` to `b` (`(lng, lat)`) as `[lng, lat]` vertices rounded to `POSITION_DIGITS`, with a
    continuous longitude (module text). The ends are the two points themselves, as rounded."""
    (lo1, la1), (lo2, la2) = ((math.radians(x), math.radians(y)) for x, y in (a, b))
    p = (math.cos(la1) * math.cos(lo1), math.cos(la1) * math.sin(lo1), math.sin(la1))
    q = (math.cos(la2) * math.cos(lo2), math.cos(la2) * math.sin(lo2), math.sin(la2))
    omega = math.acos(max(-1.0, min(1.0, sum(x * y for x, y in zip(p, q)))))
    n = vertex_count(math.degrees(omega), step)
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
    return sorted(flows, key=flow_order), dropped


def flow_order(flow: dict) -> tuple[float, str]:
    return flow["segments"][0]["t0"], flow["id"]


# --- Monastic foundations ---------------------------------------------------------------------------

def is_christian(facts: set[tuple[str, str]]) -> bool | None:
    """True when a class, an order or a religion of the house is Christian, False when it has a religion and none is
    Christian, None when nothing says. `facts` holds its `(kind, value)` rows."""
    if any(kind == "class" or value in CHRISTIAN for kind, value in facts):
        return True
    return False if any(kind == "religion" for kind, _ in facts) else None


def founding(rows: list[dict]) -> tuple[dates.DateValue | None, bool, bool]:
    """`(date, referenced, disputed)`: the founding date by the date rule of the events, whether a statement of that date
    has a reference, and whether another date of the same rank does not overlap it."""
    values: dict[dates.DateValue, bool] = {}
    for r in rows:
        value = dates.DateValue(r["time"], int(r["precision"]), sparql.ENTITY + r["calendar"], f"{source.WIKIBASE}{r['rank']}Rank")
        values[value] = values.get(value, False) or int(r["references"]) > 0
    kept = dates.select_date(sorted(values))[0]
    if kept is None:
        return None, False, False
    lo, hi = bucket(kept)
    others = [bucket(v) for v in values if v.rank == kept.rank and v != kept]
    return kept, values[kept], any(b_hi <= lo or b_lo >= hi for b_lo, b_hi in others)


def bucket(value: dates.DateValue) -> tuple[float, float]:
    return bucket_of(value.date.value, precision_from_wikidata(value.date.precision))


def foundation(qid: str, pairs: list[dict], facts: dict[str, dict[str, list[dict]]], labels: dict,
               excluded: dict | None = None) -> tuple[dict | None, str | None]:
    """`(flow, None)` for a house whose foundation passes the selection of the module text, else `(None, reason)`."""
    if qid in (excluded or {}):
        return None, excluded[qid]["drop"]
    ranked = [p for p in pairs if p["rank"] != "Deprecated"]
    best = [p for p in ranked if p["rank"] == "Preferred"] or ranked
    mothers = sorted({p["mother"] for p in best})
    if not mothers:
        return None, "no-mother"
    if len(mothers) > 1:
        return None, "ambiguous-mother"
    mother = mothers[0]
    faith = [is_christian({(r["kind"], r["value"]) for r in facts["faith"].get(q, [])}) for q in (mother, qid)]
    if False in faith or True not in faith:
        return None, "not-shown-christian"
    if not any(int(p["references"]) for p in best):
        return None, "unreferenced-mother"
    date, referenced, disputed = founding(facts["dates"].get(qid, []))
    if date is None:
        return None, "no-date"
    if date.precision < YEAR_PRECISION:
        return None, "coarse-date"
    if not referenced:
        return None, "unreferenced-date"
    if disputed:
        return None, "ambiguous-date"
    lo, hi = bucket(date)
    mother_date = founding(facts["dates"].get(mother, []))[0]
    if mother_date is not None and bucket(mother_date)[0] >= hi:
        return None, "mother-later"
    points = {}
    for q in (mother, qid):
        found = {dates.Coordinate(float(r["lon"]), float(r["lat"]), f"{source.WIKIBASE}{r['rank']}Rank", None)
                 for r in facts["coordinates"].get(q, [])}
        kept = dates.select_coordinate(sorted(found, key=dates.Coordinate.key))[0]
        if kept is None:
            return None, "no-coordinate"
        points[q] = (kept.lon, kept.lat)
    names = {q: names_of(labels, q) for q in (mother, qid)}
    if None in names.values():
        return None, "no-label"
    if haversine_km(points[mother], points[qid]) < MIN_FOUNDATION_KM:
        return None, "too-short"
    flow_id = f"flow:wd:{qid}"
    note = date.date.calendar_note

    def place(q: str) -> dict:
        return {"qid": q, "names": names[q], "point": [round_position(x) for x in points[q]]}

    return {
        "id": flow_id, "kind": "foundation", "qid": qid, "names": names[qid], "from": place(mother), "to": place(qid),
        "segments": [{"id": f"{flow_id}#1", "line": arc(points[mother], points[qid]), "t0": year_of(lo), "t1": None,
                      "certainty": "reconstruction", "basis": "endpoints", "sourceId": houses.SOURCE_ID, "ref": qid,
                      **({"calendarNote": note} if note else {})}],
    }, None


def select_foundations(doc: dict, labels: dict, excluded: dict | None = None) -> tuple[list[dict], dict[str, int]]:
    """The foundations of `foundations.json`, ordered as the file is, and how many daughter houses each reason removed."""
    facts: dict[str, dict[str, list[dict]]] = {}
    for name in ("dates", "coordinates", "faith"):
        facts[name] = {}
        for r in doc[name]:
            facts[name].setdefault(r["house"], []).append(r)
    by_daughter: dict[str, list[dict]] = {}
    for p in doc["pairs"]:
        by_daughter.setdefault(p["daughter"], []).append(p)
    flows, dropped = [], dict.fromkeys(FOUNDATION_DROP_ORDER, 0)
    for qid in sorted(by_daughter, key=sparql.qid_key):
        flow, reason = foundation(qid, by_daughter[qid], facts, labels, excluded)
        if flow is None:
            dropped[reason] += 1
        else:
            flows.append(flow)
    return sorted(flows, key=flow_order), dropped


# --- Voyages of the Dutch East India Company ----------------------------------------------------------

def read_places(src: Path) -> dict[str, dict]:
    """`{register id: entry}` of `voc-places.json`. An entry that is a point has a QID and names, and one that is not says why."""
    path = src / voc.PLACES_FILE
    found = {}
    for e in read_json(path)["places"]:
        if e["id"] in found:
            raise FlowsError(f"{path}: {e['id']} is listed twice")
        if e.get("use") in ("gazetteer", "wikidata"):
            if not re.fullmatch(r"Q[1-9][0-9]*", e.get("qid", "")) or not (e.get("names") or {}).get("en"):
                raise FlowsError(f"{path}: {e['id']} is a point without a QID or a name")
            if e.get("why") and not str(e.get("evidence", "")).startswith("https://"):
                raise FlowsError(f"{path}: {e['id']} has a reason without an https evidence link")
            if ("pointQid" in e or "point" in e) and not e.get("why"):
                raise FlowsError(f"{path}: {e['id']} takes its point from elsewhere without a reason")
        elif e.get("use") not in ("area", "unmatched") or not e.get("why"):
            raise FlowsError(f"{path}: {e['id']} has use {e.get('use')!r} or no reason")
        found[e["id"]] = e
    return found


def place_points(places: dict[str, dict], gazetteer: dict, harbours: list[dict]) -> dict[str, tuple[float, float]]:
    """`{register id: (lng, lat)}` of the places that are points."""
    out = {}
    for key, p in places.items():
        if p["use"] == "gazetteer":
            out[key] = float(gazetteer[p["match"]]["lon"]), float(gazetteer[p["match"]]["lat"])
        elif p["use"] == "wikidata":
            item, point = voc.point_item(p), p.get("point")
            found = {(r["lat"], r["lon"]) for r in harbours if r["qid"] == item}
            if point:
                found &= {(point["lat"], point["lon"])}
            # Two points are never settled by a rule: the second one of Old Goa is another town, 7 km away. The review chooses.
            if len(found) != 1:
                raise FlowsError(f"{item} has {len(found)} coordinates for {key}, the review must name one as `point`")
            ((lat, lon),) = found
            out[key] = float(lon), float(lat)
    return out


def trade_names(start: dict, end: dict, cape: bool) -> dict:
    """The name of a flow: its two ports by the register's names, without the modern one in brackets, and whether a call at the Cape is
    dated. Both flows of a pair say so: neither holds all the voyages between the two ports."""
    def short(p: dict, lang: str) -> str:
        return (p["names"].get(lang) or p["names"]["en"]).split(" (")[0]

    call = {"en": "", "it": ""} if voc.CAPE in (start["id"], end["id"]) else {
        "en": ", calling at the Cape" if cape else ", no dated call at the Cape", "it": ", con scalo al Capo" if cape else ", senza scalo datato al Capo"}
    return {"en": f"{short(start, 'en')} to {short(end, 'en')}{call['en']}", "it": f"Da {short(start, 'it')} a {short(end, 'it')}{call['it']}"}


def select_trade(doc: dict, places: dict[str, dict], points: dict[str, tuple[float, float]]) -> tuple[list[dict], dict[str, int]]:
    """The trade flows of `voc.json`, and how many voyages each reason left out, the refresh's reasons first."""
    if doc["columns"] != voc.COLUMNS:
        raise FlowsError(f"{voc.GROUPS_FILE} has the columns {doc['columns']}")
    dropped = dict.fromkeys(TRADE_DROP_ORDER, 0) | doc["dropped"]
    routes: dict[tuple, list[tuple[int, int, list[int]]]] = {}
    for direction, start, end, cape, _, first, last, voyages in doc["groups"]:
        uses = {places[p]["use"] for p in (start, end)}
        if uses & {"area", "unmatched"}:
            dropped["area-endpoint" if "area" in uses else "unmatched-place"] += len(voyages)
        else:
            routes.setdefault((direction, start, end, cape), []).append((first, last, voyages))
    flows = []
    for (direction, start, end, cape), periods in sorted(routes.items()):
        count = sum(len(v) for _, _, v in periods)
        if count < MIN_VOYAGES:
            dropped["rare-route"] += count
            continue
        periods.sort()
        stops = [points[start], points[voc.CAPE], points[end]] if cape else [points[start], points[end]]
        line = [[round_position(x) for x in stops[0]]]
        for a, b in zip(stops, stops[1:]):
            line += arc(a, b, TRADE_STEP_DEGREES)[1:]
        flow_id = f"flow:das:{direction}:{start[4:]}-{end[4:]}" + (":cape" if cape else "")
        ends = {k: {"qid": places[p]["qid"], "names": places[p]["names"], "point": [round_position(x) for x in points[p]]}
                for k, p in (("from", start), ("to", end))}
        flows.append({
            "id": flow_id, "kind": "trade", "names": trade_names(places[start], places[end], cape), **ends,
            "segments": [{"id": f"{flow_id}#1", "line": line, "t0": periods[0][0], "t1": max(p[1] for p in periods) + 1,
                          "periods": [[first, last + 1, len(v)] for first, last, v in periods],
                          "certainty": "reconstruction", "basis": "endpoints", "sourceId": voc.SOURCE_ID,
                          "ref": f"das:{min(periods[0][2])}"}],
        })
    return sorted(flows, key=flow_order), dropped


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


def document(locks: list[dict], flows: list[dict]) -> dict:
    """`flows/flows.json`. Pure: the same snapshots give the same bytes."""
    sources = [{"id": e["id"], "licence": e["license"], "attribution": e["attribution"], "url": e["url"], "retrieved": e["retrieved"]}
               for lock in locks for e in lock["sources"]]
    check_segments(flows, {s["id"] for s in sources})
    doc = {"schemaVersion": 1, "kind": "Flows", "sources": sources, "flows": sorted(flows, key=flow_order)}
    errors = validate_file("Flows", doc)
    if errors:
        raise FlowsError("flows/flows.json breaks its Flows schema: " + "; ".join(f"{e['path']} {e['message']}" for e in errors[:3]))
    return doc


def publish(out: Path, src: Path = SOURCE_DIR) -> dict:
    """Writes `flows/flows.json` under `out`. Returns the counts for the report: the voyages', the foundations' under
    `foundations` and the Dutch East India voyages' under `trade`."""
    locks = read_locks(src)
    rows = read_json(src / source.ROWS_FILE)["rows"]
    excluded = read_excluded(src, {r["item"] for r in rows})
    voyages, dropped = select(rows, read_json(src / source.LABELS_FILE), read_json(src / source.AREAS_FILE), excluded)
    houses_doc = read_json(src / houses.ROWS_FILE)
    daughters = {p["daughter"] for p in houses_doc["pairs"]}
    founded, not_founded = select_foundations(houses_doc, read_json(src / houses.LABELS_FILE),
                                              read_reviewed(src, daughters))
    voc_doc, places = read_json(src / voc.GROUPS_FILE), read_places(src)
    points = place_points(places, read_json(src / voc.GAZETTEER_FILE), read_json(src / voc.HARBOURS_FILE))
    trade, not_drawn = select_trade(voc_doc, places, points)
    canonical.write(out / OUTPUT, document(locks, [*voyages, *founded, *trade]))
    segments = [s for f in voyages for s in f["segments"]]
    return {"items": len({r["item"] for r in rows}), "flows": len(voyages), "segments": len(segments),
            "before1700": sum(1 for s in segments if s["t0"] < 1700), "dropped": dropped,
            "foundations": {"items": len(daughters), "flows": len(founded), "dropped": not_founded},
            "trade": {"items": voc_doc["voyages"], "flows": len(trade), "periods": sum(len(f["segments"][0]["periods"]) for f in trade),
                      "voyages": sum(p[2] for f in trade for p in f["segments"][0]["periods"]), "dropped": not_drawn},
            "bytes": (out / OUTPUT).stat().st_size}


def report_line(counts: dict) -> str:
    def drops(dropped: dict[str, int]) -> str:
        return ", ".join(f"{n} {why}" for why, n in dropped.items() if n) or "none"

    founded, trade = counts["foundations"], counts["trade"]
    return (f"{OUTPUT}: {counts['flows']} flows of {counts['items']} items, {counts['segments']} segments "
            f"({counts['before1700']} before 1700); dropped {drops(counts['dropped'])}; "
            f"{founded['flows']} foundations of {founded['items']} houses; dropped {drops(founded['dropped'])}; "
            f"{trade['voyages']} Dutch East India voyages of {trade['items']} in {trade['flows']} flows; dropped {drops(trade['dropped'])}; {counts['bytes']:,} B")
