import assert from 'node:assert/strict';
import test from 'node:test';
import {
  calculate, createKitBuild, kitVariants, DEFAULT_FORMULA, DEFAULT_ROUNDING, store,
} from '../src/index.ts';
import { getOperatorKit } from '../src/data/kits.ts';
import { kitMechanicsFor, kitParamsFor } from '../src/attack/builtin/operators/registry.ts';
import { simulateBattle } from '../src/engine/battle.ts';
import type { ScenarioProfile, TargetProfile, TeamMember } from '../src/index.ts';

const id = 'char_1035_wisdel';
const scenario = (target: TargetProfile = { hp: 1e9, def: 300, res: 20 }): ScenarioProfile => ({
  phases: [{ kind: 'wave', tickRate: 30, duration: 120 }],
  formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING, target,
});
const run = (skill: 1 | 2 | 3, state: 'normal' | 'golden' = 'golden') => calculate({
  team: { members: [{ slotId: 's', role: 'subject' as TeamMember['role'], build: createKitBuild(id, state, skill) }] },
  scenario: scenario(), bucketSeconds: 0,
});
const model = (report: ReturnType<typeof run>, key: string) => report.byModel.find((m) => m.modelId === key);

interface Shot { target: number; scale: number; modelId?: string; additional?: boolean; weight?: number }

const probe = (over: Record<string, unknown> = {}) => {
  const shots: (Shot & { weight?: number })[] = [];
  const ctx = {
    time: 0, targets: [0], eliteTarget: false,
    attack: (target: number, s: Omit<Shot, 'target'> & { expectation?: { weight?: number } }) => {
      shots.push({ ...s, target, weight: s.expectation?.weight }); return 1;
    },
    debuff: () => {}, element: () => {}, bursting: () => false,
    accumulateBurning: () => ({ fired: false }), lastBurningBurst: () => -Infinity,
    snapshotAtk: () => 1000, cardAtk: () => 1000, cold: () => {}, loweredDef: () => false,
    hp: () => 1e9, atk: () => 1000, execute: () => {}, recover: () => {}, splash: () => [0],
    sp: 0, cost: 3, interval: 2.1, healEvents: false, cast: () => {}, heal: () => {},
    windowEnd: 25, selfAtk: 1000, selfMaxHp: 2000, selfDef: 400, inspire: () => {}, setDust: () => {},
    ...over,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } as any;
  return { ctx, shots };
};

const kit = (over: Record<string, unknown> = {}) => kitMechanicsFor('wisdel')({
  index: 3, stage: 3, moduleType: 'X', effects: {}, talents: {}, ...over,
});
const GOLD_TALENTS = { 'attack@main_atk_scale': 1.15, 'attack@prob': 0.15, 'attack@bomb_atk_scale': 1.5 };
const expectedHits = (shots: readonly Shot[], modelId: string) => shots
  .filter((shot) => shot.modelId === modelId)
  .reduce((sum, shot) => sum + (shot.weight ?? 1), 0);

test('维什戴尔：外援数据（协防干员、6 阶、3 技能 × 3 配装）', () => {
  assert.equal(store.getOperator(id)!.name, '维什戴尔');
  const k = getOperatorKit(id)!;
  assert.deepEqual(k.bonds, ['emptyShip']);
  assert.equal(k.tier, 6);
  assert.equal(k.defaultSkill, 3);
  assert.equal(k.defaultModule, 'uniequip_002_wisdel');
  assert.equal(k.talents!.golden['attack@main_atk_scale'], 1.15);
  assert.deepEqual(k.talents!.normal, k.talents!.golden);
  assert.equal(kitVariants(id).length, 9);
  for (const v of kitVariants(id)) {
    const report = calculate({
      team: { members: [{ slotId: 's', role: 'subject', build: v.build }] },
      scenario: scenario(), bucketSeconds: 0,
    });
    assert.ok(Number.isFinite(report.metrics.battleDps), v.id);
  }
});

test('X 模组常态：主击 ×1.25、默认 2 段余震 ×0.625，分别按 15% 判定爆炸', () => {
  const k = kit({ index: 1, effects: {}, talents: GOLD_TALENTS, stage: 3 });
  const { ctx, shots } = probe();
  k.fire!(ctx, false);
  const main = shots.find((s) => s.modelId === 'wisdel.attack')!;
  assert.ok(Math.abs(main.scale - 1.25) < 1e-9, `主击应 1.25（模组3）, got ${main.scale}`);
  const aftershocks = shots.filter((s) => s.modelId === 'wisdel.aftershock');
  assert.equal(aftershocks.length, 2, 'X 模组默认 2 段余震');
  assert.ok(aftershocks.every((s) => Math.abs(s.scale - 0.625) < 1e-9), JSON.stringify(aftershocks.map((s) => s.scale)));
  const bombs = shots.filter((s) => s.modelId === 'wisdel.bomb');
  assert.equal(bombs.length, 2);
  assert.ok(bombs.every((s) => Math.abs(s.scale - 1.75) < 1e-9 && s.weight === 0.15),
    JSON.stringify(bombs.map((s) => [s.scale, s.weight])));
  // 残影爆炸在客户端也是 _attackType NORMAL → 应能触发奥术
  assert.notEqual(bombs[0]!.additional, true, '爆炸可以触发奥术');
});

test('S2 过载前按聚怪目标数结算落地溅射、余震和爆炸', () => {
  for (const [targetCount, expectedAftershocks] of [[1, 2], [2, 4], [3, 6], [undefined, 6]] as const) {
    const k = kit({ index: 2, effects: { wisdel_targets: targetCount }, talents: GOLD_TALENTS });
    const { ctx, shots } = probe({ targets: [0, 1, 2] });
    k.start!(ctx);
    ctx.time = 1;
    k.fire!(ctx, true);
    const count = targetCount ?? 3;
    assert.equal(expectedHits(shots, 'wisdel.attack'), 1);
    assert.equal(expectedHits(shots, 'wisdel.s2.splash'), count - 1);
    assert.equal(expectedHits(shots, 'wisdel.aftershock'), expectedAftershocks);
    const bombHits = count === 1 ? 0.30 : count * (1 - 0.85 ** expectedAftershocks);
    assert.ok(Math.abs(expectedHits(shots, 'wisdel.bomb') - bombHits) < 1e-9);
    assert.ok(shots.every((s) => s.target === 0), '记录观察目标受到的伤害');
    const aftershocks = shots.filter((s) => s.modelId === 'wisdel.aftershock');
    assert.equal(aftershocks.filter((s) => s.scale === 0.625).length, 2);
    assert.equal(aftershocks.filter((s) => s.scale === 0.5).length, expectedAftershocks - 2);
  }
});

test('无模组：1 段余震、主击用天赋 1.15 / 爆炸 1.5', () => {
  const k = kit({ index: 1, stage: 0, moduleType: undefined, effects: {}, talents: GOLD_TALENTS });
  const { ctx, shots } = probe();
  k.fire!(ctx, false);
  assert.equal(shots.filter((s) => s.modelId === 'wisdel.aftershock').length, 1);
  const main = shots.find((s) => s.modelId === 'wisdel.attack')!;
  assert.ok(Math.abs(main.scale - 1.15) < 1e-9, `主击 1.15, got ${main.scale}`);
  const bomb = shots.find((s) => s.modelId === 'wisdel.bomb')!;
  assert.ok(Math.abs(bomb.scale - 1.5) < 1e-9, `爆炸 1.5, got ${bomb.scale}`);
});

test('S1：强化出手的余震倍率变 0.9，且额外 2 段', () => {
  const k = kit({ index: 1, stage: 0, moduleType: undefined,
    effects: { append_atk_scale: 0.9 }, talents: GOLD_TALENTS });
  const { ctx, shots } = probe();
  k.fire!(ctx, true);   // ticket 出手
  assert.equal(shots.filter((s) => s.modelId === 'wisdel.s1.aftershock').length, 3,
    '基础 1 + 额外 2 = 3 段余震');
  const aft = shots.filter((s) => s.modelId === 'wisdel.s1.aftershock')[0]!;
  assert.ok(Math.abs(aft.scale - 0.9 * 1.15) < 1e-9, `余震 0.9×1.15, got ${aft.scale}`);
  const equipped = probe();
  kit({ index: 1, effects: { append_atk_scale: 0.9 } }).fire(equipped.ctx, true);
  assert.equal(equipped.shots.filter((s) => s.modelId === 'wisdel.s1.aftershock').length, 4);
});

test('S2：过载四发各自结算主击、模组余震和残影爆炸', () => {
  const effects = { atk: 0.25, base_attack_time: -0.7, 'attack@atk_scale_ol': 0.7, wisdel_targets: 1 };
  const k = kit({ index: 2, effects, talents: GOLD_TALENTS });
  const mods = k.activeModifiers!(1);
  assert.equal(mods.find((m) => m.k === 'atkPct')?.v, 25);
  assert.equal(mods.find((m) => m.k === 'intervalAdd')?.v, -0.7);

  const { ctx, shots } = probe();
  k.start!(ctx);
  ctx.time = 13;   // 后半段
  k.fire!(ctx, true);
  const ol = shots.filter((s) => s.modelId === 'wisdel.s2.overload');
  assert.equal(ol.length, 4, '过载 4 连发');
  assert.ok(ol.every((s) => Math.abs(s.scale - 1.25 * 0.7) < 1e-9), JSON.stringify(ol.map((s) => s.scale)));
  const aftershocks = shots.filter((s) => s.modelId === 'wisdel.s2.overload.aftershock');
  assert.equal(aftershocks.length, 8, 'X 模组：每发 2 段，四发共 8 段');
  assert.ok(aftershocks.every((s) => Math.abs(s.scale - 1.25 * 0.7 * 0.5) < 1e-9));
  const bombs = shots.filter((s) => s.modelId === 'wisdel.s2.overload.bomb');
  assert.equal(bombs.length, 8, 'X 模组单目标每发两段余震都计入爆炸期望');
  assert.ok(bombs.every((s) => s.scale === 1.75 && s.weight === 0.15));

  for (const [stage, normalExpected, overloadExpected] of [[0, 1, 4], [1, 2, 8]] as const) {
    const variant = kit({ index: 2, stage, talents: GOLD_TALENTS, effects: { ...effects, wisdel_targets: 1 } });
    const sample = probe();
    variant.start!(sample.ctx);
    sample.ctx.time = 12.49;
    variant.fire(sample.ctx, true);
    assert.equal(sample.shots.filter((s) => s.modelId === 'wisdel.aftershock').length, normalExpected);
    sample.shots.length = 0;
    sample.ctx.time = 12.5;
    variant.fire(sample.ctx, true);
    assert.equal(sample.shots.filter((s) => s.modelId === 'wisdel.s2.overload.aftershock').length, overloadExpected);
  }

  for (const [stage, expected, coldBombs, carriedBombs] of [[0, 4, 1.12493, 1.39032], [1, 8, 1.85582, 2.11835]] as const) {
    const variant = kit({ index: 2, stage, talents: GOLD_TALENTS, effects: { ...effects, wisdel_targets: 3 } });
    const sample = probe({ targets: [0, 1, 2] });
    variant.start!(sample.ctx);
    sample.ctx.time = 12.5;
    variant.fire(sample.ctx, true);
    assert.ok(Math.abs(expectedHits(sample.shots, 'wisdel.s2.overload') - 4 / 3) < 1e-9);
    assert.ok(Math.abs(expectedHits(sample.shots, 'wisdel.s2.overload.splash') - 8 / 3) < 1e-9);
    assert.ok(Math.abs(expectedHits(sample.shots, 'wisdel.s2.overload.aftershock') - expected) < 1e-9);
    assert.ok(Math.abs(expectedHits(sample.shots, 'wisdel.s2.overload.bomb') - coldBombs) < 1e-5);
    sample.ctx.time = 30;
    variant.start!(sample.ctx);
    sample.ctx.time = 41;
    variant.fire(sample.ctx, true);
    sample.shots.length = 0;
    sample.ctx.time = 43;
    variant.fire(sample.ctx, true);
    assert.ok(Math.abs(expectedHits(sample.shots, 'wisdel.s2.overload.bomb') - carriedBombs) < 1e-5);
  }
});

test('S3：技能攻击力、攻速、主目标倍率、每轮六发与回技均进入实际时间轴', () => {
  const subject: TeamMember = { slotId: 's', role: 'subject', build: createKitBuild(id, 'golden', 3) };
  const field: ScenarioProfile = {
    ...scenario({ hp: 1e9, def: 0, res: 0 }),
    phases: [{ kind: 'boss', tickRate: 20, duration: 220 }],
  };
  const battle = simulateBattle({ team: { members: [subject] }, scenario: field }, subject);
  assert.equal(battle.panel.atStart.aspd, 107);
  assert.equal(battle.panel.inSkill?.atk, 789 * 2.5);
  assert.ok(Math.abs(battle.panel.inSkill!.interval - 5 * 100 / 107) < 1e-9);
  const [first, second] = battle.main.windows;
  assert.ok(first?.complete && second?.complete);
  const volleys = battle.events.filter((s) => s.castIndex === 0 && s.modelId === 'wisdel.s3');
  assert.equal(volleys.length, 6);
  assert.ok(volleys.every((s) => Math.abs(s.amount - 789 * 2.5 * 1.9 * 1.25) < 1e-9));
  assert.equal(first.end, volleys.at(-1)!.t);
  assert.ok(battle.events.some((s) => s.t > first.end && s.t < second.start && s.modelId === 'wisdel.attack'));
  const firstCast = battle.events.filter((s) => s.castIndex === 0);
  assert.equal(firstCast.filter((s) => s.modelId === 'wisdel.s3.aftershock').length, 12);
  assert.equal(firstCast.filter((s) => s.modelId === 'wisdel.s3.bomb').length, 12);
});

test('S2 攻击目标数默认为 3，可选择 1–3 个目标', () => {
  assert.deepEqual(getOperatorKit(id)?.diyTiers, [5, 6]);
  for (const stage of [0, 1, 2, 3]) {
    const [spec] = kitParamsFor('wisdel', stage);
    assert.equal(spec!.key, 'wisdel_targets');
    assert.equal(spec!.label, '攻击目标数');
    assert.equal(spec!.skillIndex, 2);
    assert.deepEqual([spec!.min, spec!.max, spec!.default], [1, 3, 3]);
  }
});

test('S2 从单目标切到三目标时重分过载主击和溅射，保持余震段数', () => {
  const base = createKitBuild(id, 'golden', 2);
  const one = { ...base, params: { wisdel_targets: 1 } };
  const three = { ...base, params: { wisdel_targets: 3 } };
  const mk = (build: typeof base) => calculate({
    team: { members: [{ slotId: 's', role: 'subject' as TeamMember['role'], build }] },
    scenario: scenario(), bucketSeconds: 0,
  });
  const a = mk(one);
  const b = mk(three);
  assert.ok(b.metrics.battleDamage > a.metrics.battleDamage);
  const oneDirect = model(a, 'wisdel.s2.overload')!.hits;
  assert.ok(Math.abs(model(b, 'wisdel.s2.overload')!.hits - oneDirect / 3) < 1e-9);
  assert.ok(Math.abs(model(b, 'wisdel.s2.overload.splash')!.hits - oneDirect * 2 / 3) < 1e-9);
  assert.ok(Math.abs(model(b, 'wisdel.s2.overload.aftershock')!.hits - model(a, 'wisdel.s2.overload.aftershock')!.hits) < 1e-9);
  assert.ok(model(b, 'wisdel.s2.overload.bomb')!.hits > model(a, 'wisdel.s2.overload.bomb')!.hits);
});

test('模拟层：伤害来源可分辨，share 合计 1', () => {
  const s1 = run(1);
  const s2 = run(2);
  assert.ok(model(s1, 'wisdel.s1'), 'S1 主击');
  assert.ok(model(s2, 'wisdel.attack'), 'S2 常态主击');
  const overloadHits = model(s2, 'wisdel.s2.overload')!.hits + model(s2, 'wisdel.s2.overload.splash')!.hits;
  const overloadAftershock = model(s2, 'wisdel.s2.overload.aftershock')!;
  assert.ok(overloadHits > 0);
  assert.ok(Math.abs(overloadAftershock.hits - overloadHits * 2) < 1e-9);
  const s3 = run(3);
  assert.ok(model(s3, 'wisdel.s3'), 'S3 主击');
  assert.ok(model(s3, 'wisdel.s3.aftershock'), 'S3 余震');
  for (const r of [s1, s2, s3]) {
    assert.equal(model(r, 'wisdel.token'), undefined);
    assert.ok(r.warnings.some((warning) => warning.includes('未计入魂灵之影')));
    const share = r.byModel.reduce((sum, m) => sum + m.share, 0);
    assert.ok(Math.abs(share - 1) < 1e-9, `share 合计 ${share}`);
  }
});
