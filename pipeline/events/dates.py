"""Stage 2 of the event build: one date per property and one coordinate per item (issue #50, design 3.2).

The rows come from `read.Stores`. Dates are query-service values, read with
`calendar.from_query_service`: already proleptic Gregorian, with a Julian flag giving
`calendarNote: "julian"`.

**Dates**, per item and property (P585, P580, P571 from the item rows; P582 from the link rows):

1. Drop Deprecated rank.
2. If any Preferred statement remains, keep only the Preferred ones.
3. Keep the values with the finest Wikidata precision. Among them take the earliest value; ties break
   on the value's text, then the calendar model IRI.

**Coordinates**, per item (the rows carry no coordinate precision):

1. Drop Deprecated rank.
2. Prefer the item's own P625 over one reached through P276.
3. Prefer Preferred rank.
4. Take the smallest `(lon, lat)`.

This is #49's `events.coordinate_key` order with deprecated rows removed.

**Alternatives.** Every value the rules drop is listed as `{id, property, kept, dropped[]}`, coordinates
under `P625`. A property whose values are all deprecated has `kept: null`. Dropped items list theirs too.

**Dropped items.** An item is dropped for the first of these that applies, in this order, so the report
counts it once:

1. `no-date`: no P585, P580 or P571 value is left after the date rule.
2. `no-coordinate`: no coordinate is left after the coordinate rule.

**Before −3399.** This stage keeps every selected date and only flags it: `ItemDates.before_first_year`
holds each property whose interval starts before −3399, the first Cliopatria year (design 3.5). Whether
an item is a place is decided only in stage 3 (`classify`), and that decides which events exist.
`records` drops the event and counts it as `before-first-year`: for a non-place item, its single event when the
selected property (P585, then P580, then P571) is flagged, with no fallback to another property; for a
place or Cliopatria entity, the `#<property>` event of each flagged property.
"""

from dataclasses import dataclass, field

from pipeline import calendar
from pipeline.fetch import events, sparql
from pipeline.time_model import bucket_of, precision_from_wikidata

from .read import Stores

FIRST_YEAR = sparql.FIRST_YEAR  # -3399, decision B3 and design 3.5
# A non-place item with several date properties yields one event, from the first of these it has.
DATE_PROPERTIES = ("P585", "P580", "P571")
START_PROPERTY, END_PROPERTY = "P580", "P582"
COORDINATE_PROPERTY = "P625"
WIKIBASE = "http://wikiba.se/ontology#"
PREFERRED, DEPRECATED = f"{WIKIBASE}PreferredRank", f"{WIKIBASE}DeprecatedRank"

NO_DATE, NO_COORDINATE = "no-date", "no-coordinate"


def _local(iri: str) -> str:
    return iri.rsplit("/", 1)[-1].rsplit("#", 1)[-1]


def _prop(row: dict) -> str:
    return row["prop"].removeprefix(sparql.ENTITY)


@dataclass(frozen=True, order=True)
class DateValue:
    """One distinct date statement value: the service's time text, precision, calendar IRI and rank IRI."""
    time: str
    precision: int
    calendar: str
    rank: str

    @property
    def date(self) -> calendar.SourceDate:
        return calendar.from_query_service(self.time, self.precision, self.calendar)

    def report(self) -> dict:
        return {"time": self.time, "precision": self.precision, "calendar": _local(self.calendar),
                "rank": _local(self.rank)}


@dataclass(frozen=True)
class Coordinate:
    """One distinct coordinate: `via` is the P276 place it came through, or None for the item's own P625."""
    lon: float
    lat: float
    rank: str
    via: str | None

    def key(self) -> tuple:
        """The selection order: own before P276, better rank first, then smallest `(lon, lat)`."""
        return (self.via is not None, events.RANKS.get(self.rank, 3), self.lon, self.lat, self.via or "")

    def report(self) -> dict:
        out = {"lon": self.lon, "lat": self.lat, "rank": _local(self.rank)}
        return out | ({"via": self.via} if self.via else {})


@dataclass(frozen=True)
class EventTime:
    """`interval` (`[start, end)`), `precisionYears` and `calendarNote` of one event (design 3.2)."""
    start: float
    end: float
    precision_years: float
    calendar_note: str | None

    def fields(self) -> dict:
        out = {"interval": {"start": self.start, "end": self.end}, "precisionYears": self.precision_years}
        return out | ({"calendarNote": self.calendar_note} if self.calendar_note else {})


def date_values(rows: list[dict], prop: str) -> list[DateValue]:
    """The distinct date values of `prop` in the rows. Rows without a time (somevalue, novalue) are skipped."""
    values = {DateValue(r["time"], int(r["precision"]), r["calendar"], r["rank"])
              for r in rows if _prop(r) == prop and r.get("time")}
    return sorted(values)


def select_date(values: list[DateValue]) -> tuple[DateValue | None, list[DateValue]]:
    """`(kept, dropped)` by the date rule in the module docstring. `kept` is None when every value is deprecated."""
    candidates = [v for v in values if v.rank != DEPRECATED]
    if not candidates:
        return None, sorted(values)
    preferred = [v for v in candidates if v.rank == PREFERRED]
    candidates = preferred or candidates
    finest = max(v.precision for v in candidates)
    kept = min((v for v in candidates if v.precision == finest), key=lambda v: (v.date.value, v.time, v.calendar))
    return kept, sorted(v for v in values if v != kept)


def coordinates(rows: list[dict]) -> list[Coordinate]:
    """The distinct coordinates of an item's rows."""
    found = {Coordinate(float(r["lon"]), float(r["lat"]), r["coordRank"], sparql.qid(r["via"]) if "via" in r else None)
             for r in rows if "lon" in r and "lat" in r}
    return sorted(found, key=Coordinate.key)


def select_coordinate(values: list[Coordinate]) -> tuple[Coordinate | None, list[Coordinate]]:
    """`(kept, dropped)` by the coordinate rule in the module docstring."""
    candidates = [c for c in values if c.rank != DEPRECATED]
    if not candidates:
        return None, sorted(values, key=Coordinate.key)
    kept = min(candidates, key=Coordinate.key)
    return kept, sorted((c for c in values if c != kept), key=Coordinate.key)


def event_time(start: DateValue, end: DateValue | None = None) -> EventTime:
    """The bucket of `start`; with an `end` (P582), `[start of the start bucket, end of the end bucket)`.

    `precisionYears` is the coarser of the two. The note is `julian` when either value is flagged Julian.
    """
    d = start.date
    precision = precision_from_wikidata(d.precision)
    lo, hi = bucket_of(d.value, precision)
    note = d.calendar_note
    if end is not None:
        e = end.date
        end_precision = precision_from_wikidata(e.precision)
        hi = bucket_of(e.value, end_precision)[1]
        precision = max(precision, end_precision)
        note = note or e.calendar_note
    return EventTime(lo, hi, precision, note)


@dataclass
class ItemDates:
    """What stage 2 keeps of one item: a date per property, the P582 end, the coordinate, and what it dropped."""
    qid: str
    dates: dict[str, DateValue]
    end: DateValue | None
    coordinate: Coordinate | None
    dropped_dates: dict[str, list[DateValue]] = field(default_factory=dict)
    dropped_coordinates: list[Coordinate] = field(default_factory=list)
    # Date properties whose interval starts before FIRST_YEAR. `records` drops their events (module docstring).
    before_first_year: frozenset[str] = frozenset()

    def time(self, prop: str) -> EventTime:
        """The event time of one date property. A P580 closes with the P582 end when there is one."""
        return event_time(self.dates[prop], self.end if prop == START_PROPERTY else None)

    def event_property(self) -> str:
        """The property a non-place item's single event takes its time from: P585, then P580, then P571.

        It never falls back past a property flagged in `before_first_year`; `records` drops that event instead.
        """
        return next(p for p in DATE_PROPERTIES if p in self.dates)

    def alternatives(self) -> list[dict]:
        """`{id, property, kept, dropped[]}` for every property with a dropped value; `kept` is None when all were."""
        wid, out = f"wd:{self.qid}", []
        for prop in (*DATE_PROPERTIES, END_PROPERTY):
            if dropped := self.dropped_dates.get(prop):
                kept = self.end if prop == END_PROPERTY else self.dates.get(prop)
                out.append({"id": wid, "property": prop, "kept": kept.report() if kept else None,
                            "dropped": [v.report() for v in dropped]})
        if self.dropped_coordinates:
            out.append({"id": wid, "property": COORDINATE_PROPERTY,
                        "kept": self.coordinate.report() if self.coordinate else None,
                        "dropped": [c.report() for c in self.dropped_coordinates]})
        return out


@dataclass
class Normalized:
    """Stage 2's output: kept items in QID order, dropped items (`{id, reason}`), and the alternatives."""
    items: dict[str, ItemDates]
    dropped: list[dict]
    alternatives: list[dict]


def normalize_item(qid: str, rows: list[dict], link_rows: list[dict]) -> tuple[ItemDates, str | None]:
    """One item's dates and coordinate, and the reason it is dropped (`no-date`, `no-coordinate`) or None."""
    dates, dropped_dates = {}, {}
    for prop in DATE_PROPERTIES:
        values = date_values(rows, prop)
        if not values:
            continue
        kept, dropped = select_date(values)
        if kept is not None:
            dates[prop] = kept
        dropped_dates[prop] = dropped
    end = None
    if START_PROPERTY in dates:
        end, dropped_dates[END_PROPERTY] = select_date(date_values(link_rows, END_PROPERTY))
    coordinate, dropped_coordinates = select_coordinate(coordinates(rows))
    item = ItemDates(qid, dates, end, coordinate, dropped_dates, dropped_coordinates)
    if not dates:
        return item, NO_DATE
    if coordinate is None:
        return item, NO_COORDINATE
    item.before_first_year = frozenset(p for p in dates if item.time(p).start < FIRST_YEAR)
    return item, None


def normalize(stores: Stores) -> Normalized:
    """Stage 2 over every item read in stage 1, in QID order."""
    items, dropped, alternatives = {}, [], []
    for qid in sparql.sorted_qids(stores.items):
        try:
            item, reason = normalize_item(qid, stores.items[qid], stores.links.get(qid, []))
        except ValueError as e:
            raise ValueError(f"wd:{qid}: {e}") from e
        alternatives.extend(item.alternatives())
        if reason is None:
            items[qid] = item
        else:
            dropped.append({"id": f"wd:{qid}", "reason": reason})
    return Normalized(items, dropped, alternatives)
