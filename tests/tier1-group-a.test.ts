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

const moduleAtk = (id: string, stage: number) => {
  const kit = getOperatorKit(id)!;
  return kit.modules[kit.defaultModule!]!.stages[stage - 1]!.atk ?? 0;
};

/** 只读探测：收集 ctx.attack 的参数。 */
const probe = (over: Record<string, unknown> = {}) => {
  const hits: { type: string; scale: number; modelId?: string; expectation?: { weight?: number; critical?: { probability: number; multiplier: number } } }[] = [];
  const ctx = {
    time: 0, targets: [0], eliteTarget: false,
    attack: (_t: number, s: (typeof hits)[number]) => { hits.push(s); return 1; },
    debuff: () => {}, element: () => {}, bursting: () => false,
    accumulateBurning: () => ({ fired: false }), lastBurningBurst: () => -Infinity,
    snapshotAtk: () => 1000, cardAtk: () => 1000, cold: () => {}, loweredDef: () => false,
    hp: () => 100_000, atk: () => 1000, execute: () => {}, recover: () => {}, splash: () => [0],
    sp: 0, cost: 10, interval: 1, healEvents: false, cast: () => {}, heal: () => {},
    windowEnd: 10, selfAtk: 1000, selfMaxHp: 3000, selfDef: 400, inspire: () => {}, setDust: () => {},
    ...over,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any;
  return { ctx, hits };
};

// ---------------------------------------------------------------------------
// 拉普兰德：模组攻速 / 10% 法术附伤 / S2 转法术 / 模组脆弱
// ---------------------------------------------------------------------------
test('拉普兰德：单人激活独行，X 模组攻速 +4、普攻附带 10% 法术，S2 转法术', () => {
  const id = 'char_140_whitew';
  const frame = store.getStatFrameLoosely(id, 2, 50)!;
  const atk = (frame.atk + moduleAtk(id, 1)) * 1.6;
  const { report, sim } = run(id, 'golden', 2);

  assert.equal(report.panel.atStart.aspd, 104);
  assert.ok(Math.abs(report.panel.atStart.atk - atk) < 1e-9, `atk=${report.panel.atStart.atk}`);
  assert.ok(Math.abs(report.panel.atStart.interval - 1.3 * 100 / 104) < 1e-9);

  const normalExtra = sim.events.filter((e) => e.modelId === 'whitew.module.arts' && e.castIndex === undefined);
  assert.ok(normalExtra.length > 0);
  for (const hit of normalExtra) assert.ok(Math.abs(hit.amount - atk * 0.1) < 1e-6);
  const normal = sim.events.find((e) => e.modelId === 'attack.normal')!;
  assert.ok(Math.abs(normal.amount - atk) < 1e-6);

  const s2 = modelOf(report, 'whitew.s2')!;
  assert.ok(s2);
  assert.ok(Math.abs(s2.damage / s2.hits - report.panel.inSkill!.atk) < 1e-6, 'S2 法术段不额外乘 0.8 远程惩罚');
});

test('拉普兰德：模组 Stg.2/3 给目标脆弱 4%/8%，Stg.1 无', () => {
  const make = (stage: number) => kitMechanicsFor('whitew')({
    index: 2, stage, moduleType: 'X', effects: { atk: 0.9 }, talents: { duration: 5 },
    moduleAttributes: { atk: 20, attack_speed: 4 },
    basicAttack: { damageType: 'physical', attacksWhenInactive: true, attacksWhenActive: true },
    basicSkill: { mode: 'window', atkPct: 90 },
  });
  const frag = (stage: number) => make(stage).targetModifiers!({ active: false, hpRatio: 1 })
    .find((d) => d.k === 'fragility');
  assert.equal(frag(1), undefined);
  assert.equal(frag(2)!.v, 4);
  assert.equal(frag(3)!.v, 8);
});

// ---------------------------------------------------------------------------
// 慕斯：连击 / 模组未阻挡攻速 +8 / S1 强化一击 / S2 窗口加攻
// ---------------------------------------------------------------------------
test('慕斯：天赋连击 20% 追加一段、模组未阻挡攻速 +8', () => {
  const id = 'char_185_frncat';
  const frame = store.getStatFrameLoosely(id, 2, 50)!;
  const atk = frame.atk + moduleAtk(id, 1);
  const { report, sim } = run(id, 'golden', 2);

  assert.equal(report.panel.atStart.aspd, 108);
  assert.ok(Math.abs(report.panel.inSkill!.atk - atk * 1.45) < 1e-9);

  const normal = sim.events.filter((e) => e.modelId === 'attack.normal');
  const combo = sim.events.filter((e) => e.modelId === 'frncat.talent.combo' && e.castIndex === undefined);
  assert.ok(normal.length > 0 && combo.length > 0);
  for (const hit of normal) assert.ok(Math.abs(hit.amount - atk) < 1e-6);
  for (const hit of combo) assert.ok(Math.abs(hit.amount - atk * 0.2) < 1e-6, '连击第二段 = 全额攻击力');

  const kit = kitMechanicsFor('frncat')({
    index: 2, stage: 1, moduleType: 'X', effects: { atk: 0.45 }, talents: { prob: 0.2 },
    basicAttack: { damageType: 'arts', attacksWhenInactive: true, attacksWhenActive: true },
    basicSkill: { mode: 'unsupported', attacksWhenInactive: true },
  });
  const ctx = { state: 'golden' as const, at: 0, alliesInRange: () => 0, stacks: () => 0 };
  assert.equal(kit.traitModifiers!({ ...ctx, blocking: false }).find((m) => m.k === 'aspd')?.v, 8);
  assert.equal(kit.traitModifiers!({ ...ctx, blocking: true }).find((m) => m.k === 'aspd'), undefined);
});

test('慕斯：S1 强化下一击至 160%（R7）', () => {
  const id = 'char_185_frncat';
  const atk = store.getStatFrameLoosely(id, 2, 50)!.atk + moduleAtk(id, 1);
  const { report } = run(id, 'golden', 1);
  const s1 = modelOf(report, 'frncat.s1')!;
  assert.ok(s1 && s1.hits > 0);
  assert.ok(Math.abs(s1.damage / s1.hits - atk * 1.6) < 1e-6, `perHit=${s1.damage / s1.hits}`);
});

// ---------------------------------------------------------------------------
// 霜叶：E2 天赋攻击间隔 +0.15、模组 10% 法术附伤、S2 攻速
// ---------------------------------------------------------------------------
test('霜叶：E2 天赋攻击间隔 +0.15、X 模组 10% 法术附伤，S2 攻速 +35', () => {
  const id = 'char_193_frostl';
  const frame = store.getStatFrameLoosely(id, 2, 50)!;
  const atk = frame.atk + moduleAtk(id, 1);
  const { report, sim } = run(id, 'golden', 2);

  assert.equal(report.panel.atStart.aspd, 100);
  assert.ok(Math.abs(report.panel.atStart.atk - atk) < 1e-9);
  assert.ok(Math.abs(report.panel.atStart.interval - 1.45) < 1e-9, `interval=${report.panel.atStart.interval}`);
  assert.equal(report.panel.inSkill!.aspd, 135);

  const normal = sim.events.find((e) => e.modelId === 'attack.normal')!;
  allClose(sim.events.filter((e) => e.modelId === 'attack.normal'), atk);
  assert.ok(Math.abs(normal.amount - atk) < 1e-6);
  for (const hit of sim.events.filter((e) => e.modelId === 'frostl.module.arts' && e.castIndex === undefined)) {
    assert.ok(Math.abs(hit.amount - atk * 0.1) < 1e-6);
  }

  // E1 无天赋 → 攻击间隔回到 1.3
  const normalState = run(id, 'normal', 2);
  assert.ok(Math.abs(normalState.report.panel.atStart.interval - 1.3) < 1e-9);
});

// ---------------------------------------------------------------------------
// 幽灵鲨：X 模组阻挡目标 110% 攻击
// ---------------------------------------------------------------------------
test('幽灵鲨：X 模组攻击被阻挡目标按 110% 结算', () => {
  const id = 'char_143_ghost';
  const atk = store.getStatFrameLoosely(id, 2, 50)!.atk + moduleAtk(id, 1);

  const plain = run(id, 'golden', 1);
  allClose(plain.sim.events.filter((e) => e.modelId === 'attack.normal'), atk);

  const blocked = run(id, 'golden', 1, {}, {
    battle: { events: [{ kind: 'block', slotId: 's', targets: [0], at: 0 }] },
  });
  const blockedNormal = blocked.sim.events.filter((e) => e.modelId === 'attack.normal');
  assert.ok(blockedNormal.length > 0);
  for (const hit of blockedNormal) assert.ok(Math.abs(hit.amount - atk * 1.1) < 1e-6);

  // Stg.2「深海猎人造成的伤害 +3%」对幽灵鲨自身（groupId=abyssal）生效。
  const atk2 = store.getStatFrameLoosely(id, 2, 50)!.atk + moduleAtk(id, 2);
  const stage2 = run(id, 'golden', 1, { moduleStage: 2 });
  for (const hit of stage2.sim.events.filter((e) => e.modelId === 'attack.normal')) {
    assert.ok(Math.abs(hit.amount - atk2 * 1.03) < 1e-6, `amount=${hit.amount}`);
  }
});

// ---------------------------------------------------------------------------
// 杰克：弱点伤害 / S1 强化 / S2 受击反击
// ---------------------------------------------------------------------------
test('杰克：卫戍特质使全部伤害走弱点，S1 下一击 210%', () => {
  const id = 'char_347_jaksel';
  const atk = store.getStatFrameLoosely(id, 2, 50)!.atk + moduleAtk(id, 1);
  const kit = kitMechanicsFor('jaksel')({
    index: 1, stage: 1, moduleType: 'X', effects: { atk_scale: 2.1 }, talents: { prob: 0.3 },
    basicAttack: { damageType: 'physical', attacksWhenInactive: true, attacksWhenActive: true },
    basicSkill: { mode: 'nextAttack', atkScale: 2.1 },
  });
  assert.equal(kit.weaknessAll, true);

  const { sim } = run(id, 'golden', 1);
  const enhanced = sim.events.filter((e) => e.castIndex !== undefined && Math.abs(e.amount - atk * 2.1) < 1e-6);
  assert.ok(enhanced.length > 0, 'S1 强化击应造成 atk×2.1');
});

test('杰克：S2 受击反击按综合闪避概率折算并用 base_attack_time 节流', () => {
  const kit = kitMechanicsFor('jaksel')({
    index: 2, stage: 1, moduleType: 'X',
    effects: { 'jaksel_skill_2[evade].prob': 0.6, 'attack@atk_scale': 1.5, base_attack_time: 0.6 },
    talents: { prob: 0.3 },
    basicAttack: { damageType: 'physical', attacksWhenInactive: true, attacksWhenActive: true },
    basicSkill: { mode: 'window', attacksWhenActive: false, attacksWhenInactive: true },
  });
  const { ctx, hits } = probe();
  kit.update!(ctx, true, 0);
  ctx.time = 1; kit.onHitBy!(ctx, 0);
  ctx.time = 1.2; kit.onHitBy!(ctx, 0); // 间隔 < 0.6，被节流
  ctx.time = 2; kit.onHitBy!(ctx, 0);
  assert.equal(hits.length, 2);
  assert.ok(Math.abs(hits[0]!.scale - 1.5) < 1e-9);
  // 1 - (1-0.6)(1-0.3) = 0.72
  assert.ok(Math.abs((hits[0]!.expectation?.weight ?? 0) - 0.72) < 1e-9);

  // 技能外不反击
  const idle = probe();
  kit.update!(idle.ctx, false, 0);
  idle.ctx.time = 3; kit.onHitBy!(idle.ctx, 0);
  assert.equal(idle.hits.length, 0);
});

// ---------------------------------------------------------------------------
// 灰喉：天赋攻速/150% 概率、Y 模组攻速与概率、S1 双发、S2 三连射
// ---------------------------------------------------------------------------
test('灰喉：天赋攻速 +6、Y 模组 +8，S2 三连射且每发独立 150% 概率', () => {
  const id = 'char_367_swllow';
  const frame = store.getStatFrameLoosely(id, 2, 50)!;
  const atk = frame.atk + moduleAtk(id, 1);
  const { report, sim } = run(id, 'golden', 2);

  assert.equal(report.panel.atStart.aspd, 114);
  assert.ok(Math.abs(report.panel.inSkill!.atk - atk * 1.2) < 1e-9);

  const shots = sim.events.filter((e) => e.modelId === 'swllow.s2');
  assert.ok(shots.length > 0);
  assert.equal(shots.length % 3, 0, `S2 应三连射，got ${shots.length}`);
  for (const hit of shots) {
    // 期望值 = atk × 1.2 × (1 + 0.15 × (1.5 - 1))
    assert.ok(Math.abs(hit.amount - atk * 1.2 * 1.075) < 1e-6, `amount=${hit.amount}`);
  }
});

test('灰喉：S1 下一击双发、可充能 2 次', () => {
  const id = 'char_367_swllow';
  const atk = store.getStatFrameLoosely(id, 2, 50)!.atk + moduleAtk(id, 1);
  const { report, sim } = run(id, 'golden', 1);
  const kit = kitMechanicsFor('swllow')({
    index: 1, stage: 1, moduleType: 'Y', effects: { atk_scale: 1.25, cnt: 2 },
    talents: { attack_speed: 6, prob: 0.15, atk_scale: 1.5 },
    moduleAttributes: { atk: 24 },
    basicAttack: { damageType: 'physical', attacksWhenInactive: true, attacksWhenActive: true },
    basicSkill: { mode: 'unsupported', attacksWhenInactive: true },
  });
  assert.equal(kit.chargeCount, 2);

  const s1 = modelOf(report, 'swllow.s1')!;
  assert.ok(s1 && s1.hits > 0);
  assert.equal(s1.hits % 2, 0, `S1 应双发，got ${s1.hits}`);
  for (const hit of sim.events.filter((e) => e.modelId === 'swllow.s1')) {
    assert.ok(Math.abs(hit.amount - atk * 1.25 * 1.075) < 1e-6);
  }
});

test('灰喉：Y 模组 Stg.2 把 150% 概率改为 18%', () => {
  const id = 'char_367_swllow';
  const frame = store.getStatFrameLoosely(id, 2, 50)!;
  const atk = frame.atk + moduleAtk(id, 2);
  const { report, sim } = run(id, 'golden', 2, { moduleStage: 2 });
  assert.ok(Math.abs(report.panel.inSkill!.atk - atk * 1.2) < 1e-9);
  const shots = sim.events.filter((e) => e.modelId === 'swllow.s2');
  for (const hit of shots) {
    assert.ok(Math.abs(hit.amount - atk * 1.2 * (1 + 0.18 * 0.5)) < 1e-6, `amount=${hit.amount}`);
  }
});

function allClose(hits: readonly { amount: number }[], expected: number): void {
  assert.ok(hits.length > 0, '应至少命中一次');
  for (const hit of hits) assert.ok(Math.abs(hit.amount - expected) < 1e-6, `amount=${hit.amount}`);
}
