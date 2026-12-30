import assert from 'node:assert/strict';
import test from 'node:test';
import {
  calculate, createKitBuild, DEFAULT_FORMULA, DEFAULT_ROUNDING, getOperatorKit, kitVariants, store,
} from '../src/index.ts';
import type { CalculateInput, ScenarioProfile } from '../src/index.ts';
import { hasKitMechanics, kitMechanicsFor } from '../src/attack/builtin/operators/registry.ts';
import type { OperatorConfig } from '../src/attack/builtin/operators/types.ts';
import type { BasicAttackProfile } from '../src/domain/build.ts';

const ID = 'char_4009_irene';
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
  talents: { prob: 0.5, def_penetrate: 0.5, attack_speed: 18 }, slotId: 'irene', basicAttack, ...over,
});

interface RecordedHit {
  target: number; type: string; scale: number; tag: string; modelId?: string;
  expectation?: { weight: number }; penPct?: { phys?: number }; castIndex?: number | null;
}

const makeCtx = (targets = [0], hpMap?: Map<number, number>) => {
  const hits: RecordedHit[] = [];
  const hp = hpMap ?? new Map(targets.map((t) => [t, 1e6]));
  const recovered: number[] = [];
  const delayed: number[] = [];
  const ctx = {
    time: 0,
    targets,
    allTargets: () => targets,
    attackSpeed: 100,
    attackPeriod: 1.3,
    castIndex: 0,
    hp: (id: number) => hp.get(id) ?? 0,
    targetImmune: () => false,
    splash: (center: number) => [center],
    recover: (v: number) => { recovered.push(v); },
    delayNextAttack: (s: number) => { delayed.push(s); },
    attack: (target: number, s: Omit<RecordedHit, 'target'>) => { hits.push({ target, ...s }); return 1; },
  };
  return { ctx, hits, hp, recovered, delayed };
};

test('艾丽妮：已注册且 stackAttack 接入 garrison_167（普通/精锐 2/1 层）', () => {
  assert.equal(hasKitMechanics('irene'), true);
  const kit = getOperatorKit(ID)!;
  assert.ok(kit.stackAttack?.normal && kit.stackAttack?.golden);
  assert.equal(kitVariants(ID).length, kit.skills.length * (2 + Object.keys(kit.modules).length));
});

test('艾丽妮：全配装 calculate 正常、frame.atk 对账、byModel 份额为 1', () => {
  const scenario: ScenarioProfile = {
    phases: [{ kind: 'wave', tickRate: 30, duration: 120 }],
    formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING, target: { hp: 1e9, def: 300, res: 0 },
  };
  for (const v of kitVariants(ID)) {
    const input: CalculateInput = {
      team: { members: [{ slotId: 's', role: 'subject', build: v.build }] },
      scenario, bucketSeconds: 0,
    };
    const report = calculate(input);
    assert.ok(Number.isFinite(report.metrics.battleDps), v.id);
    assert.ok(Number.isFinite(report.metrics.steadyDps), v.id);
    const raw = store.getStatFrameLoosely(v.build.operatorId, v.build.elite, v.build.level)!;
    assert.equal(report.panel!.frame.atk, raw.atk + (v.attributes?.atk ?? 0), v.id);
    const share = report.byModel.reduce((a, r) => a + r.share, 0);
    assert.ok(close(share, 1, 1e-9), `${v.id} share=${share}`);
  }
});

test('艾丽妮：T2 攻速与 Y/X 模组档位（含海怪翻倍与 X 技能 1.1× 独立乘区）', () => {
  const base = kitMechanicsFor('irene')(cfg({}));
  assert.equal(sumMod(base.traitModifiers!({} as never), 'aspd'), 18);
  assert.equal(sumMod(base.traitModifiers!({} as never), 'atkPct'), 0);

  const y2 = kitMechanicsFor('irene')(cfg({ moduleType: 'Y', stage: 2 }));
  assert.equal(sumMod(y2.traitModifiers!({} as never), 'ignoreDefFlat'), 70);
  assert.ok(close(sumMod(y2.traitModifiers!({} as never), 'atkPct'), 3));

  const y3Sea = kitMechanicsFor('irene')(cfg({
    moduleType: 'Y', stage: 3, talents: { attack_speed: 21 }, effects: { irene_seamonster: 1 },
  }));
  assert.equal(sumMod(y3Sea.traitModifiers!({} as never), 'aspd'), 42);
  assert.ok(close(sumMod(y3Sea.traitModifiers!({} as never), 'atkPct'), 10));

  for (const [stg, aspd] of [[1, 5], [2, 6], [3, 7]] as const) {
    const x = kitMechanicsFor('irene')(cfg({ moduleType: 'X', stage: stg, moduleAttributes: { attack_speed: aspd } }));
    assert.equal(sumMod(x.traitModifiers!({} as never), 'aspd'), 18 + aspd);
    const skillHit = x.modifyDamageHit!(0, { t: 0, type: 'physical', atkScale: 2, modelId: 'irene.s2', tags: ['skill'] } as never);
    const atkHit = x.modifyDamageHit!(0, { t: 0, type: 'physical', atkScale: 1, modelId: 'irene.attack', tags: ['attack'] } as never);
    assert.ok(close(skillHit.damageScale ?? 1, 1.1));
    assert.equal(atkHit.damageScale, undefined);
  }
});

test('艾丽妮 S1：首段先伤后浮空（50% 穿防），二段必穿防；后续普攻不吃到浮空', () => {
  const kit = kitMechanicsFor('irene')(cfg({ index: 1, effects: { atk_scale: 2.5, levitate: 0.4 } }));
  const { ctx, hits } = makeCtx();
  kit.fire!(ctx as never, true);
  ctx.time = 11 / 30;
  kit.update!(ctx as never, true, 1 / 30);
  // 首段拆为 0.5/0.5 两份期望
  assert.equal(hits.length, 2);
  assert.ok(hits.some((h) => close(h.expectation!.weight, 0.5) && !h.penPct));
  assert.ok(hits.some((h) => close(h.expectation!.weight, 0.5) && h.penPct?.phys === 50));

  ctx.time = 20 / 30;
  kit.update!(ctx as never, true, 1 / 30);
  // 二段必穿防（11/30 + 0.4 = 0.7667 > 20/30 = 0.6667）
  assert.equal(hits.length, 3);
  assert.equal(hits[2]!.expectation!.weight, 1);
  assert.equal(hits[2]!.penPct?.phys, 50);

  // 浮空已结束，普攻重新按 50/50 拆分
  ctx.time = 1.3;
  kit.skillFinished!(ctx as never);
  kit.fire!(ctx as never, false);
  ctx.time = 1.3 + 14 / 30;
  kit.update!(ctx as never, false, 1 / 30);
  assert.equal(hits.length, 5);
});

test('艾丽妮 S2：瞬发 2 充能、max_target 截断、重量参数与 X2/X3 击倒浮空延后 0.1s 回技', () => {
  const kit = kitMechanicsFor('irene')(cfg({
    index: 2, moduleType: 'X', stage: 3, effects: { atk_scale: 3.1, max_target: 2, levitate: 3, irene_light_target: 1 },
  }));
  assert.equal(kit.instant, true);
  assert.equal(kit.chargeCount, 2);
  const { ctx, hits, recovered, delayed } = makeCtx([0, 1, 2]);
  kit.start!(ctx as never);
  assert.equal(delayed[0], 1.3);
  assert.equal(kit.canAttack!(false), false);

  ctx.time = 8 / 30;
  kit.update!(ctx as never, false, 1 / 30);
  // 命中 2 目标 × 2 期望分支 = 4 条，X3 穿防 55%
  assert.equal(hits.length, 4);
  assert.ok(hits.some((h) => close(h.penPct?.phys ?? 0, 55)));

  // 浮空期间击倒目标 0 与 1，仅记录一次
  kit.onEnemyDefeated!(ctx as never, 0, 'irene', {} as never);
  kit.onEnemyDefeated!(ctx as never, 1, 'irene', {} as never);
  ctx.time = 1.3;
  kit.update!(ctx as never, false, 1 / 30);
  assert.equal(kit.canAttack!(false), true);
  assert.equal(recovered.length, 0);
  ctx.time = 1.4;
  kit.update!(ctx as never, false, 1 / 30);
  assert.deepEqual(recovered, [6]);
});

test('艾丽妮 S3：起手 4/30s + 10 发轰炸（R4 7 空 3 地，R7 全 10 空）', () => {
  for (const [lev, expectedAir] of [[2, 7], [3, 10]] as const) {
    const kit = kitMechanicsFor('irene')(cfg({
      index: 3, effects: { atk_scale: 2.5, multi_atk_scale: 2.0, multi_times: 10, multi_hit_interval: 0.3, levitate: lev },
    }));
    const { ctx, hits } = makeCtx([0]);
    kit.cast!(ctx as never);
    for (let f = 1; f <= 123; f++) {
      ctx.time = f / 30;
      kit.update!(ctx as never, true, 1 / 30);
    }
    const bombs = hits.filter((h) => h.modelId === 'irene.s3.bomb');
    const airBombs = bombs.filter((h) => close(h.expectation!.weight, 1) && h.penPct?.phys === 50).length;
    const totalBombWeight = bombs.reduce((a, h) => a + h.expectation!.weight, 0);
    assert.ok(close(totalBombWeight, 10));
    assert.equal(airBombs, expectedAir, `lev=${lev}`);
  }
});

test('艾丽妮：手算面板与 S1/S2/S3 稳态 DPS 对账（≤ 0.5%）及伊比利亚 stackAttack', () => {
  const kit = getOperatorKit(ID)!;
  const def = 500;
  const scenario: ScenarioProfile = {
    phases: [{ kind: 'wave', tickRate: 30, duration: 3600 }],
    formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING, target: { hp: 1e12, def, res: 0 },
  };
  for (const [skill, moduleId, moduleStage, modAtk, modAspd, t2Atk, flatPen, pen, skillMult] of [
    [1, null, 0, 0, 0, 0, 0, 0.5, 1.0],
    [2, null, 0, 0, 0, 0, 0, 0.5, 1.0],
    [3, null, 0, 0, 0, 0, 0, 0.5, 1.0],
    [3, 'uniequip_003_irene', 3, 80, 7, 0, 0, 0.55, 1.1],
    [3, 'uniequip_002_irene', 3, 65, 0, 0.05, 70, 0.5, 1.0],
  ] as const) {
    const build = { ...createKitBuild(ID, 'golden', skill), moduleId, moduleStage };
    const rep = calculate({
      team: { members: [{ slotId: 's', role: 'subject', build }] },
      scenario, covenants: [], covenantMode: 'manual', bucketSeconds: 0,
    });
    const raw = store.getStatFrameLoosely(ID, build.elite, build.level)!;
    const atk = baseAttack(raw.atk + modAtk, 1.1) * (1 + t2Atk);
    const aspd = 118 + modAspd;
    const interval = 1.3 * 100 / aspd;
    assert.ok(close(rep.panel!.atStart.atk, atk, 1e-9), `S${skill} m=${moduleId} atk`);
    assert.equal(rep.panel!.atStart.aspd, aspd, `S${skill} m=${moduleId} aspd`);
    assert.ok(close(rep.panel!.atStart.interval, interval, 1e-9), `S${skill} m=${moduleId} intv`);

    const lv = kit.skills[skill - 1]![1];
    const cost = lv.spCost;
    const dt = 1 / 30;
    const period = Math.round(interval * 30) / 30;
    // 与引擎 applyPierce 口径一致：先百分比无视防御，再扣固定无视防御。
    const dmg = (s: number, p: number) => Math.max(0.05 * atk * s, atk * s - Math.max(0, def * (1 - p) - flatPen));
    const ground = (s: number) => 0.5 * dmg(s, 0) + 0.5 * dmg(s, pen);
    const air = (s: number) => dmg(s, pen);
    // S1 为 attackSkill（占下一次普攻）；S2/S3 为手动攻回，第 cost 次普攻后下一帧施放。
    const expectedDps = skill === 1
      ? (cost * 2 * ground(1) + (ground(lv.effects.atk_scale!) + air(lv.effects.atk_scale!)) * skillMult) / ((cost + 1) * period)
      : skill === 2
        ? (cost * 2 * ground(1) + ground(lv.effects.atk_scale!) * skillMult) / (cost * period + dt)
        : (cost * 2 * ground(1) + (ground(lv.effects.atk_scale!) + 10 * air(lv.effects.multi_atk_scale!)) * skillMult) / ((cost - 1) * period + dt + 4.1);
    const relErr = Math.abs(rep.metrics.steadyDps - expectedDps) / expectedDps;
    assert.ok(relErr <= 0.005, `S${skill} m=${moduleId} err=${(relErr * 100).toFixed(3)}% eng=${rep.metrics.steadyDps} hand=${expectedDps}`);
  }

  // 伊比利亚 20 层：普通每 2 层 +1%（+10%），精锐每 1 层 +1%（+20%）
  for (const [state, deltaPct] of [['normal', 10], ['golden', 20]] as const) {
    const build = { ...createKitBuild(ID, state, 1), moduleId: null };
    const shortSc: ScenarioProfile = { ...scenario, phases: [{ kind: 'wave', tickRate: 30, duration: 10 }] };
    const r0 = calculate({ team: { members: [{ slotId: 's', role: 'subject', build }] }, scenario: shortSc, covenants: [{ id: 'iberiaShip', stacks: 0, active: true, contributors: 3 }], covenantMode: 'manual', bucketSeconds: 0 });
    const r20 = calculate({ team: { members: [{ slotId: 's', role: 'subject', build }] }, scenario: shortSc, covenants: [{ id: 'iberiaShip', stacks: 20, active: true, contributors: 3 }], covenantMode: 'manual', bucketSeconds: 0 });
    assert.ok(close(r20.panel!.atStart.atkPctTotal - r0.panel!.atStart.atkPctTotal, deltaPct, 1e-9), state);
  }
});
