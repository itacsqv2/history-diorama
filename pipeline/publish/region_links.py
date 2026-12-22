"""The pins and links the bands of the sheet draw (issue #272, PR 3): `events/region-links.json`, kind `RegionLinks`.

One record per region, in `REGIONS` order (`histogram.REGIONS`):

- `pins`: the region's `REGION_PINS` most relevant events that have a point, best first. The order is the engine's
  `byRank`: higher score, then finer precision, then the smaller ID (by `id_key` here). A pin is `{id, t, lon, lat, title}`, where `t` is the
  start and `title` the event's label map as published (the label cut already applies).
- `links`: the pairs of events in two regions that the sources link and that start within `REGION_LINK_YEARS` of each
  other, as `[otherRegionIndex, t, certain]`. A link is in the record of the region with the lower index. `t` is the later
  start, rounded to 2 decimals. `certain` is 1 when both events are certain (`histogram.is_certain`). A pair is counted
  once, whichever event names the other in `relatedIds`; a target that is not published makes no link.

The constants below equal `REGION_PINS` and `REGION_LINK_YEARS` in `packages/schema/src/schemas.ts`; a test compares them.
`guard.check_region_links` recomputes the file from the published chunks and compares it.
"""

from pipeline.events.records import id_key

from .histogram import REGIONS, is_certain

REGION_PINS = 30
REGION_LINK_YEARS = 25


def rank(event: dict) -> tuple:
    """Best first: `byRank` in packages/engine/src/engine.ts."""
    return (-event["relevance"]["score"], event["precisionYears"], id_key(event["id"]))


def pins(events: list[dict]) -> list[dict]:
    """The best `REGION_PINS` events of one region that have a point."""
    pointed = [e for e in events if e["geometry"].get("type") == "Point"]
    return [{"id": e["id"], "t": e["interval"]["start"], "lon": e["geometry"]["coordinates"][0],
             "lat": e["geometry"]["coordinates"][1], "title": e["title"]}
            for e in sorted(pointed, key=rank)[:REGION_PINS]]


def links(events: list[dict]) -> dict[int, list[list]]:
    """The links by lower region index, each `[otherRegionIndex, t, certain]`, in a stable order."""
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
            out[i].append([j, round(max(a, b), 2), int(is_certain(e) and is_certain(o))])
    for rows in out.values():
        rows.sort(key=lambda r: (r[1], r[0], r[2]))
    return out


def region_links(events: list[dict]) -> dict:
    """The `RegionLinks` envelope of `events`."""
    by_region = {r: [e for e in events if e["region"] == r] for r in REGIONS}
    linked = links(events)
    records = [{"region": r, "pins": pins(by_region[r]), "links": linked[i]} for i, r in enumerate(REGIONS)]
    return {"schemaVersion": 1, "kind": "RegionLinks", "records": records}
