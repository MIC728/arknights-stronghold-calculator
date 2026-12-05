"""Plot relative damage (and interval) from an attack-cycle intervals CSV.

The replay writes `intervals.csv`; this script only reads it, so figure tweaks never
re-run the automaton.

    python -X utf8 scripts/plot_attack_cycle.py --csv out/attack-cycle/demetr-s1/intervals.csv \
        --out out/attack-cycle/demetr-s1/demetr-s1-relative-damage.png
"""

import argparse
import csv
from pathlib import Path


def load(path):
    with Path(path).open(encoding="utf-8") as stream:
        rows = list(csv.DictReader(stream))
    return [{key: (int(value) if key in ("total_aspd", "attack_interval_frames") else value)
             for key, value in row.items()} for row in rows]


def draw(csv_path, out_path, baseline_aspd=100, title=None, annotate=(100, 200, 300, 400, 500, 600),
         interval_panel=False):
    import matplotlib
    matplotlib.use("Agg")
    import matplotlib.pyplot as plt
    from matplotlib import font_manager

    for name in ("Microsoft YaHei", "SimHei", "Noto Sans CJK SC"):
        if any(font.name == name for font in font_manager.fontManager.ttflist):
            plt.rcParams["font.sans-serif"] = [name]
            break
    plt.rcParams["axes.unicode_minus"] = False

    rows = load(csv_path)
    baseline = next(row for row in rows if row["total_aspd"] == baseline_aspd)
    aspd = [row["total_aspd"] for row in rows]
    relative = [100 * baseline["attack_interval_frames"] / row["attack_interval_frames"] for row in rows]

    panels = 2 if interval_panel else 1
    fig, axes = plt.subplots(panels, 1, figsize=(13, 7.2 if not interval_panel else 10),
                             dpi=160, sharex=True, squeeze=False)
    ax = axes[0][0]
    ax.plot(aspd, relative, color="#c2410c", lw=1.6, label="相对伤害（%d 攻速 = 100%%）" % baseline_aspd)
    ax.plot(aspd, aspd, color="#64748b", lw=1.0, ls="--", label="理想线性（= 攻速%）")
    ax.axhline(100, color="#94a3b8", lw=0.8, ls=":")
    offsets = {100: (8, -22), 200: (8, -16), 300: (8, 12), 400: (8, -18), 500: (-10, 12), 600: (-10, 12)}
    last = max(aspd)
    for value in annotate:
        row = next((item for item in rows if item["total_aspd"] == value), None)
        if row is None:
            continue
        damage = 100 * baseline["attack_interval_frames"] / row["attack_interval_frames"]
        ax.scatter([value], [damage], s=26, color="#1d4ed8", zorder=5)
        offset = (-8, 12) if value == last else offsets.get(value, (6, 8))
        ax.annotate(f"{value} 攻速 · {row['attack_interval_frames']} 帧 · {damage:.1f}%",
                    (value, damage), textcoords="offset points", xytext=offset, fontsize=8,
                    color="#1e3a8a", ha="right" if value == last else "left")
    ax.set_xlim(0, max(aspd) + 45)
    ax.set_ylim(0, max(max(relative), max(aspd)) + 20)
    ax.set_ylabel("相对伤害百分比（%d 攻速为基准）" % baseline_aspd)
    ax.grid(True, color="#e2e8f0", lw=0.8)
    ax.legend(loc="upper left", fontsize=9, frameon=False)
    ax.set_title(title or f"连续攻击间隔与相对伤害（{baseline_aspd} 攻速基准）")

    if interval_panel:
        below = axes[1][0]
        below.step(aspd, [row["attack_interval_frames"] for row in rows], where="post",
                   color="#0f766e", lw=1.4)
        below.set_xlabel("总攻速")
        below.set_ylabel("连续攻击间隔（帧）")
        below.grid(True, color="#e2e8f0", lw=0.8)
    else:
        ax.set_xlabel("总攻速")

    fig.tight_layout()
    Path(out_path).parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(out_path)
    plt.close(fig)
    return out_path


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--csv", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--baseline", type=int, default=100)
    parser.add_argument("--title")
    parser.add_argument("--interval-panel", action="store_true", help="Add a second panel with the frame interval")
    args = parser.parse_args()
    print(draw(args.csv, args.out, args.baseline, args.title, interval_panel=args.interval_panel))


if __name__ == "__main__":
    main()
