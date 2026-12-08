import assert from 'node:assert/strict';
import test from 'node:test';
import {
  kitVariants, calculate, createKitBuild, DEFAULT_FORMULA, DEFAULT_ROUNDING,
} from '../src/index.ts';
import { getOperatorKit } from '../src/data/kits.ts';
import { kitMechanicsFor } from '../src/attack/builtin/operators/registry.ts';
import { simulateTeamBattle } from '../src/engine/battle.ts';
import type { ScenarioProfile, TeamMember } from '../src/index.ts';

const id = 'char_332_archet';
const scenario: ScenarioProfile = {
  phases: [{ kind: 'wave', tickRate: 30, duration: 85 }],
  formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING, target: { hp: 1e9, def: 0, res: 0 },
};
const factory = (over: Record<string, unknown> = {}) => kitMechanicsFor('archet')({
  index: 3, stage: 1, moduleType: 'Y',
  effects: { atk: 0.15, 'attack@times': 3, 'attack@max_target': 2 }, talents: { interval: 2.5, sp: 7 },
  ...over,
});
const aura = (over: Record<string, unknown> = {}) =>
  factory(over).auraSpInterval!({ profession: 'SNIPER', self: false, inRange: true, active: false, ...over } as never);

interface Shot { type: string; scale: number; modelId?: string }
const probe = (targets: number[]) => {
  const shots: (Shot & { target: number })[] = [];
  const ctx = {
    time: 0, targets, eliteTarget: false,
    attack: (target: number, s: Shot) => { shots.push({ ...s, target }); return 1; },
    debuff: () => {}, element: () => {}, bursting: () => false,
    accumulateBurning: () => ({ fired: false }), lastBurningBurst: () => -Infinity,
    snapshotAtk: () => 1000, cardAtk: () => 1000, cold: () => {}, loweredDef: () => false,
    hp: () => 1e9, atk: () => 1000, execute: () => {}, recover: () => {}, splash: () => targets,
    sp: 0, cost: 4, interval: 1.0, healEvents: false, cast: () => {}, heal: () => {},
    windowEnd: 0, selfAtk: 1000, selfMaxHp: 2000, selfDef: 400, inspire: () => {}, setDust: () => {},
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any;
  return { ctx, shots };
};
const traitCtx = { state: 'golden', snowLayers: 0, at: 0, alliesInRange: () => 0, stacks: () => 0, blocking: false } as const;

test('空弦：3 技能 × 普通/精锐无模组/精锐 Y·X·A = 15 种配装', () => {
  assert.equal(kitVariants(id).length, 15);
  const kit = getOperatorKit(id)!;
  assert.deepEqual(kit.bonds, ['preciShip', 'visiShip']);
  assert.equal(kit.defaultModule, 'uniequip_002_archet');
  assert.equal(kit.moduleStage, 1);
  assert.equal(kit.talents!.golden.interval, 2.5);
});

test('兰登战术：只对狙击的攻击回复技能回技，多空弦叠加，X 模组自身加速', () => {
  assert.equal(aura({ profession: 'SNIPER' }), 2.5);
  assert.equal(aura({ profession: 'CASTER' }), 0);
  // X 模组 Stg.2：所有狙击 2.3s，场上另有狙击时自身 2.0s。
  assert.equal(aura({ moduleType: 'X', stage: 2, professionCount: () => 2 }), 2.3);
  assert.equal(aura({ moduleType: 'X', stage: 2, self: true, professionCount: () => 2 }), 2.0);
  assert.equal(aura({ moduleType: 'X', stage: 2, self: true, professionCount: () => 1 }), 2.3);
  assert.equal(aura({ moduleType: 'X', stage: 3, self: true, professionCount: () => 2 }), 1.8);
});

test('兰登战术在各自的周期整点回技，普通 S2 前三次开技只用整点回技', () => {
  const build = createKitBuild(id, 'normal', 2);
  const result = simulateTeamBattle({
    team: { members: [{ slotId: 'a', role: 'subject', build }] },
    scenario, covenantMode: 'manual', covenants: [],
  }).members.get('a')!;
  // S2 阻回 1.3333s（Skill_2 完整剪辑）：第二次/第三次开技比无阻回时后移。
  assert.deepEqual(result.main.casts.slice(0, 3).map((t) => Math.round(t * 30)), [271, 601, 901]);
});

test('Y2／Y3 的铁弦在没有受击事件时也提供部署技力', () => {
  const stageData = [[1, 0, 376], [2, 5, 271], [3, 9, 190]] as const;
  for (const [moduleStage, deploymentSp, firstCastFrame] of stageData) {
    const build = { ...createKitBuild(id, 'golden', 3), moduleStage };
    const result = simulateTeamBattle({
      team: { members: [{ slotId: 'a', role: 'subject', build }] },
      scenario, covenantMode: 'manual', covenants: [],
    }).members.get('a')!;
    assert.equal(factory({ stage: moduleStage }).initialSp ?? 0, deploymentSp);
    assert.equal(Math.round(result.main.casts[0]! * 30), firstCastFrame);
  }
});

test('S1/S2/S3 三段伤害倍率与命中数正确', () => {
  const s1 = factory({ index: 1, stage: 0, moduleType: undefined,
    effects: { atk_scale: 1.85, atk_scale_2: 1.35, max_target: 4, show_max_target: 3 }, talents: { interval: 2.5 } });
  const p1 = probe([0, 1]);
  s1.fire(p1.ctx, true);
  assert.deepEqual(p1.shots.map((s) => [s.target, s.scale, s.modelId]), [
    [0, 1.85, 'archet.s1'], [1, 1.35, 'archet.s1.splash'],
  ]);

  const s2 = factory({ index: 2, stage: 0, moduleType: undefined,
    effects: { atk_scale: 1.14, times: 5, cnt: 1 }, talents: { interval: 2.5 } });
  assert.equal(s2.instant, true);
  assert.equal(s2.chargeCount, 1);
  const p2 = probe([0]);
  s2.start!(p2.ctx);
  assert.equal(p2.shots.length, 5);
  assert.ok(p2.shots.every((s) => s.scale === 1.14 && s.modelId === 'archet.s2'));

  const s3 = factory({ index: 3, stage: 0, moduleType: undefined,
    effects: { atk: 0.1, 'attack@times': 3, 'attack@max_target': 2 }, talents: { interval: 2.5 } });
  assert.deepEqual(s3.activeModifiers!(0).map((m) => [m.k, m.v]), [['atkPct', 10]]);
  const p3 = probe([0]);
  s3.fire(p3.ctx, true);
  assert.deepEqual(p3.shots.map((s) => [s.target, s.scale, s.modelId]),
    [[0, 1, 'archet.s3'], [0, 1, 'archet.s3'], [0, 1, 'archet.s3']]);
});

test('S2 瞬发 5 连击持有固定 1.3333s 阻回（Skill_2 完整剪辑）', () => {
  const s2 = factory({ index: 2, stage: 0, moduleType: undefined,
    effects: { atk_scale: 1.2, times: 5, cnt: 2 }, talents: { interval: 2.5 } });
  assert.equal(s2.instant, true);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  assert.ok(Math.abs(s2.recoveryBlock!({} as any) - 1.3333333730697632) < 1e-9);
});

test('模组固定攻速注入：Y 含地面敌人 +8，A 单独加，X 不加', () => {
  const aspd = (over: Record<string, unknown>) =>
    factory(over).traitModifiers!(traitCtx).reduce((n, m) => n + (m.k === 'aspd' ? m.v : 0), 0);
  assert.equal(aspd({ moduleType: 'Y', stage: 1 }), 10);
  assert.equal(aspd({ moduleType: 'Y', stage: 3 }), 12);
  assert.equal(aspd({ moduleType: 'A', stage: 1 }), 6);
  assert.equal(aspd({ moduleType: 'X', stage: 2 }), 0);
});

test('队内其他狙击吃到空弦回技，多空弦叠加使技能施放更快', () => {
  const member = (slotId: string, operatorId: string, role: TeamMember['role']): TeamMember =>
    ({ slotId, role, build: createKitBuild(operatorId, 'golden', 1) });
  const run = (members: TeamMember[]) => calculate({
    team: { members }, scenario, bucketSeconds: 0, covenantMode: 'manual', covenants: [],
  });
  const snow = member('snow', 'char_4211_snhunt', 'subject');
  const a1 = member('a1', id, 'support');
  const a2 = member('a2', id, 'support');
  const hits = (members: TeamMember[]) => {
    const row = run(members).byModel.find((m) => m.modelId === 'snhunt.s1');
    return row?.hits ?? 0;
  };
  const solo = hits([snow]);
  const one = hits([snow, a1]);
  const two = hits([snow, a1, a2]);
  assert.ok(one > solo, `单空弦应提速：${one} vs ${solo}`);
  assert.ok(two > one, `双空弦应叠加：${two} vs ${one}`);
});
