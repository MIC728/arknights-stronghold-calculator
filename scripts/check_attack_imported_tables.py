"""Post-import gate: verify the quantized production JSON against phase-1 truth.

    python -X utf8 scripts/check_attack_imported_tables.py \
        --client-root "D:/Program Files/Hypergryph Launcher/games/Arknights Game"

Checks:
  1. cadence: imported micro-unit breakpoints reproduce every 0.1 CSV row and the
     Syracuse 100 + 0.8k sequence;
  2. profiles: imported lookup equals the dense table at 0.1, and the Python
     automaton at 20-60 in 0.002 steps (including the narrow pulses);
  3. special action tables: imported lookup equals the dense CSV at 0.1.
"""

import argparse
import bisect
import csv
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
import attack_replay  # noqa: E402
from attack_breakpoints import quantize_micros  # noqa: E402
import build_attack_action_tables as actions  # noqa: E402
import client_index  # noqa: E402
from check_attack_aspd_tables import PROFILE_TRACES  # noqa: E402

DATA = ROOT / "src/data/json"
BATCHES = ("out/attack-cycle/extras", "out/attack-cycle/priority-frames",
           "out/attack-cycle/batch-expanded", "out/attack-cycle/batch")
PROFILES = ("chen3-attack-frames.json", "heyak-s2-attack-frames.json", "heyak-s2-wave-frames.json", "morphs-attack-frames.json",
            "angel2-timing.json", "angel2-wave-timing.json")
PROFILE_DENSE = {
    ("chen3-attack-frames.json", "normal"): "chen3-attack-frames-0.1.json",
    ("chen3-attack-frames.json", "s3"): "chen3-attack-frames-0.1.json",
    ("heyak-s2-attack-frames.json", "normal"): "heyak-20-0.1.json",
    ("heyak-s2-attack-frames.json", "s2"): "heyak-20-0.1.json",
    ("heyak-s2-wave-frames.json", "normal"): "heyak-30-0.1.json",
    ("heyak-s2-wave-frames.json", "s2"): "heyak-30-0.1.json",
    ("morphs-attack-frames.json", "normal"): "morphs-attack-frames-0.1.json",
    ("morphs-attack-frames.json", "s3"): "morphs-attack-frames-0.1.json",
    ("angel2-timing.json", "s1"): "angel2-s1-0.1.json",
    ("angel2-timing.json", "s3"): "angel2-s3-0.1.json",
    ("angel2-wave-timing.json", "s1"): "angel2-wave-s1-0.1.json",
    ("angel2-wave-timing.json", "s3"): "angel2-wave-s3-0.1.json",
}
PROFILE_PLANS = {
    ("chen3-attack-frames.json", "normal"): ("out/attack-cycle/chen3-s3-integration/trace.json", 20),
    ("chen3-attack-frames.json", "s3"): ("out/attack-cycle/chen3-s3-integration/trace.json", 20),
    ("heyak-s2-attack-frames.json", "normal"): ("out/attack-cycle/batch-expanded/traces/heyak-s2.json", 20),
    ("heyak-s2-attack-frames.json", "s2"): ("out/attack-cycle/batch-expanded/traces/heyak-s2.json", 20),
    ("heyak-s2-wave-frames.json", "normal"): ("out/attack-cycle/batch-expanded/traces/heyak-s2.json", 30),
    ("heyak-s2-wave-frames.json", "s2"): ("out/attack-cycle/batch-expanded/traces/heyak-s2.json", 30),
    ("morphs-attack-frames.json", "normal"): ("out/attack-cycle/morphs-s3.json", 20),
    ("morphs-attack-frames.json", "s3"): ("out/attack-cycle/morphs-s3.json", 20),
    ("angel2-timing.json", "s1"): ("out/attack-cycle/regenerated/angel2-s1.json", 20),
    ("angel2-timing.json", "s3"): ("out/attack-cycle/regenerated/angel2-s3.json", 20),
    ("angel2-wave-timing.json", "s1"): ("out/attack-cycle/regenerated/angel2-s1.json", 30),
    ("angel2-wave-timing.json", "s3"): ("out/attack-cycle/regenerated/angel2-s3.json", 30),
}
SPECIALS = ("demetr-s1-timing.json", "blkkgt-s1-timing.json", "judge-s1-timing.json")
MIN_ASPD, MAX_ASPD = 20, 600


def starts_of(deltas, scale):
    starts = []
    micro = 0
    for delta in deltas:
        micro += delta
        starts.append(micro / scale)
    return starts


def lookup(starts, rows, aspd):
    index = bisect.bisect_right(starts, aspd) - 1
    return None if index < 0 else rows[index]


def load_cadence():
    document = json.loads((DATA / "attack-cadence.json").read_text(encoding="utf-8"))
    tables = []
    for table in document["tables"]:
        tables.append((starts_of(table["starts"], document["aspdScale"]), table["frames"]))
    operators = {}
    for char, slots in document["operators"].items():
        for slot, form in slots.items():
            operators[(char, int(slot))] = form
    return document, operators, tables


def check_group_clock(client, directory, combo, rows, problems):
    """Compare the full curve to a separate timer over the child's finish frames."""
    slug = Path(combo["framesFile"]).stem
    trace = json.loads((directory / "traces" / f"{slug}.json").read_text(encoding="utf-8-sig"))
    plan = attack_replay.build_plan(trace, client, object_override=combo["object"],
                                    facing=combo.get("facing"), base_q32=combo["baseQ32"])
    if plan["group"] != combo["cooldownGroup"]:
        problems.append(f"{slug}: wrong cooldown owner")
        return
    # Force the direct leaf's reset policy. Only the finish offset is shared.
    plan["limits"] = attack_replay.probe_limits(plan["probe"])
    step = plan["step"]
    for row in rows:
        speed = float(row["aspd"])
        finish = attack_replay.cycle_at(plan, speed)["finish"]
        cooldown = attack_replay.timing_at(plan, speed).cooldown
        ready = (cooldown - plan["limits"][1] + step - 1) // step
        expected = max(3, finish if ready <= finish else ready + 1)
        if int(row["frames"]) != expected:
            problems.append(f"{slug}: parent timer at {speed} expected {expected}")
            break


def check_cadence(document, operators, tables, problems, client):
    checked = 0
    syracuse = 0
    for directory in BATCHES:
        path = ROOT / directory / "manifest.json"
        if not path.exists():
            continue
        manifest = json.loads(path.read_text(encoding="utf-8-sig"))
        for combo in manifest["combos"]:
            if combo["status"] != "ok":
                continue
            form = operators.get((combo["char"], combo["skill"]))
            if not form or not form[2]:
                continue
            if len(form) > 3 and form[3] != combo["object"]:
                # A selector sibling can share whole-ASPD frames but diverge at a fractional
                # boundary; only the exported node is the production source.
                continue
            base, table_index = form[0], form[1]
            starts, frames = tables[table_index]
            with Path(combo["framesFile"]).open(encoding="utf-8-sig", newline="") as stream:
                rows = list(csv.DictReader(stream))
            if combo.get("cooldownGroup"):
                check_group_clock(client, path.parent, combo, rows, problems)
            if len(form) > 5:
                document_bp = json.loads(Path(combo["breakpointsFile"]).read_text(encoding="utf-8"))
                alternate = document_bp["alternateRuns"]
                scale = document["aspdScale"]
                micros = quantize_micros([r["aspd"] for r in alternate], scale)
                expected_table = ([m / scale for m in micros], [r["frames"] for r in alternate])
                if (tables[form[5]] != expected_table
                        or form[6] != (combo["cooldownGroup"]["field"] == "_combat")):
                    problems.append(f"alternate {combo['char']}:{combo['skill']}")
            by_aspd = {}
            for row in rows:
                aspd = float(row["aspd"])
                assert abs(aspd - round(aspd, 1)) < 1e-9
                expected = int(row["frames"])
                by_aspd[aspd] = expected
                value = lookup(starts, frames, aspd)
                if value != expected:
                    problems.append(f"cadence {combo['char']}:{combo['skill']} at {aspd}: {value} != {expected}")
                    break
                checked += 1
            for step in range(626):
                aspd = 100 + 0.8 * step
                if aspd > MAX_ASPD:
                    break
                key = round(aspd, 1)
                value = lookup(starts, frames, key)
                if value != by_aspd.get(key):
                    problems.append(f"syracuse {combo['char']}:{combo['skill']} at {key}")
                    break
                syracuse += 1
    return checked, syracuse


def install_frozen_index(path):
    old = json.loads(Path(path).read_text(encoding="utf-8"))
    client_index.load_index = lambda client: old


def check_profiles(client, problems):
    checked = 0
    dense_dir = ROOT / "out/attack-cycle/profiles"
    for name in PROFILES:
        document = json.loads((DATA / name).read_text(encoding="utf-8"))
        for form_name, form in document["forms"].items():
            trace_path, fps = PROFILE_PLANS[(name, form_name)]
            trace = json.loads((ROOT / trace_path).read_text(encoding="utf-8-sig"))
            starts = starts_of(form["starts"], document["aspdScale"])
            rows = form["uniqueRows"]
            source_name = PROFILE_DENSE[(name, form_name)]
            dense = json.loads((dense_dir / source_name).read_text(encoding="utf-8"))["forms"][form_name]["rows"]
            for index, row in enumerate(dense):
                stored = lookup(starts, rows, MIN_ASPD + index / 10)
                if stored != [row[0], row[1], row[4], row[5]]:
                    problems.append(f"profile {name}:{form_name} at {MIN_ASPD + index / 10}")
                    break
                checked += 1
            plan = attack_replay.build_plan(trace, client, fps=fps, object_override=form["component"],
                                            base_interval=form["baseInterval"])
            if plan["group"] and form["finishResetTolerance"] is not None:
                problems.append(f"profile {name}:{form_name} unexpectedly resets the group timer")
            for step in range(20001):
                aspd = MIN_ASPD + step * 0.002
                row = attack_replay.row_at(plan, aspd)
                stored = lookup(starts, rows, aspd)
                if stored != [row[0], row[1], list(row[2]), row[3]]:
                    problems.append(f"profile {name}:{form_name} automaton at {aspd}")
                    break
                checked += 1
    return checked


def check_specials(problems):
    checked = 0
    for name in SPECIALS:
        document = json.loads((DATA / name).read_text(encoding="utf-8"))
        starts = starts_of(document["starts"], document["aspdScale"])
        rows = document["uniqueRows"]
        with (ROOT / "out/attack-cycle/specials" / f"{Path(name).stem.replace('-timing', '')}-10.csv").open(
                encoding="utf-8-sig", newline="") as stream:
            lines = list(csv.reader(stream))[1:]
        for line in lines:
            aspd = float(line[0])
            stored = lookup(starts, rows, aspd)
            if stored != [int(part) for part in line[1:]]:
                problems.append(f"special {name} at {aspd}")
                break
            checked += 1
    return checked


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--client-root", type=Path, required=True)
    parser.add_argument("--frozen-index", type=Path,
                        default=ROOT / "_scratch/client-index/050137925e2c636f.json")
    args = parser.parse_args()
    if args.frozen_index.exists():
        install_frozen_index(args.frozen_index)
    client = args.client_root.resolve(strict=True)
    problems = []
    document, operators, tables = load_cadence()
    cadence, syracuse = check_cadence(document, operators, tables, problems, client)
    profiles = check_profiles(client, problems)
    specials = check_specials(problems)
    print(f"cadence lookup points: {cadence}, syracuse: {syracuse}")
    print(f"profile lookup points: {profiles}")
    print(f"special lookup points: {specials}")
    if problems:
        for problem in problems[:20]:
            print("FAIL", problem)
        raise SystemExit(f"{len(problems)} problem(s)")
    print("imported quantized tables verified")


if __name__ == "__main__":
    main()
