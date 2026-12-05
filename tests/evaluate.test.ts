import test from 'node:test';
import assert from 'node:assert/strict';
import { calculate } from '../src/engine/evaluate.ts';
import { simulateTeamBattle } from '../src/engine/battle.ts';
import { allOperators, getStatFrameLoosely } from '../src/data/store.ts';
import { DEFAULT_FORMULA, DEFAULT_ROUNDING } from '../src/domain/scenario.ts';
import { roundHalfToEven } from '../src/time/quantize.ts';
import type { CovenantState, OperatorBuild } from '../src/domain/build.ts';
import type { Phase, ScenarioProfile } from '../src/domain/scenario.ts';
import type { TeamInput } from '../src/domain/team.ts';
import { emptySkillScheme } from '../src/domain/build.ts';

const pickOperator = (): { id: string; name: string } => {
  for (const op of allOperators()) {
    if (op.id === 'char_610_acfend' && getStatFrameLoosely(op.id, 2, 60)) {
      return { id: op.id, name: op.name };
    }
  }
  throw new Error('数据集中找不到可用干员');
};

const makeBuild = (id: string, over: Partial<OperatorBuild> = {}): OperatorBuild => ({
  operatorId: id, state: 'normal', level: 60, elite: 2,
  modules: [], potential: 0, equipment: [], skillScheme: emptySkillScheme(), ...over,
});

const solo = (id: string, over: Partial<OperatorBuild> = {}): TeamInput => ({
  members: [{ slotId: 'subject', build: makeBuild(id, over), role: 'subject' }],
});

const makeScenario = (phases: readonly Phase[], def = 0, res = 0): ScenarioProfile => ({
  phases, target: { def, res, hp: 1e9 },
  rounding: DEFAULT_ROUNDING, formula: DEFAULT_FORMULA,
});

const wave = (d = 100): Phase => ({ kind: 'wave', tickRate: 30, duration: d });
const boss = (d = 100): Phase => ({ kind: 'boss', tickRate: 20, duration: d });

test('端到端：普通攻击产出正 DPS 且拆账完整', () => {
  const op = pickOperator();
  const r = calculate({ team: solo(op.id), scenario: makeScenario([wave(100)]) });
  assert.equal(r.operator.id, op.id);
  assert.ok(r.overall.sustained > 0);
  assert.ok(r.overall.hits > 50);
  assert.ok(r.byType.physical > 0);
  assert.equal(r.byModel[0]?.modelId, 'attack.normal');
  const sum = Object.values(r.byType).reduce((a, b) => a + b, 0);
  assert.ok(Math.abs(sum - r.overall.totalDamage) < 1e-6);
});

test('byModel 输出每个攻击模型的伤害与占比', () => {
  const op = pickOperator();
  const r = calculate({ team: solo(op.id), scenario: makeScenario([wave(30)]) });
  assert.ok(r.byModel.length > 0);
  assert.ok(Math.abs(r.byModel.reduce((a, m) => a + m.share, 0) - 1) < 1e-9);
  assert.ok(r.byModel.every((m) => Number.isFinite(m.share) && m.share >= 0 && m.share <= 1));
});

test('DPS 与 atk/interval 一致（误差来自帧量化）', () => {
  const op = pickOperator();
  const r = calculate({ team: solo(op.id), scenario: makeScenario([wave(200)]) });
  const frame = getStatFrameLoosely(op.id, 2, 60)!;
  const atk = roundHalfToEven(frame.atk * 1.1); // 自持有养成 +10%（战前乘算，取整）
  const iv = Math.ceil(frame.baseAttackTime * 30) / 30;
  const expected = atk / iv;
  assert.ok(Math.abs(r.overall.sustained - expected) / expected < 0.05);
});

test('提高目标防御会降低物理 DPS', () => {
  const op = pickOperator();
  const soft = calculate({ team: solo(op.id), scenario: makeScenario([wave(60)], 0) });
  const hard = calculate({ team: solo(op.id), scenario: makeScenario([wave(60)], 2000) });
  assert.ok(hard.overall.sustained < soft.overall.sustained);
  assert.ok(hard.overall.sustained > 0);
  assert.equal(hard.target?.def, 2000);
});

test('盟约「精准」按层数提升攻击力', () => {
  const team: TeamInput = { members: [{ ...solo('char_113_cqbw').members[0]!, covenantIds: ['preciShip'] }] };
  const none = calculate({ team, scenario: makeScenario([wave(60)]) });
  const cov: CovenantState[] = [{ id: 'preciShip', stacks: 100, active: true, contributors: 2 }];
  const buffed = calculate({ team, scenario: makeScenario([wave(60)]), covenants: cov });
  const expected = 1 + 1.3; // 自持有 +10% 是战前乘算；精准 +130% 是战中乘区
  assert.ok(Math.abs(buffed.overall.sustained / none.overall.sustained - expected) < 0.02);
});

test('奥术产出附加法术伤害且不递归', () => {
  const team = solo('char_113_cqbw');
  const cov: CovenantState[] = [{ id: 'arcaneShip', stacks: 50, active: true, contributors: 2 }];
  const scenario = makeScenario([wave(60)]);
  const outsider = calculate({ team, scenario, covenants: cov });
  const r = calculate({ team: { members: [{ ...team.members[0]!, covenantIds: ['arcaneShip'] }] }, scenario, covenants: cov });
  assert.equal(outsider.byType.arts, 0);
  assert.ok(r.byType.arts > 0);
  const ratio = r.byType.arts / r.overall.totalDamage;
  assert.ok(ratio > 0.2 && ratio < 0.55, `arts ratio=${ratio}`);
  assert.ok(r.byModel.some((m) => m.modelId.includes('arcaneShip')));
});

test('奥术附伤按实时攻击力结算，三人减法抗保留小数并封顶 100 点', () => {
  const team: TeamInput = { members: [{ ...solo(pickOperator().id).members[0]!, covenantIds: ['arcaneShip'] }] };
  const scenario = makeScenario([boss(40)]);
  const atk = simulateTeamBattle({ team, scenario }).members.get('subject')!.panel.atStart.atk;
  for (const [stacks, contributors, res, effectiveRes] of [[668, 2, 0, 0], [668, 3, 80, 16.6], [1_500, 3, 120, 20]] as const) {
    const run = simulateTeamBattle({
      team, scenario: { ...scenario, target: { ...scenario.target, res } },
      covenantMode: 'manual', covenants: [{ id: 'arcaneShip', active: true, stacks, contributors }],
      customBuffs: [
        { id: 'atk', kind: 'atkAdd', value: 10_366 - atk, scope: { mode: 'all' } },
        { id: 'aspd', kind: 'aspd', value: 500, scope: { mode: 'all' } },
      ],
    }).members.get('subject')!;
    assert.equal(run.panel.atStart.atk, 10_366);
    const arcane = run.events.filter(({ modelId }) => modelId === 'covenant:arcaneShip').at(-1)!;
    const expected = 10_366 * (0.2 + 0.004 * stacks) * (1 - effectiveRes / 100);
    assert.ok(Math.abs(arcane.amount - expected) < 1e-8, `${stacks} 层：${arcane.amount} != ${expected}`);
  }
});

test('三坚守按伤害来源和 5 秒窗口结算，也支持木桩覆盖率', () => {
  const op = pickOperator();
  const cov: CovenantState[] = [{ id: 'steadShip', stacks: 10, active: true, contributors: 3 }];
  const team: TeamInput = { members: [{ ...solo(op.id).members[0]!, covenantIds: ['steadShip'] }] };
  const scenario = makeScenario([wave(10)]);
  const input = { team, scenario, covenants: cov, bucketSeconds: 1 };

  const baseline = calculate({ ...input, scenario: { ...scenario, battle: { steadfastUptime: 0 } } });
  assert.equal(baseline.target?.fragility.physical, 0);

  const defaultCoverage = calculate(input);
  assert.equal(defaultCoverage.target?.fragility.physical, 40);
  assert.ok(!defaultCoverage.warnings.some((warning) => warning.includes('三坚守')));

  const estimated = calculate({ ...input, scenario: { ...scenario, battle: { steadfastUptime: 0.5 } } });
  assert.equal(estimated.target?.fragility.physical, 20);

  const recorded = calculate({ ...input, scenario: { ...scenario, battle: { steadfastUptime: 1, events: [
    { kind: 'hit-by', at: 2, slotId: 'subject', target: 0 },
    { kind: 'hit-by', at: 4, slotId: 'subject', target: 1 },
  ] } } });
  for (const [i, base] of baseline.series!.entries()) {
    const factor = i >= 2 && i < 7 ? 1.4 : 1;
    assert.ok(Math.abs(recorded.series![i]!.damage - base.damage * factor) < 1e-6);
  }
});

test('道中 30fps 与 Boss 20fps 的 DPS 接近但不完全相同', () => {
  const op = pickOperator();
  const w = calculate({ team: solo(op.id), scenario: makeScenario([wave(100)]) });
  const b = calculate({ team: solo(op.id), scenario: makeScenario([boss(100)]) });
  assert.ok(w.overall.sustained > 0 && b.overall.sustained > 0);
  assert.ok(Math.abs(w.overall.sustained - b.overall.sustained) / w.overall.sustained < 0.15);
});

test('混合相位会同时给出两段指标', () => {
  const op = pickOperator();
  const r = calculate({ team: solo(op.id), scenario: makeScenario([wave(100), boss(150)]) });
  assert.equal(r.phases.wave.duration, 100);
  assert.equal(r.phases.boss.duration, 150);
  assert.ok(r.phases.boss.sustained > 0);
  assert.equal(r.overall.duration, 250);
});

test('部分实现的六人盟约和装备会出现在 warnings', () => {
  const op = pickOperator();
  const cov: CovenantState[] = [{ id: 'iberiaShip', stacks: 10, active: true, contributors: 6 }];
  const r = calculate({
    // 英雄策略（band）已移出装备表，这里用真实且未建模的装备。
    team: solo(op.id, { equipment: [{ source: 'slot', itemId: 'gear_叙拉古正装', grade: 1 }] }),
    scenario: makeScenario([wave(30)]),
    covenants: cov,
  });
  assert.ok(r.warnings.some((w) => w.includes('伊比利亚六人') && w.includes('减速和弹射未建模')));
  assert.ok(r.warnings.some((w) => w.includes('叙拉古')));
});
