"""Build calculator frame tables for attack forms supported by the versioned replay."""

import argparse
import json
from pathlib import Path

from attack_replay import (
    DEFAULT_STEP, build_timing, clip_seconds, compile_core, largest_accepted,
    probe_limits, python_replay, replay_one, resolve_branch,
)
from native_probe import DLL_SHA256, METADATA_SHA256, NativeProbe


def build(trace, client, forms_by_mode, base_intervals, sub_abilities=None, fps=20):
    operator, = trace["operators"]
    modes = {mode["modeIndex"]: mode for mode in operator["modes"]}
    selected = {}
    for key, mode_index in forms_by_mode.items():
        attack, = modes[mode_index]["attacks"]
        if key in (sub_abilities or {}):
            attack = attack["subAbilities"][sub_abilities[key]]
        selected[key] = attack
    switches_component = len({attack["object"] for attack in selected.values()}) > 1
    probe = NativeProbe(client)
    step = probe.from_double(DEFAULT_STEP, None) if fps == 20 else probe.from_float(probe.default_step, None)
    reset, ready = probe_limits(probe)
    equal = largest_accepted(lambda value: probe.equals(value, 0, None))
    replay = compile_core()
    forms = {}
    for form, attack in selected.items():
        object_id = attack["object"]
        record = operator["objects"][object_id]
        tree = record["tree"]
        strategy = tree["_resetCdStrategy"]
        if (tree["_timeMode"] != 0 or strategy not in (1, 3)
                or (switches_component and not tree["_interruptAbilityOnDetach"])):
            raise ValueError(f"Unexpected cooldown or detach policy for {object_id}")
        anim_key = attack["animationKeys"].get("_animKey") or tree["_animKey"]
        base = base_intervals.get(form, operator["characterBaseAttackSeconds"])
        kind, count, events, _ = resolve_branch(trace, client, record, anim_key)
        event_timeout = kind == "timeout_attack"
        timed_count = count if event_timeout or kind in ("fixed_timed_volley", "mixed_timed_volley", "fixed_wait") else 0
        clip = clip_seconds(trace, anim_key) if count and anim_key and kind != "fixed_timed_volley" else None
        rows = []
        for speed in range(20, 601):
            timing, _ = build_timing(probe, tree, base, clip, events, step, reset, ready, speed, timed_count,
                                     event_timeout)
            casts = python_replay(timing, lambda delay: probe.rounded_wait(delay, step))
            if casts is None or len(casts[0]["consume"]) != count:
                raise ValueError(f"Invalid replay for {anim_key} at {speed} ASPD")
            cast = casts[0]
            offsets = cast["consume"]
            finish = cast["finish"]
            cycle = cast["next_start"]
            for other in casts[1:]:
                start = other["start"]
                if (other["next_start"] - start, other["finish"] - start,
                    [frame - start for frame in other["consume"]]) != (cycle, finish, offsets):
                    raise ValueError(f"Unstable cycle for {anim_key} at {speed} ASPD")
            # Cross-check the independent C replay, including actual event-consumption frames.
            checked = replay_one(probe, replay, tree, events, base, clip, step, (reset, ready), speed, timed_count,
                                 event_timeout)
            if (cycle, finish, offsets[0]) != (checked["attack_interval_frames"],
                                              checked["cast_end_frame"], checked["first_event_consume_frame"]):
                raise ValueError(f"Replay mismatch for {anim_key} at {speed} ASPD")
            rows.append([cycle, finish, timing.cooldown, timing.duration, offsets, checked["reset_at_cast_end"]])
        forms[form] = {
            "component": object_id, "animation": anim_key, "baseInterval": base,
            "attachCooldown": "keepElapsed", "finishResetTolerance": reset if strategy == 1 else ready,
            "rows": rows,
        }
    return {
        "version": "26-11-27-15-08-30-14016618", "operator": operator["operator"],
        "dll": DLL_SHA256, "metadata": METADATA_SHA256,
        "tickRate": fps, "minimumAspd": 20, "step": step,
        "readyTolerance": ready, "durationTolerance": equal, "forms": forms,
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--trace", type=Path, required=True)
    parser.add_argument("--client-root", type=Path, required=True)
    parser.add_argument("--form", action="append", nargs=2, required=True, metavar=("NAME", "MODE"),
                        help="Select a named attack form by its mode index in the trace")
    parser.add_argument("--base-interval", action="append", nargs=2, default=[], metavar=("NAME", "SECONDS"),
                        help="Override a form's base interval when the skill changes it")
    parser.add_argument("--sub-ability", action="append", nargs=2, default=[], metavar=("NAME", "INDEX"),
                        help="Select a child of an attack ability group")
    parser.add_argument("--fps", type=int, choices=(20, 30), default=20)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    trace = json.loads(args.trace.read_text(encoding="utf-8"))
    forms_by_mode = {name: int(mode) for name, mode in args.form}
    base_intervals = {name: float(seconds) for name, seconds in args.base_interval}
    sub_abilities = {name: int(index) for name, index in args.sub_ability}
    if len(forms_by_mode) != len(args.form) or (base_intervals.keys() | sub_abilities.keys()) - forms_by_mode.keys():
        parser.error("Use unique form names and apply interval overrides to selected forms")
    data = build(trace, args.client_root.resolve(strict=True), forms_by_mode, base_intervals, sub_abilities, args.fps)
    # Keep each ASPD row on its own line so changed rows are easy to review.
    chunks = []
    for name, form in data.pop("forms").items():
        rows = form.pop("rows")
        head = json.dumps(form, ensure_ascii=False).removesuffix("}")
        lines = ",\n".join("      " + json.dumps(row, separators=(",", ":")) for row in rows)
        chunks.append(f'    {json.dumps(name, ensure_ascii=False)}: {head}, "rows": [\n{lines}\n    ]}}')
    head = json.dumps(data, ensure_ascii=False, indent=2).removesuffix("\n}")
    args.out.write_text(head + ',\n  "forms": {\n' + ",\n".join(chunks) + "\n  }\n}\n",
                        encoding="utf-8", newline="\n")


if __name__ == "__main__":
    main()
