import { genericKitMechanics } from './generic.ts';
import type { BattleActions, OperatorConfig, OperatorMechanics } from './types.ts';
import { mod, traitMod } from './helpers.ts';
import type { Modifier } from '../../../domain/modifier.ts';

/**
 * 深靛（char_469_indigo，术师／秘术师，tier-1）。
 *
 * 证据：
 * - `character_table.char_469_indigo`：baseAttackTime 3.0，法术；天赋「柔光缚目」
 *   `prob` 0.12/0.18、`duration` 4（攻击概率束缚，控制向）。
 * - `skill_table.skchr_indigo_1`（S1，`attack@atk_scale` 0.35/0.4、`base_attack_time` -0.8）
 *   —— 已由 generic 窗口精确表达，行为被 `tests/basic-operators.test.ts` 锁定，勿改。
 * - `skill_table.skchr_indigo_2`（S2，`base_attack_time` 0.7/0.65、`talent_scale` 2/2.5、
 *   `indigo_s_2[damage].atk_scale` 0.12/0.15、`indigo_s_2[damage].interval` 0.5）。
 *   PRTS 确认 S2 的攻击间隔是 **倍率**（*0.8/*0.7/*0.65），不是增量秒数。
 * - 客户端 buff 模板 `indigo_s_2[damage]`：`_damageType: MAGICAL`、`_attackType: BUFF`、
 *   `_blackboardKey: atk_scale` × 深靛攻击力。
 * - `battle_equip_table.uniequip_002_indigo`：X 模组固定 atk/attack_speed；天赋概率改写
 *   23%/25%；特性「攻击能量储能上限 4」。
 *
 * S2 的束缚 DoT 按「期望束缚覆盖率」结算：每次攻击以 `prob × talent_scale` 概率束缚 4 秒，
 * 稳态覆盖率 `u = min(1, p × 4 / interval)`；每 0.5 秒对目标结算 `atk × atk_scale × u`。
 */
export const indigo = (cfg: OperatorConfig): OperatorMechanics => {
  const base = genericKitMechanics(cfg);
  const e = cfg.effects;
  const t = cfg.talents ?? {};
  const moduleAspd = cfg.moduleAttributes?.attack_speed ?? 0;
  // 模组 Stg.2/3 改写天赋束缚概率；Stg.1 只改特性（储能上限）。
  const talentProb = cfg.stage >= 3 ? 0.25 : cfg.stage === 2 ? 0.23 : (t.prob ?? 0.12);

  const withTrait = (mech: OperatorMechanics): OperatorMechanics => ({
    ...mech,
    traitModifiers: (ctx): readonly Modifier[] => [
      ...(mech.traitModifiers?.(ctx) ?? []),
      ...(moduleAspd ? [traitMod('aspd', moduleAspd, 'module:indigo')] : []),
    ],
  });

  const warnings = [
    '天赋「柔光缚目」的束缚本身是控制，不直接产伤；S2 的束缚 DoT 按期望覆盖率折算',
    '秘术师「攻击能量储存（模组最多 4 个）」的爆发节奏未单独建模；束缚期间不攻击/储能再齐射按平均值近似',
    `卫戍特质「休整期结束时使【伊比利亚】层数+4」为盟约叠层，不直接产生伤害`,
  ];

  if (cfg.index !== 2) {
    return withTrait({
      ...base,
      warnings: () => [...(base.warnings?.() ?? []), ...warnings],
    });
  }

  const intervalMult = e.base_attack_time ?? 1;
  const dotScale = e['indigo_s_2[damage].atk_scale'] ?? 0;
  const dotInterval = e['indigo_s_2[damage].interval'] ?? 0.5;
  const talentScale = e.talent_scale ?? 1;
  let nextDot = Infinity;

  return withTrait({
    ...base,
    canCast: true,
    activeModifiers: () => [mod('intervalMult', intervalMult)],
    start(ctx: BattleActions) {
      nextDot = ctx.time + dotInterval;
    },
    update(ctx: BattleActions, active: boolean) {
      if (!active || dotScale <= 0) return;
      if (ctx.time + 1e-8 < nextDot) return;
      nextDot += dotInterval;
      const target = ctx.targets[0];
      if (target === undefined) return;
      const p = Math.min(1, talentProb * talentScale);
      const uptime = Math.min(1, p * 4 / Math.max(1e-6, ctx.interval));
      if (uptime <= 0) return;
      ctx.attack(target, { type: 'arts', scale: dotScale, tag: 'dot', additional: false,
        modelId: 'indigo.s2.dot', expectation: { weight: uptime } });
    },
    warnings: () => [
      ...(base.warnings?.() ?? []),
      ...warnings,
      `S2 攻击间隔按倍率 ×${intervalMult} 处理（PRTS *0.8/*0.7/*0.65）；DoT 每 ${dotInterval}s 按 atk×${dotScale} 结算，覆盖率取期望`,
    ],
  });
};
