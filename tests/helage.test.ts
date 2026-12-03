import assert from 'node:assert/strict';
import test from 'node:test';
import { helage, HELAGE_PARAMS } from '../src/attack/builtin/operators/helage.ts';
import type { BattleActions, OperatorConfig, TraitContext } from '../src/attack/builtin/operators/types.ts';

const close = (a: number, b: number, tol = 1e-9) => Math.abs(a - b) < tol;
const sum = (mods: readonly { k: string; v: number }[], k: string) =>
  mods.filter((m) => m.k === k).reduce((a, m) => a + m.v, 0);

type Strike = { readonly scale: number; readonly type: string; readonly tag: string; readonly modelId?: string };

const cfg = (over: Partial<OperatorConfig> = {}): OperatorConfig => ({
  index: 1, stage: 1, golden: true, moduleType: 'X', effects: {}, moduleAttributes: {},
  basicAttack: { damageType: 'physical', attacksWhenInactive: true, attacksWhenActive: true },
  basicSkill: { mode: 'nextAttack', atkScale: 1.45, damageType: 'physical' },
  ...over,
});

const traitCtx = { state: 'normal' as const, at: 0, alliesInRange: () => 0, stacks: () => 0, blocking: false };
const traitAspd = (kit: ReturnType<typeof helage>) => sum(kit.traitModifiers!(traitCtx as TraitContext), 'aspd');

function fire(kit: ReturnType<typeof helage>, active: boolean, targets: number[] = [0]): Strike[] {
  const hits: Strike[] = [];
  const ctx = { targets, attack: (_t: number, s: Strike) => { hits.push(s); return 1; } };
  kit.fire(ctx as never as BattleActions, active);
  return hits;
}

// ---- 天赋 1 坚忍攻速 ----

test('helage 坚忍：无/Y 满血 0；hp=0.3 达上限 +100', () => {
  assert.equal(traitAspd(helage(cfg({ moduleType: undefined, stage: 0, effects: {} }))), 0);
  assert.equal(traitAspd(helage(cfg({ moduleType: 'Y', stage: 3, effects: {} }))), 0);
  // minHp 0.3 → 损失 0.7 达满；hp=0.3 → +100
  assert.ok(close(traitAspd(helage(cfg({ moduleType: undefined, stage: 0, effects: { helage_hp_ratio: 0.3 } }))), 100));
  // 线性中点：hp=0.65 → 损失 0.35 / 0.7 = 0.5 → +50
  assert.ok(close(traitAspd(helage(cfg({ moduleType: undefined, stage: 0, effects: { helage_hp_ratio: 0.65 } }))), 50));
  // 低于 0.3 仍钳在 +100
  assert.ok(close(traitAspd(helage(cfg({ moduleType: undefined, stage: 0, effects: { helage_hp_ratio: 0.1 } }))), 100));
});

test('helage 坚忍 X 模组：Stg1 100/0.3、Stg2 120/0.4、Stg3 130/0.5', () => {
  assert.ok(close(traitAspd(helage(cfg({ moduleType: 'X', stage: 1, effects: { helage_hp_ratio: 0.3 } }))), 100));
  // Stg2：minHp 0.4，hp=0.4 → +120
  assert.ok(close(traitAspd(helage(cfg({ moduleType: 'X', stage: 2, effects: { helage_hp_ratio: 0.4 } }))), 120));
  // Stg3：minHp 0.5，hp=0.5 → +130
  assert.ok(close(traitAspd(helage(cfg({ moduleType: 'X', stage: 3, effects: { helage_hp_ratio: 0.5 } }))), 130));
  // Stg3 满血 → 0
  assert.equal(traitAspd(helage(cfg({ moduleType: 'X', stage: 3, effects: {} }))), 0);
});

test('helage：间隔 1.2*100/aspd（X Stg1 hp0.3 aspd 200 → 0.6）', () => {
  const kit = helage(cfg({ moduleType: 'X', stage: 1, effects: { helage_hp_ratio: 0.3 } }));
  const aspd = 100 + traitAspd(kit);
  assert.equal(aspd, 200);
  assert.ok(close(1.2 * 100 / aspd, 0.6));
});

test('helage：HELAGE_PARAMS 定义 hpRatio 参数', () => {
  assert.equal(HELAGE_PARAMS.length, 1);
  const p = HELAGE_PARAMS[0]!;
  assert.equal(p.key, 'helage_hp_ratio');
  assert.equal(p.min, 0.1);
  assert.equal(p.max, 1);
  assert.equal(p.default, 1.0);
  assert.equal(p.input, 'number');
  assert.equal(helage(cfg()).params, HELAGE_PARAMS);
});

// ---- 技能 ----

test('helage S1：两段各 atkScale 1.45', () => {
  const hits = fire(helage(cfg({ index: 1 })), true);
  assert.equal(hits.length, 2);
  for (const h of hits) {
    assert.ok(close(h.scale, 1.45));
    assert.equal(h.tag, 'skill');
    assert.equal(h.modelId, 'helage.s1');
    assert.equal(h.type, 'physical');
  }
  // R4 atkScale 1.25
  const r4 = fire(helage(cfg({ index: 1, golden: false, basicSkill: { mode: 'nextAttack', atkScale: 1.25 } })), true);
  for (const h of r4) assert.ok(close(h.scale, 1.25));
});

test('helage S2：二连击（各 scale 1），atkPct 50（generic）', () => {
  const kit = helage(cfg({ index: 2, basicSkill: { mode: 'window', atkPct: 50, attacksWhenInactive: true, attacksWhenActive: true } }));
  assert.ok(close(sum(kit.activeModifiers!(1), 'atkPct'), 50));
  const hits = fire(kit, true);
  assert.equal(hits.length, 2);
  for (const h of hits) {
    assert.ok(close(h.scale, 1));
    assert.equal(h.modelId, 'helage.s2');
  }
});

test('helage S3：最多 3 目标各一段，atkPct 70（generic）', () => {
  const kit = helage(cfg({ index: 3, basicSkill: { mode: 'window', atkPct: 70, attacksWhenInactive: true, attacksWhenActive: true } }));
  assert.ok(close(sum(kit.activeModifiers!(1), 'atkPct'), 70));
  assert.equal(fire(kit, true, [0]).length, 1, '单桩=1');
  assert.equal(fire(kit, true, [0, 1, 2]).length, 3);
  assert.equal(fire(kit, true, [0, 1, 2, 3, 4]).length, 3, '上限 3');
  for (const h of fire(kit, true, [0])) assert.equal(h.modelId, 'helage.s3');
});

test('helage 普攻：单段 ×1', () => {
  const hits = fire(helage(cfg({ index: 1 })), false);
  assert.equal(hits.length, 1);
  assert.ok(close(hits[0]!.scale, 1));
  assert.equal(hits[0]!.tag, 'attack');
  assert.equal(hits[0]!.modelId, 'attack.normal');
});

// ---- 端到端手算 ----

// 注：直接驱动 helage() 模型，按整发结算核对：
// X Stg1、hp=0.3（+100 aspd，共 200）→ 间隔 0.6s；S1 每发两段 ×1.45。
test('helage X Stg1 + hp0.3 + S1 手算 DPS ≤0.5%（直接驱动模型）', () => {
  const baseAtk = 632 + 55;       // E2 lv1 atk 632 + X Stg1 atk 55（frame 加）
  const aspd = 100 + 100;         // hp=0.3 达上限 +100
  const period = Math.round((1.2 * 100 / aspd) * 30) / 30;
  const duration = 30;
  const kit = helage(cfg({ index: 1, moduleType: 'X', stage: 1, effects: { helage_hp_ratio: 0.3 } }));
  assert.equal(100 + traitAspd(kit), 200);

  const shots = Math.floor(duration / period);
  let total = 0;
  for (let i = 0; i < shots; i++) {
    for (const s of fire(kit, true)) total += baseAtk * s.scale;
  }
  const dps = total / (shots * period);
  const expected = baseAtk * 1.45 * 2 / period; // 两段
  assert.ok(Math.abs(dps - expected) / expected <= 0.005, `dps=${dps} expected≈${expected}`);
});
