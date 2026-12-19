"""Import the single-skill action tables as compact ASPD breakpoints."""

import argparse
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
from attack_breakpoints import delta_encode, quantize_micros  # noqa: E402

SOURCES = ROOT / "out/attack-cycle/specials"
NAMES = ("demetr-s1", "blkkgt-s1", "judge-s1")


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--out", type=Path, default=ROOT / "src/data/json")
    args = parser.parse_args()
    for name in NAMES:
        document = json.loads((SOURCES / f"{name}.json").read_text(encoding="utf-8"))
        runs = document["runs"]
        unique = document["uniqueRows"]
        if runs[0][1] != 0 or max(index for _, index in runs) >= len(unique):
            raise ValueError(f"{name}: invalid run table")
        micros = quantize_micros([start for start, _ in runs])
        baseline_path = ROOT / "src/data/json" / f"{name}-timing.json"
        event_seconds = document.get("eventSeconds")
        if event_seconds is None and baseline_path.exists():
            event_seconds = json.loads(baseline_path.read_text(encoding="utf-8")).get("eventSeconds") or []
        output = {
            "version": document["version"],
            "operator": document["operator"],
            "tickRate": document["tickRate"],
            "minimumAspd": document["minimumAspd"],
            "maximumAspd": document["maximumAspd"],
            "aspdScale": 10**6,
            "baseAttackSeconds": document["baseAttackSeconds"],
            "baseQ32": document["baseQ32"],
            "cooldownCap": document["cooldownCap"],
            "animation": document["animation"],
            "eventSeconds": event_seconds or [],
            "uniqueRows": unique,
            "starts": delta_encode(micros),
        }
        (args.out / f"{name}-timing.json").write_text(
            json.dumps(output, ensure_ascii=False, separators=(",", ":")) + "\n",
            encoding="utf-8", newline="\n")
        print(f"{name}-timing.json: {len(micros)} breakpoints, {len(unique)} rows")


if __name__ == "__main__":
    main()
