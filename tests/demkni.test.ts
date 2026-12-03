import assert from 'node:assert/strict';
import test from 'node:test';
import {
  calculate, calculateTeam, createKitBuild, kitVariants, DEFAULT_FORMULA, DEFAULT_ROUNDING, store,
} from '../src/index.ts';
import { getOperatorKit } from '../src/data/kits.ts';
import { kitMechanicsFor } from '../src/attack/builtin/operators/registry.ts';
import { buildTargetTimeline, mitigate } from '../src/engine/target.ts';
import { ALWAYS } from '../src/domain/target.ts';
import type { ScenarioProfile, TeamMember } from '../src/index.ts';

const id = 'char_202_demkni';
const scenario: ScenarioProfile = {
  phases: [{ kind: 'wave', tickRate: 30, duration: 120 }],
  formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING, target: { hp: 1e9, def: 0, res: 0 },
};
const member = (skill: 1 | 2 | 3, state: 'normal' | 'golden' = 'golden'): TeamMember =>
  ({ slotId: 's', role: 'subject', build: createKitBuild(id, state, skill) });
const run = (skill: 1 | 2 | 3, state: 'normal' | 'golden' = 'golden', over: Partial<ScenarioProfile> = {}) =>
  calculate({ team: { members: [member(skill, state)] }, scenario: { ...scenario, ...over }, bucketSeconds: 0 });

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
    sp: 0, cost: 80, interval: 1.2, healEvents: false,
    cast: () => {}, heal: () => {}, windowEnd: 22, selfAtk: 1000,
    selfMaxHp: 3000, selfDef: 600, inspire: () => {}, setDust: () => {},
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any;
  return { ctx, shots };
};
const factory = (over: Record<string, unknown> = {}) => kitMechanicsFor('demkni')({
  index: 1, stage: 1, effects: {},
  talents: { atk: 0.05, interval: 20, max_stack_cnt: 5 },
  ...over,
});
const traitOf = (at: number) => factory({ index: 1 }).traitModifiers!({
  state: 'golden', at, alliesInRange: () => 0, stacks: () => 0, blocking: false,
}).map((m) => [m.k, m.v]);
const scaleOf = (active: boolean, over: Record<string, unknown> = {}) =>
  factory({ index: 3, ...over }).targetModifiers!({ active, hpRatio: 1 })
    .map((d) => [d.k, d.v, d.name]);

test('塞雷娅：3 技能 × 普通/精锐无模组/精锐两模组 = 12 种配装，数据已写入', () => {
  assert.equal(kitVariants(id).length, 12);
  const kit = getOperatorKit(id)!;
  assert.deepEqual(kit.bonds, ['steadShip', 'emptyShip']);
  assert.equal(kit.defaultModule, 'uniequip_002_demkni');
  assert.equal(kit.moduleStage, 1);
  assert.equal(store.skillsForOperator(id).length, 6);
  // 天赋 1「莱茵充能护服」E2 0 潜：每层 +5%，20s 一层，最多 5 层。
  assert.equal(kit.talents!.normal.atk, 0.05);
  assert.equal(kit.talents!.normal.interval, 20);
  assert.equal(kit.talents!.normal.max_stack_cnt, 5);
  // S3 法术易伤：客户端 buffKey demkni_s_3，值 demkni_s_3.damage_scale = 1.3/1.4（倍率）。
  assert.equal(kit.skills[2]![0]!.effects['demkni_s_3.damage_scale'], 1.3);
  assert.equal(kit.skills[2]![1]!.effects['demkni_s_3.damage_scale'], 1.4);
  // 变成详细模型后不再走 basicAttack 粗模。
  assert.equal('basicAttack' in kit, false);
});

test('普攻：物理、倍率 1、独立 modelId；S1/S2 不改变普攻', () => {
  const p = probe([0]);
  factory({ index: 1 }).fire(p.ctx, false);
  assert.deepEqual(p.shots.map((s) => [s.type, s.scale, s.modelId]), [['physical', 1, 'attack.normal']]);
  const s2 = factory({ index: 2 });
  assert.equal(s2.instant, true);
  assert.equal(s2.canAttack(true), true);
  const p2 = probe([0]);
  s2.fire(p2.ctx, true);
  assert.deepEqual(p2.shots.map((s) => s.modelId), ['attack.normal']);
});

test('S3「钙质化」：停止攻击，挂目标侧 artsDamageScale（buffKey demkni_s_3，倍率）', () => {
  assert.equal(scaleOf(true, { effects: { 'demkni_s_3.damage_scale': 1.4 } })[0]?.[0], 'artsDamageScale');
  const s3 = factory({ index: 3, effects: { 'demkni_s_3.damage_scale': 1.4 } });
  assert.equal(s3.instant, undefined, 'S3 是有持续时间的窗口技能');
  assert.equal(s3.canAttack(true), false, 'S3 期间不攻击');
  assert.equal(s3.canAttack(false), true, '技能外恢复普攻');
  assert.deepEqual(scaleOf(true, { effects: { 'demkni_s_3.damage_scale': 1.4 } }),
    [['artsDamageScale', 1.4, 'demkni_s_3']]);
  assert.deepEqual(scaleOf(false, { effects: { 'demkni_s_3.damage_scale': 1.4 } }), [], '技能外不挂');
  // R4 = 1.3；缺 damage_scale 时从 fake.b 兜底成 1+0.3。
  assert.deepEqual(scaleOf(true, { effects: { 'demkni_s_3.damage_scale': 1.3 } }),
    [['artsDamageScale', 1.3, 'demkni_s_3']]);
  assert.deepEqual(scaleOf(true, { effects: { 'fake.b': 0.3 } }), [['artsDamageScale', 1.3, 'demkni_s_3']]);
  // S3 内不产 Hit；技能外恢复普攻。
  const p = probe([0]);
  s3.fire(p.ctx, true);
  assert.equal(p.shots.length, 0);
  s3.fire(p.ctx, false);
  assert.deepEqual(p.shots.map((s) => s.modelId), ['attack.normal']);
});

test('artsDamageScale 与 artsFragility 是两个独立乘法桶（不相加/不按名合并）', () => {
  const base = { def: 0, res: 0, hp: 1e9 };
  const hit = { type: 'arts' as const, atkScale: 1 };
  const stats = { atk: 1000, damageMult: 1, ignoreDefPct: 0, ignoreResPct: 0, ignoreDefFlat: 0, ignoreResFlat: 0,
    pen: { phys: 0, arts: 0 } };
  const formula = { minDamageFloor: 0.05 };
  const dmg = (drafts: Parameters<typeof buildTargetTimeline>[1]) =>
    mitigate(hit, stats, buildTargetTimeline(base, drafts).at(0), formula);
  const frag = { k: 'artsFragility' as const, v: 50, name: 'fragA', src: 'x', uptime: ALWAYS };
  const scale = { k: 'artsDamageScale' as const, v: 1.3, name: 'demkni_s_3', src: 'x', uptime: ALWAYS };
  assert.ok(Math.abs(dmg([]) - 1000) < 1e-6);
  assert.ok(Math.abs(dmg([frag]) - 1500) < 1e-6);          // 脆弱：×1.5
  assert.ok(Math.abs(dmg([scale]) - 1300) < 1e-6);         // 倍率：×1.3
  assert.ok(Math.abs(dmg([frag, scale]) - 1950) < 1e-6,    // 两个桶相乘 1.5×1.3
    `期望 1950，实际 ${dmg([frag, scale])}`);
});

test('天赋 1：停留场上每 20s 叠 1 层攻击 +5%，最多 5 层', () => {
  assert.deepEqual(traitOf(0), []);
  assert.deepEqual(traitOf(19.9), []);
  assert.deepEqual(traitOf(20), [['atkPct', 5]]);
  assert.deepEqual(traitOf(59), [['atkPct', 10]]);
  assert.deepEqual(traitOf(100), [['atkPct', 25]]);
  assert.deepEqual(traitOf(500), [['atkPct', 25]]);
});

test('模拟层：S3 停止攻击使自身伤害低于 S1；S3 不产独立技能 modelId', () => {
  const s1 = run(1);
  const s3 = run(3);
  assert.ok(s1.metrics.battleDps > 0 && s3.metrics.battleDps > 0);
  assert.ok(s3.metrics.battleDps < s1.metrics.battleDps,
    `S3 停攻应低于 S1：${s3.metrics.battleDps} vs ${s1.metrics.battleDps}`);
  assert.deepEqual([...new Set(s3.byModel.map((m) => m.modelId))], ['attack.normal']);
  const full = s3.battle!.skillWindows.filter((w) => w.end - w.start > 15);
  assert.ok(full.length > 0, '应至少有一个完整 S3 窗口');
});

test('跨干员：塞雷娅 S3 的法术伤害倍率抬高队友（术师）的法术伤害', () => {
  const mageId = 'char_472_pasngr'; // 异客（链术师，非专属模型，普攻法术）
  const mage: TeamMember = { slotId: 'm', role: 'subject', build: createKitBuild(mageId, 'golden', 1) };
  const alone = calculateTeam({ team: { members: [mage] }, scenario, bucketSeconds: 0 }).get('m')!;
  const withSaria = calculateTeam({
    team: { members: [mage, { slotId: 's', role: 'support', build: createKitBuild(id, 'golden', 3) }] },
    scenario, bucketSeconds: 0,
  });
  const boosted = withSaria.get('m')!;
  const saria = withSaria.get('s')!;
  assert.ok(alone.byType.arts > 0, '异客应造成法术伤害');
  assert.ok(saria.battle!.skillWindows.some((w) => w.end - w.start > 15), '塞雷娅 S3 应实际释放');
  assert.ok(boosted.byType.arts > alone.byType.arts * 1.005,
    `S3 倍率应抬高队友法术伤害：${alone.byType.arts} -> ${boosted.byType.arts}`);
  // 塞雷娅 S3 自身不攻击，收益记在队友名下。
  assert.ok(saria.byType.arts === 0, '塞雷娅 S3 期间不造成法术伤害');
});

test('所有配装（普通/精锐/模组档）都能通过 calculate 且面板含模组平A', () => {
  for (const v of kitVariants(id)) {
    const report = calculate({
      team: { members: [{ slotId: 's', role: 'subject', build: v.build }] }, scenario, bucketSeconds: 0,
    });
    assert.ok(Number.isFinite(report.metrics.battleDps), v.id);
    assert.equal(report.panel?.frame.atk, store.getStatFrameLoosely(id, v.build.elite, v.build.level)!.atk +
      (v.attributes?.atk ?? 0), v.id);
  }
});
