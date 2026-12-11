# Stand-in event chunks (#56)

These files stand in for `public/data/events/` until the chunking task (#53) publishes real chunks. The worker tests read them: `app/e2e/events.spec.ts` serves them at `/data/events/` through a context route, and the Vitest tests in `app/src/data/` import them.

Do not edit them by hand. `python -m pipeline.standins` writes them from the committed event fixtures (`fixtures/raw/wikidata/events/`, the #49 cut), and `pipeline/tests/test_standins.py` fails when the committed files differ from a fresh run.

## What comes from the fixtures

- `id`: `wd:<QID>`, or `wd:<QID>#P571` for an inception.
- `title`: the item's labels as the fixture cut kept them.
- `interval`, `precisionYears` and `calendarNote`: the item's date row, widened to its precision bucket. A P580 row ends at the item's P582 when that is later.
- `geometry`: the item's best coordinate, the rule the fixture cut uses.
- `region`: the region of that coordinate, from the fixture Natural Earth countries.

## What is a test value

- `relevance`: `min(1, sitelinks / 300)`, rounded to 3 decimals, as the only signal.
- `minZoom`: `round((1 - score) * 11)`.
- `domain`: `politics` for every event. Nothing in the worker reads it.
- `sources`, `verification`, and the empty ID lists.

These values are not editorial choices. #53 computes the real ones, and #56 PR 3 proves the markers again on its build.

`pipeline/standins.py` documents which items it picks and how it chunks them.
