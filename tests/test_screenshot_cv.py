"""Regression checks for report routing and equipment geometry."""

import unittest
from unittest.mock import patch

import cv2
import numpy as np
from PIL import Image

from scripts import recognize_screenshot as cv


def detection(kind, x, y, width, height=None):
    return cv.Detection(kind, (x, y, x + width, y + (height or width)), 0.9)


class ScreenshotCVTest(unittest.TestCase):
    def setUp(self):
        self.image = Image.new("RGB", (800, 1000))
        self.model = object()

    def test_covenant_only_report(self):
        covenant = detection("covenant", 140, 300, 60)
        with patch.object(cv, "detect", return_value=[covenant]), \
             patch.object(cv, "covenant_fields", return_value={"id": "miraShip"}):
            result = cv.recognize(self.image, self.model)
        self.assertEqual(result["scene"], "report")
        self.assertEqual(result["covenants"], [{"id": "miraShip"}])
        self.assertEqual(result["cards"], [])

    def test_battle_crop_uses_badges_to_route_the_covenant_row(self):
        rgb = np.zeros((210, 620, 3), dtype=np.uint8)
        row = [detection("covenant", x, 100, 90) for x in (80, 230, 380)]
        self.assertEqual(cv.report_layout(rgb, [], row, [], "auto"), "report")
        rgb[96:113, 122:128] = 255
        rgb[96:113, 266:272] = 255
        rgb[96:113, 278:284] = 255
        self.assertEqual(cv.report_layout(rgb, [], row, [], "auto"), "battle")
        with patch.object(cv, "covenant_fields", return_value={"id": "miraShip"}) as fields:
            self.assertEqual(len(cv.report_covenants(rgb, row, "battle", cv.Config())), 3)
        self.assertTrue(all(call.args[2] == "battle" for call in fields.call_args_list))

    def test_card_only_report_keeps_unknown_identity(self):
        card = detection("card", 200, 350, 160)
        collection_button = detection("covenant", 680, 710, 100)
        with patch.object(cv, "detect", return_value=[card, collection_button]), \
             patch.object(cv, "covenant_fields", return_value={"id": None}), \
             patch.object(cv, "supplement_slots"), \
             patch.object(cv, "match_operator", return_value=(None, [])):
            result = cv.recognize(self.image, self.model)
        self.assertEqual(result["scene"], "web_report")
        self.assertEqual(result["covenants"], [])
        self.assertEqual(len(result["cards"]), 1)
        self.assertIsNone(result["cards"][0]["operator_id"])

    def test_equipment_only_cannot_be_exported(self):
        equipment = detection("equip", 150, 300, 100)
        with patch.object(cv, "detect", return_value=[equipment]):
            with self.assertRaises(cv.UnsupportedScreenshot):
                cv.recognize(self.image, self.model)

    def test_multi_player_panel_cannot_be_exported(self):
        boxes = []
        for y in (100, 210, 320, 430):
            boxes.extend(detection("card", x, y, 70) for x in (320, 400, 480, 560))
            boxes.extend(detection("covenant", x, y + 10, 50) for x in (110, 170, 230))
        with patch.object(cv, "detect", return_value=boxes):
            with self.assertRaisesRegex(cv.UnsupportedScreenshot, "多人观战"):
                cv.recognize(self.image, self.model)

    def test_low_score_card_requires_roster_spacing_and_verified_portrait(self):
        rgb = np.asarray(self.image)
        row = [detection("card", x, 100, 100, 125) for x in (50, 170)]
        weak = [detection("card", x, y, 100, 125)._replace(score=.09)
                for x, y in ((290, 100), (410, 100), (290, 320))]
        identity = {"id": "char_1035_wisdel", "name": "维什戴尔", "score": .99}
        with patch.object(cv, "match_tall_operator", return_value=(identity, [identity])) as match:
            recovered = cv.recover_roster_cards(rgb, row, weak, cv.Config())
        self.assertEqual(list(recovered), [weak[0]])
        self.assertEqual(recovered[weak[0]]["operator_id"], identity["id"])
        match.assert_called_once()
        with patch.object(cv, "match_tall_operator", return_value=(None, [])):
            self.assertEqual(cv.recover_roster_cards(rgb, row, weak, cv.Config()), {})

    def test_web_frame_decides_cropped_roster_layout(self):
        cards = [detection("card", 50, 100, 100), detection("card", 175, 100, 100)]

        def state(_rgb, box, layout):
            golden = box == cards[0].xyxy if layout == "game_report" else box == cards[1].xyxy
            return ("golden" if golden else "normal"), None

        with patch.object(cv, "read_card_state", side_effect=state):
            layout = cv.report_layout(np.asarray(self.image), cards, [], [], "auto")
        self.assertEqual(layout, "web_report")

    def test_slots_require_both_alignment_and_equipment_scale(self):
        card = detection("card", 100, 100, 100)
        left = detection("equip", 108, 206, 42)
        right = detection("equip", 155, 206, 42)
        ui = detection("equip", 105, 198, 90)
        unrelated = detection("equip", 530, 710, 42)
        cards, inventory = cv.attach_slots([card], [left, right, ui, unrelated], [], "web_report")
        self.assertEqual([item["slot_index"] for item in cards[0]["slots"]], [0, 1])
        self.assertEqual(inventory, [])

    def test_card_tier_uses_both_tint_and_glyphs(self):
        box = (50, 50, 250, 250)
        for tint, with_i, expected in ((23, False, 5), (15, True, 6), (15, False, None), (23, True, None)):
            with self.subTest(tint=tint, with_i=with_i):
                image = np.zeros((280, 280, 3), dtype=np.uint8)
                cv2.polylines(image, [np.array([(60, 59), (73, 85), (86, 59)])],
                              False, (tint, 205, 230), 7)
                if with_i:
                    image[56:89, 93:101] = (tint, 205, 230)
                rgb = cv2.cvtColor(image, cv2.COLOR_HSV2RGB)
                self.assertEqual(cv.read_card_tier(rgb, box), expected)

    def test_web_level_overrides_frame_only_for_a_matching_progression(self):
        rgb = np.asarray(self.image)
        for tier, level, operator_id, frame, expected in (
            (6, 60, 'char_4182_oblvns', 'normal', 'golden'),
            (5, 1, 'char_1035_wisdel', 'golden', 'normal'),
            (None, 60, 'char_4182_oblvns', 'normal', 'golden'),
            (None, 60, 'char_4165_ctrail', 'normal', 'normal'),
            (6, None, 'char_4182_oblvns', 'normal', 'normal'),
        ):
            with self.subTest(tier=tier, level=level, operator_id=operator_id):
                card = {'bbox': [100, 100, 200, 200]}
                with patch.object(cv, 'match_operator', return_value=({'id': operator_id, 'name': operator_id}, [])), \
                     patch.object(cv, 'read_card_state', return_value=(frame, {'source': 'gold_frame'})), \
                     patch.object(cv, 'read_card_tier', return_value=tier), \
                     patch.object(cv, 'read_web_card_level', return_value=(level, .85)):
                    cv.read_operator_identity(rgb, card, 'web_report', cv.Config())
                self.assertEqual((card['state'], card['level']), (expected, level))


if __name__ == "__main__":
    unittest.main()
