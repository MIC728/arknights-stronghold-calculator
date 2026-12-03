import { genericKitMechanics } from './generic.ts';
import type { OperatorConfig, OperatorMechanics } from './types.ts';

/**
 * 地灵（char_183_skgoat，辅助／凝滞师，tier-1）。
 *
 * DPS 只来自法术普攻与 S1「攻击力强化·β型」的窗口加攻（R4 +35% / R7 +50%），
 * 两者都由 generic 处理。
 * 证据：`character_table.char_183_skgoat`（baseAttackTime 1.9，普攻法术，特性 sluggish 0.8）；
 * `skill_table.skchr_skgoat_2`（`interval` 1.7/1.6 为停顿间隔，不是攻击间隔；`sluggish` 0.8）；
 * `battle_equip_table.uniequip_002_skgoat`（特性 sluggish 1.2、天赋 sluggish 0.2/0.3）。
 * S2、天赋与 Y 模组都只影响停顿（控制），不产生伤害。
 */
export const skgoat = (cfg: OperatorConfig): OperatorMechanics => ({
  ...genericKitMechanics(cfg),
  warnings: () => [
    '地灵 S2「流沙化」停止攻击，只对攻击范围内敌人周期性施加停顿（控制），不造成伤害；DPS 仅来自未开启 S2 时的法术普攻',
    '天赋「地质勘探」与 Y 模组只延长特性停顿持续时间（sluggish），属控制效果，不计入 DPS',
    '卫戍特质「攻击范围内每击倒一名敌人使莱塔尼亚层数+1/+2」为盟约叠层，不直接产生伤害',
  ],
});
