import assert from 'node:assert/strict';
import test from 'node:test';
import { calculate, createKitBuild, DEFAULT_FORMULA, DEFAULT_ROUNDING } from '../src/index.ts';
import type { ScenarioProfile } from '../src/index.ts';
import { zeroByType } from '../src/domain/damage.ts';
import { DAMAGE_CAP_ZERO_LIMIT, zeroCappedDamage } from '../src/engine/target.ts';

const settled = (amount: number, hitChance?: number) =>
  ({ amount, byType: zeroByType(), ...(hitChance === undefined ? {} : { hitChance }) });

test('限伤清0：单发 >30万清0，≤30万保留，关闭时原样返回', () => {
  assert.equal(DAMAGE_CAP_ZERO_LIMIT, 300_000);
  assert.equal(zeroCappedDamage(settled(300_001), 1, true).amount, 0);
  assert.equal(zeroCappedDamage(settled(300_000), 1, true).amount, 300_000);
  assert.equal(zeroCappedDamage(settled(300_001), 1, false).amount, 300_001);
});

test('限伤清0：期望命中按加权前的单发伤害判定（10% 概率 100 万 → 0，不是期望 10 万）', () => {
  // 10% 概率造成 100 万：settleDamage 已加权，amount = 10 万；还原后 100 万 → 清 0。
  assert.equal(zeroCappedDamage(settled(100_000), 0.1, true).amount, 0);
  // 关闭时保留期望 10 万。
  assert.equal(zeroCappedDamage(settled(100_000), 0.1, false).amount, 100_000);
  // 10% 概率造成 30 万：不清 0。
  assert.equal(zeroCappedDamage(settled(30_000), 0.1, true).amount, 30_000);
});

test('限伤清0：按闪避前的单发伤害还原', () => {
  // amount = 300001 × 0.5 = 150000.5；还原后 > 30 万 → 清 0。
  assert.equal(zeroCappedDamage(settled(150_000.5, 0.5), 1, true).amount, 0);
});

test('限伤清0 开关接入场景并写入 warning；低伤害配装总伤不变', () => {
  const base: ScenarioProfile = {
    phases: [{ kind: 'wave', tickRate: 20, duration: 30 }],
    formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING, target: { hp: 1e9, def: 0, res: 0 },
  };
  const run = (damageCapZero: boolean) => calculate({
    team: { members: [{ slotId: 's', role: 'subject', build: createKitBuild('char_4058_pepe', 'golden', 1) }] },
    scenario: { ...base, battle: { damageCapZero } }, bucketSeconds: 0,
  });
  const off = run(false);
  const on = run(true);
  assert.ok(!off.warnings.some((w) => w.includes('限伤清0')));
  assert.ok(on.warnings.some((w) => w.includes('限伤清0')));
  // 该配装没有 >30 万单发，开启后总伤害不变。
  assert.equal(on.metrics.battleDamage, off.metrics.battleDamage);
});
