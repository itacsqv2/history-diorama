"""The publish report (issue #53): what the selection kept and dropped, so a reader can see the cut is
balanced by region and century and not a plain global top-N. `build.py` prints `summary_lines`."""

from collections import Counter

from . import select


def by(events: list[dict], key) -> dict:
    return dict(sorted(Counter(key(e) for e in events).items()))


def build_report(staged: int, early: list[dict], kept: list[dict], dropped: list[dict], protected: dict[str, int],
                 k: int, bytes_before: int, bytes_after: int, chunks_) -> dict:
    min_score: dict[str, float] = {}
    for e in kept:
        g = "{}:{}".format(*select.group_of(e))
        min_score[g] = min(min_score.get(g, 1.0), e["relevance"]["score"])
    return {
        "staged": staged,
        "beforeFirstYear": len(early),
        "protected": protected,
        "k": k,
        "kept": len(kept),
        "dropped": len(dropped),
        "eventsBytesBefore": bytes_before,
        "eventsBytes": bytes_after,
        "droppedByRegion": by(dropped, lambda e: e["region"]),
        "droppedByCentury": by(dropped, select.century),
        "keptByRegion": by(kept, lambda e: e["region"]),
        "keptByCentury": by(kept, select.century),
        "minKeptScore": dict(sorted(min_score.items())),
        "chunks": sum(not c["long"] for c in chunks_.index),
        "longChunks": sum(c["long"] for c in chunks_.index),
        "longDropped": {key: len(ids) for key, ids in sorted(chunks_.long_drops.items())},
    }


def counts(d: dict) -> str:
    return ", ".join(f"{k} {v}" for k, v in d.items()) or "none"


def summary_lines(rep: dict) -> list[str]:
    p = rep["protected"]
    return [
        f"events published: {rep['kept']:,} of {rep['staged']:,} staged; K = {rep['k']:,}, {rep['dropped']:,} dropped "
        f"by relevance; {rep['beforeFirstYear']:,} before -3399 dropped",
        f"  protected: {p['ac']:,} AC, {p['floor']:,} region floor",
        f"  events bytes: {rep['eventsBytesBefore']:,} before selection, {rep['eventsBytes']:,} published",
        f"  chunks: {rep['chunks']} regular, {rep['longChunks']} long-items; long items dropped from a full chunk: "
        f"{counts(rep['longDropped'])}",
        f"  dropped by region: {counts(rep['droppedByRegion'])}",
        f"  dropped by century: {counts(rep['droppedByCentury'])}",
    ]
