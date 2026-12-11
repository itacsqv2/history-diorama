"""The redirect map, `redirects.json` (issue #53, PR 3; design 3.3, 3.5; AC-21; #48 `Redirect`).

The map sends a merged Wikidata ID to the ID that replaced it, so old links keep working. Its source is
not built yet (#69's redirect source, plan decision 4). That source will store the `wbgetentities`
replies for IDs a previous build published and the new snapshot lacks, as response bodies under
`wikidata/redirects/*.json` in the snapshot. A merged QID comes back under its own key with a
`redirects: {from, to}` note (`pipeline/fetch/wikidata.py`). This writer reads those notes. Without the
folder it writes an empty map, so `redirects.json` always exists. AC-21's redirect data stays open
until #69 lands.

Records are `{from, to}` with `wd:` IDs, in `from` order, each pair once. The writer fails, with counts
and never an ID, when the map breaks a rule the validators check: a source listed twice with different
targets, an ID redirected to itself, or a target that is also a source.
"""

import json
from collections import Counter
from pathlib import Path

from pipeline import canonical
from pipeline.events.records import id_key
from pipeline.schema import validate_document, wd_id

PATH = "redirects.json"
# The path #69's redirect source must write its replies to, under the snapshot root (design 3.5).
SOURCE = Path("wikidata") / "redirects"


class RedirectError(Exception):
    pass


def read_replies(raw: Path) -> list[dict]:
    """`{from, to}` for every redirect note in the stored replies under `raw`, or [] without the folder."""
    folder = raw / SOURCE
    if not folder.is_dir():
        return []
    out, bad = [], 0
    for path in sorted(folder.glob("*.json")):
        entities = json.loads(path.read_text(encoding="utf-8")).get("entities") or {}
        for key in sorted(entities):
            note = entities[key].get("redirects") if isinstance(entities[key], dict) else None
            if not note:
                continue
            try:
                out.append({"from": wd_id(note["from"]), "to": wd_id(note["to"])})
            except (KeyError, TypeError, ValueError):
                bad += 1
    if bad:
        raise RedirectError(f"{SOURCE.as_posix()}: {bad} redirect notes lack a from or to QID")
    return out


def document(redirects: list[dict]) -> dict:
    """The `Redirect` envelope: each pair once, in `from` then `to` order. Fails on any validator error,
    naming the counts per error kind only (decision B6)."""
    pairs = sorted({(r["from"], r["to"]) for r in redirects}, key=lambda p: (id_key(p[0]), id_key(p[1])))
    doc = {"schemaVersion": 1, "kind": "Redirect", "records": [{"from": a, "to": b} for a, b in pairs]}
    errors = validate_document(doc)
    if errors:
        kinds = ", ".join(f"{k} {n}" for k, n in sorted(Counter(e["kind"] for e in errors).items()))
        raise RedirectError(f"{PATH} breaks the redirect rules: {kinds}")
    return doc


def publish(raw: Path, out: Path) -> int:
    """Writes `out/redirects.json` from the replies under `raw`. Returns the number of redirects."""
    doc = document(read_replies(raw))
    canonical.write(out / PATH, doc)
    return len(doc["records"])
