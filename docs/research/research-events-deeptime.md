# DIORAMA - Research: events / places / people sources + deep time

Date of research: 2026-12-09. All query numbers below were obtained live in this session against public endpoints.
Raw responses: `<scratch>/data-raw-events/`
Scripts/queries: `<scratch>/spike-scripts-events/` (`wdq.py` SPARQL runner, `*.rq` queries, `region_bias.py`).

Legend: **[VERIFIED-LIVE]** = observed in a real API/SPARQL response in this session. **[VERIFIED-DOC]** = read on the official page (URL given). **[UNVERIFIED]** = from memory / not confirmed, must be checked before relying on it.

---

## 0. TL;DR

1. **Wikidata is the right backbone (CC0) but is NOT a balanced event source.** For 1490-1510, only **129** items have both a point-in-time (P585) and coordinates; 48 of them are solar eclipses, 59 of the remaining 81 are battles/sieges. Inception (P571) with coordinates: **7,149 items, 93.8 % in Europe**. People born 1490-1510 with geolocated birthplace: **4,488, 91.8 % in Europe**. Using Wikidata raw = shipping a Eurocentric, military-heavy map.
2. **Coverage must be stitched**: Wikidata (backbone + IDs + Commons images) + domain datasets that are globally collected by design (NOAA earthquakes: 46 quakes 1490-1510 vs 2 in Wikidata; Smithsonian GVP eruptions: 37 in 1490-1510; 11,109 Holocene eruptions total) + scholarly datasets (Seshat, Cross-Verified notable people, Pleiades/WHG gazetteers) + human-curated non-Western chronologies.
3. **WDQS live is unusable as a runtime dependency and fragile even at build time**: several of our extraction queries hit the 60 s timeout or returned truncated streams/500/502. Build-time pipeline must chunk by year window and property, retry, and cache - or use the JSON dump / a local QLever/WDQS mirror for full builds.
4. **Deep time is solvable fully offline**: GPlates Web Service responded (coastlines 200 Ma Müller2019: 1,682 polygons, 1.2 MB GeoJSON, 0.37 MB gzip; 700 Ma and 1000 Ma Merdith2021 also OK). Precompute slices at build time; ship static (simplified) TopoJSON/vector tiles. Macrostrat API gives ICS interval boundaries + official colours (CC-BY 4.0 in the response). PBDB returns occurrences with GPlates paleocoordinates.
5. **Relevance must not be popularity**: propose a multi-signal score (cross-language breadth with English down-weighted, curated-chronology inclusion, magnitude: deaths/area/population/duration, domain-specific authority datasets) + hard quotas per macro-region x domain x time window, monitored by a bias dashboard computed at build time.

---

## 1. Wikidata

### 1.1 Properties for time and place

| Need | Property | Notes (observed) |
|---|---|---|
| Point in time (events) | **P585** point in time | Battles, treaties, earthquakes, eclipses. Multiple statements per item are common (e.g. Treaty of Granada has 1491-11-25-ish and 1492-01-11 statements; Istanbul 1509 earthquake has day + year precision variants) -> need a "best statement" rule: preferred rank > highest precision > has reference. |
| Start / end | **P580 / P582** | Wars, reigns, eras, periods. Swabian War stored as P585 with month precision instead -> must accept both. |
| Inception / dissolved | **P571 / P576** | Buildings, works of art, organisations, states. Very often low precision (see below). |
| People | **P569 / P570** birth/death, **P19 / P20** birth/death place | Coordinates are NOT on people (only 5 of 17,077 people born 1490-1510 have P625); you must join P19/P20 -> P625. Conflicts exist: Ludovico Sforza (Q236853) has two P19 values (Milan Q490 and Vigevano Q40832). |
| Coordinates | **P625** coordinate location | WKT `Point(lon lat)`; some items have 2+ coordinates (Istanbul 1509 quake has two). Non-Earth globes exist (filter on globe). |
| Location fallback | **P276** location, **P131** admin territory, **P17** country | For items with no P625: in 1490-1510, P585 items without own coords but with P276/P131 pointing to a geolocated item = **165** (more than the 129 with own coords). Fallback roughly doubles yield but lowers spatial accuracy (mark `geo_precision = "via_location"`). |
| Work in a place | P276 location / P195 collection | The Last Supper -> P276 + P195 = Santa Maria delle Grazie. |
| Creator / architect | P170 creator, P84 architect | |
| Images | P18 image (Commons filename) | |
| Heritage status | P1435 heritage designation (e.g. World Heritage Site Q9259) | Usable as a *non-popularity* relevance signal. |
| Described by | P1343 described by source | e.g. Last Supper -> "1001 Paintings You Must See Before You Die" - usable as "inclusion in curated list" signal. |

### 1.2 Date precision and BCE encoding [VERIFIED-LIVE]

`wikibase:timePrecision`: 0 = 1 Gyr, 1 = 100 Myr, 2 = 10 Myr, 3 = 1 Myr, 4 = 100 kyr, 5 = 10 kyr, 6 = millennium, 7 = century, 8 = decade, 9 = year, 10 = month, 11 = day. (Scale 0-6 per Wikibase data model; 6-11 observed below.)

Observed precision distribution of P571 (inception) values falling in 1490-01-01..1510-12-31:

| precision | meaning | items |
|---:|---|---:|
| 5 | 10 kyr | 1 |
| 6 | millennium | 1,818 |
| 7 | century | 12,854 |
| 8 | decade | 1,686 |
| 9 | year | 10,972 |
| 10 | month | 18 |
| 11 | day | 263 |

=> **~60 % of "inception 1490-1510" hits are actually century/millennium values that merely *anchor* at a date in that range** (e.g. "16th century" stored as 1501 or 1500, "2nd millennium" stored as 1001..2000 style anchors). Example: Santa Maria delle Grazie (Q244952) P571 = `1401-01-01`, precision 7 = "15th century". Any time-range filter MUST be precision-aware: convert each value to an interval [start, end] by precision, then intersect.

Examples (raw WDQS values):

| Item | Property | WDQS value | precision | Interpretation |
|---|---|---|---:|---|
| The Last Supper Q128910 | P571 | 1490-01-01 | 8 | 1490s (decade) |
| Mona Lisa Q12418 | P571 | 1503-01-01 | 8 | decade 1500s (as stored) |
| Julius Caesar Q1048 | P569 | -0099-07-11 | 11 | 12 July 100 BCE (Wikidata UI) |
| Battle of Waterloo Q48314 | P585 | 1815-06-18 | 11 | |

**BCE encoding gotcha**: Wikidata JSON uses "-0100" for 100 BCE (no year zero, astronomical-ish), while the **RDF/WDQS export uses XSD 1.1 with year 0 = 1 BCE, so 100 BCE appears as `-0099`** (observed for Caesar). Ingestion must use one convention consistently (recommend: store astronomical year numbering internally, i.e. year 0 = 1 BCE, which matches WDQS output, and label for display). Also: dates have a `calendarModel` (Julian Q1985786 vs Gregorian Q1985727) - pre-1582 dates are often Julian. Observed mismatch: 1498 Meiō earthquake is 1498-09-29 in Wikidata vs 1498-09-20 in NOAA (9-day = Julian/Gregorian offset in 1498); Istanbul 1509 quake 1509-09-14 (WD) vs 1509-09-10 (NOAA). Cross-source matching must tolerate +-10 days pre-1582 and convert calendars explicitly.

### 1.3 Query (a): events 1490-1510 with coordinates [VERIFIED-LIVE]

Queries: `spike-scripts-events/a1.rq`, `cnt_*.rq`, `isevent2.rq`.

* The literal request `?item wdt:P31/wdt:P279* wd:Q1190554` + date filter **timed out at 60 s** (Blazegraph `TimeoutException`). Inverting the plan (date first, then class check on the small set with `hint:Prior hint:gearing "forward"`) works in ~8 s.

| Property in 1490-01-01..1510-12-31 | items (any) | with own P625 | without P625 but P276/P131 has coords |
|---|---:|---:|---:|
| P585 point in time | 906 | 129 | 165 |
| P580 start time | 772 | 96 | 115 |
| P571 inception | 27,418 | 7,150 | 10,795 |
| P576 dissolved | 309 | 130 | 62 |
| P569 birth (all items) | 17,077 | 5 | 0 |
| P570 death | 9,789 | 0 | 0 |
| P569 humans (P31=Q5) with P19 place having coords | 17,049 humans | 6,259 via P19 | |

Of the 129 P585+P625 items, **119 are instances of a subclass of occurrence (Q1190554)**; the rest are e.g. churches/mosques/meteorites with a P585.

Class breakdown of the 129: battle 39, siege 17, solar eclipse (partial 17, annular 15, total 12, hybrid 4 = **48**), earthquake 4, naval battle 3, meteorite 3, disaster 3, peace treaty 2, ...

Top 10 by sitelinks (label | date | precision | coords | sitelinks):

| QID | Label | Date | prec | lon, lat | sitelinks |
|---|---|---|---:|---|---:|
| Q221474 | first arrival of Christopher Columbus to America | 1492-10-21 | 11 | -75.37, 23.73 | 48 |
| Q165136 | Swabian War | 1499-09 | 10 | 8.23, 46.80 | 32 |
| Q694379 | Battle of Krbava Field | 1493-09-09 | 11 | 15.70, 44.60 | 29 |
| Q1628477 | Battle of Diu | 1509-02-03 | 11 | 71.0, 20.0 | 27 |
| Q1188930 | Istanbul earthquake of 1509 | 1509-09-14 | 11 | 28.1, 40.8 | 20 |
| Q1754732 | Battle of Agnadello | 1509-05-24 | 11 | 9.57, 45.45 | 20 |
| Q2467248 | Treaty of Granada | 1491-12-04 / 1492-01-11 | 11 | -3.59, 37.18 | 20 |
| Q2351714 | Battle of Zonchio | 1499-09-03 | 11 | 21.68, 36.90 | 20 |
| Q764793 | Battle of Fornovo | 1495-07-06 | 11 | 10.10, 44.68 | 19 |
| Q60830 | Lisbon Massacre | 1506-04 | 10 | -9.14, 38.71 | 18 |

Also present: 1498 Meiō earthquake (Japan), Siege of Samarkand 1497/1501, Capture of Baghdad 1508, Japanese Sengoku battles (Kuzuryū-gawa, Nyoigatake, Nagamorihara...) - but with **0-2 sitelinks**, i.e. a sitelink-ranked UI would hide them. Notable absences (no P585+coords in this window): e.g. anything for Songhai, Ming internal history, Inca/Aztec events, Vijayanagara - they exist in Wikidata mostly as long-duration items (states, reigns) without point coordinates. [Absence checked only via this query set, not exhaustively.]

Interpretation: "Columbus arrival" has a point near San Salvador; Lisbon massacre is a city point; wars (Swabian War) get a single arbitrary point. **Geometry type must be modelled** (point vs city vs region vs unknown).

### 1.4 Query (b): the Milan case [VERIFIED-LIVE]

| Entity | QID | Key data |
|---|---|---|
| Santa Maria delle Grazie, Milan | **Q244952** | P31 church building / minor basilica / abbey church; P131 Milan (Q490); **P625 Point(9.171111 45.465833)**; **P571 = 1401, precision 7 (15th century)** - coarse; P84 architects: Guiniforte Solari (Q1394214), Donato Bramante (Q7793), later Piero Portaluppi, Gualtiero Galmanini (20th c. restorations); P149 Italian Gothic + Renaissance architecture; P1435 World Heritage Site + Italian national heritage; P18 image on Commons; P373 Commons category "Santa Maria delle Grazie (Milan)". Note: an exact-label search for "Santa Maria delle Grazie"@it returned **14 other homonymous items and not the Milan one** -> resolve entities by QID / structured joins, never by label. |
| The Last Supper | **Q128910** (verified) | P31 fresco painting / wall painting / work of art; P170 Leonardo da Vinci (Q762); **P571 1490-01-01 precision 8 (decade)** - coarse, actual 1495-1498 is on Commons structured date but not as precise P571 here; P276 + P195 = Q244952; P625 Point(9.170833 45.466667); P186 tempera, gesso; P1343 described by "1001 Paintings You Must See Before You Die". |
| Other works at Q244952 (P276/P195) | Q3937378 Sforza Family portraits (1497, prec 9); Q134281329 St John the Baptist and a Donor (prec 7); Q105338178 Three lunettes above the Last Supper (no date); Q125408125 Angel in red with a lute; Q4003124 a later Last Supper copy (1550). | |
| Leonardo da Vinci | Q762 | Birth 1452-04-24 (prec 11) and also 1452 (prec 9) statements; death 1519-05-12; P19 Anchiano (Q154184); P20 Clos Lucé (Q1122731); 309 sitelinks. |
| Ludovico Sforza | Q236853 | Birth 1452-08-05, death 1508-06-06 (prec 11); **P19 = Milan AND Vigevano** (conflict); P20 Loches; 53 sitelinks. |

The Milan scene is reconstructible from Wikidata via joins (place -> works located there -> creators -> patrons), but precision on the core dates (1401 century, 1490s decade) is too coarse for a "what happened in Milan in 1497" view; we must add curated date ranges with cited sources (e.g. from Commons structured data "from 1495 until 1498", museum/UNESCO pages) as an editorial layer, stored with provenance.

### 1.5 Query (c): geographic bias for ~1500 [VERIFIED-LIVE, regions approximate]

Method: all items with a date statement in 1490-01-01..1510-12-31 and own coordinates (events/places), and humans born in that window with geolocated birthplace; bucketed by crude lon/lat boxes (`region_bias.py`; boxes are approximate - e.g. Canary Islands fall in "Africa"). Duplicates de-duplicated by QID.

| Dataset (1490-1510) | N | Europe | Africa | W.Asia/ME | South Asia | East Asia | SE Asia | Central/N Asia | Americas | Oceania |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| P585 events (incl. eclipses) | 129 | 35.7 % | 15.5 % | 6.2 % | 5.4 % | 8.5 % | 3.9 % | 3.1 % | 13.2 % | 8.5 % |
| P585 events **excluding 48 eclipses** | 81 | **54.3 %** | 16.0 % | 8.6 % | 3.7 % | 11.1 % | 0 | 2.5 % | 3.7 % | 0 |
| P580 start-time items | 96 | **86.5 %** | 7.3 % | 0 | 2.1 % | 1.0 % | 0 | 1.0 % | 2.1 % | 0 |
| P571 inception (places, works, orgs) | 7,149 | **93.8 %** | 1.5 % | 0.8 % | 0.6 % | 2.2 % | 0.1 % | 0.2 % | 0.8 % | 0 |
| P571, precision >= year | 2,882 | 89.0 % | 2.2 % | 0.9 % | 1.1 % | 4.6 % | 0.2 % | 0.3 % | 1.6 % | 0 |
| P576 dissolved | 130 | 86.9 % | 5.4 % | 3.1 % | 1.5 % | 0 | 0 | 0.8 % | 2.3 % | 0 |
| Humans born, birthplace geolocated | 4,488 | **91.8 %** | 2.2 % | 1.5 % | 0.8 % | 2.4 % | 0.2 % | 0.2 % | 0.8 % | 0 |

For reference, Europe's share of world population c. 1500 is commonly estimated at roughly 15-20 % [UNVERIFIED here - to be computed from HYDE 3.x at build time], while Asia held >50 %.

Additional findings:
* Many "Africa" P585 events are Iberian expeditions (Mers-el-Kébir 1505, Algiers 1510, Kerkennah 1510, Canary conquest battles) - **location balance does not imply perspective balance**. Criteria need an "actor/agency region" field, not only coordinates.
* Mean sitelinks are *higher* for non-European items (they only get created when notable in many languages), confirming that thresholding on sitelinks removes the non-European long tail almost entirely only for low-count regions, while Europe's long tail is dense (thousands of 1-3-sitelink local churches, towers, nobles).
* Wikidata is very domain-skewed for this period: military events dominate dated events; science/medicine/economy/social history events essentially absent as P585 items.

### 1.6 License, limits, extraction strategy

| Aspect | Finding |
|---|---|
| Data license | Structured data CC0 (Wikidata:Copyright) - see Section 5 for doc verification. |
| WDQS timeout | 60 s per query [VERIFIED-LIVE: our heavy queries died at ~60.2 s with `java.util.concurrent.TimeoutException`, HTTP 500]. |
| Observed instability | Responses truncated mid-stream (`IncompleteRead`, JSON cut at 65,536 bytes), HTTP 500 and **502 Bad Gateway** on re-runs of queries that had previously succeeded in 4-10 s. Retry with backoff is mandatory. |
| Query patterns | `P31/P279*` closure + range filter = timeout. Filtering on `wikibase:timePrecision` inside SPARQL changed the plan and caused timeouts; filter precision client-side instead. Chunk by year window (e.g. P571 1497-1500 alone = 4,715 rows). |
| Rate limits / UA | see Section 5 (doc-verified). A descriptive User-Agent was used (`DioramaResearch/0.1`). |
| Strategy | **Build-time only, never runtime.** For an MVP period-slice: chunked targeted SPARQL with caching (`(property, year-window)` shards, JSON cache, retry). For full Big-Bang-to-today: process the **JSON dump** (`latest-all.json.gz`, 157.7 GB compressed as of 08-Dec-2026) with a streaming filter (only items having P585/P580/P571/P569 + P625/P276/P131/P19), producing a slim intermediate (est. few million rows). Alternative: QLever public endpoint (qlever.cs.uni-freiburg.de) for heavy analytical queries [UNVERIFIED: availability/terms not tested in this spike]. |

---

## 2. Wikimedia Commons [VERIFIED-LIVE]

Per-file metadata via `action=query&prop=imageinfo&iiprop=url|extmetadata|size|mime&iiurlwidth=N`.

| File | LicenseShortName | LicenseUrl | Artist | AttributionRequired | Thumb returned |
|---|---|---|---|---|---|
| `Leonardo da Vinci (1452-1519) - The Last Supper (1495-1498).jpg` (5076x2645) | Public domain | (none) | Leonardo da Vinci (HTML) | false | asked 640 px -> **got 960 px URL** |
| `3048 - Milano - S. Maria delle Grazie - Facciata - Foto Giovanni Dall'Orto - 6-Mar-2008.jpg` (Q244952 P18) | **"Attribution"** (a custom free licence template, not a CC licence) | **(none)** | Giovanni Dall'Orto (HTML link) | (none) | asked 400 -> 500 px URL, thumbwidth 400 |

Lessons:
* `extmetadata` fields are **HTML** (Artist, Credit) and inconsistent; `LicenseUrl`/`AttributionRequired` can be missing. Build step must sanitise HTML -> text, store `license_short`, `license_url`, `artist_text`, `credit_text`, `source_page_url`, and **whitelist** licences (PD, CC0, CC BY, CC BY-SA, "Attribution") - reject NC/ND/fair-use/unknown.
* DateTimeOriginal carries hidden structured QS (`P571,+1495-00-00T00:00:00Z/8,P580 +1495 /9,P582 +1498 /9`) - a usable secondary date source with provenance.
* Thumbnails: the API now returns `thumb.wikimedia.org/.../NNNpx-...` URLs with tracking params, and **snaps requested widths to standard buckets** (640 -> 960, 400 -> 500). `Special:FilePath/<file>?width=300` 302-redirects to `Special:Redirect/file/...`. Recommend: at build time, download the bucketed thumbnail, re-encode to WebP/AVIF at our sizes, self-host with attribution JSON (removes hotlinking + privacy concerns; CC BY-SA requires keeping attribution + licence link next to the image). Hotlinking policy: see Section 5.

---

## 3. Other event / chronology / place / people datasets

See Section 5 for the doc-verified license table. Live tests performed:

| Source | Live test | Result |
|---|---|---|
| NOAA NCEI Significant Earthquakes (hazard-service API) | `/hazel/hazard-service/api/v1/earthquakes?minYear=1490&maxYear=1510` | **46 events** (vs 2 earthquakes in Wikidata P585 for same window), global: China (Yunnan 1499/1500, 10,000 deaths), Japan (Meiō 1498), Iran, Afghanistan (Kabul 1505), Uzbekistan (Samarkand 1490), Dominican Rep. (1502), Greece, Croatia, etc. Fields: date parts, lat/lon, deaths, location name, country. **Terms (issue #47):** public domain under NCEI's Open Data Policy, cited as doi:10.7289/V5TD9V7K; see design 3.4. |
| Smithsonian GVP Holocene eruptions (GeoServer WFS) | `GVP-VOTW:Smithsonian_VOTW_Holocene_Eruptions` | **11,109 eruptions** total; **37** with StartDateYear 1490-1510. GeoJSON output, fields: volcano, VEI (ExplosivityIndexMax), start/end date parts with uncertainty, evidence method (e.g. 14C). BCE as negative years (e.g. -6300). |
| Paleobiology Database | `data1.2/occs/list.json?base_name=Dinosauria&interval=Jurassic&show=coords,paleoloc` | 4,841 Jurassic dinosaur occurrences; each with modern lng/lat **and GPlates paleo-lng/lat** (`pln`, `pla`, model `gplates`), early/late age (Ma), taxon. |
| Macrostrat | `/api/v2/defs/intervals?timescale=international periods` and `international eons` | 22 periods (incl. Precambrian periods) with b_age/t_age and official ICS colours, response field `"license":"CC-BY 4.0"`. Boundaries match recent ICS updates (e.g. Cambrian base 538.8, Jurassic/Cretaceous 143.1, Carboniferous base 358.86, Devonian base 419.62). Eons: Phanerozoic 0-538.8, Proterozoic 538.8-2500, Archean 2500-4031 (Hadean not in that timescale list - add manually from ICS chart). |
| Wikipedia year pages | en/it/ar "1500" wikitext | en: 39.6 k chars, 90 bullet lines; it: 9 bullets; ar: 4 bullets. Highly uneven, unstructured, English-centric; useful only as a *curated-inclusion* signal (an event linked from year pages in N languages), never as primary data. Text is CC BY-SA 4.0 (cannot copy text into a CC0 dataset without attribution/share-alike). |

---

## 4. Proposed editorial criteria: global balance + non-popularity relevance

### 4.1 Data model fields needed for measurement
`id, qid?, title_i18n, date_start, date_end, precision, calendar_src, geometry_type{point|city|region|unknown}, lon, lat, geo_precision{own|via_location|via_admin}, macro_region (location), actor_regions[] (agency/perspective), domain (one of 10) + subdomain, sources[] (each with license), evidence_level, relevance_components{...}, relevance_score`.

Macro-regions (UN M49-like, 9-10 bins): Europe; North Africa & W. Asia; Sub-Saharan Africa; South Asia; East Asia; SE Asia; Central/North Asia; Latin America & Caribbean; North America; Oceania. Plus "ocean/global" for eclipses, climate, pandemics.

### 4.2 Relevance score (each component normalised 0-1 within its time window, documented, reproducible)

| Component | Weight (initial) | Definition | Why not popularity |
|---|---:|---|---|
| Language breadth (debiased) | 0.20 | Number of Wikipedia language editions with an article, **weighted by inverse share of the language's editor pool and capped**; English/major-European editions down-weighted; bonus for presence in a "regional" language of the event's location (e.g. zh/ja/ko for East Asia, ar/fa/tr for W. Asia, hi/bn/ta etc.). Use counts, never pageviews. | Breadth across cultures, not clicks. |
| Curated inclusion | 0.25 | Appears in >= 1 independent curated chronology/dataset: Seshat, UNESCO WHS, NOAA/GVP significance lists, Cross-Verified notable people index, scholarly timelines (Pleiades for antiquity), national heritage registers, P1343 "described by" reference works. Count distinct curators, not items. | Expert selection. |
| Magnitude / impact | 0.30 | Domain-specific physical measures: deaths (NOAA, wars), VEI (GVP), area/population affected (HYDE population at location & time), duration, polity size (Seshat territory/population), number of people/works linked. Log-scaled within domain. | Physical impact. |
| Connectivity | 0.15 | In-degree in the Wikidata graph from items in *other* macro-regions/domains (causes/effects, participants, "significant event" P793), normalised by region density. | Structural importance, debiased by density. |
| Evidence quality | 0.10 | Has precise date + coordinates + >= 1 referenced statement; penalise unsourced. | Reliability. |

Score = weighted sum; ties broken by evidence quality. All component values stored so editors can audit.

### 4.3 Balance quotas (applied when building each zoom/time "slice" and the Meanwhile panel)

1. **Time windows**: adaptive - year bins for 1800-present, decade for 1000-1800, century for -3000..1000, millennium before; Ma/Ga beyond (deep time uses a separate pipeline).
2. **Regional floor**: for each window, each macro-region with human population > 1 % of world (HYDE) gets at least `max(1, floor(N * 0.5 * pop_share_r + N * 0.5 / R))` slots (half proportional to population, half uniform) - if the region lacks candidates, record a **gap** (shown in the bias dashboard; triggers curation) instead of back-filling with Europe.
3. **Regional ceiling**: no macro-region > 35 % of a window's top-N (for N >= 10).
4. **Domain floor**: Meanwhile panel shows >= 5 of the 10 domains per window when candidates exist; no domain > 30 % (military/politics is the measured risk: 59/81 non-eclipse 1490-1510 events were battles/sieges).
5. **Perspective check**: track `actor_regions` separately from location; report share of events in region X whose actors are all from region Y (e.g. Iberian conquests in Africa).
6. **Bias dashboard metrics (build artefact, CI-checked)**: per window: share per region vs population share (ratio, target 0.5-2.0), Gini / Shannon entropy over regions and domains, % events with precise dates, % with own coordinates, % from Wikidata-only. Fail the build (or flag) when thresholds are breached.
7. **LLM role**: classification of domain / actor-region / geometry type only, with stored confidence and human spot-check; never a source of facts, dates, coordinates or citations.

---

## 5. Source tables (licenses, coverage, format)

(License details verified on official pages; see verification column.)

[V] = verified on official page/live endpoint (by a verification sub-agent, 2026-12-09, or by live calls in this spike); [U] = unverified.

| Source | License | Coverage | Format / access | Usefulness for DIORAMA | Verified at |
|---|---|---|---|---|---|
| **Wikidata** | CC0 (main/Property/Lexeme namespaces) [V] | Universal; heavily Euro/military-skewed for 1500 (Sec 1.5) | WDQS SPARQL (60 s timeout; 60 s processing per 60 s per UA+IP; 5 parallel queries/IP; 30 error queries/min; HTTP 429 + Retry-After; generic UAs may be blocked) [V]; dump `latest-all.json.gz` = **157.7 GB** (08-Dec-2026), `.bz2` ~104 GB, `latest-truthy.nt.gz` ~72 GB [V] | Backbone IDs, dates, coords, links, images | wikidata.org/wiki/Wikidata:Licensing; mediawiki.org/wiki/Wikidata_Query_Service/User_Manual; dumps.wikimedia.org/wikidatawiki/entities/ |
| **Wikimedia Commons** | Per file (PD, CC0, CC BY, CC BY-SA, custom...) via `extmetadata` [V-live] | Media | MediaWiki API; thumbnail steps 20/40/60/120/250/330/500/960/1280/1920/3840 px, non-standard direct sizes rejected (429), API rounds up [V]; hotlinking "not recommended", attribution required; descriptive User-Agent required (`Api-User-Agent` header from browser JS) [V] | Images with attribution; self-host | mediawiki.org/wiki/Common_thumbnail_sizes; commons.wikimedia.org/wiki/Commons:Reusing_content_outside_Wikimedia; WMF User-Agent Policy |
| **Pleiades** | CC BY 3.0 [V] | Ancient world places (Mediterranean/Near East focus) | JSON/CSV/KML/RDF dumps; release 4.1 (May 2025); GitHub isawnyu/pleiades.datasets; Zenodo 10.5281/zenodo.1193921 [V] | Antiquity gazetteer, place IDs, time-periods of attestation | pleiades.stoa.org/downloads |
| **World Historical Gazetteer** | Aggregate CC BY 4.0, but **per-dataset licences**; some sources not redistributable (HTTP 451, e.g. CHGIS) [V]; NC mention seen in a snippet [U] | Global historical places, incl. non-Western contributed gazetteers | Token API, Linked Places Format JSON, OpenRefine reconcile [V] | Historical place reconciliation outside Europe; check each dataset licence | whgazetteer.org/licensing; docs.whgazetteer.org |
| **GeoNames** | CC BY 4.0 [V] | Modern places worldwide (~12M) | TSV dumps (allCountries, cities500..., alternateNamesV2) [V] | Modern toponyms, multilingual names | download.geonames.org/export/dump/readme.txt |
| **Cross-verified notable people (Laouenan et al. 2022, Sci Data)** | **CC BY-SA 4.0** + custom LICENSE.txt [V] | ~2.29M people, 3500 BCE-2018; exhaustive 4.68M [V] | CSV.gz 249 MB on Sciences Po Dataverse doi:10.21410/7E4/RDAG3O [V] | Birth/death dates + place coords (accuracy not verified), domain (3 levels), gender, citizenship, notability rank from 5 measures incl. page views (so its notability is partly popularity - use domain/place fields, recompute relevance), language group [V]. Share-alike affects derived dataset licence. | data.sciencespo.fr; nature.com/articles/s41597-022-01369-4 |
| **Seshat Global History Databank** | **Conflicting**: Zenodo Equinox (2022) CC BY 1.0 [V]; Polaris GitHub repo MIT (data coverage unclear) [V]; CC BY-NC-SA on downloads page [U, site 403] | Polities worldwide, Neolithic-~1900, social complexity, population, territory [coverage figures U] | Excel (Polaris-2026 on GitHub; Equinox-2020), API seshat-db.com/api + `seshat_api` Python [V] | Non-popularity magnitude signals (polity population/territory), globally sampled by design | seshatdatabank.info/data; zenodo.org/records/6642229 |
| **HYDE 3.3 (Utrecht/PBL)** | CC BY 4.0 [V] | 10,000 BCE-2023 CE, 5 arc-min grids: population, urban/rural, land use [V]; 3.4/3.5 exist [U] | NetCDF/ASC via Utrecht YODA DOIs (10.24416/UU01-94FNH0 etc.) [V] | Population-share denominators for regional quotas; "population affected" | DataCite metadata |
| **Natural Earth** | Public domain [V] | Modern boundaries, coastlines, physical | SHP/GeoPackage | Modern basemap, region assignment polygons (replace our crude boxes) | naturalearthdata.com/about/terms-of-use/ |
| **Smithsonian GVP (VOTW)** | Terms page not reachable (403) [U]; WFS capabilities: Fees NONE, AccessConstraints NONE [V] | 11,109 Holocene eruptions [V-live]; 37 in 1490-1510 | GeoServer WFS -> GeoJSON [V-live]; Excel download [U] | Environment domain, VEI as magnitude | webservices.volcano.si.edu/geoserver/GVP-VOTW/wfs |
| **NOAA NCEI Significant Earthquakes** | CC0 per data.gov catalog; NCEI asks citation [V] | 2150 BCE-present, global; 46 events 1490-1510 [V-live] | Undocumented but working JSON API `/hazel/hazard-service/api/v1/earthquakes` [V-live]; also tsunamis/volcanoes | Deaths, magnitude = non-popularity impact signals | ncei.noaa.gov/products/natural-hazards/...; catalog.data.gov |
| **Wikipedia year articles** | Text CC BY-SA 4.0 | Very uneven by language (en 1500: 90 bullets; ar: 4) [V-live] | Wikitext via API | Only as "curated inclusion" signal | - |
| **Paleobiology Database** | **CC0** (reported by live API `datainfo`) - not CC BY 4.0 as often assumed [V] | Fossil occurrences, Phanerozoic+, with paleocoords | API data1.2 json/csv/tsv [V-live] | Life layer | paleobiodb.org/data1.2/ |
| **Scotese PALEOMAP PaleoAtlas** | CC BY 4.0 (Zenodo 10596610, v3, 91 maps) [V] | Phanerozoic + late Neoproterozoic | GPlates files | Alternative plate model | zenodo.org/records/10596610 |
| **Scotese & Wright 2018 PaleoDEMs** | CC BY 4.0 (Zenodo 5460860) [V] | 117 DEMs, 5 Myr steps, 540-0 Ma, 1 deg (and 0.1 deg) | CSV / NetCDF | Paleo-topography/bathymetry rasters -> pre-rendered textures | zenodo.org/records/5460860 |
| **Müller et al. 2019 plate model** | CC BY 4.0 (Zenodo 11601026 v3.0); paper itself CC BY-NC-ND [V] | 0-250 Ma | GPlates (rotation + GPML/shapefiles) | 0-250 Ma coastlines | gwsdoc.gplates.org/models |
| **Merdith et al. 2021 plate model** | CC BY 4.0 (Zenodo 4485738 v1.1b) [V] | 0-1000 Ma | GPlates | 250-1000 Ma coastlines | - |
| **GPlates / pyGPlates / GPlately** | GPL-2.0 (software; build-time tool only, no runtime linking -> no copyleft impact on app) [V] | - | Python | Local precomputation | github.com/GPlates |
| **GPlates Web Service** | **No published terms/rate limits; "Copyright, all rights reserved" on docs** [V]; self-hostable via Docker | Models list above | REST GeoJSON [V-live] | Only for prototyping; prefer local pyGPlates | gwsdoc.gplates.org |
| **ICS International Chronostratigraphic Chart** | **(c) ICS, all rights reserved - no CC licence** (v2026/06) [V]; TTL/SKOS at github.com/i-c-stratigraphy/chart, no licence stated [V]; CGI/ARDC vocab copies CC BY [U] | Full GTS | PDF, TTL | Boundary numbers are facts (cite ICS); don't redistribute the chart graphic | stratigraphy.org **Corrected 2026-12-18 (#211):** the chart's data repository states "(c) International Commission on Stratigraphy, 2026" and licenses it CC BY 4.0 (README, LICENSE, `schema:license` of chart.ttl at commit 6c565a0); the "all rights reserved" above came from the website, not the data. |
| **Macrostrat intervals API** | CC BY 4.0 (in response) [V-live] | Eons-ages incl. colours | JSON | Shippable time-scale snapshot with attribution | macrostrat.org/api/v2/defs/intervals |
| **Planck 2018 (A&A 641, A6, 2020)** | Paper open access; numbers are facts | Age 13.787 +- 0.020 Gyr (TT,TE,EE+lowE+lensing+BAO); H0 = 67.66 +- 0.42 same column; abstract H0 67.4 +- 0.5, Omega_m 0.315 +- 0.007 [V] | arXiv 1807.06209v4 | Cosmic epoch anchors | - **Checked 2026-12-18 (#211):** the "open access" claim was not verified; the A&A page answered 403 and EDP says CC BY only by default. DIORAMA uses the numbers as cited facts and claims no licence. |
| **ESA imagery** | CC BY-SA 3.0 IGO only where expressly marked [V]; otherwise "ESA Standard Licence" (non-commercial-ish) [U] | - | - | Use only explicitly CC-marked items | esa.int CC BY-SA 3.0 IGO page |
| **NASA imagery** | Generally not copyrighted in US; logos excluded; no endorsement; third-party-credited images need permission [V] | - | - | Primary deep-space imagery source | nasa.gov/nasa-brand-center/images-and-media/ |

**Corrections vs common assumptions**: PBDB is CC0 (not CC BY); the ICS chart is all-rights-reserved (not CC BY) -> ship Macrostrat-derived values (CC BY 4.0) with ICS citation; Seshat licence is ambiguous (must be resolved with the Seshat team before redistribution); WHG is per-dataset; GWS has no terms (do not depend on it). Discrepancy: GWS `model/show?model=paleomap` live returned BigTime 750 Ma while the GWS docs list PALEOMAP as 0-1100 Ma - treat range as unverified. **Correction 2026-12-18 (#211):** the ICS chart is CC BY 4.0 in its data repository, not all rights reserved.

---

## 6. Deep time

### 6.1 GPlates Web Service [VERIFIED-LIVE]

| Call | Result |
|---|---|
| `GET https://gws.gplates.org/model/list` | `["alfonso2024","cao2024","muller2022","zahirovic2022","merdith2021","clennett2020","muller2019","torsvikcocks2017","matthews2016_mantle_ref","matthews2016_pmag_ref","muller2016","seton2012","golonka","paleomap","rodinia"]` |
| `GET /model/show?model=merdith2021` | BigTime **1000 Ma**, SmallTime 0; source Zenodo 12525525, version 2024-07-18; paleomagnetic reference frame (longitudes unconstrained); layers Coastlines, StaticPolygons, ContinentalPolygons, Topologies, Cratons downloadable from repo.gplates.org. |
| `GET /model/show?model=muller2019` | BigTime **250 Ma**; layers incl. Coastlines, COBs, Topologies... |
| `GET /model/show?model=paleomap` | "also known as Scotese2016", BigTime **750 Ma**, Zenodo 10596610, version 2024-08-02. |
| `GET /reconstruct/coastlines/?time=200&model=MULLER2019` | HTTP 200 in ~5 s, **1,682 polygons / 53,574 vertices, 1.22 MB GeoJSON (0.37 MB gzip)**. |
| `GET /reconstruct/coastlines/?time=700&model=MERDITH2021` | HTTP 200, 808 polygons / 49,165 vertices, 1.06 MB (0.32 MB gzip). |
| `.../coastlines/?time=1000&model=MERDITH2021` | HTTP 200, 1.04 MB. |
| `.../coastlines/?time=300&model=MULLER2019` | HTTP 400 (beyond model's 250 Ma). |
| `/reconstruct/reconstruct_points/?points=9.17,45.47&time=200&model=MULLER2019` | Milan at 200 Ma -> (15.45, 7.95) (MultiPoint). |

**Recommendation**: do NOT call GWS at runtime. At build time, either (a) script GWS calls (polite, cached) or preferably (b) run **pyGPlates/GPlately locally** with the downloaded model zips (rotation + coastlines + continental polygons) for full reproducibility. Generate slices:
* 0-250 Ma: Müller et al. 2019 (or Müller 2022 / Cao 2024 for longer span) every 5 Myr (51 slices);
* 250-1000 Ma: Merdith et al. 2021 every 10 Myr (75 slices);
* > 1000 Ma: no robust global coastline model - show schematic "supercontinent cycle" (Rodinia/Columbia/Kenorland labels) with explicit uncertainty, or Cao 2024 / "rodinia" model if licence + range check out [UNVERIFIED].
Simplify to ~5-10 k vertices per slice (mapshaper / topojson quantisation), expected ~50-150 KB gzip per slice -> 126 slices ~ 6-19 MB total, lazy-loaded. Interpolation between slices: crossfade (no morphing claims). Reconstruct also event/fossil points (PBDB already returns GPlates paleocoords) using the same model as the coastlines to avoid mismatch (note PBDB's paleocoords use its own GPlates model setting - verify model id per record (`pm1`, `gpl`) or recompute ourselves).

Model caveat: Merdith 2021 uses a paleomagnetic frame (absolute longitude arbitrary) while Müller 2019 uses a mantle reference frame -> a visible jump at the 250 Ma handover; choose one family per range and annotate.

### 6.2 PALEOMAP / PaleoDEM, PBDB
* PALEOMAP (Scotese) plate model is available in GWS as `paleomap` (750 Ma). PaleoDEMs (Scotese & Wright 2018, Zenodo 5460860) are **CC BY 4.0**: 117 DEMs at 5 Myr steps 540-0 Ma -> pre-render as shaded-relief textures per slice (note: PALEOMAP geography differs from Müller/Merdith coastlines; don't mix in one slice). The PaleoAtlas map images (Zenodo 10596610) are also CC BY 4.0.
* PBDB: live API works (see 3); data reported **CC0**. Use for "life at this time" layers: aggregate occurrences per time bin (stage) to H3/hex cells using paleocoordinates; show major clades.

### 6.3 Geological time scale
* Macrostrat `/api/v2/defs/intervals` - eons/eras/periods/epochs/ages with ages and ICS colours, `license: CC-BY 4.0` stated in-response [VERIFIED-LIVE]. Snapshot at build time into a static JSON; record the Macrostrat/ICS chart version.
* ICS chart v2026/06 is "(c) ICS, all rights reserved"; TTL/SKOS on GitHub has no stated licence. Ship the Macrostrat CC BY 4.0 snapshot, cite ICS for boundary ages; cross-check numbers against the ICS chart at build time. **Correction 2026-12-18 (#211):** the ICS repository does state a licence, CC BY 4.0, with the copyright line (c) ICS 2026; the entry is now `CC-BY-4.0`.
* Era boundaries [VERIFIED-LIVE Macrostrat]: Cenozoic 66-0, Mesozoic 251.902-66, Paleozoic 538.8-251.902, Neoproterozoic 1000-538.8, Mesoproterozoic 1600-1000, Paleoproterozoic 2500-1600, Neoarchean 2800-2500, Mesoarchean 3200-2800, Paleoarchean 3600-3200, Eoarchean 4031-3600 Ma.
* Hadean (4031-4567 Ma) must be added from ICS chart directly.

### 6.4 Cosmology (pre-Earth)
* Use Planck 2018 parameters for epoch anchors (age of universe, recombination z~1090, reionisation) - values see Section 5; everything pre-recombination rendered as schematic, not a "map".
* Imagery: NASA (generally not copyrighted, guidelines apply; check per-image since some are ESA/partner) and ESA (mixed: ESA Standard Licence vs CC BY-SA 3.0 IGO) - per-image licence capture, same pipeline as Commons.

### 6.5 Deep-time renderer data recommendation
| Time range | Base layer | Data | Format shipped |
|---|---|---|---|
| 13.8 Ga - 4.6 Ga | No map; cosmic schematic scene | Planck-derived epoch table + PD/CC imagery | JSON + images |
| 4.6 - 1.0 Ga | Schematic globe (no coastlines claimed), craton labels | ICS eons/eras, key events (GOE ~2.4 Ga etc. with sources) | JSON |
| 1000 - 250 Ma | Merdith 2021 coastlines + continental polygons, 10 Myr | GPlates precomputed | simplified TopoJSON per slice |
| 250 - 0 Ma | Müller 2019 (or 2022) coastlines, 5 Myr (1 Myr for last 5 Myr optional) | GPlates | TopoJSON |
| Life overlay | PBDB occurrence density per stage, paleocoords | PBDB API at build time | hex-binned JSON |
| Time scale bar | ICS intervals + colours | Macrostrat snapshot | JSON |

---

## 7. Risks

| Risk | Impact | Mitigation |
|---|---|---|
| WDQS timeouts/truncation/5xx | Broken builds | Chunking, retries, cache shards, dump-based pipeline, optional QLever. |
| Wikidata Eurocentrism (~90 % Europe in dated geolocated items for 1500) | Core product promise violated | Quotas + gap reporting + domain datasets + curated non-Western chronologies (Seshat, regional scholarly sources) + editorial backlog driven by dashboard. |
| Coarse / multiple dates, Julian vs Gregorian, BCE off-by-one | Wrong placement in time | Precision-to-interval conversion, calendar conversion, best-statement rule, store raw + normalised. |
| Single-point geometry for wars/states/periods | Misleading map | geometry_type; polity boundaries from Seshat / historical basemaps (separate research). |
| Licence mix (CC0 / CC BY / CC BY-SA / NC) | Legal / redistribution | Per-record licence + attribution fields; exclude NC/ND from the shipped bundle; ATTRIBUTION page generated at build. |
| Commons thumbnail URL/bucket changes, hotlinking | Broken images, policy issues | Self-host re-encoded thumbnails with attribution. |
| Plate-model discontinuities and uncertainty, esp. > 1 Ga | Scientific overclaim | One model per range, explicit uncertainty UI, crossfade only, cite model version. |
| Perspective bias (location != agency) | Hidden Eurocentrism | actor_regions field and metric. |
| LLM-generated hallucinated facts | Integrity | LLM only classifies; every fact has a source record; CI rejects items without source. |
