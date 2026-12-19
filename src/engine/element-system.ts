import type { Element, ElementBurst } from '../attack/builtin/operators/types.ts';
import type { Hit } from '../domain/damage.ts';
import type { ScenarioProfile } from '../domain/scenario.ts';
import { phaseAt } from '../domain/scenario.ts';
import type { BurningMeter } from './burning.ts';
import { accumulateBurningSource } from './burning.ts';

/** yan_power 的 RandomSetter 整数区间 [1, 6)，按客户端元素编号排列。 */
const yanElements: readonly ElementBurst[] = ['nervous', 'erosion', 'burning2', 'necrosis', 'anger'];
export const yanElement = (u: number): ElementBurst => yanElements[Math.floor(u * yanElements.length)]!;

export interface ElementState<TOwner> {
  value: number;
  end: number;
  next: number;
  owner?: TOwner;
  tick?: number;
  interval?: number;
}

export interface ElementEnemyState<TOwner> {
  readonly element: Record<Element, ElementState<TOwner>>;
  readonly burning: BurningMeter;
  erosionShred: number;
}

export function createElementState<TOwner>(): Record<Element, ElementState<TOwner>> {
  return {
    nervous: { value: 0, end: 0, next: Infinity },
    anger: { value: 0, end: 0, next: Infinity },
    erosion: { value: 0, end: 0, next: Infinity },
    necrosis: { value: 0, end: 0, next: Infinity },
  };
}

export function isElementReady<TOwner>(enemy: ElementEnemyState<TOwner>, now: number, eps: number): boolean {
  return now + eps >= enemy.element.nervous.end &&
    now + eps >= enemy.element.anger.end &&
    now + eps >= enemy.element.erosion.end &&
    now + eps >= enemy.element.necrosis.end &&
    now + eps >= enemy.burning.readyAt;
}

export function resetElementBuildup<TOwner>(enemy: ElementEnemyState<TOwner>): void {
  enemy.element.nervous.value = 0;
  enemy.element.anger.value = 0;
  enemy.element.erosion.value = 0;
  enemy.element.necrosis.value = 0;
  enemy.burning.buildup = 0;
}

export function elementThreshold(scenario: ScenarioProfile, now: number): number {
  return scenario.target.size === 'boss' ||
    (scenario.target.size === undefined && phaseAt(scenario, now).kind === 'boss') ? 2000 : 1000;
}

export function applyBurningBuildup<TOwner>(
  enemy: ElementEnemyState<TOwner>,
  now: number,
  amount: number,
  elementBuildupFactor: number,
  scenario: ScenarioProfile,
  eps: number,
  modelId?: string,
  speed = 1,
): Hit | undefined {
  if (amount <= 0 || !isElementReady(enemy, now, eps)) return undefined;
  const result = accumulateBurningSource(enemy.burning, now, amount * elementBuildupFactor, scenario, modelId, speed);
  if (result.fired) resetElementBuildup(enemy);
  return result.hit;
}

export interface ElementBurstOutcome {
  readonly fired: boolean;
  readonly burstDamage?: number;
}

export function accumulateElemental<TOwner>(
  enemy: ElementEnemyState<TOwner>,
  kind: Element,
  now: number,
  amount: number,
  elementBuildupFactor: number,
  scenario: ScenarioProfile,
  speed: number,
  owner: TOwner,
  eps: number,
): ElementBurstOutcome {
  if (amount <= 0 || !isElementReady(enemy, now, eps)) return { fired: false };
  const element = enemy.element[kind];
  element.value += amount * elementBuildupFactor;
  if (element.value + eps < elementThreshold(scenario, now)) return { fired: false };
  resetElementBuildup(enemy);
  element.owner = owner;
  element.end = now + (kind === 'erosion' ? 8 : kind === 'nervous' ? 10 : 15) / speed;
  if (kind === 'nervous') return { fired: true, burstDamage: 6000 };
  if (kind === 'necrosis' || kind === 'anger') {
    element.tick = 0;
    element.interval = 1 / speed;
    element.next = now + element.interval;
    return { fired: true };
  }
  enemy.erosionShred += 120;
  return { fired: true, burstDamage: 5000 };
}

/** 加速只压缩 15 跳的间隔，末跳与冷却到期同帧，先于当帧新命中。 */
export function pollElementTick<TOwner>(state: ElementState<TOwner>, now: number, eps: number) {
  if (state.owner === undefined || now + eps < state.next) return undefined;
  state.tick = (state.tick ?? 0) + 1;
  state.next = state.tick === 15 ? Infinity : state.next + state.interval!;
  return state.owner;
}

export function pollNecrosisTick<TOwner>(
  enemy: ElementEnemyState<TOwner>,
  now: number,
  eps: number,
): TOwner | undefined {
  return pollElementTick(enemy.element.necrosis, now, eps);
}
