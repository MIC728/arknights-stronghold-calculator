import assert from 'node:assert/strict';
import test from 'node:test';
import {
  calculate, createKitBuild, DEFAULT_FORMULA, DEFAULT_ROUNDING, getOperatorKit,
  kitVariants, store,
} from '../src/index.ts';
import type { CalculateInput, OperatorBuild, ScenarioProfile, TeamMember } from '../src/index.ts';
import { lookupAttackCadence } from '../src/data/attack-cadence.ts';
import { describeModel } from '../src/data/source-labels.ts';
import type { Hit } from '../src/domain/damage.ts';
import { simulateBattle } from '../src/engine/battle.ts';
import { hasKitMechanics, kitMechanicsFor } from '../src/attack/builtin/operators/registry.ts';
import type { OperatorConfig, Strike } from '../src/attack/builtin/operators/types.ts';

const ID = 'char_472_pasngr';
const MOD_X = 'uniequip_002_pasngr';
const MOD_Y = 'uniequip_003_pasngr';
const MOD_A = 'uniequip_004_pasngr';
const close = (a: number, b: number, tol = 1e-6) => Math.abs(a - b) <= tol;

const scen = (over: Partial<ScenarioProfile> = {}): ScenarioProfile => ({
  phases: [{ kind: 'wave', tickRate: 30, duration: 180 }],
  formula: DEFAULT_FORMULA,
  rounding: DEFAULT_ROUNDING,
  target: { hp: 1e12, def: 0, res: 0 },
  ...over,
});

function run(
  state: 'normal' | 'golden',
  skill: 1 | 2 | 3,
  build: Partial<OperatorBuild> = {},
  over: Partial<ScenarioProfile> = {},
) {
  const subject: TeamMember = {
    slotId: 's',
    role: 'subject',
    build: { ...createKitBuild(ID, state, skill), ownCultivation: 'none', ...build },
  };
  const input: CalculateInput = {
    team: { members: [subject] },
    scenario: scen(over),
    covenants: [],
    covenantMode: 'manual',
    bucketSeconds: 0,
  };
  return { subject, report: calculate(input), sim: simulateBattle(input, subject) };
}

const cfg = (over: Partial<OperatorConfig> = {}): OperatorConfig => ({
  index: 1,
  stage: 0,
  elite: 2,
  golden: true,
  moduleType: undefined,
  effects: { 'pasngr_s_1.atk_scale': 2.1, 'pasngr_s_1.sluggish': 1.5, 'pasngr_s_1.max_target': 4 },
  talents: { hp_ratio: 0.8, 'pasngr_t_1[enhance].damage_scale': 1.2, 'pasngr_t_1[enhance].duration': 3, atk: 0.08 },
  slotId: 'pasngr',
  ...over,
});

interface RecordedHit extends Strike {
  readonly target: number;
  readonly t: number;
  readonly damageScale?: number;
}

interface Offset {
  readonly row: number;
  readonly col: number;
}

function makeCtx(
  targets: number[] = [0],
  opts: {
    hp?: Record<number, number>;
    targetMaxHp?: number;
    offsets?: Record<number, Offset>;
    selfAtk?: number;
    snapAtk?: () => number;
    kit?: ReturnType<ReturnType<typeof kitMechanicsFor>>;
  } = {},
) {
  const hits: RecordedHit[] = [];
  const stops: { target: number; seconds: number; t: number }[] = [];
  const delays: { seconds: number; t: number }[] = [];
  const hp = new Map<number, number>(targets.map((id) => [id, opts.hp?.[id] ?? 1000]));
  for (const [k, v] of Object.entries(opts.hp ?? {})) hp.set(Number(k), v);
  const offsets = new Map<number, Offset>(Object.entries(opts.offsets ?? {}).map(([k, v]) => [Number(k), v]));
  const ctx = {
    time: 0,
    frameStep: 1 / 30,
    targets: [...targets],
    allTargets: () => [...hp.keys()],
    targetMaxHp: opts.targetMaxHp,
    castIndex: 0 as number | undefined,
    selfAtk: opts.selfAtk ?? 600,
    snapshotAtk: () => (opts.snapAtk ? opts.snapAtk() : ctx.selfAtk),
    hp: (id: number) => hp.get(id) ?? 0,
    targetOffset: (id: number) => offsets.get(id),
    splash: (center: number, radius: number) => {
      const cp = offsets.get(center);
      const alive = [...hp.keys()].filter((id) => (hp.get(id) ?? 0) > 0);
      if (!cp) return alive;
      return alive.filter((id) => {
        const p = offsets.get(id);
        return p !== undefined && Math.hypot(p.row - cp.row, p.col - cp.col) <= radius + 1e-8;
      });
    },
    stop: (target: number, seconds: number) => { stops.push({ target, seconds, t: ctx.time }); },
    delayNextAttack: (seconds: number) => { delays.push({ seconds, t: ctx.time }); },
    attack: (target: number, strike: Strike) => {
      const baseHit: Hit = {
        t: ctx.time,
        type: strike.type,
        atkScale: strike.scale,
        isAdditional: Boolean(strike.additional),
        tags: [strike.tag],
        modelId: strike.modelId ?? 'pasngr.attack',
      };
      const modHit = opts.kit?.modifyDamageHit ? opts.kit.modifyDamageHit(target, baseHit) : baseHit;
      hits.push({ target, t: ctx.time, damageScale: modHit.damageScale, ...strike });
      return 1;
    },
  };
  return { ctx, hits, stops, delays, hp, offsets };
}

const dummyTraitCtx = (at: number) => ({
  state: 'golden' as const,
  at,
  alliesInRange: () => 0,
  stacks: () => 0,
  blocking: false,
});

test('异客：已注册、source-labels、kitVariants 全量 calculate 与 frame.atk / byModel 对账', () => {
  assert.equal(hasKitMechanics('pasngr'), true);
  assert.equal(describeModel('pasngr.attack'), '普攻');
  assert.equal(describeModel('pasngr.s1'), '技能 · 电能之触');
  assert.equal(describeModel('pasngr.s2'), '技能 · 聚焦指令');
  assert.equal(describeModel('pasngr.s3'), '技能 · 辉煌裂片');

  const kit = getOperatorKit(ID)!;
  assert.equal(kit.tier, 4);
  assert.deepEqual(kit.bonds, ['sargonShip', 'arcaneShip']);
  assert.equal(kit.defaultModule, MOD_X);
  assert.equal(kit.defaultSkill, 1);
  assert.equal(kit.moduleStage, 1);
  assert.equal(kit.basicAttack, undefined);
  assert.equal(kit.talents?.normal['pasngr_t_1[enhance].damage_scale'], 1.2);
  assert.equal(kit.talents?.normal.atk, 0.08);
  assert.equal(kit.talents?.golden['pasngr_t_1[enhance].damage_scale'], 1.2);

  const variants = kitVariants(ID);
  assert.equal(variants.length, 15);
  for (const v of variants) {
    const rep = calculate({
      team: { members: [{ slotId: 's', role: 'subject', build: v.build }] },
      scenario: scen({ phases: [{ kind: 'boss', tickRate: 20, duration: 120 }], target: { hp: 1e12, def: 200, res: 20 } }),
      bucketSeconds: 0,
    });
    assert.ok(Number.isFinite(rep.metrics.battleDps), v.id);
    assert.ok(Number.isFinite(rep.metrics.steadyDps), v.id);
    const raw = store.getStatFrameLoosely(v.build.operatorId, v.build.elite, v.build.level)!;
    assert.equal(rep.panel.frame.atk, raw.atk + (v.attributes?.atk ?? 0), v.id);
    const share = rep.byModel.reduce((a, r) => a + r.share, 0);
    assert.ok(close(share, 1, 1e-9), `${v.id} share=${share}`);
  }
});

test('异客：T1 机理分析（伤前/触发段/血线/P5/Y2/Y3/无限血/不刷新/过期/无 modelId 过滤）', () => {
  // E2 P0: >= 0.8 触发段即吃 1.2x，持续 3s，低血不刷新，到期失效。
  const k = kitMechanicsFor('pasngr')(cfg());
  const { ctx, hits, hp } = makeCtx([0], { hp: { 0: 800 }, targetMaxHp: 1000, kit: k });
  ctx.time = 1;
  k.fire!(ctx as never, false);
  assert.ok(close(hits[0]!.damageScale ?? 1, 1.2));

  // 压至 79% 后在 t=3 仍生效（< 4），但不刷新到期时刻。
  hp.set(0, 790);
  ctx.time = 3;
  k.fire!(ctx as never, false);
  assert.ok(close(hits[1]!.damageScale ?? 1, 1.2));

  // t=4.0 精确到期（若刷新则会延到 6.0）。
  ctx.time = 4;
  k.fire!(ctx as never, false);
  assert.ok(close(hits[2]!.damageScale ?? 1, 1.0));

  // 无 modelId 过滤（任意 modelId 均吃增伤）。
  hp.set(0, 900);
  ctx.time = 5;
  k.fire!(ctx as never, false);
  const ext = k.modifyDamageHit!(0, { t: 6, type: 'arts', atkScale: 1, isAdditional: true, tags: ['proc'], modelId: 'arcane.proc' });
  assert.ok(close(ext.damageScale ?? 1, 1.2));

  // battleStart 清空。
  k.battleStart!({} as never);
  const afterReset = k.modifyDamageHit!(0, { t: 6, type: 'arts', atkScale: 1, isAdditional: false, tags: ['attack'], modelId: 'pasngr.attack' });
  assert.equal(afterReset.damageScale, undefined);

  // 无限血 / undefined targetMaxHp 视作 100%。
  for (const maxHp of [Infinity, undefined]) {
    const kInf = kitMechanicsFor('pasngr')(cfg());
    const { ctx: c, hits: hs } = makeCtx([0], { hp: { 0: 1 }, targetMaxHp: maxHp, kit: kInf });
    kInf.fire!(c as never, false);
    assert.ok(close(hs[0]!.damageScale ?? 1, 1.2), String(maxHp));
  }

  // 精英/潜能/Y2/Y3 组合：E0=1.0, E1 P0=1.1, E1 P5=1.15, E2 P5=1.25, Y2=1.25/1.3(4s), Y3=1.28/1.33(4s, 0.7)。
  const matrix: readonly [number, string | undefined, number, number, number, number, number][] = [
    [0, undefined, 0, 1.0, 0.9, 1.0, 3],
    [1, undefined, 0, 1.1, 0.8, 1.1, 3],
    [1, undefined, 0, 1.15, 0.8, 1.15, 3],
    [2, undefined, 0, 1.25, 0.8, 1.25, 3],
    [2, 'Y', 2, 1.2, 0.79, 1.0, 4],
    [2, 'Y', 2, 1.2, 0.8, 1.25, 4],
    [2, 'Y', 2, 1.25, 0.8, 1.3, 4],
    [2, 'Y', 3, 1.2, 0.69, 1.0, 4],
    [2, 'Y', 3, 1.2, 0.7, 1.28, 4],
    [2, 'Y', 3, 1.25, 0.7, 1.33, 4],
    [2, 'X', 3, 1.2, 0.7, 1.0, 3],
  ];
  for (const [elite, moduleType, stage, rawT1, ratio, exp, dur] of matrix) {
    const km = kitMechanicsFor('pasngr')(cfg({
      elite, moduleType, stage,
      talents: { hp_ratio: 0.8, 'pasngr_t_1[enhance].damage_scale': rawT1, 'pasngr_t_1[enhance].duration': 3, atk: 0.08 },
    }));
    const { ctx: c, hits: hs } = makeCtx([0], { hp: { 0: ratio * 1000 }, targetMaxHp: 1000, kit: km });
    c.time = 10;
    km.fire!(c as never, false);
    assert.ok(close(hs[0]!.damageScale ?? 1, exp), `${elite} ${moduleType}${stage} raw=${rawT1} r=${ratio}`);
    if (exp > 1) {
      const alive = km.modifyDamageHit!(0, { t: 10 + dur - 0.1, type: 'arts', atkScale: 1, isAdditional: false, tags: ['attack'], modelId: 'x' });
      const dead = km.modifyDamageHit!(0, { t: 10 + dur, type: 'arts', atkScale: 1, isAdditional: false, tags: ['attack'], modelId: 'x' });
      assert.ok(close(alive.damageScale ?? 1, exp));
      assert.equal(dead.damageScale, undefined);
    }
  }
});

test('异客：T2 孤卒（t < 0.2 vs ≥ 0.2、P2 潜3、参数开关）与 X 模组攻速 / SP 回复', () => {
  const kx3 = kitMechanicsFor('pasngr')(cfg({
    moduleType: 'X', stage: 3, moduleAttributes: { atk: 90, attack_speed: 5 },
    talents: { hp_ratio: 0.8, 'pasngr_t_1[enhance].damage_scale': 1.2, 'pasngr_t_1[enhance].duration': 3, atk: 0.1 },
  }));
  // t = 0: 有 X 攻速，无 T2 与 SP 回复。
  assert.deepEqual(kx3.traitModifiers!(dummyTraitCtx(0)).map((m) => [m.k, m.v]), [['aspd', 5]]);
  assert.equal(kx3.spRecoveryPerSecond!({ time: 0.19 } as never), 0);
  // t = 0.2: T2 +10%，X3 SP +0.25/s。
  assert.deepEqual(kx3.traitModifiers!(dummyTraitCtx(0.2)).map((m) => [m.k, m.v]), [['aspd', 5], ['atkPct', 10]]);
  assert.equal(kx3.spRecoveryPerSecond!({ time: 0.2 } as never), 0.25);

  // X2 SP +0.15/s。
  const kx2 = kitMechanicsFor('pasngr')(cfg({ moduleType: 'X', stage: 2, moduleAttributes: { attack_speed: 5 } }));
  assert.equal(kx2.spRecoveryPerSecond!({ time: 0.2 } as never), 0.15);

  // pasngr_no_enemy_around = 0: 关闭 T2 与 SP 回复，保留 X 攻速。
  const kOff = kitMechanicsFor('pasngr')(cfg({
    moduleType: 'X', stage: 3, moduleAttributes: { attack_speed: 5 },
    effects: { 'pasngr_s_1.atk_scale': 2.1, pasngr_no_enemy_around: 0 },
  }));
  assert.deepEqual(kOff.traitModifiers!(dummyTraitCtx(10)).map((m) => [m.k, m.v]), [['aspd', 5]]);
  assert.equal(kOff.spRecoveryPerSecond!({ time: 10 } as never), 0);

  // E1 无 T2，但 X 攻速与 X3 SP 不依赖 E2。
  const ke1 = kitMechanicsFor('pasngr')(cfg({ elite: 1 }));
  assert.deepEqual(ke1.traitModifiers!(dummyTraitCtx(10)), []);

  // 真实引擎潜能与 t=0 vs t>=0.2 校验：P0=P1 < P2(T2 0.10) < P3=P4(+32 atk) < P5(T1 1.25)。
  const rawG = store.getStatFrameLoosely(ID, 2, 60)!.atk;
  const rX = run('golden', 1, { moduleId: MOD_X, moduleStage: 1, potential: 0 });
  assert.equal(rX.report.panel.atStart.atk, rawG + 65);
  assert.equal(rX.report.panel.atStart.aspd, 105);
  const firstHit = rX.sim.events[0]!;
  const secondHit = rX.sim.events[1]!;
  assert.equal(firstHit.t, 0);
  assert.ok(secondHit.t >= 0.2);
  assert.ok(close(firstHit.amount, (rawG + 65) * 1.2, 1e-6));
  assert.ok(close(secondHit.amount, (rawG + 65) * 1.08 * 1.2, 1e-6));

  const d = (pot: number) => run('golden', 1, { moduleId: null, moduleStage: 0, potential: pot }).report.metrics.steadyDps;
  assert.ok(close(d(0), d(1), 1e-9));
  assert.ok(d(2) > d(1));
  assert.ok(d(3) > d(2));
  assert.ok(close(d(3), d(4), 1e-9));
  assert.ok(close(d(5) / d(4), 1.25 / 1.2, 1e-6));
});

test('异客：链式跳跃（E2 4 目标 / E1 3 目标、r=1.7、最近邻、衰减 0.85/0.9/1.0、单木桩退化）', () => {
  const offsets: Record<number, Offset> = {
    0: { row: 0, col: 0 },
    1: { row: 0, col: 1.5 }, // 距 0 较远但在 1.7 内
    2: { row: 0, col: 1.0 }, // 距 0 最近 -> 第 2 跳
    3: { row: 0, col: 2.5 }, // 距 1 = 1.0 -> 第 4 跳
    4: { row: 0, col: 3.5 }, // 距 3 = 1.0 -> 超出 4 目标
    5: { row: 5, col: 5 },   // 远端不连通
  };
  for (const [moduleType, stage, decay] of [[undefined, 0, 0.85], ['X', 1, 0.9], ['Y', 1, 1.0]] as const) {
    const k = kitMechanicsFor('pasngr')(cfg({ moduleType, stage }));
    const { ctx, hits } = makeCtx([0], { hp: { 0: 1e4, 1: 1e4, 2: 1e4, 3: 1e4, 4: 1e4, 5: 1e4 }, offsets });
    k.fire!(ctx as never, false);
    assert.deepEqual(hits.map((h) => h.target), [0, 2, 1, 3], `${moduleType}${stage}`);
    for (let i = 0; i < 4; i++) {
      assert.ok(close(hits[i]!.scale, decay ** i), `${moduleType}${stage} k=${i}`);
      assert.equal(hits[i]!.primaryAttack, i === 0);
      assert.equal(hits[i]!.additional, false);
      assert.equal(hits[i]!.tag, 'attack');
      assert.equal(hits[i]!.modelId, 'pasngr.attack');
    }
  }

  // E1 仅 3 目标。
  const ke1 = kitMechanicsFor('pasngr')(cfg({ elite: 1 }));
  const { ctx: c1, hits: h1 } = makeCtx([0], { hp: { 0: 1e4, 1: 1e4, 2: 1e4, 3: 1e4 }, offsets });
  ke1.fire!(c1 as never, false);
  assert.deepEqual(h1.map((h) => h.target), [0, 2, 1]);

  // 半径 1.7 截断（1.71 不跳）。
  const kCut = kitMechanicsFor('pasngr')(cfg());
  const { ctx: cc, hits: hc } = makeCtx([0], { hp: { 0: 1e4, 1: 1e4 }, offsets: { 0: { row: 0, col: 0 }, 1: { row: 0, col: 1.71 } } });
  kCut.fire!(cc as never, false);
  assert.deepEqual(hc.map((h) => h.target), [0]);
});

test('异客：S1 停顿 1.5s 不被 X 模组覆盖，S0/S2/S3 为 0.5s / X 0.8s', () => {
  for (const [moduleType, stage, baseSlg] of [[undefined, 0, 0.5], ['X', 1, 0.8]] as const) {
    const k1 = kitMechanicsFor('pasngr')(cfg({ index: 1, moduleType, stage }));
    const { ctx: c1, hits: h1, stops: s1 } = makeCtx([0]);
    k1.fire!(c1 as never, false);
    assert.equal(s1[0]!.seconds, baseSlg);
    assert.equal(h1[0]!.modelId, 'pasngr.attack');
    c1.castIndex = 2;
    k1.fire!(c1 as never, true);
    assert.equal(s1[1]!.seconds, 1.5);
    assert.equal(h1[1]!.modelId, 'pasngr.s1');
    assert.equal(h1[1]!.scale, 2.1);
    assert.equal(h1[1]!.castIndex, 2);

    const k2 = kitMechanicsFor('pasngr')(cfg({
      index: 2, moduleType, stage,
      effects: { base_attack_time: -0.4, atk: 0.2, 'attack@max_target': 5 },
    }));
    const { ctx: c2, stops: s2 } = makeCtx([0]);
    k2.fire!(c2 as never, true);
    assert.equal(s2[0]!.seconds, baseSlg);
  }
});

test('异客：S2 resetAttackOnCast、intervalMult 1.61/1.38、5 目标与公式帧', () => {
  for (const [bat, atk, expMult, expAtkPct] of [[-0.3, 0.15, 0.7, 15], [-0.4, 0.2, 0.6, 20]] as const) {
    const k = kitMechanicsFor('pasngr')(cfg({
      index: 2,
      effects: { base_attack_time: bat, atk, 'attack@max_target': 5 },
    }));
    assert.equal(k.resetAttackOnCast, true);
    assert.deepEqual(k.activeModifiers!(1).map((m) => [m.k, Number(m.v.toFixed(6))]), [['atkPct', expAtkPct], ['intervalMult', expMult]]);
  }
  const k2 = kitMechanicsFor('pasngr')(cfg({ index: 2, effects: { base_attack_time: -0.4, atk: 0.2, 'attack@max_target': 5 } }));
  const offsets: Record<number, Offset> = Object.fromEntries([0, 1, 2, 3, 4, 5].map((i) => [i, { row: 0, col: i }]));
  const { ctx, hits } = makeCtx([0], { hp: Object.fromEntries([0, 1, 2, 3, 4, 5].map((i) => [i, 1e4])), offsets });
  k2.fire!(ctx as never, true);
  assert.deepEqual(hits.map((h) => h.target), [0, 1, 2, 3, 4]);
  assert.equal(hits[0]!.modelId, 'pasngr.s2');

  const rawG = store.getStatFrameLoosely(ID, 2, 60)!.atk;
  const r2 = run('golden', 2, { moduleId: null, moduleStage: 0, potential: 0 }, { phases: [{ kind: 'boss', tickRate: 20, duration: 120 }] });
  assert.ok(r2.report.panel.inSkill);
  assert.ok(close(r2.report.panel.inSkill!.atk, rawG * (1 + 0.08 + 0.2), 1e-6));
  assert.ok(close(r2.report.panel.inSkill!.interval, 2.3 * 0.6, 1e-6));
});

test('异客：S3 瞬发 2 充能、1.2s 锁攻/阻回、8/30s 快照、8 段落雷、BoxRange x-1、停顿夹取与击倒中断', () => {
  const s3Eff = { atk_scale: 1.3, duration: 4, ct: 2, projectile_delay_time: 4, interval: 0.5, 'chain.max_target': 4, sluggish: 0.5 };
  const k = kitMechanicsFor('pasngr')(cfg({ index: 3, moduleType: 'X', stage: 1, effects: s3Eff }));
  assert.equal(k.instant, true);
  assert.equal(k.chargeCount, 2);
  assert.equal(k.requiresTargetToCast, true);
  assert.equal(k.recoveryBlock!({} as never), 1.2);
  assert.equal(k.updateAfterDeath, undefined);

  let currentAtk = 1000;
  const offsets: Record<number, Offset> = {
    0: { row: 0, col: 0 },
    1: { row: 1, col: -1 }, // 3x3 内（切比雪夫 1）
    2: { row: 2, col: 0 },  // 3x3 外（切比雪夫 2），距 0 = 2.0 > 1.7
    3: { row: 1, col: 0 },  // 3x3 内且距 0 最近
  };
  const { ctx, hits, stops, delays, hp } = makeCtx([0], {
    hp: { 0: 1e4, 1: 1e4, 2: 1e4, 3: 1e4 },
    offsets,
    snapAtk: () => currentAtk,
  });

  // 无存活目标时 canStart 为 false。
  hp.set(0, 0);
  assert.equal(k.canStart!(ctx as never), false);
  hp.set(0, 1e4);
  assert.equal(k.canStart!(ctx as never), true);

  // t = 10 施放 S3：锁攻与阻回 1.2s，延迟普攻 1.2s。
  ctx.time = 10;
  ctx.castIndex = 5;
  k.start!(ctx as never);
  assert.equal(k.canAttack(false), false);
  assert.equal(k.canStart!(ctx as never), false);
  assert.deepEqual(delays, [{ seconds: 1.2, t: 10 }]);

  // t = 10 + 0.1 改面板（不应作为快照，快照在 10 + 8/30）。
  currentAtk = 1500;
  ctx.time = 10 + 0.1;
  k.update!(ctx as never, false, 1 / 30);
  assert.equal(hits.length, 0);

  // t = 10 + 8/30 锚点 0 死亡，但仍于原锚点 (0,0) 生成风暴并快照 1500。
  hp.set(0, 0);
  const spawnAt = 10 + 8 / 30;
  ctx.time = spawnAt;
  k.update!(ctx as never, false, 1 / 30);
  assert.equal(hits.length, 0);

  // 生成后改面板为 9999，落雷仍沿用快照 1500。
  currentAtk = 9999;

  // 逐段推进 8 次落雷（spawnAt + 0.5 .. spawnAt + 4.0）。
  // 同时验证锁攻于 11.19 仍锁定，11.2 解除。
  ctx.time = 11.19;
  k.update!(ctx as never, false, 1 / 30);
  assert.equal(k.canAttack(false), false);
  assert.equal(k.canStart!(ctx as never), false);
  assert.equal(hits.filter((h) => h.primaryAttack).length, 1); // spawnAt + 0.5 = 10.7667 已落第 1 雷

  ctx.time = 11.2;
  k.update!(ctx as never, false, 1 / 30);
  assert.equal(k.canAttack(false), true);
  assert.equal(k.canStart!({ ...ctx, targets: [3] } as never), true);

  // 第 1 雷锚点死后择 3x3 内最近的 3 (1,0)，再跳 1 (1,-1) 与 2 (2,0)（距 3 均 = 1.0）。
  assert.equal(hits[0]!.target, 3);
  assert.equal(hits[0]!.atkBase, 1500);
  assert.equal(hits[0]!.castIndex, 5);
  assert.equal(hits[0]!.modelId, 'pasngr.s3');
  assert.ok(close(hits[0]!.scale, 1.3));
  assert.ok(close(stops[0]!.seconds, 0.8)); // X 模组停顿 0.8s，剩余时长 3.5s > 0.8s

  // 清空 3x3 内所有目标（1、3 死亡，仅剩 3x3 外的 2），第 2 雷（spawnAt + 1.0）跳过但不中断风暴。
  hp.set(1, 0);
  hp.set(3, 0);
  const countBeforeSkip = hits.length;
  ctx.time = spawnAt + 1.0;
  k.update!(ctx as never, false, 1 / 30);
  assert.equal(hits.length, countBeforeSkip);

  // 复活 3，继续落第 3..6 雷（+1.5, +2.0, +2.5, +3.0），再分别测第 7 雷（+3.5）与第 8 雷（+4.0）停顿夹取。
  hp.set(3, 1e4);
  for (const step of [1.5, 2.0, 2.5, 3.0]) {
    ctx.time = spawnAt + step;
    k.update!(ctx as never, false, 1 / 30);
  }
  const stopsBefore7 = stops.length;
  ctx.time = spawnAt + 3.5; // 剩余 0.5s < X 0.8s -> 夹取至 0.5s
  k.update!(ctx as never, false, 1 / 30);
  assert.equal(stops.length, stopsBefore7 + 2); // 命中 3 与 2
  assert.ok(close(stops.at(-1)!.seconds, 0.5, 1e-6));

  const stopsBefore8 = stops.length;
  const hitsBefore8 = hits.length;
  ctx.time = spawnAt + 4.0; // 第 8 雷剩余 0s -> 不调用 stop
  k.update!(ctx as never, false, 1 / 30);
  assert.equal(hits.length, hitsBefore8 + 2);
  assert.equal(stops.length, stopsBefore8);

  // 第 9 雷不应存在。
  ctx.time = spawnAt + 10;
  k.update!(ctx as never, false, 1 / 30);
  assert.equal(hits.length, hitsBefore8 + 2);

  // 真实引擎：knockout 立即停止在途 S3 风暴。
  const { sim } = run('golden', 3, { moduleId: null, moduleStage: 0 }, {
    phases: [{ kind: 'boss', tickRate: 20, duration: 50 }],
    battle: { events: [{ kind: 'knockout', at: 36, slotId: 's' }] },
  });
  const s3Hits = sim.events.filter((e) => e.modelId === 'pasngr.s3');
  assert.ok(s3Hits.length > 0 && s3Hits.length < 8, `expected interrupted storm, got ${s3Hits.length}`);
  assert.ok(s3Hits.every((e) => e.t <= 36 + 1e-8));
});

test('异客：A 模组警告与 20 fps 精确帧表查询', () => {
  const rA = run('golden', 1, { moduleId: MOD_A, moduleStage: 1 });
  assert.ok(rA.report.warnings.some((w) => w.includes('RA-A') && w.includes('生息演算')));

  for (const slot of [0, 1]) {
    assert.equal(lookupAttackCadence(ID, slot, 20, 20, 2.3 * 100 / 20), 231, `slot ${slot} @20`);
    assert.equal(lookupAttackCadence(ID, slot, 20, 100, 2.3), 46, `slot ${slot} @100`);
    assert.equal(lookupAttackCadence(ID, slot, 20, 600, 2.3 * 100 / 600), 8, `slot ${slot} @600`);
    assert.equal(lookupAttackCadence(ID, slot, 30, 100, 2.3), undefined, `slot ${slot} 30fps`);
  }
  assert.equal(lookupAttackCadence(ID, 2, 20, 100, 2.3), undefined);
  assert.equal(lookupAttackCadence(ID, 3, 20, 100, 2.3), undefined);
});

test('异客：手算 vs 引擎稳态 DPS 对账（20fps / 30fps，≤ 0.5%）', () => {
  const T = 3600;
  for (const tickRate of [20, 30] as const) {
    const over: Partial<ScenarioProfile> = { phases: [{ kind: tickRate === 20 ? 'boss' : 'wave', tickRate, duration: T }] };
    // S1 对账
    for (const [state, s1Scale, modId, stage, modAtk, pot, potAtk, t2, t1, noEnemy] of [
      ['normal', 1.8, null, 0, 0, 0, 0, 0.08, 1.2, 1],
      ['golden', 2.1, null, 0, 0, 0, 0, 0.08, 1.2, 0],
      ['golden', 2.1, MOD_X, 3, 90, 2, 0, 0.1, 1.2, 1],
      ['golden', 2.1, MOD_Y, 3, 100, 5, 32, 0.1, 1.33, 1],
    ] as const) {
      const { report, sim } = run(state, 1, {
        moduleId: modId, moduleStage: stage, potential: pot,
        params: { pasngr_no_enemy_around: noEnemy },
      }, over);
      const raw = store.getStatFrameLoosely(ID, 2, state === 'normal' ? 1 : 60)!.atk + modAtk + potAtk;
      const t2Mult = noEnemy ? (1 + t2) : 1;
      const t0Hits = sim.events.filter((e) => e.t < 0.2 - 1e-8);
      const norm = sim.events.filter((e) => e.modelId === 'pasngr.attack').length;
      const s1 = sim.events.filter((e) => e.modelId === 'pasngr.s1').length;
      const hand = ((norm - t0Hits.length) * t2Mult + t0Hits.length + s1 * s1Scale * t2Mult) * raw * t1 / T;
      const err = Math.abs(report.metrics.steadyDps - hand) / hand;
      assert.ok(err <= 0.005, `S1 ${tickRate} ${state} err=${(err * 100).toFixed(4)}%`);
    }
    // S2 对账
    for (const [state, s2Atk, modId, stage, modAtk, pot, potAtk, t2, t1] of [
      ['normal', 0.15, null, 0, 0, 0, 0, 0.08, 1.2],
      ['golden', 0.2, MOD_X, 2, 80, 5, 32, 0.1, 1.25],
    ] as const) {
      const { report, sim } = run(state, 2, { moduleId: modId, moduleStage: stage, potential: pot }, over);
      const raw = store.getStatFrameLoosely(ID, 2, state === 'normal' ? 1 : 60)!.atk + modAtk + potAtk;
      const norm0 = sim.events.filter((e) => e.modelId === 'pasngr.attack' && e.t < 0.2 - 1e-8).length;
      const norm = sim.events.filter((e) => e.modelId === 'pasngr.attack').length - norm0;
      const s2 = sim.events.filter((e) => e.modelId === 'pasngr.s2').length;
      const hand = (norm0 + norm * (1 + t2) + s2 * (1 + t2 + s2Atk)) * raw * t1 / T;
      const err = Math.abs(report.metrics.steadyDps - hand) / hand;
      assert.ok(err <= 0.005, `S2 ${tickRate} ${state} err=${(err * 100).toFixed(4)}%`);
    }
    // S3 对账
    for (const [state, s3Scale, modId, stage, modAtk, pot, potAtk, t2, t1] of [
      ['normal', 1.15, null, 0, 0, 0, 0, 0.08, 1.2],
      ['golden', 1.3, MOD_Y, 3, 100, 5, 32, 0.1, 1.33],
    ] as const) {
      const { report, sim } = run(state, 3, { moduleId: modId, moduleStage: stage, potential: pot }, over);
      const raw = store.getStatFrameLoosely(ID, 2, state === 'normal' ? 1 : 60)!.atk + modAtk + potAtk;
      const norm0 = sim.events.filter((e) => e.modelId === 'pasngr.attack' && e.t < 0.2 - 1e-8).length;
      const norm = sim.events.filter((e) => e.modelId === 'pasngr.attack').length - norm0;
      const s3 = sim.events.filter((e) => e.modelId === 'pasngr.s3').length;
      const hand = (norm0 + (norm + s3 * s3Scale) * (1 + t2)) * raw * t1 / T;
      const err = Math.abs(report.metrics.steadyDps - hand) / hand;
      assert.ok(err <= 0.005, `S3 ${tickRate} ${state} err=${(err * 100).toFixed(4)}%`);
    }
  }
});
