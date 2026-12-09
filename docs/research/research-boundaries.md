# DIORAMA: audit of historical boundary sources

Audit date: 2026-12-09. Author: GIS/Historical Data engineering spike.
Method: I downloaded and inspected the actual files with GDAL 3.12.4 (pyogrio 0.13 wheel) and shapely 2.2 in a venv on Python 3.14. The three repositories were cloned with `--depth 1` on 2026-12-09. Where a statement comes from documentation and not from the files, the text says so. Where I could not check something, it is marked **unverified**.

Raw data is in `<scratch>/data-raw/`. Its subdirectories are `cliopatria-seshat`, `cliopatria-seshat-unzipped`, `cliopatria-aligned`, `cliopatria-aligned-release` and `historical-basemaps`. The `cshapes` subdirectory holds the GeoJSON, SHP, CSV, the codebook and the R package. Scripts are in `.../scratchpad/spike-scripts/` (`spike.py`, `spike2.py`, `cshapes.py`, `tiles_test.py`, `iou1914.py`). The full machine output is in `.../scratchpad/spike-out.json`, and the test outputs (FGB, PMTiles) are in `.../scratchpad/spike-out/`.

---

## 1. Executive summary

- **Primary source for 3400 BCE to 2024 CE:** Cliopatria (Seshat) v0.2.2. It is licensed **CC BY 4.0**. It encodes validity as real `FromYear`/`ToYear` intervals per row, and the file has 509 distinct change years. Rows carry Wikidata IDs (13,245 of 13,246) and SeshatIDs (8,528). Parent/union relations are encoded through `Components` and `MemberOf`. The file has 13,246 rows and 3.91 M vertices, and is 177 MB as GeoJSON. As one PMTiles archive (z0 to z6) with the time fields as attributes it is **11.3 MB**. I generated that archive on this Windows machine with GDAL, without tippecanoe.
- **Aligned Cliopatria v1.2 (UC Merced):** this is the same data cleaned to a common coastline, with overlaps resolved and a 3 km generalization. It is **snapshot-based**: the `Year` field marks a panel, not a validity interval. It has 508 snapshots, which are exactly the same years as the Seshat FromYears. Cleaning removed nearly all overlaps: about 0.1 deg² at 1497, against 435 deg² of hierarchy overlap in the raw file. It also adds LEADER, GROUP, EVENT and ARMY records. It drops the parent/union rows and the `Components`/`MemberOf` fields, and it is based on upstream v0.2.1, which is older. The data is CC BY 4.0 according to the README. The publisher's About page says the hosted item's terms are "still need[ing] confirmation". It is a good **secondary or geometry-cleanliness** option, and may be better for rendering. It is worse for semantics.
- **Historical Basemaps:** 59 snapshot files from 123,000 BCE to 2012 CE. This is the **only source covering prehistory**: hominins, Mesolithic and Neolithic cultures. The repo license is **GPL-3.0**. The maintainer stated in issue #84 that "The CC equivalent of the current licence is CC-BY-NC", and the data-license question is still open in issues #74 and #110. Provenance is weak: the data was "collected, adapted and converted from diverse sources … ThinkQuest". There are no Wikidata IDs. Between 28% and 93% of the land area in each file is **unnamed filler polygons**. Use it only as an optional prehistory "cultural region" layer, and only after the license is cleared.
- **CShapes 2.0:** covers 1886 to 2019 with day-precise dates, the Gleditsch and Ward state system, and a status field (colony, protectorate, mandate, occupied) plus `b_def` for undefined borders. The status and `b_def` fields appear **only in the R-package topojson**; the public GeoJSON, SHP and CSV omit them. The license is **CC BY-NC-SA 4.0** according to the ETH page, while the R package DESCRIPTION says GPL (>= 2). The NonCommercial term **blocks future commercial use**. It is best kept as a validation reference and not shipped.
- **OpenHistoricalMap:** the data is CC0, with a small number of license-tagged exceptions and OSM-imported coastlines under CC BY-SA. The vector tiles are served by Martin, and features carry `start_decdate` and `end_decdate`. Admin areas carry `disputed`, `disputed_by`, `indefinite` and `border_type`. Global pre-modern coverage is sparse (Wikipedia describes it as "very sparse" as of 2021). **Every OHM endpoint returned a Cloudflare 403 from this machine** (tiles, TileJSON, planet, copyright), so I could not inspect tile contents or planet size. OHM is a good later enrichment source for modern and local detail and for disputed-border semantics. It cannot be the primary world layer.
- **Tooling:** tippecanoe is not installed. WSL is **not installed**, and Docker is **not installed**. The npm package `tippecanoe` is a thin wrapper that needs the binary, and `@felt/tippecanoe` does not exist on npm. Java is 1.8, which is too old for Planetiler; I believe Planetiler needs Java 21 or later, but did not verify that. The **GDAL PMTiles writer bundled in the pyogrio wheel works**, and I tested it end to end. FlatGeobuf writing also works.

---

## 2. Comparison table

| | Cliopatria (Seshat) v0.2.2 | Aligned Cliopatria v1.2 | Historical Basemaps | CShapes 2.0 | OpenHistoricalMap |
|---|---|---|---|---|---|
| Geographic coverage | Afro-Eurasia, Americas, Oceania. Bounds -170.3..180, -55.9..83.7. Sparse before about 1000 BCE: 1 row at -3400 and 44 at 1 BCE/CE, against 196 at 2024 | Same as Cliopatria. Bounds -180..180, -55.8..83.6 | World, including filler polygons | World: independent states and dependencies | World. Dense in modern times and very uneven historically (unverified for this audit) |
| Time span | -3400 to 2024. FromYear min -3400, ToYear max 2024 | -3400 to 2024 | -123000 to 2012 (the latest file is world_2012) | 1886-01-01 to 2019-12-31 | Any date. Tiler parse range is -6000 or more (routing parser); the tiler range for BCE is unverified |
| BCE handling | Negative integers. `FromYear=-3400` means 3400 BCE. Year 0 handling: rows covering year 0 do exist (44 rows at y=0) | Negative = BCE, "no zero" per the developer docs | Filenames `world_bcNNNN` give negative years. `world_bc1` is -1 | n/a | ISO 8601 / EDTF strings. "ISO year 0 is 1 BCE" (OhmDate.java, which uses the same rules as the tiler) |
| Temporal model | **Validity intervals** per row (`FromYear`, `ToYear`, inclusive). Median row span is 8 years, maximum 977. 414 per-name gaps; no overlapping intervals within a name | **Discrete snapshots** (`Year`). 508 panels. Gap between panels: minimum 1 year, median 5, maximum 300 | **Discrete snapshots**: 59 files with irregular gaps (e.g. 1500 to 1530 to 1600; 1880 to 1900) | **Validity intervals** at day precision (`gwsdate`, `gwedate`) | Per-feature `start_date`/`end_date`, converted to decimal years in the tiles |
| Distinct change years | **509** (508 FromYears). Per era: 23 between -3400 and -1000; 81 from -1000 to 0; 76 from 0 to 500; 88 from 500 to 1000; 65 from 1000 to 1500; 75 from 1500 to 1800; 44 from 1800 to 1900; 56 from 1900 to 2024 | 508 | 59 | 697 distinct dates in 106 distinct years | Continuous; unbounded |
| Format | GeoJSON (zipped in the repo, EPSG:4326 CRS84). Zenodo DOI | GeoJSON in a release zip, plus 508 per-year PMTiles in the repo (z0 to z5) and an ArcGIS Feature Service | 59 GeoJSON files plus `index.json`, `places.geojson` and SVG | GeoJSON, SHP, CSV, SQL and an R package (topojson.xz) | OSM PBF planet (daily current, weekly history) and MVT via Martin |
| Raw size | Zip 47.2 MB. GeoJSON **177.3 MB** | Zip 83.4 MB. GeoJSON **246.0 MB**. PMTiles folder 152 MB (maximum 0.79 MB per year) | **78.5 MB** in total. 0.7 to 3.7 MB per file | GeoJSON 26.3 MB. SHP zip 13.0 MB. CSV 44.5 MB | Unverified (403) |
| Features | **13,246** rows (5,972 Polygon and 7,274 MultiPolygon). 1,644 names | **159,681** (mostly single Polygons). 1,749 names | **18,887** across all files | **710** | n/a |
| Vertices | **3,909,187** | **10,122,998** (geometry duplicated per snapshot) | **2,190,141** | **1,172,429** | n/a |
| Invalid geometries | 15 | 0 | 0 to 63 per file; 41 to 63 in -100..400 | 11 | n/a |
| Names | `Name` (English) | `Name`; 150 are null by design ("unnamed regions") | `NAME` and `ABBREVN`. 7,502 null NAMEs in total | `cntry_name` | `name` and `name:*` (localized when the language appears at least 50 times) |
| External IDs | `Wikipedia` 13,245/13,246; `Wikidata` 13,245/13,246; `SeshatID` 8,528/13,246 | `Wikidata` 147,436/159,681; `SeshatID` 99,952 (from v0.2.1) | Only a sporadic `wikipedia` field (1 of 141 named features in 1500) | `gwcode`, `capname` and capital coordinates | OSM-style IDs. `wikidata=` tags are possible (coverage unverified) |
| Hierarchy / relations | `Type` POLITY (12,869) or RELATION (377). `Components` (1,742 rows) and `MemberOf` (2,731 rows). Parenthesized parent entities such as "(Holy Roman Empire)" and "(Kalmar Union)", unions ("Personal union of …"), suzerainty ("X nominally subject to Y") and alliances | **None.** No parenthesized entities and no Components/MemberOf. Types are POLITY 151,738, GROUP 4,388, LEADER 2,712, EVENT 170, ARMY 95 and null 578 | `SUBJECTO` (colonial power) and `PARTOF` (cultural grouping). In 1500, only 1 row has NAME≠SUBJECTO (Crimean Khanate → Ottoman Empire) | `status` (independent, colony, protectorate, mandate, occupied, N/A) and `owner`, **in the R topojson only** | Relations, `admin_level`, `border_type` |
| Uncertainty fields | **None** (no precision or confidence field) | None. Overlaps above 1,000 km² before 1500 are documented in the release notes | `BORDERPRECISION` 1, 2 or 3 (1: 11,040; 2: 21; 3: 7,808; 0/NaN: 18). In practice it is binary, and every feature in 1500 is 1 | `b_def` (1 = defined: 630, 0 = partly undefined: 80), **R topojson only** | `disputed`, `disputed_by` and `indefinite` (in the admin_areas imposm config) |
| No-data semantics | Areas without a polygon are simply absent; there is no filler | 150 unnamed polygons (region fills) | **Unnamed filler polygons**: 39.9% of polygon area in 1500, 85% at -123000, 92.7% at -10000, 28.5% in 1914 and 2000. They must be rendered as "no data", not as a polity | Only states and dependencies; the rest is absent | n/a |
| Provenance | Digitized from maps by Andrew Tollefson, curated by the Seshat team. Bennett et al. 2025, *Sci Data* 12:247, doi 10.1038/s41597-025-04516-9 | Cliopatria realigned by the UC Merced GIS Center (E. Mutch). The coastline source used for alignment is **unverified** ("Basemap and extraction services: Esri") | "collected, adapted and converted from diverse sources, sometimes only available through the wayback machine… ThinkQuest Team C006628" plus community PRs | Coded from Tir et al. 1998, Biger 1995 and Brownlie 1979. De jure changes only. Changes smaller than 10,000 km² are excluded. Schvitz et al. 2022, *JCR* 66(1) | Crowd-sourced; each feature has its own sources |
| Last update | v0.2.2 tag, commit 2026-11-25. Zenodo releases: v0.2.0 (2026-05), v0.2.1 (2026-10), v0.2.2 (2026-11) | v1.2-dev release 2026-11-24; last commit 2026-11-25 | Last commit 2026-12-01 (community PRs for 2000/2010/2012) | v2.0, ChangeLog dated 2020-06-07; files dated 2021 | ohm-deploy pushed 2026-12-08 (active) |
| Issues | 19 open and 6 closed. Users report wrong Wikidata IDs (40+), occupied territories drawn as the occupier (Japan/Korea 1945, the Soviet bloc), and records running past a polity's end | 0 | 10 open and 41 closed. Wrong placements and names (e.g. Bundelkhand covering Bengal in 1800). License questions | n/a | n/a |

### Spike numbers for year 1500 CE

| | Cliopatria (Seshat) | Aligned (snapshot 1497) | Historical Basemaps (world_1500) |
|---|---|---|---|
| Rows | 140 (136 POLITY, 4 RELATION) | 420 (407 POLITY, 7 LEADER, 6 GROUP) | 230 (141 named, **89 unnamed fillers**) |
| Distinct names | 140 | 133 | 139 (plus "None") |
| Vertices | 17,455 | 29,491 | 31,660 |
| Overlap between different names (area > 0.01 deg²) | 17 pairs, 435 deg² in total. Almost all are parent/child, e.g. "(Kalmar Union)" vs "Kalmar Union" at 232 deg², "(HRE)" vs "HRE Minor States" | 4 pairs, 0.1 deg² in total | 2 pairs (Korea and Taiwan against unnamed fillers) |

**Italian polities present at 1500, with bounding boxes [minlon, minlat, maxlon, maxlat] and the source's own names:**

| Polity | Cliopatria (Seshat) | Aligned 1497 | Historical Basemaps 1500 |
|---|---|---|---|
| Duchy of Milan | `Duchy of Milan` [7.23, 43.73, 10.53, 46.61], Q153529, it_milan_duc_1, 1497–1501 | `Duchy of Milan` [7.12, 43.66, 10.58, 46.63] | **absent** (inside `Holy Roman Empire` [1.80, 41.35, 18.93, 54.69]) |
| Venice | `Republic of Venice` [9.31, 34.55, 34.54, 46.68], including the Aegean and Cyprus, Q4948 | `Republic of Venice` [9.32, 41.85, 19.46, 46.69] (10 parts) | `Venice` [9.51, 43.08, 17.33, 47.06] |
| Papal States | `Papal States` [11.18, 41.20, 14.04, 44.91], Q170174, 1487–1506 | `Papal States` [11.20, 41.26, 14.02, 44.88] | `Papal States` [11.14, 41.21, 14.08, 45.14] |
| Naples | `Kingdom of Naples` [12.85, 37.96, 18.44, 42.95], Q173065, no SeshatID | `Kingdom of Naples` [12.91, 37.93, 18.51, 42.92] | **absent** (inside `Aragón` [-2.30, 36.74, 18.52, 42.91]) |
| Florence | `Republic of Florence` [10.21, 42.95, 12.23, 44.39] | `Republic of Florence` [10.22, 42.84, 12.20, 44.36] | absent (HRE) |
| Genoa | `Republic of Genoa` [8.54, 38.16, 26.22, 43.02] (with Chios) | `Republic of Genoa` [8.57, 41.37, 9.55, 43.01] | absent |
| Savoy | `Duchy of Savoy` [4.89, 43.54, 8.58, 46.87], MemberOf "(Holy Roman Empire)" | `County of Savoy` [4.77, 43.50, 8.66, 46.86]. The name is anachronistic: Savoy became a duchy in 1416 | absent (HRE) |
| Sicily and Sardinia | inside `Crown of Aragon` [-2.12, 35.77, 15.63, 43.02] | `Crown of Aragon` | `Aragón` |
| Others touching Italy | (Holy Roman Empire), HRE Minor States, Habsburg entities, Republic of Ragusa, Ottoman Empire, Swiss Confederation, Hafsid Dynasty | same | France, Swiss Confederation, Imperial Hungary, Ottoman Empire, Hafsid Caliphate |

Conclusion: at 1500, Cliopatria has much finer political granularity than Historical Basemaps. HB merges northern Italy into the HRE and Naples into Aragón.

### Cross-source agreement for 1914 (IoU of country polygons)

| Country | Seshat vs Aligned | Seshat vs HB | Seshat vs CShapes | HB vs CShapes | Aligned vs CShapes |
|---|---|---|---|---|---|
| France | 0.953 | 0.834 | 0.859 | 0.949 | 0.889 |
| Italy | 0.910 | 0.868 | 0.903 | 0.901 | 0.973 |
| German Empire | 0.922 | 0.710 | 0.726 | 0.935 | 0.747 |
| Spain | 0.949 | 0.597 | 0.611 | 0.947 | 0.636 |
| Japan | 0.881 | 0.818 | 0.482 | 0.470 | 0.531 |

The low IoU values for Japan and Spain against CShapes most likely come from a semantic difference: an empire polygon that includes Korea or Spanish Morocco, against a metropole with colonies coded separately in CShapes. I inferred this and did not check it part by part. **The sources do not share coastlines or the concept of a "unit".** Overlaying them yields slivers and double-painting, so for any given year and region **one source must be chosen**.

---

## 3. Per-source details

### 3.1 Cliopatria (Seshat Global History Databank)
- Repo: https://github.com/Seshat-Global-History-Databank/cliopatria. HEAD is 04b4e06 (tag v0.2.2, 2026-11-25). Tags: v0.1.3, v0.2.0, v0.2.1 and v0.2.2. Zenodo concept DOI 10.5281/zenodo.13363120.
- File: `cliopatria.geojson.zip`, 47,151,553 bytes, which unzips to `cliopatria.geojson` (177,317,136 bytes).
- Schema as verified: `Name`, `FromYear` (int), `ToYear` (int), `Area` (km², EPSG:6933), `Type` (POLITY or RELATION), `Wikipedia`, `Wikidata`, `SeshatID`, `Components` (";"-separated), `MemberOf`.
- Temporal rule, from the README and confirmed by the data: a row is valid for every year `y` with `FromYear <= y <= ToYear`. No row has `FromYear > ToYear`. Rows of the same name never overlap in time.
- Hierarchy: 93 names are parenthesized. 50 are RELATION (alliances, "nominally subject to", personal unions) and 43 are POLITY aggregates such as "(British Empire)" or "(Holy Roman Empire)". These **overlap their components by design**. The renderer needs a policy, for example drawing the leaf polities as fills and the parenthesized aggregates as outline or hatch overlays. This is a natural way to represent "claimed/suzerain" versus "administered".
- Known issues: the GitHub issues list wrong Wikidata IDs, occupied territories drawn as the occupying power, and successors carried under their predecessor's name. The file has 15 invalid geometries (fixable with make_valid). There is no uncertainty attribute. The digitizing scale is coarse; the aligned docs cite source maps at "about 7 km per pixel".
- License: `LICENSE.md` states "Creative Commons Attribution 4.0 International License". Zenodo lists `cc-by-4.0` for every version. GitHub shows NOASSERTION because the license file is not a standard template. **SPDX: CC-BY-4.0.**

### 3.2 Aligned Cliopatria (UC Merced GIS Center)
- Repo: https://github.com/ucmerced-giscenter/cliopatria. It is not a fork. The code is under Apache-2.0. Last commit 2026-11-25.
- Release: `Aligned_Cliopatria_v1.2_WGS84.zip` (83,422,286 bytes). Its SHA-256, 63008ea4…, matches `data/manifest.json`. It holds `Aligned_Cliopatria_v1.2_WGS84.geojson` (245,951,890 bytes).
- Schema: `OBJECTID`, `Year`, `AreaSqKM`, `Name`, `Color`, `Type`, `Wikipedia`, `Wikidata`, `SeshatID`. The developer docs say: "Year is a snapshot field, not a start/end validity interval… snapshots are not validity intervals."
- The set of snapshot years is **identical** to the set of Seshat FromYears (verified, 508 years). The aligned version is therefore a per-panel materialization of the interval data, after cleaning.
- Geometry: 0 invalid, overlaps resolved. The 1497 overlap check found about 0.1 deg² between different names. The About page says "22 overlaps larger than 1,000 km² before 1500 CE" remain. The data is generalized to 3 km.
- Differences from Seshat v0.2.2: it is based on v0.2.1 IDs; it lacks the parenthesized aggregates and the `Components`/`MemberOf` fields; it adds LEADER, GROUP, EVENT and ARMY entities; some names and IDs differ (County of Savoy against Duchy of Savoy; France Q207162 against Q70972). Of the names, 1,377 are common to both, 267 appear only in Seshat and 372 only in Aligned.
- License: the README says "Data are licensed under CC BY 4.0", and the code is Apache-2.0. The About page says "the hosted item's dedicated terms field still needs confirmation from the publisher." The source of the alignment coastline is **unverified**. If that coastline was derived from Esri or another licensed basemap, it could carry extra terms. **SPDX: CC-BY-4.0 (data, as stated) and Apache-2.0 (code).**

### 3.3 Historical Basemaps (aourednik)
- Repo: https://github.com/aourednik/historical-basemaps. Last commit 2026-12-01. 59 `world_*.geojson` files plus `places.geojson`.
- Snapshot years: -123000, -10000, -8000, -5000, -4000, -3000, -2000, -1500, -1000, -700, -500, -400, -323, -300, -200, -100, -1, 100, 200 … 1000 (every century), 1100, 1200, 1279, 1300, 1400, 1492, 1500, 1530, 1600, 1650, 1700, 1715, 1783, 1800, 1815, 1871, 1872, 1873, 1878, 1879, 1880, 1900, 1914, 1920, 1930, 1938, 1945, 1960, 1994, 2000, 2010, 2012.
- **The schema is inconsistent**: there are 14 different field sets across the files. Examples are `weblinks` against `weblnks`, and some files carry styling fields (`fill`, `stroke`, `lineWidth`). The common core is `NAME`, `ABBREVN`, `SUBJECTO`, `PARTOF` and `BORDERPRECISION`.
- The files mix polities and cultural areas, e.g. "Homo erectus", "Neanderthal", "Austronesians", "Jōmon" and "Steppe Mesolithic Hunter-Foragers". Unnamed filler polygons cover a large share of land area. Feature density is uneven: world_1492 has 1,946 features while world_1500 has 230.
- License: the `LICENSE` file is the GNU GPL v3 text, and GitHub reports `GPL-3.0`. No separate data license exists. In issue #84, maintainer @aourednik wrote: "The CC equivalent of the current licence is CC-BY-NC. If your project complies with CC-BY-NC, go ahead!" Issues #74 and #110, which ask for a data license, are still open. **SPDX: GPL-3.0 (repo). The maintainer's stated intent is non-commercial.** The legal status of the inherited source data (ThinkQuest and others) is **unverified**.

### 3.4 CShapes 2.0 (ETH Zürich ICR)
- Page: https://icr.ethz.ch/data/cshapes/. Files downloaded: `CShapes-2.0.geojson` (26.3 MB), `CShapes-2.0.zip` (SHP), `CShapes-2.0.csv`, the codebook PDF, `ChangeLog.txt` and `cshapes_2.0.tar.gz`.
- Public GeoJSON, SHP and CSV fields: `cntry_name`, `area`, `capname`, `caplong`, `caplat`, `gwcode`, `gwsdate`, `gwsyear`, `gwsmonth`, `gwsday`, `gwedate` and the matching end fields, plus `cap_geom`. **There is no status, owner or b_def field**, although the codebook describes them.
- The R package topojson (`inst/extdata/cshapes_2_gw.topojson.xz` and the `_cow` variant) has `gwcode`, `country_name`, `start`, `end`, `status`, `owner`, `capname`, `b_def` and `fid`. Status counts: independent 365, colony 219, protectorate 62, occupied 39, mandate 23, N/A 2. `b_def` is 0 for 80 features.
- Coding rules, from the codebook: de jure only (the date of treaty signature); changes smaller than 10,000 km² are excluded; unrecognized secessions are excluded; wartime changes that were reversed are excluded; when maps conflict, "the map that corresponded most to the region's current borders" is chosen. That last rule is a **modern-border bias**.
- License: the page says "Creative Commons Attribution-NonCommercial-ShareAlike 4.0 International License" (**SPDX: CC-BY-NC-SA-4.0**). The R package DESCRIPTION says `License: GPL (>= 2)` (a conflict). Citation: Schvitz et al. 2022, *JCR* 66(1):144–61.

### 3.5 OpenHistoricalMap
- **Blocked from this machine:** curl with both a default and a browser User-Agent, and WebFetch, all got a Cloudflare "Sorry, you have been blocked" (HTTP 403). This applied to `vtiles.openhistoricalmap.org` (tiles and TileJSON), `planet.openhistoricalmap.org` and `www.openhistoricalmap.org/copyright`. I therefore have **not verified** tile contents, planet size or the copyright page text.
- Facts from the OSM wiki (`OpenHistoricalMap/Reuse` and `/License`) and the `OpenHistoricalMap/ohm-deploy` source code, read through the GitHub API:
  - The tileset TileJSONs are `https://vtiles.openhistoricalmap.org/maps/ohm.json` (general) and `.../maps/ohm_admin.json` (boundary polygons). The tile template is `.../maps/ohm/{z}/{x}/{y}.pbf`. The tiles are served by Martin (`images/tiler-server-martin`) from PostGIS materialized views. Admin areas have per-zoom simplification tolerances of 5000 m at z0–2, 1000 m at z3–5, 200 m at z6–7, and so on, and include only admin_level 1–2 at z0–2.
  - Tiles carry `start_decdate` and `end_decdate`, so the client must filter by date. `OhmDate.java` documents the rules shared with the tiler: truncated dates pad to the first or last day, and "ISO year 0 is 1 BCE".
  - The imposm `admin_areas` config keeps `name`, `admin_level`, `start_date`, `end_date`, `border_type`, `indefinite`, `disputed`, `disputed_by` and hstore tags.
  - Planet: a current-contents `.osm.pbf` is produced daily and a full-history file weekly, on S3, per the wiki.
  - License, quoted from the wiki: "OpenHistoricalMap data is in the public domain under a Creative Commons CC0 dedication, unless noted otherwise." Exceptions are elements with a `license=*` tag (under 0.01% as of January 2025) and OSM-imported coastlines and water under CC BY-SA 2.0. The landmass tileset is listed as ODbL. Suggested credit: "Map data courtesy of the OpenHistoricalMap project, in the public domain unless otherwise noted." **SPDX: CC0-1.0 (most data).**
  - **Tile usage policy: none found.** The wiki gives none, and the OSMF policies cover OSM tiles, not OHM. Treat the OHM tiles as a shared community service: no bulk prefetching, and self-host by building from the planet.

---

## 4. License table

| Source | Exact license statement | SPDX | Attribution | Share-alike | Commercial use | Notes |
|---|---|---|---|---|---|---|
| Cliopatria (Seshat) | "licensed under a Creative Commons Attribution 4.0 International License" (LICENSE.md); Zenodo `cc-by-4.0` | CC-BY-4.0 | Yes. Credit the authors, link the license and indicate changes. Cite Bennett et al. 2025 | No | **Allowed** | Best fit |
| Aligned Cliopatria | "Data are licensed under CC BY 4.0"; code Apache-2.0 | CC-BY-4.0 / Apache-2.0 | Yes. Credit both UC Merced and Seshat/Tollefson | No | Allowed, as stated | Hosted-item terms "need confirmation"; coastline provenance unverified |
| Historical Basemaps | GPL-3.0 LICENSE file. Maintainer: "CC equivalent … is CC-BY-NC" | GPL-3.0 (repo) | Yes | **Yes (copyleft)** | Legally unclear; **the maintainer's intent is NC** | Avoid unless written permission is obtained |
| CShapes 2.0 | "Creative Commons Attribution-NonCommercial-ShareAlike 4.0 International License"; R pkg "GPL (>= 2)" | CC-BY-NC-SA-4.0 | Yes | Yes | **Not allowed** | Validation reference only |
| OpenHistoricalMap | "public domain under a Creative Commons CC0 dedication, unless noted otherwise" | CC0-1.0, with exceptions under CC-BY-SA-2.0 or ODbL | Requested, not required | No (except for the noted exceptions) | Allowed | Check `license=*` tags. Coastlines are CC BY-SA |

Combinations: CC BY 4.0 data can be combined with CC0. Merging any HB or CShapes geometry into the shipped tiles would impose GPL or NC-SA obligations on the derived tiles. Keep any such layers **in separate files** with separate attribution, or exclude them.

---

## 5. Compatibility: layering versus one source per epoch

- Seshat and Aligned share an ID space: Wikidata, SeshatID, and largely the same names (1,377 common names). Their snapshot years are identical. They are **interchangeable per epoch, but not stackable**, because their geometries differ: IoU ranges from 0.88 to 0.95 at 1914.
- HB, Cliopatria and CShapes use different coastlines, different generalization and different unit semantics (empire against metropole). IoU at 1914 ranges from 0.47 to 0.97. Stacking them would show slivers and double coverage. **Choose one source per (era, region)**. If transitions are needed, prefer era boundaries at which the incoming source is a clear improvement, and show a "source changed" indicator in the UI.
- Of the cross-source joins, only Cliopatria ↔ OHM (both carry `wikidata`) and Cliopatria ↔ CShapes (through a Wikidata ↔ gwcode crosswalk, which would have to be built) are feasible. HB has no stable IDs.

---

## 6. Tiling and partition strategy (spike evidence)

- **Number of change years:** Cliopatria has 509 distinct years in which any row starts or ends, spread fairly evenly (between 23 and 88 per era bucket). Precomputing one tileset per change year would produce about 508 archives; Aligned does exactly this, at 152 MB in total and at most 0.79 MB per year.
- **Better approach for an interval model:** build a **single PMTiles archive containing all intervals**, with `FromYear` and `ToYear` as properties, and filter on the client: `["all", ["<=", ["get","FromYear"], year], [">=", ["get","ToYear"], year]]`. Tested here: GDAL wrote `cliopatria_all.pmtiles`, **11.29 MB, z0–6, all 13,246 features, in 121 s**. GDAL warned that "At least one tile exceeded the default maximum tile size of 500000 bytes and was encoded at lower resolution". Because every period overlaps in the same tiles, the tiles get heavy. Mitigations are to partition by era (for example 8 archives matching the change-year buckets above), to pre-simplify per zoom, or to raise MAX_SIZE. A single-year test produced `cliopatria_1500.pmtiles` at 0.38 MB. FlatGeobuf of the whole dataset is 67.5 MB.
- **Tooling on this machine:**
  - tippecanoe: not installed.
  - WSL: "Il sottosistema Windows per Linux non è installato" (WSL is not installed).
  - Docker: command not found.
  - npm `tippecanoe` 0.6.0 is "A superficial wrapper around Mapbox's tippecanoe" and needs the binary. `@felt/tippecanoe` returns 404 on npm.
  - Java is 1.8.0_451. Planetiler needs a newer JDK (unverified here).
  - **GDAL 3.12.4 inside the pyogrio wheel** has the PMTiles, MVT and FlatGeobuf drivers in read/write mode; tested and working. This is a viable pure-pip pipeline on Windows.
  - Other options: `mapshaper` 0.8.21 on npm for topology-preserving simplification; the `pmtiles` packages for Python (3.8.1) and JS (4.5.0) for archive I/O; `geojson-vt` 5.0.4. Tippecanoe could also run later via a CI job on Linux (GitHub Actions), which avoids needing WSL or Docker locally. Strawberry g++ and cmake exist, but a native Windows build of tippecanoe is untested.

---

## 7. Recommendation

| Era | Primary | Secondary / notes |
|---|---|---|
| Big Bang to about 10,000 BCE | **No polygons.** Show physical and deep-time context only | HB `world_bc123000` (hominin ranges) only as an optional, clearly labelled "cultural range (approximate)" layer, and only after the HB license is cleared in writing |
| 10,000 BCE to 3400 BCE | **No political polygons** (Cliopatria starts at -3400). Show explicit no-data | HB cultural regions, same caveat. Otherwise point-based archaeological sites (a separate task) |
| 3400 BCE to 1500 CE | **Cliopatria (Seshat) v0.2.2**: intervals, hierarchy and IDs | Aligned v1.2 geometry as a cleaner alternative (same snapshot years) if overlap and coastline artifacts are unacceptable. Note that it loses MemberOf/Components |
| 1500 to 1886 | **Cliopatria (Seshat)** | Aligned (overlaps hand-resolved from 1502 onward) |
| 1886 to 2024 | **Cliopatria (Seshat)** for continuity | CShapes 2.0 **only for QA** (status, de jure dates, `b_def`), because of NC-SA. OHM (CC0) for later per-region detail and for `disputed`/`indefinite` tags |

Implementation notes:
1. Render the leaf POLITY rows as fills and the parenthesized aggregates and RELATION rows as outline or hatch "suzerainty/union/claim" overlays. Store the parsed relation kind (`alliance`, `nominally subject to`, `subject to`, `personal union`) as a property.
2. Never fill areas without a row. In HB, treat null-`NAME` polygons as no-data.
3. Since none of the sources except HB, CShapes and OHM carries uncertainty, derive a coarse `precision` class from the digitizing scale and era. Label all pre-1500 borders as approximate in the UI.
4. Pin the dataset version (v0.2.2, Zenodo DOI) and record SHA-256 hashes in the build manifest.

## 8. Risks

- **License:** HB (GPL with NC intent) and CShapes (NC-SA) are unsafe for eventual commercial use. Aligned's hosted-item terms are unconfirmed and its coastline provenance is unverified.
- **Accuracy:** Cliopatria has open issues: wrong Wikidata IDs, occupier-colored occupied territories, and records running past a polity's end. Its source maps are coarse (about 7 km per pixel) and come from a single author's map series, so they represent "one version" of history (README). Avoid implying precision.
- **Semantics:** "Empire" polygons include colonies in Cliopatria, while CShapes separates them. Mixing the two changes the meaning across eras.
- **Sparse early coverage:** there is 1 polity at -3400 and 44 at 1 CE. Large unpainted areas are correct and should be explained in the UI.
- **Tile weight:** a single all-time archive overloads low-zoom tiles, as the GDAL warning shows. Partition by era or simplify more.
- **OHM access:** Cloudflare blocked this network. A build pipeline would need to fetch the planet from elsewhere (CI). There is no published tile usage policy, so OHM tiles should not be hot-linked in a public product without asking.
- **Upstream churn:** Cliopatria had three releases in 2026 (v0.2.0 in May, v0.2.1 in October, v0.2.2 in November), and Aligned had three dev releases in November 2026. Pin the versions.
