import { genericKitMechanics } from './generic.ts';
import type { BattleActions, OperatorConfig, OperatorMechanics } from './types.ts';

/**
 * 伊桑（char_355_ethan，特种／伏击客，baseAttackTime 3.5s，普攻物理，block 0）。
 *
 * 证据（character_table / skill_table）：
 * - 天赋「缠绕」：攻击时 25% 概率使目标<$ba.root>束缚</> 3 秒（`prob 0.25 / frozen_duration 3`）。纯控制，忽略。
 * - S1「花式回旋」（PASSIVE，`skillType=8`，kit `mode=unsupported`）：
 *   普通攻击命中时对目标额外造成**每秒 70 点法术伤害，持续 4 秒**，按命中刷新。
 *   → index===1 时常驻生效：普攻 `fire` 后给目标挂 DoT，`update` 每整秒结算 `flat:70` 法术伤害，持续 4s 刷新。
 * - S2「十字悬挂」：24 秒窗口，攻击力 +50%（R7；R4 +35%），由 kit `window.atkPct` / generic 直接处理；普攻正常。
 *   天赋倍率 `talent_scale` 只作用于束缚概率，无伤害影响，忽略。
 * - X 模组 `uniequip_002_ethan`：固定 `max_hp+160 / atk+35`（frame 自动加，勿重复）；隐藏天赋 `move_speed -0.2` 忽略。
 *
 * DoT 刷新语义参考 aosta：刷新只延长持续，刷新期间不重置跳点；过期用 `time > end + 1e-8`。
 */
export const ethan = (cfg: OperatorConfig): OperatorMechanics => {
  const base = genericKitMechanics(cfg);
  const { index } = cfg;

  // S1 固定数值（kit `effects` 为空，硬编码自 skill_table R7：attack@poison_damage 70 / attack@duration 4）。
  const POISON_FLAT = 70;
  const POISON_DURATION = 4;

  let poisonEnd = -Infinity;
  let nextTick = Infinity;

  return {
    ...base,
    fire(ctx: BattleActions, active: boolean) {
      base.fire(ctx, active);
      // S1 为 PASSIVE：index===1 时普攻常驻挂毒（不施放、不设 canCast）。
      if (index !== 1 || active) return;
      const primary = ctx.targets[0];
      if (primary === undefined) return;
      if (ctx.time > poisonEnd + 1e-8) nextTick = ctx.time + 1;
      poisonEnd = ctx.time + POISON_DURATION;
    },
    update(ctx: BattleActions) {
      if (index !== 1) return;
      while (nextTick <= poisonEnd + 1e-8 && ctx.time + 1e-8 >= nextTick) {
        for (const target of ctx.targets) {
          // 固定伤害：scale 0 + flat 70。
          ctx.attack(target, { type: 'arts', scale: 0, flat: POISON_FLAT, tag: 'dot', modelId: 'ethan.s1.poison' });
        }
        nextTick += 1;
      }
      if (ctx.time > poisonEnd + 1e-8) nextTick = Infinity;
    },
    warnings: () => [
      ...(base.warnings?.() ?? []),
      ...(index === 1
        ? [`S1「花式回旋」（被动）：普攻命中使目标每秒受 ${POISON_FLAT} 点法术伤害，持续 ${POISON_DURATION}s，按命中刷新；刷新不重置跳点`]
        : index === 2
          ? ['S2「十字悬挂」为攻击力窗口（R7 +50%），普攻正常；天赋倍率只影响束缚概率，无伤害影响']
          : []),
      '天赋「缠绕」25% 束缚 3s 为纯控制效果，未计入 DPS',
      '卫戍特质「售出后随机干员」为非伤害类，忽略',
      'X 模组固定 atk/max_hp 由框架自动追加；隐藏天赋「移动速度 -0.2」忽略',
    ],
  };
};
