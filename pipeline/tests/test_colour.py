"""Colour slots (design 3.6 "Colours"): touching polities differ (AC-17, INV-6), 13-clique fails (AC-29).

The build-level checks (every tile and label copy carries its polity's slot, and tile rows validate as
`TemporalGeometry`) are in `test_era.py`, which already builds the fixtures once.
"""

import pytest
import shapely

from pipeline import build
from pipeline.fetch.sources import CLIOPATRIA_FILE, FIXTURES
from pipeline.polities import colour, era


def row(name: str, f: int, t: int, geometry, entity: str | None = None, agg: int = 0) -> era.Row:
    return era.Row(id=f"geo:{name}-{f}", entity=entity or f"test:{name.lower()}", qid=None, name=name, f=f, t=t,
                   agg=agg, row_key=f"{name}|{f}|{t - 1}", area=1, geometry=shapely.MultiPolygon([geometry]))


def square(x: float, y: float = 0, size: float = 1):
    return shapely.box(x, y, x + size, y + size)


@pytest.fixture(scope="module")
def fixture_rows() -> list[era.Row]:
    return era.read_rows(FIXTURES / CLIOPATRIA_FILE)


@pytest.fixture(scope="module")
def fixture_colouring(fixture_rows) -> tuple[list[tuple[int, int]], colour.Colouring]:
    pairs = colour.touching_rows(fixture_rows)
    return pairs, colour.assign(fixture_rows, pairs)


# --- AC-17 / INV-6 on the full fixture graph ---

def test_no_two_touching_rows_that_overlap_in_time_share_a_slot_on_the_fixtures(fixture_rows, fixture_colouring):
    pairs, colouring = fixture_colouring
    assert len(pairs) > 1000 and colouring.edges > 500  # the graph is real, not trivially empty
    assert colouring.conflicts == []
    for i, j in pairs:
        a, b = fixture_rows[i], fixture_rows[j]
        assert a.f < b.t and b.f < a.t and a.entity != b.entity
        assert colouring.slots[a.entity] != colouring.slots[b.entity], (a.row_key, b.row_key)
    assert set(colouring.slots.values()) <= set(range(colour.SLOTS))
    assert colouring.slots.keys() == {r.entity for r in fixture_rows}


def test_milan_and_venice_differ_in_the_1450s(fixture_rows, fixture_colouring):
    """The spike's hash gave both one colour in its 1450 North Italy screenshot. (Fixture Milan pauses 1450-1452.)"""
    _, colouring = fixture_colouring
    at_1460 = {r.name: colouring.slots[r.entity] for r in fixture_rows if r.f <= 1460 < r.t}
    assert at_1460["Duchy of Milan"] != at_1460["Republic of Venice"]


# --- The rules of the graph ---

def test_greedy_takes_the_smallest_free_slot_in_order_of_first_appearance():
    # A, B, C in a row of touching squares; C touches only B, so it can reuse A's slot.
    rows = sorted([row("A", 1400, 1500, square(0)), row("B", 1410, 1500, square(1)), row("C", 1420, 1500, square(2))],
                  key=lambda r: (r.f, r.id))
    c = colour.assign(rows)
    assert c.slots == {"test:a": 0, "test:b": 1, "test:c": 0} and c.edges == 2 and c.used == 2


def test_a_polity_keeps_one_slot_for_its_whole_life_and_every_later_neighbour_avoids_it():
    # A has two rows. Its second row touches C; B touched its first. One slot covers both rows.
    rows = [row("A", 1400, 1450, square(0), entity="test:a"), row("B", 1400, 1450, square(1)),
            row("A", 1450, 1500, square(0), entity="test:a"), row("C", 1450, 1500, square(-1))]
    rows.sort(key=lambda r: (r.f, r.id))
    c = colour.assign(rows)
    assert c.slots["test:a"] == 0 and c.slots["test:b"] == 1 and c.slots["test:c"] == 1
    assert c.conflicts == []


def test_rows_that_touch_but_never_coexist_are_not_neighbours():
    # Half-open validity: [1400, 1450) and [1450, 1500) share no year.
    rows = [row("A", 1400, 1450, square(0)), row("B", 1450, 1500, square(1))]
    assert colour.touching_rows(rows) == []
    assert colour.assign(rows).slots == {"test:a": 0, "test:b": 0}


def test_rows_that_share_one_year_are_neighbours():
    # [1400, 1451) and [1450, 1500) both hold 1450.
    rows = [row("A", 1400, 1451, square(0)), row("B", 1450, 1500, square(1))]
    assert colour.touching_rows(rows) == [(0, 1)]
    assert colour.assign(rows).slots == {"test:a": 0, "test:b": 1}


def test_touching_rows_matches_a_brute_force_check_on_real_rows(fixture_rows):
    """An O(n²) oracle on 200 real rows, so AC-17 does not rest only on the pairs `touching_rows` finds."""
    rows = [r for r in fixture_rows if 1440 <= r.f < 1520][:200]
    assert len(rows) == 200
    expected = sorted(
        (i, j) for i in range(len(rows)) for j in range(i + 1, len(rows))
        if not rows[i].agg and not rows[j].agg and rows[i].entity != rows[j].entity
        and rows[i].f < rows[j].t and rows[j].f < rows[i].t
        and shapely.distance(rows[i].geometry, rows[j].geometry) <= colour.TOUCH_DEGREES)
    assert len(expected) > 50
    assert colour.touching_rows(rows) == expected

def test_rows_far_apart_are_not_neighbours_and_a_hand_drawn_sliver_still_touches():
    far = [row("A", 1400, 1500, square(0)), row("B", 1400, 1500, square(5))]
    assert colour.touching_rows(far) == []
    gap = colour.TOUCH_DEGREES / 2
    near = [row("A", 1400, 1500, square(0)), row("B", 1400, 1500, square(1 + gap))]
    assert colour.touching_rows(near) == [(0, 1)]


def test_aggregate_outlines_take_no_part_in_the_graph():
    # "(Empire)" overlaps both members but has no fill, so it constrains nobody.
    rows = [row("(Empire)", 1400, 1500, square(0, size=3), agg=1), row("A", 1400, 1500, square(0)),
            row("B", 1400, 1500, square(2))]
    assert colour.touching_rows(rows) == []
    assert set(colour.assign(rows).slots.values()) == {0}


# --- AC-29: more than 12 slots fails the build, listing the rows ---

def clique(n: int) -> list[era.Row]:
    """`n` rows of different polities that all overlap at the origin, at the same time."""
    return [row(f"P{k:02d}", 1400, 1500, square(-0.5 + k * 0.01, -0.5)) for k in range(n)]


def test_a_12_clique_fits_the_palette():
    c = colour.assign(clique(12))
    assert c.conflicts == [] and c.used == 12 and c.edges == 66
    colour.check(c, clique(12))


def test_a_13_clique_fails_and_lists_the_conflicting_rows():
    rows = clique(13)
    c = colour.assign(rows)
    # The 13th polity takes the least-used slot (0) and collides with the first.
    assert c.slots["test:p12"] == 0
    assert c.conflicts == [colour.Conflict("geo:P00-1400", "geo:P12-1400", 0)]
    with pytest.raises(colour.ColourError, match=r"1 pairs of touching rows need more than 12 colour slots") as e:
        colour.check(c, rows)
    assert "P00|1400|1499 and P12|1400|1499 share slot 0" in str(e.value)
    assert isinstance(e.value, ValueError)  # so `pipeline.build` reports it and exits 1


def test_the_fixture_build_fails_and_names_rows_when_the_palette_is_too_small(tmp_path, monkeypatch, capsys):
    """AC-29 end to end: `pipeline.build` exits 1 before writing anything. A 2-slot palette forces it."""
    monkeypatch.setattr(colour, "SLOTS", 2)
    out = tmp_path / "data"
    assert build.main(["--fixtures", "--out", str(out)]) == 1
    err = capsys.readouterr().err
    assert "data:fixtures FAILED:" in err and "need more than 2 colour slots" in err and " share slot " in err
    assert not out.exists()


# --- Determinism (INV-8): the same rows give the same slots ---

def test_the_same_rows_give_the_same_slots_whatever_order_the_pairs_arrive_in(fixture_rows, fixture_colouring):
    pairs, colouring = fixture_colouring
    again = colour.assign(fixture_rows, list(reversed(pairs)))
    assert again == colouring
    assert colour.assign(fixture_rows) == colouring
