import test from 'node:test';
import assert from 'node:assert/strict';
import { simulateBattle } from '../src/engine/battle.ts';
import {
  calculate, createKitBuild, kitVariants, DEFAULT_FORMULA, DEFAULT_ROUNDING, store,
} from '../src/index.ts';
import { getOperatorKit } from '../src/data/kits.ts';
import { kitMechanicsFor } from '../src/attack/builtin/operators/registry.ts';
import { emptySkillScheme } from '../src/domain/build.ts';
import type { ScenarioProfile } from '../src/domain/scenario.ts';
import type { TeamMember } from '../src/domain/team.ts';

const id = 'char_4179_monstr';
const scenario: ScenarioProfile = {
  phases: [{ kind: 'wave', tickRate: 30, duration: 85 }],
  formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING, target: { hp: 1e9, def: 350, res: 35 },
};

const m3: TeamMember = { slotId: 'm3', role: 'support', build: createKitBuild(id, 'golden', 3) };
const external: TeamMember = {
  slotId: 'ext', role: 'subject',
  build: {
    operatorId: 'char_113_cqbw', state: 'normal', level: 60, elite: 2,
    modules: [], potential: 0, equipment: [], skillScheme: emptySkillScheme(),
  },
};

const supportOf = () => simulateBattle(
  { team: { members: [m3, external] }, scenario, covenants: [] },
  external,
).panel.atStart.modifiers;

interface Shot { type: string; scale: number; modelId?: string }
const probe = (targets: number[]) => {
  const shots: (Shot & { target: number })[] = [];
  const ctx = {
    time: 0, targets, eliteTarget: false,
    attack: (target: number, s: Shot) => { shots.push({ ...s, target }); return 1; },
    debuff: () => {}, element: () => {}, bursting: () => false,
    accumulateBurning: () => ({ fired: false }), lastBurningBurst: () => -Infinity,
    snapshotAtk: () => 1000, cardAtk: () => 1000,
    cold: () => {}, loweredDef: () => false, hp: () => 1e9, atk: () => 1000,
    execute: () => {}, recover: () => {}, splash: () => targets,
    sp: 0, cost: 15, interval: 2.85, healEvents: false,
    cast: () => {}, heal: () => {}, windowEnd: 25, selfAtk: 1000,
    selfMaxHp: 3000, selfDef: 600, inspire: () => {}, setDust: () => {},
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any;
  return { ctx, shots };
};
const factory = (over: Record<string, unknown> = {}) => kitMechanicsFor('monstr')({
  index: 1, stage: 1, effects: {},
  talents: { atk: 0.15, attack_speed: 20, buff_duration: 10 },
  ...over,
});
const auraOf = (mech: ReturnType<typeof factory>, active: boolean, inRange = true) =>
  mech.auraModifiers!({ active, inRange, profession: null })
    .map((m) => [m.k, m.v] as const);

test('数据：普通档就是精英 2（天赋1 15%、天赋2 攻速20），非 E0 的 3%', () => {
  const kit = getOperatorKit(id)!;
  assert.deepEqual(kit.bonds, ['emptyShip']);
  assert.equal(kit.talents!.normal.atk, 0.15);
  assert.equal(kit.talents!.normal.attack_speed, 20);
  assert.equal(kit.talents!.golden.atk, 0.15);
  assert.equal(kit.talents!.golden.attack_speed, 20);
  // 3 技能 ×（普通 + 精锐无模组 + 精锐 1 模组）= 9 种配装。
  assert.equal(kitVariants(id).length, 9);
  assert.equal(store.skillsForOperator(id).length, 6);
});

test('Mon3tr「自我修复」光环：范围内友方固定 +15% 攻击', () => {
  const aura = supportOf().find((m) => m.src === 'talent:自我修复');
  assert.ok(aura, '缺少自我修复光环');
  assert.equal(aura.k, 'atkPct');
  assert.equal(aura.v, 15);
});

test('Mon3tr「战术协同」按 100% 覆盖常驻 +20 攻速', () => {
  const haste = supportOf().find((m) => m.src.startsWith('talent:战术协同'));
  assert.ok(haste, '缺少战术协同');
  assert.equal(haste.k, 'aspd');
  assert.equal(haste.v, 20);
});

test('范围拐按全队处理：即使 inRange=false 也生效（不模拟站位）', () => {
  const mods = auraOf(factory({ index: 1 }), false, false);
  assert.ok(mods.some(([k, v]) => k === 'atkPct' && v === 15), '攻击光环应对全队生效');
  assert.ok(mods.some(([k, v]) => k === 'aspd' && v === 20), '攻速光环应对全队生效');
});

test('S2「超负荷」只把第二天赋（攻速）放大到 talent_scale 倍，不动天赋1攻击', () => {
  const s2 = factory({ index: 2, effects: { talent_scale: 2.3 } });
  const during = auraOf(s2, true);
  assert.ok(during.some(([k, v]) => k === 'atkPct' && v === 15), '天赋1攻击不应被 S2 放大');
  assert.ok(during.some(([k, v]) => k === 'aspd' && Math.abs(v - 46) < 1e-9), `S2 攻速应为 20×2.3=46：${JSON.stringify(during)}`);
  // 技能外回到 20。
  assert.ok(auraOf(s2, false).some(([k, v]) => k === 'aspd' && v === 20));
  // R4 = 1.8 倍 → 36。
  assert.ok(auraOf(factory({ index: 2, effects: { talent_scale: 1.8 } }), true)
    .some(([k, v]) => k === 'aspd' && Math.abs(v - 36) < 1e-9));
});

test('S3「熔毁」：真实伤害、攻击力 +280%、间隔 -1.5s、生命上限 +5000', () => {
  const s3 = factory({ index: 3, effects: {
    atk: 2.8, base_attack_time: -1.5, max_hp: 5000, 'attack@heal_scale': 0.5,
  } });
  assert.deepEqual(s3.activeModifiers!(0).map((m) => [m.k, m.v]), [
    ['atkPct', 280], ['intervalAdd', -1.5], ['hpFinalAdd', 5000],
  ]);
  assert.equal(s3.canAttack(true), true, 'S3 期间攻击');
  assert.equal(s3.canAttack(false), false, '常态只治疗不攻击');
  const p = probe([0]);
  s3.fire(p.ctx, true);
  assert.deepEqual(p.shots.map((s) => [s.type, s.scale, s.modelId]), [['true', 1, 'monstr.s3.attack']]);
  // S3 外不产 Hit。
  const off = probe([0]);
  s3.fire(off.ctx, false);
  assert.equal(off.shots.length, 0);
});

test('模组「记忆存档」零拐力但抬高面板攻击：所有配装 panel.atk = 关键帧 + 模组 atk', () => {
  for (const v of kitVariants(id)) {
    const report = calculate({
      team: { members: [{ slotId: 's', role: 'subject', build: v.build }] }, scenario, bucketSeconds: 0,
    });
    assert.ok(Number.isFinite(report.metrics.battleDps), v.id);
    assert.equal(report.panel?.frame.atk, store.getStatFrameLoosely(id, v.build.elite, v.build.level)!.atk +
      (v.attributes?.atk ?? 0), v.id);
  }
});
