import assert from 'node:assert/strict';
import test from 'node:test';
import { calculate, createKitBuild, DEFAULT_FORMULA, DEFAULT_ROUNDING } from '../src/index.ts';
import type { ScenarioProfile } from '../src/index.ts';
import { zeroByType } from '../src/domain/damage.ts';
import { DAMAGE_CAP_ZERO_LIMIT, zeroCappedDamage } from '../src/engine/target.ts';

const settled = (amount: number, hitChance?: number) =>
  ({ amount, byType: zeroByType(), ...(hitChance === undefined ? {} : { hitChance }) });

test('限伤清0：单发 ≥30万清0，<30万保留，关闭时原样返回', () => {
  assert.equal(DAMAGE_CAP_ZERO_LIMIT, 300_000);
  assert.equal(zeroCappedDamage(settled(300_001), 1, true).amount, 0);
  assert.equal(zeroCappedDamage(settled(300_000), 1, true).amount, 0);
  assert.equal(zeroCappedDamage(settled(299_999), 1, true).amount, 299_999);
  assert.equal(zeroCappedDamage(settled(300_000), 1, false).amount, 300_000);
});

test('限伤清0：期望命中按加权前的单发伤害判定（10% 概率 100 万 → 0，不是期望 10 万）', () => {
  // 10% 概率造成 100 万：settleDamage 已加权，amount = 10 万；还原后 100 万 → 清 0。
  assert.equal(zeroCappedDamage(settled(100_000), 0.1, true).amount, 0);
  // 关闭时保留期望 10 万。
  assert.equal(zeroCappedDamage(settled(100_000), 0.1, false).amount, 100_000);
  // 10% 概率造成 30 万：恰好达到阈值 → 清 0。
  assert.equal(zeroCappedDamage(settled(30_000), 0.1, true).amount, 0);
  // 10% 概率造成 299,999：未达到阈值 → 保留。
  assert.equal(zeroCappedDamage(settled(29_999.9), 0.1, true).amount, 29_999.9);
});

test('限伤清0：按闪避前的单发伤害还原', () => {
  // amount = 300000 × 0.5 = 150000；还原后 >= 30 万 → 清 0。
  assert.equal(zeroCappedDamage(settled(150_000, 0.5), 1, true).amount, 0);
  // amount = 299999 × 0.5 = 149999.5；还原后 < 30 万 → 保留。
  assert.equal(zeroCappedDamage(settled(149_999.5, 0.5), 1, true).amount, 149_999.5);
});

test('限伤清0：atoms 分支恰好等于 30 万时清 0，299,999 保留', () => {
  const total = 0.5 * 300_000 + 0.5 * 299_999;
  const mixed = {
    amount: total,
    byType: { ...zeroByType(), physical: total },
    atoms: [
      { prob: 0.5, damage: 300_000, type: 'physical' as const },
      { prob: 0.5, damage: 299_999, type: 'physical' as const },
    ],
  };
  const capped = zeroCappedDamage(mixed, 1, true);
  assert.equal(capped.amount, 0.5 * 299_999);
  assert.equal(capped.hitChance, 0.5);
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
  // 该配装没有 >=30 万单发，开启后总伤害不变。
  assert.equal(on.metrics.battleDamage, off.metrics.battleDamage);
});
