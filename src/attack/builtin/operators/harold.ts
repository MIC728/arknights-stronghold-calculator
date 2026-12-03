import { genericKitMechanics } from './generic.ts';
import type { OperatorConfig, OperatorMechanics } from './types.ts';

/**
 * 哈洛德（char_4114_harold，医疗／行医，tier-2）。
 *
 * 普攻与两个技能都是治疗，不产生伤害，DPS=0：
 * - `basicAttack.attacksWhenInactive = false`，两个技能 `attacksWhenActive = false`；
 * - S1「治疗强化·γ型」攻击力 +55%/+70%，只提高治疗量；
 * - S2「重症优先」攻击速度 +55/+80，优先治疗元素损伤最严重目标，
 *   对损伤过半目标治疗量提升至 160%/200%；
 * - 天赋「我即军营」使范围内元素损伤累计过半的目标受到的元素损伤降低 12%/15%；
 * - X 模组固定 max_hp/atk，特性 `ep_heal_ratio` 0.6，Stg.2/3 天赋元素减伤 20%/23%。
 *
 * 证据：`character_table.char_4114_harold`（baseAttackTime 2.85，天赋
 * `ep_damage_resistance` 0.12/0.15）；`skill_table.skcom_heal_up[3]`（`atk` 0.55/0.7）、
 * `skchr_harold_2`（`attack_speed` 55/80、`trait_scale` 1.6/2）；
 * `battle_equip_table.uniequip_002_harold`（`ep_heal_ratio` 0.6，Stg.2/3 天赋 0.2/0.23）。
 */
export const harold = (cfg: OperatorConfig): OperatorMechanics => ({
  ...genericKitMechanics(cfg),
  warnings: () => [
    '哈洛德为医疗干员，普攻与 S1「治疗强化·γ型」/S2「重症优先」均为治疗，非输出，DPS=0',
    'S1 攻击力+55%/+70% 与 S2 攻速+55/+80 只作用于治疗量；治疗量单独统计，不计入 DPS',
    '天赋「我即军营」的元素损伤降低 12%/15% 与 X 模组 `ep_heal_ratio` 0.6/Stg.2-3 元素减伤 20%/23% 为防护向，不产生伤害',
    '卫戍特质「【维多利亚】【谢拉格】每叠加 5 层攻击力+1%/+2%」只提高治疗面板，不产生伤害',
  ],
});
