import type { Hit } from '../domain/damage.ts';
import type { ScenarioProfile } from '../domain/scenario.ts';
import { phaseAt } from '../domain/scenario.ts';
import type { TargetModifierDraft } from '../domain/target.ts';
import { ALWAYS } from '../domain/target.ts';

export interface BurningMeter {
  buildup: number;
  readyAt: number;
}

export const burningMeter = (): BurningMeter => ({ buildup: 0, readyAt: 0 });

export interface BurningAccumulation {
  /** 本次累积触发了灼燃损伤爆发 */
  readonly fired: boolean;
  /** 触发时产出的爆发伤害（元素伤害，7000 点），供调用方决定归属 */
  readonly hit?: Hit;
}

/** 灼燃爆发阈值：普通/精英 1000，领袖 2000（PRTS ba.dt.burning2） */
const thresholdFor = (scenario: ScenarioProfile, t: number): number =>
  scenario.target.size === 'boss' ||
  (scenario.target.size === undefined && phaseAt(scenario, t).kind === 'boss') ? 2000 : 1000;

/** 灼燃损伤爆发：7000 元素伤害，法抗减 20 点，基础持续 10 秒。 */
const burningBurstHit = (t: number, modelId = 'equipment:burning'): Hit =>
  ({ t, atkScale: 0, flat: 7000, type: 'element', isAdditional: true, tags: ['env'], modelId });

export const burningBurstShred = (t: number, modelId = 'equipment:burning', end = t + 10): TargetModifierDraft =>
  ({ k: 'resShredFlat', v: 20, src: modelId, name: '灼燃', start: t, end, uptime: ALWAYS });

/**
 * 可指定爆发归属的累积入口。
 *
 * 干员自己造成的灼燃累积（如塔露拉天赋 11%）需要把爆发伤害记到该干员名下，
 * 否则 `byModel` 会把爆发算成装备伤害。
 */
export function accumulateBurningSource(
  meter: BurningMeter,
  t: number,
  buildup: number,
  scenario: ScenarioProfile,
  modelId = 'equipment:burning',
  speed = 1,
): BurningAccumulation {
  if (buildup <= 0 || t + 1e-8 < meter.readyAt) return { fired: false };
  meter.buildup += buildup;
  if (meter.buildup + 1e-8 < thresholdFor(scenario, t)) return { fired: false };

  meter.buildup = 0;
  meter.readyAt = t + 10 / speed;
  return { fired: true, hit: burningBurstHit(t, modelId) };
}
