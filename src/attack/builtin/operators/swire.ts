import { genericKitMechanics } from './generic.ts';
import { strike, traitMod } from './helpers.ts';
import type { BattleActions, OperatorConfig, OperatorMechanics } from './types.ts';
import type { Modifier } from '../../../domain/modifier.ts';

/**
 * 诗怀雅（char_308_swire，近卫／教官，普通攻击物理，tier-3）。
 *
 * 证据（B 级表）：
 * - 教官特性（`character_table.trait.candidates[0]`）：`atk_scale 1.2`
 *   「攻击自身未阻挡的敌人时攻击力提升至 120%」。默认单木桩无 block 事件 → 视为未阻挡，
 *   在 `fire` 里把攻击倍率 ×1.2。有 block 事件时不动态关闭。
 * - X 模组（`battle_equip_table.uniequip_002_swire`）：`overrideTraitDataBundle` 的
 *   `atk_scale 1.3` → 攻击倍率改为 ×1.3。固定 atk/hp 由 frame 加，模型不重复。
 * - 天赋「近距离作战指导」（`character_table.talents`，E2）：周围 8 格近战友方 atk +10%。
 *   自身是近战 → 自身常驻 +10%（团队光环忽略）。
 * - S1「指挥调度」（`skchr_swire_1`）：天赋效果 ×2 → 自身 10%→20%（额外 +10）；范围扩大忽略。
 *   kit 为 unsupported，需 `canCast: true` 给窗口。
 * - S2「协同作战」（`skchr_swire_2`）：窗口 atk +50%（kit 已有）+ 天赋 ×2.7 → 自身 10%→27%
 *   （额外 +17）。
 *
 * 忽略（写入 warnings）：防御/生命/控制/费用、团队光环、卫戍特质「获得盟约之币」。
 */
export const swire = (cfg: OperatorConfig): OperatorMechanics => {
  const base = genericKitMechanics(cfg);
  const { index, stage, moduleType } = cfg;
  // 教官特性「攻击未阻挡敌人攻击力提升至 120%」；X 模组挡住时 130%。
  const traitScale = stage > 0 && moduleType === 'X' ? 1.3 : 1.2;

  return {
    ...base,
    // S1 为纯天赋强化（无攻击倍率），generic 视作 unsupported 不施放 → 放开施放并给窗口。
    ...(index === 1 ? { canCast: true } : {}),
    traitModifiers: (ctx) => [
      ...(base.traitModifiers?.(ctx) ?? []),
      // 天赋「近距离作战指导」自身常驻 +10%（团队光环忽略）。
      traitMod('atkPct', 10, 'talent:swire'),
    ],
    // S1 天赋 ×2（+10）、S2 天赋 ×2.7（+17）为在常驻 10% 之上的额外 atkPct。
    // S2 kit 的 atkPct 50 由 generic 提供。
    activeModifiers: (casts: number): readonly Modifier[] => [
      ...(base.activeModifiers?.(casts) ?? []),
      ...(index === 1 ? [{ k: 'atkPct' as const, v: 10, src: 'skill' }] : []),
      ...(index === 2 ? [{ k: 'atkPct' as const, v: 17, src: 'skill' }] : []),
    ],
    fire(ctx: BattleActions, active: boolean) {
      const target = ctx.targets[0];
      if (target === undefined) return;
      const scale = active ? (cfg.basicSkill?.atkScale ?? 1) : 1;
      strike(ctx, target, 'physical', scale * traitScale, active ? 'skill' : 'attack', false, 0,
        active ? 'attack.skill' : 'attack.normal');
    },
    warnings: () => [
      ...(base.warnings?.() ?? []),
      '教官特性「攻击未阻挡的敌人时攻击力提升至 120%」按单木桩未阻挡结算（攻击倍率 ×1.2）；有 block 事件时不动态关闭',
      stage > 0 && moduleType === 'X'
        ? 'X 模组「攻击未阻挡敌人提升至 130%」按未阻挡结算（攻击倍率 ×1.3）；固定 atk/hp 由 frame 加，不重复'
        : '无 X 模组时教官特性按 ×1.2',
      '天赋「近距离作战指导」仅建模自身 atk +10%；周围 8 格近战友方团队光环忽略',
      index === 1
        ? 'S1「指挥调度」天赋效果 ×2 折成额外 atkPct +10（自身 10%→20%）；天赋范围大幅度扩大为团队光环，忽略'
        : index === 2
          ? 'S2「协同作战」天赋效果 ×2.7 折成额外 atkPct +17（自身 10%→27%）'
          : '无技能时仅普攻 + 天赋',
      '防御/生命/控制/费用与卫戍特质「获得盟约之币」不计入 DPS',
    ],
  };
};
