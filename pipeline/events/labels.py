"""Stage 4 of the event build: cut every label map (issue #50, design 3.10, amendment 2).

One rule applies to `title`, `description` and `names` independently, with the language order of
`wikidata.LABEL_LANGUAGES`:

1. Keep `it`, `en` and `mul` when present.
2. Add the first language of the chain `fr, es, de, pt, ru, zh, ja, ar` that is present.
3. If the entity has none of these labels, keep one earliest-edition label. The edition is the
   Wikipedia sitelink with the earliest first-revision timestamp, and its language code is that wiki's
   host subdomain (`zh-yue.wikipedia.org` gives `zh-yue`). If the entity has no label in that code, the
   next earliest edition is tried. Descriptions get no earliest-edition fallback: the fallback store
   holds labels only.
4. A map left empty is not written. Nothing is translated or composed.

Every kept text goes through `schema.text.normalize_text` (forbidden characters removed, NFC) and stays
raw otherwise: an apostrophe stays `'`. A text that normalises to nothing is treated as absent.
"""

from dataclasses import dataclass
from urllib.parse import urlparse

from pipeline.fetch import wikidata
from pipeline.schema import normalize_text

LANGUAGES = wikidata.LABEL_LANGUAGES  # it, en, mul, then the chain
PRIMARY = LANGUAGES[:3]
CHAIN = LANGUAGES[3:]
WIKIPEDIA_HOST = ".wikipedia.org"

# Which step supplied a map, for the report's "titles by rule".
RULE_PRIMARY, RULE_CHAIN, RULE_EDITION = "it-en-mul", "chain", "earliest-edition"


@dataclass(frozen=True)
class Cut:
    """A cut map (`{language: text}`, in `LANGUAGES` order, then the edition code) and the step that filled it."""
    texts: dict[str, str]
    rule: str | None


def texts(field: dict | None) -> dict[str, str]:
    """`{language: text}` from a `wbgetentities` map (`{lang: {language, value}}`), normalised, empties left out."""
    out = {}
    for lang, entry in (field or {}).items():
        value = normalize_text(entry["value"] if isinstance(entry, dict) else entry)
        if value:
            out[lang] = value
    return out


def edition_code(site: str, sitelinks: dict | None) -> str:
    """The language code of a Wikipedia edition: its URL's host subdomain, else the site ID's (`zh_yuewiki`)."""
    url = ((sitelinks or {}).get(site) or {}).get("url", "")
    host = urlparse(url).hostname or ""
    if host.endswith(WIKIPEDIA_HOST):
        return host.removesuffix(WIKIPEDIA_HOST)
    return site.removesuffix("wiki").replace("_", "-")


def editions(revisions: dict[str, str] | None, sitelinks: dict | None) -> list[str]:
    """Language codes of the entity's Wikipedia editions, earliest first revision first (ties by site ID)."""
    return [edition_code(site, sitelinks) for site, _ in sorted((revisions or {}).items(), key=lambda kv: (kv[1], kv[0]))]


def cut_texts(found: dict[str, str], fallback_codes: list[str] = ()) -> Cut:
    """Steps 1 to 4 on one normalised map. `fallback_codes` are the edition codes, earliest first."""
    kept = {lang: found[lang] for lang in PRIMARY if lang in found}
    rule = RULE_PRIMARY if kept else None
    chain = next((lang for lang in CHAIN if lang in found), None)
    if chain is not None:
        kept[chain] = found[chain]
        rule = rule or RULE_CHAIN
    if not kept:
        code = next((c for c in fallback_codes if c in found), None)
        if code is not None:
            return Cut({code: found[code]}, RULE_EDITION)
    return Cut(kept, rule)


def cut_labels(entity: dict, revisions: dict[str, str] | None = None) -> Cut:
    """An entity's cut labels (`title` or `names`), with the earliest-edition step."""
    return cut_texts(texts(entity.get("labels")), editions(revisions, entity.get("sitelinks")))


def cut_descriptions(entity: dict) -> Cut:
    """An entity's cut descriptions: steps 1, 2 and 4 only."""
    return cut_texts(texts(entity.get("descriptions")))
