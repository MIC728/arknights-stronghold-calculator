import { genericKitMechanics } from './generic.ts';
import type { OperatorConfig, OperatorMechanics } from './types.ts';

/**
 * 蛇屠箱（char_150_snakek，重装／守护者，tier-2）。
 *
 * 两个技能与天赋/模组全部是生存向，DPS 只来自物理普攻：
 * - S1「防御力强化·β型」只加防御；
 * - S2「壳状防御」停止攻击、阻挡数+1、防御+75%/+95%，每秒回最大生命 1%/2%；
 * - 天赋「防御专精」防御 +6%/+12%；
 * - X 模组「超强棒球套装」固定 max_hp/def，特性「阻挡敌人时防御力+20%」，
 *   Stg.2/3 追加天赋防御 +15%/+18%。
 *
 * 证据：`character_table.char_150_snakek`（baseAttackTime 1.2，天赋 `def` 0.06/0.12）；
 * `skill_table.skchr_snakek_2`（`def` 0.75/0.95、`block_cnt` 1、每秒回血 0.01/0.02）；
 * `battle_equip_table.uniequip_002_snakek`（def 0.2 特性改写、Stg.2/3 天赋 def 0.15/0.18）。
 * 以上均不进入攻击力/攻速/间隔/伤害倍率/额外命中链路。
 */
export const snakek = (cfg: OperatorConfig): OperatorMechanics => ({
  ...genericKitMechanics(cfg),
  warnings: () => [
    '蛇屠箱 S1「防御力强化·β型」只加防御；S2「壳状防御」停止攻击、阻挡数+1、防御+75%/+95% 并每秒回血，均为生存向，DPS 仅来自未开 S2 时的物理普攻',
    '天赋「防御专精」防御+6%/+12% 与 X 模组「阻挡敌人时防御力+20%」、Stg.2/3 追加天赋防御 +15%/+18% 均为生存属性，不计入 DPS',
    '卫戍特质「休整期结束时使已激活的【坚守】层数+4/+8」为盟约叠层，不直接产生伤害',
  ],
});
