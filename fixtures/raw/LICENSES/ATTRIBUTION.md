# Test fixtures cut from diorama-raw-2026-12-19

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

## Wikimedia Commons photos of places and events (thumbnails, authors and licences)

- Licence: Per file: see each photo (LicenseRef-WikimediaCommons-PerFile), https://commons.wikimedia.org/wiki/Commons:Reuse_of_content_outside_Wikimedia
- Version: four fixture items (three places and events, one person) with up to three images each, fetched with `pipeline.fetch.commons`
- Retrieved: 2026-12-18
- Source: https://commons.wikimedia.org/
- Attribution: Photographs from Wikimedia Commons (https://commons.wikimedia.org/), each under its own free licence (CC0, public domain, CC BY or CC BY-SA). Each photo's author, licence and file page are shown next to it. Thumbnails are scaled copies; the pictures are otherwise unchanged.
- Modified: Test fixture: four items of the fixtures (three places and events, one person) with one to three images each, each a 960 px and a 320 px WebP made by the refresh from the Commons file named in `commons/photos.json`, with that file's licence and author.
- Files: commons/photos.json, commons/thumbs/Q1489-1.960.webp, commons/thumbs/Q1489-1.webp, commons/thumbs/Q1489-2.960.webp, commons/thumbs/Q1489-2.webp, commons/thumbs/Q1489.960.webp, commons/thumbs/Q1489.webp, commons/thumbs/Q1522.960.webp, commons/thumbs/Q1522.webp, commons/thumbs/Q1757-1.960.webp, commons/thumbs/Q1757-1.webp, commons/thumbs/Q1757.960.webp, commons/thumbs/Q1757.webp, commons/thumbs/Q47551.960.webp, commons/thumbs/Q47551.webp

## GPlates plate model of Merdith et al. (2021), global coastlines and rotations

- Licence: CC BY 4.0 (CC-BY-4.0), https://creativecommons.org/licenses/by/4.0/
- Version: v1.2.4
- Retrieved: 2026-12-18
- Source: https://doi.org/10.5281/zenodo.13635864
- Attribution: Merdith, A. S., Williams, S. E., Collins, A. S., Tetley, M. G., Mulder, J. A., Blades, M. L., Young, A., Armistead, S. E., Cannon, J., Zahirovic, S., & Müller, R. D. (2021). Extending full-plate tectonic models into deep time: Linking the Neoproterozoic and the Phanerozoic. Earth-Science Reviews, 214, 103477. https://doi.org/10.1016/j.earscirev.2020.103477. Data: Zenodo https://doi.org/10.5281/zenodo.13635864, version 1.2.4, licensed under a Creative Commons Attribution 4.0 International License.
- Modified: Test fixture: the coastline features of plates 101 and 701 only, and the rotation lines of those plates and the plates they are fixed to; the static polygons that hold a fossil fixture point; a two-slice schedule (260 and 270 Ma) beside them.
- Files: paleo/merdith2021/coastlines.gpmlz, paleo/merdith2021/rotations.rot, paleo/merdith2021/schedule.json, paleo/merdith2021/static.gpmlz
- Citation: Merdith et al. (2021), Earth-Science Reviews 214, 103477, https://doi.org/10.1016/j.earscirev.2020.103477

## GPlates plate model of Müller et al. (2019), global coastlines and rotations

- Licence: CC BY 4.0 (CC-BY-4.0), https://creativecommons.org/licenses/by/4.0/
- Version: v3.0
- Retrieved: 2026-12-18
- Source: https://doi.org/10.5281/zenodo.11601026
- Attribution: Müller, R. D., Zahirovic, S., Williams, S. E., Cannon, J., Seton, M., Bower, D. J., Tetley, M. G., Heine, C., Le Breton, E., Liu, S., Russell, S. H. J., Yang, T., Leonard, J., & Gurnis, M. (2019). A global plate model including lithospheric deformation along major rifts and orogens since the Triassic. Tectonics, 38(6), 1884-1907. https://doi.org/10.1029/2018TC005462. Data: Zenodo https://doi.org/10.5281/zenodo.11601026, version 3.0, licensed under a Creative Commons Attribution 4.0 International License.
- Modified: Test fixture: the coastline features of plates 101 and 701 only, and the rotation lines of those plates and the plates they are fixed to; the static polygons that hold a fossil fixture point; a three-slice schedule (0, 5 and 10 Ma) beside them.
- Files: 5 files under paleo/
- Citation: Müller et al. (2019), Tectonics 38(6), 1884-1907, https://doi.org/10.1029/2018TC005462

## Macrostrat geologic time scale intervals (international eons, eras, periods, epochs, ages)

- Licence: CC BY 4.0 (CC-BY-4.0), https://creativecommons.org/licenses/by/4.0/
- Version: defs/intervals API, retrieved 2026-12-18
- Retrieved: 2026-12-18
- Source: https://macrostrat.org/api/v2/defs/intervals
- Attribution: Macrostrat (https://macrostrat.org), geologic time scale intervals, licensed under a Creative Commons Attribution 4.0 International License (the API reports "CC-BY 4.0").
- Files: 5 files under geologic/

## Natural Earth 1:50m physical vectors (land, lakes, rivers) and 1:110m admin-0 countries

- Licence: Public domain (LicenseRef-PublicDomain), https://www.naturalearthdata.com/about/terms-of-use/
- Version: v5.1.2
- Retrieved: 2026-12-10
- Source: https://github.com/nvkelso/natural-earth-vector/tree/v5.1.2/geojson
- Attribution: Made with Natural Earth. Free vector and raster map data @ naturalearthdata.com.
- Modified: Test fixture: all features and columns; geometry simplified to 0.01 degrees (topology preserved) and rounded to 4 decimals; zipped, one feature per line.
- Files: naturalearth/ne_50m_land.geojson.zip, naturalearth/ne_50m_lakes.geojson.zip, naturalearth/ne_50m_rivers_lake_centerlines.geojson.zip, naturalearth/ne_110m_admin_0_countries.geojson.zip

## NCEI/WDS Global Significant Earthquake Database

- Licence: Public domain (LicenseRef-PublicDomain), https://www.ncei.noaa.gov/sites/default/files/2023-12/NCEI%20PD-10-2-02%20-%20Open%20Data%20Policy%20Signed.pdf
- Version: HazEL API v1, retrieved 2026-12-11
- Retrieved: 2026-12-11
- Source: https://www.ncei.noaa.gov/products/natural-hazards/tsunamis-earthquakes-volcanoes/earthquakes
- Attribution: NCEI/WDS Global Significant Earthquake Database, NOAA National Centers for Environmental Information. NOAA makes no warranty, expressed or implied, nor does the fact of distribution constitute such a warranty.
- Modified: Test fixture: the rows of every page with a year from 1400 to 1600, all fields; one row per line in id order; zipped.
- Files: noaa/earthquakes.jsonl.zip
- Citation: National Geophysical Data Center / World Data Service (NGDC/WDS): NCEI/WDS Global Significant Earthquake Database. NOAA National Centers for Environmental Information. doi:10.7289/V5TD9V7K (accessed 2026-12-11)

## Paleobiology Database, collections of fossil occurrences

- Licence: CC0 1.0 (CC0-1.0), https://creativecommons.org/publicdomain/zero/1.0/
- Version: data service 1.2, retrieved 2026-12-18
- Retrieved: 2026-12-18
- Source: https://paleobiodb.org/data1.2/colls/list.csv
- Attribution: The Paleobiology Database (https://paleobiodb.org), the list of collections with their place, age range and number of occurrences, released into the public domain (the data service states "Creative Commons CC0").
- Modified: Test fixture: 200 collections of the list, six columns, chosen so that each lies on plate 101 or 701 and falls in one of four stages, plus five dated before the Phanerozoic; the service's licence statement with the record count of this file. The first-appearance files (#247) keep the whole taxon list (phyla and classes, seven columns), the oldest occurrence of the taxa whose point falls in a fixture polygon and of a few that do not, and the licence statement.
- Files: 5 files under pbdb/

## Wikidata events, places and people, and labels and sitelinks of the Cliopatria items

- Licence: CC0 1.0 (CC0-1.0), https://creativecommons.org/publicdomain/zero/1.0/
- Version: query service and wbgetentities snapshot diorama-raw-2026-12-10
- Retrieved: 2026-12-10
- Source: https://www.wikidata.org/
- Attribution: Wikidata (https://www.wikidata.org/), dedicated to the public domain under CC0 1.0.
- Modified: Test fixture: the items of the fixture Cliopatria rows; labels cut to it, en, mul, fr, es, de, pt, ru, zh, ja, ar unless an item has none of them; re-batched 50 per file, one item per line. A sample of events dated 1400 to 1600 across the ten regions with their links, people, classes and entities; query rows grouped per item; zipped, one item per line. One recorded props=info reply for two merged QIDs, unchanged. The query answer for the extinction events (`wikidata/extinctions.json`, #247), unchanged.
- Also from: wikidata/first-revisions.json: first-revision timestamps of Wikipedia sitelinks, from each Wikipedia's MediaWiki API (action=query, prop=revisions), for the earliest-edition label fallback (design 3.10)
- Files: 16 files under wikidata/
