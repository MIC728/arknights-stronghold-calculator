/**
 * Fixed-point helpers matching Torappu's FP and BattleFormula on the 14016618
 * client.  FP.FromDouble/FromFloat truncate after scaling by 2^32; FP.Div rounds
 * to nearest.  Both were verified against the same GameAssembly.dll on every
 * profile row (tests/fixtures/attack-q32.bin).
 */
const ONE = 4294967296n;
const SCALE = 4294967296;

/** Q32 from a double attribute (FP.FromDouble truncates). */
export const q32FromDouble = (value: number): bigint => BigInt(Math.trunc(value * SCALE));

/** Q32 from a client float32 field (FP.FromFloat truncates). */
export const q32FromFloat = (value: number): bigint => BigInt(Math.trunc(Math.fround(value) * SCALE));

/** FP.Div: round(a / b) in Q32 (nearest; no tie occurs in the replayed tables). */
const roundDiv = (a: bigint, b: bigint): bigint => (a * ONE + b / 2n) / b;

/** BattleFormula::CalculateAttackInterval: aspd / 100, then base / divisor. */
export const intervalQ32 = (baseQ32: number, aspd: number): number => {
  const hundred = 100n * ONE;
  const divisor = roundDiv(q32FromDouble(aspd), hundred);
  return Number(roundDiv(BigInt(baseQ32), divisor));
};

/**
 * Animation duration Q32 from the cooldown and clip.
 *
 * Mirrors build_timing's float32 chain:
 *   scale = max(0.1f, f32(f32(cooldown) / clip)), clamped by _maxAnimScale,
 *   duration = fromFloat(f32(scale * clip)).
 */
export const durationQ32 = (
  cooldown: number,
  clipSeconds: number | null,
  maxAnimScale: number | null,
  affectedBySlowDown: boolean,
): number => {
  if (clipSeconds == null) return cooldown;
  const cooldownSeconds = Math.fround(cooldown / SCALE);
  let scale = Math.max(Math.fround(0.1), Math.fround(cooldownSeconds / clipSeconds));
  if (maxAnimScale != null && maxAnimScale >= 0) {
    const limit = affectedBySlowDown ? Math.min(2.5, maxAnimScale) : maxAnimScale;
    scale = Math.min(scale, Math.fround(limit));
  }
  return Math.floor(Math.fround(scale * clipSeconds) * SCALE);
};
