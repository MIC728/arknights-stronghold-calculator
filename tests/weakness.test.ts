import test from 'node:test';
import assert from 'node:assert/strict';
import { baseTargetState, mitigate, settleDamage, weaknessType } from '../src/engine/target.ts';
import { DEFAULT_FORMULA } from '../src/domain/scenario.ts';
import type { DamageType } from '../src/domain/damage.ts';

const stats = { atk: 1000, damageMult: 1, ignoreDefPct: 0, ignoreResPct: 0, ignoreDefFlat: 0, ignoreResFlat: 0,
  pen: { phys: 0, arts: 0 } };
const target = (def: number, res: number) => baseTargetState({ def, res, hp: 1e9 });
const hit = (type: DamageType) => ({ type, atkScale: 1 });

test('弱点伤害：取理论物理/法术中更高的一侧', () => {
  // def 300 / res 0：物理 700，法术 1000 → 法术
  assert.equal(weaknessType(hit('physical'), stats, target(300, 0), DEFAULT_FORMULA), 'arts');
  // def 0 / res 90：物理 1000，法术 100 → 物理
  assert.equal(weaknessType(hit('arts'), stats, target(0, 90), DEFAULT_FORMULA), 'physical');
});

test('弱点伤害：理论值近似相等时不转换', () => {
  // def 500 / res 50：物理 500，法术 500
  assert.equal(weaknessType(hit('physical'), stats, target(500, 50), DEFAULT_FORMULA), 'physical');
  assert.equal(weaknessType(hit('arts'), stats, target(500, 50), DEFAULT_FORMULA), 'arts');
});

test('弱点伤害：真实/元素伤害不参与转换', () => {
  assert.equal(weaknessType(hit('true'), stats, target(300, 0), DEFAULT_FORMULA), 'true');
  assert.equal(weaknessType(hit('element'), stats, target(300, 0), DEFAULT_FORMULA), 'element');
});

test('mitigate 按选中的类型结算（弱点伤害）', () => {
  const t = target(300, 0);
  const dmg = mitigate({ type: 'physical', atkScale: 1, weakness: true }, stats, t, DEFAULT_FORMULA);
  assert.equal(dmg, 1000);
});
test('同一次概率命中的不同分支可分别结算物理和法术', () => {
  const result = settleDamage(
    { t: 0, type: 'physical', atkScale: 1, weakness: true, tags: ['attack'], isAdditional: false, modelId: 'test' },
    { atk: 1000, damageMult: 1, ignoreDefPct: 0, ignoreResPct: 0, ignoreDefFlat: 0, ignoreResFlat: 0,
      pen: { phys: 0, arts: 0 } },
    target(300, 20), DEFAULT_FORMULA, [{ probability: 0.5, multiplier: 2 }], 0.5,
  );
  assert.deepEqual(result, {
    amount: 625,
    byType: { physical: 425, arts: 200, true: 0, element: 0 },
    atoms: [
      { prob: 0.25, damage: 800, type: 'arts' },
      { prob: 0.25, damage: 1700, type: 'physical', atkMultiplier: 2 },
    ],
  });
});
