import type { OperatorConfig, OperatorMechanics } from './types.ts';
import { mod, strike, traitMod } from './helpers.ts';

/** 圣聆初雪：S1 瞬时伤害并施加寒冷；S2/S3 攻击范围内所有目标。 */
export function enya({ index, stage, effects: e }: OperatorConfig): OperatorMechanics {
  const attacksInMode = (active: boolean) => active && index !== 1;
  // S1「铃音吹雪」的 CastSkill 是 FROM_ANIMATION（`_timeMode: 1`、`_animKey: "Skill"`），
  // Spine「Skill」剪辑 2.0s → 阻回固定 2.0s，常规攻速不会缩放。
  // 客户端：`[uc]skills.9ad938.ab/6517358655524028168`；`OnAttack` 在 0.7667s。
  const S1_RECOVERY_BLOCK = 2.0;
  const snow = new Set<number>();
  let nextSnowTick = Infinity;
  let talentUsed = false;
  return {
    resetAttackOnCast: true,
    ...(index !== 2 ? { requiresTargetToCast: true } : {}),
    warnings: (ctx) => index === 2 && ctx && !ctx.hasEventKind('snow-enter') && !ctx.hasEventKind('snow-exit')
      ? ['未提供 snow-enter/snow-exit 事件，按目标常驻积雪估算圣聆初雪 S2 的 20%/s 积雪伤害']
      : [],
    battleStart(ctx) {
      if (index !== 2 || ctx.hasEventKind?.('snow-enter') || ctx.hasEventKind?.('snow-exit')) return;
      for (const id of ctx.allTargets?.() ?? ctx.targets) snow.add(id);
    },
    cast(ctx) {
      if (index === 2) nextSnowTick = ctx.time + 1;
    },
    update(ctx, active) {
      if (index !== 2 || !active || ctx.time + 1e-8 < nextSnowTick) return;
      nextSnowTick += 1;
      for (const id of snow) {
        strike(ctx, id, 'arts', e['talent@s2_magic_scale'] ?? 0.2, 'dot', false, 0, 'snow.dot:sbell2');
      }
    },
    onHitBy(ctx, target) {
      ctx.cold(target, 1.5);
    },
    onLethalHit(ctx) {
      if (talentUsed) return;
      talentUsed = true;
      ctx.delayNextAttack?.(4);
      for (const id of ctx.targets) ctx.cold(id, 8, true);
    },
    onBattleEvent(ctx, event, active) {
      if (index !== 2) return;
      if (event.kind === 'snow-enter') snow.add(event.target);
      else if (event.kind === 'snow-exit' && snow.delete(event.target) && active) {
        ctx.cold(event.target, e['talent@cold'] ?? 5);
      }
    },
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
