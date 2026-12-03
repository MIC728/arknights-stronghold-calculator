import { genericKitMechanics } from './generic.ts';
import { mod, traitMod } from './helpers.ts';
import type { OperatorConfig, OperatorMechanics } from './types.ts';
import type { Modifier } from '../../../domain/modifier.ts';

/**
 * 青枳（char_488_buildr，先锋／尖兵，普通攻击物理，tier-3）。
 *
 * 证据等级：
 * - B：`character_table.char_488_buildr`
 *   - 天赋 1「拆迁队守则」：在战场停留 30 秒后生命上限 +8%/15% —— 纯生存。
 *   - 卫戍特质：进入休整期时使自身及身后一格盟约层数 +3/+6 —— 叠层特质，按题意忽略。
 *   - 尖兵无附加普攻特性（`trait = null`），普攻单体物理。
 * - B：`skill_table`
 *   - S1 `skcom_charge_cost[3]`：立即获得 12 点部署费用 —— 非 DPS（不改变攻击）。
 *   - S2 `skchr_buildr_2`：立即获得 10/11 费用；15 秒内攻击力 +10%/+20%、防御力 +40%/+50%；
 *     第二次及以后使用时每 4.5/4 秒 +1 费用且持续时间无限。伤害相关只有攻击力百分比。
 *   - 注意：本干员不在 DETAILED_IDS，生成的 `basicSkill` 为 unsupported（解析器没认出
 *     「技能持续时间内攻击力+」的措辞），`effects` 也被清空，因此攻击力百分比在模型内按 Rank 硬编码。
 * - B：`battle_equip_table.uniequip_002_buildr`（X）
 *   - `attributeBlackboard.max_hp/def` 为生存/防御。
 *   - `overrideTraitDataBundle`：阻挡敌人时攻击力和防御力各 +8%（攻击力走 `atkPct`）。
 *
 * 建模范围：S2 攻击力窗口、第二次及以后持续时间无限（用 `skillExtend` 拉长窗口）、
 * X 模组阻挡时攻击力 +8%（`TraitContext.blocking`）。防御、生命、费用与叠层特质不计入 DPS。
 */
export const buildr = (cfg: OperatorConfig): OperatorMechanics => {
  const base = genericKitMechanics(cfg);
  const { index, stage, moduleType } = cfg;
  const golden = cfg.golden === true;
  // S2 攻击力百分比：Rank4 +10%，Rank7 +20%（skill_table.skchr_buildr_2.blackboard.atk）。
  const s2AtkPct = golden ? 20 : 10;
  // X 模组特性改写：阻挡敌人时攻击力 +8%（所有档位）。
  const moduleBlockAtk = moduleType === 'X' && stage > 0 ? 8 : 0;
  // 施放次数计数：`skillExtend` 拿到的 ctx 是 beginCast 里在 recordCast 之前建好的，
  // 其 castIndex 比实际施放次数少 1。改用 `start`（在 recordCast 之后、skillExtend 之前调用）自增。
  let casts = 0;

  return {
    ...base,
    // S1 为费用技能、不改变攻击（保持 unsupported 不施放）；S2 需要真正施放并进入攻击力窗口。
    canCast: index === 2 ? true : base.canCast,
    start: () => { if (index === 2) casts += 1; },
    activeModifiers: (): readonly Modifier[] => index === 2 ? [mod('atkPct', s2AtkPct)] : [],
    // 第二次及以后使用「持续时间无限」：把技能窗口拉长到覆盖整场（之后自然回技被阻回，不再触发）。
    skillExtend: () => index === 2 && casts >= 2 ? 1e6 : 0,
    traitModifiers: (ctx) => [
      ...(base.traitModifiers?.(ctx) ?? []),
      ...(moduleBlockAtk && ctx.blocking ? [traitMod('atkPct', moduleBlockAtk, 'module:buildr')] : []),
    ],
    warnings: () => [
      ...(base.warnings?.() ?? []),
      'S1「冲锋号令·γ型」仅获得部署费用，不改变攻击，按无伤害技能处理',
      `S2「工程者之愿」攻击力 +${s2AtkPct}% 已计入，第二次及以后「持续时间无限」按窗口延长到整场结算；防御力加成与费用回复不计入 DPS`,
      '天赋「拆迁队守则」生命上限加成、X 模组固定生命上限/防御加成为生存效果，未计入 DPS',
      '卫戍特质「进入休整期时使自身及身后盟约层数 +3/+6」为叠层特质，按题意忽略',
      ...(moduleBlockAtk
        ? ['X 模组「阻挡敌人时攻击力 +8%」按 TraitContext.blocking 结算；默认木桩无 block 事件时不触发']
        : []),
    ],
  };
};
