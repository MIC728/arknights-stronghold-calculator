import { ALWAYS, FRAGILITY_OVERRIDE_KEY, type TargetModifierDraft } from '../../../domain/target.ts';
import type { OperatorConfig, OperatorMechanics } from './types.ts';
import { strike, traitMod } from './helpers.ts';

export function pramanix({ index, stage, effects, talents = {}, moduleAttributes }: OperatorConfig): OperatorMechanics {
  const maxTargets = talents['attack@max_target'] ?? 1;
  const skillTargets = index === 1 ? effects['attack@max_target'] ?? maxTargets : maxTargets;
  const moduleAspd = moduleAttributes?.attack_speed ?? 0;
  const fragility: TargetModifierDraft = {
    k: 'fragility', v: ((talents.damage_scale ?? 1) - 1) * 100,
    name: FRAGILITY_OVERRIDE_KEY, src: 'talent:虚弱化', uptime: ALWAYS,
  };
  // 客户端 slbell_s_2 对敌方 DEF/MAGIC_RESISTANCE 写 FINAL_SCALER。
  const shred: readonly TargetModifierDraft[] = [
    { k: 'defScale', v: 1 + (effects.def ?? 0), name: '自然震慑', src: 'skill:自然震慑', uptime: ALWAYS },
    { k: 'resScale', v: 1 + (effects.magic_resistance ?? 0), name: '自然震慑', src: 'skill:自然震慑', uptime: ALWAYS },
  ];
  return {
    traitModifiers: () => moduleAspd ? [traitMod('aspd', moduleAspd, 'module:slbell')] : [],
    targetModifiers: ({ active, hpRatio }) => [
      ...(hpRatio < (talents.hp_ratio ?? 0) ? [fragility] : []),
      ...(active && index === 2 ? shred : []),
    ],
    canAttack: () => true,
    fire(ctx, active) {
      for (const target of ctx.targets.slice(0, active ? skillTargets : maxTargets)) {
        strike(ctx, target, 'arts', 1, active ? 'skill' : 'attack', false, 0, active ? undefined : 'slbell.attack');
      }
    },
    ...(stage >= 2 && {
      warnings: () => ['初雪 X2／X3 的概率寒冷及其与其他寒冷叠加产生的冻结未计入'],
    }),
  };
}
