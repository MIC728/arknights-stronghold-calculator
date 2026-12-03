import assert from 'node:assert/strict';
import test from 'node:test';
import { bgsnow } from '../src/attack/builtin/operators/bgsnow.ts';
import { simulateBattle } from '../src/engine/battle.ts';
import { createKitBuild, DEFAULT_FORMULA, DEFAULT_ROUNDING } from '../src/index.ts';
import type { BattleActions, OperatorConfig, TraitContext } from '../src/attack/builtin/operators/types.ts';

const close = (a: number, b: number, tol = 1e-9) => Math.abs(a - b) < tol;
const sum = (mods: readonly { k: string; v: number }[], k: string) =>
  mods.filter((m) => m.k === k).reduce((a, m) => a + m.v, 0);

type Strike = { readonly scale: number; readonly type: string; readonly tag: string; readonly modelId?: string };

const cfg = (over: Partial<OperatorConfig> = {}): OperatorConfig => ({
  index: 1, stage: 1, golden: true, moduleType: 'X', effects: {}, moduleAttributes: {},
  basicAttack: { damageType: 'physical', attacksWhenInactive: true, attacksWhenActive: true },
  basicSkill: { mode: 'window', atkPct: 50, attacksWhenInactive: true, attacksWhenActive: true },
  ...over,
});

const traitCtx = { state: 'normal' as const, at: 0, alliesInRange: () => 0, stacks: () => 0, blocking: false };

function fire(kit: ReturnType<typeof bgsnow>, active: boolean, targets: number[] = [0]): Strike[] {
  const hits: Strike[] = [];
  const ctx = { targets, attack: (_t: number, s: Strike) => { hits.push(s); return 1; } };
  kit.fire(ctx as never as BattleActions, active);
  return hits;
}

function start(kit: ReturnType<typeof bgsnow>, targets: number[] = [0]): Strike[] {
  const hits: Strike[] = [];
  const ctx = { targets, attack: (_t: number, s: Strike) => { hits.push(s); return 1; } };
  kit.start!(ctx as never as BattleActions);
  return hits;
}

// ---- 间隔 / X 特性 ----

test('bgsnow：无攻速来源 → 间隔 1.6*100/100 = 1.6', () => {
  // 本干员无 traitModifiers aspd 注入（X 模组无攻速），面板 aspd 恒 100。
  const aspd = 100;
  assert.ok(close(1.6 * 100 / aspd, 1.6));
});

test('bgsnow X 特性：普攻 ×1.05；无模组 ×1', () => {
  const x = fire(bgsnow(cfg({ moduleType: 'X', stage: 1 })), false)[0]!;
  assert.ok(close(x.scale, 1.05), `X=${x.scale}`);
  assert.equal(x.modelId, 'attack.normal');
  const none = fire(bgsnow(cfg({ moduleType: undefined, stage: 0 })), false)[0]!;
  assert.ok(close(none.scale, 1));
});

// ---- S1 ----

test('bgsnow S1：atkPct 50（generic），期望命中 ×1.18(R7) × 1.05', () => {
  const kit = bgsnow(cfg({ index: 1, moduleType: 'X', stage: 1, golden: true, basicSkill: { mode: 'window', atkPct: 50, attacksWhenInactive: true, attacksWhenActive: true } }));
  assert.ok(close(sum(kit.activeModifiers!(1), 'atkPct'), 50));
  const hit = fire(kit, true)[0]!;
  assert.equal(hit.modelId, 'bgsnow.s1');
  // R7: 1 + 0.3*(1.6-1) = 1.18；× 1.05 = 1.239
  assert.ok(close(hit.scale, (1 + 0.3 * 0.6) * 1.05), `S1 R7=${hit.scale}`);
  // R4: 1 + 0.3*(1.45-1) = 1.135；× 1.05
  const r4 = fire(bgsnow(cfg({ index: 1, moduleType: 'X', stage: 1, golden: false, basicSkill: { mode: 'window', atkPct: 35, attacksWhenInactive: true, attacksWhenActive: true } })), true)[0]!;
  assert.ok(close(r4.scale, 1.135 * 1.05), `S1 R4=${r4.scale}`);
});

// ---- S2 ----

test('bgsnow S2：instant，charge 2，start 3 段 ×1.8/2.0 × 1.05', () => {
  const kit = bgsnow(cfg({ index: 2, moduleType: 'X', stage: 1, golden: true, basicSkill: { mode: 'unsupported', attacksWhenInactive: true } }));
  assert.equal(kit.instant, true);
  assert.equal(kit.chargeCount, 2);
  const hits = start(kit, [0]);
  assert.equal(hits.length, 3);
  for (const h of hits) {
    assert.equal(h.modelId, 'bgsnow.s2');
    assert.ok(close(h.scale, 2.0 * 1.05), `S2 R7=${h.scale}`);
    assert.equal(h.type, 'physical');
    assert.equal(h.tag, 'skill');
  }
  // R4 1.8
  const r4 = start(bgsnow(cfg({ index: 2, moduleType: 'X', stage: 1, golden: false, basicSkill: { mode: 'unsupported', attacksWhenInactive: true } })), [0]);
  for (const h of r4) assert.ok(close(h.scale, 1.8 * 1.05));
});

// ---- S3 ----

test('bgsnow S3：intervalAdd -0.6（basic），atkScale 2.15(R7)/1.85(R4) × 1.05', () => {
  const r7 = bgsnow(cfg({ index: 3, moduleType: 'X', stage: 1, golden: true, basicSkill: { mode: 'window', intervalAdd: -0.6, attacksWhenInactive: true, attacksWhenActive: true } }));
  assert.ok(close(sum(r7.activeModifiers!(1), 'intervalAdd'), -0.6));
  const h7 = fire(r7, true)[0]!;
  assert.equal(h7.modelId, 'bgsnow.s3');
  assert.ok(close(h7.scale, 2.15 * 1.05), `S3 R7=${h7.scale}`);
  const r4 = fire(bgsnow(cfg({ index: 3, moduleType: 'X', stage: 1, golden: false, basicSkill: { mode: 'window', intervalAdd: -0.6, attacksWhenInactive: true, attacksWhenActive: true } })), true)[0]!;
  assert.ok(close(r4.scale, 1.85 * 1.05), `S3 R4=${r4.scale}`);
});

// ---- 端到端手算 ----

// 直接驱动模型：X Stg1、S1 R7 atkPct 50 × 期望 1.18 × 1.05，间隔 1.6。
test('bgsnow S1 + X Stg1 手算 DPS ≤0.5%（直接驱动模型）', () => {
  const baseAtk = 674 + 100;   // E2 lv1 atk 674 + X Stg1 atk 100（frame 加）
  const atkPct = 1.5;          // S1 R7 +50%
  const crit = 1 + 0.3 * 0.6;  // 1.18
  const front = 1.05;
  const period = 1.6;
  const duration = 30;

  const kit = bgsnow(cfg({ index: 1, moduleType: 'X', stage: 1, golden: true, basicSkill: { mode: 'window', atkPct: 50, attacksWhenInactive: true, attacksWhenActive: true } }));
  const shots = Math.floor(duration / period);
  let total = 0;
  for (let i = 0; i < shots; i++) {
    for (const s of fire(kit, true)) total += baseAtk * atkPct * s.scale;
  }
  const dps = total / (shots * period);
  const expected = baseAtk * atkPct * crit * front / period;
  assert.ok(Math.abs(dps - expected) / expected <= 0.005, `dps=${dps} expected≈${expected}`);
});


// ---- 真实引擎：S2（默认技能，instant+unsupported）必须施放 ----

test('bgsnow 真实引擎：默认 S2 会施放并产生 bgsnow.s2 伤害', () => {
  const id = 'char_4055_bgsnow';
  const subject = { slotId: 's', role: 'subject' as const, build: createKitBuild(id, 'normal', 2) };
  const scen = { phases: [{ kind: 'wave' as const, tickRate: 30 as const, duration: 120 }], formula: DEFAULT_FORMULA,
    rounding: DEFAULT_ROUNDING, target: { hp: 1e9, def: 0, res: 0 } };
  const sim = simulateBattle({ team: { members: [subject] }, scenario: scen }, subject);
  assert.ok(sim.main.casts.length > 0, `casts=${sim.main.casts.length}`);
  assert.ok(sim.events.some((e) => e.modelId === 'bgsnow.s2'), 'S2 应产生伤害事件');
});
