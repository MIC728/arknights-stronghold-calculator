/**
 * Exact ASPD breakpoints shared by the cadence, profile and action tables.
 *
 * Starts are stored as `ceil(aspd * 1e6)` micro-units with the first value
 * absolute and the rest delta-encoded.  The decoded array is a Float64Array of
 * ASPD seconds, so lookup is a plain binary search on the real value.
 */
const startsCache = new WeakMap<object, Float64Array>();

export function aspdStarts(owner: object, deltas: readonly number[], scale: number): Float64Array {
  const cached = startsCache.get(owner);
  if (cached) return cached;
  const starts = new Float64Array(deltas.length);
  let micro = 0;
  for (let index = 0; index < deltas.length; index++) {
    micro += deltas[index]!;
    starts[index] = micro / scale;
  }
  startsCache.set(owner, starts);
  return starts;
}

/** Index of the last start <= aspd (-1 when below the table). */
export function aspdIndex(starts: Float64Array, aspd: number): number {
  let low = 0;
  let high = starts.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (starts[middle]! <= aspd) low = middle + 1;
    else high = middle;
  }
  return low - 1;
}

/** The client clamps ASPD in CalculateAttackInterval; mirror that for direct callers. */
export const clampAspd = (aspd: number, minimum: number, maximum: number): number =>
  Math.min(maximum, Math.max(minimum, aspd));
