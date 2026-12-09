"""Spike: build a time-filterable polity PMTiles archive from Cliopatria (Seshat).

Usage: python -I build_polities.py <cliopatria.geojson> <out.pmtiles> [maxzoom] [from_year to_year]

With a year range, only rows valid in [from, to) are written: an era partition.

Each feature keeps its validity as a half-open interval of astronomical years:
  f = FromYear, t = ToYear + 1   (Cliopatria ToYear is inclusive)
so the client shows a polity at year y when f <= y < t.
Aggregate rows whose Name is parenthesized, e.g. "(Holy Roman Empire)",
overlap their members by design; they get agg=1 and are drawn as outlines only.
"""
import sys, os, time, zlib
import numpy as np
import shapely
from pyogrio.raw import read, write

src, out = sys.argv[1], sys.argv[2]
maxzoom = sys.argv[3] if len(sys.argv) > 3 else "7"

t0 = time.time()
meta, _, geom, fields = read(src)
cols = dict(zip(meta["fields"], fields))
g = shapely.from_wkb(geom)
g = shapely.make_valid(g)

names = cols["Name"].astype(str)
fy = cols["FromYear"].astype(np.int32)
ty = cols["ToYear"].astype(np.int32) + 1
wd = np.array(["" if v is None else str(v) for v in cols["Wikidata"]])
agg = np.array([1 if n.startswith("(") else 0 for n in names], dtype=np.int32)
# Stable colour slot from the polity identity, so a polity keeps its colour across years.
key = [w if w else n for w, n in zip(wd, names)]
col = np.array([zlib.crc32(k.encode("utf-8")) % 10 for k in key], dtype=np.int32)

if os.path.exists(out):
    os.remove(out)
ids = np.arange(len(g), dtype=np.int32)
sel = np.ones(len(g), bool)
if len(sys.argv) > 5:
    a, b = int(sys.argv[4]), int(sys.argv[5])
    sel = (fy < b) & (ty > a)
write(out, shapely.to_wkb(g[sel]), [ids[sel], names[sel], fy[sel], ty[sel], wd[sel], agg[sel], col[sel]], ["id", "n", "f", "t", "w", "agg", "c"],
      driver="PMTiles", geometry_type="MultiPolygon", crs="EPSG:4326", encoding="UTF-8",
      dataset_options={"MINZOOM": "0", "MAXZOOM": maxzoom, "NAME": "polities"})
print(f"{out}: {os.path.getsize(out)/1e6:.2f} MB, {int(sel.sum())} features, "
      f"years {fy.min()}..{ty.max()-1}, {time.time()-t0:.0f}s")

# Change years: the only years at which the polity layer can differ.
changes = sorted(set(fy.tolist()) | set(ty.tolist()))
import json
with open(os.path.splitext(out)[0] + ".changes.json", "w") as fh:
    json.dump(changes, fh)
print(f"{len(changes)} change years")

