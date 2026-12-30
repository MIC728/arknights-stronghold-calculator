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

test('圣聆初雪 S1 阻回 2 秒内不回技，18 秒第二次按剩余容量回 12', () => {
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
  // S1 的 2.0s 阻回会拦掉施法帧及之后的迅捷/自然回技。
  const firstCharge = run(5);
  assert.deepEqual(firstCharge.casts, [5]);
  assert.ok(Math.abs(firstCharge.sp) < 1e-8, `阻回内首次施法不应回技，got ${firstCharge.sp}`);

  // 阻回结束后，第二次施法前只按剩余容量回一层 12。
  const bankedCharge = run(18);
  assert.deepEqual(bankedCharge.casts, [18]);
  assert.ok(Math.abs(bankedCharge.sp - 12) < 1e-8, `阻回结束后应回 12，got ${bankedCharge.sp}`);
});

test('迅捷未激活或无回技来源时返回 0', () => {
  assert.equal(swiftExpectedRecovery(state(40, false), true, 100), 0);
  assert.equal(swiftExpectedRecovery(state(0), false, 100), 0);
});

test('卫戍方案手动技能至少隔 44 首领帧，满技停在技力槽上限', () => {
  const snow = { slotId: 'snow', role: 'subject', build: createKitBuild('char_4211_snhunt', 'golden', 2, null) } as const;
  const run = (duration: number) => simulateBattle({
    team: { members: [snow] }, covenantMode: 'manual', covenants: [state(229)],
    scenario: {
      phases: [{ kind: 'boss', tickRate: 20, duration }],
      target: { def: 0, res: 0, hp: 1e9 }, formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING,
    },
    customBuffs: [
      { id: 'initial', kind: 'initialSp', value: 100, scope: { mode: 'all' } },
      { id: 'sp', kind: 'spPerSecond', value: 100, scope: { mode: 'all' } },
    ],
  }, snow).main;
  assert.deepEqual(run(2.2).casts, [0]);
  assert.equal(run(2.2).sp, 28);
  assert.deepEqual(run(4.5).casts.map((time) => Math.round(time * 20)), [0, 44, 88]);
});

test('冻河 S2 默认的代开可以在卫戍方案重开限制内触发', () => {
  const snow = { slotId: 'snow', role: 'subject', build: createKitBuild('char_4211_snhunt', 'golden', 2, null) } as const;
  const tocka = { slotId: 'tocka', role: 'support', build: createKitBuild('char_4244_tocka', 'golden', 2, null) } as const;
  const casts = simulateBattle({
    team: { members: [snow, tocka] }, covenantMode: 'manual', covenants: [state(229)],
    scenario: {
      // 雪猎 S2 在 100 攻速下阻回 32 首领帧，仍早于卫戍方案 44 帧手动重开间隔。
      phases: [{ kind: 'boss', tickRate: 20, duration: 2 }],
      target: { def: 0, res: 0, hp: 1e9 }, formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING,
    },
    customBuffs: [{ id: 'initial', kind: 'initialSp', value: 100, scope: { mode: 'slots', slotIds: ['snow'] } }],
  }, snow).main.casts;
  assert.deepEqual(casts.map((time) => Math.round(time * 20)), [0, 32]);
});
