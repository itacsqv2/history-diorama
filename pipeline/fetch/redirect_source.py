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
members this step reads are extracted, each checked against that lock. A snapshot locked but never
published is read from the folder its own refresh left (`cache/refresh-<date>/`). Without a previous lock
the step is skipped.

**Requests.** 50 sorted QIDs per request, through the refresh's `PoliteClient` and inside its API cap.
Before the first request the step checks `ASK_CAP` (10,000 QIDs, 200 requests) and the API requests
left; over either it fails. It never truncates the asked set. Errors and log lines give counts, never a
QID of the asked set. `--resume` keeps the replies an earlier run of the same asked set stored.

**Storage.** Each reply body goes byte for byte to `wikidata/redirects/wbgetentities-NNN.json`, and the
counts to `wikidata/redirects-manifest.json`, outside that folder. The refresh locks them under
`src:wikidata` without a `url`, so the asked QIDs never appear in the committed lock. `props=info` returns
page metadata only (`INFO_KEYS`). Each reply is checked before it is stored: another key fails the
refresh, and a reply that names a barred value (a source merged into a person B6 keeps out) is never
stored. Its batch is asked once more without those sources, and a second such reply fails the refresh.
`check_people` checks the archive the same way.
"""

import hashlib
import json
import re
import shutil
from pathlib import Path

from pipeline import atomic, canonical

from . import archive, events, regions, snapshot, sparql, wikidata
from .http import FetchError, NotFound, PoliteClient, RequestCap, sha256_file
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
QID_BYTES = re.compile(rb"Q[1-9][0-9]*")


def reply_problems(reply) -> int:
    """Keys of one `props=info` reply outside the allowlist, counted (`check_people` and the fetch share it)."""
    if not isinstance(reply, dict):
        return 1
    bad = len(set(reply) - TOP_KEYS)
    entities = reply.get("entities")
    if not isinstance(entities, dict):
        return bad + 1
    for entity in entities.values():
        if not isinstance(entity, dict):
            bad += 1
            continue
        bad += len(set(entity) - INFO_KEYS)
        note = entity.get("redirects")
        if note is not None:
            bad += len(set(note) - NOTE_KEYS) if isinstance(note, dict) else 1
    return bad


def barred_sources(data: dict, barred: set[str]) -> set[str]:
    """The asked QIDs whose reply entity names a barred value: a source merged into a barred person."""
    out = set()
    for key, entity in data["entities"].items():
        text = json.dumps([key, entity]).encode()
        if {m.group().decode() for m in QID_BYTES.finditer(text)} & barred:
            out.add(key)
    return out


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


def record_qids(raw: Path, *, kept_only: bool, log=print) -> set[str]:
    """The record QIDs of a snapshot folder: Cliopatria, event items and their P276 places, and people with
    a P570 that counts. `kept_only` reads the kept items as the build does; else every stored item. When the
    kept count differs from the manifest's, every stored item counts instead: a superset is safe."""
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
        expected = (manifest.get("threshold") or {}).get("keptItems")
        if expected is not None and len(items) != expected:
            log(f"Wikidata redirects: the previous snapshot keeps {len(items)} items, its manifest says {expected}; "
                f"asking against all {len(facts)} stored items instead")
            kept_only = False
    if not kept_only:
        items = set(facts)
        places = set().union(*(f.places for f in facts.values())) if facts else set()
    people_store = manifest.get("peopleStore", events.PEOPLE_STORE)
    people = sparql.group_rows(events.store_rows(store_paths(raw, people_store), "person"), "person")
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


def previous_archive(previous: dict, cache: Path) -> Path:
    """The previous snapshot's archive: the copy its own refresh left in `cache/refresh-<date>/` when it matches
    the lock's size and sha256 (a snapshot locked but not yet published), else `snapshot.fetch`."""
    snap = previous["snapshot"]
    local = cache / f"refresh-{snap['id'].removeprefix('diorama-raw-')}" / snap["asset"]
    if local.is_file() and local.stat().st_size == snap["bytes"] and sha256_file(local) == snap["sha256"]:
        return local
    try:
        return snapshot.fetch(previous, cache)
    except FetchError as e:
        if isinstance(e.__cause__, NotFound):
            raise FetchError(f"the previous snapshot {snap['id']} is neither published at {snap['url']} (HTTP 404) nor "
                             f"in {local.parent}. Restore the committed lock (`git checkout data/sources.lock.json`) "
                             f"or publish the previous snapshot, then run the refresh again") from None
        raise


def previous_folder(previous: dict, cache: Path, dest: Path) -> Path:
    """The previous snapshot's members this step reads, extracted into `dest` and checked against its lock."""
    files = {p: f for p, f in locked_files(previous).items() if wanted_member(p)}
    archive.extract(previous_archive(previous, cache), files, dest, only=True)
    return dest


def asked_set(previous_raw: Path, raw: Path, log=print) -> tuple[list[str], dict, set[str]]:
    """`P - C - barred` in numeric order, the counts for the manifest, and the barred set."""
    p = record_qids(previous_raw, kept_only=True, log=log) | reply_keys(previous_raw)
    c = record_qids(raw, kept_only=False, log=log)
    barred = barred_qids(raw) if (raw / events.MANIFEST_FILE).is_file() else set()
    asked = wikidata.sorted_qids(p - c - barred)
    counts = {"previous": len(p), "current": len(c), "barredSkipped": len((p - c) & barred), "asked": len(asked)}
    return asked, counts, barred


def ask_digest(asked: list[str]) -> str:
    """Identifies the asked set in the resumable state without writing a QID there."""
    return hashlib.sha256("|".join(asked).encode()).hexdigest()


def check_room(asked: list[str], todo: int, client: PoliteClient) -> None:
    """Fails before the first request when the asked set is over `ASK_CAP` or the API requests left cannot cover
    `todo` batches at up to 2 requests each (the request and its one possible retry)."""
    if len(asked) > ASK_CAP:
        raise FetchError(f"the redirect source would ask about {len(asked)} QIDs ({len(wikidata.batches(asked))} "
                         f"requests), over the cap of {ASK_CAP}; nothing was sent (issue #69)")
    limit = client.limits.get("api")
    if limit is not None and 2 * todo > limit - client.counts["api"]:
        raise RequestCap(f"the redirect source needs up to {2 * todo} API requests ({todo} batches, a retry reserved "
                         f"for each), but only {limit - client.counts['api']} of the cap of {limit} are left "
                         f"({client.counts['api']} used); nothing was sent")


def ask(ids: list[str], i: int, n: int, client: PoliteClient) -> tuple[bytes, dict]:
    """One `props=info` request. A failure names no QID; a key outside the allowlist fails before storage."""
    try:
        [(_, body, data)] = wikidata.fetch_entities(ids, client, PROPS)
    except FetchError as e:
        raise type(e)(f"redirect source request {i} of {n}: {redact(str(e))}") from None
    problems = reply_problems(data)
    if problems:
        raise FetchError(f"redirect source request {i} of {n}: the reply holds {problems} keys outside the "
                         "props=info allowlist; nothing was stored (decision B6)")
    return body, data


def fetch_batch(ids: list[str], i: int, n: int, client: PoliteClient,
                barred: set[str]) -> tuple[bytes | None, int, int]:
    """The reply for one batch (None when every source was dropped), how many sources were dropped as merged
    into a barred value, and how many retries were sent (0 or 1).

    A reply that names a barred value is never stored. The batch is asked once more without those sources; a
    second reply that still names one fails the refresh. Counts only, never a QID (decision B6, lead's terms)."""
    body, data = ask(ids, i, n, client)
    dropped = barred_sources(data, barred)
    if not dropped:
        return body, 0, 0
    rest = [q for q in ids if q not in dropped]
    del body, data
    if not rest:
        return None, len(dropped), 0
    body, data = ask(rest, i, n, client)
    if barred_sources(data, barred):
        raise FetchError(f"redirect source request {i} of {n}: the reply still names a value that may not be fetched "
                         f"after {len(dropped)} sources were dropped and the batch asked again; nothing was stored "
                         "(decision B6)")
    return body, len(dropped), 1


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
    scratch = raw.parent / "previous"
    try:
        asked, counts, barred = asked_set(previous_folder(previous, cache, scratch), raw, log)
    finally:
        shutil.rmtree(scratch, ignore_errors=True)
    batches = wikidata.batches(asked)
    digest = ask_digest(asked)
    done = state.get("redirects") or {}
    kept = (resume and done.get("asked") == digest and done.get("previous") == snap["sha256"] and "retries" in done
            and all((raw / reply_path(i)).is_file() for i in done.get("stored", [])))
    if not kept:
        done = {"asked": digest, "previous": snap["sha256"], "done": 0, "stored": [], "droppedBarredTarget": 0,
                "requestsSent": 0, "retries": 0}
        for old in (raw / FOLDER).glob("*.json"):
            old.unlink()
    first = done["done"] + 1
    check_room(asked, len(batches) - done["done"], client)
    log(f"Wikidata redirects: {counts['asked']} QIDs in {len(batches)} requests ({counts['previous']} records in "
        f"the previous snapshot, {counts['current']} in this one, {counts['barredSkipped']} barred and not asked)")
    state["redirects"] = done
    for i, ids in enumerate(batches[first - 1:], first):
        body, dropped, retries = fetch_batch(ids, i, len(batches), client, barred)
        done["requestsSent"] += 1 + retries
        done["retries"] += retries
        if body is not None:
            dest = raw / reply_path(i)
            dest.parent.mkdir(parents=True, exist_ok=True)
            part = dest.with_name(dest.name + ".part")
            part.write_bytes(body)
            atomic.replace(part, dest)
            done["stored"].append(i)
        done["droppedBarredTarget"] += dropped
        done["done"] = i
        save(state)
    stored = {reply_path(i) for i in done["stored"]}
    for leftover in (raw / FOLDER).glob("*"):  # a reply or part file of a crashed run that `stored` does not list
        if f"{FOLDER}/{leftover.name}" not in stored:
            leftover.unlink()
    notes = sum(len(reply_keys_of(raw / rel)) for rel in stored)
    canonical.write(raw / MANIFEST_FILE, {
        "previousSnapshot": {"id": snap["id"], "sha256": snap["sha256"]},
        "props": PROPS, "batch": wikidata.BATCH, "requests": len(batches), "requestsSent": done["requestsSent"],
        "retries": done["retries"], "redirects": notes, "droppedBarredTarget": done["droppedBarredTarget"], **counts})
    log(f"Wikidata redirects: {notes} of {counts['asked']} asked QIDs are merged; "
        f"{done['droppedBarredTarget']} merged into a value that may not be fetched were dropped")
    return [reply_path(i) for i in done["stored"]] + [MANIFEST_FILE]
