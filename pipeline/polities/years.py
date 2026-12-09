"""Cliopatria years to astronomical years (design 3.2, 3.6).

Cliopatria v0.2.2 writes signed historical years: `-N` is N BCE, so 1 BCE is `-1` and there is no
year 0 (evidence in design 3.6). DIORAMA counts in astronomical years, where 1 BCE is 0. So a
negative Cliopatria year moves up by one and a positive year stays.

Cliopatria still writes `ToYear = 0` on five rows (Roman Empire -14 to 0, then 1 to 5). It computes
a row's `ToYear` as the next row's `FromYear` minus one, so 0 there means "the year before 1 CE",
which is 1 BCE: astronomical 0. The same rule gives that, because `astronomical(0) == 0`.
A `FromYear` of 0 has no such reading, and the data has none, so it is rejected instead of guessed.
"""


def astronomical(year: int) -> int:
    """A Cliopatria year as an astronomical year: -100 (100 BCE) gives -99; 0 and -1 give 0; 1500 stays."""
    if type(year) is not int:
        raise TypeError(f"Cliopatria years are integers, got {year!r}")
    return year + 1 if year < 0 else year


def validity(from_year: int, to_year: int) -> tuple[int, int]:
    """Inclusive Cliopatria `[FromYear, ToYear]` as the half-open astronomical `[f, t)`."""
    if from_year == 0:
        raise ValueError("FromYear 0 is not a year in Cliopatria's numbering (1 BCE is -1)")
    if to_year < from_year:
        raise ValueError(f"ToYear {to_year} is before FromYear {from_year}")
    return astronomical(from_year), astronomical(to_year) + 1
