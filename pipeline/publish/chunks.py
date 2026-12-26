"""Event chunks and the chunk index (issue #53, design 3.5 and 3.7, #48 contracts).

- **Long items** last more than 200 years, have `precisionYears` of 100 or more, or have no end. Each
  era has one long-items chunk, `long-<eraStart>-<eraEnd>`, holding every long item that overlaps the
  era. When one is over a cap, its unprotected items are dropped from that chunk by the share rule of
  `select` until it fits (decision 2); when its protected items alone break a cap, the build fails.
- **Regular chunks** hold the other events. Each lies inside one era, and its bounds come from the grid
  of `histogram`: the build adds cells to a chunk until the next cell would push it over 1,500 events or
  300,000 B gzipped. A cell over a cap alone is split into years; a year over a cap alone fails the build.
  The cells of an era start at the earliest start and end at the latest end of its events, and no chunk
  is empty.
- An event goes to every chunk its half-open interval overlaps. The last era has no end here: events
  after 2025 go to it (design 3.5).
- **Keys** are `<start>-<end>`, with `m<abs>` for a negative year: `1494-1500`, `m500-m400`,
  `long-m3399-0`. Chunk records omit `description` (decision 1), `earthquake` (#120) and `photo` (#130); the detail shards carry all three.
- **`events/density.json`** counts the events written to at least one chunk, so an event dropped from
  every full long-items chunk it belongs to is not counted. **`events/density-regions.json`** (#272) counts the
  same events per region and certainty (`histogram.region_density`). **`events/region-links.json`** (#272) holds each region's best events as pins and the cross-region links (`region_links`).
- **`gzBytes`** is gzip level 9 with mtime 0 over the canonical bytes. It depends on the zlib version,
  so it is advisory for the loader's cache plan, not an integrity value; no test compares it with a
  committed value.
"""

import bisect
import gzip
import math
from collections import deque
from dataclasses import dataclass, field

from pipeline import canonical
from pipeline.events.records import id_key
from pipeline.polities import era

from . import histogram, region_links, select

MAX_EVENTS = 1500
MAX_GZ_BYTES = 300_000
# Data this much under MAX_GZ_BYTES fits without gzipping it: gzip adds at most a few dozen bytes to
# incompressible data of this size (header, trailer, stored-block headers).
SURE_FIT_MARGIN = 1_000
LONG_YEARS = 200
LONG_PRECISION = 100
INDEX_PATH = "events/index.json"
DENSITY_PATH = "events/density.json"
REGION_DENSITY_PATH = "events/density-regions.json"
REGION_LINKS_PATH = "events/region-links.json"
HEAD = b'{"kind":"HistoricalEvent","records":['
TAIL = b'],"schemaVersion":1}\n'


class ChunkError(Exception):
    pass


def is_long(e: dict) -> bool:
    iv = e["interval"]
    return "end" not in iv or iv["end"] - iv["start"] > LONG_YEARS or e["precisionYears"] >= LONG_PRECISION


def end_of(e: dict) -> float:
    return e["interval"].get("end", math.inf)


# Fields only the detail shard carries (decision 1; #120).
DETAIL_ONLY = frozenset({"description", "earthquake", "photo"})


def chunk_record(e: dict) -> dict:
    return {k: v for k, v in e.items() if k not in DETAIL_ONLY}


def slug(year: int) -> str:
    return f"m{-year}" if year < 0 else str(year)


def gz_bytes(data: bytes) -> int:
    return len(gzip.compress(data, compresslevel=9, mtime=0))


@dataclass
class Chunks:
    files: dict[str, bytes]  # path under the output folder: canonical bytes
    index: list[dict]
    long_drops: dict[str, list[str]] = field(default_factory=dict)  # long chunk key: dropped IDs
    ids: set[str] = field(default_factory=set)  # every ID written to at least one chunk
    members: dict[str, list[str]] = field(default_factory=dict)  # chunk key: the IDs it holds


class Encoded:
    """Each event's canonical chunk bytes and its ID order, computed once per publish."""

    def __init__(self, events: list[dict]):
        self.bytes = {e["id"]: canonical.dumps(chunk_record(e)).encode("utf-8") for e in events}
        self.rank = {i: n for n, i in enumerate(sorted(self.bytes, key=id_key))}

    def envelope(self, ids) -> bytes:
        """The canonical `HistoricalEvent` envelope of `ids`, records in ID order: `canonical.dumps` output."""
        return HEAD + b",".join(self.bytes[i] for i in sorted(ids, key=self.rank.__getitem__)) + TAIL

    def fits(self, ids) -> bool:
        if len(ids) > MAX_EVENTS:
            return False
        data = self.envelope(ids)
        return len(data) <= MAX_GZ_BYTES - SURE_FIT_MARGIN or gz_bytes(data) <= MAX_GZ_BYTES


def era_list() -> list[tuple[int, int]]:
    return era.eras()


def overlaps_era(e: dict, i: int, eras: list[tuple[int, int]]) -> bool:
    start, end = eras[i]
    if i == len(eras) - 1:
        end = math.inf
    return e["interval"]["start"] < end and end_of(e) > start


class Regular:
    """Regular events sorted by start, for overlap queries on a span."""

    def __init__(self, events: list[dict]):
        self.events = sorted(events, key=lambda e: (e["interval"]["start"], id_key(e["id"])))
        self.starts = [e["interval"]["start"] for e in self.events]

    def overlapping(self, start: float, end: float) -> list[str]:
        lo = bisect.bisect_left(self.starts, start - LONG_YEARS - 1)
        hi = bisect.bisect_left(self.starts, end)
        return [e["id"] for e in self.events[lo:hi] if end_of(e) > start]


def regular_spans(reg: Regular, enc: Encoded, eras: list[tuple[int, int]]) -> list[tuple[int, int, int]]:
    """`(start, end, era index)` of every regular chunk, built greedily over the grid."""
    spans = []
    for i, (a, b) in enumerate(eras):
        last = i == len(eras) - 1
        inside = [e for e in reg.events if overlaps_era(e, i, eras)]
        if not inside:
            continue
        lo = max(a, math.floor(min(e["interval"]["start"] for e in inside)))
        hi = math.ceil(max(end_of(e) for e in inside))
        hi = hi if last else min(b, hi)
        bounds = histogram.boundaries(hi)
        first = histogram.cell_of(lo, bounds)
        cells = deque((bounds[j], bounds[j + 1]) for j in range(first, len(bounds) - 1) if bounds[j] < hi)
        cur: list[int] | None = None
        while cells:
            c0, c1 = cells.popleft()
            if cur is None:
                if enc.fits(reg.overlapping(c0, c1)):
                    cur = [c0, c1]
                elif c1 - c0 > 1:
                    cells.extendleft(reversed([(y, y + 1) for y in range(c0, c1)]))
                else:
                    raise ChunkError(f"the year {c0}, span [{c0}, {c1}), alone holds {crowding(enc, reg.overlapping(c0, c1))}")
                continue
            if enc.fits(reg.overlapping(cur[0], c1)):
                cur[1] = c1
            else:
                spans.append((cur[0], cur[1], i))
                cur = None
                cells.appendleft((c0, c1))
        if cur is not None:
            spans.append((cur[0], cur[1], i))
    return [s for s in spans if reg.overlapping(s[0], s[1])]


def crowding(enc: Encoded, ids: list[str]) -> str:
    """What breaks a cap: the event count and gzipped size against the caps."""
    return (f"{len(ids):,} events and {gz_bytes(enc.envelope(ids)):,} B gzipped, over the caps of "
            f"{MAX_EVENTS:,} events or {MAX_GZ_BYTES:,} B gzipped")


def long_chunk(items: list[dict], enc: Encoded, protected: set[str], scores: dict[str, float],
               key: str) -> tuple[list[str], list[str]]:
    """`(kept IDs, dropped IDs)` of one era's long-items chunk."""
    ids = [e["id"] for e in items]
    if enc.fits(ids):
        return ids, []
    groups = select.ranked_groups(items, protected, scores)
    k = select.smallest_k(groups, lambda dropped: enc.fits([i for i in ids if i not in dropped]))
    if k is None:
        kept = [i for i in ids if i not in select.drop_ids(groups, sum(map(len, groups.values())))]
        raise ChunkError(f"{key}: its protected long items alone hold {crowding(enc, kept)}")
    dropped = select.drop_ids(groups, k)
    return [i for i in ids if i not in dropped], sorted(dropped, key=id_key)


def entry(key: str, interval: tuple[int, int], long: bool, era_: tuple[int, int], count: int, data: bytes) -> dict:
    return {"key": key, "interval": {"start": interval[0], "end": interval[1]}, "long": long,
            "era": {"start": era_[0], "end": era_[1]}, "count": count, "gzBytes": gz_bytes(data),
            "path": f"events/{key}.json"}


def build(events: list[dict], protected: set[str], scores: dict[str, float], enc: Encoded | None = None,
          eras: list[tuple[int, int]] | None = None) -> Chunks:
    """The chunk files, `events/index.json` and `events/density.json` for `events`. `scores` are the selection scores."""
    eras = eras or era_list()
    enc = enc or Encoded(events)
    files: dict[str, bytes] = {}
    regular_entries, long_entries, long_drops, written, members = [], [], {}, set(), {}
    reg = Regular([e for e in events if not is_long(e)])
    for start, end, i in regular_spans(reg, enc, eras):
        key = f"{slug(start)}-{slug(end)}"
        ids = reg.overlapping(start, end)
        written.update(ids)
        members[key] = ids
        data = enc.envelope(ids)
        files[f"events/{key}.json"] = data
        regular_entries.append(entry(key, (start, end), False, eras[i], len(ids), data))
    longs = sorted((e for e in events if is_long(e)), key=lambda e: id_key(e["id"]))
    for i, (a, b) in enumerate(eras):
        items = [e for e in longs if overlaps_era(e, i, eras)]
        if not items:
            continue
        key = f"long-{slug(a)}-{slug(b)}"
        ids, dropped = long_chunk(items, enc, protected, scores, key)
        if dropped:
            long_drops[key] = dropped
        written.update(ids)
        members[key] = ids
        data = enc.envelope(ids)
        files[f"events/{key}.json"] = data
        long_entries.append(entry(key, (a, b), True, (a, b), len(ids), data))
    index = {"schemaVersion": 1, "kind": "EventChunkIndex", "records": regular_entries + long_entries}
    files[INDEX_PATH] = (canonical.dumps(index) + "\n").encode("utf-8")
    kept = [e for e in events if e["id"] in written]
    files[DENSITY_PATH] = (canonical.dumps(histogram.density(kept)) + "\n").encode("utf-8")
    files[REGION_DENSITY_PATH] = (canonical.dumps(histogram.region_density(kept)) + "\n").encode("utf-8")
    files[REGION_LINKS_PATH] = (canonical.dumps(region_links.region_links(kept)) + "\n").encode("utf-8")
    return Chunks(files, index["records"], long_drops, written, members)
