# Test fixtures cut from diorama-raw-2026-12-09

These test fixtures are subsets of the snapshot's files, changed as each Modified line says. Each keeps its source's licence.

## Cliopatria, Seshat Global History Databank

- Licence: CC BY 4.0 (CC-BY-4.0), https://creativecommons.org/licenses/by/4.0/
- Version: v0.2.2
- Retrieved: 2026-12-09
- Source: https://github.com/Seshat-Global-History-Databank/cliopatria/tree/v0.2.2
- Attribution: Cliopatria v0.2.2, Seshat Global History Databank (https://github.com/Seshat-Global-History-Databank/cliopatria), licensed under a Creative Commons Attribution 4.0 International License. Its construction and source material are described in https://doi.org/10.1038/s41597-025-04516-9.
- Modified: Test fixture: rows with FromYear <= 1600 and ToYear >= 1400, all columns; geometry simplified to 0.01 degrees (topology preserved) and rounded to 4 decimals; zipped, one feature per line.
- Files: cliopatria/cliopatria.geojson.zip

## Natural Earth 1:50m physical vectors (land, lakes, rivers)

- Licence: Public domain (LicenseRef-PublicDomain), https://www.naturalearthdata.com/about/terms-of-use/
- Version: v5.1.2
- Retrieved: 2026-12-09
- Source: https://github.com/nvkelso/natural-earth-vector/tree/v5.1.2/geojson
- Attribution: Made with Natural Earth. Free vector and raster map data @ naturalearthdata.com.
- Modified: Test fixture: all features and columns; geometry simplified to 0.01 degrees (topology preserved) and rounded to 4 decimals; zipped, one feature per line.
- Files: naturalearth/ne_50m_land.geojson.zip, naturalearth/ne_50m_lakes.geojson.zip, naturalearth/ne_50m_rivers_lake_centerlines.geojson.zip

## Wikidata labels and sitelinks of the Cliopatria items

- Licence: CC0 1.0 (CC0-1.0), https://creativecommons.org/publicdomain/zero/1.0/
- Version: wbgetentities snapshot diorama-raw-2026-12-09
- Retrieved: 2026-12-09
- Source: https://www.wikidata.org/
- Attribution: Wikidata (https://www.wikidata.org/), dedicated to the public domain under CC0 1.0.
- Modified: Test fixture: the items of the fixture Cliopatria rows; labels cut to it, en, fr, es, de, pt, ru, zh, ja, ar unless an item has none of them; re-batched 50 per file, one item per line.
- Files: 7 files under wikidata/
