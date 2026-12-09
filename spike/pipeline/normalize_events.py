"""Spike: normalize raw Wikidata SPARQL results and NOAA earthquakes into one event file.

Usage: python -I normalize_events.py <wikidata_dir> <noaa_dir> <out.json> <report.json>

Rules (deterministic, no LLM):
- One record per stable ID (wd:Q..., noaa-eq:...). Wikidata rows repeat per class; classes are merged.
- Interval from Wikidata precision. Century and millennium values use the ordinal bucket, because
  Wikidata writes "15th century" as either 1401 or 1500: both map to [1401, 1501).
- Domain from class labels by keyword rules (first match wins). Unknown classes are dropped from the
  map, and counted in the report, rather than guessed.
- Region from coordinates by coarse lon/lat boxes (spike only; production uses region polygons).
- Relevance (spike placeholder): Wikidata language breadth, log-scaled, with English not counted
  separately; NOAA by deaths and magnitude. The production multi-signal score is in the design.
"""
import glob, json, math, os, re, sys
from collections import Counter, defaultdict

wd_dir, noaa_dir, out_path, report_path = sys.argv[1:5]

DOMAIN_RULES = [
    ("conflict", r"\b(battle|siege|war|massacre|rebellion|revolt|uprising|raid|invasion|conquest|military campaign|naval|sack)\b"),
    ("exploration", r"\b(expedition|voyage|exploration|landfall)\b"),
    ("environment", r"\b(earthquake|eruption|flood|tsunami|famine|epidemic|plague|eclipse|comet|storm|drought)\b"),
    ("religion", r"\b(church|cathedral|basilica|chapel|monastery|abbey|convent|mosque|temple|shrine|synagogue|council|religious|pilgrimage|diocese|parish)\b"),
    ("art", r"\b(painting|fresco|sculpture|statue|altarpiece|artwork|work of art|mural|manuscript|tapestry|literary work|poem|book|musical)\b"),
    ("science", r"\b(university|observatory|library|academy|college|school|printing|scientific|hospital)\b"),
    ("architecture", r"\b(palace|castle|fort|fortress|bridge|tower|villa|building|city wall|gate|square|garden|canal|aqueduct|mausoleum|tomb)\b"),
    ("politics", r"\b(treaty|coronation|election|conclave|peace|alliance|declaration|state|kingdom|duchy|republic|dynasty|sultanate|empire|parliament|diet|assembly)\b"),
    ("economy", r"\b(market|bank|company|trade|guild|mint|port|fair)\b"),
    ("society", r"\b(city|town|village|settlement|human settlement|festival|riot|fire)\b"),
]


def domain_of(labels):
    text = " | ".join(sorted(labels)).lower()
    for dom, rx in DOMAIN_RULES:
        if re.search(rx, text):
            return dom
    return None


def region_of(lon, lat):
    if lon < -30:
        return "Americas"
    if lat < -10 and lon > 110:
        return "Oceania"
    if lon > 140 and lat < 0:
        return "Oceania"
    if lat < 37 and -20 <= lon <= 52 and not (lon > 33 and lat > 12):
        return "Africa" if not (lon > 25 and lat > 30) else "West Asia"
    if lat >= 36 and lon < 40 and not (lon > 26 and lat < 42):
        return "Europe"
    if lon < 40 or (lon < 63 and lat < 42):
        return "West Asia" if lat < 47 else "Europe"
    if lat >= 35 and lon < 90:
        return "Central Asia"
    if lon < 92 and lat < 35:
        return "South Asia"
    if lat < 23 and lon >= 92:
        return "Southeast Asia"
    return "East Asia"


def interval(date, prec):
    m = re.match(r"^([+-]?\d+)-(\d\d)-(\d\d)", date)
    y, mo, d = int(m.group(1)), int(m.group(2)), int(m.group(3))
    if prec >= 11:
        s = y + (max(mo, 1) - 1) / 12 + (max(d, 1) - 1) / 365.25
        return s, s + 1 / 365.25, "day"
    if prec == 10:
        s = y + (max(mo, 1) - 1) / 12
        return s, s + 1 / 12, "month"
    if prec == 9:
        return y, y + 1, "year"
    if prec == 8:
        s = math.floor(y / 10) * 10
        return s, s + 10, "decade"
    if prec == 7:
        c = math.ceil(y / 100) if y > 0 else math.floor(y / 100)
        s = (c - 1) * 100 + 1
        return s, s + 100, "century"
    if prec == 6:
        k = math.ceil(y / 1000) if y > 0 else math.floor(y / 1000)
        s = (k - 1) * 1000 + 1
        return s, s + 1000, "millennium"
    return None


def parse_point(wkt):
    m = re.match(r"Point\(([-\d.eE]+) ([-\d.eE]+)\)", wkt)
    return (float(m.group(1)), float(m.group(2))) if m else None


records = {}
origin = {}  # qid -> 'events' | 'inception' | 'local'
classes = defaultdict(set)
dropped = Counter()
for path in sorted(glob.glob(os.path.join(wd_dir, "*.json"))):
    for r in json.load(open(path, encoding="utf-8"))["results"]["bindings"]:
        qid = r["item"]["value"].rsplit("/", 1)[1]
        cls = r.get("classLabel", {}).get("value", "")
        classes[qid].add(cls)
        if qid in records:
            continue
        pt = parse_point(r["coord"]["value"])
        if not pt:
            dropped["no coordinates on Earth"] += 1
            continue
        iv = interval(r["date"]["value"], int(r["prec"]["value"]))
        if not iv:
            dropped["precision coarser than millennium"] += 1
            continue
        label = r["itemLabel"]["value"]
        if re.fullmatch(r"Q\d+", label):
            dropped["no label"] += 1
            continue
        origin[qid] = os.path.basename(path).split("_")[0]
        records[qid] = {
            "id": f"wd:{qid}",
            "title": label,
            "description": r.get("itemDescription", {}).get("value"),
            "interval": {"start": iv[0], "end": iv[1]},
            "precision": iv[2],
            "lon": round(pt[0], 5),
            "lat": round(pt[1], 5),
            "links": int(r["links"]["value"]),
            "sources": [{"label": "Wikidata", "url": f"https://www.wikidata.org/wiki/{qid}"}],
        }

events = []
for qid, rec in records.items():
    dom = domain_of(classes[qid])
    if not dom:
        dropped["unclassified class"] += 1
        continue
    rec["domain"] = dom
    rec["classes"] = sorted(c for c in classes[qid] if c)[:4]
    rec["region"] = region_of(rec["lon"], rec["lat"])
    rel = min(1.0, math.log1p(rec.pop("links")) / math.log1p(150))
    if origin[qid] in ("inception", "local"):
        # A creation date is an event only when said so: name what happened.
        verb = {"society": "founded or first recorded", "art": "created", "architecture": "built",
                "religion": "built or founded", "science": "founded", "economy": "founded",
                "politics": "established"}.get(dom)
        if verb:
            rec["title"] = f"{rec['title']} {verb}"
        if dom == "society":
            rel *= 0.5  # first mentions of towns are weak evidence of world-level significance
    rec["relevance"] = round(rel, 3)
    events.append(rec)

for path in sorted(glob.glob(os.path.join(noaa_dir, "*.json"))):
    for q in json.load(open(path, encoding="utf-8")).get("items", []):
        if q.get("latitude") is None or q.get("longitude") is None:
            dropped["noaa no coordinates"] += 1
            continue
        y, mo, d = q["year"], q.get("month"), q.get("day")
        if mo and d:
            s, e, p = y + (mo - 1) / 12 + (d - 1) / 365.25, None, "day"
            e = s + 1 / 365.25
        elif mo:
            s, e, p = y + (mo - 1) / 12, y + mo / 12, "month"
        else:
            s, e, p = y, y + 1, "year"
        deaths = q.get("deaths") or q.get("deathsAmountOrder") or 0
        mag = q.get("eqMagnitude") or 0
        rel = min(1.0, 0.15 + math.log10(1 + deaths) / 6 + max(0, mag - 6) / 10)
        place = (q.get("locationName") or "").title().replace(":  ", ": ")
        events.append({
            "id": f"noaa-eq:{q['id']}",
            "title": f"Earthquake, {place}" if place else "Earthquake",
            "description": " · ".join(x for x in [
                f"magnitude {mag}" if mag else "", f"{q['deaths']} deaths recorded" if q.get("deaths") else ""] if x) or None,
            "interval": {"start": s, "end": e},
            "precision": p,
            "lon": q["longitude"], "lat": q["latitude"],
            "domain": "environment",
            "classes": ["earthquake"],
            "region": region_of(q["longitude"], q["latitude"]),
            "relevance": round(rel, 3),
            "sources": [{"label": "NOAA NCEI Significant Earthquake Database",
                         "url": f"https://www.ngdc.noaa.gov/hazel/view/hazards/earthquake/event-more-info/{q['id']}"}],
        })

events.sort(key=lambda e: e["interval"]["start"])
with open(out_path, "w", encoding="utf-8") as fh:
    json.dump(events, fh, ensure_ascii=False, separators=(",", ":"))

report = {
    "events": len(events),
    "by_region": Counter(e["region"] for e in events).most_common(),
    "by_domain": Counter(e["domain"] for e in events).most_common(),
    "by_precision": Counter(e["precision"] for e in events).most_common(),
    "dropped": dropped.most_common(),
    "top_unclassified_classes": Counter(
        c for q, cs in classes.items() if q in records and not domain_of(cs) for c in cs).most_common(25),
}
with open(report_path, "w", encoding="utf-8") as fh:
    json.dump(report, fh, indent=1, ensure_ascii=False)
print(json.dumps({k: report[k] for k in ("events", "by_region", "by_domain", "dropped")}, ensure_ascii=False))
