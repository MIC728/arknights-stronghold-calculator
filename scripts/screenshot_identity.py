# -*- coding: utf-8 -*-
"""Match report portraits and equipment icons against local RGBA assets."""

import json
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

import cv2
import numpy as np
from PIL import Image

if __package__:
    from .equipment_pack import read_equipment_pack
    from .operator_descriptor import cheap, inner
    from .operator_skin_pack import read_skin_pack
else:
    from equipment_pack import read_equipment_pack
    from operator_descriptor import cheap, inner
    from operator_skin_pack import read_skin_pack

ROOT = Path(__file__).resolve().parents[1]
SIDE = 80
DETAIL_SIDE = 64
PORTRAIT_FACE_REGIONS = ((0.40, 0.36, 0.80, 0.76), (0.36, 0.43, 0.91, 0.89))
HAMMER_HEAD_VARIANTS = ("维式重锤", "加速维式重锤", "电流维式重锤")


@dataclass(frozen=True)
class Template:
    gray: np.ndarray
    mask: np.ndarray
    x: float
    y: float


def catalog_index(path, key):
    if not path.is_file():
        return {}
    entries = json.loads(path.read_text("utf-8"))[key]
    names = {}
    for entry in entries:
        for name in (entry["name"], *entry.get("aliases", [])):
            names.setdefault(name, set()).add(entry["id"])
    return {name: next(iter(ids)) for name, ids in names.items() if len(ids) == 1}


def templates(rgba, scales, region, equipment=False):
    result = []
    for size in scales:
        sprite = cv2.resize(rgba, (size, size), interpolation=cv2.INTER_AREA)
        left, top, right, bottom = [round(value * size) for value in region]
        core = sprite[top:bottom, left:right]
        mask = np.asarray(core[:, :, 3] >= 155, dtype=np.uint8)
        if equipment:
            # Screen slots draw grade or enhancement badges over these corners.
            h, w = mask.shape
            mask[round(h * 0.72):, round(w * 0.73):] = 0
            mask[:round(h * 0.20), :round(w * 0.20)] = 0
        if np.count_nonzero(mask) >= 80:
            gray = cv2.cvtColor(core[:, :, :3], cv2.COLOR_RGB2GRAY)
            offset = (SIDE - size) / 2
            result.append(Template(gray, mask, left + offset, top + offset))
    return result


@lru_cache(maxsize=1)
def operator_pack():
    root = ROOT / "assets/operators/pack"
    index, thumbs = root / "meta.json", root / "thumbs.webp"
    matrix_path = root / "desc.i8.npy"
    if not matrix_path.is_file():
        matrix_path = root / "desc.f16.npy"
    if not all(path.is_file() for path in (index, thumbs, matrix_path)):
        return None
    ids = catalog_index(ROOT / "src/data/json/operators.json", "operators")
    meta = json.loads(index.read_text("utf-8"))
    entries = meta["entries"]
    matrix = np.load(matrix_path, allow_pickle=False).astype(np.float32)
    if meta["version"] != 1 or matrix.shape != (len(entries), 176):
        raise ValueError("unsupported operator portrait pack")
    with Image.open(thumbs) as source:
        atlas = np.asarray(source.convert("RGB"))
    tile = meta["thumb"]
    columns = atlas.shape[1] // tile
    rows = []
    for i, info in enumerate(entries):
        if i != info["i"]:
            raise ValueError("operator pack entries are out of order")
        entry = meta["operators"][info["op"]]
        name = entry["name"]
        key = ids.get(name, entry["id"])
        x, y = i % columns * tile, i // columns * tile
        rows.append((key, name, atlas[y:y + tile, x:x + tile]))
    skins = root.parent / "skins.zip"
    if skins.is_file():
        skin_matrix, skin_tiles = read_skin_pack(skins)
        operators = {entry["id"]: (ids.get(entry["name"], entry["id"]), entry["name"])
                     for entry in meta["operators"]}
        included = [i for i, (key, _) in enumerate(skin_tiles) if key in operators]
        rows.extend((*operators[skin_tiles[i][0]], skin_tiles[i][1]) for i in included)
        matrix = np.concatenate((matrix, skin_matrix[included]), axis=0)
    matrix /= np.maximum(np.linalg.norm(matrix, axis=1, keepdims=True), 1e-6)
    return matrix, rows


@lru_cache(maxsize=1536)
def thumbnail_reference(index, region=(0.37, 0.20, 0.89, 0.86)):
    _, entries = operator_pack()
    key, name, rgb = entries[index]
    rgba = np.dstack((rgb, np.where(rgb.max(axis=2) > 20, 255, 0).astype(np.uint8)))
    scales = (65, 70, 75, 80, 85, 90, 95) if region in PORTRAIT_FACE_REGIONS else (70, 75, 80, 85)
    reference = templates(rgba, scales, region)
    return key, name, reference


def shortlist(crop, matrix, entries):
    image = Image.fromarray(crop)
    w, h = image.size
    variants = [inner(image, fraction) for fraction in (0.74, 0.84, 0.94)]
    variants += [
        image.crop((round(w * 0.08), round(h * top), round(w * 0.92), round(h * bottom)))
        for top, bottom in ((0.02, 0.62), (0.04, 0.74), (0.08, 0.86))
    ]
    scores = (matrix @ np.stack([cheap(image) for image in variants]).T).max(axis=1)
    keys = {}
    for index in np.argsort(-scores):
        key = entries[index][0]
        keys.setdefault(key, float(scores[index]))
        if len(keys) == 24:
            break
    return keys


@lru_cache(maxsize=1)
def equipment_pack():
    path = ROOT / "assets/equipment/pack.zip"
    return read_equipment_pack(path) if path.is_file() else None


@lru_cache(maxsize=1)
def equipment_bank():
    pack = equipment_pack()
    names = pack.names if pack is not None else [path.stem for path in sorted((ROOT / "assets/equipment").glob("*.png"))]
    ids = catalog_index(ROOT / "src/data/json/equipment.json", "equipment")
    bank = []
    for name in names:
        template = templates(equipment_asset(name), (58, 65, 72, 79), (0.08, 0.08, 0.92, 0.91), equipment=True)
        if template:
            bank.append((ids.get(name, name), name, template))
    return bank


def match(crop, bank, min_score, min_margin, search_radius, limit=3):
    if min(crop.shape[:2]) < 16 or not bank:
        return None, []
    square = cv2.resize(crop, (SIDE, SIDE), interpolation=cv2.INTER_AREA)
    gray = cv2.cvtColor(square, cv2.COLOR_RGB2GRAY)
    scores = {}
    for key, name, references in bank:
        best = -1.0
        for t in references:
            y, x = max(0, round(t.y - search_radius)), max(0, round(t.x - search_radius))
            h, w = t.gray.shape
            area = gray[y:round(t.y + search_radius) + h, x:round(t.x + search_radius) + w]
            if area.shape[0] >= h and area.shape[1] >= w:
                search = cv2.matchTemplate(area, t.gray, cv2.TM_CCOEFF_NORMED, mask=t.mask)
                best = max(best, float(np.nan_to_num(search, nan=-1, posinf=-1, neginf=-1).max()))
        if key not in scores or best > scores[key][1]:
            scores[key] = name, best
    ranked = sorted(scores.items(), key=lambda item: item[1][1], reverse=True)
    candidates = [{"id": key, "name": name, "score": round(score, 3)}
                  for key, (name, score) in ranked[:limit] if score >= 0]
    top = None
    if len(ranked) >= 2 and ranked[0][1][1] >= min_score and ranked[0][1][1] - ranked[1][1][1] >= min_margin:
        top = candidates[0]
    return top, candidates


def match_operator(crop, min_score, min_margin):
    pack = operator_pack()
    if pack is None or min(crop.shape[:2]) < 16:
        return None, []
    matrix, entries = pack
    descriptor_scores = shortlist(crop, matrix, entries)
    bank = [thumbnail_reference(i) for i, (key, _, _) in enumerate(entries)
            if key in descriptor_scores]
    top, candidates = match(crop, bank, min_score, min_margin, 12)
    if top is None:
        # Native result cards can alter the background and change coarse ranks.
        # Search the remaining packed tiles before declaring an unknown.
        bank += [thumbnail_reference(i) for i, (key, _, _) in enumerate(entries)
                 if key not in descriptor_scores]
        top, candidates = match(crop, bank, min_score, min_margin, 12)
    if top is None:
        # The badge and background can hide an operator from the visual shortlist.
        # Search the full roster if the two face regions cannot agree on a shortlist match.
        keys = descriptor_scores.keys() | {item["id"] for item in candidates}
        indices = [i for i, (key, _, _) in enumerate(entries) if key in keys]
        for pool in (indices, range(len(entries))):
            first_region, second_region = PORTRAIT_FACE_REGIONS
            first, _ = match(crop, [thumbnail_reference(i, first_region) for i in pool], min_score, min_margin, 14)
            if first is None:
                continue
            second, _ = match(crop, [thumbnail_reference(i, second_region) for i in pool], min_score, min_margin, 14)
            if second and first["id"] == second["id"]:
                top = {**first, "face_score": second["score"]}
                candidates = [top, *[item for item in candidates if item["id"] != top["id"]]][:3]
                break
    for entry in candidates:
        key = entry["id"]
        if key in descriptor_scores:
            entry["descriptor_score"] = round(descriptor_scores[key], 3)
    return top, candidates


def portrait_keypoints(rgb, side, interpolation, detector):
    gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
    view = cv2.resize(gray, (side, side), interpolation=interpolation)
    points, descriptors = detector.detectAndCompute(view, None)
    return np.array([point.pt for point in points], dtype=np.float32), descriptors


@lru_cache(maxsize=1)
def operator_keypoint_bank():
    pack = operator_pack()
    if pack is None:
        return []
    detector = cv2.SIFT_create(nfeatures=150, contrastThreshold=.02, edgeThreshold=12)
    bank = []
    for key, name, rgb in pack[1]:
        points, descriptors = portrait_keypoints(rgb, 160, cv2.INTER_CUBIC, detector)
        if descriptors is not None and len(points) >= 8:
            bank.append((key, name, points, descriptors))
    return bank


def match_tall_operator(crop, min_score, min_margin):
    """Match stretched report portraits by consistent facial keypoints."""
    if min(crop.shape[:2]) < 24:
        return None, []
    detector = cv2.SIFT_create(nfeatures=150, contrastThreshold=.02, edgeThreshold=12)
    points, descriptors = portrait_keypoints(crop, 200, cv2.INTER_AREA, detector)
    if descriptors is None or len(points) < 8:
        return None, []
    matcher = cv2.BFMatcher()
    matches_by_id = {}
    for key, name, ref_points, ref_descriptors in operator_keypoint_bank():
        pairs = matcher.knnMatch(ref_descriptors, descriptors, k=2)
        good = [a for a, b in pairs if a.distance < .79 * b.distance]
        if len(good) < 8:
            continue
        source = ref_points[[m.queryIdx for m in good]]
        target = points[[m.trainIdx for m in good]]
        transform, inliers = cv2.estimateAffine2D(source, target, ransacReprojThreshold=4, maxIters=800)
        if transform is None:
            continue
        sx, sy = transform[0, 0], transform[1, 1]
        if (not (0.55 <= sx <= 2.5 and 0.55 <= sy <= 2.5 and 0.75 <= sx / sy <= 1.9)
                or abs(transform[0, 1]) > 0.16 * sx or abs(transform[1, 0]) > 0.16 * sy):
            continue
        confirmed = source[inliers.ravel().astype(bool)]
        count = len(confirmed)
        fraction = count / len(good)
        if count < 8 or fraction < 0.55 or cv2.contourArea(cv2.convexHull(confirmed)) < 850:
            continue
        score = min(0.99, 0.76 + 0.012 * count + 0.03 * fraction)
        if key not in matches_by_id or count > matches_by_id[key]["keypoint_matches"]:
            matches_by_id[key] = {"id": key, "name": name, "score": round(score, 3), "keypoint_matches": count}
    ranked = sorted(matches_by_id.values(), key=lambda item: item["keypoint_matches"], reverse=True)[:3]
    if not ranked or ranked[0]["score"] < min_score:
        return None, []
    if len(ranked) > 1:
        count = ranked[0]["keypoint_matches"]
        if count - ranked[1]["keypoint_matches"] < max(3, count * min_margin):
            return None, []
    return ranked[0], ranked


def equipment_tile(crop):
    """Find the inner white slot border without assuming the YOLO crop is tight."""
    h, w = crop.shape[:2]
    if min(h, w) < 16:
        return crop
    hsv = cv2.cvtColor(crop, cv2.COLOR_RGB2HSV)
    white = (hsv[:, :, 1] < 58) & (hsv[:, :, 2] > 178)
    rows = white[:, round(w * 0.24):round(w * 0.80)].mean(axis=1)
    cols = white[round(h * 0.24):round(h * 0.82)].mean(axis=0)
    top, bottom = int(rows[:round(h * 0.20)].argmax()), round(h * 0.80)
    left, right = int(cols[:round(w * 0.20)].argmax()), round(w * 0.80)
    bottom += int(rows[bottom:].argmax())
    right += int(cols[right:].argmax())
    if min(rows[top], rows[bottom], cols[left], cols[right]) < 0.45:
        return crop
    margin = max(1, round(min(h, w) * 0.021))
    return crop[top + margin:bottom - margin + 1, left + margin:right - margin + 1]


def equipment_grade(tile):
    if min(tile.shape[:2]) < 16:
        return None, None
    square = cv2.resize(tile, (SIDE, SIDE), interpolation=cv2.INTER_AREA)
    hue, sat, val = cv2.cvtColor(square[59:77, 53:77], cv2.COLOR_RGB2HSV).transpose(2, 0, 1)
    golden = float(((hue > 12) & (hue < 36) & (sat > 70) & (val > 170)).mean())
    ordinary = float(((sat < 48) & (val > 175)).mean())
    grade = None
    if golden >= 0.19 and golden >= 1.6 * ordinary:
        grade = 2
    elif ordinary >= 0.14 and ordinary >= 1.6 * golden:
        grade = 1
    return grade, {"gold_coverage": round(golden, 3), "white_coverage": round(ordinary, 3)}


def chroma(rgb):
    rgb = rgb.astype(np.float32)
    return np.stack((rgb[:, :, 0] - rgb[:, :, 1], rgb[:, :, 2] - rgb[:, :, 1]), axis=-1)


def cool_channel(rgb):
    signed = rgb.astype(np.int16)
    strength = np.maximum(signed[:, :, 1], signed[:, :, 2]) - signed[:, :, 0]
    return np.clip(strength - 5, 0, 255).astype(np.uint8)


@lru_cache(maxsize=96)
def equipment_asset(name):
    pack = equipment_pack()
    if pack is not None:
        return pack.sprites[name]
    with Image.open(ROOT / "assets/equipment" / f"{name}.png") as image:
        return np.asarray(image.convert("RGBA"))


@lru_cache(maxsize=96)
def color_references(name):
    asset = equipment_asset(name)
    references = []
    cool = (cool_channel(asset[:, :, :3]).astype(np.float32) * asset[:, :, 3] / 255).astype(np.uint8)
    has_cool_shape = np.count_nonzero(cool >= 10) >= 170
    for side in range(50, 83, 4):
        rgba = cv2.resize(asset, (side, side), interpolation=cv2.INTER_AREA)
        pad = round(side * 0.07)
        central = rgba[pad:side - pad, pad:side - pad]
        mask = (central[:, :, 3] >= 165).astype(np.uint8)
        h, w = mask.shape
        mask[round(h * 0.72):, round(w * 0.73):] = 0
        mask[:round(h * 0.20), :round(w * 0.20)] = 0
        if np.count_nonzero(mask) < 80:
            continue
        sprite = central[:, :, :3].copy()
        measured = mask != 0
        cool_shape = None
        if has_cool_shape:
            scaled = cv2.resize(cool, (side, side), interpolation=cv2.INTER_AREA)
            cool_shape = scaled[pad:side - pad, pad:side - pad].copy()
            cool_shape[round(h * 0.72):, round(w * 0.73):] = 0
            cool_shape[:round(h * 0.20), :round(w * 0.20)] = 0
        references.append((sprite, mask, measured, chroma(sprite)[measured],
                           round(pad + (SIDE - side) / 2), cool_shape))
    return references


def color_score(square, query_colors, name):
    best = -1.0
    for reference, mask, measured, reference_colors, offset, _ in color_references(name):
        start, end = max(0, offset - 8), offset + 9
        h, w = mask.shape
        area = square[start:end + h - 1, start:end + w - 1]
        scores = cv2.matchTemplate(area, reference, cv2.TM_CCOEFF_NORMED, mask=mask)
        local = np.nan_to_num(scores, nan=-1, posinf=-1, neginf=-1)
        y, x = np.unravel_index(local.argmax(), local.shape)
        colors = query_colors[y + start:y + start + h, x + start:x + start + w][measured]
        penalty = float(np.abs(colors - reference_colors).mean()) / 170
        best = max(best, float(local[y, x]) - 0.60 * penalty)
    return best


def cool_score(query, name):
    best = 0.0
    for _, _, _, _, offset, reference in color_references(name):
        if reference is None:
            continue
        correlations = cv2.matchTemplate(query, reference, cv2.TM_CCORR_NORMED)
        start, end = max(0, offset - 8), offset + 9
        part = correlations[start:end, start:end]
        if part.size:
            best = max(best, float(part.max()))
    return best


@lru_cache(maxsize=96)
def premultiplied_equipment(name):
    rgba = equipment_asset(name).astype(np.float32) / 255
    rgba[:, :, :3] *= rgba[:, :, 3:]
    return rgba


@lru_cache(maxsize=1024)
def detail_reference(name, side, blur):
    rgba = cv2.resize(premultiplied_equipment(name), (side, side), interpolation=cv2.INTER_AREA)
    rgba = cv2.GaussianBlur(rgba, (0, 0), blur)
    alpha = rgba[:, :, 3]
    rgb = rgba[:, :, :3] / np.maximum(alpha[:, :, None], 1e-6)
    # Opaque pixels can be compared to the original colors across slot backgrounds.
    # Feather the mask away from the silhouette and omit the two UI badges.
    mask = np.clip((alpha - 0.82) / 0.18, 0, 1)
    badge = round(side * 0.23)
    mask[:badge, :badge] = 0
    mask[round(side * 0.72):, round(side * 0.68):] = 0
    return rgb, mask, float(3 * np.square(mask).sum())


def detail_error(square, name, blur):
    best = 1.0
    radius = round(DETAIL_SIDE * 0.09)
    for side in range(round(DETAIL_SIDE * 0.61), DETAIL_SIDE + 1):
        rgb, mask, support = detail_reference(name, side, blur)
        if support < 15:
            continue
        offset = round((DETAIL_SIDE - side) / 2)
        start, end = max(0, offset - radius), offset + radius + 1
        errors = cv2.matchTemplate(square, rgb, cv2.TM_SQDIFF, mask=mask)[start:end, start:end]
        best = min(best, float(np.sqrt(max(0, errors.min()) / support)))
    return best


def match_equipment_detail(tile, color, min_score, min_margin):
    if min(tile.shape[:2]) < 24:
        return None
    interpolation = cv2.INTER_LINEAR if min(tile.shape[:2]) < DETAIL_SIDE else cv2.INTER_AREA
    square = cv2.resize(tile, (DETAIL_SIDE, DETAIL_SIDE), interpolation=interpolation).astype(np.float32) / 255
    square = cv2.GaussianBlur(square, (0, 0), 0.75)
    detail = sorted((detail_error(square, item["name"], 0.75), i) for i, (_, item) in enumerate(color))
    error, index = detail[0]
    score, item = color[index]
    if (max(score, item["score"]) < min_score - 0.16 or error > 0.12 or
            detail[1][0] - error < max(0.012, min_margin * 0.10, error * 0.18)):
        return None
    return {**item, "gray_score": item["score"], "score": round(score, 3),
            "detail_error": round(error, 3)}


def pooled_hammer_head(rgb):
    # Keep 24 spatial cells around the head and ignore the badges and handle.
    # The peak retains small sparks that would be diluted by a mean alone.
    head = rgb[8:35, 12:76].astype(np.float32)
    red = np.maximum(head[:, :, 0] - head[:, :, 1] - 32, 0)
    cells = red.reshape(3, 9, 8, 8)
    return (cells.mean(axis=(1, 3)) + 0.18 * cells.max(axis=(1, 3))).ravel()


@lru_cache(maxsize=1)
def hammer_head_profiles():
    profiles = []
    # Include the two flashier variants as competing explanations for a spark.
    for name in (*HAMMER_HEAD_VARIANTS[1:], "灼燃维式重锤", "终极维式重锤"):
        asset = premultiplied_equipment(name)[:, :, :3] * 255
        variants = []
        for side in (62, 68, 74, 80):
            art = cv2.resize(asset, (side, side), interpolation=cv2.INTER_AREA)
            center = (SIDE - side) // 2
            for y in (center - 4, center, center + 4):
                for x in (center - 4, center, center + 4):
                    offset = np.array([[1, 0, x], [0, 1, y]], dtype=np.float32)
                    feature = pooled_hammer_head(cv2.warpAffine(art, offset, (SIDE, SIDE)))
                    variants.append(feature / max(1e-6, np.linalg.norm(feature)))
        profiles.append((name, np.stack(variants)))
    return profiles


def match_hammer_head(square, coarse, min_score):
    if coarse[0]["name"] not in HAMMER_HEAD_VARIANTS:
        return None
    feature = pooled_hammer_head(square)
    strength = np.linalg.norm(feature)
    if strength < 7:
        return None
    feature /= strength
    ranked = sorted(((float((profiles @ feature).max()), name) for name, profiles in hammer_head_profiles()),
                    reverse=True)
    score, name = ranked[0]
    if name not in HAMMER_HEAD_VARIANTS or score < 0.88 or score - ranked[1][0] < 0.12:
        return None
    for item in coarse:
        if item["name"] == name and item["score"] >= max(0.80, min_score, coarse[0]["score"] - 0.06):
            return {**item, "gray_score": item["score"], "hammer_head_score": round(score, 3)}
    return None


def verify_equipment_tile(tile, coarse, min_score, min_margin, grade):
    square = cv2.resize(tile, (SIDE, SIDE), interpolation=cv2.INTER_AREA)
    variant = match_hammer_head(square, coarse, min_score)
    if variant:
        return variant, [variant, *[item for item in coarse if item["id"] != variant["id"]]][:3]
    query_colors = chroma(square)
    color = sorted(((color_score(square, query_colors, item["name"]), item) for item in coarse),
                   key=lambda pair: pair[0], reverse=True)
    candidates = [{**item, "gray_score": item["score"], "score": round(score, 3)}
                  for score, item in color[:3]]
    score, top = color[0]
    color_margin = score - color[1][0]
    agrees = top["id"] == coarse[0]["id"]
    if score >= min_score and color_margin >= min_margin:
        if agrees or (score >= min_score + 0.10 and color_margin >= min_margin + 0.07):
            return candidates[0], candidates
    # Allow corroborated crops with a weak absolute score or a close-looking
    # runner-up. The two matchers have to agree on the identity.
    gray_gap = coarse[0]["score"] - coarse[1]["score"]
    if (agrees and min(score, top["score"]) >= max(0, min_score - 0.07) and
            color_margin * 0.7 + gray_gap * 0.3 >= min_margin * 0.65 and color_margin > 0):
        return candidates[0], candidates
    # Slot artwork can dominate luminance on dark, cool-colored equipment.
    # Confirm it only when the cool foreground is also supported by its shape.
    if (grade in (1, 2) and agrees and min(score, top["score"]) >= max(0, min_score - 0.16) and
            gray_gap >= 0.75 * min_margin and color_margin >= min_margin):
        query = cool_channel(square)
        foreground = cool_score(query, top["name"])
        candidates[0]["foreground_score"] = round(foreground, 3)
        if foreground >= 0.80 and all(foreground - cool_score(query, item["name"]) >= 0.07 for item in coarse[1:]):
            return candidates[0], candidates
    detail = match_equipment_detail(tile, color, min_score, min_margin)
    if detail:
        return detail, [detail, *[entry for entry in candidates if entry["id"] != detail["id"]]][:3]
    return None, candidates


def verify_equipment_candidates(crop, tile, alternate_tile, grade, bank, min_score, min_margin):
    _, coarse = match(crop, bank, min_score, min_margin, 8, limit=8)
    if len(coarse) < 2:
        return None, coarse
    identity, candidates = verify_equipment_tile(tile, coarse, min_score, min_margin, grade)
    if identity or alternate_tile is None:
        return identity, candidates
    # A detector crop can clip the border. If the expanded crop found a nearby
    # edge instead, the original crop is still a useful independent check.
    alternate, alternatives = verify_equipment_tile(alternate_tile, coarse, min_score, min_margin, grade)
    if alternate and alternate["id"] == candidates[0]["id"]:
        return alternate, alternatives
    return None, candidates


def match_equipment(crop, min_score, min_margin, *, tile=None, grade=None):
    bank = equipment_bank()
    if min(crop.shape[:2]) < 16 or not bank:
        return None, []
    original_tile = equipment_tile(crop)
    tile = original_tile if tile is None else tile
    alternate = None if np.array_equal(original_tile, tile) else original_tile
    pack = equipment_pack()
    if pack is not None:
        ranking = pack.rank(tile)
        hammer_family = set()
        if any(name.endswith("维式重锤") for name in ranking[:4]):
            # Keep the competing variants available when checking the tiny sparks.
            hammer_family = {name for name in ranking if name.endswith("维式重锤")}
        for size in (4, 12):
            names = set(ranking[:size]) | hammer_family
            selected = [row for row in bank if row[1] in names]
            if len(selected) == len(bank):
                break
            identity, candidates = verify_equipment_candidates(crop, tile, alternate, grade, selected, min_score, min_margin)
            if identity:
                return identity, candidates
    return verify_equipment_candidates(crop, tile, alternate, grade, bank, min_score, min_margin)
