import assert from 'node:assert/strict';
import test from 'node:test';
import { calculate, createKitBuild, DEFAULT_FORMULA, DEFAULT_ROUNDING } from '../src/index.ts';
import type { CalculateInput } from '../src/index.ts';
import { simulateBattle } from '../src/engine/battle.ts';

function run(operatorId: string, skill: 1 | 2 | 3, duration: number, overrides: Partial<CalculateInput> = {}) {
  return calculate({
    team: { members: [{ slotId: 'subject', role: 'subject', build: createKitBuild(operatorId, 'normal', skill) }] },
    scenario: {
      phases: [{ kind: 'boss', tickRate: 20, duration }],
      formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING, target: { hp: 1e9, def: 300, res: 30 },
    },
    bucketSeconds: 0,
    ...overrides,
  });
}

test('逻各斯三技能的 DPH 只计技能内主攻击，总伤包含该次技能的附伤', () => {
  const id = 'char_4133_logos';
  const report = run(id, 3, 240);
  const sample = report.skillDamage!;
  assert.equal(sample.kind, 'complete');
  const main = sample.byModel.find((m) => m.modelId.startsWith('logos.'))!;
  const entireMain = report.byModel.find((m) => m.modelId === main.modelId)!;
  assert.ok(Math.abs(sample.dph! - main.damage / main.hits) < 1e-8);
  assert.ok(sample.dph! > entireMain.damage / entireMain.hits);
  assert.ok(sample.damage > main.damage && sample.damage < report.metrics.battleDamage);
  assert.deepEqual(run(id, 3, sample.end + 1).skillDamage, sample);
  const partial = run(id, 3, (sample.start + sample.end) / 2).skillDamage!;
  assert.equal(partial.kind, 'partial');
  assert.ok(partial.damage < sample.damage);
});

test('初雪瞬发、持续和周期技能各自按实战技能范围汇总', () => {
  const id = 'char_1046_sbell2';
  const oneShot = run(id, 1, 180).skillDamage!;
  assert.equal(oneShot.kind, 'complete');
  assert.equal(oneShot.start, oneShot.end);
  assert.ok(oneShot.damage > 0);
  assert.equal(oneShot.dph, null);
  assert.equal(run(id, 2, 180).skillDamage?.kind, 'sustained');
  const periodic = run(id, 3, 180);
  const sample = periodic.skillDamage!;
  assert.equal(sample.kind, 'complete');
  assert.ok(sample.dph! > 0 && sample.damage < periodic.metrics.battleDamage);
});

test('逐轮技能统计分别计算玛恩纳 100 秒限时攻击加成的覆盖', () => {
  const build = createKitBuild('char_4064_mlynar', 'golden', 3);
  const result = run(build.operatorId, 3, 210, {
    team: { members: [{ slotId: 'subject', role: 'subject', build }] },
    includeSkillRounds: true,
    covenantMode: 'manual',
    covenants: [{ id: 'kazimierzShip', active: true, contributors: 6, stacks: 999 }],
  });
  const rounds = result.skillRounds!;
  assert.equal(rounds.length, 3);
  const garrison = rounds.map((round) => round.buffs.find((buff) => buff.src === 'trait:mlynar' && buff.k === 'atkAdd'));
  assert.equal(garrison[0]!.coverage, 1);
  assert.ok(Math.abs(garrison[1]!.coverage - (100 - rounds[1]!.start) / 26) < 1e-8);
  assert.deepEqual(garrison[1]!.spans, [{ start: rounds[1]!.start, end: 100, v: 3980 }]);
  assert.equal(garrison[2], undefined);
  assert.ok(rounds[0]!.dps! > rounds[1]!.dps! && rounds[1]!.dps! > rounds[2]!.dps!);
  assert.ok(rounds.every((round) => round.panel?.at === round.start &&
    round.dps === round.damage / (round.end - round.start)));
});

test('耐久目标首轮免受击杀截断，瞬发只统计首次触发总伤', () => {
  const base = {
    phases: [{ kind: 'boss', tickRate: 20, duration: 100 }] as const,
    formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING, target: { hp: 1, def: 0, res: 0 },
  };
  const killed = run('char_4133_logos', 3, 100, { scenario: base, includeSkillRounds: true });
  const durable = run('char_4133_logos', 3, 100, {
    scenario: { ...base, target: { ...base.target, hp: Infinity } }, includeSkillRounds: true,
  });
  assert.deepEqual(killed.skillRounds, durable.skillRounds);
  assert.deepEqual(killed.observedSkillRounds, []);
  assert.ok(killed.skillRounds![0]!.dps! > 0);
  const instant = run('char_1046_sbell2', 1, 100, { includeSkillRounds: true }).skillRounds![0]!;
  assert.equal(instant.dps, null);
  assert.equal(instant.start, instant.end);
  assert.ok(instant.damage > 0);
});

test('实战逐轮统计保留击破帧，独立相位各自截断并保留木桩灼燃预演', () => {
  const build: ReturnType<typeof createKitBuild> = { ...createKitBuild('char_4133_logos', 'golden', 3),
    equipment: [{ source: 'slot', itemId: 'gear_灼燃维式重锤', grade: 2 }] };
  const phase = { kind: 'boss', tickRate: 20, duration: 40 } as const;
  const report = run(build.operatorId, 3, 80, {
    team: { members: [{ slotId: 'subject', role: 'subject', build }] },
    scenario: {
      target: { hp: 100_000, def: 0, res: 0 }, phases: [phase, phase], battle: { resetEachPhase: true },
      formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING,
    },
    customBuffs: [
      { id: 'sp', kind: 'initialSp', value: 100, scope: { mode: 'all' } },
      { id: 'atk', kind: 'atkPct', value: 3_000, scope: { mode: 'all' } },
    ],
    includeSkillRounds: true,
  });
  const rounds = report.observedSkillRounds!;
  assert.deepEqual(rounds.map((round) => [round.start, round.end, round.kind, round.endedByClear]),
    [[0, 3.2, 'partial', true], [40, 43.2, 'partial', true]]);
  assert.equal(rounds.reduce((sum, round) => sum + round.tailDamage, 0), 0);
  assert.ok(Math.abs(rounds.reduce((sum, round) => sum + round.damage, 0) - report.metrics.battleDamage) < 1e-8);
  for (const round of rounds) assert.equal(round.byModel.find((row) => row.modelId === 'equipment:burning')?.hits, 1);
  assert.equal(report.skillRounds![0]!.byModel.find((row) => row.modelId === 'equipment:burning')?.hits, 3);
});

test('逐轮 DPS 仅含时间窗内伤害，该轮晚落地的弹独立归入尾伤', () => {
  // 莫菲丝 F770 已发射，F772 关技，F774 落地。未发射的连击不能充当尾伤。
  const build = createKitBuild('char_4152_morphs', 'golden', 3, null);
  const report = run(build.operatorId, 3, 41, {
    team: { members: [{ slotId: 'subject', role: 'subject', build: { ...build, ownCultivation: 'none' },
      pos: { row: 0, col: 0 } }] },
    scenario: { phases: [{ kind: 'boss', tickRate: 20, duration: 41 }],
      formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING, target: { hp: Infinity, def: 0, res: 0 },
      battle: { targetPositions: [{ row: -2, col: 0 }] } },
    covenantMode: 'manual',
    customBuffs: [
      { id: 'speed', kind: 'aspd', value: 2, scope: { mode: 'all' } },
      { id: 'initial', kind: 'initialSp', value: 0.4, scope: { mode: 'all' } },
    ],
    includeSkillRounds: true,
  });
  const round = report.skillRounds![0]!;
  assert.ok(round.tailDamage > 0);
  assert.ok(Math.abs(round.damage + round.tailDamage - report.skillDamage!.damage) < 1e-8);
  assert.equal(round.dps, round.damage / (round.end - round.start));
});

test('队友中途开启的鼓舞按两次技能各自的重叠区间统计', () => {
  const mlynar = createKitBuild('char_4064_mlynar', 'golden', 3);
  const cetsyr = createKitBuild('char_4134_cetsyr', 'golden', 2);
  const report = run(mlynar.operatorId, 3, 120, {
    team: { members: [
      { slotId: 'subject', role: 'subject', build: mlynar },
      { slotId: 'support', role: 'support', build: { ...cetsyr,
        skillScheme: { mode: 'auto', rules: [{ skillIndex: 2, trigger: 'time', value: 35 }] } } },
    ] },
    includeSkillRounds: true,
  });
  const rounds = report.skillRounds!;
  const [first, second] = rounds.map((round) => round.buffs.find((buff) => buff.src === 'skill:魔王' && buff.k === 'atkFinalAdd')!);
  assert.equal(first!.spans[0]!.start, 35);
  assert.equal(second!.spans[0]!.start, 105);
  for (const [index, buff] of [first!, second!].entries()) {
    const round = rounds[index]!;
    const span = buff.spans[0]!;
    assert.equal(span.end, round.end);
    assert.equal(buff.coverage, (span.end - span.start) / (round.end - round.start));
  }
});

test('同帧鼓舞覆盖开技普攻和瞬发伤害，首击与编队顺序无关', () => {
  const profile = {
    phases: [{ kind: 'boss', tickRate: 20, duration: 1 }] as const,
    formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING, target: { hp: Infinity, def: 0, res: 0 },
  };
  const support = { slotId: 'support', role: 'support' as const,
    build: createKitBuild('char_4134_cetsyr', 'normal', 2) };
  for (const operatorId of ['char_358_lisa', 'char_1046_sbell2', 'char_1037_amiya3']) {
    const skill = operatorId === 'char_1037_amiya3' ? 2 : 1;
    const subject = { slotId: 'subject', role: 'subject' as const,
      build: createKitBuild(operatorId, 'normal', skill) };
    const simulate = (members: readonly (typeof subject | typeof support)[], supportAt = 0) => {
      const team = members.map((member) => member.slotId !== 'support' ? member : {
        ...member, build: { ...member.build,
          skillScheme: { mode: 'auto' as const, rules: [{ skillIndex: 2 as const, trigger: 'time' as const, value: supportAt }] } },
      });
      return simulateBattle({ team: { members: team }, scenario: profile, covenantMode: 'manual', customBuffs: [
        { id: 'opening', kind: 'initialSp', value: 99, scope: { mode: 'all' } },
      ] }, subject);
    };
    const first = simulate([subject, support]);
    const reversed = simulate([support, subject]);
    const delayed = simulate([subject, support], 0.05);
    const opening = (trace: typeof first) => trace.events.filter((e) => e.t === 0 && e.castIndex === 0);
    assert.ok(opening(first).length > 0, operatorId);
    assert.deepEqual(opening(first), opening(reversed), operatorId);
    assert.ok(opening(first)[0]!.amount > opening(delayed)[0]!.amount, operatorId);
    if (operatorId === 'char_358_lisa') {
      assert.deepEqual(first.events.filter((e) => e.t === 0), opening(first));
      assert.equal(opening(first)[0]!.modelId, 'lisa.s1');
      assert.ok(Math.abs(opening(first)[0]!.amount - 1089.36) < 1e-8);
      assert.equal(opening(delayed)[0]!.amount, 826.5);
    }
  }
});

test('冻河结束前摇与队友同帧开技时，实时加攻在队友开场伤害前生效', () => {
  const profile = {
    phases: [{ kind: 'wave', tickRate: 30, duration: 2 }] as const,
    formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING, target: { hp: Infinity, def: 0, res: 0 },
  };
  const main = createKitBuild('char_1037_amiya3', 'normal', 2);
  const subject = { slotId: 'subject', role: 'subject' as const,
    build: { ...main, skillScheme: { mode: 'auto' as const,
      rules: [{ skillIndex: 2 as const, trigger: 'time' as const, value: 0.8 }] } } };
  const support = { slotId: 'support', role: 'support' as const,
    build: createKitBuild('char_4244_tocka', 'golden', 3) };
  const hit = (members: readonly (typeof subject | typeof support)[]) => simulateBattle({
    team: { members }, scenario: profile, covenantMode: 'manual', customBuffs: [
      { id: 'opening', kind: 'initialSp', value: 99, scope: { mode: 'all' } },
    ],
  }, subject).events.find((e) => e.modelId === 'amiya3.s2.opener')!;
  assert.equal(hit([subject, support]).t, 0.8);
  assert.deepEqual(hit([subject, support]), hit([support, subject]));
  assert.ok(hit([subject, support]).amount > hit([subject]).amount);
});
