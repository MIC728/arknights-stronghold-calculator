import assert from 'node:assert/strict';
import test from 'node:test';
import {
  calculate, createKitBuild, DEFAULT_FORMULA, DEFAULT_ROUNDING, getOperatorKit,
  kitVariants, snapIntervalSeconds, store,
} from '../src/index.ts';
import type { CalculateInput, OperatorBuild, ScenarioProfile, TeamMember } from '../src/index.ts';
import { describeModel } from '../src/data/source-labels.ts';
import { lookupAttackCadence } from '../src/data/attack-cadence.ts';
import { simulateBattle } from '../src/engine/battle.ts';
import { hasKitMechanics, kitMechanicsFor } from '../src/attack/builtin/operators/registry.ts';
import type { OperatorConfig, Strike } from '../src/attack/builtin/operators/types.ts';

const ID = 'char_4054_malist';
const MOD_ID = 'uniequip_002_malist';
const close = (a: number, b: number, tol = 1e-6) => Math.abs(a - b) <= tol;

const scen = (over: Partial<ScenarioProfile> = {}): ScenarioProfile => ({
  phases: [{ kind: 'wave', tickRate: 30, duration: 180 }],
  formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING,
  target: { hp: 1e12, def: 0, res: 0 },
  ...over,
});

function run(
  state: 'normal' | 'golden',
  skill: 1 | 2,
  build: Partial<OperatorBuild> = {},
  over: Partial<ScenarioProfile> = {},
) {
  const subject: TeamMember = {
    slotId: 's', role: 'subject',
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
  index: 2, stage: 0, golden: true, moduleType: undefined,
  effects: { atk_scale: 1.6, ct: 3 },
  talents: { prob: 0.25, atk_scale: 1.5 },
  slotId: 'malist',
  ...over,
});

interface RecordedHit extends Strike {
  readonly target: number;
}

function makeCtx(targets = [0], attackSpeed = 100) {
  const hits: RecordedHit[] = [];
  const hp = new Map(targets.map((t) => [t, 1e6]));
  const ctx = {
    time: 0,
    frameStep: 1 / 30,
    attackSpeed,
    targets,
    castIndex: 0 as number | undefined,
    hp: (id: number) => hp.get(id) ?? 0,
    attack: (target: number, strike: Strike) => { hits.push({ target, ...strike }); return 1; },
  };
  return { ctx, hits, hp };
}

test('至简：已注册、6 变体 calculate 正常、frame.atk 对账、byModel 份额为 1、source-labels 完整', () => {
  assert.equal(hasKitMechanics('malist'), true);
  assert.equal(describeModel('malist.attack'), '本体攻击');
  assert.equal(describeModel('malist.funnel'), '普攻 · 浮游单元');
  assert.equal(describeModel('malist.s2'), '技能 · 神工意匠（本体）');
  assert.equal(describeModel('malist.s2.funnel'), '技能 · 神工意匠（浮游单元）');

  const kit = getOperatorKit(ID)!;
  assert.deepEqual(kit.bonds, ['sargonShip']);
  assert.equal(kit.talents?.normal.prob, 0.25);
  assert.equal(kit.talents?.normal.atk_scale, 1.5);
  assert.equal(kit.basicAttack, undefined);

  const variants = kitVariants(ID);
  assert.equal(variants.length, 6);
  for (const v of variants) {
    const rep = calculate({
      team: { members: [{ slotId: 's', role: 'subject', build: v.build }] },
      scenario: scen({ target: { hp: 1e12, def: 200, res: 20 } }),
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

test('至简：潜能 P0–P3 vs P4–P5 与 Y 模组 Y0–Y3 / 错误模组类型 X', () => {
  const cases: readonly [string | undefined, number, number, number, number][] = [
    [undefined, 0, 0.25, 0.25, 1.5],
    [undefined, 0, 0.3, 0.3, 1.5],
    ['Y', 1, 0.25, 0.25, 1.5],
    ['Y', 1, 0.3, 0.3, 1.5],
    ['Y', 2, 0.25, 0.3, 1.55],
    ['Y', 2, 0.3, 0.35, 1.55],
    ['Y', 3, 0.25, 0.3, 1.6],
    ['Y', 3, 0.3, 0.35, 1.6],
    ['X', 3, 0.25, 0.25, 1.5],
  ];
  for (const [moduleType, stage, inProb, expProb, expMult] of cases) {
    const kit = kitMechanicsFor('malist')(cfg({ moduleType, stage, talents: { prob: inProb, atk_scale: 1.5 } }));
    const { ctx, hits } = makeCtx([0]);
    kit.fire!(ctx as never, false);
    assert.equal(hits.length, 2);
    for (const h of hits) {
      assert.equal(h.expectation?.critical?.probability, expProb, `${moduleType}${stage} p=${inProb}`);
      assert.equal(h.expectation?.critical?.multiplier, expMult, `${moduleType}${stage} p=${inProb}`);
    }
  }

  // 引擎实测：P0=P3 < P4=P5（普通与精锐均为 NORMAL_TALENT_PHASE=2）。
  for (const state of ['normal', 'golden'] as const) {
    const p0 = run(state, 2, { potential: 0 }).report.metrics.steadyDps;
    const p3 = run(state, 2, { potential: 3 }).report.metrics.steadyDps;
    const p4 = run(state, 2, { potential: 4 }).report.metrics.steadyDps;
    const p5 = run(state, 2, { potential: 5 }).report.metrics.steadyDps;
    assert.ok(close(p0, p3, 1e-9), `${state} p0=${p0} p3=${p3}`);
    assert.ok(close(p4, p5, 1e-9), `${state} p4=${p4} p5=${p5}`);
    assert.ok(close(p4 / p0, 1.15 / 1.125, 1e-9), `${state} ratio=${p4 / p0}`);
  }
  const y3p0 = run('golden', 2, { moduleId: MOD_ID, moduleStage: 3, potential: 0 }).report.metrics.steadyDps;
  const y3p4 = run('golden', 2, { moduleId: MOD_ID, moduleStage: 3, potential: 4 }).report.metrics.steadyDps;
  assert.ok(close(y3p4 / y3p0, 1.21 / 1.18, 1e-9), `y3 ratio=${y3p4 / y3p0}`);
});

test('至简：Y 模组面板白值与 S1 窗口面板（R4/R7）及模型拆账', () => {
  const rawG = store.getStatFrameLoosely(ID, 2, 60)!.atk;
  for (const [stage, modId, bonus] of [
    [0, null, 0],
    [1, MOD_ID, 20],
    [2, MOD_ID, 25],
    [3, MOD_ID, 30],
  ] as const) {
    const rep = run('golden', 2, { moduleId: modId, moduleStage: stage }).report;
    assert.equal(rep.panel.atStart.atk, rawG + bonus, `Y${stage}`);
  }

  const s1n = run('normal', 1).report;
  assert.ok(s1n.panel.inSkill);
  assert.ok(close(s1n.panel.inSkill!.atk, s1n.panel.atStart.atk * 1.27));
  assert.equal(s1n.panel.inSkill!.aspd, 125);

  const s1g = run('golden', 1).report;
  assert.ok(s1g.panel.inSkill);
  assert.ok(close(s1g.panel.inSkill!.atk, s1g.panel.atStart.atk * 1.34));
  assert.equal(s1g.panel.inSkill!.aspd, 135);
  const ids = new Set(s1g.byModel.map((r) => r.modelId));
  assert.ok(ids.has('malist.attack') && ids.has('malist.funnel'));
  assert.equal(ids.has('attack.normal'), false);
});

test('至简：S2 充能次数、2+2 动画比例（10/39、16/39）、castIndex 与 additional/tag 契约', () => {
  const r4 = kitMechanicsFor('malist')(cfg({ effects: { atk_scale: 1.3, ct: 2 } }));
  const r7 = kitMechanicsFor('malist')(cfg({ effects: { atk_scale: 1.6, ct: 3 } }));
  assert.equal(r4.attackSkill, true);
  assert.equal(r4.chargeCount, 2);
  assert.equal(r7.chargeCount, 3);
  assert.equal(r7.recoveryBlock, undefined);

  const { ctx, hits } = makeCtx([0], 100);
  ctx.time = 5;
  ctx.castIndex = 3;
  r7.fire!(ctx as never, true);
  assert.equal(hits.length, 0);

  ctx.time = 5 + 0.33;
  ctx.castIndex = undefined;
  r7.update!(ctx as never, false, 1 / 30);
  assert.equal(hits.length, 0);

  ctx.time = 5 + 1.3 * 10 / 39;
  r7.update!(ctx as never, false, 1 / 30);
  assert.equal(hits.length, 2);
  assert.equal(hits[0]!.modelId, 'malist.s2');
  assert.ok(close(hits[0]!.scale, 1.6));
  assert.equal(hits[0]!.tag, 'skill');
  assert.equal(hits[0]!.additional, false);
  assert.equal(hits[0]!.primaryAttack, true);
  assert.equal(hits[0]!.castIndex, 3);

  assert.equal(hits[1]!.modelId, 'malist.s2.funnel');
  assert.ok(close(hits[1]!.scale, 0.2 * 1.6));
  assert.equal(hits[1]!.tag, 'proc');
  assert.equal(hits[1]!.additional, false);
  assert.equal(hits[1]!.primaryAttack, undefined);
  assert.equal(hits[1]!.castIndex, 3);

  ctx.time = 5 + 1.3 * 16 / 39;
  r7.update!(ctx as never, false, 1 / 30);
  assert.equal(hits.length, 4);
  assert.equal(hits[2]!.modelId, 'malist.s2');
  assert.equal(hits[3]!.modelId, 'malist.s2.funnel');
  assert.ok(close(hits[3]!.scale, 0.35 * 1.6));
  assert.equal(hits[3]!.castIndex, 3);

  // 攻速 200 时动作时间减半为 0.65s。
  const fast = kitMechanicsFor('malist')(cfg());
  const { ctx: fc, hits: fh, hp: fhp } = makeCtx([0], 200);
  fc.time = 1;
  fc.castIndex = 7;
  fast.fire!(fc as never, true);
  fc.time = 1 + 0.65 * 10 / 39;
  fast.update!(fc as never, false, 1 / 30);
  assert.equal(fh.length, 2);
  // 首段后目标死亡，次段跳过。
  fhp.set(0, 0);
  fc.time = 1 + 0.65 * 16 / 39;
  fast.update!(fc as never, false, 1 / 30);
  assert.equal(fh.length, 2);
});

test('至简：本体击倒目标时跳过同段浮游单元', () => {
  const kit = kitMechanicsFor('malist')(cfg());
  const { ctx, hits, hp } = makeCtx([0]);
  ctx.attack = (target: number, strike: Strike) => {
    hits.push({ target, ...strike });
    hp.set(target, 0);
    return 1;
  };
  kit.fire!(ctx as never, false);
  assert.equal(hits.length, 1);
  assert.equal(hits[0]!.modelId, 'malist.attack');
});

test('至简：浮游单元叠层在普攻与 S2 间共享、换目标重置、上限 1.1 / 1.2 与 battleStart 重置', () => {
  const y0 = kitMechanicsFor('malist')(cfg({ moduleType: undefined, stage: 0 }));
  const { ctx, hits } = makeCtx([0, 1], 100);
  ctx.targets = [0];
  y0.fire!(ctx as never, false); // funnel 0.2
  y0.fire!(ctx as never, false); // funnel 0.35
  y0.fire!(ctx as never, true);  // queued S2: funnel 0.5*1.6, 0.65*1.6
  ctx.time = 2;
  y0.update!(ctx as never, false, 1 / 30);
  ctx.targets = [1];
  y0.fire!(ctx as never, false); // reset -> 0.2
  const funnelScales = hits.filter((h) => h.tag === 'proc').map((h) => h.scale);
  assert.equal(funnelScales.length, 5);
  assert.ok(close(funnelScales[0]!, 0.2));
  assert.ok(close(funnelScales[1]!, 0.35));
  assert.ok(close(funnelScales[2]!, 0.5 * 1.6));
  assert.ok(close(funnelScales[3]!, 0.65 * 1.6));
  assert.ok(close(funnelScales[4]!, 0.2));

  // battleStart 清空队列与叠层。
  y0.fire!(ctx as never, true);
  y0.battleStart!({} as never);
  ctx.time = 10;
  const before = hits.length;
  y0.update!(ctx as never, false, 1 / 30);
  assert.equal(hits.length, before);
  y0.fire!(ctx as never, false);
  assert.ok(close(hits.at(-1)!.scale, 0.2));

  // 叠层上限校验：Y0=1.1、Y1=1.2、错误 X3=1.1。
  for (const [moduleType, stage, cap] of [
    [undefined, 0, 1.1],
    ['Y', 1, 1.2],
    ['X', 3, 1.1],
  ] as const) {
    const kit = kitMechanicsFor('malist')(cfg({ moduleType, stage }));
    const { ctx: c, hits: hs } = makeCtx([0]);
    for (let i = 0; i < 12; i++) kit.fire!(c as never, false);
    assert.ok(close(hs.at(-1)!.scale, cap), `${moduleType}${stage} last=${hs.at(-1)!.scale}`);
  }
});

test('至简：真实引擎无幻影二次 S2（20fps / 30fps）且萨尔贡盟约场景正常', () => {
  for (const tickRate of [20, 30] as const) {
    for (const [state, spCost, initSp] of [['normal', 7, 1], ['golden', 6, 2]] as const) {
      const T = 180;
      const { sim } = run(state, 2, {}, { phases: [{ kind: 'wave', tickRate, duration: T }] });
      const casts = sim.main.casts.length;
      const s2Body = sim.events.filter((e) => e.modelId === 'malist.s2');
      const s2Funnel = sim.events.filter((e) => e.modelId === 'malist.s2.funnel');
      assert.ok(casts > 0);
      assert.ok(casts <= Math.floor((initSp + T) / spCost) + 1, `${tickRate} ${state} casts=${casts}`);
      assert.equal(s2Body.length, casts * 2, `${tickRate} ${state} body=${s2Body.length} casts=${casts}`);
      assert.equal(s2Funnel.length, casts * 2, `${tickRate} ${state} funnel=${s2Funnel.length} casts=${casts}`);
      assert.ok(s2Body.every((e) => e.castIndex !== undefined));
      assert.ok(s2Funnel.every((e) => e.castIndex !== undefined));
    }
  }

  // 激活萨尔贡盟约（开技叠攻速）下仍无幻影二次 S2。
  const subject: TeamMember = {
    slotId: 's', role: 'subject',
    build: { ...createKitBuild(ID, 'golden', 2), ownCultivation: 'none' },
  };
  const sim = simulateBattle({
    team: { members: [subject] },
    scenario: scen({ phases: [{ kind: 'wave', tickRate: 20, duration: 120 }] }),
    covenants: [{ id: 'sargonShip', stacks: 10, active: true, contributors: 2 }],
    covenantMode: 'manual',
    bucketSeconds: 0,
  }, subject);
  const s2Body = sim.events.filter((e) => e.modelId === 'malist.s2');
  const s2Funnel = sim.events.filter((e) => e.modelId === 'malist.s2.funnel');
  assert.equal(s2Body.length, sim.main.casts.length * 2);
  assert.equal(s2Funnel.length, sim.main.casts.length * 2);
});

test('至简：S0/S1/S2 20 fps 精确起手帧表已导入（20→130、100→26、600→6）', () => {
  for (const slot of [0, 1, 2]) {
    assert.equal(lookupAttackCadence(ID, slot, 20, 20, 1.3 * 100 / 20), 130, `slot ${slot} @20`);
    assert.equal(lookupAttackCadence(ID, slot, 20, 100, 1.3), 26, `slot ${slot} @100`);
    assert.equal(lookupAttackCadence(ID, slot, 20, 600, 1.3 * 100 / 600), 6, `slot ${slot} @600`);
    assert.equal(lookupAttackCadence(ID, slot, 30, 100, 1.3), undefined, `slot ${slot} 30fps`);
  }
});

test('至简：手算 vs 引擎稳态 DPS 对账（20fps / 30fps，P0/P5，Y0/Y1/Y2/Y3，S1/S2，≤ 0.5%）', () => {
  const T = 3600;
  for (const tickRate of [20, 30] as const) {
    const over: Partial<ScenarioProfile> = { phases: [{ kind: 'wave', tickRate, duration: T }] };
    // S1 稳态对账：normal R4 / golden R7，P0/P5，Y0/Y1/Y2/Y3。
    for (const [state, atkPct, aspd, spCost, modId, stage, modAtk, cap, pot, prob, mult] of [
      ['normal', 0.27, 25, 42, null, 0, 0, 1.1, 0, 0.25, 1.5],
      ['normal', 0.27, 25, 42, null, 0, 0, 1.1, 4, 0.3, 1.5],
      ['golden', 0.34, 35, 39, MOD_ID, 1, 20, 1.2, 0, 0.25, 1.5],
      ['golden', 0.34, 35, 39, MOD_ID, 2, 25, 1.2, 4, 0.35, 1.55],
      ['golden', 0.34, 35, 39, MOD_ID, 3, 30, 1.2, 4, 0.35, 1.6],
    ] as const) {
      const { report, sim } = run(state, 1, { moduleId: modId, moduleStage: stage, potential: pot }, over);
      const body = sim.events.filter((e) => e.modelId === 'malist.attack');
      const funnel = sim.events.filter((e) => e.modelId === 'malist.funnel');
      assert.equal(funnel.length, body.length);
      const on = body.filter((e) => e.castIndex !== undefined).length;
      const off = body.length - on;
      const raw = store.getStatFrameLoosely(ID, 2, state === 'normal' ? 1 : 60)!.atk + modAtk;
      const E = 1 + prob * (mult - 1);
      const handDps = (on * (1 + atkPct) + off) * (1 + cap) * raw * E / T;
      const err = Math.abs(report.metrics.steadyDps - handDps) / handDps;
      assert.ok(err <= 0.005, `S1 ${tickRate} ${state} Y${stage} P${pot} err=${(err * 100).toFixed(3)}%`);
      // 同步校验总出手速率与量化周期近似一致（允许无 resetAttackOnCast 的相位边界误差 ≤ 2%）。
      const dtOff = snapIntervalSeconds(1.3, tickRate, DEFAULT_ROUNDING.interval);
      const dtOn = snapIntervalSeconds(1.3 * 100 / (100 + aspd), tickRate, DEFAULT_ROUNDING.interval);
      const estShots = T * ((35 / dtOn) + (spCost / dtOff)) / (35 + spCost);
      assert.ok(Math.abs(body.length - estShots) / estShots <= 0.02, `S1 shots ${body.length} vs ${estShots}`);
    }

    // S2 稳态对账：normal R4 / golden R7，P0/P5，Y0/Y1/Y2/Y3。
    for (const [state, skillScale, modId, stage, modAtk, cap, pot, prob, mult] of [
      ['normal', 1.3, null, 0, 0, 1.1, 0, 0.25, 1.5],
      ['normal', 1.3, null, 0, 0, 1.1, 4, 0.3, 1.5],
      ['golden', 1.6, null, 0, 0, 1.1, 0, 0.25, 1.5],
      ['golden', 1.6, MOD_ID, 1, 20, 1.2, 0, 0.25, 1.5],
      ['golden', 1.6, MOD_ID, 2, 25, 1.2, 4, 0.35, 1.55],
      ['golden', 1.6, MOD_ID, 3, 30, 1.2, 4, 0.35, 1.6],
    ] as const) {
      const { report } = run(state, 2, { moduleId: modId, moduleStage: stage, potential: pot }, over);
      const raw = store.getStatFrameLoosely(ID, 2, state === 'normal' ? 1 : 60)!.atk + modAtk;
      const E = 1 + prob * (mult - 1);
      const normShots = Math.round(report.byModel.find((m) => m.modelId === 'malist.attack')?.hits ?? 0);
      const s2Body = Math.round(report.byModel.find((m) => m.modelId === 'malist.s2')?.hits ?? 0);
      const s2Funnel = Math.round(report.byModel.find((m) => m.modelId === 'malist.s2.funnel')?.hits ?? 0);
      assert.equal(s2Funnel, s2Body);
      const handDps = (normShots + s2Body * skillScale) * (1 + cap) * raw * E / T;
      const err = Math.abs(report.metrics.steadyDps - handDps) / handDps;
      assert.ok(err <= 0.005, `S2 ${tickRate} ${state} Y${stage} P${pot} err=${(err * 100).toFixed(3)}%`);
    }
  }
});
