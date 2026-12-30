import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveEquipment } from '../src/resolve/equipment.ts';
import { collectModifiers } from '../src/resolve/pipeline.ts';
import { sumOf } from '../src/domain/modifier.ts';
import { DEFAULT_FORMULA, DEFAULT_ROUNDING } from '../src/domain/scenario.ts';
import { emptySkillScheme } from '../src/domain/build.ts';
import type { EquipmentInstance } from '../src/domain/build.ts';
import type { OperatorBuild } from '../src/domain/build.ts';
import type { ScenarioProfile } from '../src/domain/scenario.ts';
import type { TeamMember } from '../src/domain/team.ts';
import type { Hit } from '../src/domain/damage.ts';

const scenario: ScenarioProfile = {
  phases: [],
  target: { def: 0, res: 0, hp: 1e9 },
  rounding: DEFAULT_ROUNDING,
  formula: DEFAULT_FORMULA,
};

const equip = (itemId: string): EquipmentInstance => ({ source: 'slot', itemId, grade: 1 });

const buildWith = (...itemIds: string[]): OperatorBuild => ({
  operatorId: 'char_180_amgoat', state: 'golden', level: 60, elite: 2,
  modules: [], potential: 0,
  equipment: itemIds.map(equip),
  skillScheme: emptySkillScheme(),
});

const solo = (...itemIds: string[]): TeamMember => {
  const build = buildWith(...itemIds);
  return { slotId: 's', build, role: 'subject' };
};

test('萨尔贡浓茶：技力自然回复 +0.15/秒', () => {
  const team = solo('gear_萨尔贡浓茶');
  const hooks = resolveEquipment(team, [team]);
  assert.equal(hooks.spRegen, 0.15);
});

test('可靠怀表：技力消耗 -20%，技能期间攻速 -25', () => {
  const team = solo('gear_可靠怀表');
  const hooks = resolveEquipment(team, [team]);
  assert.equal(hooks.costPct, 0.2);
  assert.equal(hooks.skillAspd, -25);
});

test('伊比利亚骨刺刀：追加 25% 攻击力的法术命中', () => {
  const team = solo('gear_伊比利亚骨刺刀');
  const hooks = resolveEquipment(team, [team]);
  const hit: Hit = { t: 0, type: 'arts', atkScale: 1, tags: ['skill'], modelId: 'test', isAdditional: false };
  const extra = hooks.additional(hit);
  assert.equal(extra.length, 1);
  assert.equal(extra[0]!.type, 'arts');
  assert.equal(extra[0]!.atkScale, 0.25);
  // 附加命中自身不再触发追加
  assert.equal(hooks.additional({ ...hit, isAdditional: true }).length, 0);
});

test('终极维式重锤：每有一种特殊维式重锤 +20% 攻击，并继承特殊效果', () => {
  const field = [
    equip('gear_终极维式重锤'),
    equip('gear_加速维式重锤'),
    equip('gear_灼燃维式重锤'),
  ];
  const mods = collectModifiers({
    operatorId: 'char_180_amgoat',
    build: buildWith('gear_终极维式重锤'),
    scenario,
    covenants: [],
    at: 0,
    fieldEquipment: field,
  }).filter((m) => m.src === 'equip:gear_终极维式重锤');
  assert.equal(sumOf(mods, 'atkPct'), 40);
  assert.equal(sumOf(mods, 'aspd'), 30);
});

test('终极维式重锤：五种特殊锤都计数，普通锤不计；不继承特殊锤自身攻击力', () => {
  const field = [
    equip('gear_终极维式重锤'),
    equip('gear_维式重锤'),
    equip('gear_加速维式重锤'),
    equip('gear_坚固维式重锤'),
    equip('gear_战栗维式重锤'),
    equip('gear_灼燃维式重锤'),
    equip('gear_电流维式重锤'),
  ];
  const mods = collectModifiers({
    operatorId: 'char_180_amgoat',
    build: buildWith('gear_终极维式重锤'),
    scenario,
    covenants: [],
    at: 0,
    fieldEquipment: field,
  }).filter((m) => m.src === 'equip:gear_终极维式重锤');
  assert.equal(sumOf(mods, 'atkPct'), 100, '5 种特殊锤 × 20%');
  assert.equal(sumOf(mods, 'aspd'), 30);
  assert.equal(sumOf(mods, 'ignoreDefPct'), 30);
  assert.equal(mods.find((m) => m.k === 'ignoreDefPct')?.coverage, 'paralysis');
});

test('终极维式重锤手动组合：只吃勾选的特殊锤，仍然按种类加攻', () => {
  const field = [equip('gear_终极维式重锤')];
  const terminalHammer = {
    mode: 'manual' as const,
    hammers: ['gear_坚固维式重锤', 'gear_战栗维式重锤', 'gear_灼燃维式重锤'],
  };
  const mods = collectModifiers({
    operatorId: 'char_180_amgoat',
    build: buildWith('gear_终极维式重锤'),
    scenario: { ...scenario, battle: { terminalHammer } },
    covenants: [],
    at: 0,
    fieldEquipment: field,
  }).filter((m) => m.src === 'equip:gear_终极维式重锤');
  assert.equal(sumOf(mods, 'atkPct'), 60);
});

test('终极维式重锤手动组合会继承灼燃的持续伤害效果', () => {
  const team = solo('gear_终极维式重锤');
  const hooks = resolveEquipment(team, [team], {
    mode: 'manual',
    hammers: ['gear_灼燃维式重锤'],
  });
  const hit: Hit = { t: 0, type: 'arts', atkScale: 1, tags: ['skill'], modelId: 'test', isAdditional: false };
  assert.ok(Math.abs(hooks.burningBuildup(hit, 100) - 10) < 1e-12);
});

test('终极维式重锤只把「普通维式重锤」算作无特殊效果', () => {
  const mods = collectModifiers({
    operatorId: 'char_180_amgoat',
    build: buildWith('gear_终极维式重锤'),
    scenario,
    covenants: [],
    at: 0,
    fieldEquipment: [equip('gear_终极维式重锤'), equip('gear_维式重锤')],
  }).filter((m) => m.src === 'equip:gear_终极维式重锤');
  assert.equal(sumOf(mods, 'atkPct'), 0);
});

test('天马之耀：非附加伤害追加 30% 攻击力真实伤害', () => {
  const team = solo('gear_天马之耀');
  const hooks = resolveEquipment(team, [team]);
  const hit: Hit = { t: 0, type: 'physical', atkScale: 1, tags: ['skill'], modelId: 'test', isAdditional: false };
  const extra = hooks.additional(hit);
  assert.equal(extra.length, 1);
  assert.equal(extra[0]!.type, 'true');
  assert.equal(extra[0]!.atkScale, 0.3);
  assert.equal(extra[0]!.modelId, 'equip:gear_天马之耀');
  assert.equal(hooks.additional({ ...hit, isAdditional: true }).length, 0);
});

test('动能轰击弩：攻速叠满后 30% 概率追加 100% 物理伤害', () => {
  const team = solo('gear_动能轰击弩');
  const hooks = resolveEquipment(team, [team]);
  const hit: Hit = { t: 0, type: 'physical', atkScale: 1, tags: ['skill'], modelId: 'test', isAdditional: false };
  assert.equal(hooks.splash(hit, 59, [0]).length, 0);
  const specs = hooks.splash(hit, 60, [0, 1]);
  assert.equal(specs.length, 2);
  assert.equal(specs[0]!.type, 'physical');
  assert.equal(specs[0]!.atkScale, 1);
  assert.ok(Math.abs(specs[0]!.weight - 0.15) < 1e-12);
  assert.equal(specs[0]!.modelId, 'equip:gear_动能轰击弩.splash');
});

test('双模机械臂：weakness 标记', () => {
  const team = solo('gear_双模机械臂');
  assert.equal(resolveEquipment(team, [team]).weakness, true);
});

test('两件终极锤各自加攻，继承的同名子效果只计一次', () => {
  const build = buildWith('gear_终极维式重锤', 'gear_终极维式重锤');
  const mods = collectModifiers({ operatorId: build.operatorId, build, scenario, covenants: [], at: 0,
    fieldEquipment: [...build.equipment, equip('gear_加速维式重锤')] });
  assert.equal(sumOf(mods, 'atkPct'), 40);
  assert.equal(sumOf(mods, 'aspd'), 30);
});

test('自身特殊锤参与计数，不再重复继承效果', () => {
  const build = buildWith('gear_终极维式重锤', 'gear_加速维式重锤');
  const mods = collectModifiers({ operatorId: build.operatorId, build, scenario, covenants: [], at: 0 });
  assert.equal(sumOf(mods.filter(m => m.src === 'equip:gear_终极维式重锤'), 'atkPct'), 20);
  assert.equal(sumOf(mods, 'aspd'), 30);
});
