"""The venv pin check (`pipeline/pins.py`, run by `scripts/python.mjs`): drift fails loudly."""

from importlib.metadata import version

from pipeline import pins


def test_the_repository_venv_matches_its_pins():
    assert pins.drift() == []


def test_a_wrong_version_a_missing_package_and_a_loose_pin_are_reported(tmp_path):
    req = tmp_path / "requirements.txt"
    req.write_text("\n".join([
        "# comment",
        f"pytest=={version('pytest')}",
        "jsonschema==0.0.1",
        "no-such-package-diorama==1.0",
        "numpy>=1",
        'colorama==0.0.1; sys_platform == "no-such-platform"',
    ]), encoding="utf-8")
    assert pins.drift(req) == [
        f"jsonschema: installed {version('jsonschema')}, pinned 0.0.1",
        "no-such-package-diorama: not installed, pinned 1.0",
        "numpy: not pinned with == in requirements.txt",
    ]
