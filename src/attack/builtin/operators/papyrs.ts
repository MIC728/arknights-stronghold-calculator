import { genericKitMechanics } from './generic.ts';
import type { OperatorConfig, OperatorMechanics } from './types.ts';

/**
 * 莎草（char_4139_papyrs，医疗／链愈师，tier-2）。
 *
 * 普攻与两个技能都是治疗，不产生伤害，DPS=0：
 * - `basicAttack.attacksWhenInactive = false`，两个技能 `attacksWhenActive = false`；
 * - S1「巧思乍现」治疗量提升至攻击力的 160%/175%，天赋屏障提升至 150%/200%；
 * - S2「临考发挥」锁定生命上限最高的友军、攻击间隔缩短、攻击力 +20%/+35%，
 *   治疗跳跃次数 +1 —— 全部作用于 `heal_scale` / `intervalAdd` / `atkPct` 的治疗口径；
 * - 天赋「博览古卷」治疗附带自身攻击力 10%/20% 的屏障；
 * - X 模组固定 atk/def，特性/天赋改写链式治疗 3 目标、0.85 倍，Stg.2/3 屏障 23%/27%。
 *
 * 证据：`character_table.char_4139_papyrs`（baseAttackTime 2.85，天赋 `attack@scale`
 * 0.1/0.2、`attack@shield_duration` 8）；`skill_table.skchr_papyrs_1/2`
 * （`heal_scale`、`shield_scale_skill`、`atk` 0.2/0.35、`base_attack_time` -1.1）；
 * `battle_equip_table.uniequip_002_papyrs`（链愈特性 `attack@chain.max_target` 3、
 * `attack@chain.atk_scale` 0.85，Stg.2/3 屏障 `attack@scale` 0.23/0.27）。
 */
export const papyrs = (cfg: OperatorConfig): OperatorMechanics => ({
  ...genericKitMechanics(cfg),
  warnings: () => [
    '莎草为医疗干员，普攻与 S1「巧思乍现」/S2「临考发挥」均为治疗，非输出，DPS=0',
    'S2 的攻击力+20%/+35%、攻击间隔缩短与治疗跳跃次数+1 只作用于治疗量；治疗量单独统计，不计入 DPS',
    '天赋「博览古卷」屏障、X 模组链式治疗 3 目标/0.85 倍与 Stg.2/3 屏障 23%/27% 均为治疗/护盾向，不产生伤害',
    '卫戍特质「开启技能时使身前一格干员回复 2/4 点技力」为辅助回技，不产生伤害',
  ],
});
