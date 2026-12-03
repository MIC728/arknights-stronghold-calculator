import { genericKitMechanics } from './generic.ts';
import type { OperatorConfig, OperatorMechanics } from './types.ts';

/**
 * 瑰盐（char_4163_rosesa，医疗／行医，tier-2）。
 *
 * 普攻与两个技能都是治疗/减伤，不产生伤害，DPS=0：
 * - `basicAttack.attacksWhenInactive = false`，两个技能 `attacksWhenActive = false`；
 * - S1「上佳的应急药呀」下次治疗恢复攻击力 150%/165% 的生命，可充能 1 次；
 * - S2「绝妙的长效药呀」攻击间隔缩短，范围内友军受到物理/法术伤害的 20%/30%
 *   变为持续 5 秒的生命流失（`damage_reduce_scale_display`，是减伤转化，不是输出）；
 * - 天赋「最好的草药医生」自身攻击力 -5%，范围内友军受到的治疗效果 +10%/+15%；
 * - X 模组固定 max_hp/atk、攻击范围扩大，Stg.2/3 天赋治疗加成 18%/20%。
 *
 * 证据：`character_table.char_4163_rosesa`（baseAttackTime 2.85，天赋 `atk` -0.05、
 * `heal_scale` 1.1/1.15）；`skill_table.skchr_rosesa_1/2`（`heal_scale` 1.5/1.65、
 * `base_attack_time` -1.05/-1.35、`damage_reduce_scale_display` 0.2/0.3、`attack@final_duration` 5）；
 * `battle_equip_table.uniequip_002_rosesa`（范围扩大、Stg.2/3 天赋 `heal_scale` 1.18/1.2）。
 */
export const rosesa = (cfg: OperatorConfig): OperatorMechanics => ({
  ...genericKitMechanics(cfg),
  warnings: () => [
    '瑰盐为医疗干员，普攻与 S1「上佳的应急药呀」/S2「绝妙的长效药呀」均为治疗，非输出，DPS=0',
    'S2「伤害的 20%/30% 变为持续 5 秒生命流失」是减伤转化，不改变敌方血量，不计入 DPS',
    '天赋「最好的草药医生」攻击力-5%、治疗加成 +10%/+15%，X 模组攻击范围扩大与 Stg.2/3 治疗加成 18%/20% 均为治疗向',
    '卫戍特质「【伊比利亚】每叠加 3 层攻击力+1%/+2%」只提高治疗面板，不产生伤害',
  ],
});
