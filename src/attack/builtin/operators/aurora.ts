import { genericKitMechanics } from './generic.ts';
import { mod } from './helpers.ts';
import type { OperatorConfig, OperatorMechanics } from './types.ts';
import type { Modifier } from '../../../domain/modifier.ts';

/**
 * 极光（char_422_aurora，重装／决战者，tier-3，物理攻击）。
 *
 * 证据等级（B 级表）：
 * - 天赋「低温休憩」（`character_table.talents[0]`）：未开技能且技力 ≤ 上限一半时停止攻击并回血。
 *   现有 `canAttack(active)` 只能拿到 active、拿不到技力 → 本轮近似为「始终可普攻」
 *   （会略微高估 DPS）。回血为生存。
 * - S1「固守家园」（`skchr_aurora_1`）：仅防御/阻挡/抵抗/结束时眩晕，不改变攻击
 *   → 保持 kit 的 unsupported（不施放），DPS 等于常态普攻。
 * - S2「人工降雪」（`skchr_aurora_2`）：kit unsupported，需 `canCast:true` 给窗口；
 *   攻击装有 9 发子弹，打完结束 → `rounds:9`、`consumeRoundOnAttack:true`；
 *   攻击间隔 +0.25、攻击力 +60%（kit window 无 atkPct，故在 activeModifiers 里补）。
 *   描述「目标已冻结时本击攻击力提升至 300%」依赖冻结状态，暂按普通攻击处理（不实现 300%）；
 *   寒冷控制忽略。
 * - X 模组（`uniequip_002_aurora`）：固定 max_hp/atk 由 frame 加；overrideTrait
 *   「仅在阻挡敌人时恢复技力」属 SP 门控，忽略。
 */
export const aurora = (cfg: OperatorConfig): OperatorMechanics => {
  const base = genericKitMechanics(cfg);
  const { index } = cfg;

  return {
    ...base,
    // S2 kit 为 unsupported，需要放开施放：9 发弹药、每发消耗、攻速+攻击力窗口。
    canCast: index === 2 ? true : base.canCast,
    ...(index === 2 ? { rounds: 9, consumeRoundOnAttack: true } : {}),
    activeModifiers: (casts: number): readonly Modifier[] => [
      ...(base.activeModifiers?.(casts) ?? []),
      ...(index === 2 ? [mod('atkPct', 60), mod('intervalAdd', 0.25)] : []),
    ],
    warnings: () => [
      ...(base.warnings?.() ?? []),
      '天赋「低温休憩」（未开技能且技力 ≤ 上限一半时停止攻击并回血）无法在 canAttack(active) 里按技力判定，本轮近似为始终可普攻（略高估）；回血为生存忽略',
      index === 1
        ? 'S1「固守家园」仅防御/阻挡/抵抗/结束时眩晕，不改变攻击，保持不施放；DPS 等于常态普攻'
        : index === 2
          ? 'S2「人工降雪」按 9 发弹药结算，攻击力 +60%、攻击间隔 +0.25 已计入；「目标已冻结时本击 300%」依赖冻结状态暂按普通攻击处理，寒冷控制忽略'
          : '未建模技能',
      'X 模组固定 max_hp/atk 由 frame 加，不重复；「仅阻挡敌人时恢复技力」属 SP 门控，忽略',
      '防御/阻挡/眩晕/抵抗与卫戍特质【谢拉格】层数不计入 DPS',
    ],
  };
};
