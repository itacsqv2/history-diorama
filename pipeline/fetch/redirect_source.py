"""The redirect source (issue #69; design 3.5): which QIDs of the previous snapshot Wikidata merged.

A refresh asks `wbgetentities` with `props=info` about every QID that may have been published from the
previous snapshot and that the new snapshot no longer holds as a record. A merged QID comes back under
its own key with a `redirects: {from, to}` note; `pipeline/publish/redirects.py` turns the notes into
`redirects.json`.

**The asked set** is `P - C - barred`:

- `P`, the record QIDs of the previous snapshot: its Cliopatria QIDs, its kept event items (the
  threshold, the AC items and the region floor, as the build reads them), the P276 places their
  coordinates came through, its people with a P570 that counts, and the `from` keys of its own stored
  redirect replies, so an old merge is asked again and carries forward;
- `C`, the same record QIDs of the new snapshot, over every stored item, not only the kept ones, so an
  item that merely fell below the threshold is not asked about;
- `barred`, the new snapshot's link values that may not be fetched (decision B6, `events.scan_claims`).

Link values are never in `P` or `C`. The previous lock is the one the refresh is about to replace. Its
archive comes through `snapshot.fetch`, checked by its sha256, as `--carry-from` does, and only the
members this step reads are extracted, each checked against that lock. Without a previous lock the step
is skipped.

**Requests.** 50 sorted QIDs per request, through the refresh's `PoliteClient` and inside its API cap.
Before the first request the step checks `ASK_CAP` (10,000 QIDs, 200 requests) and the API requests
left; over either it fails. It never truncates the asked set. Errors and log lines give counts, never a
QID of the asked set. `--resume` keeps the replies an earlier run of the same asked set stored.

**Storage.** Each reply body goes byte for byte to `wikidata/redirects/wbgetentities-NNN.json`, and the
counts to `wikidata/redirects-manifest.json`, outside that folder. The refresh locks them under
`src:wikidata` without a `url`, so the asked QIDs never appear in the committed lock. `props=info` returns
page metadata only (`INFO_KEYS`); `check_people` fails an archive whose replies hold any other key.
"""

import hashlib
import json
import re
from pathlib import Path

from pipeline import atomic, canonical

from . import archive, events, regions, snapshot, sparql, wikidata
from .http import FetchError, PoliteClient, RequestCap
from .sources import CLIOPATRIA_FILE, find_file, locked_files, natural_earth_file, read_geojson, read_lock

ASK_CAP = 10_000
FOLDER = "wikidata/redirects"
MANIFEST_FILE = "wikidata/redirects-manifest.json"
PROPS = "info"
# What a `props=info` reply may hold (decision B6 allowlist, plan Q2): page metadata, the merge note, and
# `missing` for a QID Wikidata does not know. Anything else fails `check_people`.
TOP_KEYS = frozenset({"entities", "success"})
INFO_KEYS = frozenset({"pageid", "ns", "title", "lastrevid", "modified", "type", "id", "redirects", "missing"})
NOTE_KEYS = frozenset({"from", "to"})
# The previous snapshot's members this step reads.
_EVENT_STORE = re.compile(rf"{re.escape(events.EVENTS_DIR)}/(items|people(-v\d+)?)-\d{{4}}\.jsonl")
_REPLY = re.compile(rf"{re.escape(FOLDER)}/[^/]+\.json")


def reply_path(i: int) -> str:
    return f"{FOLDER}/wbgetentities-{i:03d}.json"


def redact(text: str) -> str:
    """The text with every QID replaced, so an error about the asked set names none (plan condition 1)."""
    return wikidata.QID.sub("<QID>", text)


def store_paths(raw: Path, name: str) -> list[Path]:
    pattern = re.compile(rf"{re.escape(name)}-\d{{4}}\.jsonl")
    folder = raw / events.EVENTS_DIR
    return sorted(p for p in folder.glob(f"{name}-*.jsonl") if pattern.fullmatch(p.name))


def reply_keys_of(path: Path) -> set[str]:
    """The keys of one stored reply whose entity carries a redirect note: the merged QIDs."""
    entities = json.loads(path.read_text(encoding="utf-8")).get("entities") or {}
    return {k for k, e in entities.items() if isinstance(e, dict) and e.get("redirects")}


def reply_keys(raw: Path) -> set[str]:
    """The merged QIDs of every stored reply under `raw`."""
    return set().union(*(reply_keys_of(p) for p in sorted((raw / FOLDER).glob("*.json"))))


def record_qids(raw: Path, *, kept_only: bool) -> set[str]:
    """The record QIDs of a snapshot folder: Cliopatria, event items and their P276 places, and people with
    a P570 that counts. `kept_only` reads the kept items as the build does; else every stored item."""
    qids = set(wikidata.cliopatria_qids(read_geojson(find_file(raw, CLIOPATRIA_FILE))))
    manifest_path = raw / events.MANIFEST_FILE
    if not manifest_path.is_file():  # a snapshot from before the event fetch (#49)
        return qids
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    facts = events.item_facts(store_paths(raw, "items"))
    if kept_only:
        index = None
        if manifest.get("floor") is not None:
            index = regions.RegionIndex(read_geojson(find_file(raw, natural_earth_file(regions.ADMIN0_LAYER)))["features"])
        items, places, _ = events.select_items(facts, index)
    else:
        items = set(facts)
        places = set().union(*(f.places for f in facts.values())) if facts else set()
    people = sparql.group_rows(events.store_rows(store_paths(raw, manifest["peopleStore"]), "person"), "person")
    dead = {q for q, rows in people.items() if events.has_death_date(rows)}
    return qids | items | places | dead


def barred_qids(raw: Path) -> set[str]:
    """The new snapshot's link values that may not be fetched (decision B6), as the event fetch decided them."""
    manifest = json.loads((raw / events.MANIFEST_FILE).read_text(encoding="utf-8"))
    allowed = events.read_allowed(store_paths(raw, manifest["linkedHumansStore"]))
    unchecked = events.unchecked_links(manifest.get("skipped", []))
    return events.scan_claims(store_paths(raw, manifest["linksStore"]), "item", allowed, unchecked)["excluded"]


def wanted_member(path: str) -> bool:
    return (path in (CLIOPATRIA_FILE, natural_earth_file(regions.ADMIN0_LAYER), events.MANIFEST_FILE)
            or bool(_EVENT_STORE.fullmatch(path)) or bool(_REPLY.fullmatch(path)))


def previous_folder(previous: dict, cache: Path, dest: Path) -> Path:
    """The previous snapshot's members this step reads, extracted into `dest` and checked against its lock."""
    files = {p: f for p, f in locked_files(previous).items() if wanted_member(p)}
    archive.extract(snapshot.fetch(previous, cache), files, dest, only=True)
    return dest


def asked_set(previous_raw: Path, raw: Path) -> tuple[list[str], dict]:
    """`P - C - barred` in numeric order, and the counts for the manifest."""
    p = record_qids(previous_raw, kept_only=True) | reply_keys(previous_raw)
    c = record_qids(raw, kept_only=False)
    barred = barred_qids(raw) if (raw / events.MANIFEST_FILE).is_file() else set()
    asked = wikidata.sorted_qids(p - c - barred)
    return asked, {"previous": len(p), "current": len(c), "barredSkipped": len((p - c) & barred), "asked": len(asked)}


def ask_digest(asked: list[str]) -> str:
    """Identifies the asked set in the resumable state without writing a QID there."""
    return hashlib.sha256("|".join(asked).encode()).hexdigest()


def check_room(asked: list[str], todo: int, client: PoliteClient) -> None:
    """Fails before the first request when the asked set is over `ASK_CAP` or the API requests left are too few."""
    if len(asked) > ASK_CAP:
        raise FetchError(f"the redirect source would ask about {len(asked)} QIDs ({len(wikidata.batches(asked))} "
                         f"requests), over the cap of {ASK_CAP}; nothing was sent (issue #69)")
    limit = client.limits.get("api")
    if limit is not None and todo > limit - client.counts["api"]:
        raise RequestCap(f"the redirect source needs {todo} API requests, but only {limit - client.counts['api']} "
                         f"of the cap of {limit} are left ({client.counts['api']} used); nothing was sent")


def fetch(raw: Path, previous_lock: Path | None, cache: Path, client: PoliteClient, log=print, *,
          state: dict | None = None, save=lambda state: None, resume: bool = False) -> list[str]:
    """Asks about the merged QIDs and stores the replies under `raw`. Returns the snapshot paths written."""
    state = {} if state is None else state
    if previous_lock is None or not previous_lock.is_file():
        log(f"Wikidata redirects: skipped, no previous lock at {previous_lock}")
        state.pop("redirects", None)
        return []
    previous = read_lock(previous_lock)
    snap = previous["snapshot"]
    log(f"Wikidata redirects: against {snap['id']} (sha256 {snap['sha256']})")
    asked, counts = asked_set(previous_folder(previous, cache, raw.parent / "previous"), raw)
    batches = wikidata.batches(asked)
    digest = ask_digest(asked)
    done = state.get("redirects") or {}
    kept = (resume and done.get("asked") == digest and done.get("previous") == snap["sha256"]
            and all((raw / reply_path(i)).is_file() for i in range(1, done.get("done", 0) + 1)))
    if not kept:
        done = {"asked": digest, "previous": snap["sha256"], "done": 0}
        for old in (raw / FOLDER).glob("*.json"):
            old.unlink()
    first = done["done"] + 1
    check_room(asked, len(batches) - done["done"], client)
    log(f"Wikidata redirects: {counts['asked']} QIDs in {len(batches)} requests ({counts['previous']} records in "
        f"the previous snapshot, {counts['current']} in this one, {counts['barredSkipped']} barred and not asked)")
    state["redirects"] = done
    for i, ids in enumerate(batches[first - 1:], first):
        try:
            [(_, body, _)] = wikidata.fetch_entities(ids, client, PROPS)
        except FetchError as e:
            raise type(e)(f"redirect source request {i} of {len(batches)}: {redact(str(e))}") from None
        dest = raw / reply_path(i)
        dest.parent.mkdir(parents=True, exist_ok=True)
        part = dest.with_name(dest.name + ".part")
        part.write_bytes(body)
        atomic.replace(part, dest)
        done["done"] = i
        save(state)
    notes = len(reply_keys(raw))
    canonical.write(raw / MANIFEST_FILE, {
        "previousSnapshot": {"id": snap["id"], "sha256": snap["sha256"]},
        "props": PROPS, "batch": wikidata.BATCH, "requests": len(batches), "redirects": notes, **counts})
    log(f"Wikidata redirects: {notes} of {counts['asked']} asked QIDs are merged")
    return [reply_path(i) for i in range(1, len(batches) + 1)] + [MANIFEST_FILE]
