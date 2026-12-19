import assert from 'node:assert/strict';
import test from 'node:test';
import { calculate, createKitBuild, DEFAULT_FORMULA, DEFAULT_ROUNDING, roundHalfToEven, store } from '../src/index.ts';
import type { CalculateInput, EquipmentInstance, ScenarioProfile, TeamMember } from '../src/index.ts';

const eyja = 'char_180_amgoat';
const clem = 'char_4231_clemnt';
const generic = 'char_4145_ulpia';
const scenario: ScenarioProfile = {
  phases: [{ kind: 'wave', duration: 60, tickRate: 30 }],
  target: { hp: 1e9, def: 0, res: 0 },
  rounding: DEFAULT_ROUNDING, formula: DEFAULT_FORMULA,
};
const gear = (name: string, grade: EquipmentInstance['grade'] = 1): EquipmentInstance =>
  ({ itemId: `gear_${name}`, grade, source: 'slot' });
const unit = (operatorId: string, equipment: EquipmentInstance[] = [], skill: 1 | 2 | 3 = 3): TeamMember => ({
  slotId: 'subject', role: 'subject',
  build: { ...createKitBuild(operatorId === generic ? clem : operatorId, 'golden', skill, null), operatorId, equipment },
});
const run = (subject: TeamMember, over: Partial<CalculateInput> = {}) =>
  calculate({ team: { members: [subject] }, scenario, bucketSeconds: 0, ...over });
const assertClose = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 1e-7, `${actual} vs ${expected}`);

test('两个进阶精准狙击镜按理想距离各自乘算，通用伤害合并设为加算时也一样', () => {
  for (const operatorId of [eyja, generic]) {
    const input = { ...scenario, formula: { ...DEFAULT_FORMULA, damageBucket: 'additive' as const } };
    const base = run(unit(operatorId), { scenario: input });
    const twoMirrors = run(unit(operatorId, [gear('精准狙击镜', 2), gear('精准狙击镜', 2)]), { scenario: input });
    const mixed = run(unit(operatorId, [gear('精准狙击镜'), gear('精准狙击镜', 2)]), { scenario: input });
    assertClose(twoMirrors.overall.totalDamage / base.overall.totalDamage, 2.25);
    assertClose(mixed.overall.totalDamage / base.overall.totalDamage, 1.95);
    assert.ok(!twoMirrors.warnings.some((w) => w.includes('精准狙击镜')));
  }
});

test('作战粮按共享盟约的队友数回技，同一队友共享两条盟约只计一次', () => {
  const allies: TeamMember[] = [
    { ...unit(generic), slotId: 'ally', role: 'support', covenantIds: ['lethaniaShip', 'arcaneShip'] },
    { ...unit(generic), slotId: 'other', role: 'support', covenantIds: ['egirShip'] },
  ];
  const input: ScenarioProfile = { ...scenario, phases: [
    { kind: 'wave', duration: 30, tickRate: 30 }, { kind: 'wave', duration: 30, tickRate: 30 },
  ], battle: { resetEachPhase: true } };
  for (const grade of [1, 2] as const) {
    const subject = unit(eyja, [gear('迅捷作战粮', grade)]);
    const report = run(subject, { team: { members: [subject, ...allies] }, scenario: input });
    const first = 29 - grade * 6;
    assert.deepEqual(report.battle?.skillCasts, [first, first + 30]);
  }
});

test('通用技能的作战粮回技在每个部署回合生效', () => {
  const subject: TeamMember = {
    slotId: 'subject', role: 'subject',
    build: { ...createKitBuild('char_4207_branch', 'normal', 2), equipment: [gear('迅捷作战粮')] },
  };
  const phase = { duration: 40, kind: 'wave', tickRate: 30 } as const;
  const input: ScenarioProfile = { ...scenario, phases: [phase, phase], battle: { resetEachPhase: true } };
  const baseline = run({ ...subject, build: { ...subject.build, equipment: [] } }, { scenario: input });
  assert.deepEqual(baseline.battle.skillCasts, [24, 64]);
  assert.deepEqual(run(subject, { scenario: input }).battle.skillCasts, [21, 61]);
});

test('单手弩分别结算普通和强化伤害，再取期望', () => {
  const attacker = roundHalfToEven(store.getStatFrameLoosely(generic, 2, 60)!.atk * 1.1);
  const input: ScenarioProfile = { ...scenario, phases: [{ kind: 'wave', duration: 0.1, tickRate: 30 }],
    target: { ...scenario.target, def: attacker * 1.12 } };
  const expected = attacker * (0.7 * 0.05 + 0.3 * 0.18);
  for (const grade of [1, 2] as const) {
    assertClose(run(unit(generic, [gear('动能单手弩', grade)]), { scenario: input }).byType.physical, expected);
  }
  const kit = run(unit(eyja, [gear('动能单手弩')]), { scenario: input });
  const bare = run(unit(eyja), { scenario: input });
  assertClose(kit.byType.arts / bare.byType.arts, 1.09);
});

test('双模机械臂转换的法伤按最终类型统计，并累积灼燃', () => {
  const subject = unit('char_618_acrbot', [gear('双模机械臂'), gear('灼燃维式重锤')], 1);
  const report = run(subject, { scenario: { ...scenario, target: { ...scenario.target, def: 100_000, res: 40 } } });
  assert.equal(report.byType.physical, 0);
  assert.ok(report.byType.arts > 0);
  assert.ok(report.byType.element >= 7000);
  assert.ok(report.byModel.some((row) => row.modelId === 'equipment:burning'));
  assertClose(report.byType.arts + report.byType.element, report.overall.totalDamage);
});

test('首批干员走同一灼燃触发，电流锤按麻痹覆盖建模', () => {
  const report = run(unit(eyja, [gear('灼燃维式重锤', 2), gear('电流维式重锤')]));
  assert.ok(report.byType.element >= 7000);
  assert.ok(!report.warnings.some((w) => w.includes('灼燃维式重锤')));
  assert.ok(!report.warnings.some((w) => w.includes('电流维式重锤')));
  const current = store.getEquipment('gear_电流维式重锤')!;
  assert.ok(current.tiers.every((tier) =>
    tier.mods.some((mod) => mod.k === 'ignoreDefPct' && mod.coverage === 'paralysis')));
});

test('单手弩与加速器独立生效，不合成轰击弩', () => {
  const both = run(unit(generic, [gear('动能单手弩'), gear('动能加速器')]));
  const speed = run(unit(generic, [gear('动能加速器')]));
  assertClose(both.overall.totalDamage / speed.overall.totalDamage, 1.09);
  assert.ok(both.overall.hits > run(unit(generic, [gear('动能单手弩')])).overall.hits);
  assert.ok(!both.warnings.some(w => w.includes('轰击弩')));
});

test('骨刺刀每段重读目标，当前命中叠的奥术减抗即时生效，击破后停止', () => {
  const subject = unit(generic, [gear('伊比利亚骨刺刀', 2)]);
  const first = (hp: number) => run(subject, {
    scenario: { ...scenario, phases: [{ kind: 'wave', tickRate: 30, duration: 0.05 }],
      target: { hp, def: 0, res: 50 } },
    covenants: [{ id: 'arcaneShip', active: true, contributors: 3, stacks: 0 }], covenantMode: 'manual',
  });
  const full = first(1e9);
  const attack = full.panel!.atStart.atk;
  const extra = attack * 0.25 * 0.51;
  assertClose(full.byType.arts, 2 * extra);
  assertClose(first(attack + 1).byType.arts, extra);
});
