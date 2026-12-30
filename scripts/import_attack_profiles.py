"""Import compact ASPD breakpoints for the multi-form attack profiles."""

import argparse
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
from attack_breakpoints import delta_encode, quantize_micros  # noqa: E402

SOURCES = ROOT / "out/attack-cycle/profiles"

# output name -> list of (source document, forms)
CASES = {
    "chen3-attack-frames.json": [("chen3-attack-frames.json", ["normal", "s3"])],
    "heyak-s2-attack-frames.json": [("heyak-20.json", ["normal", "s2"])],
    "heyak-s2-wave-frames.json": [("heyak-30.json", ["normal", "s2"])],
    "morphs-attack-frames.json": [("morphs-attack-frames.json", ["normal", "s3"])],
    "angel2-timing.json": [("angel2-s1.json", ["s1"]), ("angel2-s3.json", ["s3"])],
    "angel2-wave-timing.json": [("angel2-wave-s1.json", ["s1"]), ("angel2-wave-s3.json", ["s3"])],
}

TOP_KEYS = ("version", "operator", "dll", "metadata", "tickRate", "step", "readyTolerance",
            "durationTolerance")


def convert_source(doc, forms):
    converted = {}
    for form in forms:
        data = doc["forms"][form]
        runs = data["runs"]
        if runs[0][1] != 0:
            raise ValueError(f"{form}: first run is not row 0")
        if max(index for _, index in runs) >= len(data["uniqueRows"]):
            raise ValueError(f"{form}: run index out of range")
        micros = quantize_micros([start for start, _ in runs])
        converted[form] = {
            "component": data["component"],
            **({"cooldownOwner": data["cooldownGroup"]["object"]} if data.get("cooldownGroup") else {}),
            "animation": data["animation"],
            "baseInterval": data["baseInterval"],
            "attachCooldown": data["attachCooldown"],
            "finishResetTolerance": data["finishResetTolerance"],
            "durationMode": data["durationMode"],
            "clipSeconds": data["clipSeconds"],
            "maxAnimScale": data["maxAnimScale"],
            "affectedBySlowDown": data["affectedBySlowDown"],
            "uniqueRows": data["uniqueRows"],
            "starts": delta_encode(micros),
        }
    return converted


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--out", type=Path, default=ROOT / "src/data/json")
    args = parser.parse_args()
    for name, sources in CASES.items():
        head = None
        forms = {}
        for source_name, source_forms in sources:
            doc = json.loads((SOURCES / source_name).read_text(encoding="utf-8"))
            top = {key: doc[key] for key in TOP_KEYS}
            if head is None:
                head = top
            elif top != head:
                raise ValueError(f"{name}: sources disagree on {TOP_KEYS}")
            forms.update(convert_source(doc, source_forms))
        output = {
            **head,
            "minimumAspd": 20,
            "maximumAspd": 600,
            "aspdScale": 10**6,
            "forms": forms,
        }
        (args.out / name).write_text(json.dumps(output, ensure_ascii=False, separators=(",", ":")) + "\n",
                                     encoding="utf-8", newline="\n")
        print(f"{name}: forms {', '.join(forms)}")


if __name__ == "__main__":
    main()
