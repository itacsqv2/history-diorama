"""Checks that the installed Python packages match `pipeline/requirements.txt` exactly.

    python -m pipeline.pins    # prints each drift and exits 1; silent and 0 when every pin matches

`scripts/python.mjs` runs it before `test:py` and the `data*` scripts, so a stale venv fails loudly
instead of testing with versions nobody pinned. Uses the standard library and `packaging` only.
"""

import sys
from importlib.metadata import PackageNotFoundError, version
from pathlib import Path

from packaging.requirements import Requirement

REQUIREMENTS = Path(__file__).resolve().parent / "requirements.txt"


def drift(requirements: Path = REQUIREMENTS) -> list[str]:
    """One line per pin the environment does not meet. Pins whose marker does not apply are skipped."""
    problems = []
    for line in requirements.read_text(encoding="utf-8").splitlines():
        line = line.split("#", 1)[0].strip()
        if not line:
            continue
        req = Requirement(line)
        if req.marker is not None and not req.marker.evaluate():
            continue
        pinned = [s.version for s in req.specifier if s.operator == "=="]
        if len(pinned) != 1:
            problems.append(f"{req.name}: not pinned with == in {requirements.name}")
            continue
        try:
            installed = version(req.name)
        except PackageNotFoundError:
            problems.append(f"{req.name}: not installed, pinned {pinned[0]}")
            continue
        if installed != pinned[0]:
            problems.append(f"{req.name}: installed {installed}, pinned {pinned[0]}")
    return problems


if __name__ == "__main__":
    found = drift()
    for p in found:
        print(p, file=sys.stderr)
    sys.exit(1 if found else 0)
