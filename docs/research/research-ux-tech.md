# DIORAMA: UX and competitive research, plus tech stack check

Date: 2026-12-09. Author: research agent (Creative Director / Software Architect brief).
Legend: **[V]** verified today (npm registry, local test, source code, or primary page). **[S]** from secondary sources or search snippets. **[U]** not verified, from memory or inference. Treat these as hypotheses.

---

## PART 1: Competitive and UX analysis

### 1.1 GeaCron (geacron.com)
- **What it does well:** It covers the whole world from 3000 BC to the present at year granularity on one 2D map. It is simple: click a polity to get a flag and a Wikipedia link. It sets the baseline people expect from "a world atlas by year". [S]
- **What fails:**
  - **Data honesty.** Every border is drawn with the same crisp line and the same confidence. A Hacker News thread (2025) lists many factual errors: Picts and Scots, Ottoman vassals not shown separately, the Gold Coast, the Romanian principalities, Crimea, and Taiwan/PRC/ROC. Commenters also criticise it for projecting nation-state borders backwards and for Eurocentrism, and they complain about blank areas (no distinction between "no polity" and "no data"). [S]
  - **Product.** Users ask "what is it for?" because a click only gives a flag and a link, with no narrative. [S]
  - **Performance.** Tiles fail often; one user wrote a caching proxy with retries. The site looks half-abandoned. [S]
  - **Privacy.** One user received spam at the unique email address used for the premium subscription. [S]
- **Timeline control:** A year entry box and slider, stepping year by year. [U]
- **Uncertainty:** None visible. [S]
- **Model:** Freemium (free 2D map with limited zoom, paid premium or app). The data is proprietary. [S]
- **Lesson:** Without visible uncertainty, users read every error as a lie. Do not show a blank area without saying whether it is "unknown" or "nothing".

### 1.2 OpenHistoricalMap (openhistoricalmap.org)
- **What it does well:**
  - It is a crowd-sourced OSM fork with real topology at street scale (buildings, roads, admin boundaries), under a CC0 licence. [S]
  - Its date model is well thought out. `start_date` and `end_date` hold ISO dates that may be partial. At tile build time they are converted to `start_decdate` and `end_decdate`: a decimal year in which the month and day become the fraction (for example 15 March 44 BCE becomes -44.796448). Partial dates act as bookends (a start of "2000" means 1 Jan, an end of "2000" means 31 Dec). Very old dates compare with plain numeric filters. [V, OSM wiki]
  - The `@openhistoricalmap/maplibre-gl-dates` plugin (v2.0.0, CC0) rewrites the style's layer filters for a date. It uses the proleptic Gregorian calendar with no year zero in the date *string* (0.0 is 1 BCE as a decdate). It prefers the decdate properties because they are faster than parsing strings. [V]
- **What fails:**
  - Coverage is very uneven (dense in some US and European cities, empty elsewhere), and the UI shows no coverage, so an empty map looks like "nothing existed".
  - The time slider is a utilitarian widget: a year field plus a linear range slider whose bounds the user sets by hand. There is no sense of scale and no epochs. [U, the site returned 403 to the fetcher]
  - Each feature has one start and one end; uncertainty is collapsed to a single date for filtering. The original value is kept but not rendered. [V, wiki]
  - Mobile is usable but cramped. [U]
- **Timeline control:** A slider with a date entry field and adjustable range bounds. The play/animate function is basic. [U]
- **Uncertainty:** The data has EDTF-style ideas (`~`, `?`) in discussion, but they are not rendered. [V, wiki: "uncertainty should be considered", no approach given]
- **Model:** Non-profit and volunteer-run, CC0 data, OSM infrastructure.
- **Lessons:**
  - Adopt the decimal-year property technique.
  - Keep the original fuzzy value next to the filter value.
  - Render coverage and absence explicitly.
  - OHM CC0 data is a legally clean source for city-scale layers (Milan).

### 1.3 ChronoZoom (Microsoft Research and UC Berkeley, about 2010–2014)
- **What it does well:** It is the canonical "zoom from the Big Bang to a single day" interface. Time is a zoomable 2D canvas. Nested time "exhibits" (Cosmos > Earth > Life > Prehumans > Humanity) act as epoch bands that you zoom into continuously, which gives a strong sense of scale. It won a SXSW 2013 education award. [S]
- **What fails:**
  - There is no map: geography is absent, so it is a pure timeline.
  - It was built on Silverlight and later HTML5; the project is now effectively dormant, and the community site is unmaintained. [S, the repo API returned nothing, so status is unverified]
  - Content authoring was too open, so quality was uneven.
  - The deep zoom disorients without a persistent overview: you lose track of where you are in time.
- **Timeline control:** A continuous pan and zoom over a linear axis, with nested bands and a breadcrumb trail of the current epochs. [S]
- **Uncertainty:** None beyond fuzzy band edges. [U]
- **Model:** Grant-funded research, open source (Apache 2.0). [U]
- **Lessons:**
  - Linear-but-zoomable time with nested epoch bands works.
  - It needs a **breadcrumb or minimap overview** so the user never loses scale. Copy that principle, not the visual design.

### 1.4 Running Reality (runningreality.org)
- **What it does well:**
  - It is a "world history model" built from hundreds of thousands of crowdsourced, cited "factoids". It covers 3000 BC to 2000 AD and goes deep: cities, buildings, battles, everyday life. [V, site and FAQ snippets]
  - Its stepping controls (century / decade / year / month / day) are explicit time-resolution buttons ("100 10 Y M D"), which is a nice precedent for *temporal resolution as a first-class control*. [V]
  - It has 3D and walk modes. [V]
  - The desktop app lets users trace claims back to their citations. [S]
  - HN commenters found it stronger than GeaCron outside Europe. [S]
- **What fails:**
  - The desktop app is very heavy: about a 1.3 GB download, 8 GB RAM recommended, about 6 GB used. [S]
  - The web version is dense and engineer-designed; the visual hierarchy is weak.
  - Mobile is poor. [U]
  - It acknowledges "significant gaps" but does not visibly encode them. [S]
- **Timeline control:** Resolution step buttons plus a slider. [V partial]
- **Uncertainty:** The model is described as an "estimate" that improves with data, but how uncertainty is rendered could not be verified. [S]
- **Model:** Free and volunteer-run; a premium desktop tier is planned. Data licence not verified. [S]
- **Lessons:**
  - Make temporal resolution an explicit control.
  - Citations per claim are the right honesty model.
  - Never require a heavy client; DIORAMA must start in under 3 s on a CDN.

### 1.5 Seshat Global History Databank, World Map / Cliopatria
- **What it does well:**
  - Cliopatria is the best open polity-borders dataset available. [V, GitHub]
    - Coverage: 3400 BCE to 2024 CE, about 14k rows, more than 1,600 entities.
    - Format: a single GeoJSON (zipped), EPSG:4326.
    - Fields: `Name`, `Type` (POLITY | RELATION), `FromYear`/`ToYear` (integer, negative for BCE, **inclusive**), `Area`, `Wikipedia`, `Wikidata`, and an optional `SeshatID`.
  - Licence: **CC BY 4.0**. [V, LICENSE.md]
  - It is peer-reviewed: Scientific Data 12, 247 (2025). [S]
  - Seshat's viewer links polities to coded variables (social complexity and so on). [S]
- **What fails:**
  - There is no uncertainty field. The README says the data reflects "one version" of past territories and that historians disagree. [V]
  - Time is sampled at irregular timesteps, so borders "jump".
  - The viewer is an academic tool (Django and Leaflet style), functional rather than beautiful. [U, the site returned 403]
- **Timeline control:** A year slider with play. [U]
- **Uncertainty:** Only as caveats in the documentation. [V]
- **Model:** Academic grant funding; data under CC BY 4.0.
- **Lessons:**
  - **Use Cliopatria as the primary polity layer** (attribution required).
  - Wrap it in our own certainty metadata: default to "approximate" and refine per entity.
  - "RELATION" features (suzerainty, vassalage) are a natural fit for the "claimed / tributary" border class.

### 1.6 Chronas (chronas.org)
- **What it does well:**
  - Open source; claims "50M data points" covering rulers, cultures, religions, and populations from 2000 BC to 2000 AD.
  - Several thematic layers (ruler / culture / religion / population) over the same territory.
  - A bottom timeline cursor, a Wikipedia sidebar, and user curation. [S]
- **What fails:**
  - The provinces grid is a fixed, modern-ish set of provinces repainted per year. Borders are therefore quantised to provinces, which shows false precision in some places and too coarse a picture in others.
  - It loads slowly. Development is quiet since about 2019–2020. [S/U, repo not found under the guessed org]
- **Timeline control:** A horizontal timeline at the bottom (vis.js-style) with an event list and a year cursor. [S]
- **Uncertainty:** None. [U]
- **Model:** Free, open source, donations. [S]
- **Lessons:**
  - Thematic layers over one time cursor validate our layers selector.
  - The province-quantisation trap is a warning: a geometry model must allow multi-resolution, not a fixed grid.

### 1.7 Old Maps Online (oldmapsonline.org, Klokan / MapTiler)
- **What it does well:**
  - It searches *historical map scans* by place and date. The result list updates live as you pan or zoom, and a time slider narrows by date range. [S]
  - It shows the "time window" filter concept (a range, not an instant) for a discovery use case.
- **What fails:** It is not a reconstruction (it shows scans). Its newer version pushes accounts and premium features. [S]
- **Timeline control:** A dual-handle range slider (from–to). [S]
- **Model:** Freemium. MapTiler basemaps; the scans stay under the libraries' licences.
- **Lessons:**
  - Live "results in view" lists tied to the map viewport, which is exactly our "Meanwhile" panel pattern.
  - Old map scans can later become an optional overlay layer (IIIF / georeferenced XYZ).

### 1.8 Historic Borders (historicborders.app, open source)
- A MapLibre / Next.js app over `aourednik/historical-basemaps`, which is **GPL-3.0**. Note: that is a copyleft licence and a risk for mixing with our data. [V, GitHub API]
- It snapshots a handful of years (2000 BC to 1994) and its timeline snaps to the available snapshots.
- The README mentions an optional Gemini "AI" mode for country information. That is a runtime LLM, which we explicitly reject. [S]
- **Lesson:** Snapping to available data years is *honest* (you never interpolate silently) but jerky. Show the snapshot ticks on the timeline.

### 1.9 Other references (brief)
- **World History Encyclopedia maps** (worldhistory.org/maps): curated static maps per article; ad and membership supported. It lacks a continuous time model, but its editorial quality and citations are the tone to aim for. [S]
- **Google Earth Voyager:** guided "stories" that fly between places with cards. Shows that narrative tours lift engagement. It is not temporal (Timelapse covers only 1984 onward). [U, from memory]
- **Crusader Kings / EU4 map** (a game, not a competitor): HN users explicitly ask for "something like the CK3 map". Users want semantic zoom with richer detail per place.

### 1.10 Cross-cutting findings
| Problem seen | Where | DIORAMA response |
|---|---|---|
| Every border drawn with equal certainty | GeaCron, Chronas, Seshat | A certainty encoding on every polygon edge and fill |
| "Blank" is ambiguous (no polity vs. no data) | GeaCron, OHM | A distinct data-absence texture |
| No sense of temporal scale | OHM, GeaCron | Epoch bands, a breadcrumb, a log overview |
| No narrative after the click | GeaCron, Historic Borders | Entity pages with works, people, and sources |
| Heavy clients | Running Reality | Static PMTiles, lazy chunks, < 300 KB initial JS |
| Snapshot jumps hidden | Seshat, Historic Borders | Show snapshot ticks and "valid from/to" on hover |
| Licence traps (GPL data, proprietary) | historical-basemaps, GeaCron | Prefer CC0 / CC BY sources and keep a per-feature `source` attribute |

---

## PART 2: Design principles for DIORAMA (10)

1. **Time is the primary axis; the map is the stage.**
   - The timeline is always visible and never hidden behind a menu.
   - Changing time never moves the camera, and moving the camera never changes time. These are two orthogonal controls, each with its own zoom.
2. **Two independent semantic zooms.**
   - Geographic zoom picks the *spatial* level of detail (world polities > regional states > cities > buildings).
   - Temporal zoom picks the *temporal* level of detail (eon > era > century > decade > year > day): which events qualify, how dense labels are, and the step size.
   - Each data item carries both a `minZoomGeo` and a `minZoomTime` (an importance rank).
3. **Honesty is visible.** Every border, date, and attribution shows its certainty. "Unknown" is a rendered state, never a blank.
4. **Absence is information.**
   - A distinct texture means "no data in our sources".
   - A different neutral means "outside any polity, per sources".
   - A coverage index (per cell, per century) is shown on demand.
5. **Every claim has a source within two clicks.** Entity cards end with sources and licences, and the map has a permanent attribution footer.
6. **Instant, then rich.**
   - Above-the-fold interaction in under 2 s on 4G.
   - Scrubbing time stays at 60 fps on the timeline UI. The map may update at about 10–20 Hz during a scrub and settle crisply on release.
7. **Editorial, not dashboard.** Museum-catalogue typography, restrained colour, no gratuitous widgets, few icons, words over glyphs where space allows.
8. **Context, not just location.** "Meanwhile, around the world" is a peer of the map: it always answers "what else was happening at this time, at this resolution?"
9. **Deep-linkable state.** The URL encodes `t` (instant), the time window, the camera, the layers, and the selection. Every view is shareable and back-button safe.
10. **Mobile is not a shrink.** On mobile, the timeline becomes a thumb-operated bottom sheet and the panels become sheets. One-thumb scrubbing comes first.
11. **Static by construction.** No runtime servers, LLMs, or paid APIs. Everything is prebuilt (PMTiles, JSON shards, a search index) and cacheable forever with content hashes.
12. **Respect plural histories.** Show disputed names and claims side by side (exonyms and endonyms, contested areas). Avoid backward-projecting modern nation-states: label by contemporaneous name.

---

## PART 3: Timeline control proposal (13.8 Ga down to days)

### 3.1 Core model
- **The instant `t`** is a vertical needle: the "now" of the map. Polygons and the "Meanwhile" panel are evaluated at `t`.
- **The window `[t0, t1]`** is the visible span of the timeline axis, and it *is* the temporal zoom.
  - Event markers on the map show events within a sub-window around `t`: the **focus window**. Its width is about 1/20–1/50 of the visible span.
  - The focus window is drawn as a soft band around the needle, so "1500" at century zoom means roughly 1475–1525, and at day zoom means that day ± a few days.
- **Temporal resolution** is derived from the span: span ≥ 1 Ga gives eons; ≥ 10 Ma gives periods; ≥ 10 ka gives millennia; ≥ 500 y gives centuries; ≥ 50 y gives decades; ≥ 2 y gives years; otherwise months and days. Resolution drives tick labels, the event importance threshold, and the step size for the arrow keys.

### 3.2 Two stacked bands (desktop, about 96–120 px total)
1. **Overview strip (about 20 px, top):**
   - A fixed **piecewise-logarithmic** axis covering 13.8 Ga to the present: a log scale on "years before present". It visibly separates cosmic, geologic, human-prehistory, and historic time.
   - Epoch bands are coloured using the ICS chronostratigraphic colours, desaturated.
   - A bracket shows the current window. Dragging the bracket pans; clicking an epoch jumps there.
   - This is ChronoZoom's lesson: you never lose scale.
2. **Detail axis (about 60–80 px):**
   - A **linear** axis inside the current window, zoomable by wheel or pinch around the cursor, and pannable by drag.
   - **Linear in the detail band and log in the overview** avoids distorting durations where people read them, but still makes deep time navigable.
   - Content:
     - nested **epoch / period / dynasty bands** (two or three rows, labelled only when wide enough);
     - an event density "rug" or histogram (importance-weighted);
     - **snapshot ticks** where polygon data changes (data honesty);
     - the needle and the focus band.
   - Year labels use astronomical numbering internally but display as "1500 CE", "44 BCE", "65.5 Ma", or "4.54 Ga".
3. **A precision readout:** `1500 CE · century view · borders: Cliopatria 1500 snapshot`.

### 3.3 Interactions
- **Drag on the detail axis** pans the window and the needle moves with it. The needle stays centred ("film strip" mode) by default; it can be toggled to a free needle.
- **Dragging the needle** scrubs `t` without panning.
- **Wheel or pinch** zooms the time span around the pointer. **Double-click** zooms one level of resolution.
- **Keyboard:**
  - ←/→ step by one resolution unit; Shift multiplies the step by 10.
  - PageUp/PageDown change the resolution.
  - `T` focuses the year input.
- **The year input** accepts `1500`, `-44`, `44 BCE`, `1453-05-29`, `66 Ma`, and `4.5 Ga`.
- **Play** animates `t` at a speed in "resolution units per second", with an optional loop over the window (the 1450–1550 use case: set the window, press play, and the map stays still).
- **The scope selector** "Meanwhile" uses the same focus window.

### 3.4 Engineering notes
- Implement with `d3-scale` (scaleLinear and scaleSymlog / custom piecewise log) and `d3-zoom` on an SVG or Canvas element. No full `d3` import is needed.
- Hold the time state in a single store: `{t, span, center, resolution}`, all as float64 years (see §6).
- Keep the timeline UI at 60 fps. The map filter commits are throttled (see §5.1).

---

## PART 4: Visual encoding

### 4.1 Border certainty classes
| Class | Edge stroke | Fill | Notes |
|---|---|---|---|
| **Administered** (effective control) | Solid, 1.25–1.75 px, darker tint of the polity hue | Flat tint at about 35% opacity | The default for well-attested core territory |
| **Claimed / tributary / suzerainty** | Solid thin line plus an inner offset of a lighter hue | Diagonal hatching in the polity hue over a pale fill | Maps Cliopatria `RELATION` and vassals |
| **Contested** | Alternating two-colour dashes (both claimants' hues) | Cross-hatch of both hues | A label lists both names |
| **Approximate** (location known, extent fuzzy) | No hard stroke; a blurred halo edge (a wide line with line-blur) | Fill fades out at the edge | Used for nomadic or steppe polities and sparse sources |
| **Unknown / no data** | None | A neutral "paper" stipple / dot screen, desaturated | Absence of data, *not* absence of people |
| **Uninhabited / no polity per sources** | None | Plain base terrain (no tint) | Must differ from "unknown" |

- **Implementation in MapLibre:**
  - `line-dasharray` and `line-blur` are style properties.
  - Hatches use `fill-pattern` with small SDF-free sprites (MapLibre fill patterns are image-based, so pre-render a handful of 16–32 px hatch tiles in neutral grey and tint them by stacking a fill colour layer underneath).
  - The certainty class lives in the property `cert` (an enum 0–4) and drives the layers by filter.
- **Temporal certainty** (the start and end dates are fuzzy):
  - Fade the fill in or out over the uncertainty interval. A `fill-opacity` expression that interpolates on `t` between `from_early` and `from_late` gives "dawning" polities.
  - On hover, show "c. 1450 (±25 y)".

### 4.2 Typography (editorial, museum-grade)
- **Display / labels on the map:** a humanist serif with small caps for polity labels, letter-spaced (atlas convention).
  - Candidates (open licence, self-hostable woff2): **Cormorant / Cormorant SC**, **EB Garamond**, **Spectral**, or **Literata** for long reading.
  - Use the SIL OFL fonts converted to MapLibre glyph PBFs with `font-maker` or `build_pbf_glyphs`.
- **UI and body text:** a restrained grotesque or humanist sans: **Inter** or **IBM Plex Sans** (both OFL). Use tabular numerals for dates.
- **Hierarchy on the map:**
  - EMPIRES in spaced small caps, italic for regions and seas, roman for cities.
  - Label size scales with polity area and importance, not only with zoom.

### 4.3 Palette direction
- **Base:** warm paper (#F4EFE6 to #EAE3D6), ink (#1F1B16), and soft water (#C9D6D8 with low contrast). A dark "night archive" theme flips this to deep ink and parchment text.
- **Polity hues:** a muted, low-chroma categorical set of 12–16 colours (OKLCH lightness about 0.78–0.86, chroma about 0.05–0.08). Assign them by graph colouring so neighbours differ, and keep colours stable per entity across time (hash the Wikidata QID to a hue, then fix conflicts).
- **Accent:** a single vermilion or oxblood (#A23B2A) for the needle, the selection, and the "now".
- **Deep time:** ICS chronostratigraphic colours, desaturated about 40%, for the timeline bands only.
- **Avoid:** saturated SaaS blues, glassmorphism, and heavy drop shadows. Use hairline rules and generous margins, like a museum catalogue.

### 4.4 Mobile layout
- Full-bleed map. The **bottom timeline sheet** has three snap points:
  - **Collapsed:** a 56 px strip with the needle and the year.
  - **Default:** a 140 px strip with the overview and detail axes.
  - **Expanded:** the "Meanwhile" list.
- Scrubbing is one-thumb on the detail axis. Two-finger pinch on the timeline zooms time; pinch on the map zooms space.
- The entity card is a bottom sheet that replaces the timeline sheet. The year is still pinned in its header.
- The search and layers are two floating buttons at the top right; the layers open as a sheet.
- Haptic ticks on era boundaries where supported. Respect `prefers-reduced-motion`.
- Large tap targets (≥ 44 px). Labels thin out more aggressively on mobile.

---

## PART 5: Tech stack verification (as of 2026-12-09)

### 5.0 Versions (npm registry, `npm view`) [V]
| Package | Latest | Notes |
|---|---|---|
| maplibre-gl | **6.21.0** (2026-12-04) | v6.0.0 shipped about 2026-07-22. A 5.x line is still patched (5.24.1). |
| @maplibre/maplibre-gl-style-spec | 27.2.0 | |
| pmtiles (JS) | **4.5.0** | BSD-3-Clause |
| go-pmtiles CLI | v1.31.2 | Windows x86_64 and arm64 zips exist [V] |
| react / react-dom | **19.3.1** | |
| vite | **8.4.2** | engines: node ^20.19 or ≥ 22.12 (Node 25 OK) |
| @vitejs/plugin-react | 6.3.1 | |
| typescript | **7.0.2** | The **native (Go) compiler** (platform binary packages). TS 6.0.x is the last JS-based line. |
| d3 | 7.9.2 | Prefer only d3-scale **4.0.3**, d3-zoom **3.0.1**, d3-time-format 4.1.1 |
| vitest | **5.1.2** | engines: node ^22.12, ^24, or ≥ 26. **Node 25 is outside the declared range**, but the local test passed. |
| @playwright/test | 1.65.2 | |
| flatbush | 4.9.0 | |
| kdbush | 4.1.0 | |
| supercluster | 9.1.0 | |
| rbush | 4.0.1 | |
| deck.gl / @deck.gl/* | 9.4.2 | |
| edtf (edtf.js) | 5.0.0 | BSD-2-Clause |
| @openhistoricalmap/maplibre-gl-dates | 2.0.0 | CC0 |
| geojson-vt | 5.0.4 | |
| @maplibre/vt-pbf | 4.3.3 | |
| flatgeobuf | 4.7.0 | |
| @turf/turf | 7.5.1 | |
| @protomaps/basemaps | 5.7.2 | |

- **Machine:** Node v25.8.1, npm 11.21.1, Python 3.14.3.
- **Local checks** (in the scratch folder):
  - Vite 8.4.2 started on Node 25 in about 0.5 s.
  - Vitest 5.1.2 ran a test on Node 25 successfully (npm warns about engines only; it is not blocking).

### 5.1 MapLibre GL JS
- **v6 breaking changes** [V, migration guide]:
  - ESM-only (no UMD/CJS), and the default import is removed: use `import * as maplibregl` or named imports.
  - **WebGL2 is required** (the constructor throws `GPUInitializationError` otherwise).
  - `setWorkerUrl()` is needed with bundlers.
  - `map.transform` is removed.
  - Vector tiles are now *sliced* rather than overscaled (`zoomLevelsToOverscale`).
  - Event classes changed.
- **Globe:**
  - `projection: {type: 'globe'}` has been stable since v5.0.0. [V, roadmap]
  - v6.1 fixed fill and line layers rendering twice near the antimeridian and added `global-state` support in `projection.type`, sky, and light. [S]
  - Recommendation: globe at low zoom, Mercator at high zoom. The globe→Mercator transition near zoom 5–6 is automatic in globe mode. [U, verify visually]
- **Time filtering. Finding from the v6.21 source code (`src/style/style.ts`)** [V]:
  - `map.setFilter(layerId, expr)` calls `_updateLayer()`, which marks the layer's **source for 'reload'**.
  - Changing a `global-state` value used in a **filter or layout** also adds the source to `sourceIdsToReload` and calls `_reloadSource()`.
  - Either way, **every visible tile of that source is re-parsed and re-bucketed in the web workers.** It is correct and works (OHM does exactly this), but it is not free.
  - Expected cost: tens to hundreds of ms per change for a heavy polygon source. [U, inference, not benchmarked]
  - Paint-only global-state references call `_updatePaintProperty`. Data-driven paint (reading `['get','from']`) generally requires a relayout too. [V partial]
  - **feature-state** (`setFeatureState`) updates paint attributes on the main thread without re-parsing, but needs per-feature calls and a `promoteId` or numeric id, and only applies to *paint* (not filter or layout). The cost is O(features touched).
- **Recommended technique:**
  1. Store `from` and `to` as **float64 numeric properties** in the tiles (astronomical decimal years). Make the filter `['all', ['<=', ['get','from'], ['global-state','t']], ['>', ['get','to'], ['global-state','t']]]`, with `global-state` available since about v5.6.0 [S], or use plain `setFilter` with literals. Both reload the source; global-state is cleaner and serialisable.
  2. **Quantise the commit:** precompute the sorted set of all change points (`from`/`to` values) per source. While scrubbing, map `t` to the *latest breakpoint ≤ t* and only commit when that changes. MapLibre already skips unchanged global-state (`deepEqual`). For Cliopatria-scale data most scrub frames then cost zero.
  3. **Throttle** commits to rAF plus about 80–120 ms during an active drag. Commit immediately on release.
  4. **Partition sources by era** (for example deep time, ancient, medieval, early modern, modern as separate PMTiles or source-layers), so a reload touches only the active era's tiles. Set the era layers' `visibility` from the app.
  5. Keep polygon tiles **lean**: simplify per zoom, keep the attributes minimal (`id`, `from`, `to`, `cert`, `hue`, `name_key`), and load the names and details from JSON shards by id.
  6. For the event and marker layers (small, dynamic), consider a client-side `GeoJSONSource` with `updateData` (diffs), filtered in JS with a spatial and temporal index (flatbush plus a sorted time array). That avoids the tile reload entirely.
  - Also: float properties in MVT are stored as float or double values, which is fine. Numeric comparisons via `['get']` work on any vector source. The Mapbox-era performance advice (use `minzoom`/`maxzoom` so filters are not evaluated on irrelevant features) still applies. [S]

### 5.2 PMTiles and static hosting
- **The `pmtiles` JS library (4.5.0)** provides a `Protocol` registered with `maplibregl.addProtocol('pmtiles', protocol.tile)`. It fetches a header and directory, then the tiles, via **HTTP Range requests**. [V version; API from docs, S]
- **Hosting:**
  - Any static host that honours `Range` and serves the file *without on-the-fly compression* works.
  - Docs recommend **Cloudflare R2** (no egress fees; HTTP/2). CORS must allow `GET`, `HEAD`, and the `Range` and `If-Match` headers, and expose `ETag`. [V, docs]
  - GitHub Pages: the 1 GB repo limit applies; range support is commonly reported as working. [S/U]
  - Amazon S3, Azure, B2, and DigitalOcean Spaces are HTTP/1.1 only. [V, docs]
  - Avoid hosts or CDNs that gzip the `.pmtiles` response transparently, because that breaks byte offsets. PMTiles tiles are already compressed internally. [U, common knowledge]
  - Cloudflare Pages has a 25 MiB per-file limit; use R2 for large archives. [U]
- **Vite dev server supports range requests** [V, tested locally]:
  - Vite 8.4.2 served `public/test.pmtiles` with `Range: bytes=100-199`, returning `206 Partial Content`, `Content-Range: bytes 100-199/200000`, and `Accept-Ranges: bytes`.
  - Note that it returned an empty `Content-Type`, which is harmless.
- **Build:** use `pmtiles` CLI (go-pmtiles) `convert` (MBTiles → PMTiles), `extract` (for a subset of the Protomaps basemap), and `verify`.

### 5.3 Tile building on Windows (this machine)
- **Machine checks** [V]:
  - `java -version` gives **Java 1.8.0_451**, too old for planetiler.
  - `wsl -l -v` reports **WSL not installed**.
  - `docker --version` gives **not found**.
  - Neither `tippecanoe` nor `ogr2ogr` is on PATH.
- **tippecanoe** (felt, latest 2.79.0, 2025-07): no native Windows build; the README mentions nothing about Windows. It needs WSL, Docker, or MSYS2/Cygwin compilation, so it is **not available here**. [V]
- **planetiler** (v0.11.2, released 2026-12-08) [V]:
  - The jar now **requires Java 25+**.
  - **But** it ships a **single-file Windows launcher** (`planetiler_windows_amd64.zip`) with a bundled minimal JRE, so no Java install is needed. SmartScreen may warn about the unsigned exe.
  - Its custom-map YAML profiles accept **GeoJSON**, shapefile, GeoPackage, and OSM sources, and it writes PMTiles directly. **Recommended primary builder.**
- **freestiler** (PyPI 0.3.0, MIT/ISC): a "Rust-powered MLT/MVT vector tile engine for Python" by Kyle Walker. It is a pip-installable alternative inside a venv. It is new, so confirm PMTiles output and attribute typing before relying on it. [V existence and summary; capabilities U]
- **Pure JS fallback:**
  - `geojson-vt` 5.0.4 plus `@maplibre/vt-pbf` 4.3.3 to encode MVT, and the `pmtiles` writer: the JS lib is read-oriented, so write a small writer script or use go-pmtiles `convert` from MBTiles/dir.
  - Python `pmtiles` 3.8.1 has a writer, and `mapbox-vector-tile` 2.2.0 encodes tiles.
  - Fine for the small polygon sets (about 14k Cliopatria rows) and good for CI. Simplification quality is worse than tippecanoe's.
- **Recommendation:**
  1. planetiler.exe with YAML profiles (no admin, no global install, kept in a `tools/` folder that is gitignored) **or** a Node script with geojson-vt for small layers.
  2. go-pmtiles.exe for convert, extract, and verify.
  3. Add a GitHub Actions Linux job using tippecanoe as the "gold" builder later, if needed.

### 5.4 React, Vite, TypeScript, and testing
- React 19.3 and Vite 8 (Rolldown-based bundler [U]) with @vitejs/plugin-react 6.3.1. Fine on Node 25 (tested).
- **Vitest 5.1.2 declares engines that exclude Node 25** (an odd-numbered, non-LTS release). It worked locally, but pin **Node 24 LTS** in `.nvmrc` / `engines` and CI to stay in the supported matrix.
- **TypeScript 7.0.2** is the native Go compiler, which makes type-checking fast.
  - Risk: tools relying on the TS JS compiler API (typescript-eslint, some `vite-plugin-dts`/`ts-morph` uses) may need **TypeScript 6.0.x** side by side. [U, check compatibility at scaffold time]
  - Vite does not type-check; run `tsc --noEmit` separately.
- Use only `d3-scale` and `d3-zoom` (plus `d3-selection` as a dependency of d3-zoom), not the full `d3`.
- Playwright 1.65.2 for e2e tests: the reference journey, URL state, and visual snapshots of the timeline. WebGL in headless Chromium works with SwiftShader; it is slow but fine.

### 5.5 Spatial indexes
- `flatbush` 4.9.0: static, packed Hilbert R-tree. Best for build-once event bboxes; it can be serialised to an ArrayBuffer in the build and shipped as a binary shard.
- `kdbush` 4.1.0: static points. `supercluster` 9.1.0, built on kdbush, clusters markers per zoom. Its time filter must be applied *before* clustering, or with one index per time bucket.
- `rbush` 4.0.1: a dynamic R-tree. Only needed if the data mutates at runtime; it is probably unnecessary.
- **Recommendation:**
  - Use flatbush for geography and a sorted `Float64Array` of `from`/`to` (or an interval tree per shard) for time.
  - Intersect the two by id bitsets.
  - Run supercluster on the per-frame result only when the point count exceeds about 2k.

### 5.6 deck.gl (9.4.2)
- **Pros:**
  - GPU-side filtering with `DataFilterExtension` (`filterRange` on numeric attributes, so time filtering costs **no re-upload**: ideal for scrubbing events).
  - `ArcLayer` and `TripsLayer` for animated trade routes and journeys.
  - Works interleaved with MapLibre (`@deck.gl/mapbox` `MapboxOverlay` with `interleaved: true`; `@deck.gl/maplibre` is now recommended for MapLibre v4.5.1, v5, and v6). MapLibre globe is documented as supported. [S]
- **Cons:**
  - Bundle weight: roughly +300–500 KB minified for core + layers + luma. [U]
  - On globe, TextLayer and non-billboard IconLayer do not render with default back-face culling. [S]
  - A second rendering system to style consistently.
- **Recommendation:** **Not in the MVP.**
  - Do polygons, labels, and points in MapLibre (with the commit quantisation above).
  - Add `@deck.gl/maplibre` plus `DataFilterExtension` as a lazily loaded chunk in a later milestone for (a) animated arcs and routes and (b) dense event layers (≥ 50k points) where per-frame GPU time filtering matters.

---

## PART 6: Internal time representation (no JS `Date`)

### 6.1 Proposal: `TimePoint` = astronomical decimal year (float64) + precision + uncertainty
```ts
type Year = number;            // float64, astronomical numbering: 1 BCE = 0, 2 BCE = -1, 1500 CE = 1500
                               // fraction = position within year (proleptic Gregorian), as OHM decdate
enum Precision { Ga, Ma100, Ma10, Ma, ka100, ka10, ka, Century, Decade, Year, Month, Day }
interface TimePoint { y: Year; p: Precision; }
interface TimeSpan  {
  from: Year; to: Year;          // canonical filter values (half-open [from, to))
  fromEarly?: Year; fromLate?: Year;   // fuzzy start window (EDTF ~ ? / intervals)
  toEarly?: Year;   toLate?: Year;
  p: Precision;
  edtf?: string;                 // original source literal, kept verbatim
  calendar?: 'gregorian' | 'julian';  // source calendar; values normalised to proleptic Gregorian
}
```
- **A single float64 axis** from -1.38e10 to +2.1e3 years. Float64 has about 15–16 significant digits.
  - Precision at 13.8 Ga is about 1e-6 years (around 30 s): ample.
  - At 2000 CE the precision is about 1e-13 years: sub-millisecond.
  - So one number type works for deep time and days. **No separate Ma/Ga storage is needed**; Ma/Ga are *display* units only, via `formatYear(y, p)`.
  - (Deep-time sources say "66 Ma = 66 million years before present". Convert with BP = 1950 CE for radiocarbon "BP" or present = 2000 for geologic; record which convention in metadata.)
- **Display mapping:**
  - y ≤ 0 is shown as `${1 - y} BCE`.
  - y ≥ 1 is shown as `${y} CE`.
  - |y| ≥ 10,000 ago is shown as "12.9 ka". ≥ 1e6 is shown as "66 Ma"; ≥ 1e9 is shown as "4.54 Ga".
- **Tile encoding:**
  - MVT stores `double` values natively, so `from` and `to` go into tiles as doubles. Use ±1e15 sentinels for open-ended ranges, rather than null, so the filters stay simple.
  - Note: Cliopatria `FromYear`/`ToYear` are *inclusive integer historical years with negative = BCE*. Verify whether -1 means 1 BCE (likely, with no year zero). Convert them to astronomical half-open: `from = FromYear < 0 ? FromYear + 1 : FromYear`, and `to = (ToYear < 0 ? ToYear + 1 : ToYear) + 1`. [U, confirm convention against the paper]
- **Day precision:** `y = year + (dayOfYear - 1 + timeOfDay) / daysInYear(year)`, with a small pure function (proleptic Gregorian). Julian-dated sources are converted at ingestion (a JDN-based converter, about 30 lines).

### 6.2 Libraries
- **edtf.js (`edtf` 5.0.0, BSD-2-Clause)** [V version and licence; README]:
  - Supports EDTF / ISO 8601-2 levels 0–2: uncertain `?`, approximate `~`, unspecified `X`, intervals, sets, seasons, and negative years.
  - The experimental level 3 / "Y" years cover large years. Each object exposes `min` and `max` as JS epoch milliseconds, so it is bounded by the JS Date range, about ±273,790 years. [U, inferred from the `min`/`max` primitive semantics. Do not rely on it for Ma/Ga.]
  - **Use it at build time only** to parse source literals into `fromEarly`/`fromLate` etc. **Do not ship it to the client.**
- `@openhistoricalmap/maplibre-gl-dates` 2.0.0 (CC0): a useful reference implementation for decdate conversion and filter rewriting. Our own 50-line filter builder is simpler, so it is not needed as a dependency.
- No mainstream JS library handles the geologic time scale. Ship a small static JSON of ICS chronostratigraphic units (name, start Ma, end Ma, colour). The ICS chart data is published by the International Commission on Stratigraphy; check its terms before use. [U]

---

## PART 7: Recommended stack (summary)
- **Runtime:** React 19.3, Vite 8.4, TypeScript 7.0 (with 6.0 for lint tooling if needed), maplibre-gl 6.21 (globe), pmtiles 4.5, d3-scale 4 and d3-zoom 3, flatbush 4.9, kdbush 4.1 / supercluster 9.1 (optional).
- **Tests:** Vitest 5.1 and Playwright 1.65 on **Node 24 LTS**.
- **Build pipeline:**
  - Python 3.14 (venv) or Node scripts.
  - edtf 5.0 for date parsing.
  - planetiler.exe 0.11.2 (bundled JRE) or geojson-vt + vt-pbf for small layers.
  - go-pmtiles 1.31.2.
  - Protomaps basemap extract (`@protomaps/basemaps` 5.7.2 styles) with a custom muted "paper" theme.
- **Data:**
  - Cliopatria (CC BY 4.0) for polities.
  - OpenHistoricalMap (CC0) for city-scale features.
  - Wikidata (CC0) for events, people, and works, plus Wikipedia links.
  - Avoid `aourednik/historical-basemaps` (**GPL-3.0**) unless the licence is accepted.
- **Later:** @deck.gl/maplibre 9.4 for arcs and GPU-filtered dense events.

## PART 8: Risks
1. **Filter reload cost while scrubbing.** Both setFilter and global-state filters re-parse source tiles (confirmed in the source code). Mitigate with breakpoint quantisation, throttling, era-partitioned sources, and lean tiles. **Benchmark early** with the full Cliopatria set on a mid-range phone.
2. **WebGL2 is mandatory in MapLibre v6.** Old iOS and Android devices fail. Show a graceful static fallback (an image plus text) on `GPUInitializationError`.
3. **Data honesty debt.** Cliopatria has no certainty field. The defaults and the curation workload for `cert` classes are significant, and an "approximate by default" policy is needed.
4. **Licences:** CC BY attribution UI; GPL datasets; Wikipedia text is CC BY-SA, so excerpts force share-alike on the content: link rather than copy, or isolate the excerpts.
5. **Tooling on Windows:** no WSL, Docker, or Java 25. Planetiler's bundled launcher may hit SmartScreen or corporate policy blocks; the JS fallback is weaker at simplification.
6. **Node 25 is outside the Vitest engine range.** Pin Node 24 LTS.
7. **TS 7 native compiler and ecosystem compatibility** (lint, dts plugins).
8. **Globe edge cases** (antimeridian, poles, label placement) and the globe→Mercator transition interacting with the polygon fills.
9. **Hosting range requests:** a CDN gzip or transform layer can corrupt PMTiles reads. Test on the actual host. R2 is the recommended host for large archives.
10. **Deep-time content is thin** compared with historic content. The timeline must still feel meaningful at Ga scale (geologic bands, continental-drift basemaps are a later, licensed-data question).

## Sources
- MapLibre v5→v6 migration guide: https://maplibre.org/maplibre-gl-js/docs/guides/v5-to-v6-migration-guide/
- MapLibre globe roadmap: https://maplibre.org/roadmap/maplibre-gl-js/globe-view
- MapLibre style spec, state: https://maplibre.org/maplibre-style-spec/state/
- MapLibre global-state filter example: https://maplibre.org/maplibre-gl-js/docs/examples/filter-layer-symbols-using-global-state/
- maplibre-gl 6.21.0 source, `src/style/style.ts` (inspected locally)
- OHM dates and times: https://wiki.openstreetmap.org/wiki/OpenHistoricalMap/Dates_And_Times
- maplibre-gl-dates README: https://cdn.jsdelivr.net/npm/@openhistoricalmap/maplibre-gl-dates@1.3.0/README.md
- Cliopatria: https://github.com/Seshat-Global-History-Databank/cliopatria (LICENSE.md is CC BY 4.0)
- PMTiles cloud storage: https://docs.protomaps.com/pmtiles/cloud-storage
- planetiler README and releases: https://github.com/onthegomap/planetiler
- tippecanoe: https://github.com/felt/tippecanoe
- freestiler: https://walker-data.com/freestiler/
- edtf.js: https://github.com/inukshuk/edtf.js
- deck.gl MapLibre integration: https://deck.gl/docs/api-reference/maplibre/overview and https://deck.gl/docs/whats-new
- HN thread on GeaCron (2025): https://hn.svelte.dev/item/45990934
- Running Reality: https://www.runningreality.org/ and https://runningreality.org/app/compare.jsp
- ChronoZoom: https://www.microsoft.com/en-us/research/project/chronozoom/
- Chronas: https://news.elearninginside.com/chronas-map-of-history-50-million-data-points/
- Old Maps Online / MapTiler: https://maptiler.com/story/oldmapsonline
- historical-basemaps (GPL-3.0): https://github.com/aourednik/historical-basemaps
- Historic Borders: https://github.com/nrgapple/historic-country-borders-app
