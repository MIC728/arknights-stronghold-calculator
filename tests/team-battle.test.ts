import assert from 'node:assert/strict';
import test from 'node:test';
import { calculate, calculateTeam, createKitBuild, DEFAULT_FORMULA, DEFAULT_ROUNDING, emptySkillScheme } from '../src/index.ts';
import type { CalculateInput, TeamMember } from '../src/index.ts';
import { simulateTeamBattle } from '../src/engine/battle.ts';

const acrbot: TeamMember = {
  slotId: 'acrbot', role: 'subject', build: createKitBuild('char_618_acrbot', 'golden', 1),
};
const eyja: TeamMember = {
  slotId: 'eyja', role: 'support', build: createKitBuild('char_180_amgoat', 'golden', 3),
};
const input: CalculateInput = {
  team: { members: [acrbot, eyja] },
  scenario: {
    phases: [{ kind: 'boss', tickRate: 20, duration: 70 }],
    target: { def: 300, res: 0, hp: 1e9 },
    formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING,
  },
  covenantMode: 'manual',
  bucketSeconds: 0.05,
};

test('整队记录保留暴躁铁皮首个技能窗口的逐帧命中', () => {
  const battle = simulateTeamBattle(input);
  const acrbotTrace = battle.members.get(acrbot.slotId)!;
  const hits = acrbotTrace.events.filter((hit) => hit.castIndex === 0);
  assert.deepEqual(acrbotTrace.main.windows[0], { start: 11.25, end: 31.25, castIndex: 0, complete: true });
  assert.deepEqual(hits.map((hit) => Math.round(hit.t * 20)), Array.from({ length: 20 }, (_, i) => 245 + 20 * i));
  assert.ok(hits.every((hit) => hit.primaryAttack && hit.amount === 5128.8));
});

test('开技重启攻击状态机的技能按各自间隔重排首击', () => {
  const cases = [
    ['char_180_amgoat', 3, 3, 3],
    ['char_1034_jesca2', 2, 3, 3],
    ['char_426_billro', 2, 5, 5],
    ['char_437_mizuki', 2, 10, 5],
  ] as const;
  for (const [id, skill, interval, firstHit] of cases) {
    const actor: TeamMember = { ...acrbot, build: createKitBuild(id, 'golden', skill, null) };
    const trace = simulateTeamBattle({
      ...input,
      team: { members: [actor] },
      customBuffs: [{ id: 'aspd', kind: 'aspd', value: 360, scope: { mode: 'all' } }],
    }).members.get(actor.slotId)!;
    const window = trace.main.windows[0]!;
    const hits = trace.events.filter((hit) => hit.castIndex === 0 && hit.primaryAttack);
    assert.equal(trace.panel.inSkill?.intervalFrames, interval, id);
    assert.deepEqual(hits.slice(0, 3).map((hit) => Math.round((hit.t - window.start) * 20)),
      [firstHit, firstHit + interval, firstHit + 2 * interval], id);
  }
});

test('烛煌和艾雅法拉 S3 满攻速时面板与实际出手均为 3 帧', () => {
  for (const id of ['char_1040_blaze2', 'char_180_amgoat']) {
    const actor: TeamMember = { ...acrbot, build: createKitBuild(id, 'golden', 3, null) };
    for (const [kind, tickRate] of [['boss', 20], ['wave', 30]] as const) {
      const trace = simulateTeamBattle({
        ...input,
        team: { members: [actor] },
        scenario: { ...input.scenario, phases: [{ kind, tickRate, duration: 70 }] },
        customBuffs: [{ id: 'aspd', kind: 'aspd', value: 500, scope: { mode: 'all' } }],
      }).members.get(actor.slotId)!;
      const label = `${id} @ ${tickRate}fps`;
      assert.equal(trace.panel.inSkill?.aspd, 600, label);
      assert.equal(trace.panel.inSkill?.interval, 3 / tickRate, label);
      assert.equal(trace.panel.inSkill?.intervalFrames, 3, label);
      const hits = trace.events.filter((hit) => hit.castIndex === 0 && hit.primaryAttack);
      assert.ok(hits.length > 10, label);
      const frames = hits.map((hit) => Math.round(hit.t * tickRate));
      assert.ok(frames.slice(1).every((frame, i) => frame - frames[i]! === 3), label);
    }
  }
});

test('连续战斗切换帧率时，两次出手仍至少相隔三帧', () => {
  const actor: TeamMember = { ...eyja, build: { ...eyja.build,
    skillScheme: { mode: 'auto', rules: [{ skillIndex: 3, trigger: 'time', value: 29 + 2 / 30 }] },
  } };
  const trace = simulateTeamBattle({
    ...input,
    team: { members: [actor] },
    scenario: { ...input.scenario, phases: [
      { kind: 'wave', tickRate: 30, duration: 30 },
      { kind: 'boss', tickRate: 20, duration: 30 },
    ] },
    customBuffs: [{ id: 'aspd', kind: 'aspd', value: 500, scope: { mode: 'all' } }],
  }).members.get(actor.slotId)!;
  const hits = trace.events.filter((hit) => hit.castIndex === 0 && hit.primaryAttack);
  const before = hits.filter((hit) => hit.t < 30).at(-1)!;
  const after = hits.find((hit) => hit.t >= 30)!;
  const beforeFrame = Math.round(before.t * 30);
  const afterFrame = 30 * 30 + Math.round((after.t - 30) * 20);
  assert.equal(beforeFrame, 899);
  assert.equal(afterFrame - beforeFrame, 3);
});

test('整队报告保留分回合的技能归属、命中和分桶', () => {
  const rounds: CalculateInput = {
    ...input, scenario: {
      ...input.scenario,
      phases: [{ kind: 'wave', tickRate: 30, duration: 65 }, ...input.scenario.phases],
      battle: { resetEachPhase: true },
    },
  };
  const reports = calculateTeam(rounds);
  const report = reports.get(eyja.slotId)!;
  assert.equal(report.panel.atStart.tickRate, 30);
  assert.equal(report.panel.inSkill?.tickRate, 30);
  assert.ok(report.panel.inSkill!.at >= report.skillDamage!.start && report.panel.inSkill!.at < report.skillDamage!.end);
  for (const member of rounds.team.members) {
    const selected = calculate({ ...rounds, team: { ...rounds.team, subjectSlotId: member.slotId } });
    assert.deepEqual(reports.get(member.slotId), selected);
  }
});

test('缺少棋子技能数据的阿米娅与专属干员共用目标存活状态', () => {
  const amiya: TeamMember = {
    slotId: 'amiya', role: 'subject',
    build: {
      operatorId: 'char_002_amiya', state: 'golden', elite: 2, level: 60,
      modules: [], equipment: [], potential: 0, skillScheme: emptySkillScheme(),
    },
  };
  const shared: CalculateInput = {
    ...input,
    team: { members: [eyja, amiya] },
    scenario: { ...input.scenario, target: { ...input.scenario.target, hp: 1 } },
  };
  const reports = calculateTeam(shared);
  assert.equal(reports.get(eyja.slotId)?.overall.hits, 1);
  assert.equal(reports.get(amiya.slotId)?.overall.hits, 0);
  assert.equal(calculate(shared).overall.hits, 0);
  const savedScenario = { ...shared, statsMode: 'frozen' };
  assert.deepEqual(calculateTeam(savedScenario), reports);
  assert.ok(calculateTeam({ ...shared, team: { members: [amiya] } }).get(amiya.slotId)!.byType.arts > 0);
});
