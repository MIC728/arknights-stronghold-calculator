import { genericKitMechanics } from './generic.ts';
import type { OperatorConfig, OperatorMechanics } from './types.ts';

/**
 * 乌啾（char_4224_turdus，医疗／链愈师 `chainhealer`，5★，tier-3）。
 *
 * 普攻与两个技能均为治疗，不产生任何伤害来源，DPS 恒为 0：
 * - `basicAttack.attacksWhenInactive/Active` 均为 false；
 * - 特性：在 3 个友方单位间跳跃治疗，每次跳跃治疗量降低 25%（`atk_scale: 0.75`）；
 * - S1「火钳秘咒」（MANUAL，35/32 SP，初 20，持续 25s）：攻速 +40/+55，跳跃次数 +1；
 * - S2「“捉迷藏！”」（MANUAL，42/39 SP，初 30，瞬发 `dur=0`）：流失 15% 当前生命值，
 *   立即进行一次治疗并使目标每秒受攻击力 20%/26% 的增益治疗、获得迷彩，持续 10/12s；
 * - 天赋「久病良医」：受到自身跳跃治疗时治疗量提升至 110%/120%（E1/E2；5 潜 +5%），
 *   并额外进行一次不衰减跳跃；
 * - X 模组「“睡前故事”」（`uniequip_002_turdus`）：固定 max_hp/atk（已入面板），
 *   特性跳跃衰减改为 15%（`0.85`），Stg.2/3 天赋 125%/130%（5 潜 130%/135%）；
 * - 4 潜攻击力 +24（已入潜能表，仅影响治疗面板），无攻速潜能。
 *
 * 证据（2026-12-02 解码表，B 级）：`character_table.char_4224_turdus`（baseAttackTime 2.85）；
 * `skill_table.skchr_turdus_1/2`；`battle_equip_table.uniequip_002_turdus`；
 * `activity_table` `V3_1_1` `garrison_21_a/b`。
 */
export const turdus = (cfg: OperatorConfig): OperatorMechanics => ({
  ...genericKitMechanics(cfg),
  warnings: () => [
    '乌啾为医疗/链愈师，普攻与 S1「火钳秘咒」/S2「“捉迷藏！”」均为治疗，非输出，DPS=0',
    'S1 攻速 +40/+55 与跳跃 +1 仅作用于治疗；S2 自身流失 15% 当前生命、持续治疗与迷彩（10/12s）为治疗/生存向，不计入 DPS',
    '天赋「久病良医」跳跃增疗与 X 模组「“睡前故事”」衰减改写（0.85）/Stg.2-3 增疗（125%/130%，5 潜 +5%）均为治疗向，不计入 DPS',
    '卫戍特质「进入休整期时场上每有 1 名【乌萨斯】干员转化 1/2 层临时层数为固定层数」为盟约转换，按开战快照填写',
  ],
});
