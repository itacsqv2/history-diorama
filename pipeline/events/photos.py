"""The licence rules for photos (issue #130): the one place that says which Commons files may be shown.

A file is shown only when Commons says it is free and the record carries what a reader needs to credit it:

- **Licence** (`LicenseShortName`, trimmed and case-folded): CC0, public domain (`Copyrighted` not true), and every
  version and every national or IGO port of CC BY and CC BY-SA, matched by the shape of the name and not by a list
  of strings. Anything else is dropped and counted: a new licence string is never admitted by default, and the
  owner adds it by a reviewed change to this module. `NonFree` files are dropped first, whatever their licence.
- **Author**: required for every licence, CC0 and public domain too (owner's decision on #130). Commons' `Artist` is HTML; the
  entities are decoded first and then the tags go (`author_text`), white space collapses, and `normalize_text` removes control and
  bidirectional characters. A file whose author is empty after that is dropped. An author that reads "unknown", "unknown author"
  or "anonymous" (case-folded) is kept, because an anonymous public-domain work is a legitimate credit, and is stored as the token
  `unknown` (`UNKNOWN_AUTHOR`), so the app can show it in the reader's language. Some `Artist` fields hold a whole page box: a
  licence note, a table, a style sheet. `credit` keeps the name in it. The fetch applies it, and so does the build
  (`pipeline.publish.photos.image_of`), because a locked snapshot keeps the text it was fetched with. When the text holds no
  name and the licence requires one (CC BY, CC BY-SA), the image is not used (`uncredited`): the page may well name the author.
- **Restrictions** (#279). Commons' `Restrictions` field (for example `personality`, `insignia`, `trademarked`) does not drop a
  file. `classify` returns the words, lower-cased and sorted, as `restrictions`, and the image keeps them so the app can show a notice.
- **Type**: raster only (JPEG, PNG, TIFF, GIF, WebP). A coat of arms (P94) or a locator map (P242) is usually an SVG, and
  Commons serves a raster of it at any width, so `classify(..., allow_svg=True)` admits `image/svg+xml` for those two roles;
  a P18 photo must be a raster. Every shipped image is a WebP, made by `pipeline.fetch.commons`.

**Which images an item gets** (`pick_images`, #279). Up to `MAX_IMAGES` (4): its P18 photos first (at most `MAX_P18`, 3, the
preferred statements before the normal ones, then by file name), then one coat of arms (P94), then one locator map (P242).
Deprecated statements never reach this module. The first image that passes `classify` is the item's hero.

**Where the files are.** One naming rule, here, used by the snapshot (`commons/thumbs/`) and by the published `media/`:
`stem(qid, i)` is `<QID>` for the hero (`i` = 0) and `<QID>-<i>` for the others; `file_name(qid, i, large)` is
`<stem>.webp` for the `THUMB_PX` (320) file, so the paths the app reads today do not move, and `<stem>.960.webp` for the
`LARGE_PX` (960) file.

`classify` returns the facts the record keeps, or the reason the file is dropped (one of `REASONS`).
"""

import html
import re

from pipeline.schema import normalize_text

# What DIORAMA does to every photo it ships (CC BY asks for the change to be indicated): `pipeline.fetch.commons` scales it
# to a 960 px and a 320 px WebP. The credits say so with this code, in both languages (issue #211).
CHANGES = ("photo_resized",)

THUMB_PX = 320
LARGE_PX = 960
MAX_IMAGES = 4
MAX_P18 = 3
ROLES = ("p18", "p94", "p242")
# The media of the snapshot and of the published data may not pass this (owner's cap for #279, 1.5 GB). The fetch stops
# adding items at it and the build's `budget.check` fails above it.
MEDIA_CAP = 1_500_000_000

REASONS = ("missing", "nonFree", "noLicence", "licenceNotAllowed", "noAuthor", "authorEmail", "notRaster")
RASTER = ("image/jpeg", "image/png", "image/tiff", "image/gif", "image/webp")
SVG = "image/svg+xml"

SPDX_CC0 = "CC0-1.0"
SPDX_PD = "LicenseRef-PublicDomain"
PD_URL = "https://creativecommons.org/publicdomain/mark/1.0/"
CC0_URL = "https://creativecommons.org/publicdomain/zero/1.0/"


UNKNOWN_AUTHOR = "unknown"
UNKNOWN_NAMES = ("unknown", "unknown author", "anonymous")


def value(meta: dict, key: str) -> str:
    entry = meta.get(key)
    return str(entry.get("value", "")).strip() if isinstance(entry, dict) else ""


STYLE = re.compile(r"<style\b.*?</style\s*>", re.I | re.S)


def author_text(artist: str) -> str:
    """Plain text of Commons' `Artist` HTML, without the text of its style sheets."""
    text = re.sub(r"<[^>]*>", " ", STYLE.sub(" ", html.unescape(artist)))
    return re.sub(r"\s+", " ", normalize_text(text)).strip()


# Page boxes that stand where the author should be, each with the name it holds.
# "<who>. The copyright holder of this file, ... Attribution: <the line the holder asks for> Attribution ..." ({{Attribution}})
HOLDER_BOX = re.compile(r"(?P<who>[^.]+)\. The copyright holder of this file, .+? Attribution: (?P<line>.+?) Attribution\b.*", re.S)
# "Description ... Creator <who> Permission ( Reusing this file ) ..." (the table of an OpenStreetMap map)
PAGE_TABLE = re.compile(r"Description .+? Creator (?P<who>.+?) Permission \(.*", re.S)
# "This photo was taken by <who> . <how to use it>": a photographer's own note. The space before the full stop ends the link.
USE_NOTE = re.compile(r"This (?:image or media|photo|picture|illustration) (?:was|has been) (?:taken or created|taken|made) by "
                      r"(?P<who>[^,()]{1,60}?) \. .*\b(?:copyright|licen[cs]e|please)\b.*", re.I | re.S)
# A style rule: a class or an at-rule before the brace. A template left in the text ("{{Creator:Jane Doe}}") is not one.
CSS_RULE = re.compile(r"(?:^|[\s,}])[.@][\w-][^{}]*\{[^{}]*:[^{}]*\}")
# Text that names nobody: licence text alone, and a collage that sends the reader to its parts.
NO_NAME = ("you may select the license of your choice.", "sea each photo for its author and license.")


def credit(author: str) -> str:
    """The author to show for the plain text `author`: the name inside a page box, else the text as it is. Text that is a
    style sheet or licence text and holds no name this module can tell gives `UNKNOWN_AUTHOR`; no name is ever made up."""
    if m := HOLDER_BOX.fullmatch(author):
        author = f"{m['who']}. {m['line']}"
    elif m := PAGE_TABLE.fullmatch(author) or USE_NOTE.fullmatch(author):
        author = m["who"]
    if CSS_RULE.search(author) or author.casefold() in NO_NAME:
        return UNKNOWN_AUTHOR
    return author


def uncredited(author: str, spdx: str) -> bool:
    """Whether the stored `author` is a text with no name in it, under a licence that requires the name. An author stored as
    `UNKNOWN_AUTHOR` is not: there Commons itself says that the author is unknown."""
    return spdx.startswith("CC-BY") and author not in ("", UNKNOWN_AUTHOR) and credit(author) == UNKNOWN_AUTHOR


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


def stem(qid: str, index: int) -> str:
    """The file stem of image `index` (0 is the hero) of an item: `Q42`, `Q42-1`, `Q42-2`."""
    return qid if index == 0 else f"{qid}-{index}"


def file_name(qid: str, index: int, large: bool) -> str:
    """The file name of an image: `Q42.webp` (320 px), `Q42.960.webp` (960 px), `Q42-1.webp`, `Q42-1.960.webp`."""
    return f"{stem(qid, index)}{f'.{LARGE_PX}' if large else ''}.webp"


def pick_images(statements: dict[str, list[tuple[int, str]]], usable=lambda role, name: True) -> list[tuple[str, str]]:
    """`[(role, file name)]`, at most `MAX_IMAGES`, from `{role: [(rank, file name)]}` (rank 0 preferred, 1 normal).

    P18 first (up to `MAX_P18`, best rank then name), then the best P94, then the best P242. A file named twice counts
    once. `usable(role, name)` says whether the file passed `classify`; a file that did not is skipped, so the next
    statement takes its place."""
    out: list[tuple[str, str]] = []
    seen: set[str] = set()
    for role, limit in (("p18", MAX_P18), ("p94", 1), ("p242", 1)):
        taken = 0
        for _, name in sorted(statements.get(role, [])):
            if taken >= limit or len(out) >= MAX_IMAGES:
                break
            if name in seen or not usable(role, name):
                continue
            seen.add(name)
            out.append((role, name))
            taken += 1
    return out


def classify(info: dict | None, *, allow_svg: bool = False) -> dict:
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
    if info.get("mime") not in RASTER and not (allow_svg and info.get("mime") == SVG):
        return {"ok": False, "reason": "notRaster"}
    found = licence(short, value(meta, "Copyrighted"))
    if found is None:
        return {"ok": False, "reason": "licenceNotAllowed"}
    author = author_text(value(meta, "Artist"))
    if uncredited(author, found[0]):
        return {"ok": False, "reason": "noAuthor"}
    author = credit(author)
    if "@" in author:  # an e-mail address never enters the pool: drop it, keep the name, or drop the photo (#210)
        author = strip_emails(author)
        if not author:
            return {"ok": False, "reason": "authorEmail"}
    if not author:  # the owner's rule (#130): every shown photo names its author, whatever the licence
        return {"ok": False, "reason": "noAuthor"}
    if author.casefold() in UNKNOWN_NAMES:
        author = UNKNOWN_AUTHOR
    spdx, name, url = found
    out = {"ok": True, "license": spdx, "licenseName": name, "licenseUrl": url, "author": author,
           "width": int(info.get("width") or 0), "height": int(info.get("height") or 0), "mime": info["mime"]}
    restrictions = sorted({w.strip().casefold() for w in re.split(r"[|,;]", value(meta, "Restrictions")) if w.strip()})
    if restrictions:
        out["restrictions"] = restrictions
    return out
