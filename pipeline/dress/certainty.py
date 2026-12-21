"""The certainty of an object (issue #280, design "Certainty"): computed from source fields, never typed.

`certainty_of` runs the tests below and returns the first that holds. A record must first be a depiction or an artefact:

1. `reconstruction`: the title, medium, credit line or date text says replica, reproduction, reproducing, facsimile, modern
   copy, copy of, copy after, "(copy", imitation of, restored model or reconstruction; the date text says it is "after"
   a model or original; the Met class is `Textiles-Reproductions`; or the artist's prefix is After, Imitator of or Copy
   after. Bare "reconstructed" does not count (it describes original fragments put back together), and neither does bare
   "imitation". PR 1 drops every reconstruction (`pipeline.dress.classify`); the label stays in the schema.
2. `depiction`: a painting, sculpture, drawing, print or miniature. The Met's classification, or Cleveland's `type`,
   says so. The date is the artwork's, shown as "painted", never as "worn". The Met needs a Men, Women or Portraits tag
   and a Cleveland work needs a person word in its title, so a landscape or a still life is not a depiction of dress.
3. `artefact`: clothing, textile, jewellery or an accessory. The Met's Costume Institute, or classification Costumes,
   Textiles, Jewelry or Accessory; Cleveland's type Textile, Lace, Embroidery, Velvet, Knitting, Garment or Jewelry.
   Not artefacts: armour (Met department Arms and Armor); a record whose classification has ANY part from
   `MET_NOT_ARTEFACT` (rugs, tapestries, upholstery, ecclesiastical textiles); and furnishing textiles by title
   (`FURNISHING`: cushion, cover, hanging, curtain, tent, towel, sampler, banner and the like; a bare "bed" but not "bed jacket").

Anything else returns None and the object is dropped. The input is the
normalised record of `pipeline.dress.met` and `pipeline.dress.cleveland`: `source`, `title`, `medium`, `credit`,
`dateText`, `classification`, `department`, `tags`, `makerPrefix`, `begin`, `end`.
"""

import re

REPLICA = re.compile(r"\b(?:replicas?|reproductions?|facsimiles?|modern cop(?:y|ies)|copy of|copy after|imitation of|"
                     r"restored models?|reconstruction|reproducing)\b|\(copy|複製", re.I)
FURNISHING = re.compile(r"\b(?:cushions?|covers?|coverlets?|hangings?|curtains?|tents?|upholstery|carpets?|rugs?|towels?|samplers?|"
                        r"valances?|napkins?|pillows?|altars?|antependium|ship cloths?|tampan|banners?|palepai|"
                        r"beds?(?!\s+(?:jackets?|gowns?|socks?|shoes?|caps?|dress(?:es)?|coats?|robes?|shirts?|slippers?)))\b", re.I)
# The Met's `Artist Prefix` of a copy: "After", "Imitator of", "Copy after" and the like.
COPY_PREFIX = re.compile(r"^\s*(?:after|imitator of|copy after|copy of|copyist of|reproduction after|replica after)\b", re.I)
# Date text of a copy: "20th century, after 18th century model", "based on 1770 original".
COPY_DATE = re.compile(r"\bafter\b.{0,60}\b(?:models?|originals?)\b|\bbased on\b.{0,40}\boriginals?\b", re.I)
MET_DEPICTIONS = ("Paintings", "Sculpture", "Drawings", "Prints", "Miniatures")
MET_DEPICTION_TAGS = ("Men", "Women", "Portraits")
MET_NOT_DEPICTION_TAGS = ("Female Nudes", "Male Nudes", "Deities")
CLEVELAND_DEPICTIONS = ("Painting", "Sculpture", "Drawing", "Print", "Portrait Miniature")
PERSON_WORDS = re.compile(r"\b(?:portrait|woman|women|man|men|lady|ladies|gentleman|girl|boy|bride|courtesan|actor|"
                          r"costume|costumes|queen|king|emperor|empress|prince|princess|peasant|sitter)\b", re.I)
MET_ARTEFACT_PREFIXES = ("Costumes", "Textiles", "Jewelry", "Accessor")
# Textile classes that are furnishing, tools or archives, not dress.
MET_NOT_ARTEFACT = ("Textiles-Rugs", "Textiles-Tapestries", "Textiles-Implements", "Textiles-Methods and Materials",
                    "Textiles-Sample Books", "Textiles-Archives", "Textiles-Ecclesiastical", "Textiles-Upholstery")
CLEVELAND_ARTEFACTS = ("Textile", "Lace", "Embroidery", "Velvet", "Knitting", "Garment", "Jewelry")
MET_NO_ARMOUR = "Arms and Armor"
MET_COSTUME_INSTITUTE = "Costume Institute"

REASONS = ("reconstruction", "depiction", "artefact")


def is_reconstruction(rec: dict) -> bool:
    """A replica, copy or reconstruction by its own fields: the words of `REPLICA`, a Met class `Textiles-Reproductions`, a
    copy prefix on the artist (`COPY_PREFIX`) or date text that says it follows a model or an original."""
    text = " ".join(str(rec.get(k) or "") for k in ("title", "medium", "credit", "dateText"))
    classes = [c.strip() for c in str(rec.get("classification") or "").split("|")]
    return bool(REPLICA.search(text) or COPY_DATE.search(str(rec.get("dateText") or "")) or COPY_PREFIX.search(str(rec.get("makerPrefix") or ""))
                or any(c.startswith("Textiles-Reproductions") for c in classes))


def is_depiction(rec: dict) -> bool:
    if rec.get("source") == "met":
        parts = [p.strip() for p in str(rec.get("classification") or "").split("|")]
        tags = rec.get("tags") or []
        return (bool(parts) and parts[0] in MET_DEPICTIONS and any(t in MET_DEPICTION_TAGS for t in tags)
                and not any(t in MET_NOT_DEPICTION_TAGS for t in tags))
    if rec.get("source") == "cleveland":
        return rec.get("classification") in CLEVELAND_DEPICTIONS and bool(PERSON_WORDS.search(str(rec.get("title") or "")))
    return False


def is_artefact(rec: dict) -> bool:
    if rec.get("source") == "met":
        if rec.get("department") == MET_NO_ARMOUR:
            return False
        if rec.get("department") == MET_COSTUME_INSTITUTE:
            return True
        parts = [p.strip() for p in str(rec.get("classification") or "").split("|")]
        if any(p.startswith(MET_NOT_ARTEFACT) for p in parts) or FURNISHING.search(str(rec.get("title") or "")):
            return False
        return any(p.startswith(MET_ARTEFACT_PREFIXES) for p in parts)
    if rec.get("source") == "cleveland":
        return rec.get("classification") in CLEVELAND_ARTEFACTS and not FURNISHING.search(str(rec.get("title") or ""))
    return False


def certainty_of(rec: dict) -> str | None:
    """`reconstruction`, `depiction`, `artefact` or None (dropped), by the order of the design. A reconstruction is only
    one of a record that would otherwise be kept, so a replica of anything unrelated to dress is still None."""
    if not (is_depiction(rec) or is_artefact(rec)):
        return None
    if is_reconstruction(rec):
        return "reconstruction"
    return "depiction" if is_depiction(rec) else "artefact"
