import assert from 'node:assert/strict';
import test from 'node:test';
import {
  calculate, createKitBuild, kitVariants, DEFAULT_FORMULA, DEFAULT_ROUNDING, store,
} from '../src/index.ts';
import { getOperatorKit } from '../src/data/kits.ts';
import { kitMechanicsFor } from '../src/attack/builtin/operators/registry.ts';
import { simulateTeamBattle } from '../src/engine/battle.ts';
import type { ScenarioProfile, TeamMember } from '../src/index.ts';

const id = 'char_4027_heyak';
const scenario: ScenarioProfile = {
  phases: [{ kind: 'wave', tickRate: 30, duration: 85 }],
  formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING, target: { hp: 1e9, def: 0, res: 0 },
};
const factory = (over: Record<string, unknown> = {}) => kitMechanicsFor('heyak')({
  index: 3, stage: 1, moduleType: 'X',
  effects: { 'attack@min_atk_scale': 2.53, 'attack@max_atk_scale': 3.8, base_attack_time: 1.4 },
  ...over,
});

interface Shot { type: string; scale: number; modelId?: string; pen?: number }
const probe = (targets: number[], elite = false) => {
  const shots: (Shot & { target: number })[] = [];
  let recovered = 0;
  const ctx = {
    time: 0, targets, eliteTarget: elite,
    attack: (target: number, s: Shot) => { shots.push({ ...s, target }); return 1; },
    debuff: () => {}, element: () => {}, bursting: () => false,
    accumulateBurning: () => ({ fired: false }), lastBurningBurst: () => -Infinity,
    snapshotAtk: () => 1000, cardAtk: () => 1000, cold: () => {}, loweredDef: () => false,
    hp: () => 1e9, atk: () => 1000, execute: () => {}, recover: (n: number) => { recovered += n; }, splash: () => targets,
    sp: 0, cost: 4, interval: 1.0, healEvents: false, cast: () => {}, heal: () => {},
    windowEnd: 0, selfAtk: 1000, selfMaxHp: 2000, selfDef: 400, inspire: () => {}, setDust: () => {},
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any;
  return { ctx, shots, recovered: () => recovered };
};

test('霍尔海雅：3 技能 × 普通/精锐无模组/精锐 X·Y·A = 15 种配装，技能黑板已写入', () => {
  assert.equal(kitVariants(id).length, 15);
  const kit = getOperatorKit(id)!;
  assert.deepEqual(kit.bonds, ['arcaneShip', 'preciShip']);
  assert.equal(kit.defaultModule, 'uniequip_002_heyak');
  assert.equal(kit.moduleStage, 1);
  assert.equal(store.skillsForOperator(id).length, 6);
  const s1 = kit.skills[0]![1]!;
  const s2 = kit.skills[1]![1]!;
  const s3 = kit.skills[2]![1]!;
  assert.equal(s1.effects.atk_scale, 2.4);
  assert.equal(s2.effects['attack@atk_scale'], 0.35);
  assert.equal(s3.effects['attack@max_atk_scale'], 3.8);
});

test('普攻：法术、倍率 1，X 模组无视 10 点法抗', () => {
  const p = probe([0]);
  factory({ moduleType: 'X' }).fire(p.ctx, false);
  assert.deepEqual(p.shots.map((s) => [s.type, s.scale, s.modelId, s.pen]),
    [['arts', 1, 'attack.normal', 10]]);
  // 无模组（普通状态）不吃穿透。
  const bare = probe([0]);
  factory({ moduleType: undefined }).fire(bare.ctx, false);
  assert.equal(bare.shots[0]!.pen, 0);
});

test('S1「但为求索」：攻击触发，额外弹 atk_scale；Rank7 可充能 2 次', () => {
  const s1r7 = factory({ index: 1, moduleType: undefined, stage: 0,
    effects: { atk_scale: 2.4, levitate: 3, cnt: 2 } });
  assert.equal(s1r7.attackSkill, true);
  assert.equal(s1r7.chargeCount, 2);
  const p = probe([0]);
  s1r7.fire(p.ctx, true);
  assert.deepEqual(p.shots.map((s) => [s.scale, s.modelId]),
    [[1, 'attack.normal'], [2.4, 'heyak.s1']]);
  // 普通状态下未触发时只有普攻。
  const normal = probe([0]);
  s1r7.fire(normal.ctx, false);
  assert.deepEqual(normal.shots.map((s) => s.modelId), ['attack.normal']);
  const s1r4 = factory({ index: 1, moduleType: undefined, stage: 0,
    effects: { atk_scale: 2.0, cnt: 1 } });
  assert.equal(s1r4.chargeCount, 1);
});

test('S2「群星逶迤」：每次攻击 9 连发，每发 attack@atk_scale', () => {
  const s2 = factory({ index: 2, moduleType: undefined, stage: 0,
    effects: { 'attack@atk_scale': 0.35 } });
  const p = probe([0]);
  s2.fire(p.ctx, true);
  for (let frame = 1; frame <= 8; frame++) {
    p.ctx.time = frame / 20;
    s2.update!(p.ctx, true, 1 / 20);
  }
  assert.equal(p.shots.length, 9);
  assert.ok(p.shots.every((s) => s.scale === 0.35 && s.modelId === 'heyak.s2'));
  // 技能外仍是普通攻击。
  const normal = probe([0]);
  s2.fire(normal.ctx, false);
  assert.deepEqual(normal.shots.map((s) => s.modelId), ['attack.normal']);
});

test('S2：逐帧发射，关技时取消旧攻击协程中未发出的段', () => {
  for (const [kind, tickRate] of [['wave', 30], ['boss', 20]] as const) {
    const build = createKitBuild(id, 'golden', 2);
    const result = simulateTeamBattle({
      team: { members: [{ slotId: 's', role: 'subject', build }] },
      scenario: { ...scenario, phases: [{ kind, tickRate, duration: 28 }] },
      covenantMode: 'manual', covenants: [],
    }).members.get('s')!;
    const shots = result.events.filter((event) => event.modelId === 'heyak.s2');
    const volley = shots.slice(0, 9);
    const spacing = tickRate === 30 ? 2 : 1;
    assert.deepEqual(volley.map((hit) => Math.round((hit.t - volley[0]!.t) * tickRate)),
      Array.from({ length: 9 }, (_, shot) => shot * spacing));
    assert.ok(volley.every((hit) => hit.castIndex === 0 && hit.primaryAttack));
    const skillEnd = result.main.windows[0]!.end;
    assert.ok(shots.every((hit) => hit.castIndex !== 0 || hit.t < skillEnd));
  }
});

test('S2 双帧率分别锁定普攻中断、首发前摇、末轮截断和普攻冷却恢复', () => {
  for (const [tickRate, speed, lastNormal, first, last, count, resumed] of [
    [20, 100, 168, 210, 506, 90, 553],
    [30, 100, 253, 315, 763, 90, 830],
    [20, 600, 198, 205, 520, 206, 525],
    [30, 600, 299, 308, 774, 171, 788],
  ] as const) {
    const member: TeamMember = { slotId: 's', role: 'subject', build: createKitBuild(id, 'golden', 2, null) };
    const result = simulateTeamBattle({
      team: { members: [member] }, covenantMode: 'manual',
      customBuffs: [{ id: 'speed', kind: 'aspd', value: speed - 100, scope: { mode: 'all' } }],
      scenario: { ...scenario, phases: [{ kind: tickRate === 20 ? 'boss' : 'wave', tickRate, duration: 32 }] },
    }).members.get('s')!;
    const frames = (model: string) => result.events.filter(e => e.modelId === model).map(e => Math.round(e.t * tickRate));
    const normal = frames('attack.normal');
    const skill = frames('heyak.s2');
    assert.equal(result.main.windows[0]!.start, 10);
    assert.equal(result.main.windows[0]!.end, tickRate === 20 ? 26.05 : 26);
    assert.equal(normal.filter(f => f < first).at(-1), lastNormal);
    assert.equal(normal.find(f => f >= first), resumed);
    assert.deepEqual([skill[0], skill.at(-1), skill.length], [first, last, count]);
  }
});

test('S2 即使卸载中断标志为 0，关技同帧也不发出下一段', () => {
  const s2 = factory({ index: 2, effects: { 'attack@atk_scale': 0.35 } });
  const p = probe([0]);
  s2.fire(p.ctx, true);
  p.ctx.time = 0.05;
  s2.update!(p.ctx, true, 0.05);
  assert.equal(p.shots.length, 2);
  p.ctx.time = 0.1;
  s2.skillFinished!(p.ctx);
  s2.update!(p.ctx, false, 0.05);
  assert.equal(p.shots.length, 2);
  p.ctx.time = 1;
  s2.update!(p.ctx, true, 0.05);
  assert.equal(p.shots.length, 2);
});

test('S2 首领轮查表安排首发和八次追加，582 攻速跨入 14 帧循环', () => {
  const build = createKitBuild(id, 'golden', 2, null);
  for (const [speed, first, cycle] of [[100, 10, 32], [581, 6, 15], [582, 5, 14], [600, 5, 14]] as const) {
    const result = simulateTeamBattle({
      team: { members: [{ slotId: 's', role: 'subject', build }] },
      scenario: { ...scenario, phases: [{ kind: 'boss', tickRate: 20, duration: 18 }] },
      covenantMode: 'manual',
      customBuffs: [
        { id: 'ready', kind: 'initialSp', value: 10, scope: { mode: 'all' } },
        { id: 'aspd', kind: 'aspd', value: speed - 100, scope: { mode: 'all' } },
      ],
    }).members.get('s')!;
    const shots = result.events.filter(({ modelId, castIndex }) => modelId === 'heyak.s2' && castIndex === 0);
    assert.equal(result.main.casts[0], 0);
    assert.equal(result.panel.inSkill?.intervalSource, 'profile');
    assert.equal(result.panel.inSkill?.intervalFrames, cycle);
    assert.deepEqual(shots.slice(0, 18).map(({ t }) => Math.round(t * 20)),
      Array.from({ length: 18 }, (_, index) => first + index % 9 + Math.floor(index / 9) * cycle));
  }
});

test('Y 模组低于半血才施加法术脆弱，三档分别为 0%、10%、20%', () => {
  for (const [moduleStage, multiplier] of [[1, 1], [2, 1.1], [3, 1.2]] as const) {
    const build = { ...createKitBuild(id, 'golden', 2, 'uniequip_003_heyak'), moduleStage };
    const run = (hp: number) => simulateTeamBattle({
      team: { members: [{ slotId: 's', role: 'subject', build }] },
      scenario: { ...scenario, target: { ...scenario.target, hp },
        phases: [{ kind: 'wave', tickRate: 30, duration: 6 }] },
      covenantMode: 'manual', covenants: [],
    }).members.get('s')!.events;
    // 普攻首发 F13，第四次 F157，需超过原 5 秒观测窗。
    const baseDamage = run(1e9)[0]!.amount;
    const damage = run(4 * baseDamage).map((hit) => hit.amount);
    assert.deepEqual(damage, [baseDamage, baseDamage, baseDamage, baseDamage * multiplier]);
  }
});

test('S3「博览者的狂语」：攻击间隔 +1.4，单体取 max_atk_scale', () => {
  const s3 = factory({ index: 3, moduleType: undefined, stage: 0,
    effects: { 'attack@min_atk_scale': 2.53, 'attack@max_atk_scale': 3.8, base_attack_time: 1.4 } });
  assert.deepEqual(s3.activeModifiers!(0).map((m) => [m.k, m.v]), [['intervalAdd', 1.4]]);
  const p = probe([0]);
  s3.fire(p.ctx, true);
  assert.deepEqual(p.shots.map((s) => [s.scale, s.modelId]), [[3.8, 'heyak.s3']]);
});

test('S3 首击按 Skill_3_Begin 0.2667s + 0.5s 前摇延迟，前摇内出手不丢失', () => {
  const build = createKitBuild(id, 'golden', 3);
  const trace = simulateTeamBattle({
    team: { members: [{ slotId: 's', role: 'subject', build: { ...build, ownCultivation: 'none' } }] },
    covenantMode: 'manual', covenants: [],
    scenario: { ...scenario, target: { ...scenario.target, hp: Infinity },
      phases: [{ kind: 'wave', tickRate: 20, duration: 40 }] },
  }).members.get('s')!;
  const cast = trace.main.casts[0]!;
  const hits = trace.events.filter((e) => e.modelId === 'heyak.s3' && e.castIndex === 0);
  assert.equal(Math.round((hits[0]!.t - cast) * 20), Math.ceil((0.26666666666666666 + 0.5) * 20));
  assert.ok(hits.length >= 2);
});

test('Y 模组：普攻命中精英/领袖回 1 技力，技能内不回；X/A 带 10 法穿', () => {
  const y = factory({ index: 2, moduleType: 'Y' });
  const elite = probe([0], true);
  y.fire(elite.ctx, false);
  assert.equal(elite.recovered(), 1);
  const skill = probe([0], true);
  y.fire(skill.ctx, true);
  assert.equal(skill.recovered(), 0);
  const a = probe([0]);
  factory({ index: 2, moduleType: 'A' }).fire(a.ctx, true);
  assert.ok(a.shots.every((s) => s.pen === 10));
});

test('模拟层：三个技能的伤害来源可分辨，且每个配装都能跑通', () => {
  const member = (skill: 1 | 2 | 3, state: 'normal' | 'golden' = 'golden'): TeamMember =>
    ({ slotId: 's', role: 'subject', build: createKitBuild(id, state, skill) });
  for (const skill of [1, 2, 3] as const) {
    const report = calculate({ team: { members: [member(skill)] }, scenario, bucketSeconds: 0 });
    assert.ok(Number.isFinite(report.metrics.battleDps));
    assert.ok(report.byModel.some(({ modelId }) => modelId === 'attack.normal'));
  }
  const s2 = calculate({ team: { members: [member(2)] }, scenario, bucketSeconds: 0 });
  assert.ok(s2.byModel.some(({ modelId }) => modelId === 'heyak.s2'));
  const s3 = calculate({ team: { members: [member(3)] }, scenario, bucketSeconds: 0 });
  assert.ok(s3.byModel.some(({ modelId }) => modelId === 'heyak.s3'));
  for (const v of kitVariants(id)) {
    const report = calculate({ team: { members: [{ slotId: 's', role: 'subject', build: v.build }] }, scenario, bucketSeconds: 0 });
    assert.ok(Number.isFinite(report.metrics.battleDps), v.id);
    assert.equal(report.panel?.frame.atk, store.getStatFrameLoosely(id, v.build.elite, v.build.level)!.atk +
      (v.attributes?.atk ?? 0), v.id);
  }
});
