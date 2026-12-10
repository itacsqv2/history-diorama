# Testing protocol

DIORAMA has no hosted CI and no `/test` skill. This file is the protocol both refer to (see `AGENTS.md`, "Local verification instead of CI").

## The gate

```
npm run verify
```

Run it from the repository root with Node 24 (`.nvmrc`; Node 25 also works locally). It runs, in order, and stops at the first failure:

1. `npm run lint`: `oxlint --deny-warnings` on `app/`, `packages/` and `scripts/`. It forbids literal UI text in JSX and JS `Date` in `packages/time` (INV-2).
2. `npm run typecheck`: `tsc -b` over every workspace.
3. `npm run data:fixtures`: the data build (`python -m pipeline.build --fixtures`) on the committed fixtures in `fixtures/raw/`, offline. It checks every fixture against `fixtures/raw/fixtures.lock.json` and writes `app/public/data/` (gitignored), which the later steps test and build.
4. `npm run test`: `vitest run` on `packages/*/src/**/*.test.ts`, `app/src/**/*.test.ts(x)` and `app/test/**/*.test.ts` (repository config such as `vercel.json`). Shared time fixtures live in `packages/time/fixtures/*.json`; shared schema fixtures live in `packages/schema/fixtures/`. The Python pipeline reads the same files. `app/test/polities-changes.test.ts` reads `app/public/data/polities.changes.json`, so it needs `npm run data:fixtures` first; verify runs that in step 3. A Vitest test fails if `packages/schema/json/` is stale: run `npm run schema:emit` after editing `packages/schema/src/schemas.ts`.
5. `npm run test:py`: `python -m pytest pipeline/tests` with the repository's `.venv` (see "Python" below). It fails, never skips, when the venv, the pinned Python version or a dependency is missing.
6. `npm run e2e`: `playwright test` on `app/e2e`, on the `desktop`, `mobile` and `desktop-gpu` projects. Chromium runs with `--host-resolver-rules` that fail every host name except localhost, so no browser test can reach the network (`app/e2e/offline.spec.ts`). Run `npm run data:fixtures` before running `npm run e2e` on its own. It builds the app and serves it with `vite preview` on port 4173, or on `PW_PORT` when set. A second server, `scripts/serve-static.mjs`, serves the same build with the `vercel.json` headers and byte ranges on `PW_PORT + 10` (4183) for `app/e2e/headers.spec.ts`; test fixtures under `app/e2e/fixtures/` are mounted at `/data/test/` and never enter the build.
7. `npm run build`: the production build of `app/`, which also writes `third-party-licenses.txt` and fails on a disallowed or missing third-party licence (`scripts/third-party-licences.mjs`, design 3.4), then `scripts/check-initial-js.mjs`, which fails when the JS that `index.html` loads up front is over 450 KB gzipped (design 3.9) and prints its size. MapLibre is a lazy chunk and does not count.

## Python

The pipeline and its tests use Python 3.14, pinned in `.python-version`. Python dependencies are pinned in `pipeline/requirements.txt`.

Set up the virtual environment once, from the repository root:

```
python -m venv .venv
.venv/Scripts/python -m pip install -r pipeline/requirements.txt   # Windows
.venv/bin/python -m pip install -r pipeline/requirements.txt       # macOS, Linux
```

`npm run test:py` and the `data*` scripts run Python through `scripts/python.mjs`. It uses `.venv`, or the interpreter in `DIORAMA_PYTHON` when set. Before running anything it checks that the interpreter starts, is version 3.14, imports every pinned dependency, finds every installed version equal to its pin in `pipeline/requirements.txt` (`pipeline/pins.py`), and that GDAL (bundled with pyogrio) has a writable PMTiles driver. If any check fails, it prints the setup steps above and exits 1, so `verify` stops. A Vitest test (`packages/schema/src/schema.test.ts`) proves the missing-interpreter case fails.

Every Python test runs offline: `pipeline/tests/conftest.py` installs `pipeline/offline.py`, which makes DNS lookups and connects to any non-loopback host raise. Download and API tests use a server on 127.0.0.1 (`pipeline/tests/loopback.py`).

## Data

| Command | Network | What it does |
|---|---|---|
| `npm run data:refresh` | Cliopatria, Natural Earth and Wikidata only | Fetches every source into `data/cache/refresh-<date>/`, Wikidata events, places and people included (design 3.5), packs `diorama-raw-<date>.tar.zst`, writes `data/sources.lock.json` last, and prints the request counts and the `gh release create` command. It stops before the lock at 6,000 query-service requests, 15,000 API requests or a 1.9 GB archive. The full fetch takes hours: run it in the background and continue a stopped run with `-- --resume --date <same date>`. `-- --publish` runs the release command and checks the uploaded bytes. Only a person, or an agent with explicit approval, publishes. |
| `npm run data` | The locked release asset only | Downloads the snapshot into `data/cache/`, checks its sha256, extracts it into `data/raw/<id>/` checking every member against the lock, then builds offline into `app/public/data/`. |
| `npm run data:fixtures` | None | Builds from `fixtures/raw/` offline. Part of verify. |
| `python -m pipeline.fetch.cut_fixtures` | The locked release asset, or none with `--archive <file>` | Cuts `fixtures/raw/` from the locked snapshot and writes `fixtures/raw/fixtures.lock.json`. `--events N` sets the event sample (default 3,000, acceptance-criteria items included). Fails if the fixtures reach 8,000,000 bytes (decision B2), lists the largest files and keeps the old fixtures; lower `--events` to fit. |

Wikidata etiquette: one request at a time, 1 s apart, `maxlag=5` on the API, `Retry-After` honoured on 429, 503 and maxlag, five tries at most. A query the query service times out on is split, never retried as is. The User-Agent names the public repository, never a person.

Rerun the `pip install` line after `pipeline/requirements.txt` changes.

`spike/` is outside the workspace and outside the gate. Its own `npm run verify` in `spike/app` still works for reference.

A PR is mergeable only with a green run on its head commit. Paste the summary lines (test counts, perf line, bundle size) and the commit SHA into the PR.

## What each layer proves

| Layer | Proves | Lives in |
|---|---|---|
| Engine unit tests | Interval rules, precision, antimeridian, progressive disclosure, density limit, region balance, dedupe, cache, independence of space and time | `packages/engine/**/*.test.ts` |
| Schema contract | Records, IDs and text rules agree between TypeScript and Python: both validators give the same error kinds on the shared fixtures | `packages/schema/src/schema.test.ts`, `pipeline/tests/test_schema.py`, `packages/schema/fixtures/` |
| Pipeline contract tests | Every published record matches the schema; licences present; no page-view input to relevance; the balance report exists | `pipeline/tests/` (run through Vitest on fixture output, and `pytest` for Python units) |
| Journey (Playwright) | `PRODUCT.md` primary journey end to end, with screenshots of every step in `test-results/shots/` | `app/e2e/journey.spec.ts` |
| Perf (Playwright, `desktop-gpu`) | The budgets in `docs/diorama/design.md` section 3.9 | `app/e2e/perf.spec.ts` |
| Visual review | Art direction, no-data rendering, legibility | Screenshots attached to the PR, reviewed by `/review` and the human |

## Writing tests

- Test behaviour a reader or caller can observe, or a documented contract. Each test cites the `AC-n` or `INV-n` it proves in its name or a comment.
- Engine tests use small hand-written fixtures with real coordinates. Never use random data without a fixed seed.
- Browser tests drive the app through its controls and through `window.__map` (read-only queries and camera moves). They never reach into React state. `app/e2e/map-helpers.ts` holds the shared waits (`mapIdle`, `politiesAt`) and reads the raw Cliopatria fixture for AC-4.
- `app/e2e/journey.spec.ts` also records the design 3.9 map metrics on `desktop-gpu` (scrub step with the app's own fade handling, drag, first map, critical data) as `[perf ...]` lines. They are information only until the perf task (#17) sets the budgets.
- A bug fix starts with a failing test.

## Notes on the environment

- Headless Chromium renders WebGL through SwiftShader (software), so frame-time numbers from the `desktop` and `mobile` projects are a pessimistic floor. The `desktop-gpu` project uses ANGLE/D3D11 with the real GPU and is the one budgets are enforced on.
- `verify` runs on committed fixtures: a small real subset of the locked data snapshot covering the primary journey. It needs no network and no `npm run data` (design 3.5). A full `npm run data` build on the current snapshot runs before each milestone closes.
- Budgets are compared only on the reference machine. Record it here when the first budget test lands: CPU, GPU, OS, browser version.
