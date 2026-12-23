"""Stand-in event chunks for the browser and unit tests of the engine worker (issue #56).

The chunking task (#53) has not shipped real chunks yet. Until it does, the worker tests read the
files this module writes to `app/e2e/fixtures/events/`: an `events/index.json` and its chunks, in the
#48 contract. Every value that says something about the past comes from the committed event fixtures
(`fixtures/raw/wikidata/events/`, the #49 cut), re-encoded by the fixed rules below. No title, date or
coordinate is written by hand.

    python -m pipeline.standins            # rewrite app/e2e/fixtures/events/
    python -m pipeline.standins --check    # exit 1 if the committed files differ from a fresh run

Copied or re-encoded from the fixtures:

- `id`: `wd:<QID>`, or `wd:<QID>#P571` for an inception, as design section 4 names
  `wd:Q244952#P571`.
- `title`: the item's `wbgetentities` labels as the cut kept them, `{lang: value}`, through the
  pipeline's `normalize_text`. An item with no label is left out.
- `interval` and `precisionYears`: the chosen date row (below), read by `calendar.from_query_service`
  and widened to its precision bucket, as `bucketOf` in `packages/time` does. A P580 row ends at the
  bucket end of the item's best P582 row when that is later.
- `calendarNote`: `julian` when the row's calendar model is Julian.
- `geometry`: the item's best coordinate (`event_sample.best_coordinate`).
- `region`: the region of that coordinate (`regions.RegionIndex` on the fixture Natural Earth file).

Test values, not data (the README says so):

- `relevance`: `min(1, sitelinks / 300)`, rounded to 3 decimals, as the only signal `language-breadth`.
- `minZoom`: `round((1 - score) * 11)`, the spike's rule that the engine benchmark also uses.
- `domain`: `politics` for every event. The worker never reads it; #53 classifies events.
- `sources`: one reference to `src:wikidata` with the QID as locator. `verification`: `unreviewed`.

The chosen date row of an item: its rows in the window (all rows for an AC item), best first by
property (P585, P580, P571), rank, finer precision, then time.

Which items: the AC items; for each region and each 25-year slice of 1400 to 1600, the 3 events with
the most sitelinks; every event within 3 km of Santa Maria delle Grazie (wd:Q244952), for city zoom;
and the event dated at 1500 that lies farthest from the world view centre (20° E, 30° N), for the
globe horizon. Chunks: regular chunks 1100–1400, 1400–1450, 1450–1500, 1500–1550, 1550–1600 and
1600–1800, and one long-items chunk per era (1000–1500, 1500–1800) for events longer than 200 years or
with a precision of 100 years or more (design 3.7). An event goes to every chunk its interval overlaps.
"""

import argparse
import gzip
import json
import sys
from pathlib import Path

from pipeline import canonical
from pipeline.calendar import JULIAN, days_in_month, from_calendar, from_query_service
from pipeline.fetch import event_sample, events, regions, sparql
from pipeline.fetch.sources import natural_earth_file, read_geojson
from pipeline.schema.text import normalize_text
from pipeline.schema.validate import validate_document

ROOT = Path(__file__).resolve().parents[1]
RAW = ROOT / "fixtures" / "raw"
EVENTS = RAW / "wikidata" / "events"
OUT = ROOT / "app" / "e2e" / "fixtures" / "events"

WINDOW = (1400, 1600)
SLICE_YEARS = 25
PER_SLICE = 3
CITY_QID = "Q244952"
CITY_KM = 3.0
WORLD_CENTRE = (20.0, 30.0)  # `WORLD_CENTER` in app/src/map/useMapInstance.ts
HORIZON_YEAR = 1500
SITELINKS_FOR_FULL_SCORE = 300
PROPS = ("P585", "P580", "P571")
# Eras of the fixture build (`polities/index.json`) that the chunks below fall in.
ERAS = ((1000, 1500), (1500, 1800))
REGULAR = ((1100, 1400), (1400, 1450), (1450, 1500), (1500, 1550), (1550, 1600), (1600, 1800))
LONG_YEARS = 200
LONG_PRECISION = 100

DAY, MONTH = 1 / 365.2425, 1 / 12  # `PRECISION` in packages/time/src/precision.ts


def precision_years(p: int) -> float:
    """`precisionFromWikidata` in packages/time."""
    if p >= 11:
        return DAY
    if p == 10:
        return MONTH
    return float(10 ** (9 - p))


def bucket(year: int, month: int | None, day: int | None, precision: float) -> tuple[float, float]:
    """`bucketOf` in packages/time, for the precisions the fixtures hold (day to millennium)."""
    if precision <= DAY:
        start = from_calendar(year, month, day)
        if day < days_in_month(year, month):
            return start, from_calendar(year, month, day + 1)
        return start, (from_calendar(year, month + 1, 1) if month < 12 else year + 1)
    if precision <= MONTH:
        return from_calendar(year, month, 1), (from_calendar(year, month + 1, 1) if month < 12 else year + 1)
    if precision == 1:
        return year, year + 1
    if precision == 10:
        start = (year // 10) * 10
        return start, start + 10
    if precision in (100, 1000):
        size = int(precision)
        if year >= 1:
            n = -(-year // size)
            return size * (n - 1) + 1, size * n + 1
        n = -(-(1 - year) // size)
        return -size * n + 1, -size * (n - 1) + 1
    raise ValueError(f"precision {precision} years is not in the fixtures")


def row_date(row: dict):
    d = from_query_service(row["time"], int(row["precision"]), row["calendar"])
    p = precision_years(d.precision)
    return d, p, bucket(d.year, d.month, d.day, p)


def row_key(row: dict) -> tuple:
    return (PROPS.index(row["prop"]), events.RANKS.get(row["rank"], 3), -int(row["precision"]), row["time"])


def end_from_p582(links: list[dict]) -> float | None:
    rows = [r for r in links if r.get("prop", "").endswith("/P582") and "time" in r and "precision" in r and "calendar" in r]
    if not rows:
        return None
    best = min(rows, key=lambda r: (events.RANKS.get(r["rank"], 3), -int(r["precision"]), r["time"]))
    return row_date(best)[2][1]


def make_event(qid: str, rows: list[dict], links: list[dict], entity: dict, index, in_window: bool) -> dict | None:
    labels = {lang: normalize_text(v["value"]) for lang, v in sorted((entity.get("labels") or {}).items()) if v.get("value")}
    if not labels:
        return None
    dated = [r for r in rows if r["prop"] in PROPS]
    if in_window:
        dated = [r for r in dated if WINDOW[0] <= events.year_of(r["time"]) < WINDOW[1]]
    if not dated:
        return None
    row = min(dated, key=row_key)
    d, precision, (start, end) = row_date(row)
    if row["prop"] == "P580" and (stop := end_from_p582(links)) is not None and stop > start:
        end = stop
    lon, lat = event_sample.best_coordinate(rows)
    sitelinks = max(int(r["sitelinks"]) for r in rows)
    score = round(min(1.0, sitelinks / SITELINKS_FOR_FULL_SCORE), 3)
    event = {
        "id": f"wd:{qid}#P571" if row["prop"] == "P571" else f"wd:{qid}",
        "title": labels,
        "interval": {"start": start, "end": end},
        "precisionYears": precision,
        "geometry": {"type": "Point", "coordinates": [lon, lat]},
        "entityIds": [],
        "personIds": [],
        "domain": "politics",
        "region": index.region_of(lon, lat),
        "relevance": {"score": score, "signals": {"language-breadth": score}},
        "minZoom": round((1 - score) * 11),
        "relatedIds": [],
        "sources": [{"sourceId": "src:wikidata", "locator": qid}],
        "mediaIds": [],
        "verification": "unreviewed",
    }
    if row["calendar"] == JULIAN:
        event["calendarNote"] = "julian"
    return {"event": event, "qid": qid, "sitelinks": sitelinks}


GZ_TOLERANCE = 0.005  # the largest difference seen between two zlib builds on these files is 0.11%


def km(a: tuple[float, float], b: tuple[float, float]) -> float:
    return regions.haversine_km(a[0], a[1], b[0], b[1])


def choose(candidates: dict[str, dict], ac: list[str]) -> list[dict]:
    chosen = {q: candidates[q] for q in ac if q in candidates}
    missing = [q for q in ac if q not in candidates]
    if missing:
        raise SystemExit(f"AC items without a dated, labelled event: {missing}")
    rank = lambda c: (-c["sitelinks"], sparql.qid_key(c["qid"]))  # noqa: E731
    window = [c for q, c in candidates.items() if q not in ac and c["in_window"]]
    groups: dict[tuple[str, int], list[dict]] = {}
    for c in window:
        e = c["event"]
        group = (e["region"], int((e["interval"]["start"] - WINDOW[0]) // SLICE_YEARS))
        groups.setdefault(group, []).append(c)
    for group in sorted(groups):
        for c in sorted(groups[group], key=rank)[:PER_SLICE]:
            chosen[c["qid"]] = c
    city = tuple(chosen[CITY_QID]["event"]["geometry"]["coordinates"])
    for c in window:
        if km(tuple(c["event"]["geometry"]["coordinates"]), city) <= CITY_KM:
            chosen[c["qid"]] = c
    at = [c for c in window if c["event"]["interval"]["start"] <= HORIZON_YEAR < c["event"]["interval"]["end"]]
    far = max(at, key=lambda c: (km(tuple(c["event"]["geometry"]["coordinates"]), WORLD_CENTRE), c["qid"]))
    chosen[far["qid"]] = far
    return [chosen[q]["event"] for q in sparql.sorted_qids(chosen)]


def is_long(e: dict) -> bool:
    iv = e["interval"]
    return iv["end"] - iv["start"] > LONG_YEARS or e["precisionYears"] >= LONG_PRECISION


def overlaps(e: dict, start: float, end: float) -> bool:
    return e["interval"]["start"] < end and start < e["interval"]["end"]


def era_of(start: float) -> tuple[int, int]:
    return next(era for era in ERAS if era[0] <= start < era[1])


def chunk_files(chosen: list[dict]) -> dict[str, bytes]:
    """`{file name: bytes}` for the index and every chunk."""
    files: dict[str, bytes] = {}
    entries = []
    plan = [(f"{s}-{e}", (s, e), False, era_of(s)) for s, e in REGULAR]
    plan += [(f"long-{s}-{e}", (s, e), True, (s, e)) for s, e in ERAS]
    for key, (start, end), long, era in plan:
        records = [e for e in chosen if is_long(e) == long and overlaps(e, start, end)]
        if not records:
            raise SystemExit(f"chunk {key} would be empty")
        doc = {"schemaVersion": 1, "kind": "HistoricalEvent", "records": records}
        data = (canonical.dumps(doc) + "\n").encode("utf-8")
        files[f"{key}.json"] = data
        entries.append({
            "key": key, "interval": {"start": start, "end": end}, "long": long,
            "era": {"start": era[0], "end": era[1]}, "count": len(records),
            "gzBytes": len(gzip.compress(data, compresslevel=9, mtime=0)), "path": f"events/{key}.json",
        })
    files["index.json"] = (canonical.dumps({"schemaVersion": 1, "kind": "EventChunkIndex", "records": entries}) + "\n").encode("utf-8")
    for name, data in files.items():
        errors = validate_document(json.loads(data))
        if errors:
            raise SystemExit(f"{name}: {errors[:3]}")
    return files


def build() -> dict[str, bytes]:
    index = regions.RegionIndex(read_geojson(RAW / f"{natural_earth_file(regions.ADMIN0_LAYER)}.zip")["features"])
    ac = sparql.sorted_qids(events.AC_ITEMS)
    items = {o["id"]: o["rows"] for o in event_sample.iter_zip_lines(EVENTS / "items.jsonl.zip")}
    links = {o["id"]: o["rows"] for o in event_sample.iter_zip_lines(EVENTS / "links.jsonl.zip")}
    entities = {o["id"]: o for o in event_sample.iter_zip_lines(EVENTS / "entities.jsonl.zip") if o.get("id") in items}
    candidates = {}
    for qid, rows in items.items():
        c = make_event(qid, rows, links.get(qid, []), entities.get(qid, {}), index, in_window=qid not in ac)
        if c is not None:
            c["in_window"] = qid not in ac
            candidates[qid] = c
    return chunk_files(choose(candidates, ac))


def same(name: str, committed: bytes | None, fresh: bytes | None) -> bool:
    """Byte equality, except `gzBytes` in the index: its value depends on the zlib Python was built with, so a
    committed size within `GZ_TOLERANCE` of the fresh one counts as equal."""
    if committed == fresh:
        return True
    if name != "index.json" or committed is None or fresh is None:
        return False
    old, new = json.loads(committed), json.loads(fresh)
    if (canonical.dumps(old) + "\n").encode("utf-8") != committed or len(old["records"]) != len(new["records"]):
        return False
    for a, b in zip(old["records"], new["records"]):
        if abs(a["gzBytes"] - b["gzBytes"]) > GZ_TOLERANCE * b["gzBytes"]:
            return False
        a["gzBytes"] = b["gzBytes"]
    return old == new


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n", 1)[0])
    parser.add_argument("--check", action="store_true", help="compare with the committed files instead of writing")
    args = parser.parse_args(argv)
    files = build()
    if args.check:
        on_disk = {p.name: p.read_bytes() for p in OUT.glob("*.json")}
        changed = sorted(n for n in set(on_disk) | set(files) if not same(n, on_disk.get(n), files.get(n)))
        if changed:
            print(f"stand-ins out of date: {', '.join(changed)}; run python -m pipeline.standins", file=sys.stderr)
            return 1
        print(f"stand-ins match: {len(files)} files")
        return 0
    OUT.mkdir(parents=True, exist_ok=True)
    for old in OUT.glob("*.json"):
        if old.name not in files:
            old.unlink()
    for name, data in files.items():
        (OUT / name).write_bytes(data)
    print(f"wrote {len(files)} files to {OUT}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
