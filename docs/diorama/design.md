# DIORAMA: spatiotemporal map, product design

> **Status:** Approved by the owner on 2026-12-09, with the M0 gate recommendations D1–D8 (`m0-gate.md`). (Revision 3.3: revision 3.2 was approved by independent architecture review on the fifth round; 3.3 adds Italian and English and the measured numbers, and approved by independent review after one round of corrections)

Requirements are defined in [`PRODUCT.md`](../../PRODUCT.md) (`PRD-*` IDs). Evidence for the numbers below comes from the M0 feasibility spike in [`spike/`](../../spike/) and the M0 research notes in [`docs/research/`](../research/). Section 6 lists what changed in each revision.

## 1. Requirements: what and why

Curious readers, students and teachers want to see history the way they see a place on Google Earth: move anywhere, at any date, and understand what was there, what changed, and what happened elsewhere at the same moment. Today they get either one static map per date with every border drawn as certain, or a timeline with no geography.

DIORAMA must deliver:

- A full-screen map and an always-visible timeline as the two primary controls (`PRD-NAV-*`).
- Two independent zooms: map zoom changes geographic detail, timeline zoom changes temporal detail (`PRD-NAV-02/03`, `PRD-EVT-02/03`).
- Borders and events from real, licensed data, with sources, date precision and uncertainty always reachable (`PRD-GEO-*`, `PRD-TRU-*`).
- "What is happening here" and "Meanwhile, around the world" at every date, balanced across regions and domains (`PRD-MWA-*`).
- One timeline from the Big Bang to today, with a renderer that fits each era (`PRD-DTM-*`).
- A static site, cheap to run, with no runtime backend, LLM or paid API, and a reproducible build (`PRD-PLT-*`).

Out of scope is listed in `PRODUCT.md`. In particular: no interpolated or animated border shapes, no user accounts, no runtime AI.

## 2. User experience

**Opening.** The reader lands on a globe at 1500 CE with a 200-year timeline window.

- Polities of 1500 are coloured in muted print tones with soft reconstructed edges.
- Land where the sources record no polity is stippled paper. The legend says "no polity recorded in the sources" and never presents it as empty land.
- In M1 to M3 the borders source (Cliopatria) cannot tell "no data" from "no polity", so both show as this one state. `PRD-GEO-04` is partly met until a source that marks surveyed-but-unclaimed land is added (section 5).
- About a dozen of the world's most relevant events of the focus window appear as dots with italic labels.
- The right-hand panel lists "What is happening here" and "Meanwhile, around the world". It starts collapsed to its handle, so the map keeps at least 75% of the screen (PRD-NAV-01), and opens from the handle or when a content task (M2, M3) has something to show. When open on a wide screen, the map area narrows beside it, so the panel never covers map labels.
- On a phone the panel is a bottom sheet with a labelled handle ("Here & meanwhile"), and the timeline stays visible.

**Timeline.** The bottom bar has three parts:

1. The current date in large serif type. Clicking it accepts typed dates: `1500`, `44 BCE`, `66 Ma`, `4.5 Ga`.
2. An overview strip covering 13.8 billion years on a log scale, with era bands (Cosmos, Precambrian, Paleozoic and Mesozoic, Cenozoic, Prehistory, History). A bracket marks the visible window. Clicking a band jumps there.
3. A linear detail axis centred on a fixed needle.
   - Dragging moves time.
   - The wheel, pinch, or `+`/`-` changes the window from billions of years down to two days.
   - The window width sets the temporal resolution label, for example "viewing decades".
   - A shaded band around the needle shows the focus window: the slice of time whose events are on the map, 1/20 of the window.
   - Under the axis, a density strip shows where events are, and small red ticks mark years in which a border changes in the data.

Play advances the needle at 1/12 of the window per second. Arrow keys step, space plays, and the axis is a focusable slider with a readable value.

**Independence (INV-1).** Panning or zooming the map never changes the date, the window or the resolution. Moving or zooming the timeline never moves the map.

Only actions whose purpose is to go somewhere move the map: picking a "Meanwhile" event, a search result or a compared area. A "Meanwhile" pick or a compared area keeps the date. A search result for a dated item also sets the date to that item, because the reader asked for that item.

**Borders through time.** When the needle crosses a year in which a border changes in the data, polygons switch to the new state at once. No shape is ever interpolated (INV-4). While the reader drags, the map follows at least every 120 ms and always settles on the final year.

**Zooming in.** As the map zooms from world to continent to region to city, more events appear, chosen by relevance. At most one event marker is drawn per screen cell (about 128 px). A marker hiding others shows a halo sized by the hidden count. Polity labels go from large states to small ones.

Zooming the timeline in shows finer events. An item is shown only when its date precision is at most half the window. A "15th century" item therefore appears on windows of 200 years or more, and never pretends to be a 1495 event.

**Selecting.** Clicking an event opens its detail at the top of the panel:

- title, short description, domain and region;
- "When", written at the source's precision, with a note such as "dated only to the decade", and the original calendar when it was converted;
- "Where";
- "Sources", each with a link;
- a verification mark: "unreviewed", "cross-checked" or "reviewed".

Clicking a place, such as Santa Maria delle Grazie, opens the place view: its history as a list of dated items through time (built, The Last Supper painted, and so on), each selectable, plus sources. Place markers are drawn from zoom 11. At lower zoom a place is reached through the panel or search.

Clicking a polity outlines it. The panel shows its name, the years this shape is valid, its source with licence, and its Wikidata link.

**Meanwhile.** "Meanwhile" lists events in the same focus window outside the area of interest:

- Below zoom 3, in either projection, the area of interest is the macro-region (3.7) under the map centre. If the centre is over the sea, it is the nearest region. "Here" lists that region and "Meanwhile" lists the others.
- From zoom 3, the area of interest is the screen.
- No region fills more than half of the list. The list may be shorter rather than break that rule.
- Clicking an item flies there and keeps the date.
- Compare mode (M3) splits the screen into two or more synchronised maps that share one timeline.

**Deep time.**

- Before 4.54 billion years ago there is no map at all. A dark cosmological view states the age of the universe, says that Earth has not formed yet, and cites its sources.
- In geological time modern geography is hidden. The reader sees reconstructed coastlines for the nearest available time slice, with the slice age and model named on screen. Where no reconstruction exists, a note says so.
- From 3 million years ago to 3400 BCE, modern coastlines are shown for orientation, with a note that no political borders exist in the sources.

**Empty, failed and limited states.**

- **Empty.** When every piece of data needed for the focus window loaded and nothing matches, the panel says "No recorded events in this window. That is a gap in the data, not proof that nothing happened."
- **Load failure.** If an event chunk or a polity tile needed for the current view fails to load, the panel shows "Some data could not be loaded. Retry" instead of the empty text, and the "Meanwhile" list is marked "partial". Polity tiles that failed are drawn with a distinct grey "not loaded" hatch, never with the "no polity recorded" stipple. Retry reloads only the failed pieces (mechanism in 3.6).
- **No WebGL2.** A static page explains the requirement and lists the datasets.
- **Shared URLs.** A URL restores date, window, centre, zoom, projection, layers and selection. A selection loads its own detail record, even when the item is outside the loaded data. Invalid values fall back to defaults field by field. An ID that no longer exists, for example a merged Wikidata item, follows the redirect map. If the ID cannot be resolved, the selection is dropped with a notice.

## 3. Technical design and choices

### 3.1 Stack

| Choice | Version | Reason | Main cost |
|---|---|---|---|
| React + TypeScript + Vite | React 19.3, TS 7.0, Vite 8.4 | Standard, fast build, typed contracts shared by app and engine | TS 7 is new; lint uses oxlint, which does not need the TS 5 API |
| MapLibre GL JS | 6.21 | Open source; globe and flat projections; vector tiles; no API key | Requires WebGL2. The ESM build needs `setWorkerUrl` to a same-origin worker file (spike) |
| PMTiles (protomaps) | 4.5 | One static file per layer, HTTP range reads, any static host | The host must honour range requests and must not recompress |
| Flatbush | 4.9 | Static spatial index, tiny, fast | Rebuilt per data chunk |
| d3-scale, d3-zoom (not all of d3) | 4.0, 3.0 | Timeline scales and gestures | None significant |
| Vitest, Playwright | 5.1, 1.65 | Unit and engine tests; real-browser journey, screenshots, budgets | Headless WebGL uses SwiftShader; budgets run on the GPU project |
| Python 3.14 + pyogrio (bundled GDAL 3.12) + shapely | pinned in `pipeline/requirements.txt` | Reads every source format and writes PMTiles on Windows without tippecanoe, WSL or Docker (spike-verified) | GDAL's vector-tile writer simplifies less finely than tippecanoe |
| Node | 24 LTS, pinned in `.nvmrc`; 25 tolerated locally | Vitest supports up to 24 | None |

There is no backend and no database at runtime. PostGIS is not used: the largest source (Cliopatria, 13,246 rows, 177 MB) processes in minutes with pyogrio. Planetiler is the fallback if GDAL tiling quality proves insufficient.

### 3.2 Time model (INV-2)

**One number.** Every instant is one float64 **astronomical decimal year**: 1 CE = 1, 1 BCE = 0, 100 BCE = -99. Deep time uses the same axis, with "present" fixed at 2000.0, so 66 Ma is `2000 - 66e6`. This keeps sub-day resolution at historic magnitudes and about one year at the Big Bang. JavaScript `Date` is not used in the engine or the data.

**Fractions.** A calendar date converts to a fraction by day of year:

```
year + (dayOfYear - 1) / daysInYear
```

`daysInYear` is 366 in proleptic Gregorian leap years, else 365. Display inverts the same rule. One module, `packages/time`, owns both directions. The pipeline (Python) is tested against shared fixture files of the TypeScript module's outputs, so the two cannot drift.

**Precision** is stored as `precisionYears`, a span in years. A label is derived from it. The mapping from Wikidata `timePrecision` is:

| Wikidata | 14 | 13 | 12 | 11 | 10 | 9 | 8 | 7 | 6 | 5 | 4 | 3 | 2 | 1 | 0 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Span | second | minute | hour | day | month | 1 | 10 | 100 | 1e3 | 1e4 | 1e5 | 1e6 | 1e7 | 1e8 | 1e9 |

Days, hours, minutes and seconds all store as one day.

**Buckets.** A coarse value covers its whole bucket, with ordinal buckets for centuries and millennia. The Nth century CE is `[100(N-1)+1, 100N+1)`. In astronomical years the Nth century BCE is `[-100N+1, -100(N-1)+1)`. So 100 BCE (-99) falls in the 1st century BCE, `[-99, 1)`. Wikidata writes the 15th century as either 1401 or 1500; both map to `[1401, 1501)`. Decades are `[10k, 10k+10)`. Values with a precision of 10,000 years or coarser cover a bucket centred on the value.

**Display rules** (implemented in `packages/time`, cases in `packages/time/fixtures/`):

- A value is written as "years ago" when it lies 10,000 years or more before present, before or after rounding. It is rounded to its precision, or to its own order of magnitude when the precision is coarser than the age, so it never rounds to zero. The unit follows the larger of the age and the precision (the precision counts up to ten times the age), and moves up when display rounding reaches 1,000: 999,950 years at 100,000-year precision reads "1 million years ago", and 400,000 years at 1-million-year precision reads "0.4 million years ago". Decimals never go below the rounding step and are capped at one (thousand, million) or two (billion).
- A coarse deep-time precision on a recent value is written as its millennium.
- English decades read `1490s`; Italian decades read `1490–1499`. The decade `[0, 10)` reads "1 BCE–9 CE". BCE decades read oldest first: "11–2 BCE".
- The precision table (`precisions.json`) and every formatting, parsing and bucket case are shared JSON fixtures, so the pipeline uses the same numbers.

**Epoch per source.** Each source records whether its "years ago" values count from 1950 (radiocarbon BP) or from 2000. The pipeline converts to astronomical years with that source's epoch.

**Calendars.** The conversion rule is set per source and fetch path, never by a cut-off year:

| Source | Fetch path | Calendar-model flag | Rule | `calendarNote` |
|---|---|---|---|---|
| Wikidata | Query service (`timeValue`) | Gregorian (Q1985727) | Already proleptic Gregorian, XSD 1.1 years (1 BCE = `0000`, 100 BCE = `-0099`): use as written | none |
| Wikidata | Query service (`timeValue`) | Julian (Q1985786) | Already converted by the service: use as written. The flag names the calendar of the original entry | `julian` |
| Wikidata | JSON (`wbgetentities`, `wbgetclaims`, `Special:EntityData`, the dump) | Gregorian | No year 0 (100 BCE = `-0100`): a negative year Y becomes Y + 1 | none |
| Wikidata | JSON | Julian | As above, then Julian to Gregorian when the precision is a day. A coarser value is kept as written | `julian` |
| NOAA NCEI significant earthquakes | HazEL API `year`, `month`, `day` | none | Kept as given, never converted. Before 1923, `uncertainty` grows by that year's gap | `unstated` |

`pipeline/calendar.py` implements these rules. `calendarNote` is a stable key that the app translates ("Julian in the source", "calendar not stated in the source"). `uncertainty` is in years.

Evidence (issue #5), fetched on 2026-12-09 and committed raw in `fixtures/raw/calendar/` with `calendar.lock.json` (source URL, request, retrieval date, licence, sha256). `pipeline/tests/test_calendar.py` proves each line on those files:

- **Meiō earthquake, [Q4549898](https://www.wikidata.org/wiki/Q4549898) P585.** JSON: `+1498-09-20`, Julian. Query service: `1498-09-29`, flag still Julian. The service converts, so the spike's 9-day gap with NOAA is the calendar gap.
- **Acts of Union 1707, [Q193515](https://www.wikidata.org/wiki/Q193515) P585**, the British date. JSON holds two statements: `+1707-05-01` Julian and `+1707-05-12` Gregorian. The query service returns `1707-05-12` for both. The JSON rule gives 12 May 1707 for both.
- **Julius Caesar's birth, [Q1048](https://www.wikidata.org/wiki/Q1048) P569, 100 BCE.** JSON `-0100-07-13` (Julian, day) reads `-0099-07-11` in the query service, two days earlier. Every statement written `-0100` gives -99; the Julian `-0102` statement gives -101 through both paths.
- All 7 statements of the three items give the same date, precision and flag through both paths. `wbgetclaims` returned the same claims as `wbgetentities` at fetch time.
- The [Wikibase RDF format](https://www.mediawiki.org/wiki/Wikibase/Indexing/RDF_Dump_Format) documents this: the simple value is converted to proleptic Gregorian "if the value can be converted", 1 BCE is `+0000` in RDF and `-0001` in JSON, and "the calendar model is the original values calendar model".
- **Unverified:** whether the query service converts a Julian value coarser than a day. Q1048's month-precision `-0100-07-12` reads `-0099-07-01`, which cannot tell. So the JSON rule keeps coarse Julian values as written.
- **NOAA.** The [HazEL API](https://www.ngdc.noaa.gov/hazel/hazard-service/api/v1/earthquakes?minYear=1692&maxYear=1692) gives Meiō (ids 653, 7383) as 1498-09-20, Dover Straits (id 771) as 1580-04-06 and Port Royal, Jamaica (id 1126) as 1692-06-07. All three are the Julian dates of the original records. Port Royal falls after 1582, so NOAA follows no cut-off year. NOAA's [metadata record G012153](https://www.ncei.noaa.gov/metadata/geoportal/rest/metadata/item/gov.noaa.ngdc.mgg.hazards:G012153/xml) says events "can also be listed twice when the dates are recorded in different sources according to the Julian or the Gregorian calendars". Each NOAA date is in its source's calendar, and NOAA does not say which.
- **NOAA decision (issue #5).** Keep the date, mark it `unstated`, and widen `uncertainty` by the year's gap before 1923, the year of the last national switch (Greece). That year bounds the uncertainty only; it never selects a conversion. NOAA asks to be cited as "National Geophysical Data Center / World Data Service (NGDC/WDS): NCEI/WDS Global Significant Earthquake Database. NOAA National Centers for Environmental Information. doi:10.7289/V5TD9V7K [access date]". Licence: public domain. NCEI's [Open Data Policy PD-10-2-02](https://www.ncei.noaa.gov/sites/default/files/2023-12/NCEI%20PD-10-2-02%20-%20Open%20Data%20Policy%20Signed.pdf), section 4.a, says "Environmental data and information produced by NOAA or any Federal agency ... are in the public domain in the United States". The [data.gov entry](https://catalog.data.gov/dataset/ncei-wds-global-significant-earthquake-database-2150-bc-to-present) lists CC0. The same entry also shows rights "otherRestrictions" and access level "non-public", and the ISO record's use constraints hold only the citation and a disclaimer.
- **Unverified:** NOAA's convention for BCE years. `from_noaa` rejects years before 1 CE until it is checked.

**Matching.** Cross-source matching of two day-precision dates tolerates that year's Julian–Gregorian gap plus 1 day (10 days in 1582, 11 from 1700, 12 from 1800, 13 from 1900). It uses the year's largest gap, which is one day conservative in January and February of century years such as 1700. Meiō matches: 9 days apart, tolerance 10. When a NOAA event matches a Wikidata event, the Wikidata date wins and NOAA stays a supporting source.

**NOAA events (issue #52, `pipeline/events/noaa.py`).** A NOAA row keeps its date as given (`from_noaa`). A day gives day precision, a month alone month precision, and a year alone the 1-year interval `[Y, Y+1)`. `hour` is not read. A year of 0 or less is dropped as `noaa-bce-unverified` and counted, until NOAA's year-0 convention is checked. A row is also dropped, never repaired, when it has `publish: false`, no year, a day without a month, an impossible date, a missing or out-of-range coordinate (nothing is geocoded from `locationName`), or an empty `locationName`.

### 3.3 Data model and identifiers

These entities are TypeScript types and JSON Schemas in `packages/schema`. The pipeline validates every record against them, and the app imports the same types.

- `HistoricalEvent`: `id`, `title` and `description` (maps from language code to text, 3.10), `interval`, `precisionYears`, `uncertainty?`, `calendarNote?`, `geometry` (point, or an area reference), `placeId?`, `entityIds[]`, `personIds[]`, `domain`, `subdomain?`, `region`, `relevance {score, signals}`, `minZoom`, `relatedIds[]`, `sources[]`, `mediaIds[]`, `verification`.
- `HistoricalEntity` (polity or culture): `id`, names, `interval`, `type`, `parentIds`, `memberIds`, `sources`.
- `TemporalGeometry`: `id`, `entityId`, `validity [start, end)`, `status` (`administered|claimed|contested|approximate|unknown`), `resolution`, `provenance` (dataset, version, source row key), `license`, `colour`.
- `HistoricalPlace`: `id`, names, point, `interval?` of existence (many places have no inception date), `placeType`, `eventIds[]`.
- `HistoricalPerson`: `id`, names, birth and death as dated values, places.
- `KnowledgeDomain`: the fixed list of domains and subdomains used for balance.
- `Source`: `id`, title, URL (https only), licence (SPDX), attribution text, `citation?` (the citation the source asks for, such as a paper), `changes?` (what DIORAMA changed, as codes, 3.4), `modified?` (a legacy English note that builds no longer write), retrieved date, dataset version or snapshot ID.
- `MediaAsset`: file, thumbnail path, licence, author, attribution, source page.
- `HistoricalRelationship`: `fromId`, `toId`, `type` (`located-at`, `created-by`, `participant`, `successor-of`, `part-of`), `interval?`.

**Schema version.** Every published file is an envelope `{ schemaVersion, kind, records }`, and `schemaVersion` is 1. A new optional field is additive and keeps the version. This holds because the schemas are closed (`additionalProperties: false`): an older validator would reject the new field, so the validator and the data always ship together, and the app does not validate at runtime. A removed field, a renamed field, a field that becomes required, a field whose type or meaning changes, or a tightened constraint (a new pattern, a narrower enum, a larger minimum) is breaking, and raises `schemaVersion` by one.

**Open intervals.** Every `interval` and `validity` is half-open `[start, end)`. `start` is required. `end` is optional: a missing `end` means "ongoing as of the snapshot" and counts as +∞ wherever intervals are compared (`intervalsIntersect` in `packages/schema`, `intervals_intersect` in the pipeline, and the validation checks). A missing `end` is never filled with a sentinel year. The `Interval` type of `packages/time` keeps a required `end`; `toTimeInterval` converts with +∞.

**Identifiers (INV-7).** Every record has exactly one ID that is stable across rebuilds of the same source version:

- **Entities, places, people:** `wd:<QID>` when a Wikidata item exists.
- **Events derived from an item's property:** `wd:<QID>#<property>`, for example `wd:Q244952#P571`, "Santa Maria delle Grazie built". The place itself stays `wd:Q244952`.
- **Other sources:** prefixed with the source's own key, for example `noaa-eq:644`. The local part is percent-encoded UTF-8 (`local_id` in the pipeline). The `test:` key is reserved for fixtures and is never published.
- **Geometries:** `geo:` plus a hash of dataset, Name, FromYear and ToYear (the first 16 hex characters of SHA-256 over `dataset|Name|FromYear|ToYear`, with the name normalised as stored text). The pipeline fails if two rows produce the same key. A file row number is never an ID.
- **Wikidata redirects:** the pipeline keeps a redirect map from merged QIDs to their targets. The app resolves old IDs through it.
- **A selected polity in a URL** is stored as its entity ID plus a year, so it survives geometry changes.

**Border status.** Cliopatria has no certainty field. Its geometries ship with status `approximate`, drawn with soft edges, which is true of every reconstruction. `administered`, `claimed` and `contested` are set only when a source states them, for example OpenHistoricalMap `disputed` or `indefinite` tags (M4), or a curated override file with a cited source. The schema enforces this: a Cliopatria row without `statusSource` must be `approximate`, and `administered`, `claimed` or `contested` always need a `statusSource`. Unknown areas are never drawn as empty land (INV-3).

**Verification.** Every item shows its status:

- `unreviewed`: the default, shown with a small open-circle mark.
- `cross-checked`: the pipeline matched its date and place in a second independent source.
- `reviewed`: a person checked it, recorded in a versioned review file.
- `disputed`: sources disagree; the item is shown with both values.

Nothing is hidden by default. A "reviewed only" filter exists in the layer menu.

### 3.4 Sources and licences

| Use | Source | Licence | Decision |
|---|---|---|---|
| Polities 3400 BCE to 2024 | Cliopatria (Seshat) v0.2.2 | CC BY 4.0 | Primary. Aggregate rows such as "(Holy Roman Empire)" are drawn as dashed outlines only |
| Polity geometry alternative | Aligned Cliopatria v1.2 | CC BY 4.0 per README, hosting terms unconfirmed | Not used until terms are confirmed; it drops the parent and union hierarchy |
| Modern-era check | CShapes 2.0 | CC BY-NC-SA 4.0 | Validation only, never shipped |
| Prehistoric culture ranges | historical-basemaps | GPL-3.0; author suggests CC BY-NC | Excluded |
| Later enrichment, certainty tags | OpenHistoricalMap | CC0 (mostly) | M4 spike; Cloudflare blocked automated access from this machine |
| Events, places, people, IDs, sitelinks, P1343 "described by" | Wikidata | CC0 | Backbone, fetched with SPARQL in M1 to M3 |
| Earthquakes | NOAA NCEI | public domain (US Government work, NCEI Open Data Policy; no SPDX ID); terms checked in issue #47 | Yes, cited as NCEI asks |
| Eruptions | Smithsonian GVP | terms unverified | Blocked until terms are checked |
| World Heritage inscription (curated signal) | UNESCO WHC list via Wikidata P757/P1435 | CC0 (via Wikidata) | Yes, as a curated-inclusion signal |
| Ancient places (curated signal) | Pleiades | CC BY 3.0 | M4, as a curated-inclusion signal and gazetteer |
| Population (impact signal, balance weights) | HYDE 3.x | CC BY 4.0 | M4 |
| Region assignment | UN M49 sub-regions grouped into DIORAMA's 10 macro-regions (3.7), assigned with Natural Earth 1:110m admin-0 polygons | Public domain | Assignment only, never drawn |
| Paleogeography | GPlates models Müller 2019 (0–250 Ma), Merdith 2021 (250–1000 Ma) | CC BY 4.0 | Precomputed offline with pyGPlates; no runtime call |
| Species | Paleobiology Database | CC0 | M5 |
| Geologic time scale | Macrostrat intervals | CC BY 4.0 | Yes; cite the ICS chart, which is all rights reserved |
| Basemap | Natural Earth | Public domain | Land, lakes and rivers only, no modern borders |
| City-scale reference (from zoom 10) | OpenStreetMap via a Protomaps extract | ODbL-1.0 (terms checked in issue #47) | M2. An ODbL notice and a link to the source extract ship with the derived file; only OSM-derived layers ship |
| Map glyphs | Noto Sans via protomaps basemaps-assets | OFL 1.1 | Not shipped. #63 kept the Inter files for map labels (3.10) |
| UI fonts | Cormorant Garamond, Inter (fontsource) | OFL 1.1 | Yes |
| Media | Wikimedia Commons | per file | Self-hosted thumbnails with per-file licence and author; no hotlinking |
| Text | Wikipedia | CC BY-SA | Link only, never copied |

**Source terms checked for M2 (issue #47).** Quotes come from the publishers' own pages. Every page linked below was read on 2026-12-10; terms can change after that date.

- **NOAA NCEI Global Significant Earthquake Database.** None of the dataset pages states a licence. The [ISO metadata record G012153](https://www.ncei.noaa.gov/access/metadata/landing-page/bin/iso?id=gov.noaa.ngdc.mgg.hazards:G012153) says "Access to this dataset is unrestricted.", "Fees: Free online", and its use constraints hold a liability disclaimer and "NOAA makes no warranty, expressed or implied, nor does the fact of distribution constitute such a warranty." The public-domain status therefore rests on NCEI's Open Data Policy PD-10-2-02, section 4.a, quoted in 3.2 (issue #5). The [product page](https://www.ncei.noaa.gov/products/natural-hazards/tsunamis-earthquakes-volcanoes/earthquakes) asks: "Please cite this data/database as" doi:10.7289/V5TD9V7K. The citation DIORAMA ships is the one in 3.2. The HazEL API response carries no terms, and neither do NCEI's privacy page nor NOAA's [disclaimer](https://www.noaa.gov/disclaimer), which covers external links only. The data.gov entry checked in issue #5 lists CC0, but it also lists rights "otherRestrictions" and access level "non-public". The policy, not that entry, is the basis. Decision: NOAA stays in M2 (issue #52), shipped as public domain with the NCEI citation and NOAA's no-warranty note in its `Source` record. The record's attribution is "NCEI/WDS Global Significant Earthquake Database, NOAA National Centers for Environmental Information. NOAA makes no warranty, expressed or implied, nor does the fact of distribution constitute such a warranty." Its citation is the one in 3.2, with `[access date]` written `(accessed <snapshot date>)`. The credits view links its licence to PD-10-2-02, not to the Natural Earth terms that share the `LicenseRef-PublicDomain` ID. DIORAMA never uses NOAA's name or logo to suggest endorsement.
- **Protomaps daily basemap builds.** The [downloads page](https://docs.protomaps.com/basemaps/downloads) says the basemap is "distributed as an Open Database License Produced Work (OpenStreetMap attribution required)". The [basemaps README](https://github.com/protomaps/basemaps) says "Web maps and native apps that use this Produced Work must visibly attribute © OpenStreetMap". The repository's [LICENSE_DATA.md](https://github.com/protomaps/basemaps/blob/64e5544d47521ea4fc199ba3e417faa60cd476e7/LICENSE_DATA.md) lists the upstream data. It was read at commit `64e5544`, its last change (2025-04-09); the repository head on the reading date was `42ffaaa`. No daily build file was downloaded for this check, so the list applies to the builds made from that source. Issue #61 records the exact daily build it cuts (`YYYYMMDD.pmtiles`) and checks the list again against it:
  - OpenStreetMap: `ODbL-1.0`.
  - osmdata.openstreetmap.de water and earth polygons: `ODbL-1.0`.
  - Natural Earth: public domain (no SPDX ID).
  - Landcover from Daylight / ESA WorldCover: `CC-BY-4.0`. Under the same heading, LICENSE_DATA.md points to Overture's attribution guidelines, which were not checked here. The [layers page](https://docs.protomaps.com/basemaps/layers) puts landcover at zoom 0 to 7, so it falls outside a zoom 10 to 15 extract.
  - POI icons from tangrams/icons: `MIT`.
  - Per the README: code `BSD-3-Clause`, map design `CC0-1.0`.
- **What this means for DIORAMA.** The extract that issue #61 ships keeps only layers built from OpenStreetMap and osmdata. If a layer it needs carries data from any other source, #61 stops and asks. The extract is cut from the ODbL Produced Work, and DIORAMA treats the shipped file conservatively as a Derivative Database under [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/) section 4.4. It ships as its own file under ODbL with a notice and a link to the source build, and it is never merged into another data file. The map shows "© OpenStreetMap contributors", which meets the "© OpenStreetMap" that Protomaps requires, whenever the layer is visible, and the credits view carries the same notice (section 4.3: "If You Publicly Use a Produced Work, You must include a notice associated with the Produced Work").

Every CC BY source that DIORAMA alters (repaired geometry, simplification, clipping, reprojection) says so in its `Source` record, and the attributions view shows it in the interface language. The record lists the changes in `changes`, an array of codes from a closed list (`SOURCE_CHANGES` in `packages/schema`). The app translates each code with the catalogue key `credits.change.<code>` and ignores a code it does not know.

| Code | Step | Where |
|---|---|---|
| `bce_to_astronomical` | Years converted from Cliopatria's signed years (1 BCE = -1) to astronomical years (1 BCE = 0) | `pipeline/polities/years.py` |
| `make_valid` | Invalid geometries repaired with GEOS `make_valid`, polygonal parts only | `era.polygonal` |
| `label_points` | One label point per POLITY row, from its largest part | `era.label_points` |
| `rounded` | Label point coordinates rounded to 4 decimals | `era.label_feature` |
| `clipped_to_eras` | Validity cut at the era boundaries (3.6) | `era.cut` |
| `tiled` | Geometry cut into vector tiles for zoom 0 to 7: clipped to tile edges, snapped to the 4096-unit grid | `era.write_tiles` |
| `simplified` | Simplified by 4 grid units below zoom 7 | `era.write_tiles` |
| `titles_recased` | NOAA place names re-cased and their whitespace runs collapsed in event titles; no letter changed (3.5, stage 1) | `pipeline/events/noaa.py`, `CHANGES` |
| `fixture_cut` | A test fixture cut from the snapshot (3.5). Only the fixtures lock writes it | `pipeline/fetch/cut_fixtures.py` |

**Third-party software (issue #38).** The build writes `third-party-licenses.txt` at the site root: name, version, SPDX licence, full licence text and any NOTICE file of every npm package whose code or files ship. The credits view links to it under "Software". `scripts/third-party-licences.mjs`, a Vite plugin, builds the list from the bundle itself, never from a hand-kept list:

- every module of every chunk, the lazy MapLibre chunk and the CSS it imports included;
- every asset that comes from a package: the MapLibre worker, which Vite copies as a `?url` asset, and the font files;
- Vite's preload helper and Rolldown's runtime, which the bundle carries as virtual modules. Any other virtual module fails the build until it is mapped;
- the packages inlined in a prebuilt file the build ships, read from the `sources` of its sibling `.map`. MapLibre's main file and worker inline 18 packages (earcut, pbf, kdbush and others) whose licences MapLibre's own `LICENSE.txt` does not carry. The worker needs no separate entry: it comes from `maplibre-gl`, and the packages it inlines are a subset of the main file's. The version shown is the one installed with MapLibre; the source map does not record the version MapLibre built with, and the independent review found 3 of the 18 differ in source.

The build fails when a licence is outside `software.allowed` in `inventory.json` (MIT, ISC, BSD-2-Clause, BSD-3-Clause, Apache-2.0; an `A OR B` expression passes when one side is allowed; OFL-1.1 only for a shipped font package), when a package has no licence text, or when the written file misses a package. A package that ships no licence file gets its text from `software.texts`, kept in the repository and pinned to the exact version it was checked for: pmtiles 4.5.0 and murmurhash-js 1.0.0. `pipeline/tests/test_credits.py` fails when a pinned version no longer matches the installed one. `software.cut` keeps Vite's LICENSE.md only up to its "Licenses of bundled dependencies" part, which covers Vite's Node dependencies, not the browser code; the build fails if the marker disappears. The build also fails on an emitted script asset with no source file, such as a future `?worker` bundle, whose modules the plugin cannot see. Each "Inlined in" line names the range the host package declares, because the installed copy may differ from the one built in. The plugin writes the file with a fixed name, so it is not cached as immutable. The file is linked, not imported. The `software` block of `inventory.json` is in the bundle, because the credits view reads the file name from it: about 0.8 KB gzip of initial JS (102.8 to 103.6 KB).

`era.publish` records each code when it runs the step, and the build writes `sources.json` after the polity build with the codes it recorded, so a step that did not run is never credited. A snapshot build therefore credits Cliopatria with the polity steps and NOAA with `titles_recased` (#117), which applies to every NOAA-only event; a fixture build adds `fixture_cut` before them on every source. NOAA is public domain, so this rule does not require the code; the lead chose to add it so the credits say what DIORAMA changed. The free-text `modified` stays valid in the schema for older files. The app shows it, marked `lang="en"`, only when a record has no code it knows.

### 3.5 Data pipeline and reproducibility

`pipeline/` is Python. Fetching and building are separate commands so that builds are reproducible (INV-8).

- **`npm run data:refresh`** fetches every source into a new **snapshot**: a dated, checksummed archive of raw responses (SPARQL result files, downloads). Snapshots live outside git, as GitHub release assets on this repository. `data/sources.lock.json` names the snapshot ID, checksum, source URLs, versions and licences. The archive is `diorama-raw-<date>.tar.zst`, released under the tag `data-<date>` as a prerelease, and holds `LICENSES/ATTRIBUTION.md` with every source's licence, attribution and retrieval date. The refresh writes the lock last, so a failed fetch leaves the old lock in place; `--publish` uploads the archive and checks the uploaded bytes before writing it. A snapshot release is published only after approval (section 5, question 5).
- **Wikidata events, places and people** (issue #49, `pipeline/fetch/events.py`). The refresh asks the query service for items with a point in time (P585) or start time (P580) and 2 or more sitelinks, and items with an inception (P571) and 4 or more, from 3400 BCE to the snapshot date (decision B3). Each item needs an Earth coordinate of its own (P625) or through a P276 location. Slices are centuries before 1000, decades to 1800, then years; a slice the service times out on is halved, down to one month. The rows keep each date's rank, time, precision and calendar model; dates and coordinates come only from these rows. For every item the refresh then fetches the link properties #50 needs, with units, plus P582 end time, which closes a P580 interval; the P279 superclasses of every class to depth 4; and labels and descriptions in the chain languages of 3.10, and sitelinks, from `wbgetentities`. A person enters the snapshot only with a death date (decision B6): a P570 counts only as a date value, not somevalue or novalue, and only when its rank is not deprecated, since a deprecated P570 is one Wikidata marks as wrong. A linked human without a P570 that counts is never queried, and the link keeps only the QID. The B6 rule for the archive: **A human without a P570 that counts may appear in the archive only as a bare QID, as a link value in item-links. No attribute, date, label or place of that human is stored.** The 9,157 linked humans the 2026-12-10 snapshot does not fetch fall in this class. Raw bodies are stored 100 to a `.jsonl` file under `wikidata/events/`. The refresh stops before writing the lock when it would pass 6,000 query-service requests, 15,000 API requests or a 1.9 GB archive, or 500 first-revision lookups (3.10). `--resume` continues a stopped refresh of the same date from its stored responses. Natural Earth 1:110m admin-0 countries enter the snapshot for region lookup (3.7) and are never drawn.
- **Amendment to B3: sitelink threshold (issue #49, project lead, 2026-12-10).** The query keeps B3's 2 and 4 sitelinks, and the items stage stores everything it returns: 348,812 items on 2026-12-10. Every later stage, the fixture cut and the build read them through a threshold: an item stays when it has a P585 or P580 date and at least N sitelinks, or a P571 date and at least N + 2. N is the smallest value that keeps at most 60,000 items; on the 2026-12-10 items stage that is **N = 18** (events 18, inceptions 20), which keeps 57,990 items (11,067 with an event date, 47,312 with an inception, some with both). The items an acceptance criterion names stay whatever their sitelinks: the AC-26 Meiō earthquake (11 sitelinks) is the one below the threshold, so the threshold and the AC items keep 57,991 items. The rule is a threshold, not a list (`sparql.THRESHOLD_N`, `events.kept`); `events.threshold_table` recomputes the table from the stored items.

  **Region floor.** The fixture sample must cover all ten regions, and above 11 sitelinks no Oceania item dated 1400 to 1600 is left. So the kept set also takes, for each macro-region (3.7) and each century, the 5 stored items with the most sitelinks, whatever N (`sparql.FLOOR_K`, `events.region_floor`; ties by QID). An item belongs to every century one of its dates falls in (`year // 100`, astronomical years) and to the region of its best coordinate. The floor is a rule, not a hand-picked list. On 2026-12-10 it has 1,312 items in 358 region and century groups and adds 320 below the threshold (Oceania 11, among them both of its items dated 1400 to 1599), so the snapshot keeps **58,311 items**. `wikidata/events/manifest.json` in the archive records N, the AC items, the floor groups and counts, and the kept total.

  **Snapshot versus published files.** The snapshot is the raw source: everything the threshold, the AC items and the floor keep, with their links, people, classes and labels. The published files are a capped subset that the chunking task (#53) chooses from it. At N = 18 the event records project to about 100 to 130 MB as chunks plus detail shards, so #53 must select, not publish everything.

  **Published-size caps (lead's decision of 2026-12-11, replacing the 60 MB cap of 2026-12-10).** All of `public/data` is at most **80 MB** (`budget.TOTAL_CAP`): Vercel Hobby caps one CLI upload at 100 MB in total, and the app build shares that upload (owner to confirm). The events part, `events/**` plus `details/**`, gets what the total leaves after the files that are not events, a 3 MB app build reserve and a 1.5 MB `places.pmtiles` reserve (`budget.PLACES_RESERVE`), and **never more than 35 MB** (`budget.events_cap`). The build computes it once every other file but the places archive is written; `redirects.json` counts with its real size. The places archive holds the places of the published events, so it is written after the selection and gets a reserve: #53 PR 3 measured 886,572 B for the 6,760 places of the PR 2 cut, replacing PR 2's 5 MB estimate, and the build fails when the archive outgrows the reserve. On 2026-12-10 the files that are not events take 52.47 MB (52,465,870 B: polity tiles 46.87 MB, polity labels 3.14 MB, basemap, change years and sources 2.45 MB), and with `redirects.json` (51 B) events get 23,034,079 B. The polity tiles are most of that; shrinking them is the real fix for room (issue draft on #53), not a lower events share.

  **Selection rule and cutoff (#53, measured on the 2026-12-10 snapshot, commit b149388).** The build drops events before −3399 and counts them (0 on this snapshot), always keeps the AC items and the region floor (7 AC and 1,132 floor events), cuts every detail description to `it`, `en` and `mul` when the files of every staged event are over the cap (here 99,485,710 B of chunks plus shards before selection, so it cuts), then drops the K lowest-scored unprotected events, each region × century group giving `round(K × its share)`, ties by score then ID. Binary search gives **K = 37,956** (K − 1 does not fit). The per-group rounding drops 37,966 events, ten more than K, so 49,355 − 37,966 = 11,389 events are published (1,139 protected, 10,250 chosen), in 23,033,672 B against the computed cap of 23,034,079 B (`events/**` 7,517,289 B, `details/**` 15,516,383 B, with 8,120 places, 1,065 people and 1,526 entities). `places.pmtiles` is 1,058,652 B, under its 1,500,000 B reserve, and `public/data` is 76,558,245 B in 292 files. Northern America holds 28.2% of the published events (29.9% staged), Europe 39.4% (41.4%). The largest published domain is social-history at 49.7% (50.1% staged; the stage's tripwire is 55%). The minimum kept score of a region × century group (century = `year // 100`, astronomical years) is lowest at 0.14 (South Asia, −15) and runs from about 0.62 to 0.72 in the dense European and North American groups of the 1600s to 2000s; the build report prints every group. PR 2's cut, with the 5 MB places estimate and a 19,534,130 B cap, had K = 39,703 and 9,650 events (Northern America 27.7%, Europe 38.9%).

  **With the NOAA events (#52 PR B; measured on 2026-12-11 on the `data-2026-12-11` lock, commit 6b17545).** These figures replace the ones above as the current state; the earlier ones stay as the record of #53.
  - **NOAA rows.** Of 6,698 rows:
    - 110 are dropped: 49 `noaa-bce-unverified` and 61 `noaa-no-coordinate`;
    - 112 merge into Wikidata earthquakes, out of 134 candidates;
    - 6,476 ship on their own.

    The report lists 0 ambiguous records, 363 possible double listings and 54 near misses, among them NOAA 653 against Meiō.
  - **Stage.** 55,831 events. Social history is 44.3% and stays under the 55% tripwire. Environment is 11.9%.
  - **Publish.** 107,771,061 B before selection. K = 43,881 (K − 1 does not fit), and the per-group rounding drops 43,887 events. 11,944 events are published: 1,139 protected and 10,805 chosen. 1,529 of them are NOAA-only events and 56 are merged Wikidata earthquakes.
  - **Sizes.** 23,032,902 B against the computed cap of 23,033,326 B (`events/**` 7,785,650 B, `details/**` 15,247,252 B). The detail shards hold 7,362 places, 972 people and 1,526 entities. `places.pmtiles` is 962,536 B. `public/data` is 76,462,112 B in 292 files.
  - **Shares.** Northern America holds 25.5% of the published events and Europe 36.9%. Social history is 42.5% and environment 13.3%.

  **After the polity tile shrink (#107; measured on 2026-12-12 on the same `data-2026-12-11` lock).** These figures replace the NOAA ones above as the current state. The tiles now carry only `i`, `e`, `f`, `t`, `agg` and `c` (3.6), and the geometry is unchanged, feature by feature.
  - **Polity files.** The five tile archives fall from 46,852,384 B to 23,845,841 B (−23,006,543 B, 50.9% of before). Per era, before and after: 3400 BCE–0 2,494,776 → 1,440,637 B; 0–1000 7,403,205 → 3,774,903 B; 1000–1500 7,304,865 → 3,818,178 B; 1500–1800 11,524,466 → 5,849,035 B; 1800–2025 18,125,072 → 8,963,088 B. The label points grow from 3,037,693 B to 3,488,583 B (+450,890 B for `rk`).
  - **Publish.** The events cap is now the 35 MB ceiling, not the room left. 107,758,515 B before selection. K = 37,732 (K − 1 does not fit), and the per-group rounding drops 37,734 events. 18,097 events are published (1,139 protected), 2,029 of them NOAA-only.
  - **Sizes.** 34,992,880 B against the 35,000,000 B cap (`events/**` 11,824,694 B, `details/**` 23,168,186 B). The detail shards hold 11,665 places, 1,498 people and 1,526 entities. `places.pmtiles` is 1,493,589 B, inside its 1,500,000 B reserve with 6,411 B to spare. `public/data` is 66,276,617 B in 296 files.
  - **Shares.** Northern America holds 26.1% of the published events and Europe 37.7%. Social history is 45.2% and environment 11.7%.

  | N | Events (≥ N) | Inceptions (≥ N + 2) | Items kept |
  |---|---|---|---|
  | 14 | 16,741 | 58,206 | 74,408 |
  | 15 | 15,032 | 54,922 | 69,448 |
  | 16 | 13,612 | 52,120 | 65,263 |
  | 17 | 12,278 | 49,619 | 61,475 |
  | **18** | **11,067** | **47,312** | **57,990** |
  | 19 | 10,023 | 45,014 | 54,683 |
  | 20 | 9,153 | 42,869 | 51,695 |
  | 25 | 5,574 | 31,277 | 36,607 |
  | 30 | 3,649 | 24,575 | 28,033 |

- **Links of the kept items** are asked 200 QIDs per query, one query at a time and 1 s apart. A batch the service times out on is halved, down to one QID. A single QID that still times out is asked once per property. When one property alone still times out, the refresh records the QID, the property and the reason in `skipped`, keeps the item without that property's links, and goes on. It stops only when more than 0.1% of the kept items have a skipped property. The list is in `wikidata/events/manifest.json` and in the release notes. The linked-humans and people stages follow the same rule.
- **Linked humans** come from a second query per 200 items, not from the links query. It applies the B6 rule itself (query shape 4) and returns only the link values the refresh may fetch: every entity value that is not a human, and every human with a P570 that counts, each with one boolean (`?deadHuman`). A human whose P570 does not count gets no row, so no rank, date or statement of theirs is stored, and a value without a row is never fetched. The people query's guard applies the same rule, and the refresh checks the people rows again. The request names only the items, so it never names a linked person. A value whose linked-humans query was skipped also has no row, so the refresh never fetches it and the fixture cut drops it. The first links query computed human flags per row with `EXISTS`. On a statement without a value (somevalue or novalue) the query service then scanned every human: Q29267 alone took 0.3 s without the flags, and its P155 timed out with them. Shape 3 returned the rank and time of every P570 of every linked human, so dates that do not count entered the archive; shape 4 keeps them out. Store and stage names carry the query shape that last changed them (`item-links-v2`; `people-v3`, `entities-v3`, `fallback-v3`, `revisions-v3`; `linked-humans-v4`; `queryShape` 4 in the manifest, with the rule as `humanRule`). A resumed refresh leaves bodies of older shapes on disk, unread and out of the archive. Within a current store, a resumed refresh reads and archives only the keys its own plan asks for: before the store's files are read or archived, it removes bodies it no longer wants, such as batches of an item set that has since changed. `python -m pipeline.fetch.check_people <archive>` proves B6 on an archive: every person record has a P570 that counts, no linked-humans row carries a rank, time or statement, and no link value the refresh may not fetch has a person or entity record. An archive whose manifest says query shape 4 must hold linked-humans rows; without them the check fails instead of applying the shape 2 rule.
- **NOAA NCEI earthquakes** (issue #52, `pipeline/fetch/noaa.py`). The refresh reads every page of the HazEL API, `GET https://www.ngdc.noaa.gov/hazel/hazard-service/api/v1/earthquakes?minYear=-2150&maxYear=<snapshot year>&page=N`, the fetch path whose calendar rule 3.2 fixed, and stores each body byte for byte as `noaa/earthquakes-pNNN.json`. The API has no version, so the lock pins the snapshot date and each page's URL, sha256 and size under `src:noaa-ncei-earthquakes`, with the licence, attribution and citation of 3.4. Every page must report the same `totalItems` and `totalPages`, no `id` may repeat, and the ids must number `totalItems`, above 0. If NCEI edits the database during the fetch and the check fails, the fetch restarts once from page 1; a second failure stops the refresh. Requests go one at a time, 2 s apart, at most 100, with at most 5 MB a page and 50 MB in all.
- **`--carry-from <lock>`** (issue #52, decision 6) makes a snapshot that fetches NOAA only. It downloads the archive that lock names, or reuses a cached copy, checks it by its sha256, checks every member against the lock as it extracts it, and keeps the Cliopatria, Natural Earth and Wikidata entries unchanged, with their own `retrieved` dates. The new snapshot needs a date other than the carried one, so the two never share a release tag.
- **`npm run data`** downloads the locked snapshot, verifies its checksum, checks every extracted file against the lock, and builds every artifact from it, offline: `pipeline/offline.py` blocks every non-loopback connection once the snapshot step ends. Two runs on the same lock produce the same outputs, compared as defined under Determinism below.
- **`npm run verify`** (the local gate) needs neither command and no network. It runs on **committed fixtures**: raw source files cut from a snapshot and committed under `fixtures/raw/`. Verify first runs the pipeline over them offline, then runs every test on the output, so pipeline changes always reach the browser tests. A Wikidata edit never breaks a PR.
- **Fixture contents:**
  - world polities valid in 1400 to 1600, which span the 1000–1500 and 1500–1800 era archives;
  - a world sample of about 3,000 events for 1400 to 1600 covering all ten regions, including every item named in the acceptance criteria. The cut takes the acceptance-criteria items, then items dated 1400 to 1600 round-robin across the ten regions, each region's items ranked by sitelinks, with their links, linked people, classes and entities (`pipeline/fetch/event_sample.py`);
    - The AC-23, AC-25 and AC-32 items come from the 2026-12-10 snapshot (query shape 3, with `mul` labels), chosen by the properties `event_sample.check_ac_items` tests again on every cut (`events.AC_ITEMS`, `event_sample.AC_CHECKS`): AC-23 the Italian Wars (`wd:Q273348`, P580 1494 and P582 1559, the only kept item with both); AC-25 St. Peter's Basilica (`wd:Q12512`, an apostrophe in the English label); AC-32 Smaradahana (`wd:Q4187393`, of the chain languages only English; dated 1130) and Catanauan (`wd:Q103872`, no Italian or English label, only `mul` and Chinese; dated 1686). Both AC-32 items sit outside 1400 to 1600: no kept item in the window has only an English label. With `mul` in the chain, no kept item falls back to Chinese any more, so the second AC-32 item proves the other half of AC-32, an item with no Italian or English label still shipped. The event stage (#50) ships Smaradahana with title `{en}` and Catanauan with title `{mul, zh}`;
    - **Gap: AC-26's Acts of Union 1707 (`wd:Q193515`) is not in the event sample.** It has no P625 and no P276, so decision B3's coordinate filter keeps it out of the snapshot, and the cut cannot keep it. AC-26 for that item rests on the calendar evidence alone: `fixtures/raw/calendar/calendar.lock.json`, entry `src:wikidata`, files `wikidata/sparql.json` (query-service path, with `wikidata/query.rq`) and `wikidata/wbgetclaims-Q193515-P585.json` (JSON path), checked by `pipeline/tests/test_calendar.py`. That evidence is locked separately from the snapshot and is not refreshed with it. The Meiō earthquake (`wd:Q4549898`), the other AC-26 Wikidata item, is in both;
  - the calendar items of AC-26;
  - every NOAA NCEI row with a `year` from 1400 to 1600, all fields, one row per line in id order, zipped (`noaa/earthquakes.jsonl.zip`, issue #52);
  - the 200 Ma coastline sample.
  - Fixtures are cut by `python -m pipeline.fetch.cut_fixtures`, and `fixtures/raw/fixtures.lock.json` records the snapshot and each file's checksum.
  - Polity fixtures are simplified to 0.01 degrees. Cliopatria is already coarse at that scale (0.01 degrees keeps 405,000 of 446,000 vertices), so the 1400 to 1600 polities measure 7.8 MB as plain GeoJSON. Geometry fixtures are therefore zipped, one feature per line inside, like Cliopatria's release file; the polity Wikidata fixtures stay plain JSON, one item per line. Event fixtures are zipped too, one item per line (decision B2): the query rows grouped per item (`{"id", "rows"}`, each distinct row once, classes among the link rows), not repeated SPARQL rows, and one `wbgetentities` entity per line. All fixtures together stay under 8.5 MB (`MAX_BYTES = 8_500_000`, decision B2, raised from 8,000,000 as one limit shared by issues #52 and #61), so verify stays fast and the repository small. A cut at or over the cap fails, lists the largest files and keeps the old fixtures; the sample then shrinks with a lower `--events`, never by dropping the AC-named items. A separate unit fixture of real repeated SPARQL rows (`pipeline/tests/data/wdqs-rows.json`) tests the step that groups rows per item.
- **Fixture versus full-build budgets.** Engine and initial JS budgets are enforced on fixtures. Scrub step and drag also run on fixtures, but only as regression checks, because simplified geometry is lighter than production. A fixture run fails if its p50 exceeds the baseline recorded in `fixtures/baseline.json` by more than 25%; the baseline is updated only in a PR that explains why. All border budgets (scrub step, drag, the 1800–2025 archive, the era crossing), first map and critical data are enforced on the full build at milestone close. AC-14 is proven by that run.

Build stages:

1. **Normalize** to the schema, with the time rules of 3.2.
   - **NOAA titles (issue #117, `noaa.display_title`).** A NOAA-only event's title is its `locationName`, which NOAA writes in capitals with doubled spaces (`JAPAN:  NANKAIDO`). The build changes only its letter case and whitespace: every whitespace run becomes one space, both ends are trimmed, and each word, a maximal run of letters, gets a capital first letter and lower-case rest (`Japan: Nankaido`). Four exceptions apply. A word right after an apostrophe is lower case (`St George's`), unless the word before the apostrophe is a lone `L` or `D` (`L'Aquila`). A compass abbreviation (N, S, E, W, NE, NW, SE, SW, NNE, NNW, ENE, ESE, SSE, SSW, WNW, WSW) or a country acronym (USA, UK, USSR) stays upper case unless a hyphen touches it. `of off and the to in`, and the particles `de del la las los el da do di du le en des` after a space, are lower case unless they start a segment: the title's start, or after `:` `;` `,` `(` `[`. The particles `a au de du e i la le en des` between two hyphens are lower case (`Port-au-Prince`, `Dasht-e-Bayaz`). A letter whose other case is not one letter of the same lower form, such as `ß`, stays as it is. So lower-casing the title gives the raw text, whitespace collapsed, lower-cased. The tests prove this on every fixture row and on all 1,529 NOAA-only titles of the full build; it is not claimed for every possible Unicode input. No letter, punctuation mark or accent is added, removed or changed: a missing space after a comma (`Kars,Karakurt`) and the source's spelling stay. The raw text stays reachable through the NOAA `id` in `sources[0].locator`, and NOAA's `Source` record carries the change code `titles_recased` (3.4). On the `data-2026-12-11` build the rule changes all 1,529 NOAA-only titles, and the invariant holds for each. A merged NOAA row keeps Wikidata's title (stage 3), so the rule does not reach it. A name with its own case outside these lists, such as a Gaelic `Mc` name or another acronym, would come out wrong; no title that build ships has one.
2. **Validate**: schema, coordinates in range, intervals ordered, licence present, URLs `https:` only, finite numbers only (Python's `json` reads `NaN` and `Infinity`; publishing writes JSON with `allow_nan=False`). Text is stored raw, with Unicode normalized and control and bidirectional override characters removed. It is never HTML-escaped at build time.
3. **Deduplicate** by ID, then across sources: titles similar, places within 5 km, dates within the calendar tolerance of 3.2, or within one precision bucket.
   - **NOAA against Wikidata (issue #52, `pipeline/events/dedupe.py`, lead's decisions 1 to 3).** NOAA rows have no title, only `locationName`, so a class gate replaces title similarity. Candidates are Wikidata events whose item is an earthquake (`Q7944`) through P31 or a P279 ancestor up to depth 4, with a Point and a date other than P571. Two day-precision dates match within the calendar tolerance. Otherwise both take the bucket of the coarser precision, and the buckets must be the same or adjacent. The distance window is 5 km plus the worst-case 0.1 degree rounding of both points, 0.1° × 111.32 km × √(1 + cos²φ), so at most 20.7 km. The plain 5 km window fails AC-26: Wikidata puts Meiō (`Q4549898`) at 138.0 E 34.0 N and NOAA row 7383 at 138.1 E 34.0 N, 9.2 km apart, while the bound there is 19.5 km. Pairs are one to one and mutual best, ranked by day gap, distance, then ID. The day gap is measured between the two dates' intervals, each the bucket of its own precision: 0 when they overlap, else the days from the last day of the earlier to the first day of the later. So 1498-12-30 is 0 days from the year 1498 and 2 days from 1499. When a record's two best candidates tie on day gap and distance, nothing merges and the report lists it as `ambiguous`. A merged record keeps `wd:<QID>` with Wikidata's title, date and point, adds the NOAA source, and becomes `cross-checked`. Its `noaa-eq:<id>` is never shipped, so no published link can point at it. An unmatched NOAA row ships as `noaa-eq:<id>`, `unreviewed`. Two NOAA rows never merge: the report lists possible double listings: within 100 km, and two days within the calendar tolerance or else the same bucket of the coarser precision (an adjacent bucket does not count here). It also lists near misses: a NOAA row that passes the class gate and the date test against a Wikidata earthquake but lies beyond the bound, up to 500 km. That list flags NOAA 653 (Nankaido), which lies 265 km from Meiō's Wikidata point and ships on its own.
   - **Accepted double ship.** A Wikidata item about an earthquake that is not typed as one (P31 neither `Q7944` nor a subclass within depth 4) is never a candidate. It ships next to the NOAA event for the same quake. This is accepted because a merge without the class would rest on date and place alone, which can join two different quakes. The report's near-miss and double-listing lists stay the place where a person reviews such cases; nothing is merged silently. In the 1400 to 1600 fixtures, all three Wikidata earthquakes merge: Meiō with 7383, Shaanxi 1556 (`Q191293`) with 732 (10 days, 0 km) and Constantinople 1509 (`Q1188930`) with 670 (4 days, 0 km).
4. **Classify** domain by deterministic rules on Wikidata classes. Unknown classes are reported, not guessed. An LLM may propose rules offline; a person accepts them, and the rule file is versioned.
5. **Score and balance** (3.7).
6. **Colour** polities (3.6).
7. **Publish** to `public/data/`:
   - polity PMTiles per era, plus label points per era;
   - the border-change years, `polities.changes.json`, for the timeline's red ticks (shape below);
   - event chunks and the long-items chunk;
   - the density histogram;
   - detail shards;
   - the places archive;
   - the search index, the redirect map and attributions.
8. **Report**: counts by region, domain and precision; dropped records with reasons; score distribution by region; balance checks.

**Border-change years.** `public/data/polities.changes.json` is a JSON array of integer astronomical years in strictly ascending order, for example `[1305, 1314, 1326]`. It lists every year at which the polity layer can differ from the year before: each row's start year and the year after its last year (Cliopatria `FromYear` and `ToYear + 1`), across all eras. This is the spike's shape (`spike/pipeline/build_polities.py`; 509 years from Cliopatria v0.2.2). The spike wrote Cliopatria's signed years unchanged. The pipeline converts them to astronomical years (3.2; evidence in 3.6, "Cliopatria years"), so every BCE year is one higher than in the spike: the first is -3399, not -3400. The app reads the file once. If it is missing, fails to load or has another shape, the timeline draws no ticks and logs a warning.

**Determinism.** Two builds from the same input are compared as follows: JSON outputs must be byte-identical (sorted keys and arrays); PMTiles are compared as decoded tile contents (feature properties and geometries per tile, sorted), not bytes, because GDAL may order features differently between runs. Issue #4 confirmed this comparison: `pipeline/tests/test_determinism.py` writes the fixture polities twice with GDAL's PMTiles driver and finds every decoded tile equal, and a one-property change unequal.

**Detail shards.** Every entity, place, person and event has a detail record holding its full fields, relationships, and the IDs and chunk keys of its related events. Records are grouped into shards keyed by the first two hex characters of a hash of the ID: 256 files, each loaded on demand. Selection and URL restore load one shard, so a place's history across all eras is available without loading all chunks.

The publish step writes them (`pipeline/publish/shards.py`, `entities.py`, #53 PR 2):

- **What is published** (decision 5 of the #53 plan). Every event written to at least one chunk; every place with at least one of those events; every person a published event lists in `personIds`; every Cliopatria polity entity (relation-only entities excluded).
- **A detail** holds the full record (an event keeps its `description`, which chunks omit, and lists only published records in `relatedIds`; a place lists only its published events in `eventIds`), every relationship from or to it whose two ends are both published, and `relatedEvents`: an event's `relatedIds`, a place's `eventIds`, or the events that list a person in `personIds` or an entity in `entityIds`. Only published events, each once, in ID order, with the sorted keys of the chunks that hold it.
- **Entity records** come from Cliopatria's POLITY rows only (`era.is_relation` reads the `Type` column; a parenthesised name such as "(Holy Roman Empire)" is still a POLITY row). A RELATION row carries one of its polities' QIDs but adds nothing to any record; an entity with only RELATION rows gets no record, and its events drop it (12 such entities and 2 events on 2026-12-10, where 35 entities mix both kinds). For the rest: `en` is Cliopatria's name (the one covering the most years when an entity's rows carry several), `it` the Wikidata Italian label of its QID, as on the polity label points (3.10); `interval` runs from the first row's start to the last row's end; `type` is `polity`; `parentIds` and `memberIds` are the entities of the rows that `MemberOf` and `Components` name and that overlap the naming row in time.
- **Place to entity.** The shards carry no `located-at` from a place to the polities that contain it. The place view (#58) computes it in the app from the polity tiles (lead's decision of 2026-12-11): on the 2026-12-10 snapshot the join added 17.8 MB to `details/**`, over the 8 MB the lead allowed.
- **Descriptions** (decision 1). When the files of every staged event are over the events cap, every detail description keeps only `it`, `en` and `mul` before any event is dropped. Text is never cut short.
- `details/**` counts in the events cap.

**Published file contracts (issue #48).** `packages/schema` defines the files M2 publishes, and both validators check them against the shared fixtures. Each JSON file is an envelope (3.3) whose records are one entry each. Adding these kinds kept `schemaVersion` at 1: the change only adds kinds and schemas and widens the `kind` enum, so every existing file stays valid (3.3).

| File | Envelope kind | One record |
|---|---|---|
| `events/index.json` | `EventChunkIndex` | `key` (slug), `interval` with a required `end`, `long` (long-items chunk), `era` (`{start, end}` of an era in `polities/index.json`), `count` (1 to 1,500), `gzBytes` (1 to 300,000), `path` (`events/<slug>.json`, so never `..`) |
| `events/<key>.json` | `HistoricalEvent` | One event. An event chunk is an `Envelope<'HistoricalEvent'>` |
| `events/density.json` | `DensityHistogram` | One bucket: `start` (integer year), `years` (≥ 1), `counts`, three integers for relevance scores below 0.33, below 0.66, and from 0.66 |
| `details/<shard key>.json` | `DetailShard` | `id`, `kind` (`event`, `entity`, `place` or `person`), `record` (checked against that kind's schema), `relationships`, `relatedEvents: [{id, chunks: [key, ...]}]` |
| `redirects.json` | `Redirect` | `from`, the merged ID, and `to`, the ID that replaced it. No ID redirects to itself (`redirect-self`), no target is also a source (`redirect-chain`), and no source appears twice (`duplicate-id`), so one lookup resolves |

- **Redirect source** (#69, `pipeline/fetch/redirect_source.py`). After the event stages, the refresh asks Wikidata which records of the previous snapshot it merged. The previous snapshot is the one in the lock this refresh replaces, read before it is overwritten. Its archive is the copy its own refresh left in `data/cache/refresh-<date>/` when that matches the lock's size and sha256, which covers a snapshot that was locked but not yet published. Otherwise it comes through `snapshot.fetch`, checked by its sha256 as `--carry-from` does. Only the members the step reads are extracted, each checked against that lock. A sha256 that does not match fails the refresh. If the archive is neither published nor cached, the refresh fails and says to restore the committed lock (`git checkout data/sources.lock.json`) or to publish the previous snapshot. Without a previous lock the step is skipped and the log says so. The extracted members are removed when the step ends.
  - **The asked set** is P − C − barred. P is the previous snapshot's record QIDs: its Cliopatria QIDs, its kept event items and the P276 places their coordinates came through, its people with a P570 that counts, and the `from` keys of its own stored replies, so an old merge carries forward. C is the same set in the new snapshot, over every stored item, not only the kept ones, so an item that merely fell below the threshold is not asked about. Barred is the new snapshot's link values that may not be fetched (decision B6). Link values are never in P or C. If the previous snapshot's kept items differ in number from its manifest's `keptItems`, P takes every stored item instead, a safe superset, and the log gives both counts. A committed list of published IDs was rejected: every refresh would depend on a committed full build that verify cannot check.
  - **Requests.** `wbgetentities` with `props=info`, 50 sorted QIDs per request, `maxlag=5`, through the refresh's client and inside its 15,000 API request cap. The step has its own cap of 10,000 QIDs (200 requests), checked before the first request together with the API requests left, which must cover up to 2 requests per batch (the request and its one possible retry). Over either, the refresh fails; it never truncates the asked set. Errors and log lines give counts, never a QID of the asked set. `--resume` keeps the replies of the same asked set.
  - **Checks before storage.** The refresh checks each reply before it writes it. A key outside the allowlist below fails the refresh with a count, and nothing is stored. A reply that names a barred value, which means a source merged into a person B6 keeps out, is never stored. The batch is asked once more without those sources, inside both caps, and the dropped sources are counted as `droppedBarredTarget` in the manifest, with `requestsSent` and `retries`. A batch whose sources are all dropped sends no retry and stores no file. If the second reply still names a barred value, the refresh fails. The barred QID never appears in a log line, error, manifest or state file; only the count does. `--carry-from` never runs the step, so it makes no API request, and a carried snapshot's replies are checked like any other member. The 2026-12-10 refresh used 4,241 API requests, so the cap leaves room for the 200.
  - **Storage.** Each reply is stored byte for byte as `wikidata/redirects/wbgetentities-NNN.json` (`redirects.SOURCE`), with the counts in `wikidata/redirects-manifest.json`, outside that folder. Both go into the `src:wikidata` lock entry without a `url`, so the asked QIDs never appear in the committed lock. `props=info` returns page metadata only: `pageid`, `ns`, `title`, `lastrevid`, `modified`, `type`, `id`, the `redirects` note, and `missing` for an unknown QID. `check_people` fails an archive whose replies hold any other key, or any value that may not be fetched, and reports counts only.
  - **Publish.** `pipeline/publish/redirects.py` reads each `redirects: {from, to}` note. A chain A → B plus B → C collapses to A → C, and a cycle, a self redirect included, is dropped. A pair is kept only when its target is staged (an event at item level, a place or a person) or is a Cliopatria entity, and its source is neither; a merge into a barred item is dropped this way. A staged target can still miss the published selection; the app's `exists` check in its resolver handles that case (PR B, 3.8). The build log prints the dropped and collapsed pairs as counts. Without the folder the map is empty.
  - **Fixture.** `fixtures/raw/wikidata/redirects/wbgetentities-001.json` is one real `props=info` reply, recorded on 2026-12-11, for two merged QIDs: Q19701754 → Q12560 (Ottoman Empire, a fixture polity) and Q25487388 → Q273348 (Italian Wars, the AC-23 event). The cut keeps that folder as it keeps `calendar/`, and lists it in `fixtures.lock.json`. The fixture build publishes both pairs.
  - The first real snapshot with redirects comes with the next full refresh. Its release needs the owner's approval.
- **Shard key.** `shardKey(id)` in TypeScript and `shard_key` in Python return the first two hex characters of SHA-256 over the ID's UTF-8 bytes, as written: a percent-encoded ID is hashed encoded. Both reject a value that is not a record ID, so every hashed ID is ASCII. TypeScript uses its own synchronous SHA-256 (`packages/schema/src/shard.ts`), because `crypto.subtle` is async and missing on the plain-http LAN origin of the real phone check (section 5, question 7).
- **Detail ID.** A detail's `record.id` must equal its `id`. The validators report `detail-id-mismatch` otherwise.
- **What the schemas cannot check.** The tests of the chunking task (#53) check each of these:
  - chunks of one kind do not overlap, and histogram buckets are contiguous;
  - `key` matches `path`, and `era` matches an era in `polities/index.json`;
  - no two entries of `events/index.json` share a `key` or a `path`, and no key is `index` or `density`, which the schema does not reserve;
  - each detail sits in the shard file named by `shardKey(id)`;
  - one detail's `relatedEvents` never repeats an `id`;
  - all 256 shard files exist, `00` to `ff`, an empty one with `records: []`. A missing shard is therefore an error, never "no detail": the detail loader (#57) reports a 404 as a failed load.

  #53 also puts events after 2025, which fall outside every era, in the last era.
- **A place's history.** `relatedEvents` lists each related event with the keys of the chunks that hold it. The place view (#58) reads only those chunks to show a place's history across eras, never every chunk, and at most 6 at a time: the first page reads the 6 chunks nearest the date the place was opened at (a chunk whose interval holds the date first, then by distance in years, then by key), and "Load more" reads the next 6. Each event shows in the page of its nearest chunk only (#58 Q2 of 12-10).
- **Places archive (decision B4).** Places ship as one point PMTiles archive, `places.pmtiles`, drawn from zoom 11 (`PLACE_TILE_MIN_ZOOM`) and filtered by date like the polities. It loads only the visible area at city zoom, and places stay outside the event density limit (3.6). It has one point layer, `places`, at zoom 11 only: MapLibre overzooms past it. GDAL's PMTiles driver writes it, as it writes the polity tiles (`pipeline/publish/places.py`, #53 PR 3), and it holds every place with a published event. Each feature carries `id`, `n` (the English pick: the first label in the order `en`, `mul`, the chain label, the earliest-edition label of 3.10), `n_lang?` (the language of `n`, only when it is not `en`), `n_it?` (the Italian name, only when the place has one), `type` (the place type, a slug), and `f?`/`t?` (the place's interval). `t` needs `f`, and `f` must be below `t` (`interval-order`). A place matches year `y` when `y` is in the half-open `[f, t)`, where a missing `f` means −∞ and a missing `t` means +∞, so a place with no interval matches every year. The places filter (#58) must read the missing bounds with `coalesce`, for example `['all', ['<=', ['coalesce', ['get', 'f'], -1e15], y], ['>', ['coalesce', ['get', 't'], 1e15], y]]`, where ±1e15 stand for ±∞. The bound must lie beyond the timeline: the Big Bang is about −1.38e10, so ±1e9 would hide a place with no `f` before −1e9. **Do not copy the polity filter as it is:** for a feature with no `t`, `['>', ['get', 't'], y]` compares null with a number and is false, so it drops every ongoing place, such as Santa Maria delle Grazie (`f` 1401, no `t`: the snapshot dates its P571 only to the 15th century, and a place's interval starts at the start of its P571 bucket, 3.2). `PlaceTileProperties` is a tile schema, validated with `validatePlaceTileProperties`, not an envelope kind. A place whose only label is Italian takes it as `n`, with `n_lang` `it`: that label is its earliest, and only, edition (lead's decision of 2026-12-11). The build report counts these places.

  **On the map (#58 PR 1, `app/src/map/places.ts`).** The app adds the `places` source (`minzoom` 11) and its two layers the first time the camera reaches zoom 11, so a reader who stays below it never requests the archive, not even its header. `place-square` draws a hollow square, 11 px across with a 2 px stroke, from a signed distance field the app makes with `addImage`: no image URL, so the CSP needs no change. Squares always draw and never block a label. `place-label` draws the name in the upright Inter 600 of the polity names. Italian shows `n_it`, else `n` followed by the fallback marker of its language (`n_lang`, English when absent); English shows `n`, marked when `n_lang` is present. Both layers use the `coalesce` filter above on the calendar year that holds the date, `floor(t)`, through the same 120 ms `throttleLatest` as the polities. This is the polity rule (`changeKey` in `app/src/map/timing.ts` floors `t`), and the year granularity is accepted: a place whose interval starts in the middle of a year, such as La Scala (`f` 1778.59), shows from the next year, which keeps squares and borders on the same date. `EventLayer.keepOnTop` keeps them directly under `event-halo`, so a dot stays above its square and the selected item's ring stays last. A failed archive draws no squares and sets `window.__places.failed`; polities and events are unaffected.

  **Measured on the shipped build** (`data-2026-12-11` lock, full build at commit 2a14286): `places.pmtiles` is 962,536 B with 7,362 places in 6,423 zoom-11 tiles (946,944 B of tiles, the largest 3,301 B; the tiles hold 7,983 features, because GDAL's tile buffer repeats a place near a tile edge in the neighbouring tile). The Milan tile (11/1076/732) is 556 B with 7 places. The #58 plan's figures (8,120 places, 7,045 tiles, 723 B for Milan) came from the 0e25eba build on the `data-2026-12-10` lock. The fixture build has 2,195 places, 252,953 B, and Santa Maria delle Grazie is the only place in the Milan tile.

### 3.6 Polity rendering and time

Spike measurements: one documented border change to the next idle frame, 30 steps over 120 years around Europe at zoom 3.2 (`spike/app/e2e/journey.spec.ts`). Measured by `npm run verify` in `spike/app` on commit `d128ca7`, on the owner's Windows PC. `desktop-gpu` uses the real GPU through ANGLE/D3D11; `desktop` and `mobile` (Pixel 7 profile) render in software with SwiftShader.

| Variant | desktop-gpu p50 / p95 | desktop (software) p50 / p95 | mobile (software) p50 / p95 | Meets 100 / 250 ms budget? |
|---|---|---|---|---|
| `setFilter`, whole archive (13,246 rows), with fades | 726 / 779 ms | 758 / 880 ms | 821 / 1,169 ms | No |
| `setFilter`, whole archive, fades off | 141 / 264 ms | 508 / 882 ms | 492 / 1,199 ms | No |
| same, polity labels off | 127 / 259 ms | 520 / 562 ms | 553 / 1,059 ms | No |
| `setFilter`, era partition 1400 to 1600 (1,800 rows), fades off | **62 / 200 ms** | 344 / 430 ms | 358 / 800 ms | **Yes, on GPU only** |
| feature-state visibility, whole archive (earlier run, code removed) | 4,624 / 5,296 ms | not run | not run | No |

Only the era partition with fades off meets the budget, and only with a real GPU. Software rendering meets no budget in any configuration; it is a pessimistic floor, not a target. Era partitioning is therefore a required decision, not an optimisation.

Most of the with-fades cost is MapLibre's symbol fade and fill transition, which do not block input. Labels cost little; rows per tile is what matters. Feature-state is far slower, because each state change re-uploads paint buffers for every affected tile. Runs vary: an earlier run on the same machine gave 72 / 192 ms for the era partition on the GPU.

Decision: **`setFilter` on era archives, one archive rendered at a time.**

- **Cliopatria years.** Cliopatria v0.2.2 writes historical signed years: `-N` is N BCE, so 1 BCE is `-1` and there is no year 0. The pipeline adds 1 to every negative year to get astronomical years (`pipeline/polities/years.py`). The evidence, all at tag v0.2.2:
  - The README and the data paper (Bennett et al., Sci. Data 2025, https://doi.org/10.1038/s41597-025-04516-9) say "Years are recorded as integers, negative for BCE, positive for CE", and describe the data as running "from 3400BCE to 2024CE". The smallest `FromYear` is `-3400`. In astronomical years 3400 BCE is -3399.
  - The source map images are named by era and year: `B001-3400.PNG` (3400 BCE) to `B105-14.PNG` (14 BCE), then `C001-1.PNG` (1 CE). Rows start at the image years with the sign flipped: `-3400`, `-14`, `1`.
  - No row has `FromYear` 0. Five rows end at `ToYear` 0 and the same polity continues at `FromYear` 1 (Roman Empire `-14..0`, then `1..5`). Cliopatria computes `ToYear` as the next row's `FromYear` minus 1, so this 0 means "the year before 1 CE", 1 BCE. The same rule maps it to astronomical 0, and the Roman Empire stays contiguous: `[-13, 1)`, then `[1, 6)`. A `FromYear` of 0 would have no such reading, so the build rejects it.
- **Era archives.** Default boundaries are 3400 BCE, 0, 1000, 1500, 1800 and 2025, all astronomical: -3399 (the first Cliopatria year), 0 (1 BCE), 1000, 1500, 1800 and 2025 (the year after Cliopatria's last). A row spanning a boundary is written to each archive it overlaps, with its `f`/`t` clipped to that archive's range. Exactly one copy therefore matches any year (INV-9). The build writes `public/data/polities/era_<start>_<end>.pmtiles` (layer `polities`, zoom 0 to 7) and `era_<start>_<end>.labels.json`, listed in `polities/index.json`. Each tile feature carries only what the map draws, filters and outlines on (#107): `i`, the row's position in the same era's label points; `e` (entity ID); the cut `f`/`t`; `agg`; and `c`, its polity's colour slot. A RELATION row has neither `i` nor `e` (below). The label point at position `i` holds the rest of the row: `id` (the `geo:` key), `n`, `n_it`, `a`, the same `f`/`t`, `agg` and `c`, and `rk`, the source row's `Name|FromYear|ToYear`. The fields every row shares, `status` (`approximate`), `ds` and `v`, are written once in `index.json` as `row`. Before #107 every tile feature carried `id`, `n`, `status`, `ds`, `v` and `rk` too, written again in every tile the row touches; they were two-thirds of the tile bytes. The label points are sorted by area, largest first, then by `id`, so `i` is deterministic. An era with no rows gets a label file but no archive, because GDAL cannot write an empty one: its `index.json` entry has no `tiles`. Only the fixtures have such eras. GDAL's PMTiles writer drops features from any tile over its size cap (500 kB by default), which lost 8% of the 1800–2025 rows at zoom 0. The build therefore raises the cap to 5 MB and simplifies below zoom 7 by 4 of the tile's 4096 units (half a pixel on a 512-pixel tile). GDAL starts reducing a tile at about 0.57 of the cap and stays silent once the cap is set, so the build keeps a margin: it fails if any compressed tile exceeds 1 MB. GDAL emits no warning when it reduces a tile, so this size margin is the only guard. Polygons smaller than that simplification vanish at low zoom, as they would on screen: on the 2026-12-09 snapshot, two rows of 167 and 308 km² at zoom 0.
- **Rendering.** One archive is rendered at a time: the one containing the needle year. When the needle is within 10% of the window of an era boundary, the app adds the neighbour archive as a source with all its layers (fill, outline, aggregate outline and labels) at visibility `visible` and opacity 0, so MapLibre requests and parses its visible tiles. (The `pmtiles` library does not cache tile bytes, and Chrome on Windows fetches with `no-store`, so prefetch cannot rely on any cache.) When the needle crosses the boundary, the app applies the new filter to the neighbour's layers. It keeps drawing the old archive, frozen at its last documented year, until `map.isSourceLoaded` reports the neighbour's visible tiles loaded, then swaps the opacities of all those layers in one frame. The reader may see the old state for a moment, never an empty or invented one (INV-4). The cost of the zero-opacity layers is measured in the M1 polity task with the boundary crossing.
- **Full-data measurements (#17).** On the 2026-12-09 snapshot, the densest archive (1800–2025, 3,169 rows) and the crossing meet the budget on `desktop-gpu`, so the era boundaries stay as they are. Each figure is the median p50 / worst p95 of 3 runs; the drag figure is the median of 3 drags (`app/e2e/budget.spec.ts` on commit `a00c656`; mobile on the same app code before that commit; reference machine in `TESTING.md`). Chromium drew with the integrated Radeon 780M, not the NVIDIA GPU, so the budgets are proven on the weaker integrated GPU:

  | Measurement | desktop-gpu | mobile (software, recorded once) | Budget |
  |---|---|---|---|
  | Scrub step, 1400–1600 (two archives, 37 changes) | 81 / 113 ms | 228 / 278 ms | 100 / 250 ms |
  | Scrub step, 1800–2025 (99 changes) | 81 / 101 ms | 243 / 290 ms | 100 / 250 ms |
  | Across 1500, prefetched (date change to idle after the swap) | 41 / 55 ms | 277 / 367 ms | 100 / 250 ms |
  | Across 1800, prefetched (recorded) | 47 / 55 ms | not run | none |
  | Drag 1440 to 1560, release to idle | 20 ms | not run | 400 ms |
  | Drag 1840 to 1960, release to idle | 77 ms | not run | 400 ms |
  | Crossing 1450 to 1550 without prefetch, date change to swap (5 page loads, recorded) | 112 ms p50 | not run | none |

  The fixture build gives the same scrub p50 (81 ms) as the full build, so at this view the step cost hardly depends on rows per tile. The real-phone check (section 5, question 7) is still open.
- **Filtering.** Filters change only when the needle crosses one of the 509 documented change years. During a drag, filter updates are throttled to one per 120 ms, and the final position always applies.
- **No crossfade.** Polygons swap instantly. The style sets every paint transition to 0 ms, and polity fills are opaque, so the "no polity recorded" stipple never shows through a recorded polity. `PRD-GEO-02` is updated to match. A two-layer crossfade would double the rows drawn, and it was not measured.
- **Label fades.** Labels keep MapLibre's default 300 ms symbol fade while the reader zooms or pans a still map. While the date moves, the fade is off: MapLibre's `idle` waits for it, and with it each border change took 565 / 697 ms (p50 / p95) to settle on the fixtures. The app sets it to 0 at each filter change or era swap and restores it 400 ms after the last one (`app/src/map/fades.ts`). MapLibre 6.21 has no public setter, so the app writes the private field `_fadeDuration`; if a MapLibre update renames it, fades stay on and a browser test (`app/e2e/map.spec.ts`) fails.
- **Aggregates (D1).** Aggregate rows such as "(Holy Roman Empire)" are a faint dashed outline (0.8 px, opacity 0.33), drawn only below zoom 5. Closer in their dashes would lie on most member borders, and the reader is then looking at members. The legend swatch uses the same tone. Aggregates get no fill and no label.
- **Relation rows (#108).** Cliopatria's `Type = RELATION` rows, such as "(Alliance between Han Dynasty and Xiongnu)" or "(Seleucid Empire nominally subject to Roman Republic)", describe a tie between polities, not a polity. Many carry one related polity's QID. They draw as a dashed unfilled outline, as aggregates are; its tile row keeps `c`. Their tile feature has no `e` key, nor an `i` (#107), and they get no label point. A click or a label lookup therefore never resolves a relation to the polity whose QID it carried: the app skips any hit without `e` (`pickPolity`), so the fill under the outline wins, or the selection clears as on empty sea. An old link to a relation row (the polity's ID with the aggregate flag) finds no row and drops the selection with the usual notice ("not in the data at this date"); there is no redirect. The colouring still runs on every row before the IDs are dropped, so POLITY slots do not move (AC-29). On the 2026-12-11 snapshot, 377 of 13,246 rows are RELATION: 337 of them on 35 polities that also have POLITY rows (341 label points before #108), and 40 on 12 relation-only IDs. Publishing relations as relationships between entities is out of scope.
- **Label points.** One per POLITY geometry row per era, on its largest part, built by the pipeline. RELATION rows get none (above). Large polities get bigger labels and are placed first. A label point exists even where its polygon has vanished from a low-zoom tile (Himyarite Kingdom, 167 km², at zoom 0), so the map client gates labels by area (`a`) and zoom, and shows no label for a polity too small to draw. The gate needs about 40 px across: at integer zoom z a label shows when `a` ≥ (40 × 40,075 / (512 × 2^z))² km², which is 2.45 million km² at zoom 1 and 600 km² at zoom 7; from zoom 8 every label may show (`app/src/map/style.ts`). Aggregate rows get no label (D1, above).
- **Event layers and polity names (#56).** The event halo and dot are the last two layers of the style. The event titles sit directly under the shown archive's polity names, not on top. MapLibre places labels from the top layer down, so polity names are placed first, and an event title that would collide with one is left out while its dot stays. With the titles on top, at 1500 world zoom on the fixtures, they pushed 2 of 11 polity names off the map (House of Jagiellon, Timurid Empire). A hidden prefetched archive's names stay under the event titles, so names nobody sees block no title. The crossing adds and moves polity layers, so `app/src/map/events.ts` restores this order on every `styledata` and moves a layer only when the order is wrong. On the globe the event query's cap is the visible disc, read with `map.unproject` at its edge: a 90° cap kept markers past the limb, and MapLibre drew their titles beside the globe.
- **Colours (INV-6).** Each polity (entity) gets one of 12 colour slots, and every geometry row of that polity carries it in every era copy, so a polity keeps its colour through its whole life. The pipeline (`pipeline/polities/colour.py`) builds a graph whose edges join polities with any two rows that touch and whose validity intervals overlap. Rows count as touching within 0.01°, because hand-drawn neighbours leave slivers. Aggregate rows have no fill and stay out of the graph. The graph is coloured greedily in order of first appearance (each polity's first row by start year, then ID), so the same rows always give the same slots. If the graph needs more than 12 slots, the build fails and lists the conflicting rows; the fix is a larger palette, never a silent collision. On the 2026-12-09 snapshot, 1,538 polities with 6,089 neighbouring pairs use 11 slots with no conflict; the fixtures use 10. Greedy colouring is skewed: on the snapshot slot 0 holds 40% of polities and slot 10 one, so the map task should give the low slots its most distinct tones. No tone may read as sea (#116): close in, one polity can fill the screen with no coast in view, and in slate blue the Duchy of Milan read as sea at zoom 9. So no tone has a hue from 180° to 250° (`WATER_HUES` in `app/src/map/palette.ts`), and every tone is at least 15 CIEDE2000 (ΔE00) from the sea colour. #116 chose three tones by these measures: lilac for slot 1, at least 15 ΔE00 from tan, sage and rose also under simulated deuteranopia and protanopia; green for slot 6; khaki for slot 8. Tile rows hold no `resolution` or `license`, so they are not published as `TemporalGeometry` records; the tests alone validate their other fields against that schema. The spike used a hash, and neighbours collided (visible in the 1450 North Italy screenshot).
- **Selection.** A selection is an entity ID plus its aggregate flag (one entity can have an aggregate row and a member row in the same years). The app outlines it through the border layers of every archive, shown or hidden: a data-driven `line-color` and `line-width` on that pair. The layers already filter to the date, so the outline follows the entity to its shape at each year. A selected aggregate is drawn at full opacity and at every zoom. The app re-applies the outline on each style change, comparing each layer's paint, because the crossing removes archives and adds them again under the same IDs (`app/src/map/selection.ts`). A click selects the fill under the pointer. An aggregate is reached within 4 px of its outline (12 px by touch) where no fill is under the pointer, or by clicking the outline again once the member is selected. A RELATION outline is never reached: it has no entity ID. When the drawn year changes, the era's label points decide whether the entity still has a row; if not, the selection is cleared and the reader is told. The panel joins the clicked tile row to its label point by `i`, and takes the `geo:` key, the names and the row key from it, and status, dataset and version from `index.json` (#107). If the label points have not loaded, or the label point at `i` has another `e`, `f`, `t` or `agg` than the tile row, the click opens nothing: it never shows another row's data. The panel shows the source row's years from the row key `rk`, because the `f`/`t` are cut at era bounds. An era swap re-applies the outline in its own turn, before MapLibre draws the swapped archives. MapLibre fires `styledata` only after it has computed a frame's paint, so waiting for it would draw one frame of the new archive with its own aggregate paint: every aggregate, at every zoom. Only the name shown in the reader's language counts as a rename: the panel announces "Now shown as X" only when that text or its EN marker changes.
- **Keeping the selection in view.** The selected point is where the reader clicked or tapped. Enter selects at the centre of the map the panel leaves clear, and that centre is the selected point. The clicked point is always inside the selected shape; a label point can lie off screen for a large polity. Once the panel has opened and the map has resized to it, the app checks the point. A panel counts as covering the map only if it spans at least half the map's width, as the phone's bottom sheet does. The open desktop panel sits beside the map, which narrows, and the collapsed one is a handle in a corner, so neither covers anything. If the point is 24 px or more inside the part of the map the panel leaves clear, the camera does not move. On a wide screen this is always the case, unless the narrowed map pushed the point off its edge. Otherwise the map eases the point to the centre of that clear part, the same place as a bottom padding equal to the covered height. The app passes that as an `easeTo` offset, so no padding stays on the camera. The zoom and the date do not change (INV-1). With `prefers-reduced-motion` the camera jumps. The reveal lasts from the selection until that ease ends, or until the check if the camera does not move. A drag that interrupts the ease also ends it. If the selection has not reached the page after 1 s (`REVEAL_HOLD_MS`), for example because something cleared it first, Enter stops waiting and the Enter waiting then is dropped; a selection that still reaches the page later is still revealed. An Enter pressed during the reveal is applied when it ends, so it selects at the clear centre the reader then sees. It is dropped if the reader has moved the focus elsewhere. The focus still counts as on the map when it is on the map, in the panel (a keyboard selection focuses the panel's name), or on the page itself, where it falls when the cleared name leaves the panel. Only a newer selection replaces a reveal. Escape does not stop it. Escape and a click take back an Enter still waiting; a drag applies it when the ease stops. A link's selection cancels the reveal and drops a waiting Enter. Without this, a second Enter in the reveal's two-frame wait dropped the reveal and selected at the clear centre of a camera that had not moved (#78). A link's selection does not move the camera: the link's own camera wins (`app/src/map/selection.ts`).
- **Failed tiles.** MapLibre emits an `error` event with the source ID and tile coordinates when a tile fails. The crossing (`app/src/map/crossing.ts`) records the tile, and the app adds its bounding box to a small GeoJSON layer drawn with the "not loaded" hatch: grey diagonal lines on grey, an image that shares no pixel colour with the stipple (`app/src/map/failures.ts`). The hatch layer sits right above the stipple and under every polity layer. Where the tile left a hole, the reader sees the hatch. Where MapLibre draws a coarser parent tile in its place, that tile's polities cover the hatch, and only its unrecorded land and sea inside the box show it. So a hole is never read as "no polity recorded". The cost is that a failed parent tile, requested only as a stand-in for a failed child, hatches its whole box, including unrecorded land that loaded. That errs towards "not loaded", never towards an invented fact. A tile that later loads clears its own mark (`sourcedata` with that tile). At each `idle`, marks also go for failed tiles MapLibre no longer holds, for example after a pan away: MapLibre requests such a tile afresh when it comes back into view, and it is marked again if it fails again. MapLibre 6.21 has no public API for the tiles a source holds, so the app reads `style.tileManagers[id]` (`getIds`, `getTileByID`). If an update renames them, marks simply stay until their tile loads, and a browser test (`app/e2e/failures.spec.ts`) fails. The hatch uses 16-pixel tiles with 3-pixel lines in low contrast, so it does not shimmer on the globe at world zoom.
- **Failed archives.** When the header, TileJSON or label file of the archive for the date fails, MapLibre's `error` event has no tile coordinates. The crossing keeps the old borders (INV-4), and the notice says so: "Some data could not be loaded. The borders shown are those of 1450, not of 1550." If no borders are drawn at all, because the era index or the first archive failed, the notice says no borders are shown and the hatch covers the whole world. The reader is never shown stale or missing borders as those of the date.
- **Retry.** The notice's Retry goes through the crossing, which owns the polity sources. A failed archive is removed and added again. A shown archive with failed tiles stays drawn while a fresh copy of it loads hidden beside it, under IDs that add a generation (`polity-fill@1500~1`); the copy then swaps in like an era crossing, so the borders never blank and the hatch stays until the swap. While the copy loads, the drawn archive follows the date within its era, and if the reader leaves the era and comes back before any swap, the drawn archive becomes the target again. Retrying in place does not work in MapLibre 6.21: after `setUrl` a failed tile is set to `loading` but keeps its worker, so it waits for a reload that never comes and the map never goes idle. Before either reload the `pmtiles` protocol entry is replaced (`Protocol.add`), because the library keeps a failed header for the life of the page. A failed era index is fetched again.

**Places versus events.** In Milan the spike drew one marker for The Last Supper, with Santa Maria delle Grazie behind it in the same density cell, because they share coordinates. In the product a `HistoricalPlace` has its own square marker. From zoom 11 it is exempt from the event density limit, and selecting it opens the place view built from its detail shard. A click, a tap or Enter finds the nearest square within its half-size plus 4 px (12 px by touch), measured as a box, and the nearest dot within its radius plus 4 px (12 px by touch). Each dot carries its event's `placeId` (#58 Q1, M1 and D1, `app/src/map/items.ts`). The dot #105 would pick wins, unless it is the square's own event: then the place wins. An exact distance tie between an own dot and a foreign one goes to the foreign dot. With no dot in reach the square wins, and the polity test runs only when neither is in reach. So every event under a square stays reachable, through that place's history or as its own dot: the square drawn over The Last Supper's dot opens Santa Maria delle Grazie, whose history lists it, while Viceroyalty of Peru, drawn on Lima's point with no `placeId`, opens as its own dot there, tying with Lima's own dot. Lima then opens from its square's edge, by pointer. The keyboard cannot place the clear centre in that edge band, so a keyboard reader reaches Lima below zoom 11 through Lima's own dot, or through an event's "Where". Where no square is in reach, below zoom 11 or away from any place, the dot and polity tests are those of #57. Places whose squares share a point take turns (#123): the squares with exactly the nearest centre form a stack, sorted by ID. The first click, tap or Enter on the point opens the first; each repeat opens the next and wraps, moving on from the item loading, else the one shown, else the one that failed to load. A dot of any place in the stack counts as that place's own, so the stack's pick wins over it; a foreign dot still wins an exact tie. The place panel then says "1 of N places at this point" and offers "Next place here", which opens the next place and keeps focus on that button. A place alone at its point, or any selection not made on the map, shows neither. The stack is read from the squares drawn at the click, with each place's interval; when the date moves, the panel counts and offers only the places drawn then, and drops the line when fewer than 2 are left or the selected place is hidden. The keyboard keeps #122's limit: Enter at the clear centre loses an exact tie to a foreign dot, as a click does, and the panel's button is then the keyboard path. On touch, two taps within 500 ms on the same point are MapLibre's double-tap zoom, not a cycle: the reader taps again after a pause, or uses "Next place here". Squares less than 1 px apart are not a stack: they separate as the reader zooms in.

**City scale.** Natural Earth has no detail at city zoom, so Milan at zoom 13 is an empty plain. A muted modern reference layer, labelled "modern reference", appears from zoom 10 (source: section 5, question 1).

The map side is built (#61 map PR B, `app/src/map/reference.ts`); the data, `/data/osm/milan.pmtiles`, waits for PR A and the owner's licence check (3.4).

- **Loading.** Nothing is requested below zoom 10. The first time the camera reaches zoom 10, anywhere, the app reads the archive's header (`openArchive` in `useMapInstance.ts`), about 16 KB. Once it loads, the source and its layers stay on the map. Every layer has `minzoom` 10, so no tile loads below it, and the archive's bounds keep tiles inside the extract, so a view outside the area requests none. Above zoom 15 MapLibre overzooms.
- **Missing archive.** If the header read fails (no file, as on every build until PR A, or a file that is not a vector PMTiles archive), the reference stays absent for the life of the page: no source, no layer, no attribution, no legend entry, no notice and no logged error. The header is not asked again. A host that answers 404 still makes the browser print its own network line; the app logs nothing.
- **Style.** `@protomaps/basemaps` 5.7.2 (BSD-3-Clause; its licence text is kept in `app/src/credits/licence-texts/`, since the package ships none), cut to water, roads, buildings, and locality and neighbourhood names. A muted flavor draws every road in one grey; water and buildings stay at opacity 0.35 or less, roads and rivers at 0.5 or less. There are no road labels, POIs, icons or sprites. Labels use the shipped Inter (`LABEL_FONT`) and follow the reader's language. Every layer ID starts with `ref-`.
- **Order.** An empty marker layer, `reference-slot`, sits between the polity fills and the lakes. Polity fills go before it and the reference layers after it, so the order is polity fill, reference, lakes and rivers, polity borders, aggregate outlines, polity labels, then places and events. A fill added later for a new era stays under the reference.
- **Time.** The reference does not depend on the date. Scrubbing and selecting a polity never touch its source, so they request no reference tile.
- **Credit.** The reference shows when the zoom is at least 10 and the view meets the B5 rectangle `8.70,45.15,9.56,45.66` padded by one zoom-10 tile (`CREDIT_AREA`, about 0.35° of longitude and 0.25° of latitude at Milan), longitudes read in any world copy (`referenceVisible`). The extract keeps whole tiles, so its data can reach that far past B5; the credit errs toward showing. While it shows, the attribution line adds "Modern reference: © OpenStreetMap contributors (ODbL)", with the attribution linked to `https://www.openstreetmap.org/copyright` and "ODbL" to the ODbL 1.0 text. The attribution stays in English in both languages; only "Modern reference" is translated. The credit updates when a camera move ends, so it lags a zoom animation by at most that animation.
- **Legend (B5).** While the archive exists and the zoom is at least 10, inside the area or outside it, the legend says "Modern reference: streets and water of today, Milan metropolitan area only", so outside the area it says where the layer is available.
- **Tests.** The browser tests run on a SYNTHETIC archive, `fixtures/raw/osm/milan.pmtiles`, which `python -m pipeline.fetch.synthetic_osm` writes from invented shapes in the Protomaps schema. It holds no OpenStreetMap data, the build never publishes it, and the tests route it in at `/data/osm/milan.pmtiles`.

### 3.7 Spatiotemporal engine

`packages/engine` holds no DOM and no MapLibre code. It runs in a Web Worker.

- **Input:** instant, window, bbox, map zoom, centre, projection, layers and domains.
- **Output:** markers with cluster counts, "here", "meanwhile", and the load state of the data it used.
- **Latest reply only.** Each query carries a sequence number. The worker drops a queued query when a newer one arrives, and the app ignores replies older than the last one it applied.

The spike implementation and its 21 tests are the starting point (`spike/app/src/engine`).

The spike's event set is evidence that the engine works, not an editorial selection. Its limits are:

- relevance is Wikipedia language breadth only (log of sitelinks), with town foundings down-weighted;
- 2,449 items were dropped because the keyword classifier did not recognise their Wikidata classes;
- regions are coarse longitude and latitude boxes (Cairo falls in West Asia);
- the 1400–1600 set is 82% Europe, because Wikidata is.

The product replaces all four with the rules below.

**Event chunks.**

- Events are published in time chunks. The pipeline chooses boundaries so that each chunk holds at most 1,500 events and at most 300,000 B gzipped: dense recent periods get short chunks, sparse ones get long chunks. A chunk index file lists each chunk's interval, event count and size.
- **Grid.** Chunk boundaries come from the year grid of the density histogram: cells of 25 years before 1000, 5 years from 1000 to 1800, then 1 year, cut at the era boundaries of 3.6 and starting at −3399. Each regular chunk lies in one era. The pipeline (`pipeline/publish/chunks.py`, #53) adds cells to a chunk until the next cell would break a cap. A cell over a cap alone is split into years, and a year over a cap alone fails the build. An era's cells run from its earliest event start to its latest event end, and no chunk is empty.
- **Keys** are `<start>-<end>` in astronomical years, with `m<abs>` for a negative year: `1494-1500`, `m500-m400`, `long-m3399-0`. The size is gzip level 9 with mtime 0 over the canonical bytes. `gzBytes` depends on the zlib version, so it is advisory for the cache plan, not an integrity value.
- An event is written to **every chunk its interval overlaps**. The engine deduplicates by ID. The last era has no end for this rule: events after 2025 go to it (3.5).
- Items whose interval is longer than 200 years, whose precision is 100 years or more, or that have no end go to a separate **long-items** chunk per era, `long-<eraStart>-<eraEnd>`, under the same caps. They are loaded whenever the window's era is loaded. Each era has exactly one, because the loader (#55) takes every long-items chunk of an era. When one is over a cap, its unprotected items (all but the acceptance-criteria and region-floor items) are dropped from it until it fits, lowest score first within each region and century, each group in proportion to its share (`pipeline/publish/select.py`). The same rule picks the events dropped to fit the events cap, which counts chunks and detail shards and is computed per build from the room the 80 MB total leaves, at most 35 MB (3.5). Both searches for the smallest drop are binary searches, which assume the size shrinks as more events drop; chunk boundaries move with the drop, so this is an assumption. For the events cap the build reports whether one fewer drop would also fit (`K - 1 fits` in its report); when its protected items alone break a cap, the build fails.
- Chunk records omit `description`. The detail shards carry it. The density histogram counts only events written to at least one chunk.
- The engine loads the chunks that overlap the **focus window**, plus one neighbour on each side. It never loads chunks for the whole window, so a 5,000-year window still loads only the chunks around the needle.
- The timeline density strip reads a **precomputed histogram** (one file, counts per year bucket per relevance band), never the loaded events.

**Cache.** Each loaded chunk keeps its decoded events. One `SpatiotemporalEngine`, with one Flatbush index, is rebuilt over the loaded focus and long-items chunks whenever they change. A chunk's decoded size is estimated as 2 KB per event. The LRU cache holds up to 48 MB decoded on desktop and 16 MB on devices with `navigator.deviceMemory` of 4 or less, or when the value is unknown on a touch device. The **required set** is the focus-window chunks plus the era's long-items chunks: at most about 9 MB at the caps. When the cache is full:

1. the least recently used chunk outside the required set is evicted;
2. if the required set plus neighbours still does not fit, neighbour prefetch is skipped;
3. if the required set alone does not fit, the lowest relevance band is dropped from the focus chunks and the panel is marked "partial".

**Chunk loading (issue #55).** `ChunkLoader` in `packages/engine/src/chunks.ts` applies the rules above; the cache is `packages/engine/src/cache.ts`. It loads every file through a `fetchJson(path, signal)` function the app passes in.

- **Eras.** A focus window takes the long-items chunks of every era it overlaps, half-open, so a window across 1500 takes both eras. A focus window after the last era takes the last era, where #53 files later events (3.5).
- **Neighbours.** When no regular chunk overlaps the focus window, the neighbours are the nearest chunk on each side.
- **Planning.** The loader plans with the index `count` at 2 KB per event, before it fetches. A chunk whose record count differs from its `count` is rejected.
- **Checks.** The app cannot use ajv's runtime compile (`new Function`), because the CSP forbids it (3.11). The loader checks the envelope and every index entry against the #48 limits, unique keys and paths included. For a chunk it checks that every field the engine reads is present, has the right type, and is within the #48 range for each field the engine reads (`id` and an area's `ref` match the ID pattern; `precisionYears`, `minZoom` and the relevance score sit within their schema limits), then runs `checkRecords` from `@diorama/schema`: forbidden characters, interval order, coordinate range, non-finite numbers and duplicate IDs. A chunk that fails is a failed load, reason `invalid`.
- **Index and chunk out of step.** `vercel.json` caches `/data/*.json` for 300 s (`max-age=300`), so after a deploy an old index can meet a new chunk, or a new index an old chunk, and the chunk fails its checks. Before marking such a chunk failed, the loader reloads the index once, bypassing the HTTP cache, and fetches the chunk once more, also bypassing it, against the fresh entry. Chunks that fail together share one index reload. A chunk whose load started before an index reload only fetches itself again. `abortAll()` also aborts an index reload, and a reload answer that lands afterwards changes nothing. A new index drops the cached chunks and failures whose entry changed. The app's `fetchJson` maps `{ reload: true }` to `fetch(url, { cache: 'reload' })`.
- **Trimming.** In step 3 the focus chunks lose bands from the lowest up until the set fits. If the top band alone still does not fit, they keep their best-ranked events that fit. If the long-items chunks alone do not fit, they keep their best-ranked events and the focus chunks keep none. The cache never holds more than its limit. A trimmed chunk is fetched again whenever the required set changes, or once its set fits, so it is never trimmed for a set it no longer belongs to.
- **Cancellation.** A load the new focus window no longer wants is aborted through its signal and is not reported as failed. A chunk is fetched at most once while it is loading or cached.
- **Failures.** A failed chunk stays failed, and is not fetched again, until the app calls `retry()`, which reloads only failed chunks (2, AC-24). A failed neighbour is reported but does not make the view failed.
- **Engine.** The loader builds the `SpatiotemporalEngine` from the loaded focus and long-items chunks, deduplicated by ID, and rebuilds it only when they change. Each view reports every wanted chunk as `loading`, `loaded` or `failed`, with its role, and the flags `ready`, `failed`, `partial` and `neighboursSkipped`. A focus window that needs no chunk, for example one before the first chunk, is `ready` with an empty engine: the "Empty" state of section 2, not a failure.

**Worker protocol (#56).** The engine runs in `app/src/data/engine.worker.ts`, a same-origin ES module worker that Vite emits as `/assets/engine.worker-<hash>.js`. The map chunk starts it once the map has loaded, so it adds nothing to the initial JS. The worker file only wires messages to `EngineHost` (`app/src/data/host.ts`); the messages are typed in `app/src/data/protocol.ts`.

- The page sends `init` once, with the data root and the cache limit. `cacheLimitBytes` runs on the page, because `WorkerNavigator` has no `maxTouchPoints`.
- Each `query` carries a `seq` and an `EventQuery`: needle, window, bbox, zoom, the globe `cap` or null, and the reader's language.
- The worker keeps one slot for the newest query and drains it on a macrotask, so a burst runs only its newest query. It calls `setFocus` only when the focus window moves.
- A `reply` carries the query, the focus window, the markers and the load state: the index state (`loading`, `loaded`, `failed`) plus the loader's flags and chunk list. A marker holds its ID, position, hidden count, a title picked with `pickLabel` (3.10) with the language shown and the fallback flag, and its `placeId` or null (#58 M1: a square wins a click only over its own events' dots, 3.6). It holds no other field of the event, and its title is null only when the event has no label.
- When a load settles, the worker answers the newest query again with the same `seq`. The page (`app/src/data/client.ts`) applies a reply whose `seq` is at least the last one applied; replies from one worker arrive in order, so an equal `seq` carries newer data.
- A query the engine rejects gets an `error` with its `seq`, and the page logs it. A missing or broken index gives replies with `index: 'failed'` and no markers. Since #53 every build publishes `events/`, so this happens only when the index fails to load. A worker that fails to start is logged, and the map works without events.
- The app's `fetchJson` (`app/src/data/fetchJson.ts`) maps `{ reload: true }` to `cache: 'reload'`.
- A `lookup` (#57) asks for the related events of a detail: its items are `relatedEvents` entries, an ID and the keys of the chunks that hold it. Lookups are numbered apart from queries and never move the query gate; the page settles each lookup with the answer of its own `seq`. The worker answers `lookup` with, per event found, its ID, a title picked with `pickLabel` as a marker's, the language shown, the fallback flag, the interval, `precisionYears` and `personIds` (#58 Q2: a place view names the people of its history without loading any event shard), never a whole `HistoricalEvent`. An ID none of its chunks holds is left out. A lookup may carry a `window` (`near`, `skip`, `take`, #58): the worker then orders the chunks the items name nearest `near` first, looks up only the items whose nearest chunk is among the `take` chunks from `skip`, reading only those chunks, and answers with `more`, the count of items in later pages. A lookup may instead carry `within` (`start`, `end`, `near`, `chunks`, `rows`, #58 PR 3) for a polity row's years `[start, end)`: the worker reads at most `chunks` of the chunks that overlap those years, nearest `near` first, keeps the events whose interval overlaps them, and answers the `rows` nearest `near` (an event that holds `near` before one that ended at it). It counts the rest apart: `more`, the items in the years that a cap left out (an item in an unread chunk that overlaps the years counts here, by its chunk), and `elsewhere`, those in other periods. Each event found also carries its `placeId`. A failed index or chunk gives `lookupError`, and the panel's Retry asks again with `reload`, which also fetches a failed index again for lookups. Lookup chunks sit in their own cache of at most 6, least recently used out first, because the `ChunkLoader` cache holds only the focus window and may trim a chunk. The map provides its client to the event panel through `app/src/data/lookup.ts`; a lookup made before the map has started the worker waits for it, for at most 30 s (`MAP_WAIT_MS`), then fails. When the map cannot start (no WebGL2, a failed map chunk, a map that stopped), `MapArea` provides a client that rejects at once, so the panel shows "could not be loaded" with Retry straight away. Once a lookup reaches the client, the client fails it when the worker has not answered within 10 s (`LOOKUP_TIMEOUT_MS`), and the panel shows "could not be loaded" with Retry. The panel aborts a lookup it no longer needs; the client then drops its `seq`.

**Query rules.**

- Time intersection uses half-open intervals.
- Precision is at most half the window.
- The bbox is split at the antimeridian. Below zoom 3, "here" is the centre's macro-region, not the bbox (section 2).
- `minZoom` comes from relevance. An event shows only from its `minZoom`, with one exception: when fewer than 12 density cells are disclosed, the best-ranked held events fill free cells up to 12 markers (`MIN_MARKERS`). Below zoom 3 the world-view balance chooses among those same held events and never adds others, so a view with 12 or more disclosed cells shows no event above its `minZoom`.
- **At most 14 markers (#115, AC-5).** No view returns more than `MAX_MARKERS = 14` markers, at every zoom, on every screen, on the flat map and the globe. The engine places events in rank order (`byRank`), so the first 14 density cells placed keep their best event as a marker. Each later cell folds into the nearest kept marker on the sphere: the largest dot product of the unit vectors, with a tie going to the better-ranked marker. All of that cell's events add to the marker's hidden count, so the halos still count every disclosed event (PRD-EVT-04). The fill to 12 runs only below 12 markers, so it never passes 14; a unit test fails if `MAX_MARKERS` drops below `MIN_MARKERS`. On the globe the horizon cap applies first, so far-side events take no place and join no halo. A domain filter, when `EventQuery` gains one, applies before the limit: the 14 are chosen among the events that pass it. Below zoom 3 the world-view balance below (#126) chooses which cells keep a marker; from zoom 3 the cut is by rank alone. On the full `data-2026-12-11` build the 1440 px world view at zoom 2 goes from 17 to 14 markers at 1500 and from 36 to 14 at 1914. A phone's world view can stay below 12, because its narrow map holds fewer 128 px cells; the limit cannot raise that number.
- The grid density limit applies, then deduplication by ID, then the memoized query cache.

**Relevance (INV-5)** is computed at build time and never uses page views. Each signal is normalised to 0..1 within its domain and century. The score is the weighted mean over the signals present for that item, with the weights renormalised over those signals. The record lists which signals were used.

| Signal | Weight | Build-time source |
|---|---|---|
| Language breadth: number of Wikipedia language editions with an article, with English counted like any other | 20% | Wikidata sitelinks (CC0) |
| Curated inclusion: number of distinct independent curators listing the item | 25% | Wikidata P1343 "described by source" (distinct works), P1435 heritage designation, NOAA significant-event status, Pleiades (M4) |
| Physical impact, log-scaled within its domain | 30% | NOAA deaths and magnitude; Wikidata P1120 deaths, P1082 population, P2046 area; HYDE population (M4) |
| Cross-region reach: number of distinct macro-regions among the item's linked participants, places and successors | 15% | Wikidata P710, P276, P17, P1366 |
| Evidence quality: precision and number of sources | 10% | Pipeline |

**NOAA signals (issue #52).** A Wikidata event merged with a NOAA row gains 1 curated inclusion for NOAA's significant-event status, a second curator. A `noaa-eq:<id>` event has no curated inclusion at all (lead, 2026-12-11): every NOAA row is on NOAA's list, so the value is a constant and ranks nothing within its group. A NOAA event with neither deaths nor magnitude therefore scores from evidence quality alone. Its deaths (`deathsTotal`, else `deaths`, log-scaled) and its magnitude (`eqMagnitude`) are two more physical-impact quantities, each ranked within domain and century like the Wikidata properties; a missing value is absent, never zero. The NOAA source counts toward evidence quality. A `noaa-eq:<id>` event has no sitelinks and no link targets, so language breadth and cross-region reach are also absent for it. Magnitude and deaths feed only the score: `HistoricalEvent` has no field for them.

Because sparse Wikidata coverage of non-Western items lowers their raw signals, the report prints the score distribution per macro-region for every century. Balance is enforced at display time, below, not by the score.

**Balance.**

- **Macro-regions.** There are ten, each a fixed group of UN M49 sub-regions:

  | Region | UN M49 sub-regions |
  |---|---|
  | Europe | Northern, Western, Southern, Eastern Europe |
  | West Asia and North Africa | Western Asia, Northern Africa |
  | Sub-Saharan Africa | Eastern, Middle, Southern, Western Africa |
  | Central Asia | Central Asia |
  | South Asia | Southern Asia |
  | East Asia | Eastern Asia |
  | Southeast Asia | South-eastern Asia |
  | Northern America | Northern America |
  | Latin America and the Caribbean | Caribbean, Central America, South America |
  | Oceania | Australia and New Zealand, Melanesia, Micronesia, Polynesia |

  A point takes the region of the Natural Earth admin-0 country containing it. A point at sea takes the region of the nearest country within 500 km, otherwise the region nearest by distance. Modern countries are used only as a lookup key; they are never shown. `pipeline/fetch/regions.py` holds the table from Natural Earth's `SUBREGION` values (taken from UN M49) to the ten regions; Natural Earth's "Antarctica" and "Seven seas (open ocean)" have no region, so a point there is treated like a point at sea.
- The "Meanwhile" list takes events round-robin across the ten macro-regions by rank. No region may hold more than half the list (rounded up), so the list may be shorter.
- It keeps at least `min(5, available)` domains when the candidates allow: a lower-ranked item from a missing domain replaces the lowest-ranked duplicate-domain item.
- The default world view (below zoom 3, flat and globe) caps its markers too: no region holds more than 40% of the markers and no domain more than 30%, when other regions or domains have candidates (#126). The engine reads each event's published `region` and `domain`. Balance changes which events show, never how many: the count stays the one of the 14-marker limit and the fill to 12. The candidates are every disclosed cell's best event in rank order. Only when fewer than 12 cells are disclosed, the case in which the fill to 12 runs, the best held event of every free cell follows in rank order; with 12 or more disclosed cells the balance picks among disclosed cells only. With N markers, the caps are 40% and 30% of N rounded down, never below 1 (5 and 4 for 14; 4 and 3 for 12). Pass 1 keeps a candidate while its region and its domain are both under their caps. Pass 2 fills any slot left with the skipped candidates in the same order, so a view with one region or one domain gives the rank-only result. Every disclosed cell not kept folds into the nearest kept marker, as past the 14-marker limit, so the halos still count every disclosed event; a held event kept as a marker hides nothing, because its own cell holds no disclosed event. On the full `data-2026-12-11` build the 1440 px world view at zoom 2 meets both caps at 1500 and 1914 (the largest domain goes from 6 of 14 markers to 4: social-history at 1500, politics at 1914). Over 20 sample years (-2000, -1500, -1000, -500, -200, 0, 200, 500, 800, 1000, 1200, 1300, 1400, 1500, 1600, 1700, 1800, 1900, 1914, 2000) it meets both caps in 13, against 3 before. It misses at -2000, -1500, -1000 and -200, where 4 to 7 cells are disclosed and the fillers share their domains (at -1000, 8 of the 12 candidates are politics), and at 1200, 1300 and 1600, where Europe or social-history holds too many of the candidates. A phone's world view rarely meets them: it holds 3 to 12 markers, and 30% of a small N asks for more distinct domains than the view has. These views keep the rank-only choice for the slots the caps cannot fill.
- The pipeline report checks the **displayed** selection for a fixed set of probe views (world at every 25th year from 1000 to 2000, plus the journey views). It **warns** and lists gaps when a region with candidates above the median score was skipped. It **fails** the build only if a probe view's list breaks the half-list cap, which would be a code bug.

### 3.8 App structure

`app/` (React) contains `map/` (MapLibre, style, layers), `timeline/`, `panels/`, `search/`, `deep/` (cosmic and paleo renderers chosen by `eraOf(t)`), `data/` (chunk, archive and shard loading with per-piece load state), and `state/`.

View state is one object `{t, span, center, zoom, projection, layers, selected, compare, lang}`. It is mirrored in the URL hash with `replaceState`, at most once per 150 ms. Search uses a prebuilt static index of titles and alternate names, split by first letter, loaded on focus.

**URL hash.** The hash is `key=value` segments joined by `&`, for example `#t=1500&s=200&c=10.25,45.25&z=5.6&p=flat&lang=it&sel=wd:Q153529,1500`. M1 has these keys:

| Key | Value | Default when missing or invalid |
|---|---|---|
| `t` | Date, astronomical decimal year | 1500 |
| `s` | Window width in years | 200, widened to the narrowest window allowed at `t` |
| `c` | Map centre, `longitude,latitude` in degrees, 5 decimals | The world view centre |
| `z` | Map zoom, 0 to 22, 3 decimals | The world view zoom for the screen |
| `p` | Projection, `globe` or `flat` | `globe` |
| `lang` | `it` or `en` (3.10) | The browser language |
| `sel` | Selected polity: `<entity>,<year>`, with `,agg` appended for an aggregate row (3.6). The entity is at most 200 characters, the year at most 11 digits | No selection |
| `sel` (event or place) | `<id>` alone, no year: `sel=wd:Q244952%23P571`. Every `#` is written `%23`. The detail shard's `kind` says whether the ID is an event or a place (#57). At most 200 characters | No selection |
| `l` | Layers that differ from the default, comma-separated: `-<id>` off, `<id>` on. IDs: `borders`, `events`, `places`, `reference`; all on by default (#62). Unknown IDs are ignored | Every layer on; an invalid value is removed |

- The globe/flat toggle and the full-screen button ship in the map chunk, with the map. The initial JS checks only the shape of the `sel` entity; the map chunk applies the exact ID rule of `@diorama/schema`, which would add about 2 KB to the initial JS.
- Each part of the view reads and writes only its own keys (`app/src/state/`, `timeline/url.ts`, `state/lang.ts`), so moving the map cannot write the date and the reverse (INV-1).
- One writer collects every change and writes the hash at most once per 150 ms, merging into the hash as it is then. A view the reader has not changed leaves its keys as the link had them; a malformed `sel` is removed.
- `lang` is still written by `state/lang.ts`, at once and outside the shared writer, so a language switch and a view write can land less than 150 ms apart. Both use `replaceState` and merge into the current hash, so neither loses the other's keys. `lang.ts` tells the writer of its write, so the writer does not take it for the reader's edit.
- A hand-edited or pasted hash moves the map and the timeline without a reload, and a new `sel` selects that polity once the map finds it. The writer first drops queued keys that the edit sets, so a write on its way cannot undo the edit. It does so even when its timer runs before the edit's `hashchange`, which a busy page can do: a hash that differs from the last one the writer knows of is the reader's edit. The camera moves only for a `c` or `z` whose text differs from the camera's own encoding, so an edit of `t` alone leaves the map exactly where it is. `replaceState` fires no `hashchange`, so the app never reacts to its own writes.
- `sel`: the entity and the year name the polity without a geometry ID (3.3). The flag keeps an aggregate apart from the member row of the same entity, as the selection does (3.6). The year is the date the reader had when the link was written. On opening, the map selects the entity's row at the date it draws, as a live selection follows the date. When `t` was edited to another year, the date wins.
- `l` (#62, `app/src/state/layers.ts`): a default view writes no `l`, so a link made before a layer existed opens it at its default. A malformed value (bad syntax, an empty entry, an ID named twice) is invalid as a whole: the page shows every layer and removes `l`. A hand edit changes the layers only when `l` itself changed. A valid `l` in a link keeps its text as written, unknown IDs and a non-canonical order included, until the reader next toggles a layer; the toggle writes the canonical form. Hiding borders hides every polity layer, the "no polity recorded" stipple and the "not loaded" hatch together, so hidden borders never read as unrecorded land; a turned-off reference is not credited once the map has drawn a frame without it. With borders hidden, the polity panel and the place view's "In {polity}" say the borders are hidden instead of waiting or saying none, and the border notice and its hatch row are not shown. A layer added while its group is off is added hidden (`app/src/map/shown.ts`), so it requests no tile. Events off empties the markers and sends the engine no marker query; on sends one for the unchanged camera and date (INV-1). The engine worker keeps running for the panel's lookups (`app/src/map/visibility.ts`, `events.ts`).
- `p`, on load and on a hand edit alike: a valid value is followed. An invalid one gives `globe`, and the app writes `p=globe` so the link says what the page shows. A removed `p` keeps the projection on screen and is written back only when the hash had `p` before the edit; a hash that never had `p` stays without it.
- A `sel` the reader removes by hand is written back from the selection: removing it does not clear the selection.
- `sel` with one part is an event or a place (#57, `app/src/state/view.ts`). In a `wd:` ID, `%23` reads as `#`, and a literal `#` is accepted and written back as `%23`. Any other ID is kept exactly as written: `ID_PATTERN` allows `#` only in `wd:Q…#P…`, `wd:` IDs never hold `%`, and other local parts are percent-encoded, so their `%XX` belong to the ID. The initial JS checks only the shape; the event chunk applies `isId`. Two `#`, a `#` outside a `wd:` ID or a bad `wd:` shape is malformed and removed.
- An event or place in a link loads its own detail shard (`app/src/data/details.ts`), so it opens at any date with no event chunk loaded, and moves neither the camera nor the date (AC-12, INV-1). The ID first follows the redirect map, keyed by `wd:Q…` only: a property event `wd:Q…#P…` is looked up whole, then by its item, and keeps its suffix (`app/src/data/restore.ts`). While the shard loads, and after a failed load until Retry, the hash keeps `sel` as written; then it holds the resolved ID. An ID its shard does not hold is dropped with a note. A detail of kind `entity` becomes a polity link; a `person`, which has no view in M2, is dropped as unknown. One selection exists at a time: an event or place replaces a polity without announcing "cleared", and the reverse.
- **The place view** (#58 PR 2, `app/src/panels/place/`, a lazy chunk the event panel imports on the first place selection). Under the place's name it shows its type (`place.type.<slug>`), "In {polity}" as a button that selects the polity whose shown `polity-fill` is under the place's point (the map provides that probe through `app/src/data/polityAt.ts`; off screen, or on the far side of the globe, it reads "not on the map now"), the history as buttons sorted by start with `eventWhen()` and the title, the people of that history (at most 12 named per selection, from their own shards; names once shown stay as "Load more" adds rows, so no more than 12 person shards load), and the Wikidata item link with the `src:wikidata` record. The place's own interval is not printed. A history row opens its event as a panel selection that carries Back: Back opens the place again, focuses its name at once, then moves focus to that row once the history has loaded, unless the reader moved it meanwhile. Back opens the first page again, so a row that "Load more" had shown is not there, and focus stays on the name. Back is one level and is not in the URL; any other selection, a clear or a polity drops it. An event's "Where" is a button to its place. The ring marks a selected place at its record's point, wider than an event's; like any item selection it does not follow the date, so when the date hides the square the ring stays. Failures: a failed place shard shows the load notice with Retry and keeps `sel`; a failed history lookup shows "could not be loaded" with Retry while the name and sources stay; a place with no events found shows "No dated items in the data for this place".
- **A polity's related events and places** (#58 PR 3, PRD-GEO-05, `app/src/panels/polity/related.tsx`, a lazy chunk the polity panel imports once a row is shown). Under the facts, two disclosure buttons with `aria-expanded` and `aria-controls`, "Related events" and "Places of these events", start closed, and nothing loads until the reader opens one. Then the entity's own detail shard loads, and one worker `lookup` over its `relatedEvents` serves both lists. The lookup holds only the selected row's years (3.7, `within`): at most 4 chunks and 50 rows, nearest the map's date at the moment the list opens. Two notes follow, each shown only above 0: "N more in this period" counts the related events in the row's years that a cap left out (an event in an unread chunk that overlaps the years counts here, by its chunk), and "N in other periods" the rest. They are notes, not "Load more" (lead's decision of 2026-12-12). Event rows read as the place history's. The places are the distinct `placeId`s of the listed events, ordered by their earliest event, then by ID: entity records carry no places (lead's decision Q1 of 2026-12-12, amending the #58 criterion "from the entity's detail record"). At most 12 are named from their own shards, then "and N more" (lead's decision of 2026-12-12); a place whose name cannot be shown is "name not available", never an ID. A row selects its event or place as a panel selection, so focus moves to its title, and gives it "Back to the polity" (Q7, one level). Back selects the polity's saved row through the polity store, as "In {polity}" does: no link restore, no camera move, no redirect map. The name takes focus, the list that opened the item opens again, and focus moves to that row once it shows, unless the reader moved it. If the date has left the saved row meanwhile, the map follows the selection to the row at the drawn year, or clears it with the "no recorded shape" note; the list opens with no row to focus, so focus stays on the name, and it looks nothing up while the date lies outside the row's years, so the stale row is never loaded. This follow runs only for a Back selection, which carries `reopen` in the polity store; every other polity selection is the row the map drew and keeps its behaviour. The related lists clear `reopen` once they have used it, so a later mount opens nothing again. A failed related-lists chunk shows "could not be loaded" with Retry. An entity without a detail record (relation-only IDs) says the data has no related events or places; a failed shard or lookup says "could not be loaded" with Retry; a row with none in its years says so. The polity's facts never change. On the fixture build the Duchy of Milan has none in its 1497–1501 row and 3 in other periods; on the `data-2026-12-11` full build its record lists none.
- The map resolves `sel` in the label points of the archive the date asks for, once it is on screen. During an era crossing, or before the throttled filter reaches the new date, it waits. It follows the redirect map, then takes the row at the drawn year. If the entity, or its redirect target, is not in that era's data, the selection is dropped and the panel says so. If the entity is there with no row at that year, the panel shows the usual "no recorded shape" note. A merged ID resolves to its target, and the hash then holds the target.
- The redirect map (#69, `app/src/data/redirects.ts`). `loadRedirects()` fetches `redirects.json` (3.5) only when a link carries `sel`: `restore.ts` calls it for an event or place, and the map's link restore calls it for a polity. A page opened without `sel` never requests it. A click, a key or a panel button selects an ID from the current data, which is never a merged ID, so the item store marks only a link's load with `redirect`; that flag survives a failure, so Retry still follows the map, and a miss without it is unknown. The loader checks the envelope (`kind: 'Redirect'`, `schemaVersion: 1`, `records` an array) and that every `from` and `to` passes `isId`; anything else is a failed load. It keeps a successful map for the page's life and drops a failed one, so the next call fetches again. It is imported only from the restore chunk and the map chunk, never from the initial JS. Resolution stays in `resolveId` (cycles, `MAX_REDIRECT_HOPS`, `exists`) and `resolveItemId` (the suffix rule). When the map fails to load, the ID is tried as written:
  - an event or place its shard does not hold shows the load notice with Retry, not the unknown-ID note, because the miss is not proven; Retry loads the map again;
  - a polity that is not in the era's data is dropped with the usual note and a console warning, with no Retry (#69 Q5).

### 3.9 Performance budgets

**Reference machine:** the owner's development PC. Its CPU, GPU and browser version are recorded in `TESTING.md`, and results are compared only on that machine. `app/e2e/budget.spec.ts` enforces the border budgets on the full build, and on every verify it checks each fixture p50 against max(baseline × 1.25, baseline + two frames) from `fixtures/baseline.json` (`TESTING.md`, "Performance budgets"). Full-data results are in 3.6.

- **Border change (scrub step).** Time from the filter change to the next idle frame, fades off, 30 steps: under 100 ms p50 and under 250 ms p95. Spike: 62 / 200 ms (verify run on `d128ca7`; an earlier run gave 72 / 192 ms).
- **Continuous drag.** A 3-second drag across 120 years: from the last input to the idle frame, under 400 ms.
- **First map** (full build). Under 3.0 s from navigation start to the first `idle` with the polity source loaded, under Playwright network throttling of 10 Mbit/s and 40 ms RTT, with an empty cache.
- **Critical data** (full build) for the 1500 world view: under 1.5 MB. This is the sum of `transferSize` from the Resource Timing API for requests made before that first `idle`, with the preview server gzipping text responses. Prefetch starts after the first `idle` and is excluded.
- **Initial JS:** under 450 KB gzipped, with MapLibre in its own chunk. `npm run build` fails above it (`scripts/check-initial-js.mjs`, which counts the scripts and module preloads in the built `index.html`).
- **Engine.** One query on a fixed seeded fixture of 50,000 events, all in view, takes under 8 ms in a Vitest benchmark. This includes the "meanwhile" scan.
- **Place squares (#58).** No budget. `budget.spec.ts` records one scrub of 1400 to 1600 at Milan zoom 11 with the squares drawn, and never enforces it; the fixture regression guard stays at zoom 3.2, below any place tile, and `fixtures/baseline.json` has no entry for it.
- **Mobile.** The Pixel 7 profile renders in software, so its numbers are recorded in the PR but not enforced. The spike measured a 358 ms p50 scrub step there (3.6). The real-phone check (section 5, question 7) gates M1.

### 3.10 Languages (PRD-I18N)

**UI strings.** Every visible string comes from a message catalogue keyed by ID (`app/src/i18n/en.json`, `it.json`), with ICU plural rules through `Intl.PluralRules`. No component contains literal UI text. oxlint enforces this with `react/jsx-no-literals` configured with `noStrings: true`, `ignoreProps: true` (otherwise `className` and `data-testid` are flagged) and `restrictedAttributes: ["aria-label", "aria-description", "aria-valuetext", "placeholder", "title", "alt"]`. The rule does not catch strings inside expressions such as `{cond ? 'yes' : 'no'}` or text props of our own components; the key-parity test, the Italian journey (AC-30) and review cover those. Text built outside JSX (time formatting, era notes, notices, `document.title`) also comes from the catalogue. A Vitest test fails when a key exists in one catalogue but not the other. The bundle loads only the active catalogue.

**Language choice.** The view state gains `lang` (`it` or `en`), stored in the URL hash. If the URL has no `lang`, the app uses `navigator.language` (`it*` gives Italian, anything else English). A switch in the top bar changes it without reloading the map or the timeline. `<html lang>` follows the active language (WCAG 3.1.1). Any text shown in another language carries `lang="<code>"` on its element (WCAG 3.1.2).

**Formatting.** Numbers use `Intl.NumberFormat`. Calendar dates use the time module's own formatter with month names from `Intl.DateTimeFormat` (`{month: 'long'}` on a fixed reference date), never a JS `Date` built from the event. Eras and deep time have their own rules per language, in the time module:

| | English | Italian |
|---|---|---|
| Year before 1 CE | 44 BCE | 44 a.C. |
| Early CE year | 79 CE | 79 d.C. |
| Century | 15th century | XV secolo |
| Deep time | 66 million years ago, 4.5 billion years ago | 66 milioni di anni fa, 4,5 miliardi di anni fa |
| Precision note | dated only to the decade | datato solo al decennio |

The date parser reads numbers with the active language's separators (`1.500` is 1500 in Italian; `1,500` is 1500 in English; `4,5 Ga` is 4.5 billion years in Italian). It accepts era words and units from both languages (`44 BCE`, `44 a.C.`, `66 Ma`).

**Data labels.** The pipeline stores `title`, `description` and place and person `names` as maps from language code to text, from Wikidata labels and descriptions (CC0), fetched with the same snapshot. It always keeps `it`, `en` and `mul` when present, plus the first available label from a fixed chain: `fr, es, de, pt, ru, zh, ja, ar`, then the label of the earliest-created language edition among the item's sitelinks. `mul` is Wikidata's multilingual label: some items now carry their English-script name only there (Angola, wd:Q916, has no `en` label). The fallback applies only to an item that exists and has no label in `it`, `en`, `mul` or any chain language; for such an item the refresh records the first-revision timestamp of each Wikipedia sitelink, from that Wikipedia's API, with at most 500 lookups per snapshot. A missing language stays missing; the pipeline never machine-translates, and never drops an item for lacking an Italian or English label. The event stage makes this cut (#50, `pipeline/events/labels.py`) on every title, description and name map, and writes its records to `data/stage/wikidata/`; the publish step (#53) only re-checks it. Labels follow decision B6: A human without a P570 that counts may appear in the archive only as a bare QID, as a link value in item-links. No attribute, date, label or place of that human is stored.

The app shows the reader's language, else English, else `mul`, else the first label in the chain. A fallback shows a small marker with the language actually used ("EN", "ZH") and carries `lang` on its element.

Polity label points carry `n` (Cliopatria's name, used for English) and `n_it` (the Wikidata Italian label of the polity's QID, when one exists). In English the text-field is `n`. In Italian it is `n_it`; without one it is `n` followed by the fallback marker, a smaller, lighter " EN" in the same label (a `format` expression in `app/src/map/style.ts`). The Kingdom of Hungary at 1500 (wd:Q16056854) shows it on the fixtures. The canvas has no per-label accessible text, so the marker is visual; the panel and search carry `lang` on their elements. The search index holds every shipped name.

**Data cost.** Two languages add about 25% to event chunks and label points (most Italian labels are short or absent). The 1,500-event and 300 KB chunk caps still apply, so chunks get slightly shorter.

**Map glyphs.** Map labels are drawn from the Inter 600 files the UI already ships (`@fontsource/inter`), through the style's `font-faces` property (MapLibre 6.7 and later): MapLibre fetches a font file only when a label needs a character in its range and rasterises the glyphs itself. So the map ships no glyph PBFs and no font beyond Inter: polity names use its upright 600 files, and event titles (#56) its italic 600 files from the same package. Both use fontsource's latin, latin-ext, vietnamese, greek and cyrillic subsets and ranges (`app/src/map/fonts.ts`). Other scripts fall back to MapLibre's local font. #63 kept this glyph set and ships no Noto glyph PBFs: on the full build of 2026-12 every character of every map label is in these declared ranges (see "Fonts").

**Fonts.** A pipeline check collects every code point of the labels the map can draw and checks it against the `unicode-range` values declared for the shipped label files in `app/src/map/fonts.ts`. Covered means inside a declared range, so invisible format characters in those ranges, such as U+200E (left-to-right mark), pass. Panel text is not checked: the panels draw any script with system fonts. Italian accents are in Latin-1 and covered by all three fonts; source names such as "Đại Việt" need Latin Extended Additional, and fallback titles may need CJK or Arabic. The build runs the check on its temporary output before the swap (`check_output` in `pipeline/build.py`), so an uncovered polity or place name fails the build and keeps the previous output. `pipeline/tests/test_glyphs.py` tests it, and `python -m pipeline.glyphs <public/data folder>` prints the characters and the labels that use them for any build (#63). The labels it reads are the ones the map can draw: polity `n` and `n_it` upper-cased, the `pickLabel` result of each event title for `it` and `en` with its fallback marker, and place `n` and `n_it`. A polity or place name with an uncovered character fails it. An event title with an uncovered character is shown in the panel (system fonts) but not as a map label (`coveredByLabelFont`, `app/src/map/events.ts`), so it is listed, not failed.

The full build of 2026-12 has 66,316 label instances (59,446 distinct by kind, ID and text) over 210 code points, all covered; the fixture build is covered too. Titles in Chinese, Japanese and Arabic exist, but each item also has a label that `pickLabel` chooses first for `it` and `en`. So the map ships no other glyph set and no right-to-left text plugin. The plugin would add a lazy script for no label the map draws today. If a later build has an uncovered polity or place name, this test fails and that build decides: a font subset, or excluding the name from the map as for event titles.

**Coverage report.** The pipeline report prints the share of shipped items with an Italian title, per region and century, so missing Italian labels are visible, not hidden.

### 3.11 Security and operations

- **Static only.** No accounts, cookies, personal data, or analytics until approved.
- **Untrusted text.** All source text is rendered as React text nodes or MapLibre `text-field`, never as HTML. The panels render every source string through one component, `SourceText` (`app/src/panels/SourceText.tsx`, #57), and oxlint's `react/no-danger` makes any `dangerouslySetInnerHTML` a lint error. Links render only `https:` URLs, already validated by the pipeline. External links use `rel="noopener noreferrer"`.
- **Headers** are delivered by `vercel.json` (`headers`):
  - CSP: `default-src 'self'; script-src 'self'; worker-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; font-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'`. MapLibre styles some elements inline, which is why `style-src` allows it. `maplibre-gl.css` draws its 39 control icons as `data:image/svg+xml` backgrounds, which is why `img-src` allows `data:`. Data and fonts are same-origin, so `connect-src` lists no other origin; a separate data origin would be added there.
  - No `blob:`. MapLibre 6.21 starts its worker from a `blob:` URL only when the worker URL is cross-origin (`workerFactory` in `maplibre-gl.mjs`). The app calls `setWorkerUrl` with the same-origin worker that Vite emits, so MapLibre starts it directly and `worker-src 'self'` is enough. MapLibre decodes images with `createImageBitmap(blob)`, which loads no URL and needs no `img-src blob:`. Evidence: the spike map (MapLibre 6.21, PMTiles, worker) built and served under this CSP renders polities with zero violations (issue #16). The product map confirms it (issue #10): `app/e2e/headers.spec.ts` loads the build with MapLibre, its worker, the PMTiles archive, the basemap and the label fonts, waits for drawn polities and labels, and finds zero violations and one worker, `/assets/maplibre-gl-worker-<hash>.mjs`. The event engine worker (#56) is a second same-origin file, `/assets/engine.worker-<hash>.js`, started with `new Worker(new URL(...), { type: 'module' })`; the same test finds it and no other worker. The build's licence scan reads the worker's own bundle (`scripts/third-party-licences.mjs`, `api.worker`), because the client bundle sees the worker only as a script asset. A control test shows that the same policy blocks a `blob:` worker. Label fonts load by `fetch` under `connect-src 'self'`, so `font-src` needs nothing more. If a later change needs `blob:`, a browser test must show the violation first.
  - Fonts stay files under `font-src 'self'`. Vite must not inline them as `data:` URLs (`build.assetsInlineLimit`), or the CSP blocks them.
  - Never add `vercel.live` or another Vercel Toolbar origin to the CSP. Vercel injects the Toolbar on previews and the CSP blocks it; turn the Toolbar off for pre-production instead (Project Settings > General > Vercel Toolbar), or send `x-vercel-skip-toolbar` when checking.
  - `scripts/serve-static.mjs` serves the build with these rules for `app/e2e/headers.spec.ts`. It proves our config and the app under these headers, not Vercel's behaviour.
  - `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy` with everything off.
  - `/third-party-licenses.txt` (3.4) is plain text under the same rules. Its own rule sets `Content-Type: text/plain; charset=utf-8` (issue #45), because it holds non-ASCII text and the host's default charset is not guaranteed; the catch-all rule sets no Content-Type. `app/test/vercel.test.ts` checks the rule. `app/e2e/headers.spec.ts` checks the served headers, but the local server already sends that type for `.txt`, so the e2e cannot tell whether the rule applies. Only a Vercel preview proves what the host really sends.
- **Modern reference (#61).** The extract is same-origin under `/data/osm/`, read by the existing `pmtiles://` protocol under `connect-src 'self'`, in the same MapLibre worker, with the shipped fonts. It needs no CSP or header change: the `.pmtiles` rule already covers it. The `NOTICE.txt` Content-Type rule that PR A needs arrives with the file it serves.
- **Data on another origin.** If data is ever served from a separate origin (fallback if Vercel's static limits are exceeded), that origin sends CORS headers allowing `Range` and exposing `Content-Range`, `Content-Length` and `ETag`.
- **Hosting.** Vercel, by owner decision (`m0-gate.md`, decision log). The host must serve byte ranges and must not recompress `.pmtiles`; `vercel.json` sets `Content-Type: application/octet-stream` for `.pmtiles`, `Cache-Control: public, max-age=31536000, immutable` for hashed assets, and a short cache for data indexes. Range support is checked on a Vercel preview only after the owner approves. Git deployments are off, so every deploy goes through the CLI; Hobby caps one CLI upload at 100 MB in total, data included, and `.vercelignore` keeps `spike/`, raw data and test output out of it. `vercel build` followed by `vercel deploy --prebuilt` uploads only the build output. The Hobby plan allows non-commercial use only. Nothing is deployed, and nothing paid is activated, without approval.
- **Repository.** The repository is public. No secrets exist or are needed. Snapshots are public release assets of open data.

### 3.12 Quality protocol

There is no hosted CI. `npm run verify` runs:

1. oxlint;
2. `tsc -b`;
3. Vitest (unit, engine, time fixtures, pipeline contract tests on fixtures), with `e2e/` excluded;
4. Playwright on the `desktop`, `mobile` and `desktop-gpu` projects (journey, budgets, deep time, failure states, keyboard and axe);
5. the production build.

Screenshots of every journey step go to `test-results/shots/` and are attached to PRs that change visuals. `TESTING.md` documents it.

## 4. Acceptance and proof

| ID | Done when | How to check |
|---|---|---|
| AC-1 | Panning and zooming the map leaves date, window and resolution unchanged (INV-1) | Vitest `double semantic zoom independence`; Playwright journey step 2 asserts the year label after map moves |
| AC-2 | Changing date or window leaves centre and zoom unchanged to 1e-6 (INV-1) | Playwright journey step 6: 1450, 1500, 1525, 1550 with fixed map |
| AC-3 | At 1500 the world view shows real Cliopatria polities; Italy shows Duchy of Milan and Republic of Venice | Playwright journey steps 1 and 3 (`queryRenderedFeatures`) on fixtures |
| AC-4 | The rendered North Italy polity set at 1450 and at 1550 equals the source rows valid in each year, and they differ | Journey step 6, plus a pipeline test comparing rendered geometry IDs with fixture rows |
| AC-5 | Zooming the map from world to city shows more event markers inside the city's area than the world view shows there, and city-level items appear only at city zoom. No view holds more than 14 markers (3.7, #115) | Vitest progressive disclosure and the 14-marker limit; `events.spec.ts` on the real fixture build; journey step 4 |
| AC-6 | Selecting Santa Maria delle Grazie (`wd:Q244952`) opens its place view with "15th century" for its construction (`wd:Q244952#P571`), a Wikidata source link, and The Last Supper (`wd:Q128910`) in its history | Journey step 5 |
| AC-7 | "Meanwhile" is non-empty when other regions have candidates, and no region holds more than half the list (rounded up) | Vitest `meanwhile balance` with a 10-Europe and 1-Africa fixture; journey step 7 |
| AC-8 | Every date is shown no more precisely than its source, and calendar dates round-trip exactly (INV-2) | Vitest time fixtures: 1 Jan, 1 Mar, 15 Aug, 31 Dec in leap and common years; century values 1400, 1401, 1500, -99, 0; Wikidata precisions 0 to 11 |
| AC-9 | Land without a recorded polity uses the stipple; tiles that failed to load use the "not loaded" hatch; the two never share a pattern (INV-3) | Style unit test; Playwright with one polity tile request blocked |
| AC-10 | Border changes never draw geometry absent from the source (INV-4) | Style test: no geometry interpolation and no polygon opacity transition |
| AC-11 | Relevance has no page-view input and records the signals used (INV-5); the balance report runs on every data build | Pipeline tests on the score function; `report.json` exists with probe views |
| AC-12 | A shared URL restores date, window, centre, zoom, projection and selection, including a selection outside the loaded chunks | Playwright: open a URL with `sel=` at another era; Vitest `fromHash`/`toHash` round trip |
| AC-13 | Before 4.54 Ga there is no map canvas; at 200 Ma modern land is hidden and a named reconstruction is shown | Playwright deep-time test |
| AC-14 | Every budget in 3.9 holds on the reference machine | Full-build run at milestone close (3.5): Playwright and Vitest benchmarks, with results, commit SHA and machine recorded in the milestone-close PR |
| AC-15 | Every shipped dataset, font and media asset appears in the attributions view (minimal view in M1, complete in M3) with its licence and, where altered, a "modified" note | Pipeline test: each `public/data` artifact maps to a `sources.lock.json` entry; each shipped font maps to an entry in `app/src/credits/inventory.json`, not to `sources.lock.json` |
| AC-16 | Keyboard: the timeline is a focusable slider; arrows, `+`/`-` and space work; panels are reachable by Tab | Playwright keyboard test; axe scan with no serious violations |
| AC-17 | Geometry rows that touch and overlap in time never share a colour slot (INV-6) | Pipeline test over the full colour graph |
| AC-18 | Santa Maria delle Grazie has its own place marker at zoom 11 or more in Milan | Journey step 4 |
| AC-19 | Below zoom 3, in both projections, "here" lists only events in the centre's macro-region and "meanwhile" only events outside it; a centre at sea uses the nearest region | Vitest region-rule tests, including a mid-Atlantic centre |
| AC-20 | Two builds on the same input give byte-identical JSON and identical decoded PMTiles tile contents, and `npm run verify` needs no network (INV-8) | Pipeline determinism test as defined in 3.5; verify run with the network disabled |
| AC-21 | No two records share an ID; a merged QID resolves through the redirect map (INV-7) | Pipeline uniqueness test; Vitest redirect fixture |
| AC-22 | At any year exactly one era archive copy of a geometry row matches; crossing an era boundary shows no doubled polygons and no frame without polities (INV-9) | Pipeline test on clipped `f`/`t`; Playwright crossing 1500 with tile requests delayed 500 ms, asserting unique rendered geometry IDs and a non-zero rendered polity count on every animation frame |
| AC-23 | An event spanning 1494 to 1559 appears at needle 1550 with a 20-year window, and a 5,000-year window loads only chunks near the needle | Vitest chunk-selection tests; Playwright request log |
| AC-24 | With an event chunk request blocked, the panel shows "Some data could not be loaded", not the empty-data text, and Retry recovers | Playwright route blocking |
| AC-25 | Stored text is raw (an apostrophe shows as `'` on the map and in the panel) and non-https source URLs are rejected | Pipeline test; Playwright label check on a fixture name containing `'` |
| AC-26 | The Meiō earthquake matches across Wikidata and NOAA, a 1700–1752 British date converts correctly, and 100 BCE parses the same through every fetch path | Pipeline fixture tests |
| AC-27 | World view markers below zoom 3: no region above 40% and no domain above 30% of markers (rounded down) when others have candidates; where the candidates cannot meet the caps, as on most phone world views, the marker count stays and the rest go by rank | Vitest `world view balance below zoom 3` in `packages/engine/src/engine.test.ts`; `app/test/balance-data.test.ts` on the desktop world view at 1500 |
| AC-28 | When the cache cannot hold the required set, the panel is marked "partial" and nothing crashes | Vitest cache test with a 1 MB limit |
| AC-29 | The colour build fails, listing the rows, when more than 12 slots are needed | Pipeline test on a synthetic 13-clique |
| AC-30 | The whole primary journey runs in Italian: with `lang=it`, no English catalogue value appears in the page text, dates read "XV secolo" and "1500", Santa Maria delle Grazie shows its Italian Wikidata title, and `<html lang>` is `it` | Playwright journey run a second time with `lang=it`, comparing page text with English catalogue values that differ from their Italian counterparts at each step; axe page-language check; screenshots in both languages |
| AC-31 | The English and Italian catalogues have the same keys, and no component renders literal UI text | Vitest catalogue test; oxlint `react/jsx-no-literals` in verify |
| AC-32 | A missing Italian label falls back through the chain with a marker naming the language used and a matching `lang` attribute; an item with no Italian or English label is still shipped; no text is machine-translated | Pipeline: the event stage ships Smaradahana (`wd:Q4187393`, English its only chain label) with title `{en}` and Catanauan (`wd:Q103872`, no Italian or English label) with `{mul, zh}`, and every string of every stage record equals the entity's label or description in that language (`pipeline/tests/test_events.py`). App: Vitest on the same two items for the marker and `lang` |
| AC-33 | Language follows the URL, else `navigator.language`; switching language keeps date, window, centre and zoom (INV-1) | Playwright with locale `it-IT` and `en-US`, and a switch mid-journey |
| AC-34 | Eras, centuries and deep-time units format correctly in both languages, and the parser reads numbers with the active language's separators | Vitest fixtures: 44 BCE / 44 a.C., 15th century / XV secolo, 4.5 billion years ago / 4,5 miliardi di anni fa; parsing `1.500` (it), `1,500` (en), `4,5 Ga` (it) |
| AC-35 | Every character in shipped labels is covered by a shipped glyph file or is excluded from map labels | Pipeline glyph-coverage test |

## 5. Open questions

1. **City-scale reference basemap.** Recommended: a Protomaps extract from OpenStreetMap (ODbL), styled very light, from zoom 10, labelled "modern reference", shipped with an ODbL notice and a source link. Alternative: OpenHistoricalMap tiles, which are historical but sparse. Blocks only the M2 city-scale task.
2. **Aligned Cliopatria hosting terms.** Recommended: stay on Seshat Cliopatria and ask the UC Merced team. Not blocking.
3. **Seshat variables licence** (mixed CC BY 1.0, MIT, possibly NC-SA). Recommended: use only Cliopatria in M1 to M3 and clarify with Seshat before M4. Not blocking.
4. **Smithsonian GVP terms.** Recommended: verify before M4. Not blocking.
5. **Hosting.** Decided: Vercel (owner, M0 gate decision log); deploy only with explicit approval. A snapshot release (a GitHub release asset) is published only after approval, because it is outward-facing (issue #49). Not blocking.
6. **Language rollout** (PRD-I18N). Decided at the M0 gate: Italian and English from M1. The string catalogue, the `lang` state and labels per language in the pipeline cost little when built first and a lot when retrofitted into every component and data file. Alternative: English first, Italian in M2. Decision for the owner at the M0 gate.
7. **Real phone check.** Headless mobile numbers are software-rendered. Recommended: before M1 closes, the owner opens the local build on one real mid-range phone over the LAN and reports whether scrubbing feels smooth. Not blocking for planning; it gates closing M1.
8. **Source for "no data" versus "no polity"** (`PRD-GEO-04`, second state). Recommended: evaluate OpenHistoricalMap and Seshat coverage metadata in M4. Until then the single "not recorded" state is documented in the legend. Not blocking.

## 6. Revision history

### Revision 2

The independent architecture review returned "Request changes" (1 blocker, 16 important findings). All are addressed above:

- Reproducible snapshot builds, with verify running on fixtures (blocker; 3.5, AC-20).
- Clipped era archives, with one rendered at a time (3.6, AC-22).
- Chunk assignment by overlap, a long-items chunk, focus-window loading and a precomputed histogram (3.7, AC-23).
- Calendar rules per source and fetch path (3.2, AC-26).
- Day-of-year fractions and one date module (3.2, AC-8).
- Precision as a span in years, with the full Wikidata mapping and an epoch per source (3.2).
- No crossfade; row-level colouring; a drag budget (3.6, 3.9).
- Detail shards for places, people and selections (3.5, AC-12).
- Derived-event IDs, geometry key hashes and the redirect map (3.3, AC-21).
- Failure states distinct from empty data (2, AC-9, AC-24).
- Meanwhile at world view, a half-list cap, and a balance report that warns rather than fails (3.7, AC-7).
- Named sources for every relevance signal, with renormalisation (3.7).
- Raw text storage, https-only URLs, and a concrete CSP and headers (3.11, AC-25).
- Measurable budgets on a named reference machine (3.9).
- A decoded-size cache with a mobile limit (3.7).
- "No data" and "no polity" stated as merged for now (2, question 8).
- Licence entries for fonts, "modified" notes and the ODbL obligation (3.4).

### Revision 3

The second review closed every original question and 11 findings, and raised 7 new important findings (N1 to N7). All are addressed:

- Fixture contents, committed raw and rebuilt offline in verify; fixture versus full-build budgets (N1; 3.5).
- Prefetch through `pmtiles` `getZxy` instead of hidden sources (N2; 3.6, AC-22).
- An event-count cap on chunks and long-items chunks, larger cache limits, and eviction order (N3; 3.7, AC-28).
- Mobile budgets recorded, not enforced; first map measured on critical data only (N4; 3.9).
- Ten named macro-regions from M49 sub-regions, with a rule for points at sea (N5; 3.7).
- One "here" rule at world view for both projections; place squares removed from the opening (N6; 2, AC-19).
- A defined determinism comparison (N7; 3.5, AC-20).
- Partly closed items: a 12-slot palette that fails loudly (AC-29), a mechanism for failed tiles and Retry (3.6), and a region quota on world-view markers (AC-27).

### Revision 3.1

The third review closed N1 and N3 to N7. It found that `getZxy` prefetch does not cache tile bytes (R1). The era switch now keeps the old archive drawn until the neighbour's tiles are loaded (3.6). It also adds a domain quota to world-view markers (AC-27), caps fixture size, and removes a leftover "byte-identical" claim.

### Revision 3.2

The fourth review closed R1 and finding 11 and found that border budgets measured on simplified fixtures prove nothing about production (F1). Border budgets are now enforced on the full build at milestone close, with fixture runs as regression checks (3.5). All neighbour-archive layers, not only fills, start at opacity 0 (3.6). Event fixtures are stored one row per item to fit the size cap.

### Revision 3.3

- At the owner's request: Italian and English (PRD-I18N-01 to 04; 3.10; AC-30 to AC-34). Former sections 3.10 and 3.11 are now 3.11 and 3.12. Open question 6 is now the rollout choice.
- Section 3.6 shows the spike timings from `npm run verify` on commit `d128ca7` for all three Playwright projects, and states which configuration meets the budget.
- Section 3.7 lists the spike event set's limits.
- Review of 3.3 (Request changes, I1 to I5) applied: a stricter lint configuration and catalogue text outside JSX; a label fallback chain beyond English with a marker naming the language, and English polity names kept from Cliopatria; `lang` attributes for WCAG 3.1.1 and 3.1.2; parsing numbers with the active language's separators; a glyph-coverage test instead of a missing-glyph warning (AC-35).
- Schema task (#3, PR #21 review): open intervals with an optional `end` and an optional place `interval`; the curated Cliopatria override needs `statusSource`; the `test:` key for fixtures; percent-encoded local IDs; non-finite numbers rejected (3.3, 3.5).

### Revision 3.4

- Timeline task (#9): section 3.5 documents the shape of `polities.changes.json`, taken from the spike, and how the app handles a missing file.

### Revision 3.5

- Snapshot task (#4): the archive, release and lock format; offline builds; the fixture cut and its format, because plain GeoJSON of the 1400 to 1600 polities exceeds the 5 MB cap; the PMTiles comparison confirmed (3.5); the sentence in 3.10 that defines when the earliest-edition label fallback applies.

### Revision 3.6

- Source citation task (#29): `Source` gains an optional `citation`, filled for Cliopatria; 3.3 states which schema changes raise `schemaVersion`.

### Revision 3.7

- Polity era archives (#6): Cliopatria's years are historical (1 BCE = -1), with the evidence, and the pipeline converts them to astronomical years; the era boundaries in astronomical years; the archive and label file layout; the tile-size cap that made GDAL drop rows (3.5, 3.6).

### Revision 3.7.1

- Polity map (#10): the label gate by area and zoom, no labels on aggregates, opaque fills (3.6); the initial JS check (3.9); map glyphs from the shipped Inter files through `font-faces` (3.10); the CSP confirmed with the product map loaded (3.11).
- Review of the polity map (#37): the panel starts collapsed (2); faint aggregate outlines below zoom 5 only, and label fades off while the date moves (3.6); the marked English fallback for Italian polity names (3.10).

### Revision 3.8

- Credits text task (#34): `Source` gains an optional `changes` list of codes, which the credits view translates; builds stop writing the English `modified` note, which stays valid as a legacy field; the code table and how the build ties codes to the steps it ran (3.3, 3.4). schemaVersion stays 1 (additive optional field, 3.3).

### Revision 3.9

- Third-party software licences (#38): the build writes `third-party-licenses.txt` from the bundle, including the packages MapLibre inlines, and fails on a licence outside the allowlist or a missing licence text; the credits view links to it (3.4, 3.11).
- Failed borders (#12): the "not loaded" hatch layer, its place under the polity layers and what that costs; failed archives and the notice that names the year of the borders still shown; Retry through a fresh copy of the archive and `Protocol.add`, and why not `setUrl` (3.6).
- Selecting a polity (#13): the selection key is entity plus aggregate flag; the outline is data-driven paint on every archive's border layers, re-applied on each style change; how aggregates are reached; years from the row key (3.6).

### Revision 3.10

- URL view state (#15): the hash keys and their defaults, `sel` as entity, year and aggregate flag, one writer at most once per 150 ms instead of a debounce, and the redirect map not yet published (3.8).
- Source terms for M2 (#47): NOAA NCEI earthquakes stay public domain on the basis of NCEI's Open Data Policy, since the dataset pages state no licence; the Protomaps extract keeps OpenStreetMap-derived layers only and ships under ODbL with its own notice (3.4).

### Revision 3.11

- Selection polish (#65): a selected polity stays in view of the phone's bottom sheet, with the rule for the selected point; the outline is re-applied in the swap's turn; a rename is announced only when the name shown in the reader's language, or its EN marker, changes (3.6).
- Published file contracts (#48): the event chunk index, event chunks, the density histogram, detail shards and their shard key, and the places archive as a point PMTiles archive from zoom 11 (decision B4); `schemaVersion` stays 1 (3.5).
- Review of #48 (PR #72): the places filter as half-open `[f, t)` with `coalesce`; all 256 shard files always published; the checks #53 must test; #58 loads the chunks a place's `relatedEvents` lists (3.5).

### Revision 3.12

- Event chunk loading (#55): eras of a focus window across a boundary or after the last era; neighbours across a gap; planning from the index count; checks of the index and chunks without ajv's runtime compile, using `checkRecords`; one index reload when a chunk and the index are out of step under `max-age=300`; trimming beyond the lowest band down to the best-ranked events that fit, redone when the required set changes; cancellation; failures that wait for Retry; one engine over the focus and long-items chunks (3.7).

### Revision 3.13

- Border budgets on full data (#17): measurements of the 1800–2025 archive and of the 1500 and 1800 crossings on the 2026-12-09 snapshot. Every border budget holds on `desktop-gpu`, so the era boundaries are unchanged (3.6). The fixture regression guard, max(baseline × 1.25, baseline + two frames) over a five-run baseline, and the reference machine are in `TESTING.md` (3.9).

### Revision 3.14

- Enter during the reveal (#78): the reveal lasts until its ease ends; an Enter pressed meanwhile waits for it and selects at the clear centre the reader then sees; only a newer selection replaces a reveal; Escape and a click take back a waiting Enter, a drag applies it, and a link's selection cancels the reveal; a selection that has not reached the page holds Enter for 1 s at most; a waiting Enter is dropped if the reader moved the focus away from the map, the panel and the page (3.6).

### Revision 3.15

- Wikidata event snapshot (#49): what the refresh fetches for events, places and people, its caps, `--resume`, and that a snapshot release needs approval (3.5, section 5 question 5); the amendment to B3, a sitelink threshold of N = 18 for events and 20 for inceptions applied on read, with the table it was chosen from; 200-QID link queries and the per-property fallback with its `skipped` list; linked humans in a separate query, and the query shape in the store names (3.5); the event sample in the fixtures, zipped one item per line, the fixture cap raised to 8 MB (decision B2) and the AC-26 gap (3.5); Natural Earth 1:110m admin-0 for region lookup and the sub-region table (3.4, 3.7).

### Revision 3.16

- Death dates and `mul` labels (#49, #84): a P570 counts for decision B6 only as a date value whose rank is not deprecated, in the people and linked-humans queries, the refresh and `check_people` (query shape 3, 3.5); `mul` joins the label chain after the reader's language and `en`, in the pipeline's label requests and the fallback test (3.10). The app side of `mul` stays with #84.

### Revision 3.17

- Linked humans in the archive (#49): the linked-humans query applies the B6 rule itself (query shape 4) and stores no rank, date or statement of a human whose P570 does not count. The B6 rule, in 3.5 and 3.10: A human without a P570 that counts may appear in the archive only as a bare QID, as a link value in item-links. No attribute, date, label or place of that human is stored. AC-32 uses Smaradahana for the English-only check and, for the other half, an item with no Italian or English label, because with `mul` no kept item falls back to Chinese (3.5).

### Revision 3.18

- Wikidata event stage (#50): the build writes validated events, places, people and relationships and a report to `data/stage/wikidata/`, never to the published data; domains and places come from the versioned rule files `pipeline/events/domain_rules.json` and `place_rules.json`. The event stage makes the label cut and the publish step (#53) only re-checks it (3.10). AC-32 is proven in the pipeline with Smaradahana (`{en}`) and Catanauan (`{mul, zh}`) (3.5, section 4). The places example in B4 uses Santa Maria delle Grazie's real interval start, 1401, the start of its 15th-century P571 bucket, not 1463 (3.5).

### Revision 3.19

- Event chunks (#53, PR 1): the build publishes `events/<key>.json`, `events/index.json` and `events/density.json`. The chunk grid, the keys, the long-items rule (no end counts as long, one long-items chunk per era) and `gzBytes` as an advisory value are in 3.7.

### Revision 3.20

- Detail shards (#53, PR 2): the build writes all 256 shards with the published events, places, people and Cliopatria entities, and the description trim; place-to-polity relationships are left to #58 (3.5).
- Published-size caps (lead, 2026-12-11): `public/data` at most 80 MB; the events part is what that leaves after the other files and the app build and places reserves, never above 35 MB; on 2026-12-10 that keeps 9,650 events with K = 39,703 (3.5).

### Revision 3.21

- NOAA NCEI earthquake snapshot (#52, PR A): the HazEL fetch, its consistency check, restart and caps, and `--carry-from` (3.5); NOAA's attribution, citation date and licence link (3.4); the NOAA rows in the fixtures, and the fixture cap raised to 8,500,000 bytes, one limit shared with #61 (3.5).

### Revision 3.22

- NOAA NCEI earthquake events (#52, PR B): NOAA rows become `noaa-eq:<id>` events with their dates kept as given and the drop reasons (3.2). Stage 3 matches them to Wikidata earthquakes with a class gate instead of title similarity, a distance window widened to 5 km plus the 0.1 degree rounding of both points (19.5 km at Meiō, at most 20.7 km), mutual-best pairing, and report lists for ambiguous cases, NOAA double listings and near misses. A quake that Wikidata does not type as an earthquake ships twice, by decision (3.5). On the `data-2026-12-11` lock (commit 6b17545), 112 NOAA rows merge, 6,476 ship on their own, and K rises to 43,881 with 11,944 events published, 1,529 of them NOAA-only (3.5). NOAA deaths and magnitude feed relevance, and NOAA status counts as a second curator only on a merged Wikidata event. A NOAA-only event has no curated-inclusion signal, by the lead's decision of 2026-12-11 (3.7). The match ranks the day gap between the two dates' intervals (3.5).

### Revision 3.23

- Redirect source (#69, PR A): the refresh asks `wbgetentities` with `props=info` about P − C − barred from the previous lock's snapshot, with a 10,000 QID cap checked before the first request, counts-only errors, resume, and no request under `--carry-from`; replies are locked without a URL, checked against a key allowlist before storage and by `check_people`; a reply naming a barred value is never stored, its batch is asked once more without those sources, and the count is recorded. The previous snapshot may also come from its own refresh folder when it was never published. Publish collapses chains, drops cycles and keeps only pairs whose target is a record of the build. One recorded reply joins the fixtures (3.5).

### Revision 3.24

- Redirect map in the app (#69, PR B; #57 PR 4): `loadRedirects()` loads `redirects.json` only for a link with `sel`, never for a click, a key or a panel button, checks its envelope and IDs, keeps a successful map and drops a failed one. An event or place link that misses while the map is down shows Retry; a polity link shows the usual note and a warning, with no Retry (3.8).

### Revision 3.25

- Place squares on the map (#58 PR 1): the places source and layers from zoom 11, added on first reaching it; the SDF square made with `addImage`; names from `n_it` or `n` with the fallback marker; the `coalesce` date filter on `floor(t)` through the 120 ms throttle; the place layers under `event-halo`. The places archive is measured again on the `data-2026-12-11` build (3.5), and a Milan zoom 11 scrub is recorded, not enforced (3.9).

### Revision 3.26

- Open a place and its history (#58 PR 2): the hit order, a square over its own events' dots, then dots, then polities, with `placeId` on each dot (3.6, review M1); the place view, Back and "Where" as a button (3.8); the lookup's `personIds` and its 6-chunk `window` with "Load more" (3.5, 3.7). Places sharing a point were a known limit, closed by #123 (3.6).

### Revision 3.27

- A polity's related events and places (#58 PR 3): two closed disclosures that load nothing until opened; the lookup's `within` for the selected row's years, 4 chunks and 50 rows, then "N more in this period" and "N in other periods"; places derived from the listed events' `placeId`s (Q1 of 12-12, amending the criterion); Back to the polity (Q7), which reopens the list and focuses the row (3.7, 3.8).

### Revision 3.28

- An upper limit of 14 event markers per view (#115, AC-5): the first 14 density cells in rank order keep a marker, and every later cell folds into the nearest kept marker's hidden count, at every zoom, after the globe cap and after a future domain filter (3.7).

### Revision 3.29

- Glyph coverage (#63, AC-35): the build check and its test, its rule for event titles, the full-build measurement, no new glyph set and no right-to-left plugin (3.10, 3.4).

### Revision 3.30

- Readable NOAA titles (#117): a NOAA-only event's title is its `locationName` with only the letter case and whitespace changed, by a fixed rule, so lower-casing it gives the raw text with whitespace collapsed (3.5, stage 1); NOAA's `Source` record carries the new change code `titles_recased` (3.4).

### Revision 3.31

- Smaller polity tiles (#107): a tile feature carries `i`, `e`, `f`, `t`, `agg` and `c`. `i` is the row's position in its era's label points, which now carry `rk`; `status`, `ds` and `v` move once to `polities/index.json` as `row`. The panel joins a clicked tile row to its label point by `i` and opens nothing when the join fails (3.6). The geometry is unchanged. On the `data-2026-12-11` lock the tile archives fall from 46.85 MB to 23.85 MB, the events cap reaches its 35 MB ceiling, and 18,097 events are published with K = 37,732 (3.5).

### Revision 3.32

- Modern reference, map side (#61 map PR B): header read from zoom 10, shown and credited inside B5 padded by one zoom-10 tile, named in the legend with its area from zoom 10 as B5 asks, absent and silent without the extract, muted under the borders through the `reference-slot` marker layer, credited to OpenStreetMap under ODbL only while it shows; tested on a synthetic archive that holds no OpenStreetMap data (3.6, 3.11).

### Revision 3.32

- Layer toggles (#62): the `l` hash key and its rules, what each toggle hides, and events off stopping marker queries (3.8).
