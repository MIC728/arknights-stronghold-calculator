import assert from 'node:assert/strict';
import test from 'node:test';
import { zumama } from '../src/attack/builtin/operators/zumama.ts';
import type { BattleActions, OperatorConfig, TraitContext } from '../src/attack/builtin/operators/types.ts';

const close = (a: number, b: number, tol = 1e-9) => Math.abs(a - b) < tol;
const sum = (mods: readonly { k: string; v: number }[], k: string) =>
  mods.filter((m) => m.k === k).reduce((a, m) => a + m.v, 0);

type Strike = { readonly scale: number; readonly type: string; readonly tag: string; readonly modelId?: string };

const cfg = (over: Partial<OperatorConfig> = {}): OperatorConfig => ({
  index: 3, stage: 1, golden: true, moduleType: 'X', effects: {}, moduleAttributes: {},
  basicAttack: { damageType: 'physical', attacksWhenInactive: true, attacksWhenActive: true },
  basicSkill: { mode: 'window', atkPct: 170, attacksWhenInactive: true, attacksWhenActive: true },
  ...over,
});

const traitCtx = { state: 'normal' as const, at: 0, alliesInRange: () => 0, stacks: () => 0, blocking: false };

function fire(kit: ReturnType<typeof zumama>, active: boolean): Strike[] {
  const hits: Strike[] = [];
  const ctx = { targets: [0], attack: (_t: number, s: Strike) => { hits.push(s); return 1; } };
  kit.fire(ctx as never as BattleActions, active);
  return hits;
}

// ---- 决战者 SP ----

test('zumama：决战者 SP 模组 X -0.8 / Y -0.999 / 无 -1.0', () => {
  assert.ok(close(zumama(cfg({ moduleType: 'X', stage: 1 })).spRecoveryPerSecond!({} as BattleActions), -0.8));
  assert.ok(close(zumama(cfg({ moduleType: 'X', stage: 3 })).spRecoveryPerSecond!({} as BattleActions), -0.8));
  assert.ok(close(zumama(cfg({ moduleType: 'Y', stage: 3 })).spRecoveryPerSecond!({} as BattleActions), -0.999));
  assert.ok(close(zumama(cfg({ moduleType: undefined, stage: 0 })).spRecoveryPerSecond!({} as BattleActions), -1.0));
  // 净回复 = 1 + ratio
  assert.ok(close(1 + zumama(cfg({ moduleType: 'X', stage: 1 })).spRecoveryPerSecond!({} as BattleActions), 0.2));
});

// ---- 天赋 1 命中倍率 ----

test('zumama：天赋 1 hp>50% 命中倍率 X/无/A=×1.15，Y=×1.15/1.20/1.23', () => {
  const x = fire(zumama(cfg({ moduleType: 'X', index: 2, basicSkill: { mode: 'window', atkPct: 130 } })), true)[0]!;
  assert.ok(close(x.scale, 1.15), `X=${x.scale}`);
  const a1 = fire(zumama(cfg({ moduleType: 'A', stage: 1 })), false)[0]!;
  assert.ok(close(a1.scale, 1.15), `A1=${a1.scale}`);
  const a3 = fire(zumama(cfg({ moduleType: 'A', stage: 3 })), false)[0]!;
  assert.ok(close(a3.scale, 1.15), `A3=${a3.scale}`);
  const y1 = fire(zumama(cfg({ moduleType: 'Y', stage: 1 })), false)[0]!;
  const y2 = fire(zumama(cfg({ moduleType: 'Y', stage: 2 })), false)[0]!;
  const y3 = fire(zumama(cfg({ moduleType: 'Y', stage: 3 })), false)[0]!;
  assert.ok(close(y1.scale, 1.15), `Y1=${y1.scale}`);
  assert.ok(close(y2.scale, 1.2), `Y2=${y2.scale}`);
  assert.ok(close(y3.scale, 1.23), `Y3=${y3.scale}`);
  const normal = fire(zumama(cfg({ moduleType: 'X' })), false)[0]!;
  assert.equal(normal.modelId, 'attack.normal');
  assert.ok(close(normal.scale, 1.15));
});

// ---- S1 PASSIVE atkPct ----

test('zumama S1：常驻 atkPct 14（R4）/ 18（R7），不施放', () => {
  assert.equal(sum(zumama(cfg({ index: 1, golden: false })).traitModifiers!(traitCtx as TraitContext), 'atkPct'), 14);
  assert.equal(sum(zumama(cfg({ index: 1, golden: true })).traitModifiers!(traitCtx as TraitContext), 'atkPct'), 18);
  // S1 kit 为 unsupported → canCast false
  assert.equal(zumama(cfg({ index: 1, basicSkill: { mode: 'unsupported', attacksWhenInactive: true } })).canCast, false);
  // 其他技能无 S1 加成
  assert.equal(sum(zumama(cfg({ index: 2 })).traitModifiers!(traitCtx as TraitContext), 'atkPct'), 0);
});

// ---- S2 间隔 ----

test('zumama S2：窗口 atkPct 130，intervalAdd 0.4（basic），单段 ×1.15', () => {
  const kit = zumama(cfg({ index: 2, moduleType: 'X', basicSkill: { mode: 'window', atkPct: 130, intervalAdd: 0.4, attacksWhenInactive: true, attacksWhenActive: true } }));
  assert.ok(close(sum(kit.activeModifiers!(1), 'atkPct'), 130));
  assert.ok(close(sum(kit.activeModifiers!(1), 'intervalAdd'), 0.4));
  const hit = fire(kit, true)[0]!;
  assert.equal(hit.tag, 'skill');
  assert.equal(hit.modelId, 'zumama.s2');
  assert.ok(close(hit.scale, 1.15));
});

// ---- S3 自身眩晕 ----

test('zumama S3：结束晕眩 5s，期间 canAttack=false 且 fire 不命中', () => {
  const kit = zumama(cfg({ index: 3, basicSkill: { mode: 'window', atkPct: 170, attacksWhenInactive: true, attacksWhenActive: true } }));
  const at = (t: number) => ({ time: t } as BattleActions);
  // 技能期间末帧仍可攻击
  kit.update!(at(30), true, 1 / 30);
  assert.equal(kit.canAttack(true), true);
  // 技能结束（结束时 t=30）
  kit.skillFinished!(at(30));
  // 眩晕内：30..35 停止攻击
  kit.update!(at(30.5), false, 1 / 30);
  assert.equal(kit.canAttack(false), false);
  assert.equal(fire(kit, false).length, 0, 'stun 期内 fire 不应命中');
  kit.update!(at(34.9), false, 1 / 30);
  assert.equal(kit.canAttack(false), false);
  // 眩晕结束（>=35）
  kit.update!(at(35), false, 1 / 30);
  assert.equal(kit.canAttack(false), true);
  assert.equal(fire(kit, false).length, 1);
});

test('zumama：S1/S2 结束时无自身眩晕', () => {
  for (const index of [1, 2] as const) {
    const kit = zumama(cfg({ index }));
    const at = (t: number) => ({ time: t } as BattleActions);
    kit.update!(at(1), true, 1 / 30);
    kit.skillFinished!(at(1));
    kit.update!(at(2), false, 1 / 30);
    assert.equal(kit.canAttack(false), true, `index=${index}`);
  }
});

// ---- 端到端手算 ----

// 注：zumama 尚未注册到 registry，引擎会回退 generic；这里直接驱动 zumama() 模型，
// 用整发结算核对「S1 常驻 +18 atkPct，命中 ×1.15」的手算 DPS。
test('zumama S1 + X Stg1 手算 DPS ≤0.5%（直接驱动模型）', () => {
  const baseAtk = 835 + 80;          // 平台 E2 攻击（elite2 lv1 835）+ X Stg1 固定 atk 80（frame 加）
  const atkPct = 1.18;               // S1 R7 +18%
  const hitScale = 1.15;             // 天赋 1 命中倍率
  const aspd = 100;                  // 无模组攻速
  const period = Math.round((1.6 * 100 / aspd) * 30) / 30;
  const duration = 30;

  const kit = zumama(cfg({ index: 1, moduleType: 'X', stage: 1, basicSkill: { mode: 'unsupported', attacksWhenInactive: true } }));
  const atkTotalPct = sum(kit.traitModifiers!(traitCtx as TraitContext), 'atkPct');
  assert.equal(atkTotalPct, 18);

  const shots = Math.floor(duration / period);
  let total = 0;
  for (let i = 0; i < shots; i++) {
    for (const s of fire(kit, false)) total += baseAtk * (1 + atkTotalPct / 100) * s.scale;
  }
  // 用「实际发数 × 周期」作分母，对齐 30fps 周期取整带来的发数舍入。
  const dps = total / (shots * period);
  const expected = baseAtk * atkPct * hitScale / period;
  assert.ok(Math.abs(dps - expected) / expected <= 0.005, `dps=${dps} expected≈${expected}`);
});


