"""HTTP for the refresh and the snapshot download, with the Python standard library only.

Every request sends `USER_AGENT`: the public repository URL as the contact, never a person or an
email address (Wikimedia User-Agent policy; issue #4, answer 2).
"""

import email.utils
import hashlib
import http.client
import json
import re
import threading
import time
from datetime import UTC, datetime
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

from pipeline import atomic

USER_AGENT = "DIORAMA-data-refresh/1.0 (+https://github.com/itacsqv2/history-diorama)"
DOWNLOAD_TRIES = 3
CHUNK = 1 << 20
# A server asking for a longer wait than this is treated as a failure, not waited out.
MAX_RETRY_AFTER = 300.0


class FetchError(Exception):
    """A failure the caller reports and exits 1 on."""


class NotFound(FetchError):
    pass


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        while chunk := fh.read(CHUNK):
            h.update(chunk)
    return h.hexdigest()


class TooLarge(FetchError):
    pass


def content_length(url: str, value: str | None) -> int | None:
    """The `Content-Length` header as a number. A value that is not a plain decimal raises `FetchError`."""
    if value is None:
        return None
    if not re.fullmatch(r"[0-9]+", value.strip()):
        raise FetchError(f"{url}: Content-Length {value!r} is not a number")
    return int(value)


def download(url: str, dest: Path, sha256: str | None = None, *, max_bytes: int | None = None,
             tries: int = DOWNLOAD_TRIES, sleep=time.sleep, timeout: float = 120, on_retry_after=None) -> dict:
    """Downloads `url` to `dest` through `dest.part` and returns `{"sha256", "bytes"}`.

    The file is renamed into place only when complete and, if `sha256` is given, matching. A network
    error or a short body is retried up to `tries` times. A 4xx answer fails at once; a 404 raises
    `NotFound`. A checksum mismatch deletes the file and is never retried: the bytes arrived intact
    and are simply not the locked ones. With `max_bytes` (the locked size), a body that grows past it,
    or a `Content-Length` above it, aborts at once and is not retried, so a wrong asset cannot fill the disk.
    A `Content-Length` that is not a number also fails at once.
    """
    dest.parent.mkdir(parents=True, exist_ok=True)
    part = dest.with_name(dest.name + ".part")
    last: Exception | None = None
    for attempt in range(1, tries + 1):
        try:
            h, n = hashlib.sha256(), 0
            with urlopen(Request(url, headers={"User-Agent": USER_AGENT}), timeout=timeout) as r, open(part, "wb") as fh:
                expected = content_length(url, r.headers.get("Content-Length"))
                if max_bytes is not None and expected is not None and expected > max_bytes:
                    raise TooLarge(f"{url}: Content-Length {expected} is over the locked {max_bytes} bytes")
                while chunk := r.read(CHUNK):
                    n += len(chunk)
                    if max_bytes is not None and n > max_bytes:
                        raise TooLarge(f"{url}: more than the locked {max_bytes} bytes; download aborted")
                    h.update(chunk)
                    fh.write(chunk)
            if expected is not None and n != expected:
                raise http.client.IncompleteRead(b"", expected - n)
            break
        except FetchError:
            # Too large, or an unreadable Content-Length: neither is retried.
            part.unlink(missing_ok=True)
            raise
        except HTTPError as e:
            part.unlink(missing_ok=True)
            if e.code == 404:
                raise NotFound(f"{url}: HTTP 404 Not Found") from e
            if 400 <= e.code < 500 and e.code != 429:
                raise FetchError(f"{url}: HTTP {e.code} {e.reason}") from e
            last = e
            if e.code in (429, 503):  # the server asked us to slow down: wait what it says (bounded), else the backoff below
                asked = retry_after_seconds(e.headers.get("Retry-After") if e.headers else None)
                if asked is not None and attempt < tries:
                    if asked > MAX_RETRY_AFTER:
                        raise FetchError(f"{url}: HTTP {e.code}, Retry-After {asked:.0f} s is over {MAX_RETRY_AFTER:.0f} s") from e
                    if on_retry_after:  # tell the caller's shared pace, so its other threads wait too
                        on_retry_after(asked)
                    sleep(asked)
                    continue
        except (URLError, OSError, http.client.HTTPException) as e:
            part.unlink(missing_ok=True)
            last = e
        if attempt == tries:
            raise FetchError(f"{url}: {type(last).__name__}: {last} (gave up after {tries} tries)") from last
        sleep(2 ** attempt)
    digest = h.hexdigest()
    if sha256 is not None and digest != sha256:
        part.unlink(missing_ok=True)
        raise FetchError(f"{url}: sha256 {digest} does not match the locked {sha256}; the file was deleted")
    atomic.replace(part, dest)
    return {"sha256": digest, "bytes": n}


def retry_after_seconds(value: str | None, now: datetime | None = None) -> float | None:
    """Reads a `Retry-After` header: delay seconds or an HTTP date. Returns None when absent or unreadable."""
    if not value:
        return None
    value = value.strip()
    if value.isdigit():
        return float(value)
    try:
        when = email.utils.parsedate_to_datetime(value)
    except (TypeError, ValueError):
        return None
    return max(0.0, (when - (now or datetime.now(UTC))).total_seconds())


class RequestCap(FetchError):
    """The refresh reached a request cap (issue #49). Nothing more is sent."""


class QueryTimeout(FetchError):
    """The query service gave up on a query (HTTP 500 with a TimeoutException, 504, or a read timeout).

    Raised at once, without a retry, so the caller can split the query instead of repeating it."""


def is_query_timeout(code: int, body: bytes) -> bool:
    return code == 504 or (code == 500 and b"TimeoutException" in body)


class PoliteClient:
    """JSON GETs for the Wikimedia APIs and the NOAA HazEL API: one request at a time, `interval` seconds apart.

    On HTTP 429 or 503, or a `maxlag` error body, it waits for `Retry-After` when the server sends
    one, else `5 * 2**(attempt-1)` seconds (5 to 80 s), and gives up after `tries` attempts. A
    `Retry-After` above `MAX_RETRY_AFTER` (300 s) fails at once instead of stalling the refresh.

    Every attempt counts as a request of its `kind` (`api`, `sparql`, or `noaa`, which `noaa.client`
    seeds) in `counts`. With `limits[kind]`, an attempt past the limit raises `RequestCap` before anything is sent.
    """

    def __init__(self, *, interval: float = 1.0, tries: int = 5, timeout: float = 60,
                 sleep=time.sleep, clock=time.monotonic, limits: dict[str, int] | None = None,
                 counts: dict[str, int] | None = None):
        self.interval, self.tries, self.timeout = interval, tries, timeout
        self.sleep, self.clock = sleep, clock
        self._last: float | None = None
        self._turn = threading.Lock()  # the pace holds across the threads that share a client (#279)
        self.limits = dict(limits or {})
        self.counts = {"api": 0, "sparql": 0, **(counts or {})}

    @property
    def requests(self) -> int:
        return sum(self.counts.values())

    def _count(self, kind: str, full: str) -> None:
        limit = self.limits.get(kind)
        if limit is not None and self.counts[kind] >= limit:
            raise RequestCap(f"the {kind} request cap of {limit} is reached; not sending {full[:200]}")
        self.counts[kind] += 1

    def wait_turn(self) -> None:
        """Waits until `interval` seconds have passed since the last request. For a download that is not JSON (#130
        photo thumbnails) so that it keeps the same pace as the API calls."""
        self._space()

    def pause(self, seconds: float) -> None:
        """Holds every thread that shares this client back for `seconds` more, as a server asked with `Retry-After`."""
        with self._turn:
            self._last = max(self._last or 0.0, self.clock() + seconds)

    def _space(self) -> None:
        with self._turn:
            if self._last is not None:
                wait = self.interval - (self.clock() - self._last)
                if wait > 0:
                    self.sleep(wait)
            self._last = self.clock()

    @staticmethod
    def backoff(attempt: int) -> float:
        return 5.0 * 2 ** (attempt - 1)

    def get_json(self, url: str, params: dict, *, kind: str = "api", accept: str = "application/json",
                 split_on_timeout: bool = False, timeout: float | None = None) -> tuple[bytes, dict]:
        """Returns the raw body and its parsed JSON.

        With `split_on_timeout`, a query-service timeout raises `QueryTimeout` at once instead of retrying.
        """
        full = f"{url}?{urlencode(params)}"
        last = "no attempt"
        for attempt in range(1, self.tries + 1):
            self._space()
            self._count(kind, full)
            delay = self.backoff(attempt)
            try:
                with urlopen(Request(full, headers={"User-Agent": USER_AGENT, "Accept": accept}),
                             timeout=timeout or self.timeout) as r:
                    body = r.read()
                    retry_after = r.headers.get("Retry-After")
                data = json.loads(body)
                error = data.get("error") if isinstance(data, dict) else None
                if not error:
                    return body, data
                if error.get("code") != "maxlag":
                    raise FetchError(f"{full}: API error {error.get('code')}: {error.get('info')}")
                last = f"maxlag: {error.get('info')}"
                delay = retry_after_seconds(retry_after) or delay
            except HTTPError as e:
                if split_on_timeout and e.code in (500, 504) and is_query_timeout(e.code, e.read()):
                    raise QueryTimeout(f"{url}: HTTP {e.code}, the query timed out") from e
                if e.code in (429, 503):
                    delay = retry_after_seconds(e.headers.get("Retry-After")) or delay
                elif e.code < 500:
                    raise FetchError(f"{full}: HTTP {e.code} {e.reason}") from e
                last = f"HTTP {e.code}"
            except (URLError, OSError, http.client.HTTPException, json.JSONDecodeError) as e:
                reason = e.reason if isinstance(e, URLError) else e
                if split_on_timeout and isinstance(reason, TimeoutError):
                    raise QueryTimeout(f"{url}: no answer within {timeout or self.timeout:.0f} s") from e
                last = f"{type(e).__name__}: {e}"
            if delay > MAX_RETRY_AFTER:
                raise FetchError(f"{full}: the server asks to retry after {delay:.0f} s, over the "
                                 f"{MAX_RETRY_AFTER:.0f} s limit ({last}); try again later")
            if attempt == self.tries:
                break
            self.sleep(delay)
        raise FetchError(f"{full}: {last} (gave up after {self.tries} tries)")
