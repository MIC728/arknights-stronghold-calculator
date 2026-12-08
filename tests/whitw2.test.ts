import test from 'node:test';
import assert from 'node:assert/strict';
import { describeModel } from '../src/data/source-labels.ts';
import { getOperatorKit, resolveTalents } from '../src/data/kits.ts';
import { kitMechanicsFor } from '../src/attack/builtin/operators/registry.ts';
import { simulateBattle } from '../src/engine/battle.ts';
import type { CalculateInput } from '../src/engine/evaluate.ts';
import { calculate, createKitBuild, DEFAULT_FORMULA, DEFAULT_ROUNDING } from '../src/index.ts';
import type { ScenarioProfile } from '../src/domain/scenario.ts';
import type { TeamMember } from '../src/domain/team.ts';

const scenario: ScenarioProfile = {
  phases: [{ kind: 'boss', duration: 170, tickRate: 20 }],
  target: { size: 'boss', hp: Infinity, def: 300, res: 25 },
  formula: DEFAULT_FORMULA,
  rounding: DEFAULT_ROUNDING,
};
const lap = (skill: 1 | 2 | 3, stage: 0 | 1 | 2 | 3 = 0, state: 'normal' | 'golden' = 'golden'): TeamMember => ({
  slotId: 'lap', role: 'subject', build: {
    ...createKitBuild('char_1038_whitw2', state, skill, stage ? 'uniequip_002_whitw2' : null), moduleStage: stage,
  },
});
const input = (member: TeamMember, profile = scenario, team: readonly TeamMember[] = []): CalculateInput =>
  ({ team: { members: [member, ...team] }, scenario: profile, covenantMode: 'manual' });
const run = (member: TeamMember, profile = scenario) => simulateBattle(input(member, profile), member);
const near = (actual: number, expected: number) =>
  assert.ok(Math.abs(actual - expected) < 1e-8, `${actual} != ${expected}`);

test('荒芜拉普兰德普通和精锐各模组档的面板、初始技力和首次开技攻速', () => {
  const normal = run(lap(3, 0, 'normal'));
  assert.equal(normal.panel.frame.atk, 287);
  assert.equal(normal.panel.atStart.atk, 316);
  assert.equal(normal.main.casts[0], 69 - 38 - 5);
  const white = Math.round(287 + 55 * 59 / 89);
  for (const [i, stage] of ([0, 1, 2, 3] as const).entries()) {
    const r = run(lap(3, stage));
    near(r.panel.frame.atk, white + [0, 20, 29, 33][i]!);
    assert.equal(r.panel.atStart.aspd, 100);
    const aspd = [100, 100, 106, 110][i]!;
    assert.equal(r.panel.inSkill!.aspd, aspd);
    assert.equal(r.panel.atStart.intervalSource, 'table');
    assert.equal(r.panel.inSkill!.intervalSource, 'table');
    near(r.panel.inSkill!.interval, 1.3 * 100 / aspd);
    near(r.main.casts[0]!, 63 - 38 - 5);
    assert.ok(!r.warnings.some((warning) => warning.includes('粗模')));
  }
});

test('三个技能在普通与精锐全部模组组合中走专属狼群模型', () => {
  for (const skill of [1, 2, 3] as const) {
    const builds = [lap(skill, 0, 'normal'), ...([0, 1, 2, 3] as const).map((stage) => lap(skill, stage))];
    for (const member of builds) {
      const r = run(member);
      assert.ok(r.events.some((e) => e.modelId === `whitw2.s${skill}.wolf`));
      assert.ok(!r.warnings.some((warning) => warning.includes('粗模')));
    }
  }
});

test('普通狼逐只叠倍率，X 档首击 35%，20 秒后上限 121%，60 秒增一只', () => {
  // 开战面板：白值取整后 ×1.1 再取整，普通 323→355，X1 档 343 (323+20) →377
  for (const [stage, atk, initial] of [[0, 355, 0.2], [1, 377, 0.35]] as const) {
    const member = lap(3, stage);
    const m: TeamMember = { ...member, build: { ...member.build,
      skillScheme: { mode: 'auto', rules: [{ skillIndex: 3, trigger: 'manual' }] },
    } };
    const r = run(m);
    const body = r.events.filter((e) => e.modelId === 'whitw2.attack');
    near(body[0]!.amount, atk * 0.75);
    near(body[1]!.t - body[0]!.t, 1.3);
    const wolves = r.events.filter((e) => e.modelId === 'whitw2.wolf');
    near(wolves[0]!.t - body[0]!.t, 0.5);
    near(wolves[0]!.amount, atk * 0.75 * initial);
    near(wolves[1]!.amount, atk * 0.75 * (initial + 0.15));
    near(wolves.find((e) => e.t > 18 && e.t < 20)!.amount, atk * 0.75 * 1.1);
    near(wolves.find((e) => e.t > 22)!.amount, atk * 0.75 * 1.21);
    const double = wolves.filter((e) => e.t === wolves.find((e) => e.t > 60.5)!.t);
    assert.equal(double.length, 2);
    near(double[0]!.amount, atk * 0.75 * 1.21);
    near(double[1]!.amount, atk * 0.75 * initial);
  }
});

test('潜能 5：头狼成长 16s、+1 狼 48s、叙拉古初始技力 6', () => {
  const kit = getOperatorKit('char_1038_whitw2')!;
  const base = lap(3);
  const build = { ...base.build, potential: 5 };
  const talents = resolveTalents(build, kit, 'golden');
  assert.equal(talents.interval, 16);
  assert.equal(talents.sp, 6);
  const mech = kitMechanicsFor('whitw2')({ index: 3, stage: 0, moduleType: undefined, effects: {}, talents });
  assert.equal(mech.teamSkillTalent!.initialSp, 6);

  const member: TeamMember = { ...base, build: { ...build,
    skillScheme: { mode: 'auto', rules: [{ skillIndex: 3, trigger: 'manual' }] },
  } };
  const r = run(member);
  const atk = r.panel.atStart.atk;
  const wolves = r.events.filter((e) => e.modelId === 'whitw2.wolf');
  near(wolves.find((e) => e.t > 14 && e.t < 16)!.amount, atk * 0.75 * 1.1);
  near(wolves.find((e) => e.t > 18)!.amount, atk * 0.75 * 1.21);
  const double = wolves.filter((e) => e.t === wolves.find((e) => e.t > 48.5)!.t);
  assert.equal(double.length, 2);
});

test('S1 两只狼开局可用，切换后分别叠层并按 60 秒增加一只，稳态与逐击手算相符', () => {
  const m = lap(1);
  const r = run(m);
  const cast = r.main.casts[0]!;
  assert.equal(cast, 7);
  const wolves = r.events.filter((e) => e.modelId === 'whitw2.s1.wolf');
  const hit = 355 * 1.23 * 0.75;
  for (const sample of wolves.slice(0, 2)) near(sample.amount, hit * 0.2);
  for (const sample of wolves.slice(2, 4)) near(sample.amount, hit * 0.35);
  near(r.panel.inSkill!.atk, 355 * 1.23);
  const trailing = r.events.filter((e) => e.modelId === 'whitw2.wolf' && e.t === cast);
  assert.equal(trailing.length, 2);
  for (const sample of trailing) {
    near(sample.amount, hit * 0.95);
    assert.equal(sample.castIndex, undefined);
  }
  let damage = 0, extraWolfHits = 0;
  for (let i = 0, t = cast; t < 240; i++, t = cast + i * 1.3) {
    const cap = t < 20 ? 1.1 : 1.21;
    const third = t >= 60 ? Math.min(cap, 0.2 + 0.15 * extraWolfHits++) : 0;
    damage += hit * (1 + 2 * Math.min(cap, 0.2 + 0.15 * i) + third);
  }
  near(calculate(input(m)).metrics.cycleDps, damage / (240 - cast));
});

test('S2 增三只狼独立叠倍率，退回常态后回技可再次开技', () => {
  const r = run(lap(2, 3));
  const windows = r.main.windows;
  near(windows[0]!.start, 28 - 12 - 5);
  near(windows[0]!.end - windows[0]!.start, 18);
  near(windows[1]!.start - windows[0]!.end, 28);
  const wolves = r.events.filter((e) => e.modelId === 'whitw2.s2.wolf');
  near(wolves[0]!.t - windows[0]!.start, 1.2);
  const hit = 392 * 1.8 * 0.75;
  assert.equal(wolves.filter((e) => e.t === wolves[0]!.t).length, 4);
  for (const sample of wolves.slice(0, 4)) near(sample.amount, hit * 0.35);
  near(wolves[4]!.t - wolves[0]!.t, 1.15);
  near(r.events.find((e) => e.modelId === 'whitw2.attack' && e.castIndex === 0)!.t - windows[0]!.start, 0.4);
  const at60 = wolves.find((e) => e.t > 60)!.t;
  assert.equal(wolves.filter((e) => e.t === at60).length, 5);
  assert.ok(r.events.some((e) => e.modelId === 'whitw2.wolf' && e.t > windows[0]!.end && e.t < windows[1]!.start));
});

test('S2 狼群首击等一个攻击间隔，同帧落地的在途普攻在逐轮表保留普攻归属', () => {
  const member = lap(2);
  const profile: ScenarioProfile = { ...scenario, phases: [{ kind: 'boss', duration: 27, tickRate: 20 }] };
  const setup: CalculateInput = { ...input(member, profile), customBuffs: [
    { id: 'aspd', kind: 'aspd', value: 420, scope: { mode: 'all' } },
    { id: 'sp', kind: 'spPerSecond', value: 8 / 3, scope: { mode: 'all' } },
  ] };
  const trace = simulateBattle(setup, member);
  const openingHits = trace.events.filter((e) => e.t === 3);
  assert.deepEqual(openingHits.map((e) => [e.modelId, e.castIndex]), [['whitw2.wolf', undefined]]);
  const wolves = trace.events.filter((e) => e.modelId === 'whitw2.s2.wolf' && e.castIndex === 0);
  assert.equal(trace.panel.inSkill!.intervalFrames, 5);
  assert.deepEqual(wolves.map((e) => Math.round((e.t - 3) * 20)),
    Array.from({ length: 356 }, (_, i) => 5 + Math.floor(i / 4) * 4));
  const report = calculate({ ...setup, includeSkillRounds: true });
  const sample = report.skillDamage!;
  assert.deepEqual([sample.start, sample.end], [3, 21]);
  assert.deepEqual(Object.fromEntries(sample.byModel.map((row) => [row.modelId, row.hits])), {
    'whitw2.s2.wolf': 356, 'whitw2.attack': 72,
  });
  const round = report.skillRounds![0]!;
  assert.deepEqual(Object.fromEntries(round.byModel.map((row) => [row.modelId, row.hits])), {
    'whitw2.s2.wolf': 356, 'whitw2.attack': 72, 'whitw2.wolf': 1,
  });
  const normalWolfHits = trace.events.filter((e) => e.modelId === 'whitw2.wolf');
  assert.equal(report.byModel.find((row) => row.modelId === 'whitw2.wolf')?.hits, normalWolfHits.length);

  const support: TeamMember = { slotId: 'support', role: 'support', build: {
    ...createKitBuild('char_4134_cetsyr', 'normal', 2),
    skillScheme: { mode: 'auto', rules: [{ skillIndex: 2, trigger: 'time', value: 3 }] },
  } };
  const buffedOpening = (members: readonly TeamMember[]) => simulateBattle({
    ...setup, team: { members }, customBuffs: [...setup.customBuffs!,
      { id: 'support-sp', kind: 'initialSp', value: 99, scope: { mode: 'slots', slotIds: ['support'] } },
    ],
  }, member).events.filter((e) => e.t === 3);
  const landed = buffedOpening([member, support]);
  assert.deepEqual(landed, buffedOpening([support, member]));
  assert.deepEqual(landed.map((e) => [e.modelId, e.castIndex]), [['whitw2.wolf', undefined]]);
  assert.ok(landed[0]!.amount > openingHits[0]!.amount);
});

test('S3 移动狼场可先于狼群直接命中，同一领袖每秒只承受一份范围法伤', () => {
  const r = run(lap(3, 3));
  const start = r.main.windows[0]!.start;
  const first = r.events.filter((e) => e.castIndex === 0);
  const wolves = first.filter((e) => e.modelId === 'whitw2.s3.wolf');
  const fields = first.filter((e) => e.modelId === 'whitw2.s3.dot');
  const body = first.filter((e) => e.modelId === 'whitw2.attack');
  const hit = 392 * 1.6 * 0.75;
  assert.equal(fields.length, 40);
  near(fields[0]!.t, start + 0.85);
  near(wolves[0]!.t, start + 1.5);
  near(wolves[0]!.amount, hit * 0.35);
  near(wolves[1]!.amount, hit * 0.50);
  near(body[0]!.amount, hit);
  for (const [i, damage] of fields.entries()) {
    near(damage.t, fields[0]!.t + i);
    near(damage.amount, hit);
  }
  for (const event of r.events) assert.ok(!describeModel(event.modelId).includes('未知来源'));
});

test('叙拉古的荣幸按原生阵营授予，借用叙拉古盟约的干员不继承天赋', () => {
  const holder = { ...lap(3, 3), role: 'support' as const };
  const native: TeamMember = { slotId: 'lisa', role: 'subject', build: createKitBuild('char_358_lisa', 'golden', 2) };
  const borrowed: TeamMember = {
    slotId: 'archet', role: 'subject', build: createKitBuild('char_332_archet', 'golden', 3), covenantIds: ['siracusaShip'],
  };
  const solo = simulateBattle(input(native), native);
  const squad = simulateBattle(input(native, scenario, [holder]), native);
  assert.ok(squad.main.casts[0]! < solo.main.casts[0]!);
  assert.equal(squad.panel.inSkill!.aspd - solo.panel.inSkill!.aspd, 10);
  const unrelated = simulateBattle(input(borrowed, scenario, [holder]), borrowed);
  assert.equal(unrelated.panel.inSkill!.aspd, simulateBattle(input(borrowed), borrowed).panel.inSkill!.aspd);
});

test('荒芜拉普兰德与队友击倒时沿用开战的叙拉古攻速', () => {
  const killer: TeamMember = {
    slotId: 'killer', role: 'subject', build: createKitBuild('char_332_archet', 'normal', 2), covenantIds: ['siracusaShip'],
  };
  const profile: ScenarioProfile = {
    ...scenario, target: { ...scenario.target, hp: 1, res: 0 },
    battle: { targetCount: 15, events: [{ at: 0, kind: 'knockout', slotId: 'lap' }] },
  };
  const runVariant = (state: 'normal' | 'golden') => simulateBattle({
    ...input(killer, profile, [{ ...lap(3, 0, state), role: 'support' }]),
    covenants: [{ id: 'siracusaShip', stacks: 0, active: true, contributors: 3 }],
  }, killer).events.filter((e) => e.primaryAttack).map((e) => e.t);
  const ordinary = runVariant('normal');
  near(ordinary[10]! - ordinary[9]!, 0.8);
  const golden = runVariant('golden');
  assert.deepEqual(golden, ordinary);
  const self = lap(3, 0, 'normal');
  const ownKills = simulateBattle({
    ...input(self, { ...profile, battle: { targetCount: 15 } }),
    covenants: [{ id: 'siracusaShip', stacks: 0, active: true, contributors: 3 }],
  }, self).events.filter((e) => e.primaryAttack);
  near(ownKills[1]!.t - ownKills[0]!.t, 1.05);
  near(ownKills[13]!.t - ownKills[12]!.t, 1.05);
});
