import assert from 'node:assert/strict';
import test from 'node:test';
import {
  calculate, createKitBuild, kitVariants, DEFAULT_FORMULA, DEFAULT_ROUNDING, store,
} from '../src/index.ts';
import { getOperatorKit } from '../src/data/kits.ts';
import { kitMechanicsFor } from '../src/attack/builtin/operators/registry.ts';
import type { ScenarioProfile, TargetProfile, TeamMember } from '../src/index.ts';

const id = 'char_4182_oblvns';
const scenario = (target: TargetProfile = { hp: 1e9, def: 300, res: 30 }): ScenarioProfile => ({
  phases: [{ kind: 'wave', tickRate: 30, duration: 120 }],
  formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING, target,
});
const run = (skill: 1 | 2 | 3, state: 'normal' | 'golden' = 'golden') => calculate({
  team: { members: [{ slotId: 's', role: 'subject' as TeamMember['role'], build: createKitBuild(id, state, skill) }] },
  scenario: scenario(), bucketSeconds: 0,
});
const model = (report: ReturnType<typeof run>, key: string) => report.byModel.find((m) => m.modelId === key);

interface Shot { type: string; scale: number; penPct?: { phys?: number; arts?: number }; weakness?: boolean }

/** 捕获音符命中的探针 ctx（发射即命中，`fire` 当场产出）。 */
const probe = (over: Record<string, unknown> = {}) => {
  const shots: Shot[] = [];
  const casts: number[] = [];
  const ctx = {
    time: 0, targets: [0], eliteTarget: false,
    attack: (_t: number, s: Shot) => { shots.push(s); return 1; },
    debuff: () => {}, element: () => {}, bursting: () => false,
    accumulateBurning: () => ({ fired: false }), lastBurningBurst: () => -Infinity,
    snapshotAtk: () => 1000, cardAtk: () => 1000, cold: () => {}, loweredDef: () => false,
    hp: () => 1e9, atk: () => 1000, execute: () => {}, recover: () => {}, splash: () => [0],
    sp: 0, cost: 4, interval: 1.3, healEvents: false,
    cast: () => { casts.push(ctx.time); ctx.sp -= ctx.cost; }, heal: () => {},
    windowEnd: 25, selfAtk: 1000, selfMaxHp: 2000, selfDef: 400, inspire: () => {}, setDust: () => {},
    ...over,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any;
  return { ctx, shots, casts };
};

const kit = (over: Record<string, unknown> = {}) => kitMechanicsFor('oblvns')({
  index: 3, stage: 3, moduleType: 'Y', effects: {}, talents: {}, ...over,
});
/** 先跑一次属性结算，把阻挡状态带进模型。 */
const withBlocking = (k: ReturnType<typeof kit>, blocking: boolean, enemyCount?: number) =>
  k.traitModifiers!({ state: 'golden', at: 0, alliesInRange: () => 0, stacks: () => 0, blocking,
    ...(enemyCount !== undefined ? { enemyCount } : {}) });

test('丰川祥子：外援数据（6 阶、协防干员、3 技能 × 3 配装）', () => {
  assert.equal(store.getOperator(id)!.name, '丰川祥子');
  const k = getOperatorKit(id)!;
  assert.deepEqual(k.bonds, ['emptyShip']);
  assert.equal(k.tier, 6);
  assert.equal(k.defaultSkill, 3);
  assert.equal(k.defaultModule, 'uniequip_002_oblvns');
  assert.equal(k.talents!.golden.def_penetrate_ratio, 0.03);
  assert.equal(k.talents!.golden.cnt, 3);
  // 普通档也是精锐 2，天赋应与精锐一致（不能落回精英 0 档）。
  assert.deepEqual(k.talents!.normal, k.talents!.golden);
  assert.equal(k.talents!.normal.attack_speed, 12);
  assert.equal(kitVariants(id).length, 9);
  for (const v of kitVariants(id)) {
    const report = calculate({
      team: { members: [{ slotId: 's', role: 'subject', build: v.build }] },
      scenario: scenario(), bucketSeconds: 0,
    });
    assert.ok(Number.isFinite(report.metrics.battleDps), v.id);
  }
});

test('发射即命中：fire 当场产出伤害', () => {
  const { ctx, shots } = probe();
  const k = kit({ index: 3, effects: { 'attack@atk_scale': 1.8 } });
  withBlocking(k, false);
  k.fire!(ctx, true);
  assert.equal(shots.length, 4, '应立刻结算 4 枚');
});

test('S3：2 物理 + 2 法术，各按 attack@atk_scale', () => {
  const { ctx, shots } = probe();
  const k = kit({ index: 3, effects: { 'attack@atk_scale': 1.8 } });
  withBlocking(k, false);
  k.fire!(ctx, true);
  assert.deepEqual(shots.map((s) => s.type), ['physical', 'physical', 'arts', 'arts']);
  // 模组 3 档 + 技能音符 → 取消远程惩罚
  assert.ok(shots.every((s) => Math.abs(s.scale - 1.8) < 1e-9), JSON.stringify(shots.map((s) => s.scale)));
});

test('远程惩罚：技能外平A 吃 0.8，模组 2 档起技能音符取消', () => {
  const bare = kit({ index: 3, stage: 0, moduleType: undefined, effects: { 'attack@atk_scale': 1 } });
  const p1 = probe();
  withBlocking(bare, false);
  bare.fire!(p1.ctx, false);   // S3 窗口外
  assert.ok(Math.abs(p1.shots[0]!.scale - 0.8) < 1e-9, `技能外平A = 0.8, got ${p1.shots[0]!.scale}`);

  const mod2 = kit({ index: 3, stage: 2, moduleType: 'Y', effects: { 'attack@atk_scale': 1 } });
  const p2 = probe();
  withBlocking(mod2, false);
  mod2.fire!(p2.ctx, true);
  assert.ok(Math.abs(p2.shots[0]!.scale - 1) < 1e-9, `模组 2 档技能音符取消惩罚, got ${p2.shots[0]!.scale}`);

  const blocked = kit({ index: 3, stage: 0, moduleType: undefined, effects: { 'attack@atk_scale': 1 } });
  const p3 = probe();
  withBlocking(blocked, true);
  blocked.fire!(p3.ctx, false);
  assert.ok(Math.abs(p3.shots[0]!.scale - 1) < 1e-9, `阻挡 = 1.0, got ${p3.shots[0]!.scale}`);
});

test('S1：每满一层（4 SP）释放一次，八段倍率合计 337%', () => {
  const { ctx, shots, casts } = probe({ sp: 3, cost: 4 });
  const k = kit({
    index: 1, stage: 0, moduleType: undefined,
    effects: { atk_scale: 0.8, atk_scale_2: 0.73, atk_scale_3: 0.6, atk_scale_4: 0.47,
      atk_scale_5: 0.33, atk_scale_6: 0.27, atk_scale_7: 0.13, atk_scale_8: 0.04 },
  });
  withBlocking(k, false);
  ctx.time = 0;
  k.update!(ctx, false, 1 / 30);
  assert.equal(casts.length, 0, 'sp 3 < 4 不释放');
  ctx.sp = 4;
  k.update!(ctx, false, 1 / 30);
  assert.equal(casts.length, 1, '满一层即释放');
  assert.equal(shots.length, 8, '八枚音符');
  const total = shots.reduce((sum, s) => sum + s.scale / 0.8, 0);   // 除回远程惩罚
  assert.ok(Math.abs(total - 3.37) < 1e-9, `减伤前合计应为 337%, got ${total}`);
});

test('颂乐音符穿透：满层常量，模组 3 档为 60% 物穿 / 30% 法穿', () => {
  const mod3 = kit({ index: 3, stage: 3, moduleType: 'Y', effects: { 'attack@atk_scale': 1 } });
  const p1 = probe();
  withBlocking(mod3, false);
  mod3.fire!(p1.ctx, true);
  assert.ok(Math.abs(p1.shots[0]!.penPct!.phys! - 60) < 1e-9, `模组3 物穿 60, got ${p1.shots[0]!.penPct!.phys}`);
  assert.ok(Math.abs(p1.shots[0]!.penPct!.arts! - 30) < 1e-9, `模组3 法穿 30, got ${p1.shots[0]!.penPct!.arts}`);

  // 精锐无模组：天赋 3%/2%、上限 10 → 30% / 20%
  const bare = kit({ index: 3, stage: 0, moduleType: undefined, effects: { 'attack@atk_scale': 1 },
    talents: { def_penetrate_ratio: 0.03, magic_resist_penetrate_ratio: 0.02, max_cnt: 10 } });
  const p2 = probe();
  withBlocking(bare, false);
  bare.fire!(p2.ctx, false);
  assert.ok(Math.abs(p2.shots[0]!.penPct!.phys! - 30) < 1e-9, `无模组物穿 30, got ${p2.shots[0]!.penPct!.phys}`);
  assert.ok(Math.abs(p2.shots[0]!.penPct!.arts! - 20) < 1e-9, `无模组法穿 20, got ${p2.shots[0]!.penPct!.arts}`);
});

test('S2：钢琴两枚物理都算，风琴两枚法术', () => {
  const piano = kit({ index: 2, effects: { 'attack@atk': 0.75, 'attack@attack_speed': 110 } });
  const pm = withBlocking(piano, false);
  assert.equal(pm.find((m) => m.k === 'atkPct')?.v, 75);
  const p1 = probe();
  piano.fire!(p1.ctx, false);
  assert.equal(p1.shots.length, 2, '钢琴两枚');
  assert.deepEqual(p1.shots.map((s) => s.type), ['physical', 'physical']);

  const organ = kit({ index: 2, effects: { 'attack@atk': 0.75, 'attack@attack_speed': 110, oblvns_organ: 1 } });
  const om = withBlocking(organ, false);
  assert.ok(om.some((m) => m.k === 'aspd' && m.v === 110 && m.src === 'skill:oblvns.s2.organ'), '风琴自身 +110 攻速');
  const p2 = probe();
  organ.fire!(p2.ctx, false);
  assert.equal(p2.shots.length, 2, '风琴两枚');
  assert.deepEqual(p2.shots.map((s) => s.type), ['arts', 'arts']);
});

test('天赋与模组攻速：范围内 +N 攻速、模组固定攻速、模组 ≥2 敌人再 +12', () => {
  // 天赋 2：攻击范围内干员攻速 +12（按理想覆盖，含自身）。
  const talent = kit({ talents: { attack_speed: 12 } });
  const aura = talent.auraModifiers!({ active: false, profession: 'WARRIOR', inRange: true });
  assert.ok(aura.some((m) => m.k === 'aspd' && m.v === 12 && m.src === 'talent:oblvns'));
  // 范围效果按「对全员生效」处理，不因 inRange=false 而失效。
  assert.ok(talent.auraModifiers!({ active: false, profession: 'WARRIOR', inRange: false })
    .some((m) => m.k === 'aspd' && m.v === 12), '范围效果对全员生效');

  // 模组固定攻速 Stg.1/2/3 = +5/6/7（引擎 frame 不处理，必须由模型注入）。
  const aspdAt = (stage: number, enemyCount?: number) => withBlocking(kit({ stage, moduleType: 'Y' }), false, enemyCount)
    .filter((m) => m.k === 'aspd').reduce((n, m) => n + m.v, 0);
  assert.equal(aspdAt(0), 0);
  assert.equal(aspdAt(1), 5);
  assert.equal(aspdAt(3), 7);
  // 模组特性：≥2 名敌人时额外 +12。
  assert.equal(aspdAt(3, 1), 7);
  assert.equal(aspdAt(3, 2), 19);
});

test('音符不走弱点伤害', () => {
  const { ctx, shots } = probe();
  const k = kit({ index: 3, effects: { 'attack@atk_scale': 1.8 } });
  withBlocking(k, false);
  k.fire!(ctx, true);
  assert.ok(shots.every((s) => s.weakness !== true), '不应带 weakness');
});

test('无目标时不报错也不产出伤害', () => {
  const { ctx, shots } = probe({ targets: [] });
  const k = kit({ index: 3, effects: { 'attack@atk_scale': 1.8 } });
  withBlocking(k, false);
  k.fire!(ctx, true);
  assert.equal(shots.length, 0);
});

test('模拟层：三个技能的伤害来源可分辨，share 合计 1', () => {
  assert.ok(model(run(1), 'oblvns.s1.note'), 'S1 音符');
  assert.ok(model(run(2), 'oblvns.s2.note'), 'S2 音符');
  const s3 = run(3);
  assert.ok(model(s3, 'oblvns.s3.phys'), 'S3 物理音符');
  assert.ok(model(s3, 'oblvns.s3.arts'), 'S3 法术音符');
  for (const r of [run(1), run(2), s3]) {
    const share = r.byModel.reduce((sum, m) => sum + m.share, 0);
    assert.ok(Math.abs(share - 1) < 1e-9, `share 合计 ${share}`);
  }
});

test('Fever：满条后下一次释放技能，技能时长 +20 秒（Fever 期间即技能时间）', () => {
  const k = kit({ index: 3, stage: 0, moduleType: undefined,
    effects: { 'attack@atk_scale': 1 }, talents: { enable: 1, cnt: 3 } });
  const { ctx } = probe();
  withBlocking(k, false);
  // 每次出手 4 枚 × 3 = +12；450/12 = 38 次出手填满。
  for (let i = 0; i < 38; i += 1) k.fire!(ctx, true);
  // 未释放技能前不延长。
  assert.equal(k.skillExtend!(ctx), 0);
  // 满条后第一次释放技能：技能窗口额外 +20 秒，且只延长这一次。
  k.start!(ctx);
  assert.equal(k.skillExtend!(ctx), 20);
  assert.equal(k.skillExtend!(ctx), 0);
  // 下一次释放（Fever 已消耗）不再延长。
  k.start!(ctx);
  assert.equal(k.skillExtend!(ctx), 0);
});

test('模拟层：Fever 触发时把 S3 技能窗口延长 20 秒', () => {
  const long: ScenarioProfile = { ...scenario(), phases: [{ kind: 'wave', tickRate: 30, duration: 240 }] };
  const r = calculate({
    team: { members: [{ slotId: 's', role: 'subject', build: createKitBuild(id, 'golden', 3) }] },
    scenario: long, bucketSeconds: 0,
  });
  const durations = r.battle!.skillWindows.map((w) => w.end - w.start);
  // 正常 S3 = 25s；Fever 触发的那次 = 45s。
  assert.ok(durations.some((d) => d > 30), `期望出现 >30s 的 S3 窗口，got ${JSON.stringify(durations)}`);
});
