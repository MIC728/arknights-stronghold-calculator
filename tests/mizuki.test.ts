import assert from 'node:assert/strict';
import test from 'node:test';
import { mizuki } from '../src/attack/builtin/operators/mizuki.ts';
import type { BattleActions, OperatorConfig, TraitContext } from '../src/attack/builtin/operators/types.ts';

const close = (a: number, b: number, tol = 1e-9) => Math.abs(a - b) < tol;
const sum = (mods: readonly { k: string; v: number }[], k: string) =>
  mods.filter((m) => m.k === k).reduce((a, m) => a + m.v, 0);

type Strike = {
  readonly scale: number;
  readonly type: string;
  readonly tag: string;
  readonly modelId?: string;
  readonly additional?: boolean;
  readonly atkBase?: number;
};

const CARD_ATK = 865; // E2 lv90 卡面攻击

const cfg = (over: Partial<OperatorConfig> = {}): OperatorConfig => ({
  index: 1, stage: 1, golden: true, moduleType: 'X', effects: {}, moduleAttributes: {},
  basicAttack: { damageType: 'physical', attacksWhenInactive: true, attacksWhenActive: true },
  basicSkill: { mode: 'nextAttack', atkScale: 2.3, damageType: 'physical' },
  ...over,
});

const traitCtx = { state: 'normal' as const, at: 0, alliesInRange: () => 0, stacks: () => 0, blocking: false };

/** 带 cardAtk / hp / targetMaxHp 的最小 ctx（talent1 额外命中用 cardAtk）。 */
function fire(kit: ReturnType<typeof mizuki>, active: boolean, targets: number[] = [0], hps?: Record<number, number>) {
  const hits: Strike[] = [];
  const ctx = {
    targets,
    cardAtk: () => CARD_ATK,
    targetMaxHp: 1000,
    hp: (t: number) => hps?.[t] ?? 1000,
    attack: (_t: number, s: Strike) => { hits.push(s); return 1; },
  };
  kit.fire(ctx as never as BattleActions, active);
  return hits;
}

const talentHits = (hits: Strike[]) => hits.filter((h) => h.modelId === 'mizuki.t1');

// ---- 潜伏者 AoE ----

test('mizuki：普攻命中范围内全部目标（单桩=1），物理 ×1', () => {
  const kit = mizuki(cfg({ index: 2, basicSkill: { mode: 'window', atkPct: 20, intervalAdd: -1.2, attacksWhenInactive: true, attacksWhenActive: true } }));
  const single = fire(kit, false, [0]);
  const mainSingle = single.filter((h) => h.modelId === 'attack.normal');
  assert.equal(mainSingle.length, 1);
  assert.equal(mainSingle[0]!.type, 'physical');
  assert.ok(close(mainSingle[0]!.scale, 1));
  const multi = fire(kit, false, [0, 1, 2, 3]).filter((h) => h.modelId === 'attack.normal');
  assert.equal(multi.length, 4);
});

// ---- 天赋 1 ----

test('mizuki 天赋 1：额外法术命中取 cardAtk × 0.5（E2），附加段', () => {
  const kit = mizuki(cfg({ index: 2, moduleType: undefined, stage: 0, golden: true, basicSkill: { mode: 'window', atkPct: 20, attacksWhenInactive: true, attacksWhenActive: true } }));
  const t = talentHits(fire(kit, false, [0]));
  assert.equal(t.length, 1);
  assert.equal(t[0]!.type, 'arts');
  assert.ok(close(t[0]!.scale, 0.5));
  assert.equal(t[0]!.atkBase, CARD_ATK);
  assert.equal(t[0]!.additional, false);
});

test('mizuki 天赋 1：X Stg1 scale 0.5/基础 1、Stg2 0.55/2、Stg3 0.6/2', () => {
  const win = { mode: 'window' as const, atkPct: 20, attacksWhenInactive: true, attacksWhenActive: true };
  // Stg1 未改写：0.5 / 1
  const x1 = mizuki(cfg({ index: 2, moduleType: 'X', stage: 1, basicSkill: win }));
  const t1 = talentHits(fire(x1, false, [0, 1, 2]));
  assert.equal(t1.length, 1, 'X Stg1 基础 1 目标');
  for (const h of t1) assert.ok(close(h.scale, 0.5));
  // Stg3：0.6 / 2
  const x3 = mizuki(cfg({ index: 2, moduleType: 'X', stage: 3, basicSkill: win }));
  const t3 = talentHits(fire(x3, false, [0, 1, 2]));
  assert.equal(t3.length, 2, 'X Stg3 基础 2 目标');
  for (const h of t3) assert.ok(close(h.scale, 0.6));
  // 单桩下只有 1 个目标 → 只打 1 个
  assert.equal(talentHits(fire(x3, false, [0])).length, 1);
});

test('mizuki 天赋 1：取最低血量目标（按 hp 升序）', () => {
  const kit = mizuki(cfg({ index: 2, moduleType: 'X', stage: 1, basicSkill: { mode: 'window', atkPct: 20, attacksWhenInactive: true, attacksWhenActive: true } }));
  // 三个目标，仅检测命中数（排序由 ctx.hp 决定，命中末段无法区分目标 id 除非记录）
  const t = talentHits(fire(kit, false, [0, 1], { 0: 900, 1: 100 }));
  assert.equal(t.length, 1, 'X Stg1 基础 1 目标');
  for (const h of t) assert.ok(close(h.scale, 0.5));
});

test('mizuki S1：主段 atkScale 2.3，天赋 1 倍率 ×talent_scale 2.3', () => {
  const kit = mizuki(cfg({ index: 1, moduleType: 'X', stage: 1, golden: true }));
  assert.equal(kit.chargeCount, 2);
  const hits = fire(kit, true, [0]);
  const main = hits.find((h) => h.modelId === 'mizuki.s1')!;
  assert.ok(close(main.scale, 2.3));
  assert.equal(main.type, 'physical');
  const t = talentHits(hits);
  assert.equal(t.length, 1);
  // talent_scale 2.3 × atk_scale 0.5（X Stg1 未改写）= 1.15
  assert.ok(close(t[0]!.scale, 0.5 * 2.3), `t1=${t[0]!.scale}`);
  assert.equal(t[0]!.atkBase, CARD_ATK);
});

// ---- 天赋 2 ----

test('mizuki 天赋 2：范围内有 hp<50% 敌人时 +10%（potential=0）', () => {
  const kit = mizuki(cfg({ index: 2, moduleType: 'X', stage: 1, golden: true }));
  const ctx = (hps: Record<number, number>) => ({
    targets: [0], targetMaxHp: 1000, hp: (t: number) => hps[t] ?? 1000, cardAtk: () => CARD_ATK,
  });
  kit.update!(ctx({ 0: 900 }) as never, false, 1 / 30);
  assert.equal(sum(kit.traitModifiers!(traitCtx as TraitContext), 'atkPct'), 0, '满血不触发');
  kit.update!(ctx({ 0: 400 }) as never, false, 1 / 30);
  assert.equal(sum(kit.traitModifiers!(traitCtx as TraitContext), 'atkPct'), 10);
});

test('mizuki 天赋 2：Y Stg1=10/Stg2=15/Stg3=20', () => {
  const ctx = { targets: [0], targetMaxHp: 1000, hp: () => 100, cardAtk: () => CARD_ATK };
  for (const [stg, want] of [[1, 10], [2, 15], [3, 20]] as const) {
    const kit = mizuki(cfg({ index: 2, moduleType: 'Y', stage: stg, golden: true }));
    kit.update!(ctx as never, false, 1 / 30);
    assert.equal(sum(kit.traitModifiers!(traitCtx as TraitContext), 'atkPct'), want, `Y Stg${stg}`);
  }
  const y3 = mizuki(cfg({ index: 2, moduleType: 'Y', stage: 3, golden: true }));
  y3.update!(ctx as never, false, 1 / 30);
  assert.equal(sum(y3.traitModifiers!(traitCtx as TraitContext), 'aspd'), 7);
});

// ---- S2/S3 目标数 ----

test('mizuki S2/S3：天赋额外目标 +1 / +2', () => {
  const s2 = mizuki(cfg({ index: 2, moduleType: 'X', stage: 3, basicSkill: { mode: 'window', atkPct: 20, intervalAdd: -1.2, attacksWhenInactive: true, attacksWhenActive: true } }));
  // X Stg3 基础 2 + S2 1 = 3
  assert.equal(talentHits(fire(s2, true, [0, 1, 2, 3])).length, 3);
  const s3 = mizuki(cfg({ index: 3, moduleType: 'X', stage: 3, basicSkill: { mode: 'window', atkPct: 105, attacksWhenInactive: true, attacksWhenActive: true } }));
  // X Stg3 基础 2 + S3 2 = 4
  assert.equal(talentHits(fire(s3, true, [0, 1, 2, 3, 4])).length, 4);
  // 单桩 S3 仍只 1 个
  assert.equal(talentHits(fire(s3, true, [0])).length, 1);
});

test('mizuki S2：activeModifiers atkPct 20 + intervalAdd -1.2（basic）', () => {
  const kit = mizuki(cfg({ index: 2, basicSkill: { mode: 'window', atkPct: 20, intervalAdd: -1.2, attacksWhenInactive: true, attacksWhenActive: true } }));
  assert.ok(close(sum(kit.activeModifiers!(1), 'atkPct'), 20));
  assert.ok(close(sum(kit.activeModifiers!(1), 'intervalAdd'), -1.2));
});

// ---- 端到端手算 ----

// 注：mizuki 尚未注册 registry；直接驱动 mizuki() 模型，按整发结算核对：
// 普攻（单桩）= atk×1.0 + 天赋 1 = cardAtk×0.5（法术）；X Stg1 atk +60。
test('mizuki 普攻 + 天赋 1 手算 DPS ≤0.5%（直接驱动模型）', () => {
  const idAtk = 692 + 60;      // E2 lv1 atk 692 + X Stg1 atk 60（frame 加）
  const cardAtk = 692;         // 卡面攻击（不含模组/技能加成）
  const talentScale = 0.5;     // X Stg1（未改写）
  const aspd = 100;
  const period = Math.round((3.5 * 100 / aspd) * 30) / 30;
  const duration = 35;

  const kit = mizuki(cfg({ index: 2, moduleType: 'X', stage: 1, golden: true,
    basicSkill: { mode: 'window', atkPct: 0, attacksWhenInactive: true, attacksWhenActive: false } }));

  const shots = Math.floor(duration / period);
  let total = 0;
  for (let i = 0; i < shots; i++) {
    // 普攻（非技能窗口）：主段物理 atk，+ 天赋1 法术 cardAtk×0.5
    const hits = fire(kit, false, [0]);
    for (const h of hits) {
      if (h.modelId === 'attack.normal') total += idAtk * h.scale;
      else if (h.modelId === 'mizuki.t1') total += cardAtk * h.scale;
    }
  }
  const dps = total / (shots * period);
  const expected = (idAtk + cardAtk * talentScale) / period;
  assert.ok(Math.abs(dps - expected) / expected <= 0.005, `dps=${dps} expected≈${expected}`);
});

