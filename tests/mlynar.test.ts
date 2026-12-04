import assert from 'node:assert/strict';
import { test } from 'node:test';
import { simulateTeamBattle } from '../src/engine/battle.ts';
import type { CalculateInput } from '../src/engine/evaluate.ts';
import type { OperatorState } from '../src/domain/build.ts';
import type { BattleSetup, ScenarioProfile } from '../src/domain/scenario.ts';
import type { TeamMember } from '../src/domain/team.ts';
import { calculate, calculateTeam, createKitBuild, DEFAULT_FORMULA, DEFAULT_ROUNDING, kitVariants, roundHalfToEven } from '../src/index.ts';

const id = 'char_4064_mlynar';
const stageModule = 'uniequip_002_mlynar';
const scenario: ScenarioProfile = {
  phases: [{ kind: 'wave', duration: 140, tickRate: 30 }],
  target: { hp: Infinity, def: 0, res: 0 },
  rounding: DEFAULT_ROUNDING,
  formula: DEFAULT_FORMULA,
};
const member = (
  s: 1 | 2 | 3, state: OperatorState = 'golden', stage: 0 | 1 | 2 | 3 = 0, rate = 0,
): TeamMember => ({
  slotId: 'mlynar', role: 'subject',
  build: { ...createKitBuild(id, state, s, stage ? stageModule : null), moduleStage: stage,
    params: { reflectsPerSecond: rate } },
});
const inputs = (members: readonly TeamMember[], battle?: BattleSetup): CalculateInput =>
  ({ team: { members }, scenario: { ...scenario, battle }, covenantMode: 'manual' });
const run = (input: CalculateInput) => simulateTeamBattle(input).members.get('mlynar')!;
const near = (actual: number, expected: number) =>
  assert.ok(Math.abs(actual - expected) < 1e-8, `${actual} != ${expected}`);
const ally = (operatorId: string, slotId: string, skill: 1 | 2 | 3): TeamMember => ({
  slotId, role: 'support', build: createKitBuild(operatorId, 'golden', skill, null),
});

test('玛恩纳三技能 × 三种常用配装均走专项模型，开技前不攻击', () => {
  const variants = kitVariants(id);
  assert.equal(variants.length, 9);
  for (const { build, index, skill, stage } of variants) {
    const result = run(inputs([{ ...member(index), build }]));
    near(result.main.casts[0]!, skill.spCost - skill.initSp + 10 / 30);
    assert.equal(result.panel.atStart.aspd, stage ? 105 : 100);
    assert.ok(result.events.length);
    assert.ok(result.events.every((event) => event.t >= result.main.casts[0]!));
    assert.ok(!result.warnings.some((warning) => warning.includes('粗模')));
  }
});

test('S1 防御和伤害独立，模组各档与游侠的近身计数按具体数值结算', () => {
  const measured = [
    [0, 371, 1.1, 1.15, 100], [1, 391, 1.1, 1.15, 105],
    [2, 400, 1.15, 1.2, 106], [3, 409, 1.2, 1.25, 107],
  ] as const;
  for (const [stage, base, ordinary, crowded, speed] of measured) {
    const model = { ...member(1, 'golden', stage), pos: { row: 0, col: 0 } };
    const single = run(inputs([model]));
    const ranged = run(inputs([model], { targetPositions: [
      { row: 0, col: 1 }, { row: -1, col: -1 }, { row: 1, col: -1 }, { row: 9, col: 9 },
    ] }));
    const atk = base * (stage > 0 ? 2.75 : 1.75);
    near(single.panel.atStart.atk, base * (stage > 0 ? 2 : 1));
    near(single.panel.inSkill!.interval, 1.2 * 100 / speed);
    near(single.panel.inSkill!.def, single.panel.atStart.def * 1.4);
    near(single.events[0]!.amount, atk * 1.7 * ordinary);
    near(ranged.events[0]!.amount, atk * 1.7 * crowded);
  }
});

test('S2 的两段使用单独动画事件，击倒保留蓄力，空打会清零后重新蓄力', () => {
  const model = member(2, 'golden', 1);
  const durable = run(inputs([model]));
  const cast = durable.main.casts[0]!;
  near(durable.panel.inSkill!.interval, 1.5 / 1.05);
  near(durable.events[0]!.t - cast, 8 / 30);
  near(durable.events[1]!.t - cast, 16 / 30);
  for (const event of durable.events.slice(0, 2)) near(event.amount, 391 * 3 * 1.6 * 1.1);
  const input = inputs([model], { targetCount: 20 });
  const kills = run({ ...input, scenario: { ...input.scenario, target: { hp: 1, def: 0, res: 0 } } });
  const second = kills.events.find((event) => event.castIndex === 1)!;
  near(second.amount, 391 * 3 * 1.6 * 1.15);
  near(durable.events.find((event) => event.castIndex === 1)!.amount, 391 * 2.5 * 1.6 * 1.1);
});

test('反伤频率按事件推进，实时蓄力作用于预计算真伤', () => {
  const model = member(1, 'golden', 0, 0.5);
  const input = inputs([model]);
  const first = run({ ...input, scenario: { ...input.scenario,
    phases: [{ kind: 'wave', duration: 11, tickRate: 30 }], target: { hp: Infinity, def: 1000, res: 80 },
  }, customBuffs: [{ id: 'double', kind: 'damageMult', value: 100, scope: { mode: 'all' } }] });
  assert.deepEqual(first.events.map((event) => event.t), [2, 4, 6, 8, 10]);
  for (const [i, event] of first.events.entries()) {
    assert.equal(event.modelId, 'mlynar.reflect');
    near(event.byType.true, 371 * (1 + (i + 1) * 0.1) * 0.15);
  }
  assert.ok(run(inputs([member(1)])).events.every((event) => event.modelId !== 'mlynar.reflect'));
});

test('原生卡西米尔成员受击时反伤，精确事件取代频率；借用盟约不改变阵营', () => {
  const model = member(1, 'golden', 0, 2);
  const real = ally('char_237_gravel', 'native', 1);
  const hidden = ally('char_4098_vvana', 'hidden', 3);
  const borrowed = { ...ally('char_180_amgoat', 'borrowed', 3), covenantIds: ['kazimierzShip'] };
  const input = inputs([model, borrowed, real, hidden], { events: [
    { at: 1, kind: 'hit-by', slotId: 'borrowed', target: 0 },
    { at: 2, kind: 'hit-by', slotId: 'native', target: 0 },
    { at: 3, kind: 'hit-by', slotId: 'hidden', target: 0 },
    { at: 4, kind: 'hit-by', slotId: 'mlynar', target: 0 },
    { at: 5, kind: 'knockout', slotId: 'mlynar' },
    { at: 6, kind: 'hit-by', slotId: 'native', target: 0 },
  ] });
  const hits = run(input).events.filter((event) => event.modelId === 'mlynar.reflect');
  assert.deepEqual(hits.map((event) => event.t), [2, 3, 4]);
  near(hits[0]!.amount, 371 * 1.1 * 0.15);
  near(hits[1]!.amount, 371 * 1.15 * 0.15);
  near(hits[2]!.amount, 371 * 1.2 * 0.15);
});

test('S3 逐轮分开统计自身和原生卡西米尔队友触发的真伤', () => {
  const model = member(3, 'golden', 1);
  const vivianas = Array.from({ length: 6 }, (_, i) => ally('char_4098_vvana', `native-${i}`, 3));
  const borrowed = { ...ally('char_180_amgoat', 'borrowed', 3), covenantIds: ['kazimierzShip'] };
  const input = inputs([model, borrowed, ...vivianas], { events: [
    { at: 30, kind: 'hit-by', slotId: 'mlynar', target: 0 },
  ] });
  const result = simulateTeamBattle(input).members;
  const self = result.get('mlynar')!;
  const physical = self.events.filter((event) => event.modelId === 'mlynar.s3.attack');
  const ownBonus = self.events.filter((event) => event.modelId === 'mlynar.s3.additional');
  const allyBonus = self.events.filter((event) => event.modelId === 'mlynar.s3.additional.ally');
  const trait = self.events.find((event) => event.modelId === 'mlynar.reflect')!;
  assert.equal(trait.t, 30);
  near(trait.amount, 1955 * 0.15);
  assert.deepEqual(ownBonus.map((event) => event.t).sort((a, b) => a - b),
    [...physical.map((event) => event.t), trait.t].sort((a, b) => a - b));
  near(ownBonus[0]!.amount, 1955 * 0.11);
  near(allyBonus[0]!.amount, 1955 * 0.11);
  near(physical[0]!.amount, 1955 * 1.5 * 1.1);

  const report = calculateTeam({ ...input, includeSkillRounds: true }).get(model.slotId)!;
  const [first, second] = report.skillRounds!;
  for (const round of [first!, second!]) {
    const inRound = (event: { t: number }) => round.start <= event.t && event.t < round.end;
    const nativeHits = vivianas.flatMap(({ slotId }) => result.get(slotId)!.events.filter(inRound).map((event) => event.t));
    assert.ok(nativeHits.length > 0);
    assert.deepEqual(allyBonus.filter(inRound).map((event) => event.t), nativeHits.sort((a, b) => a - b));
    assert.equal(round.byModel.find((row) => row.modelId === 'mlynar.s3.additional.ally')!.hits, nativeHits.length);
    assert.equal(round.byModel.find((row) => row.modelId === 'mlynar.s3.additional')!.hits, ownBonus.filter(inRound).length);
  }
});

test('S3 同一剑五个目标共用旧加成，击倒后下一剑扣 50 个加攻百分点', () => {
  const input = inputs([member(3, 'golden', 1)], { targetCount: 6 });
  for (const hp of [1000, 100]) {
    const result = run({ ...input, scenario: { ...input.scenario, target: { hp, def: 0, res: 0 } } });
    const hits = result.events.filter((event) => event.modelId === 'mlynar.s3.attack');
    assert.equal(hits.length, 6);
    for (const hit of hits.slice(0, 5)) near(hit.amount, 391 * 5 * 1.15 * 1.5);
    near(hits[5]!.amount, 391 * 4.5 * 1.1 * 1.5);
  }
});

test('部署卫戍特质取整并限时，单靶精锐无模组理论周期 DPS 与手算一致', () => {
  const model = member(3);
  const input = inputs([model]);
  const result = calculate(input);
  const cycle = 26 + 45 + 10 / 30;
  near(result.metrics.period, cycle);
  // 240 秒参考战斗有三个完整开技周期，首轮蓄 25 层，随后每次蓄满 40 层。
  const meanAtk = 371 * (3.5 + 2 * 5) / 3;
  near(result.metrics.cycleDps, 22 * meanAtk * (1.5 * 1.1 + 0.11) / cycle);
  const deployment = run({ ...inputs([member(3, 'golden', 0, 1)]),
    covenants: [{ id: 'kazimierzShip', active: true, contributors: 1, stacks: 17 }],
  });
  near(deployment.panel.atStart.atk, (371 + 60) * 1.2);
  near(deployment.panel.atStart.maxHp, roundHalfToEven(deployment.panel.frame.maxHp! * 1.1) + 300);
  const ticks = deployment.events.filter((event) => event.modelId === 'mlynar.reflect');
  near(ticks.find((event) => event.t === 99)!.amount - ticks.find((event) => event.t === 100)!.amount,
    60 * 5.2 * 0.15);
});

test('卫戍特质按卡西米尔层数结算，不要求盟约已激活', () => {
  const input = (stacks: number) => ({
    ...inputs([member(3, 'golden', 0, 1)]),
    covenants: [{ id: 'kazimierzShip', active: false, contributors: 0, stacks }],
  });
  const withGarrison = run(input(17));
  const without = run(input(0));
  near(withGarrison.panel.atStart.atk - without.panel.atStart.atk, 60); // floor(17/5)=3 × 20
  near(withGarrison.panel.atStart.maxHp - without.panel.atStart.maxHp, 300); // 3 × 100
});
