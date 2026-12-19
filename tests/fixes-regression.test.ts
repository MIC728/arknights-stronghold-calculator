import assert from 'node:assert/strict';
import test from 'node:test';
import { calculateTeamWithPeaks } from '../src/engine/evaluate.ts';
import { simulateTeamBattle } from '../src/engine/battle.ts';
import { createKitBuild, DEFAULT_FORMULA, DEFAULT_ROUNDING } from '../src/index.ts';

const BLAZE2 = 'char_1040_blaze2';
const DEMETR = 'char_4037_demetr';
const WHITW2 = 'char_1038_whitw2';

test('#5 技能结束同帧的末发归入技能期而非尾伤（烛煌 S3 第 21 发）', () => {
  const { reports } = calculateTeamWithPeaks({
    team: {
      members: [{
        slotId: 'blaze2',
        role: 'subject',
        build: createKitBuild(BLAZE2, 'golden', 3, null),
      }],
    },
    scenario: {
      target: { hp: Infinity, def: 0, res: 0 },
      phases: [{ kind: 'boss', duration: 60, tickRate: 20 }],
      formula: DEFAULT_FORMULA,
      rounding: DEFAULT_ROUNDING,
    },
    includeSkillRounds: true,
  }, [1]);

  const report = reports.get('blaze2')!;
  const round = report.skillRounds![0]!;
  const hits = round.byModel.reduce((sum, row) => sum + row.hits, 0);
  assert.equal(hits, 21, `期望烛煌 S3 首轮计入全部 21 发，实际 ${hits}`);
  assert.equal(round.tailDamage, 0, '同帧末发不应被归为尾伤');
});

test('#6a 贝洛内 S1 第一段击杀标 partial + endedByClear；第二段击杀标 complete', () => {
  // 先用无限血量测出 S1 两段各自伤害，构造精确的第一段击杀与第二段击杀血量。
  const preview = calculateTeamWithPeaks({
    team: {
      members: [{
        slotId: 'd',
        role: 'subject',
        build: createKitBuild(DEMETR, 'golden', 1, null),
      }],
    },
    scenario: {
      target: { hp: Infinity, def: 0, res: 0 },
      phases: [{ kind: 'boss', duration: 15, tickRate: 20 }],
      formula: DEFAULT_FORMULA,
      rounding: DEFAULT_ROUNDING,
    },
    includeSkillRounds: true,
  }, []);

  const preRound = preview.reports.get('d')!.skillRounds![0]!;
  assert.equal(preRound.kind, 'complete');
  const firstCastHits = simulateTeamBattle({
    team: { members: [{ slotId: 'd', role: 'subject', build: createKitBuild(DEMETR, 'golden', 1, null) }] },
    scenario: {
      target: { hp: Infinity, def: 0, res: 0 },
      phases: [{ kind: 'boss', duration: 15, tickRate: 20 }],
      formula: DEFAULT_FORMULA,
      rounding: DEFAULT_ROUNDING,
    },
  }).members.get('d')!.events;
  const s1Hits = firstCastHits.filter((e) => e.castIndex === 0);
  const preDamage = firstCastHits.filter((e) => e.t < s1Hits[0]!.t).reduce((s, e) => s + e.amount, 0);
  assert.equal(s1Hits.length, 2);

  // 用例 1：刚好在 S1 第一段击杀（第二段未打出）
  const killOnHit1 = calculateTeamWithPeaks({
    team: { members: [{ slotId: 'd', role: 'subject', build: createKitBuild(DEMETR, 'golden', 1, null) }] },
    scenario: {
      target: { hp: preDamage + s1Hits[0]!.amount * 0.5, def: 0, res: 0 },
      phases: [{ kind: 'boss', duration: 15, tickRate: 20 }],
      formula: DEFAULT_FORMULA,
      rounding: DEFAULT_ROUNDING,
    },
    includeSkillRounds: true,
  }, []).reports.get('d')!;
  const obs1 = killOnHit1.observedSkillRounds![0]!;
  assert.equal(obs1.kind, 'partial');
  assert.equal(obs1.endedByClear, true);

  // 用例 2：第一段打完未死，第二段击杀
  const killOnHit2 = calculateTeamWithPeaks({
    team: { members: [{ slotId: 'd', role: 'subject', build: createKitBuild(DEMETR, 'golden', 1, null) }] },
    scenario: {
      target: { hp: preDamage + s1Hits[0]!.amount + s1Hits[1]!.amount * 0.5, def: 0, res: 0 },
      phases: [{ kind: 'boss', duration: 15, tickRate: 20 }],
      formula: DEFAULT_FORMULA,
      rounding: DEFAULT_ROUNDING,
    },
    includeSkillRounds: true,
  }, []).reports.get('d')!;
  const obs2 = killOnHit2.observedSkillRounds![0]!;
  assert.equal(obs2.kind, 'complete');
});

test('#6b 贝洛内 S3 报告包含「按期望伤害估算」口径提示', () => {
  const { reports } = calculateTeamWithPeaks({
    team: { members: [{ slotId: 'd', role: 'subject', build: createKitBuild(DEMETR, 'golden', 3, null) }] },
    scenario: {
      target: { hp: 100_000, def: 0, res: 0 },
      phases: [{ kind: 'boss', duration: 30, tickRate: 20 }],
      formula: DEFAULT_FORMULA,
      rounding: DEFAULT_ROUNDING,
    },
  }, []);
  const warnings = reports.get('d')!.warnings;
  assert.ok(warnings.some((w) => w.includes('按期望伤害估算')), `缺少期望伤害估算提示: ${warnings.join(' | ')}`);
});

test('#4 calculateTeamWithPeaks 为每个成员输出逐帧精确单人峰值 peaks', () => {
  const { reports, peaks } = calculateTeamWithPeaks({
    team: { members: [{ slotId: 'b', role: 'subject', build: createKitBuild(BLAZE2, 'golden', 3, null) }] },
    scenario: {
      target: { hp: Infinity, def: 0, res: 0 },
      phases: [{ kind: 'boss', duration: 30, tickRate: 20 }],
      formula: DEFAULT_FORMULA,
      rounding: DEFAULT_ROUNDING,
    },
  }, [1, 3]);
  const memberPeaks = reports.get('b')!.peaks!;
  assert.equal(memberPeaks.length, 2);
  // 单人队伍下，单人精确峰值与全队峰值完全一致。
  assert.equal(memberPeaks[0]!.damage, peaks[0]!.damage);
  assert.equal(memberPeaks[1]!.damage, peaks[1]!.damage);
});

test('荒芜拉普兰德＋动能轰击弩：技能锁敌狼推进攻速叠层并更快触发满层溅射，常态狼不重复叠层', () => {
  const runWhitw2 = (skill: 1 | 2 | 3, duration: number, gear: string[]) => simulateTeamBattle({
    team: {
      members: [{
        slotId: 'w',
        role: 'subject',
        build: {
          ...createKitBuild(WHITW2, 'golden', skill, null),
          equipment: gear.map((itemId) => ({ source: 'slot' as const, itemId, grade: 1 as const })),
        },
      }],
    },
    scenario: {
      target: { hp: Infinity, def: 0, res: 0 },
      phases: [{ kind: 'boss', duration, tickRate: 20 }],
      formula: DEFAULT_FORMULA,
      rounding: DEFAULT_ROUNDING,
    },
  }).members.get('w')!;

  // S2 期间多只锁敌狼独立攻击，30 秒内即可叠满 60 层并触发动能轰击弩溅射（仅靠本体 30 秒远不到 60 次攻击）。
  const s2Crossbow = runWhitw2(2, 30, ['gear_动能轰击弩']);
  const s2Splashes = s2Crossbow.events.filter((e) => e.modelId === 'equip:gear_动能轰击弩.splash');
  assert.ok(s2Splashes.length > 0, '技能锁敌狼应推进叠层并在 30 秒内触发动能轰击弩溅射');
  assert.ok(s2Crossbow.main.attacks >= 60, `期望 30 秒内攻击叠层 >= 60，实际 ${s2Crossbow.main.attacks}`);

  // 常态狼（mode === 0）为附加伤害，不单独叠层也不触发溅射：
  // 取开技前 5 秒（未开 S2，仅有本体普攻 + 常态狼），attacks 应严格等于本体出手次数。
  const preSkill = runWhitw2(2, 5, ['gear_动能轰击弩']);
  const bodyHits = preSkill.events.filter((e) => e.modelId === 'whitw2.attack').length;
  const normalWolfHits = preSkill.events.filter((e) => e.modelId === 'whitw2.wolf').length;
  assert.ok(normalWolfHits > 0, '前 5 秒应有常态狼命中');
  assert.equal(preSkill.main.attacks, bodyHits, '常态狼不应额外推进 attacks 叠层');
});
