import type { OperatorConfig, OperatorMechanics } from './types.ts';
import { mod, strike } from './helpers.ts';
import type { Modifier } from '../../../domain/modifier.ts';

/**
 * 粗模复用战斗时钟和属性管线，按单目标、单段计算普攻和已识别的技能行为。
 */
export const genericKitMechanics = ({ basicAttack, basicSkill }: OperatorConfig): OperatorMechanics => {
  const modifiers: Modifier[] = [];
  if (basicSkill?.mode === 'window') {
    if (basicSkill.atkPct !== undefined) modifiers.push(mod('atkPct', basicSkill.atkPct));
    if (basicSkill.aspd !== undefined) modifiers.push(mod('aspd', basicSkill.aspd));
    if (basicSkill.intervalAdd !== undefined) modifiers.push(mod('intervalAdd', basicSkill.intervalAdd));
  }
  const baseType = basicAttack?.damageType ?? 'physical';
  const inactiveAttack = basicSkill?.attacksWhenInactive ?? basicAttack?.attacksWhenInactive ?? true;
  return {
    canCast: basicSkill !== undefined && basicSkill.mode !== 'unsupported',
    attackSkill: basicSkill?.mode === 'nextAttack',
    ...(basicSkill?.chargeCount !== undefined && { chargeCount: basicSkill.chargeCount }),
    activeModifiers: () => modifiers,
    canAttack: (active) => active ? basicSkill?.attacksWhenActive ?? basicAttack?.attacksWhenActive ?? true : inactiveAttack,
    fire(ctx, active) {
      const primary = ctx.targets[0];
      if (primary === undefined) return;
      if (active) strike(ctx, primary, basicSkill?.damageType ?? basicAttack?.activeDamageType ?? baseType,
        basicSkill?.atkScale ?? 1, 'skill');
      else strike(ctx, primary, baseType, 1, 'attack', false, 0, 'attack.normal');
    },
  };
};
