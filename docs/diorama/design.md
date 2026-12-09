# DIORAMA: spatiotemporal map, product design

> **Status:** Proposed for review

Requirements are defined in [`PRODUCT.md`](../../PRODUCT.md) (`PRD-*` IDs). Evidence for every number below comes from the M0 spike on branch `spike/m0-feasibility` (`spike/`) and the M0 research notes in [`docs/research/`](../research/).

## 1. Requirements: what and why

Curious readers, students and teachers want to see history the way they see a place on Google Earth: move anywhere, at any date, and understand what was there, what changed, and what happened elsewhere at the same moment. Today they get either one static map per date with every border drawn as certain, or a timeline with no geography.

DIORAMA must deliver:

- A full-screen map and an always-visible timeline as the two primary controls (`PRD-NAV-*`).
- Two independent zooms: map zoom changes geographic detail, timeline zoom changes temporal detail (`PRD-NAV-02/03`, `PRD-EVT-02/03`).
- Borders and events from real, licensed data, with sources, date precision and uncertainty always reachable (`PRD-GEO-*`, `PRD-TRU-*`).
- "What is happening here" and "Meanwhile, around the world" at every date, balanced across regions and domains (`PRD-MWA-*`).
- One timeline from the Big Bang to today, with a renderer that fits each era (`PRD-DTM-*`).
- A static site, cheap to run, no runtime backend, LLM or paid API (`PRD-PLT-*`).

Out of scope is listed in `PRODUCT.md`. In particular: no interpolated border shapes, no user accounts, no runtime AI.

## 2. User experience

**Opening.** The reader lands on a globe at 1500 CE with a 200-year timeline window. Polities of 1500 are coloured in muted print tones with soft reconstructed edges. Land with no polity in the source is stippled paper, labelled in the legend as "no polity recorded in the sources", never as empty land. A handful of the world's most relevant events of 1490 to 1510 appear as dots with italic labels. The right-hand panel lists "What is happening here" and "Meanwhile, around the world". On a phone the panel is a bottom sheet with three heights and the timeline stays visible.

**Timeline.** The bottom bar has three parts:

1. The current date in large serif type. Clicking it accepts typed dates: `1500`, `44 BCE`, `66 Ma`, `4.5 Ga`.
2. An overview strip covering 13.8 billion years on a log scale, with era bands (Cosmos, Precambrian, Paleozoic and Mesozoic, Cenozoic, Prehistory, History). A bracket marks the visible window. Clicking a band jumps there.
3. A linear detail axis centred on a fixed needle. Dragging moves time. The wheel, pinch, or `+`/`-` changes the window from billions of years down to two days. The window width sets the temporal resolution label ("viewing decades"). A shaded band around the needle shows the focus window, the slice of time whose events are on the map (1/20 of the window). Under the axis, a density strip shows where events are, and small red ticks show years in which a border changes in the data.

Play advances the needle at 1/12 of the window per second. Arrow keys step, space plays, and the axis is a focusable slider with a readable value.

**Independence (INV-1).** Panning or zooming the map never changes the date, the window or the resolution. Moving or zooming the timeline never moves the map. The only actions that move the map are ones whose purpose is to go somewhere: picking a "Meanwhile" event, a search result or a compared area. They keep the date. A search result for an event or place moves the map to it and sets the date to the item's date, because the reader asked for that item.

**Zooming in.** As the map zooms from world to continent to region to city, more events appear, chosen by relevance, with at most one marker per screen cell (about 128 px). A marker hiding others shows a halo sized by the hidden count. Polity labels go from large states to small ones. Zooming the timeline in shows finer events. Items dated only to a century show only on windows of 200 years or more, so a "15th century" item does not pretend to be a 1495 event.

**Selecting.** Clicking an event or place opens its detail at the top of the panel:

- title, short description, domain and region;
- "When", written at the source's precision with a note such as "dated only to the decade", and a Julian calendar note for early day-level dates;
- "Where";
- "Sources", each with a link;
- "At this place", listing other dated items at the same location, such as The Last Supper under Santa Maria delle Grazie.

Clicking a polity outlines it, and the panel shows its name, the years this shape is valid, its source with licence, and its Wikidata link.

**Meanwhile and compare.** The "Meanwhile" list covers the same focus window outside the visible area. It picks events round-robin across world regions by rank, so no region fills it. Clicking an item flies there and keeps the date. Compare mode (M3) splits the screen into two or more synchronised maps that share one timeline.

**Deep time.** Before 4.54 billion years ago there is no map at all: a dark cosmological view states the age of the universe, says that Earth has not formed yet, and cites its sources. In geological time, modern geography is hidden. The reader sees reconstructed coastlines for the nearest available time slice, with the slice age and model named on screen; where no reconstruction exists, a note says so. From 3 million years ago to 3400 BCE, modern coastlines are shown for orientation with a note that no political borders exist in the sources.

**Empty, failed and limited states.**

- Empty: an empty panel says "No recorded events in this window. That is a gap in the data, not proof that nothing happened."
- Data load failure: if a data chunk fails to load, the map keeps the last good data. A small notice "Some data could not be loaded. Retry" offers a retry. Nothing is drawn from stale chunks of another period.
- No WebGL2: a static page explains the requirement and lists the datasets.
- Shared URLs: a URL restores date, window, centre, zoom, projection, layers and selection. Invalid values fall back to defaults field by field.

## 3. Technical design and choices

### 3.1 Stack

| Choice | Version | Reason | Main cost |
|---|---|---|---|
| React + TypeScript + Vite | React 19.3, TS 7.0, Vite 8.4 | Standard, fast build, typed contracts shared by app and engine | TS 7 is new; some lint plugins still need the TS 5 API, so lint uses oxlint |
| MapLibre GL JS | 6.21 | Open source; globe and flat projections; vector tiles; no API key | Requires WebGL2. ESM build needs `setWorkerUrl` (spike issue) |
| PMTiles (protomaps) | 4.5 | One static file per layer, HTTP range reads, any static host | Host must not recompress or ignore range requests |
| Flatbush | 4.9 | Static spatial index, tiny, fast | Rebuilt per data chunk |
| d3-scale, d3-zoom (not all of d3) | 4.0, 3.0 | Timeline scales and gestures | None significant |
| Vitest, Playwright | 5.1, 1.65 | Engine tests; real-browser journey and screenshots | Headless WebGL uses SwiftShader; perf gates use the GPU project |
| Python 3.14 + pyogrio (bundled GDAL 3.12) + shapely | pinned in `pipeline/requirements.txt` | Reads every source format and writes PMTiles on Windows without tippecanoe, WSL or Docker (spike-verified) | GDAL's MVT writer simplifies less finely than tippecanoe |
| Node | 24 LTS pinned in `.nvmrc`; Node 25 tolerated locally | Vitest supports up to 24 | |

There is no backend and no database at runtime. PostGIS is not used: the largest source (Cliopatria, 13,246 rows, 177 MB) processes in minutes with pyogrio. Planetiler is the fallback if GDAL tiling quality proves insufficient.

### 3.2 Time model (INV-2)

Every instant is one float64 **astronomical decimal year**: 1 CE = 1, 1 BCE = 0, 100 BCE = -99. Deep time uses the same number anchored on `PRESENT = 2000`, so 66 Ma is `2000 - 66e6`. This keeps under one day of resolution at historic magnitudes and about one year at the Big Bang. JavaScript `Date` is not used anywhere in the engine or data.

Every dated item stores `interval [start, end)` plus `precision` (`day|month|year|decade|century|millennium|ka|Ma|Ga`) and optional `uncertainty [earliest, latest]`. Coarse precisions cover their whole bucket. Wikidata writes the 15th century as either 1401 or 1500; both map to `[1401, 1501)` (spike: `normalize_events.py`).

Calendars: Wikidata gives a calendar model per date. Day- and month-precision dates before 1582 that are marked Julian are converted to proleptic Gregorian at build time, and the original is kept for display. Cross-source matching tolerates ±10 days before 1582. The spike measured a 4 to 9 day offset between Wikidata and NOAA dates.

Code: `spike/app/src/engine/time.ts` becomes `packages/engine/src/time.ts`.

### 3.3 Data model

These entities are TypeScript types and JSON Schemas in `packages/schema`. The pipeline validates every record against them, and the app imports the same types.

- `HistoricalEvent`: `id` (stable, source-prefixed: `wd:Q128910`, `noaa-eq:644`), `title`, `description`, `interval`, `precision`, `uncertainty?`, `calendar?`, `geometry` (point or area ref), `placeId?`, `entityIds[]`, `personIds[]`, `domain`, `subdomain?`, `region`, `relevance {global, regional, local}`, `minZoom`, `relatedIds[]`, `sources[]`, `mediaIds[]`, `verification` (`unreviewed|machine-checked|reviewed|disputed`).
- `HistoricalEntity`: polity or culture. `id` (Wikidata QID when present, else `cliopatria:<row>`), names, `interval`, `type`, `parentIds`, `memberIds`, `sources`.
- `TemporalGeometry`: `id`, `entityId`, `validity [start, end)`, `status` (`administered|claimed|contested|approximate|unknown`), `resolution` (source scale), `provenance` (dataset, version, row), `license`.
- `HistoricalPlace`: `id`, names, point, `interval` of existence, `placeType`.
- `HistoricalPerson`: `id`, names, birth and death (dated items with precision), places.
- `KnowledgeDomain`: the fixed list of domains and subdomains used for balance.
- `Source`: `id`, title, URL, licence (SPDX), attribution text, retrieved date, dataset version.
- `MediaAsset`: file, thumbnail path, licence, author, attribution, source page.
- `HistoricalRelationship`: `fromId`, `toId`, `type` (`located-at`, `created-by`, `participant`, `successor-of`, `part-of`), `interval?`.

**Border status.** Cliopatria has no certainty field. Its geometries ship with status `approximate` and are drawn with soft edges. This status is true of every reconstruction. `administered`, `claimed` and `contested` are set only when a source states them, for example OpenHistoricalMap `disputed` or `indefinite` tags (M4), or a curated override file with a cited source. `unknown` areas are never drawn as empty land (INV-3).

### 3.4 Sources and licences

| Use | Source | Licence | Decision |
|---|---|---|---|
| Polities 3400 BCE to 2024 | Cliopatria (Seshat) v0.2.2 | CC BY 4.0 | Primary. Aggregate rows such as "(Holy Roman Empire)" are drawn as dashed outlines only |
| Polity geometry alternative | Aligned Cliopatria v1.2 | CC BY 4.0 per README, hosting terms unconfirmed | Not used until its terms are confirmed; it drops the parent and union hierarchy |
| Modern-era check | CShapes 2.0 | CC BY-NC-SA 4.0 | Validation only, never shipped |
| Prehistoric culture ranges | historical-basemaps | GPL-3.0, author suggests CC BY-NC | Excluded |
| Later enrichment, certainty tags | OpenHistoricalMap | CC0 (mostly) | M4 spike; Cloudflare blocked automated access from this machine |
| Events, places, people, IDs | Wikidata | CC0 | Backbone. Build time only, chunked SPARQL with retries, or the dump |
| Earthquakes | NOAA NCEI | public domain / CC0 | Yes |
| Eruptions | Smithsonian GVP | terms unverified | Blocked until terms are checked |
| Paleogeography | GPlates models Müller 2019 (0–250 Ma), Merdith 2021 (250–1000 Ma) | CC BY 4.0 | Precomputed offline with pyGPlates; no runtime call to the web service |
| Species | Paleobiology Database | CC0 | M5 |
| Geologic time scale | Macrostrat intervals | CC BY 4.0 | Yes; cite the ICS chart (itself all rights reserved) |
| Basemap | Natural Earth | Public domain | Land, lakes, rivers only, no modern borders |
| Media | Wikimedia Commons | per file | Self-hosted thumbnails with per-file licence and author; no hotlinking |
| Text | Wikipedia | CC BY-SA | Link only, never copied |

Each source has an entry in `data/sources.lock.json` with URL, version, checksum, licence and retrieval date. The attributions view is generated from it (`PRD-TRU-03`).

### 3.5 Data pipeline

`pipeline/` is Python, run by `npm run data` (it calls `python -I pipeline/run.py`). Stages:

1. **Fetch** into `data/raw/` (git-ignored), with checksums verified against the lock file.
2. **Normalize** to the schema.
3. **Validate**: schema, coordinates in range, intervals ordered, licence present.
4. **Deduplicate** by stable ID, then cross-source by title similarity within 5 km and ±10 days (±1 year when the precision is year).
5. **Classify**: domain by deterministic rules on Wikidata classes. Unknown classes are reported, not guessed. An LLM may propose rules offline; a person accepts them, and the rule file is versioned.
6. **Score and balance** (3.7).
7. **Publish** to `public/data/`: PMTiles, label points, event chunks, search index, and attributions.
8. **Report**: counts by region, domain and precision; dropped records with reasons; balance checks.

Generated artifacts are not committed; they are reproducible from the lock file. Small fixtures for tests are committed.

### 3.6 Polity rendering and time

Spike measurements, one documented border change to the next idle frame, 30 steps over 120 years around Europe at zoom 3.2 (`spike/app/e2e/journey.spec.ts`, real GPU through ANGLE/D3D11):

| Variant | p50 | p95 |
|---|---|---|
| `setFilter`, whole archive (13,246 rows), with fades | 619 ms | 728 ms |
| `setFilter`, whole archive, fades off | 129 ms | 247 ms |
| same, polity labels off | 112 ms | 233 ms |
| `setFilter`, era partition 1400 to 1600 (1,800 rows), fades off | **72 ms** | **192 ms** |
| feature-state visibility, whole archive | 4,624 ms | 5,296 ms |

The first row is not lost work. About 500 ms of it is MapLibre's symbol fade and the fill transition, which do not block input. Labels cost little. Rows per tile is what matters. Feature-state is much slower, because every state change re-uploads paint buffers for every affected tile. In software rendering (SwiftShader, our pessimistic floor) the era partition gives p50 431 ms on desktop and 332 ms on the Pixel 7 profile.

Decision: **`setFilter` on era-partitioned archives.**

- Filters change only when the needle crosses one of the 509 documented change years. While the reader drags, filter updates are throttled to one per 120 ms. The final position always applies.
- Archives are split by era, default 3400 BCE to 0, 0 to 1000, 1000 to 1500, 1500 to 1800 and 1800 to 2024. A row spanning a boundary is written to both archives, and its stable ID prevents double drawing. The client loads the archives that intersect the timeline window and prefetches the neighbours.
- Label points: one per polity row, on its largest part, built by the pipeline. Large polities get bigger labels and are placed first.
- Colours: neighbouring polities must not share a colour (INV-6). The pipeline assigns colours by graph colouring on adjacency within each change epoch, and keeps a polity's colour stable across epochs when possible. The spike used a hash, and neighbours collided (visible in the 1450 North Italy screenshot).
- Transitions: a 250 ms opacity crossfade between the old and new state. Shapes never morph (INV-4).

**Places versus events.** In Milan the spike drew one marker for The Last Supper, with Santa Maria delle Grazie behind it in the same density cell, because they share coordinates. The reader reached the church through "At this place". In the product, a `HistoricalPlace` gets its own place marker: a square, distinct from event dots. It survives the density limit at zoom 11 and above, and selecting it opens the place view, which lists its events through time. This makes step 6 of the journey direct.

**City scale.** Natural Earth has no detail at city zoom, so Milan at zoom 13 is an empty plain. A muted modern reference layer, labelled "modern reference", appears from zoom 10. Its source is an open question (section 5).

### 3.7 Spatiotemporal engine

`packages/engine` holds no DOM and no MapLibre code. It runs in a Web Worker. Input: instant, window, bbox, map zoom, layers and domains, and minimum verification. Output: markers with cluster counts, "here", and "meanwhile". The spike implementation and its 21 tests are the starting point (`spike/app/src/engine`).

**Event chunks.** Events are published as time-bucketed chunks: decades from 1800, quarter-centuries from 1000, centuries before that, and coarser in deep time. Each chunk is under 300 KB gzip, holds events sorted by start, and gets its own Flatbush index on load. The engine loads the chunks that intersect the window and prefetches the neighbours. An LRU cache keeps at most 40 MB of chunks.

**Query rules:**

- time intersection with half-open intervals;
- precision at most half the window;
- spatial bbox with antimeridian split;
- `minZoom` from relevance;
- grid density limit;
- deduplication by ID;
- memoized query cache.

**Relevance**, computed at build time, not by popularity (INV-5):

| Signal | Weight |
|---|---|
| Language breadth of sitelinks, English down-weighted | 20% |
| Inclusion in independent curated chronologies or datasets, counting distinct curators | 25% |
| Physical impact, log-scaled within its domain (deaths, magnitude, VEI, polity area or population) | 30% |
| Cross-region links | 15% |
| Evidence quality (precision, number of sources) | 10% |

Page views are not used.

**Balance.** For each focus window, the "Meanwhile" panel takes events round-robin across the nine macro-regions and keeps at least 5 domains when the data has them. The pipeline report fails the build when the global top-200 for any century has one region above 35% or one domain above 30% and the data offers alternatives. When the data does not, it lists the gaps. The spike measured the raw Wikidata extract for 1400–1600 at 82% Europe and 48% town foundings, so balance needs both display rules and wider sourcing.

### 3.8 App structure

`app/` (React) contains `map/` (MapLibre, style, layers), `timeline/`, `panels/`, `search/`, `deep/` (cosmic and paleo renderers chosen by `eraOf(t)`), and `state/`. View state is one object `{t, span, center, zoom, projection, layers, selected, compare}`, mirrored in the URL hash with `replaceState`, debounced at 150 ms. Search uses a prebuilt static index of titles and alternate names, split by first letter, loaded on focus.

### 3.9 Performance budgets

These are enforced by Playwright on the `desktop-gpu` project, with mobile measured on the Pixel 7 profile:

- First map paint is under 2.5 s on a cold load from local preview.
- Initial JS is under 450 KB gzip, with MapLibre in its own chunk.
- One border change, with fades off, reaches the idle frame in under 100 ms p50 and 250 ms p95 over 30 steps. Spike: 72 / 192 ms.
- One engine query is under 8 ms for 50k events in view.
- Data loaded for the 1500 world view is under 3 MB.

### 3.10 Security and operations

- **Static only.** No accounts, cookies or personal data, and no analytics until approved.
- **Content is untrusted at build time.** Text from sources is escaped. React renders text only, never HTML from data. External links use `rel="noopener noreferrer"`.
- **CSP.** `default-src 'self'`, with workers allowed via `blob:` and `self`.
- **Hosting.** Any static host that serves byte ranges and does not recompress `.pmtiles`. The candidate is Cloudflare Pages plus R2 on the free tier. Not deployed, and nothing paid activated, without approval (M6).
- **Repository.** The repository is public. No secrets exist, and none are needed.

### 3.11 Quality protocol

There is no hosted CI. `npm run verify` runs oxlint, `tsc -b`, Vitest (engine and pipeline contract tests), Playwright on the desktop, mobile and desktop-gpu projects (the journey, the perf budget, deep time), and the production build. Screenshots of every journey step go to `test-results/shots/` and are attached to PRs that change visuals. `TESTING.md` documents it.

## 4. Acceptance and proof

| ID | Done when | How to check |
|---|---|---|
| AC-1 | Panning and zooming the map leaves date, window and resolution unchanged (INV-1) | Vitest `double semantic zoom independence`; Playwright journey step 2 asserts the year label after map moves |
| AC-2 | Changing date or window leaves centre and zoom unchanged to 1e-6 (INV-1) | Playwright journey step 6: 1450, 1500, 1525, 1550 with fixed map |
| AC-3 | At 1500 the world view shows real Cliopatria polities; Italy shows Duchy of Milan and Republic of Venice | Playwright journey steps 1 and 3 (`queryRenderedFeatures`) |
| AC-4 | The North Italy polity set differs between 1450 and 1550 and matches Cliopatria rows valid in each year | Journey step 6, plus a pipeline test comparing rendered IDs with the source rows |
| AC-5 | Zooming the map from world to city increases the marker count, and city-level items such as Santa Maria delle Grazie (`wd:Q244952`) appear only at city zoom | Vitest progressive disclosure; journey step 4 |
| AC-6 | Selecting Santa Maria delle Grazie shows "15th century", a Wikidata source link, and "The Last Supper" under "At this place" | Journey step 5 |
| AC-7 | "Meanwhile" is never empty when other regions have data, and no single region exceeds half of its items when two or more regions have data | Vitest `meanwhile balance`; journey step 7 |
| AC-8 | Every item's date is shown no more precisely than its source (INV-2) | Vitest time model and precision tests; detail panel check |
| AC-9 | No-data land is drawn with the stipple pattern, distinct from polity fills and sea (INV-3) | Screenshot review in the PR; style unit test that the `land-nodata` layer exists below the polity fills |
| AC-10 | Border transitions never draw geometry absent from the source (INV-4) | Style test: no geometry interpolation; only opacity transitions |
| AC-11 | Relevance has no page-view input (INV-5), and the balance report runs on every data build | Pipeline test on the score function inputs; `npm run data` produces `report.json` with balance checks |
| AC-12 | A shared URL restores date, window, centre, zoom, projection and selection | Playwright: open URL, assert state; Vitest `fromHash` / `toHash` round trip |
| AC-13 | Before 4.54 Ga there is no map canvas; at 200 Ma modern land is hidden and a named reconstruction is shown | Playwright deep-time test |
| AC-14 | Budgets in 3.9 hold | Playwright perf test on `desktop-gpu`, results pasted into the PR |
| AC-15 | Every shipped dataset and media asset appears in the attributions view with its licence | Pipeline test: each `public/data` artifact maps to a `sources.lock.json` entry |
| AC-16 | Keyboard: the timeline is a focusable slider; arrows, `+`/`-` and space work; panels are reachable by Tab | Playwright keyboard test; axe scan with no serious violations |
| AC-17 | Neighbouring polities never share a fill colour in any change epoch (INV-6) | Pipeline test over all epochs: adjacent polygon pairs have different colour slots |
| AC-18 | Santa Maria delle Grazie has its own place marker at zoom 11 or more in Milan, and selecting it lists The Last Supper | Playwright journey steps 4 and 5 (revised) |
| AC-19 | On the globe at low zoom, "What is happening here" lists only events on the facing hemisphere | Vitest `globe horizon` |

## 5. Open questions

1. **City-scale reference basemap.** Recommended: a Protomaps PMTiles extract built from OpenStreetMap (ODbL, attribution required), styled very light, from zoom 10, labelled "modern reference". The alternative is OpenHistoricalMap tiles, which are historical but sparse. Blocks only the M2 city-scale task.
2. **Aligned Cliopatria hosting terms.** Recommended: stay on Seshat Cliopatria and ask the UC Merced team. Not blocking.
3. **Seshat variables licence** (mixed CC BY 1.0, MIT and possibly NC-SA). Recommended: use only Cliopatria in M1 to M3 and clarify with Seshat before M4. Not blocking.
4. **Smithsonian GVP terms.** Recommended: verify before M4 ingestion. Not blocking.
5. **Hosting.** Recommended: Cloudflare Pages plus R2 on the free tier; decide at M6 with your approval. Not blocking.
6. **Language.** Recommended: English UI first, with an i18n-ready string table. Italian follows in M4 using Wikidata labels. Not blocking.
7. **Real phone check.** Headless mobile numbers are software-rendered. Recommended: before M1 closes, the owner opens the local build on one real mid-range phone over LAN and reports whether scrubbing feels smooth. Not blocking for planning.
