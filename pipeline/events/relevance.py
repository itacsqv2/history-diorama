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
towards 0.5 as if the group held `NEUTRAL_EVENTS` more events of rank 0.5, so an event of a sparse century
does not score high only because it has few rivals (#360, approved by the owner on 2026-12-25): a group of
one gives 0.5, and in a group of 500 no rank moves by more than 0.003. Only events where the signal is
present join its group. Physical impact ranks log10(1 + value) of each quantity separately and
keeps the largest rank; the ranks equal those of the raw values, since the logarithm keeps the order.
Evidence quality is the mean of the precision rank and the source-count rank.

**Score.** The weighted mean of the present signals, weights renormalised over them. Signals and the
score are rounded to `DIGITS` decimals, the score from the rounded signals. `minZoom` is
round((1 − score) × 11), half up, within 0..11.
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
NEUTRAL_EVENTS = 3  # neutral events added to every group before ranking (#360)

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
    """What the report needs: how often each signal is present, and the ignored area units by unit QID."""
    present: Counter = field(default_factory=Counter)
    unknown_area_units: Counter = field(default_factory=Counter)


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


def _towards_middle(rank: float, n: int) -> float:
    return (rank * (n - 1) + NEUTRAL_EVENTS * 0.5) / (n - 1 + NEUTRAL_EVENTS)


def percentile_ranks(values: list[float]) -> list[float]:
    """(r − 1)/(n − 1) of each value's average rank r, or 1.0 for a group of one or of equal values, pulled
    towards 0.5 by `NEUTRAL_EVENTS` neutral events."""
    n = len(values)
    if n < 2 or len(set(values)) == 1:
        return [_towards_middle(1.0, n)] * n
    order = sorted(range(n), key=values.__getitem__)
    out = [0.0] * n
    i = 0
    while i < n:
        j = i
        while j + 1 < n and values[order[j + 1]] == values[order[i]]:
            j += 1
        rank = (i + j) / 2 + 1
        for k in order[i:j + 1]:
            out[k] = _towards_middle((rank - 1) / (n - 1), n)
        i = j + 1
    return out


def normalise(raw: dict[str, tuple[tuple, float]]) -> dict[str, float]:
    """`{event ID: (group, value)}` to `{event ID: rank within its group}`."""
    groups: dict[tuple, list[str]] = {}
    for event_id, (group, _) in raw.items():
        groups.setdefault(group, []).append(event_id)
    out = {}
    for ids in groups.values():
        for event_id, rank in zip(ids, percentile_ranks([raw[i][1] for i in ids])):
            out[event_id] = rank
    return out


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
    impact_ranks = {p: normalise(raw) for p, raw in impact.items()}
    precision_ranks, source_ranks = normalise(precision), normalise(sources)
    for e in events:
        i = e["id"]
        signals = {s: ranks[s][i] for s in ("language-breadth", "curated-inclusion", "cross-region-reach")
                   if i in ranks[s]}
        found = [r[i] for r in impact_ranks.values() if i in r]
        if found:
            signals["physical-impact"] = max(found)
        signals["evidence-quality"] = (precision_ranks[i] + source_ranks[i]) / 2
        signals = {s: round(signals[s], DIGITS) for s in WEIGHTS if s in signals}
        stats.present.update(signals.keys())
        value = score(signals)
        e["relevance"] = {"score": value, "signals": signals}
        e["minZoom"] = min_zoom(value)
    return stats
