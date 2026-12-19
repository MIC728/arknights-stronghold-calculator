import type { OperatorConfig, OperatorMechanics } from './types.ts';
import { mod, strike, traitMod } from './helpers.ts';

/**
 * 逻各斯。
 *
 * - D 模组：法术伤害附带 8% 凋亡损伤，并升级天赋概率/元素伤害。
 * - Y 模组：`emit_count=2`，一次判定选择两个随机目标；普攻命中精英/领袖回技力。
 * - 天赋额外段是客户端 `_attackType: NORMAL`，可触发奥术附伤，但自身不再递归。
 */
export function logos({ index, effects: e, stage, moduleType, talents }: OperatorConfig): OperatorMechanics {
  let previous: number | undefined;
  let repeats = 0;
  const delta = moduleType === 'D';
  const y = moduleType === 'Y' && stage >= 2;
  const probability = delta && stage >= 2 ? (stage === 3 ? 0.6 : 0.5) : 0.4;
  // 天赋额外段倍率：非 Y 直接取天赋 atk_scale；Y2/Y3 在天赋值上再 +0.03/+0.05。
  // 高潜 atk_scale=0.65 时即 0.68/0.70。
  const procScale = (talents?.atk_scale ?? 0.6) + (y ? (stage === 3 ? 0.05 : 0.03) : 0);
  return {
    activeModifiers: () => e.atk ? [mod('atkPct', e.atk * 100)] : [],
    traitModifiers: ({ state, stacks }) => {
      const layers = Math.floor((stacks('visiShip') + stacks('arcaneShip')) / 3);
      return layers ? [traitMod('aspd', layers * (state === 'golden' ? 2 : 1), 'trait:logos')] : [];
    },
    ...(index === 2 ? { fixedInterval: e['attack@cooldown']!, resetAttackOnCast: true } : {}),
    ...(moduleType === 'Y' ? {
      spOnAttack: (ctx, ticket) => (!ticket && ctx.eliteTarget ? 1 : 0),
    } : {}),
    warnings: () => ['逻各斯的「获得时【奥术】+20、【远见】+10」未计入，层数请直接按含该加成的值填写'],
    canAttack: () => true,
    start() { previous = undefined; repeats = 0; },
    update(ctx, active) {
      if (!active || index !== 1) return;
      for (const target of ctx.targets) {
        const hp = ctx.hp(target);
        if (hp >= ctx.atk(target) * e['attack@kill_atk_scale']!) continue;
        ctx.execute(target);
        const next = ctx.targets.filter((i) => i !== target && ctx.hp(i) > 0);
        for (const recipient of next) ctx.attack(recipient, {
          type: 'arts', scale: 0, flat: hp, tag: 'proc', expectation: { weight: 1 / next.length },
        });
      }
    },
    fire(ctx, active) {
      const targets = ctx.targets.slice(0, active && index === 3 ? e['attack@max_target']! : 1);
      for (const target of targets) {
        let scale = 1;
        if (active && index === 2) {
          repeats = target === previous ? Math.min(repeats + 1, e['attack@max_stack_cnt']!) : 0;
          previous = target;
          scale = e['attack@atk_scale_base']! + repeats * e['attack@atk_scale_delta']!;
        }
        ctx.debuff(target, 'resShredFlat', 10, 5, 'talent:剜魂具辞', 'keepFirst');
        ctx.debuff(target, 'artsFlatDamage', talents?.atk_addition ?? 150, 5, 'talent:剜魂具辞', 'keepFirst');
        const amount = strike(ctx, target, 'arts', scale, active ? 'skill' : 'attack');
        if (delta) ctx.element(target, 'necrosis', amount * 0.08);
        // 天赋是「一次 40% 掷骰」；Y 模组命中时额外选择两个随机目标（emit_count=2）。
        // 期望模型：每个候选目标分到 probability × emitCount / N，总期望命中仍是 0.4 或 0.8。
        const emitCount = y ? 2 : 1;
        const candidates = ctx.targets.filter((id) => ctx.hp(id) > 0);
        const weight = candidates.length ? probability * emitCount / candidates.length : 0;
        for (const extra of candidates) {
          const proc = ctx.attack(extra, {
            type: 'arts', scale: procScale, tag: 'proc',
            // 客户端 `logos_t_1` 的 AdvancedApplyDamage 是 NORMAL，不是 ADDITION；
            // 因此这一段可以触发奥术附伤，但自身不再递归触发。
            modelId: 'talent:logos.extra',
            expectation: { weight },
          });
          if (y && proc > 0 && ctx.eliteTarget) ctx.recover(weight);
          if (!delta) continue;
          ctx.element(extra, 'necrosis', proc * 0.08);
          if (stage >= 2 && ctx.bursting(extra, 'necrosis')) {
            ctx.attack(extra, { type: 'element', scale: stage === 3 ? 0.6 : 0.4,
              tag: 'proc', additional: true, expectation: { weight } });
          }
        }
      }
    },
  };
}
