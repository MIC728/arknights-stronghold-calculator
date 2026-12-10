import assert from 'node:assert/strict';
import test from 'node:test';
import { pallas, PALLAS_PARAMS } from '../src/attack/builtin/operators/pallas.ts';
import type { BattleActions, OperatorConfig, TraitContext } from '../src/attack/builtin/operators/types.ts';
import { store } from '../src/index.ts';
import {
  calculate, createKitBuild, DEFAULT_FORMULA, DEFAULT_ROUNDING,
} from '../src/index.ts';
import type { ScenarioProfile } from '../src/index.ts';
import { mergeModifiers } from '../src/domain/modifier.ts';

const close = (a: number, b: number, tol = 1e-9) => Math.abs(a - b) < tol;
const sum = (mods: readonly { k: string; v: number }[], k: string) =>
  mods.filter((m) => m.k === k).reduce((a, m) => a + m.v, 0);

type Strike = { readonly scale: number; readonly type: string; readonly tag: string; readonly modelId?: string };

const cfg = (over: Partial<OperatorConfig> = {}): OperatorConfig => ({
  index: 1, stage: 3, golden: true, moduleType: 'X', effects: {}, moduleAttributes: {}, slotId: 'pallas',
  basicAttack: { damageType: 'physical', attacksWhenInactive: true, attacksWhenActive: true },
  basicSkill: { mode: 'nextAttack', atkScale: 1.45, damageType: 'physical' },
  ...over,
});

const traitCtx = { state: 'normal' as const, at: 0, alliesInRange: () => 0, stacks: () => 0, blocking: false };

function fire(kit: ReturnType<typeof pallas>, active: boolean, targets: number[] = [0]): Strike[] {
  const hits: Strike[] = [];
  const ctx = { targets, attack: (_t: number, s: Strike) => { hits.push(s); return 1; } };
  kit.fire(ctx as never as BattleActions, active);
  return hits;
}

// traitModifiers 里的天赋 atkPct 是常驻值（不再与 S3 peak 合并）。
const talentAtk = (kit: ReturnType<typeof pallas>) => sum(kit.traitModifiers!(traitCtx as TraitContext), 'atkPct');
// 窗口内实际生效的 atkPct：天赋 + generic 技能 + S3 精力充沛，经 mergeModifiers 同组取最高。
const mergedAtk = (kit: ReturnType<typeof pallas>, casts = 1) =>
  sum(mergeModifiers([
    ...kit.traitModifiers!(traitCtx as TraitContext),
    ...(kit.activeModifiers?.(casts) ?? []),
  ]), 'atkPct');

// ---- 教官特性 / 攻速 ----

test('pallas：教官特性命中倍率 X 模组 ×1.3，其余 ×1.2', () => {
  const x = fire(pallas(cfg({ index: 2, moduleType: 'X', stage: 3, basicSkill: { mode: 'window', atkPct: 50 } })), true);
  assert.equal(x.length, 1);
  assert.ok(close(x[0]!.scale, 1.3), `X=${x[0]!.scale}`);
  const y = fire(pallas(cfg({ index: 2, moduleType: 'Y', stage: 3, basicSkill: { mode: 'window', atkPct: 50 } })), true);
  assert.ok(close(y[0]!.scale, 1.2), `Y=${y[0]!.scale}`);
  const none = fire(pallas(cfg({ index: 2, moduleType: undefined, stage: 0, basicSkill: { mode: 'window', atkPct: 50 } })), true);
  assert.ok(close(none[0]!.scale, 1.2), `none=${none[0]!.scale}`);
});

test('pallas：Y 模组攻速 +3/4/5 注入；X 无攻速', () => {
  assert.equal(sum(pallas(cfg({ moduleType: 'Y', stage: 1 })).traitModifiers!(traitCtx as TraitContext), 'aspd'), 3);
  assert.equal(sum(pallas(cfg({ moduleType: 'Y', stage: 2 })).traitModifiers!(traitCtx as TraitContext), 'aspd'), 4);
  assert.equal(sum(pallas(cfg({ moduleType: 'Y', stage: 3 })).traitModifiers!(traitCtx as TraitContext), 'aspd'), 5);
  assert.equal(sum(pallas(cfg({ moduleType: 'X', stage: 3 })).traitModifiers!(traitCtx as TraitContext), 'aspd'), 0);
});

test('pallas：间隔 1.05*100/aspd（Y Stg3 aspd 105）', () => {
  const kit = pallas(cfg({ moduleType: 'Y', stage: 3 }));
  const aspd = 100 + sum(kit.traitModifiers!(traitCtx as TraitContext), 'aspd');
  assert.equal(aspd, 105);
  assert.ok(close(1.05 * 100 / aspd, 1.0));
});

// ---- 天赋 1 精力充沛 ----

test('pallas：天赋 1 精力充沛 atkPct 无模组/Y 25，X Stg1=25/Stg2=27/Stg3=30', () => {
  assert.equal(talentAtk(pallas(cfg({ moduleType: undefined, stage: 0 }))), 25);
  assert.equal(talentAtk(pallas(cfg({ moduleType: 'Y', stage: 3 }))), 25);
  assert.equal(talentAtk(pallas(cfg({ moduleType: 'X', stage: 1 }))), 25);
  assert.equal(talentAtk(pallas(cfg({ moduleType: 'X', stage: 2 }))), 27);
  assert.equal(talentAtk(pallas(cfg({ moduleType: 'X', stage: 3 }))), 30);
});

// ---- S1 两连击 ----

test('pallas S1：两段，各 atkScale × 教官倍率', () => {
  const x = fire(pallas(cfg({ index: 1, moduleType: 'X', stage: 3 })), true);
  assert.equal(x.length, 2);
  for (const s of x) {
    assert.ok(close(s.scale, 1.45 * 1.3), `X=${s.scale}`);
    assert.equal(s.tag, 'skill');
    assert.equal(s.modelId, 'pallas.s1');
    assert.equal(s.type, 'physical');
  }
  const y = fire(pallas(cfg({ index: 1, moduleType: 'Y', stage: 3 })), true);
  assert.equal(y.length, 2);
  for (const s of y) assert.ok(close(s.scale, 1.45 * 1.2), `Y=${s.scale}`);
  // 普攻也吃教官倍率。
  const n = fire(pallas(cfg({ index: 1, moduleType: 'Y', stage: 3 })), false);
  assert.equal(n.length, 1);
  assert.ok(close(n[0]!.scale, 1.2));
  assert.equal(n[0]!.modelId, 'attack.normal');
});

// ---- S2 / S3 ----

test('pallas S2：窗口 atkPct 50（generic），单段 × 教官倍率', () => {
  const kit = pallas(cfg({ index: 2, moduleType: 'Y', stage: 3, basicSkill: { mode: 'window', atkPct: 50, attacksWhenInactive: true, attacksWhenActive: true } }));
  assert.ok(close(sum(kit.activeModifiers!(1), 'atkPct'), 50));
  const hits = fire(kit, true);
  assert.equal(hits.length, 1);
  assert.ok(close(hits[0]!.scale, 1.2));
});

test('pallas S3：atkPct 70（generic），最多 max_target 3 个目标（单桩=1）', () => {
  // 选队友目标以隔离 generic 的 70；自身目标会额外带 S3 自身精力充沛。
  const kit = pallas(cfg({ index: 3, moduleType: 'Y', stage: 3, paramChoices: { s3Target: 'ally' }, basicSkill: { mode: 'window', atkPct: 70, attacksWhenInactive: true, attacksWhenActive: true } }));
  assert.ok(close(sum(kit.activeModifiers!(1), 'atkPct'), 70));
  assert.equal(fire(kit, true, [0]).length, 1);
  assert.equal(fire(kit, true, [0, 1, 2, 3, 4]).length, 3, 'max_target 3 上限');
  const hit = fire(kit, true, [0])[0]!;
  assert.equal(hit.modelId, 'pallas.s3');
  assert.equal(hit.type, 'physical');
});

// ---- S3 精力充沛：同类取最高 ----

const r7Window = { mode: 'window' as const, atkPct: 70, attacksWhenInactive: true, attacksWhenActive: true };

test('pallas S3：s3Target=self 时天赋 +25/30 常驻，窗口内精力充沛同组取最高（不拆账、不相加）', () => {
  // X Stg3：天赋 30，S3 R7 peak 40，generic 70 → 合并后 40 + 70 = 110。
  const self = pallas(cfg({ index: 3, moduleType: 'X', stage: 3, paramChoices: { s3Target: 'self' }, basicSkill: r7Window }));
  assert.equal(talentAtk(self), 30, `X3 talent=${talentAtk(self)}`);
  assert.ok(close(mergedAtk(self), 110), `X3 merged=${mergedAtk(self)}`);
  // 未选 / 'self' 等价
  const unset = pallas(cfg({ index: 3, moduleType: 'X', stage: 3, basicSkill: r7Window }));
  assert.ok(close(mergedAtk(unset), 110));
  // Y 模组：天赋 25，S3 peak 40 → 仍取 40 + 70 = 110。
  const y = pallas(cfg({ index: 3, moduleType: 'Y', stage: 3, paramChoices: { s3Target: 'self' }, basicSkill: r7Window }));
  assert.equal(talentAtk(y), 25, `Y talent=${talentAtk(y)}`);
  assert.ok(close(mergedAtk(y), 110), `Y merged=${mergedAtk(y)}`);
  // X Stg3 R4：天赋 30，S3 peak 35，generic 55 → 35 + 55 = 90。
  const r4 = pallas(cfg({ index: 3, moduleType: 'X', stage: 3, golden: false, paramChoices: { s3Target: 'self' }, basicSkill: { mode: 'window', atkPct: 55 } }));
  assert.ok(close(mergedAtk(r4), 90), `X3 R4 merged=${mergedAtk(r4)}`);
  // 窗口外不调用 activeModifiers：只剩天赋常驻值，不会被 S3 peak 污染。
  assert.equal(talentAtk(self), 30);
});

test('pallas S3：目标为队友时自身只保留天赋 1，并向该队友推送同组精力充沛', () => {
  const ally = pallas(cfg({ index: 3, moduleType: 'X', stage: 3, slotId: 'pallas', paramChoices: { s3Target: 'ally' }, basicSkill: r7Window }));
  assert.equal(talentAtk(ally), 30, `ally=${talentAtk(ally)}`);
  // 自身不拿 S3 peak：天赋 30 + generic 70 = 100。
  assert.ok(close(mergedAtk(ally), 100), `ally merged=${mergedAtk(ally)}`);
  const y = pallas(cfg({ index: 3, moduleType: 'Y', stage: 3, paramChoices: { s3Target: 'ally' }, basicSkill: r7Window }));
  assert.equal(talentAtk(y), 25, `Y ally=${talentAtk(y)}`);

  // cast 推送给队友：atkPct 40（R7），时长为窗口剩余，带 vigorous 组。
  const calls: Array<{ slot: string; k: string; v: number; seconds: number; src: string; group?: string }> = [];
  const ctx = {
    time: 10, windowEnd: 40,
    team: { buff: (slot: string, k: 'atkPct' | 'aspd', v: number, seconds: number, src: string, _decay?: number, group?: string) => { calls.push({ slot, k, v, seconds, src, group }); } },
  };
  ally.cast!(ctx as never as BattleActions);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], { slot: 'ally', k: 'atkPct', v: 40, seconds: 30, src: 'skill:pallas.s3', group: 'vigorous' });
  // 自身（self）不推送
  const calls2: unknown[] = [];
  const selfKit = pallas(cfg({ index: 3, paramChoices: { s3Target: 'self' }, basicSkill: r7Window }));
  selfKit.cast!({ time: 10, windowEnd: 40, team: { buff: (..._args: unknown[]) => { calls2.push(1); } } } as never as BattleActions);
  assert.equal(calls2.length, 0);
});

test('pallas S3：失效的精力充沛目标槽位回退为自己（单编位仍生效）', () => {
  const scenario = {
    phases: [{ kind: 'wave', tickRate: 30, duration: 60 }],
    formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING, target: { hp: 1e9, def: 0, res: 0 },
  } as ScenarioProfile;
  // 队伍变动后残留的旧队友槽位：必须归一到自己，不能静默走队友分支。
  const build = { ...createKitBuild('char_485_pallas', 'golden', 3), params: { s3Target: 'removed' } };
  const r = calculate({
    team: { members: [{ slotId: 's', role: 'subject', build }] },
    scenario, bucketSeconds: 0, includeSkillRounds: true,
  });
  const round = r.observedSkillRounds?.[0];
  assert.ok(round, '应记录到 S3 技能轮');
  const atkPct = round.panel!.modifiers.filter((m) => m.k === 'atkPct').reduce((a, m) => a + m.v, 0);
  assert.equal(atkPct, 110, `天赋 30 被 S3 40 覆盖 + 技能 70，实际 ${atkPct}`);
  assert.ok(r.warnings.some((w) => w.includes('目标=自己')), '精力充沛目标应回退为自己');
});

test('pallas：PALLAS_PARAMS 为 member 下拉（默认 self）', () => {
  assert.equal(PALLAS_PARAMS.length, 1);
  const p = PALLAS_PARAMS[0]!;
  assert.equal(p.key, 's3Target');
  assert.equal(p.kind, 'member');
  assert.equal(p.groundOnly, true);
  assert.equal(p.default, 'self');
  assert.equal(p.skillIndex, 3);
  // S3 载入 params；其他技能不载入。
  assert.equal(pallas(cfg({ index: 3 })).params, PALLAS_PARAMS);
  assert.equal(pallas(cfg({ index: 1 })).params, undefined);
});

test('pallas Y + S1 手算 DPS ≤0.5%（直接驱动模型）', () => {
  const id = 'char_485_pallas';
  const baseAtk = store.getStatFrameLoosely(id, 2, 1)!.atk + 60; // Y Stg3 atk +60（frame 加）
  const talent = 1.25;        // 天赋 1 atkPct 25（Y 无改写）
  const trait = 1.2;          // 教官命中倍率（Y 未被改写）
  const aspd = 100 + 5;       // Y Stg3 攻速 +5
  const period = Math.round((1.05 * 100 / aspd) * 30) / 30; // 30fps 就近取整
  const duration = 90;

  const basicSkill = { mode: 'nextAttack' as const, atkScale: 1.45, damageType: 'physical' as const };
  // S1 是攻击回复，每发都开技、两段都按技能形态。
  const kit = pallas(cfg({ index: 1, moduleType: 'Y', stage: 3, basicSkill }));

  const strikes: Strike[] = [];
  const ctx = { targets: [0], attack: (_t: number, s: Strike) => { strikes.push(s); return 1; } };
  const attacks = Math.floor(duration / period);
  let total = 0;
  for (let i = 0; i < attacks; i++) {
    strikes.length = 0;
    kit.fire(ctx as never as BattleActions, true);
    for (const s of strikes) total += baseAtk * s.scale * talent;
  }
  const dps = total / duration;
  // 每发两段，各 atkScale×1.2：期望 DPS = baseAtk×1.45×1.2×1.25×2 / period。
  const expected = baseAtk * 1.45 * trait * talent * 2 / period;
  assert.ok(Math.abs(dps - expected) / expected <= 0.005,
    `dps=${dps} expected≈${expected}`);
  // 普通攻击（非技能）：单段 atk×1.2×天赋。
  const normal = fire(kit, false)[0]!;
  assert.ok(close(normal.scale, trait), `normal scale=${normal.scale}`);
  assert.ok(close(baseAtk * normal.scale * talent, baseAtk * 1.2 * 1.25));
});

