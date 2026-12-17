# Testing protocol

DIORAMA has no hosted CI and no `/test` skill. This file is the protocol both refer to (see `AGENTS.md`, "Local verification instead of CI").

## The gate

```
npm run verify
```

Run it from the repository root with Node 24 (`.nvmrc`; Node 25 also works locally). It runs, in order, and stops at the first failure:

1. `npm run lint`: `oxlint --deny-warnings` on `app/`, `packages/` and `scripts/`. It forbids literal UI text in JSX and JS `Date` in `packages/time` (INV-2).
2. `npm run typecheck`: `tsc -b` over every workspace.
3. `npm run data:fixtures`: the data build (`python -m pipeline.build --fixtures`) on the committed fixtures in `fixtures/raw/`, offline. It checks every fixture against `fixtures/raw/fixtures.lock.json` and writes `app/public/data/` (gitignored), which the later steps test and build. It reads the fixture review file `fixtures/review/reviewed.json` (#152), which is empty.
4. `npm run test`: `vitest run` on `packages/*/src/**/*.test.ts`, `app/src/**/*.test.ts(x)`, `app/test/**/*.test.ts` (repository config such as `vercel.json`) and `scripts/**/*.test.ts`. Shared time fixtures live in `packages/time/fixtures/*.json`; shared schema fixtures live in `packages/schema/fixtures/`. The Python pipeline reads the same files. `app/test/polities-changes.test.ts`, `app/test/events-data.test.ts` and the other `app/test/*-data.test.ts` files read `app/public/data/`, so they need `npm run data:fixtures` first; verify runs that in step 3. A Vitest test fails if `packages/schema/json/` is stale: run `npm run schema:emit` after editing `packages/schema/src/schemas.ts`.
5. `npm run test:py`: `python -m pytest pipeline/tests` with the repository's `.venv` (see "Python" below). It fails, never skips, when the venv, the pinned Python version or a dependency is missing.
6. `npm run e2e`: `playwright test` on `app/e2e`, on the `desktop`, `mobile` and `desktop-gpu` projects. Chromium runs with `--host-resolver-rules` that fail every host name except localhost, so no browser test can reach the network (`app/e2e/offline.spec.ts`). Run `npm run data:fixtures` before running `npm run e2e` on its own. It builds the app and serves it with `vite preview` on port 4173, or on `PW_PORT` when set. A second server, `scripts/serve-static.mjs`, serves the same build with the `vercel.json` headers and byte ranges on `PW_PORT + 10` (4183) for `app/e2e/headers.spec.ts`; test fixtures under `app/e2e/fixtures/` are mounted at `/data/test/` and never enter the build.
7. `npm run build`: the production build of `app/`, which also writes `third-party-licenses.txt` and fails on a disallowed or missing third-party licence (`scripts/third-party-licences.mjs`, design 3.4), then `scripts/check-initial-js.mjs`, which fails when the JS that `index.html` loads up front is over 450 KB gzipped (design 3.9) and prints its size. MapLibre is a lazy chunk and does not count.

### Pipeline-only PRs

A PR whose diff touches only `pipeline/`, `fixtures/raw/`, Markdown docs (`docs/` and root `*.md`) or `.gitignore` lines that ignore build output folders (such as `data/stage/`), never `app/`, `packages/` or `vercel.json`, and whose `npm run data:fixtures` output in `app/public/data` is byte-identical to main's, may skip the Playwright steps. It runs lint, typecheck, `data:fixtures`, Vitest, pytest and build, and states the hash equality in the PR. To compare, hash each file of `app/public/data` on the PR branch and on main, then hash the sorted list of `<relative path> <sha256>` lines; the two hashes must be equal.

### Scoped verify for a PR, full verify at milestone close

Decision of the owner, 2026-12-12, to shorten the queue: the full gate takes about an hour on the shared machine and runs one PR at a time.

- **A PR** runs lint, typecheck, `data:fixtures`, Vitest, pytest and build, and Playwright only for the spec files that cover the code it touches, plus three smoke specs (`map.spec.ts`, `timeline.spec.ts`, `headers.spec.ts`), on `desktop` and `mobile`. The `desktop-gpu` profile and the perf measurements run only when the PR touches `app/src/map/`, `packages/engine/` or a budget. The PR body lists the specs it ran and the commit SHA.
- **The full `npm run verify`** runs (1) once at the close of each milestone, on main, and (2) before merging a PR that changes `packages/engine/`, `packages/schema/`, the shape of published data, `vercel.json` or `playwright.config.ts`.
- A failure found at milestone close gets its own fix PR, which runs the scoped verify plus the failing spec. It does not reopen merged PRs.
- The audit before a merge follows the same scope.

When main is merged into a PR whose files main did not touch, re-run only lint, typecheck, `data:fixtures`, Vitest, pytest and build. Re-run e2e as well if the merged main changed `app/`, `packages/` or `vercel.json`.

## Python

The pipeline and its tests use Python 3.14, pinned in `.python-version`. Python dependencies are pinned in `pipeline/requirements.txt`.

Set up the virtual environment once, from the repository root:

```
python -m venv .venv
.venv/Scripts/python -m pip install -r pipeline/requirements.txt   # Windows
.venv/bin/python -m pip install -r pipeline/requirements.txt       # macOS, Linux
```

`npm run test:py` and the `data*` scripts run Python through `scripts/python.mjs`. It uses `.venv`, or the interpreter in `DIORAMA_PYTHON` when set. Before running anything it checks that the interpreter starts, is version 3.14, imports every pinned dependency, finds every installed version equal to its pin in `pipeline/requirements.txt` (`pipeline/pins.py`), and that GDAL (bundled with pyogrio) has a writable PMTiles driver. If any check fails, it prints the setup steps above and exits 1, so `verify` stops. A Vitest test (`packages/schema/src/schema.test.ts`) proves the missing-interpreter case fails.

The data build also needs Node 24 or 25 (engines >=24 <26; #153). Its probe step runs `node --import ./scripts/ts-hooks.mjs scripts/probe-views.ts` on the finished output. The build takes Node from `DIORAMA_NODE`, else from `npm_node_execpath` (set when the build runs through npm), else from `node` on PATH. Without Node the build prints `data FAILED: probe step: Node not found ...`, exits 1 and keeps the previous output. Another Node major version fails the same way with `Node 24 or 25 required (engines >=24 <26), found vX`. `pipeline/tests/test_probes.py` proves that, and some Python tests run the real Node step, so `pytest` needs Node too.

Every Python test runs offline: `pipeline/tests/conftest.py` installs `pipeline/offline.py`, which makes DNS lookups and connects to any non-loopback host raise. Download and API tests use a server on 127.0.0.1 (`pipeline/tests/loopback.py`).

## Offline verify from a clean checkout

`npm run verify` needs no network once four things are on the machine. Each one is fetched once, with the network, and never during verify (AC-20, INV-8, PRD-PLT-05).

| Need | Fetched by | How a clean checkout gets it offline |
|---|---|---|
| npm packages | `npm ci` | npm's cache (`npm config get cache`). `npm ci --offline` installs from the lockfile and fails if a tarball is missing. |
| Playwright Chromium | `npx playwright install chromium` | The browser folder in the Playwright cache (`%LOCALAPPDATA%\ms-playwright` on Windows). Set `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1`. |
| Python 3.14 and the wheels of `pipeline/requirements.txt` | `pip install` | A wheel folder from `pip download -r pipeline/requirements.txt -d <wheelhouse>`. Install with `PIP_NO_INDEX=1 python -m pip install --find-links <wheelhouse> -r pipeline/requirements.txt`. |
| Data | nothing | The committed fixtures in `fixtures/raw/`. Verify builds from them (`npm run data:fixtures`) and never reads `data/raw/` or the release snapshot. `npm run data` and `npm run data:refresh` are the only commands that use the network, and verify runs neither. |

Nothing else in the gate reaches out. Fonts come from the `@fontsource/*` packages, MapLibre and the PMTiles library are bundled, and the browser tests resolve only localhost (`app/e2e/offline.spec.ts`). The Python tests block non-loopback sockets (`pipeline/offline.py`).

Run it like this, from a fresh clone:

```
export npm_config_offline=true PIP_NO_INDEX=1 PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
export HTTP_PROXY=http://127.0.0.1:9 HTTPS_PROXY=http://127.0.0.1:9 NO_PROXY=localhost,127.0.0.1
npm ci --offline
python -m venv .venv && .venv/Scripts/python -m pip install --find-links <wheelhouse> -r pipeline/requirements.txt
npm run verify
```

The proxy variables point at a closed port, so a Node or Python request that ignores the offline switches fails at once. Nothing blocks the network for the whole machine, and the Chromium rule above covers the browser. The run proves that the gate does not need a download. It does not prove that the host has no route out.

Two builds on the same input are checked by `pipeline/tests/test_determinism.py`, part of `npm run test:py`: it builds the fixtures twice with different hash seeds and compares every JSON file byte for byte and every PMTiles archive by its decoded tiles (AC-20).

## Data

| Command | Network | What it does |
|---|---|---|
| `npm run data:refresh` | Cliopatria, Natural Earth, Wikidata and NOAA NCEI only | Fetches every source into `data/cache/refresh-<date>/`, Wikidata events, places and people included (design 3.5), asks Wikidata which records of the previous lock's snapshot were merged (at most 10,000 QIDs, 200 API requests; #69), packs `diorama-raw-<date>.tar.zst`, writes `data/sources.lock.json` last, and prints the request counts and the `gh release create` command. It stops before the lock at 6,000 query-service requests, 15,000 API requests, 100 NOAA requests or a 1.9 GB archive. `-- --carry-from <lock> --date <new date>` takes a lock with exactly the Cliopatria, Natural Earth and Wikidata entries, keeps their files, checked by the archive's sha256, and fetches NOAA only (about 35 requests). The full fetch takes hours: run it in the background and continue a stopped run with `-- --resume --date <same date>`. `-- --publish` runs the release command and checks the uploaded bytes. Only a person, or an agent with explicit approval, publishes. |
| `npm run data` | The locked release asset only | Downloads the snapshot into `data/cache/`, checks its sha256, extracts it into `data/raw/<id>/` checking every member against the lock, then builds offline into `app/public/data/`. |
| `npm run data:fixtures` | None | Builds from `fixtures/raw/` offline. Part of verify. |
| `python -m pipeline.fetch.cut_fixtures` | The locked release asset, or none with `--archive <file>` | Cuts `fixtures/raw/` from the locked snapshot and writes `fixtures/raw/fixtures.lock.json`. `--events N` sets the event sample (default 3,000, acceptance-criteria items included). Fails if the fixtures reach 8,500,000 bytes (decision B2, raised for #52 and #61), lists the largest files and keeps the old fixtures; lower `--events` to fit. |
| `python -m pipeline.fetch.synthetic_osm` | None | Writes the SYNTHETIC modern-reference archive `fixtures/raw/osm/milan.pmtiles` and its `NOTICE.txt` (#61): invented shapes in the Protomaps schema, never OpenStreetMap data. The build never publishes it; the browser tests route it in. `pipeline/tests/test_synthetic_osm.py` checks the committed files against a fresh run. A cut keeps `osm/` unchanged. |
| `python -m pipeline.fetch.geologic --out <folder>` | Macrostrat intervals API, 5 requests | Writes `macrostrat/intervals-<rank>.json` (eons, eras, periods, epochs, ages), byte for byte, and `geologic.lock.json` (#197). Cut once into `fixtures/raw/geologic/`, which a fixtures re-cut keeps. It is not part of `data:refresh` yet: the two sources join the snapshot lock with the next release. |
| `python -m pipeline.geologic --raw <folder> --out <folder>` | None | Builds `geologic-scale.json` (171 intervals on the fixture) from a geologic lock: Macrostrat's intervals plus the ICS Hadean. Fails on a missing licence, colour or age, a gap, or a changed file. Not published into `app/public/data` yet. |
| `python -m pipeline.standins [--check]` | None | Writes the stand-in event chunks of `app/e2e/fixtures/events/` from the committed event fixtures, until #53 publishes real chunks. `npm run test:py` checks the committed files byte for byte against a fresh run (`pipeline/tests/test_standins.py`); after a fixture or rule change, run it without `--check` to regenerate them. `--check` exits 1 when they differ. |

Wikidata etiquette: one request at a time, 1 s apart, `maxlag=5` on the API, `Retry-After` honoured on 429, 503 and maxlag, five tries at most. A query the query service times out on is split, never retried as is. The User-Agent names the public repository, never a person.

NOAA etiquette: one HazEL request at a time, 2 s apart, `Retry-After` honoured on 429 and 503, five tries at most, the same User-Agent. At most 100 requests, 5 MB a page and 50 MB in all per refresh.

Rerun the `pip install` line after `pipeline/requirements.txt` changes.

`spike/` is outside the workspace and outside the gate. Its own `npm run verify` in `spike/app` still works for reference.

A PR is mergeable only with a green run on its head commit. Paste the summary lines (test counts, perf line, bundle size) and the commit SHA into the PR.

## What each layer proves

| Layer | Proves | Lives in |
|---|---|---|
| Engine unit tests | Interval rules, precision, antimeridian, progressive disclosure, density limit, the 14-marker limit (#115: the 14 best by rank stay, a dropped cell folds into the nearest kept marker with ties to the better rank, every disclosed event still counted once, `MAX_MARKERS >= MIN_MARKERS`), the world-view balance below zoom 3 (#126: at most 40% of markers per region and 30% per domain, rounded down, where the candidates allow; the same marker count; skipped cells still folded; no effect from zoom 3), dedupe, cache, independence of space and time. In the browser, `app/e2e/events.spec.ts` checks the limit on the real fixture build: at most 14 markers on the desktop world view at 1500 (18 before #115), each drawn, and the halos counting every disclosed event | `packages/engine/**/*.test.ts`, `app/test/balance-data.test.ts`, `app/e2e/events.spec.ts` |
| Schema contract | Records, IDs and text rules agree between TypeScript and Python: both validators give the same error kinds on the shared fixtures | `packages/schema/src/schema.test.ts`, `pipeline/tests/test_schema.py`, `packages/schema/fixtures/` |
| Pipeline contract tests | Every published record matches the schema; licences present; no page-view input to relevance; the balance report exists | `pipeline/tests/` (run through Vitest on fixture output, and `pytest` for Python units) |
| Time model and event stage | The Python port of `packages/time` precision and buckets equals the TypeScript module on the shared fixtures; the event stage reads one record per item, picks one date per property and one coordinate per item, classifies domains and places by the rule files, cuts labels, applies decision B6 to link values, drops events before −3399, validates every record with unique IDs (AC-21), and writes `data/stage/wikidata/` byte-identically on a rerun (issue #50) | `pipeline/tests/test_time_model.py` (`packages/time/fixtures/precision.json`, `precisions.json`, `buckets.json`), `pipeline/tests/test_events.py` (`pipeline/tests/data/events-dates.json`, `wdqs-rows.json`, `events-b6.json`) |
| Region and relevance | Each event's macro-region (Natural Earth admin-0, nearest country at sea), its five relevance signals ranked within domain and century, the renormalised score, `minZoom`, that no signal reads page views (INV-5), and the report per region and century (issue #51) | `pipeline/tests/test_region.py`, `pipeline/tests/test_relevance.py` |
| Region grid | `regions.json` (#148): every sampled cell equals `region_of` at its centre, two fixture builds give the same `regions.json` bytes (`test_determinism.py`), the validator rules, the cell rule at the antimeridian, the poles and cell edges, the committed point table is current; in TypeScript, `regionAt` gives the table's cell region for 501 sample and 9 named points, the mid-Atlantic centre gives the nearest region, at least 495 of 501 equal `region_of` at the exact point, the decoder rejects every malformed grid, and the loader keeps a grid and drops a failure | `pipeline/tests/test_region_grid.py`, `packages/schema/src/regionGrid.test.ts`, `app/test/region-grid-data.test.ts`, `app/src/data/regionGrid.test.ts`; opt-in, every cell: `python -m pipeline.publish.regions --check-all <raw folder>` |
| Balance report on probe views | The probe step (#153, AC-11) checks:<br>- the 89 views: 41 world years in two projections and 7 journey views, with centres, zooms and the world bbox equal to the journey and balance tests;<br>- the engine limits equal the engine's;<br>- a synthetic 6-row breach fails with counts only;<br>- 5 rows of one region pass;<br>- the median rule warns and passes;<br>- an empty "meanwhile" warns, and lists and markers over their limits warn;<br>- each of these raises: a missing Node; a Node outside 24 and 25; a failing Node (its error line is the last `probe-views:` line, else the first line starting with an error name; never a source excerpt or a trailing `Node.js vX` line); non-JSON output; a wrong result count; a differing region cap; a malformed view field;<br>- a strong region with no candidate in view gives no marker warning, and marker strength compares best in-view scores;<br>- a drift in an engine limit other than the region cap warns and passes;<br>- `node --version` timing out, failing to start or exiting non-zero raises;<br>- `file:` URLs and source file positions survive redaction, while an `http(s)` URL's QID and a non-source `x.test:1` do not;<br>- ID-shaped tokens, `geo:` included, are redacted the same way in Python and TypeScript;<br>- a breach or a missing Node fails the build, keeps the previous output and makes `main` exit 1, and the report records the failure or the error;<br>- the fixture build reports 89 views and 0 failures, with no record ID.<br><br>In TypeScript, the measurement counts lists, markers, candidates and Italian titles on a synthetic set. | `pipeline/tests/test_probes.py`, `scripts/probe-views.test.ts` |
| Search index | `search/<bucket>.json` (#150): all 28 buckets written and valid, every published ID found in the bucket of each of its names, "Firenze" and "Milano" find the Italian polity names, the record shape and decisions D1 to D4, the guard's failures (missing or extra file, an unpublished or unindexed ID, a misplaced or reordered entry, a differing copy, a wrong kind, an invalid record, the bucket limit), the B6 scan and allowlist on `search/`, no Q468883, the writer's failures (no word to index, a rounding that breaks `f < t`, a bucket over the limit keeping the previous output), the search reserve, the size line, byte-identical rewrites; in TypeScript, folding, words and buckets equal the Python table | `pipeline/tests/test_search.py`, `packages/schema/src/search.test.ts` (`packages/schema/fixtures/search-fold.json`) |
| Event publish | The event chunks, index and density histogram (#53), and the 256 detail shards (#53 PR 2: relationships and `relatedEvents`, the Santa Maria delle Grazie case, the description trim, `relatedIds` cut to published records, the published set, entity records; #125: an entity's `spatialEvents`, the point-in-shape rule over the row's years with the edge, an ongoing event, an `Area` event, RELATION rows, merged ranges, the antimeridian, order independence, linked events left out, the events cap counting the field, every guard failure, and Milan's Last Supper): chunk caps and grid, long-items chunks per era, AC-23 in every chunk from 1494 to 1559, the selection under the computed events cap (80 MB total less the other files and reserves, at most 35 MB) with drops by region and century, protected AC and floor items, events before −3399 counted, the label cut re-check, the B6 allowlist and byte scan on the temporary output (a failure keeps the previous output), the 80 MB total cap, two runs byte-identical; the TypeScript validator and the chunk loader accept the files | `pipeline/tests/test_publish_events.py`, `app/test/events-data.test.ts` |
| Event panel (#57) | A link's `sel=<id>` opens an event from its own detail shard at any date: the hash rule (`%23`, item versus polity), the detail loader's failed loads versus unknown IDs, the redirect seam and its suffix rule, every panel field in both languages, the fallback marker and `lang` (AC-32), markup shown as text (AC-25), links only through `safeUrl` or a checked QID. The browser test reads the real fixture details; only its failure scenarios change what the server answers. The AC-25 `<b>` probe is a reserved `test:` record built inside the test files, and `app/test/event-detail-data.test.ts` fails if any published JSON file holds a `test:` ID. `react/no-danger` makes `dangerouslySetInnerHTML` a lint error, and `packages/time/src/time.test.ts` proves the rule fires. PR 2: the place, people and polities named from their own shards, at most 12 of each, "name not available" for a failed shard, a missing detail or bad names; related events through the worker `lookup` (its own sequence numbers, a 6-chunk cache, a failed chunk or index fails the lookup and Retry reloads it; it fails closed when the worker has not answered within 10 s, `LOOKUP_TIMEOUT_MS`, counted from when the lookup reaches the client; it waits for the map at most 30 s, `MAP_WAIT_MS`, and fails at once when the map cannot start; an aborted lookup is dropped; a stale answer is never shown; an empty answer shows nothing); `app/test/names-data.test.ts` names The Last Supper's place and looks up the related events on the real build, and logs the shard requests and bytes the panel needs. PR 3: a click, a tap or Enter on a marker opens its event: the nearest dot within its radius plus 4 px (12 px by touch) wins over the polity under it, ties go to the better rank; picking the selected event again while another loads keeps it; the reveal waits for the detail load and a link's load cancels it with any waiting Enter; Escape on the map clears an event; the `selected-item` ring marks the detail's point, above the dots, across an era swap and where no marker is drawn, and no ring for an `Area`. #120: an earthquake's magnitude and deaths line, numbers written per language, "unknown" for a missing or non-finite value, no line without the field; in the browser the Meiō earthquake merged with NOAA 7383 and NOAA 653 alone, in both languages; the pipeline side (NOAA values on NOAA and merged events, none on Wikidata-only quakes, a death count with a fraction left out, chunks without the field) is in `pipeline/tests/test_noaa.py` | `app/src/state/view.test.ts`, `app/src/data/{details,restore,host,client,lookup}.test.ts`, `app/src/panels/**/*.test.ts(x)`, `app/src/map/{items,events,selection}.test.ts`, `app/test/{event-detail,names}-data.test.ts`, `app/e2e/event-detail.spec.ts` |
| Geologic time scale (#197) | 36 boundary ages of the build equal the ICS chart v2026/06 values written in the test; the Hadean is the only ICS interval and ends where Archean starts; the colours Macrostrat and the chart share; versions and licences recorded; two builds equal; a missing or wrong licence, a missing colour or age, a gap, a changed file, a Hadean in Macrostrat's list, a mismatching eon edge and a re-coloured duplicate each fail; the fetch asks 5 timescales, stores the bodies byte for byte and stops at its caps; the credits inventory holds both sources as planned, with the lock's licence and attribution | `pipeline/tests/test_geologic.py`, `pipeline/tests/test_credits.py`, `pipeline/tests/test_fixtures.py` |
| Redirect source (#69) | The asked set P − C − barred (old merges carried forward, link values and barred values never asked), `props=info` requests 50 sorted QIDs at a time, the 10,000 QID cap and the API requests left checked before the first request, counts-only errors and logs, replies stored byte for byte and locked without a URL, resume, no request under `--carry-from`, a previous archive that does not match its lock, the allowlist scan in `check_people`, the recorded fixture reply; in publish, chain collapse, cycles, the target filter and the two pairs the fixture build publishes | `pipeline/tests/test_redirect_source.py`, `pipeline/tests/test_publish_places.py` |
| Here and Meanwhile (#154) | The reply's lists: the region reaches the engine below zoom 3, none from zoom 3 or without a grid, the rows' fields and no whole event, the largest reply of a 660-query sweep on the fixture build under 16 KB; the lists store re-renders only when the area, the language or a row's ID changes; a failed grid counts as a failure only while the reply has no area, and Retry reloads it; the row content and each state in both languages; the far-side reveal. In the browser: the mid-Atlantic centre (AC-19) on both projections, the zoom 3 crossing, the failed grid with Retry, a failed chunk, the keyboard, events off and axe, in English and Italian | `app/src/data/host.test.ts`, `app/src/data/lists.test.ts`, `app/src/data/eventLoad.test.ts`, `app/src/panels/lists/Lists.test.tsx`, `app/src/map/events.test.ts`, `app/src/map/selection.test.ts`, `app/test/lists-data.test.ts`, `app/e2e/lists.spec.ts`, journey step 7 |
| Journey (Playwright) | `PRODUCT.md` primary journey end to end, with screenshots of every step in `test-results/shots/`. Step 7 (#154): Meanwhile at 1500, balanced by region, and a pick that flies to the event and keeps the date. Step 8 (#159): search from the world view at 1500, in English and Italian: focus loads no bucket, one phrase loads one, a place pick keeps date and zoom and shows its point, a person pick moves the date to the death year; focus lands on the title each time | `app/e2e/journey.spec.ts` |
| Modern reference (#61 map PR B) | The kept Protomaps layers, all `ref-`, on source `ref`, `minzoom` 10 on every layer and the source, opacity caps, Inter labels with no icon, sprite or road label, the language in the label text only, a valid MapLibre style, the `reference-slot` order under a later polity fill; `referenceVisible` at zoom 9.99 and 10, just inside and outside each edge of B5 padded by one zoom-10 tile, and in another world copy; nothing requested below zoom 10, one header read from zoom 10 anywhere, the legend outside the area and the credit only inside it, a missing archive silent and never asked again; the attribution only while it shows, in both languages. In the browser, on the SYNTHETIC archive `fixtures/raw/osm/milan.pmtiles` (invented data, not OpenStreetMap; `python -m pipeline.fetch.synthetic_osm`), routed in by `serveReference`: Milan zoom 13 draws it between the fills and the lakes, with the linked credit and the legend entry, EN and IT, axe on the attribution; zoom 9.5 hides layer, credit and legend; Rome at zoom 13 shows the legend only, with no tile request; zoom 9.9 requests nothing; selecting a polity and 20 scrub steps request no tile; the archive absent or answering 404 leaves no layer, credit or error; zero CSP violations at Milan zoom 13. `pipeline/tests/test_synthetic_osm.py` proves the archive is what the generator writes and says it is synthetic | `app/src/map/reference.test.ts`, `app/src/credits/MapAttribution.test.tsx`, `app/e2e/reference.spec.ts`, `app/e2e/headers.spec.ts`, `pipeline/tests/test_synthetic_osm.py` |
| Layer toggles (#62) | `l` in the hash: only layers that differ from the default, unknown IDs ignored, an invalid value gives the default and is removed, a hand edit of another key leaves the layers alone, a toggle writes only `l`; each toggle hides exactly its MapLibre layers (borders with the stipple and the hatch), layers added later follow; events off empties the markers and sends no query, on sends one for the unchanged camera and date (INV-1). In the browser, desktop and mobile: the menu in EN and IT with axe, keyboard, Escape and an outside tap; markers, polities, places and the reference hidden and back; no query while events are off; links with `l` | `app/src/state/layers.test.ts`, `app/src/map/visibility.test.ts`, `app/src/map/events.test.ts`, `app/src/shell/Layers.test.tsx`, `app/e2e/layers.spec.ts` |
| Place squares (#58 PR 1) | The date filter of design 3.5 on `[f, t)` with missing bounds read through `coalesce` (Santa Maria delle Grazie, `f` 1401 and no `t`), names in both languages with the fallback marker, zoom 11 for the source and layers, nothing added below zoom 11, the throttled year, the failed-archive signal, and the layer order under `event-halo` with the ring last; in the browser, on the fixture build: the square at Milan zoom 11 in 1500, no request for `places.pmtiles` at zoom 10.5, no square in 1350 while its tile is loaded, polities and events with the archive answering 404, and zero CSP violations at Milan zoom 11 | `app/src/map/places.test.ts`, `app/e2e/place.spec.ts`, `app/e2e/headers.spec.ts` |
| Place view (#58 PR 2) | The hit order: a square within its half-size plus 4 px (12 px by touch) as a box, the nearest first and ties to the lower ID, yields only to the dot #105 picks, unless that dot is its own event (`placeId` on each marker and dot feature), an exact tie going to the foreign dot; with no square in reach the #57 answer unchanged; the ring at a place's point, wider than an event's; the item store holding a place, Back to the place focusing the row that opened the event, kept through a failed load and dropped by any other selection; the lookup's `personIds` and its `window` (the 6 chunks nearest the date, each event in the page of its nearest chunk, `more`); the place view's type, "In {polity}", the history rows, people, Wikidata source, "Load more", "could not be loaded" with Retry and "No dated items", in both languages, with the place's own interval never printed. In the browser, on the fixture build, EN and IT, desktop and mobile: a click or tap on the church's square shows "15th century" / "XV secolo", The Last Supper and the Wikidata link, and the ring stays when 1350 hides the square; a row opens its event and Back focuses that row; `sel=wd:Q244952` opens at zoom 3 without moving camera or date; Enter then Escape; "Where" opens the place; "In {polity}" selects the Duchy of Milan; axe on the panel; the requests and bytes of one selection are logged (`[place <project>] wd:Q244952: ...`); the failure steps through routes; Viceroyalty of Peru, drawn on Lima's point in 1542 with no `placeId`, opens as its own dot there, and Lima opens from its square's edge; a Milan dot at zoom 11 outside every square's reach opens its event. Focus is sampled on every frame after Back and never sits on the page. The bounds of one selection (6 chunks a page, 12 people) are proven by `pageOf` in `host.test.ts` and `keepPeople` in `PlaceDetails.test.tsx`; place.spec step 7 only logs. `app/e2e/event-detail.spec.ts` runs the #57 marker steps at Milan zoom 10.9, where no square is drawn, so dots and polities are proven unchanged there | `app/src/map/{items,events}.test.ts`, `app/src/data/{host,details}.test.ts`, `app/src/panels/event/{store,EventDetails}.test.tsx`, `app/src/panels/place/PlaceDetails.test.tsx`, `app/e2e/place.spec.ts`, `app/e2e/event-detail.spec.ts` |
| Places at one point (#123) | The squares with exactly the nearest centre form a stack, by ID and each place once, and squares 1 px apart do not; the first pick is the #58 one; a repeat moves on from the item loading, else the one shown, else the one that failed, and wraps (a stack of 2 and of 5 listed out of order); a `current` outside the stack starts again; a dot of any place in the stack is its own, a foreign dot still wins an exact tie; a lone place picked again is unchanged; Enter at the clear centre cycles the same way; the store carries the stack through the load, Retry and a kept pick, and drops it on any other selection; the panel shows only the places drawn in the map's year (`shownStack`, `[f, t)`), and no line below 2 or with the selected place hidden; "N of M places at this point" and "Next place here" only for a stack of 2 or more, in both languages, the button wrapping to the first. In the browser, on the fixture build, desktop and mobile: at Granada in 1510 the first click or tap opens Royal Chapel of Granada, the second Granada Cathedral (the chapel stayed before #123), the third wraps; on the cathedral, moving to 1503 removes the line and 1510 brings it back; in 1503 the cathedral alone has no count line and a repeat keeps it, once the map's own click handler shows the click was handled; Enter, Tab to "Next place here" by its accessible name, Enter keeps focus on the button and wraps, Enter on the canvas moves on, EN and IT; axe on the panel. The full build's 7 shared points (18 places) are listed in the PR, not tested | `app/src/map/{items,selection}.test.ts`, `app/src/panels/event/{store,EventDetails}.test.tsx`, `app/e2e/place.spec.ts` |
| Polity related lists (#58 PR 3) | Nothing loads before a disclosure opens; the lookup's `within` (only chunks that overlap the row's years, at most 4 nearest the date; only events inside the years, at most 50 nearest the date, an event holding the date before one that ended at it), BCE included, with `more` (in the years, past a cap) and `elsewhere` (other periods) counted apart, and `placeId` on each answer; "N more in this period" and "N in other periods", each only above 0, in both languages; a newer request (row, language, Retry) aborts the older and drops its answer (`createRelatedRunner`, since Vitest has no DOM to render the hook); the derived places, distinct, ordered by earliest event, at most 12 named; an entity without a detail record, a failed shard or lookup with Retry, an empty row; Back to the polity (`reopen` in the polity store, the reopened list, the Back label, no row to focus once the date has left the saved row). #125: the lookup asks for the linked events, then the `spatialEvents` whose years overlap the row's, each once; the 4-chunk cap reads linked chunks first and the 50-row cap keeps linked rows first; a spatial item never counts in other periods; the list shows linked rows, then spatial rows, each oldest first; the note "Includes events located inside this polity's borders in these years." shows only when a spatial row is listed; the detail loader reads the optional field and fails a shard whose entries it cannot read; `app/test/names-data.test.ts` looks up Milan's 1500 row on the real build and finds The Last Supper, marked spatial. In the browser, on the fixture build, EN and IT, desktop and mobile: the Duchy of Milan at 1500 requests no entity shard until a list opens, then lists the founding of Santa Maria delle Grazie and The Last Supper by space and time under the note, "3 in other periods", and their one place; the Principality of Wallachia at 1500 lists 50 linked events, no note ("9 more in this period", "72 in other periods") and 12 of 44 places; each kind of row selects its item with focus on its title, and Back reopens its list with focus on that row; the keyboard reaches and opens every list and row, Back by Shift+Tab and Enter, and Escape returns focus to the map; Back after the date moved to 1530 follows Wallachia to its 1529–1539 row, and to 1380 says it has no shape; a failed entity shard shows Retry; axe on the panel; the requests and bytes of opening both lists are logged (`[polity <project> <lang>] wd:Q389004 lists opened: ...`). The 4-chunk cap is not reached on the fixture build, so `related.test.tsx` and `host.test.ts` prove it | `app/src/panels/polity/{related.test.tsx,store.test.ts}`, `app/src/panels/event/EventDetails.test.tsx`, `app/src/data/{host,details}.test.ts`, `app/test/names-data.test.ts`, `app/e2e/polity.spec.ts` |
| Person view and trust audit (#151) | A person link opens the person view (`restoreItem`, unit and real build); the panel's "Selected person" heading and name; each named person in an event's or a place's people list is a button, a missing name stays text; birth and death at the day with no note, at a decade with its note, "not in the data" for a missing or unusable value, in both languages; the birth or death place as a button, or "name not available"; the events through the place history block under `person-events-*` test IDs and the person's "No dated items"; the Wikidata item link and the `src:wikidata` record, above the events; "Load more" and Retry under the person's test IDs; on the fixture build, no record of the excluded living person (`wd:Q468883`) and no event that lists them. In the browser, on the fixture build, desktop and mobile: the audit opens an event (a marker click), a place (a square click), a polity (an area click) and a person (a marker click, then the name) from a map with nothing selected, counts each click, tap or sheet scroll, fails above 2, asserts the exact count per kind and project (desktop event 1, place 1, polity 1, person 2; mobile event 2 and place 2 with one sheet scroll each, polity 1, person 2; `[trust <project>] <kind>: sources after N interactions`), and checks that the first source link is off screen before a counted scroll and on screen after the counted interactions; EN and IT, Leonardo da Vinci opens from The Last Supper with focus on his name, his dates as `@diorama/time` writes them, Clos Lucé, every event his detail lists and the Wikidata link, axe on the panel, then Clos Lucé opens; a link opens Andrei Rublev with the decade note; the excluded living person (`wd:Q468883`) is in no shard and a link to them shows the unknown-ID note. Screenshots `person-<lang>-<project>.png` | `app/src/panels/person/PersonDetails.test.tsx`, `app/src/panels/event/EventDetails.test.tsx`, `app/src/data/restore.test.ts`, `app/test/event-detail-data.test.ts`, `app/e2e/trust.spec.ts` |
| Search UI (#155) | The matcher's words equal the pipeline's for every case of `packages/schema/fixtures/search-fold.json`, and each name is found by itself at class 0; runs of words with the last as a prefix, leading stopwords dropped, `alt` names; the ranking by class, language, length and `id`; the envelope and record checks; the LRU bound and the kept bucket; the client loading a bucket once per first letter, dropping older answers, a failed bucket until Retry with `reload`, a bad body as a failure, an evicted bucket loaded again; the pick plan per kind (event start and window, person death, polity span rule, place, no point); the keyboard model; the closed combobox's ARIA in both languages; the label point on polity label rows and the reveal on a pending polity. In the browser, on the fixture build, desktop and mobile: no `search/` request on load or focus and one bucket for "Firenze" (EN and IT); "Milano" from 1900 moves the date into the Duchy of Milan's years with the zoom kept; "orabi" through a routed bucket; a digit-led name next to "Go to 1556"; an event and people picked from the served index; the failed state with Retry (EN and IT), offline; the keyboard; the empty state; axe on every state; the parse-and-fold time, the longest long task and the worker cache are logged (`[search <project>] ...`) | `app/src/search/*.test.ts(x)`, `app/src/map/selection.test.ts`, `app/src/panels/polity/store.test.ts`, `app/e2e/search.spec.ts` |
| Density strip (#60) | `events/density.json` read once per page and checked (envelope, safe-integer starts, `years` of at least 1, three non-negative safe-integer counts, ascending buckets that do not overlap); a missing, broken or wrong-shape file gives an empty strip and a warning, as the change ticks do; the bucket-to-pixel mapping: linear x, buckets clipped to the window, buckets that start in the same pixel merged, height from events per year (a bar's in-window events over its in-window years, so 25-, 5- and 1-year cells, era-cut cells and cells the window cuts compare fairly), square-root height, clamped at the 95th percentile (nearest rank) of the window's non-empty bars, each bar split by relevance band, most relevant at the bottom. In the browser, desktop and mobile, with the chunk index answered 404 so no chunk can load: the strip's paths equal the mapping of the served file at 1500 and after zooming in and out by keyboard, the request log under `events/` holds `density.json` once and no chunk, the bands darken with relevance, the strip is inside the `aria-hidden` axis drawing and the slider carries one short description only while the window has bars, axe passes; each failure (network error, 404, HTML fallback, wrong shape) leaves no path, no description and no page error | `app/src/timeline/density.test.ts`, `app/e2e/timeline.spec.ts` |
| Perf (Playwright, `desktop-gpu`) | The border budgets in `docs/diorama/design.md` section 3.9 on full data, and a regression guard on fixtures (see "Performance budgets") | `app/e2e/budget.spec.ts`, `fixtures/baseline.json` |
| Visual review | Art direction, no-data rendering, legibility | Screenshots attached to the PR, reviewed by `/review` and the human |

## Writing tests

- Test behaviour a reader or caller can observe, or a documented contract. Each test cites the `AC-n` or `INV-n` it proves in its name or a comment.
- Engine tests use small hand-written fixtures with real coordinates. Never use random data without a fixed seed.
- Browser tests drive the app through its controls and through three handles:
  - `window.__map`: read-only queries and camera moves;
  - `window.__engine`: sends a query to the event engine worker, as the map does, and reads the last reply the page applied. The map draws that reply too;
  - `window.__events`, read-only: the last reply the map applied (`seq`, `query`, `focus`, `markers`, `load`), `sent`, the `seq` of the newest query, and `draws`, the number of times the map handed new markers to MapLibre.

  - `window.__places`, read-only: `added` (the place layers are on the map), `year` (the year they are filtered to) and `failed` (the places archive did not load). It lives in `app/src/map/places.ts`.
  - `window.__reference`, read-only: `state` (`idle`, `loading`, `ready` or `missing`) and `shown` (the modern reference is on the map and in view). It lives in `app/src/map/reference.ts` (#61).

  - `window.__dioramaCacheLimit`, write-only and test only: a chunk cache limit in bytes, set with `page.addInitScript` before the page loads (AC-28, #59). `deviceCacheLimit()` in `app/src/data/client.ts` reads it only when `navigator.webdriver` is true, so a reader's browser never does.

  `__engine` and `__events` live in `app/src/map/events.ts`. They never reach into React state. `app/e2e/map-helpers.ts` holds the shared waits (`mapIdle`, `politiesAt`), serves the stand-in event chunks (`serveStandins`) and reads the raw Cliopatria fixture for AC-4.
- `app/e2e/budget.spec.ts` also records the event markers while scrubbing 1400–1600 (#56): a `[perf ...] event markers ms` line for query → drawn and drawn → `idle` (`window.__eventsPerf`), information only, since design 3.9 sets no marker budget. On fixtures it runs on `desktop-gpu` with the stand-in chunks routed in. In full mode every border test also fails when the map drew no event marker.
- `app/e2e/budget.spec.ts` also records one scrub of 1400–1600 at Milan zoom 11 with the place squares drawn (#58): a `[perf ...] scrub step ms, 1400-1600 at Milan zoom 11` line, never enforced and never compared with `fixtures/baseline.json`.
- It also records one scrub of 1400–1600 at Milan zoom 13 with the modern reference drawn (#61): a `[perf ...] scrub step ms, 1400-1600 at Milan zoom 13` line with `withinBudget` against 100/250 ms, never enforced. On fixtures the reference is the synthetic archive.
- `app/e2e/journey.spec.ts` and `app/e2e/eraswitch.spec.ts` also print design 3.9 map metrics on `desktop-gpu` as `[perf ...]` lines, for information only. First map and critical data stay information only until M6. `app/e2e/budget.spec.ts` enforces the border budgets.
- A bug fix starts with a failing test.

## Notes on the environment

- Headless Chromium renders WebGL through SwiftShader (software), so frame-time numbers from the `desktop` and `mobile` projects are a pessimistic floor. The `desktop-gpu` project uses ANGLE/D3D11 with the real GPU and is the one budgets are enforced on.
- `verify` runs on committed fixtures: a small real subset of the locked data snapshot covering the primary journey. It needs no network and no `npm run data` (design 3.5). A full `npm run data` build on the current snapshot runs before each milestone closes. On that build, run the journey and the lists spec on desktop and mobile with `npm run e2e -- app/e2e/journey.spec.ts app/e2e/lists.spec.ts --project=desktop --project=mobile`, run the data-reading Vitest files (`app/test/*-data.test.ts`, which cover AC-19 and AC-27) (two assertions hold only on the fixtures and the tests skip them on the full build, detected with `app/test/full-data.ts`: the exact `elsewhere` count of 3 for the Duchy of Milan in `names-data.test.ts`, and the two Wikidata redirect pairs in `event-detail-data.test.ts`, where the full build checks instead that the redirect map is not empty, that the first redirect opens its target, and that every target is published: the build prunes the pairs whose target the events cap dropped, #190) and `pipeline/tests/test_credits.py` (AC-15) against it, and record the critical data of the 1500 world view with `npm run e2e -- app/e2e/journey.spec.ts --project=desktop-gpu -g "first map and critical data"`. The journey reads the build's own events and places and routes in only the synthetic reference archive. Run `npm run data:fixtures` afterwards to bring back the fixture build the other steps expect.
- Budgets are compared only on the reference machine (see "Performance budgets").

## Performance budgets

`app/e2e/budget.spec.ts` checks the border budgets of design 3.9. It runs in two modes, set by `DIORAMA_DATA`. Each test first reads `/data/sources.json` and fails if the build serves the other kind of data, so fixture numbers can never pass as full-data numbers. On `desktop-gpu` each test also fails when the browser draws in software (a WebGL renderer matching `SwiftShader`, `WARP`, `Basic Render` or `llvmpipe`).

| Mode | When | What it checks |
|---|---|---|
| Fixtures (`DIORAMA_DATA` unset) | Every `npm run verify`, `desktop-gpu` only | Each fixture p50 stays at or under max(baseline × 1.25, baseline + floor) from `fixtures/baseline.json`: scrub step 1400–1600, scrub step across 1500, drag 1440–1560. The budgets themselves are not checked on fixtures (design 3.5). |
| Full (`DIORAMA_DATA=full`) | Before a milestone closes, after `npm run data` | The budgets on `desktop-gpu`: scrub step under 100 ms p50 and 250 ms p95 in 1400–1600, in 1800–2025 and across 1500, and a 3-second drag across 120 years settling in under 400 ms. On `mobile` the same scrub and crossing numbers are printed, not enforced. |

Run the full check from the repository root. In Git Bash:

```
npm run data
DIORAMA_DATA=full PW_PORT=4197 npx playwright test --project=desktop-gpu app/e2e/budget.spec.ts
DIORAMA_DATA=full PW_PORT=4197 npx playwright test --project=mobile app/e2e/budget.spec.ts
npm run data:fixtures
```

In PowerShell:

```
npm run data
$env:DIORAMA_DATA='full'; $env:PW_PORT='4197'; npx playwright test --project=desktop-gpu app/e2e/budget.spec.ts
npx playwright test --project=mobile app/e2e/budget.spec.ts
Remove-Item Env:DIORAMA_DATA; npm run data:fixtures
```

Remove `DIORAMA_DATA` before verify in the same PowerShell window, or every budget test fails on the fixture data.

Run `npm run data:fixtures` afterwards, because verify expects fixtures in `app/public/data/`. Playwright builds the app with whatever `app/public/data/` holds, so the full run is a production build of the full data.

How the spec measures:

- **Scrub step.** The timeline steps one year at a time (arrow key, 50-year window) at Europe, zoom 3.2. Each step that passes a documented change year changes the shown archive's filter, and the app times that change to the next `idle` (`__mapPerf.filterSamples` in `app/src/map/usePolities.ts`). Label fades are off while the date moves (`app/src/map/fades.ts`), which is the budget's "fades off". A step onto an era boundary is a crossing and is timed separately.
- **Across a boundary.** 30 steps back and forth across 1500 with the neighbour archive prefetched. Each sample is the date change to the swap frame plus the swap to the next `idle`.
- **Drag.** The mouse drags the axis 120 years forward over 3 seconds (180 moves, 16 ms apart). The time runs from the `mouseup` to the first `idle` frame that draws the borders of the final date, both read in the page.
- **Repeats.** Each budget measurement runs 3 times, each on a fresh page load. There is no warm-up step, so every run starts cold: its first steps include shader compilation and first tile parses. The result is the median of the p50s and the worst p95; for the drag, the median of 3 drags. Mobile runs once.

### Regression guard

On fixtures a p50 fails when it is above max(baseline × 1.25, baseline + floor). The floor is two 60 Hz frames (33.4 ms), or the spread of the five baseline runs when that is wider. On fixtures the p50s are small: a drag settles in about 22 ms, so 25% alone is 5 ms, under one frame, and a noisy run would fail verify. The baseline is the median of five fixture runs on `desktop-gpu` (each run itself the median of 3), measured on 2026-12-17 on main `94016da` (#191; the first baseline, of 2026-12-10, is in the history of `fixtures/baseline.json`):

| Scenario | Run 1 | Run 2 | Run 3 | Run 4 | Run 5 | Baseline (median) | Spread | Floor | Fails above |
|---|---|---|---|---|---|---|---|---|---|
| Scrub 1400–1600 | 108 | 110 | 109 | 108 | 108 | 108 ms | 2 ms | 33.4 ms | 141.4 ms |
| Across 1500 | 39 | 40 | 39 | 40 | 40 | 40 ms | 1 ms | 33.4 ms | 73.4 ms |
| Drag 1440–1560 | 49 | 67 | 26 | 31 | 27 | 31 ms | 41 ms | 41 ms | 72 ms |

Only the drag spread is wider than two frames (41 ms, runs 26 to 67), so its floor is the spread. The environment of the measurement is stored in `fixtures/baseline.json`: Playwright 1.65.2, Chromium 159.0.8154.6, Radeon 780M driver 32.0.22024.17002, Windows 11 Pro 10.0.26300, Node v25.8.1. The fixture scrub limit (141.4 ms) is above the 100 ms full-data budget, so only the full-data run catches a breach of the budget. `fixtures/baseline.json` also stores the WebGL renderer the baseline was measured on. The spec prints a mismatch next to each regression result; it does not fail on it.

Update `fixtures/baseline.json` only in a PR that explains why the numbers moved. Measure it with five fixture runs on the reference machine. A budget never changes without the owner's approval.

### Anchor run: compare against the baseline only after re-measuring the anchor

The same commit can read differently on another day. On 2026-12-17 `9c659de`, where the first baseline was recorded, read 100 ms on the scrub (80 ms recorded), 41 on across 1500 (41) and 27 on the drag (22), with the same Playwright, the same Chromium and the same renderer string. The environment added about 21 ms to the scrub and nothing to the crossing, and no version in the repository or in the browser explains it (#191).

Rule: before you call a fixture or full-data difference a regression, re-measure the anchor in the same session.

1. Check out `anchor.commit` of `fixtures/baseline.json` (`9c659de`) in a scratch worktree, run `npm run data:fixtures` there and `npx playwright test --project=desktop-gpu app/e2e/budget.spec.ts` once, with that commit's own build and spec.
2. Compare its p50s with `anchor.p50` in the file. A difference of more than 5 ms per scenario means the environment moved.
3. When it moved, subtract the anchor's shift (anchor today minus `anchor.p50`) from the measure you are judging before you compare it with the baseline or a budget. State both numbers in the PR.
4. When the shift lasts, re-measure the baseline in its own PR, as #191 did, and keep `anchor.p50` in step.

The 100 ms and 250 ms budgets do not change: they are the product target. A full-data run on a moved environment records the shift next to the result; it does not move the budget. On 2026-12-17 the environment adds about 21 ms to the fixture scrub on this PC.

### Across 1500 since the baseline (#147)

"Across 1500" stepped from 41 ms to about 62 ms with `d351643` (#56 PR 2, the event markers) and has stayed there. It did not drift. The cause is the code, not the machine. All runs are `desktop-gpu` on fixtures, each run the median of 3 page loads as `budget.spec.ts` reports it, one Playwright call per run, nothing else running, renderer "as baseline" (Radeon 780M) on every run, 2026-12-17.

| Commit | What it is | Runs (p50, ms) | Median |
|---|---|---|---|
| `dc254d8` | parent of `d351643`, before the markers | 39, 41, 42, 41 (a fifth run produced no result and is not counted) | 41 |
| `d351643` | #56 PR 2, halos, dots and titles | 64, 59, 57, 64, 62 | 62 |
| `fef133c` | main after #182 | 61, 70, 64, 61, 63 | 63 |

The runs of `dc254d8` and `d351643` ran on their own fixture builds (15 files before the markers, as then), those of `fef133c` on today's (313 files). The commits sit on the two sides of one step, and main equals the step, so the data does not explain it.

**Cause.** `EventLayer.keepOnTop` (`app/src/map/events.ts`, added in `d351643`) runs on every `styledata` event. At the era swap the polity label layers change opacity, which fires `styledata`; `keepOnTop` then calls `moveLayer` to keep the event title layer just under the polity name that is shown. The move fires a second `styledata` and a second render. A scratch probe on `d351643` (never committed) counted per swap step 5 renders, 2 `styledata` and 2 `moveLayer` calls, against 4, 1 and 1 with `keepOnTop` disabled, and the swap-to-idle time fell from 50.5 ms to about 33.7 ms (probe totals 65.3 ms against 42.9 and 47.3 ms in two runs). The other additions of `d351643` (the halo, dot and label layers, the Inter italic faces) cost the remaining few ms. The fixture build served no events at that commit, so no marker was drawn: the cost is the layer move, not the markers.

**Drag.** The drag p50 also reads higher than its 22 ms baseline, and it is noisy: main gave 57 (in a full run, which failed the limit of 55.4), 48, 48 and 40; `d351643` gave 30, 32, 33; `dc254d8` gave 27, 30, 50. This is recorded, not explained: main's fixtures carry events and the commits before it do not. It needs its own look if it fails again.

**Follow-up.** The decision on a fix or a new baseline is in #186. This section changes no baseline and no budget.

### Reference machine

| | |
|---|---|
| CPU | AMD Ryzen 9 PRO 7940HS |
| GPU | NVIDIA RTX 2000 Ada Generation Laptop GPU (driver 32.0.15.9658), plus AMD Radeon 780M integrated (driver 32.0.22024.17002) |
| OS | Windows 11 Pro, build 10.0.26300 |
| Browser | Chrome for Testing 159.0.8154.6, pinned by `@playwright/test` 1.65.2 |
| Power | AC power, Windows "Balanced" power plan |
| Node | 25.8.1 |

`desktop-gpu` runs Chromium with `--use-angle=d3d11`, and Windows picks the GPU. On this machine headless Chromium draws with the integrated Radeon 780M, not the NVIDIA GPU: the full run prints `ANGLE (AMD, AMD Radeon(TM) 780M (0x000015BF) Direct3D11 vs_5_0 ps_5_0, D3D11)` as its `WebGL renderer` line. The budgets are therefore proven on the weaker integrated GPU. Compare results only on this machine, and check that line first.

GPU budget guard runs count only on AC power. On battery, prove a change with an interleaved A/B (main, PR, main, PR) and record the battery state.

### Real-phone check (D8)

Headless `mobile` renders in software, so it is only a worst-case floor. Before M1 closes, the owner checks a real mid-range phone. Only the owner can do this step.

Over HTTPS instead of the LAN: run the steps below on a protected Vercel preview, following [`docs/DEPLOY-PREVIEW.md`](docs/DEPLOY-PREVIEW.md).

1. Run `npm run data` to build the full data, then `npm run build`.
   Before you serve on the LAN:
   - Use only a trusted private Wi-Fi, such as your home network, with the Windows network profile set to Private. Never use public or guest Wi-Fi.
   - `--host 0.0.0.0` serves the app on every network interface of the PC, not only the Wi-Fi.
   - If Windows asks to allow Node through the firewall, allow it on private networks only.
   - Stop the server as soon as the check ends, and remove any firewall rule Windows added for Node. In an administrator PowerShell, list the rules first:

     ```
     Get-NetFirewallApplicationFilter | Where-Object Program -like '*node.exe' | Get-NetFirewallRule | Format-Table DisplayName, Direction, Action, Profile
     ```

     Check that the list holds only rules added for this check, then remove them:

     ```
     Get-NetFirewallApplicationFilter | Where-Object Program -like '*node.exe' | Get-NetFirewallRule | Remove-NetFirewallRule
     ```

     The Windows Defender Firewall setting "Allow an app through firewall" does the same by hand.
2. Run `npm run preview -w app -- --host 0.0.0.0 --port 4300` and leave it running.
3. Find the PC's address with `ipconfig` (the IPv4 address of the Wi-Fi adapter, for example `192.168.1.20`).
4. Connect the phone to the same Wi-Fi and open `http://<PC address>:4300/#t=1450&s=200`.
5. Drag the timeline with a finger from 1450 to 1550 and back, slowly and then fast.
6. Open `http://<PC address>:4300/#t=1800&s=200` and drag from 1800 to 2025.
7. Tap a polity to select it, then scrub again with the panel open.
8. Report the phone model and browser, and one answer: smooth, acceptable, or not smooth. Note any frozen frame, blank map or tab reload.
9. Stop the server with Ctrl+C, remove any firewall rule it added, then run `npm run data:fixtures`.

