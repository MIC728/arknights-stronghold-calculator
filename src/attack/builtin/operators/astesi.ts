import { genericKitMechanics } from './generic.ts';
import { traitMod } from './helpers.ts';
import { ALWAYS } from '../../../domain/target.ts';
import type { BattleActions, OperatorConfig, OperatorMechanics } from './types.ts';
import type { Modifier } from '../../../domain/modifier.ts';

/**
 * 星极（char_274_astesi，近卫／术战者，普攻法术）。
 *
 * 证据（B 级表）：
 * - `character_table.char_274_astesi`：baseAttackTime 1.25，法术。
 * - 天赋「天体仪」：每 20 秒攻速 +3（E1）/ +5（E2），最多 5 层；
 *   模组 Stg.2/3 改写为每 20 秒 +6/+7（并附带防御 +3%/+4%，非 DPS）。
 * - `battle_equip_table.uniequip_002_astesi`：
 *   特性「自身阻挡的敌人受到 10% 法术脆弱」（需要阻挡，单木桩默认不阻挡）。
 * - S1「星座守护」：窗口，攻击力 +30%/+40%（防御加成非 DPS）。
 * - S2「星辉剑」：窗口，攻击力 +45%/+60%，阻挡数 +1，同时攻击阻挡的所有敌人。
 *
 * 阻挡相关：法术脆弱与多目标在默认单木桩（无 block 事件）下不触发，写入 warning。
 */
export const astesi = (cfg: OperatorConfig): OperatorMechanics => {
  const base = genericKitMechanics(cfg);
  const t = cfg.talents ?? {};
  const interval = t.interval ?? 20;
  const maxStacks = t.max_stack_cnt ?? 5;
  const step = cfg.stage >= 2 ? (cfg.stage >= 3 ? 7 : 6) : t.attack_speed ?? 0;
  const moduleTrait = cfg.stage > 0;
  let blocking = false;
  let activeNow = false;

  return {
    ...base,
    traitModifiers: (ctx): readonly Modifier[] => {
      blocking = ctx.blocking;
      const stacks = Math.min(maxStacks, Math.floor(ctx.at / interval + 1e-9));
      return [
        ...(base.traitModifiers?.(ctx) ?? []),
        ...(stacks > 0 && step > 0 ? [traitMod('aspd', stacks * step, 'talent:astesi')] : []),
      ];
    },
    targetModifiers: () => moduleTrait && blocking
      ? [{
          k: 'artsFragility', v: 10, name: 'astesi.module', src: 'module:astesi',
          uptime: ALWAYS,
        }]
      : [],
    update(ctx: BattleActions, active: boolean, dt: number) {
      activeNow = active;
      base.update?.(ctx, active, dt);
    },
    attackTargets: (current, blocks) => cfg.index === 2 && activeNow && blocks.length > 0
      ? blocks.filter((id) => current.includes(id))
      : current,
    warnings: () => [
      ...(base.warnings?.() ?? []),
      `天赋「天体仪」按在场时间线性叠层（每 ${interval} 秒 +${step} 攻速，最多 ${maxStacks} 层），开局 0 层`,
      moduleTrait
        ? '模组「自身阻挡的敌人受到 10% 法术脆弱」仅在实际阻挡时生效；单木桩默认不阻挡，需 block 事件才计入'
        : '未装模组，不启用「阻挡敌人 10% 法术脆弱」',
      cfg.index === 2
        ? 'S2「星辉剑」同时攻击阻挡的所有敌人：无 block 事件时等同单体普攻'
        : 'S1「星座守护」为常规攻击力窗口，防御加成为非 DPS',
      '卫戍特质「只需两名本干员即可合成精锐」为非 DPS',
    ],
  };
};
