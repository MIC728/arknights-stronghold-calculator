import assert from 'node:assert/strict';
import test from 'node:test';
import { closur } from '../src/attack/builtin/operators/closur.ts';
import type { BattleActions, OperatorConfig, TraitContext } from '../src/attack/builtin/operators/types.ts';

const close = (a: number, b: number, tol = 1e-9) => Math.abs(a - b) < tol;
const sum = (mods: readonly { k: string; v: number }[], k: string) =>
  mods.filter((m) => m.k === k).reduce((a, m) => a + m.v, 0);

type Strike = { readonly scale: number; readonly type: string; readonly tag: string; readonly modelId?: string };

const cfg = (over: Partial<OperatorConfig> = {}): OperatorConfig => ({
  index: 3, stage: 1, golden: true, moduleType: 'X', effects: {}, moduleAttributes: {},
  basicAttack: { damageType: 'physical', attacksWhenInactive: true, attacksWhenActive: true },
  basicSkill: { mode: 'window', intervalAdd: -0.5, attacksWhenInactive: true, attacksWhenActive: true },
  ...over,
});

const traitCtx = { state: 'normal' as const, at: 0, alliesInRange: () => 0, stacks: () => 0, blocking: false };

function fire(kit: ReturnType<typeof closur>, active: boolean, targets: number[] = [0]): Strike[] {
  const hits: Strike[] = [];
  const ctx = { targets, attack: (_t: number, s: Strike) => { hits.push(s); return 1; } };
  kit.fire(ctx as never as BattleActions, active);
  return hits;
}

// ---- 天赋 2 ----

test('closur 天赋 2：X Stg1/2/3 = 4/6/8，Y/无 = 4', () => {
  assert.equal(sum(closur(cfg({ moduleType: 'X', stage: 1 })).traitModifiers!(traitCtx as TraitContext), 'atkPct'), 4);
  assert.equal(sum(closur(cfg({ moduleType: 'X', stage: 2 })).traitModifiers!(traitCtx as TraitContext), 'atkPct'), 6);
  assert.equal(sum(closur(cfg({ moduleType: 'X', stage: 3 })).traitModifiers!(traitCtx as TraitContext), 'atkPct'), 8);
  assert.equal(sum(closur(cfg({ moduleType: undefined, stage: 0 })).traitModifiers!(traitCtx as TraitContext), 'atkPct'), 4);
});

test('closur：间隔 1.0*100/aspd（无模组攻速 100）', () => {
  const kit = closur(cfg({ moduleType: 'X', stage: 1 }));
  const aspd = 100 + sum(kit.traitModifiers!(traitCtx as TraitContext), 'aspd');
  assert.equal(aspd, 100);
  assert.ok(close(1.0 * 100 / aspd, 1.0));
});

// ---- S1 / 普攻 ----

test('closur S1：无伤害技能，普攻正常', () => {
  const kit = closur(cfg({ index: 1, basicSkill: { mode: 'unsupported', attacksWhenInactive: true } }));
  assert.equal(kit.canCast, false);
  const hits = fire(kit, false);
  assert.equal(hits.length, 1);
  assert.equal(hits[0]!.modelId, 'attack.normal');
  assert.equal(hits[0]!.type, 'physical');
});

// ---- S2 ----

test('closur S2：atkPct 55，最多 2 目标', () => {
  const kit = closur(cfg({ index: 2, basicSkill: { mode: 'window', atkPct: 55, attacksWhenInactive: true, attacksWhenActive: true } }));
  assert.ok(close(sum(kit.activeModifiers!(1), 'atkPct'), 55));
  const one = fire(kit, true, [0]);
  assert.equal(one.length, 1);
  assert.equal(one[0]!.modelId, 'closur.s2');
  assert.equal(fire(kit, true, [0, 1]).length, 2);
  assert.equal(fire(kit, true, [0, 1, 2, 3]).length, 2, '最多 2 目标');
});

// ---- S3 ----

test('closur S3：intervalAdd -0.5（basic），atkScale 1.9（R7）/1.5（R4）', () => {
  const r7 = closur(cfg({ index: 3, golden: true, basicSkill: { mode: 'window', intervalAdd: -0.5, attacksWhenInactive: true, attacksWhenActive: true } }));
  assert.ok(close(sum(r7.activeModifiers!(1), 'intervalAdd'), -0.5));
  assert.ok(close(fire(r7, true)[0]!.scale, 1.9));
  const r4 = closur(cfg({ index: 3, golden: false, basicSkill: { mode: 'window', intervalAdd: -0.5, attacksWhenInactive: true, attacksWhenActive: true } }));
  assert.ok(close(fire(r4, true)[0]!.scale, 1.5));
});

test('closur S3：每攻击 9 次「后」+1 目标（第 10 次起），最多 6 次（上限 7）', () => {
  // 用较多目标池；counts[i] 是第 i+1 次攻击的目标数。
  const kit = closur(cfg({ index: 3, golden: true }));
  const pool = [0, 1, 2, 3, 4, 5, 6, 7];
  const counts: number[] = [];
  for (let i = 1; i <= 60; i++) counts.push(fire(kit, true, pool).length);
  assert.equal(counts[0], 1, '第 1 次');
  assert.equal(counts[8], 1, '第 9 次仍为 1');
  assert.equal(counts[9], 2, '第 10 次 → 2 目标');
  assert.equal(counts[18], 3, '第 19 次 → 3（前 18 次完成 2 组）');
  assert.equal(counts[27], 4, '第 28 次 → 4');
  assert.equal(counts[36], 5, '第 37 次 → 5');
  assert.equal(counts[45], 6, '第 46 次 → 6');
  assert.equal(counts[54], 7, '第 55 次 → 7 目标（上限）');
  // 超过上限不再增加
  for (let i = 0; i < 5; i++) fire(kit, true, pool);
  assert.equal(fire(kit, true, pool).length, 7);
});

// ---- 端到端手算 ----

// 直接驱动模型：X Stg1、普攻单段 ×1，天赋2 +4%（activeModifiers 外），S2 单目标 ×(1+0.55)。
test('closur S2 + X Stg1 手算 DPS ≤0.5%（直接驱动模型）', () => {
  const baseAtk = 393 + 20;   // E2 lv1 atk 393 + X Stg1 atk 20（frame 加）
  const talent = 1.04;        // 天赋 2 X Stg1 +4%
  const skill = 1.55;         // S2 R7 atkPct 55
  const aspd = 100;
  const period = Math.round((1.0 * 100 / aspd) * 30) / 30;
  const duration = 30;

  const kit = closur(cfg({ index: 2, moduleType: 'X', stage: 1, golden: true, basicSkill: { mode: 'window', atkPct: 55, attacksWhenInactive: true, attacksWhenActive: true } }));
  const shots = Math.floor(duration / period);
  let total = 0;
  for (let i = 0; i < shots; i++) {
    for (const s of fire(kit, true)) total += baseAtk * talent * skill * s.scale;
  }
  const dps = total / (shots * period);
  const expected = baseAtk * talent * skill / period;
  assert.ok(Math.abs(dps - expected) / expected <= 0.005, `dps=${dps} expected≈${expected}`);
});
