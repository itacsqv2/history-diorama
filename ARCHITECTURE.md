# DIORAMA architecture

## Executive summary

DIORAMA is a static web map with time as a fourth dimension. A Python pipeline turns locked, licensed source snapshots into published data files. A React app reads those files in the browser and draws them with MapLibre. Nothing runs on a server except one Cloudflare Pages Function that reads the data files from a private R2 bucket.

The source of truth for data is the locked raw snapshot: a GitHub release `data-<version>` named by `data/sources.lock.json`, plus small committed snapshots under `data/` (cosmos, flows, roads, review). The build is offline and deterministic. The source of truth for which data the site serves is `DATA_VERSION` in `wrangler.toml`.

The most important rule: **nothing is invented.** Every border, point, date, image and journey step traces to a source record with a licence. The pipeline fails the build rather than publish a record it cannot trace (`pipeline/publish/guard.py`, `pipeline/publish/journeys.py`, the licence rules in `pipeline/events/photos.py` and `pipeline/dress/licence.py`).

The product is described in [`PRODUCT.md`](PRODUCT.md). The design history and the reasons behind each choice are in [`docs/diorama/design.md`](docs/diorama/design.md), which is the proposed design, not this document.

### System architecture

```
 reader's browser
   |  https://diorama.chscq.info  (also diorama-7qy.pages.dev)
   v
 Cloudflare Pages, project "diorama"
   |-- static files: app/dist (HTML, JS, CSS, fonts), headers from app/public/_headers
   |-- /data/*  -> Pages Function functions/data/[[path]].ts
                     |  binding DATA, jurisdiction "eu"
                     v
                  R2 bucket diorama-bucket (private)
                     index/<DATA_VERSION>/<00..ff>.json  which object holds each path
                     v/<version>/<path>          the files that were new or changed in that version
                     manifests/<version>.json    size, sha256 and key of every file
                     manifests/index.json        every published version, retired ones included
                     guide/<GUIDE_VERSION>/<file> the video guide, outside every version

 owner's machine (not part of the runtime)
   npm run data:refresh  -> raw snapshot -> GitHub release data-<version>
   npm run data          -> app/public/data (full build, offline)
   node scripts/publish-data-r2.mjs --version <v>  -> R2
```

Pages builds and deploys `main` on every push. The Pages build runs `npm run build` only. It has no Python and no full data: `app/public/data` is gitignored and lives in R2.

A Vercel deployment (`https://diorama-theta.vercel.app`) holds an older build with data 2026-12-19. The owner paused its project on 2026-12-23: it answers 503 `DEPLOYMENT_PAUSED` until someone resumes it in Vercel, under Settings, General. It is not part of this architecture. See "Verification".

### Dependency hierarchy

```
 app  ->  packages/engine  ->  packages/schema
   \            \----------->  packages/time
    \------------------------>  packages/schema, packages/time

 pipeline (Python)  reads  packages/schema/json (emitted schemas) and packages/time/fixtures
 functions/         depends on nothing in the workspace
```

Dependencies point down only. `packages/time` depends on nothing. `packages/schema` holds the record shapes and emits JSON Schemas (`npm run schema:emit`) that the Python pipeline validates against, so TypeScript and Python agree on every record. `packages/engine` never imports the app. The app never imports the pipeline: it reads only the published files.

## Data pipeline

The pipeline lives in `pipeline/` and runs through `scripts/python.mjs`, which checks the venv, Python 3.14 and every pin before it starts.

1. **Refresh** (`npm run data:refresh`, `pipeline/fetch/refresh.py`). Fetches every source into `data/cache/refresh-<label>/`, packs `diorama-raw-<label>.tar.zst` and writes `data/sources.lock.json` last. It stops before the lock at 6,000 query-service requests, 15,000 API requests or a 1.9 GB archive. `--suffix` (up to 4 lowercase letters or digits) names a second snapshot of the same day (`--suffix b` gives `2026-12-22b`); the suffix names the snapshot only, and every `retrieved` date stays the real date. `--publish` creates the release. Only a person, or an agent with explicit approval, publishes. The OpenStreetMap extract of Milan comes from a Protomaps daily build through go-pmtiles, a binary pinned by sha256 that only the refresh runs (`pipeline/fetch/osm.py`; `--osm-build` names the build).
2. **Build** (`npm run data`, `pipeline/build.py --snapshot`). Downloads the release asset, checks its sha256 and every member against the lock, then builds with the network blocked (`pipeline/offline.py`). `npm run data:fixtures` builds the same way from `fixtures/raw/`, and verify runs it.
3. **Guard.** Before the output folder is swapped in, `pipeline/publish/guard.py` checks the whole temporary folder: the contracts of every file, the decision B6 byte scan, label glyphs, and the size caps in `pipeline/publish/budget.py`. A failure exits 1 and keeps the previous output. The border tiles are checked earlier, when they are written: `check_tiles` in `pipeline/polities/era.py` stops the build when a tile lacks a polity that covers more than 0.1% of it (#390).
4. **Probes.** `pipeline/publish/probes.py` runs the engine in Node (`scripts/probe-views.ts`) on 89 fixed views and fails the build if a Meanwhile list breaks the region cap. Node 24 or 25 is therefore a build dependency.

The clothing harvest is a separate command (`npm run data:dress`, `pipeline/dress/harvest.py`). It writes `data/dress-out/dress/`, which the full build requires unless it runs with `--no-dress`.

### Published data

The build writes `app/public/data/`. Each folder has a schema in `packages/schema` and a guard in the pipeline.

| Path | Holds | Source |
|---|---|---|
| `polities/`, `polities.changes.json` | Era PMTiles archives of historical borders, label points, change years | Cliopatria |
| `basemap/` | Land, lakes, rivers; a light `land.lo.geojson` preview first | Natural Earth |
| `events/` | Event chunks, index, `density.json`, `density-regions.json` (region bands), `region-links.json` (pins and arcs) | Wikidata, NOAA |
| `details/` | 256 detail shards of events, places, people, polities; image credits | Wikidata, Commons |
| `places.pmtiles` | Places from zoom 11 | Wikidata |
| `search/` | 28 search buckets | Published records |
| `regions.json` | Macro-region grid | Natural Earth admin-0 |
| `media/` | Commons images: 320 px and 960 px WebP, up to 4 per item: up to 3 P18 photos, then one coat of arms and one locator map, person portraits (P18) | Wikimedia Commons |
| `cosmos/`, `geologic-scale.json`, `paleo/`, `pbdb/`, `life/` | Deep time: cosmology, time scale, 126 paleogeography slices, fossil counts, first appearances and extinctions | Planck 2018, Hubble, Macrostrat, ICS, GPlates models, PBDB, Wikidata |
| `flows/flows.json` | Voyages, monastic foundations and Dutch East India voyages | Wikidata expeditions, mother houses and harbours; Dutch-Asiatic Shipping; GLOBALISE places |
| `osm/` | The modern reference of Milan, copied unchanged from the snapshot, and its ODbL notice, which the build writes; only in a build whose lock has the extract | OpenStreetMap (ODbL 1.0) via Protomaps |
| `roads/roads.json` | Roman roads, 14,438 sections | Itiner-e |
| `journeys/` | Guided journeys and their index | `journeys/*.json` in the repository |
| `dress/` | "How people dressed": shards per region and era, images in `dress/img/` | The Met and Cleveland Museum of Art open access, CC0 only |
| `sources.json`, `redirects.json` | Every source record and licence; Wikidata redirects | |

Person portraits follow a privacy rule (#291): a person is a candidate only with at least 20 sitelinks (`PERSON_MIN_SITELINKS`) and a death at least 25 years before the snapshot (`pipeline/fetch/commons.py`).

## Serving the data

A reader's request for `/data/<path>` takes this path:

1. Pages matches `app/public/_routes.json` (`include: ["/data/*"]`). Every other path is a static file, and one that does not exist gets `app/public/404.html` with status 404 (#354).
2. `functions/data/[[path]].ts` calls `functions/_lib/data.ts`. It allows GET, HEAD and OPTIONS only.
3. The Function rejects a path that leaves the data folder (`..`, an encoded slash, a backslash, a control character, an empty key, a key over 1,024 bytes) with 400. It rejects a cross-site read (`Sec-Fetch-Site: cross-site`, or a foreign `Origin`) with 403. A request with neither header is allowed.
4. It looks in the edge cache (`caches.default`). The cache key includes `DATA_VERSION`, so a version switch never serves an old copy.
5. On a miss it finds the R2 key of the path in the index of `DATA_VERSION` and reads that object, or `guide/<path>` for a path under `/data/guide/` (the video guide, see "The app"). The index is 256 small files, and a hash of the path picks one (`functions/_lib/dataIndex.ts`). The Function keeps the index files it read in memory and in the edge cache. A path that the index does not list gets 404. A missing index file gets 502, because the version is not published. The Function then serves one byte range (206), or 416 past the end, and evaluates `If-Match`, `If-None-Match` and the date preconditions through R2. A ranged miss warms the cache with the whole object afterwards (not `.geojson` or `.webp`), for objects up to 64 MiB (`WARM_LIMIT_BYTES`).
6. It sets the security headers itself, because Pages does not apply `_headers` to a Function's response. `functions/_lib/data.test.ts` fails if they drift from `vercel.json`.

Cache rules: `.pmtiles` 24 hours, JSON 5 minutes, `.geojson` and `.webp` revalidate on every read. Files under `guide/` are immutable for a year and warm the edge cache, since a new recording gets a new folder.

The bucket has no public URL. The binding is its only reader, so every read is a Function request and the Workers Free daily cap bounds them; over the cap the Function fails closed and nothing is billed. See [`docs/COSTS.md`](docs/COSTS.md).

### Data versions

A data version is an index and a manifest in R2. They name the object of every file, which may be in the folder of an older version when the bytes are the same (#306). The version name is the snapshot label, a date with an optional suffix (`2026-12-22b`). When only the committed inputs (`data/flows/`, `data/roads/`, `data/cosmos/`, `journeys/`) or the pipeline code change, a version reuses the lock and takes the next letter (`2026-12-26b` after `2026-12-26`). Names must sort in publish order.

1. `node scripts/publish-data-r2.mjs --version <v>` refuses fixture data, compares size and sha256 with the kept versions, and uploads only new and changed files with `wrangler r2 bulk put` in batches of 500, at most 1,000 PUTs per 5 minutes. A failed batch waits 5 minutes and is tried again, up to 4 tries in all. A progress file lets a rerun skip what went up. The 256 index files follow, and the manifest goes up last, so a version without one is incomplete.
2. `--verify <url>` checks a serving site: a HEAD for every file against the manifest size, then size and sha256 of 20 downloads.
3. A pull request sets `DATA_VERSION` under both `[env.production.vars]` and `[env.preview.vars]` in `wrangler.toml`. Pages deploys on merge. A rollback reverts that PR.

`functions/_lib/config.test.ts` fails if either environment reads the local value `test` or loses the R2 binding, and checks the version name pattern. The full runbook is [`docs/DEPLOY-CLOUDFLARE.md`](docs/DEPLOY-CLOUDFLARE.md).

## The app

The app is a Vite build of React and TypeScript in `app/src`. It starts from `main.tsx` and `App.tsx`; `shell/Shell.tsx` lays out the top bar, the map, the timeline and the context panel.

- **View state lives in the URL hash** (`state/hash.ts`, `state/view.ts`, `timeline/url.ts`): date `t`, window `s`, camera, selection `sel`, layers `l`, compare mode's right camera `cmp`, language `lang`, journey `j=<id>.<step>`. A link restores the view. Panel width and expansion are UI state and never enter the hash.
- **Map** (`map/`). MapLibre GL with PMTiles, loaded as a lazy chunk. `map/renderers.ts` picks the renderer for the date: cosmological view, schematic sea, paleogeography, prehistory or political borders. Layers in `state/layers.ts`: borders, events, places, reference, life (fossils), flows (voyages and monastic foundations) and roads. Life, flows and roads are off by default.
- **Two maps** (`map/MapPanes.tsx`, #158). Compare mode mounts a second MapLibre map in the map chunk. The left map owns the engine worker and lends its client to the right one, and both share one date. `map/panes.ts` says which map does what the page needs once.
- **Engine** (`packages/engine`, run in `data/engine.worker.ts`). Answers time and area queries: ranking, the density grid, the 14-marker limit, and the Here and Meanwhile lists. A second worker serves search (`search/search.worker.ts`).
- **Timeline** (`timeline/`). The detail axis, the density strip, the geologic bar, and `TimelineMarks.tsx`, which draws the marks that an overlay pins on the axis (`data/timelineMarks.ts`). A guided journey pins its step years there.
- **Context panel** (`panels/`). Event, place, polity, person, voyage and road details; the photo gallery and lightbox (`panels/Photo.tsx`); "How people dressed" (`panels/dress/`); the Here and Meanwhile lists with region bands, pins and arcs (`panels/lists/`). On a desktop the panel is `clamp(380px, 28vw, 440px)` wide and the map narrows beside it (`--panel-w` in `styles.css`). The Expand button widens it to `min(760px, 55vw)` as an overlay; the map keeps its size underneath. The button shows on a phone and on a desktop at least 1000 px wide (`EXPAND_QUERY` in `shell/panelState.ts`). On a phone it raises the bottom sheet to the top bar.
- **Guided journeys** (`journey/`). A curator writes `journeys/<id>.json` (`Journey` in `packages/schema`: at most 12 steps, notes of at most 140 characters per language, every note cited). The build checks that every selected event, polity and cite is published and that each step's date fits its event (`pipeline/publish/journeys.py`). In the app, `journey/machine.ts` holds the step and Play state, `journey/file.ts` guards the file shape, `journey/certainty.ts` computes the card's badges from the records, never from curator text, and `journey/drift.ts` decides when "Back to step" shows. The Journeys menu reads `journeys/index.json` only when opened.
- **Video guide** (`guide/`). A Guide button in the top bar (on a phone, an entry in the Layers menu) opens a modal `<dialog>` with a `<video>` and captions in both languages, the interface language on. The dialog is a lazy chunk behind an error boundary with Retry (`GuideHost.tsx`, `panels/lazyPanel.ts`). The media are not in the Pages build: they sit in R2 under `guide/<GUIDE_VERSION>/` (`guide/guide.ts`), outside every data version, because the video shows the app and changes with it, not with the data. A new recording (`npm run guide:record`) goes to a new folder, and a PR moves `GUIDE_VERSION`. A first-visit hint under the top bar remembers its dismissal in `localStorage` (`diorama.guide.hint`), the only thing the app stores in the browser. `?guide` in the address opens the guide on load and is then dropped.
- **Deep time and life** (`cosmos/`, `life/`). The first-known-fossil card, extinction ticks on the timeline, and one map point per group at its oldest occurrence, moved by the build to the slice on screen (`life/mapPoints.ts`).

Untrusted text from sources renders as React text through `panels/SourceText.tsx`; `react/no-danger` makes `dangerouslySetInnerHTML` a lint error. The CSP allows no other origin: only `'self'`, plus `data:` images and inline styles.

## Hard limits

| Limit | Value | Enforced by |
|---|---|---|
| Initial JS (gzip) | 450 KB | `scripts/check-initial-js.mjs`, in `npm run build` |
| Pages files | 20,000 files, 25 MiB per file | `scripts/check-deploy-size.mjs` with `scripts/deploy-budget.json` |
| App outside `data/` | 3.7 MB (`appReserve`) | same |
| One R2 version | 3 GB, warning above 1 GB | same |
| R2 bucket, all versions | 3 GB | `STORAGE_CAP` in `scripts/publish-data-r2.mjs` |
| Versions kept | 3 newest; older ones get printed delete commands, never run | `KEEP_VERSIONS` in the same script |
| Data outside `media/`, `roads/`, `osm/`, `dress/img/` | 91.3 MB (95 MB deploy cap less the app reserve) | `TOTAL_CAP` in `pipeline/publish/budget.py` |
| Events plus details | at most 35 MB | `EVENTS_CAP`, same file |
| `media/` | 1.5 GB | `MEDIA_CAP` in `pipeline/events/photos.py` |
| `roads/`, `osm/` | 5 MB each | `ROADS_CAP`, `OSM_CAP` in `pipeline/publish/budget.py` |
| `dress/` JSON, `dress/img/` | 1 MB, 200 MB | `DRESS_JSON_CAP`, `DRESS_IMAGE_CAP`, same file |
| `paleo/`, `pbdb/`, `life/`, `flows/`, `journeys/` | 10.2 MB, 1.5 MB, 150 KB, 150 KB, 100 KB | same file |
| Markers in one view | 14 | `packages/engine` |

The 91.3 MB and 35 MB caps come from the time the whole site fit one Vercel upload. They now act as page budgets: the data is served from R2.

## Source map

| Concept | Authoritative files |
|---|---|
| Record shapes and IDs | `packages/schema/src/schemas.ts`, emitted to `packages/schema/json/` |
| Time model | `packages/time/src/` |
| Data lock | `data/sources.lock.json`, `fixtures/raw/fixtures.lock.json` |
| Build and caps | `pipeline/build.py`, `pipeline/publish/budget.py`, `pipeline/publish/guard.py` |
| Data serving | `functions/_lib/data.ts`, `app/public/_routes.json`, `wrangler.toml` |
| Publishing a version | `scripts/publish-data-r2.mjs` |
| Static headers | `app/public/_headers` (Pages), `vercel.json` (the paused Vercel deployment and the tests' reference) |
| View state | `app/src/state/` |
| Era renderers | `app/src/map/renderers.ts` |
| Journeys | `journeys/`, `pipeline/publish/journeys.py`, `app/src/journey/` |

## Verification

- `npm run verify` runs lint, typecheck, the fixture build, Vitest, pytest, Playwright and the production build. [`TESTING.md`](TESTING.md) maps each claim to its tests.
- `functions/_lib/data.test.ts` covers the Function's ranges, preconditions, rejections, cache keys and headers. `functions/_lib/config.test.ts` covers `wrangler.toml`.
- `scripts/publish-data-r2.test.ts` covers the publish plan, pacing, resume and verify. `scripts/check-deploy-size.test.ts` covers the size limits.
- `pipeline/tests/test_determinism.py` proves two builds of the same input give the same bytes.
- Gap: the real R2 in the EU jurisdiction and the real Pages edge cache are proven only by `--verify` runs against a deployment, not by an automated test.
- Gap: the paused Vercel deployment holds data 2026-12-19, so it is not a working fallback. `scripts/deploy-vercel.ps1` leaves out `roads/` only, so its 95 MB check counts `media/`, `dress/img/` and `osm/`, and a build of current data does not fit it.
