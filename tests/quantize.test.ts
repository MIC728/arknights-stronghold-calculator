import test from 'node:test';
import assert from 'node:assert/strict';
import { snapIntervalSeconds, snapTimeSeconds, applyRounding } from '../src/time/quantize.ts';
import { createClock, phaseWindows } from '../src/time/clock.ts';
import type { ScenarioProfile } from '../src/domain/scenario.ts';
import { DEFAULT_FORMULA, DEFAULT_ROUNDING } from '../src/domain/scenario.ts';

const scenario = (phases: ScenarioProfile['phases']): ScenarioProfile => ({
  phases,
  target: { def: 0, res: 0, hp: 1e9 },
  rounding: DEFAULT_ROUNDING,
  formula: DEFAULT_FORMULA,
});

test('applyRounding 对浮点误差不敏感', () => {
  assert.equal(applyRounding(34.0000000001, 'ceil'), 34);
  assert.equal(applyRounding(34.0001, 'ceil'), 35);
  assert.equal(applyRounding(34.6, 'floor'), 34);
  assert.equal(applyRounding(34.5, 'round'), 35);
});

test('同一个间隔在 30fps / 20fps 下量化结果不同', () => {
  const a = snapIntervalSeconds(1.143, 30, 'ceil');
  const b = snapIntervalSeconds(1.143, 20, 'ceil');
  assert.equal(a, 35 / 30);
  assert.equal(b, 23 / 20);
  assert.notEqual(Number(a.toFixed(6)), Number(b.toFixed(6)));
});

test('整数帧不因浮点被多进一帧', () => {
  assert.equal(snapIntervalSeconds(1.6, 30, 'ceil'), 1.6);
  assert.equal(snapIntervalSeconds(1.6, 20, 'ceil'), 1.6);
  assert.equal(snapIntervalSeconds(0.5, 30, 'ceil'), 0.5);
});

test('snapTimeSeconds 对齐到帧', () => {
  assert.equal(snapTimeSeconds(1.01, 30), 1 / 30 * Math.round(1.01 * 30));
  assert.equal(snapTimeSeconds(1.01, 20), 1 / 20 * Math.round(1.01 * 20));
});

test('时钟随相位切换帧率', () => {
  const s = scenario([
    { kind: 'wave', tickRate: 30, duration: 100 },
    { kind: 'boss', tickRate: 20, duration: 150 },
  ]);
  const clock = createClock(s, s.rounding);
  assert.equal(clock.tickRateAt(50), 30);
  assert.equal(clock.tickRateAt(120), 20);
  assert.equal(clock.totalDuration, 250);
  // 默认策略是 round（实测校准）：1.143×30=34.29→34；1.143×20=22.86→23
  assert.equal(clock.snapInterval(1.143, 50), 34 / 30);
  assert.equal(clock.snapInterval(1.143, 120), 23 / 20);
});

test('phaseWindows 合并相邻同相位', () => {
  const s = scenario([
    { kind: 'wave', tickRate: 30, duration: 100 },
    { kind: 'wave', tickRate: 30, duration: 100 },
    { kind: 'boss', tickRate: 20, duration: 150 },
  ]);
  const w = phaseWindows(s);
  assert.equal(w.length, 2);
  assert.deepEqual(w[0], { kind: 'wave', tickRate: 30, start: 0, end: 200 });
  assert.deepEqual(w[1], { kind: 'boss', tickRate: 20, start: 200, end: 350 });
});

test('实测校准：攻击间隔帧对齐是 round，不是 ceil', () => {
  // Logos 满攻速 600，基础间隔 1.6s → 理论 0.266667s
  const t = 1.6 / 6;
  // 实测：常规 30fps = 8 帧，卫戍 Boss 20fps = 5 帧
  assert.equal(snapIntervalSeconds(t, 30, 'round'), 8 / 30);
  assert.equal(snapIntervalSeconds(t, 20, 'round'), 5 / 20);
  // 反证：ceil 在 20fps 下会给 6 帧，与实测不符
  assert.equal(snapIntervalSeconds(t, 20, 'ceil'), 6 / 20);
  assert.notEqual(snapIntervalSeconds(t, 20, 'round'), snapIntervalSeconds(t, 20, 'ceil'));
});

test('默认策略使用 round', () => {
  assert.equal(DEFAULT_ROUNDING.interval, 'round');
});
