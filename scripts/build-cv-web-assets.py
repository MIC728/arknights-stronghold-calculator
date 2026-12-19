# -*- coding: utf-8 -*-
"""Build the browser-side CV assets consumed by ui-v2/src/cv/*.

Outputs (all under ui-v2/public/cv/):
  model/report_allinone_int8.onnx  Six-class INT8 detector (+ battle sprite) when provided
  model/report_portrait_int8.onnx  Five-class INT8 detector when provided
  model/report_int8.onnx           Legacy detector when newer models are absent
  model/sprite_id_w8a32.onnx       Battle sprite 192d embedding + Dir5 model (optional)
  model/sprite_dir_v62_w8a32.onnx  Dedicated SpatialDirCNN5 v6.2 direction/BG model (optional)
  ort/ort.wasm.min.js           onnxruntime-web WASM entry
  ort/ort-wasm-simd-threaded.mjs
  ort/ort-wasm-simd-threaded.wasm
  opencv/opencv.js              @techstark/opencv-js single-file build
  packs/operators/{meta.json,thumbs.webp,desc.i8.npy}
  packs/skins/{index.json,thumbs.webp,descriptors.npy}     (optional)
  packs/sprites/{vectors.i8,index.json}                    (optional)
  packs/equipment/{index.json,icons.webp,descriptors.npy}
  packs/covenants/*.png
  packs/digits.json             precomputed digit OCR template bank
  manifest.json

Usage:
  python scripts/build-cv-web-assets.py --force
"""
from __future__ import annotations

import argparse
import json
import shutil
import sys
import subprocess
import tempfile
import zipfile
from io import BytesIO
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
UI = ROOT / "ui-v2"
OUT = UI / "public" / "cv"
REPORT_PT = ROOT / "assets" / "models" / "report.pt"

# Final detection head mixes box coords (0..650) and class scores (0..1) into one
# tensor; quantizing it collapses class scores to 0. Keep it in float.
QUANT_EXCLUDE = ["/model.23/Concat_3", "/model.23/Sigmoid", "/model.23/Mul_2"]
DEFAULT_CONF = 0.30


def log(msg: str) -> None:
    print(f"[cv-assets] {msg}", flush=True)


def calibrate_images(explicit: Path | None) -> list[Path]:
    if explicit is not None:
        images = sorted([p for p in explicit.rglob("*") if p.suffix.lower() in {".jpg", ".jpeg", ".png", ".webp"}])
    else:
        samples = {
            path.name: path
            for folder in (ROOT, OUT / "samples" / "root")
            for path in folder.glob("*")
            if path.is_file() and path.suffix.lower() in {".jpg", ".png"}
        }
        images = [samples[name] for name in sorted(samples)]
    images = [p for p in images if p.stat().st_size > 20_000]
    if not images:
        raise SystemExit("no calibration screenshots found; pass --calib <dir> with real game screenshots")
    return images[:8]


def letterbox(path: Path, size: int = 640):
    import numpy as np
    from PIL import Image

    im = Image.open(path).convert("RGB")
    w, h = im.size
    r = min(size / w, size / h)
    nw, nh = max(1, round(w * r)), max(1, round(h * r))
    # Same rounding as ultralytics LetterBox / ui-v2/src/cv/detector.ts.
    px, py = round((size - nw) / 2 - 0.1), round((size - nh) / 2 - 0.1)
    canvas = Image.new("RGB", (size, size), (114, 114, 114))
    canvas.paste(im.resize((nw, nh), Image.BILINEAR), (px, py))
    a = np.asarray(canvas, dtype=np.float32) / 255.0
    return np.ascontiguousarray(a.transpose(2, 0, 1)[None])


def build_model(force: bool, calib: Path | None) -> Path:
    target = OUT / "model" / "report_int8.onnx"
    if target.is_file() and not force:
        log(f"model exists, skip ({target.stat().st_size/1048576:.2f} MB)")
        return target
    if not REPORT_PT.is_file():
        raise SystemExit(f"missing detector weights: {REPORT_PT}")

    import numpy as np
    import onnxruntime as ort
    from onnxruntime.quantization import CalibrationDataReader, QuantFormat, QuantType, quantize_static
    from ultralytics import YOLO

    work = Path(tempfile.mkdtemp(prefix="cv-assets-"))
    shutil.copy2(REPORT_PT, work / "report.pt")
    log("exporting ONNX (opset 13)…")
    yolo = YOLO(str(work / "report.pt"))
    exported = Path(yolo.export(format="onnx", imgsz=640, opset=13, simplify=True, dynamic=False, half=False))
    fp32 = work / "report_fp32.onnx"
    shutil.copy2(exported, fp32)
    log(f"fp32 onnx: {fp32.stat().st_size/1048576:.2f} MB")

    images = calibrate_images(calib)
    log(f"calibrating on {len(images)} screenshots")

    class Reader(CalibrationDataReader):
        def __init__(self, name: str):
            self.it = iter([{name: letterbox(p)} for p in images])

        def get_next(self):
            return next(self.it, None)

    session = ort.InferenceSession(str(fp32), providers=["CPUExecutionProvider"])
    input_name = session.get_inputs()[0].name
    target.parent.mkdir(parents=True, exist_ok=True)
    log("quantizing INT8 (QDQ, per-channel)…")
    quantize_static(
        str(fp32), str(target), Reader(input_name),
        quant_format=QuantFormat.QDQ,
        per_channel=True,
        activation_type=QuantType.QUInt8,
        weight_type=QuantType.QInt8,
        calibrate_method=ort.quantization.CalibrationMethod.MinMax,
        nodes_to_exclude=QUANT_EXCLUDE,
    )
    log(f"int8 onnx: {target.stat().st_size/1048576:.2f} MB")
    shutil.rmtree(work, ignore_errors=True)
    return target


def copy_ort() -> list[Path]:
    src = UI / "node_modules" / "onnxruntime-web" / "dist"
    mapping = {
        "ort.wasm.min.js": OUT / "ort" / "ort.wasm.min.js",
        "ort-wasm-simd-threaded.mjs": OUT / "ort" / "ort-wasm-simd-threaded.mjs",
        "ort-wasm-simd-threaded.wasm": OUT / "ort" / "ort-wasm-simd-threaded.wasm",
    }
    missing = [name for name in mapping if not (src / name).is_file()]
    if missing:
        raise SystemExit(f"onnxruntime-web not installed in ui-v2 (missing {missing}); run npm install first")
    for name, dst in mapping.items():
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(src / name, dst)
    # Some static hosts serve .mjs as application/octet-stream. The app patches
    # ORT's loader name to .js, so ship an identical .js copy for those hosts.
    loader_js = OUT / "ort" / "ort-wasm-simd-threaded.js"
    shutil.copy2(src / "ort-wasm-simd-threaded.mjs", loader_js)
    return [*mapping.values(), loader_js]


def copy_opencv() -> Path:
    src = UI / "node_modules" / "@techstark" / "opencv-js" / "dist" / "opencv.js"
    if not src.is_file():
        raise SystemExit("@techstark/opencv-js not installed in ui-v2; run npm install first")
    dst = OUT / "opencv" / "opencv.js"
    dst.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(src, dst)
    return dst


def extract_zip(src: Path, dst: Path, wanted: tuple[str, ...]) -> None:
    if not src.is_file():
        log(f"skip missing {src}")
        return
    dst.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(src) as pack:
        for name in wanted:
            with pack.open(name) as handle:
                (dst / name).write_bytes(handle.read())


def copy_covenants(source: Path) -> None:
    destination = OUT / "packs" / "covenants"
    destination.mkdir(parents=True, exist_ok=True)
    icons = sorted(source.glob("*.png"))
    for icon in icons:
        shutil.copy2(icon, destination / icon.name)
    (destination / "index.json").write_text(
        json.dumps([icon.stem for icon in icons], ensure_ascii=False), encoding="utf-8"
    )


def copy_packs(reference_images: Path | None = None) -> None:
    op_src = ROOT / "assets" / "operators" / "pack"
    op_dst = OUT / "packs" / "operators"
    op_dst.mkdir(parents=True, exist_ok=True)
    extract_zip(ROOT / "assets" / "operators" / "skins.zip", OUT / "packs" / "skins",
                ("index.json", "descriptors.npy", "thumbs.webp"))
    if reference_images is not None:
        build_reference_packs(reference_images, op_src / "meta.json", op_dst)
        return
    for name in ("meta.json", "thumbs.webp", "desc.i8.npy"):
        if (op_src / name).is_file():
            shutil.copy2(op_src / name, op_dst / name)
    extract_zip(ROOT / "assets" / "equipment" / "pack.zip", OUT / "packs" / "equipment",
                ("index.json", "descriptors.npy", "icons.webp"))
    copy_covenants(ROOT / "assets" / "covenants")


def build_reference_packs(source: Path, metadata: Path, operator_output: Path) -> None:
    from equipment_pack import build_equipment_pack

    for kind in ("equipment", "covenants"):
        if not any((source / kind).glob("*.png")):
            raise SystemExit(f"missing reference PNGs in {source / kind}")

    build_operator_pack(source / "operators", metadata, operator_output)
    with tempfile.TemporaryDirectory() as temp:
        pack = Path(temp) / "equipment.zip"
        build_equipment_pack(source / "equipment", pack)
        extract_zip(pack, OUT / "packs" / "equipment", ("index.json", "descriptors.npy", "icons.webp"))
    copy_covenants(source / "covenants")


def build_operator_pack(source: Path, metadata: Path, operator_output: Path, *, complete: bool = False) -> None:
    import numpy as np
    from PIL import Image
    from operator_descriptor import cheap, inner

    meta = json.loads(metadata.read_text(encoding="utf-8"))
    catalog = json.loads((ROOT / "assets" / "operators" / "index.json").read_text(encoding="utf-8"))
    filenames = {
        (operator["id"], asset["form"]): Path(asset["file"]).name
        for operator in catalog["operators"] for asset in operator["portraits"]
    }
    entries = []
    images = []
    for entry in meta["entries"]:
        operator_id = meta["operators"][entry["op"]]["id"]
        filename = filenames.get((operator_id, entry["form"]))
        if filename and (path := source / filename).is_file():
            entries.append({**entry, "i": len(images)})
            with Image.open(path) as image:
                # Transparent PNG pixels can contain unrelated atlas colors.
                # Composite before both resampling and descriptor extraction.
                rgba = image.convert("RGBA")
                portrait = Image.new("RGB", rgba.size, "black")
                portrait.paste(rgba, mask=rgba.getchannel("A"))
                images.append(portrait)
    if not images:
        raise SystemExit(f"no operator portraits matching assets/operators/index.json in {source}")
    if complete and entries != meta["entries"]:
        raise SystemExit("Missing or reordered portraits, refusing to change local operator indices")

    columns = 16
    tile = meta["thumb"]
    rows = (len(images) + columns - 1) // columns
    atlas = Image.new("RGB", (columns * tile, rows * tile))
    descriptors = []
    for i, image in enumerate(images):
        atlas.paste(image.resize((tile, tile), Image.Resampling.LANCZOS),
                    (i % columns * tile, i // columns * tile))
        descriptors.append(cheap(inner(image, .94)))
    matrix = np.stack(descriptors)
    values = np.clip(np.rint(matrix * 127), -127, 127).astype(np.int8)
    atlas.save(operator_output / "thumbs.webp", "WEBP", quality=85, method=6)
    np.save(operator_output / "desc.i8.npy", values, allow_pickle=False)
    if complete or (operator_output / "desc.f16.npy").exists():
        np.save(operator_output / "desc.f16.npy", matrix.astype(np.float16), allow_pickle=False)
    if not complete:
        (operator_output / "meta.json").write_text(
            json.dumps({**meta, "entries": entries}, ensure_ascii=False), encoding="utf-8"
        )
    log(f"packed {len(entries)} operator portraits from {source}")


def copy_sample() -> None:
    # Small dev-only sample for the browser self-test page.
    for name in ("0c2dbbe760ee46e0c5206bbef0ee3965.jpg", "b4c548d80b60ebb23b67d8d43d3361b0.jpg"):
        for folder in (OUT / "samples" / "root", ROOT):
            src = folder / name
            if src.is_file():
                dst = OUT / "samples" / "sample_report.jpg"
                dst.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(src, dst)
                return


def build_digits() -> Path:
    sys.path.insert(0, str(ROOT / "scripts"))
    from recognize_screenshot import digit_templates  # noqa: E402

    vectors, labels, ratios = digit_templates()
    payload = {
        "dim": int(vectors.shape[1]),
        "vectors": [[round(float(x), 5) for x in row] for row in vectors],
        "labels": [int(x) for x in labels],
        "ratios": [round(float(x), 5) for x in ratios],
    }
    target = OUT / "packs" / "digits.json"
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    log(f"digits.json: {len(payload['vectors'])} templates, {target.stat().st_size/1024:.0f} KB")
    return target


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--force", action="store_true", help="re-export and re-quantize the model")
    parser.add_argument("--calib", type=Path, help="directory with calibration screenshots")
    parser.add_argument("--detector-onnx", type=Path, help="install a 5-class or 6-class dynamic INT8 ONNX detector")
    parser.add_argument("--sprite-id-dir", type=Path, help="directory with Plan B W8A32 ONNX, vectors_b.i8, and sprite_gallery_index.json")
    parser.add_argument("--sprite-dir-onnx", type=Path, help="install a SpatialDirCNN5 W8A32 ONNX direction/BG gate")
    parser.add_argument("--sync-models-only", action="store_true", help="only install model/sprite assets and regenerate manifest.json")
    parser.add_argument("--portrait-v1", action="store_true", help="rebuild the optional portrait vector gallery from local forms and the installed v1 model")
    parser.add_argument("--reference-images", type=Path, help="local directory containing operators/, equipment/ and covenants/")
    parser.add_argument("--operators-only", action="store_true", help="rebuild local operator references and sync the web pack")
    args = parser.parse_args()
    if args.operators_only:
        local = ROOT / "assets" / "operators" / "pack"
        web = OUT / "packs" / "operators"
        build_operator_pack(local.parent / "portraits", local / "meta.json", local, complete=True)
        web.mkdir(parents=True, exist_ok=True)
        for name in ("meta.json", "thumbs.webp", "desc.i8.npy", "desc.f16.npy"):
            shutil.copy2(local / name, web / name)
        manifest_path = OUT / "manifest.json"
        if manifest_path.is_file():
            manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
            for path in web.iterdir():
                if path.is_file():
                    manifest["files"][path.relative_to(OUT).as_posix()] = path.stat().st_size
            manifest["total_bytes"] = sum(manifest["files"].values())
            manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
        return

    OUT.mkdir(parents=True, exist_ok=True)
    allinone_model = OUT / "model" / "report_allinone_int8.onnx"
    portrait_model = OUT / "model" / "report_portrait_int8.onnx"
    legacy_model = OUT / "model" / "report_int8.onnx"

    def _load_onnx_checked(path: Path):
        import onnx

        if not path.is_file():
            parser.error(f"missing ONNX file: {path}")
        model = onnx.load_from_string(path.read_bytes())
        onnx.checker.check_model(model)
        return model

    if args.detector_onnx:
        model = _load_onnx_checked(args.detector_onnx)
        dims = model.graph.output[0].type.tensor_type.shape.dim
        shape = model.graph.input[0].type.tensor_type.shape.dim
        out_ch = dims[1].dim_value if len(dims) == 3 else None
        if (out_ch not in (9, 10) or len(shape) != 4
                or any(dim.HasField("dim_value") for dim in shape[2:])
                or not any(node.op_type == "QuantizeLinear" for node in model.graph.node)):
            parser.error("--detector-onnx needs a 5-class or 6-class INT8 ONNX with dynamic height and width")
        target = allinone_model if out_ch == 10 else portrait_model
        target.parent.mkdir(parents=True, exist_ok=True)
        if args.detector_onnx.resolve() != target.resolve():
            shutil.copy2(args.detector_onnx, target)
        log(f"installed {target.name}: {target.stat().st_size} bytes")

    if args.sprite_id_dir:
        src_dir = args.sprite_id_dir
        onnx_src = next((src_dir / n for n in ("plan_b_w8a32.onnx", "diag_w8a32.onnx", "sprite_id_w8a32.onnx") if (src_dir / n).is_file()), None)
        vec_src = next((src_dir / n for n in ("vectors_b.i8", "vectors.i8") if (src_dir / n).is_file()), None)
        idx_src = next((src_dir / n for n in ("sprite_gallery_index.json", "index.json") if (src_dir / n).is_file()), None)
        if onnx_src is None or vec_src is None or idx_src is None:
            parser.error(f"--sprite-id-dir {src_dir} must contain W8A32 ONNX, vectors_b.i8, and sprite_gallery_index.json")
        id_model = _load_onnx_checked(onnx_src)
        if len(id_model.graph.output) < 2:
            parser.error(f"{onnx_src} must expose embedding and dir5 outputs")
        idx_data = json.loads(idx_src.read_text(encoding="utf-8"))
        dim = int(idx_data.get("dim", 0))
        rows = idx_data.get("rows", [])
        if idx_data.get("version") != 1 or dim <= 0 or vec_src.stat().st_size != len(rows) * dim:
            parser.error(f"sprite gallery size mismatch between {idx_src.name} and {vec_src.name}")
        id_dst = OUT / "model" / "sprite_id_w8a32.onnx"
        id_dst.parent.mkdir(parents=True, exist_ok=True)
        if onnx_src.resolve() != id_dst.resolve():
            shutil.copy2(onnx_src, id_dst)
        pack_dst = OUT / "packs" / "sprites"
        pack_dst.mkdir(parents=True, exist_ok=True)
        shutil.copy2(vec_src, pack_dst / "vectors.i8")
        shutil.copy2(idx_src, pack_dst / "index.json")
        log(f"installed sprite ID ({onnx_src.name} -> {id_dst.name}, {id_dst.stat().st_size} bytes, {len(rows)} rows, {len(idx_data.get('ops', []))} ops)")

    if args.sprite_dir_onnx:
        _load_onnx_checked(args.sprite_dir_onnx)
        dir_dst = OUT / "model" / "sprite_dir_v62_w8a32.onnx"
        dir_dst.parent.mkdir(parents=True, exist_ok=True)
        if args.sprite_dir_onnx.resolve() != dir_dst.resolve():
            shutil.copy2(args.sprite_dir_onnx, dir_dst)
        log(f"installed {dir_dst.name}: {dir_dst.stat().st_size} bytes")

    if allinone_model.is_file():
        detector = "allinone_int8"
    elif portrait_model.is_file():
        detector = "portrait_int8"
    else:
        detector = "legacy_int8"
    if not args.sync_models_only:
        if detector == "legacy_int8":
            build_model(args.force, args.calib)
        copy_ort()
        copy_opencv()
        copy_packs(args.reference_images)
        copy_sample()
        build_digits()

    if args.portrait_v1:
        subprocess.run([sys.executable, str(ROOT / "scripts/build-cv-portrait-v1.py")], check=True)
    manifest_path = OUT / "manifest.json"
    excluded = {manifest_path}
    if detector == "allinone_int8":
        excluded.update({legacy_model, portrait_model})
    elif detector == "portrait_int8":
        excluded.update({legacy_model, allinone_model})
    files = sorted(p for p in OUT.rglob("*") if p.is_file() and p not in excluded)
    total = sum(p.stat().st_size for p in files)
    manifest = {
        "version": 1,
        "generated_by": "scripts/build-cv-web-assets.py",
        "detector": detector,
        "total_bytes": total,
        "files": {str(p.relative_to(OUT)).replace("\\", "/"): p.stat().st_size for p in files},
    }
    manifest_path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    log(f"detector={detector}, total {total/1048576:.2f} MB in {len(files)} files -> {OUT}")


if __name__ == "__main__":
    main()
