"""Every Python test runs with the network blocked except loopback (design 3.5; `pipeline/offline.py`)."""

import pytest

from pipeline import offline


@pytest.fixture(autouse=True)
def _offline():
    offline.install()
    yield
