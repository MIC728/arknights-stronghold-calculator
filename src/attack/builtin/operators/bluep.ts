import { genericKitMechanics } from './generic.ts';
import { traitMod } from './helpers.ts';
import type { BattleActions, OperatorConfig, OperatorMechanics } from './types.ts';
import type { Modifier } from '../../../domain/modifier.ts';

/**
 * 蓝毒（char_129_bluep，狙击／速射手）。
 *
 * 证据（B 级表）：
 * - 天赋「神经毒素」：攻击使目标中毒 3.1s，每秒 `poison_damage`（E1 30 / E2 75）法术伤害。
 *   模组 Stg.2/3 把毒伤改写为 85/95（0 潜）。
 *   PRTS：`无来源法术持续伤害`，与蓝毒自身攻击/增伤无关；已中毒目标仅刷新时长、不改毒伤数值。
 *   因此毒跳必须按 `unattributed`（无来源）结算，不能触发装备/盟约/奥术等命中类效果。
 * - `battle_equip_table.uniequip_002_bluep`：固定 atk/attack_speed；
 *   隐藏天赋「范围内存在地面敌人时攻击速度 +8」；Stg.2/3 天赋覆盖毒伤。
 * - 卫戍特质：普通【伊比利亚】每 2 层攻击力 +1%，精锐每层 +1%。
 * - S1「二重射击·自动」：下次攻击额外攻击一个目标，额外目标 140%/155%。
 * - S2「毒液散射」：窗口攻击力 +20%/30%，每次攻击额外攻击 2 个目标。
 *
 * 单木桩下 S1/S2 的「额外目标」退化为单体，只保留自身主击与毒 DoT；写入 warning。
 */
export const bluep = (cfg: OperatorConfig): OperatorMechanics => {
  const base = genericKitMechanics(cfg);
  const { index, stage, talents, moduleAttributes } = cfg;
  const t = talents ?? {};
  const moduleOn = stage > 0;
  const moduleAspd = moduleAttributes?.attack_speed ?? 0;
  const hiddenAspd = moduleOn ? 8 : 0;
  const poisonDuration = t.duration ?? 3.1;
  const poisonDamage = moduleOn && stage >= 2
    ? (stage >= 3 ? 95 : 85)
    : t.poison_damage ?? 0;

  let poisonEnd = -Infinity;
  let nextPoison = Infinity;

  const applyPoison = (ctx: BattleActions) => {
    if (poisonDamage <= 0) return;
    if (ctx.time > poisonEnd) nextPoison = ctx.time + 1;
    poisonEnd = ctx.time + poisonDuration;
  };

  return {
    ...base,
    ...(index === 1 ? { attackSkill: true, canCast: true } : {}),
    traitModifiers: (ctx): readonly Modifier[] => {
      const stacks = ctx.stacks('iberiaShip');
      const perStack = ctx.state === 'golden' ? 1 : 0.5;
      return [
        ...(base.traitModifiers?.(ctx) ?? []),
        ...(moduleAspd + hiddenAspd > 0
          ? [traitMod('aspd', moduleAspd + hiddenAspd, 'module:bluep')]
          : []),
        ...(stacks > 0 ? [traitMod('atkPct', stacks * perStack, 'trait:bluep')] : []),
      ];
    },
    fire(ctx, active) {
      base.fire(ctx, active);
      applyPoison(ctx);
    },
    update(ctx) {
      if (poisonDamage <= 0) return;
      while (nextPoison <= poisonEnd + 1e-8 && ctx.time + 1e-8 >= nextPoison) {
        for (const target of ctx.targets) {
          ctx.attack(target, {
            type: 'arts', scale: 0, flat: poisonDamage, tag: 'dot', modelId: 'bluep.talent.poison',
            // 无来源持续伤害：不吃蓝毒自身增伤，也不触发装备/盟约/奥术等命中类效果。
            unattributed: true,
          });
        }
        nextPoison += 1;
      }
      if (ctx.time > poisonEnd + 1e-8) nextPoison = Infinity;
    },
    warnings: () => [
      ...(base.warnings?.() ?? []),
      `天赋「神经毒素」为无来源法术持续伤害：每 1 秒结算 ${poisonDamage} 点固定法术伤害，每次攻击仅刷新时长（不叠加、不改数值、不触发命中类效果）`,
      moduleOn
        ? 'Y 模组「范围内存在地面敌人时攻击速度 +8」按木桩为地面敌人始终生效；无地面敌人时应取消该 +8'
        : '无模组时不获得隐藏天赋的 +8 攻速',
      index === 1
        ? 'S1「二重射击·自动」的额外目标在单木桩下不存在，只结算主目标普攻与毒；额外目标 140%/155% 未计入'
        : 'S2「毒液散射」的额外 2 个目标在单木桩下不存在，只保留攻击力加成与毒 DoT',
      '卫戍特质「【伊比利亚】每叠加 1/2 层攻击力 +1%」按当前盟约层数计入 atkPct',
    ],
  };
};
