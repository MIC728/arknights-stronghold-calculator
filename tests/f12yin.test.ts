import assert from 'node:assert/strict';
import test from 'node:test';
import { f12yin } from '../src/attack/builtin/operators/f12yin.ts';
import type { BattleActions, OperatorConfig, TraitContext } from '../src/attack/builtin/operators/types.ts';
import { createKitBuild, DEFAULT_FORMULA, DEFAULT_ROUNDING } from '../src/index.ts';
import { simulateTeamBattle } from '../src/engine/battle.ts';

const close = (a: number, b: number, tol = 1e-9) => Math.abs(a - b) < tol;
const sum = (mods: readonly { k: string; v: number }[], k: string) =>
  mods.filter((m) => m.k === k).reduce((a, m) => a + m.v, 0);

type Strike = { readonly scale: number; readonly type: string; readonly tag: string; readonly modelId?: string };

const cfg = (over: Partial<OperatorConfig> = {}): OperatorConfig => ({
  index: 1, stage: 1, golden: true, moduleType: 'Y', effects: {}, moduleAttributes: {},
  basicAttack: { damageType: 'physical', attacksWhenInactive: true, attacksWhenActive: true },
  basicSkill: { mode: 'nextAttack', atkScale: 2 },
  ...over,
});

const traitCtx = { state: 'normal' as const, at: 0, alliesInRange: () => 0, stacks: () => 0, blocking: false };

function fire(kit: ReturnType<typeof f12yin>, active: boolean, targets: number[] = [0]): Strike[] {
  const hits: Strike[] = [];
  const ctx = { targets, attack: (_t: number, s: Strike) => { hits.push(s); return 1; } };
  kit.fire(ctx as never as BattleActions, active);
  return hits;
}

// ---- 弱点伤害 ----

test('f12yin：weaknessAll = true（全部伤害转弱点）', () => {
  assert.equal(f12yin(cfg()).weaknessAll, true);
});

// ---- 天赋 1 期望命中倍率 ----

test('f12yin 天赋 1：无/X 0.20×1.6 → 期望 1.12', () => {
  // 普攻（非技能）：scale = 1 + 0.2*(1.6-1) = 1.12
  const x = fire(f12yin(cfg({ moduleType: 'X', stage: 3 })), false)[0]!;
  assert.ok(close(x.scale, 1 + 0.2 * 0.6), `X=${x.scale}`);
  const none = fire(f12yin(cfg({ moduleType: undefined, stage: 0 })), false)[0]!;
  assert.ok(close(none.scale, 1.12));
  // Y Stg1 未改写：0.20×1.6 = 1.12
  const y1 = fire(f12yin(cfg({ moduleType: 'Y', stage: 1 })), false)[0]!;
  assert.ok(close(y1.scale, 1.12), `Y1=${y1.scale}`);
});

test('f12yin 天赋 1：Y Stg2 0.23×1.65、Stg3 0.25×1.7', () => {
  const y2 = fire(f12yin(cfg({ moduleType: 'Y', stage: 2 })), false)[0]!;
  assert.ok(close(y2.scale, 1 + 0.23 * 0.65), `Y2=${y2.scale}`);
  const y3 = fire(f12yin(cfg({ moduleType: 'Y', stage: 3 })), false)[0]!;
  assert.ok(close(y3.scale, 1 + 0.25 * 0.7), `Y3=${y3.scale}`);
});

test('f12yin S3：概率提升 48%/55%，crit 沿用天赋档', () => {
  const win = { mode: 'window' as const, atkPct: 70, intervalAdd: 0.7, attacksWhenInactive: true, attacksWhenActive: true };
  // R7 0.55 × crit 1.6（X）→ 1.33
  const r7 = fire(f12yin(cfg({ index: 3, moduleType: 'X', golden: true, basicSkill: win })), true)[0]!;
  assert.ok(close(r7.scale, 1 + 0.55 * 0.6), `S3 R7=${r7.scale}`);
  // R4 0.48 × 1.6 → 1.288
  const r4 = fire(f12yin(cfg({ index: 3, moduleType: 'X', golden: false, basicSkill: { mode: 'window', atkPct: 55, intervalAdd: 0.7 } })), true)[0]!;
  assert.ok(close(r4.scale, 1 + 0.48 * 0.6), `S3 R4=${r4.scale}`);
  // Y Stg3 crit 1.7，R7 prob 0.55 → 1.385
  const y3 = fire(f12yin(cfg({ index: 3, moduleType: 'Y', stage: 3, golden: true, basicSkill: win })), true)[0]!;
  assert.ok(close(y3.scale, 1 + 0.55 * 0.7), `S3 Y3=${y3.scale}`);
  // 非技能态仍用普通天赋概率
  const normal = fire(f12yin(cfg({ index: 3, moduleType: 'X', golden: true, basicSkill: win })), false)[0]!;
  assert.ok(close(normal.scale, 1.12));
});

// ---- 模组攻速 ----

test('f12yin Y 模组攻速 +10；X 无', () => {
  assert.equal(sum(f12yin(cfg({ moduleType: 'Y', stage: 1 })).traitModifiers!(traitCtx as TraitContext), 'aspd'), 10);
  assert.equal(sum(f12yin(cfg({ moduleType: 'X', stage: 3 })).traitModifiers!(traitCtx as TraitContext), 'aspd'), 0);
});

test('f12yin：间隔 0.78*100/aspd（Y Stg1 aspd 110）', () => {
  const kit = f12yin(cfg({ moduleType: 'Y', stage: 1 }));
  const aspd = 100 + sum(kit.traitModifiers!(traitCtx as TraitContext), 'aspd');
  assert.equal(aspd, 110);
  assert.ok(close(0.78 * 100 / aspd, 0.78 * 100 / 110));
});

// ---- 技能 ----

test('f12yin S1：最多 2 目标，各 atkScale × 期望倍率', () => {
  const kit = f12yin(cfg({ index: 1, moduleType: 'X', basicSkill: { mode: 'nextAttack', atkScale: 2 } }));
  const one = fire(kit, true, [0]);
  assert.equal(one.length, 1);
  assert.ok(close(one[0]!.scale, 2 * 1.12));
  assert.equal(one[0]!.modelId, 'f12yin.s1');
  assert.equal(one[0]!.type, 'physical');
  assert.equal(fire(kit, true, [0, 1]).length, 2);
  assert.equal(fire(kit, true, [0, 1, 2, 3]).length, 2, '最多 2 目标');
});

test('f12yin S2：常驻姿态 atkPct 50（index===2），普攻单段', () => {
  const kit = f12yin(cfg({ index: 2, moduleType: 'X', basicSkill: { mode: 'unsupported', attacksWhenInactive: true } }));
  assert.ok(close(sum(kit.traitModifiers!(traitCtx as TraitContext), 'atkPct'), 50));
  // R4 +35
  const r4 = f12yin(cfg({ index: 2, moduleType: 'X', golden: false, basicSkill: { mode: 'unsupported', attacksWhenInactive: true } }));
  assert.ok(close(sum(r4.traitModifiers!(traitCtx as TraitContext), 'atkPct'), 35));
  // 普攻正常
  const normal = fire(kit, false);
  assert.equal(normal.length, 1);
  assert.equal(normal[0]!.modelId, 'attack.normal');
});

test('f12yin S3：2 连击、最多 3 目标，atkPct 70（generic）', () => {
  const kit = f12yin(cfg({ index: 3, moduleType: 'X', basicSkill: { mode: 'window', atkPct: 70, intervalAdd: 0.7, attacksWhenInactive: true, attacksWhenActive: true } }));
  assert.ok(close(sum(kit.activeModifiers!(1), 'atkPct'), 70));
  assert.ok(close(sum(kit.activeModifiers!(1), 'intervalAdd'), 0.7));
  // 单桩：2 连击 → 2 段
  assert.equal(fire(kit, true, [0]).length, 2);
  // 3 目标：3×2 = 6 段
  assert.equal(fire(kit, true, [0, 1, 2]).length, 6);
  // 5 目标：最多 3 → 6 段
  assert.equal(fire(kit, true, [0, 1, 2, 3, 4]).length, 6, '最多 3 目标');
  for (const h of fire(kit, true, [0])) assert.equal(h.modelId, 'f12yin.s3');
});

// ---- 端到端手算 ----

// 注：直接驱动 f12yin() 模型，按整发结算核对：
// Y Stg1 aspd 110 → 间隔 0.78*100/110；普攻单段 × 期望倍率 1.12。
test('f12yin Y Stg1 普攻手算 DPS ≤0.5%（直接驱动模型）', () => {
  const baseAtk = 475 + 50;   // E2 lv1 atk 475 + Y Stg1 atk 50（frame 加）
  const crit = 1 + 0.2 * 0.6; // 1.12
  const aspd = 100 + 10;      // Y Stg1 攻速 +10
  const period = Math.round((0.78 * 100 / aspd) * 30) / 30;
  const duration = 30;

  const kit = f12yin(cfg({ index: 1, moduleType: 'Y', stage: 1, golden: true, basicSkill: { mode: 'nextAttack', atkScale: 2 } }));
  const shots = Math.floor(duration / period);
  let total = 0;
  for (let i = 0; i < shots; i++) {
    for (const s of fire(kit, false)) total += baseAtk * s.scale;
  }
  const dps = total / (shots * period);
  const expected = baseAtk * crit / period;
  assert.ok(Math.abs(dps - expected) / expected <= 0.005, `dps=${dps} expected≈${expected}`);
});

// ---- 真实引擎：弱点伤害转换 ----

test('f12yin weaknessAll 在引擎主命中生效：高防选法术、高抗选物理', () => {
  const run = (def: number, res: number) => {
    const build = createKitBuild('char_264_f12yin', 'golden', 1, null);
    const battle = simulateTeamBattle({
      team: { members: [{ slotId: 's', role: 'subject', build }] },
      scenario: {
        phases: [{ kind: 'wave', tickRate: 30, duration: 10 }],
        target: { hp: 1e9, def, res },
        formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING,
      },
      bucketSeconds: 0,
    });
    const events = battle.members.get('s')!.events;
    const primary = events.find((e) => e.primaryAttack);
    assert.ok(primary, 'no primary event');
    return primary.byType;
  };
  const highDef = run(500, 0);
  assert.ok((highDef.arts ?? 0) > 0, `高防应选法术 byType=${JSON.stringify(highDef)}`);
  const highRes = run(0, 50);
  assert.ok((highRes.physical ?? 0) > 0, `高抗应选物理 byType=${JSON.stringify(highRes)}`);
});
