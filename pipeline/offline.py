"""Network guard for offline builds and tests (design 3.5: builds run from the snapshot, offline).

`install()` makes DNS lookups and socket connects raise `NetworkBlocked` for any host that is not
loopback. Loopback stays open so tests can run local HTTP servers. The build installs the guard
after the snapshot step; `pipeline/tests/conftest.py` installs it for every test.

Scope. The guard patches the `socket` module: `getaddrinfo`, `gethostbyname`, `gethostbyname_ex`,
and `socket.connect`, `connect_ex` and `sendto` for IPv4 and IPv6. It does not cover:

- reverse DNS (`gethostbyaddr`, `getnameinfo`), which reveals nothing but a lookup;
- names bound before `install()` (`from socket import getaddrinfo` in a module imported earlier),
  and sockets created through `_socket` directly;
- native code: GDAL (pyogrio) and PROJ open their own connections. The build passes GDAL local
  file paths only and never a `/vsicurl/` or URL path, and PROJ's network access is off by default.

It is a tripwire for Python code that tries the network by mistake, not a sandbox.
"""

import ipaddress
import socket

_LOOPBACK_NAMES = {"localhost"}


class NetworkBlocked(OSError):
    pass


def is_loopback(host) -> bool:
    if host is None:
        return True  # getaddrinfo(None, port) asks for a local bind address
    if isinstance(host, bytes):
        host = host.decode("ascii", "replace")
    host = str(host).strip("[]").lower()
    if host in _LOOPBACK_NAMES:
        return True
    try:
        return ipaddress.ip_address(host.split("%", 1)[0]).is_loopback
    except ValueError:
        return False


def _blocked(what: str, host) -> NetworkBlocked:
    return NetworkBlocked(f"offline: {what} of {host!r} blocked; builds and tests use the snapshot or fixtures only")


_saved: dict | None = None


def install() -> None:
    """Blocks non-loopback DNS lookups and connects in this process. Safe to call twice."""
    global _saved
    if _saved is not None:
        return
    _saved = {
        "getaddrinfo": socket.getaddrinfo,
        "gethostbyname": socket.gethostbyname,
        "gethostbyname_ex": socket.gethostbyname_ex,
        "connect": socket.socket.connect,
        "connect_ex": socket.socket.connect_ex,
        "sendto": socket.socket.sendto,
    }
    saved = _saved

    def getaddrinfo(host, *args, **kwargs):
        if not is_loopback(host):
            raise _blocked("DNS lookup", host)
        return saved["getaddrinfo"](host, *args, **kwargs)

    def gethostbyname(host):
        if not is_loopback(host):
            raise _blocked("DNS lookup", host)
        return saved["gethostbyname"](host)

    def gethostbyname_ex(host):
        if not is_loopback(host):
            raise _blocked("DNS lookup", host)
        return saved["gethostbyname_ex"](host)

    def check(sock, address):
        if sock.family in (socket.AF_INET, socket.AF_INET6) and not is_loopback(address[0]):
            raise _blocked("connect", address[0])

    def connect(self, address):
        check(self, address)
        return saved["connect"](self, address)

    def connect_ex(self, address):
        check(self, address)
        return saved["connect_ex"](self, address)

    def sendto(self, data, *args):
        check(self, args[-1])  # sendto(data, address) or sendto(data, flags, address)
        return saved["sendto"](self, data, *args)

    socket.getaddrinfo = getaddrinfo
    socket.gethostbyname = gethostbyname
    socket.gethostbyname_ex = gethostbyname_ex
    socket.socket.connect = connect
    socket.socket.connect_ex = connect_ex
    socket.socket.sendto = sendto


def uninstall() -> None:
    global _saved
    if _saved is None:
        return
    socket.getaddrinfo = _saved["getaddrinfo"]
    socket.gethostbyname = _saved["gethostbyname"]
    socket.gethostbyname_ex = _saved["gethostbyname_ex"]
    socket.socket.connect = _saved["connect"]
    socket.socket.connect_ex = _saved["connect_ex"]
    socket.socket.sendto = _saved["sendto"]
    _saved = None


def installed() -> bool:
    return _saved is not None
