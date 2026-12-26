"""Stage 8 of the event build: run the stages and write `data/stage/wikidata/` (issue #50, plan sections 1, 2, 7).

`run` reads the raw folder of the build, either an extracted snapshot (it has
`wikidata/events/manifest.json`) or the committed fixtures, runs stages 1 to 7, with the NOAA step of
#52 (`noaa.normalize` on the folder's NOAA rows, then `dedupe.match` against the Wikidata earthquakes)
and the region and relevance step of #51 (`relevance.assign`, on the Natural Earth admin-0 file of the
same folder) between stages 6 and 7, and writes, with `canonical.write`:

| File | Kind |
|---|---|
| `events.json` | `HistoricalEvent`, with `region`, `relevance` and `minZoom` from `relevance.assign` (#51); Wikidata and NOAA events (#52) |
| `places.json` | `HistoricalPlace` |
| `people.json` | `HistoricalPerson` |
| `relationships.json` | `HistoricalRelationship` |
| `selection.json` | `{event ID: score}`: the score by which the publish step chooses events and photos (`relevance`, #360) |
| `report.json` | the report (`report.py`) |

Each envelope is `{schemaVersion: 1, kind, records}` (`scores` in `selection.json`), records sorted by ID, so two runs on the same
input are byte-identical. The folder is written next to its final place and swapped in only when every
file is valid, so a failed run keeps the previous output. Nothing goes to `app/public/data`.

On a snapshot, a domain above `MAX_DOMAIN_SHARE` of the events fails the run (a tripwire against a
broken rule file). The fixtures skip it: their 1400 to 1600 Wikidata sample is 64.8% social history by
design (municipal inceptions), which the lead accepted with the plan; with the 255 NOAA events that ship
on their own (#52) the share is 59.4%.
Before the swap, `check_barred` reads every written file back and fails if any human-link value that
has no linked-humans row appears in it as a QID (decision B6).

The review file (#152, `pipeline.review`) is applied after relevance, so a review never changes which
events ship: each entry whose digest still matches its event sets `verification: "reviewed"`. The report
gains `review: {entries, applied, stale}`, and `snapshot`, true when `raw` is an extracted snapshot. `run`
without a review path applies none; the build always passes one.
"""

import re
import shutil
from pathlib import Path

from pipeline import atomic, canonical, review
from pipeline.fetch import events, regions, sparql
from pipeline.fetch.sources import CLIOPATRIA_FILE, ROOT, find_file, natural_earth_file, read_geojson
from pipeline.polities.era import DATASET
from pipeline.schema import local_id, normalize_text, wd_id

from . import classify, dates, dedupe, links, noaa, read, records, region, relevance, report, validate

STAGE = ROOT / "data" / "stage" / "wikidata"
KINDS = {"events": "HistoricalEvent", "places": "HistoricalPlace", "people": "HistoricalPerson",
         "relationships": "HistoricalRelationship"}
REPORT_FILE = "report.json"
QID_TEXT = re.compile(rb"Q[1-9][0-9]*")
# Tripwire against a broken rule file, not a product limit. AC-27's world-view caps (30% per domain,
# 40% per region) are M3 work (docs/diorama/m0-gate.md, the M3 row), not this stage. The lead accepted
# social history at 50.1% of the 2026-12-10 snapshot as version 1.
MAX_DOMAIN_SHARE = 0.55


class StageError(Exception):
    pass


def is_snapshot(raw: Path) -> bool:
    """An extracted snapshot has an event manifest; the committed fixtures have none."""
    return (raw / events.MANIFEST_FILE).is_file()


def read_stores(raw: Path) -> read.Stores:
    """The snapshot reader when the raw folder has an event manifest, else the fixture reader."""
    if not is_snapshot(raw):
        return read.read_fixtures(raw)
    manifest = read.read_manifest(raw)
    index = None
    if manifest.get("floor") is not None:  # the refresh kept the region floor: read with the same index
        index = regions.RegionIndex(read_geojson(find_file(raw, natural_earth_file(regions.ADMIN0_LAYER)))["features"])
    return read.read_snapshot(raw, index)


def cliopatria(raw: Path) -> tuple[dict[str, tuple[tuple[int, int], ...]], list[str]]:
    """`(validity per Wikidata QID, every Cliopatria entity ID)`, the IDs as `era.read_rows` makes them."""
    features = read_geojson(find_file(raw, CLIOPATRIA_FILE))["features"]
    ids = set()
    for f in features:
        p = f["properties"]
        qid = p.get("Wikidata") or None
        ids.add(wd_id(qid) if qid else local_id(DATASET, normalize_text(p["Name"])))
    return links.cliopatria_validity(features), sorted(ids)


def barred_values(stores: read.Stores) -> set[str]:
    """Human-link values with no linked-humans row: what decision B6 keeps out of every output."""
    return {v for rows in stores.links.values() for r in rows
            if r["prop"].removeprefix(sparql.ENTITY) in links.HUMAN_LINK_PROPERTIES
            and (v := sparql.qid(r.get("value", ""))) and v not in stores.humans}


def event_property(event_id: str, item: dates.ItemDates) -> str:
    """The date property an event takes its time from: `#<property>`, else the item's single event property."""
    _, hash_, prop = event_id.partition("#")
    return prop if hash_ else item.event_property()


def earthquake_candidates(events: list[dict], stores: read.Stores, normalized: dates.Normalized,
                          classifier: classify.Classifier) -> list[dedupe.Dated]:
    """The Wikidata events `dedupe` may match: an earthquake item by its classes (P31 and P279 ancestors to
    `dedupe.EARTHQUAKE_DEPTH`, 4), a Point, and a date that is not a P571 inception."""
    out = []
    for e in events:
        qid = relevance.item_qid(e["id"])
        item = normalized.items[qid]
        prop = event_property(e["id"], item)
        if prop == "P571" or e["geometry"]["type"] != "Point":
            continue
        classes = classify.closure(classify.item_classes(stores.links.get(qid, [])), classifier.supers,
                                   dedupe.EARTHQUAKE_DEPTH)
        if dedupe.EARTHQUAKE in classes:
            lon, lat = e["geometry"]["coordinates"]
            out.append(dedupe.Dated(e["id"], item.dates[prop].date, lon, lat))
    return out


def with_noaa(assembled: records.Assembled, stores: read.Stores, normalized: dates.Normalized,
              classifier: classify.Classifier, rows: list[dict]) -> tuple[dict, dict]:
    """Adds the NOAA events to `assembled.events`, merged where `dedupe` matches them. Returns
    `({event ID: noaa.Signals}, the report's NOAA section)`."""
    found = noaa.normalize(rows)
    by_id = {e["id"]: e for e in found.events}
    candidates = earthquake_candidates(assembled.events, stores, normalized, classifier)
    noaa_dated = [dedupe.Dated(i, found.dates[i], *by_id[i]["geometry"]["coordinates"]) for i in by_id]
    result = dedupe.match(candidates, noaa_dated)
    pairs = dict(result.pairs)
    merged = set(pairs.values())
    events = [dedupe.merge(e, by_id[pairs[e["id"]]]) if e["id"] in pairs else e for e in assembled.events]
    events += [e for e in found.events if e["id"] not in merged]
    assembled.events = sorted(events, key=lambda r: records.id_key(r["id"]))
    signals = {i: found.signals[i] for i in by_id if i not in merged}
    signals |= {w: found.signals[n] for w, n in pairs.items()}
    order = {r: i for i, r in enumerate(noaa.DROP_REASONS)}
    counts = {r: sum(d["reason"] == r for d in found.dropped) for r in sorted(noaa.DROP_REASONS, key=order.get)}
    section = {
        "rows": found.rows,
        "events": len(found.events) - len(merged),
        "dropped": {"counts": counts, "records": found.dropped},
        "fractionalDeaths": found.fractional_deaths,
        "candidates": len(candidates),
        "merged": [{"wikidata": w, "noaa": n} for w, n in result.pairs],
        "ambiguous": result.ambiguous,
        "doubleListings": result.double_listings,
        "nearMisses": result.near_misses,
    }
    return signals, section


def build(stores: read.Stores, clio: dict, entity_ids: list[str], region_index: region.Regions,
          noaa_rows: list[dict] | tuple = (), reviews: list[dict] | tuple = ()) -> tuple[dict[str, dict], dict]:
    """Stages 2 to 7 on read stores and the NOAA rows, then the review entries (#152): `({file stem:
    envelope}, report)`. Raises on an invalid record, and `review.ReviewError` on an entry `review.apply` refuses."""
    normalized = dates.normalize(stores)
    classifier = classify.classifier(stores.classes, clio)
    assembled = records.assemble(stores, normalized, classifier, clio)
    signals, noaa_section = with_noaa(assembled, stores, normalized, classifier, list(noaa_rows))
    stats = relevance.assign(assembled.events, assembled.places, stores, normalized, region_index, signals)
    assembled.events, review_counts = review.apply(assembled.events, list(reviews))
    envelopes = {name: {"schemaVersion": 1, "kind": kind, "records": getattr(assembled, name)}
                 for name, kind in KINDS.items()}
    validate.check(envelopes, entity_ids)
    envelopes["selection"] = {"schemaVersion": 1, "kind": "SelectionScores", "scores": stats.selection}
    rep = report.build_report(assembled, len(stores.items), classifier, stores.class_labels, stats)
    return envelopes, rep | {"noaa": noaa_section, "review": review_counts}


def check_domain_shares(report_doc: dict) -> None:
    """Fails when one domain holds more than `MAX_DOMAIN_SHARE` of the events, naming the shares."""
    over = {d: v["share"] for d, v in report_doc["domains"].items() if v["share"] > MAX_DOMAIN_SHARE}
    if over:
        shares = ", ".join(f"{d} {s:.1%}" for d, s in sorted(over.items()))
        raise StageError(f"{shares} of the events: over the {MAX_DOMAIN_SHARE:.0%} tripwire; check the rule files")


def check_barred(folder: Path, barred: set[str]) -> None:
    for path in sorted(folder.iterdir()):
        found = {m.group().decode() for m in QID_TEXT.finditer(path.read_bytes())} & barred
        if found:  # the count only: naming the QID would publish it
            raise StageError(f"{path.name} holds {len(found)} link values without a linked-humans row (decision B6)")


def write(envelopes: dict[str, dict], report_doc: dict, out: Path, barred: set[str]) -> None:
    tmp = out.with_name(f".{out.name}.build")
    shutil.rmtree(tmp, ignore_errors=True)
    try:
        for name, doc in envelopes.items():
            canonical.write(tmp / f"{name}.json", doc)
        canonical.write(tmp / REPORT_FILE, report_doc)
        check_barred(tmp, barred)
    except BaseException:
        shutil.rmtree(tmp, ignore_errors=True)
        raise
    old = out.with_name(f".{out.name}.old")
    shutil.rmtree(old, ignore_errors=True)
    if out.exists():
        atomic.replace(out, old)
    atomic.replace(tmp, out)
    shutil.rmtree(old, ignore_errors=True)


def run(raw: Path, out: Path = STAGE, review_path: Path | None = None) -> tuple[dict, set[str]]:
    """Reads `raw` and the review file at `review_path` (#152; `None` applies no review), writes the stage
    into `out` and returns `(report, barred values)`. The publish step (`pipeline.publish`, #53) scans its
    own output for the same barred values."""
    stores = read_stores(raw)
    clio, entity_ids = cliopatria(raw)
    barred = barred_values(stores)
    reviews = review.read(review_path, barred) if review_path is not None else []
    envelopes, report_doc = build(stores, clio, entity_ids, region.load(raw), noaa.read_rows(raw), reviews)
    report_doc["snapshot"] = is_snapshot(raw)  # `pipeline.review add` reads only a snapshot's stage by default
    if report_doc["snapshot"]:
        check_domain_shares(report_doc)
    write(envelopes, report_doc, out, barred)
    return report_doc, barred
