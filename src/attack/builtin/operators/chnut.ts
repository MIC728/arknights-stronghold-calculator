import { genericKitMechanics } from './generic.ts';
import type { OperatorConfig, OperatorMechanics } from './types.ts';

/**
 * 褐果（char_4041_chnut，医疗／疗愈师，tier-1）。
 *
 * 普攻与技能都是治疗，`basicAttack.attacksWhenInactive/Active` 均为 false，
 * 不产生任何伤害来源，DPS 恒为 0；generic 保持「不攻击」。
 * 证据：`character_table.char_4041_chnut`（医疗／疗愈师，baseAttackTime 2.85，
 * 特性 ep_heal_ratio 0.5，天赋「脚踏实地」ep_heal_scale 1.1/1.2）；
 * `skill_table.skchr_chnut_1`（trait_scale 2/2.5、充能 1/2）、
 * `skchr_chnut_2`（attack_speed 90/100、heal_continuously_scale 1.2/1.35）；
 * `battle_equip_table.uniequip_002_chnut`（X 模组 max_hp/atk、特性 ep_heal_ratio 0.6）。
 */
export const chnut = (cfg: OperatorConfig): OperatorMechanics => ({
  ...genericKitMechanics(cfg),
  warnings: () => [
    '褐果为医疗/疗愈师：普攻与技能均为治疗，普攻 attacksWhenInactive/Active 均为 false，属非输出干员，不计 DPS（DPS=0）',
    'S1「积微成著」只做治疗与元素损伤回复，S2「厚土迸发」只提高攻速并强化连续治疗；天赋「脚踏实地」与 X 模组 ep_heal_ratio 同为治疗向，不计入 DPS',
    '卫戍特质「获得时【聚合】层数+2/+4」为盟约叠层，不直接产生伤害',
  ],
});
