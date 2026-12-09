import type { OperatorConfig, OperatorMechanics } from './types.ts';
import { mod, strike, traitMod } from './helpers.ts';

/**
 * 暴躁铁皮（卫戍协议原型干员）。
 *
 * 只有一个技能「大丑的愤怒」（攻击回复）：
 *   攻击间隔 -0.6s、攻击力 +160%/190%、生命上限 +60%/75%，
 *   技能期间同时攻击敌我（木桩模型只结算敌方）。
 * 天赋「酋长之威」的阻挡/攻击距离/同时攻击阻挡敌人不改变单木桩 DPS；
 * 「战斗中攻击力和生命上限 +60%/+120%」走 traitModifiers 钩子。
 */
export function acrbot({ index, effects: e }: OperatorConfig): OperatorMechanics {
  return {
    attackOnSkillEndFrame: true,
    warnings: () => [
      '暴躁铁皮的阻挡数/攻击距离与「同时攻击阻挡的所有敌人」在单木桩下等同单体普攻，未单独建模',
      '暴躁铁皮的死亡爆炸（荒蛮之心）未计入 DPS',
      ...(index === 1 ? ['暴躁铁皮 S1「同时攻击敌方与我方」只结算敌方目标'] : []),
    ],
    activeModifiers: () => index === 1 ? [
      mod('atkPct', e.atk! * 100),
      mod('intervalAdd', e.base_attack_time!),
      mod('hpPct', e.max_hp! * 100),
    ] : [],
    traitModifiers: ({ state }) => {
      // 卫戍特质是战前属性乘算：先乘基础白值并就近取整，再让技能的攻击力%
      // 作用在取整后的值上。普通 691 → 691×1.6=1106；开 S1 再 ×2.6 → 2876。
      const mult = state === 'golden' ? 2.2 : 1.6;
      return [traitMod('atkBaseMult', mult, 'trait:acrbot'), traitMod('hpBaseMult', mult, 'trait:acrbot')];
    },
    canAttack: () => true,
    fire(ctx, active) {
      const primary = ctx.targets[0];
      if (primary === undefined) return;
      strike(ctx, primary, 'physical', 1, active ? 'skill' : 'attack');
    },
  };
}
