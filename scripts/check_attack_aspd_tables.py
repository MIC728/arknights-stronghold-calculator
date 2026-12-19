"""Phase-1 gate for the 0.1 ASPD tables and exact breakpoints.

    python -X utf8 scripts/check_attack_aspd_tables.py \
        --client-root "D:/Program Files/Hypergryph Launcher/games/Arknights Game" \
        --baseline _scratch/baseline-14016618

Checks, in order:
  1. cadence CSV shape (20.0-600.0, 5801 rows), breakpoint lookup equals every row,
     and every whole-ASPD row equals the frozen baseline (0 diff);
  2. profile dense rows equal the frozen baseline at whole ASPD, and breakpoint
     lookup equals every dense row at 0.1;
  3. special action tables match their baseline at whole ASPD and their breakpoints
     equal every dense row at 0.1;
  4. random fractional spot checks against a full C+Python replay.
"""

import argparse
import csv
import json
import math
import random
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
import attack_breakpoints  # noqa: E402
import attack_replay  # noqa: E402
import client_index  # noqa: E402

MIN_ASPD, MAX_ASPD, SCALE = 20, 600, 10
ROWS = (MAX_ASPD - MIN_ASPD) * SCALE + 1


def load_runs(path):
    data = json.loads(path.read_text(encoding="utf-8"))
    runs = data["runs"]
    if runs and isinstance(runs[0], dict):
        runs = [[item["aspd"], item["frames"]] for item in runs]
    return runs, data


def run_lookup(runs, aspd):
    low, high = 0, len(runs) - 1
    while low < high:
        middle = (low + high + 1) // 2
        if runs[middle][0] <= aspd:
            low = middle
        else:
            high = middle - 1
    return runs[low][1]


def read_frames(path):
    with path.open(encoding="utf-8-sig", newline="") as stream:
        rows = list(csv.DictReader(stream))
    return {float(row["aspd"]): int(row["frames"]) for row in rows}


def check_cadence(batch, baseline, problems):
    manifest = json.loads((batch / "manifest.json").read_text(encoding="utf-8-sig"))
    ok = [combo for combo in manifest["combos"] if combo["status"] == "ok"]
    baseline_frames = baseline / "frames"
    checked = 0
    for combo in ok:
        frames = read_frames(Path(combo["framesFile"]))
        if len(frames) != ROWS:
            problems.append(f"cadence {combo['name']} S{combo['skill']}: {len(frames)} rows, expected {ROWS}")
            continue
        if min(frames) != MIN_ASPD or max(frames) != MAX_ASPD:
            problems.append(f"cadence {combo['name']} S{combo['skill']}: range {min(frames)}-{max(frames)}")
        runs, data = load_runs(Path(combo["breakpointsFile"]))
        if runs[0][0] != MIN_ASPD or runs[-1][0] > MAX_ASPD:
            problems.append(f"cadence {combo['name']} S{combo['skill']}: runs {runs[0][0]}-{runs[-1][0]}")
        for aspd, value in frames.items():
            if run_lookup(runs, aspd) != value:
                problems.append(f"cadence {combo['name']} S{combo['skill']}: lookup {aspd} != {value}")
                break
        old_path = baseline_frames / Path(combo["framesFile"]).name
        if old_path.exists():
            old = read_frames(old_path)
            diff = [aspd for aspd, value in old.items() if frames.get(float(aspd)) != value]
            if diff:
                problems.append(f"cadence {combo['name']} S{combo['skill']}: integer diff at {diff[:3]}")
            checked += len(old)
    return len(ok), checked


PROFILE_CASES = [
    ("chen3-attack-frames.json", "chen3-attack-frames-0.1.json", "chen3-attack-frames.json", ["normal", "s3"]),
    ("heyak-s2-attack-frames.json", "heyak-20-0.1.json", "heyak-20.json", ["normal", "s2"]),
    ("heyak-s2-wave-frames.json", "heyak-30-0.1.json", "heyak-30.json", ["normal", "s2"]),
    ("morphs-attack-frames.json", "morphs-attack-frames-0.1.json", "morphs-attack-frames.json", ["normal", "s3"]),
    ("angel2-timing.json", "angel2-s1-0.1.json", "angel2-s1.json", ["s1"]),
    ("angel2-timing.json", "angel2-s3-0.1.json", "angel2-s3.json", ["s3"]),
    ("angel2-wave-timing.json", "angel2-wave-s1-0.1.json", "angel2-wave-s1.json", ["s1"]),
    ("angel2-wave-timing.json", "angel2-wave-s3-0.1.json", "angel2-wave-s3.json", ["s3"]),
]

# Trace used to rebuild the automaton for each compact profile table.
PROFILE_TRACES = {
    "chen3-attack-frames.json": ("out/attack-cycle/chen3-s3-integration/trace.json", 20),
    "heyak-20.json": ("out/attack-cycle/batch-expanded/traces/heyak-s2.json", 20),
    "heyak-30.json": ("out/attack-cycle/batch-expanded/traces/heyak-s2.json", 30),
    "morphs-attack-frames.json": ("out/attack-cycle/morphs-s3.json", 20),
    "angel2-s1.json": ("out/attack-cycle/regenerated/angel2-s1.json", 20),
    "angel2-s3.json": ("out/attack-cycle/regenerated/angel2-s3.json", 20),
    "angel2-wave-s1.json": ("out/attack-cycle/regenerated/angel2-s1.json", 30),
    "angel2-wave-s3.json": ("out/attack-cycle/regenerated/angel2-s3.json", 30),
}


def check_profiles(profiles, baseline, problems):
    cases = 0
    for baseline_name, dense_name, bp_name, forms in PROFILE_CASES:
        expected = json.loads((baseline / "src-data-json" / baseline_name).read_text(encoding="utf-8"))
        dense = json.loads((profiles / dense_name).read_text(encoding="utf-8"))
        compressed = json.loads((profiles / bp_name).read_text(encoding="utf-8"))
        for form in forms:
            rows = dense["forms"][form]["rows"]
            old = expected["forms"][form]["rows"]
            if len(rows) != ROWS:
                problems.append(f"profile {dense_name}:{form}: {len(rows)} rows")
                continue
            diff = [20 + index for index in range(581) if rows[index * 10] != old[index]]
            if diff:
                problems.append(f"profile {dense_name}:{form}: integer diff at {diff[:3]}")
            data = compressed["forms"][form]
            runs, unique = data["runs"], data["uniqueRows"]
            for offset, row in enumerate(rows):
                stored = unique[run_lookup(runs, MIN_ASPD + offset / SCALE)]
                if stored != [row[0], row[1], row[4], row[5]]:
                    problems.append(f"profile {dense_name}:{form}: lookup at {MIN_ASPD + offset / SCALE}")
                    break
            cases += 1
    return cases


SPECIAL_CASES = ["demetr-s1", "blkkgt-s1", "judge-s1"]


def install_frozen_index(path):
    old = json.loads(Path(path).read_text(encoding="utf-8"))
    client_index.load_index = lambda client: old


def check_edges(label, value_at, runs, problems, limit=3):
    """Every run starts at the first ASPD producing it; both sides must match."""
    bad = 0
    checks = 0
    for index in range(1, len(runs)):
        start, value = runs[index][0], runs[index][1]
        previous_start, previous_value = runs[index - 1][0], runs[index - 1][1]
        candidates = [(start, value)]
        left = math.nextafter(start, -math.inf)
        if left >= previous_start:
            candidates.append((left, previous_value))
        if start - 1e-6 >= previous_start:
            candidates.append((start - 1e-6, previous_value))
        for aspd, expected in candidates:
            checks += 1
            if value_at(aspd) != expected:
                bad += 1
                if bad <= limit:
                    problems.append(f"{label}: edge {aspd!r} != {expected!r}")
    return checks


def check_cadence_edges(batch, client, problems, low_grid=False):
    manifest = json.loads((batch / "manifest.json").read_text(encoding="utf-8-sig"))
    ok = [combo for combo in manifest["combos"] if combo["status"] == "ok"]
    edges = 0
    grid = 0
    for combo in ok:
        slug = Path(combo["framesFile"]).stem
        trace = json.loads((batch / "traces" / f"{slug}.json").read_text(encoding="utf-8-sig"))
        plan = attack_replay.build_plan(trace, client, object_override=combo["object"],
                                        skin=combo.get("skin", "defaultskin"),
                                        facing=combo.get("facing"),
                                        base_interval=combo["baseAttackSeconds"])
        runs, _ = load_runs(Path(combo["breakpointsFile"]))
        label = f"cadence {combo['name']} S{combo['skill']}"
        edges += check_edges(label, lambda aspd: attack_replay.frames_at(plan, aspd), runs, problems)
        if low_grid:
            for step in range(0, 4001):
                aspd = MIN_ASPD + step * 0.01
                if attack_replay.frames_at(plan, aspd) != run_lookup(runs, aspd):
                    problems.append(f"{label}: low grid at {aspd}")
                    break
            grid += 4001
    return edges, grid


def check_profile_edges(profiles, client, problems, low_grid=False):
    edges = 0
    grid = 0
    for _, _, bp_name, forms in PROFILE_CASES:
        trace_path, fps = PROFILE_TRACES[bp_name]
        trace = json.loads((ROOT / trace_path).read_text(encoding="utf-8-sig"))
        document = json.loads((profiles / bp_name).read_text(encoding="utf-8"))
        for form in forms:
            data = document["forms"][form]
            plan = attack_replay.build_plan(trace, client, fps=fps, object_override=data["component"],
                                            base_interval=data["baseInterval"])
            unique, runs = data["uniqueRows"], data["runs"]
            valued = [[start, unique[index]] for start, index in runs]
            label = f"profile {bp_name}:{form}"
            value_at = lambda aspd: (lambda row: [row[0], row[1], list(row[2]), row[3]])(
                attack_replay.row_at(plan, aspd))
            edges += check_edges(label, value_at, valued, problems)
            if low_grid:
                for step in range(0, 20001):
                    aspd = MIN_ASPD + step * 0.002
                    if unique[run_lookup(runs, aspd)] != value_at(aspd):
                        problems.append(f"{label}: low grid at {aspd}")
                        break
                grid += 20001
    return edges, grid


def check_special_edges(specials, client, problems):
    import build_attack_action_tables as builder

    edges = 0
    for name, spec in builder.SPECS.items():
        trace = json.loads((ROOT / spec["trace"]).read_text(encoding="utf-8-sig"))
        plan = attack_replay.build_plan(trace, client, object_override=spec["object"],
                                        base_interval=spec["base"], cooldown_cap=spec.get("cap"))
        document = json.loads((specials / f"{name}.json").read_text(encoding="utf-8"))
        unique, runs = document["uniqueRows"], document["runs"]
        valued = [[start, unique[index]] for start, index in runs]
        edges += check_edges(name, lambda aspd: list(builder.value_of_python(attack_replay.cycle_at(plan, aspd), spec)),
                             valued, problems)
    return edges


def check_specials(specials, baseline, problems):
    checked = 0
    for name in SPECIAL_CASES:
        document = json.loads((specials / f"{name}.json").read_text(encoding="utf-8"))
        runs, unique = document["runs"], document["uniqueRows"]
        dense_path = specials / f"{name}-{SCALE}.csv"
        with dense_path.open(encoding="utf-8-sig", newline="") as stream:
            reader = list(csv.reader(stream))
        header, rows = reader[0], reader[1:]
        if len(rows) != (MAX_ASPD - document["minimumAspd"]) * SCALE + 1:
            problems.append(f"special {name}: {len(rows)} rows")
            continue
        for line in rows:
            aspd = float(line[0])
            if unique[run_lookup(runs, aspd)] != [int(part) for part in line[1:]]:
                problems.append(f"special {name}: lookup at {aspd}")
                break
        old = json.loads((baseline / "src-data-json" / f"{name}-timing.json").read_text(encoding="utf-8"))["rows"]
        by_aspd = {float(line[0]): [int(part) for part in line[1:]] for line in rows}
        diff = [aspd for aspd, value in enumerate(old, start=document["minimumAspd"])
                if by_aspd.get(float(aspd)) != value]
        if diff:
            problems.append(f"special {name}: baseline diff at {diff[:3]}")
        checked += len(old)
    return checked


def check_runtime_params(profiles, client, problems):
    """The compact profile must be able to recompute Q32 cooldown/duration from its parameters."""
    from native_probe import NativeProbe

    probe = NativeProbe(client)
    checked = 0
    for _, dense_name, _, forms in PROFILE_CASES:
        dense = json.loads((profiles / dense_name).read_text(encoding="utf-8"))
        for form in forms:
            data = dense["forms"][form]
            base = data["baseInterval"]
            clip = data.get("clipSeconds")
            cap = data.get("maxAnimScale")
            affected = bool(data.get("affectedBySlowDown"))
            base_q32 = probe.from_double(float(base), None)
            for offset, row in enumerate(data["rows"]):
                aspd = MIN_ASPD + offset / SCALE
                cooldown = probe.interval(base_q32, probe.from_double(float(aspd), None), None)
                if clip is None:
                    duration = cooldown
                else:
                    scale = max(attack_replay.f32(0.1), attack_replay.f32(probe.to_float(cooldown) / clip))
                    if cap is not None and cap >= 0:
                        limit = min(2.5, cap) if affected else cap
                        scale = min(scale, attack_replay.f32(limit))
                    duration = probe.from_float(attack_replay.f32(scale * clip), None)
                if [row[2], row[3]] != [cooldown, duration]:
                    problems.append(f"profile {dense_name}:{form} cooldown/duration at {aspd}")
                    break
                checked += 1
    return checked


def check_samples(batch, client, count, problems):
    manifest = json.loads((batch / "manifest.json").read_text(encoding="utf-8-sig"))
    ok = [combo for combo in manifest["combos"] if combo["status"] == "ok"]
    random.seed(14016618)
    replay = attack_replay.compile_core()
    checked = 0
    for combo in ok:
        slug = Path(combo["framesFile"]).stem
        trace = json.loads((batch / "traces" / f"{slug}.json").read_text(encoding="utf-8-sig"))
        plan = attack_replay.build_plan(trace, client, object_override=combo["object"],
                                        skin=combo.get("skin", "defaultskin"),
                                        facing=combo.get("facing"),
                                        base_interval=combo["baseAttackSeconds"])
        runs, _ = load_runs(Path(combo["breakpointsFile"]))
        for _ in range(count):
            aspd = round(random.uniform(MIN_ASPD, MAX_ASPD), 2)
            row = attack_replay.replay_one(plan["probe"], replay, plan["tree"], plan["events"], plan["base"],
                                           plan["clip"], plan["step"], plan["limits"], aspd,
                                           plan["timed_count"], plan["event_timeout"], plan["cooldown_cap"])
            if run_lookup(runs, aspd) != row["attack_interval_frames"]:
                problems.append(f"sample {combo['name']} S{combo['skill']} at {aspd}: "
                                f"lookup {run_lookup(runs, aspd)} replay {row['attack_interval_frames']}")
            checked += 1
    return checked


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--batch", type=Path, default=ROOT / "out/attack-cycle/batch")
    parser.add_argument("--profiles", type=Path, default=ROOT / "out/attack-cycle/profiles")
    parser.add_argument("--specials", type=Path, default=ROOT / "out/attack-cycle/specials")
    parser.add_argument("--baseline", type=Path, default=ROOT / "_scratch/baseline-14016618")
    parser.add_argument("--client-root", type=Path)
    parser.add_argument("--samples", type=int, default=3, help="Random fractional checks per combo (0 disables)")
    parser.add_argument("--full", action="store_true",
                        help="Also scan cadence 20-60 at 0.01 and profiles 20-60 at 0.002")
    parser.add_argument("--frozen-index", type=Path,
                        default=ROOT / "_scratch/client-index/050137925e2c636f.json",
                        help="Baked-event index matching the frozen tables")
    args = parser.parse_args()
    if args.client_root and args.frozen_index.exists():
        install_frozen_index(args.frozen_index)

    problems = []
    combos, integer_points = check_cadence(args.batch, args.baseline, problems)
    profiles = check_profiles(args.profiles, args.baseline, problems)
    specials = check_specials(args.specials, args.baseline, problems)
    samples = 0
    params = 0
    edges = 0
    grid = 0
    if args.client_root:
        client = args.client_root.resolve(strict=True)
        if args.samples:
            samples = check_samples(args.batch, client, args.samples, problems)
        params = check_runtime_params(args.profiles, client, problems)
        cadence_edges, cadence_grid = check_cadence_edges(args.batch, client, problems, args.full)
        profile_edges, profile_grid = check_profile_edges(args.profiles, client, problems, args.full)
        special_edges = check_special_edges(args.specials, client, problems)
        edges = cadence_edges + profile_edges + special_edges
        grid = cadence_grid + profile_grid

    print(f"cadence: {combos} combos, {integer_points} integer points vs baseline")
    print(f"profiles: {profiles} form tables")
    print(f"specials: {specials} integer rows vs baseline")
    print(f"profile runtime parameters: {params} rows")
    print(f"random fractional samples: {samples}")
    print(f"breakpoint edges: {edges} checks")
    print(f"dense low-ASPD grid: {grid} checks")
    if problems:
        for problem in problems[:20]:
            print("FAIL", problem)
        raise SystemExit(f"{len(problems)} problem(s)")
    print("all 0.1 ASPD tables and exact breakpoints verified")


if __name__ == "__main__":
    main()
