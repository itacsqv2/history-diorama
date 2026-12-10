"""`atomic.replace` retries a rename that Windows refuses for a moment (issue #49)."""

import os

import pytest

from pipeline import atomic


def test_a_rename_refused_twice_then_allowed_succeeds(tmp_path, monkeypatch):
    src, dest = tmp_path / "state.json.part", tmp_path / "state.json"
    src.write_text("new", encoding="utf-8")
    dest.write_text("old", encoding="utf-8")
    real, calls, pauses = os.replace, [], []

    def flaky(a, b):
        calls.append((a, b))
        if len(calls) <= 2:
            raise PermissionError(5, "Access is denied", str(a))
        real(a, b)

    monkeypatch.setattr(atomic.os, "replace", flaky)
    atomic.replace(src, dest, sleep=pauses.append)
    assert len(calls) == 3 and pauses == [0.05, 0.1]
    assert dest.read_text(encoding="utf-8") == "new" and not src.exists()


def test_a_rename_refused_every_time_raises_after_ten_tries(tmp_path, monkeypatch):
    calls, pauses = [], []

    def refused(a, b):
        calls.append(a)
        raise PermissionError(5, "Access is denied", str(a))

    monkeypatch.setattr(atomic.os, "replace", refused)
    with pytest.raises(PermissionError):
        atomic.replace(tmp_path / "a", tmp_path / "b", sleep=pauses.append)
    assert len(calls) == 10 and len(pauses) == 9
    assert all(0.05 <= p <= 0.2 for p in pauses)


def test_other_errors_are_not_retried(tmp_path):
    with pytest.raises(FileNotFoundError):
        atomic.replace(tmp_path / "absent", tmp_path / "b", sleep=lambda s: pytest.fail("retried"))
