#!/usr/bin/env python3
"""Extract operator skin thumbnails (and optionally originals) from skins.zip.

The skin pack is an atlas: `thumbs.webp` is a 64x64 tiled sheet and
`index.json` lists each tile in row-major order. This script slices the tiles
for selected operators, writes PNG previews, and can download the original
PRTS image referenced by each entry.

Usage:
  python scripts/extract_skin_pack.py char_002_amiya
  python scripts/extract_skin_pack.py --all
  python scripts/extract_skin_pack.py char_002_amiya --download-source
"""
from __future__ import annotations

import argparse
import io
import json
import urllib.request
import zipfile
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_ZIP = ROOT / "assets" / "operators" / "skins.zip"
DEFAULT_OUT = ROOT / "out" / "skins"
DEFAULT_SCALE = 4
USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " \
             "(KHTML, like Gecko) Chrome/126.0 Safari/537.36"


def load_pack(zip_path: Path) -> tuple[dict, Image.Image]:
    with zipfile.ZipFile(zip_path) as pack:
        index = json.loads(pack.read("index.json"))
        atlas = Image.open(io.BytesIO(pack.read("thumbs.webp")))
        atlas.load()
    return index, atlas.convert("RGB")


def crop_tile(atlas: Image.Image, index: int, tile: int, columns: int) -> Image.Image:
    x = (index % columns) * tile
    y = (index // columns) * tile
    return atlas.crop((x, y, x + tile, y + tile))


def download_source(url: str) -> Image.Image:
    request = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(request, timeout=30) as response:
        data = response.read()
    image = Image.open(io.BytesIO(data))
    image.load()
    return image.convert("RGB")


def make_contact_sheet(items: list[dict], tile: int, path: Path) -> None:
    size = tile * 4
    pad = 10
    label_h = 30
    width = pad + len(items) * (size + pad)
    height = pad + size + label_h + pad
    sheet = Image.new("RGB", (width, height), (18, 20, 24))
    draw = ImageDraw.Draw(sheet)
    font = ImageFont.load_default()
    for i, item in enumerate(items):
        image = Image.open(item["preview_path"]).convert("RGB")
        image = image.resize((size, size), Image.Resampling.LANCZOS)
        x = pad + i * (size + pad)
        y = pad
        sheet.paste(image, (x, y))
        label = f'{item["skin"]}  [{item["index"]}]'
        draw.text((x + 2, y + size + 7), label, fill=(230, 230, 230), font=font)
    path.parent.mkdir(parents=True, exist_ok=True)
    sheet.save(path)


def extract_operator(
    operator_id: str,
    index: dict,
    atlas: Image.Image,
    out_root: Path,
    scale: int,
    download: bool,
) -> None:
    tile = int(index.get("tile", 64))
    columns = atlas.width // tile
    portraits = index["portraits"]
    entries = [(i, entry) for i, entry in enumerate(portraits) if entry["operator_id"] == operator_id]
    if not entries:
        available = sorted({entry["operator_id"] for entry in portraits})
        raise SystemExit(f"operator {operator_id!r} not found; available: {', '.join(available)}")

    out_dir = out_root / operator_id
    pack_dir = out_dir / "pack64"
    preview_dir = out_dir / "preview"
    source_dir = out_dir / "source"
    for folder in (pack_dir, preview_dir):
        folder.mkdir(parents=True, exist_ok=True)
    if download:
        source_dir.mkdir(parents=True, exist_ok=True)

    metadata = {
        "operator_id": operator_id,
        "atlas": "skins.zip/thumbs.webp",
        "tile": tile,
        "columns": columns,
        "atlas_size": list(atlas.size),
        "skins": [],
    }
    contact_items = []
    for position, entry in entries:
        name = Path(entry["file"]).name
        stem = Path(name).stem
        tile_image = crop_tile(atlas, position, tile, columns)
        pack_path = pack_dir / name
        tile_image.save(pack_path)

        preview_path = preview_dir / f"{stem}_x{scale}.png"
        tile_image.resize((tile * scale, tile * scale), Image.Resampling.LANCZOS).save(preview_path)

        source_file = None
        if download and entry.get("source"):
            try:
                original = download_source(entry["source"])
                source_path = source_dir / name
                original.save(source_path)
                source_file = str(source_path.relative_to(out_dir))
                print(f"[skin] downloaded {name} {original.width}x{original.height}")
            except Exception as error:  # noqa: BLE001 - report and keep the pack tile
                print(f"[skin] source download failed for {name}: {error}")

        metadata["skins"].append({
            "index": position,
            "skin": entry.get("skin"),
            "file": name,
            "source": entry.get("source"),
            "pack_tile": str(pack_path.relative_to(out_dir)),
            "preview": str(preview_path.relative_to(out_dir)),
            "source_file": source_file,
        })
        contact_items.append({
            "index": position,
            "skin": entry.get("skin") or stem,
            "preview_path": preview_path,
        })

    contact_path = out_dir / "contact_sheet.png"
    make_contact_sheet(contact_items, tile, contact_path)
    metadata_path = out_dir / "metadata.json"
    metadata_path.write_text(json.dumps(metadata, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"[skin] {operator_id}: {len(entries)} skins -> {out_dir}")
    print(f"[skin] contact sheet: {contact_path}")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("operator_ids", nargs="*", help="operator ids, e.g. char_002_amiya")
    parser.add_argument("--all", action="store_true", help="extract every operator in the skin pack")
    parser.add_argument("--zip", type=Path, default=DEFAULT_ZIP, help=f"skin pack zip (default: {DEFAULT_ZIP})")
    parser.add_argument("--out", type=Path, default=DEFAULT_OUT, help=f"output directory (default: {DEFAULT_OUT})")
    parser.add_argument("--scale", type=int, default=DEFAULT_SCALE, help="preview upscale factor")
    parser.add_argument("--download-source", action="store_true", help="also download the PRTS source image")
    args = parser.parse_args()

    if not args.all and not args.operator_ids:
        parser.error("pass one or more operator ids, or --all")
    if args.scale < 1:
        parser.error("--scale must be >= 1")

    index, atlas = load_pack(args.zip)
    ids = sorted({entry["operator_id"] for entry in index["portraits"]}) if args.all else args.operator_ids
    for operator_id in ids:
        extract_operator(operator_id, index, atlas, args.out, args.scale, args.download_source)


if __name__ == "__main__":
    main()
