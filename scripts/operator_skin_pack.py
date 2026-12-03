"""Compact skin references for the screenshot matcher."""

import argparse
import json
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZIP_DEFLATED, ZIP_STORED, ZipFile

import numpy as np
from PIL import Image

if __package__:
    from .operator_descriptor import DIM, cheap, inner
else:
    from operator_descriptor import DIM, cheap, inner


VERSION = 1
COLUMNS = 16
TILE = 64


def read_skin_pack(path):
    with ZipFile(path) as pack:
        manifest = json.loads(pack.read("index.json"))
        entries = manifest["portraits"]
        matrix = np.load(BytesIO(pack.read("descriptors.npy")), allow_pickle=False)
        with Image.open(BytesIO(pack.read("thumbs.webp"))) as source:
            atlas = np.asarray(source.convert("RGB"))
    side = manifest["tile"]
    count = len(entries)
    keys = {(e["operator_id"], e["skin"]) for e in entries}
    if (manifest["version"] != VERSION or side != TILE or not count or len(keys) != count
            or matrix.shape != (count, DIM) or matrix.dtype != np.int8
            or atlas.shape != (((count + COLUMNS - 1) // COLUMNS) * side, COLUMNS * side, 3)):
        raise ValueError("invalid operator skin pack")
    tiles = []
    for i, entry in enumerate(entries):
        x, y = i % COLUMNS * side, i // COLUMNS * side
        tiles.append((entry["operator_id"], atlas[y:y + side, x:x + side]))
    return matrix, tiles


def build_skin_pack(source, output):
    entries = json.loads(source.read_text("utf-8"))
    count = len(entries)
    if not count:
        raise ValueError("no operator skin portraits found")
    atlas = Image.new("RGB", (COLUMNS * TILE, ((count + COLUMNS - 1) // COLUMNS) * TILE), (12, 14, 16))
    vectors = []
    for i, entry in enumerate(entries):
        with Image.open(source.parent / entry["file"]) as image:
            portrait = image.convert("RGB")
        vectors.append(cheap(inner(portrait, .94)))
        atlas.paste(portrait.resize((TILE, TILE), Image.Resampling.LANCZOS),
                    (i % COLUMNS * TILE, i // COLUMNS * TILE))

    descriptor_file, thumbs = BytesIO(), BytesIO()
    descriptors = np.clip(np.rint(np.stack(vectors) * 127), -127, 127).astype(np.int8)
    np.save(descriptor_file, descriptors, allow_pickle=False)
    atlas.save(thumbs, "WEBP", quality=72, method=6)
    manifest = {"version": VERSION, "tile": TILE, "portraits": entries}
    with TemporaryDirectory(dir=output.parent) as folder:
        staged = Path(folder) / output.name
        with ZipFile(staged, "w", compression=ZIP_DEFLATED) as pack:
            pack.writestr("index.json", json.dumps(manifest, ensure_ascii=False))
            pack.writestr("descriptors.npy", descriptor_file.getvalue())
            pack.writestr("thumbs.webp", thumbs.getvalue(), compress_type=ZIP_STORED)
        read_skin_pack(staged)
        staged.replace(output)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("manifest", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    build_skin_pack(args.manifest, args.output)
    print(f"{args.output} ({args.output.stat().st_size:,} bytes)")
