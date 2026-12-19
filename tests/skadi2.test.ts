import assert from 'node:assert/strict';
import test from 'node:test';
import {
  calculate, createKitBuild, DEFAULT_FORMULA, DEFAULT_ROUNDING, getOperatorKit, kitVariants, store,
} from '../src/index.ts';
import type { CalculateInput, ScenarioProfile } from '../src/index.ts';
import { hasKitMechanics, kitMechanicsFor } from '../src/attack/builtin/operators/registry.ts';
import type { OperatorConfig } from '../src/attack/builtin/operators/types.ts';
import type { BasicAttackProfile } from '../src/domain/build.ts';

const ID = 'char_1012_skadi2';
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
  damageType: 'physical', attacksWhenInactive: false, attacksWhenActive: false,
};

const cfg = (over: Partial<OperatorConfig> = {}): OperatorConfig => ({
  index: 3, stage: 0, golden: true, moduleType: undefined, effects: {}, moduleAttributes: {},
  talents: { 'skadi2_t_2[atk][1].atk': 0.06, 'skadi2_t_2[atk][2].atk': 0.15 },
  teamTalentTargets: ['char_263_skadi'], slotId: 'skadi2', basicAttack, ...over,
});

const makeCtx = (members: readonly { slotId: string; operatorId: string; inRange: boolean }[] = []) => {
  const hits: { modelId?: string; type: string; scale: number; normalAttack?: boolean }[] = [];
  const inspired: { k: string; v: number; ratio?: number }[] = [];
  const recovered: number[] = [];
  let lifeLost = 0;
  const ctx = {
    time: 0,
    targets: [0],
    castIndex: 0,
    selfAtk: 400,
    selfDef: 250,
    team: { members: () => members },
    recover: (v: number) => { recovered.push(v); },
    inspire: (m: { k: string; v: number; ratio?: number }) => { inspired.push(m); },
    loseLife: (r: number) => { lifeLost += r; },
    attack: (_t: number, s: { modelId?: string; type: string; scale: number; normalAttack?: boolean }) => { hits.push(s); return 1; },
  };
  return { ctx, hits, inspired, recovered, getLifeLost: () => lifeLost };
};

test('浊心斯卡蒂：已注册、全配装 calculate 正常、teamTalentTargets 仅含深海猎人（6 人）', () => {
  assert.equal(hasKitMechanics('skadi2'), true);
  const kit = getOperatorKit(ID)!;
  assert.equal(kit.teamTalentTargets?.length, 6);
  assert.equal(kitVariants(ID).length, kit.skills.length * (2 + Object.keys(kit.modules).length));
  const scenario: ScenarioProfile = {
    phases: [{ kind: 'wave', tickRate: 30, duration: 120 }],
    formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING, target: { hp: 1e9, def: 9999, res: 99 },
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
    if (rep.metrics.battleDamage > 0) {
      const share = rep.byModel.reduce((a, r) => a + r.share, 0);
      assert.ok(close(share, 1, 1e-9), `${v.id} share=${share}`);
    }
  }
});

test('浊心斯卡蒂：T2 普通/深海猎人、X 模 ≥2 友方 +8%、Y2/Y3 攻防与开战回技（含 5 潜 +3%）', () => {
  const base = kitMechanicsFor('skadi2')(cfg({}));
  const { ctx: c1 } = makeCtx([{ slotId: 'a', operatorId: 'char_180_amgoat', inRange: true }]);
  base.battleStart!(c1 as never);
  assert.ok(close(sumMod(base.traitModifiers!({} as never), 'atkPct'), 6));

  const { ctx: cAb } = makeCtx([{ slotId: 'a', operatorId: 'char_263_skadi', inRange: true }]);
  base.update!(cAb as never, false, 1 / 30);
  assert.ok(close(sumMod(base.traitModifiers!({} as never), 'atkPct'), 15));

  const x = kitMechanicsFor('skadi2')(cfg({ moduleType: 'X', stage: 1 }));
  const { ctx: c2 } = makeCtx([
    { slotId: 'a', operatorId: 'char_180_amgoat', inRange: true },
    { slotId: 'b', operatorId: 'char_002_amiya', inRange: true },
  ]);
  x.battleStart!(c2 as never);
  assert.ok(close(sumMod(x.traitModifiers!({} as never), 'atkPct'), 14));

  const y3Pot = kitMechanicsFor('skadi2')(cfg({
    moduleType: 'Y', stage: 3,
    talents: { 'skadi2_t_2[atk][1].atk': 0.09, 'skadi2_t_2[atk][2].atk': 0.18 },
  }));
  const { ctx: cY, recovered } = makeCtx([
    { slotId: 'a', operatorId: 'char_263_skadi', inRange: true },
    { slotId: 'b', operatorId: 'char_002_amiya', inRange: true },
  ]);
  y3Pot.battleStart!(cY as never);
  assert.ok(close(sumMod(y3Pot.traitModifiers!({} as never), 'atkPct'), 23));
  assert.equal(sumMod(y3Pot.traitModifiers!({} as never), 'defPct'), 8);
  assert.deepEqual(recovered, [6]);
});

test('浊心斯卡蒂 S3：20 跳本体真伤 + 可选 20 跳海嗣真伤 + 20 次流血', () => {
  for (const overlap of [0, 1] as const) {
    const kit = kitMechanicsFor('skadi2')(cfg({
      index: 3, effects: { atk: 0.8, atk_scale: 0.55, hp_ratio: 0.05, skadi2_seaborn_overlap: overlap },
    }));
    const { ctx, hits, inspired, getLifeLost } = makeCtx([]);
    kit.cast!(ctx as never);
    assert.ok(inspired.some((m) => m.k === 'atkFinalAdd' && close(m.v, 320)));
    for (let f = 1; f <= 600; f++) {
      ctx.time = f / 30;
      kit.update!(ctx as never, true, 1 / 30);
    }
    kit.skillFinished!(ctx as never);
    assert.equal(hits.filter((h) => h.modelId === 'skadi2.s3' && h.type === 'true' && h.normalAttack).length, 20);
    assert.equal(hits.filter((h) => h.modelId === 'skadi2.s3.token').length, overlap ? 20 : 0);
    assert.ok(close(getLifeLost(), 1.0));
  }
});

test('浊心斯卡蒂：S3 单人手算真伤 DPS 对账（≤ 0.5%）与 S2 64s 永久鼓舞起点', () => {
  const kit = getOperatorKit(ID)!;
  const T = 3600;
  const scenario: ScenarioProfile = {
    phases: [{ kind: 'wave', tickRate: 30, duration: T }],
    formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING, target: { hp: 1e12, def: 9999, res: 99 },
  };
  const lv3 = kit.skills[2]![1];
  for (const [moduleId, moduleStage, modAtk, overlap] of [
    [null, 0, 0, 0],
    [null, 0, 0, 1],
    ['uniequip_002_skadi2', 3, 35, 0],
    ['uniequip_003_skadi2', 3, 30, 0],
  ] as const) {
    const b3 = {
      ...createKitBuild(ID, 'golden', 3),
      moduleId,
      moduleStage,
      ...(overlap ? { params: { skadi2_seaborn_overlap: 1 } } : {}),
    };
    const rep3 = calculate({
      team: { members: [{ slotId: 's', role: 'subject', build: b3 }] },
      scenario, covenants: [], covenantMode: 'manual', bucketSeconds: 0,
    });
    const raw = store.getStatFrameLoosely(ID, b3.elite, b3.level)!;
    const atk = baseAttack(raw.atk + modAtk, 1.1);
    assert.ok(close(rep3.panel!.atStart.atk, atk, 1e-9), `S3 m=${moduleId}`);
    const casts = rep3.battle!.skillCasts;
    const selfTicks = casts.reduce((s, c) => s + Math.max(0, Math.min(20, Math.floor(T - c - 0.9 + 1e-8) + 1)), 0);
    const tokTicks = overlap
      ? casts.reduce((s, c) => s + Math.max(0, Math.min(20, Math.floor(T - c - 0.85 + 1e-8) + 1)), 0)
      : 0;
    const expectedDps = ((selfTicks + tokTicks) * atk * lv3.effects.atk_scale!) / T;
    const relErr = Math.abs(rep3.metrics.steadyDps - expectedDps) / expectedDps;
    assert.ok(relErr <= 0.005, `S3 m=${moduleId} ov=${overlap} err=${(relErr * 100).toFixed(3)}% eng=${rep3.metrics.steadyDps} hand=${expectedDps}`);
  }

  // S2 鼓舞窗口起点约 64s（无模组、无盟约）
  const baseBuild = { ...createKitBuild(ID, 'golden', 2), moduleId: null };
  const raw = store.getStatFrameLoosely(ID, baseBuild.elite, baseBuild.level)!;
  const atk = baseAttack(raw.atk, 1.1);
  const sub = { slotId: 'e', role: 'subject' as const, build: { ...createKitBuild('char_4177_brigid', 'golden', 1), moduleId: null } };
  const sup = { slotId: 'sk', role: 'support' as const, build: baseBuild };
  const rep2 = calculate({
    team: { members: [sub, sup] },
    scenario: { ...scenario, phases: [{ kind: 'wave', tickRate: 30, duration: 120 }] },
    covenants: [],
    covenantMode: 'manual',
    bucketSeconds: 0,
  });
  const atkBuf = (rep2.battle?.support ?? []).find((b) => b.src === 'skill:浊心斯卡蒂' && b.k === 'atkFinalAdd');
  assert.ok(atkBuf, '缺少 S2 鼓舞');
  assert.ok(Math.abs(atkBuf!.start - 64) < 1, `start=${atkBuf!.start}`);
  const expectedSkadiAtk = atk * 1.06;
  assert.ok(close(atkBuf!.v, expectedSkadiAtk * 0.45, 1e-6), `v=${atkBuf!.v} exp=${expectedSkadiAtk * 0.45}`);
});
