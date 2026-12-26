"""Region, relevance score and `minZoom` of every event (issue #51, design 3.7, INV-5).

`assign` adds `region`, `relevance` and `minZoom` to the stage's event records. The lead approved the
rules on 2026-12-11 (issue #51, "Approved."):

**Region.** The macro-region of the event's point (`region.Regions.of_point`).

**Signals.** Each raw signal is read from the snapshot rows of the event's item, never from page views:

| Signal | Weight | Raw value | Present |
|---|---|---|---|
| `language-breadth` | 0.20 | Wikipedia sitelinks: entity sitelink keys ending in `wiki`, minus `NON_WIKIPEDIA_SITES` | on a Wikidata event |
| `curated-inclusion` | 0.25 | distinct P1343 values plus distinct P1435 values, not deprecated; +1 with a NOAA source | on a Wikidata event |
| `physical-impact` | 0.30 | P1120, P1082, P2046 (in km²): preferred rank, else normal, never deprecated; the largest value; NOAA deaths and magnitude | with a usable quantity |
| `cross-region-reach` | 0.15 | distinct regions of the P710, P276, P17, P1366 targets, the event's own region left out | when a target has a region |
| `evidence-quality` | 0.10 | −log10(`precisionYears`) and the number of `sources` | always |

A target's region comes from its coordinate when it is a kept item of the stage; else, for a P276 target
the event's coordinate came through, from that coordinate; else from Natural Earth `WIKIDATAID`; else it
is not counted. A P2046 value in a unit outside `AREA_UNITS_KM2` is ignored and counted in the report.
Decision B6: only link values with a linked-humans row are read, as everywhere after stage 1.

**NOAA earthquakes (issue #52, design 3.7).** `assign` takes the raw NOAA values of every event that has
a NOAA source (`noaa.Signals`), on its own or merged into a Wikidata event (`dedupe`):

- curated inclusion gains 1 for NOAA's significant-event status on a Wikidata event, a second curator;
- physical impact gains two quantities, `noaa-deaths` (`deathsTotal`, else `deaths`) and
  `noaa-magnitude` (`eqMagnitude`), each ranked on its own within domain and century like the Wikidata
  properties; a missing value is absent, never zero;
- evidence quality counts the NOAA source with the others.

An event with no Wikidata item (`noaa-eq:<id>`) has no sitelinks and no link targets, so it has no
language breadth and no cross-region reach: those signals are absent, not zero. Its curated inclusion is
absent too (lead's decision of 2026-12-11, #52 option a): every NOAA row is in NOAA's list, so the value
would be the constant 1 and rank nothing within its group. A NOAA event with no deaths and no magnitude
scores from evidence quality alone.

**Normalisation.** Each raw value becomes a percentile rank within its group, the events of one domain
and one century (the century of `interval.start`): ties take their average rank r (from 1), scaled to
(r − 1)/(n − 1); a group of one, or a group whose values are all equal, gives 1.0. The rank is then pulled
towards the event's rank among all the events of its domain, every century together, as if the group held
`DOMAIN_EVENTS` more events of that rank (#360). An event of a sparse century so does not score high only
because it has few rivals, and a famous one keeps its place: alone in its group it takes its rank in the
domain. Values that are equal in the whole domain rank 0.5 there. In a group of 500 no rank moves by more
than 0.006. Only events where the signal is present join its group. Physical impact ranks log10(1 + value)
of each quantity separately and keeps the largest rank; the ranks equal those of the raw values, since the
logarithm keeps the order.
Evidence quality is the mean of the precision rank and the source-count rank.

**Score.** The weighted mean of the present signals, weights renormalised over them. Signals and the
score are rounded to `DIGITS` decimals, the score from the rounded signals. `minZoom` is
round((1 − score) × 11), half up, within 0..11.

**Selection score.** `Stats.selection` holds each event's score from the ranks before the pull. The publish
step uses it to choose which events and photos ship, inside a region and a century (`publish.select`), where
a small group is no advantage. The pull there would drop events for being alone in their century: with it
the Black Death left the site. No published file holds this score.
An earthquake with neither deaths nor magnitude has evidence quality only; alone in its century it would score
1 and take the place of the Battle of Zama. When NOAA's classes call it severe (`noaa.is_severe`), its
selection score is the pulled one; otherwise it is 0, and it ships only where there is room.
"""

import math
from collections import Counter
from dataclasses import dataclass, field

from pipeline.fetch import sparql

from . import dates
from .read import Stores
from .region import Regions

WEIGHTS = {"language-breadth": 0.20, "curated-inclusion": 0.25, "physical-impact": 0.30,
           "cross-region-reach": 0.15, "evidence-quality": 0.10}
DIGITS = 4
MAX_ZOOM = 11
DOMAIN_EVENTS = 3  # events of the rank in the whole domain added to every group (#360)

# Sitelink keys that end in `wiki` but are not a Wikipedia language edition.
NON_WIKIPEDIA_SITES = frozenset({
    "abstractwiki", "commonswiki", "foundationwiki", "incubatorwiki", "mediawikiwiki", "metawiki",
    "nostalgiawiki", "outreachwiki", "sourceswiki", "specieswiki", "strategywiki", "tenwiki", "test2wiki",
    "testwiki", "testwikidatawiki", "wikidatawiki", "wikifunctionswiki", "wikimaniawiki",
})
CURATED_PROPERTIES = ("P1343", "P1435")
IMPACT_PROPERTIES = ("P1120", "P1082", "P2046")
NOAA_DEATHS, NOAA_MAGNITUDE = "noaa-deaths", "noaa-magnitude"
IMPACT_QUANTITIES = (*IMPACT_PROPERTIES, NOAA_DEATHS, NOAA_MAGNITUDE)
AREA = "P2046"
# Square kilometres per unit: km², hectare, m², square mile.
AREA_UNITS_KM2 = {"Q712226": 1.0, "Q35852": 0.01, "Q25343": 1e-6, "Q232291": 2.589988110336}
REACH_PROPERTIES = ("P710", "P276", "P17", "P1366")
LOCATION = "P276"


@dataclass
class Stats:
    """What the report needs: how often each signal is present, and the ignored area units by unit QID. And `selection`:
    each event's score before the pull, by which the publish step chooses."""
    present: Counter = field(default_factory=Counter)
    unknown_area_units: Counter = field(default_factory=Counter)
    selection: dict[str, float] = field(default_factory=dict)


def _prop(row: dict) -> str:
    return row["prop"].removeprefix(sparql.ENTITY)


def is_wikidata(event_id: str) -> bool:
    return event_id.startswith("wd:")


def noaa_quantities(signals) -> dict[str, float]:
    """The NOAA impact quantities present for one event: log10(1 + deaths) and the magnitude."""
    out = {}
    if signals.deaths is not None:
        out[NOAA_DEATHS] = math.log10(1 + signals.deaths)
    if signals.magnitude is not None:
        out[NOAA_MAGNITUDE] = signals.magnitude
    return out


def item_qid(event_id: str) -> str:
    return event_id.removeprefix("wd:").partition("#")[0]


def century(event: dict) -> int:
    return math.floor(event["interval"]["start"] / 100) * 100


def language_breadth(entity: dict | None) -> int:
    return sum(1 for site in (entity or {}).get("sitelinks") or {}
               if site.endswith("wiki") and site not in NON_WIKIPEDIA_SITES)


def allowed_values(rows: list[dict], props: tuple[str, ...], humans: dict[str, bool]) -> list[tuple[str, str]]:
    """`(property, QID)` of the rows of `props` that are not deprecated and have a linked-humans row (B6)."""
    return [(p, v) for r in rows if (p := _prop(r)) in props and r.get("rank") != sparql.DEPRECATED
            and (v := sparql.qid(r.get("value", ""))) and v in humans]


def curated_inclusion(rows: list[dict], humans: dict[str, bool]) -> int:
    return len(set(allowed_values(rows, CURATED_PROPERTIES, humans)))


def quantities(rows: list[dict], stats: Stats) -> dict[str, float]:
    """The largest usable value of each impact property: preferred rank, else normal; P2046 in km²."""
    out = {}
    for prop in IMPACT_PROPERTIES:
        usable = []
        for r in rows:
            if _prop(r) != prop or r.get("rank") == sparql.DEPRECATED or "amount" not in r:
                continue
            value = float(r["amount"])
            if prop == AREA:
                unit = r.get("unit", "").removeprefix(sparql.ENTITY)
                if unit not in AREA_UNITS_KM2:
                    stats.unknown_area_units[unit] += 1
                    continue
                value *= AREA_UNITS_KM2[unit]
            if math.isfinite(value) and value >= 0:
                usable.append((r.get("rank") == dates.PREFERRED, value))
        if usable:
            best_rank = max(p for p, _ in usable)
            out[prop] = max(v for p, v in usable if p == best_rank)
    return out


def reach(qid: str, own: str, rows: list[dict], humans: dict[str, bool], kept: dict[str, tuple[float, float]],
          via: str | None, point: tuple[float, float], regions: Regions) -> int | None:
    """Distinct target regions other than `own`, or None when no target has a region."""
    found = set()
    for prop, v in allowed_values(rows, REACH_PROPERTIES, humans):
        if v == qid:
            continue
        if v in kept:
            found.add(regions.of_point(*kept[v]))
        elif prop == LOCATION and v == via:
            found.add(regions.of_point(*point))
        elif (r := regions.of_country(v)) is not None:
            found.add(r)
    return len(found - {own}) if found else None


def percentile_ranks(values: list[float], flat: float = 1.0) -> list[float]:
    """(r − 1)/(n − 1) of each value's average rank r, or `flat` for a group of one or of equal values."""
    n = len(values)
    if n < 2 or len(set(values)) == 1:
        return [flat] * n
    order = sorted(range(n), key=values.__getitem__)
    out = [0.0] * n
    i = 0
    while i < n:
        j = i
        while j + 1 < n and values[order[j + 1]] == values[order[i]]:
            j += 1
        rank = (i + j) / 2 + 1
        for k in order[i:j + 1]:
            out[k] = (rank - 1) / (n - 1)
        i = j + 1
    return out


def _ranks_by(raw: dict[str, tuple[tuple, float]], key, flat: float) -> dict[str, tuple[float, int]]:
    """`{event ID: (rank, size of its group)}`, the groups being the events with the same `key(group)`."""
    groups: dict[object, list[str]] = {}
    for event_id, (group, _) in raw.items():
        groups.setdefault(key(group), []).append(event_id)
    out = {}
    for ids in groups.values():
        for event_id, rank in zip(ids, percentile_ranks([raw[i][1] for i in ids], flat)):
            out[event_id] = (rank, len(ids))
    return out


@dataclass
class Ranks:
    """One raw signal's ranks by event ID: `plain` within the group, `pulled` towards the rank in the domain."""
    plain: dict[str, float]
    pulled: dict[str, float]


def normalise(raw: dict[str, tuple[tuple, float]]) -> Ranks:
    """`{event ID: ((domain, century), value)}` to its ranks."""
    in_group, in_domain = _ranks_by(raw, lambda g: g, 1.0), _ranks_by(raw, lambda g: g[0], 0.5)
    pulled = {i: (rank * (n - 1) + DOMAIN_EVENTS * in_domain[i][0]) / (n - 1 + DOMAIN_EVENTS)
              for i, (rank, n) in in_group.items()}
    return Ranks({i: rank for i, (rank, _) in in_group.items()}, pulled)


def score(signals: dict[str, float]) -> float:
    total = sum(WEIGHTS[s] for s in signals)
    return round(sum(WEIGHTS[s] * v for s, v in signals.items()) / total, DIGITS)


def min_zoom(value: float) -> int:
    return max(0, min(MAX_ZOOM, math.floor((1 - value) * MAX_ZOOM + 0.5)))


def assign(events: list[dict], places: list[dict], stores: Stores, normalized: dates.Normalized,
           regions: Regions, noaa: dict | None = None) -> Stats:
    """Adds `region`, `relevance` and `minZoom` to every event record, in place. `noaa` maps the ID of every
    event with a NOAA source to its `noaa.Signals`."""
    noaa = noaa or {}
    stats = Stats()
    kept = {item_qid(e["id"]): tuple(e["geometry"]["coordinates"]) for e in events if is_wikidata(e["id"])}
    kept |= {item_qid(p["id"]): tuple(p["point"]["coordinates"]) for p in places}
    breadth, curated, precision, sources, reached, item_quantities = {}, {}, {}, {}, {}, {}
    impact: dict[str, dict[str, tuple[tuple, float]]] = {p: {} for p in IMPACT_QUANTITIES}
    for e in events:
        group = (e["domain"], century(e))
        point = tuple(e["geometry"]["coordinates"])
        e["region"] = regions.of_point(*point)
        precision[e["id"]] = (group, -math.log10(e["precisionYears"]))
        sources[e["id"]] = (group, len(e["sources"]))
        listed = 1 if e["id"] in noaa else 0
        if e["id"] in noaa:
            for name, value in noaa_quantities(noaa[e["id"]]).items():
                impact[name][e["id"]] = (group, value)
        if not is_wikidata(e["id"]):
            continue  # NOAA only: curated inclusion would be the constant 1 (lead, 2026-12-11)
        qid = item_qid(e["id"])
        rows = stores.links.get(qid, [])
        breadth[e["id"]] = (group, language_breadth(stores.entities.get(qid)))
        curated[e["id"]] = (group, curated_inclusion(rows, stores.humans) + listed)
        if qid not in item_quantities:  # once per item, so a unit is counted once per statement
            item_quantities[qid] = quantities(rows, stats)
        for prop, value in item_quantities[qid].items():
            impact[prop][e["id"]] = (group, math.log10(1 + value))
        coordinate = normalized.items[qid].coordinate
        n = reach(qid, e["region"], rows, stores.humans, kept, coordinate.via if coordinate else None, point, regions)
        if n is not None:
            reached[e["id"]] = (group, n)
    ranks = {"language-breadth": normalise(breadth), "curated-inclusion": normalise(curated),
             "cross-region-reach": normalise(reached)}
    impact_ranks = [normalise(raw) for raw in impact.values()]
    precision_ranks, source_ranks = normalise(precision), normalise(sources)

    def signals_of(i: str, which: str) -> dict[str, float]:
        """The event's signals from its `plain` or its `pulled` ranks, rounded."""
        signals = {s: r[i] for s, both in ranks.items() if i in (r := getattr(both, which))}
        found = [r[i] for both in impact_ranks if i in (r := getattr(both, which))]
        if found:
            signals["physical-impact"] = max(found)
        signals["evidence-quality"] = (getattr(precision_ranks, which)[i] + getattr(source_ranks, which)[i]) / 2
        return {s: round(signals[s], DIGITS) for s in WEIGHTS if s in signals}

    for e in events:
        signals = signals_of(e["id"], "pulled")
        stats.present.update(signals.keys())
        value = score(signals)
        e["relevance"] = {"score": value, "signals": signals}
        e["minZoom"] = min_zoom(value)
        if set(signals) == {"evidence-quality"}:  # a NOAA earthquake with neither deaths nor magnitude
            stats.selection[e["id"]] = value if noaa[e["id"]].severe else 0.0
        else:
            stats.selection[e["id"]] = score(signals_of(e["id"], "plain"))
    return stats
