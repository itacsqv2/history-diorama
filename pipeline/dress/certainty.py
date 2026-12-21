"""The certainty of an object (issue #280, design "Certainty"): computed from source fields, never typed.

`certainty_of` runs the tests below and returns the first that holds. A record must first be a depiction or an artefact:

1. `reconstruction`: the title, medium, credit line or date text says replica, reproduction, facsimile, modern copy,
   copy of, copy after, "(copy", imitation of, restored model or reconstruction. Bare "reconstructed" does not count (it
   describes original fragments put back together), and neither does bare "imitation".
2. `depiction`: a painting, sculpture, drawing, print or miniature. The Met's classification, or Cleveland's `type`,
   says so. The date is the artwork's, shown as "painted", never as "worn". The Met needs a Men, Women or Portraits tag
   and a Cleveland work needs a person word in its title, so a landscape or a still life is not a depiction of dress.
3. `artefact`: clothing, textile, jewellery or an accessory. The Met's Costume Institute, or classification Costumes,
   Textiles, Jewelry or Accessory; Cleveland's type Textile, Lace, Embroidery, Velvet, Knitting, Garment or Jewelry.
   Not artefacts: armour (Met department Arms and Armor); a record whose classification has ANY part from
   `MET_NOT_ARTEFACT` (rugs, tapestries, upholstery, ecclesiastical textiles); and furnishing textiles by title
   (`FURNISHING`: cushion, cover, hanging, curtain, tent and the like).

Anything else returns None and the object is dropped. A reconstruction keeps its own date only when it was made after
1800 (`pipeline.dress.classify` drops one dated earlier, because its date is the original's). The input is the
normalised record of `pipeline.dress.met` and `pipeline.dress.cleveland`: `source`, `title`, `medium`, `credit`,
`dateText`, `classification`, `department`, `tags`, `begin`, `end`.
"""

import re

REPLICA = re.compile(r"\b(?:replicas?|reproductions?|facsimiles?|modern cop(?:y|ies)|copy of|copy after|imitation of|"
                     r"restored models?|reconstruction)\b|\(copy|複製", re.I)
FURNISHING = re.compile(r"\b(?:cushions?|covers?|coverlets?|hangings?|curtains?|tents?|upholstery|carpets?|rugs?)\b", re.I)
MET_DEPICTIONS = ("Paintings", "Sculpture", "Drawings", "Prints", "Miniatures")
MET_DEPICTION_TAGS = ("Men", "Women", "Portraits")
MET_NOT_DEPICTION_TAGS = ("Female Nudes", "Male Nudes")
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
    return bool(REPLICA.search(" ".join(str(rec.get(k) or "") for k in ("title", "medium", "credit", "dateText"))))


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
