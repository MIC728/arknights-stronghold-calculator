import test from 'node:test';
import assert from 'node:assert/strict';
import { calculate, createKitBuild, DEFAULT_FORMULA, DEFAULT_ROUNDING, getOperatorKit, store } from '../src/index.ts';
import type { CalculateInput, ScenarioProfile, TeamMember } from '../src/index.ts';
import { simulateBattle } from '../src/engine/battle.ts';

const scenario: ScenarioProfile = {
  phases: [{ kind: 'wave', duration: 50, tickRate: 30 }],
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

test('折桠按等阶默认面板进 calculate，技能加攻只在持续窗口内生效', () => {
  const id = 'char_4207_branch';
  const { subject, input } = setup(id, 2);
  assert.equal(subject.build.elite, 1);
  assert.equal(subject.build.level, 55);
  assert.equal(createKitBuild(id, 'golden').level, 50);
  const frame = store.getStatFrameLoosely(id, 1, 55)!;
  const report = calculate(input);
  assert.equal(report.panel?.frame.atk, frame.atk);
  assert.deepEqual(report.battle?.skillWindows, [{ start: 24, end: 39 }]);
  assert.equal(report.panel?.inSkill?.atk, frame.atk * 2);
  assert.ok(report.byModel.some(({ modelId }) => modelId === 'attack.normal'));
  assert.ok(report.byModel.some(({ modelId }) => modelId.includes('.s2.')));
});

test('深靛的技能间隔与单次倍率进入逐帧命中', () => {
  const { subject, input } = setup('char_469_indigo', 1);
  const { events } = simulateBattle(input, subject);
  const frame = store.getStatFrameLoosely(subject.build.operatorId, 1, 55)!;
  const normal = events.find(({ castIndex }) => castIndex === undefined)!;
  const skill = events.filter(({ castIndex }) => castIndex === 0);
  assert.equal(normal.byType.arts, normal.amount);
  assert.equal(normal.amount, frame.atk);
  assert.deepEqual(skill.map(({ t, amount }) => [t, amount]), [[18, frame.atk * 0.35], [20.2, frame.atk * 0.35]]);
});

test('雪猎普攻吃特性 120%，强力击强化下一击并触发天赋裂云兽；W 的地雷仍待建模', () => {
  const snow = setup('char_4211_snhunt', 1);
  const { events, main } = simulateBattle(snow.input, snow.subject);
  const normal = events.find(({ castIndex }) => castIndex === undefined)!;
  const procs = events.filter(({ castIndex }) => castIndex === 0);
  const s1 = procs.find(({ modelId }) => modelId === 'snhunt.s1')!;
  const talent = procs.find(({ modelId }) => modelId === 'talent:snhunt')!;
  assert.equal(normal.modelId, 'attack.normal');
  // 特性「攻击力提升至 120%」：普攻倍率 1.2。
  assert.equal(normal.amount, store.getStatFrameLoosely('char_4211_snhunt', 1, 60)!.atk * 1.2);
  // S1 强化下一击至 185%（R4，替换特性的 120%），同时放裂云兽：卡面白值 × 150%（E1 天赋）。
  assert.equal(s1.t, main.casts[0]);
  assert.equal(talent.t, main.casts[0]);
  assert.ok(Math.abs(s1.amount - normal.amount * (1.85 / 1.2)) < 1e-6);
  assert.ok(Math.abs(talent.amount - normal.amount * (1.5 / 1.2)) < 1e-6);
  const mine = setup('char_113_cqbw', 2);
  const report = calculate(mine.input);
  assert.deepEqual(report.battle?.skillCasts, []);
  assert.ok(report.warnings.some((warning) => warning.includes('所选技能待建模')));
  assert.ok(report.byModel.every(({ modelId }) => modelId === 'attack.normal'));
});

test('粗模能读取医疗技能但治疗普攻不会打木桩', () => {
  const medic = setup('char_4114_harold', 2);
  const report = calculate(medic.input);
  assert.equal(report.metrics.battleDamage, 0);
  assert.ok(report.battle?.skillCasts.length);
  assert.equal(report.panel?.inSkill?.aspd, 155);
  assert.equal(getOperatorKit('char_4133_logos')?.basicAttack, undefined);
});
