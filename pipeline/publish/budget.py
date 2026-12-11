"""The published-size caps (issue #53; lead's decisions of 2026-12-10 and 2026-12-11).

All of `public/data` is at most `TOTAL_CAP`. "Events" means `events/**` plus the detail shards
`details/**`, and its cap is computed per build (`events_cap`): the total cap, less the files that are
not events, less a reserve for the app build and one for `places.pmtiles`, and never above `EVENTS_CAP`.
MB is 1,000,000 bytes. The build fails above either cap and names the largest files.

On the 2026-12-10 snapshot the files that are not events (polity tiles and labels, basemap, change
years, sources) take 52,465,870 B, so the events part gets 19,534,130 B.
"""

from pathlib import Path

# Vercel Hobby caps one CLI deploy upload at 100 MB in total; owner to confirm, 2026-12-11.
# 80 MB of data leaves room for the app build under that upload limit.
TOTAL_CAP = 80_000_000
EVENTS_CAP = 35_000_000  # the ceiling of the events part, whatever room the total leaves
APP_BUILD_RESERVE = 3_000_000  # the app build next to the data in the same upload (about 3 MB today)
# places.pmtiles arrives with #53 PR 3, which measures it and replaces this estimate.
PLACES_RESERVE = 5_000_000
EVENT_PREFIXES = ("events/", "details/")
LARGEST = 5


class BudgetError(Exception):
    pass


def events_cap(other_bytes: int) -> int:
    """The events cap of a build whose files that are not events take `other_bytes`: what the total cap
    leaves after them and both reserves, never above `EVENTS_CAP`. Fails when nothing is left."""
    room = TOTAL_CAP - other_bytes - APP_BUILD_RESERVE - PLACES_RESERVE
    if room <= 0:
        raise BudgetError(f"the files that are not events take {other_bytes:,} B; with the {APP_BUILD_RESERVE:,} B app "
                          f"build and {PLACES_RESERVE:,} B places reserves, the {TOTAL_CAP:,} B cap leaves no room for events")
    return min(EVENTS_CAP, room)


def events_bytes(files: dict[str, bytes]) -> int:
    """Bytes of the files that count against the events cap, from `{path: bytes}`."""
    return sum(len(data) for path, data in files.items() if path.startswith(EVENT_PREFIXES))


def sizes(folder: Path) -> dict[str, int]:
    """`{relative path: bytes}` of every file under `folder`."""
    return {p.relative_to(folder).as_posix(): p.stat().st_size for p in sorted(folder.rglob("*")) if p.is_file()}


def other_bytes(folder: Path) -> int:
    """Bytes of the files under `folder` that are not events."""
    return sum(b for p, b in sizes(folder).items() if not p.startswith(EVENT_PREFIXES))


def largest(sizes_: dict[str, int], n: int = LARGEST) -> str:
    top = sorted(sizes_.items(), key=lambda kv: (-kv[1], kv[0]))[:n]
    return ", ".join(f"{p} {b:,} B" for p, b in top)


def check(folder: Path, events_cap: int | None = None, total_cap: int | None = None) -> dict[str, int]:
    """Fails when the files under `folder` break a cap. Returns `{"events": bytes, "total": bytes}`."""
    events_cap = EVENTS_CAP if events_cap is None else events_cap
    total_cap = TOTAL_CAP if total_cap is None else total_cap
    s = sizes(folder)
    events = {p: b for p, b in s.items() if p.startswith(EVENT_PREFIXES)}
    totals = {"events": sum(events.values()), "total": sum(s.values())}
    if totals["events"] > events_cap:
        raise BudgetError(f"events are {totals['events']:,} B, over the {events_cap:,} B cap; largest: {largest(events)}")
    if totals["total"] > total_cap:
        raise BudgetError(f"public/data is {totals['total']:,} B, over the {total_cap:,} B cap; largest: {largest(s)}")
    return totals
