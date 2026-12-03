import { genericKitMechanics } from './generic.ts';
import { strike, traitMod } from './helpers.ts';
import type { BattleActions, OperatorConfig, OperatorMechanics } from './types.ts';
import type { Modifier } from '../../../domain/modifier.ts';

const EPS = 1e-8;

/**
 * 复奏（char_4031_liesel，术师／扩散术师，普攻法术）。
 *
 * 证据（B 级表）：
 * - `character_table.char_4031_liesel`：baseAttackTime 2.9，法术。
 * - 天赋「执棒素养」：攻击溅射范围内敌人 ≥3 时，本次伤害提升至 110%（E1）/120%（E2）；
 *   模组 Stg.2/3 改写为 125%/130%。单木桩（1 个敌人）不满足条件，按未触发处理。
 * - S1「合奏起拍」：攻击回复的下一击，atk_scale 1.5/1.8，可充能 1 次。
 * - S2「直到终曲」：瞬时，对范围内至多 3 个目标造成 atk_scale 1.3/1.6 法术，
 *   并在 6 秒内每秒造成 dot.atk_scale（0.15/0.3）法术伤害。
 *
 * 溅射多目标在单木桩下等同单体；DoT 用独立 modelId 分账。
 */
export const liesel = (cfg: OperatorConfig): OperatorMechanics => {
  const base = genericKitMechanics(cfg);
  const e = cfg.effects;
  const t = cfg.talents ?? {};
  const talentScale = cfg.stage >= 2 ? (cfg.stage >= 3 ? 1.3 : 1.25) : t.damage_scale ?? 0;
  const minTargets = t.min_target_cnt ?? 3;
  const dotScale = e['liesel_s_2[dot].atk_scale'] ?? 0;
  const dotDuration = e['liesel_s_2[dot].duration'] ?? 6;
  const s2Targets = Math.max(1, Math.round(e.max_target_cnt ?? 3));
  /** 目标 → 下一跳 / 结束时刻。 */
  const dots = new Map<number, { next: number; end: number }>();

  return {
    ...base,
    ...(cfg.index === 1 ? { attackSkill: true, chargeCount: 1 } : {}),
    ...(cfg.index === 2 ? { instant: true, canCast: true } : {}),
    traitModifiers: (ctx): readonly Modifier[] => {
      const enemies = ctx.enemyCount ?? 1;
      return [
        ...(base.traitModifiers?.(ctx) ?? []),
        ...(talentScale > 0 && enemies >= minTargets
          ? [traitMod('damageMult', talentScale, 'talent:liesel')]
          : []),
      ];
    },
    start(ctx: BattleActions) {
      if (cfg.index !== 2) return;
      for (const target of ctx.targets.slice(0, s2Targets)) {
        strike(ctx, target, 'arts', e.atk_scale ?? 1, 'skill', false, 0, 'liesel.s2');
        if (dotScale <= 0) continue;
        const end = ctx.time + dotDuration;
        const previous = dots.get(target);
        const next = previous && previous.next <= end + EPS ? previous.next : ctx.time + 1;
        dots.set(target, { next, end: Math.max(end, previous?.end ?? 0) });
      }
    },
    update(ctx: BattleActions) {
      for (const [target, dot] of dots) {
        if (ctx.time + EPS >= dot.next && dot.next <= dot.end + EPS) {
          dot.next += 1;
          strike(ctx, target, 'arts', dotScale, 'dot', false, 0, 'liesel.s2.dot');
        }
        if (ctx.time > dot.end + EPS) dots.delete(target);
      }
    },
    fire(ctx: BattleActions, active: boolean) {
      if (cfg.index === 1) {
        const primary = ctx.targets[0];
        if (primary === undefined) return;
        if (active) strike(ctx, primary, 'arts', e.atk_scale ?? 1, 'skill', false, 0, 'liesel.s1');
        else strike(ctx, primary, 'arts', 1, 'attack', false, 0, 'attack.normal');
        return;
      }
      base.fire(ctx, active);
    },
    warnings: () => [
      ...(base.warnings?.() ?? []),
      `天赋「执棒素养」需要溅射范围 ≥${minTargets} 个敌人（伤害 ×${talentScale}）；单木桩下不触发，按 1 个敌人近似敌人数量`,
      cfg.index === 1
        ? 'S1「合奏起拍」的溅射范围扩大与多目标在单木桩下等同单体'
        : 'S2「直到终曲」对至多 3 个目标结算，单木桩下只命中 1 个；DoT 每秒结算一次、持续 6 秒',
      '卫戍特质「首次主动刷新时使【叙拉古】【莱塔尼亚】层数 +2/+4」为盟约叠层，不直接产生伤害',
    ],
  };
};
