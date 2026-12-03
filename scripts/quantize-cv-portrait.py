"""Calibrate portrait detector INT8 convolutions at the browser input sizes."""
import argparse
import json
from pathlib import Path
import random

import numpy as np
import onnx
from onnxruntime.quantization import CalibrationDataReader, QuantFormat, QuantType, quantize_static
from PIL import Image


def preprocess(path):
    with Image.open(path) as image:
        im = image.convert("RGB")
    w, h = im.size
    wide = w >= 1.4 * h
    size = 960 if wide else 640
    gain = size / max(w, h)
    nw, nh = round(w * gain), round(h * gain)
    width, height = ((nw + 31) // 32 * 32, (nh + 31) // 32 * 32) if wide else (size, size)
    canvas = Image.new("RGB", (width, height), (114, 114, 114))
    canvas.paste(im.resize((nw, nh), Image.BILINEAR), (round((width - nw) / 2 - .1), round((height - nh) / 2 - .1)))
    return np.ascontiguousarray((np.asarray(canvas, dtype=np.float32) / 255).transpose(2, 0, 1)[None])


class Reader(CalibrationDataReader):
    def __init__(self, paths, input_name):
        self.paths = iter(paths)
        self.input_name = input_name

    def get_next(self):
        path = next(self.paths, None)
        return None if path is None else {self.input_name: preprocess(path)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("model", type=Path)
    parser.add_argument("dataset", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    data = json.loads((args.dataset / "manifest.json").read_text(encoding="utf-8"))
    train = [item for item in data if item["split"] == "train"]
    rng = random.Random(751)
    real = [item for item in train if item["origin"] == "real"]
    sampled = rng.sample([item for item in train if item["origin"] != "real"], 36)
    paths = [args.dataset / item["image"] for item in real + sampled]
    model = onnx.load(args.model)
    nodes = [node.name for node in model.graph.node if node.op_type == "Conv"]
    # Keep the final class logits and box regressions in float.
    output_layers = [name for name in nodes if name.startswith("/model.23/") and not name.endswith("/conv/Conv")]
    print(f"Calibrating {len(paths)} training images, {len(nodes) - len(output_layers)} INT8 convolutions", flush=True)
    quantize_static(
        args.model, args.output, Reader(paths, model.graph.input[0].name),
        quant_format=QuantFormat.QDQ, per_channel=True,
        activation_type=QuantType.QUInt8, weight_type=QuantType.QInt8,
        op_types_to_quantize=["Conv"], nodes_to_exclude=output_layers,
    )
    onnx.checker.check_model(args.output)
    print(f"{args.output} {args.output.stat().st_size} bytes", flush=True)


if __name__ == "__main__":
    main()
