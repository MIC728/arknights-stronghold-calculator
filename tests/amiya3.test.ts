import assert from 'node:assert/strict';
import test from 'node:test';
import { simulateBattle } from '../src/engine/battle.ts';
import { calculate, createKitBuild, DEFAULT_FORMULA, DEFAULT_ROUNDING, store } from '../src/index.ts';
import type { CalculateInput, ScenarioProfile, TeamMember } from '../src/index.ts';

const id = 'char_1037_amiya3';
const moduleId = 'uniequip_002_amiya3';
const scenario: ScenarioProfile = {
  phases: [{ kind: 'boss', duration: 125, tickRate: 20 }],
  target: { hp: 1e9, def: 0, res: 25 },
  formula: DEFAULT_FORMULA,
  rounding: DEFAULT_ROUNDING,
};
const amiya = (state: 'normal' | 'golden', skill: 1 | 2, stage: 0 | 1 | 2 | 3 = 0): TeamMember => ({
  slotId: 'amiya', role: 'subject',
  build: { ...createKitBuild(id, state, skill, stage ? moduleId : null), moduleStage: stage, ownCultivation: 'none' },
});
const input = (member: TeamMember, profile = scenario, allies: readonly TeamMember[] = []): CalculateInput => ({
  team: { members: [member, ...allies] }, scenario: profile, covenantMode: 'manual', bucketSeconds: 0,
});
const near = (actual: number, expected: number) =>
  assert.ok(Math.abs(actual - expected) < 1e-7, `${actual} != ${expected}`);
// E2 Lv60 白值插值后取整：攻击 425 + 107*59/79 → 505，生命 1217 + 199*59/79 → 1366
const E2_ATK = Math.round(425 + 107 * 59 / 79);
const E2_HP = Math.round(1217 + 199 * 59 / 79);

test('医疗形态使用咒愈师面板、两个技能和默认 X1 模组', () => {
  assert.equal(store.getOperator(id)?.profession, 'MEDIC');
  assert.equal(store.getOperator(id)?.subProfessionId, 'incantationmedic');
  assert.ok(!store.allOperators().some(({ id }) => id === 'char_002_amiya'));
  assert.ok(store.getStatFrameLoosely('char_002_amiya', 2, 60));
  assert.equal(store.skillsForOperator(id).length, 4);
  const build = createKitBuild(id, 'golden');
  assert.equal(build.skillIndex, 2);
  const actor = { ...amiya('golden', 2), build: { ...build, ownCultivation: 'none' as const } };
  const report = simulateBattle(input(actor), actor);
  near(report.panel.frame.atk, E2_ATK + 25);
});

test('S1 普通档的攻速、结算伤害、治疗和理论周期 DPS 与手算一致', () => {
  const actor = amiya('normal', 1);
  const report = simulateBattle(input(actor), actor);
  assert.equal(report.panel.atStart.atk, 425);
  assert.equal(report.panel.atStart.intervalFrames, 32);
  assert.equal(report.panel.inSkill?.aspd, 145);
  assert.equal(report.panel.inSkill?.intervalFrames, 22);
  assert.deepEqual(report.main.casts, [45]);
  const skillHits = report.events.filter(({ modelId }) => modelId === 'amiya3.s1.attack');
  assert.equal(skillHits.length, 45);
  near(skillHits[0]!.byType.arts, 425 * 0.75);
  near(skillHits[1]!.t - skillHits[0]!.t, 1.1);
  near(report.main.healing, report.events.length * 425 * 0.75 * 0.5 + 45 * 425 * 0.15 + 50 * 1217 * 1.08 * 0.025);
  near(calculate(input(actor)).metrics.cycleDps, 89 * 425 * 0.75 / 120);
});

test('S2 先叠五层攻击力再打六体法伤，随后双目标真伤，每轮只开一次', () => {
  for (const [state, cast, layer, scale] of [['normal', 23, 0.20, 1.55], ['golden', 15, 0.25, 1.70]] as const) {
    const actor = amiya(state, 2);
    const report = simulateBattle(input(actor, { ...scenario, battle: { targetCount: 6 } }), actor);
    const baseAtk = state === 'normal' ? 425 : E2_ATK;
    const skillAtk = baseAtk * (1 + 5 * layer);
    assert.deepEqual(report.main.casts, [cast]);
    near(report.panel.inSkill!.atk, skillAtk);
    const opening = report.events.filter(({ modelId }) => modelId === 'amiya3.s2.opener');
    assert.equal(opening.length, 6);
    for (const hit of opening) near(hit.byType.arts, skillAtk * scale * 0.75);
    const trueHits = report.events.filter(({ modelId }) => modelId === 'amiya3.s2.attack');
    assert.equal(trueHits.length, 40);
    near(trueHits[0]!.byType.true, skillAtk);
    assert.equal(trueHits[0]!.t, trueHits[1]!.t);
    near(trueHits[2]!.t - trueHits[0]!.t, 1.6);
    near(report.events.find(({ t }) => t >= cast + 32)!.amount, baseAtk * 0.75);
  }
});

test('精锐双技能在 X0 至 X3 分别使用对应面板、生命光环和治疗量', () => {
  for (const skill of [1, 2] as const) {
    for (const [stage, atk, hp, aura, regen, heal] of [
      [0, 0, 0, 0.08, 0.025, 0.5],
      [1, 25, 100, 0.08, 0.025, 0.6],
      [2, 35, 130, 0.09, 0.030, 0.6],
      [3, 40, 150, 0.10, 0.035, 0.6],
    ] as const) {
      const actor = amiya('golden', skill, stage);
      const report = simulateBattle(input(actor), actor);
      const maxHp = (E2_HP + hp) * (1 + aura);
      near(report.panel.atStart.maxHp, maxHp);
      near(report.panel.atStart.atk, E2_ATK + atk);
      const damage = report.events.reduce((sum, hit) => sum + hit.amount, 0);
      const s1Extra = skill === 1 ? 50 * report.panel.atStart.atk * 0.2 : 0;
      near(report.main.healing, damage * heal + s1Extra + (skill === 1 ? 50 : 32) * maxHp * regen);
    }
  }
});

test('重复编入医疗阿米娅时，同名天赋对全队只结算最高档', () => {
  const actor = { ...amiya('golden', 2, 3), alliesInRange: [] };
  const ally = { ...amiya('golden', 2, 2), slotId: 'ally', role: 'support' as const };
  const report = simulateBattle(input(actor, scenario, [ally]), actor);
  const baseHp = E2_HP;
  near(report.panel.atStart.maxHp, (baseHp + 150) * 1.1);
  const damage = report.events.reduce((sum, hit) => sum + hit.amount, 0);
  near(report.main.healing, damage * 0.6 + 32 * (2 * baseHp + 150 + 130) * 1.1 * 0.035);
});

test('身前一格的叠层者达到自身上限后，已附加的卫戍层数仍参与结算', () => {
  const blaze: TeamMember = {
    slotId: 'blaze', role: 'subject', pos: { row: 0, col: 1 },
    build: createKitBuild('char_1040_blaze2', 'golden', 2, null),
  };
  const profile: ScenarioProfile = {
    ...scenario, phases: [{ kind: 'boss', duration: 55, tickRate: 30 }],
    battle: { targetPositions: Array.from({ length: 13 }, () => ({ row: 0, col: 1 })) },
  };
  const lastHit = (state: 'normal' | 'golden', facing: TeamMember['facing'], knockout = false) => {
    const ally: TeamMember = { ...amiya(state, 1), role: 'support', pos: { row: 0, col: 0 }, facing };
    const setup = knockout
      ? { ...profile, battle: { ...profile.battle, events: [{ at: 0, kind: 'knockout' as const, slotId: ally.slotId }] } }
      : profile;
    return simulateBattle({ ...input(blaze, setup, [ally]),
      covenants: [{ id: 'yanShip', stacks: 0, active: true, contributors: 3 }] }, blaze)
      .events.filter(({ modelId }) => modelId === 'blaze2.s2.attack').at(-1)!.amount;
  };
  const base = lastHit('golden', [0, -1]);
  near(lastHit('normal', [0, 1]) - base, 689 * 12 * 0.009 * 0.75);
  near(lastHit('golden', [0, 1]) - base, 689 * 24 * 0.009 * 0.75);
  near(lastHit('golden', [0, 1], true), lastHit('golden', [0, 1]));
});
