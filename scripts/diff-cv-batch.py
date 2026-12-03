# -*- coding: utf-8 -*-
"""Compare the browser batch result with the Python reference.

Inputs (repo root):
  out/cv_ref/browser_batch.json   from /cv-batch-selftest.html (dev)
  out/cv_ref/root/*.json          from scripts/recognize_screenshot.py

Usage:
  python scripts/diff-cv-batch.py
"""
from __future__ import annotations

import glob
import json
import os
import sys


def load(path: str):
    with open(path, "r", encoding="utf-8") as f:
        return json.load(f)


def stem(name: str) -> str:
    return os.path.splitext(name)[0]


def slot_ids(card) -> list:
    return [slot.get("equipment_id") for slot in card.get("slots", [])]


def main() -> int:
    browser = {stem(item["file"]): item for item in load("out/cv_ref/browser_batch.json")}
    refs = sorted(glob.glob("out/cv_ref/root/*.json"))
    if not refs:
        print("no Python refs under out/cv_ref/root/", file=sys.stderr)
        return 2

    failed = 0
    for path in refs:
        name = stem(os.path.basename(path))
        ref = load(path)
        br = browser.get(name)
        print("=" * 78)
        print(name)
        if br is None:
            print("  BROWSER MISSING")
            failed += 1
            continue
        if not br.get("ok"):
            print("  BROWSER FAILED:", br.get("error"))
            failed += 1
            continue

        ref_counts = {
            "covenants": len(ref.get("covenants", [])),
            "cards": len(ref.get("cards", [])),
            "slots": sum(len(card.get("slots", [])) for card in ref.get("cards", [])),
            "inventory": len(ref.get("inventory", [])),
        }
        scene_ok = ref.get("scene") == br.get("scene")
        counts_ok = ref_counts == br.get("counts")
        print(f"  scene   py={ref.get('scene')} br={br.get('scene')}  {'OK' if scene_ok else 'DIFF'}")
        print(f"  counts  py={ref_counts} br={br.get('counts')}  {'OK' if counts_ok else 'DIFF'}")

        py_cov = [(c.get("id"), c.get("stacks")) for c in ref.get("covenants", [])]
        br_cov = [(c.get("id"), c.get("stacks")) for c in br.get("covenants", [])]
        if py_cov != br_cov:
            print(f"  covenants py={py_cov}")
            print(f"            br={br_cov}")

        py_cards = [
            (c.get("operator_id"), c.get("state"), c.get("level"), slot_ids(c))
            for c in ref.get("cards", [])
        ]
        br_cards = [
            (c.get("op"), c.get("state"), c.get("level"), c.get("gear"))
            for c in br.get("cards", [])
        ]
        for index, (expected, actual) in enumerate(zip(py_cards, br_cards)):
            if expected != actual:
                print(f"  card{index} py={expected}")
                print(f"          br={actual}")
        if len(py_cards) != len(br_cards):
            print(f"  card count differs py={len(py_cards)} br={len(br_cards)}")

        if not scene_ok or not counts_ok or py_cov != br_cov or py_cards != br_cards:
            failed += 1

    print("=" * 78)
    print(f"{len(refs) - failed}/{len(refs)} images fully match")
    return 0 if failed == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
