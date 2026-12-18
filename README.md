# DIORAMA

**Explore the world through time.**

DIORAMA is a public web application that works like a world atlas with a fourth dimension: time. A full-screen map is the main interface and a timeline is always within reach. Move the date and the borders, cities and events on the map change with it. Zoom the map and the detail of what you see changes. Zoom the timeline and the granularity of events changes. The two zooms are independent: moving one never moves the other. This paragraph describes the finished product; the Status section says what exists today.

> Italiano: [README.it.md](README.it.md)

It is **not** an encyclopedia, a dashboard, or a set of article cards. It is a map you can travel through, from the Big Bang to the present day.

## Status

DIORAMA is under active development and **is not yet published**. The owner checks builds on protected Vercel previews; none is public.

| Milestone | Scope | State |
|---|---|---|
| M0 Discovery | Product spec, design, data research, licence review, feasibility spike | Done and approved |
| M1 Foundations and borders | Time model, data schema, locked data snapshots, timeline, historical borders on a map, credits, shareable URL, Italian and English | Done |
| M2 Events and semantic zoom | Geolocated events, ranking, clustering, progressive detail | Done: events, places, polity detail, the timeline density strip, a Retry for events that fail to load, and layer toggles work |
| M3 Meanwhile, around the world | Contemporary events elsewhere, balanced across regions and domains, search, a trust view | Done: the Here and Meanwhile panels, search, the person view, a verified-only filter and complete attributions work |
| M4 Enrichment | More datasets, entity pages, sources and media with licences, side-by-side comparison of two dates | Planned |
| M5 Deep time | Cosmology, geology, paleogeography, evolution | Planned |
| M6 Public release | Accessibility, security, performance, SEO, deployment | Planned |

What exists today: the always-visible timeline; historical borders on a globe or flat map that change with the selected date; a credits view with every source and licence; a shareable URL that restores the date and the view; English and Italian; the shared time model and data schema; a reproducible, offline build of the full data from locked snapshots; and a procedure for a protected Vercel preview.

Events are the work of M2: 17,627 events from Wikidata and the NOAA significant earthquake database are ranked by relevance and drawn on the map, a few at world zoom and more as you zoom in, never more than 14 in a view. The ones hidden by that limit are counted in a halo around the nearest event. Select an event for its description, dates, precision and sources, and a link that restores it. A strip under the timeline shows how many events fall in each period; darker shades mark more relevant events. When some event data cannot be loaded, the page says so and offers Retry. From zoom 11 the map shows places (more than 11,000) as hollow squares; select one for its history. When several places share one point, the place view says how many there are, and another click or tap on the point, or "Next place here", opens the next one. Select a polity to see the events and places related to it: first the events the data links to it, then the events located inside its borders in those years.

The Layers menu turns borders, events, places and the modern reference, where available, on and off, and the URL keeps the choice. The modern reference draws today's streets and water under the borders from zoom 10, for the Milan area only. No build ships it yet. The browser tests use a synthetic archive of invented streets, and a real OpenStreetMap extract waits until the owner confirms how its ODbL licence is met.

M3 adds what was happening elsewhere at the same time. A panel under the map, closed at first, shows two lists for the area on screen: "What is happening here" and "Meanwhile, around the world". Below zoom 3 "here" is the macro-region at the centre of the view, and "meanwhile" holds events from the other regions, with no region taking more than half of the rows. Pick a row and the map flies to the event and keeps the date. The search field finds places, polities, events and people by name, and a date typed in it moves the timeline; a pick moves the date and the map the way the kind of item needs, and keeps your zoom. A person has their own view, with the people and places linked to them. An earthquake shows its magnitude and the number of deaths. The Layers menu has a "Verified only" filter that keeps events a person reviewed or that a second source confirms; no event is reviewed by hand yet, so for now it keeps only the earthquakes found in both Wikidata and NOAA. The credits view lists every dataset, font and file the app ships. The data the app ships on the 2026-12-11 snapshot holds 17,627 events, 11,331 places, 1,466 people and 1,526 polities in 74.4 MB, and the search covers 63,504 names. Comparing two dates side by side is moved to M4. A throwaway prototype in [`spike/`](spike/) showed that the core interaction works on real data.

## The idea

This section describes the finished product. The Status section above says what exists today.

- **A map first.** The map fills most of the screen. Panels are quiet and secondary.
- **Time as a dimension.** A timeline runs from billions of years ago to today. Borders, polities and events follow the selected date.
- **Double semantic zoom.** Geographic zoom goes from planet to continent, region, city and single place. Temporal zoom goes from billions of years down to years, and to days where sources allow it. Neither changes the other.
- **What is happening here, and meanwhile around the world.** For any date, two views: the events in the area you are looking at, and what was happening at the same time elsewhere, across politics, science, philosophy, religion, art, economy, medicine, technology, environment and social history. Balance across world regions is a written, measurable rule, not an accident.
- **Honest history.** Reconstructed borders are never drawn as certain. Areas without data are never drawn as empty. Every claim shows its source, how precisely it is dated and how certain it is.
- **Deep time with the right renderer.** Before the Earth exists there is no map. Each era gets the renderer that fits it: cosmological, geological, paleogeographic, then political and cultural cartography.
- **Shareable.** The exact view (date, window, position, zoom, layers, selection, language) lives in the URL.

The product definition is in [`PRODUCT.md`](PRODUCT.md) and the technical design in [`docs/diorama/design.md`](docs/diorama/design.md).

## Data

DIORAMA uses real, licensed datasets and never invents borders, coordinates, events or sources. Language models may help classify during data preparation but are never a source of truth, and nothing at runtime depends on them.

| Source | Used for | Licence |
|---|---|---|
| [Cliopatria](https://github.com/Seshat-Global-History-Databank/cliopatria) (Seshat), v0.2.2 | Historical polities and borders, 3400 BCE to 2024 CE | CC BY 4.0 |
| [Natural Earth](https://www.naturalearthdata.com/) 1:50m | Modern basemap | Public domain |
| [Wikidata](https://www.wikidata.org/) | Events, places and names in many languages | CC0 |
| NOAA NCEI Significant Earthquake Database | Earthquakes as events | Public domain |

Cliopatria is described in Bennett et al. (2025), *Scientific Data* 12, 247, <https://doi.org/10.1038/s41597-025-04516-9>.

Raw data is published as a versioned, checksummed snapshot (a GitHub release tagged `data-<date>`). The build downloads it, verifies the checksum and then runs **offline**, so the same inputs always give the same outputs. Other sources (OpenHistoricalMap, GPlates, Historical Basemaps, CShapes, Wikimedia Commons and others) were evaluated for licence, coverage and quality; the findings are in [`docs/research/`](docs/research/). Sources whose terms do not allow redistribution, or are not yet verified, are not shipped.

## How it is built

- A **static site**, with no operating backend. It uses React, TypeScript, Vite, D3 scales for the timeline, and MapLibre GL JS (globe and flat map) with PMTiles vector tiles for the map.
- A **spatiotemporal engine** independent of the UI, with its own tests: time and area intersection, spatial index, ranking, clustering, density limits, progressive disclosure, caching.
- A **time model** that does not use JavaScript `Date`: one astronomical year as a float, with stated precision, valid from the Big Bang to today, with BCE/CE and geological units formatted per language.
- A **repeatable data pipeline** in Python: fetch, normalise, validate, deduplicate, georeference, publish.
- Hosting can be any static host with low cost. Nothing is public yet.
- To try a build on a protected Vercel preview from the owner's PC, see [`docs/DEPLOY-PREVIEW.md`](docs/DEPLOY-PREVIEW.md). Hosting stays the owner's decision.

### Repository layout

| Path | Contents |
|---|---|
| `app/` | The web application |
| `packages/time` | The time model and its formatting |
| `packages/schema` | Shared data records and identifiers (TypeScript and Python validation) |
| `packages/engine` | The spatiotemporal engine: time and area queries, ranking, density grid, the 14-marker limit |
| `pipeline/` | The data pipeline (Python) |
| `data/` | The lock file for the data snapshot |
| `fixtures/` | Small real-data fixtures for offline tests |
| `docs/` | Design, gate decisions and research |
| `spike/` | The M0 prototype, kept for reference, not part of the product |

## Getting started

Requirements: Node 24 (see `.nvmrc`) and Python 3.14 (see `.python-version`).

```bash
npm ci

# One-time Python environment for the pipeline and its tests
python -m venv .venv
.venv/Scripts/python -m pip install -r pipeline/requirements.txt   # Windows
.venv/bin/python -m pip install -r pipeline/requirements.txt       # macOS, Linux

npm run verify        # lint, typecheck, tests, browser tests, build
npm run dev -w app    # run the application locally
```

Other useful commands:

| Command | What it does |
|---|---|
| `npm run data` | Downloads the locked data snapshot, checks its checksum and builds offline |
| `npm run data:fixtures` | Builds from the committed fixtures only |
| `npm run data:refresh` | Fetches fresh sources and prepares a new snapshot (does not publish by default) |
| `npm run schema:emit` | Regenerates the JSON schemas used by Python |

The data build needs Node 24 or 25 (engines >=24 <26) as well as Python: its last step runs the engine in Node on fixed probe views for the balance report (#153). Without Node the build fails and keeps the previous output.

## Quality

There is no hosted CI. `npm run verify` is the gate, runs locally, and must be green before a change is merged. It runs lint (warnings are errors), typecheck, unit and contract tests (Vitest, pytest), browser tests (Playwright on desktop, mobile and a real-GPU profile, including accessibility checks) and the production build. See [`TESTING.md`](TESTING.md).

Every change is one issue, one branch and one pull request, reviewed by an independent agent before merge. Process rules are in [`AGENTS.md`](AGENTS.md).

## Licence

The code is released under the [MIT licence](LICENSE). Each dataset keeps its own licence, listed above. The credits view in the app lists every source and licence.

### Data licences

The MIT licence covers the code only. Every published data file keeps the licence of its source: CC BY 4.0, CC0, public domain, or published measured values, cited, for which no licence is claimed (the Planck numbers). The fonts are under the SIL Open Font License 1.1 and the npm packages under permissive licences (MIT, ISC, BSD), with their texts in `third-party-licenses.txt` at the root of the build.

- No data file carries a share-alike or non-commercial licence, and no file is merged into another with a different licence. The one exception is the Commons photos of places and events (#130): each ships as its own file under `media/` with its author, its licence and links to the licence and to its Commons page, and the licence is CC0, public domain, CC BY or CC BY-SA, per file. A share-alike photo does not change the licence of any other file. A test fails if a published photo carries any other licence, such as a non-commercial one.
- OpenStreetMap (ODbL) and the Smithsonian Global Volcanism Program data are not shipped. A test fails if either is named in a lock file, in `sources.json`, in the credits inventory or in the name of a published file, or if a `.pmtiles` basemap appears that no lock names.
- Where to read the full list: the credits view in the app, `sources.json` in the build, and `LICENSES/ATTRIBUTION.md` in each data release (`data-<date>`). A test checks that the function that writes that notice lists every source of the lock; the refresh itself needs the network and is not run in the tests.
- Where a source asks for it, the credits say what DIORAMA changed: clipping, simplification, reprojection, re-casing of titles, resizing of an image.
