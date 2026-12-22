"""The pins and links the bands of the sheet draw (issue #272, PR 3): `events/region-links.json`, kind `RegionLinks`.

One record per region, in `REGIONS` order (`histogram.REGIONS`):

- `pins`: the region's `REGION_PINS` most relevant events that have a point, best first. The order is the engine's
  `byRank`: higher score, then finer precision, then the smaller ID (by `id_key` here). A pin is `{id, t, lon, lat, title, precisionYears, verified, certain}`, where `t` is the
  start and `title` the event's label map as published (the label cut already applies). A pin also says how sure the
  sources are of it, so the bands can name and draw it honestly: `precisionYears` (the date's precision), `verified`
  (1 when `verification` is `reviewed` or `cross-checked`, what "verified only" keeps) and `certain` (1 when
  `histogram.is_certain`: a year or finer and verified).
- `links`: the pairs of events in two regions that the sources link and that start within `REGION_LINK_YEARS` of each
  other, as `[otherRegionIndex, t, certain, n]`. A link is in the record of the region with the lower index. `t` is the later
  start, rounded to 2 decimals. Pairs with the same other region, `t` and `certain` fold into one row, `n` of them, so
  that no two rows are alike. `certain` is 1 when both events are certain (`histogram.is_certain`). A pair is counted
  once, whichever event names the other in `relatedIds`; a target that is not published makes no link.

The constants below equal `REGION_PINS` and `REGION_LINK_YEARS` in `packages/schema/src/schemas.ts`; a test compares them.
`guard.check_region_links` recomputes the file from the published chunks and compares it.
"""

from pipeline.events.records import id_key

from .histogram import REGIONS, is_certain

VERIFIED = ('reviewed', 'cross-checked')

REGION_PINS = 30
REGION_LINK_YEARS = 25


def rank(event: dict) -> tuple:
    """Best first: `byRank` in packages/engine/src/engine.ts."""
    return (-event["relevance"]["score"], event["precisionYears"], id_key(event["id"]))


def pins(events: list[dict]) -> list[dict]:
    """The best `REGION_PINS` events of one region that have a point."""
    pointed = [e for e in events if e["geometry"].get("type") == "Point"]
    return [{"id": e["id"], "t": e["interval"]["start"], "lon": e["geometry"]["coordinates"][0],
             "lat": e["geometry"]["coordinates"][1], "title": e["title"], "precisionYears": e["precisionYears"],
             "verified": int(e["verification"] in VERIFIED), "certain": int(is_certain(e))}
            for e in sorted(pointed, key=rank)[:REGION_PINS]]


def links(events: list[dict]) -> dict[int, list[list]]:
    """The links by lower region index, each `[otherRegionIndex, t, certain, n]`, in a stable order."""
    by_id = {e["id"]: e for e in events}
    seen: set[tuple[str, str]] = set()
    out: dict[int, list[list]] = {i: [] for i in range(len(REGIONS))}
    for e in sorted(events, key=lambda e: id_key(e["id"])):
        for other_id in e["relatedIds"]:
            o = by_id.get(other_id)
            if o is None or o["region"] == e["region"]:
                continue
            pair = tuple(sorted((e["id"], other_id), key=id_key))
            if pair in seen:
                continue
            seen.add(pair)
            a, b = e["interval"]["start"], o["interval"]["start"]
            if abs(a - b) > REGION_LINK_YEARS:
                continue
            i, j = sorted((REGIONS.index(e["region"]), REGIONS.index(o["region"])))
            out[i].append((j, round(max(a, b), 2), int(is_certain(e) and is_certain(o))))
    folded: dict[int, list[list]] = {}
    for i, rows in out.items():
        counts: dict[tuple, int] = {}
        for row in rows:
            counts[row] = counts.get(row, 0) + 1
        folded[i] = [[j, t, c, n] for (j, t, c), n in sorted(counts.items(), key=lambda kv: (kv[0][1], kv[0][0], kv[0][2]))]
    return folded


def region_links(events: list[dict]) -> dict:
    """The `RegionLinks` envelope of `events`."""
    by_region = {r: [e for e in events if e["region"] == r] for r in REGIONS}
    linked = links(events)
    records = [{"region": r, "pins": pins(by_region[r]), "links": linked[i]} for i, r in enumerate(REGIONS)]
    return {"schemaVersion": 1, "kind": "RegionLinks", "records": records}
