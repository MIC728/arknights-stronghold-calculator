/**
 * Attack timing shared by the client model and the calculator.
 *
 * T_base is the base attack interval in seconds, including skill
 * base_attack_time modifiers. ASPD is the *total* attack-speed stat
 * (100 = the unmodified stat).
 */
import { clampAttackInterval, MIN_ATTACK_FRAMES } from '../time/quantize.ts';

export interface AttackTimingProfile {
  readonly base: number;
  /** Shortest attack-state period for this attack form, in seconds. */
  readonly minInterval?: number;
  readonly fps: 20 | 30;
}

export const attackInterval = (base: number, aspdTotal: number, minInterval = 0): number =>
  Math.max(minInterval, base * 100 / Math.max(1, aspdTotal));

export const attackFrames = (profile: AttackTimingProfile, aspdTotal: number): number => {
  const seconds = attackInterval(profile.base, aspdTotal, profile.minInterval ?? 0);
  return Math.ceil(clampAttackInterval(seconds, profile.fps) * profile.fps - 1e-9);
};

/** Total ASPD needed to reach `frames`; null below either minimum. */
export const aspdBreakpoint = (
  base: number, minInterval: number, frames: number, fps: 20 | 30,
): number | null => {
  const seconds = frames / fps;
  if (frames < MIN_ATTACK_FRAMES || seconds < minInterval - 1e-12) return null;
  return base * 100 / seconds;
};
