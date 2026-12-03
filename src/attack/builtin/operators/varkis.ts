import { genericKitMechanics } from './generic.ts';
import type { OperatorConfig, OperatorMechanics } from './types.ts';
import { strike, traitMod } from './helpers.ts';
import type { Modifier } from '../../../domain/modifier.ts';

/**
 * 摆渡人（char_4166_varkis，近卫／群攻，tier-1）。
 *
 * 证据：
 * - `character_table.char_4166_varkis`：baseAttackTime 1.2，物理；天赋「永志不忘」
 *   `talent_atk_scale` 1.07/1.1（所有【米诺斯】干员攻击生命比例不高于自身的敌人时攻击力提升至 X%）。
 * - `skill_table.skchr_varkis_1`（S1，`atk_scale` 1.1/1.2，攻击回复「下一击」，并连续攻击三次）；
 *   `skchr_varkis_2`（S2，窗口 `attack@s2_atk_scale` 1.55/1.75，回血/屏障为生存向）。
 * - `battle_equip_table.uniequip_002_varkis`：Y 模组固定 max_hp/atk；
 *   特性改写「生命值高于50%时物理受伤 -20%」（生存向）；
 *   2/3 档把天赋 `talent_atk_scale` 改写为 1.13/1.16。
 *
 * 天赋「攻击力提升至 X%」等价于对命中乘 ×X；因基础 `atkPct` 桶为 0，这里以
 * `atkPct = (X-1)×100` 精确还原（S1/S2 都不叠加其它 atk%）。木桩满血时条件恒成立。
 */
export const varkis = (cfg: OperatorConfig): OperatorMechanics => {
  const base = genericKitMechanics(cfg);
  const e = cfg.effects;
  const t = cfg.talents ?? {};
  const talentScale = cfg.stage >= 3 ? 1.16 : cfg.stage === 2 ? 1.13 : (t.talent_atk_scale ?? 1.07);
  const talentPct = (talentScale - 1) * 100;

  const warnings = [
    `天赋「永志不忘」按攻击力 ×${talentScale.toFixed(2)} 折算（目标满血、自身满血时条件成立；以 atkPct 桶实现，无其它 atk% 时精确）`,
    '天赋对范围内其他【米诺斯】干员的光环未建模（AuraContext 不包含国籍信息）；自身按条件生效',
    'S1 的「并连续攻击三次」按 3 段、每段 atk_scale 结算（PRTS 未给出每段独立倍率，属推断）',
    'Y 模组「生命值高于50%时物理受伤 -20%」为生存向；S2 回血/屏障同样不计入 DPS',
    '卫戍特质「获得时【坚守】【不屈】层数+2」为盟约叠层，不直接产生伤害',
  ];

  if (cfg.index === 1) {
    return {
      ...base,
      traitModifiers: (ctx): readonly Modifier[] => [
        ...(base.traitModifiers?.(ctx) ?? []),
        traitMod('atkPct', talentPct, 'talent:varkis'),
      ],
      fire(ctx, active) {
        const target = ctx.targets[0];
        if (target === undefined) return;
        if (active) {
          const scale = e.atk_scale ?? 1;
          for (let i = 0; i < 3; i += 1) strike(ctx, target, 'physical', scale, 'skill');
        } else {
          strike(ctx, target, 'physical', 1, 'attack', false, 0, 'attack.normal');
        }
      },
      warnings: () => [...(base.warnings?.() ?? []), ...warnings],
    };
  }

  if (cfg.index === 2) {
    const scale = e['attack@s2_atk_scale'] ?? 1;
    return {
      ...base,
      canCast: true,
      traitModifiers: (ctx): readonly Modifier[] => [
        ...(base.traitModifiers?.(ctx) ?? []),
        traitMod('atkPct', talentPct, 'talent:varkis'),
      ],
      fire(ctx, active) {
        const target = ctx.targets[0];
        if (target === undefined) return;
        strike(ctx, target, 'physical', active ? scale : 1, active ? 'skill' : 'attack',
          false, 0, active ? undefined : 'attack.normal');
      },
      warnings: () => [
        ...(base.warnings?.() ?? []),
        ...warnings,
        `S2「同胞的意志」每次攻击造成 ${(scale * 100).toFixed(0)}% 攻击力物理伤害`,
      ],
    };
  }

  return { ...base, warnings: () => [...(base.warnings?.() ?? []), ...warnings] };
};
