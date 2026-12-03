import { genericKitMechanics } from './generic.ts';
import { strike, traitMod } from './helpers.ts';
import type { BattleActions, OperatorConfig, OperatorMechanics } from './types.ts';
import type { Modifier } from '../../../domain/modifier.ts';

/**
 * 折光（char_499_kaitou，术师／本源术师，普攻法术）。
 *
 * 证据（B 级表）：
 * - `character_table.char_499_kaitou`：baseAttackTime 1.6，法术。
 * - 天赋「预先告知」：攻击范围内存在处于凋亡损伤爆发期间的敌人时攻击力 +10%（E1）/+18%（E2）；
 *   模组 Stg.2/3 改写为 +21%/+23%。
 * - `battle_equip_table.uniequip_002_kaitou`：特性「对处于元素爆发期间的敌人伤害提升至 110%」。
 * - S1「镭射穿凿」：20 秒窗口，攻击力 +60%/+80%；攻击附带 `attack@ep_damage_ratio`（10%）
 *   的凋亡损伤，若目标处于凋亡爆发则额外造成攻击力 30%/40% 元素伤害。
 * - S2「热处理变色」：窗口，攻速 +55/+75，额外攻击 1 个目标；
 *   对处于凋亡爆发期间的目标额外造成攻击力 50%/60% 元素伤害。
 *
 * 凋亡爆发需要累积到阈值，单木桩下由 S1 自身累积触发；天赋/模组增伤按目标爆发状态条件结算。
 */
export const kaitou = (cfg: OperatorConfig): OperatorMechanics => {
  const base = genericKitMechanics(cfg);
  const e = cfg.effects;
  const t = cfg.talents ?? {};
  const talentAtk = cfg.stage >= 2 ? (cfg.stage >= 3 ? 0.23 : 0.21) : t.atk ?? 0;
  const moduleDamage = cfg.stage > 0 ? 1.1 : 0;
  const epRatio = e['attack@ep_damage_ratio'] ?? 0;
  const extraScale = e['attack@extra_ep_damage_scale'] ?? 0;
  const s2Targets = 2;

  return {
    ...base,
    traitModifiers: (ctx): readonly Modifier[] => [
      ...(base.traitModifiers?.(ctx) ?? []),
      ...(talentAtk > 0 && ctx.targetBursting
        ? [traitMod('atkPct', talentAtk * 100, 'talent:kaitou')]
        : []),
      ...(moduleDamage > 0 && ctx.targetBursting
        ? [traitMod('damageMultIndependent', moduleDamage, 'module:kaitou')]
        : []),
    ],
    fire(ctx: BattleActions, active: boolean) {
      if (!active) {
        base.fire(ctx, active);
        return;
      }
      const targets = cfg.index === 2 ? ctx.targets.slice(0, s2Targets) : ctx.targets.slice(0, 1);
      const tagPrefix = cfg.index === 2 ? 'kaitou.s2' : 'kaitou.s1';
      for (const target of targets) {
        const amount = strike(ctx, target, 'arts', 1, 'skill', false, 0, tagPrefix);
        if (epRatio > 0) ctx.element(target, 'necrosis', amount * epRatio);
        if (extraScale > 0 && ctx.bursting(target, 'necrosis')) {
          strike(ctx, target, 'element', extraScale, 'proc', false, 0, `${tagPrefix}.element`);
        }
      }
    },
    warnings: () => [
      ...(base.warnings?.() ?? []),
      `天赋「预先告知」按目标处于凋亡爆发时攻击力 +${(talentAtk * 100).toFixed(0)}% 结算`,
      moduleDamage > 0
        ? '模组「对处于元素爆发期间的敌人伤害提升至 110%」已按目标爆发状态计入'
        : '未装模组，不启用「对元素爆发敌人增伤 10%」',
      cfg.index === 1
        ? 'S1「镭射穿凿」凋亡损伤按本次命中伤害的 10% 累积；爆发后额外元素伤害按目标状态结算'
        : 'S2「热处理变色」额外攻击 1 个目标在单木桩下等同单体；额外元素伤害按目标凋亡爆发状态结算',
      '卫戍特质「休整期结束时使【莱塔尼亚】层数 +4/+8」为盟约叠层，不直接产生伤害',
    ],
  };
};
