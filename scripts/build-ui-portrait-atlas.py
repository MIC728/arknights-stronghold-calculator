#!/usr/bin/env python3
"""Build a UI-only clean operator portrait atlas (RGBA) from source portraits.

The CV descriptor atlas (``thumbs.webp``) is left untouched: it is RGB and its
tile edges bleed neighbouring portraits. This script produces
``thumbs-ui.webp`` with the *same* 16-column, 64px-tile grid, but each sprite is
resized to 60x60 with LANCZOS and pasted at (x+2, y+2) inside a transparent
64x64 cell, giving 2px transparent padding so adjacent portraits never touch.

Inputs:
- assets/operators/pack/meta.json
- assets/operators/index.json

Output:
- ui-next/public/ui-art/operators.webp

Missing source files fall back to the corresponding tile of the existing
``thumbs.webp`` pack (never a blank portrait) and are reported.
"""

from __future__ import annotations

import json
import os

from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ASSETS = os.path.join(ROOT, 'assets', 'operators')
PACK = os.path.join(ASSETS, 'pack')
META_PATH = os.path.join(PACK, 'meta.json')
INDEX_PATH = os.path.join(ASSETS, 'index.json')
PACK_WEBP = os.path.join(PACK, 'thumbs.webp')
OUT_WEBP = os.path.join(ROOT, 'ui-next', 'public', 'ui-art', 'operators.webp')

COLUMNS = 16
CELL = 64
SPRITE = CELL - 4  # 60x60, centered with a 2px transparent border.


def load_json(path: str) -> dict:
    with open(path, encoding='utf-8') as fh:
        return json.load(fh)


def atlas_geometry(meta: dict) -> tuple[int, int]:
    count = len(meta['entries'])
    return COLUMNS, -(-count // COLUMNS)


def main() -> int:
    meta = load_json(META_PATH)
    index = load_json(INDEX_PATH)

    by_id = {op['id']: op for op in index['operators']}
    meta_ops = meta['operators']
    entries = meta['entries']
    cols, rows = atlas_geometry(meta)

    pack = Image.open(PACK_WEBP).convert('RGBA')

    atlas = Image.new('RGBA', (cols * CELL, rows * CELL), (0, 0, 0, 0))

    missing: list[str] = []
    placed = 0
    for entry in entries:
        i = entry['i']
        op_id = meta_ops[entry['op']]['id']
        form = entry['form']
        cx = (i % cols) * CELL
        cy = (i // cols) * CELL

        op = by_id.get(op_id)
        portrait = next((p for p in op['portraits'] if p['form'] == form), None) if op else None
        src_path = os.path.join(ASSETS, portrait['file']) if portrait else None

        if src_path and os.path.exists(src_path):
            with Image.open(src_path) as src:
                sprite = src.convert('RGBA').resize((SPRITE, SPRITE), Image.LANCZOS)
            atlas.alpha_composite(sprite, (cx + 2, cy + 2))
            placed += 1
        else:
            # Fallback: keep the existing pack tile content for this slot.
            missing.append(f"{op_id}:{form}")
            tile = pack.crop((cx, cy, cx + CELL, cy + CELL))
            atlas.alpha_composite(tile, (cx, cy))

    os.makedirs(os.path.dirname(OUT_WEBP), exist_ok=True)
    atlas.save(OUT_WEBP, 'WEBP', lossless=True, method=6)

    size = os.path.getsize(OUT_WEBP)
    print(f"atlas: {atlas.width}x{atlas.height} ({cols}x{rows} cells of {CELL}px)")
    print(f"placed from source: {placed}/{len(entries)}")
    if missing:
        print(f"missing source portraits (fell back to pack tile): {len(missing)}")
        for m in missing:
            print(f"  - {m}")
    else:
        print("missing source portraits: 0")
    print(f"output: {OUT_WEBP} ({size / 1024:.1f} KiB)")
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
