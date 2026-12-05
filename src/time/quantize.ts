import type { RoundingMode } from '../domain/scenario.ts';

/** 浮点安全：34.0000001 帧不应该被 ceil 成 35 */
const EPS = 1e-9;

export const MIN_ATTACK_FRAMES = 3;

/** Clamp the attack cycle before snapping it to the current phase's frame grid. */
export const clampAttackInterval = (seconds: number, tickRate: number): number =>
  Math.max(seconds, MIN_ATTACK_FRAMES / tickRate);

/** 就近取整：四舍六入五成双（.NET MidpointRounding.ToEven）。属性加成后使用。 */
export const roundHalfToEven = (x: number): number => {
  const f = Math.floor(x);
  const d = x - f;
  if (d > 0.5) return f + 1;
  if (d < 0.5) return f;
  return f % 2 === 0 ? f : f + 1;
};

export const applyRounding = (x: number, mode: RoundingMode): number => {
  const v = x - EPS;
  if (mode === 'ceil') return Math.ceil(v);
  if (mode === 'floor') return Math.floor(x + EPS);
  return Math.round(x);
};

/**
 * 把持续时长（秒）量化到帧网格。
 * 游戏内攻击间隔以整数帧存储，因此这一步直接决定 DPS。
 */
export const snapIntervalSeconds = (
  seconds: number,
  tickRate: number,
  mode: RoundingMode,
): number => {
  if (!(seconds > 0)) return 1 / tickRate;
  const frames = Math.max(1, applyRounding(seconds * tickRate, mode));
  return frames / tickRate;
};

/** 把绝对时刻对齐到帧网格 */
export const snapTimeSeconds = (t: number, tickRate: number): number =>
  Math.round(t * tickRate) / tickRate;
