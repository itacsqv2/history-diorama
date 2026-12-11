"""The published-size caps (issue #53, lead's decision from #49, approved 2026-12-10).

All of `public/data` is at most 60 MB and the events part at most 35 MB, where MB is 1,000,000 bytes
and "events" means `events/**` plus the detail shards `details/**`. The build fails above either cap
and names the largest files.
"""

from pathlib import Path

EVENTS_CAP = 35_000_000
TOTAL_CAP = 60_000_000
EVENT_PREFIXES = ("events/", "details/")
LARGEST = 5


class BudgetError(Exception):
    pass


def events_bytes(files: dict[str, bytes]) -> int:
    """Bytes of the files that count against the events cap, from `{path: bytes}`."""
    return sum(len(data) for path, data in files.items() if path.startswith(EVENT_PREFIXES))


def sizes(folder: Path) -> dict[str, int]:
    """`{relative path: bytes}` of every file under `folder`."""
    return {p.relative_to(folder).as_posix(): p.stat().st_size for p in sorted(folder.rglob("*")) if p.is_file()}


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
