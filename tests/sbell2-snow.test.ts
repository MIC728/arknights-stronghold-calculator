import assert from 'node:assert/strict';
import test from 'node:test';
import {
  calculate, calculateTeam, createKitBuild, DEFAULT_FORMULA, DEFAULT_ROUNDING,
} from '../src/index.ts';
import type { ScenarioProfile } from '../src/index.ts';

const scenario: ScenarioProfile = {
  phases: [{ kind: 'wave', tickRate: 30, duration: 120 }],
  formula: DEFAULT_FORMULA,
  rounding: DEFAULT_ROUNDING,
  target: { hp: 1e9, def: 0, res: 0 },
};

const run = (skill: 1 | 2 | 3, events: NonNullable<ScenarioProfile['battle']>['events'] = []) => calculate({
  team: { members: [{ slotId: 's', role: 'subject', build: createKitBuild('char_1046_sbell2', 'golden', skill) }] },
  scenario: { ...scenario, battle: { events } },
  bucketSeconds: 0,
});

test('圣聆初雪 S2 按常驻积雪计入 20%/s，金色模组固定增伤 3%', () => {
  const report = run(2);
  const byModel = new Map(report.byModel.map((m) => [m.modelId, m]));
  assert.ok(byModel.has('snow.dot:sbell2'), '应输出 snow.dot:sbell2');
  const snow = byModel.get('snow.dot:sbell2')!;
  assert.equal(snow.hits, 67);
  assert.ok(Math.abs(snow.damage - 67 * 931 * 0.2 * 1.03) < 1e-8);
  assert.ok(byModel.has('sbell2.golden.s2.Y1'), '主技能攻击仍需单独保留');
  assert.ok(Math.abs(report.byModel.reduce((a, m) => a + m.share, 0) - 1) < 1e-9);
  assert.ok(report.warnings.some((w) => w.includes('常驻积雪')));
});

test('显式积雪事件只控制 S2 的周期伤害与离开寒冷', () => {
  const report = run(2, [
    { kind: 'snow-enter', at: 1, slotId: 's', target: 0 },
    { kind: 'snow-exit', at: 57, slotId: 's', target: 0 },
  ]);
  const byModel = new Map(report.byModel.map((m) => [m.modelId, m]));
  assert.ok(!byModel.has('snow.enter:sbell2'));
  assert.equal(byModel.get('snow.dot:sbell2')?.hits, 4);
  assert.ok(!report.warnings.some((w) => w.includes('常驻积雪')), '有事件时不再套默认假设');
});

test('圣聆初雪 S3 全程按 3% 模组增伤，省略积雪伤害', () => {
  const report = run(3, [{ kind: 'snow-enter', at: 25, slotId: 's', target: 0 }]);
  assert.ok(!report.byModel.some((m) => m.modelId.startsWith('snow.')));
  const skill = report.byModel.find((m) => m.modelId === 'sbell2.golden.s3.Y1')!;
  assert.equal(skill.hits, 33);
  assert.ok(Math.abs(skill.damage - 33 * 931 * 1.7 * 2.1 * 1.03) < 1e-8);
});

test('显式积雪事件只覆盖指定的圣聆初雪', () => {
  const build = createKitBuild('char_1046_sbell2', 'golden', 2);
  const reports = calculateTeam({
    team: { members: [{ slotId: 's', role: 'subject', build }, { slotId: 't', role: 'support', build }] },
    scenario: { ...scenario, battle: { events: [{ kind: 'snow-enter', at: 100, slotId: 's', target: 0 }] } },
    covenantMode: 'manual',
    covenants: [],
  });
  const ticks = (slot: string) => reports.get(slot)!.byModel.find((m) => m.modelId === 'snow.dot:sbell2')?.hits;
  assert.equal(ticks('s'), 20);
  assert.equal(ticks('t'), 67);
});
