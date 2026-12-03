import { genericKitMechanics } from './generic.ts';
import type { OperatorConfig, OperatorMechanics } from './types.ts';

/**
 * 角峰（char_199_yak，重装／守护者，tier-1）。
 *
 * S1/S2 都不改变攻击，DPS 仅来自物理普攻，由 generic 处理。
 * 证据：`character_table.char_199_yak`（baseAttackTime 1.2，天赋「雪原卫士」魔抗 7/15）；
 * `skill_table.skchr_yak_1`（max_hp +30%/+40%、每秒回血 25/30）、
 * `skchr_yak_2`（max_hp +30%/+40%、def +10%/+15%、魔抗 +60%/+70%）；
 * `battle_equip_table.uniequip_002_yak`（max_hp/def/block_cnt、天赋魔抗 18/20）。
 * 以上全是生存属性，不对自身输出产生乘区。
 */
export const yak = (cfg: OperatorConfig): OperatorMechanics => ({
  ...genericKitMechanics(cfg),
  warnings: () => [
    '角峰 S1「体能强化」/S2「抗寒体质」只提供生命上限、防御与法术抗性（生存向），不改变攻击，DPS 仅来自普攻',
    '天赋「雪原卫士」法术抗性+7/+15 与 Y 模组阻挡数+1 为生存属性，不计入 DPS',
    '卫戍特质「对每名敌人首次造成伤害时施加寒冷」为控制效果，不改变伤害数值',
  ],
});
