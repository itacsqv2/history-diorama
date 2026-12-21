"""One normalised record to its cell: the licence, certainty, place and date tests in one place (issue #280).

`classify` returns `{"region", "era", "certainty", "license", "licenseUrl"}` for a record that is kept, or
`{"drop": reason}`. The tests run in this order, and the first failure is the reason the report counts:

1. `licence`: the record's own licence field is not CC0 or public domain (`pipeline.dress.licence`);
2. `not_dress`: `certainty_of` returns None;
3. `no_place`: no field maps to exactly one region (`pipeline.dress.places`);
4. `no_date`, `bad_date` or `date_too_wide`: the year range cannot place the object in an era (`pipeline.dress.eras`).
"""

from . import licence, places
from .certainty import certainty_of
from .eras import era_of

DROP_REASONS = ("licence", "not_dress", "no_place", "no_date", "bad_date", "date_too_wide")


def classify(rec: dict) -> dict:
    found = (licence.met_licence(rec.get("licenceField")) if rec["source"] == "met"
             else licence.cleveland_licence(rec.get("licenceField")))
    if found is None:
        return {"drop": "licence"}
    certainty = certainty_of(rec)
    if certainty is None:
        return {"drop": "not_dress"}
    region = places.region_of(*rec["place"])
    if region is None:
        return {"drop": "no_place"}
    era, reason = era_of(rec.get("begin"), rec.get("end"))
    if era is None:
        return {"drop": reason}
    return {"region": region, "era": era, "certainty": certainty, "license": found[0], "licenseUrl": found[1]}
