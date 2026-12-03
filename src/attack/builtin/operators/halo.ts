import { genericKitMechanics } from './generic.ts';
import { strike, traitMod } from './helpers.ts';
import type { BattleActions, OperatorConfig, OperatorMechanics } from './types.ts';
import type { Modifier } from '../../../domain/modifier.ts';

/**
 * 星源（char_135_halo，术师／链术师，普攻法术）。
 *
 * 证据（B 级表）：
 * - `character_table.char_135_halo`：baseAttackTime 2.3，法术；链术师特性每次跳跃伤害递减。
 * - 天赋「科研热忱」：每 15 秒攻速 +3（E1）/ +4（E2），最多 5 层。
 * - `battle_equip_table.uniequip_002_halo`：
 *   模组固定 atk/max_hp（引擎 frame 已计入）；
 *   Stg.2/3 把特性改为跳跃不再降伤、链目标 4；
 *   天赋改写为每 10 秒 +4 攻速，最多 6（Stg.2）/7（Stg.3）层。
 * - S1「双端导流」：攻击回复的下一击，atk_scale 1.07/1.1，同时攻击 2 个目标，可充能 ct 次。
 * - S2「星束交汇」：25 秒窗口，攻击力 +18%/25%，同时攻击 2 个目标。
 *
 * 单木桩下链跳跃、多目标均退化为单体，写入 warning。
 */
export const halo = (cfg: OperatorConfig): OperatorMechanics => {
  const base = genericKitMechanics(cfg);
  const e = cfg.effects;
  const t = cfg.talents ?? {};
  const moduleTalent = cfg.stage >= 2;
  const interval = moduleTalent ? 10 : t.interval ?? 15;
  const maxStacks = moduleTalent ? (cfg.stage >= 3 ? 7 : 6) : t.max_stack_cnt ?? 5;
  const step = moduleTalent ? 4 : t.attack_speed ?? 0;
  const s1Targets = Math.max(1, Math.round(e.max_target ?? 1));
  const s2Targets = Math.max(1, Math.round(e['attack@max_target'] ?? 1));

  return {
    ...base,
    ...(cfg.index === 1
      ? { attackSkill: true, chargeCount: Math.max(1, Math.round(e.ct ?? 1)) }
      : {}),
    traitModifiers: (ctx): readonly Modifier[] => {
      const stacks = Math.min(maxStacks, Math.floor(ctx.at / interval + 1e-9));
      return [
        ...(base.traitModifiers?.(ctx) ?? []),
        ...(stacks > 0 && step > 0 ? [traitMod('aspd', stacks * step, 'talent:halo')] : []),
      ];
    },
    activeModifiers: (casts) => [...(base.activeModifiers?.(casts) ?? [])],
    fire(ctx: BattleActions, active: boolean) {
      if (cfg.index === 1) {
        const primary = ctx.targets[0];
        if (primary === undefined) return;
        if (active) {
          for (const target of ctx.targets.slice(0, s1Targets)) {
            strike(ctx, target, 'arts', e.atk_scale ?? 1, 'skill', false, 0, 'halo.s1');
          }
        } else {
          strike(ctx, primary, 'arts', 1, 'attack', false, 0, 'attack.normal');
        }
        return;
      }
      if (cfg.index === 2 && active) {
        for (const target of ctx.targets.slice(0, s2Targets)) {
          strike(ctx, target, 'arts', 1, 'skill', false, 0, 'halo.s2');
        }
        return;
      }
      base.fire(ctx, active);
    },
    warnings: () => [
      ...(base.warnings?.() ?? []),
      `天赋「科研热忱」按在场时间线性叠层（每 ${interval} 秒 +${step} 攻速，最多 ${maxStacks} 层），开局 0 层`,
      '链术师跳跃（每次跳跃 -15% 伤害）与模组「跳跃不再降伤」在单木桩下不触发，按单体结算',
      cfg.index === 1
        ? 'S1「双端导流」的链式跳跃与多目标在单木桩下等同单体；充能次数来自 ct'
        : 'S2「星束交汇」多目标在单木桩下等同单体',
      '卫戍特质「休整期结束时使层数最多的盟约 +2/+4」为盟约叠层，不直接产生伤害',
    ],
  };
};
