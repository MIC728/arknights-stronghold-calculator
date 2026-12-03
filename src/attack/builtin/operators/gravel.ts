import { genericKitMechanics } from './generic.ts';
import type { OperatorConfig, OperatorMechanics } from './types.ts';

/**
 * 砾（char_237_gravel，特种／快速复活，tier-2）。
 *
 * 所有技能/天赋/模组都不改变攻击力或攻击间隔，DPS 只来自物理普攻：
 * - S1「影袭」部署后防御 +270%/+340%，在 7/8 秒内持续衰减；
 * - S2「鼠群」部署后获得最大生命 140%/180% 的屏障，10 秒内衰减；
 * - 天赋「快速部署」部署费用 -1；精锐「小个子支援」再给初始费用 ≤10 的单位防御 +6%；
 * - X 模组「隐秘行动工具包」固定 max_hp/def，特性「撤退返还 80% 部署费用」，
 *   Stg.2/3 缩短卡西米尔干员再部署时间 3/5 秒。
 *
 * 证据：`character_table.char_237_gravel`（baseAttackTime 0.93，天赋 `cost` -1、
 * `def` 0.06、`cond.cost` 10）；`skill_table.skchr_gravel_1/2`（def 2.7/3.4、
 * `hp_ratio` 1.4/1.8、duration 10）；`battle_equip_table.uniequip_002_gravel`
 * （特性 `withdraw_cost_recover_ratio` 0.8、`remaining_respawn_time` 3/5）。
 */
export const gravel = (cfg: OperatorConfig): OperatorMechanics => ({
  ...genericKitMechanics(cfg),
  warnings: () => [
    '砾 S1「影袭」防御+270%/+340% 递减、S2「鼠群」最大生命 140%/180% 的屏障均为生存向，不改变攻击，DPS 仅来自物理普攻',
    '天赋「快速部署」部署费用-1 与精锐「小个子支援」初始费用≤10 单位防御+6% 为部署/生存向，不计入 DPS',
    'X 模组「撤退返还 80% 部署费用」与 Stg.2/3 的卡西米尔再部署缩短 3/5 秒为费用/再部署机制，不产生伤害',
    '卫戍特质「部署时使已激活的【卡西米尔】【不屈】层数+2/+4」为盟约叠层，不直接产生伤害',
  ],
});
