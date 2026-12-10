"""Exact breakpoints of a piecewise-constant ASPD -> value function.

The replay automaton only reacts at fixed frame/tolerance boundaries, so the
frame tuple is constant between two real ASPD values and jumps at a finite set
of thresholds.  Storing those thresholds keeps the table exact for any
fractional ASPD (100.8, 105.60000000000001, ...) instead of snapping to a grid.

The scan never uses a fixed step: at low ASPD the cooldown slope
``base * 100 / aspd**2`` is large, so a 0.05 step can skip an ``A -> B -> A``
pulse narrower than the reset tolerance.  The step is tied to that slope and
the tolerance (default tolerance / 8 per step).
"""

import math
from decimal import Decimal, ROUND_CEILING


def quantize_micros(starts, scale=10**6):
    """Smallest micro-unit >= each start, using the shortest decimal repr.

    ``Decimal(str(x))`` avoids the ``100.2 * 1e6 = 100200000.00000001`` tail
    that would turn a decimal breakpoint into 100200001.  For the current
    breakpoint set this changes nothing (0 of 8,991 starts), but it keeps a
    future decimal boundary exact.
    """
    micros = [int((Decimal(str(start)) * scale).to_integral_value(rounding=ROUND_CEILING))
              for start in starts]
    for previous, current in zip(micros, micros[1:]):
        if current <= previous:
            raise ValueError("quantized breakpoints collide")
    return micros


def delta_encode(micros):
    return [micros[0], *[b - a for a, b in zip(micros, micros[1:])]]


def adaptive_step(aspd, tolerance, base, minimum=1e-4, maximum=0.1):
    """Largest ASPD step whose cooldown change stays below tolerance / 8."""
    slope = base * 100.0 / (aspd * aspd)
    return max(minimum, min(maximum, tolerance / (8.0 * slope)))


def find_runs(value_at, low, high, step_at):
    """Return ``[(start, value), ...]`` covering ``[low, high]``.

    ``value_at`` must be deterministic and piecewise constant.  ``step_at``
    bounds how wide a scan cell may be; each cell is inspected for zero, one or
    two transitions, and the exact float threshold is located by bisection.
    """
    memo = {}

    def value(x):
        if x not in memo:
            memo[x] = value_at(x)
        return memo[x]

    def first_change(a, b, va):
        left, right = a, b
        while True:
            middle = left + (right - left) / 2.0
            if not left < middle < right:
                return right
            if value(middle) == va:
                left = middle
            else:
                right = middle

    runs = [(low, value(low))]

    def cell(a, b):
        va, vb = value(a), value(b)
        if va != vb:
            start = first_change(a, b, va)
            vt = value(start)
            if vt != runs[-1][1]:
                runs.append((start, vt))
            if vt != vb:
                cell(start, b)
            return
        # Equal endpoints: probe for a thin pulse the step could hide.
        middle = a + (b - a) / 2.0
        if not a < middle < b:
            return
        vm = value(middle)
        if vm == va:
            return
        cell(a, middle)
        cell(middle, b)

    a = low
    while a < high:
        b = min(high, a + step_at(a))
        if b <= a:
            b = high
        cell(a, b)
        a = b
    return runs


def verify_runs(value_at, runs, low, high):
    """Raise when a stored run does not start exactly at its first matching ASPD."""
    if not runs or runs[0][0] != low:
        raise ValueError(f"breakpoints do not start at {low!r}")
    for index, (start, value) in enumerate(runs):
        if value_at(start) != value:
            raise ValueError(f"breakpoint {start!r} does not produce {value!r}")
        if index:
            previous = math.nextafter(start, -math.inf)
            if previous >= runs[index - 1][0] and value_at(previous) != runs[index - 1][1]:
                raise ValueError(f"breakpoint {start!r} is not the first matching ASPD")
    if value_at(high) != runs[-1][1]:
        raise ValueError(f"last breakpoint does not cover {high!r}")


def lookup(runs, aspd):
    """Binary-search the run covering ``aspd`` (first run starts at the table minimum)."""
    low, high = 0, len(runs) - 1
    while low < high:
        middle = (low + high + 1) // 2
        if runs[middle][0] <= aspd:
            low = middle
        else:
            high = middle - 1
    return runs[low][1]
