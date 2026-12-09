# Schema fixtures

Both test suites read these files: `packages/schema/src/schema.test.ts` (Vitest) and `pipeline/tests/test_schema.py` (pytest). The two validators must report the same error kinds for each file.

## Synthetic records

Every record here is synthetic unless listed under "Real records". Synthetic records follow two rules, so nobody can mistake them for data:

- Their IDs use the `test:` source key, for example `test:event-point`. `test:` is reserved for fixtures. The schema accepts it because it is a valid `<source key>:<local id>`; the pipeline must never publish it.
- Their names and titles contain "(fixture)". Their dates, coordinates, scores and sources are test values, not facts.

`geo:` keys are computed from synthetic dataset and name values (`Polity A (fixture)`, `test-dataset`). They do not claim a Cliopatria row exists. `example.org` URLs are placeholders.

The `wd:` IDs in `ids.json` (`validIds`, `invalidIds`, `wd`) test ID shapes only. They carry no data.

## Real records

A real `wd:` ID appears only where every value matches Wikidata.

| Record | File | Source | Retrieved |
|---|---|---|---|
| `wd:Q762` (Leonardo da Vinci): `en` and `it` labels, P569 date of birth, P570 date of death, P19 place of birth `wd:Q154184`, P20 place of death `wd:Q1122731` | `valid/HistoricalPerson.json` | Wikidata API, `wbgetentities` for Q762, preferred-rank statements | 2026-12-09 |

Wikidata stores both dates in the Julian calendar (calendar model Q1985786): 15 April 1452 and 2 May 1519, at day precision. DIORAMA stores proleptic Gregorian (design 3.2), so the fixture holds 24 April 1452 (Julian + 9 days) and 12 May 1519 (Julian + 10 days), converted with `year + (dayOfYear - 1) / daysInYear`. `precisionYears` is `PRECISION.day` from `packages/time`.

## Files

- `valid/<Kind>.json`: one envelope per record kind. Each must pass with no errors.
- `invalid/<case>.json`: `{ "expect": [error kinds], "document": envelope }`. Each must fail with exactly those kinds.
- `text.json`: `normalizeText` inputs and outputs.
- `ids.json`: pinned `geo:` keys (computed by `geo_key` in Python, cross-checked once with Node `crypto`), local-ID percent-encoding cases for `local_id`, and valid and invalid ID shapes.

Python reads `NaN` and `Infinity`, which standard JSON forbids, so the non-finite cases are Python unit tests, not fixtures.
