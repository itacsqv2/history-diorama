# M0 feasibility spike

A throwaway prototype that tested whether the DIORAMA core interaction works on real data in a real browser. Its code is a starting point, not the product. Findings feed `docs/diorama/design.md`.

## What it proves

- Real Cliopatria polities (13,246 rows, 3400 BCE to 2024) render on a MapLibre globe and change with the selected year.
- The map and the timeline zoom independently (21 Vitest tests, Playwright journey).
- 12,390 real events for 1400 to 1600 (Wikidata, CC0; NOAA earthquakes) appear with progressive disclosure, a density limit, and a region-balanced "Meanwhile" list.
- The primary journey (1500, Europe, Italy, Milan, Santa Maria delle Grazie, 1450 to 1550) passes on desktop, mobile and real-GPU profiles, with screenshots.
- Deep time: no map before Earth exists; a 200 Ma reconstructed coastline from GPlates.
- Cost of a border change, measured four ways (design section 3.6).

## Rebuild the data

Generated data is not committed. You need Python 3.14 with `pyogrio` and `shapely` (wheels include GDAL), Node 24 or newer, and about 1 GB of disk.

```
# 1. Sources (into a folder outside the repo)
#    Cliopatria v0.2.2: https://github.com/Seshat-Global-History-Databank/cliopatria (unzip cliopatria.geojson)
#    Natural Earth 50m land, lakes, rivers, graticules: https://github.com/nvkelso/natural-earth-vector/tree/master/geojson -> app/public/data/
#    Noto Sans glyphs (OFL): https://github.com/protomaps/basemaps-assets/tree/main/fonts -> app/public/fonts/
#    GPlates 200 Ma coastlines (Müller 2019): https://gws.gplates.org/reconstruct/coastlines/?time=200&model=MULLER2019 -> app/public/data/paleo/coastlines_200Ma.geojson

# 2. Polities
python -I pipeline/build_polities.py <cliopatria.geojson> app/public/tiles/polities.pmtiles 7
python -I pipeline/build_polities.py <cliopatria.geojson> <tmp>/polities-1400-1600.pmtiles 7 1400 1600   # era partition for the benchmark; copy into app/public/tiles/
python -I pipeline/build_polity_labels.py <cliopatria.geojson> app/public/tiles/polity-labels.geojson

# 3. Events (build time only; Wikidata query service, chunked with retries)
python -I pipeline/fetch_wikidata.py <raw>/wikidata 1400 1600
python -I pipeline/fetch_local.py <raw>/wikidata/local_milan.json 8.9 45.3 9.4 45.65 1400 1600 1
python -I pipeline/fetch_local.py <raw>/wikidata/local_italy.json 6.5 36.5 18.6 47.1 1400 1600 4
#   NOAA: https://www.ngdc.noaa.gov/hazel/hazard-service/api/v1/earthquakes?minYear=1400&maxYear=1600&page=N -> <raw>/noaa/eq_N.json
python -I pipeline/normalize_events.py <raw>/wikidata <raw>/noaa app/public/data/events-1400-1600.json pipeline/events-report.json
```

## Run

```
cd app
npm install
npx vitest run         # engine tests
npx playwright test    # journey, deep time, scrubbing benchmark (builds and serves on :4173)
npm run dev            # explore by hand
```

Query switches for the benchmark: `?bench=1` (no fades), `?nolabels=1`, `?tiles=polities-1400-1600`.

## Known limits

- The spike's relevance score is language breadth only, with town foundings down-weighted. It is a stand-in for the multi-signal score in the design.
- The domain classifier is keyword rules on Wikidata class labels; 2,449 items had unclassified classes and were dropped (see `events-report.json`).
- Region assignment uses coarse longitude and latitude boxes.
- The polity colour is a hash, so neighbours can share a colour.
- There is no city-scale basemap.
- Known date bugs, fixed by design 3.2 in the product: day fractions use month/12 + day/365.25, so some days display one off; the engine buckets centuries as [1400, 1500) while the pipeline uses [1401, 1501); deep-time Wikidata precisions map to spans that are too fine.

## Lint exceptions

`react/only-export-components` is off in `app/.oxlintrc.json`. MapView, Timeline and Panels export small helpers next to their component. The rule protects dev hot reload only, not behaviour. The product moves those helpers into their own modules.
