import assert from 'node:assert/strict';
import test from 'node:test';
import { gnosis } from '../src/attack/builtin/operators/gnosis.ts';
import { simulateBattle } from '../src/engine/battle.ts';
import { createKitBuild, DEFAULT_FORMULA, DEFAULT_ROUNDING } from '../src/index.ts';
import type { BattleActions, OperatorConfig, TraitContext } from '../src/attack/builtin/operators/types.ts';

const close = (a: number, b: number, tol = 1e-9) => Math.abs(a - b) < tol;
const sum = (mods: readonly { k: string; v: number }[], k: string) =>
  mods.filter((m) => m.k === k).reduce((a, m) => a + m.v, 0);

type Strike = { readonly scale: number; readonly type: string; readonly tag: string; readonly modelId?: string };

const cfg = (over: Partial<OperatorConfig> = {}): OperatorConfig => ({
  index: 3, stage: 1, golden: true, moduleType: 'X', effects: {}, moduleAttributes: {},
  basicAttack: { damageType: 'arts', attacksWhenInactive: true, attacksWhenActive: true },
  basicSkill: { mode: 'window', aspd: 122, attacksWhenInactive: true, attacksWhenActive: true },
  ...over,
});

const traitCtx = { state: 'normal' as const, at: 0, alliesInRange: () => 0, stacks: () => 0, blocking: false };

function fire(kit: ReturnType<typeof gnosis>, active: boolean, targets: number[] = [0]): Strike[] {
  const hits: Strike[] = [];
  const ctx = { targets, attack: (_t: number, s: Strike) => { hits.push(s); return 1; } };
  kit.fire(ctx as never as BattleActions, active);
  return hits;
}

function start(kit: ReturnType<typeof gnosis>, targets: number[] = [0]): Strike[] {
  const hits: Strike[] = [];
  const ctx = { targets, attack: (_t: number, s: Strike) => { hits.push(s); return 1; } };
  kit.start!(ctx as never as BattleActions);
  return hits;
}

const frag = (kit: ReturnType<typeof gnosis>) => kit.targetModifiers!({ active: false, hpRatio: 1 })[0]!;

// ---- 天赋 1 坚冰脆弱（寒冷档） ----

test('gnosis 坚冰：X Stg1/2/3 = 25/28/30（寒冷档，不是冻结档 50/60）', () => {
  for (const [stg, v] of [[1, 25], [2, 28], [3, 30]] as const) {
    const f = frag(gnosis(cfg({ moduleType: 'X', stage: stg })));
    assert.equal(f.k, 'fragility');
    assert.ok(close(f.v, v), `X Stg${stg}: ${f.v}`);
    assert.equal(f.uptime.mode, 'always');
  }
  // 无 / Y / A = 25
  assert.ok(close(frag(gnosis(cfg({ moduleType: undefined, stage: 0 }))).v, 25));
  assert.ok(close(frag(gnosis(cfg({ moduleType: 'Y', stage: 3 }))).v, 25));
  assert.ok(close(frag(gnosis(cfg({ moduleType: 'A', stage: 3 }))).v, 25));
  // 绝不是冻结档
  for (const stg of [1, 2, 3] as const) assert.notEqual(frag(gnosis(cfg({ moduleType: 'X', stage: stg }))).v, 50);
});

// ---- 天赋 2 ----

test('gnosis 天赋 2：Y Stg2/3 攻击力 +10/15%，其余无', () => {
  assert.equal(sum(gnosis(cfg({ moduleType: 'Y', stage: 2 })).traitModifiers!(traitCtx as TraitContext), 'atkPct'), 10);
  assert.equal(sum(gnosis(cfg({ moduleType: 'Y', stage: 3 })).traitModifiers!(traitCtx as TraitContext), 'atkPct'), 15);
  assert.equal(sum(gnosis(cfg({ moduleType: 'Y', stage: 1 })).traitModifiers!(traitCtx as TraitContext), 'atkPct'), 0);
  assert.equal(sum(gnosis(cfg({ moduleType: 'X', stage: 3 })).traitModifiers!(traitCtx as TraitContext), 'atkPct'), 0);
});

test('gnosis：间隔 1.6*100/aspd（无攻速 100 → 1.6）', () => {
  const kit = gnosis(cfg({ moduleType: 'X', stage: 1 }));
  const aspd = 100 + sum(kit.traitModifiers!(traitCtx as TraitContext), 'aspd');
  assert.equal(aspd, 100);
  assert.ok(close(1.6 * 100 / aspd, 1.6));
});

// ---- S1 ----

test('gnosis S1：attackSkill，2 段各 atkScale 1.5（R7）/1.35（R4）法术', () => {
  const r7 = gnosis(cfg({ index: 1, golden: true, basicSkill: { mode: 'unsupported', attacksWhenInactive: true } }));
  assert.equal(r7.attackSkill, true);
  const hits = fire(r7, true, [0]);
  assert.equal(hits.length, 2);
  for (const h of hits) {
    assert.equal(h.modelId, 'gnosis.s1');
    assert.ok(close(h.scale, 1.5));
    assert.equal(h.type, 'arts');
    assert.equal(h.tag, 'skill');
  }
  const r4 = fire(gnosis(cfg({ index: 1, golden: false, basicSkill: { mode: 'unsupported', attacksWhenInactive: true } })), true, [0]);
  for (const h of r4) assert.ok(close(h.scale, 1.35));
});

// ---- S2 ----

test('gnosis S2：instant，start 对全部 targets 各 1 段 ×1.6/1.3 法术', () => {
  const kit = gnosis(cfg({ index: 2, golden: true, basicSkill: { mode: 'unsupported', attacksWhenInactive: true } }));
  assert.equal(kit.instant, true);
  assert.equal(start(kit, [0]).length, 1);
  const multi = start(kit, [0, 1, 2]);
  assert.equal(multi.length, 3);
  for (const h of multi) {
    assert.equal(h.modelId, 'gnosis.s2');
    assert.ok(close(h.scale, 1.6));
    assert.equal(h.type, 'arts');
  }
  const r4 = start(gnosis(cfg({ index: 2, golden: false, basicSkill: { mode: 'unsupported', attacksWhenInactive: true } })), [0]);
  assert.ok(close(r4[0]!.scale, 1.3));
});

// ---- S3 ----

test('gnosis S3：窗口 aspd 122（R7）/120（R4），最多 2 目标；结束伤害默认 0', () => {
  const r7 = gnosis(cfg({ index: 3, golden: true, basicSkill: { mode: 'window', aspd: 122, attacksWhenInactive: true, attacksWhenActive: true } }));
  assert.ok(close(sum(r7.activeModifiers!(1), 'aspd'), 122));
  assert.equal(fire(r7, false, [0]).length, 1, '普攻单桩 1');
  assert.equal(fire(r7, false, [0, 1, 2]).length, 2, '最多 2 目标');
  const r4 = gnosis(cfg({ index: 3, golden: false, basicSkill: { mode: 'window', aspd: 120, attacksWhenInactive: true, attacksWhenActive: true } }));
  assert.ok(close(sum(r4.activeModifiers!(1), 'aspd'), 120));
  // 无冻结源 → 结束伤害 0（不建模 skillFinished 结算）
  assert.equal(r7.skillFinished, undefined);
});

// ---- 端到端手算 ----

// 直接驱动模型：X Stg1、S1 2 段 ×1.5 法术 × 脆弱 1.25，间隔 1.6（无攻速）。
test('gnosis S1 + 脆弱 25% 手算 DPS ≤0.5%（直接驱动模型）', () => {
  const baseAtk = 377 + 15;   // E2 lv1 atk 377 + X Stg1 atk 15（frame 加）
  const perHit = 1.5;         // S1 R7 atkScale
  const fragile = 1.25;       // 坚冰寒冷档
  const amplitude = 2;        // 2 段
  const period = 1.6;
  const duration = 30;

  const kit = gnosis(cfg({ index: 1, moduleType: 'X', stage: 1, golden: true, basicSkill: { mode: 'unsupported', attacksWhenInactive: true } }));
  const fr = frag(kit);
  assert.ok(close(fr.v, 25));

  const shots = Math.floor(duration / period);
  let total = 0;
  for (let i = 0; i < shots; i++) {
    for (const s of fire(kit, true)) total += baseAtk * s.scale * (1 + fr.v / 100);
  }
  const dps = total / (shots * period);
  const expected = baseAtk * perHit * amplitude * fragile / period;
  assert.ok(Math.abs(dps - expected) / expected <= 0.005, `dps=${dps} expected≈${expected}`);
});


// ---- Y 模组 SP 回复（精英/领袖在场时 +0.25/秒） ----

test('gnosis Y 模组：eliteTarget 时 spRecoveryPerSecond 0.25，否则 0', () => {
  const y = gnosis(cfg({ moduleType: 'Y', stage: 2 }));
  assert.ok(y.spRecoveryPerSecond, 'Y 模组应有 spRecoveryPerSecond');
  assert.equal(y.spRecoveryPerSecond!({ eliteTarget: true } as BattleActions), 0.25);
  assert.equal(y.spRecoveryPerSecond!({ eliteTarget: false } as BattleActions), 0);
  // X / 无模组不提供
  assert.equal(gnosis(cfg({ moduleType: 'X', stage: 3 })).spRecoveryPerSecond, undefined);
});

// ---- 真实引擎：S2（默认技能，instant+unsupported）必须施放 ----

test('gnosis 真实引擎：默认 S2 会施放并产生 gnosis.s2 伤害', () => {
  const id = 'char_206_gnosis';
  const subject = { slotId: 's', role: 'subject' as const, build: createKitBuild(id, 'normal', 2) };
  const scen = { phases: [{ kind: 'wave' as const, tickRate: 30 as const, duration: 120 }], formula: DEFAULT_FORMULA,
    rounding: DEFAULT_ROUNDING, target: { hp: 1e9, def: 0, res: 0 } };
  const sim = simulateBattle({ team: { members: [subject] }, scenario: scen }, subject);
  assert.ok(sim.main.casts.length > 0, `casts=${sim.main.casts.length}`);
  assert.ok(sim.events.some((e) => e.modelId === 'gnosis.s2'), 'S2 应产生伤害事件');
});
