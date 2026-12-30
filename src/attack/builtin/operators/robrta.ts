import { genericKitMechanics } from './generic.ts';
import type { OperatorConfig, OperatorMechanics } from './types.ts';

/**
 * 罗比菈塔（char_484_robrta，辅助／工匠 `craftsman`，4★，tier-3）。
 *
 * 辅助向近战工匠，DPS 仅来自单目标物理普攻（S1 期间吃自身加攻，S2 期间停攻）：
 * - `basicAttack`：`physical`，常态/S1 攻击；
 * - S1「叙拉古式上妆」（MANUAL，35/30 SP，初 10/15，持续 30s）：攻击力 +22%/+35%、防御力 +22%/+35%；
 *   `basicSkill` 为 `window`（`atkPct: 22/35`），由 generic 自动处理，防御力忽略；
 * - S2「全自动造型仪」（MANUAL，40/35 SP，初 5/10，持续 25s）：停止攻击，阻挡数 +1，防御力 +35%/+50%，
 *   技能结束时获得 1 个造型仪；`basicSkill` 为 `window`（`attacksWhenActive: false`），技能期间停攻由 generic 处理；
 * - 天赋「造型仪调试」：携带 2/3/3 个造型仪（`token_10018_robrta_mach`，最多部署 3 个），
 *   使近战位单位防御力 +10%/+20%/+30%（5 潜 +3%）并获得 1/1/2 层护盾，持续 15/25/25s；无攻击/攻速/伤害/回技；
 * - X 模组「半自动造型工具套组」（`uniequip_002_robrta`）：固定 max_hp/def（已入面板），
 *   造型仪持有上限 +1 且部署费用减少，Stg.2/3 防御加成 36%/40%（5 潜 39%/43%）；
 * - 4 潜防御力 +35（已入潜能表），无攻击/攻速潜能。
 *
 * 证据（2026-12-02 解码表，B 级）：`character_table.char_484_robrta`（baseAttackTime 1.5）及
 * `token_10018_robrta_mach`；`skill_table.skchr_robrta_1/2`；
 * `battle_equip_table.uniequip_002_robrta`；`activity_table` `V3_1_1` `garrison_110_a/b`。
 */
export const robrta = (cfg: OperatorConfig): OperatorMechanics => ({
  ...genericKitMechanics(cfg),
  warnings: () => [
    '罗比菈塔 DPS 仅来自单体物理普攻；S1「叙拉古式上妆」按窗口攻击力 +22%/+35% 结算，防御力 +22%/+35% 忽略',
    'S2「全自动造型仪」技能期间停止攻击（attacksWhenActive=false），阻挡数 +1、防御力 +35%/+50% 与回收造型仪为生存向，不计入 DPS',
    '天赋「造型仪调试」防御加成与护盾、X 模组「半自动造型工具套组」持有上限/费用/防御升级均为生存向，不计入 DPS',
    '卫戍特质「休整期结束时同一行每有 1 名干员，已激活的【坚守】【助力】层数 +2/+4」为盟约叠层，按开战快照填写',
  ],
});
