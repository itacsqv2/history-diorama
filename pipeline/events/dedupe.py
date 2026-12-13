"""Design 3.5 stage 3 for NOAA: match NOAA earthquakes to Wikidata earthquakes (issue #52, PR B).

The lead approved the rule on #52 (decisions 1 to 3). It replaces title similarity and the plain 5 km
window for NOAA against Wikidata only:

1. **Class gate.** Candidates are Wikidata event records whose item is an earthquake (`Q7944`) through
   P31 or a P279 ancestor up to depth 4 (`EARTHQUAKE_DEPTH`, #49's class table, `classify.closure`). An event dated by P571
   (inception) and an Area geometry never take part. NOAA has no title, so the class stands in for it.
2. **Date.** Two day-precision dates match within the calendar tolerance (`calendar.dates_match`: the
   year's Julian-Gregorian gap plus 1 day). Otherwise both dates take the bucket of the coarser of the two
   precisions (`time_model.bucket_of`), and they match when the buckets are the same or adjacent.
3. **Distance.** Great-circle distance on a 6,371 km sphere at most `distance_bound(φ)`, 5 km plus the
   worst case of both points rounded to 0.1 degree: 0.1° × 111.32 km × √(1 + cos²φ), φ the mean latitude.
   That is 19.5 km at Meiō's latitude and at most 20.7 km anywhere.
4. **Pairing.** One to one, mutual best. Each side ranks its candidates by (day gap, distance, ID). The
   day gap is measured between the two dates' intervals (each date's bucket at its own precision): 0 when
   they overlap, else the days from the last day of the earlier to the first day of the later. Two days
   9 days apart have a gap of 9; 1498-12-30 has a gap of 0 to the year 1498 and 2 to the year 1499. A record whose two best candidates
   tie on day gap and distance (to the metre) is `ambiguous` and merges nothing. A pair merges only when
   each side is the other's best and neither side is ambiguous.

`merge` keeps the Wikidata record (`wd:<QID>`, its title, date and point), adds the NOAA source and
locator, and marks it `cross-checked`; the NOAA event is not shipped. An unmatched NOAA event ships on
its own. Two NOAA events never merge (decision 3).

The report lists, for a person to review and never merged:

- `ambiguous`: each record with tied best candidates, and the tied IDs;
- `doubleListings`: pairs of NOAA events that lie within 100 km and whose dates match: two days within the
  calendar tolerance, otherwise the same bucket of the coarser precision (not an adjacent one, so two
  year-only rows of neighbouring years are not listed);
- `nearMisses`: a NOAA event that passes the class gate and the date test against a Wikidata
  earthquake but fails the distance test, within `NEAR_MISS_KM`. Decision 3 asks for NOAA 653 (Meiō,
  Nankaido) to be flagged: it lies 265 km from `Q4549898` and 274 km from NOAA 7383, too far for a
  double listing. 500 km is about twice that spread, the widest the repository's data shows for one
  historical quake, and keeps out same-day quakes on other coasts or continents.

The result does not depend on input order.
"""

import math
from dataclasses import dataclass, field

from pipeline import calendar
from pipeline.fetch.sources import NOAA_ID
from pipeline.time_model import bucket_of, precision_from_wikidata

EARTHQUAKE = "Q7944"
EARTHQUAKE_DEPTH = 4  # P279 steps from an item's P31 class to Q7944: the depth #49 fetched
EARTH_RADIUS_KM = 6371.0
KM_PER_DEGREE = 111.32
ROUNDING_DEGREES = 0.1
BASE_KM = 5.0
DOUBLE_LISTING_KM = 100.0
NEAR_MISS_KM = 500.0
CROSS_CHECKED = "cross-checked"


@dataclass(frozen=True)
class Dated:
    """One side of a match: a record ID, its date and its point."""
    id: str
    date: calendar.SourceDate
    lon: float
    lat: float


def distance_km(a: Dated, b: Dated) -> float:
    """Great-circle distance (haversine) on a sphere of `EARTH_RADIUS_KM`."""
    p1, p2 = math.radians(a.lat), math.radians(b.lat)
    dp, dl = p2 - p1, math.radians(b.lon - a.lon)
    h = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * EARTH_RADIUS_KM * math.asin(min(1.0, math.sqrt(h)))


def distance_bound(lat: float) -> float:
    """5 km plus both points' worst-case 0.1 degree rounding at latitude `lat` (decision 1)."""
    return BASE_KM + ROUNDING_DEGREES * KM_PER_DEGREE * math.sqrt(1 + math.cos(math.radians(lat)) ** 2)


def _day(value: float) -> int:
    return calendar.gregorian_day(*calendar.to_calendar(value))


def day_span(d: calendar.SourceDate) -> tuple[int, int]:
    """The first and last day number of the date's bucket at its own precision."""
    start, end = bucket_of(d.value, precision_from_wikidata(d.precision))
    return _day(start), _day(end) - 1


def day_gap(a: calendar.SourceDate, b: calendar.SourceDate) -> int:
    """0 when the two intervals overlap, else the days from the last day of the earlier to the first of the later."""
    (a0, a1), (b0, b1) = day_span(a), day_span(b)
    return max(0, b0 - a1, a0 - b1)


def coarser(a: calendar.SourceDate, b: calendar.SourceDate) -> float:
    return max(precision_from_wikidata(a.precision), precision_from_wikidata(b.precision))


def span_years(a: calendar.SourceDate, b: calendar.SourceDate) -> float:
    """A bound on the year difference of two dates in the same or adjacent buckets of precision P: 2P + 1.
    `match` uses it only to skip pairs before the bucket test."""
    return 2 * coarser(a, b) + 1


def dates_match(a: calendar.SourceDate, b: calendar.SourceDate) -> bool:
    """Rule 2 of the module docstring."""
    if a.day is not None and b.day is not None:
        return calendar.dates_match(a, b)
    precision = coarser(a, b)
    ba, bb = bucket_of(a.value, precision), bucket_of(b.value, precision)
    return ba == bb or ba[1] == bb[0] or bb[1] == ba[0]


def listing_dates_match(a: calendar.SourceDate, b: calendar.SourceDate) -> bool:
    """The date test of the double-listing list: rule 2 for two days, else the same bucket only."""
    if a.day is not None and b.day is not None:
        return calendar.dates_match(a, b)
    precision = coarser(a, b)
    return bucket_of(a.value, precision) == bucket_of(b.value, precision)


@dataclass(frozen=True)
class Link:
    """A candidate pair that passed the date test: its rank key on either side and its distance."""
    wd: str
    noaa: str
    gap: int
    km: float
    bound: float

    def key(self) -> tuple[int, float]:
        """What a tie compares: the day gap and the distance to the metre."""
        return (self.gap, round(self.km, 3))


@dataclass
class Result:
    pairs: list[tuple[str, str]] = field(default_factory=list)  # (wd ID, NOAA ID), in wd ID order
    ambiguous: list[dict] = field(default_factory=list)
    double_listings: list[dict] = field(default_factory=list)
    near_misses: list[dict] = field(default_factory=list)


def _best(links: list[Link], side: str) -> tuple[Link | None, list[str]]:
    """`(best link, [])`, or `(None, tied IDs)` when the two best tie on day gap and distance."""
    if not links:
        return None, []
    other = (lambda l: l.noaa) if side == "wd" else (lambda l: l.wd)
    ranked = sorted(links, key=lambda l: (*l.key(), _id_order(other(l))))
    if len(ranked) > 1 and ranked[0].key() == ranked[1].key():
        return None, [other(l) for l in ranked if l.key() == ranked[0].key()]
    return ranked[0], []


def _id_order(record_id: str) -> tuple:
    prefix, _, rest = record_id.partition(":")
    digits = rest.lstrip("Q")
    return (prefix, int(digits) if digits.isdigit() else math.inf, record_id)


def match(wikidata: list[Dated], noaa: list[Dated]) -> Result:
    """Pairs, ambiguous records and near misses of `noaa` against the gated Wikidata `wikidata`."""
    wikidata = sorted(wikidata, key=lambda d: _id_order(d.id))
    noaa = sorted(noaa, key=lambda d: _id_order(d.id))
    links: list[Link] = []
    near: list[dict] = []
    for w in wikidata:
        for n in noaa:
            if abs(w.date.year - n.date.year) > span_years(w.date, n.date) or not dates_match(w.date, n.date):
                continue
            km, bound = distance_km(w, n), distance_bound((w.lat + n.lat) / 2)
            if km <= bound:
                links.append(Link(w.id, n.id, day_gap(w.date, n.date), km, bound))
            elif km <= NEAR_MISS_KM:
                near.append({"wikidata": w.id, "noaa": n.id, "dayGap": day_gap(w.date, n.date),
                             "km": round(km, 1), "boundKm": round(bound, 1)})
    by_wd: dict[str, list[Link]] = {}
    by_noaa: dict[str, list[Link]] = {}
    for l in links:
        by_wd.setdefault(l.wd, []).append(l)
        by_noaa.setdefault(l.noaa, []).append(l)
    result = Result(near_misses=sorted(near, key=lambda d: (_id_order(d["noaa"]), _id_order(d["wikidata"]))))
    best_wd, best_noaa = {}, {}
    for side, groups, best in (("wd", by_wd, best_wd), ("noaa", by_noaa, best_noaa)):
        for own in sorted(groups, key=_id_order):
            link, tied = _best(groups[own], side)
            if link is None:
                result.ambiguous.append({"id": own, "tied": sorted(tied, key=_id_order)})
            else:
                best[own] = link
    result.ambiguous.sort(key=lambda d: _id_order(d["id"]))
    for wd_id, link in sorted(best_wd.items(), key=lambda kv: _id_order(kv[0])):
        if best_noaa.get(link.noaa) == link:
            result.pairs.append((wd_id, link.noaa))
    result.double_listings = double_listings(noaa)
    return result


def double_listings(noaa: list[Dated]) -> list[dict]:
    """NOAA pairs within `DOUBLE_LISTING_KM` whose dates match by `listing_dates_match` (decision 3). NOAA dates
    are at most year precision, so the other row lies in the year before, the same year or the year after."""
    by_year: dict[int, list[Dated]] = {}
    for n in noaa:
        by_year.setdefault(n.date.year, []).append(n)
    out = []
    for a in sorted(noaa, key=lambda d: _id_order(d.id)):
        for year in (a.date.year - 1, a.date.year, a.date.year + 1):
            for b in by_year.get(year, ()):
                if _id_order(b.id) <= _id_order(a.id) or not listing_dates_match(a.date, b.date):
                    continue
                km = distance_km(a, b)
                if km <= DOUBLE_LISTING_KM:
                    out.append({"ids": [a.id, b.id], "dayGap": day_gap(a.date, b.date), "km": round(km, 1)})
    return sorted(out, key=lambda d: [_id_order(i) for i in d["ids"]])


def merge(event: dict, noaa_event: dict) -> dict:
    """The Wikidata event with the NOAA source and the NOAA `earthquake` values added (#120), `cross-checked`.
    Title, date and point stay Wikidata's."""
    noaa_sources = [s for s in noaa_event["sources"] if s["sourceId"] == NOAA_ID]
    quake = {"earthquake": noaa_event["earthquake"]} if "earthquake" in noaa_event else {}
    return {**event, "sources": [*event["sources"], *noaa_sources], "verification": CROSS_CHECKED, **quake}
