#!/usr/bin/env python3
"""Prepare the 160x160 grayscale avatar bank for offline SIFT extraction.

The Node companion (`build-sift-bank.mjs`) loads the custom OpenCV.js build and
writes the actual SIFT keypoints/descriptors. This script only decodes the
operator/skin tiles using the same order as `operatorRows()` in the browser.
"""
from __future__ import annotations

import io
import json
import zipfile
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
PACK = ROOT / "assets" / "operators" / "pack"
SKINS = ROOT / "assets" / "operators" / "skins.zip"
CATALOG = ROOT / "src" / "data" / "json" / "operators.json"
OUT = ROOT / "out" / "sift-bank"
SIDE = 160


def catalog_index() -> dict[str, str]:
    source = json.loads(CATALOG.read_text("utf-8"))
    by_name: dict[str, set[str]] = {}
    for entry in source.get("operators", []):
        for name in [entry["name"], *entry.get("aliases", [])]:
            by_name.setdefault(name, set()).add(entry["id"])
    return {name: next(iter(ids)) for name, ids in by_name.items() if len(ids) == 1}


def main() -> None:
    ids = catalog_index()
    meta = json.loads((PACK / "meta.json").read_text("utf-8"))
    atlas = Image.open(PACK / "thumbs.webp").convert("RGB")
    tile = int(meta["thumb"])
    cols = atlas.width // tile
    rows: list[dict] = []
    raw = bytearray()

    for entry in meta["entries"]:
        op = meta["operators"][entry["op"]]
        x = (entry["i"] % cols) * tile
        y = (entry["i"] // cols) * tile
        sprite = atlas.crop((x, y, x + tile, y + tile))
        gray = sprite.resize((SIDE, SIDE), Image.Resampling.BICUBIC).convert("L")
        raw.extend(gray.tobytes())
        rows.append({
            "i": len(rows),
            "key": ids.get(op["name"], op["id"]),
            "name": op["name"],
            "form": entry["form"],
        })

    with zipfile.ZipFile(SKINS) as pack:
        skin_index = json.loads(pack.read("index.json"))
        skin_atlas = Image.open(io.BytesIO(pack.read("thumbs.webp"))).convert("RGB")
    skin_tile = int(skin_index["tile"])
    skin_cols = skin_atlas.width // skin_tile
    by_id = {
        meta["operators"][entry["op"]]["id"]: meta["operators"][entry["op"]]
        for entry in meta["entries"]
    }
    for index, skin in enumerate(skin_index["portraits"]):
        base = by_id.get(skin["operator_id"])
        if base is None:
            continue
        x = (index % skin_cols) * skin_tile
        y = (index // skin_cols) * skin_tile
        sprite = skin_atlas.crop((x, y, x + skin_tile, y + skin_tile))
        gray = sprite.resize((SIDE, SIDE), Image.Resampling.BICUBIC).convert("L")
        raw.extend(gray.tobytes())
        rows.append({
            "i": len(rows),
            "key": ids.get(base["name"], base["id"]),
            "name": base["name"],
            "form": f"skin:{skin['skin']}",
        })

    OUT.mkdir(parents=True, exist_ok=True)
    (OUT / "raw.bin").write_bytes(bytes(raw))
    (OUT / "raw-meta.json").write_text(
        json.dumps({"side": SIDE, "rows": rows}, ensure_ascii=False, indent=1),
        encoding="utf-8",
    )
    print(f"rows={len(rows)} raw={len(raw):,} bytes side={SIDE}")
    print(f"raw={OUT / 'raw.bin'}")
    print(f"meta={OUT / 'raw-meta.json'}")


if __name__ == "__main__":
    main()
