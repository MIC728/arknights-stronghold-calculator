import json
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory

import numpy as np
from PIL import Image

from scripts.operator_skin_pack import build_skin_pack, read_skin_pack


class OperatorSkinPackTest(unittest.TestCase):
    def test_pack_preserves_operator_ids_across_skins(self):
        with TemporaryDirectory() as directory:
            root = Path(directory)
            entries = []
            for i, key in enumerate(("char_one", "char_one", "char_two")):
                name = f"portrait_{i}.png"
                Image.new("RGB", (90, 90), (60 + i * 40, 35, 55)).save(root / name)
                entries.append({"operator_id": key, "skin": f"skin{i}", "file": name})
            manifest = root / "manifest.json"
            manifest.write_text(json.dumps(entries), encoding="utf-8")
            destination = root / "skins.zip"
            build_skin_pack(manifest, destination)
            matrix, tiles = read_skin_pack(destination)
        self.assertEqual(matrix.shape, (3, 176))
        self.assertEqual(matrix.dtype, np.int8)
        self.assertEqual([key for key, _ in tiles], ["char_one", "char_one", "char_two"])
        self.assertTrue(all(tile.shape == (64, 64, 3) for _, tile in tiles))
