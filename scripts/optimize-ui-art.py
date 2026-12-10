"""Re-encode the ui-v2 artwork atlases as lossy WebP to cut first-load size.

The client textures are generated losslessly by the atlas builders, which makes
the sprite sheets several MB each. At the sizes the UI actually draws them
(34-64 CSS px) lossy WebP q82 is visually indistinguishable but roughly 3x
smaller.

Line-art atlases (module type symbols, covenant icons) stay lossless: lossy
WebP is not smaller for them.

Usage:
    python -X utf8 scripts/optimize-ui-art.py
    python -X utf8 scripts/optimize-ui-art.py --quality 80
"""

from __future__ import annotations

import argparse
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
ART = ROOT / "ui-v2" / "public" / "ui-art"

LOSSY = ("operators", "skills", "modules", "equipment")
LOSSLESS = ("module-types", "covenants")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--quality", type=int, default=82)
    args = parser.parse_args()

    total_before = 0
    total_after = 0
    for name in LOSSY:
        path = ART / f"{name}.webp"
        if not path.exists():
            print(f"skip {name}: missing {path}")
            continue
        before = path.stat().st_size
        with Image.open(path) as image:
            rgba = image.convert("RGBA")
        tmp = path.with_suffix(".tmp.webp")
        rgba.save(tmp, "WEBP", quality=args.quality, method=6)
        after = tmp.stat().st_size
        if after >= before:
            tmp.unlink()
            print(f"{name:12s} kept lossless ({before / 1024:.1f} KB)")
            total_before += before
            total_after += before
            continue
        tmp.replace(path)
        total_before += before
        total_after += after
        print(f"{name:12s} {before / 1024:8.1f} KB -> {after / 1024:8.1f} KB (q{args.quality})")

    for name in LOSSLESS:
        path = ART / f"{name}.webp"
        if path.exists():
            size = path.stat().st_size
            total_before += size
            total_after += size
            print(f"{name:12s} kept lossless ({size / 1024:.1f} KB)")

    print(f"total        {total_before / 1024 / 1024:6.2f} MB -> {total_after / 1024 / 1024:6.2f} MB")


if __name__ == "__main__":
    main()
