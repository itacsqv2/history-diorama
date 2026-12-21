"""One normalised record to its cell: the shape, licence, certainty, place and date tests in one place (issue #280).

`classify` returns `{"region", "era", "certainty", "license", "licenseUrl"}` for a record that is kept, or
`{"drop": reason}`. The tests run in this order, and the first failure is the reason the report counts:

1. `bad_record`: the record cannot be published whatever it says: no title, an id that is not a number, an object URL that
   is not the museum's own page, or a control character in a text field. It is dropped before any download, so one bad
   record cannot stop a run;
2. `licence`: the record's own licence field is not CC0 or public domain (`pipeline.dress.licence`);
3. `not_dress`: `certainty_of` returns None;
4. `no_place`: no field maps to exactly one region (`pipeline.dress.places`). A Cleveland record whose culture entries
   name different regions is dropped too;
5. `no_date`, `bad_date` or `date_too_wide`: the year range cannot place the object in an era (`pipeline.dress.eras`). A
   begin and end of 0 is the Met's blank and counts as no date, unless the date text names year 0 or 1;
6. `copy_dated_as_original`: a reconstruction dated before `MODERN_FROM`, so its date is the original's.
"""

import re

from pipeline.schema import has_forbidden_chars

from . import cleveland, licence, met, places
from .certainty import certainty_of
from .eras import era_of

MODERN_FROM = 1800
DROP_REASONS = ("bad_record", "licence", "not_dress", "no_place", "no_date", "bad_date", "date_too_wide", "copy_dated_as_original")
OBJECT_URL = {"met": met.OBJECT_URL, "cleveland": cleveland.OBJECT_URL}
TEXT_FIELDS = ("title", "credit", "dateText", "classification", "department", "maker")
YEAR_ZERO_OR_ONE = re.compile(r"(?<![0-9])[01](?![0-9])")


def well_formed(rec: dict) -> bool:
    """Whether a record could be published at all: a title, a numeric id, the museum's own object URL and clean text."""
    pattern = OBJECT_URL.get(rec["source"])
    if pattern is None or not str(rec.get("sourceId", "")).isdigit() or not str(rec.get("title") or "").strip():
        return False
    if not pattern.match(str(rec.get("objectUrl") or "")) or not (rec.get("classification") or rec.get("department")):
        return False
    texts = [str(rec.get(k) or "") for k in TEXT_FIELDS] + [str(p) for p in rec.get("place") or ()]
    return not any(has_forbidden_chars(t) for t in texts)


def region_of_record(rec: dict) -> str | None:
    if rec["source"] == "cleveland":
        found = {r for r in (places.region_of(p) for p in rec["place"]) if r}
        return next(iter(found)) if len(found) == 1 else None
    return places.region_of(*rec["place"])


def classify(rec: dict) -> dict:
    if not well_formed(rec):
        return {"drop": "bad_record"}
    found = (licence.met_licence(rec.get("licenceField")) if rec["source"] == "met"
             else licence.cleveland_licence(rec.get("licenceField")))
    if found is None:
        return {"drop": "licence"}
    certainty = certainty_of(rec)
    if certainty is None:
        return {"drop": "not_dress"}
    region = region_of_record(rec)
    if region is None:
        return {"drop": "no_place"}
    if rec.get("begin") == 0 and rec.get("end") == 0 and not YEAR_ZERO_OR_ONE.search(str(rec.get("dateText") or "")):
        return {"drop": "no_date"}
    era, reason = era_of(rec.get("begin"), rec.get("end"))
    if era is None:
        return {"drop": reason}
    if certainty == "reconstruction" and (rec["begin"] + rec["end"]) / 2 < MODERN_FROM:
        return {"drop": "copy_dated_as_original"}
    return {"region": region, "era": era, "certainty": certainty, "license": found[0], "licenseUrl": found[1]}
