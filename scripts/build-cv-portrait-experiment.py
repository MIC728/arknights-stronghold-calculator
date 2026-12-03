"""Build the opt-in browser portrait matcher from the deployed YOLO weights."""

import argparse
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import quote
from urllib.request import urlopen
from zipfile import ZipFile

import cv2
import numpy as np
import onnx
import onnxruntime as ort
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
CV = ROOT / "ui-next/public/cv"
PACK = ROOT / "assets/operators"
OUT = CV / "experiments/portrait-yolo"
MODEL = CV / "model/report_portrait_int8.onnx"
SOURCE = "https://raw.githubusercontent.com/yuanyan3060/ArknightsGameResource/main"
APPEARANCE = "/model.4/cv2/act/Mul_output_0_DequantizeLinear_Output"
FEATURE = "portrait_p3"
SIZE = 640
STRIDE = 8
GRID = 3
INSET = .06


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


def write_json(path, data):
    path.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")


def model_with_features():
    model = onnx.load(MODEL)
    graph = onnx.shape_inference.infer_shapes(model).graph
    tap = next(value for value in graph.value_info if value.name == APPEARANCE)
    model.graph.node.append(onnx.helper.make_node("Identity", [tap.name], [FEATURE]))
    output = model.graph.output.add()
    output.CopyFrom(tap)
    output.name = FEATURE
    onnx.checker.check_model(model)
    onnx.save(model, OUT / "model.onnx")


def tile(atlas, side, index):
    columns = atlas.width // side
    left, top = index % columns * side, index // columns * side
    return atlas.crop((left, top, left + side, top + side)).convert("RGBA")


def forms():
    meta = read_json(PACK / "pack/meta.json")
    operators = {op["id"]: op["name"] for op in meta["operators"]}
    files = {(op["id"], form["form"]): PACK / form["file"]
             for op in read_json(PACK / "index.json")["operators"] for form in op["portraits"]}
    rows = []
    with Image.open(PACK / "pack/thumbs.webp") as atlas:
        for entry in meta["entries"]:
            id = meta["operators"][entry["op"]]["id"]
            file = files.get((id, entry["form"]))
            if file and file.is_file():
                with Image.open(file) as image:
                    portrait = image.convert("RGBA")
            else:
                portrait = tile(atlas, meta["thumb"], entry["i"])
            rows.append((id, portrait))
    with ZipFile(PACK / "skins.zip") as pack:
        skins = json.loads(pack.read("index.json"))
        with Image.open(BytesIO(pack.read("thumbs.webp"))) as atlas:
            rows.extend((skin["operator_id"], tile(atlas, skins["tile"], i))
                        for i, skin in enumerate(skins["portraits"]) if skin["operator_id"] in operators)
    return operators, rows


def spatial_embedding(feature, x, y, side):
    """Keep this ROI grid in sync with portrait-yolo.ts."""
    positions = (np.arange(GRID) + .5) / GRID * (1 - INSET * 2) + INSET
    xs = np.clip((x + side * positions) / STRIDE - .5, 0, feature.shape[2] - 1)
    ys = np.clip((y + side * positions) / STRIDE - .5, 0, feature.shape[1] - 1)
    values = []
    for py in ys:
        for px in xs:
            x0, y0 = int(px), int(py)
            x1, y1 = min(x0 + 1, feature.shape[2] - 1), min(y0 + 1, feature.shape[1] - 1)
            wx, wy = px - x0, py - y0
            top = feature[:, y0, x0] * (1 - wx) + feature[:, y0, x1] * wx
            bottom = feature[:, y1, x0] * (1 - wx) + feature[:, y1, x1] * wx
            values.append(top * (1 - wy) + bottom * wy)
    return np.concatenate(values).astype(np.float32)


def build_gallery(rows):
    options = ort.SessionOptions()
    options.intra_op_num_threads = 4
    session = ort.InferenceSession(str(OUT / "model.onnx"), options, providers=["CPUExecutionProvider"])
    input_name = session.get_inputs()[0].name
    vectors, ids = [], []
    for side in [64, 112]:
        pitch = (side + 47) // 16 * 16
        columns = SIZE // pitch
        per_sheet = columns ** 2
        for background, regions in [
            ((31, 33, 38), [(0, 0, 1, 1), (.16, .07, .94, .85)]),
            ((233, 231, 229), [(.16, .07, .94, .85), (.27, .20, .91, .84)]),
        ]:
            variants = [(id, form.crop(tuple(round(p * size) for p, size in zip(region, [form.width, form.height] * 2))))
                        for id, form in rows for region in regions]
            for start in range(0, len(variants), per_sheet):
                canvas = np.full((SIZE, SIZE, 3), background, dtype=np.uint8)
                positions = []
                for i, (id, image) in enumerate(variants[start:start + per_sheet]):
                    x = i % columns * pitch + (pitch - side) // 2
                    y = i // columns * pitch + (pitch - side) // 2
                    pixels = cv2.resize(np.asarray(image), (side, side), interpolation=cv2.INTER_LINEAR)
                    alpha = pixels[..., 3:] / 255.0
                    canvas[y:y + side, x:x + side] = pixels[..., :3] * alpha + canvas[y:y + side, x:x + side] * (1-alpha)
                    positions.append((id, x, y))
                tensor = np.ascontiguousarray(canvas.transpose(2, 0, 1)[None], dtype=np.float32) / 255
                feature = session.run([FEATURE], {input_name: tensor})[0][0]
                for id, x, y in positions:
                    ids.append(id)
                    vectors.append(spatial_embedding(feature, x, y, side))
    matrix = np.stack(vectors)
    mean = matrix.mean(axis=0)
    matrix -= mean
    lengths = np.linalg.norm(matrix, axis=1, keepdims=True)
    matrix /= np.maximum(lengths, 1e-6)
    scale = np.maximum(np.max(np.abs(matrix), axis=1, keepdims=True), 1e-6) / 127
    quantized = np.rint(matrix / scale).astype(np.int8)
    # Each row's original norm is approximated by normalizing its int8 vector at load time.
    (OUT / "vectors.i8").write_bytes(quantized.tobytes())
    return ids, mean.tolist()


def download(path):
    with urlopen(SOURCE + "/" + quote(path), timeout=18) as response:
        return response.read()


def prepare_art(operators, cache, fetch_art):
    cache.mkdir(parents=True, exist_ok=True)
    skin_table = cache / "skin-table.json"
    if fetch_art and not skin_table.exists():
        skin_table.write_bytes(download("gamedata/excel/skin_table.json"))
    forms_by_id = {id: [f"{id}_1", f"{id}_2"] for id in operators if id.startswith("char_")}
    if skin_table.exists():
        for record in read_json(skin_table)["charSkins"].values():
            id, art = record["charId"], record.get("illustId") or ""
            stem = art.removeprefix("illust_").lower()
            if id in forms_by_id and stem.startswith(id + "_") and stem not in forms_by_id[id]:
                forms_by_id[id].append(stem)
    jobs = [(id, form) for id, forms in forms_by_id.items() for form in forms]
    (OUT / "art").mkdir(exist_ok=True)

    def pack(pair):
        id, form = pair
        # Keep static asset paths compatible with servers that decode '+'.
        filename = form.replace("#", "-").replace("+", "-plus")
        target = OUT / "art" / f"{filename}.webp"
        if target.is_file():
            return id, target.name
        source = cache / f"{form}.png"
        if not source.is_file() and fetch_art:
            try:
                source.write_bytes(download(f"skin/{form}b.png"))
            except HTTPError as error:
                if error.code != 404:
                    print(f"{form}: HTTP {error.code}", flush=True)
                return id, None
            except OSError as error:
                print(f"{form}: {error}", flush=True)
                return id, None
        if not source.is_file():
            return id, None
        with Image.open(source) as image:
            full_art = image.convert("RGBA")
            bounds = full_art.getbbox()
            if not bounds:
                return id, None
            full_art = full_art.crop(bounds)
            full_art.thumbnail((384, 384), Image.Resampling.LANCZOS)
            full_art.save(target, format="WEBP", quality=87, method=4)
        return id, target.name

    results = {}
    with ThreadPoolExecutor(max_workers=12) as pool:
        for i, (id, name) in enumerate(pool.map(pack, jobs), 1):
            if name:
                results.setdefault(id, []).append(name)
            if i % 100 == 0:
                print(f"Checked {i}/{len(jobs)} illustration files", flush=True)
    return results


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--download-art", action="store_true", help="fetch missing complete artwork into the local cache")
    parser.add_argument("--art-cache", type=Path, default=ROOT / "out/cv-portrait-art")
    parser.add_argument("--art-only", action="store_true", help="update art against an already-built embedding gallery")
    args = parser.parse_args()
    OUT.mkdir(parents=True, exist_ok=True)
    operators, rows = forms()
    if args.art_only:
        manifest = read_json(OUT / "index.json")
    else:
        model_with_features()
        ids, mean = build_gallery(rows)
        manifest = {"version": 1, "sourceModelSha256": sha256(MODEL.read_bytes()).hexdigest(),
                    "operators": operators, "ids": ids, "mean": mean}
        # Save the gallery before networking so the art step can be resumed independently.
        manifest["art"] = prepare_art(operators, args.art_cache, False)
        write_json(OUT / "index.json", manifest)
        print(f"Built {len(ids)} embeddings of dimension {len(mean)}", flush=True)
    if args.download_art or args.art_only:
        manifest["art"] = prepare_art(operators, args.art_cache, args.download_art)
    write_json(OUT / "index.json", manifest)
    print(f"{sum(map(len, manifest['art'].values()))} full illustrations for {len(manifest['art'])}/{len(operators)} operators")


if __name__ == "__main__":
    main()
