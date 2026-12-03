import { genericKitMechanics } from './generic.ts';
import { mod, strike, traitMod } from './helpers.ts';
import type { BattleActions, OperatorConfig, OperatorMechanics } from './types.ts';
import type { Modifier } from '../../../domain/modifier.ts';

/**
 * 真理（char_195_glassb，辅助／凝滞师，普攻法术）。
 *
 * 证据（B 级表）：
 * - `character_table.char_195_glassb`：baseAttackTime 1.9，法术；特性附带停顿。
 * - 天赋「探知者」（精英 2 解锁）：防御 -35%，攻击速度 +18。
 * - `battle_equip_table.uniequip_002_glassb`：
 *   `attributeBlackboard.attack_speed` +3/+4/+5（引擎 frame 不处理攻速，需自行注入）；
 *   Stg.2/3 天赋改写为攻速 +21，并在技能期间额外 +5/+10 攻速。
 * - S1「专心致志」：窗口，攻击间隔 -0.9/-1 秒（`base_attack_time`，引擎按 intervalAdd 处理）。
 * - S2「文学风暴」：窗口，攻击力 +25%/30%，额外攻击至多 3 个目标。
 *
 * 停顿、防御降低为非 DPS 效果；多目标在单木桩下退化为单体。
 */
export const glassb = (cfg: OperatorConfig): OperatorMechanics => {
  const base = genericKitMechanics(cfg);
  const e = cfg.effects;
  const t = cfg.talents ?? {};
  const moduleAspd = cfg.moduleAttributes?.attack_speed ?? 0;
  // Stg.2/3 的 TALENT_DATA_ONLY 把天赋攻速由 18 改写为 21。
  const talentAspd = cfg.stage >= 2 ? 21 : t.attack_speed ?? 0;
  const skillAspd = cfg.stage >= 2 ? (cfg.stage >= 3 ? 10 : 5) : 0;
  const s2Targets = Math.max(1, Math.round(e['attack@max_target'] ?? 1));

  return {
    ...base,
    traitModifiers: (ctx): readonly Modifier[] => [
      ...(base.traitModifiers?.(ctx) ?? []),
      ...(moduleAspd ? [traitMod('aspd', moduleAspd, 'module:glassb')] : []),
      ...(talentAspd ? [traitMod('aspd', talentAspd, 'talent:glassb')] : []),
    ],
    activeModifiers: (casts): readonly Modifier[] => [
      ...(base.activeModifiers?.(casts) ?? []),
      ...(skillAspd ? [mod('aspd', skillAspd)] : []),
    ],
    fire(ctx: BattleActions, active: boolean) {
      if (cfg.index === 2 && active) {
        for (const target of ctx.targets.slice(0, s2Targets)) {
          strike(ctx, target, 'arts', 1, 'skill', false, 0, 'glassb.s2');
        }
        return;
      }
      base.fire(ctx, active);
    },
    warnings: () => [
      ...(base.warnings?.() ?? []),
      '天赋「探知者」攻击速度 +18/+21 已计入；防御力 -35% 为非 DPS，未建模',
      '特性/模组「停顿」为控制效果，不改变 DPS',
      moduleAspd
        ? `模组固定攻速 +${moduleAspd} 已按 attributeBlackboard 注入（引擎 frame 不加攻速）`
        : '未装模组，无模组固定攻速',
      cfg.stage >= 2
        ? `Stg.2/3 天赋改写为攻速 +21，技能期间额外 +${skillAspd}`
        : '未达 Stg.2，天赋攻速仍为 18',
      cfg.index === 2 ? 'S2「文学风暴」多目标在单木桩下等同单体' : 'S1 为常规攻击间隔缩短',
      '卫戍特质「购买价格为 1」为非 DPS，未建模',
    ],
  };
};
