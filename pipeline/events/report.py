"""Stage 8a of the event build: `report.json` and the printed summary (issue #50, plan section 7).

The report counts what the stage read, wrote and dropped:

- `itemsRead`; `events` by ID form (`wd:Q`, `#P571`, `#P585`, `#P580`, `noaa-eq`); `places` by `placeType`;
  `people`; `relationships` by type;
- `dropped`: `counts` per reason, and `records`, the dropped record IDs listed in the order no-date,
  no-coordinate, before-first-year, inverted-interval, no-domain, no-title (`records.DROP_REASONS`), then
  by ID. An inverted interval of a human item is counted and not listed. The order
  holds for the `records` list only: `canonical.write` sorts the keys of `counts`. These are items and
  their events, never link values;
- `entityWins`: items that are both a Cliopatria entity and a place candidate (amendment 5). It lists
  every such item stage 3 classified, including one a later rule drops (no-domain, no-title, or every
  event before the first year);
  `entityWinsOverPeople`: linked dead humans that are also Cliopatria entities, linked as entities;
- `droppedLinks`: link values dropped by decision B6 and the link rules, as counts only, by
  `links.DROP_REASONS`. No link value is listed, so no barred QID leaves item-links;
- `unmatchedClasses`: the P31 classes of the items dropped for `no-domain`, with the English label when
  the entities store has one and the number of items, most items first; `itemsWithoutClass` counts
  those with no P31 at all; `unusedRules` lists the rule classes that decided no kept item;
- `alternatives`: `{id, property, kept, dropped[]}` for dates and coordinates (stage 2);
- `eventsByRule`: the kept events per deciding domain rule, largest first, with the rule's label and
  domain, so the source of the largest domain is visible (human settlement, municipality);
- events by domain, with shares; events by precision; the share of events with an `it` title, overall
  and per century (`interval.start` floored to the century); titles by the label-cut step that
  supplied them;
- `regions` (issue #51): events and share per macro-region, all ten listed;
- `relevance` (issue #51): how many events have each signal, and the ignored P2046 units by unit QID.
  The table per macro-region and century (`by_region_century`) is in the publish report instead
  (`pipeline.publish.report`, #146): design 3.10 asks for the Italian-title share of the events that ship;
- `noaa` (issue #52, added by `stage.build`): the NOAA rows read, the NOAA events shipped on their own,
  the dropped rows with their reasons, `fractionalDeaths` (the events whose NOAA death count had a fraction
  and so ships no `deaths`, #120), the Wikidata earthquake candidates, the merged pairs, and the
  `ambiguous`, `doubleListings` and `nearMisses` lists of `dedupe`, for a person to review.
"""

import math
import statistics
from collections import Counter

from pipeline.fetch import regions, sparql
from pipeline.time_model import PRECISION

from . import labels, links, relevance
from .records import DROP_REASONS, Assembled
from .classify import Classifier

SHARE_DIGITS = 4
TOP_RULES = 5
EVENT_FORMS = ("wd:Q", "#P571", "#P585", "#P580", "noaa-eq")
TITLE_RULES = (labels.RULE_PRIMARY, labels.RULE_CHAIN, labels.RULE_EDITION)
PRECISION_NAMES = {v: k for k, v in PRECISION.items()}


def share(part: int, whole: int) -> float:
    return round(part / whole, SHARE_DIGITS) if whole else 0.0


def event_form(event_id: str) -> str:
    if not event_id.startswith("wd:"):
        return event_id.partition(":")[0]
    _, hash_, prop = event_id.partition("#")
    return f"#{prop}" if hash_ else "wd:Q"


def italian_titles(events: list[dict]) -> dict:
    """The events with an `it` title, overall and per century of `interval.start`. The stage report passes the staged
    events; the publish report passes the ones that ship (#161)."""
    by_century: dict[int, list[int]] = {}
    for e in events:
        century = math.floor(e["interval"]["start"] / 100) * 100
        counts = by_century.setdefault(century, [0, 0])
        counts[0] += 1
        counts[1] += "it" in e["title"]
    total, with_it = len(events), sum(1 for e in events if "it" in e["title"])
    return {"events": total, "withIt": with_it, "share": share(with_it, total),
            "byCentury": [{"century": c, "events": n, "withIt": k, "share": share(k, n)}
                          for c, (n, k) in sorted(by_century.items())]}


def score_spread(scores: list[float]) -> dict:
    q1, median, q3 = statistics.quantiles(scores, n=4, method="inclusive")
    return {k: round(v, relevance.DIGITS) for k, v in
            (("min", min(scores)), ("q1", q1), ("median", median), ("q3", q3), ("max", max(scores)))}


def by_region_century(events: list[dict]) -> list[dict]:
    """Per macro-region and century (of `interval.start`, so an event spanning centuries counts once): events,
    score min, quartiles (`statistics.quantiles`, n=4, inclusive) and max, and the share with an `it` title.
    The publish step passes the events it ships (#146)."""
    groups: dict[tuple[str, int], list[dict]] = {}
    for e in events:
        groups.setdefault((e["region"], relevance.century(e)), []).append(e)
    order = {r: i for i, r in enumerate(regions.REGIONS)}
    out = []
    for (region, century), group in sorted(groups.items(), key=lambda kv: (order[kv[0][0]], kv[0][1])):
        with_it = sum("it" in e["title"] for e in group)
        out.append({"region": region, "century": century, "events": len(group),
                    "score": score_spread([e["relevance"]["score"] for e in group]),
                    "withIt": with_it, "italianShare": share(with_it, len(group))})
    return out


def build_report(a: Assembled, items_read: int, classifier: Classifier, class_labels: dict[str, str],
                 stats: relevance.Stats) -> dict:
    domains = Counter(e["domain"] for e in a.events)
    in_region = Counter(e["region"] for e in a.events)
    dropped_counts = Counter(d["reason"] for d in a.dropped) + a.dropped_unlisted
    rules = dict(classifier.domain_rules.rules)
    unmatched = sorted(a.unmatched_classes.items(), key=lambda kv: (-kv[1], sparql.qid_key(kv[0])))
    return {
        "itemsRead": items_read,
        "events": {"total": len(a.events), "byForm": {f: sum(event_form(e["id"]) == f for e in a.events)
                                                       for f in EVENT_FORMS}},
        "places": {"total": len(a.places), "byType": dict(Counter(p["placeType"] for p in a.places))},
        "people": len(a.people),
        "relationships": {"total": len(a.relationships), "byType": dict(Counter(r["type"] for r in a.relationships))},
        "dropped": {"counts": {r: dropped_counts[r] for r in DROP_REASONS}, "records": a.dropped},
        "entityWins": a.entity_wins,
        "entityWinsOverPeople": a.entity_wins_over_people,
        "droppedLinks": {r: a.dropped_links.get(r, 0) for r in links.DROP_REASONS},
        "unmatchedClasses": [{"class": q, **({"label": class_labels[q]} if q in class_labels else {}), "items": n}
                             for q, n in unmatched],
        "itemsWithoutClass": a.items_without_class,
        "unusedRules": {
            "domain": [c for c, _ in classifier.domain_rules.rules if c not in a.domain_rules_used],
            "place": [c for c, _ in classifier.place_rules.rules if c not in a.place_rules_used],
        },
        "alternatives": a.alternatives,
        "eventsByRule": [{"class": c, "label": classifier.domain_rules.label(c), "domain": rules[c], "events": n}
                         for c, n in sorted(a.events_by_rule.items(), key=lambda kv: (-kv[1], sparql.qid_key(kv[0])))],
        "domains": {d: {"events": n, "share": share(n, len(a.events))} for d, n in domains.items()},
        "precision": dict(Counter(PRECISION_NAMES.get(e["precisionYears"], str(e["precisionYears"])) for e in a.events)),
        "italianTitles": italian_titles(a.events),
        "titlesByRule": {r: sum(v == r for v in a.title_rules.values()) for r in TITLE_RULES},
        "regions": {r: {"events": in_region[r], "share": share(in_region[r], len(a.events))} for r in regions.REGIONS},
        "relevance": {
            "signalsPresent": {s: stats.present[s] for s in relevance.WEIGHTS},
            "unknownAreaUnits": dict(stats.unknown_area_units),
        },
    }


def summary_lines(report: dict) -> list[str]:
    """The printed summary: counts, drops, and the domain shares the lead asked to see."""
    ev, pl, rel, dr = report["events"], report["places"], report["relationships"], report["dropped"]["counts"]
    lines = [
        f"events stage: {report['itemsRead']} items read; {ev['total']} events "
        f"({', '.join(f'{k} {v}' for k, v in ev['byForm'].items())}); {pl['total']} places; "
        f"{report['people']} people; {rel['total']} relationships",
        "  dropped: " + ", ".join(f"{k} {v}" for k, v in dr.items()),
        "  dropped link values: " + ", ".join(f"{k} {v}" for k, v in report["droppedLinks"].items()),
        f"  entity wins {len(report['entityWins'])}; unmatched classes {len(report['unmatchedClasses'])}",
        "  domains: " + ", ".join(f"{d} {v['events']} ({v['share']:.1%})" for d, v in
                                  sorted(report["domains"].items(), key=lambda kv: (-kv[1]["events"], kv[0]))),
        "  largest domain rules: " + ", ".join(f"{r['label']} ({r['class']}, {r['domain']}) {r['events']}"
                                               for r in report["eventsByRule"][:TOP_RULES]),
        f"  Italian titles (staged): {report['italianTitles']['withIt']} of {report['italianTitles']['events']} "
        f"({report['italianTitles']['share']:.1%})",
        "  regions: " + ", ".join(f"{r} {v['events']} ({v['share']:.1%})" for r, v in report["regions"].items()),
        "  signals present: " + ", ".join(f"{s} {n}" for s, n in report["relevance"]["signalsPresent"].items()),
    ]
    if "noaa" in report:
        n = report["noaa"]
        lines.append(f"  NOAA: {n['rows']} rows; {n['events']} events on their own; {len(n['merged'])} merged into "
                     f"Wikidata earthquakes ({n['candidates']} candidates); "
                     f"{len(n['ambiguous'])} ambiguous; {len(n['doubleListings'])} possible double listings; "
                     f"{len(n['nearMisses'])} near misses; {len(n['fractionalDeaths'])} death counts with a fraction "
                     "left out; dropped: "
                     + ", ".join(f"{k} {v}" for k, v in n["dropped"]["counts"].items()))
    return lines


def region_century_lines(groups: list[dict]) -> list[str]:
    """The printed `by_region_century` table."""
    lines = ["  score per region and century (events; min q1 median q3 max; Italian titles):"]
    for g in groups:
        sc = g["score"]
        lines.append(f"    {g['region']} {g['century']}: {g['events']}; {sc['min']:.2f} {sc['q1']:.2f} "
                     f"{sc['median']:.2f} {sc['q3']:.2f} {sc['max']:.2f}; it {g['italianShare']:.0%}")
    return lines
