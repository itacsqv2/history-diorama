"""Stage 3 of the event build: domain, place or not, and Cliopatria entity (issue #50, design 3.5 step 4).

Two versioned rule files decide, `domain_rules.json` and `place_rules.json` (plan section 9, accepted
by the lead as version 1). Both match the same way:

1. An item's classes are its P31 values (deprecated statements left out) and their P279 ancestors up to
   the file's `maxDepth` (4, the depth the refresh fetched, #49).
2. The rules are walked in file order. The first rule whose `class` is one of those classes wins.
3. An item no domain rule matches gets no domain. Stage 3 never guesses one: the item is dropped
   (`no-domain`) and its P31 classes are reported (`unmatchedClasses`).

A place is an item that matches a place rule and none of the place file's `exclude` classes. A
Cliopatria entity (its QID is a Cliopatria row's `Wikidata` field) is never a place: the entity wins
(amendment 5). An entity that the place rules would have made a place is listed in `entityWins`.
"""

import json
import re
from dataclasses import dataclass
from functools import cache
from pathlib import Path

from pipeline.fetch import sparql
from pipeline.schema.validate import SCHEMA_DIR

from . import dates

HERE = Path(__file__).parent
DOMAIN_RULES = HERE / "domain_rules.json"
PLACE_RULES = HERE / "place_rules.json"
P31 = "P31"
SLUG = re.compile(r"[a-z0-9]+(-[a-z0-9]+)*")  # `placeType` in the HistoricalPlace schema


class RuleError(Exception):
    pass


@dataclass(frozen=True)
class Rules:
    """One rule file: `rules` as `(class, value)` in file order, `exclude` as class QIDs."""
    version: int
    max_depth: int
    rules: tuple[tuple[str, str], ...]
    exclude: frozenset[str] = frozenset()
    labels: tuple[tuple[str, str], ...] = ()  # (class, the rule's English label), for the report

    def label(self, cls: str) -> str | None:
        return dict(self.labels).get(cls)

    def first(self, classes: frozenset[str]) -> tuple[str, str] | None:
        """`(class, value)` of the first rule one of `classes` matches, or None."""
        return next(((c, v) for c, v in self.rules if c in classes), None)


@cache
def domains() -> tuple[str, ...]:
    """The `domain` enum of the `HistoricalEvent` schema."""
    schema = json.loads((SCHEMA_DIR / "HistoricalEvent.schema.json").read_text(encoding="utf-8"))
    return tuple(schema["properties"]["domain"]["enum"])


def _rules(path: Path, value_key: str, check) -> Rules:
    doc = json.loads(path.read_text(encoding="utf-8"))
    rules = []
    for i, rule in enumerate(doc["rules"]):
        cls, value = rule["class"], rule[value_key]
        if sparql.qid(sparql.ENTITY + cls) != cls or not check(value):
            raise RuleError(f"{path.name}: rule {i} ({cls}, {value!r}) is not a class QID with a valid {value_key}")
        rules.append((cls, value))
    seen = [c for c, _ in rules]
    if len(set(seen)) != len(seen):
        raise RuleError(f"{path.name}: a class has two rules")
    return Rules(doc["version"], doc["maxDepth"], tuple(rules), frozenset(e["class"] for e in doc.get("exclude", [])),
                 tuple((r["class"], r.get("label", "")) for r in doc["rules"]))


def load_domain_rules(path: Path = DOMAIN_RULES) -> Rules:
    return _rules(path, "domain", lambda d: d in domains())


def load_place_rules(path: Path = PLACE_RULES) -> Rules:
    return _rules(path, "placeType", lambda t: isinstance(t, str) and SLUG.fullmatch(t) is not None)


def superclasses(class_rows: dict[str, list[dict]]) -> dict[str, frozenset[str]]:
    """`{class: its P279 superclasses}` from the classes store's rows."""
    return {c: frozenset(s for r in rows if (s := sparql.qid(r.get("superclass", "")))) for c, rows in class_rows.items()}


def item_classes(link_rows: list[dict]) -> frozenset[str]:
    """The item's P31 classes: the values of its P31 statements that are not deprecated."""
    return frozenset(v for r in link_rows if r["prop"].removeprefix(sparql.ENTITY) == P31
                     and r.get("rank") != dates.DEPRECATED and (v := sparql.qid(r.get("value", ""))))


def closure(classes: frozenset[str], supers: dict[str, frozenset[str]], depth: int) -> frozenset[str]:
    """`classes` and their P279 ancestors up to `depth` steps."""
    seen, frontier = set(classes), set(classes)
    for _ in range(depth):
        frontier = {s for c in frontier for s in supers.get(c, ())} - seen
        if not frontier:
            break
        seen |= frontier
    return frozenset(seen)


@dataclass(frozen=True)
class Classification:
    """Stage 3's answer for one item.

    `domain_rule` and `place_rule` are the matching rules' classes; `place_type` is set only when the
    item is a place candidate (a place rule matched and no exclusion did). `entity` marks a Cliopatria
    entity, which is never a place.
    """
    classes: frozenset[str]
    domain: str | None
    domain_rule: str | None
    place_type: str | None
    place_rule: str | None
    entity: bool

    @property
    def is_place(self) -> bool:
        return self.place_type is not None and not self.entity

    @property
    def entity_wins(self) -> bool:
        """Both a Cliopatria entity and a place candidate (amendment 5)."""
        return self.place_type is not None and self.entity


@dataclass(frozen=True)
class Classifier:
    domain_rules: Rules
    place_rules: Rules
    supers: dict[str, frozenset[str]]
    entity_qids: frozenset[str]

    def classify(self, qid: str, link_rows: list[dict]) -> Classification:
        classes = item_classes(link_rows)
        domain_match = self.domain_rules.first(closure(classes, self.supers, self.domain_rules.max_depth))
        place_closure = closure(classes, self.supers, self.place_rules.max_depth)
        place_match = None if place_closure & self.place_rules.exclude else self.place_rules.first(place_closure)
        return Classification(
            classes=classes,
            domain=domain_match[1] if domain_match else None,
            domain_rule=domain_match[0] if domain_match else None,
            place_type=place_match[1] if place_match else None,
            place_rule=place_match[0] if place_match else None,
            entity=qid in self.entity_qids,
        )


def classifier(class_rows: dict[str, list[dict]], entity_qids, domain_rules: Rules | None = None,
               place_rules: Rules | None = None) -> Classifier:
    return Classifier(domain_rules or load_domain_rules(), place_rules or load_place_rules(),
                      superclasses(class_rows), frozenset(entity_qids))
