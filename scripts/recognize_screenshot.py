# -*- coding: utf-8 -*-
"""Extract visible fields from a battle HUD or result screenshot as JSON."""

import argparse
import json
import os
import statistics
import sys
from collections import namedtuple
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont, ImageOps

if __package__:
    from .screenshot_identity import (
        equipment_bank, equipment_grade, equipment_tile, match_equipment, match_operator,
        match_tall_operator, operator_keypoint_bank, operator_pack,
    )
else:
    from screenshot_identity import (
        equipment_bank, equipment_grade, equipment_tile, match_equipment, match_operator,
        match_tall_operator, operator_keypoint_bank, operator_pack,
    )

ROOT = Path(__file__).resolve().parents[1]
WEIGHTS = ROOT / "assets/models/report.pt"
CLASSES = {"covenant", "card", "equip", "equip_empty"}
COVENANT_NAMES = dict([
    ("yanShip", "炎"), ("sargonShip", "萨尔贡"), ("victoriaShip", "维多利亚"),
    ("kjeragShip", "谢拉格"), ("lateranoShip", "拉特兰"), ("egirShip", "阿戈尔"),
    ("siracusaShip", "叙拉古"), ("kazimierzShip", "卡西米尔"), ("ursusShip", "乌萨斯"),
    ("iberiaShip", "伊比利亚"), ("lethaniaShip", "莱塔尼亚"), ("investShip", "投资人"),
    ("visiShip", "远见"), ("maniShip", "调和"), ("preciShip", "精准"),
    ("steadShip", "坚守"), ("raidShip", "突袭"), ("miraShip", "奇迹"),
    ("indomShip", "不屈"), ("swiftShip", "迅捷"), ("deputShip", "助力"),
    ("skillfulShip", "灵巧"), ("emptyShip", "协防干员"), ("soloShip", "独行"),
    ("suntShip", "绝技"), ("arcaneShip", "奥术"), ("docShip", "聚合"),
])
NO_BATTLE_COUNTER = {"maniShip", "emptyShip", "suntShip", "soloShip"}
DEFAULT_DETECTION_CONF = 0.30
CARD_CANDIDATE_CONF = 0.045
Detection = namedtuple("Detection", "kind xyxy score source", defaults=("yolo",))


class UnsupportedScreenshot(ValueError):
    """The screenshot does not provide a single report to export."""


@dataclass(frozen=True)
class Config:
    scene: str = "auto"
    detection_conf: float | None = None
    imgsz: int | None = None
    icon_score: float = 0.55
    icon_margin: float = 0.09
    digit_score: float = 0.74
    digit_margin: float = 0.045
    operator_score: float = 0.84
    operator_margin: float = 0.10
    equipment_score: float = 0.70
    equipment_margin: float = 0.14
    slot_conf: float | None = None
    identity_workers: int = 4


def midpoint(box):
    x0, y0, x1, y1 = box
    return (x0 + x1) / 2, (y0 + y1) / 2


def glyph_box(box, image_width, scene):
    x0, y0, x1, y1 = box
    diameter = y1 - y0
    if scene != "battle" and x1 >= image_width * 0.94 and x1 - x0 < diameter * 0.84:
        # The right margin can truncate the detector's box while leaving the
        # digit row intact. Use the height to estimate the badge center.
        return x0, y0, x0 + diameter, y1
    return box


def cut(image, x0, y0, x1, y1):
    height, width = image.shape[:2]
    return image[max(0, round(y0)):min(height, round(y1)),
                 max(0, round(x0)):min(width, round(x1))]


def iou(first, second):
    a, b, c, d = first
    x, y, r, s = second
    shared = max(0, min(c, r) - max(a, x)) * max(0, min(d, s) - max(b, y))
    return shared / max(1, (c - a) * (d - b) + (r - x) * (s - y) - shared)


def yolo_candidates(model, image, allowed, imgsz, confidence, *, source="yolo", offset=(0, 0)):
    indices = [idx for idx, name in model.names.items() if name in allowed]
    if not indices:
        return []
    result = model.predict(image, imgsz=imgsz, conf=confidence, classes=indices, verbose=False)[0]
    dx, dy = offset
    return [
        Detection(result.names[int(cls)], (x0 + dx, y0 + dy, x1 + dx, y1 + dy), score, source)
        for x0, y0, x1, y1, score, cls in result.boxes.data.cpu().tolist()
    ]


def detect(model, image, config):
    if not CLASSES.intersection(model.names.values()):
        raise ValueError("checkpoint has no supported classes")
    confidence = config.detection_conf if config.detection_conf is not None else DEFAULT_DETECTION_CONF
    keep_card_candidates = config.detection_conf is None and config.scene != "battle"
    floor = CARD_CANDIDATE_CONF if keep_card_candidates else confidence
    detections = yolo_candidates(model, image, CLASSES, config.imgsz or 640, floor)
    merged = []
    for candidate in sorted(detections, key=lambda d: d.score, reverse=True):
        if candidate.score < confidence and not (keep_card_candidates and candidate.kind == "card"):
            continue
        if not any(candidate.kind == seen.kind and iou(candidate.xyxy, seen.xyxy) >= 0.55
                   for seen in merged):
            merged.append(candidate)
    return merged


def alpha_bounds(image):
    alpha = np.asarray(image.convert("RGBA"))[:, :, 3]
    ys, xs = np.where(alpha > 36)
    return alpha[ys.min():ys.max() + 1, xs.min():xs.max() + 1] if len(ys) else None


@lru_cache(maxsize=1)
def icon_templates():
    templates = {}
    for path in sorted((ROOT / "assets/covenants").glob("*.png")):
        with Image.open(path) as image:
            alpha = alpha_bounds(image)
        if alpha is None:
            continue
        h, w = alpha.shape
        templates[path.stem] = [
            cv2.resize(alpha, (max(1, round(size * w / max(h, w))),
                               max(1, round(size * h / max(h, w)))), interpolation=cv2.INTER_AREA)
            for size in (40, 46, 52, 58, 64, 69)
        ]
    if not templates:
        raise ValueError("no covenant icons found in assets/covenants")
    return templates


def match_icon(rgb, box, visible_right=None):
    x0, y0, x1, y1 = box
    x, y = midpoint(box)
    radius = min(x1 - x0, y1 - y0) * 0.37
    patch = cut(rgb, x - radius, y - radius, x + radius, y + radius)
    if min(patch.shape[:2]) < 10:
        return []
    gray = cv2.resize(cv2.cvtColor(patch, cv2.COLOR_RGB2GRAY), (80, 80))
    visible = round((visible_right - (x - radius)) * 80 / (2 * radius)) if visible_right else 80
    scores = []
    for name, templates in icon_templates().items():
        best = 0.0
        for template in templates:
            height, width = 80 - template.shape[0] + 1, 80 - template.shape[1] + 1
            x_start, x_end = max(0, width // 2 - 8), width // 2 + 9
            y_start, y_end = max(0, height // 2 - 8), height // 2 + 9
            if visible >= 80:
                result = cv2.matchTemplate(gray, template, cv2.TM_CCOEFF_NORMED)
                best = max(best, float(np.abs(result[y_start:y_end, x_start:x_end]).max()))
                continue
            for left in range(x_start, min(x_end, width)):
                size = min(template.shape[1], visible - left)
                if size < template.shape[1] * 0.72:
                    continue
                result = cv2.matchTemplate(gray[:, left:left + size], template[:, :size], cv2.TM_CCOEFF_NORMED)
                best = max(best, float(np.abs(result[y_start:y_end]).max()))
        scores.append((name, best))
    return sorted(scores, key=lambda item: item[1], reverse=True)


def activation(rgb, box, level):
    patch = cut(rgb, *box)
    if min(patch.shape[:2]) < 12:
        return None
    hsv = cv2.cvtColor(cv2.resize(patch, (64, 64)), cv2.COLOR_RGB2HSV)
    ys, xs = np.ogrid[-31.5:32.5, -31.5:32.5]
    radial = np.hypot(xs, ys) / 32
    fill = hsv[radial < 0.55, 2]
    ring = hsv[(radial > 0.75) & (radial < 0.97), 2]
    center_light = float(np.median(fill))
    ring_light = float(np.median(ring))
    bright_fraction = float(np.mean(ring > 125))
    if level is not None or (center_light >= 105 and ring_light >= 115):
        return True
    if bright_fraction >= 0.68 and np.quantile(fill, 0.9) >= 155:
        return True
    if center_light < 82 and ring_light < 105 and bright_fraction < 0.55:
        return False
    return None


def read_roman(rgb, box):
    x, _ = midpoint(box)
    h = box[3] - box[1]
    top = box[1]
    crop = cut(rgb, x - h * 0.16, top - h * 0.10, x + h * 0.16, top + h * 0.17)
    if min(crop.shape[:2]) < 6:
        return None
    hsv = cv2.cvtColor(crop, cv2.COLOR_RGB2HSV)
    mask = np.asarray((hsv[:, :, 2] >= 193) & (hsv[:, :, 1] <= 69), dtype=np.uint8)
    _, _, stats, _ = cv2.connectedComponentsWithStats(mask)
    strokes = sorted((left, y, width, height) for left, y, width, height, area in stats[1:]
                     if h * 0.105 <= height <= h * 0.27 and
                     h * 0.019 <= width <= h * 0.082 and height >= 2.15 * width and
                     area >= width * height * 0.68 and y <= h * 0.14)
    if len(strokes) == 1:
        left, _, width, _ = strokes[0]
        return 1 if abs(left + width / 2 - crop.shape[1] / 2) <= h * 0.037 else None
    if len(strokes) == 2:
        left, right = strokes
        center = (left[0] + right[0] + right[2]) / 2
        if (abs(left[1] - right[1]) <= h * 0.035 and
                abs(left[3] - right[3]) <= h * 0.045 and
                h * 0.01 <= right[0] - left[0] - left[2] <= h * 0.095 and
                abs(center - crop.shape[1] / 2) <= h * 0.045):
            return 2
    return None


def v_glyph(component):
    height, width = component.shape
    upper = component[height // 8:height // 3].any(axis=0)
    lower = component[height * 3 // 4:].any(axis=0)
    left, right = width * 2 // 5, (width * 3 + 4) // 5
    return (upper[:left].mean() >= 0.45 and upper[right:].mean() >= 0.45
            and not upper[left:right].any() and 0 < lower.sum() <= 0.68 * width
            and not lower[:width // 8].any() and not lower[width - width // 8:].any())


def read_card_tier(rgb, box):
    """Resolve V and VI using the gold/orange glyphs in the top-left badge."""
    x0, y0, x1, _ = box
    side = x1 - x0
    left, top = max(0, round(x0 - 0.16 * side)), max(0, round(y0 - 0.16 * side))
    patch = cut(rgb, left, top, x0 + 0.39 * side, y0 + 0.32 * side)
    if min(patch.shape[:2]) < 12:
        return None
    hue, saturation, value = cv2.cvtColor(patch, cv2.COLOR_RGB2HSV).transpose(2, 0, 1)
    mask = (hue >= 4) & (hue <= 38) & (saturation >= 85) & (value >= 140)
    _, labels, stats, _ = cv2.connectedComponentsWithStats(mask.astype(np.uint8))
    glyphs = [(i, x, y, w, h, area) for i, (x, y, w, h, area) in enumerate(stats[1:], 1)
              if max(7, 0.075 * side) <= h <= 0.23 * side and
              -0.115 * side <= top + y - y0 <= 0.16 * side]
    tiers = set()
    for i, x, y, w, h, _ in glyphs:
        if not (-0.12 * side <= left + x - x0 <= 0.16 * side and 0.67 * h <= w <= 1.21 * h):
            continue
        if not v_glyph(labels[y:y + h, x:x + w] == i):
            continue
        tint = float(np.median(hue[labels == i]))
        has_i = any(0 < ix - (x + w) <= 0.26 * h and abs(iy - y) <= 0.17 * h
                    and abs(ih - h) <= 0.16 * h and 0.1 * h <= iw <= 0.40 * h
                    and area >= 0.73 * iw * ih and abs(float(np.median(hue[labels == j])) - tint) <= 5
                    for j, ix, iy, iw, ih, area in glyphs)
        if has_i and tint <= 19:
            tiers.add(6)
        elif not has_i and tint >= 20:
            tiers.add(5)
    return next(iter(tiers)) if len(tiers) == 1 else None


def digit_vector(mask):
    gray = cv2.resize(mask.astype(np.float32), (20, 28), interpolation=cv2.INTER_AREA)
    return (gray / (np.linalg.norm(gray) + 1e-6)).ravel()


@lru_cache(maxsize=1)
def digit_templates():
    windows_dir = os.environ.get("WINDIR") or os.environ.get("SystemRoot")
    fonts = Path(windows_dir) / "Fonts" if windows_dir else None
    font_names = (
        "arial.ttf", "arialbd.ttf", "segoeui.ttf", "segoeuil.ttf", "calibri.ttf",
        "calibril.ttf", "Deng.ttf", "msyh.ttc",
    )
    loaded = [ImageFont.truetype(str(fonts / name), 62) for name in font_names
              if fonts is not None and (fonts / name).is_file()]
    if not loaded:
        loaded = [ImageFont.load_default(size=62)]
    vectors, labels, ratios = [], [], []
    for digit in "0123456789":
        for font in loaded:
            image = Image.new("L", (90, 95))
            ImageDraw.Draw(image).text((8, 0), digit, font=font, fill=255)
            gray = np.asarray(image)
            for threshold in (100, 170):
                ys, xs = np.where(gray > threshold)
                if not len(ys):
                    continue
                patch = gray[ys.min():ys.max() + 1, xs.min():xs.max() + 1] > threshold
                vectors.append(digit_vector(patch))
                ratios.append(patch.shape[1] / patch.shape[0])
                labels.append(int(digit))
    return np.asarray(vectors), np.asarray(labels), np.asarray(ratios)


def classify_digit(mask, config):
    templates, digits, ratios = digit_templates()
    ratio = mask.shape[1] / mask.shape[0]
    scores = templates @ digit_vector(mask) - 0.16 * np.abs(np.log(ratio / ratios))
    # Preserve the counters of 0/6/8/9. On this UI the silhouette of a 6 can
    # match the wrong font's 5 when compared by correlation alone.
    background = np.pad(~mask, 1, constant_values=True).astype(np.uint8)
    _, holes, stats, _ = cv2.connectedComponentsWithStats(background, connectivity=4)
    outside = holes[0, 0]
    count = sum(label not in (0, outside) and area > max(2, mask.size * 0.017)
                for label, (_, _, _, _, area) in enumerate(stats))
    if count:
        scores[np.isin(digits, (1, 2, 3, 5, 7))] -= 0.19
        if count == 1:
            scores[digits == 8] -= 0.09
        else:
            scores[np.isin(digits, (0, 4, 6, 9))] -= 0.11
    ranked = sorted(((float(scores[digits == i].max()), i) for i in range(10)), reverse=True)
    score, symbol = ranked[0]
    if score < config.digit_score or score - ranked[1][0] < config.digit_margin:
        return None
    return symbol, score


def digit_line(hsv, threshold, diameter, config):
    mask = np.asarray((hsv[:, :, 2] >= threshold) & (hsv[:, :, 1] <= 70), dtype=np.uint8)
    _, components, stats, _ = cv2.connectedComponentsWithStats(mask)
    parts = [(label, *map(int, box)) for label, box in enumerate(stats) if label and
             diameter * 0.12 <= box[3] <= diameter * 0.31 and
             diameter * 0.025 <= box[2] <= diameter * 0.255 and box[4] >= 8]
    best = None
    for anchor in parts:
        _, _, y, _, height, _ = anchor
        line = sorted((part for part in parts if abs(part[2] - y) <= diameter * 0.043 and
                       abs(part[4] - height) <= diameter * 0.06), key=lambda part: part[1])
        if len(line) > 5:
            continue
        left = line[0][1]
        right = line[-1][1] + line[-1][3]
        if abs((left + right) / 2 - hsv.shape[1] / 2) > diameter * 0.13:
            continue
        if any(not (-2 <= b[1] - (a[1] + a[3]) <= diameter * 0.10)
               for a, b in zip(line, line[1:])):
            continue
        readings = [classify_digit(components[ly:ly + lh, lx:lx + lw] == label, config)
                    for label, lx, ly, lw, lh, _ in line]
        if any(item is None for item in readings):
            continue
        text = "".join(str(item[0]) for item in readings)
        if len(text) > 1 and text.startswith("0"):
            continue
        strength = min(item[1] for item in readings)
        quality = strength + 0.035 * len(text) - 0.002 * abs((left + right) / 2 - hsv.shape[1] / 2)
        if best is None or quality > best[0]:
            best = quality, text, strength
    return best


def read_number_crop(crop, diameter, scene, config):
    hsv = cv2.cvtColor(crop, cv2.COLOR_RGB2HSV)
    thresholds = range(100, 231, 10) if scene == "battle" else range(155, 236, 10)
    readings = [value for t in thresholds if (value := digit_line(hsv, t, diameter, config))]
    if not readings:
        return None, None, "unreadable"
    best = max(readings, key=lambda value: value[0] + 0.015 * sum(r[1] == value[1] for r in readings))
    agreeing = [r for r in readings if r[1] == best[1]]
    if len(agreeing) < 2 or any(r[1] != best[1] and r[0] > best[0] + 0.02 for r in readings):
        return None, None, "uncertain"
    return int(best[1]), round(best[2], 3), "read"


def read_stacks(rgb, box, scene, config):
    x, _ = midpoint(box)
    top = box[1]
    diameter = box[3] - top
    start, end = (0.72, 1.105) if scene == "battle" else (0.82, 1.38)
    crop = cut(rgb, x - diameter * 0.44, top + diameter * start,
               x + diameter * 0.44, top + diameter * end)
    if min(crop.shape[:2]) < 8:
        return None, None, "uncertain"
    original = read_number_crop(crop, diameter, scene, config)
    if original[0] is not None or diameter > 120:
        return original
    # Interpolation reduces quantization of the outline for very small glyphs.
    # A fallback result still has to agree across multiple mask thresholds.
    enlarged = cv2.resize(crop, None, fx=2, fy=2, interpolation=cv2.INTER_CUBIC)
    fallback = read_number_crop(enlarged, diameter * 2, scene, config)
    return fallback if fallback[0] is not None else original


def read_web_card_level(rgb, box, config):
    x, y, right, _ = box
    side = right - x
    digits = cut(rgb, x - 0.027 * side, y + 0.56 * side, x + 0.29 * side, y + 0.83 * side)
    if min(digits.shape[:2]) < 8:
        return None, None
    level, score, _ = read_number_crop(digits, 0.84 * side, "report", config)
    visible_levels = {1, 50, 55, 60}
    if level not in visible_levels:
        enlarged = cv2.resize(digits, None, fx=2, fy=2, interpolation=cv2.INTER_CUBIC)
        level, score, _ = read_number_crop(enlarged, 1.68 * side, "report", config)
    return (level, score) if level in visible_levels else (None, None)


@lru_cache(maxsize=1)
def high_tier_level_ids():
    path = ROOT / "src/data/json/operator-kits.json"
    if not path.is_file():
        return frozenset()
    kits = json.loads(path.read_text("utf-8"))["operators"]
    return frozenset(key for key, kit in kits.items() if kit["tier"] in (5, 6) and
                     tuple(kit.get("progress", {}).get(state, {}).get("level")
                           for state in ("normal", "golden")) == (1, 60))


def evidence(detection):
    return {"bbox": [round(x) for x in detection.xyxy], "detection_score": round(detection.score, 3)}


def covenant_fields(rgb, detection, scene, config):
    box = glyph_box(detection.xyxy, rgb.shape[1], scene)
    clipped = box != detection.xyxy
    ranked = match_icon(rgb, box, detection.xyxy[2] if clipped else None)
    id = None
    if len(ranked) >= 2 and ranked[0][1] >= config.icon_score and ranked[0][1] - ranked[1][1] >= config.icon_margin:
        id = ranked[0][0]
    level = read_roman(rgb, box) if scene == "battle" and id is not None else None
    active = activation(rgb, box, level) if scene == "battle" and id is not None else None
    if id is None and not clipped:
        stacks, stack_score, stack_status = None, None, "uncertain"
    else:
        stacks, stack_score, stack_status = read_stacks(rgb, box, scene, config)
        if clipped and stack_status == "read":
            stack_status = "partial"
        if stack_status == "unreadable" and (
            (scene == "battle" and id in NO_BATTLE_COUNTER) or id in {"maniShip", "emptyShip"}
        ):
            stack_status = "not_displayed"
    return {
        **evidence(detection),
        "id": id, "name": COVENANT_NAMES.get(id), "active": active, "level": level,
        "active_status": "read" if active is not None else ("not_displayed" if scene == "report" else "uncertain"),
        "level_status": "read" if level is not None else ("uncertain" if id is None else "not_displayed"),
        "stacks": stacks, "stacks_status": stack_status, "stacks_score": stack_score,
        "icon_candidates": [{"id": key, "score": round(score, 3)} for key, score in ranked[:3]],
    }


def slot_candidate(card, item):
    x0, y0, x1, _ = card.xyxy
    width = x1 - x0
    a, b, c, d = item.xyxy
    x, y = midpoint(item.xyxy)
    relative_x, relative_y = (x - x0) / width, (y - y0) / width
    slot = int(relative_x >= 0.53)
    dx = abs(relative_x - (0.28, 0.76)[slot])
    dy = abs(relative_y - 1.28)
    if (0.24 * width <= c - a <= 0.64 * width and 0.24 * width <= d - b <= 0.64 * width
            and dx <= 0.18 and dy <= 0.27):
        return dx + dy, slot
    return None


def attach_slots(cards, equipment, covenants, layout):
    card_results = [{**evidence(card), "operator_id": None, "slots": []} for card in cards]
    inventory = []
    # A report's dropped equipment starts below its roster (including the
    # attached slots) and covenant sections. Equip-only inputs have no anchor.
    inventory_start = max([c.xyxy[3] for c in covenants] +
                          [c.xyxy[1] + 1.58 * (c.xyxy[2] - c.xyxy[0]) for c in cards],
                          default=float("inf"))
    for item in sorted(equipment, key=lambda candidate: candidate.score, reverse=True):
        choices = []
        for idx, card in enumerate(cards):
            fit = slot_candidate(card, item)
            if fit is not None:
                error, slot = fit
                choices.append((error, idx, slot))
        data = {**evidence(item), "source": item.source, "occupied": item.kind == "equip",
                "equipment_id": None, "grade": None}
        if choices:
            _, idx, slot = min(choices)
            if not any(existing["slot_index"] == slot for existing in card_results[idx]["slots"]):
                card_results[idx]["slots"].append({**data, "slot_index": slot})
        elif layout == "game_report" and item.kind == "equip" and item.xyxy[1] > inventory_start:
            x0, y0, x1, y1 = item.xyxy
            if 0.75 <= (x1 - x0) / max(1, y1 - y0) <= 1.32:
                inventory.append((item, data))
    for card in card_results:
        card["slots"].sort(key=lambda slot: slot["bbox"][0])
    ordered = {item: idx for idx, item in enumerate(reading_order([item for item, _ in inventory]))}
    return card_results, [data for _, data in sorted(inventory, key=lambda pair: ordered[pair[0]])]


def supplement_slots(model, image, cards, card_data, layout, config):
    if not cards or layout not in {"web_report", "game_report"} or all(len(c["slots"]) == 2 for c in card_data):
        return
    # Reuse the same weights on one roster crop to recover small occupied slots.
    allowed = {"equip", "equip_empty"}
    full_conf = config.detection_conf if config.detection_conf is not None else 0.30
    confidence = config.slot_conf if config.slot_conf is not None else full_conf
    widths = [card.xyxy[2] - card.xyxy[0] for card in cards]
    margin = statistics.median(widths) * 0.14
    left = max(0, round(min(c.xyxy[0] for c in cards) - margin))
    top = max(0, round(min(c.xyxy[1] for c in cards) - margin))
    right = min(image.width, round(max(c.xyxy[2] for c in cards) + margin))
    bottom = min(image.height, round(max(max(c.xyxy[3], c.xyxy[1] + 1.55 * w)
                                         for c, w in zip(cards, widths)) + margin))
    crop = image.crop((left, top, right, bottom))
    if min(crop.size) < 16:
        return
    detections = yolo_candidates(model, crop, allowed, config.imgsz or 640, confidence,
                                 source="yolo_crop", offset=(left, top))
    proposed, _ = attach_slots(cards, detections, (), layout)
    for current, candidate in zip(card_data, proposed):
        seen = {slot["slot_index"] for slot in current["slots"]}
        current["slots"].extend(s for s in candidate["slots"] if s["slot_index"] not in seen)
        current["slots"].sort(key=lambda s: s["slot_index"])


def tall_native_card(box, layout):
    x0, y0, x1, y1 = box
    return layout == "game_report" and y1 - y0 > 1.15 * (x1 - x0)


def read_operator_identity(rgb, card, layout, config):
    x0, y0, x1, y1 = card["bbox"]
    if not card.get("operator_id"):
        identity, candidates = None, []
        if tall_native_card(card["bbox"], layout):
            identity, candidates = match_tall_operator(cut(rgb, x0, y0, x1, y1), config.operator_score, config.operator_margin)
        # Native card boxes can extend below the portrait to the equipment slots.
        if identity is None:
            portrait = cut(rgb, x0, y0, x1, y0 + x1 - x0)
            identity, candidates = match_operator(portrait, config.operator_score, config.operator_margin)
        card["operator_id"] = identity["id"] if identity else None
        card["operator_name"] = identity["name"] if identity else None
        card["operator_candidates"] = candidates
    card["state"], card["state_evidence"] = read_card_state(rgb, card["bbox"], layout)
    card["tier"] = read_card_tier(rgb, card["bbox"])
    card["level"] = None
    if layout == "web_report":
        level, score = read_web_card_level(rgb, card["bbox"], config)
        card["level"] = level
        if level in (1, 60) and (card["tier"] in (5, 6) or card["operator_id"] in high_tier_level_ids()):
            # The web report can render a golden guest with a gray frame.
            card["state_evidence"] = {"source": "web_level", "level": level, "score": score,
                                      "frame_state": card["state"]}
            card["state"] = "golden" if level == 60 else "normal"


def read_equipment_identity(rgb, item, config, *, in_slot=False):
    x0, y0, x1, y1 = item["bbox"]
    icon = cut(rgb, x0, y0, x1, y1)
    side = min(icon.shape[:2])
    padding = side * 0.08
    expanded = cut(rgb, x0 - padding, y0 - padding, x1 + padding, y1 + padding)
    tile = equipment_tile(expanded)
    h, w = tile.shape[:2]
    if tile is expanded or not (0.74 * side <= min(h, w) and max(h, w) <= 1.16 * side and
                               max(h, w) <= 1.14 * min(h, w)):
        tile = equipment_tile(icon)
    item["grade"], item["grade_evidence"] = equipment_grade(tile)
    identity, candidates = match_equipment(icon, config.equipment_score, config.equipment_margin,
                                           tile=tile, grade=item["grade"])
    # Empty slots can show a portrait or a NO INFO placeholder in the crop.
    if in_slot and side >= 40 and tile is icon and identity is None and item["grade"] is None:
        item["occupied"] = False
        candidates = []
    item["equipment_id"] = identity["id"] if identity else None
    item["equipment_name"] = identity["name"] if identity else None
    item["equipment_candidates"] = candidates


def read_report_identities(rgb, cards, inventory, layout, config):
    slots = [slot for card in cards for slot in card["slots"]]
    equipment = [item for item in [*slots, *inventory] if item["occupied"]]
    slot_ids = {id(slot) for slot in slots}
    workers = min(config.identity_workers, os.cpu_count() or 1, len(cards) + len(equipment))
    if workers <= 1:
        for card in cards:
            read_operator_identity(rgb, card, layout, config)
        for item in equipment:
            read_equipment_identity(rgb, item, config, in_slot=id(item) in slot_ids)
    else:
        # Populate the shared read-only asset caches before dispatching the crops.
        if cards:
            operator_pack()
        if any(tall_native_card(card["bbox"], layout) for card in cards):
            operator_keypoint_bank()
        if equipment:
            equipment_bank()
        with ThreadPoolExecutor(max_workers=workers) as pool:
            futures = [pool.submit(read_operator_identity, rgb, card, layout, config) for card in cards]
            futures.extend(pool.submit(read_equipment_identity, rgb, item, config, in_slot=id(item) in slot_ids)
                           for item in equipment)
            for future in futures:
                future.result()
    for card in cards:
        card["detected_equipment_count"] = sum(slot["occupied"] for slot in card["slots"])


def read_native_card_state(rgb, x, y, side):
    badge = cut(rgb, x + side * 0.04, y + side * 0.30, x + side * 0.24, y + side * 0.53)
    if min(badge.shape[:2]) < 10:
        return None, None
    hue, saturation, brightness = cv2.cvtColor(badge, cv2.COLOR_RGB2HSV).transpose(2, 0, 1)
    gold = ((hue >= 12) & (hue <= 38) & (saturation >= 35) & (brightness >= 155))
    coverage = float(gold.mean())
    bright_coverage = float((brightness >= 165).mean())
    if coverage >= 0.09 and coverage >= 0.45 * bright_coverage:
        state = "golden"
    elif coverage <= 0.035 and bright_coverage < 0.10:
        state = "normal"
    else:
        state = None
    return state, {"source": "native_badge", "gold_coverage": round(coverage, 3)}


def read_card_state(rgb, box, layout):
    x0, y0, x1, _ = box
    side = x1 - x0
    if layout == "game_report":
        state, evidence = read_native_card_state(rgb, x0, y0, side)
        if state is None:
            # A tight portrait box can begin to the right of the badge center.
            shifted, shifted_evidence = read_native_card_state(rgb, x0 - side * 0.10, y0, side)
            if shifted is not None:
                return shifted, shifted_evidence
        return state, evidence
    if layout != "web_report":
        return None, None
    patch = cut(rgb, x0 - side * 0.07, y0 - side * 0.06,
                x1 + side * 0.07, y0 + side * 1.10)
    if min(patch.shape[:2]) < 24:
        return None, None
    hsv = cv2.cvtColor(patch, cv2.COLOR_RGB2HSV)
    gold = ((hsv[:, :, 0] >= 13) & (hsv[:, :, 0] <= 34) &
            (hsv[:, :, 1] >= 65) & (hsv[:, :, 2] >= 155))
    height, width = gold.shape
    # Only count straight top/bottom/right spans. The left edge contains the
    # orange tier badge, which is present on both normal and elite cards.
    top = gold[:round(height * 0.16), round(width * 0.37):round(width * 0.94)].mean(1).max()
    bottom = gold[round(height * 0.78):, round(width * 0.14):round(width * 0.94)].mean(1).max()
    right = gold[round(height * 0.27):round(height * 0.89), round(width * 0.83):].mean(0).max()
    support = sorted((top, bottom, right))[1]
    state = "golden" if support >= 0.62 else ("normal" if support < 0.30 else None)
    return state, {"source": "gold_frame", "gold_frame_support": round(float(support), 3)}


def detection_rows(detections):
    if not detections:
        return []
    row_tolerance = 0.40 * statistics.median(d.xyxy[3] - d.xyxy[1] for d in detections)
    rows = []
    for det in sorted(detections, key=lambda d: midpoint(d.xyxy)[1]):
        y = midpoint(det.xyxy)[1]
        if not rows or y - rows[-1][0] > row_tolerance:
            rows.append((y, []))
        rows[-1][1].append(det)
    return [sorted(row, key=lambda d: midpoint(d.xyxy)[0]) for _, row in rows]


def reading_order(detections):
    return [d for row in detection_rows(detections) for d in row]


def recover_roster_cards(rgb, cards, candidates, config):
    """Confirm weak detections on a visible roster, including stylized skin art."""
    rows = [row for row in detection_rows(cards) if len(row) >= 2]
    recovered = {}
    for card in candidates:
        x0, y0, x1, y1 = card.xyxy
        width, height = x1 - x0, y1 - y0
        x, y = midpoint(card.xyxy)
        if any(iou(card.xyxy, item.xyxy) > 0.18 for item in (*cards, *recovered)):
            continue
        for row in rows:
            centers = [midpoint(d.xyxy) for d in row]
            pitch = statistics.median(b[0] - a[0] for a, b in zip(centers, centers[1:]))
            row_width = statistics.median(d.xyxy[2] - d.xyxy[0] for d in row)
            row_height = statistics.median(d.xyxy[3] - d.xyxy[1] for d in row)
            if not (0.68 * row_width <= width <= 1.30 * row_width and
                    0.80 * row_height <= height <= 1.24 * row_height and
                    abs(y - statistics.median(cy for _, cy in centers)) <= 0.18 * row_height and
                    0.75 * pitch <= min(abs(x - cx) for cx, _ in centers) <= 1.25 * pitch):
                continue
            identity, ranked = match_tall_operator(cut(rgb, x0, y0, x1, y1), config.operator_score, config.operator_margin)
            if identity:
                recovered[card] = {"operator_id": identity["id"], "operator_name": identity["name"],
                                   "operator_candidates": ranked}
            break
    return recovered


def is_multi_player(cards, covenants):
    paired_rows = 0
    for row in detection_rows(cards):
        if len(row) < 3:
            continue
        y = statistics.median(midpoint(card.xyxy)[1] for card in row)
        side = statistics.median(card.xyxy[2] - card.xyxy[0] for card in row)
        badges = [c for c in covenants
                  if c.xyxy[2] <= row[0].xyxy[0] and abs(midpoint(c.xyxy)[1] - y) <= 0.60 * side]
        paired_rows += len(badges) >= 2
    return paired_rows >= 3


def has_battle_tier_badges(rgb, row):
    # A tight HUD crop can put the covenant row below the middle of the image.
    # Two Roman badges directly above circles distinguish it from a report strip.
    return sum(read_roman(rgb, d.xyxy) is not None for d in row) >= 2


def report_layout(rgb, cards, covenants, equipment, scene):
    height, width = rgb.shape[:2]
    if scene == "battle":
        return "battle"
    if not cards:
        if not covenants:
            return "report"
        if scene == "auto" and width >= height * 1.22 and len(detection_rows(covenants)) == 1:
            center = statistics.median(midpoint(c.xyxy)[1] for c in covenants)
            if center < 0.42 * height or has_battle_tier_badges(rgb, covenants):
                return "battle"
        end = max(c.xyxy[3] for c in covenants)
        return "game_report" if any(item.xyxy[1] > end for item in equipment) else "report"
    if covenants:
        native = min(c.xyxy[1] for c in covenants) > min(c.xyxy[1] for c in cards)
        return "game_report" if native else "web_report"
    # In a cropped roster, elongated native cards and the gold badge without
    # a gold portrait frame are visible even when the covenant row is missing.
    if any(read_card_state(rgb, card.xyxy, "web_report")[0] == "golden" for card in cards):
        return "web_report"
    if statistics.median((c.xyxy[3] - c.xyxy[1]) / (c.xyxy[2] - c.xyxy[0]) for c in cards) > 1.12:
        return "game_report"
    if any(read_card_state(rgb, card.xyxy, "game_report")[0] == "golden" for card in cards):
        return "game_report"
    return "web_report"


def refine_covenant(rgb, candidate, row):
    diameter = min(candidate.xyxy[2] - candidate.xyxy[0], candidate.xyxy[3] - candidate.xyxy[1])
    peers = [other.xyxy[3] - other.xyxy[1] for other in row if other != candidate]
    if not peers or diameter < 1.35 * statistics.median(peers):
        return candidate
    scale = statistics.median(peers)
    crop = cut(rgb, *candidate.xyxy)
    if min(crop.shape[:2]) < 20:
        return candidate
    gray = cv2.medianBlur(cv2.cvtColor(crop, cv2.COLOR_RGB2GRAY), 5)
    circles = cv2.HoughCircles(gray, cv2.HOUGH_GRADIENT, 1, scale * 0.45,
                               param1=100, param2=30, minRadius=round(scale * 0.38),
                               maxRadius=round(scale * 0.61))
    if circles is None:
        return candidate
    x, y, radius = circles[0, 0]
    left, top = (round(n) for n in candidate.xyxy[:2])
    return candidate._replace(xyxy=(left + x - radius, top + y - radius,
                                    left + x + radius, top + y + radius))


def report_covenants(rgb, candidates, layout, config):
    rows = detection_rows(candidates)
    if layout == "battle" and rows:
        hud_rows = [row for row in rows if has_battle_tier_badges(rgb, row)]
        eligible = hud_rows or [row for row in rows if midpoint(row[0].xyxy)[1] < 0.55 * rgb.shape[0]]
        rows = [max(eligible, key=lambda row: (len(row), sum(d.score for d in row)))] if eligible else []
    accepted = []
    scene = "battle" if layout == "battle" else "report"
    for row in rows:
        pairs = []
        for d in row:
            refined = refine_covenant(rgb, d, row)
            fields = covenant_fields(rgb, refined, scene, config)
            if refined != d and fields["id"] is None:
                fields = covenant_fields(rgb, d, scene, config)
                refined = d
            pairs.append((refined, fields))
        # Allow unresolved glyphs along a row with other verified covenants.
        if any(fields["id"] for _, fields in pairs):
            accepted.extend(pairs)
    return accepted


@lru_cache(maxsize=1)
def load_detector(weights):
    from ultralytics import YOLO

    return YOLO(str(weights))


def recognize(image, model=None, config=Config()):
    image = ImageOps.exif_transpose(image).convert("RGB")
    width, height = image.size
    if model is None:
        model = load_detector(WEIGHTS)
    detections = detect(model, image, config)
    rgb = np.asarray(image)
    covenants = reading_order([d for d in detections if d.kind == "covenant"])
    confidence = config.detection_conf if config.detection_conf is not None else DEFAULT_DETECTION_CONF
    cards = reading_order([d for d in detections if d.kind == "card" and d.score >= confidence])
    equipment = reading_order([d for d in detections if d.kind in {"equip", "equip_empty"}])
    if is_multi_player(cards, covenants):
        raise UnsupportedScreenshot("检测到多人观战面板。请上传单人战报或单人的盟约、干员截图。")
    layout = report_layout(rgb, cards, covenants, equipment, config.scene)
    covenant_results = report_covenants(rgb, covenants, layout, config)
    confirmed_covenants = [d for d, _ in covenant_results]
    if layout != "battle" and len(confirmed_covenants) < len(covenants):
        layout = report_layout(rgb, cards, confirmed_covenants, equipment, config.scene)
        if layout == "battle":
            covenant_results = report_covenants(rgb, confirmed_covenants, layout, config)
            confirmed_covenants = [d for d, _ in covenant_results]
    if layout == "battle":
        cards, equipment = [], []
    if not cards and not covenant_results:
        raise UnsupportedScreenshot("未识别到可导出的盟约或干员。请上传带有盟约或干员的单人截图。")
    recovered = {}
    if layout == "game_report":
        weak_cards = [d for d in detections if d.kind == "card" and d.score < confidence]
        recovered = recover_roster_cards(rgb, cards, weak_cards, config)
        if recovered:
            cards = reading_order([*cards, *recovered])
    card_data, inventory = attach_slots(cards, equipment, confirmed_covenants, layout)
    for detection, fields in zip(cards, card_data):
        if detection in recovered:
            fields.update(recovered[detection])
    supplement_slots(model, image, cards, card_data, layout, config)
    read_report_identities(rgb, card_data, inventory, layout, config)
    return {
        "schema_version": 1, "scene": layout, "image_size": [width, height],
        "covenants": [fields for _, fields in covenant_results],
        "cards": card_data, "inventory": inventory, "unassigned_equipment": [],
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("image", type=Path)
    parser.add_argument("--weights", type=Path, help="Override the default shared detector.")
    parser.add_argument("--scene", choices=("auto", "report", "battle"), default="auto")
    parser.add_argument("--conf", type=float, help="Detector confidence threshold.")
    parser.add_argument("--imgsz", type=int)
    parser.add_argument("--icon-score", type=float, default=Config.icon_score)
    parser.add_argument("--icon-margin", type=float, default=Config.icon_margin)
    parser.add_argument("--digit-score", type=float, default=Config.digit_score)
    parser.add_argument("--digit-margin", type=float, default=Config.digit_margin)
    parser.add_argument("--operator-score", type=float, default=Config.operator_score)
    parser.add_argument("--operator-margin", type=float, default=Config.operator_margin)
    parser.add_argument("--equipment-score", type=float, default=Config.equipment_score)
    parser.add_argument("--equipment-margin", type=float, default=Config.equipment_margin)
    parser.add_argument("--slot-conf", type=float, help="Threshold for the equipment-only YOLO pass.")
    parser.add_argument("--out", type=Path, help="Write JSON to a file instead of standard output.")
    args = parser.parse_args()
    for threshold in (args.conf, args.icon_score, args.icon_margin, args.digit_score, args.digit_margin,
                      args.operator_score, args.operator_margin, args.equipment_score, args.equipment_margin, args.slot_conf):
        if threshold is not None and not 0 <= threshold <= 1:
            parser.error("thresholds must be between zero and one")
    if args.imgsz is not None and args.imgsz < 32:
        parser.error("--imgsz must be at least 32")

    config = Config(args.scene, args.conf, args.imgsz, args.icon_score, args.icon_margin,
                    args.digit_score, args.digit_margin, args.operator_score, args.operator_margin,
                    args.equipment_score, args.equipment_margin, args.slot_conf)
    try:
        with Image.open(args.image) as image:
            output = recognize(image, load_detector(args.weights) if args.weights else None, config)
    except UnsupportedScreenshot as error:
        parser.exit(2, f"{error}\n")
    serialized = json.dumps(output, ensure_ascii=False, indent=2) + "\n"
    if args.out:
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(serialized, encoding="utf-8")
    else:
        sys.stdout.buffer.write(serialized.encode("utf-8"))


if __name__ == "__main__":
    main()
