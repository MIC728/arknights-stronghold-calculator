import assert from 'node:assert/strict';
import test from 'node:test';
import {
  calculate, createKitBuild, DEFAULT_FORMULA, DEFAULT_ROUNDING, getOperatorKit, kitVariants, store,
} from '../src/index.ts';
import type { CalculateInput, ScenarioProfile } from '../src/index.ts';
import { hasKitMechanics, kitMechanicsFor } from '../src/attack/builtin/operators/registry.ts';
import type { OperatorConfig, TraitContext } from '../src/attack/builtin/operators/types.ts';

const ID = 'char_350_surtr';
const MOD_X = 'uniequip_002_surtr';
const MOD_Y = 'uniequip_003_surtr';
const close = (a: number, b: number, tol = 1e-6) => Math.abs(a - b) <= tol;
const sumMod = (mods: readonly { k: string; v: number }[], k: string) =>
  mods.filter((m) => m.k === k).reduce((a, m) => a + m.v, 0);

const roundHalfToEven = (x: number) => {
  const f = Math.floor(x);
  const d = x - f;
  if (Math.abs(d - 0.5) < 1e-12) return f % 2 === 0 ? f : f + 1;
  return Math.round(x);
};
const baseStat = (v: number, mult = 1.1) =>
  mult === 1 ? Math.round(v) : roundHalfToEven(Math.fround(Math.round(v) * mult));

const cfg = (over: Partial<OperatorConfig> = {}): OperatorConfig => ({
  index: 1,
  stage: 0,
  golden: true,
  moduleType: undefined,
  effects: {},
  moduleAttributes: {},
  talents: { magic_resist_penetrate_fixed: 20, 'surtr_t_2[withdraw].interval': 8 },
  slotId: 'surtr',
  ...over,
});

const traitCtx = (at = 0, blocking = false): TraitContext => ({
  state: 'golden',
  at,
  blocking,
  alliesInRange: () => 0,
  stacks: () => 0,
});

interface RecordedHit {
  target: number;
  type: string;
  scale: number;
  tag: string;
  modelId?: string;
}

const makeCtx = (targets = [0], hpInit = 1e6) => {
  const hits: RecordedHit[] = [];
  const hp = new Map(targets.map((t) => [t, hpInit]));
  const recovered: number[] = [];
  const healed: number[] = [];
  const lostLife: number[] = [];
  const ctx = {
    time: 0,
    targets,
    cost: 3,
    selfMaxHp: 7948,
    hp: (id: number) => hp.get(id) ?? 0,
    recover: (n: number) => { recovered.push(n); },
    heal: (n: number) => { healed.push(n); },
    loseLife: (r: number) => { lostLife.push(r); },
    attack: (target: number, s: Omit<RecordedHit, 'target'>) => {
      hits.push({ target, ...s });
      return 1;
    },
  };
  return { ctx, hits, hp, recovered, healed, lostLife };
};

test('史尔特尔：已注册、全配装 calculate 正常、frame.atk 对账、byModel 份额为 1', () => {
  assert.equal(hasKitMechanics('surtr'), true);
  const kit = getOperatorKit(ID)!;
  assert.equal(kitVariants(ID).length, kit.skills.length * (2 + Object.keys(kit.modules).length));
  assert.equal(kit.traits[0], '<战斗中>部署时使已激活的【突袭】【不屈】层数+4（每回合至多叠加16层）');
  assert.equal(kit.traits[1], '<战斗中>部署时使已激活的【突袭】【不屈】层数+8（每回合至多叠加32层）');

  const scenario: ScenarioProfile = {
    phases: [{ kind: 'wave', tickRate: 30, duration: 120 }],
    formula: DEFAULT_FORMULA,
    rounding: DEFAULT_ROUNDING,
    target: { hp: 1e9, def: 200, res: 30 },
  };
  for (const v of kitVariants(ID)) {
    const input: CalculateInput = {
      team: { members: [{ slotId: 's', role: 'subject', build: v.build }] },
      scenario,
      bucketSeconds: 0,
    };
    const rep = calculate(input);
    assert.ok(Number.isFinite(rep.metrics.battleDps), v.id);
    assert.ok(Number.isFinite(rep.metrics.steadyDps), v.id);
    const raw = store.getStatFrameLoosely(v.build.operatorId, v.build.elite, v.build.level)!;
    assert.equal(rep.panel.frame.atk, raw.atk + (v.attributes?.atk ?? 0), v.id);
    const share = rep.byModel.reduce((a, r) => a + r.share, 0);
    assert.ok(close(share, 1, 1e-9), `${v.id} share=${share}`);
  }
});

test('史尔特尔 T1「熔火」：无视法抗含 5 潜（+2）与 X 模 2/3 阶', () => {
  const cases = [
    [undefined, 0, 20, 20],
    [undefined, 0, 22, 22],
    ['X', 1, 20, 20],
    ['X', 1, 22, 22],
    ['X', 2, 20, 24],
    ['X', 2, 22, 26],
    ['X', 3, 20, 26],
    ['X', 3, 22, 28],
    ['Y', 3, 20, 20],
    ['Y', 3, 22, 22],
  ] as const;
  for (const [moduleType, stage, tPen, expected] of cases) {
    const m = kitMechanicsFor('surtr')(cfg({
      moduleType,
      stage,
      talents: { magic_resist_penetrate_fixed: tPen, 'surtr_t_2[withdraw].interval': 8 },
    }));
    assert.equal(sumMod(m.traitModifiers!(traitCtx()), 'ignoreResFlat'), expected, `${moduleType}-${stage}-${tPen}`);
  }

  // 实战验证：X3 0 潜无视 26 法抗，打 50 法抗目标系数 = 0.76；5 潜无视 28，系数 = 0.78。
  const run = (potential: number, res: number) => calculate({
    team: { members: [{ slotId: 's', role: 'subject', build: { ...createKitBuild(ID, 'golden', 1), moduleId: MOD_X, moduleStage: 3, potential } }] },
    scenario: { phases: [{ kind: 'wave', tickRate: 30, duration: 60 }], formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING, target: { hp: 1e9, def: 0, res } },
    covenants: [],
    covenantMode: 'manual',
    bucketSeconds: 0,
  });
  assert.ok(close(run(0, 50).overall.totalDamage / run(0, 0).overall.totalDamage, 0.76, 1e-6));
  assert.ok(close(run(4, 50).overall.totalDamage / run(4, 0).overall.totalDamage, 0.78, 1e-6));
});

test('史尔特尔 X/Y 模组特性：X 未阻挡攻速 +8；Y 仅对被阻挡目标施加 10% 法术脆弱', () => {
  const mx = kitMechanicsFor('surtr')(cfg({ moduleType: 'X', stage: 1 }));
  assert.equal(sumMod(mx.traitModifiers!(traitCtx(0, false)), 'aspd'), 8);
  assert.equal(sumMod(mx.traitModifiers!(traitCtx(0, true)), 'aspd'), 0);

  const my = kitMechanicsFor('surtr')(cfg({ moduleType: 'Y', stage: 1 }));
  assert.deepEqual(my.targetModifiers!({ active: false, hpRatio: 1, blocked: false }), []);
  assert.equal(my.targetModifiers!({ active: false, hpRatio: 1, blocked: true })[0]?.v, 10);

  // 引擎验证：X 模 block 事件取消 +8 攻速；Y 模仅对被阻挡的 0 号目标生效（3 目标 S3 仅 0 号吃 1.1×）。
  const baseScenario = (events?: ScenarioProfile['battle']): ScenarioProfile => ({
    phases: [{ kind: 'wave', tickRate: 30, duration: 120 }],
    formula: DEFAULT_FORMULA,
    rounding: DEFAULT_ROUNDING,
    target: { hp: 1e12, def: 0, res: 20 },
    battle: events,
  });
  const xUnblk = calculate({
    team: { members: [{ slotId: 's', role: 'subject', build: { ...createKitBuild(ID, 'golden', 1), moduleId: MOD_X, moduleStage: 1 } }] },
    scenario: baseScenario({ targetCount: 1 }),
    covenants: [],
    covenantMode: 'manual',
    bucketSeconds: 0,
  });
  const xBlk = calculate({
    team: { members: [{ slotId: 's', role: 'subject', build: { ...createKitBuild(ID, 'golden', 1), moduleId: MOD_X, moduleStage: 1 } }] },
    scenario: baseScenario({ targetCount: 1, events: [{ at: 0, slotId: 's', kind: 'block', targets: [0] }] }),
    covenants: [],
    covenantMode: 'manual',
    bucketSeconds: 0,
  });
  assert.equal(xUnblk.panel.atStart.aspd, 108);
  assert.equal(xBlk.panel.atStart.aspd, 100);

  const yUnblk = calculate({
    team: { members: [{ slotId: 's', role: 'subject', build: { ...createKitBuild(ID, 'golden', 1), moduleId: MOD_Y, moduleStage: 1 } }] },
    scenario: baseScenario({ targetCount: 1 }),
    covenants: [],
    covenantMode: 'manual',
    bucketSeconds: 0,
  });
  const yBlk = calculate({
    team: { members: [{ slotId: 's', role: 'subject', build: { ...createKitBuild(ID, 'golden', 1), moduleId: MOD_Y, moduleStage: 1 } }] },
    scenario: baseScenario({ targetCount: 1, events: [{ at: 0, slotId: 's', kind: 'block', targets: [0] }] }),
    covenants: [],
    covenantMode: 'manual',
    bucketSeconds: 0,
  });
  assert.ok(close(yBlk.overall.totalDamage / yUnblk.overall.totalDamage, 1.1, 1e-6));
});

test('史尔特尔 T2「余烬」与 Y2/Y3：lethal-hit 仅触发一次、时长含 3 潜（+1s）与攻速到期失效', () => {
  const cases = [
    ['Y', 1, 8, 0, 8],
    ['Y', 2, 8, 20, 8],
    ['Y', 2, 9, 20, 9],
    ['Y', 3, 8, 30, 9],
    ['Y', 3, 9, 30, 10],
  ] as const;
  for (const [moduleType, stage, tDur, bonus, expectedDur] of cases) {
    const m = kitMechanicsFor('surtr')(cfg({
      moduleType,
      stage,
      talents: { magic_resist_penetrate_fixed: 20, 'surtr_t_2[withdraw].interval': tDur },
    }));
    assert.equal(sumMod(m.traitModifiers!(traitCtx(0)), 'aspd'), 0);
    const { ctx } = makeCtx();
    ctx.time = 10;
    m.onLethalHit!(ctx as never, false);
    assert.equal(sumMod(m.traitModifiers!(traitCtx(10)), 'aspd'), bonus, `start Y${stage} t=${tDur}`);
    assert.equal(sumMod(m.traitModifiers!(traitCtx(10 + expectedDur - 0.1)), 'aspd'), bonus, `mid Y${stage} t=${tDur}`);
    assert.equal(sumMod(m.traitModifiers!(traitCtx(10 + expectedDur)), 'aspd'), 0, `end Y${stage} t=${tDur}`);
    // 再次致命伤不再触发
    ctx.time = 30;
    m.onLethalHit!(ctx as never, false);
    assert.equal(sumMod(m.traitModifiers!(traitCtx(31)), 'aspd'), 0, `second Y${stage} t=${tDur}`);
  }
});

test('史尔特尔 S1「烈焰魔剑」：击倒目标立即回满技力并连续释放；非 S1 击杀不回技', () => {
  // 单元测试：非 S1 命中与他槽位击杀均不触发回技
  const m = kitMechanicsFor('surtr')(cfg({ index: 1, effects: { atk_scale: 2.2 }, slotId: 's' }));
  const { ctx, recovered } = makeCtx([0]);
  m.onEnemyDefeated!(ctx as never, 0, 's', { modelId: 'surtr.s1' } as never);
  assert.equal(recovered.length, 0);
  ctx.attack = () => {
    m.onEnemyDefeated!(ctx as never, 0, 'other', { modelId: 'surtr.s1' } as never);
    m.onEnemyDefeated!(ctx as never, 0, 's', { modelId: 'equipment:proc' } as never);
    m.onEnemyDefeated!(ctx as never, 0, 's', { modelId: 'surtr.s1' } as never);
    return 1;
  };
  m.fire!(ctx as never, true);
  assert.deepEqual(recovered, [3]);

  // 引擎集成测试：normal S1 无模组 atk=598，前 3 次普攻打掉 1794，第 4 次 S1（1315.6）击倒 2000 血 0 号目标，
  // 立即回满 3 SP，第 5 次出手对 1 号目标连续释放 S1。
  const rep = calculate({
    team: { members: [{ slotId: 's', role: 'subject', build: createKitBuild(ID, 'normal', 1) }] },
    scenario: {
      phases: [{ kind: 'wave', tickRate: 30, duration: 30 }],
      formula: DEFAULT_FORMULA,
      rounding: DEFAULT_ROUNDING,
      target: { hp: 2000, def: 0, res: 0 },
      battle: { targetCount: 2 },
    },
    covenants: [],
    covenantMode: 'manual',
    bucketSeconds: 0,
  });
  assert.equal(rep.battle.skillCasts.length, 2);
  assert.ok(close(rep.battle.skillCasts[1]! - rep.battle.skillCasts[0]!, 38 / 30, 1e-6));
  const s1Hits = rep.byModel.find((r) => r.modelId === 'surtr.s1')?.hits ?? 0;
  assert.equal(s1Hits, 2);
});

test('史尔特尔 S2「熔核巨影」：单/双目标倍率、击倒首个不误抬次目标、射程前伸 +1 与重置普攻', () => {
  const m = kitMechanicsFor('surtr')(cfg({
    index: 2,
    effects: { atk: 0.8, ability_range_forward_extend: 1, 'attack@max_target': 2, 'attack@surtr_s_2[critical].atk_scale': 1.5 },
  }));
  assert.equal(m.resetAttackOnCast, true);
  assert.equal(sumMod(m.activeModifiers!(1), 'atkPct'), 80);

  // 射程前伸 +1，关技复原
  assert.equal(m.targetInRange!({ row: 0, col: 1 }), true);
  assert.equal(m.targetInRange!({ row: 0, col: 2 }), false);
  assert.equal(m.targetInRange!({ row: 1, col: 0 }), false);
  m.start!({} as never);
  assert.equal(m.targetInRange!({ row: 0, col: 2 }), true);
  assert.equal(m.targetInRange!({ row: 0, col: 3 }), false);

  // 单目标：1.5× 且 modelId 为 surtr.s2.single
  const solo = makeCtx([0]);
  m.fire!(solo.ctx as never, true);
  assert.deepEqual(solo.hits, [{ target: 0, type: 'arts', scale: 1.5, tag: 'skill', modelId: 'surtr.s2.single' }]);

  // 双目标且首个在第一下被击倒：次目标仍按 1.0× surtr.s2 结算，不误触发单目标增伤
  const duo = makeCtx([0, 1]);
  duo.ctx.attack = (target, s) => {
    duo.hits.push({ target, ...s });
    if (target === 0) duo.hp.set(0, 0);
    return 1;
  };
  m.fire!(duo.ctx as never, true);
  assert.deepEqual(duo.hits, [
    { target: 0, type: 'arts', scale: 1, tag: 'skill', modelId: 'surtr.s2' },
    { target: 1, type: 'arts', scale: 1, tag: 'skill', modelId: 'surtr.s2' },
  ]);

  // 三目标截断为前 2 个
  const trio = makeCtx([0, 1, 2]);
  m.fire!(trio.ctx as never, true);
  assert.deepEqual(trio.hits.map((h) => h.target), [0, 1]);

  m.skillFinished!({} as never);
  assert.equal(m.targetInRange!({ row: 0, col: 2 }), false);
});

test('史尔特尔 S3「黄昏」：hpAdd +5000 吃 hpPct、满血治疗、射程 +2、3 目标与递增自损', () => {
  const m = kitMechanicsFor('surtr')(cfg({
    index: 3,
    effects: { atk: 2.4, ability_range_forward_extend: 2, max_hp: 5000, interval: 0.2, hp_ratio: 0.2, duration: 60, 'attack@max_target': 3 },
  }));
  assert.equal(m.resetAttackOnCast, true);
  assert.equal(sumMod(m.activeModifiers!(1), 'atkPct'), 240);
  assert.equal(sumMod(m.activeModifiers!(1), 'hpAdd'), 5000);
  m.start!({} as never);
  assert.equal(m.targetInRange!({ row: 0, col: 3 }), true);
  assert.equal(m.targetInRange!({ row: 0, col: 4 }), false);
  const quad = makeCtx([0, 1, 2, 3]);
  m.fire!(quad.ctx as never, true);
  assert.deepEqual(quad.hits.map((h) => h.target), [0, 1, 2]);
  assert.ok(quad.hits.every((h) => h.modelId === 'surtr.s3' && h.scale === 1));

  // 引擎集成：normal S3（raw.hp = 2216 → base = 2438），搭配医疗阿米娅 normal（+8% hpPct 光环）
  const solo = calculate({
    team: { members: [{ slotId: 's', role: 'subject', build: createKitBuild(ID, 'normal', 3) }] },
    scenario: { phases: [{ kind: 'wave', tickRate: 30, duration: 69.1 }], formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING, target: { hp: 1e12, def: 0, res: 0 } },
    covenants: [],
    covenantMode: 'manual',
    bucketSeconds: 0,
  });
  const withAmiya = calculate({
    team: {
      members: [
        { slotId: 's', role: 'subject', build: createKitBuild(ID, 'normal', 3) },
        { slotId: 'a', role: 'support', build: createKitBuild('char_1037_amiya3', 'normal', 1) },
      ],
    },
    scenario: { phases: [{ kind: 'wave', tickRate: 30, duration: 79.1 }], formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING, target: { hp: 1e12, def: 0, res: 0 } },
    covenants: [],
    covenantMode: 'manual',
    bucketSeconds: 0,
  });
  const baseHp = baseStat(2216, 1.1);
  assert.equal(solo.panel.atStart.maxHp, baseHp);
  assert.ok(close(solo.panel.inSkill!.maxHp, baseHp + 5000, 1e-6));
  assert.ok(close(solo.battle.healing, baseHp + 5000, 1e-6));
  const boostedMaxHp = (baseHp + 5000) * 1.08;
  assert.ok(close(withAmiya.panel.inSkill!.maxHp, boostedMaxHp, 1e-6));
  assert.ok(close(withAmiya.battle.healing, boostedMaxHp, 1e-6));

  // normal S3 在 t=9 开技：69.1s 含完整 300 跳（60s）= 6.02；79.1s 含 350 跳（70s）= 8.02。
  assert.ok(close(solo.battle.selfLifeLoss, 6.02, 1e-4), `60s loss=${solo.battle.selfLifeLoss}`);
  assert.ok(close(withAmiya.battle.selfLifeLoss, 8.02, 1e-4), `70s loss=${withAmiya.battle.selfLifeLoss}`);
});

test('史尔特尔：手算面板与 S1/S2/S3 稳态 DPS 对账（≤ 0.5%，含非零法抗与 20/30fps）', () => {
  const kit = getOperatorKit(ID)!;
  const T = 3600;
  const cases = [
    ['normal', 1, null, 0, 0, 0, 1, false, 30],
    ['golden', 1, MOD_X, 3, 0, 50, 1, false, 30],
    ['golden', 1, MOD_X, 3, 4, 80, 1, false, 30],
    ['golden', 1, MOD_Y, 3, 0, 50, 1, true, 30],
    ['normal', 2, null, 0, 0, 0, 1, false, 30],
    ['golden', 2, MOD_Y, 3, 0, 30, 1, false, 30],
    ['golden', 2, MOD_Y, 3, 0, 30, 2, false, 30],
    ['golden', 2, MOD_X, 3, 0, 50, 1, false, 30],
    ['normal', 3, null, 0, 0, 0, 1, false, 30],
    ['golden', 3, MOD_Y, 3, 0, 50, 1, false, 30],
    ['golden', 3, MOD_Y, 3, 0, 50, 3, false, 30],
    ['golden', 3, MOD_X, 2, 0, 50, 1, false, 30],
    ['golden', 3, MOD_X, 3, 0, 50, 1, false, 20],
    ['golden', 3, MOD_Y, 3, 0, 80, 1, false, 20],
  ] as const;

  for (const [state, skill, moduleId, moduleStage, potential, res, targets, blocked, tickRate] of cases) {
    const build = { ...createKitBuild(ID, state, skill), moduleId, moduleStage, potential };
    const rep = calculate({
      team: { members: [{ slotId: 's', role: 'subject', build }] },
      scenario: {
        phases: [{ kind: tickRate === 20 ? 'boss' : 'wave', tickRate, duration: T }],
        formula: DEFAULT_FORMULA,
        rounding: DEFAULT_ROUNDING,
        target: { hp: 1e12, def: 0, res },
        battle: {
          targetCount: targets,
          ...(blocked ? { events: [{ at: 0, slotId: 's', kind: 'block' as const, targets: [0] }] } : {}),
        },
      },
      covenants: [],
      covenantMode: 'manual',
      bucketSeconds: 0,
    });

    const raw = store.getStatFrameLoosely(ID, build.elite, build.level)!;
    const modAtk = moduleId && moduleStage > 0 ? (kit.modules[moduleId]!.stages[moduleStage - 1]!.atk ?? 0) : 0;
    const potAtk = potential >= 3 ? 28 : 0;
    const atk = baseStat(raw.atk + modAtk + potAtk, 1.1);
    const isX = moduleId === MOD_X && moduleStage > 0;
    const isY = moduleId === MOD_Y && moduleStage > 0;
    const aspd = 100 + (isX && !blocked ? 8 : 0);
    const frames = Math.round((1.25 / (aspd / 100)) * tickRate);
    const period = frames / tickRate;
    const resPen = (isX && moduleStage >= 3 ? 26 : isX && moduleStage === 2 ? 24 : 20) + (potential >= 4 ? 2 : 0);
    const resMult = Math.max(0.05, 1 - Math.max(0, res - resPen) / 100);
    const fragMult = isY && blocked ? 1.1 : 1;

    const tag = `${state} S${skill} ${moduleId ?? 'none'} st=${moduleStage} p=${potential} res=${res} t=${targets} blk=${blocked} fps=${tickRate}`;
    assert.ok(close(rep.panel.atStart.atk, atk, 1e-9), `${tag} atk`);
    assert.equal(rep.panel.atStart.aspd, aspd, `${tag} aspd`);
    assert.equal(rep.panel.atStart.intervalFrames, frames, `${tag} frames`);
    assert.ok(close(rep.panel.atStart.interval, 1.25 / (aspd / 100), 1e-9), `${tag} interval`);

    const lv = kit.skills[skill - 1]![state === 'golden' ? 1 : 0]!;
    let hand = 0;
    if (skill === 1) {
      hand = ((lv.spCost + lv.effects.atk_scale!) / (lv.spCost + 1)) * atk * resMult * fragMult / period;
    } else if (skill === 2) {
      const totalHits = Math.ceil((lv.spCost + lv.duration - 1e-8) / period);
      const onHits = Math.ceil((lv.duration - 1e-8) / period);
      const offHits = totalHits - onHits;
      const hitTargets = Math.min(targets, 2);
      const onScale = hitTargets === 1 ? lv.effects['attack@surtr_s_2[critical].atk_scale']! : hitTargets;
      hand = (offHits + onHits * (1 + lv.effects.atk!) * onScale) / (lv.spCost + lv.duration) * atk * resMult * fragMult;
    } else {
      const offHits = Math.ceil((lv.spCost - 1e-8) / period);
      const onHits = Math.ceil((T - lv.spCost - 1e-8) / period);
      const hitTargets = Math.min(targets, 3);
      hand = (offHits + onHits * (1 + lv.effects.atk!) * hitTargets) / T * atk * resMult * fragMult;
    }
    const relErr = Math.abs(rep.metrics.steadyDps - hand) / hand;
    assert.ok(relErr <= 0.005, `${tag} err=${(relErr * 100).toFixed(3)}% eng=${rep.metrics.steadyDps} hand=${hand}`);
  }
});
