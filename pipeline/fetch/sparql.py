"""Wikidata Query Service requests for the event snapshot (issue #49, decision B3, design 3.5).

Every query is a GET to `ENDPOINT` through `PoliteClient`: one request at a time, 1 s apart,
`Retry-After` honoured, five tries at most. A query the service times out on is not retried: the
caller splits it (a time slice in half, down to one month; a QID batch in half, down to one QID).

Dates and coordinates come only from these rows, never from `wbgetentities` claims (issue #49). The
rows keep each date's rank, time, precision and calendar model, and each coordinate's rank, as the
service returns them. Times are the service's values: Julian dates arrive converted to proleptic
Gregorian, which is the query-service fetch path of design 3.2.
"""

import re

ENDPOINT = "https://query.wikidata.org/sparql"
ENTITY = "http://www.wikidata.org/entity/"
EARTH = "Q2"
QUERY_TIMEOUT = 90.0
BATCH = 100
SUPERCLASS_DEPTH = 4

# Decision B3: 3400 BCE (astronomical year -3399, design 3.2) to the snapshot date.
FIRST_YEAR = -3399
# Slice boundaries: centuries before 1000, decades to 1800, then single years.
CENTURIES_UNTIL, DECADES_UNTIL = 1000, 1800

# Decision B3, with the spike's filters (`spike/pipeline/fetch_wikidata.py`).
ITEM_KINDS = {
    "events": {"props": ("P585", "P580"), "min_sitelinks": 2},
    "inception": {"props": ("P571",), "min_sitelinks": 4},
}
KIND_OF_PROP = {p: kind for kind, spec in ITEM_KINDS.items() for p in spec["props"]}

# Amendment to B3 (design 3.5, issue #49): the query keeps 2 and 4 sitelinks, and the items read back
# from the snapshot keep only those with at least N sitelinks for events and N + 2 for inceptions. N is
# the smallest threshold that keeps at most `MAX_ITEMS` items of the 2026-12-10 items stage
# (`events.threshold_table`, `events.choose_threshold`).
THRESHOLD_N = 18
INCEPTION_EXTRA = 2
MAX_ITEMS = 60_000
KEEP_SITELINKS = {"events": THRESHOLD_N, "inception": THRESHOLD_N + INCEPTION_EXTRA}
LINKS_BATCH = 200
# The fixture floor (design 3.5): top FLOOR_K items per region and century, whatever the threshold.
FLOOR_K = 5

# Instances of these classes are never items: humans (decision B6: people come only through
# `people_query`) and Wikimedia list articles. The spike excluded both.
EXCLUDED_CLASSES = ("Q5", "Q13406463")

# The link properties #50 needs (issue #49), plus P582 end time, which closes the interval of a
# P580 start time (AC-23). Whether an entity value is a human, and whether a death date is recorded,
# comes from `linked_humans_query`, so no living person is ever fetched (B6).
LINK_PROPERTIES = ("P276", "P17", "P710", "P170", "P50", "P84", "P361", "P155", "P156", "P1343", "P1435",
                   "P1120", "P1082", "P2046", "P31", "P1366", "P582")
# Decision B6: person records hold birth and death dates and places, for dead people only.
PERSON_PROPERTIES = ("P569", "P570", "P19", "P20")
# Link properties whose values can be people: all but P31, whose values are classes.
HUMAN_LINK_PROPERTIES = tuple(p for p in LINK_PROPERTIES if p != "P31")

# The shape of the link, linked-humans and people queries, in their store and stage names. Shape 1
# computed `?human` and `?died` per row with `EXISTS`; the query service ran each `EXISTS` as a
# subquery, and on a statement with no value (somevalue or novalue) `?value` was unbound, so it
# scanned every human: Q29267 P155 alone took 0.3 s without the flags and timed out with them.
# Shape 2 asks for the flags in a separate query that joins from the items (issue #49).
# Shape 3 counts a P570 only when it is a date value (not somevalue or novalue) of a rank other than
# deprecated, in the people guard and in the linked-humans rows (`DEATH_DATE`, decision B6). The
# linked-humans query returned each P570 statement's rank and time, so the dates of humans whose P570
# does not count entered the archive. Shape 4 applies the rule inside the linked-humans query, which
# returns only the link values the refresh may fetch (`linked_humans_query`).
QUERY_SHAPE = 4
DEPRECATED = "http://wikiba.se/ontology#DeprecatedRank"
# Decision B6, shape 3: a P570 statement with a date value whose rank is not deprecated.
DEATH_DATE = ("p:P570 ?death . ?death wikibase:rank ?deathRank ; psv:P570 ?deathNode . "
              "?deathNode wikibase:timeValue ?deathTime . FILTER(?deathRank != wikibase:DeprecatedRank)")

QID = re.compile(r"Q[1-9][0-9]*")


def qid(uri: str) -> str | None:
    """The QID of an entity IRI, else None (literals, statements, `somevalue` nodes)."""
    if uri.startswith(ENTITY):
        local = uri[len(ENTITY):]
        if QID.fullmatch(local):
            return local
    return None


def qid_key(q: str) -> tuple[int, str]:
    return (int(q[1:]), q)


def sorted_qids(qids) -> list[str]:
    return sorted(set(qids), key=qid_key)


def qid_batches(qids, size: int = BATCH) -> list[list[str]]:
    ordered = sorted_qids(qids)
    return [ordered[i:i + size] for i in range(0, len(ordered), size)]


# Time slices are half-open month ranges `[m0, m1)`, with month index `year * 12 + month - 1` in
# astronomical years, so a slice can be halved down to one month.

def month_index(year: int, month: int = 1) -> int:
    return year * 12 + month - 1


def iso(m: int) -> str:
    """The first instant of month `m` as an `xsd:dateTime` literal (XSD 1.1: year 0 is 1 BCE)."""
    year, month = divmod(m, 12)
    y = f"-{-year:04d}" if year < 0 else f"{year:04d}"
    return f"{y}-{month + 1:02d}-01T00:00:00Z"


def slices(last_year: int, last_month: int) -> list[tuple[int, int]]:
    """The fixed slices from `FIRST_YEAR` to the end of the snapshot month."""
    years = [FIRST_YEAR, *range(-3300, CENTURIES_UNTIL, 100), *range(CENTURIES_UNTIL, DECADES_UNTIL, 10),
             *range(DECADES_UNTIL, last_year + 1)]
    bounds = [month_index(y) for y in years] + [month_index(last_year, last_month) + 1]
    return list(zip(bounds, bounds[1:]))


def halves(m0: int, m1: int) -> list[tuple[int, int]]:
    mid = (m0 + m1) // 2
    return [(m0, mid), (mid, m1)]


def entity_values(qids: list[str]) -> str:
    return " ".join(f"wd:{q}" for q in qids)


def items_query(kind: str, m0: int, m1: int, until: str) -> str:
    """Items whose `kind` date falls in `[m0, m1)` and before `until`, with an Earth coordinate.

    A coordinate is the item's own P625 (`?via` unbound) or the P625 of a P276 location (`?via`).
    One row per date statement and coordinate.
    """
    spec = ITEM_KINDS[kind]
    props = " ".join(f'("{p}" psv:{p} p:{p})' for p in spec["props"])
    excluded = entity_values(list(EXCLUDED_CLASSES))
    # The plan is fixed to the written order: a range scan of time values first (`rangeSafe`, WDQS
    # query hints), then the statements that use them. Left to the optimizer, one year timed out.
    return f"""SELECT ?item ?sitelinks ?prop ?rank ?time ?precision ?calendar ?via ?coordRank ?lat ?lon WHERE {{
  hint:Query hint:optimizer "None" .
  ?dv wikibase:timeValue ?time .
  hint:Prior hint:rangeSafe true .
  FILTER(?time >= "{iso(m0)}"^^xsd:dateTime && ?time < "{iso(m1)}"^^xsd:dateTime && ?time < "{until}"^^xsd:dateTime)
  VALUES (?prop ?psv ?p) {{ {props} }}
  ?st ?psv ?dv .
  ?item ?p ?st .
  ?dv wikibase:timePrecision ?precision ; wikibase:timeCalendarModel ?calendar .
  ?st wikibase:rank ?rank .
  ?item wikibase:sitelinks ?sitelinks .
  FILTER(?sitelinks >= {spec["min_sitelinks"]})
  {{ ?item p:P625 ?cs . }} UNION {{ ?item wdt:P276 ?via . ?via p:P625 ?cs . }}
  ?cs psv:P625 ?cv ; wikibase:rank ?coordRank .
  ?cv wikibase:geoGlobe wd:{EARTH} ; wikibase:geoLatitude ?lat ; wikibase:geoLongitude ?lon .
  FILTER NOT EXISTS {{ ?item wdt:P31 ?excluded . VALUES ?excluded {{ {excluded} }} }}
}}"""


def claims_query(subject: str, qids: list[str], props: tuple[str, ...], only_dead_humans: bool = False) -> str:
    """Every statement of `props` on the `qids`: rank, value, and the quantity or time node when there is one.

    With `only_dead_humans`, subjects that are not humans with a death date (`DEATH_DATE`) return no
    row at all (decision B6).
    """
    guard = (f"  ?{subject} wdt:P31 wd:Q5 .\n  FILTER EXISTS {{ ?{subject} {DEATH_DATE} }}\n"
             if only_dead_humans else "")
    return f"""SELECT ?{subject} ?prop ?rank ?value ?amount ?unit ?time ?precision ?calendar WHERE {{
  VALUES ?{subject} {{ {entity_values(qids)} }}
{guard}  VALUES ?prop {{ {" ".join(f"wd:{p}" for p in props)} }}
  ?prop wikibase:claim ?p ; wikibase:statementProperty ?ps ; wikibase:statementValue ?psv .
  ?{subject} ?p ?st .
  ?st wikibase:rank ?rank .
  OPTIONAL {{ ?st ?ps ?value . }}
  OPTIONAL {{ ?st ?psv ?node . ?node wikibase:quantityAmount ?amount ; wikibase:quantityUnit ?unit . }}
  OPTIONAL {{ ?st ?psv ?node . ?node wikibase:timeValue ?time ; wikibase:timePrecision ?precision ;
                                      wikibase:timeCalendarModel ?calendar . }}
}}"""


def linked_humans_query(qids: list[str], props: tuple[str, ...] = HUMAN_LINK_PROPERTIES) -> str:
    """The entity values of `props` on the items `qids` that the refresh may fetch (decision B6, shape 4).

    One row per value that is not a human, with `?deadHuman` false, and per human with a P570 that
    counts (`DEATH_DATE`: a date value whose rank is not deprecated), with `?deadHuman` true. A human
    whose P570 does not count gets no row: the response holds no QID, rank, date or statement of them,
    and a value without a row is never fetched. The request names only the items, never a linked
    person. The join starts from the items, so `?value` is always bound.
    """
    return f"""SELECT DISTINCT ?value ?deadHuman WHERE {{
  VALUES ?item {{ {entity_values(qids)} }}
  VALUES ?prop {{ {" ".join(f"wd:{p}" for p in props)} }}
  ?prop wikibase:claim ?p ; wikibase:statementProperty ?ps .
  ?item ?p ?st .
  ?st ?ps ?value .
  FILTER(STRSTARTS(STR(?value), "{ENTITY}Q"))
  OPTIONAL {{ ?value wdt:P31 wd:Q5 . BIND(true AS ?isHuman) }}
  OPTIONAL {{ ?value {DEATH_DATE} }}
  FILTER(!BOUND(?isHuman) || BOUND(?deathTime))
  BIND(BOUND(?isHuman) AS ?deadHuman)
}}"""


def links_query(qids: list[str]) -> str:
    return claims_query("item", qids, LINK_PROPERTIES)


def people_query(qids: list[str]) -> str:
    return claims_query("person", qids, PERSON_PROPERTIES, only_dead_humans=True)


def superclass_query(qids: list[str]) -> str:
    return f"""SELECT ?class ?superclass WHERE {{
  VALUES ?class {{ {entity_values(qids)} }}
  ?class wdt:P279 ?superclass .
}}"""


def params(query: str) -> dict:
    return {"query": query, "format": "json"}


def rows(data: dict) -> list[dict]:
    """The result rows as `{variable: value}`, every value the service's own string."""
    return [{k: v["value"] for k, v in b.items()} for b in data["results"]["bindings"]]


def group_rows(rows_iter, subject: str) -> dict[str, list[dict]]:
    """`{QID: rows}`: each subject's rows once each, sorted, in QID order (design 3.5 event fixtures).

    The query service repeats a row per combination (date by coordinate, statement by value); the
    same item can also come from two slices or both item kinds. Grouping keeps every distinct row.
    """
    grouped: dict[str, set[tuple]] = {}
    for row in rows_iter:
        q = qid(row[subject])
        if q is None:
            continue
        grouped.setdefault(q, set()).add(tuple(sorted(row.items())))
    return {q: [dict(r) for r in sorted(grouped[q])] for q in sorted(grouped, key=qid_key)}
