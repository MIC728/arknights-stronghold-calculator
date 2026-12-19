import assert from 'node:assert/strict';
import test from 'node:test';
import { DEFAULT_FORMULA, DEFAULT_ROUNDING, emptySkillScheme } from '../src/index.ts';
import type { ScenarioProfile, TeamMember } from '../src/index.ts';
import { burningMeter } from '../src/engine/burning.ts';
import {
  applyIberiaDot, resolveAegirDevourChain, resolvePostHitCovenantHits, SargonTracker,
} from '../src/engine/covenant-runtime.ts';
import type { IberiaDot } from '../src/engine/covenant-runtime.ts';
import {
  accumulateElemental, createElementState, isElementReady, pollNecrosisTick,
} from '../src/engine/element-system.ts';

const EPS = 1e-8;
const bossScenario: ScenarioProfile = {
  phases: [{ kind: 'boss', tickRate: 30, duration: 30 }],
  formula: DEFAULT_FORMULA,
  rounding: DEFAULT_ROUNDING,
  target: { hp: 1e6, def: 500, res: 20, size: 'boss' },
};

test('element-system: 侵蚀爆发累积、加速持续时间与永久减防可独立单测', () => {
  const enemy = { element: createElementState<string>(), burning: burningMeter(), erosionShred: 0 };
  assert.equal(isElementReady(enemy, 0, EPS), true);
  // 领袖阈值 2000，未满不爆发
  assert.equal(accumulateElemental(enemy, 'erosion', 1, 1500, 1, bossScenario, 1.2, 'opA', EPS).fired, false);
  // 满 2000 爆发：5000 元素伤害 + 永久减防 120 + 持续 8 / 1.2 秒
  const res = accumulateElemental(enemy, 'erosion', 2, 600, 1, bossScenario, 1.2, 'opA', EPS);
  assert.equal(res.fired, true);
  assert.equal(res.burstDamage, 5000);
  assert.equal(enemy.erosionShred, 120);
  assert.equal(isElementReady(enemy, 5, EPS), false);
  assert.ok(Math.abs(enemy.element.erosion.end - (2 + 8 / 1.2)) < 1e-9);
});

test('element-system: 凋亡爆发每秒跳伤时钟推进', () => {
  const enemy = { element: createElementState<string>(), burning: burningMeter(), erosionShred: 0 };
  const res = accumulateElemental(enemy, 'necrosis', 10, 2000, 1, bossScenario, 1, 'logos', EPS);
  assert.equal(res.fired, true);
  assert.equal(pollNecrosisTick(enemy, 10.5, EPS), undefined);
  assert.equal(pollNecrosisTick(enemy, 11, EPS), 'logos');
  assert.equal(pollNecrosisTick(enemy, 11.5, EPS), undefined);
  assert.equal(pollNecrosisTick(enemy, 12, EPS), 'logos');
});

test('covenant-runtime: SargonTracker 25 层上限与过期裁剪', () => {
  const tracker = new SargonTracker(5);
  for (let i = 0; i < 30; i++) tracker.recordCast(i * 0.1);
  assert.equal(tracker.activeStacks, 25);
  tracker.prune(10, EPS);
  assert.equal(tracker.activeStacks, 0);
});

test('covenant-runtime: 伊比利亚 DOT 0.2s 冷却占用与 10 层上限', () => {
  const dots = new Map<string, IberiaDot>();
  applyIberiaDot(dots, 'op1', 0, 0.6, EPS);
  applyIberiaDot(dots, 'op1', 0.1, 1.0, EPS); // 0.2s 内剩余可用 0.4
  assert.ok(Math.abs(dots.get('op1')!.stacks - 1.0) < 1e-9);
  applyIberiaDot(dots, 'op1', 0.35, 1.0, EPS); // 冷却已过，正常再叠 1
  assert.ok(Math.abs(dots.get('op1')!.stacks - 2.0) < 1e-9);
});

test('covenant-runtime: 阿戈尔吞噬链按朝向传递至非阿戈尔成员终止', () => {
  const mk = (slotId: string, col: number, covenantIds: string[]): TeamMember => ({
    slotId,
    role: 'support',
    pos: { row: 0, col },
    facing: [0, 1],
    covenantIds,
    build: { operatorId: slotId, state: 'golden', elite: 2, level: 90, skillIndex: 3, potential: 1, equipment: [], modules: [], skillScheme: emptySkillScheme() },
  });
  const a = mk('a', 0, ['egirShip']);
  const b = mk('b', 1, ['egirShip']);
  const c = mk('c', 2, ['arcaneShip']);
  const d = mk('d', 3, ['egirShip']);
  const victims = resolveAegirDevourChain(a, [a, b, c, d]);
  assert.deepEqual(victims.map((v) => v.slotId), ['b', 'c']);
  assert.deepEqual(resolveAegirDevourChain(a, [a, b, c], new Set(['b'])), []);
  assert.deepEqual(resolveAegirDevourChain(a, [a, b, c], new Set(['c'])), [b]);
});

test('covenant-runtime: resolvePostHitCovenantHits 输出奥术/叙拉古/卡西米尔附伤', () => {
  const member: TeamMember = {
    slotId: 'm0',
    role: 'subject',
    covenantIds: ['arcaneShip', 'siracusaShip', 'kazimierzShip'],
    build: { operatorId: 'm0', state: 'golden', elite: 2, level: 90, skillIndex: 3, potential: 1, equipment: [], modules: [], skillScheme: emptySkillScheme() },
  };
  const hits = resolvePostHitCovenantHits({
    now: 5,
    member,
    landedWeight: 0.5,
    weaknessAll: false,
    customWeakness: false,
    cardAtk: 1000,
    lastCastAt: 0,
    arcane: { id: 'arcaneShip', active: true, contributors: 3, stacks: 20 },
    arcaneDamage: { type: 'arts', atkScale: 0.4 },
    siracusaPower: { id: 'siracusaShip', active: true, contributors: 6, stacks: 20 },
    siracusaStacks: 20,
    kazimierzPower: { id: 'kazimierzShip', active: true, contributors: 6, stacks: 20 },
    kazimierzDamageScale: 0.55,
  });
  assert.equal(hits.length, 3);
  assert.deepEqual(hits.map((h) => h.hit.modelId), ['covenant:arcaneShip', 'covenant:siracusaShip', 'covenant:kazimierzShip']);
  assert.ok(Math.abs(hits[1]!.weight - 0.5 * 0.03) < 1e-9);
  assert.equal(hits[2]!.applyModifiers, false);
});
