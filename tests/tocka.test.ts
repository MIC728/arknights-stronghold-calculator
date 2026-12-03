import test from 'node:test';
import assert from 'node:assert/strict';
import { describeModel } from '../src/data/source-labels.ts';
import { simulateTeamBattle } from '../src/engine/battle.ts';
import type { CalculateInput } from '../src/engine/evaluate.ts';
import { calculate, createKitBuild, DEFAULT_FORMULA, DEFAULT_ROUNDING, kitVariants } from '../src/index.ts';
import type { OperatorState, SkillRule } from '../src/domain/build.ts';
import type { BattleSetup, ScenarioProfile } from '../src/domain/scenario.ts';
import type { TeamMember } from '../src/domain/team.ts';

const scenario: ScenarioProfile = {
  phases: [{ kind: 'wave', duration: 65, tickRate: 30 }],
  target: { hp: 1e9, def: 0, res: 0 },
  formula: DEFAULT_FORMULA,
  rounding: DEFAULT_ROUNDING,
};
const tockaId = 'char_4244_tocka';
const tocka = (s: 1 | 2 | 3, state: OperatorState = 'golden'): TeamMember =>
  ({ slotId: 'tocka', role: 'subject', build: createKitBuild(tockaId, state, s, null) });
const eyja: TeamMember = {
  slotId: 'eyja', role: 'support', build: createKitBuild('char_180_amgoat', 'golden', 3, null),
};
const withRule = (member: TeamMember, trigger: SkillRule['trigger'], value?: number): TeamMember => ({
  ...member,
  build: { ...member.build, skillScheme: { mode: 'auto', rules: [{ skillIndex: 3, trigger, value }] } },
});
const setup = (members: readonly TeamMember[], battle?: BattleSetup): CalculateInput =>
  ({ team: { members }, scenario: { ...scenario, battle }, covenantMode: 'manual' });
const run = (members: readonly TeamMember[], battle?: BattleSetup) =>
  simulateTeamBattle(setup(members, battle)).members;
const near = (actual: number, expected: number) =>
  assert.ok(Math.abs(actual - expected) < 1e-8, `${actual} != ${expected}`);

test('冻河 6 种配装均使用专项模型，面板与 S3 的攻速、倍率和技能循环对账', () => {
  const variants = kitVariants(tockaId);
  assert.equal(variants.length, 6);
  for (const { build, skill, talents } of variants) {
    const member: TeamMember = { ...tocka(build.skillIndex!, build.state), build };
    const result = run([member]).get('tocka')!;
    assert.equal(talents.sp, 2);
    assert.equal(result.panel.atStart.aspd, 100);
    assert.equal(result.panel.atStart.interval, 2.1);
    near(result.main.casts[0]!, skill.spCost - skill.initSp + (build.skillIndex === 3 ? 24 / 30 : 0));
    assert.ok(!result.warnings.some((warning) => warning.includes('粗模')));
    if (build.skillIndex === 3) {
      const first = result.events.find((event) => event.modelId === 'tocka.s3.attack')!;
      const golden = build.state === 'golden';
      assert.equal(result.panel.inSkill!.aspd, golden ? 170 : 160);
      near(result.panel.inSkill!.interval, 2.1 * 100 / (golden ? 170 : 160));
      near(first.amount, result.panel.atStart.atk * (golden ? 1.9 : 1.75));
    }
  }
  const report = calculate(setup([tocka(3)]));
  assert.equal(report.panel!.atStart.atk, 831);
  assert.equal(report.panel!.inSkill!.intervalFrames, 37);
  near(report.metrics.period, 45.8);
  near(report.metrics.steadyDps, (17 * 831 * 1.9 + 12 * 831) / 45.8);
});

test('S1 的标记在施加时装填雪的印痕，非元素受击才消费标记并使下一次施法提前 2 秒', () => {
  const frozen = tocka(1);
  const element = { at: 11, kind: 'hit-by', slotId: 'tocka', target: 0, damageType: 'element' } as const;
  const earlyHit = { ...element, at: 7.2, damageType: 'physical' } as const;
  const base = run([frozen], { events: [earlyHit, element] }).get('tocka')!;
  assert.deepEqual(base.main.casts, [7]);
  const hit = base.events.find((event) => event.modelId === 'tocka.t2.attack')!;
  near(hit.t, 8.4 + 1 / 30);
  assert.equal(hit.amount, 831);
  const ticks = base.events.filter((event) => event.modelId === 'tocka.t2.dot');
  assert.equal(ticks.length, 6);
  for (const [i, tick] of ticks.entries()) {
    near(tick.t, hit.t + i + 1);
    assert.equal(tick.byType.arts, 831 * 0.8);
  }
  const withHit = run([frozen], { events: [element, { ...element, at: 12, damageType: 'physical' }] }).get('tocka')!;
  assert.equal(withHit.main.casts[0], 7);
  near(withHit.main.casts[1]!, 7 + 35 / 30 + 15 - 2);
  assert.equal(describeModel('tocka.t2.dot'), '天赋 · 雪的印痕（持续法伤）');
});

test('强化普攻只溅射 1.5 范围，DoT 快照可在冻河离场后继续结算', () => {
  const result = run([tocka(1)], {
    targetPositions: [{ row: 1, col: 1 }, { row: 2, col: 2 }, { row: 1, col: 3 }],
    events: [{ at: 9.1, kind: 'knockout', slotId: 'tocka' }],
  }).get('tocka')!;
  assert.equal(result.events.filter((event) => event.modelId === 'tocka.t2.attack').length, 2);
  const ticks = result.events.filter((event) => event.modelId === 'tocka.t2.dot');
  assert.equal(ticks.length, 12);
  assert.ok(ticks.every((event) => event.t > 9.1 && event.amount === 831 * 0.8));
});

test('重叠印痕逐份到期，固定法伤保留法穿与目标减抗', () => {
  const original = tocka(1);
  const frozen: TeamMember = { ...original, build: { ...original.build,
    equipment: [{ source: 'slot', itemId: 'gear_电流维式重锤', grade: 1 }],
  } };
  const support = Array.from({ length: 5 }, (_, i) => ({ ...eyja, slotId: `ally-${i}` }));
  const input = setup([frozen, ...support]);
  const result = simulateTeamBattle({
    ...input,
    scenario: { ...input.scenario, target: { hp: 1e9, def: 0, res: 50 } },
    customBuffs: [
      { id: 'sp', kind: 'spPerSecond', value: 12, scope: { mode: 'slots', slotIds: [frozen.slotId] } },
      { id: 'arts', kind: 'damageMult', damageType: 'arts', value: 100, scope: { mode: 'all' } },
      { id: 'shred', kind: 'targetShred', targetStat: 'res', targetMode: 'flat', value: 10, scope: { mode: 'all' } },
    ],
  }).members.get('tocka')!;
  const marks = result.events.filter((event) => event.modelId === 'tocka.t2.attack');
  assert.equal(marks.length, 3);
  const ticks = result.events.filter((event) => event.modelId === 'tocka.t2.dot');
  assert.equal(ticks.length, 10);
  // 第一份走满六跳。第二份到期后，第三份重新等一秒，保留两份施加时间的相位差。
  near(ticks[5]!.t, marks[0]!.t + 6);
  near(ticks[8]!.t, marks[1]!.t + 7);
  for (const event of ticks) near(event.byType.arts, 831 * 1.3 * 0.8 * (1 - (50 - 10) * 0.7 / 100));
});

test('S2 对全场选人，轮询就绪后为手动技能赋予自动开启与 35 攻速', () => {
  const receiver = withRule(eyja, 'manual');
  const frozen = { ...tocka(2), alliesInRange: [] };
  assert.deepEqual(run([receiver]).get('eyja')!.main.casts, []);
  const team = run([frozen, receiver]);
  assert.equal(team.get('tocka')!.main.casts[0], 6);
  near(team.get('tocka')!.main.casts[1]!, 12 + 65 / 30);
  near(team.get('eyja')!.main.casts[0]!, 29.2);
  const panel = team.get('eyja')!.panel.inSkill!;
  assert.equal(panel.aspd, 135);
  const solo = run([frozen]).get('tocka')!;
  assert.deepEqual(solo.main.casts, [6, 29.2, 52.4]);

  const automaticBuild = createKitBuild('char_1045_svash2', 'golden', 1, null);
  const automatic: TeamMember = { ...receiver, build: { ...automaticBuild,
    skillScheme: { mode: 'auto', rules: [{ skillIndex: 1, trigger: 'manual' }] },
  } };
  assert.deepEqual(run([frozen, automatic]).get('eyja')!.main.casts, []);
});

test('S3 按秒回技提前队友施法，消费后双方加攻每整秒降低 6 个百分点', () => {
  const frozen = tocka(3);
  const baseline = run([eyja]).get('eyja')!;
  const team = run([frozen, eyja]);
  const ally = team.get('eyja')!;
  const result = team.get('tocka')!;
  assert.equal(baseline.main.casts[0], 29);
  near(ally.main.casts[0]!, 22.8);
  near(baseline.events.find((event) => event.castIndex === 0)!.t, 29.5);
  near(ally.events.find((event) => event.castIndex === 0)!.t, 23.3);
  near(baseline.events.reduce((sum, event) => sum + event.amount, 0), 63775.77);
  near(ally.events.reduce((sum, event) => sum + event.amount, 0), 72044.61);
  near(result.main.casts[0]!, 15.8);
  const firstBuffed = result.events.find((event) => event.t >= 22.8 && event.modelId === 'tocka.s3.attack')!;
  near(firstBuffed.amount, 831 * 1.9 * 1.9);
  const decayed = result.events.find((event) => event.t >= 23.8 && event.modelId === 'tocka.s3.attack')!;
  near(decayed.amount, 831 * 1.9 * 1.84);
  near(result.panel.inSkill!.atk, 831 * 1.72);
  const marked = result.events.find((event) => event.modelId === 'tocka.t2.attack')!;
  near(marked.amount, 831 * 1.06);
  for (const event of result.events.filter((event) => event.modelId === 'tocka.t2.dot')) {
    near(event.byType.arts, 831 * 1.06 * 0.8);
  }
});

test('S3 命中四个目标，标记转给下一名队友并用新的触发刷新冻河加攻', () => {
  const frozen = tocka(3);
  const second = { ...withRule(eyja, 'time', 26), slotId: 'second' };
  const result = run([frozen, second, eyja], { targetCount: 5 });
  near(result.get('eyja')!.main.casts[0]!, 22.8);
  assert.equal(result.get('second')!.main.casts[0], 26);
  const hits = result.get('tocka')!.events.filter((event) => event.modelId === 'tocka.s3.attack');
  const first = hits.filter((event) => event.t === hits[0]!.t);
  near(first[0]!.t, 15 + 24 / 30 + 2 / 30);
  assert.equal(first.length, 4);
  assert.ok(first.every((event) => event.amount === 831 * 1.9));
  near(hits.find((event) => event.t >= 26)!.amount, 831 * 1.9 * 1.9);
});

test('20 帧相位先量化三技能发射，再按弹速 6 格每秒量化命中', () => {
  const frozen: TeamMember = { ...tocka(3), pos: { row: 0, col: 0 } };
  const input = setup([frozen], { targetPositions: [{ row: 0, col: 2 }] });
  const result = simulateTeamBattle({ ...input, scenario: { ...input.scenario,
    phases: [{ kind: 'boss', duration: 36, tickRate: 20 }],
  } }).members.get('tocka')!;
  const cast = result.main.casts[0]!;
  const hit = result.events.find((event) => event.modelId === 'tocka.s3.attack')!;
  near(cast, 15.8);
  near(hit.t, cast + 0.1 + 0.35);
});

test('队友在范围内击倒敌人可使迅捷跨过 40 层，范围外不计，段内层数不写回输入', () => {
  const frozen = { ...tocka(3), pos: { row: 0, col: 0 } };
  const swift = { id: 'swiftShip', active: true, contributors: 1, stacks: 38 };
  const castTimes = (col: number) => {
    const input = setup([eyja, frozen], { targetPositions: [{ row: 0, col }] });
    const result = simulateTeamBattle({ ...input, covenants: [swift],
      scenario: { ...input.scenario, target: { hp: 1, def: 0, res: 0 },
        phases: [{ kind: 'wave', duration: 105, tickRate: 30 }] },
    });
    assert.equal(result.covenantStacks.swiftShip, 38);
    return result.members.get('eyja')!.main.casts;
  };
  const inside = castTimes(2);
  const outside = castTimes(6);
  near(inside[0]!, outside[0]!);
  near(outside[1]! - inside[1]!, 5.1);
});

test('卫戍击倒特质普通档封顶 16 层、精锐档封顶 32 层', () => {
  const secondCast = (state: OperatorState, count: number) => {
    const frozen = withRule(tocka(3, state), 'manual');
    const support = Array.from({ length: count - 1 }, (_, i) => ({ ...eyja, slotId: `shot-${i}` }));
    const input = setup([eyja, ...support, frozen], { targetCount: count });
    const result = simulateTeamBattle({ ...input,
      scenario: { ...input.scenario, target: { hp: 1, def: 0, res: 0 },
        phases: [{ kind: 'wave', duration: 125, tickRate: 30 }] },
      covenants: [{ id: 'swiftShip', active: true, contributors: 1, stacks: 38 }],
    }).members.get('eyja')!;
    return result.main.casts[1]!;
  };
  for (const state of ['normal', 'golden'] as const) {
    const layers = state === 'normal' ? 16 : 32;
    const afterRecovery = 44 + 80 - 15 * (0.2 + 0.0035 * (38 + layers));
    const capped = secondCast(state, 16);
    near(capped, Math.ceil(afterRecovery * 30) / 30);
    assert.equal(secondCast(state, 20), capped);
    assert.ok(secondCast(state, 15) > capped);
  }
});
