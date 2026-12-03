# -*- coding: utf-8 -*-
"""Python reference for equipment_pack.rank() on the parity crops."""
from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
FIX = ROOT / "ui-next" / "public" / "cv" / "fixtures"
sys.path.insert(0, str(ROOT / "scripts"))

from equipment_pack import read_equipment_pack  # noqa: E402


def main() -> None:
    pack = read_equipment_pack(ROOT / "assets" / "equipment" / "pack.zip")
    cheap_ref = json.loads((FIX / "cheap_equipment.json").read_text("utf-8"))
    items = []
    for item in cheap_ref["items"]:
        with Image.open(FIX / item["file"]) as source:
            crop = source.convert("RGB")
        ranking = pack.rank(np.asarray(crop))[:12]
        items.append({"id": item["id"], "file": item["file"], "top": ranking})
        print(item["id"], "top:", ranking[:3])
    (FIX / "rank_equipment.json").write_text(
        json.dumps({"items": items}, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    print(f"wrote {len(items)} rank fixtures -> {FIX / 'rank_equipment.json'}")


if __name__ == "__main__":
    main()
