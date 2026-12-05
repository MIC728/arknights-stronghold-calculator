import type { OperatorConfig, OperatorMechanics } from './types.ts';
import { mod, strike, traitMod } from './helpers.ts';

/** 圣聆初雪：S1 瞬时伤害并施加寒冷；S2/S3 攻击范围内所有目标。 */
export function enya({ index, stage, effects: e }: OperatorConfig): OperatorMechanics {
  const attacksInMode = (active: boolean) => active && index !== 1;
  return {
    ...(index === 1 ? { instant: true, chargeCount: 2 } : {}),
    activeModifiers: () => index === 3 ? [mod('atkPct', e.atk! * 100), mod('aspd', e.attack_speed!)] : [],
    // sbell2_e_002_trait[interval] 在 ON_OUTPUT_DAMAGE 乘算。固定按范围内一个 Boss。
    traitModifiers: () => stage
      ? [traitMod('damageMultIndependent', 1.03, 'module:sbell2')]
      : [],
    attacksInMode,
    canAttack: attacksInMode,
    start(ctx) {
      if (index !== 1) return;
      for (const target of ctx.targets) {
        strike(ctx, target, 'arts', e.atk_scale!, 'skill');
        ctx.cold(target, e.cold!);
      }
    },
    fire(ctx) {
      for (const target of ctx.targets) strike(ctx, target, 'arts',
        e['attack@atk_scale_s2'] ?? e['attack@atk_scale_s3']!, 'skill', false, e.magic_resist_penetrate_fixed);
    },
  };
}
