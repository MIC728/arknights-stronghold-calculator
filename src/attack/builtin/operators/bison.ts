import { genericKitMechanics } from './generic.ts';
import type { OperatorConfig, OperatorMechanics } from './types.ts';

/**
 * 拜松（char_325_bison，重装／守护者，tier-1）。
 *
 * 两个技能都是防御向：S1 只加防御；S2 停止攻击并提供自身/友方防御与嘲讽。
 * DPS 仅来自未开 S2 时的物理普攻，由 generic 处理（S2 的 attacksWhenActive=false
 * 由 `basicAttack`/`basicSkill` 配置驱动）。
 * 证据：`character_table.char_325_bison`（baseAttackTime 1.2，天赋「交叉掩护」防御 25/50）；
 * `skill_table.skchr_bison_2`（`bison_s_2[self].def` 0.65/0.8、`[ally].def` 0.2/0.25、嘲讽）；
 * `battle_equip_table.uniequip_002_bison`（X 模组 max_hp/def，特性「阻挡时防御+20%」）。
 */
export const bison = (cfg: OperatorConfig): OperatorMechanics => ({
  ...genericKitMechanics(cfg),
  warnings: () => [
    '拜松 S1「防御力强化·γ型」只加防御；S2「深化阵线」停止攻击并提供防御/嘲讽，均为生存向，DPS 仅来自未开 S2 时的普攻',
    '天赋「交叉掩护」防御+25/+50 与 X 模组「阻挡敌人时防御力+20%」为生存属性，不计入 DPS',
    '卫戍特质「获得时【炎】层数+2/+4」为盟约叠层，不直接产生伤害',
  ],
});
