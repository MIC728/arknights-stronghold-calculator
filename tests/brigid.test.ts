import assert from 'node:assert/strict';
import test from 'node:test';
import {
  calculate, createKitBuild, DEFAULT_FORMULA, DEFAULT_ROUNDING, getOperatorKit, kitVariants, store,
} from '../src/index.ts';
import type { CalculateInput, ScenarioProfile } from '../src/index.ts';
import { hasKitMechanics, kitMechanicsFor } from '../src/attack/builtin/operators/registry.ts';
import type { OperatorConfig } from '../src/attack/builtin/operators/types.ts';
import type { BasicAttackProfile } from '../src/domain/build.ts';

const ID = 'char_4177_brigid';
const close = (a: number, b: number, tol = 1e-6) => Math.abs(a - b) <= tol;
const sumMod = (mods: readonly { k: string; v: number }[], k: string) =>
  mods.filter((m) => m.k === k).reduce((a, m) => a + m.v, 0);

const roundHalfToEven = (x: number) => {
  const f = Math.floor(x);
  const d = x - f;
  if (Math.abs(d - 0.5) < 1e-12) return f % 2 === 0 ? f : f + 1;
  return Math.round(x);
};
const baseAttack = (atk: number, mult = 1.1) =>
  mult === 1 ? Math.round(atk) : roundHalfToEven(Math.fround(Math.round(atk) * mult));

const basicAttack: BasicAttackProfile = {
  damageType: 'physical', attacksWhenInactive: true, attacksWhenActive: true,
};

const cfg = (over: Partial<OperatorConfig> = {}): OperatorConfig => ({
  index: 1, stage: 0, golden: true, moduleType: undefined, effects: {}, moduleAttributes: {},
  talents: { trigger_damage_count: 20, prob: 0.3 }, slotId: 'brigid', basicAttack, ...over,
});

interface RecordedHit {
  target: number; type: string; scale: number; tag: string; modelId?: string;
  normalAttack?: boolean;
}

const makeCtx = (
  targets = [0],
  offsets?: Map<number, { row: number; col: number }>,
  hpMap?: Map<number, number>,
) => {
  const hits: RecordedHit[] = [];
  const hp = hpMap ?? new Map(targets.map((t) => [t, 1e6]));
  const stops: number[] = [];
  const ctx = {
    time: 0,
    targets,
    allTargets: () => targets,
    castIndex: 0,
    hp: (id: number) => hp.get(id) ?? 0,
    targetOffset: (id: number) => offsets?.get(id),
    stop: (id: number) => { stops.push(id); },
    attack: (target: number, s: Omit<RecordedHit, 'target'>) => { hits.push({ target, ...s }); return 1; },
  };
  return { ctx, hits, hp, stops };
};

test('水灯心：已注册、全配装 calculate 正常、frame.atk 对账、byModel 份额为 1', () => {
  assert.equal(hasKitMechanics('brigid'), true);
  const kit = getOperatorKit(ID)!;
  assert.equal(kitVariants(ID).length, kit.skills.length * (2 + Object.keys(kit.modules).length));
  const scenario: ScenarioProfile = {
    phases: [{ kind: 'wave', tickRate: 30, duration: 120 }],
    formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING, target: { hp: 1e9, def: 200, res: 0 },
  };
  for (const v of kitVariants(ID)) {
    const input: CalculateInput = {
      team: { members: [{ slotId: 's', role: 'subject', build: v.build }] },
      scenario, bucketSeconds: 0,
    };
    const rep = calculate(input);
    assert.ok(Number.isFinite(rep.metrics.battleDps), v.id);
    assert.ok(Number.isFinite(rep.metrics.steadyDps), v.id);
    const raw = store.getStatFrameLoosely(v.build.operatorId, v.build.elite, v.build.level)!;
    assert.equal(rep.panel!.frame.atk, raw.atk + (v.attributes?.atk ?? 0), v.id);
    const share = rep.byModel.reduce((a, r) => a + r.share, 0);
    assert.ok(close(share, 1, 1e-9), `${v.id} share=${share}`);
  }
});

test('水灯心：卫戍特质弱点伤害（高甲低抗自动按法抗结算）', () => {
  const build = createKitBuild(ID, 'golden', 1);
  const zero = calculate({
    team: { members: [{ slotId: 's', role: 'subject', build }] },
    scenario: { phases: [{ kind: 'wave', tickRate: 30, duration: 60 }], formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING, target: { hp: 1e9, def: 0, res: 0 } },
    bucketSeconds: 0,
  });
  const highDef = calculate({
    team: { members: [{ slotId: 's', role: 'subject', build }] },
    scenario: { phases: [{ kind: 'wave', tickRate: 30, duration: 60 }], formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING, target: { hp: 1e9, def: 5000, res: 0 } },
    bucketSeconds: 0,
  });
  assert.ok(highDef.metrics.steadyDps > zero.metrics.steadyDps * 0.99);
});

test('水灯心：回旋镖距离门控（d=1 vs d=3）与 X 模 8 格 1.1× 增伤', () => {
  const near = kitMechanicsFor('brigid')(cfg({ moduleType: 'X', stage: 1, effects: { brigid_target_distance: 1 } }));
  const { ctx: c1 } = makeCtx([0]);
  near.fire!(c1 as never, false);
  assert.equal(near.canAttack!(false), false);
  c1.time = 0.34;
  near.update!(c1 as never, false, 1 / 30);
  assert.equal(near.canAttack!(false), false);
  c1.time = 0.35;
  near.update!(c1 as never, false, 1 / 30);
  assert.equal(near.canAttack!(false), true);
  assert.ok(close(near.modifyDamageHit!(0, { atkScale: 1, modelId: 'brigid.attack' } as never).atkScale, 1.1));

  const far = kitMechanicsFor('brigid')(cfg({ moduleType: 'X', stage: 1, effects: { brigid_target_distance: 3 } }));
  const { ctx: c2 } = makeCtx([0]);
  far.fire!(c2 as never, false);
  c2.time = 1.0;
  far.update!(c2 as never, false, 1 / 30);
  assert.equal(far.canAttack!(false), false);
  c2.time = 1.02;
  far.update!(c2 as never, false, 1 / 30);
  assert.equal(far.canAttack!(false), true);
  assert.ok(close(far.modifyDamageHit!(0, { atkScale: 1, modelId: 'brigid.attack' } as never).atkScale, 1.0));
});

test('水灯心 S1：单目标不弹射；双目标允许重复弹射 times 次', () => {
  const solo = kitMechanicsFor('brigid')(cfg({ index: 1, effects: { atk_scale: 1.5, times: 3 } }));
  const { ctx: cs, hits: hs } = makeCtx([0]);
  solo.fire!(cs as never, true);
  cs.time = 2;
  solo.update!(cs as never, false, 1 / 30);
  assert.equal(hs.length, 1);

  const duo = kitMechanicsFor('brigid')(cfg({ index: 1, effects: { atk_scale: 1.5, times: 3 } }));
  const { ctx: cd, hits: hd } = makeCtx([0, 1]);
  duo.fire!(cd as never, true);
  cd.time = 2;
  duo.update!(cd as never, false, 1 / 30);
  assert.deepEqual(hd.map((h) => h.target), [0, 1, 0, 1]);
});

test('水灯心 S2：resetAttackOnCast + 4 段切割（normalAttack: true），目标击倒跳过剩余段', () => {
  const kit = kitMechanicsFor('brigid')(cfg({
    index: 2,
    effects: { atk: 0.35, 'attack@sluggish': 1, 'attack@interval': 0.25, 'attack@cut_duration': 1, 'attack@cut_scale': 0.65, 'attack@projectile_delay_time': 1 },
  }));
  assert.equal(kit.resetAttackOnCast, true);
  const { ctx, hits, hp, stops } = makeCtx([0]);
  kit.fire!(ctx as never, true);
  ctx.time = 0.07;
  kit.update!(ctx as never, true, 1 / 30);
  assert.equal(hits.length, 1);
  assert.equal(hits[0]!.modelId, 'brigid.s2');
  assert.equal(stops.length, 1);

  ctx.time = 0.32;
  kit.update!(ctx as never, true, 1 / 30);
  assert.equal(hits.length, 2);
  assert.equal(hits[1]!.modelId, 'brigid.s2.cut');
  assert.equal(hits[1]!.normalAttack, true);

  // 目标死亡后跳过剩余 3 段切割
  hp.set(0, 0);
  ctx.time = 2;
  kit.update!(ctx as never, true, 1 / 30);
  assert.equal(hits.length, 2);
});

test('水灯心 T1：仅计非附伤命中，X2（18 次 +6%）/ X3（16 次 +10%）', () => {
  for (const [stage, need, bonus] of [[2, 18, 6], [3, 16, 10]] as const) {
    const kit = kitMechanicsFor('brigid')(cfg({ moduleType: 'X', stage }));
    for (let i = 0; i < 5; i++) {
      kit.onDamageDealt!({} as never, 0, { isAdditional: true } as never, 0, 1, null);
    }
    for (let i = 0; i < need - 1; i++) {
      kit.onDamageDealt!({} as never, 0, { isAdditional: false } as never, 0, 1, null);
      assert.equal(sumMod(kit.traitModifiers!({} as never), 'atkPct'), 0);
    }
    kit.onDamageDealt!({} as never, 0, { isAdditional: false } as never, 0, 1, null);
    assert.equal(sumMod(kit.traitModifiers!({} as never), 'atkPct'), bonus);
  }
});

test('水灯心：手算面板与 S1/S2 稳态 DPS 对账（≤ 0.5%）', () => {
  const kit = getOperatorKit(ID)!;
  const T = 3600;
  const scenario: ScenarioProfile = {
    phases: [{ kind: 'wave', tickRate: 30, duration: T }],
    formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING, target: { hp: 1e12, def: 0, res: 0 },
  };
  for (const [moduleId, moduleStage, modAtk, scaleMult, t1Atk] of [
    [null, 0, 0, 1.0, 0],
    ['uniequip_002_brigid', 1, 18, 1.1, 0],
    ['uniequip_002_brigid', 3, 40, 1.1, 0.1],
  ] as const) {
    const build = { ...createKitBuild(ID, 'golden', 1), moduleId, moduleStage };
    const rep = calculate({
      team: { members: [{ slotId: 's', role: 'subject', build }] },
      scenario, covenants: [], covenantMode: 'manual', bucketSeconds: 0,
    });
    const raw = store.getStatFrameLoosely(ID, build.elite, build.level)!;
    const startAtk = baseAttack(raw.atk + modAtk, 1.1);
    const steadyAtk = startAtk * (1 + t1Atk);
    assert.ok(close(rep.panel!.atStart.atk, startAtk, 1e-9), `S1 m=${moduleId}`);
    assert.equal(rep.panel!.atStart.aspd, 100);
    assert.ok(close(rep.panel!.atStart.interval, 1.0, 1e-9));

    const lv = kit.skills[0]![1];
    const expectedDps = (lv.spCost * steadyAtk * scaleMult + steadyAtk * lv.effects.atk_scale! * scaleMult) / (lv.spCost + 1);
    const relErr = Math.abs(rep.metrics.steadyDps - expectedDps) / expectedDps;
    assert.ok(relErr <= 0.005, `S1 m=${moduleId} st=${moduleStage} err=${(relErr * 100).toFixed(3)}% eng=${rep.metrics.steadyDps} hand=${expectedDps}`);
  }

  for (const [moduleId, moduleStage, modAtk, scaleMult, t1Atk] of [
    [null, 0, 0, 1.0, 0],
    ['uniequip_002_brigid', 3, 40, 1.1, 0.1],
  ] as const) {
    const build = { ...createKitBuild(ID, 'golden', 2), moduleId, moduleStage };
    const rep = calculate({
      team: { members: [{ slotId: 's', role: 'subject', build }] },
      scenario, covenants: [], covenantMode: 'manual', bucketSeconds: 0,
    });
    const raw = store.getStatFrameLoosely(ID, build.elite, build.level)!;
    const startAtk = baseAttack(raw.atk + modAtk, 1.1);
    const offAtk = startAtk * (1 + t1Atk);
    const onAtk = startAtk * (1 + t1Atk + 0.35);
    const lv = kit.skills[1]![1];
    const cutScale = lv.effects['attack@cut_scale'] ?? lv.effects.cut_scale!;
    const normShots = Math.round(rep.byModel.find((m) => m.modelId === 'brigid.attack')?.hits ?? 0);
    const s2Shots = Math.round(rep.byModel.find((m) => m.modelId === 'brigid.s2')?.hits ?? 0);
    const s2Cuts = Math.round(rep.byModel.find((m) => m.modelId === 'brigid.s2.cut')?.hits ?? 0);
    assert.equal(s2Cuts, s2Shots * 4, `S2 m=${moduleId} cut count`);
    const expectedDps = (normShots * offAtk + s2Shots * onAtk + s2Cuts * onAtk * cutScale) * scaleMult / T;
    const relErr = Math.abs(rep.metrics.steadyDps - expectedDps) / expectedDps;
    assert.ok(relErr <= 0.005, `S2 m=${moduleId} st=${moduleStage} err=${(relErr * 100).toFixed(3)}% eng=${rep.metrics.steadyDps} hand=${expectedDps}`);
  }
});
