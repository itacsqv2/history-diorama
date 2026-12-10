# Test fixtures cut from diorama-raw-2026-12-10

These test fixtures are subsets of the snapshot's files, changed as each Modified line says. Each keeps its source's licence.

## Cliopatria, Seshat Global History Databank

- Licence: CC BY 4.0 (CC-BY-4.0), https://creativecommons.org/licenses/by/4.0/
- Version: v0.2.2
- Retrieved: 2026-12-10
- Source: https://github.com/Seshat-Global-History-Databank/cliopatria/tree/v0.2.2
- Attribution: Cliopatria v0.2.2, Seshat Global History Databank (https://github.com/Seshat-Global-History-Databank/cliopatria), licensed under a Creative Commons Attribution 4.0 International License. Its construction and source material are described in https://doi.org/10.1038/s41597-025-04516-9.
- Modified: Test fixture: rows with FromYear <= 1600 and ToYear >= 1400, all columns; geometry simplified to 0.01 degrees (topology preserved) and rounded to 4 decimals; zipped, one feature per line.
- Files: cliopatria/cliopatria.geojson.zip
- Citation: Bennett et al. (2025), Scientific Data 12, 247, https://doi.org/10.1038/s41597-025-04516-9

## Natural Earth 1:50m physical vectors (land, lakes, rivers) and 1:110m admin-0 countries

- Licence: Public domain (LicenseRef-PublicDomain), https://www.naturalearthdata.com/about/terms-of-use/
- Version: v5.1.2
- Retrieved: 2026-12-10
- Source: https://github.com/nvkelso/natural-earth-vector/tree/v5.1.2/geojson
- Attribution: Made with Natural Earth. Free vector and raster map data @ naturalearthdata.com.
- Modified: Test fixture: all features and columns; geometry simplified to 0.01 degrees (topology preserved) and rounded to 4 decimals; zipped, one feature per line.
- Files: naturalearth/ne_50m_land.geojson.zip, naturalearth/ne_50m_lakes.geojson.zip, naturalearth/ne_50m_rivers_lake_centerlines.geojson.zip, naturalearth/ne_110m_admin_0_countries.geojson.zip

## Wikidata events, places and people, and labels and sitelinks of the Cliopatria items

- Licence: CC0 1.0 (CC0-1.0), https://creativecommons.org/publicdomain/zero/1.0/
- Version: query service and wbgetentities snapshot diorama-raw-2026-12-10
- Retrieved: 2026-12-10
- Source: https://www.wikidata.org/
- Attribution: Wikidata (https://www.wikidata.org/), dedicated to the public domain under CC0 1.0.
- Modified: Test fixture: the items of the fixture Cliopatria rows; labels cut to it, en, mul, fr, es, de, pt, ru, zh, ja, ar unless an item has none of them; re-batched 50 per file, one item per line. A sample of events dated 1400 to 1600 across the ten regions with their links, people, classes and entities; query rows grouped per item; zipped, one item per line.
- Also from: wikidata/first-revisions.json: first-revision timestamps of Wikipedia sitelinks, from each Wikipedia's MediaWiki API (action=query, prop=revisions), for the earliest-edition label fallback (design 3.10)
- Files: 13 files under wikidata/
