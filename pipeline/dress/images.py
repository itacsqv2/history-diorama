"""The two WebP sizes of every object (issue #280): 240 px for the strip, 960 px for the larger view.

The long side is at most the size, and an image smaller than that is never enlarged. No EXIF, ICC profile or XMP is
written. The Met's `primaryImage` and Cleveland's `print` image are the sources: both are larger than 960 px.
"""

import io

from PIL import Image, ImageOps

THUMB_PX = 240
FULL_PX = 960
QUALITY = {THUMB_PX: 62, FULL_PX: 72}
# Pillow refuses an image over twice this many pixels; museum scans are large but not this large.
MAX_PIXELS = 250_000_000
DOWNLOAD_MAX_BYTES = 80_000_000


def webp_sizes(data: bytes) -> dict[int, tuple[bytes, int, int]]:
    """`{240: (webp, width, height), 960: (...)}` from one raster. Raises `ValueError` or `OSError` for a file that
    cannot be read, and `Image.DecompressionBombError` for a huge one."""
    Image.MAX_IMAGE_PIXELS = MAX_PIXELS
    out = {}
    with Image.open(io.BytesIO(data)) as src:
        src.draft(src.mode, (FULL_PX * 2, FULL_PX * 2))  # a JPEG decodes at a reduced size; other formats ignore it
        base = ImageOps.exif_transpose(src)
        base = base.convert("RGBA" if "A" in base.getbands() or base.mode == "P" else "RGB")
        for px in (FULL_PX, THUMB_PX):
            im = base.copy()
            im.thumbnail((px, px), Image.Resampling.LANCZOS)
            buf = io.BytesIO()
            im.save(buf, "WEBP", quality=QUALITY[px], method=6, exif=b"", icc_profile=None, xmp=b"")
            out[px] = (buf.getvalue(), im.width, im.height)
    return out
