import { DAMAGE_TYPES } from '../domain/damage.ts';
import { hpForRatio } from '../domain/scenario.ts';
import type { TargetProfile } from '../domain/scenario.ts';
import type { TargetDefenseState, TargetDefenseTrigger } from '../domain/target.ts';

type Crossing = Extract<TargetDefenseTrigger, { crossings: readonly number[] }>;

export function trackTargetDefense(profile: TargetProfile) {
  const rules = profile.defenses ?? [];
  const maxHp = hpForRatio(profile);
  const windows = new Map<Crossing, number>();

  return {
    onDamage(before: number, after: number, now: number) {
      if (!Number.isFinite(maxHp)) return;
      for (const { trigger } of rules) {
        if (trigger && 'crossings' in trigger &&
          trigger.crossings.some((threshold) => before >= maxHp * threshold && after < maxHp * threshold)) {
          windows.set(trigger, now + trigger.seconds);
        }
      }
    },
    at(hp: number, now: number) {
      if (!rules.length) return undefined;
      const ratio = Number.isFinite(maxHp) && maxHp > 0 ? hp / maxHp : 1;
      const damageScale = { physical: 1, arts: 1, true: 1, element: 1 };
      const hitChance = { physical: 1, arts: 1, true: 1, element: 1 };
      let def = profile.def, res = profile.res;
      for (const rule of rules) {
        const t = rule.trigger;
        if (t && ('below' in t ? ratio >= t.below : now >= (windows.get(t) ?? 0))) continue;
        def *= rule.defScale ?? 1;
        res += rule.resFlat ?? 0;
        for (const type of rule.types ?? DAMAGE_TYPES) {
          damageScale[type] *= rule.damageScale ?? 1;
          hitChance[type] *= 1 - (rule.dodge ?? 0);
        }
      }
      const defense: TargetDefenseState = { damageScale, hitChance };
      return { def, res, defense };
    },
  };
}
