"""Build and load the compact reference pack used by screenshot recognition."""

import json
from dataclasses import dataclass
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZIP_DEFLATED, ZIP_STORED, ZipFile

import cv2
import numpy as np
from PIL import Image, ImageDraw

if __package__:
    from .operator_descriptor import DIM, cheap
else:
    from operator_descriptor import DIM, cheap

PACK_VERSION = 1
ATLAS_COLUMNS = 10
THUMB_SIZE = 96
SPRITE_SIDES = (45, 50, 55, 60)
DESCRIPTORS_PER_ICON = 2 * len(SPRITE_SIDES)


@dataclass(frozen=True)
class EquipmentPack:
    names: list[str]
    sprites: dict[str, np.ndarray]
    descriptors: np.ndarray

    def rank(self, tile):
        image = Image.fromarray(tile)
        width, height = image.size
        inner = image.crop((round(width * .06), round(height * .06), round(width * .94), round(height * .94)))
        query = np.stack((cheap(image), cheap(inner)))
        # Each query is small. Use a single-threaded reduction inside CV workers.
        scores = np.einsum("nvd,qd->nvq", self.descriptors, query).max(axis=(1, 2))
        return [self.names[i] for i in np.argsort(-scores)]


def read_equipment_pack(path):
    with ZipFile(path) as pack:
        manifest = json.loads(pack.read("index.json"))
        names = manifest["names"]
        if manifest["version"] != PACK_VERSION or not names or names != sorted(set(names)):
            raise ValueError("invalid equipment pack index")
        with Image.open(BytesIO(pack.read("icons.webp"))) as source:
            atlas = np.asarray(source.convert("RGBA"))
        matrix = np.load(BytesIO(pack.read("descriptors.npy")), allow_pickle=False)
    rows = (len(names) + ATLAS_COLUMNS - 1) // ATLAS_COLUMNS
    if (atlas.shape != (rows * THUMB_SIZE, ATLAS_COLUMNS * THUMB_SIZE, 4) or
            matrix.dtype != np.int8 or matrix.shape != (len(names), DESCRIPTORS_PER_ICON, DIM)):
        raise ValueError("invalid equipment pack dimensions")
    vectors = matrix.astype(np.float32)
    vectors /= np.maximum(np.linalg.norm(vectors, axis=2, keepdims=True), 1e-6)
    sprites = {}
    for i, name in enumerate(names):
        x, y = i % ATLAS_COLUMNS * THUMB_SIZE, i // ATLAS_COLUMNS * THUMB_SIZE
        sprites[name] = atlas[y:y + THUMB_SIZE, x:x + THUMB_SIZE]
    return EquipmentPack(names, sprites, vectors)


def reference_descriptors(art):
    variants = []
    for background, stripe in (((47, 48, 50), (125, 125, 126)), ((79, 69, 48), (133, 119, 75))):
        for side in SPRITE_SIDES:
            plate = Image.new("RGB", (64, 64), background)
            ImageDraw.Draw(plate).polygon(((5, 50), (32, 23), (59, 50), (59, 62), (32, 36), (5, 62)), fill=stripe)
            sprite = art.resize((side, side), Image.Resampling.LANCZOS)
            offset = (64 - side) // 2
            plate.paste(sprite, (offset, offset), sprite)
            variants.append(cheap(plate))
    return np.clip(np.rint(np.stack(variants) * 127), -127, 127).astype(np.int8)


def build_equipment_pack(directory, output):
    paths = sorted(directory.glob("*.png"))
    if not paths:
        raise ValueError("no equipment PNGs found")
    rows = (len(paths) + ATLAS_COLUMNS - 1) // ATLAS_COLUMNS
    atlas = Image.new("RGBA", (ATLAS_COLUMNS * THUMB_SIZE, rows * THUMB_SIZE))
    descriptors = []
    for i, path in enumerate(paths):
        with Image.open(path) as source:
            art = source.convert("RGBA")
        sprite = cv2.resize(np.asarray(art), (THUMB_SIZE, THUMB_SIZE), interpolation=cv2.INTER_AREA)
        x, y = i % ATLAS_COLUMNS * THUMB_SIZE, i // ATLAS_COLUMNS * THUMB_SIZE
        atlas.paste(Image.fromarray(sprite), (x, y))
        descriptors.append(reference_descriptors(art))

    images, matrix = BytesIO(), BytesIO()
    atlas.save(images, "WEBP", lossless=True, quality=95, method=6, exact=True)
    np.save(matrix, np.stack(descriptors), allow_pickle=False)
    manifest = {"version": PACK_VERSION, "names": [path.stem for path in paths]}
    with TemporaryDirectory(dir=output.parent) as directory:
        staged = Path(directory) / output.name
        with ZipFile(staged, "w", compression=ZIP_DEFLATED) as pack:
            pack.writestr("index.json", json.dumps(manifest, ensure_ascii=False))
            pack.writestr("descriptors.npy", matrix.getvalue())
            pack.writestr("icons.webp", images.getvalue(), compress_type=ZIP_STORED)
        staged.replace(output)


if __name__ == "__main__":
    source_dir = Path(__file__).resolve().parents[1] / "assets/equipment"
    target = source_dir / "pack.zip"
    build_equipment_pack(source_dir, target)
    print(f"{target} ({target.stat().st_size:,} bytes)")
