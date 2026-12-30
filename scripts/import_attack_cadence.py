"""Import exact ASPD breakpoints as versioned calculator data.

Breakpoint starts are stored as ``ceil(aspd * 1e6)`` micro-units, delta-encoded
so the array compresses.  Quantization is exact (Fraction of the IEEE double),
and the post-import gate re-checks every 0.1 point plus the 20-60 dense grid and
the Syracuse 0.8 stacks against the replay.
"""

import argparse
import json
import math
from pathlib import Path

from attack_breakpoints import delta_encode, quantize_micros
from attack_replay import attack_group, q32_from_float

MIN_ASPD = 20
MAX_ASPD = 600
SCALE = 10**6
NEXT_ATTACK_ABILITIES = {
    ("char_4037_demetr", 1): ("-928827624473682449", "per_hit_animation_event", "Skill_1"),
    ("char_4116_blkkgt", 1): ("-5722483605112819814", "per_hit_animation_event", "Skill_1"),
    ("char_4054_malist", 2): ("-7100181449093169718", "per_hit_animation_event", "Skill_2"),
}
# Next-attack skills whose steady cycle uses the operator's normal attack table.
NEXT_ATTACK_CYCLE_ALIASES = {("char_4065_judge", 1): 0}

def quantize(starts):
    """Smallest micro-unit >= each start (exact rational, no float tail)."""
    return quantize_micros(starts, SCALE)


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
            or (combo["branch"] in ("fixed_wait", "fixed_timed_volley", "timer_attack",
                                    "timeout_attack", "no_event")
                and not key and not combo["animKey"])
            or (operator["operator"] == "char_4193_lemuen" and combo["skill"] == 0
                and combo["branch"] == "single_event" and combo["animKey"] == "Attack_Loop"
                and not key)
        )

    next_attack = NEXT_ATTACK_ABILITIES.get((operator["operator"], combo["skill"]))
    if next_attack:
        path_id, branch, anim_key = next_attack
        if combo["branch"] == branch and combo["animKey"] == anim_key:
            return combo["object"].endswith(f"/{path_id}") and combo["object"] in operator["objects"]

    return any(
        matches(attack) or any(matches(sub) for sub in attack.get("subAbilities") or [])
        for mode in candidates for attack in mode["attacks"]
    )


def read_batch(directory):
    manifest = json.loads((directory / "manifest.json").read_text(encoding="utf-8-sig"))
    entries = {}
    versions = set()
    for combo in manifest["combos"]:
        if combo["status"] != "ok":
            continue
        document = json.loads(Path(combo["breakpointsFile"]).read_text(encoding="utf-8"))
        runs = document["runs"]
        starts = [item["aspd"] for item in runs]
        frames = [item["frames"] for item in runs]
        if starts[0] != MIN_ASPD or len(starts) != len(frames):
            raise ValueError(f"Unexpected breakpoint range in {combo['breakpointsFile']}")
        micros = quantize(starts)
        trace = json.loads((directory / "traces" / f"{Path(combo['framesFile']).stem}.json")
                           .read_text(encoding="utf-8-sig"))
        version = (trace["resourceVersion"], trace["dll"]["sha256"], trace["metadata"]["sha256"])
        versions.add(version)
        operator, = trace["operators"]
        group = attack_group(operator, combo["object"])
        if group != document.get("cooldownGroup"):
            raise ValueError(f"Regenerate stale group breakpoints: {combo['breakpointsFile']}")
        alternate = None
        if group and "alternateRuns" in document:
            other = document["alternateRuns"]
            alternate = (tuple(quantize([r["aspd"] for r in other])), tuple(r["frames"] for r in other))
        slot = combo["skill"]
        base = combo["baseAttackSeconds"]
        adjustment = combo.get("baseIntervalAdjustment", 0)
        if adjustment and not any(
            entry["key"] == "base_attack_time" and entry["value"] == adjustment
            for skill in operator["skills"] for entry in skill["blackboard"]
        ):
            raise ValueError(f"Unverified base interval adjustment for {combo['framesFile']}")
        if (operator["operator"] != combo["char"] or operator.get("skillSlot") != slot
                or base != operator["characterBaseAttackSeconds"] + adjustment
                or not math.isfinite(base) or base <= 0):
            raise ValueError(f"Trace and manifest disagree for {combo['framesFile']}")
        key = (combo["char"], slot)
        if key in entries:
            raise ValueError(f"Duplicate form for {combo['framesFile']}")
        # Keep the display value clean (1.6 - 1.3 -> 0.3); baseQ32 is the authority.
        display_base = float(f"{base:.12g}")
        entries[key] = (display_base, (tuple(micros), tuple(frames)), matches_attack_form(operator, combo),
                        combo["object"], combo.get("baseQ32"), alternate, group)
    return entries, versions


def build(*directories):
    entries = {}
    versions = set()
    for directory in directories:
        batch, fingerprints = read_batch(directory)
        versions.update(fingerprints)
        for key, entry in batch.items():
            current = entries.get(key)
            if current is None or (entry[2] and not current[2]):
                entries[key] = entry
    if len(versions) != 1:
        raise ValueError("Expected attack frame tables from one client version")
    for (char, slot), source in NEXT_ATTACK_CYCLE_ALIASES.items():
        if (char, slot) not in entries and (char, source) in entries:
            entries[(char, slot)] = entries[(char, source)]
    version, = versions
    operators = {}
    tables = {}
    matched = 0
    for (operator, slot), (base, runs, matches, object_id, base_q32, alternate, group) in entries.items():
        matched += matches
        if base_q32 is None:
            base_q32 = q32_from_float(base)
        operators.setdefault(operator, {})[slot] = [base, tables.setdefault(runs, len(tables)), matches,
                                                    object_id, base_q32]
        if alternate:
            operators[operator][slot].extend([tables.setdefault(alternate, len(tables)), group["field"] == "_combat"])
    data = {"version": version[0], "dll": version[1], "metadata": version[2],
            "tickRate": 20, "minimumAspd": MIN_ASPD, "maximumAspd": MAX_ASPD, "aspdScale": SCALE,
            "operators": operators,
            "tables": [{"starts": delta_encode(micros), "frames": list(frames)}
                       for (micros, frames) in tables]}
    return data, matched


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--batch", type=Path, action="append",
                        help="Batch directory to import; repeat to include more batches")
    parser.add_argument("--out", type=Path, default=Path("src/data/json/attack-cadence.json"))
    args = parser.parse_args()
    data, matched = build(*(args.batch or [Path("out/attack-cycle/batch")]))
    count = sum(map(len, data["operators"].values()))
    head = json.dumps({key: value for key, value in data.items() if key not in ("operators", "tables")},
                      indent=2).removesuffix("\n}")
    operator_lines = [f'    {json.dumps(key)}: {json.dumps(value, separators=(",", ":"))}'
                      for key, value in data["operators"].items()]
    table_lines = ["    " + json.dumps(table, separators=(",", ":")) for table in data["tables"]]
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(
        head + ',\n  "operators": {\n' + ",\n".join(operator_lines) +
        '\n  },\n  "tables": [\n' + ",\n".join(table_lines) + "\n  ]\n}\n",
        encoding="utf-8", newline="\n")
    print(f"Imported {count} combos; {matched} match recorded mode routes; {len(data['tables'])} tables")


if __name__ == "__main__":
    main()
