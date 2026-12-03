import unittest
from io import BytesIO
from unittest.mock import Mock, patch

import numpy as np
from PIL import Image, ImageDraw

from scripts import screenshot_identity
from scripts.screenshot_identity import equipment_asset, equipment_grade, equipment_tile, match_equipment


def render_slot(name, grade, art_size, shift, *, compressed=False):
    canvas = Image.new("RGBA", (88, 88))
    draw = ImageDraw.Draw(canvas)
    dark, light = ((58, 44, 23), (146, 119, 61)) if grade == 2 else ((43, 44, 47), (101, 103, 108))
    draw.rectangle((0, 0, 88, 88), fill=dark)
    draw.polygon(((3, 51), (44, 11), (85, 51), (85, 85), (3, 85)), fill=light)
    draw.polygon(((3, 61), (44, 24), (85, 61), (85, 73), (44, 45), (3, 73)), fill=dark)
    art = Image.fromarray(equipment_asset(name)).resize((art_size, art_size), Image.Resampling.LANCZOS)
    offset = (88 - art_size) // 2
    canvas.alpha_composite(art, (offset + shift[0], offset + shift[1]))
    color = (246, 202, 105) if grade == 2 else (231, 232, 233)
    draw.line(((60, 75), (71, 65), (82, 75)), fill=color, width=4)
    if grade == 2:
        draw.line(((60, 81), (71, 71), (82, 81)), fill=color, width=4)
    draw.rectangle((3, 3, 84, 84), outline=(221, 222, 219), width=2)
    if not compressed:
        return np.asarray(canvas.convert("RGB"))
    stream = BytesIO()
    canvas.resize((37, 37), Image.Resampling.LANCZOS).convert("RGB").save(stream, "JPEG", quality=48)
    stream.seek(0)
    with Image.open(stream) as image:
        return np.asarray(image.convert("RGB"))


class EquipmentIdentityTests(unittest.TestCase):
    def test_widens_shortlist_and_keeps_hammer_variants(self):
        names = ["维式重锤", *[str(i) for i in range(1, 14)], "电流维式重锤"]
        bank = [(name, name, ()) for name in names]
        pack = Mock()
        pack.rank.return_value = names
        crop = np.zeros((40, 40, 3), dtype=np.uint8)
        with (patch.object(screenshot_identity, "equipment_pack", return_value=pack),
              patch.object(screenshot_identity, "equipment_bank", return_value=bank),
              patch.object(screenshot_identity, "verify_equipment_candidates",
                           return_value=(None, [])) as verify):
            match_equipment(crop, 0.70, 0.14)
        tried = [[row[1] for row in call.args[4]] for call in verify.call_args_list]
        self.assertEqual([names[:4] + names[-1:], names[:12] + names[-1:], names], tried)

    def test_resolves_similar_icon_with_foreground_detail(self):
        cases = (
            ("加速维式重锤", 1, 76, (2, 0), False),
            ("电流维式重锤", 2, 69, (2, 1), False),
            ("动能轰击弩", 1, 76, (-1, 0), True),
            ("动能轰击弩", 2, 77, (2, -3), True),
        )
        for name, expected_grade, art_size, shift, compressed in cases:
            with self.subTest(name=name, grade=expected_grade, compressed=compressed):
                try:
                    crop = render_slot(name, expected_grade, art_size, shift, compressed=compressed)
                except FileNotFoundError:
                    self.skipTest("Local equipment artwork is required")
                tile = equipment_tile(crop)
                grade, _ = equipment_grade(tile)
                identity, candidates = match_equipment(crop, 0.70, 0.14, tile=tile, grade=grade)
                self.assertEqual(expected_grade, grade)
                self.assertIsNotNone(identity)
                self.assertEqual(name, identity["name"])
                self.assertEqual(identity, candidates[0])
