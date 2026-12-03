import { genericKitMechanics } from "./generic.ts";
import type { BattleActions, OperatorConfig, OperatorMechanics } from "./types.ts";

/**
 * 旅骨（char_4232_hbound，特种／炼金师，物理普攻，tier-3）。
 *
 * 证据（B 级表 character_table / skill_table / battle_equip_table）：
 * - 天赋「潜水作业」：使炼金单元影响范围内地面敌人命中率 -9%（重型敌人 -13%）—— 纯生存，忽略。
 * - S1「触礁」：投掷炼金单元，持续 9 秒（projectile_delay_time 9），范围内地面敌人每秒
 *   受到攻击力 60%（atk_scale 0.6）法术伤害；可充能 2 次（maxChargeTime 2）。
 * - S2「座浅」：炼金单元持续 32 秒（projectile_delay_time 32），每秒 17%（atk_scale 0.17）
 *   法术伤害；重量 >= 3 的敌人每秒额外 150%（heavy_atk_scale 1.5）—— 重量条件无法判定，默认不追加重型额外。
 * - 模组 X：固定 atk/max_hp（frame 自动加），隐藏天赋 sp_recovery_per_sec 0.1 —— 忽略。
 *
 * 两者 kit 均为 unsupported 且 skill duration=-1（不能在引擎里当无限窗口），因此按「瞬时技能 + 自持
 * 周期计时」建模：instart 记录单元结束时刻与下一次整秒跳点，update 每整秒结算，直到超过结束时刻。
 * 基础普攻照常（单人物理）。
 */
export const hbound = (cfg: OperatorConfig): OperatorMechanics => {
  const base = genericKitMechanics(cfg);
  const { index } = cfg;
  // 单元持续与每秒法术倍率（skill_table.skchr_hbound_1/2.blackboard）。
  const s1Duration = 9;
  const s1Scale = 0.6;
  const s2Duration = 32;
  const s2Scale = 0.17;
  const duration = index === 2 ? s2Duration : s1Duration;
  const tickScale = index === 2 ? s2Scale : s1Scale;
  const modelId = index === 2 ? "hbound.s2" : "hbound.s1";

  // 当前炼金单元：start 时设置，update 按整秒结算。
  let unitEnd = -Infinity;
  let nextTick = Infinity;

  return {
    ...base,
    // 均为瞬时技能，可充能：S1 = 2 次，S2 = 1 次。
    ...(index === 1 ? { instant: true, canCast: true, chargeCount: 2 } : {}),
    ...(index === 2 ? { instant: true, canCast: true, chargeCount: 1 } : {}),
    start(ctx: BattleActions) {
      base.start?.(ctx);
      if (index !== 1 && index !== 2) return;
      unitEnd = ctx.time + duration;
      nextTick = ctx.time + 1;
    },
    update(ctx: BattleActions, _active: boolean, _dt: number) {
      if (index !== 1 && index !== 2) return;
      while (nextTick <= unitEnd + 1e-8 && ctx.time + 1e-8 >= nextTick) {
        for (const target of ctx.targets) {
          ctx.attack(target, { type: "arts", scale: tickScale, tag: "dot", additional: false, modelId });
        }
        nextTick += 1;
      }
      if (ctx.time > unitEnd + 1e-8) {
        unitEnd = -Infinity;
        nextTick = Infinity;
      }
    },
    warnings: () => [
      ...(base.warnings?.() ?? []),
      "S1「触礁」/ S2「座浅」按瞬时技能 + 自持单元计时建模：每整秒对范围内目标结算法术伤害，持续 9/32 秒，不做无限窗口",
      "S2「座浅」重量 >= 3 敌人的额外 150% 法术伤害因无法判定目标重量，默认不追加",
      "天赋「潜水作业」（物理/法术命中率 -9%/-13%）为生存效果，未计入 DPS",
      "S1/S2 的移动速度降低与炼金单元弹道为控制/时序效果，未计入 DPS",
      "X 模组隐藏天赋 sp_recovery_per_sec 0.1 与固定 atk/hp（frame 已加）忽略",
      "卫戍特质「休整期结束时叠层」为叠层特质，按题意忽略",
    ],
  };
};
