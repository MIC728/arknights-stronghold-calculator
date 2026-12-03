import assert from 'node:assert/strict';
import test from 'node:test';
import {
  calculate, createKitBuild, kitVariants, DEFAULT_FORMULA, DEFAULT_ROUNDING, store,
} from '../src/index.ts';
import { getOperatorKit } from '../src/data/kits.ts';
import { kitMechanicsFor } from '../src/attack/builtin/operators/registry.ts';
import type { ScenarioProfile, TeamMember } from '../src/index.ts';

const id = 'char_1045_svash2';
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
  const colds: [number, number][] = [];
  const ctx = {
    time: 0, targets, eliteTarget: false,
    attack: (target: number, s: Shot) => { shots.push({ ...s, target }); return 1; },
    debuff: () => {}, element: () => {}, bursting: () => false,
    accumulateBurning: () => ({ fired: false }), lastBurningBurst: () => -Infinity,
    snapshotAtk: () => 1000, cardAtk: () => 1000,
    cold: (target: number, seconds: number) => { colds.push([target, seconds]); },
    loweredDef: () => false, hp: () => 1e9, atk: () => 1000, execute: () => {}, recover: () => {},
    splash: () => targets, sp: 0, cost: 17, interval: 1.2, healEvents: false,
    cast: () => {}, heal: () => {}, windowEnd: 0, selfAtk: 1000, selfMaxHp: 2000, selfDef: 400,
    inspire: () => {}, setDust: () => {},
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any;
  return { ctx, shots, colds };
};
const factory = (over: Record<string, unknown> = {}) => kitMechanicsFor('svash2')({
  index: 2, stage: 1, moduleType: 'X',
  effects: { atk_scale: 3.8, cold: 6, max_target: 6, damage_scale_display: 0.3, bird_atk_scale: 2 },
  ...over,
});

test('凛御银灰：3 技能 × 普通/精锐无模组/精锐 X 模组 = 9 种配装，数据已写入', () => {
  assert.equal(kitVariants(id).length, 9);
  const kit = getOperatorKit(id)!;
  assert.deepEqual(kit.bonds, ['kjeragShip', 'skillfulShip', 'investShip']);
  assert.equal(kit.defaultModule, 'uniequip_002_svash2');
  assert.equal(kit.moduleStage, 1);
  assert.equal(store.skillsForOperator(id).length, 6);
  assert.equal(kit.talents!.normal.sp, 4, '普通档就是精英 2，天赋 1 取 +4 技力');
  // 本模式只有 Rank4 / Rank7：R7 = levels[6]，不是专三 levels[9]。
  assert.equal(kit.skills[1]![1]!.effects.atk_scale, 3.2);
  assert.equal(kit.skills[2]![1]!.effects.bird_atk_scale, 1.7);
  assert.equal(kit.skills[2]![1]!.effects.damage_scale_display, 0.25);
});

test('普攻：物理、倍率 1、独立 modelId', () => {
  const p = probe([0]);
  factory({ index: 1 }).fire(p.ctx, false);
  assert.deepEqual(p.shots.map((s) => [s.type, s.scale, s.modelId]), [['physical', 1, 'attack.normal']]);
});

test('S1：瞬发、不造成伤害，但仍持有阻回（≈实际攻击间隔）', () => {
  const s1 = factory({ index: 1, effects: {} });
  assert.equal(s1.instant, true);
  const p = probe([0]);
  s1.start!(p.ctx);
  assert.equal(p.shots.length, 0);
  assert.equal(s1.recoveryBlock!(p.ctx), 1.2);
  s1.fire(p.ctx, false);
  assert.deepEqual(p.shots.map((s) => s.modelId), ['attack.normal']);
});

test('S2：瞬发、充能 2 次，对至多 6 个目标结算 atk_scale 物理并施寒', () => {
  const s2 = factory({ index: 2 });
  assert.equal(s2.instant, true);
  assert.equal(s2.chargeCount, 2);
  const six = probe([0, 1, 2, 3, 4, 5, 6]);
  s2.start!(six.ctx);
  assert.equal(six.shots.length, 6);
  assert.ok(six.shots.every((s) => s.type === 'physical' && s.scale === 3.8 && s.modelId === 'svash2.s2'));
  assert.equal(six.colds.length, 6);
  assert.ok(six.colds.every(([, sec]) => sec === 6));
  // 阻回：S2 的 SP 循环 = 17 SP + ≈攻击间隔。
  assert.equal(s2.recoveryBlock!(six.ctx), 1.2);
});

test('S3：丹增按本体攻击间隔打 bird_atk_scale 物理，脆弱在技能窗口内常驻目标侧', () => {
  const s3 = factory({ index: 3, effects: { bird_atk_scale: 2, damage_scale_display: 0.3 } });
  // 目标侧脆弱：30%（单位是百分比，不是 0.3），同名 svash2.s3；窗口外为空。
  assert.deepEqual(
    s3.targetModifiers!({ active: true, hpRatio: 0.5 }).map((d) => [d.k, d.v, d.name]),
    [['fragility', 30, 'svash2.s3']],
  );
  assert.deepEqual(s3.targetModifiers!({ active: false, hpRatio: 0.5 }), []);
  const p = probe([0]);
  s3.fire(p.ctx, true);
  assert.deepEqual(p.shots.map((s) => [s.type, s.scale, s.modelId]), [['physical', 2, 'svash2.s3']]);
  // 技能外恢复普攻。
  const normal = probe([0]);
  s3.fire(normal.ctx, false);
  assert.deepEqual(normal.shots.map((s) => [s.scale, s.modelId]), [[1, 'attack.normal']]);
});

test('模组「邀约」：Stg.2/3 给天赋 1 追加攻击力 +7%/+10%，Stg.1 没有', () => {
  const atkOf = (stage: number) => factory({ index: 3, stage }).traitModifiers!({
    state: 'golden', at: 0, alliesInRange: () => 0, stacks: () => 0, blocking: false,
  }).map((m) => [m.k, m.v]);
  assert.deepEqual(atkOf(1), []);
  assert.deepEqual(atkOf(2), [['atkPct', 7]]);
  assert.deepEqual(atkOf(3), [['atkPct', 10]]);
});

test('模拟层：三个技能都能跑通，S1 无伤害、S2/S3 的 modelId 可分辨', () => {
  for (const skill of [1, 2, 3] as const) {
    const report = run(skill);
    assert.ok(Number.isFinite(report.metrics.battleDps), `S${skill}`);
    assert.ok(report.byModel.some(({ modelId }) => modelId === 'attack.normal'));
  }
  const s1 = run(1);
  assert.equal(model(s1, 'svash2.s1'), undefined);
  const s2 = run(2);
  assert.ok(model(s2, 'svash2.s2')!.hits > 0);
  const s3 = run(3);
  assert.ok(model(s3, 'svash2.s3')!.hits > 0);
  // S3 的 48s 窗口。
  const windows = s3.battle!.skillWindows;
  const full = windows.filter((w) => w.end - w.start > 47);
  assert.ok(full.length > 0, '应至少有一个完整 48s 窗口');
  // 窗口按帧对齐，允许 ±1 帧；最后一个窗口可能被观测时长截断。
  assert.ok(full.every((w) => w.end - w.start >= 48 - 1 / 30 && w.end - w.start <= 48 + 1 / 30));
});

test('阻回：S1/S2 的施法间隔都比裸 SP 消耗多出 ≈一个攻击间隔', () => {
  const s1 = run(1);
  const c1 = s1.battle!.skillCasts;
  assert.ok(c1.length >= 2);
  assert.ok(c1[1]! - c1[0]! > 32, `S1 周期应含阻回：${c1[1]! - c1[0]!}`);
  const s2 = run(2);
  const c2 = s2.battle!.skillCasts;
  assert.ok(c2.length >= 2);
  assert.ok(c2[1]! - c2[0]! > 17, `S2 周期应含阻回：${c2[1]! - c2[0]!}`);
  assert.ok(s2.warnings.some((w) => w.includes('阻回')));
});

test('S2 单次伤害 = 面板攻击 × atk_scale；S3 单次 = 面板攻击 × bird_atk_scale × (1+脆弱)', () => {
  // 普通档是 Rank4：S2 atk_scale 2.6；S3 bird 1.4、脆弱 20% → ×1.4×1.2。
  const s2 = run(2, 'normal');
  const atk2 = s2.panel!.atStart.atk; // 含自持有养成（+10% 白值），不是 frame 白值
  const m2 = model(s2, 'svash2.s2')!;
  assert.ok(Math.abs(m2.damage / m2.hits - atk2 * 2.6) < 1e-6);
  const s3 = run(3, 'normal');
  const atk3 = s3.panel!.atStart.atk;
  const m3 = model(s3, 'svash2.s3')!;
  assert.ok(Math.abs(m3.damage / m3.hits - atk3 * 1.4 * 1.2) < 1e-6);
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
