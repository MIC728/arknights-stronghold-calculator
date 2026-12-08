import test from 'node:test';
import assert from 'node:assert/strict';
import { simulateBattle } from '../src/engine/battle.ts';
import { calculate, createKitBuild, DEFAULT_FORMULA, DEFAULT_ROUNDING } from '../src/index.ts';
import type { ScenarioProfile } from '../src/domain/scenario.ts';
import type { TeamMember } from '../src/domain/team.ts';

const scenario: ScenarioProfile = {
  phases: [{ kind: 'boss', tickRate: 20, duration: 175 }],
  formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING, target: { size: 'boss', hp: 1e9, def: 300, res: 30 },
};

const clem = (skill: 1 | 2 | 3): TeamMember =>
  ({ slotId: 'clem', role: 'subject', build: createKitBuild('char_4231_clemnt', 'golden', skill) });

const input = (skill: 1 | 2 | 3, profile = scenario) => {
  const member = clem(skill);
  return { team: { members: [member] }, scenario: profile, covenantMode: 'manual' as const, covenants: [] };
};
const run = (skill: 1 | 2 | 3, profile = scenario) => {
  const params = input(skill, profile);
  return simulateBattle(params, params.team.members[0]!);
};
const near = (actual: number, expected: number) =>
  assert.ok(Math.abs(actual - expected) < 1e-8, `${actual} != ${expected}`);

test('克莱门莎 S3 在爆发后一帧发射，三波依次结算，末发出膛后恢复技力', () => {
  const r = run(3);
  const { start, end, complete } = r.main.windows[0]!;
  assert.ok(complete);
  const hits = r.events.filter((e) => e.castIndex === 0);
  const bursts = hits.filter((e) => e.modelId === 'element:erosion');
  const salvos = hits.filter((e) => e.modelId.startsWith('clemnt.s3.salvo.'));
  const panel = calculate(input(3)).panel.atStart;
  assert.equal(bursts.length, 10);
  assert.equal(salvos.length, 60);
  for (const [i, burst] of bursts.entries()) {
    assert.equal(burst.amount, 5000);
    for (let wave = 0; wave < 3; wave++) {
      const missile = salvos.slice(i * 6 + wave * 2, i * 6 + wave * 2 + 2);
      assert.deepEqual(missile.map((e) => e.modelId), ['clemnt.s3.salvo.phys', 'clemnt.s3.salvo.element']);
      for (const hit of missile) near(hit.t, burst.t + 1 / 20 + wave + 1);
      near(missile[0]!.amount, panel.atk * 2.7 * 1.175 - Math.max(0, 300 - 120 * (i + 1)));
      near(missile[1]!.amount, panel.atk * 2);
    }
  }
  assert.ok(start < bursts[0]!.t);
  near(end, bursts[9]!.t + 1 / 20);
  near(salvos.at(-1)!.t, end + 3);
  assert.ok(!hits.some((e) => e.t >= end && e.modelId === 'clemnt.s3.attack'));
  const longer = run(3, { ...scenario, phases: [{ kind: 'boss', tickRate: 20, duration: 200 }] });
  near(longer.main.casts[1]!, end + 45);
  assert.equal(calculate(input(3)).skillDamage?.byModel.find((m) => m.modelId === 'clemnt.s3.salvo.element')?.hits, 30);
});

test('克莱门莎 S2 放逐仓前摇和飞行期间缴械，落点后才开始漩涡计时', () => {
  for (const [tickRate, launchFrame, landFrame] of [[20, 5, 35], [30, 7, 52]] as const) {
    const profile: ScenarioProfile = { ...scenario, phases: [{ kind: 'boss', tickRate, duration: 30 }] };
    const r = run(2, profile);
    const { start, end } = r.main.windows[0]!;
    const landAt = start + landFrame / tickRate;
    const hits = r.events.filter((e) => e.castIndex === 0);
    near(end, start + launchFrame / tickRate + 16);
    near(hits[0]!.t, landAt + 0.2);
    assert.equal(hits[0]!.modelId, 'clemnt.s2.aoe');
    assert.equal(hits.filter((e) => e.modelId === 'clemnt.s2.aoe').length, 24);
    const ticks = hits.filter((e) => e.modelId === 'clemnt.s2.vortex');
    assert.equal(ticks.length, 14);
    for (let i = 0; i < ticks.length; i++) near(ticks[i]!.t, landAt + i + 1);
    const burst = hits.findIndex((e) => e.modelId === 'element:erosion');
    near(hits[burst]!.t, landAt + 10);
    assert.equal(hits[burst]!.amount, 5000);
    assert.equal(hits[burst + 1]!.modelId, 'clemnt.s2.vortex');
    const panel = calculate(input(2, profile)).panel.atStart;
    near(ticks[8]!.amount, panel.atk * 2.85 * 1.0875 - 300);
    near(ticks[9]!.amount, panel.atk * 2.85 * 1.175 - 180);
  }
});

test('S3 额外轰炸按设定出膛，共用弹药且不替目标引爆侵蚀', () => {
  const profile = { ...scenario, target: { ...scenario.target, elementBuildupRes: 100 } };
  const withInterval = (interval: number, setting = profile) => {
    const base = input(3, setting);
    const original = base.team.members[0]!;
    const member = { ...original, build: { ...original.build, params: { clemnt_s3_extra_salvo_interval: interval } } };
    return simulateBattle({ ...base, team: { members: [member] } }, member);
  };
  assert.deepEqual(withInterval(0).events, run(3, profile).events);
  const result = withInterval(2);
  const { start, end, complete } = result.main.windows[0]!;
  assert.ok(complete);
  near(end, start + 20);
  near(result.main.casts[1]!, end + 45);
  const hits = result.events.filter((event) => event.castIndex === 0 && event.modelId.startsWith('clemnt.s3.extraSalvo.'));
  assert.equal(hits.length, 60);
  const waveTimes = Array.from({ length: 10 }, (_, salvo) =>
    [1, 2, 3].map((wave) => start + 2 * (salvo + 1) + wave)).flat().sort((a, b) => a - b);
  const physical = hits.filter((hit) => hit.modelId.endsWith('.phys'));
  const element = hits.filter((hit) => hit.modelId.endsWith('.element'));
  for (const [i, time] of waveTimes.entries()) {
    near(physical[i]!.t, time);
    near(physical[i]!.amount, result.panel.atStart.atk * 2.7 * 1.0875 - 300);
    near(element[i]!.t, time);
    near(element[i]!.amount, result.panel.atStart.atk * 2);
  }
  near(hits.at(-1)!.t, end + 3);
  assert.ok(!result.events.some((event) => event.modelId === 'element:erosion'));
  const mixed = withInterval(4, { ...scenario, target: { ...scenario.target, elementBuildupRes: 0 } }).events;
  const naturalCount = mixed.filter((hit) => hit.castIndex === 0 && hit.modelId === 'clemnt.s3.salvo.element').length;
  const extraCount = mixed.filter((hit) => hit.castIndex === 0 && hit.modelId === 'clemnt.s3.extraSalvo.element').length;
  assert.ok(naturalCount > 0 && extraCount > 0);
  assert.equal(naturalCount + extraCount, 30);
});

test('元素抗性只减伤害，损伤抵抗只减侵蚀累积', () => {
  const first = (elementRes: number, elementBuildupRes: number, vortex?: readonly number[]) => run(2, {
    ...scenario,
    phases: [{ kind: 'boss', tickRate: 20, duration: 30 }],
    target: { ...scenario.target, elementRes, elementBuildupRes },
    battle: vortex === undefined ? undefined : { events: [{ kind: 'vortex', at: 0, slotId: 'clem', targets: vortex }] },
  }).events;
  const base = first(0, 0).find((e) => e.modelId === 'element:erosion')!;
  const reduced = first(50, 0).find((e) => e.modelId === 'element:erosion')!;
  assert.equal(reduced.t, base.t);
  assert.equal(reduced.amount, 2500);
  assert.ok(!first(0, 50).some((e) => e.modelId === 'element:erosion'));
  assert.ok(!first(0, 0, []).some((e) => e.modelId === 'clemnt.s2.vortex'));
});

test('克莱门莎每个伤害来源独立 modelId', () => {
  const s3 = new Set(run(3).events.map((e) => e.modelId));
  assert.ok(s3.has('clemnt.s3.attack'), `S3 普攻: ${[...s3].join(',')}`);
  assert.ok(s3.has('clemnt.s3.salvo.phys'));
  assert.ok(s3.has('clemnt.s3.salvo.element'));
  const s2 = new Set(run(2).events.map((e) => e.modelId));
  assert.ok(s2.has('clemnt.s2.aoe'), `S2 AoE: ${[...s2].join(',')}`);
  assert.ok(s2.has('clemnt.s2.vortex'));
});

const gearBuild = (skill: 1 | 2 | 3, itemId: string): TeamMember => ({
  slotId: 'clem', role: 'subject',
  build: {
    ...createKitBuild('char_4231_clemnt', 'golden', skill),
    equipment: [{ source: 'slot' as const, itemId, grade: 1 as const }],
  },
});

test('装备追加段继承干员暴击期望（天马之耀）', () => {
  const member = gearBuild(1, 'gear_天马之耀');
  const profile: ScenarioProfile = {
    ...scenario,
    phases: [{ kind: 'wave', tickRate: 30, duration: 10 }],
  };
  const params = { team: { members: [member] }, scenario: profile, covenantMode: 'manual' as const, covenants: [] };
  const extra = simulateBattle(params, member).events.find((e) => e.modelId === 'equip:gear_天马之耀');
  assert.ok(extra, '未找到天马之耀追加段');
  const atk = calculate(params).panel.atStart.atk;
  // 真实伤害 ×0.3；25% 暴击 ×1.35 → 期望倍率 1.0875
  assert.ok(Math.abs(extra.amount - atk * 0.3 * (1 + 0.25 * 0.35)) < 1e-6,
    `${extra.amount} != ${atk * 0.3 * 1.0875}`);
});

test('装备溅射段继承干员暴击期望（动能轰击弩）', () => {
  const member = gearBuild(1, 'gear_动能轰击弩');
  const profile: ScenarioProfile = {
    ...scenario,
    phases: [{ kind: 'wave', tickRate: 30, duration: 90 }],
    target: { ...scenario.target, def: 0, res: 0 },
  };
  const params = { team: { members: [member] }, scenario: profile, covenantMode: 'manual' as const, covenants: [] };
  const splash = simulateBattle(params, member).events.find((e) => e.modelId === 'equip:gear_动能轰击弩.splash');
  assert.ok(splash, '未找到动能轰击弩溅射段');
  const atk = calculate(params).panel.atStart.atk;
  const perWeight = splash.amount / (splash.hitWeight ?? 1);
  // 装备自身暴击 30%×1.3 → 1.09；干员暴击至少 25%×1.35 → 1.0875
  assert.ok(perWeight > atk * 1.09 * 1.08, `splash perWeight=${perWeight}, atk=${atk}`);
});

test('普通档精二天赋随潜能提升：S1 首段期望倍率 135%→150%', () => {
  const firstHit = (potential: number) => {
    const member: TeamMember = { slotId: 'clem', role: 'subject',
      build: { ...createKitBuild('char_4231_clemnt', 'normal', 1), potential } };
    const profile: ScenarioProfile = { ...scenario,
      phases: [{ kind: 'wave', tickRate: 30, duration: 10 }],
      target: { ...scenario.target, hp: 1e9, def: 0, res: 0 } };
    const params = { team: { members: [member] }, scenario: profile,
      covenantMode: 'manual' as const, covenants: [] };
    const hit = simulateBattle(params, member).events
      .find((e) => e.modelId === 'clemnt.s1.attack' && e.castIndex === 0)!;
    return { hit, atk: calculate(params).panel.atStart.atk };
  };
  // 普通档也是精二：天赋 1 在潜能 2 由 135% 提升到 150%，未降防时按 25% 概率取期望。
  for (const [potential, crit] of [[0, 1.35], [1, 1.35], [2, 1.5], [4, 1.5]] as const) {
    const { hit, atk } = firstHit(potential);
    near(hit.amount, atk * 2.05 * (1 + 0.25 * (crit - 1)));
  }
});
