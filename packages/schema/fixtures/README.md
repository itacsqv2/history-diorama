# Schema fixtures

Both test suites read these files: `packages/schema/src/schema.test.ts` (Vitest) and `pipeline/tests/test_schema.py` (pytest). The two validators must report the same error kinds for each file.

## Synthetic records

Every record here is synthetic unless listed under "Real records". Synthetic records follow two rules, so nobody can mistake them for data:

- Their IDs use the `test:` source key, for example `test:event-point`. `test:` is reserved for fixtures. The schema accepts it because it is a valid `<source key>:<local id>`; the pipeline must never publish it.
- Their names and titles contain "(fixture)". Their dates, coordinates, scores and sources are test values, not facts.

The open-ended row of `valid/TemporalGeometry.json` (`Polity C (fixture)`, no `validity.end`, row key `Polity C (fixture)|1700|open`) has the first `geoOpen` key.

`geo:` keys are computed from synthetic dataset and name values (`Polity A (fixture)`, `test-dataset`). They do not claim a Cliopatria row exists. `example.org` URLs are placeholders.

The `wd:` IDs in `ids.json` (`validIds`, `invalidIds`, `wd`) and `shards.json` test ID shapes and hashes only. They carry no data. Chunk keys, paths, histogram counts and byte sizes in the `EventChunkIndex`, `DensityHistogram` and `DetailShard` fixtures are test values. The `RegionGrid` fixtures hold a synthetic grid (the west half of every row in one region, the east half in another), not geography. The `SearchEntry` fixtures (#150) are synthetic names, dates and points. The `ReviewEntry` fixtures (#152) are synthetic: no person reviewed `test:` events, and their digests are test values.

## Real records

A real `wd:` ID appears only where every value matches Wikidata.

| Record | File | Source | Retrieved |
|---|---|---|---|
| `wd:Q762` (Leonardo da Vinci): `en` and `it` labels, P569 date of birth, P570 date of death, P19 place of birth `wd:Q154184`, P20 place of death `wd:Q1122731` | `valid/HistoricalPerson.json` | Wikidata API, `wbgetentities` for Q762, preferred-rank statements | 2026-12-09 |

Wikidata stores both dates in the Julian calendar (calendar model Q1985786): 15 April 1452 and 2 May 1519, at day precision. DIORAMA stores proleptic Gregorian (design 3.2), so the fixture holds 24 April 1452 (Julian + 9 days) and 12 May 1519 (Julian + 10 days), converted with `year + (dayOfYear - 1) / daysInYear`. Both dates carry `calendarNote: "julian"` (#164): a day-precision date converted from Julian. `invalid/person-calendar-note-number.json` is Leonardo with a numeric note. `precisionYears` is `PRECISION.day` from `packages/time`.

## Files

- `valid/<Kind>.json`: one envelope per envelope kind. Each must pass with no errors. An event chunk is a `HistoricalEvent` envelope, so `valid/HistoricalEvent.json` covers it.
- `invalid/<case>.json`: `{ "expect": [error kinds], "document": envelope }`. Each must fail with exactly those kinds.
- `tiles/places.json`: place tile properties (decision B4), `[{ note, expect: [error kinds], properties }]`. An empty `expect` must pass.
- `shards.json`: `keys`, IDs with their detail shard key (computed by `shard_key` in Python, checked against Node `crypto` in Vitest), and `invalid`, values that are not record IDs, which both `shardKey` and `shard_key` reject.
- `text.json`: `normalizeText` inputs and outputs.
- `region-grid-points.json` (#148): 500 seeded points uniform on the sphere plus the mid-Atlantic centre (`sample`), and named points and edge cases (`named`). Each has its grid cell, `cellRegion` (the region `pipeline/fetch/regions.py` assigns to the cell centre, which `regionAt` must return) and `exactRegion` (`region_of` at the exact point). `python -m pipeline.publish.regions --write-table` writes it from the fixture admin-0 file; `pipeline/tests/test_region_grid.py` fails while it is stale, and `app/test/region-grid-data.test.ts` checks `regionAt` against it.
- `search-fold.json` (#150): the search folding cases, `{in, fold, tokens, queryBucket, nameBuckets}` each, with the bucket and stopword lists. The fixed cases come first, then every distinct non-ASCII character of the fixture build's indexed names. `python -m pipeline.publish.search --write-table` writes it after `npm run data:fixtures`; `pipeline/tests/test_search.py` fails while it is stale, and `packages/schema/src/search.test.ts` checks `foldSearch`, `searchTokens`, `searchQueryBucket` and `searchNameBuckets` against it.
- `certainty.json` (#272): `{ precisionYears, verification, certainty }` cases of the certainty rule. `certaintyOf` (`packages/schema/src/certainty.test.ts`) and `is_certain` (`pipeline/tests/test_publish_events.py`) read the same table, so the app and the pipeline cannot drift.
- `ids.json`: pinned `geo:` keys (computed by `geo_key` in Python, cross-checked once with Node `crypto`), `geoOpen` for rows with no end year (hash of `dataset|Name|FromYear|open`, #23; the closed keys stay unchanged), local-ID percent-encoding cases for `local_id`, and valid and invalid ID shapes.

Python reads `NaN` and `Infinity`, which standard JSON forbids, so the non-finite cases are Python unit tests, not fixtures.
