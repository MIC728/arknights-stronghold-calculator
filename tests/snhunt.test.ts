import assert from 'node:assert/strict';
import test from 'node:test';
import {
  kitVariants, calculate, createKitBuild, DEFAULT_FORMULA, DEFAULT_ROUNDING, store,
} from '../src/index.ts';
import { getOperatorKit } from '../src/data/kits.ts';
import { kitMechanicsFor } from '../src/attack/builtin/operators/registry.ts';
import { snhuntS2CastFrames } from '../src/attack/builtin/operators/snhunt.ts';
import type { ScenarioProfile, TeamMember } from '../src/index.ts';

const id = 'char_4211_snhunt';
const scenario: ScenarioProfile = {
  phases: [{ kind: 'wave', tickRate: 30, duration: 120 }],
  formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING, target: { hp: 1e9, def: 0, res: 0 },
};
const member = (state: 'normal' | 'golden', skill: 1 | 2, over: Record<string, unknown> = {}): TeamMember => ({
  slotId: 's', role: 'subject',
  build: { ...createKitBuild(id, state, skill), ...over },
});
const run = (state: 'normal' | 'golden', skill: 1 | 2, over: Record<string, unknown> = {}) =>
  calculate({ team: { members: [member(state, skill, over)] }, scenario, bucketSeconds: 0 });
const model = (report: ReturnType<typeof run>, key: string) =>
  report.byModel.find((m) => m.modelId === key);

interface Shot { type: string; scale: number; tag: string; modelId?: string; atkBase?: number }
const probe = (over: Record<string, unknown> = {}) => {
  const shots: (Shot & { target: number })[] = [];
  const colds: [number, number][] = [];
  const ctx = {
    time: 0, targets: [0], eliteTarget: false,
    attack: (target: number, s: Shot) => { shots.push({ ...s, target }); return 1; },
    debuff: () => {}, element: () => {}, bursting: () => false,
    accumulateBurning: () => ({ fired: false }), lastBurningBurst: () => -Infinity,
    snapshotAtk: () => 1000, cardAtk: () => 1000,
    cold: (target: number, seconds: number) => { colds.push([target, seconds]); },
    loweredDef: () => false, hp: () => 1e9, atk: () => 1000, execute: () => {}, recover: () => {},
    splash: () => [0], sp: 0, cost: 4, interval: 1.6, healEvents: false,
    cast: () => {}, heal: () => {},
    windowEnd: 0, selfAtk: 1000, selfMaxHp: 2000, selfDef: 400, inspire: () => {}, setDust: () => {},
    ...over,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any;
  return { ctx, shots, colds };
};

test('雪猎：配装 2 技能 × 普通/精锐/精锐模组 = 6 种，天赋按精英档提取', () => {
  assert.equal(kitVariants(id).length, 6);
  const kit = getOperatorKit(id)!;
  assert.deepEqual(kit.talents!.normal, { atk_scale: 1.5, cold: 2 });
  assert.deepEqual(kit.talents!.golden, { atk_scale: 1.8, cold: 3 });
  assert.equal(kit.modules.uniequip_002_snhunt!.stages.length, 3);
  assert.deepEqual(kit.skills[1]![1]!.effects, { atk_scale_1: 1.8, atk_scale_2: 2.1, ct: 2 });
});

test('雪猎特性：普攻倍率 120%，S1 强化下一击至 atk_scale 并派出裂云兽', () => {
  const { ctx, shots, colds } = probe();
  const kit = kitMechanicsFor('snhunt')({ index: 1, stage: 0, effects: { atk_scale: 1.85 }, talents: { atk_scale: 1.5, cold: 2 } });
  kit.fire(ctx, false);
  assert.deepEqual(
    { type: shots[0]!.type, scale: shots[0]!.scale, tag: shots[0]!.tag, modelId: shots[0]!.modelId },
    { type: 'physical', scale: 1.2, tag: 'attack', modelId: 'attack.normal' },
  );
  kit.fire(ctx, true);
  const s1 = shots[1]!, beast = shots[2]!;
  assert.equal(s1.modelId, 'snhunt.s1');
  assert.equal(s1.scale, 1.85);
  // 天赋裂云兽：_baseOnHostAtk:false 在来源存活时走 CalculateDamageBySource 实时攻击力（不覆写 atkBase），并挂 2 秒寒冷。
  assert.equal(beast.modelId, 'talent:snhunt');
  assert.equal(beast.scale, 1.5);
  assert.equal(beast.atkBase, undefined);
  assert.deepEqual(colds, [[0, 2]]);
});

test('雪猎天赋裂云兽吃局内百分比加攻', () => {
  const base = calculate({
    team: { members: [member('golden', 2)] }, scenario, bucketSeconds: 0,
  });
  const buffed = calculate({
    team: { members: [member('golden', 2)] }, scenario, bucketSeconds: 0,
    customBuffs: [{ id: 'atk', kind: 'atkPct', value: 100, scope: { mode: 'all' } }],
  });
  const baseDmg = model(base, 'talent:snhunt')!.damage;
  const buffedDmg = model(buffed, 'talent:snhunt')!.damage;
  assert.ok(Math.abs(buffedDmg / baseDmg - 2) < 1e-6, `ratio=${buffedDmg / baseDmg}`);
});

test('雪猎 S2：两连击按 atk_scale_2，充能次数来自 ct，施法瞬间触发天赋', () => {
  const { ctx, shots, colds } = probe();
  const R7 = { index: 2 as const, stage: 0, effects: { atk_scale_1: 1.8, atk_scale_2: 2.1, ct: 2 }, talents: { atk_scale: 1.8, cold: 3 } };
  const kit = kitMechanicsFor('snhunt')(R7);
  assert.equal(kit.instant, true);
  assert.equal(kit.chargeCount, 2);
  kit.start!(ctx);
  assert.deepEqual(shots.map((s) => [s.modelId, s.scale]), [
    ['snhunt.s2', 2.1], ['snhunt.s2', 2.1], ['talent:snhunt', 1.8],
  ]);
  assert.deepEqual(colds, [[0, 3]]);
});

test('雪猎模组 Stg.2/3 把裂云兽倍率改写为 195%/205%', () => {
  const talentAt = (stage: number) => {
    const { ctx, shots } = probe();
    kitMechanicsFor('snhunt')({ index: 2, stage, effects: { atk_scale_1: 1.8, atk_scale_2: 2.1, ct: 2 }, talents: { atk_scale: 1.8, cold: 3 } })
      .start!(ctx);
    return shots.at(-1)!.scale;
  };
  assert.equal(talentAt(1), 1.8);
  assert.equal(talentAt(2), 1.95);
  assert.equal(talentAt(3), 2.05);
});

test('雪猎伤害来源分账：普攻、S1、裂云兽、S2 各自独立 modelId，并写入未建模 warning', () => {
  const s1 = run('normal', 1);
  assert.ok(model(s1, 'attack.normal'));
  assert.ok(model(s1, 'snhunt.s1'));
  assert.ok(model(s1, 'talent:snhunt'));
  // 每次 S1 施法都放一次裂云兽。
  assert.equal(Math.round(model(s1, 'talent:snhunt')!.hits), s1.battle!.skillCasts.length);
  assert.ok(s1.warnings.some((w) => w.includes('装填')));

  const s2 = run('golden', 2);
  assert.ok(model(s2, 'snhunt.s2'));
  assert.ok(model(s2, 'talent:snhunt'));
  assert.equal(Math.round(model(s2, 'talent:snhunt')!.hits), s2.battle!.skillCasts.length);
  assert.ok(s2.warnings.some((w) => w.includes('atk_scale_2')));
});

test('雪猎 S2 阻回精确帧数：覆盖 [20, 600] 夹取、半整数毛刺与高攻速锁帧', () => {
  const boss = 1 / 20;
  for (const [aspd, expected] of [
    [10, 160], [19.9, 160], [20, 160], [50, 64], [100, 32], [150, 21], [200, 16],
    [255.99999157, 13], [256, 13], [256.00000272, 12],
    [300, 11], [350, 9], [393, 8], [400, 8], [450, 7],
    [492.30769213, 7], [581.81818206, 7], [600, 7], [700, 7],
  ] as const) {
    assert.equal(snhuntS2CastFrames(aspd, boss), expected, `20fps aspd=${aspd}`);
  }

  const wave = 1 / 30;
  for (const [aspd, expected] of [
    [10, 240], [20, 240], [100, 48], [150, 32], [200, 24], [300, 16],
    [384, 13], [384.00037183, 12], [393, 12],
    [505.26364747, 10], [505.26364748, 9], [564.70642908, 9], [600, 9], [700, 9],
  ] as const) {
    assert.equal(snhuntS2CastFrames(aspd, wave), expected, `30fps aspd=${aspd}`);
  }

  const s1 = kitMechanicsFor('snhunt')({ index: 1, stage: 0, effects: { atk_scale: 2 }, talents: {} });
  assert.equal(s1.recoveryBlock, undefined);
  const s2 = kitMechanicsFor('snhunt')({ index: 2, stage: 0, effects: { atk_scale_2: 2.1, ct: 2 }, talents: {} });
  assert.ok(Math.abs(s2.recoveryBlock!(probe({ attackSpeed: 393, frameStep: boss }).ctx) - 0.4) < 1e-12);
  assert.ok(Math.abs(s2.recoveryBlock!(probe({ attackSpeed: 393, frameStep: wave }).ctx) - 0.4) < 1e-12);
});

test('雪猎 S2 首领轮阻回生效：100 攻速循环 15.6s，600 攻速锁 7 帧循环 14.35s', () => {
  const bossCasts = (aspdBonus: number) => calculate({
    team: { members: [member('golden', 2)] },
    scenario: {
      phases: [{ kind: 'boss', tickRate: 20, duration: 40 }],
      formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING, target: { hp: 1e9, def: 0, res: 0 },
    },
    customBuffs: aspdBonus ? [{ id: 'aspd', kind: 'aspd', value: aspdBonus, scope: { mode: 'all' } }] : [],
    bucketSeconds: 0,
  }).battle!.skillCasts;

  const base = bossCasts(0);
  assert.ok(Math.abs((base[1]! - base[0]!) - 15.6) < 1e-9, `got ${base[1]! - base[0]!}`);
  const capped = bossCasts(500);
  assert.ok(Math.abs((capped[1]! - capped[0]!) - 14.35) < 1e-9, `got ${capped[1]! - capped[0]!}`);
});
