import { genericKitMechanics } from './generic.ts';
import type { OperatorConfig, OperatorMechanics } from './types.ts';
import { traitMod } from './helpers.ts';
import type { Modifier } from '../../../domain/modifier.ts';

/**
 * 野鬃（char_496_wildmn，先锋／冲锋手，tier-1）。
 *
 * 证据：
 * - `character_table.char_496_wildmn`：baseAttackTime 1.0，物理；特性 `cost` 1（击杀回费）；
 *   天赋「一致向前」为部署费用减免（非 DPS）。
 * - `skill_table.skchr_wildmn_1`（S1，PASSIVE，`attack_speed` 80/100，部署后常驻）；
 *   `skchr_wildmn_2`（S2，窗口 `atk` 0.45/0.6，推开为控制）。
 * - `battle_equip_table.uniequip_002_wildmn`：X 模组固定 atk/attack_speed；
 *   特性改写为击杀回 2 费、天赋撤退返还/再部署时间（非 DPS）。
 *
 * S1 是「部署后攻速 +N」的常驻被动，模型用 `traitModifiers` 永久写 `aspd`；
 * S2 的 `atk%` 由 generic 窗口处理。模组固定攻速（`attributeBlackboard.attack_speed`）
 * 引擎 frame 不负责，一并由 `traitModifiers` 注入。
 */
export const wildmn = (cfg: OperatorConfig): OperatorMechanics => {
  const base = genericKitMechanics(cfg);
  const moduleAspd = cfg.moduleAttributes?.attack_speed ?? 0;
  const s1Aspd = cfg.index === 1 ? (cfg.effects.attack_speed ?? 0) : 0;

  return {
    ...base,
    traitModifiers: (ctx): readonly Modifier[] => [
      ...(base.traitModifiers?.(ctx) ?? []),
      ...(moduleAspd ? [traitMod('aspd', moduleAspd, 'module:wildmn')] : []),
      ...(s1Aspd ? [traitMod('aspd', s1Aspd, 'skill:wildmn.s1')] : []),
    ],
    warnings: () => [
      ...(base.warnings?.() ?? []),
      cfg.index === 1
        ? `S1「骑枪刺击」按部署后常驻攻速 +${s1Aspd} 处理（被动，无持续时间窗口）`
        : 'S2「夹枪冲锋」的推开为控制，未计入 DPS',
      '天赋「一致向前」部署费用减免、X 模组击杀回费/撤退返还/再部署时间为非 DPS 效果，未建模',
      '卫戍特质「部署时使【卡西米尔】层数+2（每回合至多 4 层）」为盟约叠层，不直接产生伤害',
    ],
  };
};
