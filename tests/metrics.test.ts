import test from 'node:test';
import assert from 'node:assert/strict';
import { calculate, calculateTeamWithPeaks } from '../src/engine/evaluate.ts';
import { damageBuckets, peakDamageWindow } from '../src/engine/aggregate.ts';
import { DEFAULT_FORMULA, DEFAULT_ROUNDING } from '../src/domain/scenario.ts';
import type { Phase, ScenarioProfile } from '../src/domain/scenario.ts';
import type { OperatorBuild } from '../src/domain/build.ts';
import { emptySkillScheme } from '../src/domain/build.ts';
import type { TeamInput } from '../src/domain/team.ts';
import { createKitBuild } from '../src/data/kits.ts';

/**
 * 这一组测试锁死一个 bug 类：
 *   「DPS 随观测窗口变化」
 *
 * 结论必须满足：
 *   activeDps / cycleDps  —— 与窗口长度、分桶长度都无关
 *   steadyDps / battleDps —— 随实际交战或观测长度变化
 */

const SBELL2 = 'char_1046_sbell2';

const build = (over: Partial<OperatorBuild> = {}): OperatorBuild => ({
  operatorId: SBELL2,
  state: 'normal',
  level: 1,
  elite: 2,
  moduleStage: 0,
  modules: [],
  potential: 0,
  equipment: [],
  skillScheme: emptySkillScheme(),
  ...over,
});

const solo = (over: Partial<OperatorBuild> = {}): TeamInput => ({
  members: [{ slotId: 'subject', build: build(over), role: 'subject' }],
});

const wave = (d: number): Phase => ({ kind: 'wave', tickRate: 30, duration: d });

const scenario = (d: number): ScenarioProfile => ({
  phases: [wave(d)],
  target: { def: 0, res: 0, hp: 1e9 },
  rounding: DEFAULT_ROUNDING,
  formula: DEFAULT_FORMULA,
});

const run = (d: number, extra: Record<string, unknown> = {}) =>
  calculate({
    team: solo(),
    scenario: scenario(d),
    activeSkill: 'sbell2.s3.r4',
    bucketSeconds: 0,
    ...extra,
  });

test('峰值窗口沿时间轴滑动，并排除右边界同帧命中', () => {
  const events = [
    { t: 1.2, amount: 100, modelId: 'a' },
    { t: 1.8, amount: 120, modelId: 'b' },
    { t: 2.2, amount: 50, modelId: 'b' },
  ];
  const included: typeof events = [];
  assert.deepEqual(peakDamageWindow(events, 1, 0, 5, (event) => included.push(event)), {
    start: 1.2, end: 2.2, damage: 220, dps: 220,
  });
  assert.deepEqual(included, events.slice(0, 2));
  assert.deepEqual(peakDamageWindow(events, 1, 1.3, 2.5), {
    start: 1.5, end: 2.5, damage: 170, dps: 170,
  });
});

test('全队峰值使用同一个窗口，错开的技能峰值不相加', () => {
  const members = [35, 70].map((value, i) => ({
    slotId: String(i), role: 'support' as const,
    build: { ...createKitBuild('char_4064_mlynar', 'golden', 3),
      skillScheme: { mode: 'auto' as const, rules: [{ skillIndex: 3 as const, trigger: 'time' as const, value }] } },
  }));
  const { reports, peaks } = calculateTeamWithPeaks({
    team: { members }, scenario: scenario(105), peakWindow: 5,
  }, [1, 5]);
  const fiveSeconds = peaks.find(({ seconds }) => seconds === 5)!;
  assert.equal(fiveSeconds.end - fiveSeconds.start, 5);
  assert.ok(fiveSeconds.dps > 0);
  const individual = [...reports.values()].map((report) => report.overall.peakBurst);
  assert.ok(Math.abs(fiveSeconds.dps - Math.max(...individual)) < 1e-8);
  assert.ok(fiveSeconds.dps < individual.reduce((sum, dps) => sum + dps, 0));
  assert.deepEqual(peaks.map(({ seconds }) => seconds), [1, 5]);
  for (const peak of peaks) {
    const damage = Object.values(peak.damageBySlot);
    assert.equal(damage.length, 2);
    assert.ok(damage.includes(0));
    assert.ok(Math.abs(damage.reduce((sum, amount) => sum + amount, 0) / peak.seconds - peak.dps) < 1e-8);
  }
});

test('cycleDps / activeDps 与观测窗口无关', () => {
  const a = run(200);
  const b = run(400);
  const c = run(800);

  // 技能内速率：只要 buff 不变，必须逐位相等
  assert.ok(Math.abs(a.metrics.activeDps - b.metrics.activeDps) < 1e-6);
  assert.ok(Math.abs(b.metrics.activeDps - c.metrics.activeDps) < 1e-6);

  // 稳态：周期由模型自身给出，同样必须相等
  assert.ok(Math.abs(a.metrics.cycleDps - b.metrics.cycleDps) < 1e-6);
  assert.ok(Math.abs(b.metrics.cycleDps - c.metrics.cycleDps) < 1e-6);

  // 周期本身与窗口无关
  assert.ok(Math.abs(a.metrics.period - 91) < 1e-9);
  assert.ok(Math.abs(a.metrics.coverage - 35 / 91) < 1e-9);
});

test('未击破目标的实战稳态 DPS 等于整场平均', () => {
  const a = run(200);
  assert.ok(a.metrics.coverage < 1);
  assert.equal(a.battle.combatDuration, 200);
  assert.equal(a.metrics.steadyDps, a.metrics.battleDamage / 200);
  assert.equal(a.metrics.steadyDps, a.metrics.battleDps);
  assert.equal(a.overall.sustained, a.metrics.battleDps);
});

test('击破取最后一个目标的倒下时刻，全队共用分母', () => {
  const members = ['char_618_acrbot', 'char_4133_logos'].map((id) => ({ slotId: id, role: 'support' as const,
    build: createKitBuild(id, 'normal', 1, null) }));
  const observe = (hp: number, targetCount: number, phases: readonly Phase[], resetEachPhase = false) => [
    ...calculateTeamWithPeaks({ team: { members }, scenario: { ...scenario(13), phases,
      target: { hp, def: 0, res: 0 }, battle: { targetCount, resetEachPhase } } }, []).reports.values(),
  ];
  const phase: Phase = { kind: 'boss', tickRate: 20, duration: 13 };
  for (const [hp, count, phases, reset, seconds] of [
    [1, 1, [phase], false, 0.05],
    [5000, 1, [phase], false, 3.2],
    [5000, 2, [phase], false, 6.4],
    [5000, 1, [phase, phase], true, 6.4],
    [5000, 1, [phase, phase], false, 3.2],
  ] as const) {
    const reports = observe(hp, count, phases, reset);
    for (const report of reports) {
      assert.ok(Math.abs(report.battle.combatDuration - seconds) < 1e-9);
      assert.ok(Math.abs(report.metrics.steadyDps - report.metrics.battleDamage / seconds) < 1e-9);
    }
  }
});

test('cycleDps = activeDps × coverage', () => {
  const r = run(400);
  assert.ok(Math.abs(r.metrics.cycleDps - r.metrics.activeDps * r.metrics.coverage) < 1e-9);
});

test('无限持续技能：无周期，理论周期速率等于技能内', () => {
  const r = calculate({
    team: solo(),
    scenario: scenario(400),
    activeSkill: 'sbell2.s2.r4',
    bucketSeconds: 0,
  });
  assert.equal(r.metrics.period, Infinity);
  assert.equal(r.metrics.coverage, 1);
  assert.ok(Math.abs(r.metrics.cycleDps - r.metrics.activeDps) < 1e-9);
  // 技能内 = 冰锥本体 + 积雪 20%/s
  assert.ok(r.metrics.activeDps > 1200 && r.metrics.activeDps < 1600, `activeDps=${r.metrics.activeDps}`);
});

test('分桶长度不影响任何汇总量', () => {
  const a = calculate({ team: solo(), scenario: scenario(300), activeSkill: 'sbell2.s3.r4', bucketSeconds: 1 });
  const b = calculate({ team: solo(), scenario: scenario(300), activeSkill: 'sbell2.s3.r4', bucketSeconds: 25 });

  assert.ok(Math.abs(a.overall.totalDamage - b.overall.totalDamage) < 1e-9);
  assert.ok(Math.abs(a.metrics.cycleDps - b.metrics.cycleDps) < 1e-9);
  assert.ok(Math.abs(a.metrics.activeDps - b.metrics.activeDps) < 1e-9);
  // 只有曲线不同
  assert.ok((a.series?.length ?? 0) !== (b.series?.length ?? 0));
});

test('maxHit 记录单次命中上限，不是整场多段合计', () => {
  const r = run(200);
  assert.ok(r.maxHit > 0);
  assert.ok(r.maxHit <= r.overall.totalDamage);
});

test('帧边界命中进入下一帧，战斗末端不会多出空帧', () => {
  const hit = (t: number, amount: number) => ({ t, amount, type: 'physical' as const, modelId: 'test' });
  const frames = damageBuckets([hit(0, 1), hit(0.149, 2), hit(3 / 20, 4), hit(0.2, 8), hit(0.3, 16)], 0.3, 1 / 20);
  assert.deepEqual(frames.map((frame) => frame.damage), [1, 0, 2, 4, 8, 0]);
  assert.equal(frames.at(-1)?.end, 0.3);
});
