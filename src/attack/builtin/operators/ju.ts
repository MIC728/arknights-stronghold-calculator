import { genericKitMechanics } from './generic.ts';
import { strike } from './helpers.ts';
import { ALWAYS } from '../../../domain/target.ts';
import type { BattleActions, OperatorConfig, OperatorMechanics } from './types.ts';

/**
 * 矩（char_4221_ju，狙击／攻城手，普攻物理）。
 *
 * 证据（B 级表）：
 * - `character_table.char_4221_ju`：baseAttackTime 2.4，物理。
 * - 天赋「墨守」：造成致命伤害时敌人保留 1 点生命并进入重伤（击杀者回技）；
 *   矩不攻击重伤单位。单木桩血量远高于战斗时长内的累计伤害，不触发，写 warning。
 * - `battle_equip_table.uniequip_002_ju`：
 *   特性「攻击重量 ≥3 的敌人时攻击力提升至 115%」（木桩无重量数据，无法判定，warning）；
 *   Stg.2/3 额外天赋「对生命值低于一半的敌人造成伤害 +8%/+12%」。
 * - S1「良弓难张」：攻击回复的下一击，atk_scale 2.1/2.25，可充能 2 次；
 *   不会选择生命值高于一半的敌人作为目标（单木桩满血时不满足，warning）。
 * - S2「良翼难乘」：30 秒窗口，攻击力 +62%/75%，额外攻击 1 个目标；
 *   技能期间对生命值低于一半的敌人一次性造成 atk_scale_s2_extra 额外物理伤害（HP 条件，warning）。
 */
export const ju = (cfg: OperatorConfig): OperatorMechanics => {
  const base = genericKitMechanics(cfg);
  const e = cfg.effects;
  const moduleHpScale = cfg.stage >= 2 ? (cfg.stage >= 3 ? 1.12 : 1.08) : 0;
  const s2Targets = Math.max(1, Math.round(e['attack@max_target_s2'] ?? 1));

  return {
    ...base,
    ...(cfg.index === 1 ? { attackSkill: true, chargeCount: 2 } : {}),
    targetModifiers: ({ hpRatio }) => moduleHpScale > 0 && hpRatio < 0.5
      ? [{
          k: 'damageScale', v: moduleHpScale, name: 'ju.mohist', src: 'talent:ju',
          uptime: ALWAYS,
        }]
      : [],
    fire(ctx: BattleActions, active: boolean) {
      if (cfg.index === 1) {
        const primary = ctx.targets[0];
        if (primary === undefined) return;
        if (active) strike(ctx, primary, 'physical', e.atk_scale_s1 ?? 1, 'skill', false, 0, 'ju.s1');
        else strike(ctx, primary, 'physical', 1, 'attack', false, 0, 'attack.normal');
        return;
      }
      if (cfg.index === 2 && active) {
        for (const target of ctx.targets.slice(0, s2Targets)) {
          strike(ctx, target, 'physical', 1, 'skill', false, 0, 'ju.s2');
        }
        return;
      }
      base.fire(ctx, active);
    },
    warnings: () => [
      ...(base.warnings?.() ?? []),
      '天赋「墨守」的致命伤害保留 1 点生命 / 重伤 / 不攻击重伤单位：单木桩血量充足时不触发，未建模',
      '模组「攻击重量 ≥3 的敌人时攻击力提升至 115%」缺少木桩重量数据，未计入',
      moduleHpScale > 0
        ? `Stg.2/3 天赋「对生命值 <50% 的敌人伤害 +${(moduleHpScale - 1) * 100}%」以目标伤害倍率近似（全局生效）`
        : '未达 Stg.2，不启用「对生命值 <50% 的敌人增伤」',
      cfg.index === 1
        ? 'S1「良弓难张」不会选择生命值高于一半的目标；满血木桩下该限制未建模（按可命中结算）'
        : 'S2「良翼难乘」对生命值 <50% 敌人的一次性额外物理伤害（HP 条件）未建模；额外攻击目标在单木桩下等同单体',
      '卫戍特质「获得【炎】层数」为盟约叠层，不直接产生伤害',
    ],
  };
};
