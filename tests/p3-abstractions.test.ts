import assert from 'node:assert/strict';
import test from 'node:test';
import {
  baseTargetState,
  calculate,
  createKitBuild,
  DEFAULT_FORMULA,
  DEFAULT_ROUNDING,
} from '../src/index.ts';
import type { Hit, ScenarioProfile } from '../src/index.ts';
import { damageDistributionStats } from '../src/engine/aggregate.ts';
import { simulateTeamBattle } from '../src/engine/battle.ts';
import { settleDamage, settleDamageFromAtoms } from '../src/engine/target.ts';

const near = (actual: number, expected: number, eps = 1e-6) => {
  assert.ok(Math.abs(actual - expected) <= eps, `expected ${actual} ≈ ${expected} (diff=${Math.abs(actual - expected)})`);
};

const baseStats = (atk: number) => ({
  atk,
  damageMult: 1,
  ignoreDefPct: 0,
  pen: { phys: 0, arts: 0 },
});

const physHit = (overrides: Partial<Hit> = {}): Hit => ({
  t: 0,
  type: 'physical',
  atkScale: 1,
  isAdditional: false,
  tags: ['attack'],
  modelId: 'test.hit',
  ...overrides,
});

test('P3: settleDamageFromAtoms 支持子段自带 procs 笛卡尔积展开，并与 damageDistributionStats 关联方差自洽', () => {
  const target = baseTargetState({ hp: 1e6, def: 0, res: 0 });
  // 父命中：50% 触发 1.0x（100 伤害），50% 未命中
  const parent = settleDamage(
    physHit(),
    baseStats(100),
    target,
    DEFAULT_FORMULA,
    [],
    1,
    undefined,
    [{ prob: 0.5 }],
  );
  assert.ok(parent.atoms && parent.atoms.length === 1);

  // 共命运子段自身带 50% 概率 2.0x proc（atkScale=1 -> 50% 出 100, 50% 出 200）
  const child = settleDamageFromAtoms(
    physHit({ isAdditional: true, tags: ['proc'], modelId: 'test.child' }),
    baseStats(100),
    target,
    DEFAULT_FORMULA,
    parent.atoms,
    { inherit: 'none', procs: [{ probability: 0.5, multiplier: 2 }] },
  );
  assert.ok(child.atoms && child.atoms.length === 2);
  near(child.amount, 0.5 * 150);

  // 给定父命中（prob=0.5）条件下：条件均值 = 100 + 150 = 250，条件方差 = 0.5*(100-150)^2 + 0.5*(200-150)^2 = 2500
  // 总均值 = 0.5 * 250 = 125；总方差 = 0.5 * (250^2 + 2500) - 125^2 = 16,875
  const stats = damageDistributionStats([
    { t: 1, amount: parent.amount, modelId: 'p', hitWeight: 0.5, correlationId: 1, atoms: parent.atoms },
    { t: 1, amount: child.amount, modelId: 'c', hitWeight: 0.5, correlationId: 1, atoms: child.atoms },
  ]);
  near(stats.mean, 125);
  near(stats.variance, 16_875);
  near(stats.maxHit, 200);
});

test('P3: 圣聆初雪 S2 积雪事件、hit-by 寒冷与 lethal-hit 冻结均通过干员钩子无特判运行', () => {
  const build = createKitBuild('char_1046_sbell2', 'golden', 2);
  const baseScenario: ScenarioProfile = {
    phases: [{ kind: 'boss', tickRate: 30, duration: 75 }],
    formula: DEFAULT_FORMULA,
    rounding: DEFAULT_ROUNDING,
    target: { hp: 1e7, def: 200, res: 20 },
  };
  const noEventRes = simulateTeamBattle({
    team: { members: [{ slotId: 's0', role: 'subject', build }] },
    scenario: baseScenario,
    bucketSeconds: 0,
  });
  const s0NoEv = noEventRes.members.get('s0')!;
  assert.ok(s0NoEv.warnings.some((w) => w.includes('snow-enter/snow-exit')));
  assert.ok(s0NoEv.events.some((e) => e.modelId === 'snow.dot:sbell2'));

  // 提供 snow-enter/snow-exit + hit-by + lethal-hit 事件后，不应再出现缺省估算警告
  const withEventsRes = simulateTeamBattle({
    team: { members: [{ slotId: 's0', role: 'subject', build }] },
    scenario: {
      ...baseScenario,
      battle: {
        events: [
          { at: 1, kind: 'snow-enter', slotId: 's0', target: 0 },
          { at: 5, kind: 'hit-by', slotId: 's0', target: 0 },
          { at: 60, kind: 'snow-exit', slotId: 's0', target: 0 },
          { at: 62, kind: 'lethal-hit', slotId: 's0', target: 0 },
        ],
      },
    },
    bucketSeconds: 0,
  });
  const s0WithEv = withEventsRes.members.get('s0')!;
  assert.ok(!s0WithEv.warnings.some((w) => w.includes('snow-enter/snow-exit')));
  assert.ok(s0WithEv.events.some((e) => e.modelId === 'snow.dot:sbell2'));
});

test('P3: 魔王 S2 dust-hit 事件与 Mon3tr S1/S3 事件钩子无特判运行', () => {
  const cetsyrBuild = createKitBuild('char_4134_cetsyr', 'golden', 2);
  const missingDust = simulateTeamBattle({
    team: { members: [{ slotId: 's0', role: 'subject', build: cetsyrBuild }] },
    scenario: {
      phases: [{ kind: 'boss', tickRate: 30, duration: 90 }],
      formula: DEFAULT_FORMULA,
      rounding: DEFAULT_ROUNDING,
      target: { hp: 1e7, def: 100, res: 10 },
    },
    bucketSeconds: 0,
  });
  assert.ok(missingDust.members.get('s0')!.warnings.some((w) => w.includes('dust-hit')));

  const withDust = simulateTeamBattle({
    team: { members: [{ slotId: 's0', role: 'subject', build: cetsyrBuild }] },
    scenario: {
      phases: [{ kind: 'boss', tickRate: 30, duration: 45 }],
      formula: DEFAULT_FORMULA,
      rounding: DEFAULT_ROUNDING,
      target: { hp: 1e7, def: 100, res: 10 },
      battle: {
        events: [{ at: 28, kind: 'dust-hit', slotId: 's0', target: 0 }],
      },
    },
    bucketSeconds: 0,
  });
  const cetsyrEvs = withDust.members.get('s0')!.events;
  assert.ok(!withDust.members.get('s0')!.warnings.some((w) => w.includes('dust-hit')));
  assert.ok(cetsyrEvs.some((e) => e.byType.true > 0), 'expected true damage from dust-hit');

  // Mon3tr S1 heal 事件触发治疗量统计；S3 lethal-hit 提前结束技能
  const monstrS1 = simulateTeamBattle({
    team: { members: [{ slotId: 'm1', role: 'subject', build: createKitBuild('char_4179_monstr', 'golden', 1) }] },
    scenario: {
      phases: [{ kind: 'boss', tickRate: 30, duration: 10 }],
      formula: DEFAULT_FORMULA,
      rounding: DEFAULT_ROUNDING,
      target: { hp: 1e7, def: 100, res: 10 },
      battle: {
        events: [{ at: 2, kind: 'heal', slotId: 'm1', recipients: ['m1'] }],
      },
    },
    bucketSeconds: 0,
  });
  assert.ok(monstrS1.members.get('m1')!.main.healing > 0);

  const monstrS3Report = calculate({
    team: { members: [{ slotId: 'm3', role: 'subject', build: createKitBuild('char_4179_monstr', 'golden', 3) }] },
    scenario: {
      phases: [{ kind: 'boss', tickRate: 30, duration: 60 }],
      formula: DEFAULT_FORMULA,
      rounding: DEFAULT_ROUNDING,
      target: { hp: 1e7, def: 100, res: 10 },
    },
    bucketSeconds: 0,
  });
  assert.ok(monstrS3Report.metrics.battleDamage > 0);
});

test('P3回归: 独立双回合方差不跨回合串组、首分支清零保留 parentIndex、互斥溅射按互斥聚合、Mon3tr 治疗只叠一层', () => {
  // 1) 独立双回合（resetEachPhase: true）：整场方差应精确等于两回合独立方差之和，不得跨回合复用 correlationId
  const twoPhaseMember = {
    slotId: 's0',
    role: 'subject' as const,
    covenantIds: ['arcaneShip'],
    build: createKitBuild('char_4058_pepe', 'golden', 1),
  };
  const onePhase = simulateTeamBattle({
    team: { members: [twoPhaseMember] },
    covenantMode: 'manual',
    covenants: [{ id: 'arcaneShip', active: true, contributors: 2, stacks: 100 }],
    scenario: {
      phases: [{ kind: 'boss', tickRate: 30, duration: 12 }],
      formula: DEFAULT_FORMULA,
      rounding: DEFAULT_ROUNDING,
      target: { hp: 1e8, def: 200, res: 0, defenses: [{ dodge: 0.3, types: ['physical', 'arts'] }] },
    },
    bucketSeconds: 0,
  });
  const twoPhases = simulateTeamBattle({
    team: { members: [twoPhaseMember] },
    covenantMode: 'manual',
    covenants: [{ id: 'arcaneShip', active: true, contributors: 2, stacks: 100 }],
    scenario: {
      phases: [
        { kind: 'boss', tickRate: 30, duration: 12 },
        { kind: 'boss', tickRate: 30, duration: 12 },
      ],
      formula: DEFAULT_FORMULA,
      rounding: DEFAULT_ROUNDING,
      target: { hp: 1e8, def: 200, res: 0, defenses: [{ dodge: 0.3, types: ['physical', 'arts'] }] },
      battle: { resetEachPhase: true },
    },
    bucketSeconds: 0,
  });
  const oneStats = damageDistributionStats(onePhase.members.get('s0')!.events);
  const twoStats = damageDistributionStats(twoPhases.members.get('s0')!.events);
  near(twoStats.mean, oneStats.mean * 2);
  near(twoStats.variance, oneStats.variance * 2);

  // 2) 首个父分支限伤清 0 时，settleDamageFromAtoms 跳过清零分支并保留真实 parentIndex（均值 160、方差 6,400）
  const parentAtoms = [
    { prob: 0.2, damage: 0, type: 'physical' as const },
    { prob: 0.8, damage: 100, type: 'physical' as const },
  ];
  const childHit = {
    t: 1,
    type: 'arts' as const,
    atkScale: 0.1,
    isAdditional: true,
    tags: ['proc' as const],
    modelId: 'test.child',
  };
  const settledChild = settleDamageFromAtoms(
    childHit,
    { atk: 1000, damageMult: 1, ignoreDefPct: 0, pen: { phys: 0, arts: 0 } },
    baseTargetState({ hp: 1e6, def: 0, res: 0 }),
    DEFAULT_FORMULA,
    parentAtoms,
  );
  assert.equal(settledChild.atoms?.length, 1);
  assert.equal(settledChild.atoms?.[0]?.parentIndex, 1);
  const cappedStats = damageDistributionStats([
    { t: 1, amount: 80, modelId: 'p', hitWeight: 0.8, correlationId: 101, atoms: parentAtoms },
    { t: 1, amount: settledChild.amount, modelId: 'c', hitWeight: 0.8, correlationId: 101, atoms: settledChild.atoms },
  ]);
  near(cappedStats.mean, 160);
  near(cappedStats.variance, 6_400);

  // 3) 同一次随机选靶的两个溅射目标共享 exclusiveRoll，方差按互斥聚合。
  const splashSim = simulateTeamBattle({
    team: {
      members: [{
        slotId: 's0',
        role: 'subject',
        build: {
          ...createKitBuild('char_367_swllow', 'golden', 2),
          equipment: [{ source: 'slot' as const, itemId: 'gear_动能轰击弩', grade: 2 as const }],
        },
      }],
    },
    scenario: {
      phases: [{ kind: 'boss', tickRate: 30, duration: 90 }],
      formula: DEFAULT_FORMULA,
      rounding: DEFAULT_ROUNDING,
      target: { hp: 1e8, def: 100, res: 0 },
      battle: { targetCount: 2 },
    },
    bucketSeconds: 0,
  });
  const splashEvents = splashSim.members.get('s0')!.events;
  const splashOnly = splashEvents.filter((e) => e.modelId.includes('动能轰击弩'));
  assert.ok(splashOnly.length > 0 && splashOnly.every((e) => e.exclusiveRoll !== undefined));
  const mutexStats = damageDistributionStats(splashEvents);
  const nonMutexStats = damageDistributionStats(splashEvents.map(({ exclusiveRoll: _ignored, ...rest }) => rest));
  near(mutexStats.mean, nonMutexStats.mean);
  assert.ok(mutexStats.variance < nonMutexStats.variance,
    `mutually-exclusive splash variance (${mutexStats.variance}) must be < independent (${nonMutexStats.variance})`);

  // 4) Mon3tr 单次显式 heal 事件只增加 1 次治疗计数（动能加速器只加 2 攻速，不加 4）
  const makeMonstrScenario = (events?: NonNullable<ScenarioProfile['battle']>['events']): ScenarioProfile => ({
    phases: [{ kind: 'boss', tickRate: 30, duration: 5 }],
    formula: DEFAULT_FORMULA,
    rounding: DEFAULT_ROUNDING,
    target: { hp: 1e7, def: 100, res: 10 },
    ...(events ? { battle: { events } } : {}),
  });
  const monstrTeam = {
    members: [{
      slotId: 'm1',
      role: 'subject' as const,
      build: {
        ...createKitBuild('char_4179_monstr', 'golden', 1),
        equipment: [{ source: 'slot' as const, itemId: 'gear_动能加速器', grade: 2 as const }],
      },
    }],
  };
  const monstrHealBase = simulateTeamBattle({ team: monstrTeam, scenario: makeMonstrScenario(), bucketSeconds: 0 });
  const monstrHealOnce = simulateTeamBattle({
    team: monstrTeam,
    scenario: makeMonstrScenario([{ at: 2, kind: 'heal', slotId: 'm1', recipients: ['m1'] }]),
    bucketSeconds: 0,
  });
  assert.equal(monstrHealOnce.members.get('m1')!.main.heals - monstrHealBase.members.get('m1')!.main.heals, 1);
  assert.equal(monstrHealBase.members.get('m1')!.main.heals, 0);
  assert.equal(monstrHealOnce.members.get('m1')!.main.heals, 1);
});

test('P3回归v3: 仅统计溅射事件时仍保持互斥方差，灰喉+动能轰击弩限伤清0后不重复判定暴击 (0.255)', () => {
  // 1) 仅筛选溅射事件时，备选目标仍按互斥聚合。
  const splashSim = simulateTeamBattle({
    team: {
      members: [{
        slotId: 's0',
        role: 'subject',
        build: {
          ...createKitBuild('char_367_swllow', 'golden', 2),
          equipment: [{ source: 'slot' as const, itemId: 'gear_动能轰击弩', grade: 2 as const }],
        },
      }],
    },
    scenario: {
      phases: [{ kind: 'boss', tickRate: 30, duration: 90 }],
      formula: DEFAULT_FORMULA,
      rounding: DEFAULT_ROUNDING,
      target: { hp: 1e8, def: 100, res: 0 },
      battle: { targetCount: 2 },
    },
    bucketSeconds: 0,
  });
  const splashOnly = splashSim.members.get('s0')!.events.filter((e) => e.modelId.includes('动能轰击弩'));
  assert.ok(splashOnly.length > 0);
  const splashMutexStats = damageDistributionStats(splashOnly);
  const splashIndepStats = damageDistributionStats(splashOnly.map(({ exclusiveRoll: _ignored, ...rest }) => rest));
  near(splashMutexStats.mean, splashIndepStats.mean);
  assert.ok(splashMutexStats.variance < splashIndepStats.variance,
    `filtered splash variance (${splashMutexStats.variance}) must be < independent (${splashIndepStats.variance})`);

  // 2) 灰喉 S2 + 动能轰击弩 + 限伤清0：主击暴击分支 (15%) 清 0 后，溅射继承未暴击判定（不重判 15% 暴击），hitWeight = 0.85 * 0.3 = 0.255
  const swllowCap = simulateTeamBattle({
    team: {
      members: [{
        slotId: 's0',
        role: 'subject',
        build: {
          ...createKitBuild('char_367_swllow', 'golden', 2),
          equipment: [{ source: 'slot' as const, itemId: 'gear_动能轰击弩', grade: 2 as const }],
        },
      }],
    },
    customBuffs: [{ id: 'test-atk', scope: { mode: 'all' }, kind: 'atkPct', value: 40_000 }],
    scenario: {
      phases: [{ kind: 'boss', tickRate: 30, duration: 90 }],
      formula: DEFAULT_FORMULA,
      rounding: DEFAULT_ROUNDING,
      target: { hp: 1e9, def: 0, res: 0 },
      battle: { damageCapZero: true },
    },
    bucketSeconds: 0,
  });
  const evs = swllowCap.members.get('s0')!.events;
  const pairedSplash = evs.find((e) => e.modelId.includes('动能轰击弩') && e.correlationId !== undefined &&
    evs.some((p) => p.correlationId === e.correlationId && !p.modelId.includes('动能轰击弩') &&
      p.atoms?.some((a) => a.damage === 0 && a.prob > 0) && p.atoms?.some((a) => a.damage > 0 && a.prob > 0)));
  assert.ok(pairedSplash, 'expected paired splash event sharing correlationId with mixed zero-capped primary hit');
  near(pairedSplash.hitWeight ?? 1, 0.255, 1e-6);
});

test('筛除主击后，奥术和叙拉古附伤仍共享主击的闪避结果', () => {
  const { members } = simulateTeamBattle({
    team: { members: [{ slotId: 's0', role: 'subject', covenantIds: ['arcaneShip', 'siracusaShip'],
      build: createKitBuild('char_367_swllow', 'golden', 1) }] },
    covenantMode: 'manual',
    covenants: [
      { id: 'arcaneShip', active: true, stacks: 300, contributors: 2 },
      { id: 'siracusaShip', active: true, stacks: 20, contributors: 6 },
    ],
    scenario: {
      phases: [{ kind: 'boss', duration: 0.8, tickRate: 20 }],
      formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING,
      target: { hp: 1e9, def: 0, res: 0, defenses: [{ types: ['physical'], dodge: 0.5 }] },
    },
  });
  const events = members.get('s0')!.events;
  const first = events.find((event) => event.modelId === 'attack.normal');
  assert.ok(first?.correlationId !== undefined);
  const children = events.filter((event) => event.correlationId === first.correlationId &&
    event.modelId.startsWith('covenant:'));
  assert.deepEqual(children.map((event) => event.modelId), ['covenant:arcaneShip', 'covenant:siracusaShip']);
  const stats = damageDistributionStats(children);
  // 主击落地概率 0.5。落地后奥术固定 772.8，叙拉古以 0.03 概率造成 6000。
  near(stats.mean, 0.5 * (772.8 + 0.03 * 6000));
  near(stats.variance, 0.5 * (0.97 * 772.8 ** 2 + 0.03 * (772.8 + 6000) ** 2) - stats.mean ** 2);
});

test('主击的免伤分支不增加奥术附伤在报告中的期望命中数', () => {
  const report = calculate({
    team: { members: [{ slotId: 's0', role: 'subject', covenantIds: ['arcaneShip'],
      build: createKitBuild('char_367_swllow', 'golden', 1) }] },
    covenantMode: 'manual',
    covenants: [{ id: 'arcaneShip', active: true, stacks: 300, contributors: 2 }],
    customBuffs: [
      { id: 'atk', kind: 'atkAdd', value: 200, scope: { mode: 'all' } },
      { id: 'weakness', kind: 'weakness', value: 1, scope: { mode: 'all' } },
    ],
    scenario: {
      phases: [{ kind: 'boss', duration: 0.8, tickRate: 20 }],
      formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING,
      target: { hp: 1e9, def: 500, res: 50, defenses: [{ types: ['arts'], damageScale: 0 }] },
    },
  });
  const arcane = report.byModel.find((row) => row.modelId === 'covenant:arcaneShip');
  assert.ok(arcane);
  near(arcane.damage, 82.92);
  near(arcane.hits, 0.15);
});
