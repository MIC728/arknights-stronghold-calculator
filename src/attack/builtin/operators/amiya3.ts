import { mod, strike, traitMod } from './helpers.ts';
import type { BattleActions, OperatorConfig, OperatorMechanics } from './types.ts';

/** 医疗阿米娅：咒愈攻击、诚挚期许、哀恸共情和慈悲愿景。 */
export function amiya3({ index, stage, moduleType, effects, talents = {} }: OperatorConfig): OperatorMechanics {
  const s1 = index === 1;
  const s2 = index === 2;
  const moduleStage = moduleType === 'X' ? stage : 0;
  const healRatio = moduleStage > 0 ? 0.6 : 0.5;
  const talentHp = moduleStage >= 2 ? (moduleStage === 3 ? 0.10 : 0.09) : talents.max_hp ?? 0;
  const talentRegen = moduleStage >= 2 ? (moduleStage === 3 ? 0.035 : 0.03) :
    talents.hp_recovery_per_sec_by_max_hp_ratio ?? 0;
  const castLimit = s2 ? effects.skill_max_trigger_time ?? 1 : Infinity;
  let casts = 0;
  let attackStacks = 0;

  const healFromDamage = (ctx: BattleActions, damage: number) => {
    if (damage > 0) ctx.heal(damage * healRatio);
  };

  return {
    get canCast() { return casts < castLimit; },
    canAttack: () => true,
    frontCovenantStackBonus: talents.extra_cnt,
    auraModifiers: () => talentHp > 0
      ? [{ ...traitMod('hpPct', talentHp * 100, 'talent:amiya3'), group: 'talent:amiya3' }]
      : [],
    auraRegeneration: talentRegen > 0 ? { ratio: talentRegen, group: 'talent:amiya3' } : undefined,
    activeModifiers: () => s1 ? [mod('aspd', effects.attack_speed ?? 0)] :
      s2 && attackStacks > 0 ? [mod('atkPct', 100 * (effects.atk ?? 0) * attackStacks)] : [],
    afterCast: s2 ? (ctx) => {
      casts++;
      // atk_holder 先按 S2Attack 的选中目标挂 ATK/MULTIPLIER，再结算范围法伤。
      attackStacks = Math.min(ctx.targets.length, effects.max_stack_cnt ?? 5);
      for (const target of ctx.targets) {
        const dealt = ctx.attack(target, { type: 'arts', scale: effects.atk_scale ?? 1,
          tag: 'skill', modelId: 'amiya3.s2.opener', primaryAttack: true });
        healFromDamage(ctx, dealt);
      }
    } : undefined,
    fire: (ctx, active) => {
      const trueDamage = active && s2;
      if (active && s1 && ctx.targets.length) {
        const heal = ctx.atk(ctx.targets[0]!) * (effects.heal_scale ?? 0);
        const allies = ctx.team?.members().filter(({ inRange }) => inRange).length ?? 1;
        for (let i = 0; i < allies; i++) ctx.heal(heal);
      }
      const id = trueDamage ? 'amiya3.s2.attack' : active && s1 ? 'amiya3.s1.attack' : 'amiya3.attack';
      for (const target of ctx.targets.slice(0, trueDamage ? 2 : 1)) {
        healFromDamage(ctx, strike(ctx, target, trueDamage ? 'true' : 'arts', 1,
          active ? 'skill' : 'attack', false, 0, id));
      }
    },
    warnings: () => [
      '医疗阿米娅的治疗按技能与直接攻击统计理论量。满血溢出、禁疗、精确选人与装备或盟约附伤的治疗触发未纳入。',
      ...(s2 ? [
        '慈悲愿景首击按施法帧结算，未模拟开场动画的命中延迟。',
        '慈悲愿景的敌方攻速与移速降低未计入，木桩不模拟敌方移动与出手间隔。',
      ] : []),
    ],
  };
}
