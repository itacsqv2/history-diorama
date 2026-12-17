"""The cosmology snapshot: Planck 2018 values and two licensed images, stored in `data/cosmos/` (issue #196).

    python -m pipeline.fetch.cosmos     # needs the network and Pillow; run by hand, never by verify

The fetch is manual and needs Pillow (13.0.0 wrote the committed images), which is why `requirements.txt` does not list it:
the build and verify never import it. `pip install pillow` before a refresh; the lock records the version used.

The folder is committed (about 150 KB) and the build reads it offline. A run:

1. reads the arXiv HTML copy of the paper (ar5iv) and checks that every quoted value is in its Table 2,
   column "TT,TE,EE+lowE+lensing" (the A&A page itself refuses scripts with HTTP 403; see `VALUES`);
2. downloads each image once and re-encodes it to WebP at most `IMAGE_CAP` bytes (Pillow, recorded in the
   lock as `tool`), keeping the original's sha256;
3. saves the text of each licence page beside the files, so link rot cannot erase the evidence;
4. writes `data/cosmos/cosmos.lock.json`: one `Source` record per source and image, each with its files and sha256.

Images ship only under the rule in `pipeline.cosmos.IMAGE_LICENSES` (public domain, CC0, CC BY 4.0, as the
originating page states). `REJECTED` lists the candidates that fail it, with the reason; they are not downloaded.
Planck's CMB map lists two licences without saying which. The WMAP nine-year map sits on NASA pages that say
"generally not subject to copyright" and, a sentence earlier, "not in the public domain" for NASA imagery: an
ambiguous case under owner decision 6 of #196, so the recombination row is text only.
"""

import html
import io
import re
import sys
from datetime import date
from pathlib import Path

from pipeline import canonical
from pipeline.fetch.http import FetchError, download, sha256_file
from pipeline.fetch.sources import ROOT, write_json

DIR = ROOT / "data" / "cosmos"
RETRIEVED = "2026-12-17"
IMAGE_CAP = 100_000
IMAGE_WIDTH = 1024

PAPER_DOI = "https://doi.org/10.1051/0004-6361/201833910"
AR5IV = "https://ar5iv.labs.arxiv.org/html/1807.06209"
COLUMN = "TT,TE,EE+lowE+lensing"
# Table 2 of Aghanim et al. (2020), A&A 641, A6, column TT,TE,EE+lowE+lensing (the paper's baseline), as printed in
# the arXiv HTML: the numbers and 68% errors. The cells are checked against the page on each run.
VALUES = {
    "ageGyr": ("13.797", "0.023"),
    "z_star": ("1089.92", "0.25"),
    "z_re": ("7.67", "0.73"),
    "H0": ("67.36", "0.54"),
    "Omega_m": ("0.3153", "0.0073"),
}
# The row label of each quantity, as the HTML writes it in the `alttext` of the row's first cell.
TABLE_ROWS = {"ageGyr": r"\mathrm{Age}\thinspace[\mathrm{Gyr}]", "z_star": r"z_{\ast}", "z_re": r"z_{\mathrm{re}}",
              "H0": r"H_{0}\thinspace[", "Omega_m": r"\Omega_{\mathrm{m}}"}
TABLE_LABELS = {"ageGyr": "Age [Gyr]", "z_star": "z*", "z_re": "z_re", "H0": "H0 [km/s/Mpc]", "Omega_m": "Omega_m"}

NASA_GUIDELINES = "https://www.nasa.gov/nasa-brand-center/images-and-media/"
ESA_COPYRIGHT = "https://esahubble.org/copyright/"
ESA_PAGE = "https://esahubble.org/images/heic0406a/"
HUDF_ORIGINAL = "https://cdn.esahubble.org/archives/images/screen/heic0406a.jpg"
EDP_TERMS = "https://www.edpsciences.org/en/authors/copyright-and-licensing"
CROSSREF = "https://api.crossref.org/works/10.1051/0004-6361/201833910"


REJECTED = [
    {"id": "planck-cmb", "title": "Planck CMB map (ESA and the Planck Collaboration)",
     "reason": "ESA's page lists \"CC BY-SA 3.0 IGO or ESA Standard Licence\" without saying which, and a copy on Wikimedia "
               "Commons says CC BY 4.0. Two statements disagree, and share-alike and the ESA licence are outside the rule."},
    {"id": "wmap-9yr-ilc", "title": "WMAP nine-year ILC map (NASA / WMAP Science Team), ilc_9yr_moll4096.png",
     "reason": "NASA's guidelines say content is \"generally not subject to copyright\" and, in the sentence before, that NASA "
               "imagery is \"not in the public domain\" (about its insignia). The image page states no licence. Ambiguous "
               "under owner decision 6, so text only. Wikimedia Commons marks the file public domain, but it is not the "
               "originating page."},
]


def page_text(raw: bytes) -> str:
    t = re.sub(r"<(script|style)\b.*?</\1>", "", raw.decode("utf-8", "replace"), flags=re.S)
    return html.unescape(re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", t))).strip()


def excerpt(text: str, start: str, length: int) -> str:
    i = text.find(start)
    if i < 0:
        raise FetchError(f"the page no longer holds {start!r}")
    return text[i:i + length].strip()


def get(url: str, dest: Path) -> bytes:
    download(url, dest, max_bytes=8_000_000)
    return dest.read_bytes()


def table_rows(raw: bytes) -> dict[str, str]:
    """`{key: "value ± error"}` for the five quoted rows, from the 5th value column (TT,TE,EE+lowE+lensing) of Table 2."""
    t = raw.decode("utf-8", "replace")
    tables = [m.group(0) for m in re.finditer(r"<table\b.*?</table>", t, re.S) if "TT,TE,EE+lowE+lensing+BAO" in m.group(0)]
    if not tables:
        raise FetchError("Table 2 is not in the page")
    rows = {}  # the first such table is Table 2 (Plik); the next is the CamSpec table
    for tr in re.findall(r"<tr\b.*?</tr>", tables[0], re.S):
        cells = [html.unescape(re.sub(r"<[^>]+>", "", c)).strip() if "alttext" not in c else
                 html.unescape(re.search(r'alttext="([^"]*)"', c).group(1)) for c in re.findall(r"<td\b.*?</td>", tr, re.S)]
        for key, label in TABLE_ROWS.items():
            if len(cells) == 7 and (cells[0] == label or (key == "H0" and cells[0].startswith(label))):
                rows[key] = re.sub(r"\\kern [0-9.]+pt|\\pm ", lambda m: "±" if "pm" in m.group(0) else "", cells[5]).replace("±", " ± ").strip()
    if sorted(rows) != sorted(TABLE_ROWS):
        raise FetchError(f"rows read: {sorted(rows)}, expected {sorted(TABLE_ROWS)}")
    return rows


def encode(raw: bytes, cap: int = IMAGE_CAP, width: int = IMAGE_WIDTH) -> tuple[bytes, int, int]:
    """The image as WebP of at most `cap` bytes, `width` pixels wide or narrower; the quality drops first, then the size."""
    from PIL import Image
    img = Image.open(io.BytesIO(raw))
    img.load()
    img = img.convert("RGB")
    while True:
        scaled = img.resize((width, round(img.height * width / img.width)), Image.LANCZOS)
        for quality in range(90, 40, -5):
            out = io.BytesIO()
            scaled.save(out, "WEBP", quality=quality, method=6)
            if out.tell() <= cap:
                return out.getvalue(), scaled.width, scaled.height
        width = int(width * 0.9)
        if width < 400:
            raise FetchError(f"no WebP of {cap} bytes at 400 px wide or more")


def file_entry(rel: str, about: str, root: Path = DIR) -> dict:
    p = root / rel
    return {"path": rel, "sha256": sha256_file(p), "bytes": p.stat().st_size, "about": about}


def write_text(rel: str, text: str) -> None:
    (DIR / rel).parent.mkdir(parents=True, exist_ok=True)
    (DIR / rel).write_bytes((text.strip() + "\n").encode("utf-8"))


def main() -> int:
    import PIL
    work = DIR.parent / ".cosmos-fetch"
    work.mkdir(exist_ok=True)
    try:
        # 1. The values.
        table = get(AR5IV, work / "ar5iv.html")
        found = table_rows(table)
        for key, (value, error) in VALUES.items():
            if found[key] != f"{value} ± {error}":
                raise FetchError(f"{key}: the page says {found[key]!r}, the module holds {value} ± {error}")
        write_canonical = canonical.write
        write_canonical(DIR / "values.json", {
            "paper": {"title": "Planck 2018 results. VI. Cosmological parameters", "doi": PAPER_DOI,
                      "authors": "Planck Collaboration, Aghanim, N., et al.", "journal": "Astronomy & Astrophysics 641, A6 (2020)",
                      "arxiv": "1807.06209"},
            "table": f"Table 2, column {COLUMN} (68% limits)",
            "values": {k: {"value": float(v), "error": float(e)} for k, (v, e) in VALUES.items()},
            "radiation": {"Tcmb_K": 2.7255, "Neff": 3.046,
                          "note": "Omega_r h^2 = 2.4728e-5 * (1 + 0.2271 * Neff): photons at T_CMB 2.7255 K (Fixsen 2009) plus massless neutrinos"},
        })
        write_text("evidence/planck-table-2.txt",
                   f"Table 2, Aghanim et al. (2020), column {COLUMN}, read on {RETRIEVED} in the arXiv HTML copy {AR5IV}\n"
                   + "\n".join(f"{TABLE_LABELS[k]}: {found[k]}" for k in VALUES))
        edp = page_text(get(EDP_TERMS, work / "edp.html"))
        write_text("evidence/edp-copyright-and-licensing.txt",
                   f"{EDP_TERMS}, read {RETRIEVED}\n" + excerpt(edp, "Articles published in Open Access", 900))
        # 2. The images and their licence pages.
        nasa = page_text(get(NASA_GUIDELINES, work / "nasa.html"))
        write_text("evidence/nasa-media-guidelines.txt",
                   f"{NASA_GUIDELINES}, read {RETRIEVED} (why the WMAP map is not shipped)\n"
                   + excerpt(nasa, "The NASA Insignia, Logotype", 1800))
        esa = page_text(get(ESA_COPYRIGHT, work / "esa.html"))
        write_text("evidence/esahubble-copyright.txt",
                   f"{ESA_COPYRIGHT}, read {RETRIEVED}\n" + excerpt(esa, "Usage of images, videos and web texts", 1100))
        hudf_page = page_text(get(ESA_PAGE, work / "hudf.html"))
        write_text("evidence/hudf-page.txt", f"{ESA_PAGE}, read {RETRIEVED}\n"
                   + excerpt(hudf_page, "Credit: NASA", 110))
        images = {}
        for name, url in (("hudf-2004", HUDF_ORIGINAL),):
            original = get(url, work / name)
            data, w, h = encode(original)
            (DIR / "img").mkdir(parents=True, exist_ok=True)
            (DIR / "img" / f"{name}.webp").write_bytes(data)
            import hashlib
            images[name] = {"width": w, "height": h, "originalUrl": url, "originalBytes": len(original),
                            "originalSha256": hashlib.sha256(original).hexdigest()}
        lock = build_lock(images, PIL.__version__)
        write_json(DIR / "cosmos.lock.json", lock)
    except FetchError as e:
        print(f"cosmos FAILED: {e}", file=sys.stderr)
        return 1
    print(f"cosmos: wrote {DIR}; images {', '.join(f'{k} {(DIR / 'img' / (k + '.webp')).stat().st_size} B' for k in images)}")
    return 0


def build_lock(images: dict, pillow: str) -> dict:
    today = date.fromisoformat(RETRIEVED).isoformat()
    sources = [
        {
            "id": "src:planck-2018-vi",
            "title": "Planck 2018 results. VI. Cosmological parameters (Table 2)",
            "url": PAPER_DOI,
            "license": "LicenseRef-PublishedFacts",
            "licenseUrl": EDP_TERMS,
            "attribution": ("Planck Collaboration, Aghanim, N., et al. (2020), Planck 2018 results. VI. Cosmological "
                            "parameters, Astronomy & Astrophysics 641, A6, https://doi.org/10.1051/0004-6361/201833910. "
                            "Measured values quoted with this citation; the ages are computed by DIORAMA from them."),
            "citation": "Aghanim et al. (2020), A&A 641, A6, doi:10.1051/0004-6361/201833910, arXiv:1807.06209",
            "changes": ["cosmic_time_derived"],
            "retrieved": today,
            "version": "A&A 641, A6 (2020), Table 2, TT,TE,EE+lowE+lensing; values read in the arXiv:1807.06209 HTML copy",
            "files": [file_entry("values.json", "The quoted values with their table and column."),
                      file_entry("evidence/planck-table-2.txt", "The five table cells as read in the arXiv HTML copy."),
                      file_entry("evidence/edp-copyright-and-licensing.txt", "The publisher's licensing page.")],
        },
        {
            "id": "src:img-hudf-2004",
            "title": "Hubble Ultra Deep Field 2004 (heic0406a)",
            "url": ESA_PAGE,
            "license": "CC-BY-4.0",
            "licenseUrl": "https://creativecommons.org/licenses/by/4.0/",
            "attribution": ("NASA, ESA, and S. Beckwith (STScI) and the HUDF Team. ESA/Hubble images are released under "
                            "the Creative Commons Attribution 4.0 International licence."),
            "changes": ["image_resized"],
            "retrieved": today,
            "version": "heic0406a, screen size JPEG",
            "files": [file_entry("img/hudf-2004.webp", "The image at 1024 px or narrower, WebP."),
                      file_entry("evidence/hudf-page.txt", "The image page with its credit line."),
                      file_entry("evidence/esahubble-copyright.txt", "ESA/Hubble's usage page: CC BY 4.0.")],
            "image": {"file": "img/hudf-2004.webp", "title": "Hubble Ultra Deep Field", "credit":
                      "NASA, ESA, and S. Beckwith (STScI) and the HUDF Team", "sourceUrl": ESA_PAGE,
                      "captionKey": "cosmos.image.hudf", "rowId": "cosmos:reionisation", **images["hudf-2004"]},
        },
    ]
    return {"lockVersion": 1, "purpose": "Cosmology table inputs (issue #196): committed, read offline by the build.",
            "retrieved": RETRIEVED, "tool": {"pillow": pillow}, "rejected": REJECTED,
            "rejectedEvidence": [file_entry("evidence/nasa-media-guidelines.txt", "NASA's media usage guidelines, read for the WMAP map.")],
            "sources": sources}


if __name__ == "__main__":
    sys.exit(main())
