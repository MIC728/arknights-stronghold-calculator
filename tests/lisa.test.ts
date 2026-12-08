import assert from 'node:assert/strict';
import test from 'node:test';
import {
  calculate, createKitBuild, kitVariants, DEFAULT_FORMULA, DEFAULT_ROUNDING, store,
} from '../src/index.ts';
import { getOperatorKit } from '../src/data/kits.ts';
import { kitMechanicsFor } from '../src/attack/builtin/operators/registry.ts';
import { simulateBattle } from '../src/engine/battle.ts';
import { buildTargetTimeline } from '../src/engine/target.ts';
import { ALWAYS, type TargetModifierDraft } from '../src/domain/target.ts';
import type { ScenarioProfile, TeamMember } from '../src/index.ts';

const id = 'char_358_lisa';
const scenario: ScenarioProfile = {
  phases: [{ kind: 'wave', tickRate: 30, duration: 120 }],
  formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING, target: { hp: 1e9, def: 0, res: 0 },
};
const member = (skill: 1 | 2 | 3, state: 'normal' | 'golden' = 'golden'): TeamMember =>
  ({ slotId: 's', role: 'subject', build: createKitBuild(id, state, skill) });
const run = (skill: 1 | 2 | 3, state: 'normal' | 'golden' = 'golden', over: Partial<ScenarioProfile> = {}) =>
  calculate({ team: { members: [member(skill, state)] }, scenario: { ...scenario, ...over }, bucketSeconds: 0 });
const model = (report: ReturnType<typeof run>, key: string) =>
  report.byModel.find((m) => m.modelId === key);

interface Shot { type: string; scale: number; modelId?: string }
const probe = (targets: number[]) => {
  const shots: (Shot & { target: number })[] = [];
  const stops: [number, number][] = [];
  const ctx = {
    time: 0, targets, eliteTarget: false,
    attack: (target: number, s: Shot) => { shots.push({ ...s, target }); return 1; },
    debuff: () => {}, element: () => {}, bursting: () => false,
    accumulateBurning: () => ({ fired: false }), lastBurningBurst: () => -Infinity,
    snapshotAtk: () => 1000, cardAtk: () => 1000, cold: () => {},
    stop: (target: number, sec: number) => { stops.push([target, sec]); },
    loweredDef: () => false, hp: () => 1e9, atk: () => 1000, execute: () => {}, recover: () => {},
    splash: () => targets, sp: 0, cost: 20, interval: 1.9, healEvents: false,
    cast: () => {}, heal: () => {}, windowEnd: 0, selfAtk: 1000, selfMaxHp: 2000, selfDef: 400,
    inspire: () => {}, setDust: () => {},
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any;
  return { ctx, shots, stops };
};
const factory = (over: Record<string, unknown> = {}) => kitMechanicsFor('lisa')({
  index: 1, stage: 1, moduleType: 'X',
  effects: { atk: 0.6, attack_speed: 15, 'attack@max_target': 2, scale_delta_to_one: 1.7 },
  talents: { sp_recovery_per_sec: 0.4, damage_scale: 1.2, atk: 1.0 },
  ...over,
});

test('铃兰：3 技能 × 普通/精锐无模组/精锐 X·Y = 12 种配装，数据已写入', () => {
  assert.equal(kitVariants(id).length, 12);
  const kit = getOperatorKit(id)!;
  assert.deepEqual(kit.bonds, ['siracusaShip', 'docShip']);
  assert.equal(kit.defaultModule, 'uniequip_002_lisa');
  assert.equal(kit.talents!.normal.damage_scale, 1.2);
  assert.equal(kit.talents!.normal.sp_recovery_per_sec, 0.4);
  assert.equal(kit.skills[0]![1]!.effects.atk, 0.6);
  assert.equal(kit.skills[1]![1]!.effects['attack@max_target'], 2);
  assert.equal(kit.skills[2]![1]!.effects.scale_delta_to_one, 1.7);
  assert.equal(store.skillsForOperator(id).length, 6);
});

test('普攻：法术、倍率 1、挂 0.8s 停顿', () => {
  const p = probe([0]);
  factory({ index: 1 }).fire(p.ctx, false);
  assert.deepEqual(p.shots.map((s) => [s.type, s.scale, s.modelId]), [['arts', 1, 'attack.normal']]);
  assert.deepEqual(p.stops, [[0, 0.8]]);
});

test('S1：atk +60%、攻速 +15；命中挂停顿', () => {
  const s1 = factory({ index: 1 });
  assert.deepEqual(s1.activeModifiers!(0).map((m) => [m.k, m.v]), [['atkPct', 60], ['aspd', 15]]);
  const p = probe([0]);
  s1.fire(p.ctx, true);
  assert.deepEqual(p.shots.map((s) => [s.scale, s.modelId]), [[1, 'lisa.s1']]);
  assert.deepEqual(p.stops, [[0, 0.8]]);
});

test('S2：atk +30%，同时攻击 2 个目标，各自挂停顿', () => {
  const s2 = factory({ index: 2, effects: { atk: 0.3, 'attack@max_target': 2 } });
  assert.deepEqual(s2.activeModifiers!(0).map((m) => [m.k, m.v]), [['atkPct', 30]]);
  const p = probe([0, 1, 2]);
  s2.fire(p.ctx, true);
  assert.deepEqual(p.shots.map((s) => [s.target, s.scale, s.modelId]),
    [[0, 1, 'lisa.s2'], [1, 1, 'lisa.s2']]);
  assert.deepEqual(p.stops, [[0, 0.8], [1, 0.8]]);
});

test('S3：停止攻击，范围内敌人持续停顿，脆弱 ×1.7（34%）且要求停顿标记', () => {
  const s3 = factory({ index: 3 });
  assert.equal(s3.canAttack!(true), false);
  assert.equal(s3.canAttack!(false), true);
  const p = probe([0, 1]);
  s3.start!(p.ctx);
  assert.deepEqual(p.stops, [[0, 0.8], [1, 0.8]]);
  const mods = s3.targetModifiers!({ active: true, hpRatio: 0.5 });
  assert.equal(mods[0]!.k, 'fragility');
  assert.ok(Math.abs(mods[0]!.v - 34) < 1e-9);
  assert.equal(mods[0]!.name, 'lisa.talent');
  assert.deepEqual(mods[0]!.requires, ['stopped']);
  assert.ok(Math.abs(s3.targetModifiers!({ active: false, hpRatio: 0.5 })[0]!.v - 20) < 1e-9);
});

test('Y 模组：停顿 1.2s、脆弱 21/22%、自身攻击 ×0.95/×0.92；X 模组攻击 +6/+9%', () => {
  const y2 = factory({ index: 1, moduleType: 'Y', stage: 2 });
  const p = probe([0]);
  y2.fire(p.ctx, false);
  assert.deepEqual(p.stops, [[0, 1.2]]);
  assert.ok(Math.abs(y2.targetModifiers!({ active: false, hpRatio: 0.5 })[0]!.v - 21) < 1e-9);
  assert.deepEqual(y2.traitModifiers!({
    state: 'golden', at: 0, alliesInRange: () => 0, stacks: () => 0, blocking: false,
  }).map((m) => [m.k, m.v]), [['atkPct', -5]]);
  const y3 = factory({ index: 1, moduleType: 'Y', stage: 3 });
  assert.ok(Math.abs(y3.targetModifiers!({ active: false, hpRatio: 0.5 })[0]!.v - 22) < 1e-9);
  assert.deepEqual(y3.traitModifiers!({
    state: 'golden', at: 0, alliesInRange: () => 0, stacks: () => 0, blocking: false,
  }).map((m) => [m.k, m.v]), [['atkPct', -8]]);
  const x3 = factory({ index: 1, moduleType: 'X', stage: 3 });
  assert.deepEqual(x3.traitModifiers!({
    state: 'golden', at: 0, alliesInRange: () => 0, stacks: () => 0, blocking: false,
  }).map((m) => [m.k, m.v]), [['atkPct', 9]]);
});

test('天赋 1「技力光环·辅助」：辅助自然回技 +0.4/s，X 模组自身 +0.2/s', () => {
  const s1 = factory({ index: 1, moduleType: undefined, stage: 0 });
  const ctx = (profession: string, self = false) => ({ active: false, profession, inRange: false, self });
  assert.equal(s1.auraSpPerSecond!(ctx('SUPPORT')), 0.4);
  assert.equal(s1.auraSpPerSecond!(ctx('SNIPER')), 0);
  // X 模组自身额外 +0.2/s；对别的辅助仍然只给 0.4。
  const x = factory({ index: 1, moduleType: 'X', stage: 1 });
  assert.ok(Math.abs(x.auraSpPerSecond!(ctx('SUPPORT', true)) - 0.6) < 1e-9);
  assert.ok(Math.abs(x.auraSpPerSecond!(ctx('SUPPORT', false)) - 0.4) < 1e-9);
});

test('引擎 requires：目标没有停顿标记时脆弱不生效，有标记才生效', () => {
  const draft: TargetModifierDraft = {
    k: 'fragility', v: 20, name: 'lisa.talent', src: 'talent:lisa', uptime: ALWAYS, requires: ['stopped'],
  };
  const base = { hp: 1e9, def: 0, res: 0 };
  assert.equal(buildTargetTimeline(base, [draft], []).at(0).fragility.arts, 0);
  assert.equal(buildTargetTimeline(base, [draft],
    [{ flag: 'stopped', src: '停顿', end: 1 }]).at(0).fragility.arts, 20);
  assert.equal(buildTargetTimeline(base, [draft],
    [{ flag: 'stopped', src: '停顿', end: 1 }]).at(2).fragility.arts, 0);
});

test('模拟层：S1/S2 的同一击吃到 20% 脆弱（先挂停顿再结算）', () => {
  const s1 = run(1);
  const atk = s1.panel!.inSkill!.atk;
  const m = model(s1, 'lisa.s1')!;
  assert.ok(Math.abs(m.damage / m.hits - atk * 1.2) < 1e-6);
  const s2 = run(2);
  const atk2 = s2.panel!.inSkill!.atk;
  const m2 = model(s2, 'lisa.s2')!;
  assert.ok(Math.abs(m2.damage / m2.hits - atk2 * 1.2) < 1e-6);
  // S3 不产伤害。
  assert.equal(model(run(3), 'lisa.s3'), undefined);
});

test('铃兰带 S3 时，技能外普攻触发叙拉古并计入整场伤害', () => {
  const subject = member(3);
  const input = {
    team: { members: [subject] }, scenario, covenantMode: 'manual' as const,
    covenants: [{ id: 'siracusaShip', active: true, stacks: 999, contributors: 6 }],
  };
  const trace = simulateBattle(input, subject);
  const [first] = trace.main.windows;
  assert.ok(first?.complete);
  const attacks = trace.events.filter((event) => event.modelId === 'attack.normal');
  assert.ok(attacks.some((event) => event.t < first.start));
  assert.ok(attacks.some((event) => event.t >= first.end));
  assert.ok(attacks.every((event) => trace.main.windows.every(({ start, end }) => event.t < start || event.t >= end)));

  const procs = trace.events.filter((event) => event.modelId === 'covenant:siracusaShip');
  assert.deepEqual(procs.map(({ t, hitWeight }) => [t, hitWeight]), attacks.map(({ t }) => [t, 0.03]));
  const report = calculate(input);
  const procDamage = procs.reduce((sum, event) => sum + event.amount, 0);
  assert.equal(model(report, 'covenant:siracusaShip')!.damage, procDamage);
  assert.ok(procDamage > 0 && report.metrics.battleDamage > procDamage);
});

test('所有配装都能跑通，warning 覆盖停顿/脆弱/SP 光环', () => {
  for (const v of kitVariants(id)) {
    const report = calculate({
      team: { members: [{ slotId: 's', role: 'subject', build: v.build }] }, scenario, bucketSeconds: 0,
    });
    assert.ok(Number.isFinite(report.metrics.battleDps), v.id);
  }
  const report = run(1);
  assert.ok(report.warnings.some((w) => w.includes('停顿')));
  assert.ok(report.warnings.some((w) => w.includes('脆弱')));
  assert.ok(report.warnings.some((w) => w.includes('技力光环')));
});
