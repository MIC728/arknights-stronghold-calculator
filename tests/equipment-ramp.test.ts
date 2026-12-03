import test from 'node:test';
import assert from 'node:assert/strict';
import { collectModifiers } from '../src/resolve/pipeline.ts';
import { sumOf } from '../src/domain/modifier.ts';
import { DEFAULT_FORMULA, DEFAULT_ROUNDING } from '../src/domain/scenario.ts';
import { emptySkillScheme } from '../src/domain/build.ts';
import type { CovenantState, OperatorBuild } from '../src/domain/build.ts';
import type { ModifierKey } from '../src/domain/modifier.ts';
import type { ScenarioProfile } from '../src/domain/scenario.ts';

const scenario: ScenarioProfile = {
  phases: [],
  target: { def: 0, res: 0, hp: 1e9 },
  rounding: DEFAULT_ROUNDING,
  formula: DEFAULT_FORMULA,
};

const buildWith = (itemId: string, grade: 1 | 2 = 1): OperatorBuild => ({
  operatorId: 'char_180_amgoat', state: 'golden', level: 60, elite: 2,
  modules: [], potential: 0,
  equipment: [{ source: 'slot', itemId, grade }],
  skillScheme: emptySkillScheme(),
});

/** 只看该装备自己产出的修饰符，避免 simBonus 等干扰。 */
const equipSum = (
  itemId: string,
  key: ModifierKey,
  opts: { at?: number; attacks?: number; skillCasts?: number; heals?: number; inSkill?: boolean;
    covenants?: readonly CovenantState[]; grade?: 1 | 2 } = {},
): number =>
  sumOf(
    collectModifiers({
      operatorId: 'char_180_amgoat',
      build: buildWith(itemId, opts.grade),
      scenario,
      covenants: opts.covenants ?? [],
      at: opts.at ?? 0,
      equipmentState: { attacks: opts.attacks ?? 0, skillCasts: opts.skillCasts ?? 0,
        heals: opts.heals ?? 0, inSkill: opts.inSkill ?? false },
    }).filter((m) => m.src === `equip:${itemId}`),
    key,
  );

test('动能加速器：每次攻击或治疗 +2 攻速，60 层封顶', () => {
  assert.equal(equipSum('gear_动能加速器', 'aspd', { attacks: 0 }), 0);
  assert.equal(equipSum('gear_动能加速器', 'aspd', { attacks: 10 }), 20);
  assert.equal(equipSum('gear_动能加速器', 'aspd', { attacks: 10, heals: 5 }), 30);
  assert.equal(equipSum('gear_动能加速器', 'aspd', { attacks: 100, heals: 100 }), 120);
});

test('炎国短刀：每次施法 +5% 攻击，10 层封顶', () => {
  assert.equal(equipSum('gear_炎国短刀', 'atkPct', { skillCasts: 4 }), 20);
  assert.equal(equipSum('gear_炎国短刀', 'atkPct', { skillCasts: 99 }), 50);
});

test('灵巧涡轮手套：每秒 +2 攻速，20 层封顶', () => {
  assert.equal(equipSum('gear_灵巧涡轮手套', 'aspd', { at: 5 }), 10);
  assert.equal(equipSum('gear_灵巧涡轮手套', 'aspd', { at: 999 }), 40);
});

test('佣兵名牌：每激活 1 种盟约 +6% 攻击/生命，8 层封顶', () => {
  const covenant = (id: string): CovenantState => ({ id, stacks: 3, active: true, contributors: 3 });
  const three = [covenant('yanShip'), covenant('preciShip'), covenant('arcaneShip')];
  assert.equal(equipSum('gear_佣兵名牌', 'atkPct', { covenants: three }), 18);
  assert.equal(equipSum('gear_佣兵名牌', 'hpPct', { covenants: three }), 18);
  const many = Array.from({ length: 12 }, (_, i) => covenant(`c${i}`));
  assert.equal(equipSum('gear_佣兵名牌', 'atkPct', { covenants: many }), 48);
});

test('金色佣兵名牌：每激活 1 种盟约 +12% 攻击/生命，8 层封顶', () => {
  const many = Array.from({ length: 12 }, (_, i) =>
    ({ id: `c${i}`, stacks: 3, active: true, contributors: 3 }));
  assert.equal(equipSum('gear_佣兵名牌', 'atkPct', { covenants: many, grade: 2 }), 96);
  assert.equal(equipSum('gear_佣兵名牌', 'hpPct', { covenants: many, grade: 2 }), 96);
});

test('汲取者之镰：静态 +30% 攻击 / +30 攻速，技能期间翻倍', () => {
  assert.equal(equipSum('gear_汲取者之镰', 'atkPct'), 30);
  assert.equal(equipSum('gear_汲取者之镰', 'aspd'), 30);
  assert.equal(equipSum('gear_汲取者之镰', 'atkPct', { inSkill: true }), 60);
  assert.equal(equipSum('gear_汲取者之镰', 'aspd', { inSkill: true }), 60);
});

test('卡西米尔竞技旗：15 秒后每 0.5 秒衰减 -0.04，最低 1.0', () => {
  assert.equal(equipSum('gear_卡西米尔竞技旗', 'damageMult', { at: 0 }), 1.35);
  assert.equal(equipSum('gear_卡西米尔竞技旗', 'damageMult', { at: 15 }), 1.35);
  assert.ok(Math.abs(equipSum('gear_卡西米尔竞技旗', 'damageMult', { at: 15.5 }) - 1.31) < 1e-9);
  assert.ok(Math.abs(equipSum('gear_卡西米尔竞技旗', 'damageMult', { at: 20 }) - 1) < 1e-9);
  assert.equal(equipSum('gear_卡西米尔竞技旗', 'damageMult', { at: 30 }), 1);
});
