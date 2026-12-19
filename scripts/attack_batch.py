"""Batch export of attack-frame tables (20-600 ASPD in 0.1 steps) for a roster.

For each operator and each of normal attack + S1..S3:
  1. reduced trace (`--no-native`) -> prefab components, timing routes, baked events
  2. classify: single-event or opt-in per-hit attacks without independent sources
  3. replay 20.0-600.0 ASPD and write `frames.csv` plus exact ASPD breakpoints

Outputs (default out/attack-cycle/batch):
    frames/<slug>.csv        aspd,frames per exported combo (5,801 rows)
    breakpoints/<slug>.json  exact ASPD breakpoints (runtime lookup source)
    events/<slug>.csv        segment and finish frames for per-hit attacks
    frames-all.csv           wide table: 100-600 integer ASPD rows, combo columns
    manifest.json            status/reason/branch per combo
    batch-summary.csv        one row per combo
    traces/<slug>.json       cached reduced trace

    python -X utf8 scripts/attack_batch.py --client-root "<client>" --jobs 4
"""

import argparse
import csv
import json
import subprocess
import sys
import time
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
import attack_replay  # noqa: E402

DEFAULT_TABLES = ROOT / "_scratch/client-preload-2026-12-02/live/decoded"
DEFAULT_ROSTER = ROOT / "data/roster/operators.txt"
# Tables cover the engine's ASPD clamp so low-ASPD debuffs stay on the exact table.
MIN_ASPD = 20
MAX_ASPD = 600
ASPD_SCALE = 10
ASPD_STEP = 1.0 / ASPD_SCALE
STEP10 = ASPD_SCALE


def fmt_aspd(value):
    return format(float(value), ".10g")
# Check both the ranged attack and the combat selector for this normal form.
NORMAL_MODE_VARIANTS = {"char_4082_qiubai": {"Attack", "Combat_A", "Combat_B"}}
# These forms use all the attack variants in the given mode, in trace order.
VERIFIED_MODES = {
    ("char_180_amgoat", 3): 1, ("char_4179_monstr", 3): 4,
    ("char_4098_vvana", 2): 2,
    ("char_618_acrbot", 0): 0, ("char_618_acrbot", 1): 0,
    ("char_1040_blaze2", 3): 3,
    **{(char, 0): 0 for char in ("char_4182_oblvns", "char_1045_svash2", "char_4244_tocka", "char_1035_wisdel")},
    **{("char_1038_whitw2", slot): slot for slot in range(4)},
}

# These skill modes apply the decoded base_attack_time as a seconds offset.
ADDITIVE_INTERVAL_FORMS = {
    ("char_4064_mlynar", 2), ("char_4179_monstr", 3), ("char_618_acrbot", 1),
    ("char_437_mizuki", 2), ("char_1040_blaze2", 2), ("char_4055_bgsnow", 3),
    ("char_180_amgoat", 3), ("char_4027_heyak", 3), ("char_4098_vvana", 3),
    ("char_1040_blaze2", 3),
}

# 艾雅法拉 S3 用 Skill_Loop（无 OnAttack）。400-428 施法在第 2 帧结束后
# 剩余 0.0168-0.025s，高于半帧清零线，下一帧状态机才起手，因此是 4 帧。
REFERENCE_FRAMES = {
    ("char_180_amgoat", 3): {400: 4, 600: 3},
    # Normal attack uses the real Attack clip. 493/506/582 match the validated
    # morphs S3 half-frame boundaries; 426/437 come from the same rounding rule.
    ("char_180_amgoat", 0): {427: 9, 437: 7, 493: 8, 506: 6, 582: 7},
}


def slug_for(char, skill):
    short = char.split("_", 2)[-1] if char.count("_") >= 2 else char
    return f"{short}-s{skill}"


def load_characters(tables):
    path = Path(tables) / "character_table.json"
    document = json.loads(path.read_text(encoding="utf-8-sig"))
    characters = document.get("characters", document) if isinstance(document, dict) else document
    entries = characters.items() if isinstance(characters, dict) else \
        ((entry.get("key"), entry.get("value")) for entry in characters if isinstance(entry, dict))
    result = {}
    for key, value in entries:
        if isinstance(value, dict) and key:
            result[key] = value
    return result


def roster_ids(names, characters):
    by_name = {}
    for key, value in characters.items():
        for label in (value.get("name"), value.get("appellation")):
            if label:
                by_name.setdefault(label.strip(), key)
    ids, unresolved = [], []
    for raw in names:
        name = raw.strip().strip("\ufeff")
        if not name or name.startswith("#"):
            continue
        key = by_name.get(name)
        if key is None:
            stripped = name.strip("“”\"' ")
            key = by_name.get(stripped)
        (ids if key else unresolved).append(key or name)
    return ids, unresolved


SUMMON_TOKENS = ("Funnel", "Summon", "Spawn")


def independent_source(trace):
    """Flag funnels/summons. Generic wrappers (ActiveAbilityWrapper) and targeting
    validators (TokenOrHostTargetValidator) are not independent attack sources."""
    operator = trace["operators"][0]
    objects = operator.get("objects") or {}
    for object_id, record in objects.items():
        script = (record.get("script") or {}).get("type") or ""
        if any(token in script for token in SUMMON_TOKENS):
            return f"{script} @ {object_id}"
    for object_id, record in objects.items():
        bundle = object_id.split("/")[0]
        for pointer in (record.get("tree") or {}).get("_extraAbilities") or []:
            sub_record = objects.get(f"{bundle}/{pointer.get('m_PathID')}")
            if sub_record is None:
                continue
            script = (sub_record.get("script") or {}).get("type") or ""
            if any(token in script for token in SUMMON_TOKENS):
                return f"{script} @ {object_id}"
    return None


def selector_siblings(operator, object_id):
    for mode in operator.get("modes") or []:
        for attack in mode.get("attacks") or []:
            children = attack.get("subAbilities") or []
            if any(child["object"] == object_id for child in children):
                yield from (child["object"] for child in children if child["object"] != object_id)


def frame_signature(rows, cadence_only=False):
    if cadence_only:
        return [row["attack_interval_frames"] for row in rows]
    return [(row["attack_interval_frames"], row["event_consume_frames"], row["cast_end_frame"],
             row["reset_at_cast_end"]) for row in rows]


def is_host_attack(operator, object_id, skill):
    return any(attack["field"] == "_attack" and attack["object"] == object_id
               for mode in operator["modes"] if bool(mode["modeIndex"]) == bool(skill)
               for attack in mode.get("attacks", []))


def run_combo(job):
    char = job["char"]
    skill = job["skill"]
    rank = job["rank"]
    client = Path(job["client"])
    tables = Path(job["tables"]) if job["tables"] else None
    slug = slug_for(char, skill)
    trace_path = Path(job["traces"]) / f"{slug}.json"
    if job["force"] or not trace_path.exists():
        command = [sys.executable, "-X", "utf8", str(ROOT / "scripts/trace_attack_cycle.py"),
                   char, "--skill", str(skill), "--rank", str(rank),
                   "--client-root", str(client), "--no-native", "--out", str(trace_path)]
        if tables:
            command += ["--tables", str(tables)]
        completed = subprocess.run(command, capture_output=True, text=True, cwd=ROOT)
        if completed.returncode != 0:
            tail = (completed.stderr or completed.stdout).strip().splitlines()
            return {"char": char, "skill": skill, "status": "trace_error",
                    "reason": tail[-1] if tail else "trace failed"}
    trace = json.loads(trace_path.read_text(encoding="utf-8"))
    operator = trace["operators"][0]
    base = {"char": char, "skill": skill, "name": job.get("name", char)}
    form = (char, skill)
    if form == ("char_291_aglina", 2):
        return {**base, "status": "skipped", "reason": "S2 uses a separate prefab and 0.15 interval multiplier"}
    mode_index = VERIFIED_MODES.get(form)
    variants = [leaf["object"] for mode in operator["modes"] if mode["modeIndex"] == mode_index
                for attack in mode["attacks"] for leaf in (attack.get("subAbilities") or [attack])]
    if mode_index is not None and not variants:
        return {**base, "status": "skipped", "reason": f"no attacks in mode {mode_index}"}
    override = job.get("object_override") or (variants[0] if variants else None)
    try:
        object_id, record, anim = attack_replay.resolve_ability(trace, override)
        group = attack_replay.attack_group(operator, object_id)
    except attack_replay.UnsupportedBranch as exc:
        return {**base, "status": "skipped", "reason": str(exc)}
    source = independent_source(trace)
    # These mode entries fire the owner's projectile. The autonomous sources are timed separately.
    host_only = (
        (char == "char_1038_whitw2" or form == ("char_4152_morphs", 2)) and is_host_attack(operator, object_id, skill)
        or (form in {("char_4054_malist", 0), ("char_4054_malist", 1)} and is_host_attack(operator, object_id, 0))
        or (form == ("char_4054_malist", 2) and object_id.endswith("/-7100181449093169718"))
    )
    if source and not host_only:
        return {**base, "status": "skipped", "reason": f"independent_source: {source}"}
    skill_modes = [mode for mode in operator.get("modes") or [] if mode["modeIndex"] != 0]
    if skill and skill_modes and not any(mode.get("attacks") for mode in skill_modes):
        return {**base, "status": "skipped", "reason": "skill modes have no regular attack component"}
    try:
        kind, _, _, evidence = attack_replay.resolve_branch(
            trace, client, record, anim, job.get("skin", "defaultskin"), job.get("facing"))
    except attack_replay.UnsupportedBranch as exc:
        return {**base, "status": "skipped", "reason": str(exc)}
    per_hit = kind in ("per_hit_animation_event", "fixed_timed_volley", "mixed_timed_volley")
    if kind not in ("single_event", "no_event", "fixed_wait", "timer_attack", "timeout_attack") and not (job.get("include_per_hit") and per_hit):
        return {**base, "status": "skipped", "reason": f"branch: {kind}", "branch": kind}
    interval_delta = 0
    if (char, skill) in ADDITIVE_INTERVAL_FORMS:
        blackboard = operator["skills"][0]["blackboard"]
        interval_delta = next(entry["value"] for entry in blackboard if entry["key"] == "base_attack_time")
    run_options = {"facing": job.get("facing"), "skin": job.get("skin", "defaultskin"),
                   "base_interval": operator["characterBaseAttackSeconds"] + interval_delta}
    # The client stores the character base and the blackboard offset as float32 and
    # adds them in FP; FP.FromFloat(1.6f)+FP.FromFloat(-1.3f) != FP.FromDouble(0.3).
    base_q32 = attack_replay.q32_from_float(operator["characterBaseAttackSeconds"])
    if interval_delta:
        base_q32 += attack_replay.q32_from_float(interval_delta)
    variants = set(variants) | set(selector_siblings(operator, object_id))
    # A direct attack and a group can use different clocks in the same mode.
    alternate = None
    if group:
        opposite = "_attack" if group["field"] == "_combat" else "_combat"
        alternate = next((attack["object"] for mode in operator["modes"] if mode["modeIndex"] == group["mode"]
                          for attack in mode["attacks"] if attack["field"] == opposite), None)
    if skill == 0 and char in NORMAL_MODE_VARIANTS:
        normal_attacks = [entry for mode in operator["modes"] if mode["modeIndex"] == 0
                          for attack in mode["attacks"] for entry in (attack.get("subAbilities") or [attack])]
        animation_keys = {entry["animationKeys"].get("_animKey") for entry in normal_attacks}
        if animation_keys != NORMAL_MODE_VARIANTS[char]:
            return {**base, "status": "skipped", "reason": "normal attack variants differ from the verified inputs"}
        variants.update(entry["object"] for entry in normal_attacks if entry["object"] != alternate)
    siblings = sorted(variants - {object_id, alternate})
    # The probabilistic double strike has different hit offsets but shares the next start.
    cadence_only = form == ("char_4098_vvana", 2)
    try:
        rows, summary = attack_replay.replay_trace(trace, client, (MIN_ASPD, MAX_ASPD + ASPD_STEP),
                                                   object_override=override, aspd_step=ASPD_STEP,
                                                   light=not per_hit, breakpoints=True,
                                                   base_q32=base_q32, **run_options)
        if alternate:
            _, alternate_summary = attack_replay.replay_trace(
                trace, client, (MIN_ASPD, MAX_ASPD + ASPD_STEP), object_override=alternate,
                aspd_step=ASPD_STEP, light=True, breakpoints=True, base_q32=base_q32, **run_options)
        if siblings:
            integer_rows = [row for row in rows if isinstance(row["total_aspd"], int)]
            signature = frame_signature(integer_rows, cadence_only)
            for sibling in siblings:
                alternative, _ = attack_replay.replay_trace(
                    trace, client, (MIN_ASPD, MAX_ASPD + ASPD_STEP), object_override=sibling,
                    aspd_step=1.0, base_q32=base_q32, **run_options)
                if frame_signature(alternative, cadence_only) != signature:
                    raise attack_replay.UnsupportedBranch("selector attack variants use different frame schedules")
    except attack_replay.UnsupportedBranch as exc:
        return {**base, "status": "skipped", "reason": str(exc)}
    except Exception as exc:  # noqa: BLE001 - report and continue
        return {**base, "status": "replay_error", "reason": f"{type(exc).__name__}: {exc}"}
    frames = [row["attack_interval_frames"] for row in rows]
    baked = summary.get("baked") if isinstance(summary.get("baked"), dict) else {}
    target = Path(job["frames"]) / f"{slug}.csv"
    target.parent.mkdir(parents=True, exist_ok=True)
    with target.open("w", newline="", encoding="utf-8") as stream:
        writer = csv.writer(stream)
        writer.writerow(["aspd", "frames"])
        for row in rows:
            writer.writerow([fmt_aspd(row["total_aspd"]), row["attack_interval_frames"]])
    details = {}
    if summary["cooldownGroup"]:
        details["cooldownGroup"] = summary["cooldownGroup"]
    if host_only:
        details["hostOnly"] = True
    if interval_delta:
        details["baseIntervalAdjustment"] = interval_delta
    if siblings:
        details["verifiedSelectorVariants"] = len(siblings) + 1
        if cadence_only:
            details["selectorVerification"] = "cadence_only"
    if per_hit:
        event_file = target.parent.parent / "events" / target.name
        event_file.parent.mkdir(parents=True, exist_ok=True)
        with event_file.open("w", newline="", encoding="utf-8") as stream:
            writer = csv.writer(stream)
            writer.writerow(["aspd", "frames", "event_consume_frames", "cast_end_frame"])
            for row in rows:
                writer.writerow([fmt_aspd(row["total_aspd"]), row["attack_interval_frames"],
                                 row["event_consume_frames"], row["cast_end_frame"]])
        details["eventsFile"] = event_file.as_posix()
    if evidence.get("differingFaces"):
        details["facing"] = evidence["primaryFace"]
    by_aspd = {float(row["total_aspd"]): row["attack_interval_frames"] for row in rows}
    mismatches = [f"{aspd} ASPD: replay {by_aspd.get(float(aspd))}, reference {expected}"
                  for aspd, expected in REFERENCE_FRAMES.get(form, {}).items()
                  if by_aspd.get(float(aspd)) != expected]
    outcome = ({"status": "reference_conflict", "reason": "; ".join(mismatches)}
               if mismatches else {"status": "ok"})
    runs = summary.pop("breakpoints", None)
    if runs is not None:
        bp_dir = target.parent.parent / "breakpoints"
        bp_dir.mkdir(parents=True, exist_ok=True)
        bp_path = bp_dir / f"{slug}.json"
        bp_path.write_text(json.dumps({
            "char": char, "skill": skill, "branch": kind,
            "baseAttackSeconds": summary["baseAttackSeconds"], "animKey": summary["animKey"],
            "minimumAspd": MIN_ASPD, "maximumAspd": MAX_ASPD, "aspdScale": STEP10,
            "runs": runs, "cooldownGroup": summary["cooldownGroup"],
            **({"alternateRuns": alternate_summary["breakpoints"], "alternateObject": alternate} if alternate else {}),
        }, ensure_ascii=False, separators=(",", ":")) + "\n", encoding="utf-8")
        details["breakpointsFile"] = bp_path.as_posix()
    return {**base, **outcome, "branch": kind, "animKey": summary["animKey"],
            "rawAnimKey": summary["rawAnimKey"], "eventCount": summary["eventCount"],
            "clipSeconds": summary["clipSeconds"], "baseAttackSeconds": summary["baseAttackSeconds"],
            "baseQ32": base_q32,
            "baselineFrames": summary["baselineFrames"], "frames": frames,
            "framesFile": target.as_posix(), "object": object_id,
            "model": kind == "no_event",
            "faceConflict": bool(evidence.get("differingFaces")),
            "baked": summary["baked"].get("path") if isinstance(summary.get("baked"), dict) else None,
            **details}


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--client-root", type=Path, required=True)
    parser.add_argument("--tables", type=Path, default=DEFAULT_TABLES)
    parser.add_argument("--roster", type=Path, default=DEFAULT_ROSTER)
    parser.add_argument("--char", action="append", help="Limit to these character ids")
    parser.add_argument("--forms", help="Comma-separated character-id:skill pairs (0 = normal attack)")
    parser.add_argument("--only", help="Comma-separated roster names")
    parser.add_argument("--skills", default="0,1,2,3", help="Skill slots to export (0 = normal attack)")
    parser.add_argument("--rank", type=int, default=7)
    parser.add_argument("--jobs", type=int, default=4)
    parser.add_argument("--limit", type=int, help="Stop after N operators")
    parser.add_argument("--out", type=Path, default=ROOT / "out/attack-cycle/batch")
    parser.add_argument("--force", action="store_true", help="Re-run cached traces")
    parser.add_argument("--include-per-hit", action="store_true", help="Also export supported multi-segment attacks")
    parser.add_argument("--facing", choices=("Front", "Back"),
                        help="Use this facing when baked event frames differ")
    args = parser.parse_args()

    client = args.client_root.resolve(strict=True)
    tables = args.tables if (args.tables and (args.tables / "character_table.json").exists()) else None
    characters = load_characters(tables or DEFAULT_TABLES)

    forms = {}
    if args.forms:
        for pair in args.forms.split(","):
            char, sep, slot = pair.strip().partition(":")
            if not sep or char not in characters or slot not in {"0", "1", "2", "3"}:
                parser.error(f"invalid character-id:skill pair: {pair!r}")
            forms.setdefault(char, set()).add(int(slot))
        ids = list(forms)
    elif args.char:
        ids = args.char
    else:
        if args.only:
            names = [part for part in args.only.split(",")]
        else:
            names = args.roster.read_text(encoding="utf-8-sig").splitlines()
        ids, unresolved = roster_ids(names, characters)
        if unresolved:
            print(f"unresolved roster names: {unresolved}")

    slots = [int(part) for part in args.skills.split(",") if part.strip() != ""]
    jobs = []
    for char in ids[:args.limit]:
        value = characters.get(char) or {}
        skills = value.get("skills") or []
        for skill in sorted(forms[char]) if forms else slots:
            if skill > len(skills):
                continue
            jobs.append({"char": char, "skill": skill, "rank": args.rank, "client": str(client),
                         "tables": str(tables) if tables else None,
                         "traces": str(args.out / "traces"), "frames": str(args.out / "frames"),
                         "force": args.force, "name": value.get("name") or char,
                         "include_per_hit": args.include_per_hit, "facing": args.facing})

    print(f"{len(ids)} operators, {len(jobs)} combos, jobs={args.jobs}")
    attack_replay.compile_core()  # compile once before forking workers
    started = time.time()
    results = []
    if args.jobs > 1:
        with ProcessPoolExecutor(max_workers=args.jobs) as pool:
            for number, result in enumerate(pool.map(run_combo, jobs), 1):
                results.append(result)
                print(f"[{number}/{len(jobs)}] {result.get('name')} S{result['skill']} "
                      f"{result['status']} {result.get('reason','')}", flush=True)
    else:
        for number, job in enumerate(jobs, 1):
            result = run_combo(job)
            results.append(result)
            print(f"[{number}/{len(jobs)}] {result.get('name')} S{result['skill']} "
                  f"{result['status']} {result.get('reason','')}", flush=True)

    count = write_results(args.out, client, results)
    elapsed = time.time() - started
    print(f"exported {count}/{len(results)} combos in {elapsed/60:.1f} min -> "
          f"{args.out / 'frames-all.csv'}")


def write_results(out, client, results):
    if not results:
        return 0
    ok = [result for result in results if result["status"] == "ok"]
    out.mkdir(parents=True, exist_ok=True)
    columns = []
    for result in ok:
        label = f"{result['name']} {'普攻' if result['skill'] == 0 else 'S' + str(result['skill'])}"
        if label in columns:
            label = f"{label} ({result['char']})"
        columns.append(label)
    with (out / "frames-all.csv").open("w", newline="", encoding="utf-8") as stream:
        writer = csv.writer(stream)
        writer.writerow(["aspd", *columns])
        for aspd in range(100, 601):
            index = (aspd - MIN_ASPD) * STEP10
            writer.writerow([aspd, *(result["frames"][index] for result in ok)])

    summary = [{key: value for key, value in result.items() if key != "frames"} for result in results]
    (out / "manifest.json").write_text(
        json.dumps({"generated": time.strftime("%Y-%m-%d %H:%M:%S"),
                    "client": str(client), "aspdScale": STEP10, "minimumAspd": MIN_ASPD,
                    "maximumAspd": MAX_ASPD, "combos": summary}, indent=2, ensure_ascii=False) + "\n",
        encoding="utf-8")
    with (out / "batch-summary.csv").open("w", newline="", encoding="utf-8") as stream:
        fields = []
        for result in summary:
            for key in result:
                if key not in fields:
                    fields.append(key)
        writer = csv.DictWriter(stream, fieldnames=fields)
        writer.writeheader()
        writer.writerows(summary)
    return len(ok)


if __name__ == "__main__":
    main()
