"""Spike: extract dated, geolocated Wikidata items for a year range, in decade chunks.

Usage: python -I fetch_wikidata.py <out_dir> <from_year> <to_year>

Build-time only. Writes one raw JSON per query and chunk; normalization happens in
normalize_events.py. Wikidata is CC0. Sends a generic User-Agent, no personal data.
"""
import json, os, sys, time, urllib.parse, urllib.request

ENDPOINT = "https://query.wikidata.org/sparql"
UA = "DioramaSpike/0.1 (build-time research; generic client)"

# Items with a point-in-time or start date in [A, B) and their own coordinates or a located place.
Q_EVENTS = """
SELECT ?item ?itemLabel ?itemDescription ?date ?prec ?coord ?class ?classLabel ?links WHERE {
  { ?item p:P585/psv:P585 ?dv . } UNION { ?item p:P580/psv:P580 ?dv . }
  ?dv wikibase:timeValue ?date ; wikibase:timePrecision ?prec .
  FILTER(?date >= "%(a)s"^^xsd:dateTime && ?date < "%(b)s"^^xsd:dateTime)
  { ?item wdt:P625 ?coord . } UNION { ?item wdt:P276 ?loc . ?loc wdt:P625 ?coord . }
  ?item wdt:P31 ?class .
  FILTER(?class NOT IN (wd:Q3887, wd:Q5, wd:Q13406463))
  ?item wikibase:sitelinks ?links .
  FILTER(?links >= 2)
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en,it,es,fr,de,zh,ar,ja,ru,pt". }
}
"""

# Founded or created things (buildings, works, institutions, cities) with coordinates.
Q_INCEPTION = """
SELECT ?item ?itemLabel ?itemDescription ?date ?prec ?coord ?class ?classLabel ?links WHERE {
  ?item p:P571/psv:P571 ?dv .
  ?dv wikibase:timeValue ?date ; wikibase:timePrecision ?prec .
  FILTER(?date >= "%(a)s"^^xsd:dateTime && ?date < "%(b)s"^^xsd:dateTime)
  FILTER(?prec >= 9)
  ?item wdt:P625 ?coord .
  ?item wdt:P31 ?class .
  ?item wikibase:sitelinks ?links .
  FILTER(?links >= 4)
  SERVICE wikibase:label { bd:serviceParam wikibase:language "en,it,es,fr,de,zh,ar,ja,ru,pt". }
}
"""


def run(query, retries=4):
    data = urllib.parse.urlencode({"query": query, "format": "json"}).encode()
    for attempt in range(retries):
        try:
            req = urllib.request.Request(ENDPOINT, data=data, headers={
                "User-Agent": UA, "Accept": "application/sparql-results+json"})
            with urllib.request.urlopen(req, timeout=90) as r:
                return json.load(r)
        except Exception as e:  # timeouts, 429, 5xx
            wait = 5 * (attempt + 1)
            print(f"  retry {attempt + 1} after {type(e).__name__}: {e}; sleep {wait}s", flush=True)
            time.sleep(wait)
    return None


def year_iso(y):
    return f"{y:04d}-01-01T00:00:00Z" if y >= 0 else f"-{abs(y):04d}-01-01T00:00:00Z"


def main():
    out, a, b = sys.argv[1], int(sys.argv[2]), int(sys.argv[3])
    os.makedirs(out, exist_ok=True)
    for name, q, step in (("events", Q_EVENTS, 10), ("inception", Q_INCEPTION, 5)):
        for y in range(a, b, step):
            path = os.path.join(out, f"{name}_{y}.json")
            if os.path.exists(path):
                continue
            res = run(q % {"a": year_iso(y), "b": year_iso(y + step)})
            if res is None:
                print(f"FAILED {name} {y}", flush=True)
                continue
            n = len(res["results"]["bindings"])
            with open(path, "w", encoding="utf-8") as fh:
                json.dump(res, fh)
            print(f"{name} {y}-{y + step}: {n} rows", flush=True)
            time.sleep(1.5)


if __name__ == "__main__":
    main()
