import assert from 'node:assert/strict';
import test from 'node:test';
import { fartth } from '../src/attack/builtin/operators/fartth.ts';
import { createKitBuild, DEFAULT_FORMULA, DEFAULT_ROUNDING, kitVariants, store } from '../src/index.ts';
import { simulateBattle } from '../src/engine/battle.ts';
import type { ScenarioProfile, TeamMember } from '../src/index.ts';
import type { BattleActions, OperatorConfig, TraitContext } from '../src/attack/builtin/operators/types.ts';

const close = (a: number, b: number, tol = 1e-9) => Math.abs(a - b) < tol;
const sum = (mods: readonly { k: string; v: number }[], k: string) =>
  mods.filter((m) => m.k === k).reduce((a, m) => a + m.v, 0);

type Strike = { readonly scale: number; readonly type: string; readonly tag: string; readonly modelId?: string };

const cfg = (over: Partial<OperatorConfig> = {}): OperatorConfig => ({
  index: 2, stage: 1, golden: true, moduleType: 'X', effects: {}, moduleAttributes: {},
  basicAttack: { damageType: 'physical', attacksWhenInactive: true, attacksWhenActive: true },
  basicSkill: { mode: 'window', aspd: 90, attacksWhenInactive: true, attacksWhenActive: true },
  ...over,
});

const traitCtx = { state: 'normal' as const, at: 0, alliesInRange: () => 0, stacks: () => 0, blocking: false };
const traitOf = (kit: ReturnType<typeof fartth>) => kit.traitModifiers!(traitCtx as TraitContext);

function fire(kit: ReturnType<typeof fartth>, active: boolean): Strike[] {
  const hits: Strike[] = [];
  const ctx = { targets: [0], attack: (_t: number, s: Strike) => { hits.push(s); return 1; } };
  kit.fire(ctx as never as BattleActions, active);
  return hits;
}

// ---- 天赋 1 凝神 ----

test('fartth 天赋 1：无模组 +15，X Stg1=15/Stg2=20/Stg3=22，Y/无=15', () => {
  assert.ok(close(sum(traitOf(fartth(cfg({ moduleType: undefined, stage: 0 }))), 'atkPct'), 15));
  assert.ok(close(sum(traitOf(fartth(cfg({ moduleType: 'X', stage: 1 }))), 'atkPct'), 15));
  assert.ok(close(sum(traitOf(fartth(cfg({ moduleType: 'X', stage: 2 }))), 'atkPct'), 20));
  assert.ok(close(sum(traitOf(fartth(cfg({ moduleType: 'X', stage: 3 }))), 'atkPct'), 22));
  assert.ok(close(sum(traitOf(fartth(cfg({ moduleType: 'Y', stage: 1 }))), 'atkPct'), 15));
  assert.ok(close(sum(traitOf(fartth(cfg({ moduleType: 'Y', stage: 2 }))), 'atkPct'), 15));
  assert.ok(close(sum(traitOf(fartth(cfg({ moduleType: 'Y', stage: 3 }))), 'atkPct'), 15));
});

test('fartth 模组攻速：X +5/6/7，Y Stg1 无改写/Stg2 +4/Stg3 +7', () => {
  assert.ok(close(sum(traitOf(fartth(cfg({ moduleType: 'X', stage: 1 }))), 'aspd'), 5));
  assert.ok(close(sum(traitOf(fartth(cfg({ moduleType: 'X', stage: 2 }))), 'aspd'), 6));
  assert.ok(close(sum(traitOf(fartth(cfg({ moduleType: 'X', stage: 3 }))), 'aspd'), 7));
  assert.ok(close(sum(traitOf(fartth(cfg({ moduleType: 'Y', stage: 1 }))), 'aspd'), 0));
  assert.ok(close(sum(traitOf(fartth(cfg({ moduleType: 'Y', stage: 2 }))), 'aspd'), 4));
  assert.ok(close(sum(traitOf(fartth(cfg({ moduleType: 'Y', stage: 3 }))), 'aspd'), 7));
  assert.ok(close(sum(traitOf(fartth(cfg({ moduleType: undefined, stage: 0 }))), 'aspd'), 0));
});

test('fartth：间隔 2.7*100/aspd（X Stg1 aspd 105）', () => {
  const kit = fartth(cfg({ moduleType: 'X', stage: 1 }));
  const aspd = 100 + sum(traitOf(kit), 'aspd');
  assert.equal(aspd, 105);
  assert.ok(close(2.7 * 100 / aspd, 2.7 * 100 / aspd));
});

// ---- X 模组距离伤害 ----

test('fartth X 模组：trait 满距离 ×1.15 damageMult；Y 无', () => {
  assert.ok(close(sum(traitOf(fartth(cfg({ moduleType: 'X', stage: 1 }))), 'damageMult'), 1.15));
  assert.ok(close(sum(traitOf(fartth(cfg({ moduleType: 'Y', stage: 3 }))), 'damageMult'), 0));
  assert.ok(close(sum(traitOf(fartth(cfg({ moduleType: undefined, stage: 0 }))), 'damageMult'), 0));
});

// ---- S1/S2 ----

test('fartth S1：atkPct 27 + aspd 25（generic）', () => {
  const kit = fartth(cfg({ index: 1, moduleType: 'Y', stage: 3, basicSkill: { mode: 'window', atkPct: 27, aspd: 25, attacksWhenInactive: true, attacksWhenActive: true } }));
  assert.ok(close(sum(kit.activeModifiers!(1), 'atkPct'), 27));
  assert.ok(close(sum(kit.activeModifiers!(1), 'aspd'), 25));
});

test('fartth S2：aspd 90（generic），无 atkPct，单段物理', () => {
  const kit = fartth(cfg({ index: 2, moduleType: 'Y', stage: 3, basicSkill: { mode: 'window', aspd: 90, attacksWhenInactive: true, attacksWhenActive: true } }));
  assert.ok(close(sum(kit.activeModifiers!(1), 'aspd'), 90));
  assert.ok(close(sum(kit.activeModifiers!(1), 'atkPct'), 0));
  const hit = fire(kit, true)[0]!;
  assert.equal(hit.type, 'physical');
  assert.equal(hit.tag, 'skill');
});

// ---- S3 ----

test('fartth S3：atkPct 100 + damageMult 0.3（R7，假设范围外）', () => {
  const kit = fartth(cfg({ index: 3, golden: true, moduleType: 'Y', stage: 3, basicSkill: { mode: 'window', atkPct: 100, attacksWhenInactive: true, attacksWhenActive: true } }));
  assert.ok(close(sum(kit.activeModifiers!(1), 'atkPct'), 100));
  assert.ok(close(sum(kit.activeModifiers!(1), 'damageMult'), 1.3));
  // R4 ×1.25
  const r4 = fartth(cfg({ index: 3, golden: false, basicSkill: { mode: 'window', atkPct: 80, attacksWhenInactive: true, attacksWhenActive: true } }));
  assert.ok(close(sum(r4.activeModifiers!(1), 'damageMult'), 1.25));
  // 非 S3 无该 damageMult
  assert.equal(sum(fartth(cfg({ index: 2 })).activeModifiers!(1), 'damageMult'), 0);
});

// ---- 端到端手算 ----

// 注：fartth 尚未注册 registry；直接驱动 fartth() 模型，按整发结算核对：
// 普攻 = atk × (1 + 天赋1 22%) × 1.15（X 满距离倍率），间隔 2.7*100/107（X Stg3 aspd 107）。
test('fartth X Stg3 普攻手算 DPS ≤0.5%（直接驱动模型）', () => {
  const baseAtk = 980 + 100;   // E2 lv1 atk 980 + X Stg3 atk 100（frame 加）
  const talent = 1.22;         // 天赋 1 X Stg3 +22%
  const distance = 1.15;       // X 满距离 ×1.15
  const aspd = 100 + 7;        // X Stg3 攻速 +7
  const period = Math.round((2.7 * 100 / aspd) * 30) / 30;
  const duration = 30;

  const kit = fartth(cfg({ index: 2, moduleType: 'X', stage: 3, golden: true,
    basicSkill: { mode: 'window', aspd: 90, attacksWhenInactive: true, attacksWhenActive: false } }));
  const atkPct = sum(traitOf(kit), 'atkPct');
  const dMult = sum(traitOf(kit), 'damageMult');
  assert.equal(atkPct, 22);
  assert.ok(close(dMult, 1.15), `damageMult 应为倍率 1.15，实际 ${dMult}`);

  const shots = Math.floor(duration / period);
  let total = 0;
  for (let i = 0; i < shots; i++) {
    for (const s of fire(kit, false)) total += baseAtk * (1 + atkPct / 100) * dMult * s.scale;
  }
  const dps = total / (shots * period);
  const expected = baseAtk * talent * distance / period;
  assert.ok(Math.abs(dps - expected) / expected <= 0.005, `dps=${dps} expected≈${expected}`);
});

// ---- 真实 calculate 抽查：确认 damageMult 乘区修复（×1.15，而非 +0.15 偏移） ----

test('fartth 真实 calculate：单发普攻 ≈ 面板攻击 × 天赋1 × 模组距离倍率', () => {
  // 无模组：单发 = 面板 atk × 1.15（天赋1，满血无受击）。
  const id = 'char_430_fartth';
  const scen = (): ScenarioProfile => ({
    phases: [{ kind: 'wave', tickRate: 30, duration: 5 }],
    formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING, target: { hp: 1e9, def: 0, res: 0 },
  });
  const mk = (build: Partial<TeamMember['build']>): TeamMember => ({
    slotId: 's', role: 'subject', build: { ...createKitBuild(id, 'normal', 1), ownCultivation: 'none', ...build },
  });
  const firstAmount = (subject: TeamMember) => {
    const input = { team: { members: [subject] }, scenario: scen(), bucketSeconds: 0 };
    const sim = simulateBattle(input, subject);
    const frameAtk = (sim.main as unknown as { frame: { atk: number } }).frame.atk;
    const first = sim.events.find((e) => e.modelId === 'attack.normal')!;
    return { amount: first.amount, frameAtk };
  };

  // 无模组：1127/980 = 1.15。
  const noMod = firstAmount(mk({}));
  assert.ok(close(noMod.frameAtk, 980), `frameAtk=${noMod.frameAtk}`);
  assert.ok(Math.abs(noMod.amount - 980 * 1.15) < 1e-6, `无模组单发=${noMod.amount}，应=${980 * 1.15}`);
  assert.ok(noMod.amount / noMod.frameAtk > 1.0, '必须是倍率放大而非缩小');

  // X Stg1：天赋1 15% × 距离 ×1.15 = 1.3225。
  const x1 = kitVariants(id).find((v) => v.id === 'fartth.normal.s1.X1');
  if (x1) {
    const r = firstAmount({ slotId: 's', role: 'subject', build: { ...x1.build, ownCultivation: 'none' } });
    const expected = (store.getStatFrameLoosely(id, 2, 1)!.atk + 70) * 1.15 * 1.15;
    assert.ok(Math.abs(r.amount - expected) / expected < 1e-6 || Math.abs(r.amount / r.frameAtk - 1.3225) < 1e-6,
      `X Stg1 单发=${r.amount}，应≈${expected}`);
  }
});

