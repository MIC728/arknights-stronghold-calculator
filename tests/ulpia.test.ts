import assert from 'node:assert/strict';
import test from 'node:test';
import { ulpia, ULPIA_PARAMS } from '../src/attack/builtin/operators/ulpia.ts';
import { simulateBattle } from '../src/engine/battle.ts';
import { createKitBuild, DEFAULT_FORMULA, DEFAULT_ROUNDING } from '../src/index.ts';
import type { BattleActions, OperatorConfig, TraitContext } from '../src/attack/builtin/operators/types.ts';

const close = (a: number, b: number, tol = 1e-9) => Math.abs(a - b) < tol;
const sum = (mods: readonly { k: string; v: number }[], k: string) =>
  mods.filter((m) => m.k === k).reduce((a, m) => a + m.v, 0);

type Strike = { readonly scale: number; readonly type: string; readonly tag: string; readonly modelId?: string };

const cfg = (over: Partial<OperatorConfig> = {}): OperatorConfig => ({
  index: 2, stage: 1, golden: true, moduleType: 'X', effects: {}, moduleAttributes: {},
  basicAttack: { damageType: 'physical', attacksWhenInactive: true, attacksWhenActive: true },
  basicSkill: { mode: 'window', atkPct: 130, attacksWhenInactive: true, attacksWhenActive: true, sustained: true },
  ...over,
});

const traitCtx = { state: 'normal' as const, at: 0, alliesInRange: () => 0, stacks: () => 0, blocking: false };
const atkAddOf = (kit: ReturnType<typeof ulpia>) => sum(kit.traitModifiers!(traitCtx as TraitContext), 'atkAdd');

function start(kit: ReturnType<typeof ulpia>, targets: number[] = [0]): Strike[] {
  const hits: Strike[] = [];
  const ctx = { targets, attack: (_t: number, s: Strike) => { hits.push(s); return 1; } };
  kit.afterCast!(ctx as never as BattleActions);
  return hits;
}

// ---- 天赋 2 叠层 ----

test('ulpia：atkAdd = stacks × 30（X/无），0 层为 0', () => {
  assert.equal(atkAddOf(ulpia(cfg({ moduleType: 'X', effects: {} }))), 0);
  assert.equal(atkAddOf(ulpia(cfg({ moduleType: 'X', effects: { ulpia_stacks: 9 } }))), 270);
  assert.equal(atkAddOf(ulpia(cfg({ moduleType: undefined, stage: 0, effects: { ulpia_stacks: 3 } }))), 90);
});

test('ulpia：Y Stg2 每层 35、Stg3 每层 38', () => {
  assert.equal(atkAddOf(ulpia(cfg({ moduleType: 'Y', stage: 2, effects: { ulpia_stacks: 9 } }))), 315);
  assert.equal(atkAddOf(ulpia(cfg({ moduleType: 'Y', stage: 3, effects: { ulpia_stacks: 9 } }))), 342);
  // Y Stg1 未改写 = 30
  assert.equal(atkAddOf(ulpia(cfg({ moduleType: 'Y', stage: 1, effects: { ulpia_stacks: 9 } }))), 270);
});

test('ulpia：ULPIA_PARAMS 定义叠层参数 0-9', () => {
  assert.equal(ULPIA_PARAMS.length, 1);
  const p = ULPIA_PARAMS[0]!;
  assert.equal(p.key, 'ulpia_stacks');
  assert.equal(p.min, 0);
  assert.equal(p.max, 9);
  assert.equal(p.default, 0);
  assert.equal(p.input, 'number');
  assert.equal(ulpia(cfg()).params, ULPIA_PARAMS);
});

// ---- 间隔 ----

test('ulpia：间隔 2.5*100/aspd（无攻速，100 → 2.5）', () => {
  const kit = ulpia(cfg({ moduleType: 'X', stage: 1 }));
  const aspd = 100 + sum(kit.traitModifiers!(traitCtx as TraitContext), 'aspd');
  assert.equal(aspd, 100);
  assert.ok(close(2.5 * 100 / aspd, 2.5));
});

// ---- S1 ----

test('ulpia S1：instant，start 1 段 atkScale 2.1（R7）/1.85（R4）', () => {
  const r7 = ulpia(cfg({ index: 1, golden: true, basicSkill: { mode: 'unsupported', attacksWhenInactive: true } }));
  assert.equal(r7.instant, true);
  const h = start(r7, [0]);
  assert.equal(h.length, 1);
  assert.equal(h[0]!.modelId, 'ulpia.s1');
  assert.ok(close(h[0]!.scale, 2.1));
  assert.equal(h[0]!.type, 'physical');
  const r4 = start(ulpia(cfg({ index: 1, golden: false, basicSkill: { mode: 'unsupported', attacksWhenInactive: true } })), [0]);
  assert.ok(close(r4[0]!.scale, 1.85));
  // max_target 2：两目标时各 1 段
  const two = start(r7, [0, 1]);
  assert.equal(two.length, 2);
  assert.equal(two.filter((h) => h.modelId === 'ulpia.s1').length, 2);
  // 超过 2 目标仍封顶 2
  assert.equal(start(r7, [0, 1, 2, 3]).length, 2);
});

// ---- S2 ----

test('ulpia S2：窗口 atkPct 130（R7）/115（R4），无限', () => {
  assert.ok(close(sum(ulpia(cfg({ index: 2, golden: true, basicSkill: { mode: 'window', atkPct: 130, attacksWhenInactive: true, attacksWhenActive: true, sustained: true } })).activeModifiers!(1), 'atkPct'), 130));
  assert.ok(close(sum(ulpia(cfg({ index: 2, golden: false, basicSkill: { mode: 'window', atkPct: 115, attacksWhenInactive: true, attacksWhenActive: true, sustained: true } })).activeModifiers!(1), 'atkPct'), 115));
});

// ---- S3 ----

test('ulpia S3：窗口 atkPct 230（R7）/200（R4），start 1 段 atkScale 1.4/1.35', () => {
  const r7 = ulpia(cfg({ index: 3, golden: true, basicSkill: { mode: 'window', atkPct: 230, attacksWhenInactive: true, attacksWhenActive: true } }));
  assert.ok(close(sum(r7.activeModifiers!(1), 'atkPct'), 230));
  const h = start(r7, [0]);
  assert.equal(h.length, 1);
  assert.equal(h[0]!.modelId, 'ulpia.s3');
  assert.ok(close(h[0]!.scale, 1.4));
  const r4 = ulpia(cfg({ index: 3, golden: false, basicSkill: { mode: 'window', atkPct: 200, attacksWhenInactive: true, attacksWhenActive: true } }));
  assert.ok(close(sum(r4.activeModifiers!(1), 'atkPct'), 200));
  assert.ok(close(start(r4, [0])[0]!.scale, 1.35));
});

// ---- 端到端手算 ----

// 直接驱动模型：X Stg1、9 层 atkAdd +270、S2 atkPct 130（×2.3），间隔 2.5。
test('ulpia S2 + X Stg1 + 9 层 手算 DPS ≤0.5%（直接驱动模型）', () => {
  const baseAtk = 1317 + 84 + 270;  // E2 lv1 atk 1317 + X Stg1 atk 84 + 9 层 atkAdd 270
  const atkPct = 2.3;               // S2 R7 +130%
  const period = 2.5;
  const duration = 30;

  const kit = ulpia(cfg({ index: 2, moduleType: 'X', stage: 1, golden: true, effects: { ulpia_stacks: 9 },
    basicSkill: { mode: 'window', atkPct: 130, attacksWhenInactive: true, attacksWhenActive: true, sustained: true } }));
  assert.equal(baseAtk - (1317 + 84), atkAddOf(kit));

  const strikes: Strike[] = [];
  const ctx = { targets: [0], attack: (_t: number, s: Strike) => { strikes.push(s); return 1; } };
  const shots = Math.floor(duration / period);
  let total = 0;
  for (let i = 0; i < shots; i++) {
    strikes.length = 0;
    kit.fire(ctx as never as BattleActions, true);
    for (const s of strikes) total += baseAtk * atkPct * s.scale;
  }
  const dps = total / (shots * period);
  const expected = baseAtk * atkPct / period;
  assert.ok(Math.abs(dps - expected) / expected <= 0.005, `dps=${dps} expected≈${expected}`);
});

// ---- 真实引擎：S1（instant+unsupported）必须施放 ----

test('ulpia 真实引擎：S1 会施放并产生 ulpia.s1 伤害', () => {
  const id = 'char_4145_ulpia';
  const subject = { slotId: 's', role: 'subject' as const, build: createKitBuild(id, 'normal', 1) };
  const scen = { phases: [{ kind: 'wave' as const, tickRate: 30 as const, duration: 120 }], formula: DEFAULT_FORMULA,
    rounding: DEFAULT_ROUNDING, target: { hp: 1e9, def: 0, res: 0 } };
  const sim = simulateBattle({ team: { members: [subject] }, scenario: scen }, subject);
  assert.ok(sim.main.casts.length > 0, `casts=${sim.main.casts.length}`);
  assert.ok(sim.events.some((e) => e.modelId === 'ulpia.s1'), 'S1 应产生伤害事件');
});
