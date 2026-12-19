"""Build the single-skill action timing tables (demetr-s1, blkkgt-s1, judge-s1).

These tables describe the *action* frames of a next-attack skill, not the
steady cadence: the animation is scaled to ``base * 100 / aspd`` (judge caps the
action at 1.6s) and the rows are event-consumption frames plus the cast end.
"""

import argparse
import csv
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
import attack_breakpoints  # noqa: E402
import attack_replay  # noqa: E402
from attack_replay import FP_ONE  # noqa: E402

MIN_ASPD, MAX_ASPD, ASPD_SCALE = 20, 600, 10

SPECS = {
    "demetr-s1": {
        "operator": "char_4037_demetr",
        "trace": "out/attack-cycle/batch-expanded/traces/demetr-s1.json",
        "object": "[uc]skills.9ad938.ab/-928827624473682449",
        "base": 0.78, "minimum": 20, "kind": "events", "events": 2,
        "baseline": "_scratch/baseline-14016618/src-data-json/demetr-s1-timing.json",
    },
    "blkkgt-s1": {
        "operator": "char_4116_blkkgt",
        "trace": "out/attack-cycle/batch-expanded/traces/blkkgt-s1.json",
        "object": "[uc]skills.9ad938.ab/-5722483605112819814",
        "base": 1.3, "minimum": 100, "kind": "events", "events": 2,
        "baseline": "_scratch/baseline-14016618/src-data-json/blkkgt-s1-timing.json",
    },
    "judge-s1": {
        "operator": "char_4065_judge",
        "trace": "out/attack-cycle/regenerated/judge-s1.json",
        "object": "[uc]skills.9ad938.ab/-2812707896470143351",
        "base": 1.6, "minimum": 20, "kind": "capped", "events": 1, "cap": 1.6,
        "baseline": "_scratch/baseline-14016618/src-data-json/judge-s1-timing.json",
    },
}


def value_of_cycle(cast, spec):
    if spec["kind"] == "capped":
        return (cast.event_consume[0], cast.finish)
    return tuple(cast.event_consume[index] for index in range(spec["events"])) + (cast.finish,)


def value_of_python(cast, spec):
    if spec["kind"] == "capped":
        return (cast["consume"][0], cast["finish"])
    return tuple(cast["consume"][:spec["events"]]) + (cast["finish"],)


def value_of_row(row, spec):
    if spec["kind"] == "capped":
        return [int(row["event_consume_frames"].split()[0]), row["cast_end_frame"]]
    return [int(part) for part in row["event_consume_frames"].split()] + [row["cast_end_frame"]]


def build(name, spec, client, out):
    trace = json.loads((ROOT / spec["trace"]).read_text(encoding="utf-8-sig"))
    cap = spec.get("cap")
    plan = attack_replay.build_plan(trace, client, object_override=spec["object"],
                                    base_interval=spec["base"], cooldown_cap=cap)
    tolerance = plan["limits"][0] / FP_ONE
    step_at = lambda value: attack_breakpoints.adaptive_step(value, tolerance, plan["base"])
    runs = attack_breakpoints.find_runs(lambda value: value_of_cycle(attack_replay.cycle_c(plan, value), spec),
                                        spec["minimum"], MAX_ASPD, step_at)
    attack_breakpoints.verify_runs(
        lambda value: value_of_python(attack_replay.cycle_at(plan, value), spec), runs, spec["minimum"], MAX_ASPD)

    rows, summary = attack_replay.replay_trace(
        trace, client, (spec["minimum"], MAX_ASPD + 1 / ASPD_SCALE), object_override=spec["object"],
        base_interval=spec["base"], aspd_step=1 / ASPD_SCALE, cooldown_cap=cap)
    dense = [(row["total_aspd"], value_of_row(row, spec)) for row in rows]

    # Zero-diff gate against the frozen table at whole ASPD.
    baseline = json.loads((ROOT / spec["baseline"]).read_text(encoding="utf-8"))["rows"]
    by_aspd = {int(float(aspd)): value for aspd, value in dense if float(aspd).is_integer()}
    bad = [(aspd, baseline[index], by_aspd.get(aspd))
           for index, aspd in enumerate(range(spec["minimum"], MAX_ASPD + 1))
           if by_aspd.get(aspd) != baseline[index]]
    if bad:
        print(f"{name}: {len(bad)} row(s) changed by the FP.FromFloat base: {bad[:6]}")

    unique, indices, compressed = [], {}, []
    for start, value in runs:
        if value not in indices:
            indices[value] = len(unique)
            unique.append(list(value))
        compressed.append([start, indices[value]])

    out.mkdir(parents=True, exist_ok=True)
    csv_path = out / f"{name}-{ASPD_SCALE}.csv"
    with csv_path.open("w", newline="", encoding="utf-8") as stream:
        writer = csv.writer(stream)
        writer.writerow(["aspd", *[f"f{index}" for index in range(len(baseline[0]))]])
        for aspd, value in dense:
            writer.writerow([format(float(aspd), ".10g"), *value])
    data = {
        "version": "26-11-27-15-08-30-14016618",
        "name": name, "operator": spec["operator"], "tickRate": 20,
        "minimumAspd": spec["minimum"], "maximumAspd": MAX_ASPD, "aspdScale": ASPD_SCALE,
        "baseAttackSeconds": spec["base"], "baseQ32": plan["base_q32"], "cooldownCap": cap,
        "animation": summary["animKey"], "eventSeconds": list(plan["events"]),
        "uniqueRows": unique, "runs": compressed,
    }
    (out / f"{name}.json").write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")) + "\n",
                                     encoding="utf-8")
    print(f"{name}: {summary['branch']} base={spec['base']} rows={len(dense)} runs={len(runs)} "
          f"unique={len(unique)} baseline=ok")


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--client-root", type=Path, required=True)
    parser.add_argument("--out", type=Path, default=ROOT / "out/attack-cycle/specials")
    parser.add_argument("--only", help="Comma-separated table names")
    args = parser.parse_args()
    client = args.client_root.resolve(strict=True)
    selected = args.only.split(",") if args.only else list(SPECS)
    for name in selected:
        build(name, SPECS[name], client, args.out)


if __name__ == "__main__":
    main()
