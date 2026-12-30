import assert from 'node:assert/strict';
import test from 'node:test';
import { calculate, calculateTeam, calculateTeamWithPeaks, createKitBuild, DEFAULT_FORMULA, DEFAULT_ROUNDING } from '../src/index.ts';
import type { CalculateInput } from '../src/index.ts';
import { prepareDamageRun } from '../src/engine/battle.ts';
import { shuffledDraws } from '../src/engine/sampling/random.ts';

function input(duration: number, hp = 1e9, stacks = 40): CalculateInput {
  return {
    sampling: 'medium', includeSkillRounds: true, covenantMode: 'manual',
    covenants: [{ id: 'swiftShip', active: true, stacks, contributors: 2 }],
    team: { members: [
      { slotId: 'a', role: 'subject', build: createKitBuild('char_1050_chen3', 'golden', 3) },
    ] },
    scenario: { phases: [{ kind: 'boss', duration, tickRate: 20 }],
      target: { hp, def: 700, res: 35 }, formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING },
  };
}

function near(a: number, b: number) {
  assert.ok(Math.abs(a - b) < 1e-6, a + ' vs ' + b);
}

test('探针跳过无受益人、必定触发、未关技和击杀后的判定', () => {
  for (const config of [input(55, 1e9, 39), input(55, 1e9, 240), input(20), input(120, 1)]) {
    assert.deepEqual(calculate(config), calculate({ ...config, sampling: 'off' }));
  }
});

test('单次回技精确加权且保留独立的代表排轴，失败路径不进入平均击杀时间', () => {
  const config = input(55, 85000);
  const report = calculate(config);
  const stats = report.sampling!;
  assert.equal(stats.method, 'exact');
  assert.equal(stats.samples, 2);
  near(stats.clearProbability, .34);
  near(stats.meanClearDuration!, 49.65);
  near(stats.combatDuration, 49.65 * .34 + 55 * .66);
  const run = prepareDamageRun(config);
  const success = run(() => 0).get('a')!, miss = run(() => .99).get('a')!;
  near(stats.member.battleDamage, success * .34 + miss * .66);
  near(stats.member.steadyDps * stats.combatDuration, stats.member.battleDamage);
  near(stats.member.battleDps * 55, stats.member.battleDamage);
  assert.equal(stats.representativeCleared, false);
  near(report.metrics.battleDamage, miss);
  near(report.series!.reduce((s,b) => s + b.damage, 0), miss);
  assert.deepEqual(report.battle.skillCasts, [13]);
});

test('期望判定次数不构成深度上限，续开产生第三个叶子', () => {
  const report = calculate(input(75));
  assert.equal(report.sampling!.effectiveDraws, 1);
  assert.equal(report.sampling!.samples, 3);
  assert.equal(report.sampling!.method, 'exact');
});

test('独立轮次分别停表，枚举深度溢出整批退回固定种子 MC', () => {
  const config = input(75);
  const rounds = { ...config, sampling: 'low' as const, scenario: { ...config.scenario,
    phases: [...config.scenario.phases, ...config.scenario.phases], battle: { resetEachPhase: true } } };
  const stats = calculate(rounds).sampling!;
  assert.equal(stats.effectiveDraws, 2);
  assert.equal(stats.method, 'mc');
  assert.equal(stats.samples, stats.budget);
  const finite = input(100, 85000);
  const reset = { ...finite, scenario: { ...finite.scenario, battle: { resetEachPhase: true },
    phases: [...finite.scenario.phases, ...finite.scenario.phases] } };
  const result = calculate(reset);
  assert.equal(result.sampling!.clearProbability, 1);
  near(result.sampling!.combatDuration, calculate(finite).sampling!.combatDuration * 2);
  const ranges = result.sampling!.representativeRanges;
  assert.equal(ranges.length, 2);
  assert.ok(ranges[0]!.clearedAt! < 100 && ranges[1]!.clearedAt! > 100);
  near(ranges[0]!.clearedAt! + ranges[1]!.clearedAt! - 100, result.battle.combatDuration);
  assert.ok(result.battle.skillCasts.includes(113));
  assert.ok(result.battle.skillCasts.every(t => t % 100 < 75));
  assert.ok(result.observedSkillRounds!.some(r => r.endedByClear));
});

test('按人洗牌可复现且每行恰好覆盖全部分层', () => {
  const draws = shuffledDraws(12, 12345);
  const rows = Array.from({ length: 12 }, (_, i) => {
    const draw = draws(i);
    return [draw('a', 'own'), draw('a', 'team'), draw('b', 'team'), draw('a', 'own')];
  });
  for (let j = 0; j < 4; j++) assert.equal(new Set(rows.map(row => Math.floor(row[j]! * 12))).size, 12);
});

test('双档多成员 MC 各分项守恒，代表回放和统计全量可复现', () => {
  const config = input(180);
  const team: CalculateInput = { ...config, sampling: 'low', team: { members: [
    { ...config.team.members[0]!, covenantIds: ['swiftShip'] },
    { slotId: 'b', role: 'support', build: createKitBuild('char_4037_demetr', 'golden', 1) },
  ] } };
  const result = calculateTeamWithPeaks(team, [5]);
  assert.deepEqual(result, calculateTeamWithPeaks(team, [5]));
  const a = result.reports.get('a')!.sampling!, b = result.reports.get('b')!.sampling!;
  assert.equal(a.method, 'mc');
  assert.equal(a.representativeIndex, b.representativeIndex);
  near(a.team.steadyDps, a.member.steadyDps + b.member.steadyDps);
  near(a.member.share + b.member.share, 1);
  for (const { member } of [a, b]) {
    near(member.battleDamage, Object.values(member.byType).reduce((s,v) => s + v, 0));
    near(member.battleDamage, member.byModel.reduce((s,v) => s + v.damage, 0));
  }
  assert.deepEqual(calculateTeam(team).get('a')!.sampling, a);
});
