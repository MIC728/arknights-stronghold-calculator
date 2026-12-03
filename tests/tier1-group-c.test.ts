import test from 'node:test';
import assert from 'node:assert/strict';
import { calculate, createKitBuild, DEFAULT_FORMULA, DEFAULT_ROUNDING, store } from '../src/index.ts';
import type { CalculateInput, ScenarioProfile, TeamMember } from '../src/index.ts';
import { simulateBattle } from '../src/engine/battle.ts';

const scenario: ScenarioProfile = {
  phases: [{ kind: 'wave', duration: 60, tickRate: 30 }],
  target: { hp: 1e9, def: 0, res: 0 }, formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING,
};

function setup(id: string, skill: 1 | 2 | 3) {
  const subject: TeamMember = {
    slotId: 'subject', role: 'subject',
    build: { ...createKitBuild(id, 'normal', skill), ownCultivation: 'none' },
  };
  const input: CalculateInput = { team: { members: [subject] }, scenario };
  return { subject, input };
}

const frameOf = (id: string) => store.getStatFrameLoosely(id, 1, 55)!;
const near = (a: number, b: number, tol = 1e-9) => assert.ok(Math.abs(a - b) < tol, `${a} != ${b}`);

test('地灵：S1 加攻进加法桶（独行 +60% 与技能 +35% 相加），S2 停攻无伤害', () => {
  const id = 'char_183_skgoat';
  const frame = frameOf(id);

  const s1 = setup(id, 1);
  const report = calculate(s1.input);
  const { events } = simulateBattle(s1.input, s1.subject);
  assert.equal(report.panel?.frame.atk, frame.atk);
  near(report.panel!.atStart.atk, frame.atk * 1.6);
  near(report.panel!.inSkill!.atk, frame.atk * 1.95);
  const normal = events.find((e) => e.castIndex === undefined)!;
  const skill = events.find((e) => e.castIndex === 0)!;
  assert.equal(normal.byType.arts, normal.amount);
  near(normal.amount, frame.atk * 1.6);
  near(skill.amount, frame.atk * 1.95);
  assert.ok(skill.modelId.includes('.s1.'));

  const s2 = setup(id, 2);
  const s2report = calculate(s2.input);
  const s2battle = simulateBattle(s2.input, s2.subject);
  assert.equal(s2report.panel?.inSkill?.atk, s2report.panel?.atStart.atk);
  assert.equal(s2battle.events.filter((e) => e.castIndex === 0).length, 0);
  assert.ok(s2report.byModel.every(({ modelId }) => modelId === 'attack.normal'));
  assert.ok(s2report.warnings.some((w) => w.includes('流沙化')));
});

test('角峰：两个技能都是生存向，DPS 仅物理普攻', () => {
  const id = 'char_199_yak';
  const frame = frameOf(id);
  for (const skill of [1, 2] as const) {
    const { subject, input } = setup(id, skill);
    const report = calculate(input);
    const { events } = simulateBattle(input, subject);
    assert.equal(report.panel?.frame.atk, frame.atk);
    assert.equal(report.panel?.atStart.atk, frame.atk);
    assert.equal(report.panel?.atStart.interval, 1.2);
    assert.equal(report.battle?.skillWindows.length, 0);
    assert.equal(events[0]!.amount, frame.atk);
    assert.equal(events[0]!.byType.physical, frame.atk);
    assert.ok(report.byModel.every(({ modelId }) => modelId === 'attack.normal'));
    assert.ok(report.warnings.some((w) => w.includes('生存向')));
  }
});

test('拜松：S1 无攻击变化，S2 停止攻击；DPS 仅未开 S2 时的普攻', () => {
  const id = 'char_325_bison';
  const frame = frameOf(id);

  const s1 = setup(id, 1);
  const r1 = calculate(s1.input);
  assert.equal(r1.panel?.atStart.atk, frame.atk);
  assert.equal(r1.battle?.skillWindows.length, 0);
  assert.ok(r1.warnings.some((w) => w.includes('生存向')));

  const s2 = setup(id, 2);
  const r2 = calculate(s2.input);
  const { events } = simulateBattle(s2.input, s2.subject);
  assert.ok((r2.battle?.skillWindows.length ?? 0) > 0);
  assert.equal(events.filter((e) => e.castIndex === 0).length, 0);
  assert.ok(r2.byModel.every(({ modelId }) => modelId === 'attack.normal'));
  assert.equal(events[0]!.amount, frame.atk);
  assert.ok(r2.warnings.some((w) => w.includes('停止攻击')));
});

test('褐果：医疗非输出，面板正确且 DPS=0，warning 明示', () => {
  const id = 'char_4041_chnut';
  const frame = frameOf(id);
  for (const skill of [1, 2] as const) {
    const { subject, input } = setup(id, skill);
    const report = calculate(input);
    const { events } = simulateBattle(input, subject);
    assert.equal(report.panel?.frame.atk, frame.atk);
    assert.equal(report.panel?.atStart.interval, 2.85);
    assert.equal(report.metrics.battleDamage, 0);
    assert.equal(report.byModel.length, 0);
    assert.equal(events.length, 0);
    assert.ok(report.warnings.some((w) => w.includes('非输出') && w.includes('DPS=0')));
  }
});

test('夏栎：技能期改治疗不攻击；S1 +20% 只进治疗面板，S2 攻速+36 不产生命中', () => {
  const id = 'char_492_quercu';
  const frame = frameOf(id);

  const s1 = setup(id, 1);
  const r1 = calculate(s1.input);
  const b1 = simulateBattle(s1.input, s1.subject);
  assert.equal(r1.panel?.frame.atk, frame.atk);
  near(r1.panel!.inSkill!.atk, frame.atk * 1.2);
  assert.equal(b1.events[0]!.byType.arts, b1.events[0]!.amount);
  assert.equal(b1.events[0]!.amount, frame.atk);
  assert.equal(b1.events.filter((e) => e.castIndex === 0).length, 0);
  assert.ok(r1.warnings.some((w) => w.includes('技能期间不攻击')));

  const s2 = setup(id, 2);
  const r2 = calculate(s2.input);
  const b2 = simulateBattle(s2.input, s2.subject);
  assert.equal(r2.panel?.inSkill?.aspd, 136);
  near(r2.panel!.inSkill!.interval, 1.6 * 100 / 136);
  assert.equal(b2.events.filter((e) => e.castIndex === 0).length, 0);
  assert.ok(r2.byModel.every(({ modelId }) => modelId === 'attack.normal'));
  assert.ok(r2.warnings.some((w) => w.includes('S2「生灵的回响」')));
});

test('折桠：S2 加攻+100%，并按阻挡目标结算（双阻挡时技能段伤害翻倍）', () => {
  const id = 'char_4207_branch';
  const frame = frameOf(id);

  const s1 = setup(id, 1);
  const r1 = calculate(s1.input);
  assert.equal(r1.panel?.atStart.atk, frame.atk);
  assert.equal(r1.battle?.skillWindows.length, 0);
  assert.ok(r1.warnings.some((w) => w.includes('S1「绝境抵抗」')));

  const s2 = setup(id, 2);
  const r2 = calculate(s2.input);
  const b2 = simulateBattle(s2.input, s2.subject);
  near(r2.panel!.inSkill!.atk, frame.atk * 2);
  const skill = b2.events.find((e) => e.castIndex === 0)!;
  near(skill.amount, frame.atk * 2);
  assert.ok(skill.modelId.includes('.s2.'));
  assert.ok(r2.byModel.some(({ modelId }) => modelId.includes('.s2.')));

  const multi = (targets: readonly number[]) => {
    const subject: TeamMember = {
      slotId: 'subject', role: 'subject',
      build: { ...createKitBuild(id, 'normal', 2), ownCultivation: 'none' },
    };
    const input: CalculateInput = {
      team: { members: [subject] },
      scenario: { ...scenario, battle: { targetCount: 2, events: [{ kind: 'block', at: 1, slotId: 'subject', targets }] } },
      bucketSeconds: 0,
    };
    return calculate(input).byModel.find(({ modelId }) => modelId.includes('.s2.'))!.damage;
  };
  const singleBlock = multi([0]);
  const doubleBlock = multi([0, 1]);
  assert.ok(singleBlock > 0);
  near(doubleBlock, singleBlock * 2);
});
