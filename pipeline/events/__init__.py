"""The Wikidata event build stage (issue #50, design 3.5).

It reads the snapshot's Wikidata stores and writes validated events, places, people and relationships
to `data/stage/wikidata/`, never to `app/public/data`. Each stage is a pure function over the previous
stage's output:

1. `read`: the item and link rows, grouped per item, and the class rows.
2. `dates`: one date per property and one coordinate per item, with the alternatives they replaced.
3. `classify`: domain and place type from `domain_rules.json` and `place_rules.json`; Cliopatria entities.
4. `labels`: the label cut of design 3.10 on every title, description and name map.
5. `links`: decision B6 on the link values; `personIds`, `entityIds`, person records and relationships.
6. `records`: the records and their IDs, `placeId`, `relatedIds`, and the dropped records.
6a. `noaa` and `dedupe` (#52): the NOAA NCEI earthquake rows of the same raw folder become events, and
    each one that matches a Wikidata earthquake merges into it (design 3.5 stage 3).
6b. `region` and `relevance`: each event's macro-region, relevance score and `minZoom` (#51).
7. `validate`: the schemas and AC-21's unique IDs.
8. `stage` and `report`: the envelopes and `report.json`. `pipeline/build.py` calls `stage.run`.
"""
