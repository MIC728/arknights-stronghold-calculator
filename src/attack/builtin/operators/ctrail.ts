import { genericKitMechanics } from './generic.ts';
import { strike, traitMod } from './helpers.ts';
import type { BattleActions, OperatorConfig, OperatorMechanics } from './types.ts';
import type { Modifier } from '../../../domain/modifier.ts';

/**
 * 云迹（char_4165_ctrail，特种／巡空者，普攻物理）。
 *
 * 证据（B 级表）：
 * - `character_table.char_4165_ctrail`：baseAttackTime 1.5，物理。
 * - 天赋「低空乱流」：在地面时防御 +5%/+10%；起飞后攻击敌人时攻击力提升至 105%/110%。
 *   单木桩按「技能窗口内处于起飞状态」处理。
 * - S1「紧急升空」（PASSIVE）：部署后立刻起飞、攻击力 +45%/+60%、物理闪避 50%/60%，
 *   持续 duration（30/35 秒）。被动无技能窗口，用时间窗注入 atkPct。
 * - S2「掠空飞翎」：30 秒窗口，攻击力 +45%/+60%，同时攻击至多 3 个敌人
 *   （其中可额外攻击 1 个飞行敌人），附加停顿。单木桩下多目标等同单体。
 *
 * 闪避、停顿为非 DPS 效果。
 */
export const ctrail = (cfg: OperatorConfig): OperatorMechanics => {
  const base = genericKitMechanics(cfg);
  const e = cfg.effects;
  const t = cfg.talents ?? {};
  const talentScale = t.atk_scale ?? 1;
  const s1Duration = e.duration ?? 0;
  const s1AtkPct = (e.atk ?? 0) * 100;
  const s1Active = (at: number) => cfg.index === 1 && at + 1e-8 < s1Duration;
  const maxTarget = Math.max(1, Math.round(e['attack@max_target'] ?? 1));

  return {
    ...base,
    traitModifiers: (ctx): readonly Modifier[] => [
      ...(base.traitModifiers?.(ctx) ?? []),
      ...(s1Active(ctx.at) ? [traitMod('atkPct', s1AtkPct, 'skill:ctrail.s1')] : []),
    ],
    fire(ctx: BattleActions, active: boolean) {
      const flying = active || s1Active(ctx.time);
      const scale = flying ? talentScale : 1;
      if (cfg.index === 2 && active) {
        for (const target of ctx.targets.slice(0, maxTarget)) {
          strike(ctx, target, 'physical', scale, 'skill', false, 0, 'ctrail.s2');
        }
        return;
      }
      const primary = ctx.targets[0];
      if (primary === undefined) return;
      if (cfg.index === 1 && flying) {
        strike(ctx, primary, 'physical', scale, 'skill', false, 0, 'ctrail.s1');
        return;
      }
      base.fire(ctx, flying);
    },
    warnings: () => [
      ...(base.warnings?.() ?? []),
      `天赋「低空乱流」起飞后攻击力提升至 ${(talentScale * 100).toFixed(0)}% 已按技能/被动窗口计入；地面防御加成为非 DPS`,
      cfg.index === 1
        ? `S1「紧急升空」为被动：部署后 ${s1Duration}s 内攻击力 +${s1AtkPct.toFixed(0)}%，物理闪避为非 DPS，未建模`
        : 'S2「掠空飞翎」多目标（至多 3 个）在单木桩下等同单体；停顿为控制效果',
      '技能结束后按落地处理，天赋增伤仅在起飞期间生效',
      '卫戍特质「每次开启技能使自身盟约层数 +3/+6」为盟约叠层，不直接产生伤害',
    ],
  };
};
