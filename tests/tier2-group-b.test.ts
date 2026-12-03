import assert from 'node:assert/strict';
import test from 'node:test';
import {
  calculate, createKitBuild, DEFAULT_FORMULA, DEFAULT_ROUNDING, getOperatorKit, store,
} from '../src/index.ts';
import type { CalculateInput, OperatorBuild, ScenarioProfile, TeamMember } from '../src/index.ts';
import { simulateBattle } from '../src/engine/battle.ts';
import { kitMechanicsFor } from '../src/attack/builtin/operators/registry.ts';

const scen = (over: Partial<ScenarioProfile> = {}): ScenarioProfile => ({
  phases: [{ kind: 'wave', tickRate: 30, duration: 180 }],
  formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING,
  target: { hp: 1e9, def: 0, res: 0 },
  ...over,
});

function run(id: string, state: 'normal' | 'golden', skill: 1 | 2 | 3,
  build: Partial<OperatorBuild> = {}, over: Partial<ScenarioProfile> = {}) {
  const subject: TeamMember = {
    slotId: 's', role: 'subject',
    build: { ...createKitBuild(id, state, skill), ownCultivation: 'none', ...build },
  };
  const input: CalculateInput = { team: { members: [subject] }, scenario: scen(over), bucketSeconds: 0 };
  return { subject, input, report: calculate(input), sim: simulateBattle(input, subject) };
}

const modelOf = (report: ReturnType<typeof calculate>, key: string) =>
  report.byModel.find((m) => m.modelId === key);

const frameOf = (id: string, state: 'normal' | 'golden') =>
  store.getStatFrameLoosely(id, state === 'golden' ? 2 : 1, state === 'golden' ? 55 : 60)!;

const moduleValue = (id: string, stage: number, key: 'atk' | 'attack_speed') => {
  const kit = getOperatorKit(id)!;
  return kit.modules[kit.defaultModule!]?.stages[stage - 1]?.[key] ?? 0;
};

const near = (a: number, b: number, tol = 1e-6) => assert.ok(Math.abs(a - b) < tol, `${a} != ${b}`);

interface Hit { type: string; scale: number; tag: string; modelId?: string }
const probe = (over: Record<string, unknown> = {}) => {
  const hits: (Hit & { target: number })[] = [];
  const elements: { target: number; kind: string; amount: number }[] = [];
  const ctx = {
    time: 0, targets: [0], eliteTarget: false,
    attack: (target: number, s: Hit) => { hits.push({ ...s, target }); return 100; },
    debuff: () => {}, element: (target: number, kind: string, amount: number) => { elements.push({ target, kind, amount }); },
    bursting: () => false,
    accumulateBurning: () => ({ fired: false }), lastBurningBurst: () => -Infinity,
    snapshotAtk: () => 1000, cardAtk: () => 1000, cold: () => {}, loweredDef: () => false,
    hp: () => 1e9, atk: () => 1000, execute: () => {}, recover: () => {}, splash: () => [0],
    sp: 0, cost: 10, interval: 1, healEvents: false, cast: () => {}, heal: () => {},
    windowEnd: 10, selfAtk: 1000, selfMaxHp: 3000, selfDef: 400, inspire: () => {}, setDust: () => {},
    ...over,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any;
  return { ctx, hits, elements };
};

const traitCtx = (over: Record<string, unknown> = {}) => ({
  state: 'golden' as const, at: 0, alliesInRange: () => 0, stacks: () => 0,
  blocking: false, enemyCount: 1, targetBursting: false,
  ...over,
});

// ---------------------------------------------------------------------------
// 星源 / halo
// ---------------------------------------------------------------------------
test('星源：E2 无模组开局攻速 100，天赋按时间叠层，模组 Stg.2/3 改写层数', () => {
  const id = 'char_135_halo';
  const frame = frameOf(id, 'golden');
  const moduleAtk = moduleValue(id, 1, 'atk');
  const { report } = run(id, 'golden', 2);
  assert.equal(report.panel.atStart.aspd, 100);
  near(report.panel.atStart.atk, frame.atk + moduleAtk);
  near(report.panel.atStart.interval, 2.3);
  near(report.panel.inSkill!.atk, (frame.atk + moduleAtk) * 1.25);

  const make = (stage: number) => kitMechanicsFor('halo')({
    index: 1, stage, moduleType: 'X',
    effects: { atk_scale: 1.1, max_target: 2, ct: 2 },
    talents: { max_stack_cnt: 5, interval: 15, attack_speed: 4 },
    basicAttack: { damageType: 'arts', attacksWhenInactive: true, attacksWhenActive: true },
    basicSkill: { mode: 'unsupported', attacksWhenInactive: true },
  });
  const aspd = (stage: number, at: number) => make(stage).traitModifiers!(traitCtx({ at }))
    .find((m) => m.src === 'talent:halo')?.v ?? 0;
  assert.equal(aspd(1, 0), 0);
  assert.equal(aspd(1, 30), 8);
  assert.equal(aspd(1, 75), 20);
  assert.equal(aspd(2, 60), 24);
  assert.equal(aspd(3, 100), 28);
});

test('星源：S1 下一击多目标 atk_scale，充能次数来自 ct；S2 多目标窗口', () => {
  const id = 'char_135_halo';
  const kit = kitMechanicsFor('halo')({
    index: 1, stage: 1,
    effects: { atk_scale: 1.1, max_target: 2, ct: 2 },
    talents: { max_stack_cnt: 5, interval: 15, attack_speed: 4 },
    basicAttack: { damageType: 'arts', attacksWhenInactive: true, attacksWhenActive: true },
    basicSkill: { mode: 'unsupported', attacksWhenInactive: true },
  });
  assert.equal(kit.chargeCount, 2);
  const { ctx, hits } = probe({ targets: [0, 1] });
  kit.fire(ctx, true);
  assert.deepEqual(hits.map((h) => [h.modelId, h.scale]), [['halo.s1', 1.1], ['halo.s1', 1.1]]);

  const { report, sim } = run(id, 'golden', 2);
  assert.ok(modelOf(report, 'halo.s2'));
  assert.ok(sim.events.some((e) => e.modelId === 'halo.s2'));
});

// ---------------------------------------------------------------------------
// 真理 / glassb
// ---------------------------------------------------------------------------
test('真理：E2 天赋攻速 +18 + 模组固定攻速，S1 攻击间隔缩短', () => {
  const id = 'char_195_glassb';
  const frame = frameOf(id, 'golden');
  const moduleAspd = moduleValue(id, 1, 'attack_speed');
  const s1 = run(id, 'golden', 1);
  assert.equal(s1.report.panel.atStart.aspd, 100 + 18 + moduleAspd);
  near(s1.report.panel.atStart.atk, frame.atk);
  near(s1.report.panel.atStart.interval, 1.9 * 100 / (100 + 18 + moduleAspd));
  near(s1.report.panel.inSkill!.interval, (1.9 - 1) * 100 / (100 + 18 + moduleAspd));

  // 普通状态 E1 无天赋、无模组。
  const normal = run(id, 'normal', 1);
  assert.equal(normal.report.panel.atStart.aspd, 100);

  // Stg.2 天赋改 21，模组 +4，技能期间额外 +5。
  const stage2 = run(id, 'golden', 1, { moduleStage: 2 });
  assert.equal(stage2.report.panel.atStart.aspd, 100 + 21 + 4);
  assert.equal(stage2.report.panel.inSkill!.aspd, 100 + 21 + 4 + 5);
});

// ---------------------------------------------------------------------------
// 复奏 / liesel
// ---------------------------------------------------------------------------
test('复奏：S1 下一击 180%，S2 瞬时 160% + 每秒 30% DoT', () => {
  const id = 'char_4031_liesel';
  const frame = frameOf(id, 'golden');
  const atk = frame.atk + moduleValue(id, 1, 'atk');

  const s1 = run(id, 'golden', 1);
  near(s1.report.panel.atStart.atk, atk);
  const s1Hits = s1.sim.events.filter((e) => e.modelId === 'liesel.s1');
  assert.ok(s1Hits.length > 0);
  for (const hit of s1Hits) near(hit.amount, atk * 1.8);

  const s2 = run(id, 'golden', 2);
  const burst = modelOf(s2.report, 'liesel.s2');
  const dot = modelOf(s2.report, 'liesel.s2.dot');
  assert.ok(burst && dot);
  for (const hit of s2.sim.events.filter((e) => e.modelId === 'liesel.s2')) near(hit.amount, atk * 1.6);
  for (const hit of s2.sim.events.filter((e) => e.modelId === 'liesel.s2.dot')) near(hit.amount, atk * 0.3);
});

test('复奏：天赋 ≥3 敌人时伤害 ×1.2，模组 Stg.2 改写为 ×1.25', () => {
  const make = (stage: number) => kitMechanicsFor('liesel')({
    index: 2, stage, effects: { atk_scale: 1.6, max_target_cnt: 3, 'liesel_s_2[dot].atk_scale': 0.3, 'liesel_s_2[dot].duration': 6 },
    talents: { damage_scale: 1.2, min_target_cnt: 3 },
    basicAttack: { damageType: 'arts', attacksWhenInactive: true, attacksWhenActive: true },
    basicSkill: { mode: 'unsupported', attacksWhenInactive: true },
  });
  const base = (stage: number, enemyCount: number) => make(stage).traitModifiers!(traitCtx({ enemyCount }))
    .find((m) => m.src === 'talent:liesel')?.v;
  assert.equal(base(1, 1), undefined);
  assert.equal(base(1, 3), 1.2);
  assert.equal(base(2, 3), 1.25);
});

// ---------------------------------------------------------------------------
// 矩 / ju
// ---------------------------------------------------------------------------
test('矩：S1 下一击 225%，S2 技能内 175% + 额外目标', () => {
  const id = 'char_4221_ju';
  const frame = frameOf(id, 'golden');
  const atk = frame.atk + moduleValue(id, 1, 'atk');
  const s1 = run(id, 'golden', 1);
  near(s1.report.panel.atStart.atk, atk);
  near(s1.report.panel.atStart.interval, 2.4);
  const s1Hits = s1.sim.events.filter((e) => e.modelId === 'ju.s1');
  assert.ok(s1Hits.length > 0);
  for (const hit of s1Hits) near(hit.amount, atk * 2.25);
  assert.equal(kitMechanicsFor('ju')({
    index: 1, stage: 1, effects: { atk_scale_s1: 2.25 }, talents: { sp: 2 }, basicSkill: { mode: 'unsupported' },
  }).chargeCount, 2);

  const s2 = run(id, 'golden', 2);
  near(s2.report.panel.inSkill!.atk, atk * 1.75);
  const s2Hits = s2.sim.events.filter((e) => e.modelId === 'ju.s2');
  assert.ok(s2Hits.length > 0);
  for (const hit of s2Hits) near(hit.amount, atk * 1.75);
});

test('矩：模组 Stg.2/3 对生命 <50% 目标伤害 ×1.08/×1.12', () => {
  const make = (stage: number) => kitMechanicsFor('ju')({
    index: 2, stage, effects: { atk: 0.75 },
    talents: { move_speed: -0.8, sp: 2, interval: 10 },
    basicAttack: { damageType: 'physical', attacksWhenInactive: true, attacksWhenActive: true },
    basicSkill: { mode: 'window', atkPct: 75 },
  });
  const scale = (stage: number, hpRatio: number) => make(stage).targetModifiers!({ active: true, hpRatio })
    .find((d) => d.k === 'damageScale')?.v;
  assert.equal(scale(1, 0.4), undefined);
  assert.equal(scale(2, 0.4), 1.08);
  assert.equal(scale(2, 0.6), undefined);
  assert.equal(scale(3, 0.4), 1.12);
});

// ---------------------------------------------------------------------------
// 折光 / kaitou
// ---------------------------------------------------------------------------
test('折光：E2 天赋在凋亡爆发时 +18% 攻，模组再 ×1.1；Stg.2 天赋改 21%', () => {
  const make = (stage: number) => kitMechanicsFor('kaitou')({
    index: 2, stage,
    effects: { attack_speed: 75, 'attack@extra_ep_damage_scale': 0.6 },
    talents: { atk: 0.18 },
    basicAttack: { damageType: 'arts', attacksWhenInactive: true, attacksWhenActive: true },
    basicSkill: { mode: 'window', aspd: 75 },
  });
  const mods = (stage: number, bursting: boolean) => make(stage).traitModifiers!(traitCtx({ targetBursting: bursting }));
  assert.equal(mods(1, false).length, 0);
  assert.equal(mods(1, true).find((m) => m.src === 'talent:kaitou')?.v, 18);
  assert.equal(mods(1, true).find((m) => m.src === 'module:kaitou')?.v, 1.1);
  assert.equal(mods(2, true).find((m) => m.src === 'talent:kaitou')?.v, 21);
});

test('折光：S1 附带 10% 凋亡损伤，爆发后额外 40% 元素伤害；S2 多目标额外元素', () => {
  const { ctx, hits, elements } = probe();
  const s1 = kitMechanicsFor('kaitou')({
    index: 1, stage: 1,
    effects: { atk: 0.8, 'attack@ep_damage_ratio': 0.1, 'attack@extra_ep_damage_scale': 0.4 },
    talents: { atk: 0.18 },
    basicAttack: { damageType: 'arts', attacksWhenInactive: true, attacksWhenActive: true },
    basicSkill: { mode: 'window', atkPct: 80 },
  });
  s1.fire(ctx, true);
  assert.deepEqual(hits.map((h) => [h.modelId, h.type, h.scale]), [['kaitou.s1', 'arts', 1]]);
  assert.deepEqual(elements.map((e) => [e.kind, e.amount]), [['necrosis', 10]]);

  // 目标处于凋亡爆发：追加一段 40% 元素伤害。
  ctx.bursting = () => true;
  s1.fire(ctx, true);
  assert.ok(hits.some((h) => h.modelId === 'kaitou.s1.element' && h.type === 'element' && h.scale === 0.4));

  const s2 = probe({ targets: [0, 1], bursting: () => true });
  const kit2 = kitMechanicsFor('kaitou')({
    index: 2, stage: 1,
    effects: { attack_speed: 75, 'attack@extra_ep_damage_scale': 0.6 },
    talents: { atk: 0.18 },
    basicAttack: { damageType: 'arts', attacksWhenInactive: true, attacksWhenActive: true },
    basicSkill: { mode: 'window', aspd: 75 },
  });
  kit2.fire(s2.ctx, true);
  assert.equal(s2.hits.filter((h) => h.modelId === 'kaitou.s2').length, 2);
  assert.equal(s2.hits.filter((h) => h.modelId === 'kaitou.s2.element' && h.scale === 0.6).length, 2);

  const frame = frameOf('char_499_kaitou', 'golden');
  const atk = frame.atk + moduleValue('char_499_kaitou', 1, 'atk');
  const s2run = run('char_499_kaitou', 'golden', 2);
  near(s2run.report.panel.atStart.interval, 1.6);
  assert.ok(modelOf(s2run.report, 'kaitou.s2'));
  const first = s2run.sim.events.find((e) => e.modelId === 'kaitou.s2')!;
  near(first.amount, (atk) * 1);
});

// ---------------------------------------------------------------------------
// 云迹 / ctrail
// ---------------------------------------------------------------------------
test('云迹：S1 被动起飞期间攻力 +60% 且天赋 ×1.1；S2 技能内 +60% ×1.1', () => {
  const id = 'char_4165_ctrail';
  const frame = frameOf(id, 'golden');
  const s2 = run(id, 'golden', 2);
  near(s2.report.panel.atStart.atk, frame.atk);
  near(s2.report.panel.inSkill!.atk, frame.atk * 1.6);
  near(s2.report.panel.atStart.interval, 1.5);
  const s2Hits = s2.sim.events.filter((e) => e.modelId === 'ctrail.s2');
  assert.ok(s2Hits.length > 0);
  for (const hit of s2Hits) near(hit.amount, frame.atk * 1.6 * 1.1);

  const s1 = run(id, 'golden', 1);
  near(s1.report.panel.atStart.atk, frame.atk * 1.6);
  const s1Hit = s1.sim.events.find((e) => e.modelId === 'ctrail.s1')!;
  assert.ok(s1Hit);
  near(s1Hit.amount, frame.atk * 1.6 * 1.1);
  // 被动 35 秒后落地，恢复普通普攻。
  assert.ok(s1.sim.events.some((e) => e.modelId === 'attack.normal'));
});

// ---------------------------------------------------------------------------
// 宴 / utage
// ---------------------------------------------------------------------------
test('宴：S2 流失 50% 生命后法伤 +65%/80%，天赋坚忍按 0.5 生命比例给攻速', () => {
  const id = 'char_337_utage';
  const normal = run(id, 'normal', 2);
  const normalFrame = frameOf(id, 'normal');
  // E1 天赋：75 攻速 / 损失 60% 满；损失 50% → 75×50/60 = 62.5。
  near(normal.report.panel.atStart.atk, normalFrame.atk * 1.65);
  near(normal.report.panel.atStart.aspd, 162.5, 1e-6);
  near(normal.report.panel.atStart.interval, 1.2 * 100 / 162.5);
  const first = normal.sim.events.find((e) => e.modelId === 'utage.s2')!;
  assert.ok(first);
  assert.equal(first.byType.arts, first.amount);
  near(first.amount, normalFrame.atk * 1.65);

  const golden = run(id, 'golden', 2);
  const goldenFrame = frameOf(id, 'golden');
  const goldenAtk = goldenFrame.atk + moduleValue(id, 1, 'atk');
  // E2：100 攻速 / 损失 70% 满；损失 50% → 100×50/70 ≈ 71.4286。
  near(golden.report.panel.atStart.atk, goldenAtk * 1.8);
  near(golden.report.panel.atStart.aspd, 100 + 100 * 0.5 / 0.7, 1e-6);
});

test('宴：S1 停止攻击（DPS=0），模组/生存效果写入 warning', () => {
  const id = 'char_337_utage';
  const kit = kitMechanicsFor('utage')({
    index: 1, stage: 1,
    effects: { def: 1.6, hp_recovery_per_sec_by_max_hp_ratio: 0.08 },
    talents: { min_attack_speed: 100, min_hp_ratio: 0.3 },
    basicAttack: { damageType: 'physical', attacksWhenInactive: true, attacksWhenActive: true },
    basicSkill: { mode: 'window', attacksWhenInactive: true, attacksWhenActive: false },
  });
  assert.equal(kit.canAttack(true), false);
  const s1 = run(id, 'golden', 1);
  assert.ok(s1.report.byModel.every((m) => m.modelId === 'attack.normal'));
  assert.ok(s1.report.warnings.some((w) => w.includes('停止攻击')));
});

// ---------------------------------------------------------------------------
// 星极 / astesi
// ---------------------------------------------------------------------------
test('星极：天赋按时间叠攻速，模组 Stg.2/3 改写为 +6/+7', () => {
  const id = 'char_274_astesi';
  const frame = frameOf(id, 'golden');
  const atk = frame.atk + moduleValue(id, 1, 'atk');
  const s2 = run(id, 'golden', 2);
  near(s2.report.panel.atStart.atk, atk);
  near(s2.report.panel.atStart.interval, 1.25);
  assert.equal(s2.report.panel.atStart.aspd, 100);
  near(s2.report.panel.inSkill!.atk, atk * 1.6);

  const make = (stage: number) => kitMechanicsFor('astesi')({
    index: 2, stage,
    effects: { atk: 0.6, def: 0.6, block_cnt: 1 },
    talents: { max_stack_cnt: 5, interval: 20, attack_speed: 5 },
    basicAttack: { damageType: 'arts', attacksWhenInactive: true, attacksWhenActive: true },
    basicSkill: { mode: 'window', atkPct: 60 },
  });
  const aspd = (stage: number, at: number) => make(stage).traitModifiers!(traitCtx({ at }))
    .find((m) => m.src === 'talent:astesi')?.v ?? 0;
  assert.equal(aspd(1, 100), 25);
  assert.equal(aspd(2, 100), 30);
  assert.equal(aspd(3, 100), 35);
});

test('星极：模组阻挡目标 10% 法术脆弱，S2 攻击阻挡的所有敌人', () => {
  const make = (stage: number) => kitMechanicsFor('astesi')({
    index: 2, stage,
    effects: { atk: 0.6, def: 0.6, block_cnt: 1 },
    talents: { max_stack_cnt: 5, interval: 20, attack_speed: 5 },
    basicAttack: { damageType: 'arts', attacksWhenInactive: true, attacksWhenActive: true },
    basicSkill: { mode: 'window', atkPct: 60 },
  });
  const stage1 = make(1);
  stage1.traitModifiers!(traitCtx({ blocking: false }));
  assert.equal(stage1.targetModifiers!({ active: false, hpRatio: 1 }).length, 0);
  stage1.traitModifiers!(traitCtx({ blocking: true }));
  const frag = stage1.targetModifiers!({ active: false, hpRatio: 1 }).find((d) => d.k === 'artsFragility');
  assert.equal(frag?.v, 10);

  const s2 = make(1);
  s2.update!({} as never, true, 0);
  assert.deepEqual(s2.attackTargets!([0, 1, 2], [0, 2]), [0, 2]);
  s2.update!({} as never, false, 0);
  assert.deepEqual(s2.attackTargets!([0, 1, 2], [0, 2]), [0, 1, 2]);
});
