import { genericKitMechanics } from './generic.ts';
import { traitMod } from './helpers.ts';
import type { OperatorConfig, OperatorMechanics } from './types.ts';

/**
 * 夜莺（char_179_cgbird，医疗／群愈师 `ringhealer`，6★，tier-4）。
 *
 * 普攻与三个技能均为治疗/防护，不产生任何伤害来源，DPS 恒为 0：
 * - `basicAttack.attacksWhenInactive/Active` 均为 false；
 * - S1「治疗强化·γ型」（MANUAL，35/32 SP，初 20，持续 30s）：攻击力 +55%/+70%（仅治疗）；
 * - S2「法术护盾」（AUTO，10 SP，充能 2）：下次治疗附带 3.5/4.0s 攻击力 50%/60% 法术屏障与法抗 +10/+15；
 * - S3「圣域」（MANUAL，120 SP，初 105/110，持续 60s）：范围扩大、攻击力 +40%/+50%、
 *   范围内友方法抗 +90%/+105% 与法术闪避 15%/20%；
 * - 天赋 1「白恶魔的庇护」：范围内友方法抗 +5/+10/+15（E0/E1/E2；5 潜 +2）；
 * - 天赋 2「转瞬即逝的幻影」：2 个幻影（`token_10003_cgbird_bird`），无法攻击和阻挡，
 *   75 法抗、30% 物理闪避、嘲讽、每秒流失 3% 最大生命；
 * - X 模组「“封闭的希望”」（`uniequip_002_cgbird`）：固定 atk/magic_resistance（已入面板），
 *   范围扩大，Stg.2/3 范围内友方受治疗效果 +3%/+5%；
 * - Y 模组「“莺歌”」（`uniequip_003_cgbird`）：固定 max_hp（已入面板），固定 `attack_speed` +5/+6/+7
 *   （引擎 frame 不处理攻速，按约定经 `traitModifiers` 注入以保持面板攻速准确）；
 *   特性改为同时治疗 4 目标，Stg.2/3 幻影初始 3 个，Stg.3 幻影物理闪避 40%；
 * - 4 潜法术抗性 +10（已入潜能表），无攻击/攻速潜能。
 *
 * 证据（2026-12-02 解码表，B 级）：`character_table.char_179_cgbird`（baseAttackTime 2.85）及
 * `token_10003_cgbird_bird`；`skill_table.skcom_heal_up[3]`、`skchr_cgbird_2/3`；
 * `battle_equip_table.uniequip_002/003_cgbird`；`activity_table` `V3_1_1` `garrison_163_a/b`。
 */
export const cgbird = (cfg: OperatorConfig): OperatorMechanics => {
  const moduleAspd = cfg.moduleAttributes?.attack_speed ?? 0;
  return {
    ...genericKitMechanics(cfg),
    ...(moduleAspd > 0 ? { traitModifiers: () => [traitMod('aspd', moduleAspd, 'module:cgbird')] } : {}),
    warnings: () => [
      '夜莺为医疗/群愈师，普攻与 S1「治疗强化·γ型」/S2「法术护盾」/S3「圣域」均为治疗或法术防护，非输出，DPS=0',
      'S1/S3 攻击力加成仅作用于治疗量；S2 法术屏障与法抗、S3 友方法抗（+90%/+105%）与法术闪避（15%/20%）均为生存向，不计入 DPS',
      '天赋 1「白恶魔的庇护」友方法抗与天赋 2「转瞬即逝的幻影」鸟笼（不可攻击/阻挡、嘲讽/法抗/闪避）均为生存向，不计入 DPS',
      'X 模组「“封闭的希望”」范围扩大/受治疗 +3%/+5% 与 Y 模组「“莺歌”」4 目标治疗/幻影强化均为治疗/生存向；Y 模组固定攻速 +5/+6/+7 已注入面板（不影响 DPS=0）',
      '卫戍特质「战斗结束时每有 1 名存活我方干员，自身已激活盟约层数 +1/+2」为盟约叠层，按开战快照填写',
    ],
  };
};
