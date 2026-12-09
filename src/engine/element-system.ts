import type { Element } from '../attack/builtin/operators/types.ts';
import type { Hit } from '../domain/damage.ts';
import type { ScenarioProfile } from '../domain/scenario.ts';
import { phaseAt } from '../domain/scenario.ts';
import type { BurningMeter } from './burning.ts';
import { accumulateBurningSource } from './burning.ts';

export interface ElementState<TOwner> {
  value: number;
  end: number;
  next: number;
  owner?: TOwner;
}

export interface ElementEnemyState<TOwner> {
  readonly element: Record<Element, ElementState<TOwner>>;
  readonly burning: BurningMeter;
  erosionShred: number;
}

export function createElementState<TOwner>(): Record<Element, ElementState<TOwner>> {
  return {
    erosion: { value: 0, end: 0, next: Infinity },
    necrosis: { value: 0, end: 0, next: Infinity },
  };
}

export function isElementReady<TOwner>(enemy: ElementEnemyState<TOwner>, now: number, eps: number): boolean {
  return now + eps >= enemy.element.erosion.end &&
    now + eps >= enemy.element.necrosis.end &&
    now + eps >= enemy.burning.readyAt;
}

export function resetElementBuildup<TOwner>(enemy: ElementEnemyState<TOwner>): void {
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
): Hit | undefined {
  if (amount <= 0 || !isElementReady(enemy, now, eps)) return undefined;
  const result = accumulateBurningSource(enemy.burning, now, amount * elementBuildupFactor, scenario, modelId);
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
  erosionSpeed: number,
  owner: TOwner,
  eps: number,
): ElementBurstOutcome {
  if (amount <= 0 || !isElementReady(enemy, now, eps)) return { fired: false };
  const element = enemy.element[kind];
  element.value += amount * elementBuildupFactor;
  if (element.value + eps < elementThreshold(scenario, now)) return { fired: false };
  resetElementBuildup(enemy);
  element.owner = owner;
  element.end = now + (kind === 'erosion' ? 8 / erosionSpeed : 15);
  if (kind === 'necrosis') {
    element.next = now + 1;
    return { fired: true };
  }
  enemy.erosionShred += 120;
  return { fired: true, burstDamage: 5000 };
}

/** 推进凋亡爆发跳伤时钟；若本帧到期返回归属者。 */
export function pollNecrosisTick<TOwner>(
  enemy: ElementEnemyState<TOwner>,
  now: number,
  eps: number,
): TOwner | undefined {
  const necrosis = enemy.element.necrosis;
  if (necrosis.owner && now + eps >= necrosis.next && necrosis.next <= necrosis.end + eps) {
    necrosis.next += 1;
    return necrosis.owner;
  }
  return undefined;
}
