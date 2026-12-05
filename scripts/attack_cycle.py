"""One command: operator + skill -> trace -> replay -> intervals.csv + relative damage PNG.

    python -X utf8 scripts/attack_cycle.py char_4037_demetr --skill 1 \
        --client-root "D:/Program Files/Hypergryph Launcher/games/Arknights Game"

Outputs (default `out/attack-cycle/<operator>-s<skill>/`):
    <slug>.json                      trace (cached; --force to rebuild)
    intervals.csv                    per-ASPD replay table
    <slug>-relative-damage.png       relative damage vs ASPD
    summary.json                     branch, events, anchors, key rows

Batch:
    python -X utf8 scripts/attack_cycle.py --batch pairs.txt --client-root ...

Regression anchors come from `out/attack-cycle/regressions.json`; `--check` fails when
a listed anchor does not reproduce.
"""

import argparse
import csv
import json
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
import attack_replay  # noqa: E402
import plot_attack_cycle  # noqa: E402

REGISTRATIONS = ROOT / "out/attack-cycle/regressions.json"
DEFAULT_TABLES = ROOT / "_scratch/client-preload-2026-12-02/live/decoded"


def slug_for(operator, skill):
    # char_4037_demetr -> demetr-s1 (matches the existing out/attack-cycle naming)
    short = operator.split("_", 2)[-1] if operator.count("_") >= 2 else operator
    return f"{short}-s{skill}"


def default_tables():
    if (ROOT / "data/raw/character_table.json").exists():
        return None
    if (DEFAULT_TABLES / "character_table.json").exists():
        return DEFAULT_TABLES
    return None


def display_name(operator, tables):
    if not tables:
        return operator
    path = Path(tables) / "character_table.json"
    if not path.exists():
        return operator
    document = json.loads(path.read_text(encoding="utf-8-sig"))
    characters = document.get("characters", document) if isinstance(document, dict) else document
    entries = characters.items() if isinstance(characters, dict) else \
        ((entry.get("key"), entry.get("value")) for entry in characters if isinstance(entry, dict))
    for key, value in entries:
        if key == operator and isinstance(value, dict):
            return value.get("name") or operator
    return operator


def trace_path(out_dir, slug):
    return out_dir / f"{slug}.json"


def run_trace(operator, skill, rank, client, out, tables, force):
    target = trace_path(out, slug_for(operator, skill))
    if target.exists() and not force:
        return target
    out.mkdir(parents=True, exist_ok=True)
    command = [sys.executable, "-X", "utf8", str(ROOT / "scripts/trace_attack_cycle.py"),
               operator, "--skill", str(skill), "--rank", str(rank),
               "--client-root", str(client), "--out", str(target)]
    if tables:
        command += ["--tables", str(tables)]
    print("trace:", " ".join(command[2:]))
    subprocess.run(command, check=True, cwd=ROOT)
    return target


def registered(operator, skill):
    if not REGISTRATIONS.exists():
        return {}
    document = json.loads(REGISTRATIONS.read_text(encoding="utf-8"))
    entry = document.get(operator)
    if not entry or entry.get("skill") != skill:
        return {}
    return {str(key): int(value) for key, value in entry.get("anchors", {}).items()}


def run_one(operator, skill, rank, client, out_root, args, anchors=None):
    out = out_root / slug_for(operator, skill) if out_root else ROOT / "out/attack-cycle" / slug_for(operator, skill)
    trace_file = run_trace(operator, skill, rank, client, out, args.tables, args.force)
    trace = json.loads(trace_file.read_text(encoding="utf-8"))

    anchors = anchors if anchors is not None else registered(operator, skill)
    rows, summary = attack_replay.replay_trace(
        trace, client, attack_replay.parse_range(args.aspd), args.fps,
        args.object, args.skin, args.clip, anchors)
    attack_replay.write_csv(rows, out / "intervals.csv")
    with (out / "frames.csv").open("w", newline="", encoding="utf-8") as stream:
        writer = csv.writer(stream)
        writer.writerow(["aspd", "frames"])
        for row in rows:
            if 100 <= row["total_aspd"] <= 600:
                writer.writerow([row["total_aspd"], row["attack_interval_frames"]])

    key = [row for row in rows if row["total_aspd"] in (100, 200, 300, 400, 500, 581, 600)]
    name = display_name(operator, args.tables)
    skill_name = (trace["operators"][0].get("skills") or [{}])[0].get("name") or ""
    summary["displayName"] = name
    summary["skillName"] = skill_name
    summary["keyRows"] = key
    summary["outputs"] = {"trace": trace_file.as_posix(),
                          "csv": (out / "intervals.csv").as_posix()}
    if not args.no_plot:
        title = (f"{name} S{skill}" + (f"「{skill_name}」" if skill_name else "")
                 + f" 连续攻击间隔与相对伤害（首领轮 {args.fps} 逻辑帧/秒）")
        png = plot_attack_cycle.draw(
            out / "intervals.csv", out / f"{slug_for(operator, skill)}-relative-damage.png",
            baseline_aspd=summary["baselineAspd"], title=title)
        summary["outputs"]["png"] = png.as_posix()
    (out / "summary.json").write_text(json.dumps(summary, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    print(f"{name} S{skill}: {summary['branch']} [{summary['animKey']}] "
          f"events={summary['eventCount']} clip={summary['clipSeconds']:.6f}s "
          f"base={summary['baseAttackSeconds']}s")
    for row in key:
        print(f"  {row['total_aspd']:>3} ASPD -> {row['attack_interval_frames']:>3} frames "
              f"({row['relative_damage_percent']}%)")
    if summary["anchors"]:
        failed = {speed: item for speed, item in summary["anchors"].items() if not item["ok"]}
        print("  anchors:", "ok" if not failed else f"FAILED {failed}")
        if failed and args.check:
            raise SystemExit(f"anchor mismatch for {operator} S{skill}: {failed}")
    return summary


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("operator", nargs="?", help="Full character id, e.g. char_4037_demetr")
    parser.add_argument("--skill", type=int, choices=range(4), default=1)
    parser.add_argument("--rank", type=int, choices=range(1, 11), default=7)
    parser.add_argument("--client-root", type=Path, required=True)
    parser.add_argument("--tables", type=Path, default=None)
    parser.add_argument("--out-root", type=Path, help="Parent directory for per-skill outputs")
    parser.add_argument("--aspd", default="10:600")
    parser.add_argument("--fps", type=int, choices=(20, 30), default=20)
    parser.add_argument("--object", help="Override the attack ability object id")
    parser.add_argument("--skin", default="defaultskin")
    parser.add_argument("--clip", type=float, help="Override the clip duration in seconds")
    parser.add_argument("--anchor", default="", help="Operator-specific anchors, e.g. 100:32,581:6")
    parser.add_argument("--check", action="store_true", help="Fail when a regression anchor mismatches")
    parser.add_argument("--force", action="store_true", help="Re-run the trace even when cached")
    parser.add_argument("--no-plot", action="store_true")
    parser.add_argument("--batch", type=Path, help="File of operator[:skill[:rank]] lines")
    args = parser.parse_args()

    client = args.client_root.resolve(strict=True)
    if args.tables is None:
        args.tables = default_tables()

    if args.batch:
        entries = []
        for line in args.batch.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if not line or line.startswith("#"):
                continue
            parts = line.split(":")
            entries.append((parts[0], int(parts[1]) if len(parts) > 1 else 1,
                            int(parts[2]) if len(parts) > 2 else 7))
        results = []
        for operator, skill, rank in entries:
            try:
                summary = run_one(operator, skill, rank, client, args.out_root, args,
                                  attack_replay.parse_anchors(args.anchor) or None)
                results.append({"operator": operator, "skill": skill, "ok": True,
                                "branch": summary["branch"], "baselineFrames": summary["baselineFrames"]})
            except Exception as exc:  # noqa: BLE001 - batch keeps going and reports
                print(f"{operator} S{skill}: FAILED {type(exc).__name__}: {exc}")
                results.append({"operator": operator, "skill": skill, "ok": False,
                                "error": f"{type(exc).__name__}: {exc}"})
        target = (args.out_root or ROOT / "out/attack-cycle") / "batch-summary.csv"
        if not results:
            print("batch file had no operator lines")
            return
        with target.open("w", newline="", encoding="utf-8") as stream:
            writer = csv.DictWriter(stream, fieldnames=list(results[0]))
            writer.writeheader()
            writer.writerows(results)
        print(f"{sum(1 for item in results if item['ok'])}/{len(results)} ok -> {target}")
        return

    if not args.operator:
        parser.error("operator is required unless --batch is given")
    anchors = attack_replay.parse_anchors(args.anchor) or None
    run_one(args.operator, args.skill, args.rank, client, args.out_root, args, anchors)


if __name__ == "__main__":
    main()
