"""The WebP images of the video guide (scripts/record-guide.mjs calls this with the pipeline venv's pinned Pillow).

    python scripts/guide-images.py <poster.png> <frames dir> <out dir> <docs/media dir> <ms per frame>

Writes `<out>/poster.webp` (1440x900, for the dialog), `<docs/media>/guide-poster.webp` (960 px wide) and
`<docs/media>/guide-preview.webp`, an animated loop from the PNG frames for the README. The two README files must stay
under 3 MB together: the script fails rather than write a larger pair.
"""

import sys
from pathlib import Path

from PIL import Image

README_LIMIT = 3_000_000


def main(poster_png: str, frames_dir: str, out_dir: str, media_dir: str, frame_ms: str) -> None:
    out, media = Path(out_dir), Path(media_dir)
    poster = Image.open(poster_png).convert("RGB")
    poster.save(out / "poster.webp", "WEBP", quality=82, method=6)
    small = poster.resize((960, round(960 * poster.height / poster.width)), Image.Resampling.LANCZOS)
    small.save(media / "guide-poster.webp", "WEBP", quality=80, method=6)

    frames = [Image.open(f).convert("RGB") for f in sorted(Path(frames_dir).glob("*.png"))]
    if not frames:
        raise SystemExit("guide-images: no preview frames")
    for quality in (60, 50, 40, 30):
        frames[0].save(
            media / "guide-preview.webp",
            "WEBP",
            save_all=True,
            append_images=frames[1:],
            duration=int(frame_ms),
            loop=0,
            quality=quality,
            method=6,
        )
        total = (media / "guide-preview.webp").stat().st_size + (media / "guide-poster.webp").stat().st_size
        if total < README_LIMIT:
            print(f"guide-images: preview {len(frames)} frames at quality {quality}, README media {total:,} B")
            return
    raise SystemExit(f"guide-images: the README media take {total:,} B, over {README_LIMIT:,}")


if __name__ == "__main__":
    main(*sys.argv[1:])
