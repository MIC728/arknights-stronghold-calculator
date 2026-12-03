import { genericKitMechanics } from './generic.ts';
import { strike, traitMod } from './helpers.ts';
import type { BattleActions, OperatorConfig, OperatorMechanics } from './types.ts';
import type { Modifier } from '../../../domain/modifier.ts';

/**
 * 宴（char_337_utage，近卫／武者，普攻物理）。
 *
 * 证据（B 级表）：
 * - `character_table.char_337_utage`：baseAttackTime 1.2，物理；武者特性每次攻击回血。
 * - 天赋「认真模式」：按损失生命线性获得最高 +50/+75/+100 攻速的坚忍
 *   （E1 损失 60% 时满、E2 损失 70% 时满）。
 * - `battle_equip_table.uniequip_002_utage`：特性「生命 <50% 时获得 25% 庇护」（生存）；
 *   Stg.2/3 额外天赋「生命 <50% 时攻击/防御 +3%/+4%」。
 * - S1「分神」：窗口，停止攻击，防御 +130%/+160%，每秒回血（非 DPS）。
 * - S2「落地斩·破门」（PASSIVE）：部署后立即流失 50% 当前生命，并在 14/15 秒内
 *   攻击力 +65%/+80%、伤害类型变为法术。
 *
 * 关键近似：S2 的 50% 生命流失后生命比例恰为 0.5（部署满血），据此计算天赋坚忍攻速；
 * 若部署时非满血或战斗中再掉血，实际攻速会更高。S1 停止攻击，DPS=0。
 */
export const utage = (cfg: OperatorConfig): OperatorMechanics => {
  const base = genericKitMechanics(cfg);
  const e = cfg.effects;
  const t = cfg.talents ?? {};
  const maxAspd = t.min_attack_speed ?? 0;
  const minHpRatio = t.min_hp_ratio ?? 0.5;
  const s2Duration = e.duration ?? 0;
  const s2AtkPct = (e.atk ?? 0) * 100;
  // S2 流失 50% 当前生命 → 满血部署时生命比例 0.5。
  const s2HpRatio = 1 - (e.hp_ratio ?? 0.5);
  const aspdAt = (ratio: number) => maxAspd * Math.min(1, Math.max(0, (1 - ratio) / (1 - minHpRatio)));
  const talentAspd = cfg.index === 2 ? aspdAt(s2HpRatio) : 0;
  const s2Buff = (at: number) => cfg.index === 2 && at + 1e-8 < s2Duration;

  return {
    ...base,
    traitModifiers: (ctx): readonly Modifier[] => [
      ...(base.traitModifiers?.(ctx) ?? []),
      ...(talentAspd > 0 ? [traitMod('aspd', talentAspd, 'talent:utage')] : []),
      ...(s2Buff(ctx.at) ? [traitMod('atkPct', s2AtkPct, 'skill:utage.s2')] : []),
    ],
    fire(ctx: BattleActions, active: boolean) {
      if (cfg.index !== 2) {
        base.fire(ctx, active);
        return;
      }
      const primary = ctx.targets[0];
      if (primary === undefined) return;
      if (s2Buff(ctx.time)) {
        strike(ctx, primary, 'arts', 1, 'skill', false, 0, 'utage.s2');
      } else {
        strike(ctx, primary, 'physical', 1, 'attack', false, 0, 'attack.normal');
      }
    },
    warnings: () => [
      ...(base.warnings?.() ?? []),
      cfg.index === 1
        ? 'S1「分神」停止攻击、防御提升、每秒回血：不产生伤害（DPS=0）'
        : `S2「落地斩·破门」按部署满血、立即流失 50% 生命（生命比例 0.5）计算天赋坚忍攻速 +${talentAspd.toFixed(2)}；实际掉血更多时攻速更高`,
      '天赋「认真模式」只在 S2 的固定 0.5 生命比例下建模；无受击/生命事件时其它技能按满血（0 加成）处理',
      cfg.stage >= 2
        ? '模组 Stg.2/3「生命 <50% 时攻击/防御 +3%/+4%」：S2 后生命比例恰为 0.5（非 <50%），不触发'
        : '模组「生命 <50% 时获得 25% 庇护」为生存效果，未建模',
      '卫戍特质「获得时【不屈】层数 +4/+8」为盟约叠层，不直接产生伤害',
    ],
  };
};
