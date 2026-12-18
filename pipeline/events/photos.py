"""The licence rules for photos (issue #130): the one place that says which Commons files may be shown.

A file is shown only when Commons says it is free and the record carries what a reader needs to credit it:

- **Licence** (`LicenseShortName`, trimmed and case-folded): CC0, public domain (`Copyrighted` not true), and every
  version and every national or IGO port of CC BY and CC BY-SA, matched by the shape of the name and not by a list
  of strings. Anything else is dropped and counted: a new licence string is never admitted by default, and the
  owner adds it by a reviewed change to this module. `NonFree` files are dropped first, whatever their licence.
- **Author**: required for every licence, CC0 and public domain too (owner's decision on #130). Commons' `Artist` is HTML; the tags and entities go, white space collapses, and
  `normalize_text` removes control and bidirectional characters. A file whose author is empty after that is dropped.
- **Type**: raster only (JPEG, PNG, TIFF, GIF, WebP). The thumbnail is always one WebP, made by `pipeline.fetch.commons`.

`classify` returns the facts the record keeps, or the reason the file is dropped (one of `REASONS`).
"""

import html
import re

from pipeline.schema import normalize_text

# What DIORAMA does to every photo it ships (CC BY asks for the change to be indicated): `pipeline.fetch.commons` scales it
# to a 320 px WebP thumbnail. The credits say so with this code, in both languages (issue #211).
CHANGES = ("photo_resized",)

REASONS = ("missing", "nonFree", "noLicence", "licenceNotAllowed", "noAuthor", "authorEmail", "notRaster")
RASTER = ("image/jpeg", "image/png", "image/tiff", "image/gif", "image/webp")

SPDX_CC0 = "CC0-1.0"
SPDX_PD = "LicenseRef-PublicDomain"
PD_URL = "https://creativecommons.org/publicdomain/mark/1.0/"
CC0_URL = "https://creativecommons.org/publicdomain/zero/1.0/"


def value(meta: dict, key: str) -> str:
    entry = meta.get(key)
    return str(entry.get("value", "")).strip() if isinstance(entry, dict) else ""


def author_text(artist: str) -> str:
    """Plain text of Commons' `Artist` HTML."""
    text = html.unescape(re.sub(r"<[^>]*>", " ", artist))
    return re.sub(r"\s+", " ", normalize_text(text)).strip()


EMAIL = re.compile(r"(?:mailto:)?[^\s<>()\[\]@,;:\"']+@[^\s<>()\[\]@,;:\"']+\.[A-Za-z]{2,}", re.I)
EMPTY_BRACKETS = re.compile(r"\(\s*\)|<\s*>|\[\s*\]")


AT_DOMAIN = re.compile(r"@[\w-]+(?:\.[\w-]+)+")
AT_TOKEN = re.compile(r"\S*@\s?[\w-]+(?:\.[\w-]+)+\S*")  # what EMAIL misses: "@handle.social", "user @ host.org", "a@b.c"


def has_email(text: str) -> bool:
    """Whether the text holds an `@` followed by a domain, the guard's test for an e-mail address (#210)."""
    return AT_DOMAIN.search(text) is not None


def strip_emails(text: str) -> str:
    """The text without e-mail addresses (private individuals' data, #210), with the brackets they sat in tidied."""
    text = EMPTY_BRACKETS.sub(" ", AT_TOKEN.sub(" ", EMAIL.sub(" ", text)))
    return re.sub(r"\s+", " ", text).strip(" \t,;:-")


def licence(short_name: str, copyrighted: str) -> tuple[str, str, str] | None:
    """`(spdx id, name, url)` of an allowed licence name, else None."""
    name = re.sub(r"\s+", " ", short_name).strip()
    low = name.casefold()
    if low in ("cc0", "cc0 1.0"):
        return SPDX_CC0, "CC0 1.0", CC0_URL
    if low == "public domain" and copyrighted.casefold() != "true":
        return SPDX_PD, "Public domain", PD_URL
    m = re.fullmatch(r"cc by(-sa)? ([1-4]\.[05])(?: (?!nc$|nd$)([a-z]{2}|igo))?", low)
    if not m:
        return None
    sa, version, port = m.groups()
    spdx = f"CC-{'BY-SA' if sa else 'BY'}-{version}" + (f"-{port.upper()}" if port else "")
    facts = licence_facts(spdx)
    return (spdx, *facts) if facts else None


# The port of a CC BY or CC BY-SA licence: a country code, or IGO. NC and ND are not ports (CC-BY-4.0-NC is not a
# licence this project allows). The pattern is in `packages/schema/src/schemas.ts` and `app/src/panels/Photo.tsx` too.
SPDX_ALLOWED = re.compile(r"CC0-1\.0|LicenseRef-PublicDomain|CC-BY(-SA)?-[1-4]\.[05](-(?!ND$|NC$)[A-Z]{2}|-IGO)?")
CC_CODE = re.compile(r"CC-(BY|BY-SA)-([1-4]\.[05])(?:-([A-Z]{2,4}))?")


def licence_facts(spdx: str) -> tuple[str, str] | None:
    """`(name, url)` of an allowed licence id, else None: the one table. `licence` builds its answer from it, the guard
    checks a published photo against it, and `Photo.tsx` has the same table."""
    if not spdx_allowed(spdx):
        return None
    if spdx == SPDX_CC0:
        return "CC0 1.0", CC0_URL
    if spdx == SPDX_PD:
        return "Public domain", PD_URL
    kind, version, port = CC_CODE.fullmatch(spdx).groups()
    return (f"CC {kind} {version}" + (f" {port}" if port else ""),
            f"https://creativecommons.org/licenses/{kind.lower()}/{version}/" + (f"{port.lower()}/" if port else ""))


def spdx_allowed(spdx: str) -> bool:
    """Whether a licence id is one `classify` can produce. The build's guard and the app both check it again."""
    return SPDX_ALLOWED.fullmatch(spdx) is not None


def classify(info: dict | None) -> dict:
    """The facts of one Commons `imageinfo` entry (`mime`, `width`, `height`, `extmetadata`), or its drop reason.

    A kept file returns `{"ok": True, "license", "licenseName", "licenseUrl", "author", "width", "height", "mime"}`;
    a dropped one `{"ok": False, "reason": <one of REASONS>}`."""
    if not info:
        return {"ok": False, "reason": "missing"}
    meta = info.get("extmetadata") or {}
    if value(meta, "NonFree").casefold() in ("true", "1"):
        return {"ok": False, "reason": "nonFree"}
    short = value(meta, "LicenseShortName")
    if not short:
        return {"ok": False, "reason": "noLicence"}
    if info.get("mime") not in RASTER:
        return {"ok": False, "reason": "notRaster"}
    found = licence(short, value(meta, "Copyrighted"))
    if found is None:
        return {"ok": False, "reason": "licenceNotAllowed"}
    author = author_text(value(meta, "Artist"))
    if "@" in author:  # an e-mail address never enters the pool: drop it, keep the name, or drop the photo (#210)
        author = strip_emails(author)
        if not author:
            return {"ok": False, "reason": "authorEmail"}
    if not author:  # the owner's rule (#130): every shown photo names its author, whatever the licence
        return {"ok": False, "reason": "noAuthor"}
    spdx, name, url = found
    return {"ok": True, "license": spdx, "licenseName": name, "licenseUrl": url, "author": author,
            "width": int(info.get("width") or 0), "height": int(info.get("height") or 0), "mime": info["mime"]}
