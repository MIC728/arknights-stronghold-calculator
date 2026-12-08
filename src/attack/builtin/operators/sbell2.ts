import type { OperatorConfig, OperatorMechanics } from './types.ts';
import { mod, strike, traitMod } from './helpers.ts';

/** 圣聆初雪：S1 瞬时伤害并施加寒冷；S2/S3 攻击范围内所有目标。 */
export function enya({ index, stage, effects: e }: OperatorConfig): OperatorMechanics {
  const attacksInMode = (active: boolean) => active && index !== 1;
  // S1「铃音吹雪」的 CastSkill 是 FROM_ANIMATION（`_timeMode: 1`、`_animKey: "Skill"`），
  // Spine「Skill」剪辑 2.0s → 阻回固定 2.0s，常规攻速不会缩放。
  // 客户端：`[uc]skills.9ad938.ab/6517358655524028168`；`OnAttack` 在 0.7667s。
  const S1_RECOVERY_BLOCK = 2.0;
  return {
    ...(index === 1 ? { instant: true, chargeCount: 2, recoveryBlock: () => S1_RECOVERY_BLOCK } : {}),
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
