# Deep-time file fixtures

One document per deep-time file (#252): `PaleoIndex` (`paleo/index.json`), `PaleoSlice` (`paleo/<model>/<age>.json`) and `CosmosEpochs` (`cosmos/epochs.json`), `FossilOccurrences` (`pbdb/occurrences.json`), `Flows` (`flows/flows.json`), `Roads` (`roads/roads.json`, #270 PR 3), `DressShard` (`dress/<region>-<era>.json`, #280), `Journey` (`journeys/<id>.json`) and `JourneyIndex` (`journeys/index.json`). These files are not `{ schemaVersion, kind, records }` envelopes, so they have their own schemas (`FILE_SCHEMAS`) and their own fixtures. `packages/schema/src/files.test.ts` (Vitest) and `pipeline/tests/test_schema_files.py` (pytest) read them, and the two validators must report the same error kinds. The app's hand-written guards, `parsePaleoIndex` and `parseEpochs`, read them too (`app/src/data/fileGuards.test.ts`).

- `valid/<Name>.json`: `{ name, document }`. Must pass with no errors.
- `invalid/<case>.json`: `{ name, expect: [error kinds], document, appGuard? }`. Must fail with exactly those kinds. `appGuard: "rejects"` means the app's guard must reject the document too. Without it the guard may accept the document, because the app guards check the shape the app needs and the pipeline holds the strict rules.

Every value is synthetic: names carry "(fixture)", source IDs use the reserved `test:` key, and the numbers are test values, not facts. The row and caption keys (`cosmos.row.*`, `cosmos.image.hudf`) are real catalogue keys, so the app guard accepts the valid document.
