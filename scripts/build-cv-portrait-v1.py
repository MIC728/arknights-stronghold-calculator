"""Build the optional portrait gallery from the local operator pack and deployed v1 model."""
from pathlib import Path
import importlib.util
import json
import cv2
import numpy as np
import onnxruntime as ort

ROOT = Path(__file__).resolve().parents[1]
CV = ROOT / "ui-v2/public/cv"
VIEWS = [
    ((0, 0, 1, 1), (31, 33, 38)),
    ((.16, .07, .94, .85), (31, 33, 38)),
    ((.16, .07, .94, .85), (233, 231, 229)),
    ((.27, .20, .91, .84), (233, 231, 229)),
    # Tighter light-background face view matching native YOLO portrait crops without over-shrinking 64x64 skins.
    ((.34, .28, .86, .80), (233, 231, 229)),
]


def render(image, region, background):
    box = tuple(round(x * image.size[i % 2]) for i, x in enumerate(region))
    crop = np.asarray(image.crop(box))
    method = cv2.INTER_AREA if max(crop.shape[:2]) > 128 else cv2.INTER_LINEAR
    px = cv2.resize(crop, (128, 128), interpolation=method).astype(np.float32)
    alpha = px[:, :, 3:] / 255
    return np.rint(px[:, :, :3] * alpha + np.array(background, np.float32) * (1 - alpha))


def main():
    spec = importlib.util.spec_from_file_location("portrait_source", Path(__file__).with_name("build-cv-portrait-experiment.py"))
    source = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(source)
    operators, forms = source.forms()
    keys = {key: i for i, key in enumerate(operators)}
    options = ort.SessionOptions()
    options.intra_op_num_threads = 4
    model = ort.InferenceSession((CV / "model/sprite_id_w8a32.onnx").read_bytes(), options, providers=["CPUExecutionProvider"])
    rows, embeddings = [], []
    for start in range(0, len(forms), 32):
        batch = []
        for key, im in forms[start:start+32]:
            for region, bg in VIEWS:
                batch.append(render(im, region, bg))
                rows.append(keys[key])
        x = np.stack(batch) / 255
        x = (x - np.array([.485, .456, .406], np.float32)) / np.array([.229, .224, .225], np.float32)
        e = model.run([model.get_outputs()[0].name], {model.get_inputs()[0].name: x.transpose(0, 3, 1, 2)})[0]
        embeddings.append(e / np.maximum(np.linalg.norm(e, axis=1, keepdims=True), 1e-6))
    vectors = np.concatenate(embeddings)
    mean = vectors.mean(axis=0)
    vectors -= mean
    scale = np.maximum(np.abs(vectors).max(axis=1, keepdims=True), 1e-6) / 127
    dest = CV / "packs/portrait-v1"
    dest.mkdir(exist_ok=True, parents=True)
    np.rint(vectors / scale).astype(np.int8).tofile(dest / "vectors.i8")
    index = dict(version=1, ops=[dict(id=k, name=v) for k, v in operators.items()], rows=rows, mean=mean.tolist())
    (dest / "index.json").write_text(json.dumps(index, ensure_ascii=False, separators=(',', ':')), encoding='utf8')
    print(len(operators), len(rows), vectors.shape)


if __name__ == "__main__":
    main()
