# -*- coding: utf-8 -*-
"""Generate Python reference descriptors for browser `cheap()` parity tests.

Uses OPAQUE crops from a real screenshot (the runtime query path), not RGBA
sprites: canvas decoding premultiplies alpha, which is not what PIL sees.

Writes:
  ui-next/public/cv/fixtures/equipment/e00.png ...
  ui-next/public/cv/fixtures/cheap_equipment.json
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "ui-next" / "public" / "cv" / "fixtures"
SAMPLE = ROOT / "ui-next" / "public" / "cv" / "samples" / "sample_report.jpg"
REF = ROOT / "out" / "cv_ref" / "web_report.json"
sys.path.insert(0, str(ROOT / "scripts"))

from operator_descriptor import cheap  # noqa: E402


def collect_boxes() -> list[tuple[float, float, float, float]]:
    boxes: list[tuple[float, float, float, float]] = []
    if REF.is_file():
        data = json.loads(REF.read_text("utf-8"))
        for card in data.get("cards", []):
            for slot in card.get("slots", []):
                if slot.get("occupied") and slot.get("bbox"):
                    boxes.append(tuple(slot["bbox"]))  # type: ignore[arg-type]
        for item in data.get("inventory", []):
            if item.get("bbox"):
                boxes.append(tuple(item["bbox"]))  # type: ignore[arg-type]
    return boxes


def main() -> None:
    if not SAMPLE.is_file():
        raise SystemExit(f"missing sample: {SAMPLE}")
    image = Image.open(SAMPLE).convert("RGB")
    boxes = collect_boxes()
    if len(boxes) < 8:
        # Deterministic fallback crops across the lower half.
        w, h = image.size
        boxes = [(w * 0.1 + (i % 4) * w * 0.2, h * 0.5 + (i // 4) * h * 0.12,
                  w * 0.1 + (i % 4) * w * 0.2 + 90, h * 0.5 + (i // 4) * h * 0.12 + 90)
                 for i in range(8)]

    (OUT / "equipment").mkdir(parents=True, exist_ok=True)
    items = []
    for i, (x0, y0, x1, y1) in enumerate(boxes[:8]):
        side = min(x1 - x0, y1 - y0)
        pad = side * 0.08
        left = max(0, round(x0 - pad))
        top = max(0, round(y0 - pad))
        right = min(image.width, round(x1 + pad))
        bottom = min(image.height, round(y1 + pad))
        crop = image.crop((left, top, right, bottom)).convert("RGB")
        vec = cheap(crop).astype(np.float32)
        int8 = np.clip(np.rint(vec * 127), -127, 127).astype(np.int8)
        dst = OUT / "equipment" / f"e{i:02d}.png"
        crop.save(dst, "PNG")
        items.append({
            "id": f"e{i:02d}",
            "name": f"crop{i}",
            "file": f"equipment/e{i:02d}.png",
            "size": [crop.width, crop.height],
            "float": [round(float(v), 6) for v in vec],
            "int8": [int(v) for v in int8],
        })
    payload = {"dim": 176, "source": "sample_report.jpg opaque crops", "items": items}
    (OUT / "cheap_equipment.json").write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
    print(f"wrote {len(items)} opaque fixtures -> {OUT}")


if __name__ == "__main__":
    main()
