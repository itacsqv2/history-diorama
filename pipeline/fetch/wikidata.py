"""Wikidata labels and sitelinks for every QID in Cliopatria (design 3.10), CC0.

Requests go to `wbgetentities`, 50 sorted QIDs at a time, through `PoliteClient` (one at a time,
1 s apart, `maxlag=5`). The snapshot keeps every response body byte for byte.

Items with no label in the chain languages also get the first-revision timestamp of each of their
Wikipedia sitelinks, for the earliest-edition fallback of design 3.10. That costs one request per
sitelink, capped at `FALLBACK_LIMIT`; the refresh fails rather than silently truncate.
"""

import json
import re
from pathlib import Path
from urllib.parse import urlparse

from .http import FetchError, PoliteClient

API = "https://www.wikidata.org/w/api.php"
BATCH = 50
# Design 3.10: `it` and `en` always, then `mul` (Wikidata's multilingual label, which some items now
# carry instead of an `en` one), then the fixed chain.
LABEL_LANGUAGES = ("it", "en", "mul", "fr", "es", "de", "pt", "ru", "zh", "ja", "ar")
FALLBACK_LIMIT = 500
QID = re.compile(r"Q[1-9][0-9]*")


def qid_key(qid: str) -> tuple[int, str]:
    return (int(qid[1:]), qid)


def sorted_qids(qids) -> list[str]:
    """Unique QIDs in numeric order, so batches are the same on every refresh of the same input."""
    unique = set(qids)
    for q in unique:
        if not QID.fullmatch(q):
            raise ValueError(f"not a QID: {q!r}")
    return sorted(unique, key=qid_key)


def cliopatria_qids(collection: dict) -> list[str]:
    """Every QID in the `Wikidata` column of a Cliopatria collection, in numeric order."""
    found = set()
    for f in collection["features"]:
        value = f["properties"].get("Wikidata")
        if isinstance(value, str):
            found.update(QID.findall(value))
    return sorted_qids(found)


def batches(qids, size: int = BATCH) -> list[list[str]]:
    ordered = sorted_qids(qids)
    return [ordered[i:i + size] for i in range(0, len(ordered), size)]


def entity_params(ids: list[str], props: str = "labels|sitelinks") -> dict:
    return {
        "action": "wbgetentities", "ids": "|".join(ids), "props": props,
        "format": "json", "formatversion": "2", "maxlag": "5",
    }


def fetch_entities(qids, client: PoliteClient, props: str = "labels|sitelinks") -> list[tuple[list[str], bytes, dict]]:
    """One `(ids, raw body, parsed)` per batch, asking for `props`. Fails if a requested QID is absent from its response.

    A QID Wikidata does not know comes back as `{"id": ..., "missing": true}`: kept, not an error.
    A merged QID comes back under its own key with the target's data and a `redirects` note.
    """
    out = []
    for ids in batches(qids):
        body, data = client.get_json(API, entity_params(ids, props))
        entities = data.get("entities")
        if not isinstance(entities, dict):
            raise FetchError(f"wbgetentities answered without entities for {ids[0]}..{ids[-1]}")
        absent = [q for q in ids if q not in entities]
        if absent:
            raise FetchError(f"wbgetentities left out {', '.join(absent)}")
        out.append((ids, body, data))
    return out


def merged_entities(responses) -> dict[str, dict]:
    merged = {}
    for _, _, data in responses:
        merged.update(data["entities"])
    return merged


def sitelink_counts(raw: Path) -> dict[str, int]:
    """`{QID: number of sitelinks}` from the `wbgetentities-*.json` files under `raw/wikidata/` (the Cliopatria entities)."""
    counts: dict[str, int] = {}
    for path in sorted((raw / "wikidata").glob("wbgetentities-*.json")):
        for q, e in json.loads(path.read_text(encoding="utf-8")).get("entities", {}).items():
            if "missing" not in e:
                counts[q] = len(e.get("sitelinks") or {})
    return counts


def missing_qids(entities: dict[str, dict]) -> list[str]:
    return sorted((q for q, e in entities.items() if "missing" in e), key=qid_key)


def needs_fallback(entity: dict) -> bool:
    """True when the item exists and has no label in any chain language (design 3.10)."""
    if "missing" in entity:
        return False
    labels = entity.get("labels") or {}
    return not any(lang in labels for lang in LABEL_LANGUAGES)


def fetch_first_revisions(entities: dict[str, dict], client: PoliteClient,
                          limit: int = FALLBACK_LIMIT) -> tuple[list[tuple[list[str], bytes, dict]], dict]:
    """For each fallback item, the first-revision timestamp of every Wikipedia sitelink.

    Returns the raw `sitelinks/urls` responses and `{QID: {site: timestamp}}`. Sitelink URLs come
    from Wikidata, so no site-to-host table is guessed here.
    """
    fallback = sorted((q for q, e in entities.items() if needs_fallback(e)), key=qid_key)
    if not fallback:
        return [], {}
    url_responses = []
    targets: list[tuple[str, str, str, str]] = []  # (qid, site, title, api)
    for ids in batches(fallback):
        body, data = client.get_json(API, entity_params(ids, "sitelinks/urls"))
        url_responses.append((ids, body, data))
        for q in ids:
            for site, link in sorted((data["entities"][q].get("sitelinks") or {}).items()):
                host = urlparse(link.get("url", "")).hostname or ""
                if host.endswith(".wikipedia.org"):
                    targets.append((q, site, link["title"], f"https://{host}/w/api.php"))
    if len(targets) > limit:
        raise FetchError(f"{len(fallback)} items need the earliest-edition fallback, which takes {len(targets)} "
                         f"lookups; the limit is {limit}")
    revisions: dict[str, dict[str, str]] = {}
    for q, site, title, api in targets:
        _, data = client.get_json(api, {
            "action": "query", "prop": "revisions", "titles": title, "rvlimit": "1", "rvdir": "newer",
            "rvprop": "timestamp", "format": "json", "formatversion": "2", "maxlag": "5",
        })
        pages = data.get("query", {}).get("pages", [])
        revs = pages[0].get("revisions") if pages else None
        if revs:
            revisions.setdefault(q, {})[site] = revs[0]["timestamp"]
    return url_responses, revisions
