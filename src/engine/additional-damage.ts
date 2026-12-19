import type { DamageAtom, Hit } from '../domain/damage.ts';
import type { ScenarioProfile } from '../domain/scenario.ts';
import type { TargetState } from '../domain/target.ts';
import type { CustomExtraHit } from './custom-buff.ts';
import type { SettledDamage } from './target.ts';
import { settleDamageFromAtoms, zeroCappedDamage } from './target.ts';

// 同次致死命中仍结算自定义附伤。只继承造成伤害的分支，额外段另判闪避。
export function settleCustomHits(extraHits: readonly CustomExtraHit[], now: number,
  liveAttributes: Parameters<typeof settleDamageFromAtoms>[1], target: () => TargetState,
  formula: ScenarioProfile['formula'], parentAtoms: readonly DamageAtom[], triggerWeight: number,
  damageCapZero: boolean, record: (hit: Hit, damage: SettledDamage) => void) {
  for (const extra of extraHits) {
    const hit: Hit = { t: now, type: extra.type, atkScale: extra.value / 100,
      isAdditional: true, tags: ['proc'], modelId: extra.modelId };
    const damage = zeroCappedDamage(settleDamageFromAtoms(hit, liveAttributes, target(), formula,
      parentAtoms, { inherit: 'none' }), triggerWeight, damageCapZero);
    if (damage.amount > 0) record(hit, damage);
  }
}
