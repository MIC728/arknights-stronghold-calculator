"""Build calculator frame tables for attack forms supported by the versioned replay.

The dense rows are an audit artifact.  With ``--breakpoints`` the same file also
stores exact ASPD breakpoints, the unique discrete rows and the parameters
needed to recompute ``cooldown``/``duration`` at runtime.
"""

import argparse
import json
from pathlib import Path

import attack_breakpoints
from attack_replay import (
    FP_ONE, DEFAULT_STEP, attack_group, build_timing, clip_seconds, compile_core, largest_accepted,
    probe_limits, python_replay, q32_from_float, replay_one, resolve_branch, row_at, row_at_c,
)
from native_probe import DLL_SHA256, METADATA_SHA256, NativeProbe

MIN_ASPD = 20
MAX_ASPD = 600


def build(trace, client, forms_by_mode, base_intervals, sub_abilities=None, fps=20, aspd_step=1.0,
          breakpoints=False):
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
    step10 = max(1, int(round(aspd_step * 10)))
    speeds = [aspd10 / 10 for aspd10 in range(MIN_ASPD * 10, MAX_ASPD * 10 + 1, step10)]
    forms = {}
    for form, attack in selected.items():
        object_id = attack["object"]
        record = operator["objects"][object_id]
        tree = record["tree"]
        strategy = tree["_resetCdStrategy"]
        group = attack_group(operator, object_id)
        limits = (-1 if group else reset, ready)
        # In the audited ranged path DoDetach always calls CleanupForNextCast.
        # The flag controls InterruptIfNot and its callbacks, not pending emissions.
        cleanup_verified = record.get("script", {}).get("type") in {
            "Torappu.Battle.Abilities.RangedAttack", "Torappu.Battle.Abilities.MultiRangedAttack",
        }
        if (tree["_timeMode"] != 0 or strategy not in (1, 3)
                or (switches_component and not tree["_interruptAbilityOnDetach"] and not cleanup_verified)):
            raise ValueError(f"Unexpected cooldown or detach policy for {object_id}")
        anim_key = attack["animationKeys"].get("_animKey") or tree["_animKey"]
        base = base_intervals.get(form, operator["characterBaseAttackSeconds"])
        kind, count, events, _ = resolve_branch(trace, client, record, anim_key)
        event_timeout = kind == "timeout_attack"
        timed_count = count if event_timeout or kind in ("fixed_timed_volley", "mixed_timed_volley", "fixed_wait") else 0
        clip = clip_seconds(trace, anim_key) if count and anim_key and kind != "fixed_timed_volley" else None
        plan = {"probe": probe, "tree": tree, "base": base, "clip": clip, "events": events,
                "step": step, "limits": limits, "timed_count": timed_count,
                "event_timeout": event_timeout, "count": count, "cooldown_cap": None,
                "base_q32": q32_from_float(base)}
        rows = []
        for speed in speeds:
            timing, _ = build_timing(probe, tree, base, clip, events, step, *limits, speed, timed_count,
                                     event_timeout, base_q32=plan["base_q32"])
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
            checked = replay_one(probe, replay, tree, events, base, clip, step, limits, speed, timed_count,
                                 event_timeout, base_q32=plan["base_q32"])
            if (cycle, finish, offsets[0]) != (checked["attack_interval_frames"],
                                              checked["cast_end_frame"], checked["first_event_consume_frame"]):
                raise ValueError(f"Replay mismatch for {anim_key} at {speed} ASPD")
            rows.append([cycle, finish, timing.cooldown, timing.duration, offsets, checked["reset_at_cast_end"]])
        forms[form] = {
            "component": object_id, "animation": anim_key, "baseInterval": base,
            "baseQ32": plan["base_q32"],
            "attachCooldown": "keepElapsed", "finishResetTolerance": None if group else (reset if strategy == 1 else ready),
            **({"cooldownGroup": group} if group else {}),
            "rows": rows,
        }
        if breakpoints:
            tolerance = (reset if strategy == 1 else ready) / FP_ONE
            step_at = lambda value: attack_breakpoints.adaptive_step(value, tolerance, base)
            runs = attack_breakpoints.find_runs(lambda value: row_at_c(plan, value), MIN_ASPD, MAX_ASPD, step_at)
            # Re-check every edge against the independent Python automaton.
            attack_breakpoints.verify_runs(lambda value: row_at(plan, value), runs, MIN_ASPD, MAX_ASPD)
            unique, indices = [], {}
            compressed = []
            for start, row in runs:
                if row not in indices:
                    indices[row] = len(unique)
                    unique.append([row[0], row[1], list(row[2]), row[3]])
                compressed.append([start, indices[row]])
            cap = tree.get("_maxAnimScale")
            forms[form].update({
                "clipSeconds": clip,
                "durationMode": "cooldown" if clip is None else "clip",
                "maxAnimScale": cap,
                "affectedBySlowDown": bool(tree.get("_affectedBySlowDown")),
                "uniqueRows": unique,
                "runs": compressed,
            })
    return {
        "version": "26-11-27-15-08-30-14016618", "operator": operator["operator"],
        "dll": DLL_SHA256, "metadata": METADATA_SHA256,
        "tickRate": fps, "minimumAspd": MIN_ASPD, "maximumAspd": MAX_ASPD,
        "aspdScale": round(10 / aspd_step),
        "step": step, "readyTolerance": ready, "durationTolerance": equal,
        "forms": forms,
    }


def write_json(data, path, dense):
    """Write the dense rows line-per-row, or a compact breakpoint document."""
    data = dict(data)
    forms = data.pop("forms")
    chunks = []
    for name, form in forms.items():
        head = {key: value for key, value in form.items() if key != "rows"}
        if dense:
            head = {key: value for key, value in head.items() if key not in ("uniqueRows", "runs")}
            rows = form["rows"]
            head_json = json.dumps(head, ensure_ascii=False, separators=(",", ":"))
            lines = ",\n".join("      " + json.dumps(row, separators=(",", ":")) for row in rows)
            chunks.append(f'    {json.dumps(name, ensure_ascii=False)}: {head_json[:-1]},"rows":[\n{lines}\n    ]}}')
        else:
            chunks.append(f'    {json.dumps(name, ensure_ascii=False)}: ' +
                          json.dumps(head, ensure_ascii=False, separators=(",", ":")))
    head = json.dumps(data, ensure_ascii=False, indent=2).removesuffix("\n}")
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(head + ',\n  "forms": {\n' + ",\n".join(chunks) + "\n  }\n}\n",
                    encoding="utf-8", newline="\n")


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--trace", type=Path, required=True)
    parser.add_argument("--client-root", type=Path, required=True)
    parser.add_argument("--form", action="append", nargs=2, required=True, metavar=("NAME", "MODE"),
                        help="Select a named attack form by its mode index in the trace")
    parser.add_argument("--base-interval", action="append", nargs=2, default=[], metavar=("NAME", "SECONDS"),
                        help="Override a form's base interval when the skill changes it")
    parser.add_argument("--sub-ability", action="append", nargs=2, default=[], metavar=("NAME", "INDEX"),
                        help="Select a child of an attack ability group")
    parser.add_argument("--fps", type=int, choices=(20, 30), default=20)
    parser.add_argument("--aspd-step", type=float, default=1.0,
                        help="Dense row step for the audit table (default 1; use 0.1 for the full grid)")
    parser.add_argument("--breakpoints", action="store_true",
                        help="Also store exact ASPD breakpoints for runtime lookup")
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--breakpoints-out", type=Path, help="Write the compact breakpoint document here")
    args = parser.parse_args()
    trace = json.loads(args.trace.read_text(encoding="utf-8"))
    forms_by_mode = {name: int(mode) for name, mode in args.form}
    base_intervals = {name: float(seconds) for name, seconds in args.base_interval}
    sub_abilities = {name: int(index) for name, index in args.sub_ability}
    if len(forms_by_mode) != len(args.form) or (base_intervals.keys() | sub_abilities.keys()) - forms_by_mode.keys():
        parser.error("Use unique form names and apply interval overrides to selected forms")
    data = build(trace, args.client_root.resolve(strict=True), forms_by_mode, base_intervals, sub_abilities,
                 args.fps, args.aspd_step, args.breakpoints)
    names = ", ".join(data["forms"])
    row_count = len(next(iter(data["forms"].values()))["rows"])
    write_json(data, args.out, dense=True)
    if args.breakpoints_out:
        write_json(data, args.breakpoints_out, dense=False)
    print(f"{data['operator']}: {names} ({row_count} rows, {args.aspd_step} step)")


if __name__ == "__main__":
    main()
