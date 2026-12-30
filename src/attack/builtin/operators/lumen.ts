import { genericKitMechanics } from './generic.ts';
import type { OperatorConfig, OperatorMechanics } from './types.ts';

/**
 * 流明（char_4042_lumen，医疗／疗养师 `healer`，6★，tier-4）。
 *
 * 普攻与三个技能均为治疗/抵抗/净化，不产生任何伤害来源，DPS 恒为 0：
 * - `basicAttack.attacksWhenInactive/Active` 均为 false；
 * - 特性：较大治疗范围，治疗较远目标时治疗量变为 80%（`heal_scale: 0.8`）；
 * - S1「沐雨」（AUTO，12/11 SP）：下次治疗使目标与周围友军每秒受 32%/40% 攻击力治疗，持续 4/5s；
 * - S2「沛霖」（MANUAL，19/16 SP，初 5，充能 2）：立刻治疗最多 2 名友方 160%/200% 攻击力生命，蓄力解除异常；
 * - S3「灯火不灭」（MANUAL，AMMO，61/57 SP）：攻击力 +30%/+40%、攻速 +20，4/6 发弹药
 *   （仅治疗异常状态单位时消耗，提升至 135%/150% 并解除异常，可随时关闭）；
 * - 天赋 1「凡人之愿」：治疗目标获得 2/4s 抵抗（E1/E2；生命 >75% 时 4/6s）；
 * - 天赋 2「应急处理」：范围内友方受异常状态时立刻治疗攻击力 80% 生命，冷却 12s（5 潜 10s）；
 * - X 模组「纯铜单筒望远镜」（`uniequip_002_lumen`）：固定 max_hp/atk（已入面板），
 *   自身获得抵抗且嘲讽 -1，Stg.2/3 天赋 1 抵抗 5/7s、5/8s；
 * - Y 模组「“幸运”」（`uniequip_003_lumen`）：固定 atk/def（已入面板），
 *   远距离治疗不再衰减（`1.0`），Stg.2/3 天赋 2 治疗 90%/100%、冷却 11/10s（5 潜 9/8s）；
 * - 无攻击/攻速潜能（仅费用/再部署与 5 潜天赋 2 冷却 -2s）。
 *
 * 证据（2026-12-02 解码表，B 级）：`character_table.char_4042_lumen`（baseAttackTime 2.85）；
 * `skill_table.skchr_lumen_1/2/3`；`battle_equip_table.uniequip_002/003_lumen`；
 * `activity_table` `V3_1_1` `garrison_31_a/b`。
 */
export const lumen = (cfg: OperatorConfig): OperatorMechanics => ({
  ...genericKitMechanics(cfg),
  warnings: () => [
    '流明为医疗/疗养师，普攻与 S1「沐雨」/S2「沛霖」/S3「灯火不灭」均为治疗或净化，非输出，DPS=0',
    'S3 攻击力 +30%/+40%、攻速 +20 与 4/6 发异常净化弹药仅作用于治疗；S1 持续治疗与 S2 瞬发治疗/净化均不计入 DPS',
    '天赋 1「凡人之愿」抵抗与天赋 2「应急处理」异常救急治疗，及 X/Y 模组抵抗/嘲讽/远距不衰减/天赋强化均为治疗/生存向，不计入 DPS',
    '卫戍特质「战斗结束时每有 1 名存活我方干员，已激活的【伊比利亚】【聚合】层数 +1/+2」为盟约叠层，按开战快照填写',
  ],
});
