"""Group extracted switch-mode traces by outgoing attack interruption flags."""

import argparse
import json
from collections import defaultdict
from pathlib import Path


def classify(operator):
    if not operator.get("buffTemplates", {}).get("switch_mode_restart_fsm"):
        return "other"
    attacks = []
    for mode in operator.get("modes", []):
        for attack in mode.get("attacks", []):
            if attack.get("field") == "_attack" and attack.get("object"):
                attacks.append((mode["modeIndex"], attack["object"]))
    if len(attacks) != 2 or len({index for index, _ in attacks}) != 2:
        return "complex"
    attacks.sort()
    if attacks[0][0] != 0 or attacks[0][1] == attacks[1][1]:
        return "complex"
    flags = [operator["objects"][key]["tree"].get("_interruptAbilityOnDetach")
             for _, key in attacks]
    if any(flag not in (0, 1) for flag in flags):
        return "unknown"
    return "/".join(str(int(flag)) for flag in flags)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    args = parser.parse_args()
    groups = defaultdict(list)
    for path in sorted(args.directory.glob("*.json")):
        trace = json.loads(path.read_text(encoding="utf-8"))
        for operator in trace["operators"]:
            key = (trace["resourceVersion"], trace["dll"]["sha256"], classify(operator))
            groups[key].append(path.stem)
    if not groups:
        parser.error("No operator traces found")
    for (version, digest, group), names in sorted(groups.items()):
        print(version, digest, group, len(names), *names)


if __name__ == "__main__":
    main()
