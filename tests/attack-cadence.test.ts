import assert from 'node:assert/strict';
import test from 'node:test';
import { lookupAttackCadence } from '../src/data/attack-cadence.ts';
import { simulateTeamBattle } from '../src/engine/battle.ts';
import { createKitBuild, DEFAULT_FORMULA, DEFAULT_ROUNDING } from '../src/index.ts';
import type { BattleSetup } from '../src/index.ts';

function run(operatorId: string, skill: 1 | 2 | 3, aspd: number, tickRate: 20 | 30 = 20, battle?: BattleSetup) {
  return simulateTeamBattle({
    team: { members: [{ slotId: 'subject', role: 'subject',
      build: { ...createKitBuild(operatorId, 'golden', skill, null), ownCultivation: 'none' } }] },
    covenantMode: 'manual',
    customBuffs: [{ id: 'aspd', kind: 'aspd', value: aspd - 100, scope: { mode: 'all' } }],
    scenario: {
      target: { hp: 1e9, def: 0, res: 0 },
      phases: [{ kind: tickRate === 20 ? 'boss' : 'wave', tickRate, duration: 55 }],
      formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING, battle,
    },
  }).members.get('subject')!;
}

function assertSkillCadence(result: ReturnType<typeof run>, tickRate: number, expected: number, segments = 1) {
  const frames = result.events.filter(({ castIndex, primaryAttack }) => castIndex === 0 && primaryAttack)
    .filter((_, index) => index % segments === 0)
    .slice(0, 5).map(({ t }) => Math.round(t * tickRate));
  assert.equal(frames.length, 5);
  assert.deepEqual(frames.slice(1).map((frame, i) => frame - frames[i]!), Array(4).fill(expected));
}

test('逻各斯普攻与 S3 均查各自的表，满速 7 帧用于面板和伤害时间线', () => {
  for (const [aspd, expected] of [[100, 32], [581, 6], [600, 7]] as const) {
    const result = run('char_4133_logos', 3, aspd);
    assert.equal(result.panel.atStart.intervalSource, 'table');
    assert.equal(result.panel.atStart.intervalFrames, expected);
    const normal = result.events.filter(({ t, primaryAttack }) => primaryAttack && t < result.main.casts[0]!)
      .slice(0, 5).map(({ t }) => Math.round(t * 20));
    assert.equal(normal.length, 5);
    assert.deepEqual(normal.slice(1).map((frame, i) => frame - normal[i]!), Array(4).fill(expected));
    assert.equal(result.panel.inSkill?.intervalSource, 'table');
    assert.equal(result.panel.inSkill?.intervalFrames, expected);
    assertSkillCadence(result, 20, expected);
  }
});

test('仇白的远程和近战普攻共用经过对照的攻速表', () => {
  for (const [aspd, interval] of [[100, 26], [600, 6]] as const) {
    const ranged = run('char_4082_qiubai', 3, aspd);
    const melee = run('char_4082_qiubai', 3, aspd, 20, {
      events: [{ at: 0, slotId: 'subject', kind: 'block', targets: [0] }],
    });
    const attacks = (result: ReturnType<typeof run>) => result.events
      .filter(({ modelId }) => modelId === 'qiubai.attack').slice(0, 5);
    assert.ok(attacks(melee)[0]!.amount > attacks(ranged)[0]!.amount);
    for (const result of [ranged, melee]) {
      assert.equal(result.panel.atStart.intervalSource, 'table');
      assert.equal(result.panel.atStart.intervalFrames, interval);
      assert.deepEqual(attacks(result).map(({ t }) => Math.round(t * 20)),
        Array.from({ length: 5 }, (_, index) => index * interval));
    }
  }
});

test('技能按各自形态和基础间隔匹配帧表', () => {
  for (const [id, slot, frames, segments, startSource] of [
    ['char_1045_svash2', 3, 4, 1, 'table'],
    ['char_4037_demetr', 2, 3, 1, 'table'],
    ['char_4064_mlynar', 2, 5, 2, 'formula'],
    ['char_129_bluep', 2, 5, 1, 'table'],
  ] as const) {
    const result = run(id, slot, 600);
    assert.equal(result.panel.atStart.intervalSource, startSource);
    assert.equal(result.panel.inSkill?.intervalSource, 'table');
    assertSkillCadence(result, 20, frames, segments);
  }
});

test('凛御银灰、冻河、维什戴尔和丰川祥子普攻命中各自的帧表', () => {
  for (const [id, frames] of [
    ['char_1045_svash2', 4], ['char_4244_tocka', 7], ['char_1035_wisdel', 7], ['char_4182_oblvns', 6],
  ] as const) {
    const { panel } = run(id, 1, 600);
    assert.equal(panel.atStart.intervalSource, 'table', id);
    assert.equal(panel.atStart.intervalFrames, frames, id);
  }
});

test('艾雅法拉 S3 在 400–428 攻速为 4 帧，429 起回到 3 帧', () => {
  for (const [aspd, frames] of [[100, 10], [399, 3], [400, 4], [428, 4], [429, 3], [600, 3]] as const) {
    const result = run('char_180_amgoat', 3, aspd);
    assert.equal(result.panel.atStart.intervalSource, 'table');
    assert.equal(result.panel.inSkill?.intervalSource, 'table');
    assert.equal(result.panel.inSkill?.intervalFrames, frames);
    assertSkillCadence(result, 20, frames);
  }
});

test('帧率不匹配时使用理论间隔，表内小数攻速精确查表', () => {
  const mismatch = run('char_4133_logos', 3, 600, 30);
  assert.equal(mismatch.panel.inSkill?.intervalSource, 'formula');
  assertSkillCadence(mismatch, 30, 8);
  for (const [aspd, expected] of [[99, 34], [581.5, 6]] as const) {
    const result = run('char_4133_logos', 3, aspd, 20);
    assert.equal(result.panel.inSkill?.intervalSource, 'table', String(aspd));
    assert.equal(result.panel.inSkill?.intervalFrames, expected, String(aspd));
    assertSkillCadence(result, 20, expected);
  }
});

test('超出表范围的攻速按客户端夹取查表', () => {
  const base = 1.6;
  assert.equal(lookupAttackCadence('char_4133_logos', 3, 20, 19.9, base * 100 / 20), 161);
  assert.equal(lookupAttackCadence('char_4133_logos', 3, 20, 600.5, base * 100 / 600), 7);
  // An interval that belongs to the unclamped ASPD is not a table hit.
  assert.equal(lookupAttackCadence('char_4133_logos', 3, 20, 600.5, base * 100 / 600.5), undefined);
});

test('FP.FromFloat 基础值：烛煌 S3 与 Mon3tr S3 的 .5 端点', () => {
  const blaze = 1.6 - 1.3;
  assert.equal(lookupAttackCadence('char_1040_blaze2', 3, 20, 48, blaze * 100 / 48), 13);
  assert.equal(lookupAttackCadence('char_1040_blaze2', 3, 20, 240, blaze * 100 / 240), 3);
  const monstr = 2.85 - 1.5;
  assert.equal(lookupAttackCadence('char_4179_monstr', 3, 20, 200, monstr * 100 / 200), 15);
});

test('莫菲丝的完整时序表继续用于普攻和 S3', () => {
  const result = run('char_4152_morphs', 3, 600);
  assert.equal(result.panel.atStart.intervalSource, 'profile');
  assert.equal(result.panel.inSkill?.intervalSource, 'profile');
  assertSkillCadence(result, 20, 7);
});

test('塔露拉 S3 引导簇火时和圣聆初雪常态均无常规攻击间隔', () => {
  const talulah = run('char_4247_oxi', 3, 600);
  const channel = talulah.main.windows[0]!;
  assert.equal(talulah.panel.atStart.intervalSource, 'table');
  assert.ok(talulah.panel.atStart.intervalFrames);
  assert.equal(talulah.panel.inSkill?.intervalFrames, null);
  assert.ok(talulah.events.some(({ modelId, castIndex }) => modelId === 'oxi.s3.heatwave' && castIndex === 0));
  assert.ok(talulah.events.every(({ modelId, t }) => modelId !== 'oxi.attack' || t < channel.start || t >= channel.end));

  const enya = run('char_1046_sbell2', 2, 600);
  assert.equal(enya.panel.atStart.intervalFrames, null);
  assert.ok(enya.panel.inSkill?.intervalFrames);
  const firstCast = enya.main.casts[0]!;
  assert.ok(enya.events.every(({ primaryAttack, t }) => !primaryAttack || t >= firstCast));
  assert.ok(enya.events.some(({ primaryAttack, castIndex }) => primaryAttack && castIndex === 0));
});
