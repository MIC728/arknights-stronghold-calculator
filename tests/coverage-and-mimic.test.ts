import test from 'node:test';
import assert from 'node:assert/strict';
import { collectModifiers } from '../src/resolve/pipeline.ts';
import { sumOf } from '../src/domain/modifier.ts';
import { membership } from '../src/resolve/covenant-state.ts';
import { resolveEquipment } from '../src/resolve/equipment.ts';
import { DEFAULT_FORMULA, DEFAULT_ROUNDING } from '../src/domain/scenario.ts';
import { emptySkillScheme } from '../src/domain/build.ts';
import type { OperatorBuild } from '../src/domain/build.ts';
import type { ScenarioProfile } from '../src/domain/scenario.ts';
import type { TeamMember } from '../src/domain/team.ts';

const scenario = (coverage?: { elementBurst?: number; abnormal?: number }): ScenarioProfile => ({
  phases: [],
  target: { def: 0, res: 0, hp: 1e9 },
  rounding: DEFAULT_ROUNDING,
  formula: DEFAULT_FORMULA,
  ...(coverage ? { battle: { coverage } } : {}),
});

const buildWith = (itemId: string): OperatorBuild => ({
  operatorId: 'char_180_amgoat', state: 'golden', level: 60, elite: 2,
  modules: [], potential: 0,
  equipment: [{ source: 'slot', itemId, grade: 1 }],
  skillScheme: emptySkillScheme(),
});

const equipDamageMult = (itemId: string, coverage?: { elementBurst?: number; abnormal?: number }) =>
  sumOf(
    collectModifiers({
      operatorId: 'char_180_amgoat',
      build: buildWith(itemId),
      scenario: scenario(coverage),
      covenants: [],
      at: 0,
    }).filter((m) => m.src === `equip:${itemId}`),
    'damageMult',
  );

test('元素爆发加伤按覆盖率缩放（乘区只缩放超出 1 的部分）', () => {
  assert.equal(equipDamageMult('gear_瓶装烈性反应', { elementBurst: 1 }), 1.3);
  assert.ok(Math.abs(equipDamageMult('gear_瓶装烈性反应', { elementBurst: 0.5 }) - 1.15) < 1e-9);
  assert.ok(Math.abs(equipDamageMult('gear_瓶装烈性反应', { elementBurst: 0 }) - 1) < 1e-9);
});

test('异常状态加伤按覆盖率缩放', () => {
  assert.equal(equipDamageMult('gear_驱逐者警棍', { abnormal: 1 }), 1.3);
  assert.ok(Math.abs(equipDamageMult('gear_驱逐者警棍', { abnormal: 0.5 }) - 1.15) < 1e-9);
});

test('未设覆盖率时默认 100%', () => {
  assert.equal(equipDamageMult('gear_瓶装烈性反应'), 1.3);
});

test('谢拉格默认 100% 寒冷覆盖：直接用 (135 + 1×层)% 分支', () => {
  const mods = collectModifiers({
    operatorId: 'char_180_amgoat',
    build: buildWith('gear_精准狙击镜'),
    scenario: scenario(),
    covenants: [{ id: 'kjeragShip', stacks: 100, active: true, contributors: 3 }],
    at: 0,
  }).filter((m) => m.src === 'covenant:kjeragShip');
  assert.equal(mods.length, 1);
  assert.ok(Math.abs(sumOf(mods, 'damageMult') - 2.35) < 1e-9);
});

test('维多利亚 6 人：每件装备 +40% 攻击，进阶装备 +80%', () => {
  const build: OperatorBuild = {
    ...buildWith('gear_精准狙击镜'),
    equipment: [
      { source: 'slot', itemId: 'gear_精准狙击镜', grade: 1 },
      { source: 'slot', itemId: 'gear_维式重锤', grade: 2 },
    ],
  };
  const at = (contributors: number) => sumOf(
    collectModifiers({
      operatorId: 'char_180_amgoat',
      build,
      scenario: scenario(),
      covenants: [{ id: 'victoriaShip', stacks: 0, active: true, contributors }],
      at: 0,
    }).filter((m) => m.src === 'covenant:victoriaShip' && m.k === 'atkPct'),
    'atkPct',
  );
  assert.equal(at(6), 120);
  assert.equal(at(5), 0);
});

test('变形同构体继承同干员另一件装备的户口', () => {
  const member = {
    build: {
      operatorId: 'char_180_amgoat', state: 'golden' as const,
      equipment: [{ itemId: 'gear_变形同构体' }, { itemId: 'gear_精准狙击镜' }],
    },
  };
  const ids = membership(member);
  assert.ok(ids.includes('preciShip'), '应继承精准狙击镜的 preciShip');
  assert.ok(ids.includes('lethaniaShip'), '原有户口应保留');
  assert.ok(!ids.includes('yanShip'), '不应凭空多出户口');
});

test('变形同构体没有另一件带户口的装备时会告警', () => {
  const build = buildWith('gear_变形同构体');
  const team: TeamMember = { slotId: 's', build, role: 'subject' };
  const { warnings } = resolveEquipment(team, [team]);
  assert.ok(warnings.some((w) => w.includes('变形同构体')));
});

test('莱塔尼亚 6 人：乐部攻速按参数常驻，默认 100', () => {
  const build = buildWith('gear_精准狙击镜');
  const aspdOf = (contributors: number, lethania6Aspd?: number) => sumOf(
    collectModifiers({
      operatorId: 'char_180_amgoat',
      build,
      scenario: { ...scenario(), ...(lethania6Aspd === undefined ? {} : { battle: { lethania6Aspd } }) },
      covenants: [{ id: 'lethaniaShip', stacks: 0, active: true, contributors }],
      at: 0,
    }).filter((m) => m.src === 'covenant:lethaniaShip' && m.k === 'aspd'),
    'aspd',
  );
  assert.equal(aspdOf(6), 100);
  assert.equal(aspdOf(6, 60), 60);
  assert.equal(aspdOf(5, 100), 0);
});
