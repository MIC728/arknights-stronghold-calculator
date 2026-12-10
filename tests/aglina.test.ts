import assert from 'node:assert/strict';
import test from 'node:test';
import { aglina } from '../src/attack/builtin/operators/aglina.ts';
import type { AuraContext, BattleActions, OperatorConfig, TraitContext } from '../src/attack/builtin/operators/types.ts';
import { simulateBattle } from '../src/engine/battle.ts';
import { mergeModifiers } from '../src/domain/modifier.ts';
import {
  calculate, createKitBuild, DEFAULT_FORMULA, DEFAULT_ROUNDING, store,
} from '../src/index.ts';
import type { ScenarioProfile, TeamMember } from '../src/index.ts';

const close = (a: number, b: number, tol = 1e-9) => Math.abs(a - b) < tol;
const sum = (mods: readonly { k: string; v: number }[], k: string) =>
  mods.filter((m) => m.k === k).reduce((a, m) => a + m.v, 0);

type Strike = { readonly scale: number; readonly type: string; readonly tag: string; readonly modelId?: string };

const basic = {
  attack: { damageType: 'arts', attacksWhenInactive: true, attacksWhenActive: true } as const,
};

const cfg = (over: Partial<OperatorConfig> = {}): OperatorConfig => ({
  index: 3, stage: 1, golden: true, moduleType: 'X', effects: {}, moduleAttributes: {},
  basicAttack: { ...basic.attack },
  basicSkill: { mode: 'window', atkPct: 105, attacksWhenInactive: false, attacksWhenActive: true },
  ...over,
});

const traitCtx = { state: 'normal' as const, at: 0, alliesInRange: () => 0, stacks: () => 0, blocking: false };
const traitAspd = (kit: ReturnType<typeof aglina>) => sum(kit.traitModifiers!(traitCtx as TraitContext), 'aspd');

function fire(kit: ReturnType<typeof aglina>, active: boolean, targets: number[] = [0]): Strike[] {
  const hits: Strike[] = [];
  const ctx = { targets, attack: (_t: number, s: Strike) => { hits.push(s); return 1; } };
  kit.fire(ctx as never as BattleActions, active);
  return hits;
}

// ---- 属性 / 攻速 ----

test('aglina：X Stg1 自身攻速 100+7+4=111，间隔 1.9*100/111', () => {
  const kit = aglina(cfg({ moduleType: 'X', stage: 1 }));
  assert.equal(100 + traitAspd(kit), 111);
  assert.ok(close(1.9 * 100 / 111, 1.9 * 100 / (100 + traitAspd(kit))));
});

test('aglina：各模组自身攻速 7 / 11 / 12 / 13 / A 12/13/14', () => {
  assert.equal(traitAspd(aglina(cfg({ moduleType: 'Y', stage: 1 }))), 7);
  assert.equal(traitAspd(aglina(cfg({ moduleType: 'X', stage: 1 }))), 7 + 4);
  assert.equal(traitAspd(aglina(cfg({ moduleType: 'X', stage: 2 }))), 7 + 5);
  assert.equal(traitAspd(aglina(cfg({ moduleType: 'X', stage: 3 }))), 7 + 6);
  assert.equal(traitAspd(aglina(cfg({ moduleType: 'A', stage: 1 }))), 7 + 5);
  assert.equal(traitAspd(aglina(cfg({ moduleType: 'A', stage: 2 }))), 7 + 6);
  assert.equal(traitAspd(aglina(cfg({ moduleType: 'A', stage: 3 }))), 7 + 7);
});

test('aglina：aura 对自身不生效，对友方 X Stg1=7（无改写）/Stg2=7+3/Stg3=7+5', () => {
  const x1 = aglina(cfg({ moduleType: 'X', stage: 1 }));
  assert.equal(sum(x1.auraModifiers!({ self: true, inRange: true } as AuraContext), 'aspd'), 0);
  assert.equal(sum(x1.auraModifiers!({ self: false, inRange: true } as AuraContext), 'aspd'), 7, 'X Stg1 未改写');
  assert.equal(sum(x1.auraModifiers!({ self: false, inRange: false } as AuraContext), 'aspd'), 7);
  const x2 = aglina(cfg({ moduleType: 'X', stage: 2 }));
  assert.equal(sum(x2.auraModifiers!({ self: false, inRange: true } as AuraContext), 'aspd'), 10);
  const x3 = aglina(cfg({ moduleType: 'X', stage: 3 }));
  assert.equal(sum(x3.auraModifiers!({ self: false, inRange: true } as AuraContext), 'aspd'), 12);
});

test('aglina：同干员多编位的同名攻速光环只生效一份', () => {
  const ctx = { self: false, inRange: true } as AuraContext;
  const one = aglina(cfg({ slotId: 'a' })).auraModifiers!(ctx);
  const both = [...one, ...aglina(cfg({ slotId: 'b' })).auraModifiers!(ctx)];
  assert.equal(sum(one, 'aspd'), 7);
  assert.equal(sum(mergeModifiers(both), 'aspd'), 7, '两个安洁莉娜不叠加');
});

test('aglina：X 模组 SP+0.2/s，Y 默认无', () => {
  assert.equal(aglina(cfg({ moduleType: 'X', stage: 1 })).spRecoveryPerSecond!({} as BattleActions), 0.2);
  assert.equal(aglina(cfg({ moduleType: 'Y', stage: 1 })).spRecoveryPerSecond, undefined);
});

// ---- 技能 ----

const windowSkill = (atkPct?: number, extra: object = {}) =>
  ({ mode: 'window' as const, ...(atkPct !== undefined ? { atkPct } : {}), attacksWhenInactive: false, attacksWhenActive: true, ...extra });

test('aglina S2：攻击间隔乘以 0.15', () => {
  const kit = aglina(cfg({ index: 2, moduleType: 'X', stage: 1, basicSkill: windowSkill(undefined, { atkScale: 0.4, damageType: 'arts' }) }));
  const mods = kit.activeModifiers!(1);
  assert.equal(sum(mods, 'intervalAdd'), 0);
  assert.ok(close(sum(mods, 'intervalMult'), 0.15));
});

test('aglina S2：攻击倍率 atkScale 0.4 法术，技能期才攻击', () => {
  const kit = aglina(cfg({ index: 2, moduleType: 'X', stage: 1, basicSkill: windowSkill(undefined, { atkScale: 0.4, damageType: 'arts' }) }));
  assert.equal(kit.canAttack(false), false);
  assert.equal(kit.canAttack(true), true);
  const hits = fire(kit, true);
  assert.equal(hits.length, 1);
  assert.ok(close(hits[0]!.scale, 0.4));
  assert.equal(hits[0]!.type, 'arts');
  assert.equal(hits[0]!.tag, 'skill');
});

test('aglina S3：atkPct 105，命中全部 targets（单桩=1）', () => {
  const kit = aglina(cfg({ index: 3, basicSkill: windowSkill(105) }));
  assert.ok(close(sum(kit.activeModifiers!(1), 'atkPct'), 105));
  assert.equal(fire(kit, true, [0]).length, 1);
  assert.equal(fire(kit, true, [0, 1, 2, 3, 4, 5]).length, 5, 'max_target 5 上限');
  const hits = fire(kit, true, [0]);
  assert.equal(hits[0]!.tag, 'skill');
  assert.equal(hits[0]!.type, 'arts');
  assert.equal(hits[0]!.modelId, 'aglina.s3');
  // R4 max_target 4
  const r4 = aglina(cfg({ index: 3, golden: false, basicSkill: windowSkill(90) }));
  assert.equal(fire(r4, true, [0, 1, 2, 3, 4, 5]).length, 4);
});

test('aglina S1：atkPct 80（generic），技能期按 atkPct 结算', () => {
  // S1 为普通窗口：kit basic 带 attacksWhenInactive:true，非技能期可普攻。
  const kit = aglina(cfg({ index: 1, basicSkill: { mode: 'window', atkPct: 80, attacksWhenInactive: true, attacksWhenActive: true } }));
  assert.ok(close(sum(kit.activeModifiers!(1), 'atkPct'), 80));
  assert.equal(kit.canAttack(false), true);
});

// ---- 端到端手算 ----

test('aglina Y + S1 稳态 DPS 手算 ≤0.5%', () => {
  const id = 'char_291_aglina';
  const scenario: ScenarioProfile = {
    phases: [{ kind: 'wave', tickRate: 30, duration: 120 }],
    formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING, target: { hp: 1e9, def: 0, res: 0 },
  };
  const subject: TeamMember = {
    slotId: 's', role: 'subject',
    build: { ...createKitBuild(id, 'normal', 1), ownCultivation: 'none' },
  };
  const input = { team: { members: [subject] }, scenario, bucketSeconds: 0 };
  const sim = simulateBattle(input, subject);
  const report = calculate(input);

  const baseAtk = store.getStatFrameLoosely(id, 2, 1)!.atk;
  const aspd = 100 + 7; // Y 模组无攻速；天赋 +7
  const period = Math.round((1.9 * 100 / aspd) * 30) / 30; // 30fps 就近取整
  const windows = (sim.main as unknown as { windows: { start: number; end: number }[] }).windows;
  const inSkill = (t: number) => windows.some((w) => t >= w.start - 1e-9 && t <= w.end + 1e-9);

  // 每发命中：技能窗口内 = atk×1.6（S1 R4 atkPct 60），窗口外 = atk×1.0，单目标。
  const expected = sim.events.reduce((acc, ev) => {
    const scale = inSkill(ev.t) ? 1.6 : 1;
    return acc + baseAtk * scale;
  }, 0) / 120;
  assert.ok(Math.abs(report.metrics.battleDps - expected) / expected <= 0.005,
    `battleDps=${report.metrics.battleDps} expected≈${expected} period=${period.toFixed(4)}`);
  // 同一模型下每发普攻伤害 = 面板攻击（无防御/抗性），技能内 ×1.6。
  for (const ev of sim.events) {
    const want = baseAtk * (inSkill(ev.t) ? 1.6 : 1);
    assert.ok(Math.abs(ev.amount - want) < 1e-6, `t=${ev.t} amount=${ev.amount} want=${want}`);
  }
});
