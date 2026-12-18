"""The redirect source (issue #69, PR A; design 3.5): the asked set, the requests, the stored replies, resume,
`--carry-from`, the previous archive check, and the B6 allowlist scan.

The Wikidata API and the release asset are played by a loopback server; nothing here reaches the network.
The QIDs of the synthetic snapshots are placeholders in temporary folders (Q9000000 and up), not a claim
about any real item. The one real reply is the recorded fixture `fixtures/raw/wikidata/redirects/`.
"""

import json
import re
import tarfile
import zipfile
from pathlib import Path
from urllib.parse import parse_qs

import pytest

from pipeline.fetch import archive, check_people, cut_fixtures, events, redirect_source, refresh, wikidata
from pipeline.fetch.bodies import BodyStore
from pipeline.fetch.http import USER_AGENT, FetchError, PoliteClient, RequestCap, sha256_file
from pipeline.fetch.sources import CLIOPATRIA_FILE, FIXTURES, read_fixtures_lock, read_lock, snapshot_names, write_json
from pipeline.publish import redirects
from pipeline.tests.loopback import Loopback
from pipeline.tests.test_noaa import carried, carry_run, noaa_server  # noqa: F401 (fixtures)
from pipeline.tests.test_wikidata import E, claim, death_row, item_row, results

API_PATH = "/w/api.php"
QID_TEXT = re.compile(r"Q[1-9][0-9]*")


def q(n: int) -> str:
    return f"Q{9_000_000 + n}"


# --- Synthetic snapshot folders ----------------------------------------------------------------------


def write_snapshot(raw: Path, *, clio=(), items=(), people=(), links=(), humans=None, replies=None,
                   manifest_changes=None) -> list[str]:
    """A snapshot folder as the refresh writes it, with the stores this step reads. Returns its member paths.
    With `clio=None` the Cliopatria file is left as it is."""
    paths = []
    if clio is not None:
        features = [{"type": "Feature", "geometry": None, "properties": {"Name": f"Polity {c}", "Wikidata": c}}
                    for c in clio]
        zip_path = raw / CLIOPATRIA_FILE
        zip_path.parent.mkdir(parents=True, exist_ok=True)
        with zipfile.ZipFile(zip_path, "w") as z:
            z.writestr("cliopatria.geojson", json.dumps({"type": "FeatureCollection", "features": features}))
        paths.append(CLIOPATRIA_FILE)
    for name, rows in (("items", items),
                       (events.PEOPLE_STORE, people), (events.LINKS_STORE, links),
                       (events.HUMANS_STORE, humans or [])):
        st = BodyStore(raw, events.EVENTS_DIR, name).load()
        st.add(f"{name}:0", "u", results(list(rows)))
        paths += st.files()
    manifest = {"floor": None, "peopleStore": events.PEOPLE_STORE, "linksStore": events.LINKS_STORE,
                "linkedHumansStore": events.HUMANS_STORE, "skipped": []}
    for k, v in (manifest_changes or {}).items():
        if v is None:
            manifest.pop(k, None)
        else:
            manifest[k] = v
    (raw / events.MANIFEST_FILE).write_text(json.dumps(manifest), encoding="utf-8")
    paths.append(events.MANIFEST_FILE)
    for name, entities in (replies or {}).items():
        rel = f"{redirect_source.FOLDER}/{name}"
        (raw / rel).parent.mkdir(parents=True, exist_ok=True)
        (raw / rel).write_text(json.dumps({"entities": entities, "success": 1}), encoding="utf-8")
        paths.append(rel)
    return paths


def note(source: str, target: str) -> dict:
    return {"pageid": 1, "ns": 0, "title": target, "lastrevid": 1, "modified": "2026-12-01T00:00:00Z",
            "redirects": {"from": source, "to": target}, "type": "item", "id": target}


def previous_snapshot(tmp_path: Path, **stores) -> tuple[Path, Path]:
    """The previous snapshot, archived into the cache and locked: `(lock path, cache)`."""
    raw = tmp_path / "previous-raw"
    paths = write_snapshot(raw, **stores)
    other = {"src:naturalearth": "naturalearth/unused.geojson", "src:noaa-ncei-earthquakes": "noaa/unused.json",
             "src:gplates-muller2019": "paleo/muller2019/unused.rot", "src:gplates-merdith2021": "paleo/merdith2021/unused.rot",
             "src:macrostrat-intervals": "geologic/macrostrat/unused.json", "src:pbdb": "pbdb/unused.csv"}
    for rel in other.values():
        (raw / rel).parent.mkdir(parents=True, exist_ok=True)
        (raw / rel).write_bytes(b"{}\n")
    notice = "LICENSES/ATTRIBUTION.md"
    (raw / notice).parent.mkdir(parents=True, exist_ok=True)
    (raw / notice).write_bytes(b"previous notice\n")
    entries = []
    for e in read_fixtures_lock()["sources"]:
        if e["id"] == "src:commons":  # the photos (#130) are not in the previous snapshot these tests lock
            continue
        files = ([CLIOPATRIA_FILE] if e["id"] == "src:cliopatria" else
                 [p for p in paths if p != CLIOPATRIA_FILE] if e["id"] == "src:wikidata" else [other[e["id"]]])
        entries.append({**{k: v for k, v in e.items() if k not in ("files", "changes")},
                        "files": [refresh.file_entry(raw, f) for f in files]})
    names = snapshot_names("2026-12-20")
    cache = tmp_path / "cache"
    asset = cache / names["asset"]
    archive.create(raw, [f["path"] for e in entries for f in e["files"]] + [notice], asset)
    lock = {"lockVersion": 1, "sources": entries,
            "snapshot": {**names, "sha256": sha256_file(asset), "bytes": asset.stat().st_size,
                         "files": [refresh.file_entry(raw, notice)]}}
    path = tmp_path / "previous.lock.json"
    write_json(path, lock)
    read_lock(path)  # a valid lock
    return path, cache


# The scenario of the asked-set test. Previous: two polities, two kept items (one with a P276 place), one item
# below the threshold, two dead people, and one stored merge. New: one polity, the first item kept, the second
# stored below the threshold, a link to a person whose P570 does not count, and a plain link value.
PREVIOUS = dict(
    clio=[q(1), q(2)],
    items=[item_row(q(10), via=q(30)), item_row(q(11)), item_row(q(12), sitelinks="0")],
    people=[death_row(q(40)), death_row(q(41))],
    replies={"wbgetentities-001.json": {q(50): note(q(50), q(1))}})
NEW = dict(
    clio=[q(1)],
    items=[item_row(q(10)), item_row(q(11), sitelinks="0")],
    links=[claim(q(10), "P710", q(41)), claim(q(10), "P17", q(60))],
    humans=[{"value": E + q(60), "deadHuman": "false"}])
ASKED = [q(2), q(30), q(40), q(50)]


def test_the_asked_set_is_the_previous_records_less_the_new_ones_and_the_barred(tmp_path):
    """Plan 1.1: old merges carry forward (q50); an item that fell below the threshold (q11) and link values
    (q60) are not asked; a person whose P570 does not count in the new snapshot (q41) is never asked (B6)."""
    write_snapshot(tmp_path / "prev", **PREVIOUS)
    write_snapshot(tmp_path / "new", **NEW)
    asked, counts, barred = redirect_source.asked_set(tmp_path / "prev", tmp_path / "new")
    assert asked == ASKED
    assert counts == {"previous": 8, "current": 3, "barredSkipped": 1, "asked": 4}
    assert q(12) not in asked  # never kept, never published
    assert barred == redirect_source.barred_qids(tmp_path / "new") == {q(41)}


# --- Requests through the loopback API ------------------------------------------------------------------


def reply(ids, merged=()) -> bytes:
    """A `props=info` body as Wikidata writes it: compact JSON, merged IDs under their own key with a note."""
    ents = {i: (note(i, "Q1") if i in merged else
                {"pageid": 1, "ns": 0, "title": i, "lastrevid": 1, "modified": "2026-12-01T00:00:00Z", "type": "item",
                 "id": i}) for i in ids}
    return json.dumps({"entities": ents, "success": 1}, separators=(",", ":")).encode()


@pytest.fixture
def api(monkeypatch):
    def serve(*answers):
        server = Loopback({API_PATH: list(answers)})
        monkeypatch.setattr(wikidata, "API", server.url + API_PATH)
        return server
    return serve


def fast_client(**limits) -> PoliteClient:
    return PoliteClient(interval=0.0, sleep=lambda s: None, limits=limits or {"api": 15_000})


def run_fetch(tmp_path, lock, cache, client, resume=False, state=None, log=None):
    raw = tmp_path / "work" / "raw"
    if not (raw / events.MANIFEST_FILE).is_file():
        write_snapshot(raw, **NEW)
    lines = [] if log is None else log
    return raw, redirect_source.fetch(raw, lock, cache, client, lines.append, state={} if state is None else state,
                                      resume=resume)


def test_requests_ask_props_info_50_sorted_qids_at_a_time_and_bodies_are_stored_byte_for_byte(tmp_path, api):
    clio = [q(n) for n in range(100, 220)]  # 120 previous polities the new snapshot lacks: three requests
    lock, cache = previous_snapshot(tmp_path, clio=clio)
    bodies = [reply(b, merged=b[:1]) for b in wikidata.batches(clio)]
    log = []
    with api(*[(200, {}, b) for b in bodies]) as server:
        raw, paths = run_fetch(tmp_path, lock, cache, fast_client(), log=log)
    assert len(server.requests) == 3
    for request, ids in zip(server.requests, wikidata.batches(clio)):
        params = {k: v[0] for k, v in parse_qs(request["query"]).items()}
        assert params == {"action": "wbgetentities", "ids": "|".join(ids), "props": "info", "format": "json",
                          "formatversion": "2", "maxlag": "5"}
        assert request["headers"]["User-Agent"] == USER_AGENT
    assert paths == [redirect_source.reply_path(i) for i in (1, 2, 3)] + [redirect_source.MANIFEST_FILE]
    for i, body in enumerate(bodies, 1):
        assert (raw / redirect_source.reply_path(i)).read_bytes() == body
    manifest = json.loads((raw / redirect_source.MANIFEST_FILE).read_text(encoding="utf-8"))
    assert manifest["asked"] == 120 and manifest["requests"] == 3 and manifest["redirects"] == 3
    assert manifest["requestsSent"] == 3 and manifest["retries"] == 0
    assert not QID_TEXT.search(json.dumps(manifest).replace(manifest["previousSnapshot"]["id"], ""))
    assert not any(QID_TEXT.search(line) for line in log)  # counts only (lead condition 1)


def test_over_the_ask_cap_the_refresh_fails_before_any_request_and_names_no_qid(tmp_path, api, monkeypatch):
    lock, cache = previous_snapshot(tmp_path, clio=[q(n) for n in range(100, 104)])
    monkeypatch.setattr(redirect_source, "ASK_CAP", 3)
    with api((200, {}, b"{}")) as server, pytest.raises(FetchError) as e:
        run_fetch(tmp_path, lock, cache, fast_client())
    assert server.requests == []
    assert str(e.value) == ("the redirect source would ask about 4 QIDs (1 requests), over the cap of 3; "
                            "nothing was sent (issue #69)")


def test_the_ask_cap_is_10000_qids():
    assert redirect_source.ASK_CAP == 10_000 and len(wikidata.batches([f"Q{n}" for n in range(1, 10_001)])) == 200


def test_too_few_api_requests_left_fails_before_any_request(tmp_path, api):
    lock, cache = previous_snapshot(tmp_path, clio=[q(n) for n in range(100, 160)])  # two requests
    with api((200, {}, b"{}")) as server, pytest.raises(RequestCap) as e:
        run_fetch(tmp_path, lock, cache, fast_client(api=1))
    assert server.requests == []
    assert "needs up to 4 API requests (2 batches, a retry reserved for each), but only 1 of the cap of 1" in str(e.value)
    assert not QID_TEXT.search(str(e.value))


def test_a_failed_request_names_no_qid_and_resume_sends_only_the_rest(tmp_path, api):
    clio = [q(n) for n in range(100, 160)]
    lock, cache = previous_snapshot(tmp_path, clio=clio)
    first, second = wikidata.batches(clio)
    state = {}
    with api((200, {}, reply(first)), (400, {}, b"bad request")) as server, pytest.raises(FetchError) as e:
        run_fetch(tmp_path, lock, cache, fast_client(), state=state)
    assert len(server.requests) == 2
    assert str(e.value).startswith("redirect source request 2 of 2: ") and not QID_TEXT.search(str(e.value))
    assert e.value.__cause__ is None and e.value.__suppress_context__
    assert state["redirects"]["done"] == 1 and not QID_TEXT.search(json.dumps(state))
    with api((200, {}, reply(second))) as server:
        raw, paths = run_fetch(tmp_path, lock, cache, fast_client(), resume=True, state=state)
    assert [parse_qs(r["query"])["ids"][0] for r in server.requests] == ["|".join(second)]
    assert (raw / redirect_source.reply_path(1)).read_bytes() == reply(first)
    assert len(paths) == 3
    # Without --resume the step starts over.
    with api((200, {}, reply(first)), (200, {}, reply(second))) as server:
        run_fetch(tmp_path, lock, cache, fast_client(), resume=False, state=state)
    assert len(server.requests) == 2


def test_without_a_previous_lock_the_step_is_skipped(tmp_path, api):
    log = []
    with api((200, {}, b"{}")) as server:
        _, paths = run_fetch(tmp_path, tmp_path / "absent.lock.json", tmp_path / "cache", fast_client(), log=log)
    assert paths == [] and server.requests == []
    assert log == [f"Wikidata redirects: skipped, no previous lock at {tmp_path / 'absent.lock.json'}"]


def test_a_previous_archive_that_does_not_match_its_lock_fails_the_refresh(tmp_path, api):
    lock, cache = previous_snapshot(tmp_path, **PREVIOUS)
    locked = json.loads(lock.read_text(encoding="utf-8"))
    asset = cache / locked["snapshot"]["asset"]
    damaged = bytearray(asset.read_bytes())
    damaged[-1] ^= 1
    asset.write_bytes(bytes(damaged))
    with Loopback({"/asset": [(200, {}, bytes(damaged))]}) as release:
        locked["snapshot"]["url"] = release.url + "/asset"
        write_json(lock, locked)
        with api((200, {}, b"{}")) as server, pytest.raises(FetchError, match="does not match the locked"):
            run_fetch(tmp_path, lock, cache, fast_client())
    assert server.requests == []


# --- The refresh: lock entries, --carry-from ------------------------------------------------------------


def test_the_refresh_locks_the_replies_without_a_url(tmp_path, api, monkeypatch, capsys):
    """Plan 1.3: the replies and the manifest go under `src:wikidata` without a `url`, so no asked QID enters
    the committed lock. The previous lock is the `--lock` this refresh replaces."""
    lock, cache = previous_snapshot(tmp_path, **PREVIOUS)
    new_raw_stores = {**NEW, "clio": None}  # the download below writes the new Cliopatria file

    def fake_download(url, dest, *a, **k):
        dest.parent.mkdir(parents=True, exist_ok=True)
        if dest.name.endswith(".zip"):
            write_snapshot(tmp_path / "new-clio", clio=NEW["clio"])
            dest.write_bytes((tmp_path / "new-clio" / CLIOPATRIA_FILE).read_bytes())
        else:
            dest.write_bytes(b'{"type":"FeatureCollection","features":[]}\n')

    def fake_polity(raw, client, log, state, save):
        (raw / "wikidata").mkdir(parents=True, exist_ok=True)
        (raw / "wikidata" / "wbgetentities-001.json").write_bytes(b'{"entities":{}}')
        state["polity"] = {"files": [{"path": "wikidata/wbgetentities-001.json"}], "lookups": 0, "revisions": False}
        return [refresh.file_entry(raw, "wikidata/wbgetentities-001.json")], 0

    def fake_events(run, fallback_left):
        return write_snapshot(run.raw, **new_raw_stores), {"items": 1, "fallback": {}}

    def fake_noaa(raw, client, max_year, log, resume=False):
        (raw / "noaa").mkdir(parents=True, exist_ok=True)
        (raw / "noaa" / "earthquakes-p001.json").write_bytes(b"{}\n")
        return [refresh.file_entry(raw, "noaa/earthquakes-p001.json", "https://example.invalid/p1")], {"pages": 1, "rows": 0}

    monkeypatch.setattr(refresh, "download", fake_download)
    monkeypatch.setattr(refresh, "fetch_polity_labels", fake_polity)
    monkeypatch.setattr(events, "fetch_events", fake_events)
    monkeypatch.setattr(refresh.noaa, "fetch", fake_noaa)
    monkeypatch.setattr(refresh, "PoliteClient", lambda **kw: PoliteClient(interval=0.0, sleep=lambda s: None, **kw))
    with api((200, {}, reply(ASKED, merged=[q(50)]))) as server:
        code = refresh.main(["--date", "2026-12-31", "--lock", str(lock), "--cache", str(cache)])
    assert code == 0, capsys.readouterr().err
    assert len(server.requests) == 1 and parse_qs(server.requests[0]["query"])["ids"] == ["|".join(ASKED)]
    new = read_lock(lock)
    wd = {f["path"]: f for e in new["sources"] if e["id"] == "src:wikidata" for f in e["files"]}
    for rel in (redirect_source.reply_path(1), redirect_source.MANIFEST_FILE):
        assert rel in wd and "url" not in wd[rel]
    text = lock.read_text(encoding="utf-8")
    assert not any(a in text for a in ASKED)
    out = capsys.readouterr().out
    assert "Requests: 0 query service (cap 6000), 1 API (cap 15000)" in out
    assert not any(a in out for a in ASKED)
    # The archive holds the reply byte for byte, and the archive check passes it.
    asset = cache / "refresh-2026-12-31" / "diorama-raw-2026-12-31.tar.zst"
    with tarfile.open(asset, "r:zst") as tar:
        assert tar.extractfile(redirect_source.reply_path(1)).read() == reply(ASKED, merged=[q(50)])
    assert check_people.check(asset)["redirectReplies"] == 1


def test_carry_from_makes_no_api_request(tmp_path, carried, noaa_server, monkeypatch, capsys):  # noqa: F811
    """Lead condition 3: with `--carry-from` the redirect source never runs, even with a previous lock at `--lock`."""
    carried_lock, cache = carried
    new_lock = tmp_path / "sources.lock.json"
    new_lock.write_bytes(carried_lock.read_bytes())
    monkeypatch.setattr(redirect_source, "fetch", lambda *a, **k: pytest.fail("the redirect source ran"))
    monkeypatch.setattr(wikidata, "API", "http://127.0.0.1:9/never")
    assert carry_run(tmp_path, carried_lock, cache, new_lock) == 0
    assert "0 query service (cap 6000), 0 API (cap 15000), 2 NOAA (cap 100)" in capsys.readouterr().out


# --- B6: the allowlist scan and the recorded fixture --------------------------------------------------------


def reply_archive(tmp_path: Path, body: dict, stores: dict | None = None) -> Path:
    raw = tmp_path / "scan"
    paths = []
    for name, rows in (stores or {}).items():
        st = BodyStore(raw, events.EVENTS_DIR, name).load()
        st.add(f"{name}:0", "u", results(rows))
        paths += st.files()
    rel = redirect_source.reply_path(1)
    (raw / rel).parent.mkdir(parents=True, exist_ok=True)
    (raw / rel).write_text(json.dumps(body), encoding="utf-8")
    dest = tmp_path / "scan.tar.zst"
    archive.create(raw, [*paths, rel], dest)
    return dest


def test_the_archive_check_fails_a_reply_with_a_key_outside_the_allowlist(tmp_path):
    entity = {**note(q(1), q(2)), "claims": {"P570": []}, "labels": {}}
    failures = check_people.check(reply_archive(tmp_path, {"entities": {q(1): entity}, "success": 1}))["failures"]
    assert failures == ["wikidata/redirects: 2 keys outside the props=info allowlist"]
    assert not QID_TEXT.search(" ".join(failures))


def test_the_archive_check_fails_a_reply_that_names_a_barred_value(tmp_path):
    links = {events.LINKS_STORE: [claim(q(10), "P710", q(41))], events.HUMANS_STORE: [{"value": E + q(60),
                                                                                        "deadHuman": "false"}]}
    bad = reply_archive(tmp_path, {"entities": {q(41): note(q(41), q(2))}, "success": 1}, links)
    assert check_people.check(bad)["failures"] == ["wikidata/redirects: 1 values that may not be fetched"]


def test_the_recorded_fixture_holds_only_allowlisted_keys_and_two_merges():
    """Q7: one real `props=info` reply, stored byte for byte. Its targets are a fixture polity and a fixture event."""
    path = FIXTURES / redirect_source.reply_path(1)
    body = json.loads(path.read_bytes())
    assert check_people.reply_problems(body) == 0
    assert set(body["entities"]) == {"Q19701754", "Q25487388"}
    assert redirects.read_replies(FIXTURES) == [{"from": "wd:Q19701754", "to": "wd:Q12560"},
                                                {"from": "wd:Q25487388", "to": "wd:Q273348"}]
    assert {k for e in body["entities"].values() for k in e} <= redirect_source.INFO_KEYS


def test_the_publish_step_reads_the_folder_the_source_writes():
    assert redirects.SOURCE.as_posix() == redirect_source.FOLDER
    assert not redirect_source.MANIFEST_FILE.startswith(redirect_source.FOLDER + "/")  # never read as a reply


def test_a_cut_keeps_the_recorded_reply_and_locks_it(tmp_path):
    out, tmp = tmp_path / "raw", tmp_path / "raw.part"
    (out / cut_fixtures.REDIRECTS_DIR).mkdir(parents=True)
    (out / cut_fixtures.REDIRECTS_DIR / "wbgetentities-001.json").write_bytes(b'{"entities":{}}')
    recorded = []
    cut_fixtures.keep_redirects(out, tmp, lambda source, rel: recorded.append((source, rel)))
    assert recorded == [("src:wikidata", "wikidata/redirects/wbgetentities-001.json")]
    assert (tmp / recorded[0][1]).read_bytes() == b'{"entities":{}}'


# --- Review of 6f42c10: I1 (unpublished previous snapshot), I2 (replies checked before storage), nits ----


def test_a_previous_snapshot_locked_but_not_published_is_read_from_its_refresh_folder(tmp_path, api):
    """I1: the refresh leaves its archive in `cache/refresh-<date>/`; the next refresh reads it there, by sha256."""
    lock, cache = previous_snapshot(tmp_path, clio=[q(1)])
    locked = json.loads(lock.read_text(encoding="utf-8"))
    local = cache / "refresh-2026-12-20" / locked["snapshot"]["asset"]
    local.parent.mkdir(parents=True)
    (cache / locked["snapshot"]["asset"]).rename(local)
    with Loopback({}) as release:
        locked["snapshot"]["url"] = release.url + "/asset"
        write_json(lock, locked)
        with api((200, {}, b"{}")) as server:
            _, paths = run_fetch(tmp_path, lock, cache, fast_client())
    assert release.requests == [] and server.requests == [] and paths == [redirect_source.MANIFEST_FILE]


def test_an_unpublished_previous_snapshot_names_the_way_out(tmp_path, api):
    """I1: neither published nor in the cache: the error says to restore the committed lock or publish."""
    lock, cache = previous_snapshot(tmp_path, clio=[q(1)])
    locked = json.loads(lock.read_text(encoding="utf-8"))
    (cache / locked["snapshot"]["asset"]).unlink()
    with Loopback({}) as release:
        locked["snapshot"]["url"] = release.url + "/asset"
        write_json(lock, locked)
        with api((200, {}, b"{}")) as server, pytest.raises(FetchError) as e:
            run_fetch(tmp_path, lock, cache, fast_client())
    assert server.requests == []
    assert "is neither published at" in str(e.value) and "git checkout data/sources.lock.json" in str(e.value)
    assert "or publish the previous snapshot" in str(e.value)


def test_a_reply_with_a_key_outside_the_allowlist_fails_before_anything_is_stored(tmp_path, api):
    lock, cache = previous_snapshot(tmp_path, clio=[q(100)])
    body = json.dumps({"entities": {q(100): {"id": q(100), "claims": {}}}, "success": 1}).encode()
    state, log = {}, []
    with api((200, {}, body)), pytest.raises(FetchError) as e:
        run_fetch(tmp_path, lock, cache, fast_client(), state=state, log=log)
    assert str(e.value) == ("redirect source request 1 of 1: the reply holds 1 keys outside the props=info "
                            "allowlist; nothing was stored (decision B6)")
    raw = tmp_path / "work" / "raw"
    assert not (raw / redirect_source.FOLDER).exists() and not (raw / redirect_source.MANIFEST_FILE).exists()


BARRED = q(41)  # NEW's link value whose P570 does not count


def assert_barred_absent(tmp_path, log, error=None, state=None):
    """Lead's terms for I2: the barred QID appears in no log line, error, manifest, state or stored reply."""
    raw = tmp_path / "work" / "raw"
    texts = [*log, str(error or ""), json.dumps(state or {})]
    texts += [p.read_text(encoding="utf-8") for p in (raw / "wikidata").glob("redirects*/*.json")]
    texts += [p.read_text(encoding="utf-8") for p in (raw / "wikidata").glob("redirects-manifest.json")]
    assert not any(BARRED in t for t in texts)


def test_a_source_merged_into_a_barred_value_is_dropped_and_its_batch_asked_again(tmp_path, api):
    """I2: the first reply names a barred target, so it is never stored; the batch is asked once more without
    that source, and the count goes to the manifest."""
    lock, cache = previous_snapshot(tmp_path, clio=[q(100), q(101)])
    first = json.dumps({"entities": {q(100): note(q(100), BARRED), q(101): note(q(101), q(1))}, "success": 1}).encode()
    second = json.dumps({"entities": {q(101): note(q(101), q(1))}, "success": 1}).encode()
    state, log = {}, []
    with api((200, {}, first), (200, {}, second)) as server:
        raw, paths = run_fetch(tmp_path, lock, cache, fast_client(), state=state, log=log)
    assert [parse_qs(r["query"])["ids"][0] for r in server.requests] == [f"{q(100)}|{q(101)}", q(101)]
    assert (raw / redirect_source.reply_path(1)).read_bytes() == second
    manifest = json.loads((raw / redirect_source.MANIFEST_FILE).read_text(encoding="utf-8"))
    assert manifest["droppedBarredTarget"] == 1 and manifest["redirects"] == 1 and manifest["requests"] == 1
    assert manifest["requestsSent"] == 2 and manifest["retries"] == 1
    assert paths == [redirect_source.reply_path(1), redirect_source.MANIFEST_FILE]
    assert_barred_absent(tmp_path, log, state=state)
    assert not (tmp_path / "work" / "previous").exists()  # N6


def test_a_second_reply_that_still_names_a_barred_value_fails_the_refresh(tmp_path, api):
    lock, cache = previous_snapshot(tmp_path, clio=[q(100), q(101)])
    first = json.dumps({"entities": {q(100): note(q(100), BARRED), q(101): note(q(101), q(1))}, "success": 1}).encode()
    still = json.dumps({"entities": {q(101): note(q(101), BARRED)}, "success": 1}).encode()
    state, log = {}, []
    with api((200, {}, first), (200, {}, still)) as server, pytest.raises(FetchError) as e:
        run_fetch(tmp_path, lock, cache, fast_client(), state=state, log=log)
    assert len(server.requests) == 2  # one retry, no more
    assert str(e.value) == ("redirect source request 1 of 1: the reply still names a value that may not be fetched "
                            "after 1 sources were dropped and the batch asked again; nothing was stored (decision B6)")
    raw = tmp_path / "work" / "raw"
    assert not list((raw / "wikidata").glob("redirects*/*.json"))
    assert_barred_absent(tmp_path, log, e.value, state)


def test_an_empty_asked_set_writes_only_the_manifest_and_sends_nothing(tmp_path, api):
    """N4: the previous snapshot's records all remain."""
    lock, cache = previous_snapshot(tmp_path, clio=[q(1)])
    with api((200, {}, b"{}")) as server:
        raw, paths = run_fetch(tmp_path, lock, cache, fast_client())
    assert server.requests == [] and paths == [redirect_source.MANIFEST_FILE]
    manifest = json.loads((raw / redirect_source.MANIFEST_FILE).read_text(encoding="utf-8"))
    assert manifest["requests"] == 0 and manifest["asked"] == 0 and manifest["droppedBarredTarget"] == 0


def test_a_kept_count_that_differs_from_the_manifest_asks_against_every_stored_item(tmp_path):
    """N1: a superset is safe. N2: a manifest without `peopleStore` reads the current people store."""
    write_snapshot(tmp_path / "prev", **PREVIOUS, manifest_changes={"threshold": {"keptItems": 99}, "peopleStore": None})
    write_snapshot(tmp_path / "new", **NEW)
    log = []
    asked, _, _ = redirect_source.asked_set(tmp_path / "prev", tmp_path / "new", log.append)
    assert asked == sorted([*ASKED, q(12)], key=wikidata.qid_key)  # q12, below the threshold, now asked too
    assert log == ["Wikidata redirects: the previous snapshot keeps 2 items, its manifest says 99; asking against "
                   "all 3 stored items instead"]
    write_snapshot(tmp_path / "prev2", **PREVIOUS, manifest_changes={"threshold": {"keptItems": 2}})
    assert redirect_source.asked_set(tmp_path / "prev2", tmp_path / "new")[0] == ASKED


def test_the_archive_check_fails_a_reply_whose_target_is_barred(tmp_path):
    """N3: the merge note's `to` names a value that may not be fetched."""
    links = {events.LINKS_STORE: [claim(q(10), "P710", q(41))], events.HUMANS_STORE: [{"value": E + q(60),
                                                                                        "deadHuman": "false"}]}
    bad = reply_archive(tmp_path, {"entities": {q(70): note(q(70), q(41))}, "success": 1}, links)
    failures = check_people.check(bad)["failures"]
    assert failures == ["wikidata/redirects: 1 values that may not be fetched"]


# --- Re-review of 99da239: the retry reserve, a batch with every source dropped, stale replies --------------


@pytest.mark.parametrize("limit, ok", [(3, False), (4, True)])
def test_the_api_room_reserves_a_retry_for_every_batch(tmp_path, api, limit, ok):
    clio = [q(n) for n in range(100, 160)]  # two batches: up to 4 requests
    lock, cache = previous_snapshot(tmp_path, clio=clio)
    answers = [(200, {}, reply(b)) for b in wikidata.batches(clio)]
    with api(*answers) as server:
        if ok:
            run_fetch(tmp_path, lock, cache, fast_client(api=limit))
            assert len(server.requests) == 2
        else:
            with pytest.raises(RequestCap, match="needs up to 4 API requests"):
                run_fetch(tmp_path, lock, cache, fast_client(api=limit))
            assert server.requests == []


def all_barred(ids) -> bytes:
    return json.dumps({"entities": {i: note(i, BARRED) for i in ids}, "success": 1}).encode()


def test_a_batch_whose_sources_are_all_dropped_sends_no_retry_and_stores_nothing(tmp_path, api):
    lock, cache = previous_snapshot(tmp_path, clio=[q(100)])
    state, log = {}, []
    with api((200, {}, all_barred([q(100)]))) as server:
        raw, paths = run_fetch(tmp_path, lock, cache, fast_client(), state=state, log=log)
    assert len(server.requests) == 1 and paths == [redirect_source.MANIFEST_FILE]
    assert not list((raw / redirect_source.FOLDER).glob("*"))
    manifest = json.loads((raw / redirect_source.MANIFEST_FILE).read_text(encoding="utf-8"))
    assert {k: manifest[k] for k in ("requests", "requestsSent", "retries", "redirects", "droppedBarredTarget")} == {
        "requests": 1, "requestsSent": 1, "retries": 0, "redirects": 0, "droppedBarredTarget": 1}
    assert_barred_absent(tmp_path, log, state=state)


def test_resume_across_a_dropped_batch_sends_only_the_rest_and_removes_stale_replies(tmp_path, api):
    clio = [q(n) for n in range(100, 160)]
    lock, cache = previous_snapshot(tmp_path, clio=clio)
    first, second = wikidata.batches(clio)
    state, log = {}, []
    with api((200, {}, all_barred(first)), (400, {}, b"bad request")), pytest.raises(FetchError):
        run_fetch(tmp_path, lock, cache, fast_client(), state=state, log=log)
    assert state["redirects"]["done"] == 1 and state["redirects"]["stored"] == []
    raw = tmp_path / "work" / "raw"
    # Leftovers of a crashed run that `stored` does not list.
    (raw / redirect_source.FOLDER).mkdir(parents=True, exist_ok=True)
    (raw / redirect_source.reply_path(1)).write_bytes(all_barred(first))
    (raw / redirect_source.FOLDER / "wbgetentities-002.json.part").write_bytes(b"{")
    with api((200, {}, reply(second, merged=second[:1]))) as server:
        _, paths = run_fetch(tmp_path, lock, cache, fast_client(), resume=True, state=state, log=log)
    assert [parse_qs(r["query"])["ids"][0] for r in server.requests] == ["|".join(second)]
    assert paths == [redirect_source.reply_path(2), redirect_source.MANIFEST_FILE]
    assert sorted(p.name for p in (raw / redirect_source.FOLDER).iterdir()) == ["wbgetentities-002.json"]
    manifest = json.loads((raw / redirect_source.MANIFEST_FILE).read_text(encoding="utf-8"))
    assert {k: manifest[k] for k in ("requests", "requestsSent", "retries", "redirects", "droppedBarredTarget")} == {
        "requests": 2, "requestsSent": 2, "retries": 0, "redirects": 1, "droppedBarredTarget": 50}
    assert_barred_absent(tmp_path, log, state=state)
