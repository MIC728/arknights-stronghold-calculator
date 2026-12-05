"""Exercise the original cooldown timer when an attack period changes mid-cycle."""

import argparse
import ctypes as ct
import csv
import math
from pathlib import Path
import sys

from native_probe import FP_ONE, NativeProbe


def rows(probe, base, transitions, frames):
    def period(aspd):
        return probe.interval(probe.from_double(base, None), aspd * FP_ONE, None)

    step = probe.from_double(0.05, None)
    remaining = probe.at(0x523C50, ct.c_int64, ct.c_void_p, ct.c_void_p)
    changes = {
        "keep_progress": probe.at(0x1E4A810, None, ct.c_void_p, ct.c_int64, ct.c_void_p),
        "keep_elapsed": probe.at(0x1E4A740, None, ct.c_void_p, ct.c_int64, ct.c_void_p),
    }
    for old_aspd, new_aspd in transitions:
        old, new = period(old_aspd), period(new_aspd)
        for frame in frames:
            for strategy, change in changes.items():
                probe.reset_timer(probe.timer, old, True, None)
                for _ in range(frame):
                    probe.tick_timer(probe.timer, step, None)
                before = remaining(probe.timer, None)
                change(probe.timer, new, None)
                after = remaining(probe.timer, None)
                ready = frame
                for _ in range(max(0, new // step) + 3):
                    if probe.is_ready(probe.timer, None):
                        break
                    probe.tick_timer(probe.timer, step, None)
                    ready += 1
                else:
                    raise RuntimeError("Original timer did not reach readiness")
                yield (
                    old_aspd, new_aspd, frame, strategy, f"{before / FP_ONE:.6f}",
                    f"{after / FP_ONE:.6f}", ready,
                )


def locked_funnel_rows(probe, base):
    step = probe.from_double(0.05, None)
    next_period = probe.at(0x1E4A6F0, None, ct.c_void_p, ct.c_void_p)
    for aspd in range(100, 601):
        raw = probe.interval(probe.from_float(base, None), aspd * FP_ONE, None)
        probe.reset_timer(probe.timer, raw - step, False, None)
        if not probe.tick_timer(probe.timer, step, None):
            raise RuntimeError(f"Locked funnel did not hit on its first tick at {aspd} ASPD")
        next_period(probe.timer, None)
        for frames in range(1, max(1, raw // step) + 2):
            if probe.tick_timer(probe.timer, step, None):
                yield aspd, frames
                break
        else:
            raise RuntimeError(f"Locked funnel's cooldown did not expire at {aspd} ASPD")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--client-root", type=Path, required=True)
    parser.add_argument("--base-interval", type=float, default=1.6)
    parser.add_argument("--speeds", type=int, nargs=2, default=(100, 200))
    parser.add_argument("--change-frame", type=int, nargs="+", default=(4, 8, 12),
                        help="Number of 20 Hz timer updates completed before changing period")
    parser.add_argument("--locked-funnel", action="store_true", help="Export 100–600 ASPD periods for waitFirstPeriod=false")
    args = parser.parse_args()
    if not math.isfinite(args.base_interval) or args.base_interval <= 0 or min(args.change_frame) < 0 or min(args.speeds) < 1:
        parser.error("Expected positive base interval and speeds, and non-negative frames")
    speeds = tuple(args.speeds)
    probe = NativeProbe(args.client_root.resolve(strict=True))
    writer = csv.writer(sys.stdout, lineterminator="\n")
    if args.locked_funnel:
        writer.writerow(("aspd", "frames"))
        writer.writerows(locked_funnel_rows(probe, args.base_interval))
        return
    writer.writerow(("old_aspd", "new_aspd", "change_frame", "timer_strategy",
                     "remaining_before_s", "remaining_after_s", "timer_ready_frame"))
    writer.writerows(rows(probe, args.base_interval, (speeds, speeds[::-1]), args.change_frame))


if __name__ == "__main__":
    main()
