"""The offline guard (design 3.5: builds and tests never reach the network)."""

import socket
import urllib.request
from urllib.error import URLError

import pytest

from pipeline import build, offline
from pipeline.tests.loopback import Loopback


def test_the_guard_is_installed_for_every_test():
    assert offline.installed()


@pytest.mark.parametrize("host", ["example.org", "www.wikidata.org", "8.8.8.8", "2001:4860:4860::8888"])
def test_external_hosts_are_blocked(host):
    with pytest.raises(offline.NetworkBlocked):
        socket.getaddrinfo(host, 443)
    with pytest.raises(offline.NetworkBlocked):
        socket.gethostbyname(host)


def test_a_raw_connect_to_an_external_address_is_blocked():
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s, pytest.raises(offline.NetworkBlocked):
        s.connect(("1.1.1.1", 443))
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s, pytest.raises(offline.NetworkBlocked):
        s.connect_ex(("93.184.215.14", 80))


def test_urllib_cannot_reach_an_external_url():
    # The guard, not a real network failure, must be the cause.
    with pytest.raises(URLError) as e:
        urllib.request.urlopen("https://example.org/", timeout=5)
    assert isinstance(e.value.reason, offline.NetworkBlocked)


def test_udp_sendto_an_external_address_is_blocked():
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s, pytest.raises(offline.NetworkBlocked):
        s.sendto(b"x", ("8.8.8.8", 53))
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s, pytest.raises(offline.NetworkBlocked):
        s.sendto(b"x", 0, ("8.8.8.8", 53))
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
        assert s.sendto(b"x", ("127.0.0.1", 9)) == 1


def test_loopback_stays_open():
    with Loopback({"/ok": [(200, {}, b"ok")]}) as server:
        assert urllib.request.urlopen(f"{server.url}/ok", timeout=5).read() == b"ok"
        port = server.url.rsplit(":", 1)[1]
        assert urllib.request.urlopen(f"http://localhost:{port}/ok", timeout=5).read() == b"ok"


@pytest.mark.parametrize("host,loopback", [
    ("localhost", True), ("127.0.0.1", True), ("127.8.0.1", True), ("::1", True), ("[::1]", True), (None, True),
    ("example.org", False), ("10.0.0.1", False), ("localhost.example.org", False), ("", False),
])
def test_loopback_detection(host, loopback):
    assert offline.is_loopback(host) is loopback


def test_the_fixture_build_passes_under_the_guard(tmp_path, stub_tiles):
    # The fixture build is what verify runs; it must not need the network.
    assert build.main(["--fixtures", "--out", str(tmp_path / "data")]) == 0
    assert (tmp_path / "data" / "sources.json").is_file()
