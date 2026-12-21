"""The licence filter: an object is kept only when its own record says CC0 or public domain (issue #280).

The dataset-level statement ("the Met waives all rights under CC0") is not enough. Each record is read:

- Met: the `Is Public Domain` column of the CSV, and `isPublicDomain` of the object API, must both be true. The Met
  publishes images only for these, and states them under CC0, so the licence is CC0-1.0.
- Cleveland: `share_license_status` must be `CC0`.

Anything else, or a missing field, drops the record. The result is an SPDX id and the licence page, never a guess.
"""

PD = ("LicenseRef-PublicDomain", "https://creativecommons.org/publicdomain/mark/1.0/")
CC0 = ("CC0-1.0", "https://creativecommons.org/publicdomain/zero/1.0/")
LICENSES = (PD[0], CC0[0])


def met_licence(is_public_domain) -> tuple[str, str] | None:
    """The Met's licence for a CSV string (`True`) or an API boolean: CC0, the Met's own statement for its open-access images."""
    return CC0 if str(is_public_domain).strip().casefold() == "true" else None


def cleveland_licence(status) -> tuple[str, str] | None:
    return CC0 if isinstance(status, str) and status.strip().casefold() == "cc0" else None
