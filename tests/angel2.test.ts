import assert from 'node:assert/strict';
import test from 'node:test';
import { calculate, createKitBuild, DEFAULT_FORMULA, DEFAULT_ROUNDING, kitVariants, store } from '../src/index.ts';
import type { CalculateInput, TeamMember } from '../src/index.ts';
import { getOperatorKit, seasonCovenantIds } from '../src/data/kits.ts';
import { simulateBattle, simulateTeamBattle } from '../src/engine/battle.ts';
import boss from '../src/data/json/angel2-timing.json' with { type: 'json' };
import wave from '../src/data/json/angel2-wave-timing.json' with { type: 'json' };
import { attackFrameRow, type AttackFrameProfile } from '../src/timing/attack-frame-schedule.ts';

test('新约能天使技能组收招不提前清冷却，首领轮和道中均保留连发段数', () => {
  for (const [data, speed, finish] of [[boss, 103, 25], [wave, 125, 31]] as const) {
    for (const form of ['s1', 's3'] as const) {
      const row = attackFrameRow(data as unknown as AttackFrameProfile, form, speed, 130 / speed)!;
      assert.equal(data.forms[form].finishResetTolerance, null);
      assert.deepEqual([row[0], row[1], row[4].length, row[5]], [finish + 2, finish, form === 's1' ? 1 : 5, false]);
    }
  }
});

const id = 'char_1041_angel2';
const member = (skill: 1 | 2 | 3, operatorId = id, slotId = 'angel') => ({
  slotId, role: slotId === 'angel' ? 'subject' : 'support',
  build: { ...createKitBuild(operatorId, 'golden', skill), cultivationTier: 0 },
} satisfies TeamMember);
const scenario: CalculateInput['scenario'] = {
  phases: [{ kind: 'boss', tickRate: 20, duration: 50 }],
  formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING,
  target: { hp: 1e9, def: 350, res: 0 },
};
const input = (members: TeamMember[], over: Partial<CalculateInput['scenario']> = {}): CalculateInput =>
  ({ team: { members }, scenario: { ...scenario, ...over }, bucketSeconds: 0 });
const close = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 1e-7, `${actual} != ${expected}`);
const select = (battle: ReturnType<typeof simulateBattle>, suffix: string) =>
  battle.events.filter(({ modelId }) => modelId === `angel2.${suffix}`);

test('新约能天使使用协防干员外援配装，普精双档与各模组阶段均可计算', () => {
  const kit = getOperatorKit(id)!;
  assert.deepEqual(seasonCovenantIds(id), ['emptyShip']);
  assert.equal(store.getOperator(id)!.name, '新约能天使');
  assert.deepEqual([kit.tier, kit.diyTiers, kit.defaultSkill, kit.defaultModule, kit.moduleStage],
    [6, [5, 6], 3, 'uniequip_002_angel2', 3]);
  const variants = kitVariants(id);
  assert.equal(variants.length, 9);
  for (const { build, stage } of variants) {
    for (const moduleStage of stage ? [1, 2, 3] as const : [0] as const) {
      const report = calculate(input([{ ...member(3), build: { ...build, moduleStage } }]));
      assert.ok(Number.isFinite(report.metrics.steadyDps));
    }
  }
});

test('S3 五连击逐段结算，50 发弹药的轰炸全部计入第一木桩', () => {
  const subject = member(3);
  const one = simulateBattle(input([subject]), subject);
  const many = simulateBattle(input([subject], { battle: { targetCount: 3 } }), subject);
  assert.deepEqual(select(many, 'bomb'), select(one, 'bomb'));
  const shots = select(one, 's3');
  assert.equal(shots.length, 50);
  const first = one.main.casts[0]!;
  assert.deepEqual(shots.slice(0, 5).map(({ t }) => Math.round((t - first) * 20)), [4, 6, 8, 10, 12]);
  const bomb = select(one, 'bomb');
  close(bomb.reduce((n, hit) => n + hit.hitWeight!, 0), 50 * 0.35);
  close(bomb[0]!.t - shots[0]!.t, 0.3);
  const atk = (667 + 65) * (1 + 0.18 + 0.20);
  close(one.panel.inSkill!.atk, atk);
  // 最后一轮第 3、4、5 枚炸弹在关技后落地，仍吃铳弹协约。
  const outsideSkill = 0.235169375 + 0.0540225 + 0.0052521875;
  const bombDamage = (50 * 0.35 - outsideSkill) * (atk * 1.85 - 350)
    + outsideSkill * (732 * 1.18 * 1.85 - 350);
  close(bomb.reduce((n, hit) => n + hit.amount, 0), bombDamage);
  close(shots[0]!.amount, atk * 1.35 - 350);
  close(select(one, 'attack')[0]!.amount, 732 * 1.18 - 350);
  close(calculate(input([subject])).metrics.steadyDps,
    (30 * (732 * 1.18 - 350) + 50 * (atk * 1.35 - 350) + bombDamage) / 50);
});

test('S1 自动开启，每轮 8 发；S2 输入攻速只影响自身', () => {
  const s1 = member(1);
  const burst = simulateBattle(input([s1]), s1);
  const first = select(burst, 's1').filter((hit) => hit.castIndex === 0);
  assert.equal(first.length, 8);
  close(first[0]!.amount, 732 * 1.18 * 2.1 - 350);

  const s2 = member(2);
  const ally = member(1, 'char_180_amgoat', 'ally');
  const withAspd = (aspd: number): TeamMember =>
    ({ ...s2, build: { ...s2.build, params: { angel2_s2_aspd: aspd } } });
  for (const [subject, aspd, expectedRounds] of [[s2, 170, 40], [withAspd(0), 100, 35],
    [withAspd(82.5), 182.5, 40]] as const) {
    const result = simulateBattle(input([subject]), subject);
    assert.equal(select(result, 's2').filter((hit) => hit.castIndex === 0).length, expectedRounds);
    assert.equal(result.panel.inSkill!.aspd, aspd);
    close(result.panel.inSkill!.interval, 0.6 * 100 / aspd);
    close(select(result, 's2')[0]!.amount, 732 * 1.18 * 2.7 - 350);
  }

  const withSteal = simulateTeamBattle(input([withAspd(70), ally]));
  const withoutSteal = simulateTeamBattle(input([withAspd(0), ally]));
  assert.deepEqual(withSteal.members.get('ally')!.events, withoutSteal.members.get('ally')!.events);
});

test('队友耗弹触发火力电台，铳弹协约只加成弹药技能并对拉特兰翻倍', () => {
  const angel = member(3);
  const inactive: TeamMember = { ...angel, build: { ...angel.build,
    skillScheme: { ...angel.build.skillScheme, rules: [{ skillIndex: 3, trigger: 'manual' }] } } };
  const wisdel = member(3, 'char_1035_wisdel', 'wisdel');
  const lemuen = member(1, 'char_4193_lemuen', 'lemuen');
  const control = member(1, 'char_180_amgoat', 'control');
  const baseline = simulateTeamBattle(input([wisdel, lemuen, control])).members;
  const paired = simulateTeamBattle(input([inactive, wisdel, lemuen, control])).members;
  const modifier = (slot: string) =>
    paired.get(slot)!.panel.atStart.modifiers.find(({ src }) => src === 'talent:angel2.ammo-pact')?.v;
  assert.equal(modifier('wisdel'), 9);
  assert.equal(modifier('lemuen'), 18);
  assert.equal(modifier('control'), undefined);
  close(paired.get('control')!.panel.atStart.atk, baseline.get('control')!.panel.atStart.atk);
  const procs = paired.get('angel')!.events.filter(({ modelId }) => modelId === 'angel2.bomb');
  const ammoSpent = paired.get('wisdel')!.events.filter(({ modelId }) => modelId === 'wisdel.s3').length +
    paired.get('lemuen')!.events.filter(({ modelId }) => modelId === 'lemuen.s1').length;
  assert.ok(ammoSpent > 0);
  close(procs.reduce((n, hit) => n + hit.hitWeight!, 0), ammoSpent * 0.35);
});
