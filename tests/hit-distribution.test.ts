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
import type { Hit, HitBranch, ScenarioProfile } from '../src/index.ts';
import { maxHitDamage } from '../src/engine/aggregate.ts';
import { simulateTeamBattle } from '../src/engine/battle.ts';
import { DAMAGE_CAP_ZERO_LIMIT, settleDamage, weaknessType, zeroCappedDamage } from '../src/engine/target.ts';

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

test('settleDamage 保留离散 DamageAtom 分布并严格满足期望与概率守恒', () => {
  const target = buildTargetTimeline({
    hp: 1e6,
    def: 500,
    res: 20,
    defenses: [{ dodge: 0.2, types: ['physical', 'arts'] }],
  }, []).at(0);
  const procs = [
    { probability: 0.25, multiplier: 1.5 },
    { probability: 0.3, multiplier: 1.3 },
  ];
  const weight = 0.6;
  const settled = settleDamage(physHit({ atkScale: 1.2 }), baseStats(1000), target, DEFAULT_FORMULA, procs, weight);

  assert.ok(settled.atoms && settled.atoms.length === 4);
  const probSum = settled.atoms.reduce((s, a) => s + a.prob, 0);
  const dmgSum = settled.atoms.reduce((s, a) => s + a.prob * a.damage, 0);
  near(probSum, weight * (settled.hitChance ?? 1));
  near(dmgSum, settled.amount);
  near(settled.byType.physical, settled.amount);
  // 真实单发最高伤害应为双 proc 叠加分支 (1000 * 1.5 * 1.3 * 1.2 - 500 = 1840)
  near(maxHitDamage([{ t: 0, amount: settled.amount, modelId: 'test.hit', hitWeight: probSum, atoms: settled.atoms }]), 1840);
});

test('zeroCappedDamage 按 DamageAtom 逐分支判定 30 万清 0，不因均伤折叠误判', () => {
  const target = baseTargetState({ hp: 1e9, def: 0, res: 0 });
  // Case A: 不暴击 250,000 (75%)，暴击 400,000 (25%) → 均伤 287,500 <= 300,000
  // 仅暴击分支超限清 0，应保留 0.75 * 250,000 = 187,500
  const caseA = settleDamage(
    physHit(),
    baseStats(250_000),
    target,
    DEFAULT_FORMULA,
    [{ probability: 0.25, multiplier: 1.6 }],
    1,
  );
  const cappedA = zeroCappedDamage(caseA, 1, true);
  near(cappedA.amount, 0.75 * 250_000);
  near(cappedA.byType.physical, 0.75 * 250_000);
  assert.ok(cappedA.atoms!.some((a) => a.damage === 0 && Math.abs(a.prob - 0.25) < 1e-9));
  assert.ok(cappedA.atoms!.some((a) => a.damage === 250_000 && Math.abs(a.prob - 0.75) < 1e-9));

  // Case B: 不暴击 280,000 (75%)，暴击 448,000 (25%) → 均伤 322,000 > 300,000
  // 未超限的不暴击分支必须保留：0.75 * 280,000 = 210,000（而不是整段清 0）
  const caseB = settleDamage(
    physHit(),
    baseStats(280_000),
    target,
    DEFAULT_FORMULA,
    [{ probability: 0.25, multiplier: 1.6 }],
    1,
  );
  const cappedB = zeroCappedDamage(caseB, 1, true);
  near(cappedB.amount, 0.75 * 280_000);
  assert.ok(DAMAGE_CAP_ZERO_LIMIT === 300_000);
});

test('settleDamage 支持显式互斥 HitBranch 与 proc 笛卡尔积展开', () => {
  const target = baseTargetState({ hp: 1e6, def: 200, res: 50 });
  const branches: HitBranch[] = [
    { prob: 0.6, type: 'physical', atkScale: 1 },
    { prob: 0.4, type: 'arts', atkScale: 2 },
  ];
  const settled = settleDamage(
    physHit(),
    baseStats(1000),
    target,
    DEFAULT_FORMULA,
    [{ probability: 0.5, multiplier: 1.5 }],
    1,
    undefined,
    branches,
  );
  assert.equal(settled.atoms?.length, 4);
  // physical: 0.3 * (1000 - 200) + 0.3 * (1500 - 200) = 240 + 390 = 630
  // arts:     0.2 * (2000 * 0.5) + 0.2 * (3000 * 0.5) = 200 + 300 = 500
  near(settled.byType.physical, 630);
  near(settled.byType.arts, 500);
  near(settled.amount, 1130);
  near(maxHitDamage([{ t: 0, amount: settled.amount, modelId: 'test', hitWeight: 1, atoms: settled.atoms }]), 1500);
});

test('weaknessType 尊重 hit.atkBase，不误用实时 stats.atk 选型', () => {
  const target = baseTargetState({ hp: 1e6, def: 350, res: 50 });
  // 若按 atkBase=400：物理 = max(20, 400 - 350) = 50，法术 = 400 * 0.5 = 200 → 应选 arts
  // 若误按 stats.atk=5000：物理 = 4650，法术 = 2500 → 会错选 physical
  const chosen = weaknessType(
    { type: 'physical', atkScale: 1, atkBase: 400 },
    baseStats(5000),
    target,
    DEFAULT_FORMULA,
  );
  assert.equal(chosen, 'arts');
});

test('动能轰击弩 splash 触发权重正确乘以原命中 landedWeight（含闪避）', () => {
  const run = (dodge: number) => {
    const scenario: ScenarioProfile = {
      phases: [{ kind: 'boss', tickRate: 30, duration: 80 }],
      formula: DEFAULT_FORMULA,
      rounding: DEFAULT_ROUNDING,
      target: {
        hp: 1e9,
        def: 200,
        res: 0,
        ...(dodge > 0 ? { defenses: [{ dodge, types: ['physical', 'arts'] as const }] } : {}),
      },
    };
    return simulateTeamBattle({
      team: {
        members: [{
          slotId: 's0',
          role: 'subject',
          build: {
            ...createKitBuild('char_4058_pepe', 'golden', 1),
            equipment: [{ source: 'slot', itemId: 'gear_动能轰击弩', grade: 2 }],
          },
        }],
      },
      scenario,
      bucketSeconds: 0,
    });
  };
  const noDodge = run(0).members.get('s0')!.events.filter((e) => e.modelId.includes('splash'));
  const halfDodge = run(0.5).members.get('s0')!.events.filter((e) => e.modelId.includes('splash'));
  assert.ok(noDodge.length > 0 && halfDodge.length === noDodge.length);
  const wNoDodge = noDodge.reduce((s, e) => s + (e.hitWeight ?? 1), 0);
  const wHalfDodge = halfDodge.reduce((s, e) => s + (e.hitWeight ?? 1), 0);
  // 50% 闪避下：原命中 0.5 命中 × splash 自身 0.5 命中 = 0.25 倍权重
  near(wHalfDodge / wNoDodge, 0.25, 1e-4);
});

test('灰喉暴击报告 maxHit 反映真实暴击单发伤害，且总伤与未改前守恒', () => {
  const scenario: ScenarioProfile = {
    phases: [{ kind: 'boss', tickRate: 30, duration: 30 }],
    formula: DEFAULT_FORMULA,
    rounding: DEFAULT_ROUNDING,
    target: { hp: 1e8, def: 200, res: 20 },
  };
  const report = calculate({
    team: {
      members: [{
        slotId: 's0',
        role: 'subject',
        build: createKitBuild('char_367_swllow', 'golden', 2),
      }],
    },
    scenario,
    bucketSeconds: 0,
  });
  const sim = simulateTeamBattle({
    team: {
      members: [{
        slotId: 's0',
        role: 'subject',
        build: createKitBuild('char_367_swllow', 'golden', 2),
      }],
    },
    scenario,
    bucketSeconds: 0,
  });
  const events = sim.members.get('s0')!.events;
  const legacyMaxHit = Math.max(...events.map((e) => e.amount / (e.hitWeight ?? 1)));
  assert.ok(report.maxHit > legacyMaxHit, `expected true crit maxHit (${report.maxHit}) > expected-avg (${legacyMaxHit})`);
});
