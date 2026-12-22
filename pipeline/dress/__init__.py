"""The clothing, textile and jewellery harvest of the open museum collections (issue #280, design "How they dressed").

Reads the Met's open-access CSV and the Cleveland Museum of Art's open-access API, keeps the objects whose own record
says CC0 or public domain, places each one in a region and era cell, tags its certainty, and writes one JSON shard per
cell plus 240 px and 960 px WebP images. `python -m pipeline.dress.harvest --help` lists the options.
"""
