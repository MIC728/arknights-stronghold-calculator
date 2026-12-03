import test from 'node:test';
import assert from 'node:assert/strict';
import { createKitBuild } from '../src/data/kits.ts';
import { simulateBattle } from '../src/engine/battle.ts';
import { calculate } from '../src/engine/evaluate.ts';
import { allCovenants, covenantUsesStacks, equipmentHasGrade, getEquipment, getEquipmentTier } from '../src/data/store.ts';
import { activeCovenants } from '../src/resolve/covenant-state.ts';
import { resolveEquipment } from '../src/resolve/equipment.ts';
import { DEFAULT_FORMULA, DEFAULT_ROUNDING } from '../src/domain/scenario.ts';
import type { ScenarioProfile } from '../src/domain/scenario.ts';
import type { TeamMember } from '../src/domain/team.ts';

const scenario = (duration: number, res = 0): ScenarioProfile => ({
  phases: [{ kind: 'wave', duration, tickRate: 20 }],
  target: { hp: 1e9, def: 0, res },
  formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING,
});

const total = (events: readonly { amount: number }[]): number =>
  events.reduce((sum, event) => sum + event.amount, 0);

test('开战面板按第一帧采集，不随观测时长漂移', () => {
  const build = { ...createKitBuild('char_180_amgoat', 'golden', 3),
    equipment: [{ source: 'slot' as const, itemId: 'gear_动能加速器', grade: 1 as const }] };
  const members: TeamMember[] = [{ slotId: 'subject', role: 'subject', build }];
  const short = simulateBattle({ team: { members }, scenario: scenario(10) }, members[0]!);
  const long = simulateBattle({ team: { members }, scenario: scenario(60) }, members[0]!);
  assert.equal(short.panel.atStart.aspd, long.panel.atStart.aspd);
  assert.equal(short.panel.atStart.interval, long.panel.atStart.interval);
});

test('steadyDps 用参考战斗计算，不随观测窗口漂移', () => {
  const build = createKitBuild('char_180_amgoat', 'golden', 3);
  const members: TeamMember[] = [{ slotId: 'subject', role: 'subject', build }];
  const short = calculate({ team: { members }, scenario: scenario(1) });
  const long = calculate({ team: { members }, scenario: scenario(60) });
  assert.ok(Math.abs(short.metrics.steadyDps - long.metrics.steadyDps) < 1e-6,
    `${short.metrics.steadyDps} != ${long.metrics.steadyDps}`);
});

test('浊心斯卡蒂 S2 常驻鼓舞已迁移到干员模型', () => {
  const subjectBuild = createKitBuild('char_180_amgoat', 'golden', 3);
  const base: TeamMember[] = [{ slotId: 'subject', role: 'subject', build: subjectBuild }];
  const withSkadi: TeamMember[] = [...base, {
    slotId: 'sup', role: 'support', build: createKitBuild('char_1012_skadi2', 'golden', 2),
  }];
  const before = simulateBattle({ team: { members: base }, scenario: scenario(90) }, base[0]!);
  const after = simulateBattle({ team: { members: withSkadi }, scenario: scenario(90) }, withSkadi[0]!);
  assert.ok(total(after.events) > total(before.events));
  assert.ok(after.support.some((m) => m.src === 'skill:浊心斯卡蒂' && m.k === 'atkFinalAdd'));
  assert.ok(after.support.some((m) => m.src === 'skill:浊心斯卡蒂' && m.k === 'defFinalAdd'));
});

test('调和是开关型盟约，不要求层数', () => {
  assert.equal(covenantUsesStacks('maniShip'), false);
  assert.equal(covenantUsesStacks('ursusShip'), true);
  assert.equal(covenantUsesStacks('swiftShip'), true);
});

test('调和给核心盟约 +1 激活人数', () => {
  const member = (slotId: string, operatorId: string, covenantIds: readonly string[]) => ({
    slotId,
    build: { operatorId, state: 'golden' as const, equipment: [] },
    covenantIds,
  });
  const core = allCovenants().find((c) => c.category === 'core' &&
    c.activateCount >= 3 && c.id !== 'suntShip')!;
  const states = activeCovenants([
    member('a', 'char_180_amgoat', [core.id]),
    member('b', 'char_1037_amiya3', [core.id]),
    { build: { operatorId: 'char_4134_cetsyr', state: 'golden' as const, equipment: [] } },
  ], [], 3);
  assert.equal(states.get(core.id)?.contributors, 2);
  assert.equal(states.get(core.id)?.activationCount, 3);
  assert.equal(states.get(core.id)?.active, true);
});

test('莱塔尼亚小鼓有金档', () => {
  assert.equal(equipmentHasGrade(getEquipment('gear_莱塔尼亚小鼓')!, 2), true);
});

test('单档合成装备没有进阶档，结算给出警告', () => {
  const synthesized = getEquipment('gear_动能轰击弩')!;
  assert.equal(equipmentHasGrade(synthesized, 1), true);
  assert.equal(equipmentHasGrade(synthesized, 2), false);
  assert.equal(getEquipmentTier(synthesized, 2)?.grade, 1);

  const member = {
    slotId: 's', role: 'subject' as const,
    build: { ...createKitBuild('char_4134_cetsyr', 'golden', 2),
      equipment: [{ source: 'slot' as const, itemId: 'gear_动能轰击弩', grade: 2 as const }] },
  };
  const resolved = resolveEquipment(member, [member]);
  assert.ok(resolved.warnings.some((w) => w.includes('没有进阶档')));
});

test('可靠怀表金档是技力 -40%，并改变魔王技能轴', () => {
  const watch = getEquipment('gear_可靠怀表')!;
  assert.equal(equipmentHasGrade(watch, 2), true);
  assert.deepEqual(getEquipmentTier(watch, 2)?.effects, [
    { trigger: 'passive', kind: 'costPct', pct: 0.4 },
    { trigger: 'passive', kind: 'skillAspd', aspd: -25 },
  ]);
  const casts = (grade: 1 | 2) => {
    const build = { ...createKitBuild('char_4134_cetsyr', 'golden', 2),
      equipment: [{ source: 'slot' as const, itemId: 'gear_可靠怀表', grade }] };
    const members = [{ slotId: 'subject', role: 'subject' as const, build }];
    return simulateBattle({ team: { members }, scenario: scenario(90) }, members[0]!).main.casts;
  };
  assert.notDeepEqual(casts(1), casts(2));
});

test('5 名莱塔尼亚 + 魔王调和 = 6 人，攻速生效', () => {
  const ids = ['char_180_amgoat', 'char_1016_agoat2', 'char_4098_vvana',
    'char_4116_blkkgt', 'char_4047_pianst'];
  const members: TeamMember[] = ids.map((id, i) => ({
    slotId: `s${i}`, role: i === 0 ? 'subject' : 'support',
    build: createKitBuild(id, 'golden', 2), covenantIds: ['lethaniaShip'],
  }));
  members.push({ slotId: 'cetsyr', role: 'support', build: createKitBuild('char_4134_cetsyr', 'golden', 2) });
  const withBuff = simulateBattle({ team: { members },
    scenario: { ...scenario(10), battle: { lethania6Aspd: 100 } } }, members[0]!);
  const without = simulateBattle({ team: { members },
    scenario: { ...scenario(10), battle: { lethania6Aspd: 0 } } }, members[0]!);
  assert.ok(withBuff.panel.atStart.aspd > without.panel.atStart.aspd);
  assert.ok(!withBuff.warnings.some((w) => w.includes('未生效')));
});

test('莱塔尼亚 6 人攻速未满足条件时给出明确警告', () => {
  const sixIds = ['char_180_amgoat', 'char_1016_agoat2', 'char_4098_vvana',
    'char_4116_blkkgt', 'char_4047_pianst', 'char_4031_liesel'];
  const partial: TeamMember[] = sixIds.slice(0, 4).map((id, i) => ({
    slotId: `s${i}`, role: i === 0 ? 'subject' : 'support',
    build: createKitBuild(id, 'golden', 2), covenantIds: ['lethaniaShip'],
  }));
  const short = simulateBattle({ team: { members: partial },
    scenario: { ...scenario(10), battle: { lethania6Aspd: 100 } } }, partial[0]!);
  assert.ok(short.warnings.some((w) => w.includes('需要 6')));

  const six: TeamMember[] = sixIds.map((id, i) => ({
    slotId: `s${i}`, role: i === 0 ? 'subject' : 'support',
    build: createKitBuild(id, 'golden', 2), covenantIds: ['lethaniaShip'],
  }));
  const full = simulateBattle({ team: { members: six },
    scenario: { ...scenario(10), battle: { lethania6Aspd: 100 } } }, six[0]!);
  assert.ok(!full.warnings.some((w) => w.includes('未生效')));

  const mixed: TeamMember[] = [
    { slotId: 'subject', role: 'subject', build: createKitBuild('char_4179_monstr', 'golden', 2) },
    ...sixIds.map((id, i) => ({ slotId: `s${i + 1}` as string, role: 'support' as const,
      build: createKitBuild(id, 'golden', 2), covenantIds: ['lethaniaShip'] })),
  ];
  const offSubject = simulateBattle({ team: { members: mixed },
    scenario: { ...scenario(10), battle: { lethania6Aspd: 100 } } }, mixed[0]!);
  assert.ok(offSubject.warnings.some((w) => w.includes('主输出不是莱塔尼亚')));
});

test('无 DPS 影响的装备静默，DPS 相关保留', () => {
  assert.equal(getEquipment('gear_伪装服')?.needsModel, false);
  assert.equal(getEquipment('gear_伪装服')?.unmodeledEffects, undefined);
  assert.equal(getEquipment('gear_乌萨斯呼吸器')?.needsModel, true);
  assert.ok(getEquipment('gear_乌萨斯呼吸器')?.unmodeledEffects?.length);
});

test('电流锤穿防/穿抗带麻痹覆盖；汲取者之心/博士投影静默', () => {
  const current = getEquipment('gear_电流维式重锤')!;
  assert.equal(current.needsModel, false);
  assert.ok(current.tiers.every((tier) =>
    tier.mods.some((mod) => mod.k === 'ignoreDefPct' && mod.value === 30 && mod.coverage === 'paralysis')));
  const tremble = getEquipment('gear_战栗维式重锤')!;
  assert.ok(tremble.tiers.every((tier) => !tier.mods.some((mod) => mod.k === 'ignoreDefPct')));
  for (const id of ['gear_汲取者之心', 'gear_博士投影']) {
    const equipment = getEquipment(id)!;
    assert.equal(equipment.needsModel, false);
    assert.equal(equipment.unmodeledEffects, undefined);
  }
});

test('麻痹覆盖率线性折算；触发保底时 warning', () => {
  const member: TeamMember = {
    slotId: 'subject', role: 'subject',
    build: { ...createKitBuild('char_180_amgoat', 'golden', 3),
      equipment: [{ source: 'slot', itemId: 'gear_电流维式重锤', grade: 2 }] },
  };
  const run = (paralysis: number) => simulateBattle({
    team: { members: [member] },
    scenario: { ...scenario(60, 30), battle: { coverage: { paralysis } } },
  }, member);
  const total = (battle: ReturnType<typeof simulateBattle>) =>
    battle.events.reduce((sum, event) => sum + event.amount, 0);
  const full = run(1), half = run(0.5), none = run(0);
  assert.ok(total(full) > total(half));
  assert.ok(total(half) > total(none));

  const floored = simulateBattle({
    team: { members: [member] },
    scenario: { ...scenario(10, 30), target: { hp: 1e9, def: 0, res: 200 },
      battle: { coverage: { paralysis: 0.5 } } },
  }, member);
  assert.ok(floored.warnings.some((w) => w.includes('最低伤害保底')));
});

test('三坚守脆弱默认 100% 覆盖，覆盖率线性缩放', () => {
  const ids = ['char_180_amgoat', 'char_4133_logos', 'char_4179_monstr'];
  const members: TeamMember[] = ids.map((id, i) => ({
    slotId: `s${i}`, role: i === 0 ? 'subject' : 'support',
    build: createKitBuild(id, 'golden', 3), covenantIds: ['steadShip'],
  }));
  const run = (uptime?: number) => simulateBattle({
    team: { members },
    scenario: { ...scenario(10), ...(uptime === undefined ? {} : { battle: { steadfastUptime: uptime } }) },
  }, members[0]!);
  assert.equal(run().target0.fragility.physical, 40);
  assert.equal(run(0.5).target0.fragility.physical, 20);
  assert.equal(run(0).target0.fragility.physical, 0);
  assert.ok(!run().warnings.some((w) => w.includes('未计入 40% 脆弱')));
});
