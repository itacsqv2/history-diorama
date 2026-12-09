"""Spike: local-detail extraction for one bounding box (places, buildings, works founded or made
in a year range, any precision down to century). Shows that local detail can come from the same
CC0 source at a lower relevance threshold than the global set.

Usage: python -I fetch_local.py <out.json> <west> <south> <east> <north> <from_year> <to_year> [min_sitelinks]
"""
import json, sys, time
sys.path.insert(0, __import__("os").path.dirname(__file__))
from fetch_wikidata import run, year_iso  # noqa: E402

Q = """
SELECT ?item ?itemLabel ?itemDescription ?date ?prec ?coord ?class ?classLabel ?links WHERE {
  SERVICE wikibase:box {
    ?item wdt:P625 ?coord .
    bd:serviceParam wikibase:cornerSouthWest "Point(%(w)s %(s)s)"^^geo:wktLiteral .
    bd:serviceParam wikibase:cornerNorthEast "Point(%(e)s %(n)s)"^^geo:wktLiteral .
  }
  { ?item p:P571/psv:P571 ?dv . } UNION { ?item p:P585/psv:P585 ?dv . }
  UNION { ?item p:P580/psv:P580 ?dv . } UNION { ?item p:P1619/psv:P1619 ?dv . }
  ?dv wikibase:timeValue ?date ; wikibase:timePrecision ?prec .
  FILTER(?date >= "%(a)s"^^xsd:dateTime && ?date < "%(b)s"^^xsd:dateTime)
  FILTER(?prec >= 7)
  ?item wdt:P31 ?class .
  ?item wikibase:sitelinks ?links .
  FILTER(?links >= %(minlinks)s)
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en,it". }
}
"""

out, w, s, e, n, a, b = sys.argv[1:8]
minlinks = sys.argv[8] if len(sys.argv) > 8 else "2"
res = run(Q % {"w": w, "s": s, "e": e, "n": n, "a": year_iso(int(a)), "b": year_iso(int(b)), "minlinks": minlinks})
if res is None:
    sys.exit("query failed")
with open(out, "w", encoding="utf-8") as fh:
    json.dump(res, fh)
print(f"{len(res['results']['bindings'])} rows")
time.sleep(1)
