"""The certainty of an object (issue #280, design "Certainty"): computed from source fields, never typed.

`certainty_of` runs three tests in order and returns the first that holds:

1. `reconstruction`: the title, medium, credit line or date text says replica, reproduction, facsimile, modern copy,
   restored model or reconstruction, or the object is dated more than `RECONSTRUCTION_GAP` years after the end of the
   polity it is shown for (`polity_end`, given when the caller matches an object to a polity).
2. `depiction`: a painting, sculpture, drawing, print or miniature. The Met's classification, or Cleveland's `type`,
   says so. The date is the artwork's, shown as "painted", never as "worn". The Met needs a Men, Women or Portraits tag
   and a Cleveland work needs a person word in its title, so a landscape or a still life is not a depiction of dress.
3. `artefact`: clothing, textile, jewellery or an accessory. The Met's Costume Institute, or classification Costumes,
   Textiles, Jewelry or Accessory; Cleveland's type Textile, Lace, Embroidery, Velvet, Knitting, Garment or Jewelry.
   Armour (Met department Arms and Armor) and furnishing textiles (rugs, tapestries, carpets) are not artefacts here.

Anything else returns None and the object is dropped. The input is the normalised record of `pipeline.dress.met` and
`pipeline.dress.cleveland`: `source`, `title`, `medium`, `credit`, `dateText`, `classification`, `department`, `tags`,
`begin`, `end`.
"""

import re

RECONSTRUCTION_GAP = 100
REPLICA = re.compile(r"\b(?:replicas?|reproductions?|facsimiles?|modern copy|modern copies|restored models?|reconstruction|"
                     r"reconstructed)\b", re.I)
MET_DEPICTIONS = ("Paintings", "Sculpture", "Drawings", "Prints", "Miniatures")
MET_DEPICTION_TAGS = ("Men", "Women", "Portraits")
MET_NOT_DEPICTION_TAGS = ("Female Nudes", "Male Nudes")
CLEVELAND_DEPICTIONS = ("Painting", "Sculpture", "Drawing", "Print", "Portrait Miniature")
PERSON_WORDS = re.compile(r"\b(?:portrait|woman|women|man|men|lady|ladies|gentleman|girl|boy|bride|courtesan|actor|"
                          r"costume|costumes|queen|king|emperor|empress|prince|princess|peasant|sitter)\b", re.I)
MET_ARTEFACT_PREFIXES = ("Costumes", "Textiles", "Jewelry", "Accessor")
# Textile classes that are furnishing, tools or archives, not dress.
MET_NOT_ARTEFACT = ("Textiles-Rugs", "Textiles-Tapestries", "Textiles-Implements", "Textiles-Methods and Materials",
                    "Textiles-Sample Books", "Textiles-Archives", "Textiles-Ecclesiastical")
CLEVELAND_ARTEFACTS = ("Textile", "Lace", "Embroidery", "Velvet", "Knitting", "Garment", "Jewelry")
MET_NO_ARMOUR = "Arms and Armor"
MET_COSTUME_INSTITUTE = "Costume Institute"

REASONS = ("reconstruction", "depiction", "artefact")


def is_reconstruction(rec: dict, polity_end: int | None = None) -> bool:
    text = " ".join(str(rec.get(k) or "") for k in ("title", "medium", "credit", "dateText"))
    if REPLICA.search(text):
        return True
    if polity_end is not None:
        begin, end = rec.get("begin"), rec.get("end")
        if begin is not None and end is not None and (begin + end) / 2 > polity_end + RECONSTRUCTION_GAP:
            return True
    return False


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
        return any(p.startswith(MET_ARTEFACT_PREFIXES) and not p.startswith(MET_NOT_ARTEFACT) for p in parts)
    if rec.get("source") == "cleveland":
        return rec.get("classification") in CLEVELAND_ARTEFACTS
    return False


def certainty_of(rec: dict, polity_end: int | None = None) -> str | None:
    """`reconstruction`, `depiction`, `artefact` or None (dropped), by the order of the design. A reconstruction is only
    one of a record that would otherwise be kept, so a replica of anything unrelated to dress is still None."""
    if not (is_depiction(rec) or is_artefact(rec)):
        return None
    if is_reconstruction(rec, polity_end):
        return "reconstruction"
    return "depiction" if is_depiction(rec) else "artefact"
