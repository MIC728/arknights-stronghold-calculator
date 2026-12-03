import { genericKitMechanics } from './generic.ts';
import { traitMod } from './helpers.ts';
import type { OperatorConfig, OperatorMechanics } from './types.ts';

export const cathy = (cfg: OperatorConfig): OperatorMechanics => {
  const base = genericKitMechanics(cfg);
  const { index } = cfg;
  const s1AtkPct = 11;
  return {
    ...base,
    traitModifiers: (ctx) => [
      ...(base.traitModifiers?.(ctx) ?? []),
      ...(index === 1 ? [traitMod('atkPct', s1AtkPct, 'skill:cathy.s1')] : []),
    ],
    warnings: () => [
      ...(base.warnings?.() ?? []),
      'S1 Years of Forging (PASSIVE, kit mode unsupported): self atk+11% applied as a permanent traitModifier because self carries a barrier device; the +11% DEF and the ally aura (other operators with barrier devices) are ignored',
      'S2 Quenched in War: attacksWhenActive=false is handled by generic canAttack; hp/max_hp, def and barrier are survival and ignored so the skill contributes no damage',
      'talent Directional Support Signal (3 barrier devices, barrier-on-deploy and periodic barrier) is non-DPS and ignored',
      'X module: fixed atk/hp/def and barrier device count cnt are non-DPS and ignored',
    ],
  };
};
