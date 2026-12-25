"""The published-size caps (issue #53; lead's decisions of 2026-12-10 and 2026-12-11).

All of `public/data` is at most `TOTAL_CAP`. "Events" means `events/**` plus the detail shards
`details/**`, and its cap is computed per build (`events_cap`): the total cap, less the files that are
not events, less a reserve for the app build and one for `places.pmtiles`, and never above `EVENTS_CAP`.
MB is 1,000,000 bytes. The build fails above either cap and names the largest files.

The places archive holds the places of the published events, so it is written after the selection and
cannot count as a file that is not events when the cap is computed. It gets a reserve instead, measured on
the snapshot, and `check` fails when the archive outgrows it. `redirects.json` is written before the cap
is computed, so it counts with its real size. `redirects.prune` (#190) then trims it after the selection, which
leaves the cap input, and so the selection, unchanged.

The search index (#150) holds only the published records, so it is also written after the selection. It
gets its own reserve, `SEARCH_RESERVE`, the index measured on the full build plus 15% (lead's condition
on #150), and `check` fails when `search/**` outgrows it.

The cosmology folder (#196) is written after the selection too and has a `COSMOS_RESERVE` of its own, so
the cap takes it off first; `check` fails when `cosmos/**` outgrows it.

On the 2026-12-10 snapshot the files that are not events (polity tiles and labels, basemap, change
years, sources) take 52,465,870 B.
"""

import json
from pathlib import Path

from pipeline.events import photos as photo_rules

from .places import PATH as PLACES_PATH

# One upload holds the data and the app build, and Vercel Hobby's CLI upload limit is 100 MB. The owner's rule (D1, #210)
# is at most `DEPLOY_CAP` for the two together. `scripts/deploy-budget.json` holds the cap and the app reserve, so
# `scripts/check-deploy-size.mjs` (run by `npm run build`) and this module read the same numbers, and the data cap is
# what the deploy cap leaves after the reserve: the two caps cannot disagree.
_DEPLOY = json.loads((Path(__file__).resolve().parents[2] / "scripts" / "deploy-budget.json").read_text(encoding="utf-8"))
DEPLOY_CAP = _DEPLOY["deployCap"]  # 95,000,000 B for data plus app, below the 100 MB upload limit
# The app build measured 3,344,590 B on main 4c2d1ce (2026-12-18): the reserve is that plus about 10% for #130 part B and #203.
APP_BUILD_RESERVE = _DEPLOY["appReserve"]
TOTAL_CAP = DEPLOY_CAP - APP_BUILD_RESERVE  # 91,300,000 B for `public/data` (92 MB with the 3 MB reserve until #210)
EVENTS_CAP = 35_000_000  # the ceiling of the events part, whatever room the total leaves
# places.pmtiles, measured on 2026-12-11 (#53 PR 3): 886,572 B for the 6,760 places of the PR 2 cut of the
# 2026-12-10 snapshot. The reserve replaces PR 2's 5 MB estimate. Its margin covers the extra places that
# come with the larger events cap this smaller reserve leaves. `check` fails when the archive outgrows it.
# Raised from 1,500,000 B to 1,600,000 B on 2026-12-13 (#145, approved by the lead under the owner's
# delegation; owner to review (FYI)): the archive measured 1,456,290 B on `data-2026-12-11` after #143 and
# #144, 2.9% under the old reserve. The new reserve leaves 143,710 B (9.0%). The events cap stays at its
# 35 MB ceiling on that snapshot.
PLACES_RESERVE = 1_600_000
# search/** (#150): 8,179,948 B measured on the data-2026-12-11 full build (17,665 events), plus 15%, rounded up
# (lead's condition on #150). The build's other files leave the events cap at 35 MB with it. `check` fails above it.
SEARCH_RESERVE = 9_406_941
SEARCH_PREFIX = "search/"
# The photos (#130, #279): `media/**` is at most 1.5 GB, the 320 px and 960 px WebP files of the chosen items. It is
# outside the events cap and the total cap: the data is served from R2, not from the 95 MB deploy, so the files that count
# against `TOTAL_CAP` are the ones outside `media/`. `check` fails when `media/**` passes this budget.
PHOTO_BUDGET = photo_rules.MEDIA_CAP
MEDIA_PREFIX = "media/"
# cosmos/** (#196): epochs.json and the images, 86,412 B in the fixtures, with room for a second image under the
# 100 KB image cap. Written after the selection like places and search, so the cap takes it off first.
COSMOS_RESERVE = 150_000
COSMOS_PREFIX = "cosmos/"
# The lead's 75 MB ceiling for #150: checked once at merge on data-2026-12-11 (74,438,424 B). Above it the
# build prints a warning and still passes; the enforced cap and any hard check are the owner's to set.
WARN_TOTAL = TOTAL_CAP - 2_000_000  # 89.3 MB: it warns 2 MB before the cap (90 MB under the 92 MB cap of #200)
# paleo/** (#200): the 126 slices and their index measured 8,846,644 B on the full build (tolerance 0.35 degrees,
# 1 decimal), plus 15%, rounded up. The slices are written before the events cap is computed, so they count as
# files that are not events; `check` fails when they outgrow this.
PALEO_PREFIX = "paleo/"
PALEO_CAP = 10_200_000
# pbdb/** (#202, #203, owner decisions): 469,781 B measured at 3 degrees on the full build (40,906 cells in 180
# stage-slice sets of 101 stages), capped at 1.5 MB, about three times the measurement. Written before the events cap is
# computed, so it counts as files that are not events; `check` fails when it outgrows this.
PBDB_PREFIX = "pbdb/"
PBDB_CAP = 1_500_000
# life/** (#247): first appearances and extinction events. 94,729 B measured on the live PBDB and Wikidata answers of
# 2026-12-21 (358 taxa, 347 with a place on 1,046 slices, 13 events); the plan's 40 KB estimate had counted too little per
# taxon. Capped at 150 KB (coordinator decision: the data is served from R2, so this is only a page budget). Written
# with the other deep-time files, before the events cap is computed, so it counts as files that are not events and
# stays inside `TOTAL_CAP` with them; `check` fails when it outgrows this.
LIFE_PREFIX = "life/"
LIFE_CAP = 150_000
# flows/** (#270, owner decision: the data lives on R2, so this is a page budget, not a host limit): the app loads the
# file in one request. About 100 voyages of at most 64 vertices each. Written before the events cap is computed, so it
# counts as files that are not events; `check` fails when it outgrows this.
FLOWS_PREFIX = "flows/"
FLOWS_CAP = 150_000
# roads/** (#270 PR 3): the Itiner-e network, one file, one request on the lazy layer. 14,438 sections measured at 200 m and
# 0.001 degree; capped at 5 MB (coordinator decision: its own cap, data on R2). Written before the events cap is computed.
# Like `media/`, it is outside the events cap and `TOTAL_CAP`: the data is served from R2, not from the 95 MB deploy, so adding
# it must not trim the events (coordinator decision on #302). The Vercel fallback upload leaves `data/roads` out
# (`scripts/deploy-vercel.ps1`), and the layer then shows its notice with Retry.
ROADS_PREFIX = "roads/"
ROADS_CAP = 5_000_000
# journeys/** (#271): the guided paths and their index. A file is at most 8 KB and a path has at most 12 steps, so 100 KB
# holds more than a dozen paths. It has no reserve in the events cap, like `media/`: the total cap holds the files.
JOURNEYS_PREFIX = "journeys/"
JOURNEYS_CAP = 100_000
# dress/** (#280, PR 3): the clothing shards, `dress/<region>-<era>.json`, are a few hundred KB (36 shards, 328,886 B on the
# 2026-12-21 run) and count in the total cap with the files that are not events; `DRESS_JSON_CAP` is about three times that.
# The images, `dress/img/**`, are the 240 px and 960 px WebP files, served from R2 like `media/`: they are outside the total
# cap and have their own budget, the owner's 200 MB for #280 (39,506,196 B on the same run). `check` fails above either.
DRESS_PREFIX = "dress/"
DRESS_IMG_PREFIX = "dress/img/"
DRESS_JSON_CAP = 1_000_000
DRESS_IMAGE_CAP = 200_000_000
# osm/** (#61): the OpenStreetMap extract of Milan and its notice. At most 5 MB (approval of
# 2026-12-12), outside the events cap and `TOTAL_CAP` like `roads/`, so it trims no events (owner decision of 2026-12-25: the
# data is served from R2). The refresh holds the archive to the same figure (`pipeline.fetch.osm.MAX_BYTES`); the notice's few hundred bytes are in it too.
OSM_PREFIX = "osm/"
OSM_CAP = 5_000_000
#: Folders that count against neither the events cap nor the total cap; each has a budget of its own.
OUTSIDE_TOTAL = (MEDIA_PREFIX, ROADS_PREFIX, DRESS_IMG_PREFIX, OSM_PREFIX)
EVENT_PREFIXES = ("events/", "details/")
LARGEST = 5


class BudgetError(Exception):
    pass


def events_cap(other_bytes: int) -> int:
    """The events cap of a build whose files that are not events take `other_bytes`: what the total cap
    leaves after them and the four reserves, never above `EVENTS_CAP`. Fails when nothing is left."""
    room = TOTAL_CAP - other_bytes - APP_BUILD_RESERVE - PLACES_RESERVE - SEARCH_RESERVE - COSMOS_RESERVE
    if room <= 0:
        raise BudgetError(f"the files that are not events take {other_bytes:,} B; with the {APP_BUILD_RESERVE:,} B app "
                          f"build, {PLACES_RESERVE:,} B places, {SEARCH_RESERVE:,} B search and {COSMOS_RESERVE:,} B cosmos reserves, the "
                          f"{TOTAL_CAP:,} B cap leaves no room for events")
    return min(EVENTS_CAP, room)


def events_bytes(files: dict[str, bytes]) -> int:
    """Bytes of the files that count against the events cap, from `{path: bytes}`."""
    return sum(len(data) for path, data in files.items() if path.startswith(EVENT_PREFIXES))


def sizes(folder: Path) -> dict[str, int]:
    """`{relative path: bytes}` of every file under `folder`."""
    return {p.relative_to(folder).as_posix(): p.stat().st_size for p in sorted(folder.rglob("*")) if p.is_file()}


def other_bytes(folder: Path) -> int:
    """Bytes of the files under `folder` that are neither events nor in a folder with its own budget (`OUTSIDE_TOTAL`)."""
    return sum(b for p, b in sizes(folder).items() if not p.startswith((*EVENT_PREFIXES, *OUTSIDE_TOTAL)))


def largest(sizes_: dict[str, int], n: int = LARGEST) -> str:
    top = sorted(sizes_.items(), key=lambda kv: (-kv[1], kv[0]))[:n]
    return ", ".join(f"{p} {b:,} B" for p, b in top)


def check(folder: Path, events_cap: int | None = None, total_cap: int | None = None) -> dict[str, int]:
    """Fails when the files under `folder` break a cap. Returns `{"events": bytes, "total": bytes}`; `total` leaves out
    `media/` (`PHOTO_BUDGET`), `roads/` (`ROADS_CAP`), `osm/` (`OSM_CAP`) and `dress/img/` (`DRESS_IMAGE_CAP`)."""
    events_cap = EVENTS_CAP if events_cap is None else events_cap
    total_cap = TOTAL_CAP if total_cap is None else total_cap
    s = sizes(folder)
    events = {p: b for p, b in s.items() if p.startswith(EVENT_PREFIXES)}
    core = {p: b for p, b in s.items() if not p.startswith(OUTSIDE_TOTAL)}
    totals = {"events": sum(events.values()), "total": sum(core.values())}
    if totals["events"] > events_cap:
        raise BudgetError(f"events are {totals['events']:,} B, over the {events_cap:,} B events budget (a page performance "
                          f"budget and a share of the total cap, not a host limit); largest: {largest(events)}")
    if s.get(PLACES_PATH, 0) > PLACES_RESERVE:
        raise BudgetError(f"{PLACES_PATH} is {s[PLACES_PATH]:,} B, over its {PLACES_RESERVE:,} B reserve "
                          "(budget.PLACES_RESERVE): the events cap was computed with less room than it takes")
    search = sum(b for p, b in s.items() if p.startswith(SEARCH_PREFIX))
    if search > SEARCH_RESERVE:
        raise BudgetError(f"search/ is {search:,} B, over its {SEARCH_RESERVE:,} B reserve (budget.SEARCH_RESERVE): "
                          "the events cap was computed with less room than it takes")
    cosmos = sum(b for p, b in s.items() if p.startswith(COSMOS_PREFIX))
    if cosmos > COSMOS_RESERVE:
        raise BudgetError(f"cosmos/ is {cosmos:,} B, over its {COSMOS_RESERVE:,} B reserve (budget.COSMOS_RESERVE): "
                          "the events cap was computed with less room than it takes")
    paleo = sum(b for p, b in s.items() if p.startswith(PALEO_PREFIX))
    if paleo > PALEO_CAP:
        raise BudgetError(f"paleo/ is {paleo:,} B, over its {PALEO_CAP:,} B cap (budget.PALEO_CAP)")
    pbdb = sum(b for p, b in s.items() if p.startswith(PBDB_PREFIX))
    if pbdb > PBDB_CAP:
        raise BudgetError(f"pbdb/ is {pbdb:,} B, over its {PBDB_CAP:,} B cap (budget.PBDB_CAP)")
    life = sum(b for p, b in s.items() if p.startswith(LIFE_PREFIX))
    if life > LIFE_CAP:
        raise BudgetError(f"life/ is {life:,} B, over its {LIFE_CAP:,} B cap (budget.LIFE_CAP)")
    flows = sum(b for p, b in s.items() if p.startswith(FLOWS_PREFIX))
    if flows > FLOWS_CAP:
        raise BudgetError(f"flows/ is {flows:,} B, over its {FLOWS_CAP:,} B cap (budget.FLOWS_CAP)")
    roads = sum(b for p, b in s.items() if p.startswith(ROADS_PREFIX))
    if roads > ROADS_CAP:
        raise BudgetError(f"roads/ is {roads:,} B, over its {ROADS_CAP:,} B cap (budget.ROADS_CAP)")
    osm = sum(b for p, b in s.items() if p.startswith(OSM_PREFIX))
    if osm > OSM_CAP:
        raise BudgetError(f"osm/ is {osm:,} B, over its {OSM_CAP:,} B cap (budget.OSM_CAP)")
    journeys = sum(b for p, b in s.items() if p.startswith(JOURNEYS_PREFIX))
    if journeys > JOURNEYS_CAP:
        raise BudgetError(f"journeys/ is {journeys:,} B, over its {JOURNEYS_CAP:,} B cap (budget.JOURNEYS_CAP)")
    dress_json = sum(b for p, b in s.items() if p.startswith(DRESS_PREFIX) and not p.startswith(DRESS_IMG_PREFIX))
    if dress_json > DRESS_JSON_CAP:
        raise BudgetError(f"dress/ is {dress_json:,} B without its images, over its {DRESS_JSON_CAP:,} B cap (budget.DRESS_JSON_CAP)")
    dress_images = sum(b for p, b in s.items() if p.startswith(DRESS_IMG_PREFIX))
    if dress_images > DRESS_IMAGE_CAP:
        raise BudgetError(f"dress/img/ is {dress_images:,} B, over its {DRESS_IMAGE_CAP:,} B budget (budget.DRESS_IMAGE_CAP); "
                          f"largest: {largest({p: b for p, b in s.items() if p.startswith(DRESS_IMG_PREFIX)})}")
    media = sum(b for p, b in s.items() if p.startswith(MEDIA_PREFIX))
    if media > PHOTO_BUDGET:
        raise BudgetError(f"media/ is {media:,} B, over its {PHOTO_BUDGET:,} B budget (budget.PHOTO_BUDGET); "
                          f"largest: {largest({p: b for p, b in s.items() if p.startswith(MEDIA_PREFIX)})}")
    if totals["total"] > total_cap:
        raise BudgetError(f"public/data is {totals['total']:,} B, over the {total_cap:,} B cap; largest: {largest(core)}")
    if totals["total"] > WARN_TOTAL:
        print(f"WARNING: public/data is {totals['total']:,} B, over the {WARN_TOTAL:,} B ceiling checked for #150 "
              f"(not enforced; the {total_cap:,} B cap is); largest: {largest(core)}")
    return totals
