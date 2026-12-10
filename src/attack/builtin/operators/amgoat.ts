import type { OperatorConfig, OperatorMechanics } from './types.ts';
import { mod, strike, traitMod } from './helpers.ts';

/** 艾雅法拉：X 模组追加 10 点法穿；炎息/乱火由 battle 的模块分支处理。 */
export function eyjafjalla({ index, effects: e, moduleType, stage, talents, golden }: OperatorConfig): OperatorMechanics {
  const penetration = moduleType === 'X' ? 10 : 0;
  const auraStage = moduleType === 'X' ? stage : 0;
  // 天赋「炎息」的潜能 5 会把 14% 提升到 16%；基础值必须读 talents。
  const talentAura = (talents?.atk ?? 0.14) * 100;
  const spMin = talents?.sp_min ?? 7;
  const spMax = talents?.sp_max ?? 16;
  // 0 潜保留原来的 11 SP 口径；只有潜能真正改写乱火时才使用新的上下限平均值。
  const baseInitialSp = spMin > 7 || spMax > 16 ? (spMin + spMax) / 2 : (7 + 15) / 2;
  const upgradedY = moduleType === 'Y' && stage >= 2;
  return {
    initialSp: baseInitialSp,
    ...(upgradedY ? { initialSpOverride: ({ eliteTarget }) => (eliteTarget ? 15 : baseInitialSp) } : {}),
    ...(upgradedY && stage === 3 ? {
      initialModifiers: ({ eliteTarget }) => [{
        ...mod('aspd', eliteTarget ? 15 : (6 + 15) / 2),
        src: 'module:amgoat',
      }],
    } : {}),
    ...(moduleType === 'Y' ? {
      spOnAttack: (ctx, ticket) => (!ticket && ctx.eliteTarget ? 1 : 0),
    } : {}),
    ...(index === 2 ? { chargeCount: 2, attackSkill: true } : {}),
    activeModifiers: (casts) => index === 1 ? [
      mod('aspd', e['amgoat_s_1[a].attack_speed']!),
      mod('atkPct', casts >= 2 ? e['amgoat_s_1[b].atk']! * 100 : 0),
    ] : index === 3 ? [mod('atkPct', e.atk! * 100), mod('intervalAdd', e.base_attack_time!)] : [],
    auraModifiers: ({ profession }) => profession === 'CASTER'
      ? [{ ...mod('atkPct', auraStage >= 2 ? 10 + auraStage * 4 : talentAura), src: 'talent:炎息', group: 'talent:炎息' }]
      : [],
    traitModifiers: ({ state, stacks }) => {
      const step = state === 'golden' ? 1 : 2;
      const layers = Math.floor((stacks('lethaniaShip') + stacks('arcaneShip')) / step);
      return layers ? [traitMod('atkPct', layers, 'trait:amgoat')] : [];
    },
    spRecoveryPerSecond: (ctx) => {
      const step = golden ? 1 : 2;
      const stacks = ctx.covenantStacks;
      return stacks ? 0.02 * Math.floor((stacks('arcaneShip') + stacks('lethaniaShip')) / step) : 0;
    },
    canAttack: () => true,
    fire(ctx, active) {
      const primary = ctx.targets[0];
      if (primary === undefined) return;
      if (active && index === 2) {
        ctx.debuff(primary, 'resShred', -100 * e.magic_resistance!, e.duration!, 'skill:amgoat.s2');
        for (const target of ctx.splash(primary, 1.5)) {
          strike(ctx, target, 'arts', e.atk_scale!, 'skill', false, penetration);
          if (target !== primary) ctx.debuff(target, 'resShred', -100 * e.magic_resistance!, e.duration!, 'skill:amgoat.s2');
        }
        strike(ctx, primary, 'arts', e.atk_scale_2!, 'skill', false, penetration);
      } else if (active && index === 3) {
        const weight = Math.min(1, e['attack@max_target']! / ctx.targets.length);
        for (const target of ctx.targets) ctx.attack(target, {
          type: 'arts', scale: 1, tag: 'skill', pen: penetration, expectation: { weight },
        });
      } else {
        strike(ctx, primary, 'arts', 1, active ? 'skill' : 'attack', false, penetration);
      }
    },
  };
}
