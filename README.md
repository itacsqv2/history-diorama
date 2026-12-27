# DIORAMA

**Explore the world through time.**

[![A short loop from the video guide: borders changing with the year, a photo, the region bands, Roman roads, Dutch East India voyages, two maps side by side and fossils](docs/media/guide-preview.webp)](https://diorama.chscq.info/?guide#lang=en)

*Click the loop to watch the full 4:07 guide on the live site. [Guide](#guide) lists what it shows.*

DIORAMA is a public web application that works like a world atlas with a fourth dimension: time. A full-screen map is the main interface and a timeline is always within reach. Move the date and the borders, cities and events on the map change with it. Zoom the map and the detail of what you see changes. Zoom the timeline and the granularity of events changes. The two zooms are independent: moving one never moves the other. This paragraph describes the finished product; the Status section says what exists today.

> Italiano: [README.it.md](README.it.md)

It is **not** an encyclopedia, a dashboard, or a set of article cards. It is a map you can travel through, from the Big Bang to the present day. It opens on 31 December 2024, the last day its borders data covers.

## Guide

A 4:07 video without sound shows every main feature of DIORAMA, recorded on the live site on 28 December 2026 (data version `2026-12-26b`). Open it from **Guide** in the top bar (on a phone, from the Layers menu), or follow a link:

- [Watch with English captions](https://diorama.chscq.info/?guide#lang=en)
- [Guarda con i sottotitoli in italiano](https://diorama.chscq.info/?guide#lang=it)

The interface in the video is Italian; the English captions give each control's English name. What it shows:

1. The timeline: drag it to change the year, use the wheel to narrow or widen the period, and press Play.
2. The map: zoom and pan, borders that change with the year, a date typed by hand, a territory with its source and related events, globe or flat map.
3. An event: click it on the map for its date, place and sources; its images open large, with author and licence.
4. The "Here and meanwhile" panel: Expand, what was happening elsewhere, and the ten region bands.
5. Search, and a person's view with a portrait and events.
6. The city scale: places in Rome, and today's streets under the borders in Milan.
7. The layers: Roman roads, monastic foundations and the voyages of the Dutch East India Company.
8. Compare: two places side by side in the same year.
9. A guided journey from the Journeys menu, three steps.
10. "How people dressed": museum clothing for the place and time.
11. Deep time: the Big Bang, the continents 150 million years ago, and the fossils at the end of the Cretaceous.

It ends on the credits, the two languages and the address, which keeps the exact view.

`npm run guide:record` records it again from the live site and writes the files the coordinator uploads to R2 ([docs/DEPLOY-CLOUDFLARE.md](docs/DEPLOY-CLOUDFLARE.md#the-video-guide)).

## Status

DIORAMA is under active development. It is public at <https://diorama.chscq.info>, on Cloudflare Pages.

| Milestone | Scope | State |
|---|---|---|
| M0 Discovery | Product spec, design, data research, licence review, feasibility spike | Done and approved |
| M1 Foundations and borders | Time model, data schema, locked data snapshots, timeline, historical borders on a map, credits, shareable URL, Italian and English | Done |
| M2 Events and semantic zoom | Geolocated events, ranking, clustering, progressive detail | Done (closed 2026-12-27): events, places, polity detail, the timeline density strip, a Retry for events that fail to load, and layer toggles work |
| M3 Meanwhile, around the world | Contemporary events elsewhere, balanced across regions and domains, search, a trust view | Done: the Here and Meanwhile panels, search, the person view, a verified-only filter and complete attributions work |
| M4 Enrichment | More datasets, entity pages, sources and media with licences, side-by-side comparison of two dates | Done (closed 2026-12-27): photos of events and places with their licences, Julian-calendar notes on dates and stable keys for open-ended rows work. Compare mode (#158) shows two areas at one date, side by side; comparing two dates is not built, and the GPU and memory cost of the second map is not measured yet |
| M5 Deep time | Cosmology, geology, paleogeography, evolution | Done (closed 2026-12-19): the cosmological view, the geologic time scale, the paleogeography slices and the fossil layer |
| M6 Public release | Accessibility, security, performance, SEO, deployment | Done (closed 2026-12-21): reduced motion, screen-reader announcements, the WCAG 2.2 AA audit, SEO metadata, the offline build proof, performance budgets, licence clearance, security headers and the real-phone check |
| M7 Cloudflare migration | Pages, the data in R2, the custom domain | Done (closed 2026-12-22): the site is <https://diorama.chscq.info> |
| M8 Flows, journeys, contemporaneity | Movements on the map, guided journeys, what happened at the same time | Done (closed 2026-12-27): voyages, monastic foundations, Dutch East India voyages, Roman roads, guided journeys, region bands with pins and arcs, and first known fossils work. Migrations, other trade routes and the spread of cultures are not built |
| M9 Images and daily life | Image galleries, portraits, clothing | Done (closed 2026-12-22): galleries with a lightbox, portraits of persons, "How people dressed" |

What exists today: the always-visible timeline; historical borders on a globe or flat map that change with the selected date; a credits view with every source and licence; a shareable URL that restores the date and the view; English and Italian; the shared time model and data schema; a reproducible, offline build of the full data from locked snapshots; and a deployment on Cloudflare Pages with the data in a private R2 bucket. Deep time, images, movements and journeys have their own sections below.

Events are the work of M2: 15,705 events from Wikidata and the NOAA significant earthquake database are ranked by relevance and drawn on the map, a few at world zoom and more as you zoom in, never more than 14 in a view. The ones hidden by that limit are counted in a halo around the nearest event. Select an event for its description, dates, precision and sources, and a link that restores it. A strip under the timeline shows how many events fall in each period; darker shades mark more relevant events. When some event data cannot be loaded, the page says so and offers Retry. From zoom 11 the map shows places (more than 10,000) as hollow squares; select one for its history. When several places share one point, the place view says how many there are, and another click or tap on the point, or "Next place here", opens the next one. Select a polity to see the events and places related to it: first the events the data links to it, then the events located inside its borders in those years.

The Layers menu turns borders, events, places, the modern reference (where available), fossils, movements and Roman roads on and off, and the URL keeps the choice. Fossils, movements and roads are off by default. The modern reference draws today's streets and water under the borders from zoom 10, for the city of Milan only. It is an OpenStreetMap extract under ODbL 1.0, published since the data version `2026-12-26`. The browser tests use a synthetic archive of invented streets.

M3 adds what was happening elsewhere at the same time. A panel under the map, closed at first, shows two lists for the area on screen: "What is happening here" and "Meanwhile, around the world". Below zoom 3 "here" is the macro-region at the centre of the view, and "meanwhile" holds events from the other regions, with no region taking more than half of the rows. Pick a row and the map flies to the event and keeps the date. The search field finds places, polities, events and people by name, and a date typed in it moves the timeline; a pick moves the date and the map the way the kind of item needs, and keeps your zoom. A person has their own view, with the people and places linked to them. An earthquake shows its magnitude and the number of deaths. The Layers menu has a "Verified only" filter that keeps events a person reviewed or that a second source confirms; no event is reviewed by hand yet, so for now it keeps only the earthquakes found in both Wikidata and NOAA. The credits view lists every dataset, font and file the app ships. At the M3 close, on the 2026-12-11 snapshot, the data held 17,627 events, 11,331 places, 1,466 people and 1,526 polities in 74.4 MB, and the search covered 63,504 names. Comparing two dates side by side is moved to M4.

Under the lists, ten region bands show how many events each macro-region has in the window, split into certain and estimated. Pins mark each region's best events, arcs join events in two regions that the sources link and that start within 25 years of each other, and a tap on a region name takes the map there. The panel beside the map opens at `clamp(380px, 28vw, 440px)`; its Expand button widens it over the map, up to `min(760px, 55vw)`, and on a phone raises the sheet to the top bar.

## Deep time

The timeline runs from the Big Bang, 13.797 billion years ago, to today, and the map changes its renderer by era. One table in `app/src/map/renderers.ts` decides which renderer runs for a date; the boundaries are the ones the timeline draws.

| Range | Renderer |
|---|---|
| Big Bang to 4.54 Ga (Earth's formation) | **Cosmological view.** No map. A scene built from the Planck 2018 cosmological parameters (Table 2) with four moments: the Big Bang, recombination, reionisation and today. A time derived from a redshift is marked as derived, with its formula and sources. One image, the Hubble Ultra Deep Field (CC BY 4.0). |
| 4.54 Ga to 1 Ga | **Schematic sea.** No land is drawn, and a card says that no plate model reaches this far. No craton names are drawn, because no source with a licence exists for them. |
| 1 Ga to 300 ka | **Paleogeography.** The nearest of 126 slices: 51 from 0 to 250 Ma every 5 Ma (Müller et al. 2019) and 75 from 260 to 1000 Ma every 10 Ma (Merdith et al. 2021). Both models are CC BY 4.0. The slices show **today's coastlines moved by the plate model, not ancient shorelines**, and the map says so. The slices weigh 8.85 MB. |
| 300 ka to 3400 BCE | **Prehistory.** Today's coastlines and no polities, with a note that the sources record no political borders for the period. |
| 3400 BCE to today | **Political borders** (Cliopatria), as before. |

The time scale bar under the timeline reads the geologic intervals: Macrostrat's eons, eras, periods, epochs and ages (CC BY 4.0; 171 intervals in the committed copy) and the Hadean from the ICS International Chronostratigraphic Chart (v2026/06, CC BY 4.0, facts only: the chart itself is not redistributed).

The **Fossils (PBDB)** toggle in Layers is off by default. It draws counts of fossil collections from the Paleobiology Database (CC0) in hexagonal cells of about 3 degrees, over the paleogeography slice, for dates 538.8 Ma ago or younger. Each collection is dated to the stage that covers most of its age range (older on a tie), and its position is recomputed with the same plate model as the slice, so the fossils sit on the coasts that are drawn. 36.1% of the placed collections span more than one stage, so the screen says "dated to this stage". On the real data the file holds 180 sets of cells, 40,906 cells in all, in 469,781 B, under a 1.5 MB cap.

The deep-time panel names the first known fossils of groups of living things (phyla and classes) for the stage under the date, from PBDB's oldest occurrences, and the timeline marks the mass extinctions from Wikidata. On the map each group gets one small point at its oldest occurrence, moved by the build to the slice on screen. The point says "oldest fossil the database holds", never "where the group began".

Sources: the era table is design 3.53, 3.59 and 3.60; the cosmological view 3.61 and 3.62; the slices 3.57; the fossils 3.63, 3.64, 3.66 and 3.67, all in [`docs/diorama/design.md`](docs/diorama/design.md). The sources and licences are in the table in Data below and in the credits view.

## Images and daily life

The detail panel shows up to four free images of an item: up to three Wikidata photos (P18), then one coat of arms (P94) and one locator map (P242). The refresh asks the Wikimedia Commons API for each file's licence and author, and keeps only files under CC0, public domain, CC BY or CC BY-SA (any version) that name an author. Each kept file is scaled to a 320 px and a 960 px WebP and served with the data: the browser never loads a picture from Commons. A gallery shows the images, and a lightbox opens the large copy. All images together stay under 1.5 GB (`MEDIA_CAP`).

A person's view shows a portrait (P18) under the same rules, plus a privacy rule: only persons with at least 20 sitelinks who died at least 25 years before the snapshot.

Under each image the panel shows its author, its licence (linked to the Creative Commons page) and a link to the Commons file page, and the credits view lists the images as their own artifact. The author is plain text from Commons, never rendered as HTML. An image that fails to load removes its figure.

"How people dressed" shows clothing, textiles and jewellery from the open-access collections of the Metropolitan Museum of Art and the Cleveland Museum of Art, for the macro-region under the map centre and the era of the date. Only CC0 objects are used. A region and era with fewer than 3 objects shows nothing. The images stay under 200 MB.

## Movements and journeys

The **Movements** layer draws three things. From Wikidata, a voyage is a dashed line between the recorded start and destination of an expedition: the sources give no route. A monastic foundation is a dotted line from a mother house to its daughter house, drawn for 100 years from the founding year (138 of them, most from the 12th and 13th centuries). It links the two places and shows no route. From the Dutch-Asiatic Shipping register (CC BY 4.0), the voyages of the Dutch East India Company, 1595 to 1795, are bands between two ports, wider in the decades with more voyages: 6,136 of the register's 8,189. The band is not the route sailed, and it is one Dutch company, not all trade with Asia. The **Roman roads** layer draws the Itiner-e network (CC BY 4.0, 14,438 sections). Each road is solid, long-dashed or short-dashed by the source's own grade (certain, conjectured, hypothetical), and is drawn from the years the source gives for it, or across the dataset's span (about 300 BCE to 300 CE) when it gives none; the panel says which.

A **guided journey** is a short path of up to 12 steps through events already in the data. Each step sets the date, the window and the camera, opens an event and shows a cited note. The card shows how sure the sources are of the date, the record and the borders, computed from the data. The step years are pinned on the timeline. A journey is a JSON file in `journeys/`, and the build fails if any step names a record that is not published or a date outside its event. The first one is "Iberia reaches the Americas and Asia, 1494-1521". Open it from the Journeys menu; a link keeps the step as `j=<id>.<step>`.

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
| [Wikidata](https://www.wikidata.org/) | Events, places and names in many languages; mass extinction events | CC0 |
| [Wikidata](https://www.wikidata.org/) expeditions | Voyage start, destination and dates; the line between the two points is drawn by DIORAMA | CC0 |
| [Dutch-Asiatic Shipping](https://doi.org/10.34894/RJ7UEA), enriched dataset (Huygens Institute) | Voyages of the Dutch East India Company, counted by port pair and decade; the lines are drawn by DIORAMA | CC BY 4.0 |
| [GLOBALISE places](https://doi.org/10.34894/UFFFNO) (Huygens Institute) and Wikidata harbours | The points of the ports of those voyages | CC BY 4.0, CC0 |
| [Wikidata](https://www.wikidata.org/) mother houses | Monasteries, their mother house and founding year; the line between the two houses is drawn by DIORAMA | CC0 |
| [Itiner-e](https://zenodo.org/records/17122148) v1.3 | Roman roads | CC BY 4.0 |
| [OpenStreetMap](https://www.openstreetmap.org/copyright) via a [Protomaps](https://docs.protomaps.com/basemaps/downloads) daily build | The modern reference of the city of Milan | ODbL 1.0 |
| NOAA NCEI Significant Earthquake Database | Earthquakes as events | Public domain |
| [Müller et al. (2019)](https://doi.org/10.5281/zenodo.11601026) plate model, v3.0 | Paleogeography slices from 0 to 250 Ma | CC BY 4.0 |
| [Merdith et al. (2021)](https://doi.org/10.5281/zenodo.13635864) plate model, v1.2.4 | Paleogeography slices from 260 Ma to 1 Ga | CC BY 4.0 |
| [Macrostrat](https://macrostrat.org/) geologic time scale intervals | The time scale bar, eras and stages | CC BY 4.0 |
| [ICS International Chronostratigraphic Chart](https://stratigraphy.org/chart) v2026/06 | The Hadean (facts only; the chart is not redistributed) | CC BY 4.0 |
| [Paleobiology Database](https://paleobiodb.org/) collections | Fossil counts per stage and cell | CC0 |
| [Paleobiology Database](https://paleobiodb.org/) taxa and oldest occurrences | First known fossils of groups of living things (phyla and classes), by stage | CC0 |
| [Planck 2018 results. VI](https://doi.org/10.1051/0004-6361/201833910), Table 2 | The cosmological view | Published measured values, cited, no licence claimed |
| [Hubble Ultra Deep Field 2004](https://esahubble.org/images/heic0406a/) (heic0406a) | The cosmological view | CC BY 4.0 |
| [Wikimedia Commons](https://commons.wikimedia.org/) images | Photos, coats of arms and locator maps of items; portraits of persons | Per file: CC0, public domain, CC BY or CC BY-SA, with the author named |
| [The Met](https://github.com/metmuseum/openaccess) and [Cleveland Museum of Art](https://openaccess-api.clevelandart.org/) open access | How people dressed | CC0 (only CC0 objects are used) |

Cliopatria is described in Bennett et al. (2025), *Scientific Data* 12, 247, <https://doi.org/10.1038/s41597-025-04516-9>.

Raw data is published as a versioned, checksummed snapshot (a GitHub release tagged `data-<version>`, where the version is a date with an optional suffix for a second snapshot of the same day, such as `data-2026-12-22b`; the newest is `data-2026-12-26`). The build downloads it, verifies the checksum and then runs **offline**, so the same inputs always give the same outputs. The site serves one published data version from R2, named by `DATA_VERSION` in `wrangler.toml`. Other sources (OpenHistoricalMap, Historical Basemaps, CShapes and others) were evaluated for licence, coverage and quality; the findings are in [`docs/research/`](docs/research/). Sources whose terms do not allow redistribution, or are not yet verified, are not shipped.

## How it is built

- A **static site**, with no operating backend. It uses React, TypeScript, Vite, D3 scales for the timeline, and MapLibre GL JS (globe and flat map) with PMTiles vector tiles for the map.
- A **spatiotemporal engine** independent of the UI, with its own tests: time and area intersection, spatial index, ranking, clustering, density limits, progressive disclosure, caching.
- A **time model** that does not use JavaScript `Date`: one astronomical year as a float, with stated precision, valid from the Big Bang to today, with BCE/CE and geological units formatted per language.
- A **repeatable data pipeline** in Python: fetch, normalise, validate, deduplicate, georeference, publish.
- The site runs on Cloudflare Pages at <https://diorama.chscq.info>, with the data in a private R2 bucket. See [`docs/DEPLOY-CLOUDFLARE.md`](docs/DEPLOY-CLOUDFLARE.md) and [`docs/COSTS.md`](docs/COSTS.md).
- An old Vercel deployment (`https://diorama-theta.vercel.app`) is paused since 2026-12-23 and answers 503. It is not the host and gets no new data.
- The architecture is described in [`ARCHITECTURE.md`](ARCHITECTURE.md).

### Repository layout

| Path | Contents |
|---|---|
| `app/` | The web application |
| `packages/time` | The time model and its formatting |
| `packages/schema` | Shared data records and identifiers (TypeScript and Python validation) |
| `packages/engine` | The spatiotemporal engine: time and area queries, ranking, density grid, the 14-marker limit |
| `pipeline/` | The data pipeline (Python) |
| `functions/` | The Cloudflare Pages Function that serves `/data/*` from R2 |
| `journeys/` | The guided journeys, one JSON file each |
| `scripts/` | Build checks, the R2 publish script, test servers |
| `data/` | The lock file for the data snapshot and small committed snapshots (`cosmos/`, `flows/`, `roads/`, `review/`) |
| `fixtures/` | Small real-data fixtures for offline tests |
| `docs/` | Design, gate decisions and research |

## Getting started

Requirements: Node 24 (see `.nvmrc`) and Python 3.14 (see `pipeline/.python-version`).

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
| `npm run data:dress` | Harvests the clothing data from the Met and Cleveland collections |
| `npm run schema:emit` | Regenerates the JSON schemas used by Python |

The data build needs Node 24 or 25 (engines >=24 <26) as well as Python: its last step runs the engine in Node on fixed probe views for the balance report (#153). Without Node the build fails and keeps the previous output.

Deploying: Cloudflare Pages builds and deploys `main` on every push. A data update is a new version uploaded to R2 with `scripts/publish-data-r2.mjs`, then a pull request that changes `DATA_VERSION`. Only the owner and the coordinator write to the Cloudflare account. See [`docs/DEPLOY-CLOUDFLARE.md`](docs/DEPLOY-CLOUDFLARE.md).

## Quality

There is no hosted CI. `npm run verify` is the gate, runs locally, and must be green before a change is merged. It runs lint (warnings are errors), typecheck, unit and contract tests (Vitest, pytest), browser tests (Playwright on desktop, mobile and a real-GPU profile, including accessibility checks) and the production build. See [`TESTING.md`](TESTING.md).

Every change is one issue, one branch and one pull request, reviewed by an independent agent before merge. Process rules are in [`AGENTS.md`](AGENTS.md).

## Licence

The code is released under the [MIT licence](LICENSE). Each dataset keeps its own licence, listed above. The credits view in the app lists every source and licence.

### Data licences

The MIT licence covers the code only. Every published data file keeps the licence of its source: CC BY 4.0, CC0, public domain, ODbL 1.0 (the Milan extract), or published measured values, cited, for which no licence is claimed (the Planck numbers). The fonts are under the SIL Open Font License 1.1 and the npm packages under permissive licences (MIT, ISC, BSD), with their texts in `third-party-licenses.txt` at the root of the build.

- No data file carries a share-alike or non-commercial licence, and no file is merged into another with a different licence. There are two share-alike exceptions, each in its own files: the OpenStreetMap extract (below) and the Commons images (#130, #279, #291): each ships as its own file under `media/` with its author, its licence and links to the licence and to its Commons page, and the licence is CC0, public domain, CC BY or CC BY-SA, per file. A share-alike photo does not change the licence of any other file. A test fails if a published photo carries any other licence, such as a non-commercial one.
- The only OpenStreetMap (ODbL) data the build may publish is the Milan extract, a separate file (`data/osm/milan.pmtiles`) offered under ODbL 1.0 with its notice. Smithsonian Global Volcanism Program data is not shipped. A test fails if another OpenStreetMap or ODbL source, or the Smithsonian program, is named in a lock file, in `sources.json`, in the credits inventory or in the name of a published file, or if a `.pmtiles` basemap appears that no lock names.
- Where to read the full list: the credits view in the app, `sources.json` in the build, and `LICENSES/ATTRIBUTION.md` in each data release (`data-<date>`). A test checks that the function that writes that notice lists every source of the lock; the refresh itself needs the network and is not run in the tests.
- Where a source asks for it, the credits say what DIORAMA changed: clipping, simplification, reprojection, re-casing of titles, resizing of an image.
