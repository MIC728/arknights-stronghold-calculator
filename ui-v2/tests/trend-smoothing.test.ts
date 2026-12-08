import test from 'node:test';
import assert from 'node:assert/strict';
import { buildCurves } from '../src/api/engine.ts';

test('DPS 趋势左边界不用单边窗口：起始不再虚高', () => {
  // 每 1 秒一发的点射（命中帧 1186 伤害，其余帧 0），持续 20s。
  const dt = 1 / 30;
  const frames = Array.from({ length: 600 }, (_, i) => ({
    start: i * dt, end: (i + 1) * dt, damage: i % 30 === 0 ? 1186 : 0, dps: 0,
  }));
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const member = { slotId: 's', name: 'spike', report: { series: frames } } as any;
  const { perMember } = buildCurves([member], 'trend', new Set(), 1);
  const points = perMember[0]!.points;
  const at = (t: number) => points.find((p) => Math.abs(p.t - t) < 1e-9)!.v;
  const start = at(0);
  const mid = at(10);
  assert.ok(mid > 0);
  // 旧实现 start 比 mid 高约 40%（单边核多算起手一发）；修复后应在 ±12% 内。
  assert.ok(Math.abs(start - mid) / mid < 0.2, `start=${start.toFixed(0)} mid=${mid.toFixed(0)}`);
});
