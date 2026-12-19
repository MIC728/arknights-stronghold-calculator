import { genericKitMechanics } from './generic.ts';
import { strike } from './helpers.ts';
import type { OperatorConfig, OperatorMechanics } from './types.ts';

/**
 * 淬羽赫默（char_1031_slent2，辅助／护佑者 `blessing`，6★，tier-4）。
 *
 * 常态普攻为法术伤害，开启任意技能后改为治疗友方（`attacksWhenActive: false`），
 * 技能期间不攻击；DPS 仅来自未开技能时的法术普攻：
 * - 特性：攻击造成法术伤害，技能开启后改为治疗友方单位（75% 攻击力）；
 * - S1「进取之心」（MANUAL，35/30 SP，初 10，持续 25s）：攻击力 +35%/+50%（仅治疗，停攻）；
 * - S2「俯瞰视界」（MANUAL，33/30 SP，初 4/8，持续 12s）：攻速 +20/+30（仅治疗，停攻），
 *   可使用辅助无人机「夜灯」（`token_10029_slent2_protrb`，周围 8 格享 2.1/2.4 倍第一天赋庇护）；
 * - S3「无畏者协议」（MANUAL，46/42 SP，初 20，持续 60s）：攻击力 +20%/+30%（仅治疗，停攻），
 *   第一天赋提升至 1.5/1.8 倍，技能期间仅一次致命伤锁血 6/7s，**同一次作战中最多使用 2 次**
 *   （`skill_max_trigger_time: 2`），可主动关闭（本模型按满窗 60s 不主动提前关技结算）；
 * - 天赋 1「无声砥柱」：范围内友军获得 8%/10% 庇护（E1/E2；生命 ≤30% 时最高 15%/24%）；
 * - 天赋 2「丰润羽翼」：范围内生命 <50% 友军每秒恢复攻击力 5%（5 潜 6%）生命，【莱茵生命】翻倍；
 * - X 模组「难得清醒」（`uniequip_002_slent2`）：固定 max_hp/atk（已入面板），特性治疗 100%，
 *   Stg.2/3 范围内友军最大生命 +6%/+10% 且天赋 2 治疗 6%/7%（5 潜 7%/8%）；
 * - Y 模组「可控动量」（`uniequip_003_slent2`）：固定 max_hp/atk（已入面板），
 *   **特性改写为攻击对 2 个目标造成法术伤害**（`attack@max_target: 2`）、开技治疗 2 名，
 *   Stg.2/3 天赋 2 新增首次 <50% 血获淬羽赫默生命上限 35%/50% 屏障（【莱茵生命】翻倍）；
 * - 无攻击/攻速潜能（仅费用/再部署与 5 潜天赋 2 强化）。
 *
 * 证据（2026-12-02 解码表，B 级）：`character_table.char_1031_slent2`（baseAttackTime 1.6）及
 * `token_10029_slent2_protrb`；`skill_table.skchr_slent2_1/2/3`；
 * `battle_equip_table.uniequip_002/003_slent2`；`activity_table` `V3_1_1` `garrison_129_a/b`。
 */
export function slent2(cfg: OperatorConfig): OperatorMechanics {
  const base = genericKitMechanics(cfg);
  const { index, stage, moduleType } = cfg;
  const isS3 = index === 3;
  const maxTargets = moduleType === 'Y' && stage >= 1 ? 2 : 1;
  let s3Casts = 0;

  return {
    ...base,
    battleStart() {
      s3Casts = 0;
    },
    ...(isS3 ? {
      canStart: () => s3Casts < 2,
      start() {
        s3Casts += 1;
      },
    } : {}),
    fire(ctx, active) {
      if (active) return;
      for (const target of ctx.targets.slice(0, maxTargets)) {
        strike(ctx, target, 'arts', 1, 'attack', false, 0, 'attack.normal');
      }
    },
    warnings: () => [
      '淬羽赫默常态普攻为法术伤害，开启任意技能后特性改为治疗（attacksWhenActive=false），技能期间不攻击；DPS 仅来自未开技能时的普攻',
      'Y 模组「可控动量」已接入常态法术普攻至多命中 2 个目标；X 模组治疗倍率 100%/最大生命光环与 Y 模组屏障均为治疗/生存向，不计入 DPS',
      'S1 攻击力 +35%/+50%、S2 攻速 +20/+30 与无人机「夜灯」、S3 攻击力 +20%/+30% 与致命伤锁血均为治疗/生存向；S3 已按单次作战最多施放 2 次限制，默认满窗 60 秒不主动提前关闭',
      '天赋 1「无声砥柱」庇护与天赋 2「丰润羽翼」低血持续回复（含【莱茵生命】翻倍）为生存/治疗向，不计入 DPS',
      '卫戍特质「休整期结束时使整备区每名干员已激活的盟约层数 +1/+2」为盟约叠层，按开战快照填写',
    ],
  };
}
