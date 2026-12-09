import assert from 'node:assert/strict';
import test from 'node:test';
import {
  baseTargetState,
  buildTargetTimeline,
  calculate,
  createKitBuild,
  DEFAULT_FORMULA,
  DEFAULT_ROUNDING,
} from '../src/index.ts';
import type { Hit, ScenarioProfile } from '../src/index.ts';
import { damageDistributionStats } from '../src/engine/aggregate.ts';
import { simulateTeamBattle } from '../src/engine/battle.ts';
import { settleDamage, settleDamageFromAtoms, zeroCappedDamage } from '../src/engine/target.ts';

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

test('主击首个分支被清零后，子段仍关联到原数组中的存活分支', () => {
  const target = baseTargetState({ hp: 1e9, def: 0, res: 0 });
  const stats = baseStats(100);
  const hit = physHit();
  const settled = settleDamage(hit, stats, target, DEFAULT_FORMULA, [], 1, undefined,
    [{ prob: 0.2, atkScale: 4000 }, { prob: 0.8 }]);
  const parent = zeroCappedDamage(settled, 1, true);
  assert.ok(parent.atoms);
  const child = settleDamageFromAtoms(hit, stats, target, DEFAULT_FORMULA, parent.atoms);
  assert.equal(child.atoms?.[0]?.parentIndex, 1);
  const combined = damageDistributionStats([
    { t: 0, modelId: '主击', correlationId: 1, ...parent },
    { t: 0, modelId: '附伤', correlationId: 1, ...child },
  ]);
  near(combined.mean, 160);
  near(combined.variance, 6400);
});

test('逐回合重置后，灰喉和奥术的关联组各自在一轮内结算', () => {
  const roundDuration = 8;
  const phase = { kind: 'boss', duration: roundDuration, tickRate: 20 } as const;
  const { members } = simulateTeamBattle({
    team: { members: [{ slotId: 's0', role: 'subject', covenantIds: ['arcaneShip'],
      build: createKitBuild('char_367_swllow', 'golden', 1) }] },
    covenantMode: 'manual',
    covenants: [{ id: 'arcaneShip', active: true, contributors: 2, stacks: 300 }],
    scenario: {
      phases: [phase, phase], formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING,
      target: { hp: 1e9, def: 0, res: 0 }, battle: { resetEachPhase: true },
    },
  });
  const events = members.get('s0')!.events;
  const first = events.filter(({ t }) => t < roundDuration);
  const second = events.filter(({ t }) => t >= roundDuration);
  const firstIds = new Set(first.map((event) => event.correlationId));
  const secondIds = new Set(second.map((event) => event.correlationId));
  assert.ok(first.some((event) => event.modelId === 'covenant:arcaneShip' && event.correlationId !== undefined));
  assert.ok(second.some((event) => event.modelId === 'covenant:arcaneShip' && event.correlationId !== undefined));
  assert.ok([...secondIds].every((id) => id === undefined || !firstIds.has(id)));
  const expected = damageDistributionStats(first).variance + damageDistributionStats(second).variance;
  assert.ok(expected > 0);
  near(damageDistributionStats(events).variance, expected);
});

test('动能轰击弩继承灰喉的存活暴击分支，独立结算装备倍率，只对一名备选目标溅射', () => {
  const { members } = simulateTeamBattle({
    team: { members: [{ slotId: 's0', role: 'subject', build: {
      ...createKitBuild('char_367_swllow', 'golden', 1),
      equipment: [{ source: 'slot', itemId: 'gear_动能轰击弩', grade: 2 }],
    } }] },
    customBuffs: [{ id: 'atk', kind: 'atkAdd', value: 230_000, scope: { mode: 'all' } }],
    scenario: {
      phases: [{ kind: 'boss', duration: 80, tickRate: 20 }], formula: DEFAULT_FORMULA,
      rounding: DEFAULT_ROUNDING, target: { hp: 1e9, def: 0, res: 0 },
      battle: { targetCount: 2, damageCapZero: true },
    },
  });
  const events = members.get('s0')!.events;
  const splashId = 'equip:gear_动能轰击弩.splash';
  const parent = events.find((event) => event.modelId === 'attack.normal' && event.correlationId !== undefined &&
    events.some((child) => child.correlationId === event.correlationId && child.modelId === splashId));
  assert.ok(parent?.atoms);
  const splashes = events.filter((event) => event.correlationId === parent.correlationId && event.modelId === splashId);
  assert.equal(splashes.length, 2);
  assert.notEqual(splashes[0]!.exclusiveRoll, undefined);
  assert.equal(splashes[0]!.exclusiveRoll, splashes[1]!.exclusiveRoll);
  near(parent.hitWeight!, 0.85);
  for (const splash of splashes) {
    near(splash.hitWeight!, 0.85 * 0.3 / 2);
    assert.ok(splash.atoms?.every((atom) => atom.criticalMultiplier === undefined));
  }
  const base = Math.min(...parent.atoms.filter((atom) => atom.damage > 0).map((atom) => atom.damage));
  const splashMeanOnHit = 0.3 * (0.7 * base + 0.3 * 1.3 * base);
  const splashSecondOnHit = 0.3 * (0.7 * base ** 2 + 0.3 * (1.3 * base) ** 2);
  const splashMean = 0.85 * splashMeanOnHit;
  const splashVariance = 0.85 * splashSecondOnHit - splashMean ** 2;
  const splashStats = damageDistributionStats(splashes);
  near(splashStats.mean, splashMean);
  near(splashStats.variance, splashVariance, 1e-4);
  const combined = damageDistributionStats([parent, ...splashes]);
  const combinedMean = parent.amount + splashMean;
  const secondMoment = parent.atoms.reduce((sum, atom) => atom.damage > 0 ? sum +
    atom.prob * (atom.damage ** 2 + 2 * atom.damage * splashMeanOnHit + splashSecondOnHit) : sum, 0);
  near(combined.mean, combinedMean);
  near(combined.variance, secondMoment - combinedMean ** 2, 1e-4);
});

test('settleDamageFromAtoms 沿父分支继承概率与 atkMultiplier，并独立结算子段抗性与闪避', () => {
  const parentTarget = baseTargetState({ hp: 1e6, def: 200, res: 0 });
  const childTarget = buildTargetTimeline({
    hp: 1e6,
    def: 100,
    res: 20,
    defenses: [{ dodge: 0.25, types: ['arts'] }],
  }, []).at(0);

  // 父命中：30% 触发 1.6x 攻击倍率，70% 1.0x
  const parent = settleDamage(
    physHit({ atkScale: 1.0 }),
    baseStats(1000),
    parentTarget,
    DEFAULT_FORMULA,
    [{ probability: 0.3, multiplier: 1.6 }],
    1,
  );
  assert.ok(parent.atoms && parent.atoms.length === 2);

  // 子段（inheritAtkMultiplier = true）：继承父分支 atkMultiplier，并叠乘 0.5 触发概率与 0.75 法术命中率
  const childHit: Hit = {
    t: 0,
    type: 'arts',
    atkScale: 0.5,
    isAdditional: true,
    tags: ['skill'],
    modelId: 'test.child',
  };
  const childInherited = settleDamageFromAtoms(
    childHit,
    baseStats(1000),
    childTarget,
    DEFAULT_FORMULA,
    parent.atoms,
    { scaleProb: 0.5 },
  );
  assert.ok(childInherited.atoms && childInherited.atoms.length === 2);
  // 暴击分支：atk = 1600, scale = 0.5 -> 800, res 20 -> 640; prob = 0.3 * 0.5 * 0.75 = 0.1125
  // 非暴击分支：atk = 1000, scale = 0.5 -> 500, res 20 -> 400; prob = 0.7 * 0.5 * 0.75 = 0.2625
  const critAtom = childInherited.atoms.find((a) => a.atkMultiplier === 1.6);
  const normAtom = childInherited.atoms.find((a) => a.atkMultiplier === undefined);
  assert.ok(critAtom && normAtom);
  near(critAtom.prob, 0.3 * 0.5 * 0.75);
  near(critAtom.damage, 640);
  near(normAtom.prob, 0.7 * 0.5 * 0.75);
  near(normAtom.damage, 400);
  near(childInherited.amount, 0.1125 * 640 + 0.2625 * 400);
  near(childInherited.hitChance ?? 1, 0.75);

  // 子段（inheritAtkMultiplier = false）：不继承父分支 atkMultiplier，两分支单发均为 400
  const childFlat = settleDamageFromAtoms(
    childHit,
    baseStats(1000),
    childTarget,
    DEFAULT_FORMULA,
    parent.atoms,
    { inherit: 'none' },
  );
  assert.ok(childFlat.atoms && childFlat.atoms.length === 2);
  for (const atom of childFlat.atoms) {
    assert.equal(atom.atkMultiplier, undefined);
    near(atom.damage, 400);
  }
  near(childFlat.amount, 0.75 * 400);
});

test('damageDistributionStats 精确汇总离散 atoms 与回退事件的均值、方差、标准差与单发极值', () => {
  // 事件 1：50% 0（未命中）, 30% 100, 20% 300
  // E[X1] = 0.3*100 + 0.2*300 = 90
  // E[X1^2] = 0.3*10000 + 0.2*90000 = 21000
  // Var(X1) = 21000 - 8100 = 12900
  const e1 = {
    t: 1,
    amount: 90,
    modelId: 'ev1',
    hitWeight: 0.5,
    atoms: [
      { prob: 0.3, damage: 100, type: 'physical' as const },
      { prob: 0.2, damage: 300, type: 'physical' as const },
    ],
  };

  // 事件 2（无 atoms 回退，hitWeight = 0.4，均伤 80 -> 单发 200）
  // E[X2] = 80, Var(X2) = 0.4 * 0.6 * 200^2 = 9600
  const e2 = {
    t: 2,
    amount: 80,
    modelId: 'ev2',
    hitWeight: 0.4,
  };

  // 事件 3（无 atoms 回退，确定命中 hitWeight = 1，单发 150 -> Var = 0）
  const e3 = {
    t: 3,
    amount: 150,
    modelId: 'ev3',
    hitWeight: 1,
  };

  const stats = damageDistributionStats([e1, e2, e3]);
  near(stats.mean, 90 + 80 + 150);
  near(stats.variance, 12900 + 9600);
  near(stats.stdDev, Math.sqrt(12900 + 9600));
  near(stats.maxHit, 300);
});

test('buildTargetTimeline 多源部分覆盖率脆弱按独立联合覆盖取最高，且 0/1 项与旧公式恒等', () => {
  const base = { hp: 1e6, def: 0, res: 0 };

  // 双部分覆盖：40%@0.5 + 30%@0.5 -> 0.5*40 + 0.5*0.5*30 = 27.5
  const twoPartial = buildTargetTimeline(base, [
    { k: 'fragility', v: 40, name: 'srcA', src: 'srcA', uptime: { mode: 'fixed', fraction: 0.5 } },
    { k: 'fragility', v: 30, name: 'srcB', src: 'srcB', uptime: { mode: 'fixed', fraction: 0.5 } },
  ]).at(0);
  near(twoPartial.fragility.physical, 27.5);
  near(twoPartial.fragility.arts, 27.5);

  // 常驻 20% + 双部分覆盖 50%@0.5 + 30%@0.5 -> 0.5*50 + 0.25*30 + 0.25*20 = 37.5
  const fullPlusTwo = buildTargetTimeline(base, [
    { k: 'fragility', v: 20, name: 'full', src: 'full', uptime: { mode: 'always' } },
    { k: 'fragility', v: 50, name: 'p1', src: 'p1', uptime: { mode: 'fixed', fraction: 0.5 } },
    { k: 'fragility', v: 30, name: 'p2', src: 'p2', uptime: { mode: 'fixed', fraction: 0.5 } },
  ]).at(0);
  near(fullPlusTwo.fragility.physical, 37.5);

  // 单部分覆盖恒等验证：full=15, partial=45@0.4 -> 15 + (45 - 15)*0.4 = 27
  const singlePartial = buildTargetTimeline(base, [
    { k: 'fragility', v: 15, name: 'full', src: 'full', uptime: { mode: 'always' } },
    { k: 'fragility', v: 45, name: 'p1', src: 'p1', uptime: { mode: 'fixed', fraction: 0.4 } },
  ]).at(0);
  near(singlePartial.fragility.physical, 27);
});

test('多目标下 0 号目标击杀后 primaryTargetId 自动切换到存活主目标，不再读取已阵亡目标状态', () => {
  const scenario: ScenarioProfile = {
    phases: [{ kind: 'boss', tickRate: 30, duration: 45 }],
    formula: DEFAULT_FORMULA,
    rounding: DEFAULT_ROUNDING,
    target: { hp: 40000, def: 100, res: 0 },
    battle: {
      targetCount: 2,
    },
  };
  const report = calculate({
    team: {
      members: [{
        slotId: 's0',
        role: 'subject',
        build: createKitBuild('char_4133_logos', 'golden', 3),
      }],
    },
    scenario,
    bucketSeconds: 0,
  });
  const total = Object.values(report.byType).reduce((sum, v) => sum + v, 0);
  assert.ok(total > 40000, `should deal damage beyond target 0 HP, got ${total}`);
  assert.ok(report.panel.atStart.atk > 0);
  assert.ok(report.panel.inSkill && report.panel.inSkill.atk > report.panel.atStart.atk);
});

test('duration = 0 时 panel.atStart 使用战前 initialPanels 快照，不回退到战后脏状态', () => {
  const makeScenario = (duration: number): ScenarioProfile => ({
    phases: [{ kind: 'boss', tickRate: 30, duration }],
    formula: DEFAULT_FORMULA,
    rounding: DEFAULT_ROUNDING,
    target: { hp: 1e6, def: 200, res: 0 },
  });
  const member = {
    slotId: 's0',
    role: 'subject' as const,
    build: createKitBuild('char_4058_pepe', 'golden', 3),
  };
  const zeroRes = calculate({ team: { members: [member] }, scenario: makeScenario(0), bucketSeconds: 0 });
  const normalRes = calculate({ team: { members: [member] }, scenario: makeScenario(20), bucketSeconds: 0 });
  near(zeroRes.panel.atStart.atk, normalRes.panel.atStart.atk);
  near(zeroRes.panel.atStart.aspd, normalRes.panel.atStart.aspd);
  near(zeroRes.panel.atStart.interval, normalRes.panel.atStart.interval);
  assert.equal(zeroRes.panel.atStart.at, 0);
});

test('[P1回归] 混合分支限伤清 0 时，奥术附伤与后续触发仅按未清 0 分支比例结算（端到端）', () => {
  // 灰喉 S2 暴击分支 15%（1.5x），给足自定义攻击力使暴击单发 > 300,000、非暴击单发 <= 300,000
  const run = (damageCapZero: boolean) => {
    const scenario: ScenarioProfile = {
      phases: [{ kind: 'boss', tickRate: 30, duration: 25 }],
      formula: DEFAULT_FORMULA,
      rounding: DEFAULT_ROUNDING,
      target: { hp: 1e9, def: 0, res: 0 },
      battle: { damageCapZero },
    };
    return simulateTeamBattle({
      team: {
        members: [{
          slotId: 's0',
          role: 'subject',
          covenantIds: ['arcaneShip'],
          build: createKitBuild('char_367_swllow', 'golden', 2),
        }],
      },
      covenantMode: 'manual',
      covenants: [{ id: 'arcaneShip', active: true, contributors: 2, stacks: 100 }],
      customBuffs: [{ id: 'test-atk', scope: { mode: 'all' }, kind: 'atkPct', value: 45_000 }],
      scenario,
      bucketSeconds: 0,
    }).members.get('s0')!.events;
  };

  const offEvents = run(false);
  const onEvents = run(true);
  const offArcane = offEvents.filter((e) => e.modelId === 'covenant:arcaneShip');
  const onArcane = onEvents.filter((e) => e.modelId === 'covenant:arcaneShip');
  assert.ok(offArcane.length > 0 && onArcane.length > 0);

  // 验证存在混合分支被部分清 0 的主击事件：hitWeight 应为 0.85 而非 1
  const mixedPrimary = onEvents.find((e) => e.modelId !== 'covenant:arcaneShip' && e.atoms &&
    e.atoms.some((a) => a.damage === 0 && a.prob > 0) && e.atoms.some((a) => a.damage > 0 && a.prob > 0));
  assert.ok(mixedPrimary, 'expected at least one mixed-branch zero-capped primary hit');
  const survivingProb = mixedPrimary.atoms!.reduce((sum, a) => sum + (a.damage > 0 ? a.prob : 0), 0);
  near(mixedPrimary.hitWeight ?? 1, survivingProb, 1e-6);

  // 对应同组（同 correlationId）的奥术附伤权重必须与主击存活分支概率完全一致
  const pairedArcane = onArcane.find((e) => e.correlationId === mixedPrimary.correlationId);
  assert.ok(pairedArcane, 'expected paired arcane proc sharing correlationId with mixed primary hit');
  near(pairedArcane.hitWeight ?? 1, survivingProb, 1e-6);
  const offTotalArcane = offArcane.reduce((sum, e) => sum + e.amount, 0);
  const onTotalArcane = onArcane.reduce((sum, e) => sum + e.amount, 0);
  assert.ok(onTotalArcane < offTotalArcane, 'arcane proc damage must decrease when crit branches are zero-capped');
});

test('[P2回归] settleDamage 等价分支输入（单分支 vs 补零概率分支）返回完全一致的 hitChance 与分布', () => {
  const dodgeTarget = buildTargetTimeline({
    hp: 1e6,
    def: 0,
    res: 0,
    defenses: [{ dodge: 0.2, types: ['physical'] }],
  }, []).at(0);
  const plainTarget = baseTargetState({ hp: 1e6, def: 0, res: 0 });

  // 含 20% 闪避：0.5 分支实际命中概率均为 0.4
  const a1 = settleDamage(physHit(), baseStats(1000), dodgeTarget, DEFAULT_FORMULA, [], 1, undefined, [{ prob: 0.5 }]);
  const a2 = settleDamage(physHit(), baseStats(1000), dodgeTarget, DEFAULT_FORMULA, [], 1, undefined, [{ prob: 0.5 }, { prob: 0 }]);
  near(a1.amount, a2.amount);
  near(a1.hitChance ?? 1, 0.4);
  near(a2.hitChance ?? 1, 0.4);
  assert.deepEqual(a1.atoms, a2.atoms);

  // 无闪避：0.5 分支实际命中概率均为 0.5
  const b1 = settleDamage(physHit(), baseStats(1000), plainTarget, DEFAULT_FORMULA, [], 1, undefined, [{ prob: 0.5 }]);
  const b2 = settleDamage(physHit(), baseStats(1000), plainTarget, DEFAULT_FORMULA, [], 1, undefined, [{ prob: 0.5 }, { prob: 0 }]);
  near(b1.amount, b2.amount);
  near(b1.hitChance ?? 1, 0.5);
  near(b2.hitChance ?? 1, 0.5);
  assert.deepEqual(b1.atoms, b2.atoms);

  // zeroCappedDamage 同步更新 hitChance：15% 清 0 + 85% 保留 -> hitChance = 0.85
  const mixed = settleDamage(
    physHit(),
    baseStats(250_000),
    plainTarget,
    DEFAULT_FORMULA,
    [{ probability: 0.15, multiplier: 1.5 }],
    1,
  );
  const capped = zeroCappedDamage(mixed, 1, true);
  near(capped.hitChance ?? 1, 0.85);
});

test('共命运父子事件关联方差：共用 50% 判定方差精确为 10,000，并端到端接入战斗引擎', () => {
  // 1) 审核人复现用例：主段 50% 造成 100 + 共命运附段同 50% 造成 100 -> E=100, Var=10,000
  const correlatedStats = damageDistributionStats([
    {
      t: 1,
      amount: 50,
      modelId: 'parent',
      hitWeight: 0.5,
      correlationId: 1,
      atoms: [{ prob: 0.5, damage: 100, type: 'physical' }],
    },
    {
      t: 1,
      amount: 50,
      modelId: 'child',
      hitWeight: 0.5,
      correlationId: 1,
      atoms: [{ prob: 0.5, damage: 100, type: 'arts', parentIndex: 0 }],
    },
  ]);
  near(correlatedStats.mean, 100);
  near(correlatedStats.variance, 10_000);
  near(correlatedStats.stdDev, 100);
  near(correlatedStats.maxHit, 100);

  // 2) 附段叠加 20% 独立闪避（条件概率 0.8）：E=90, Var = 0.5*(0.8*0.2*100^2) + 0.25*180^2 = 8,900
  const dodgedChildStats = damageDistributionStats([
    {
      t: 1,
      amount: 50,
      modelId: 'parent',
      hitWeight: 0.5,
      correlationId: 2,
      atoms: [{ prob: 0.5, damage: 100, type: 'physical' }],
    },
    {
      t: 1,
      amount: 40,
      modelId: 'child',
      hitWeight: 0.4,
      correlationId: 2,
      atoms: [{ prob: 0.4, damage: 100, type: 'arts', parentIndex: 0 }],
    },
  ]);
  near(dodgedChildStats.mean, 90);
  near(dodgedChildStats.variance, 8_900);

  // 3) 端到端战斗：开启闪避 + 奥术盟约，主击与奥术附伤共享 correlationId 且方差大于独立累加
  const sim = simulateTeamBattle({
    team: {
      members: [{
        slotId: 's0',
        role: 'subject',
        covenantIds: ['arcaneShip'],
        build: createKitBuild('char_4058_pepe', 'golden', 1),
      }],
    },
    covenantMode: 'manual',
    covenants: [{ id: 'arcaneShip', active: true, contributors: 2, stacks: 300 }],
    scenario: {
      phases: [{ kind: 'boss', tickRate: 30, duration: 20 }],
      formula: DEFAULT_FORMULA,
      rounding: DEFAULT_ROUNDING,
      target: { hp: 1e8, def: 200, res: 0, defenses: [{ dodge: 0.5, types: ['physical', 'arts'] }] },
    },
    bucketSeconds: 0,
  });
  const events = sim.members.get('s0')!.events;
  const arcaneEv = events.find((e) => e.modelId === 'covenant:arcaneShip');
  assert.ok(arcaneEv && arcaneEv.correlationId !== undefined);
  assert.ok(arcaneEv.atoms?.every((a) => a.parentIndex !== undefined));

  const corr = damageDistributionStats(events);
  const indep = damageDistributionStats(events.map(({ correlationId: _ignored, ...rest }) => rest));
  near(corr.mean, indep.mean);
  assert.ok(corr.variance > indep.variance, `correlated variance (${corr.variance}) should exceed independent (${indep.variance})`);
});
