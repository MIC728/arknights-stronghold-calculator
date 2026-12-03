import { genericKitMechanics } from './generic.ts';
import { traitMod } from './helpers.ts';
import type { BattleActions, OperatorConfig, OperatorMechanics } from './types.ts';

/**
 * 灰喉（char_367_swllow，狙击／速射手，普通攻击物理）tier-1 增量建模。
 *
 * 数据来源：
 * - `character_table.char_367_swllow.talents`「顺风」：攻击速度 +6；
 *   E2 另加 15% 概率当次攻击力提升至 150%。
 * - `battle_equip_table.uniequip_002_swllow`（Y 模组）：
 *   DISPLAY 特性「范围内存在地面敌人时攻击速度 +8」；隐藏天赋部分 `attack_speed 8`；
 *   Stg.2/3 `addOrOverrideTalentDataBundle` 把「顺风」触发概率改为 18%/21%。
 * - `skill_table.skchr_swllow_1/2`：S1「飞羽」下次攻击连续射击 2 次，每次 `atk_scale`
 *   1.1/1.25 物理，可充能 1/2 次；S2「回流」`atk` +15%/20%，攻击变为 3 连射。
 *
 * 建模范围：天赋攻速 +6（Y 模组另 +8，按范围内有地面敌人）、每发「15% 攻击力 ×1.5」用
 * `expectation.critical` 按发独立结算、S1 双发（`chargeCount` 充能）、S2 三连射。
 */
export const swllow = (cfg: OperatorConfig): OperatorMechanics => {
  const base = genericKitMechanics(cfg);
  const { index, stage, moduleType, effects: e, talents } = cfg;
  const t = talents ?? {};
  const moduleOn = moduleType === 'Y' && stage > 0;
  // 天赋攻速 +6；Y 模组隐藏天赋再 +8（按「范围内有地面敌人」近似常驻）。
  const talentAspd = (t.attack_speed ?? 0) + (moduleOn ? 8 : 0);
  // 天赋触发概率：Stg.2/3 改写为 18%/21%，其余用天赋本值（E1 为 0）。
  const talentProb = moduleOn && stage >= 2 ? (stage >= 3 ? 0.21 : 0.18) : t.prob ?? 0;
  // 天赋触发时的攻击力倍率（「攻击力提升至 150%」）。
  const talentScale = t.atk_scale ?? 1.5;

  const shot = (ctx: BattleActions, target: number, scale: number, tag: 'attack' | 'skill', modelId: string) => {
    ctx.attack(target, {
      type: 'physical', scale, tag, additional: false, modelId,
      ...(talentProb > 0
        ? { expectation: { critical: { probability: talentProb, multiplier: talentScale } } }
        : {}),
    });
  };

  return {
    ...base,
    // S1「飞羽」：攻击回复的「下一击」强化，可充能 cnt 次。
    ...(index === 1 ? { attackSkill: true, canCast: true, chargeCount: e.cnt ?? 1 } : {}),
    traitModifiers: (ctx) => [
      ...(base.traitModifiers?.(ctx) ?? []),
      ...(talentAspd ? [traitMod('aspd', talentAspd, 'talent:swllow')] : []),
    ],
    fire(ctx, active) {
      const target = ctx.targets[0];
      if (target === undefined) return;
      if (index === 1 && active) {
        // 连续射击 2 次，每发独立 roll 天赋。
        const scale = e.atk_scale ?? 1;
        shot(ctx, target, scale, 'skill', 'swllow.s1');
        shot(ctx, target, scale, 'skill', 'swllow.s1');
        return;
      }
      if (index === 2 && active) {
        // 攻击变为 3 连射，每发独立 roll 天赋。
        for (let i = 0; i < 3; i += 1) shot(ctx, target, 1, 'skill', 'swllow.s2');
        return;
      }
      shot(ctx, target, 1, 'attack', 'attack.normal');
    },
    warnings: () => [
      ...(base.warnings?.() ?? []),
      '天赋「顺风」的「攻击时有概率攻击力提升至 150%」按每发命中独立用 expectation.critical 结算',
      moduleOn
        ? 'Y 模组「范围内存在地面敌人时攻击速度 +8」按木桩为地面敌人、始终生效估算；无地面敌人时该 +8 应取消'
        : '默认无 Y 模组，模板攻速只含天赋 +6',
      ...(index === 1 ? ['S1「飞羽」按「下一击双发 + 可充能 cnt 次」建模；充能上限由技能 SP 池体现'] : []),
      ...(index === 2 ? ['S2「回流」按单木桩 3 连射结算，多目标/射程分配未单独建模'] : []),
    ],
  };
};
