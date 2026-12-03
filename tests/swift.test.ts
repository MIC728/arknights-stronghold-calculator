import test from 'node:test';
import assert from 'node:assert/strict';
import { swiftExpectedRecovery, swiftProbability } from '../src/resolve/covenant-state.ts';
import type { CovenantState } from '../src/domain/build.ts';
import { createKitBuild, DEFAULT_FORMULA, DEFAULT_ROUNDING } from '../src/index.ts';
import type { TeamMember } from '../src/index.ts';
import { simulateBattle } from '../src/engine/battle.ts';

// 游戏内文本确认一级回 12 点（截图）；SWIFT_OWN_RECOVERY 与之一致。
const state = (stacks: number, active = true): CovenantState =>
  ({ id: 'swiftShip', stacks, active, contributors: 2 });

test('迅捷概率 = 20% + 0.35%/层，按 100% 封顶', () => {
  assert.equal(swiftProbability(0), 0.2);
  assert.equal(swiftProbability(40), 0.34);
  assert.equal(swiftProbability(1000), 1);
});

test('迅捷一级：迅捷干员 0 层期望回 0.2×12，非迅捷为 0', () => {
  // 2.4 是小数；引擎按小数池累加，不逐次取整。
  assert.ok(Math.abs(swiftExpectedRecovery(state(0), true, 100) - 2.4) < 1e-12);
  assert.equal(swiftExpectedRecovery(state(0), false, 100), 0);
});

test('迅捷二级：40 层所有干员额外 15，按独立判定', () => {
  // 迅捷成员：0.34 × (12 + 15)
  assert.ok(Math.abs(swiftExpectedRecovery(state(40), true, 100) - 0.34 * 27) < 1e-12);
  // 非迅捷成员：0.34 × 15
  assert.ok(Math.abs(swiftExpectedRecovery(state(40), false, 100) - 0.34 * 15) < 1e-12);
});

test('迅捷 remaining 截断：每个结果各自封顶', () => {
  const p = 0.34;
  const expected = p * (1 - p) * (10 + 10) + p * p * 10;
  assert.ok(Math.abs(swiftExpectedRecovery(state(40), true, 10) - expected) < 1e-12);
});

test('只差 5 点时，先截断单次回技，再乘概率', () => {
  assert.ok(Math.abs(swiftExpectedRecovery(state(0), true, 5) - 1) < 1e-12);
  assert.ok(Math.abs(swiftExpectedRecovery(state(40), false, 5) - 1.7) < 1e-12);
  assert.equal(swiftExpectedRecovery(state(40), true, 0), 0);
});

test('圣聆初雪 S1 瞬发结束时按两层充能的剩余容量回技', () => {
  const build = createKitBuild('char_1046_sbell2', 'golden', 1);
  const run = (at: number) => {
    const member: TeamMember = {
      slotId: 'snow', role: 'subject', covenantIds: ['swiftShip'],
      build: { ...build, skillScheme: { mode: 'auto', rules: [{ skillIndex: 1, trigger: 'time', value: at }] } },
    };
    return simulateBattle({
      team: { members: [member] }, covenantMode: 'manual', covenants: [state(40)],
      scenario: {
        phases: [{ kind: 'boss', tickRate: 20, duration: at + 0.05 }],
        target: { def: 0, res: 0, hp: 1e9 }, formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING,
      },
    }, member).main;
  };
  const p = 0.34;
  const firstCharge = run(5);
  assert.deepEqual(firstCharge.casts, [5]);
  assert.ok(Math.abs(firstCharge.sp - (p * (1 - p) * 27 + p * p * 24 + 0.05)) < 1e-8);

  const bankedCharge = run(18);
  assert.deepEqual(bankedCharge.casts, [18]);
  assert.ok(Math.abs(bankedCharge.sp - (12 + (1 - (1 - p) ** 2) * 12 + 0.05)) < 1e-8);
});

test('迅捷未激活或无回技来源时返回 0', () => {
  assert.equal(swiftExpectedRecovery(state(40, false), true, 100), 0);
  assert.equal(swiftExpectedRecovery(state(0), false, 100), 0);
});
