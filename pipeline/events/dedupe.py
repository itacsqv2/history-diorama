"""Design 3.5 stage 3 for NOAA: match NOAA earthquakes to Wikidata earthquakes (issue #52, PR B).

The lead approved the rule on #52 (decisions 1 to 3). It replaces title similarity and the plain 5 km
window for NOAA against Wikidata only:

1. **Class gate.** Candidates are Wikidata event records whose item is an earthquake (`Q7944`) through
   P31 or a P279 ancestor up to depth 4 (#49's class table, `classify.closure`). An event dated by P571
   (inception) and an Area geometry never take part. NOAA has no title, so the class stands in for it.
2. **Date.** Two day-precision dates match within the calendar tolerance (`calendar.dates_match`: the
   year's Julian-Gregorian gap plus 1 day). Otherwise both dates take the bucket of the coarser of the two
   precisions (`time_model.bucket_of`), and they match when the buckets are the same or adjacent.
3. **Distance.** Great-circle distance on a 6,371 km sphere at most `distance_bound(φ)`, 5 km plus the
   worst case of both points rounded to 0.1 degree: 0.1° × 111.32 km × √(1 + cos²φ), φ the mean latitude.
   That is 19.5 km at Meiō's latitude and at most 20.7 km anywhere.
4. **Pairing.** One to one, mutual best. Each side ranks its candidates by (day gap, distance, ID). The
   day gap is the number of days between the two dates' first days. A record whose two best candidates
   tie on day gap and distance (to the metre) is `ambiguous` and merges nothing. A pair merges only when
   each side is the other's best and neither side is ambiguous.

`merge` keeps the Wikidata record (`wd:<QID>`, its title, date and point), adds the NOAA source and
locator, and marks it `cross-checked`; the NOAA event is not shipped. An unmatched NOAA event ships on
its own. Two NOAA events never merge (decision 3).

The report lists, for a person to review and never merged:

- `ambiguous`: each record with tied best candidates, and the tied IDs;
- `doubleListings`: pairs of NOAA events whose dates match by rule 2 and that lie within 100 km;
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


def day_number(d: calendar.SourceDate) -> int:
    return calendar.gregorian_day(d.year, d.month or 1, d.day or 1)


def day_gap(a: calendar.SourceDate, b: calendar.SourceDate) -> int:
    return abs(day_number(a) - day_number(b))


def span_years(a: calendar.SourceDate, b: calendar.SourceDate) -> float:
    """A bound on the year difference two matching dates can have: the coarser precision plus one year."""
    return max(precision_from_wikidata(a.precision), precision_from_wikidata(b.precision)) + 1


def dates_match(a: calendar.SourceDate, b: calendar.SourceDate) -> bool:
    """Rule 2 of the module docstring."""
    if a.day is not None and b.day is not None:
        return calendar.dates_match(a, b)
    precision = max(precision_from_wikidata(a.precision), precision_from_wikidata(b.precision))
    ba, bb = bucket_of(a.value, precision), bucket_of(b.value, precision)
    return ba == bb or ba[1] == bb[0] or bb[1] == ba[0]


@dataclass(frozen=True)
class Link:
    """A candidate pair that passed the date test: its rank key on either side and its distance."""
    wd: str
    noaa: str
    gap: int
    km: float
    bound: float

    def rank(self, other_id: str) -> tuple:
        return (self.gap, round(self.km, 3), other_id)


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
    ranked = sorted(links, key=lambda l: l.rank(other(l)))
    if len(ranked) > 1 and ranked[0].rank("")[:2] == ranked[1].rank("")[:2]:
        tied = sorted(other(l) for l in ranked if l.rank("")[:2] == ranked[0].rank("")[:2])
        return None, tied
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
    """NOAA pairs whose dates match by rule 2 and that lie within `DOUBLE_LISTING_KM` (decision 3)."""
    by_year: dict[int, list[Dated]] = {}
    for n in noaa:
        by_year.setdefault(n.date.year, []).append(n)
    out = []
    for a in sorted(noaa, key=lambda d: _id_order(d.id)):
        for year in (a.date.year - 1, a.date.year, a.date.year + 1):
            for b in by_year.get(year, ()):
                if _id_order(b.id) <= _id_order(a.id) or not dates_match(a.date, b.date):
                    continue
                km = distance_km(a, b)
                if km <= DOUBLE_LISTING_KM:
                    out.append({"ids": [a.id, b.id], "dayGap": day_gap(a.date, b.date), "km": round(km, 1)})
    return sorted(out, key=lambda d: [_id_order(i) for i in d["ids"]])


def merge(event: dict, noaa_event: dict) -> dict:
    """The Wikidata event with the NOAA source added, `cross-checked`. Title, date and point stay Wikidata's."""
    noaa_sources = [s for s in noaa_event["sources"] if s["sourceId"] == NOAA_ID]
    return {**event, "sources": [*event["sources"], *noaa_sources], "verification": CROSS_CHECKED}
