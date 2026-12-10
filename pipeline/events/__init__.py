"""The Wikidata event build stage (issue #50, design 3.5).

It reads the snapshot's Wikidata stores and will write validated events, places, people and
relationships to `data/stage/wikidata/`, never to `app/public/data`. Each stage is a pure function over
the previous stage's output:

1. `read`: the item and link rows, grouped per item.
2. `dates`: one date per property and one coordinate per item, with the alternatives they replaced.

Labels, links, classification, records, validation and the report arrive with the next PRs of #50.
"""
