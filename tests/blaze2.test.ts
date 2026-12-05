import test from 'node:test';
import assert from 'node:assert/strict';
import { describeModel } from '../src/data/source-labels.ts';
import { simulateBattle } from '../src/engine/battle.ts';
import type { CalculateInput } from '../src/engine/evaluate.ts';
import { calculate, createKitBuild, DEFAULT_FORMULA, DEFAULT_ROUNDING } from '../src/index.ts';
import type { ScenarioProfile } from '../src/domain/scenario.ts';
import type { TeamMember } from '../src/domain/team.ts';

const scenario: ScenarioProfile = {
  phases: [{ kind: 'boss', duration: 120, tickRate: 30 }],
  target: { size: 'boss', hp: Infinity, def: 300, res: 25 },
  formula: DEFAULT_FORMULA,
  rounding: DEFAULT_ROUNDING,
};
const blaze = (skill: 1 | 2 | 3, state: 'normal' | 'golden' = 'golden',
  module: 'X' | 'Y' | null = null, stage: 0 | 1 | 2 | 3 = 3): TeamMember => ({
  slotId: 'blaze', role: 'subject',
  build: { ...createKitBuild('char_1040_blaze2', state, skill,
    module ? (module === 'X' ? 'uniequip_002_blaze2' : 'uniequip_003_blaze2') : null), moduleStage: stage },
});
const input = (member: TeamMember, profile = scenario, extra: readonly TeamMember[] = []): CalculateInput =>
  ({ team: { members: [member, ...extra] }, scenario: profile, covenantMode: 'manual' });
const run = (m: TeamMember, profile = scenario, extra: readonly TeamMember[] = []) =>
  simulateBattle(input(m, profile, extra), m);
const near = (actual: number, expected: number) =>
  assert.ok(Math.abs(actual - expected) < 1e-8, `${actual} != ${expected}`);

test('烛煌普攻、普通和精锐面板按精二等级与两套模组逐档计算', () => {
  const normal = run(blaze(1, 'normal', 'X'));
  assert.equal(normal.panel.frame.atk, 556);
  assert.equal(normal.panel.atStart.atk, 612);
  near(normal.events[0]!.amount, 612 * 0.75);
  near(normal.events[1]!.t - normal.events[0]!.t, 1.6);
  const white = Math.round(556 + 106 * 59 / 89);
  for (const [module, extras, atk] of [
    ['X', [52, 66, 82], [746, 761, 779]],
    ['Y', [58, 72, 87], [752, 768, 784]],
  ] as const) {
    for (const [i, stage] of ([1, 2, 3] as const).entries()) {
      const { panel, warnings } = run(blaze(3, 'golden', module, stage));
      near(panel.frame.atk, white + extras[i]!);
      near(panel.atStart.atk, atk[i]!);
      near(panel.inSkill!.interval, 0.3);
      near(panel.inSkill!.atk, atk[i]! * 1.85);
      assert.ok(!warnings.some((warning) => warning.includes('粗模')));
    }
  }
  const defaultBuild = createKitBuild('char_1040_blaze2', 'golden');
  assert.equal(defaultBuild.skillIndex, 3);
  near(run({ ...blaze(3), build: defaultBuild }).panel.frame.atk, white + 82);
});

test('S1 施加快照火圈，普通档 20 跳，火圈期间可攻击和回技', () => {
  const first = run(blaze(1, 'normal'));
  const cast = first.main.casts[0]!;
  const aura = first.events.filter((e) => e.castIndex === 0 && e.modelId === 'blaze2.s1.aura');
  assert.equal(aura.length, 20);
  near(first.main.casts[1]! - cast, 22 + 38 / 30);
  near(aura[0]!.t - cast, 1 + 14 / 30);
  near(aura.at(-1)!.t - cast, 20 + 14 / 30);
  near(aura[0]!.amount, 612 * 0.46 * 0.75);
  assert.ok(first.events.some((e) => e.castIndex === 0 && e.modelId === 'blaze2.attack'));
  const at20 = run(blaze(1, 'normal'), { ...scenario, phases: [{ kind: 'boss', duration: 45, tickRate: 20 }] });
  near(at20.main.windows[0]!.end, 40.5);
  near(at20.events.filter((e) => e.castIndex === 0 && e.modelId === 'blaze2.s1.aura').at(-1)!.t, 40.5);

  const x3 = run(blaze(1, 'golden', 'X'), { ...scenario, target: { ...scenario.target, size: 'normal', res: 0 } });
  const burst = x3.events.find((e) => e.modelId === 'blaze2.burning')!;
  const ticks = x3.events.filter((e) => e.castIndex === 0 && e.modelId === 'blaze2.s1.aura');
  near(burst.t, ticks[7]!.t);
  near(ticks[7]!.amount, 779 * 0.55);
  near(ticks[8]!.amount, 779 * 0.55);
  near(x3.events.find((e) => e.modelId === 'blaze2.t1')!.amount, 779 * 1.1 * 4.2 * 1.1);
});

test('S1 以范围内生命最高的队友为中心，烛煌退场后仍可结算', () => {
  const u = { ...blaze(1, 'normal'), pos: { row: 0, col: 0 } };
  const ally: TeamMember = {
    slotId: 'saria', role: 'support', pos: { row: 0, col: 2 },
    build: createKitBuild('char_202_demkni', 'golden', 1),
  };
  const r = run(u, { ...scenario, battle: {
    targetPositions: [{ row: 0, col: 0 }, { row: 0, col: 3 }],
    events: [{ at: 23, kind: 'knockout', slotId: u.slotId }],
  } }, [ally]);
  const ticks = r.events.filter((e) => e.modelId === 'blaze2.s1.aura');
  assert.equal(ticks.length, 20);
  near(ticks.at(-1)!.t, 40 + 14 / 30);
  near(ticks.at(-1)!.amount, 612 * 0.46 * 0.75);
});

test('S2 主击、地块法伤、灼燃阈值与破抗分别结算', () => {
  const r = run(blaze(2, 'normal'));
  const cast = r.main.casts[0]!;
  const first = r.events.filter((e) => e.castIndex === 0);
  const hits = first.filter((e) => e.modelId === 'blaze2.s2.attack');
  const dots = first.filter((e) => e.modelId === 'blaze2.s2.trail');
  const skillAtk = 612 * 1.9;
  near(r.panel.inSkill!.interval, 2.5);
  assert.equal(hits.length, 14);
  assert.equal(dots.length, 35);
  near(hits[0]!.t - cast, 23 / 30);
  near(hits[1]!.t - hits[0]!.t, 2.5);
  near(hits[0]!.amount, skillAtk * 0.75);
  near(dots[0]!.t, hits[0]!.t);
  near(dots[0]!.amount, skillAtk * 0.35 * 0.75);
  const burst = first.find((e) => e.modelId === 'blaze2.burning')!;
  const ticksToBurst = Math.ceil(2000 / (skillAtk * 0.35 * 0.75 * 0.3));
  near(burst.t, dots[0]!.t + ticksToBurst - 1);
  near(burst.amount, 7000);
  near(dots[ticksToBurst]!.amount, skillAtk * 0.35 * 0.95);
  near(first.find((e) => e.modelId === 'blaze2.t1')!.amount, skillAtk * 3.5);
  assert.ok(dots.at(-1)!.t < r.main.windows[0]!.end);
  near(r.main.selfLifeLoss, 20 * 0.05);
});

test('X1 至 X3 同档验证元素爆发增伤、天赋倍率和攻击力乘区', () => {
  for (const [stage, atk, talent, bonus] of [[1, 746, 3.5, 0], [2, 761, 3.9, 0.05], [3, 779, 4.2, 0.1]] as const) {
    const r = run(blaze(2, 'golden', 'X', stage), {
      ...scenario, target: { ...scenario.target, elementRes: 50 },
    });
    const burst = r.events.find((e) => e.modelId === 'blaze2.burning')!;
    assert.equal(burst.amount, 3500);
    const proc = r.events.find((e) => e.modelId === 'blaze2.t1')!;
    near(proc.t, burst.t);
    near(proc.amount, atk * (2.2 + bonus) * talent * 1.1 * 0.5);
    const dot = r.events.find((e) => e.modelId === 'blaze2.s2.trail' && e.t > burst.t)!;
    near(dot.amount, atk * (2.2 + bonus) * 0.35 * 0.95 * 1.1);
  }
});

test('S3 无灼燃时只结算主击，18／21 发与单领袖理论周期 DPS 能手算', () => {
  for (const [state, atk, scale, count] of [['normal', 612, 1.7, 18], ['golden', 689, 1.85, 21]] as const) {
    const m = blaze(3, state);
    const r = run(m);
    const cast = r.main.casts[0]!;
    const hits = r.events.filter((e) => e.castIndex === 0 && e.modelId === 'blaze2.s3.attack');
    assert.equal(hits.length, count);
    near(hits[0]!.t - cast, 0.4 + 0.3);
    near(hits[1]!.t - hits[0]!.t, 0.3);
    near(hits.at(-1)!.amount, atk * scale * 0.75);
    assert.ok(!r.events.some((e) => e.byType.element > 0));
  }
  const report = calculate(input(blaze(3)));
  const mainHit = 689 * 1.85 * 0.75;
  near(report.skillDamage!.dph!, mainHit);
  near(report.metrics.period, 34 + 0.4 + 21 * 0.3);
  near(report.metrics.cycleDps, (21 * mainHit + 22 * 689 * 0.75) / 40.7);
});

test('S3 首领战按技能帧表发射，并在末发落地时结束', () => {
  const profile: ScenarioProfile = { ...scenario, phases: [{ kind: 'boss', duration: 40, tickRate: 20 }] };
  for (const [state, aspd, frames, count] of [
    ['normal', 100, 6, 18], ['golden', 240, 4, 21], ['golden', 258, 3, 21], ['golden', 600, 3, 21],
  ] as const) {
    const member = blaze(3, state);
    const r = simulateBattle({ ...input(member, profile), customBuffs: [
      { id: 'aspd', kind: 'aspd', value: aspd - 100, scope: { mode: 'all' } },
    ] }, member);
    assert.equal(r.panel.inSkill?.intervalSource, 'table');
    assert.equal(r.panel.inSkill?.intervalFrames, frames);
    const hits = r.events.filter(({ castIndex, modelId }) => castIndex === 0 && modelId === 'blaze2.s3.attack');
    assert.equal(hits.length, count);
    assert.deepEqual(hits.map(({ t }) => Math.round((t - hits[0]!.t) * 20)),
      Array.from({ length: count }, (_, i) => i * frames));
    near(r.main.windows[0]!.end, hits.at(-1)!.t);
  }
});

test('S3 灼燃补两发，主击引爆的当发没有元素段，后续命中先元素再法术', () => {
  const m = blaze(3, 'golden', 'X');
  const equipped: TeamMember = { ...m, build: { ...m.build,
    equipment: [{ source: 'slot', itemId: 'gear_灼燃维式重锤', grade: 2 }],
  } };
  const r = run(equipped);
  const events = r.events.filter((e) => e.castIndex === 0);
  const hits = events.filter((e) => e.modelId === 'blaze2.s3.attack');
  const procIndex = events.findIndex((e) => e.modelId === 'blaze2.s3.element');
  assert.equal(hits.length, 23);
  assert.deepEqual(events.slice(procIndex - 3, procIndex + 2).map((e) => e.modelId),
    ['blaze2.s3.attack', 'equipment:burning', 'blaze2.t1', 'blaze2.s3.element', 'blaze2.s3.attack']);
  near(events[procIndex]!.t - events[procIndex - 1]!.t, 0.3);
  near(events[procIndex]!.amount, 779 * (1 + 0.85 + 0.5 + 0.1) * 0.7 * 1.1);
  near(r.main.windows[0]!.end, 18 + 0.4 + 23 * 0.3);
});

test('X 与 Y 的特性承认队友触发的侵蚀，Y 各档每秒多回 0.2 技力', () => {
  const ally: TeamMember = { slotId: 'clem', role: 'support', build: createKitBuild('char_4231_clemnt', 'golden', 2) };
  const baseline = run(blaze(3), scenario, [ally]);
  near(baseline.main.casts[1]!, 58.7);
  const x = run(blaze(3, 'golden', 'X', 1), scenario, [ally]);
  near(x.events.find((e) => e.t === 26.3)!.amount, 746 * 0.75 * 1.1);
  assert.ok(!x.events.some((e) => e.modelId === 'blaze2.t1' || e.modelId === 'blaze2.s3.element'));
  for (const stage of [1, 2, 3] as const) {
    const y = run(blaze(3, 'golden', 'Y', stage), scenario, [ally]);
    near(y.main.casts[0]!, 18);
    near(y.main.casts[1]!, 58.7 - 28 / 30);
    assert.ok(!y.events.some((e) => e.modelId === 'blaze2.t1'));
  }
});

test('卫戍特质对启用的盟约逐次加层，精锐单回合最多 24 层，同格地块只生效一次', () => {
  const m = blaze(2);
  const profile: ScenarioProfile = { ...scenario, phases: [{ kind: 'boss', duration: 55, tickRate: 30 }],
    battle: { targetPositions: Array.from({ length: 13 }, () => ({ row: 0, col: 0 })) },
  };
  const params: CalculateInput = { ...input(m, profile), covenants: [
    { id: 'yanShip', stacks: 0, active: true, contributors: 3 },
    { id: 'victoriaShip', stacks: 0, active: false, contributors: 1 },
  ] };
  const r = simulateBattle(params, m);
  const trails = r.events.filter((e) => e.modelId === 'blaze2.s2.trail');
  assert.equal(trails.filter((e) => e.t === trails[0]!.t).length, 13);
  assert.equal(r.events.filter((e) => e.modelId === 'blaze2.burning').length, 13);
  const hits = r.events.filter((e) => e.modelId === 'blaze2.s2.attack');
  near(hits[0]!.amount, 689 * (1 + 1.2 + 0.23) * 0.75);
  near(hits.at(-1)!.amount, 689 * (1 + 1.2 + 0.23 + 24 * 0.009) * 0.75);
  for (const event of r.events) assert.ok(!describeModel(event.modelId).includes('未知来源'));
});
