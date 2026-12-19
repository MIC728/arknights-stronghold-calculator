import { genericKitMechanics } from './generic.ts';
import type { OperatorConfig, OperatorMechanics } from './types.ts';

/**
 * 风絮（char_4222_taraxa，医疗／守望者 `watchman`，5★，tier-3）。
 *
 * 普攻与两个技能均为治疗，不产生任何伤害来源，DPS 恒为 0：
 * - `basicAttack.attacksWhenInactive/Active` 均为 false；
 * - S1「何处着」（MANUAL，63/60 SP，初 30，持续 43/45s）：立刻起飞，攻击间隔大幅缩短
 *   （`attack@base_attack_time: 0.2`），随机回复范围内已受伤单位攻击力 45%/50% 的生命；
 * - S2「扶风起」（MANUAL，45/40 SP，初 20，持续 22/25s）：立刻起飞，攻击力 +80%/+105%，
 *   额外治疗一名起飞干员，治疗目标时对周围至多 2 名单位造成攻击力 40%/50% 的治疗；
 * - 天赋「定风絮」：攻击范围内飞行的友方单位获得 3%/7%/10% 庇护（E0/E1/E2；5 潜 +2%），阻挡数 +1；
 * - 当前无模组；4 潜防御力 +20（已入潜能表），无攻击/攻速潜能。
 *
 * 证据（2026-12-02 解码表，B 级）：`character_table.char_4222_taraxa`（baseAttackTime 2.85，
 * 天赋 `damage_resistance` 0.03/0.07/0.1、5 潜 +0.02、`block_cnt` 1）；
 * `skill_table.skchr_taraxa_1/2`；`activity_table` `V3_1_1` `garrison_36_a/b`。
 */
export const taraxa = (cfg: OperatorConfig): OperatorMechanics => ({
  ...genericKitMechanics(cfg),
  warnings: () => [
    '风絮为医疗/守望者，普攻与 S1「何处着」/S2「扶风起」均为治疗，非输出，DPS=0',
    'S1 起飞缩短攻击间隔与随机治疗、S2 起飞加攻（+80%/+105%）与溅射治疗仅作用于治疗量，不计入 DPS',
    '天赋「定风絮」对飞行友方的庇护（3%/7%/10%，5 潜 +2%）与阻挡数 +1 为生存向，不计入 DPS',
    '卫戍特质「休整期结束时本回合每获得 1 名干员，已激活的【炎】【聚合】层数 +2/+4（上限 16/32）」为盟约叠层，按开战快照填写',
  ],
});
