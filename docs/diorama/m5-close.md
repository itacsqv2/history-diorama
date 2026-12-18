# M5 close: acceptance table for deep time

Draft for #205. It lists, for each M5 criterion, the merged pull request, the test that proves it (`file:line` on main `25edc87`) and the screenshots, and marks what is pending or missing. Compare mode is not part of M5 (D4). The full verify and the AC-14 run happen once the last M5 pull request is in; their lines are empty until then.

Screenshots are written by the specs to `test-results/shots/` (not committed). Each pull request below has them attached; the final set is collected from the verify run on the closing commit.

Status: **done** (merged and proven), **pending** (an open pull request will prove it), **gap** (nothing proves it yet, or the text and the code differ).

## Criteria

| Criterion | Pull requests | Proof | Screenshots | Status |
|---|---|---|---|---|
| **AC-13a** Before 4.54 Ga there is no map canvas | #198 (PR 238, open) | On PR 238 (`0513b63`): `app/e2e/cosmos.spec.ts:124` (one step back across 4.54 Ga removes the map, one step forward restores it on the same camera), `:193` (round trip 1500 to 13 Ga to 1500), `:256` (1500 requests nothing under `cosmos/`); `app/src/cosmos/epochs.test.ts:19`; `pipeline/tests/test_cosmos.py:46,64,77` (table, quoted values, integral) | `cosmos-<epoch>-<lang>` (EN, IT), `cosmos-9Ga-360px` | **pending** |
| **AC-13b** At 200 Ma modern land is hidden and a named reconstruction is shown | #200 (#229), #201 (#230, #233) | `app/e2e/paleo.spec.ts:60-88` (100, 200 and 600 Ma, EN and IT: the nearest slice drawn, `land-edge`, `lakes`, `rivers`, `land-unrecorded` hidden, model and age in the card, the plate model credited); `app/src/map/paleoText.test.ts:33`; `pipeline/tests/test_paleo.py:38` (every slice names model, version and age), `:52` (one model per age) | `paleo-100Ma-<lang>`, `paleo-200Ma-<lang>`, `paleo-600Ma-<lang>` | done |
| **M5 gate** Every reconstruction shows model and age | #200, #201, #236 | Same specs as AC-13b; `app/e2e/paleo.spec.ts:116` (model change near 250 Ma named), `:200` and `:250` (on a phone the card shows the model line first and keeps the rest readable); `app/src/map/paleoText.test.ts:86` (the sphere card); `app/src/credits/mapCredit.test.ts:14` | `paleo-card-collapsed-<lang>`, `paleo-card-expanded-<lang>`, `paleo-card-desktop-<lang>` | done |
| **M5 gate** No modern geography before 3 Ma | #204 (#224), #201 | `app/e2e/schematic.spec.ts:42` (1.5, 3.8 and 4.2 Ga: no land layer, no data credit), `:75`, `:85` (swap at 1 Ga); `app/e2e/paleo.spec.ts:60-88` (land hidden); `app/src/map/modernLand.test.ts:18`; `app/src/map/renderers.test.ts:69` | `schematic-<age>-<lang>`, `schematic-3800Ma-globe`, `schematic-3800Ma-flat` | done, with the accepted reading in decision 1 |
| **PRD-DTM-01** Before Earth (4.54 Ga) a cosmological view, no terrestrial map or coordinates | #196 (#226), #237, #198 (PR 238, open) | Table and licence capture: `pipeline/tests/test_cosmos.py:46-205`, `pipeline/tests/test_credits.py:299`. The view itself: PR 238 (see AC-13a). Until it merges, 4.54 Ga to 1 Ga shows the plain sphere (`app/e2e/schematic.spec.ts:42`) | `cosmos-*` | **pending** |
| **PRD-DTM-02** Geological formation and reconstructed paleogeography where real reconstructions exist | #197 (#220), #199 (#228), #200, #201 | Scale bar: `app/e2e/geologic.spec.ts:31` (eras with Macrostrat's colours, EN and IT), `:80` (keyboard), `:94` (Hadean), `:116`, `:124`, `:134` (axe, 24 px); `app/src/timeline/geologic.test.ts:41-200`; `pipeline/tests/test_geologic.py`. Reconstructions: AC-13b | `geologic-<lang>-<project>`, `geologic-hadean-<lang>-<project>` | done |
| **PRD-DTM-03** Prehistory: paleogeography, biological evolution, migrations, from real data | #204 (#224), #202 (#234), #203 (PR 243 data, layer still to come), #130 (PR 242, photos, pending) | Prehistory view: `app/e2e/prehistory.spec.ts:43` (coastlines, no polity layer, the note, EN and IT), `:62`, `:69`, `:80`. Fossil counts: `pipeline/tests/test_pbdb.py:55-181` (stage rule, model and age per stage, hex grid), `pipeline/tests/test_credits.py:599`. The layer: #203, not merged | `prehistory-<lang>` | done for the fossil density; evolution and migrations are #247 (decision 2) |
| **PRD-DTM-04** One timeline and one time model; only the renderer changes | #195 (#218), #232 (#236) | `app/src/map/renderers.test.ts:7-77` (six contiguous ranges, boundaries, one registry); `app/e2e/timeline.spec.ts:518` (axis labels do not overlap at 100 Ma, 600 Ma, 2 Ga, 12 ka, Ma to Ga and 1500, EN and IT), `:546` (short units follow the 760 px query); `packages/time/src/time.test.ts` (short units, the Ma to Ga boundary) | `timeline-axis-<name>-<lang>-<project>` | done |
| **Journey and deep-time specs pass in EN and IT** | all | `paleo`, `schematic`, `geologic`, `prehistory`, `timeline` run in both languages (loops at `paleo.spec.ts:60`, `schematic.spec.ts:42`, `geologic.spec.ts:31,94`, `prehistory.spec.ts:43`); `cosmos.spec.ts:48` on PR 238. `journey.spec.ts` step 9 (270 Ma with the card, then 1500, EN and IT) | per spec above, `journey-9-270Ma-<lang>`, `journey-9-back-1500-<lang>` | pending (final run on the closing commit) |
| **AC-14** Every budget in 3.9 holds on the reference machine | #212 (#239) at M5 start; final run pending | `app/e2e/budget.spec.ts` in full mode on `desktop-gpu` after `npm run data` with the final snapshot, with the anchor run of `TESTING.md` first. The last record (main `d7c826e`, snapshot `data-2026-12-17`, 452 files, 83.3 MB): scrub 1400-1600 p50 81 ms, 1800-2025 p50 84 ms, across 1500 p50 42 ms, drag 23 ms, critical data 1,097 KB, initial JS 119.7 KB. First map is 4,354 ms against 3.0 s and stays information only until M6 (#240, diagnosis open) | run output | **pending** |
| **Deploy size** Data plus app at or under 95 MB | #210 (#245), release steps pending | `scripts/check-deploy-size.test.ts`, `pipeline/tests/test_paleo.py:169`, `pipeline/tests/test_publish_events.py` (events cap keeps 35 MB of room); `npm run build` prints the `deploy:` line | none | check merged; full-data figure pending the release |
| **AC-15** Credits for the M5 sources | #211 part 1 (#241), #200, #202 | `pipeline/tests/test_credits.py:299` (Planck and the cosmology image), `:574` (the two plate models, CC BY 4.0), `:599` (PBDB CC0, Macrostrat, the plate models), `:622` (pyGPlates is build-only) | none | done for shipped data; the photos' credits wait for #130 and #211 part 2 |

## Owner decisions (coordinator, on #205)

1. **No modern geography before 3 Ma: accepted as built.** The era registry starts the prehistory view at 300 ka, the band the timeline draws (design 3.53, #204), not at 3 Ma. From 3 Ma to 300 ka the map draws Müller's 0 Ma slice (the 5 Ma slice near 3 Ma), and the card names it as a reconstruction with its model and age. At this scale the coastlines of the last 3 Ma cannot be told apart from today's. The gate counts as met because the modern geography layers (Natural Earth land, rivers and lakes, borders, places) are hidden; what is drawn is the plate model.
2. **PRD-DTM-03:** M5 delivers the PBDB fossil density only. Biological evolution and migrations move to #247, outside the first release.
3. **Journey:** step 9 of `app/e2e/journey.spec.ts` types 270 Ma, checks the paleogeography renderer, the card (model, age, kind) and the data credit, then types 1500 and checks the borders, no card and the same camera. It runs in EN and IT on desktop and mobile.
4. **Screenshots** are not committed. The closing run collects the EN and IT, desktop and mobile set and attaches the list to the pull request.

## Still pending

#198 (PR 238), #203 (PR 243 is the data part; the layer follows), #130 (PR 242, then the panel), #211 part 2 (photo credits), the AC-14 run and the full verify. Rows marked pending change to done when they merge.

## Final run (filled in on the closing commit)

- Commit:
- `npm run verify` summary lines:
- AC-14 anchor and budget run (machine, GPU, anchor numbers, results):
- Screenshots:
