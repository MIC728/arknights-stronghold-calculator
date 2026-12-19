import { genericKitMechanics } from './generic.ts';
import type { OperatorConfig, OperatorMechanics } from './types.ts';

/**
 * 纯烬艾雅法拉（char_1016_agoat2，医疗／行医 `wandermedic`，6★，tier-5）。
 *
 * 普攻与三个技能均为治疗/元素损伤回复/防护，不产生任何伤害来源，DPS 恒为 0：
 * - `basicAttack.attacksWhenInactive/Active` 均为 false；
 * - 特性：恢复友方生命并回复攻击力 50% 的元素损伤（`ep_heal_ratio: 0.5`）；
 * - S1「无声润物」（AUTO，74/68 SP，持续无限 `sustained`）：攻击力 +20%/+30%，额外治疗 1 名，
 *   范围内友方每秒回复攻击力 4%/6% 的元素损伤；
 * - S2「云霭荫佑」（MANUAL，27/24 SP）：立即群奶并生成 12/14s 范围元素损伤屏障（攻击力 500%/650%）；
 * - S3「火山回响」（MANUAL，75/70 SP，初 30/40，持续 50s）：范围扩至全场，治疗变为 35%/45% 的 5 连发，
 *   第二天赋效果提升至 2.9/3.8 倍；
 * - 天赋 1「氤氲」：普通治疗使目标每秒额外受 8%/10% 治疗与元素损伤回复的增益治疗，持续 4/6s（E1/E2），最多 3 层；
 * - 天赋 2「火山灰疗愈」：范围内友方生命上限 +6%（5 潜 +8%），受元素损伤降低 12%；
 * - X 模组「想要留住的声音」（`uniequip_002_agoat2`）：固定 max_hp/atk（已入面板），
 *   特性 `ep_heal_ratio: 0.6`，Stg.2/3 天赋 2 元素减伤 14%、生命上限 +6%/+8%（5 潜 +8%/+10%）；
 * - Y 模组「想要留下的生命」（`uniequip_003_agoat2`）：固定 atk（已入面板），
 *   范围内存在受元素损伤友方时攻速 +8（条件性且仅影响治疗，未注入），Stg.2/3 天赋 1 12%/7s、13%/8s；
 * - 4 潜攻击力 +23（已入潜能表，仅提高治疗面板），无攻速潜能。
 *
 * 证据（2026-12-02 解码表，B 级）：`character_table.char_1016_agoat2`（baseAttackTime 2.85）；
 * `skill_table.skchr_agoat2_1/2/3`；`battle_equip_table.uniequip_002/003_agoat2`；
 * `activity_table` `V3_1_1` `garrison_10_a/b`。
 */
export const agoat2 = (cfg: OperatorConfig): OperatorMechanics => ({
  ...genericKitMechanics(cfg),
  warnings: () => [
    '纯烬艾雅法拉为医疗/行医，普攻与 S1「无声润物」/S2「云霭荫佑」/S3「火山回响」均为治疗或元素防护，非输出，DPS=0',
    'S1 攻击力 +20%/+30%（持续无限）与每秒元素损伤回复、S2 元素损伤屏障、S3 全场 5 连治疗与天赋 2 放大均不计入 DPS',
    '天赋 1「氤氲」持续治疗与天赋 2「火山灰疗愈」生命上限/元素减伤，及 X/Y 模组治疗向改写（含 Y 模组有元素损伤友方时攻速 +8 条件）均为治疗/生存向，不计入 DPS',
    '卫戍特质「战斗中范围内每击倒 1 名敌人，已激活的【莱塔尼亚】【聚合】层数 +2/+4（每场上限 20/40）」为盟约叠层，按开战快照填写',
  ],
});
