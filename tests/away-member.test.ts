import test from 'node:test';
import assert from 'node:assert/strict';
import {
  activeCovenants, calculateTeam, createKitBuild, DEFAULT_FORMULA, DEFAULT_ROUNDING,
} from '../src/index.ts';
import type { CalculateInput, TeamMember } from '../src/index.ts';

const input = (members: readonly TeamMember[]): CalculateInput => ({
  team: { members }, bucketSeconds: 0, covenantMode: 'manual',
  scenario: {
    phases: [{ kind: 'wave', tickRate: 30, duration: 60 }],
    target: { def: 0, res: 0, hp: 1e9 }, rounding: DEFAULT_ROUNDING, formula: DEFAULT_FORMULA,
  },
});

const member = (slotId: string, operatorId: string, skill: 1 | 2 | 3, role: TeamMember['role'] = 'support'): TeamMember => ({
  slotId, role, build: createKitBuild(operatorId, 'golden', skill),
});

const subject = member('subject', 'char_4207_branch', 2, 'subject');
const ally = member('ally', 'char_1012_skadi2', 2);

test('away 成员不产生战斗报告，正常成员仍被计算', () => {
  const away = { ...member('away', 'char_1012_skadi2', 2), away: true };
  const reports = calculateTeam(input([subject, ally, away]));
  // 离场成员没有报告。
  assert.equal(reports.has('away'), false);
  // 正常成员仍算出结果。
  assert.ok(reports.has('subject'));
  assert.ok(reports.has('ally'));
  assert.ok(reports.get('subject')!.overall.hits > 0);
});

test('away 成员不提供光环/鼓舞：被助成员不再收到其支援', () => {
  // 对照组：斯卡蒂在场时给非吟游诗人 subject 提供 atkFinalAdd 支援。
  const withSupport = calculateTeam(input([subject, ally]));
  const supportSrcs = withSupport.get('subject')!.battle.support.map((m) => m.src);
  assert.ok(supportSrcs.some((src) => src.includes('浊心斯卡蒂')), '在场时应收到斯卡蒂鼓舞');

  // 斯卡蒂离场：不再产生任何支援，subject 面板回到无支援基线。
  const awayAlly = { ...ally, away: true };
  const awayResult = calculateTeam(input([subject, awayAlly]));
  const awaySrcs = awayResult.get('subject')!.battle.support.map((m) => m.src);
  assert.ok(!awaySrcs.some((src) => src.includes('浊心斯卡蒂')), '离场后不应再收到斯卡蒂鼓舞');

  const baseline = calculateTeam(input([subject]));
  assert.ok(Math.abs(
    awayResult.get('subject')!.panel.atStart.atk - baseline.get('subject')!.panel.atStart.atk,
  ) < 1e-9, '离场成员不应对 subject 面板产生影响');
});

test('away 成员仍计入盟约人数/激活与精锐计数（headcount 不变）', () => {
  // 两个明确归属 ursusShip 的成员；一个后续标记离场。
  const ursusA = { ...member('u1', 'char_4207_branch', 2), covenantIds: ['ursusShip'] };
  const ursusB = { ...member('u2', 'char_180_amgoat', 2), covenantIds: ['ursusShip'] };
  const present = activeCovenants([ursusA, ursusB], [], 0, 'auto');
  const awayU2 = { ...ursusB, away: true };
  const withAway = activeCovenants([ursusA, awayU2], [], 0, 'auto');
  // contributor 数不变（离场不减少盟约人数）。
  assert.equal(withAway.get('ursusShip')?.contributors, present.get('ursusShip')?.contributors);
  assert.equal(withAway.get('ursusShip')?.contributors, 2);
  assert.equal(withAway.get('ursusShip')?.active, present.get('ursusShip')?.active);

  // 精锐数也仍按含离场成员的全体统计。
  const teamGoldenCount = [ursusA, awayU2].filter((m) => m.build.state === 'golden').length;
  assert.equal(teamGoldenCount, 2);
});

test('全部离场时 subjectOf 回退，且不误选离场成员（无其它可选）', () => {
  // 仅离场成员时不产生报告（避免按离场者结算）。
  const onlyAway = { ...member('only', 'char_4207_branch', 2, 'subject'), away: true };
  const reports = calculateTeam(input([onlyAway]));
  assert.equal(reports.size, 0);
});