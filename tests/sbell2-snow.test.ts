import assert from 'node:assert/strict';
import test from 'node:test';
import {
  calculate, calculateTeam, createKitBuild, DEFAULT_FORMULA, DEFAULT_ROUNDING,
} from '../src/index.ts';
import type { ScenarioProfile, TeamMember } from '../src/index.ts';
import { kitMechanicsFor } from '../src/attack/builtin/operators/registry.ts';
import { simulateBattle } from '../src/engine/battle.ts';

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

test('潜能不改变 S2 积雪倍率：p0 与 p4 都按 20%/s 结算', () => {
  for (const [kind, tickRate] of [['boss', 20], ['wave', 30]] as const) {
    const tick = (potential: number) => {
      const build = { ...createKitBuild('char_1046_sbell2', 'golden', 2), potential };
      const report = calculate({
        team: { members: [{ slotId: 's', role: 'subject', build }] },
        scenario: { ...scenario, phases: [{ kind, tickRate, duration: 120 }] },
        bucketSeconds: 0,
      });
      const snow = report.byModel.find((m) => m.modelId === 'snow.dot:sbell2')!;
      return { perHit: snow.damage / snow.hits, atk: report.panel.atStart.atk };
    };
    const p0 = tick(0);
    const p4 = tick(4);
    assert.ok(Math.abs(p0.perHit - p0.atk * 0.2 * 1.03) < 1e-8, `p0 ${kind}@${tickRate}`);
    assert.ok(Math.abs(p4.perHit - p4.atk * 0.2 * 1.03) < 1e-8, `p4 ${kind}@${tickRate}`);
  }
});

test('S1 瞬时技能持有固定 2.0 秒阻回，不随攻速缩放', () => {
  const kit = kitMechanicsFor('sbell2')({ index: 1, stage: 1, effects: { atk_scale: 4.8, cold: 3.5 } });
  assert.equal(kit.instant, true);
  // 不同攻击间隔下都返回 2.0：阻回取 Skill 剪辑长度，不是 ctx.interval。
  assert.equal(kit.recoveryBlock!({ interval: 0.5, attackPeriod: 0.5 } as any), 2.0);
  assert.equal(kit.recoveryBlock!({ interval: 2.0, attackPeriod: 2.0 } as any), 2.0);

  for (const tickRate of [20, 30] as const) {
    const member: TeamMember = {
      slotId: 's', role: 'subject', build: createKitBuild('char_1046_sbell2', 'golden', 1),
    };
    const result = simulateBattle({
      team: { members: [member] },
      covenantMode: 'manual',
      covenants: [],
      scenario: { ...scenario, phases: [{ kind: tickRate === 20 ? 'boss' : 'wave', tickRate, duration: 120 }] },
    }, member);
    // 12s SP 循环 + 2s 阻回 = 14s；首次 5s。
    assert.deepEqual(result.main.casts, [5, 19, 33, 47, 61, 75, 89, 103, 117], `tickRate=${tickRate}`);
  }
});
