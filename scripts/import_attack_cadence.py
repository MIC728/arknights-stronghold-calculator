"""Import batch attack intervals as versioned calculator data."""

import argparse
import csv
import json
import math
from pathlib import Path


MIN_ASPD = 100
MAX_ASPD = 600
NEXT_ATTACK_ABILITIES = {
    "char_4037_demetr": "-928827624473682449",
    "char_4116_blkkgt": "-5722483605112819814",
}


def matches_attack_form(operator, combo):
    modes = [mode for mode in operator["modes"] if mode.get("attacks")]
    normal = [mode for mode in modes if mode["modeIndex"] == 0]
    skill = [mode for mode in modes if mode["modeIndex"] != 0]
    candidates = skill if combo["skill"] and skill else normal
    aliases = (operator.get("animations") or {}).get("keyToName") or {}
    def matches(attack):
        key = attack["animationKeys"].get("_animKey")
        return attack["object"] == combo["object"] and (
            aliases.get(key, key) == combo["animKey"]
            or (combo["branch"] in ("fixed_wait", "fixed_timed_volley", "timer_attack", "timeout_attack")
                and not key and not combo["animKey"])
        )

    next_attack = NEXT_ATTACK_ABILITIES.get(operator["operator"])
    if (next_attack and combo["skill"] == 1
            and combo["branch"] == "per_hit_animation_event" and combo["animKey"] == "Skill_1"):
        # This next-attack ability belongs to the skill prefab, not a character mode.
        return combo["object"].endswith(f"/{next_attack}") and combo["object"] in operator["objects"]

    return any(
        matches(attack) or any(matches(sub) for sub in attack.get("subAbilities") or [])
        for mode in candidates for attack in mode["attacks"]
    )


def read_frames(path):
    with path.open(encoding="utf-8-sig", newline="") as stream:
        reader = csv.DictReader(stream)
        if reader.fieldnames != ["aspd", "frames"]:
            raise ValueError(f"Unexpected columns in {path}")
        rows = [(int(row["aspd"]), int(row["frames"])) for row in reader]
    if [speed for speed, _ in rows] != list(range(MIN_ASPD, MAX_ASPD + 1)):
        raise ValueError(f"Wrong ASPD range in {path}")
    frames = tuple(frames for _, frames in rows)
    if any(value < 3 for value in frames):
        raise ValueError(f"Invalid frame count in {path}")
    return frames


def read_batch(directory):
    manifest = json.loads((directory / "manifest.json").read_text(encoding="utf-8-sig"))
    entries = {}
    versions = set()
    for combo in manifest["combos"]:
        if combo["status"] != "ok":
            continue
        filename = Path(combo["framesFile"].replace("\\", "/")).name
        csv_path = directory / "frames" / filename
        trace = json.loads((directory / "traces" / csv_path.with_suffix(".json").name).read_text(encoding="utf-8-sig"))
        version = (trace["resourceVersion"], trace["dll"]["sha256"], trace["metadata"]["sha256"])
        versions.add(version)
        operator, = trace["operators"]
        slot = combo["skill"]
        base = combo["baseAttackSeconds"]
        adjustment = combo.get("baseIntervalAdjustment", 0)
        if adjustment and not any(
            entry["key"] == "base_attack_time" and entry["value"] == adjustment
            for skill in operator["skills"] for entry in skill["blackboard"]
        ):
            raise ValueError(f"Unverified base interval adjustment for {filename}")
        if (operator["operator"] != combo["char"] or operator.get("skillSlot") != slot
                or base != operator["characterBaseAttackSeconds"] + adjustment or not math.isfinite(base) or base <= 0):
            raise ValueError(f"Trace and manifest disagree for {filename}")
        frames = read_frames(csv_path)
        if frames[0] != combo["baselineFrames"]:
            raise ValueError(f"Baseline and CSV disagree for {filename}")
        key = (combo["char"], slot)
        if key in entries:
            raise ValueError(f"Duplicate form for {filename}")
        entries[key] = (base, frames, matches_attack_form(operator, combo))
    return entries, versions


def build(*directories):
    entries = {}
    versions = set()
    for directory in directories:
        batch, fingerprints = read_batch(directory)
        versions.update(fingerprints)
        for key, entry in batch.items():
            current = entries.get(key)
            # Prefer a verified attack form. The first batch breaks ties.
            if current is None or (entry[2] and not current[2]):
                entries[key] = entry
    if len(versions) != 1:
        raise ValueError("Expected attack frame tables from one client version")
    version, = versions
    operators = {}
    tables = {}
    matched = 0
    for (operator, slot), (base, frames, matches) in entries.items():
        matched += matches
        operators.setdefault(operator, {})[slot] = [base, tables.setdefault(frames, len(tables)), matches]
    data = {"version": version[0], "dll": version[1], "metadata": version[2],
            "tickRate": 20, "minimumAspd": MIN_ASPD, "maximumAspd": MAX_ASPD,
            "operators": operators, "tables": list(tables)}
    return data, matched


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--batch", type=Path, action="append",
                        help="Batch directory to import; repeat to include more batches")
    parser.add_argument("--out", type=Path, default=Path("src/data/json/attack-cadence.json"))
    args = parser.parse_args()
    data, matched = build(*(args.batch or [Path("out/attack-cycle/batch")]))
    count = sum(map(len, data["operators"].values()))
    # Keep each combination index and each 501-point array on a separate line.
    blocks = []
    for key in ("operators", "tables"):
        entries = data.pop(key)
        if isinstance(entries, dict):
            lines = [f'    {json.dumps(key)}: {json.dumps(value, separators=(",", ":"))}'
                     for key, value in entries.items()]
            blocks.append(f'  "{key}": {{\n' + ",\n".join(lines) + "\n  }")
        else:
            lines = ["    " + json.dumps(value, separators=(",", ":")) for value in entries]
            blocks.append(f'  "{key}": [\n' + ",\n".join(lines) + "\n  ]")
    head = json.dumps(data, indent=2).removesuffix("\n}")
    args.out.write_text(head + ",\n" + ",\n".join(blocks) + "\n}\n", encoding="utf-8", newline="\n")
    print(f"Imported {count} combos; {matched} match recorded mode routes")


if __name__ == "__main__":
    main()
