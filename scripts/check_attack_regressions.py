"""Run the attack-cycle regression anchors from out/attack-cycle/regressions.json.

    python -X utf8 scripts/check_attack_regressions.py \
        --client-root "D:/Program Files/Hypergryph Launcher/games/Arknights Game"

Exit code 1 when any anchor fails. `evidence` in the registry is `validated`
(live/reference checked) or `resource` (static replay only).
"""

import argparse
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
import attack_replay  # noqa: E402

REGISTRY = ROOT / "out/attack-cycle/regressions.json"


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--client-root", type=Path, required=True)
    parser.add_argument("--file", type=Path, default=REGISTRY)
    parser.add_argument("--operator", action="append", help="Limit to one or more character ids")
    args = parser.parse_args()

    client = args.client_root.resolve(strict=True)
    registry = json.loads(args.file.read_text(encoding="utf-8"))
    selected = args.operator or list(registry)
    failures = 0
    print(f"{'operator':<22} {'S':>2} {'branch':<24} {'frames':>7}  result")
    for operator in selected:
        entry = registry.get(operator)
        if entry is None:
            print(f"{operator:<22}  -  missing from registry")
            failures += 1
            continue
        trace_path = ROOT / entry["trace"]
        if not trace_path.exists():
            print(f"{operator:<22} {entry['skill']:>2}  trace missing: {trace_path}")
            failures += 1
            continue
        trace = json.loads(trace_path.read_text(encoding="utf-8"))
        anchors = {str(speed): int(frames) for speed, frames in entry["anchors"].items()}
        try:
            rows, summary = attack_replay.replay_trace(
                trace, client, (10, 601), 20, None, "defaultskin", None, anchors)
        except Exception as exc:  # noqa: BLE001 - report and continue
            print(f"{operator:<22} {entry['skill']:>2}  FAILED {type(exc).__name__}: {exc}")
            failures += 1
            continue
        bad = {speed: item for speed, item in summary["anchors"].items() if not item["ok"]}
        frames = ", ".join(f"{speed}:{item['actual']}" for speed, item in summary["anchors"].items())
        status = "ok" if not bad else f"FAILED {bad}"
        print(f"{operator:<22} {entry['skill']:>2} {summary['branch']:<24} {frames:>7}  {status} [{entry.get('evidence', '?')}]")
        failures += bool(bad)
    if failures:
        raise SystemExit(f"{failures} regression group(s) failed")
    print("all regression anchors reproduced")


if __name__ == "__main__":
    main()
