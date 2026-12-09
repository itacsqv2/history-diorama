"""Spike: one label point per polity row, on its largest part, so a name is drawn once
instead of once per tile fragment or island.

Usage: python -I build_polity_labels.py <cliopatria.geojson> <out.geojson>
"""
import json, sys
import numpy as np
import shapely
from pyogrio.raw import read

src, out = sys.argv[1], sys.argv[2]
meta, _, geom, fields = read(src)
cols = dict(zip(meta["fields"], fields))
g = shapely.make_valid(shapely.from_wkb(geom))

features = []
for i, geo in enumerate(g):
    name = str(cols["Name"][i])
    parts = [p for p in shapely.get_parts(geo) if p.geom_type == "Polygon"]
    if not parts:
        continue
    biggest = max(parts, key=lambda p: p.area)
    pt = shapely.point_on_surface(biggest)
    total_area = float(sum(p.area for p in parts))
    features.append({
        "type": "Feature",
        "geometry": {"type": "Point", "coordinates": [round(pt.x, 3), round(pt.y, 3)]},
        "properties": {
            "n": name,
            "f": int(cols["FromYear"][i]),
            "t": int(cols["ToYear"][i]) + 1,
            "agg": 1 if name.startswith("(") else 0,
            "a": round(total_area, 2),  # square degrees: label priority and size only
        },
    })

with open(out, "w", encoding="utf-8") as fh:
    json.dump({"type": "FeatureCollection", "features": features}, fh, ensure_ascii=False, separators=(",", ":"))
print(f"{len(features)} label points")
