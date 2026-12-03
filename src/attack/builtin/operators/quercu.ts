import { genericKitMechanics } from './generic.ts';
import type { OperatorConfig, OperatorMechanics } from './types.ts';

/**
 * 夏栎（char_492_quercu，辅助／庇佑者，tier-1）。
 *
 * 常态普攻为法术伤害（`basicAttack.damageType: arts`），但特性「技能开启后改为治疗」
 * 在配置里表现为 `attacksWhenActive: false`，所以技能窗口内不攻击、不产生伤害。
 * DPS 仅来自未开技能时的法术普攻，由 generic 处理。
 * 证据：`character_table.char_492_quercu`（baseAttackTime 1.6，天赋「丛林的荫庇」庇护，
 * 特性 heal_scale 0.75）；`skill_table.skchr_quercu_1`（atk +20%/+30%，无限持续）、
 * `skchr_quercu_2`（attack_speed 36/45、治疗回 1 SP）；
 * `battle_equip_table.uniequip_002_quercu`（X 模组 max_hp/atk/def、特性 heal_scale 1、天赋庇护 0.16/0.18）。
 */
export const quercu = (cfg: OperatorConfig): OperatorMechanics => ({
  ...genericKitMechanics(cfg),
  warnings: () => [
    '夏栎普攻为法术伤害，但技能开启后特性改为治疗（attacksWhenActive=false），技能期间不攻击；DPS 仅来自未开技能时的普攻',
    'S1「大地的慈悲」攻击力+20%/+30% 只作用于治疗量，S2「生灵的回响」攻速+36/+45 只加快治疗并给治疗目标回技，均不计入 DPS',
    '天赋「丛林的荫庇」庇护减伤与 X 模组 heal_scale 为生存/治疗向，不计入 DPS',
    '卫戍特质「休整期结束时使当前层数最多的盟约+1/+2」为盟约叠层，不直接产生伤害',
  ],
});
