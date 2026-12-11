"""Stage 8a of the event build: `report.json` and the printed summary (issue #50, plan section 7).

The report counts what the stage read, wrote and dropped:

- `itemsRead`; `events` by ID form (`wd:Q`, `#P571`, `#P585`, `#P580`); `places` by `placeType`;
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
  supplied them.
"""

import math
from collections import Counter

from pipeline.fetch import sparql
from pipeline.time_model import PRECISION

from . import labels, links
from .records import DROP_REASONS, Assembled
from .classify import Classifier

SHARE_DIGITS = 4
TOP_RULES = 5
EVENT_FORMS = ("wd:Q", "#P571", "#P585", "#P580")
TITLE_RULES = (labels.RULE_PRIMARY, labels.RULE_CHAIN, labels.RULE_EDITION)
PRECISION_NAMES = {v: k for k, v in PRECISION.items()}


def share(part: int, whole: int) -> float:
    return round(part / whole, SHARE_DIGITS) if whole else 0.0


def event_form(event_id: str) -> str:
    _, hash_, prop = event_id.partition("#")
    return f"#{prop}" if hash_ else "wd:Q"


def italian_titles(events: list[dict]) -> dict:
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


def build_report(a: Assembled, items_read: int, classifier: Classifier, class_labels: dict[str, str]) -> dict:
    domains = Counter(e["domain"] for e in a.events)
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
        f"  Italian titles: {report['italianTitles']['withIt']} of {report['italianTitles']['events']} "
        f"({report['italianTitles']['share']:.1%})",
    ]
    return lines
