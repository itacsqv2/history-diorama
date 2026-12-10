"""The Wikidata event build stage (issue #50, design 3.5).

It reads the snapshot's Wikidata stores and will write validated events, places, people and
relationships to `data/stage/wikidata/`, never to `app/public/data`. Each stage is a pure function over
the previous stage's output:

1. `read`: the item and link rows, grouped per item.
2. `dates`: one date per property and one coordinate per item, with the alternatives they replaced.
4. `labels`: the label cut of design 3.10 on every title, description and name map.
5. `links`: decision B6 on the link values; `personIds`, `entityIds`, person records and relationships.

Classification (stage 3), records, validation and the report arrive with PR 3 of #50.
"""
