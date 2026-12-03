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
 *   activeDps / steadyDps  —— 与窗口长度、分桶长度都无关
 *   battleDps              —— 允许变化（它本来就等于总伤 ÷ 时长）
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
  assert.deepEqual(peakDamageWindow(events, 1, 0, 5), {
    start: 1.2, end: 2.2, damage: 220, dps: 220,
  });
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
  }, [5]);
  assert.equal(peaks[0]!.end - peaks[0]!.start, 5);
  assert.ok(peaks[0]!.dps > 0);
  const individual = [...reports.values()].map((report) => report.overall.peakBurst);
  assert.ok(Math.abs(peaks[0]!.dps - Math.max(...individual)) < 1e-8);
  assert.ok(peaks[0]!.dps < individual.reduce((sum, dps) => sum + dps, 0));
});

test('steadyDps / activeDps 与观测窗口无关', () => {
  const a = run(200);
  const b = run(400);
  const c = run(800);

  // 技能内速率：只要 buff 不变，必须逐位相等
  assert.ok(Math.abs(a.metrics.activeDps - b.metrics.activeDps) < 1e-6);
  assert.ok(Math.abs(b.metrics.activeDps - c.metrics.activeDps) < 1e-6);

  // 稳态：周期由模型自身给出，同样必须相等
  assert.ok(Math.abs(a.metrics.steadyDps - b.metrics.steadyDps) < 1e-6);
  assert.ok(Math.abs(b.metrics.steadyDps - c.metrics.steadyDps) < 1e-6);

  // 周期本身与窗口无关
  assert.ok(Math.abs(a.metrics.period - 91) < 1e-9);
  assert.ok(Math.abs(a.metrics.coverage - 35 / 91) < 1e-9);
});

test('battleDps 是唯一允许随窗口变化的口径', () => {
  const a = run(200);
  // 覆盖率 < 100% ⇒ 整场平均必然低于稳态
  assert.ok(a.metrics.coverage < 1);
  assert.ok(a.metrics.battleDps < a.metrics.steadyDps);
  // 旧字段 sustained 的语义就是 battleDps
  assert.ok(Math.abs(a.overall.sustained - a.metrics.battleDps) < 1e-9);
});

test('steadyDps = activeDps × coverage', () => {
  const r = run(400);
  assert.ok(Math.abs(r.metrics.steadyDps - r.metrics.activeDps * r.metrics.coverage) < 1e-9);
});

test('无限持续技能：无周期，稳态 = 技能内', () => {
  const r = calculate({
    team: solo(),
    scenario: scenario(400),
    activeSkill: 'sbell2.s2.r4',
    bucketSeconds: 0,
  });
  assert.equal(r.metrics.period, Infinity);
  assert.equal(r.metrics.coverage, 1);
  assert.ok(Math.abs(r.metrics.steadyDps - r.metrics.activeDps) < 1e-9);
  // 技能内 = 冰锥本体 + 积雪 20%/s
  assert.ok(r.metrics.activeDps > 1200 && r.metrics.activeDps < 1600, `activeDps=${r.metrics.activeDps}`);
});

test('分桶长度不影响任何汇总量', () => {
  const a = calculate({ team: solo(), scenario: scenario(300), activeSkill: 'sbell2.s3.r4', bucketSeconds: 1 });
  const b = calculate({ team: solo(), scenario: scenario(300), activeSkill: 'sbell2.s3.r4', bucketSeconds: 25 });

  assert.ok(Math.abs(a.overall.totalDamage - b.overall.totalDamage) < 1e-9);
  assert.ok(Math.abs(a.metrics.steadyDps - b.metrics.steadyDps) < 1e-9);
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
