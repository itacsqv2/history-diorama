"""The publish report (issue #53): what the selection kept and dropped, so a reader can see the cut is
balanced by region and century and not a plain global top-N, and the score spread and Italian-title share
per region and century of the events that ship (design 3.10, #146). `build.py` prints `summary_lines`."""

from collections import Counter

from pipeline.events import report as stage_report

from . import select


def by(events: list[dict], key) -> dict:
    return dict(sorted(Counter(key(e) for e in events).items()))


def build_report(staged: int, early: list[dict], kept: list[dict], dropped: list[dict], protected: dict[str, int],
                 k: int, k_minus_one_fits: bool, bytes_before: int, bytes_after: int, chunks_,
                 scores: dict[str, float]) -> dict:
    """`kept` is what the chunks hold; `dropped` is what the K search dropped. An event dropped from every
    full long-items chunk it belongs to is in neither, and is counted in `droppedFromLongChunks`."""
    min_score: dict[str, float] = {}
    for e in kept:
        g = "{}:{}".format(*select.group_of(e))
        min_score[g] = min(min_score.get(g, 1.0), scores[e["id"]])
    return {
        "staged": staged,
        "beforeFirstYear": len(early),
        "protected": protected,
        "k": k,
        "kMinusOneFits": k_minus_one_fits,
        "kept": len(kept),
        "dropped": len(dropped),
        "droppedFromLongChunks": staged - len(early) - len(kept) - len(dropped),
        "eventsBytesBefore": bytes_before,
        "eventsBytes": bytes_after,
        "droppedByRegion": by(dropped, lambda e: e["region"]),
        "droppedByCentury": by(dropped, select.century),
        "keptByRegion": by(kept, lambda e: e["region"]),
        "keptByCentury": by(kept, select.century),
        "minKeptScore": dict(sorted(min_score.items())),
        "byRegionCentury": stage_report.by_region_century(kept),
        # The events that ship, overall and per century (#161). The stage report's `italianTitles` counts the staged events.
        "italianTitles": stage_report.italian_titles(kept),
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
        f"  K search assumes the size shrinks as K grows; K - 1 fits: {'YES, the assumption failed' if rep['kMinusOneFits'] else 'no'}",
        f"  events bytes: {rep['eventsBytesBefore']:,} before selection, {rep['eventsBytes']:,} published",
        f"  chunks: {rep['chunks']} regular, {rep['longChunks']} long-items; long items dropped from a full chunk: "
        f"{counts(rep['longDropped'])}; dropped from every chunk they belong to: {rep['droppedFromLongChunks']:,}",
        f"  dropped by region: {counts(rep['droppedByRegion'])}",
        f"  dropped by century: {counts(rep['droppedByCentury'])}",
        f"  Italian titles (published): {rep['italianTitles']['withIt']:,} of {rep['italianTitles']['events']:,} "
        f"({rep['italianTitles']['share']:.1%})",
        f"  minimum kept selection score per region:century group: "
        f"{counts({g: f'{v:.4f}' for g, v in rep['minKeptScore'].items()})}",
        *stage_report.region_century_lines(rep["byRegionCentury"]),
        *detail_lines(rep),
    ]


def detail_lines(rep: dict) -> list[str]:
    """The detail-shard part of the summary (#53 PR 2), when the report has it."""
    if "detailsBytes" not in rep:
        return []
    p = rep["published"]
    return [
        f"  details: {p['events']:,} events, {p['places']:,} places, {p['people']:,} people, {p['entities']:,} entities; "
        f"descriptions cut to it, en, mul: {'yes' if rep['descriptionsTrimmed'] else 'no'}",
        f"  bytes: events/** {rep['chunkBytes']:,}, details/** {rep['detailsBytes']:,}, against an events cap of "
        f"{rep['eventsCap']:,}",
        f"  entity member and parent names no overlapping POLITY row carries: {rep['unresolvedEntityNames']:,}",
        f"  entities: {rep['relationRows']:,} RELATION rows add nothing; {rep['mixedEntities']:,} entities with POLITY "
        f"and RELATION rows use their POLITY rows; relation-only entity: {rep['relationOnlyEntities']:,} without a "
        f"record, removed from {rep['relationOnlyEvents']:,} events",
        *spatial_lines(rep),
        *place_lines(rep),
    ]


def spatial_lines(rep: dict) -> list[str]:
    """The spatial part of the summary (#125), when the report has it."""
    if "spatial" not in rep:
        return []
    s = rep["spatial"]
    return [f"  spatialEvents: {s['entries']:,} events in {s['entities']:,} entities, {s['ranges']:,} year ranges, "
            f"{s['bytes']:,} B of details/**; matched in {rep.get('spatialSeconds', 0):.1f} s"]


def place_lines(rep: dict) -> list[str]:
    """The places-archive part of the summary (#53 PR 3), when the report has it."""
    if "placeTiles" not in rep:
        return []
    p = rep["placeTiles"]
    return [f"  places.pmtiles: {p['places']:,} places at zoom 11, {p['bytes']:,} B; n not English: {p['notEnglish']:,} "
            f"({counts(p['byLanguage'])}); with an Italian name: {p['italian']:,}; only an Italian label: {p['italianOnly']:,}"]
