import type { BattleActions, OperatorConfig, OperatorMechanics, ParamSpec } from './types.ts';

/** S2「不稳定血浆」目标：队伍成员下拉；默认自动选择首个范围内队友。 */
export const BLDSK_PARAMS: readonly ParamSpec[] = [{
  key: 's2Target',
  label: 'S2 不稳定血浆目标',
  kind: 'member',
  default: 'self',
  skillIndex: 2,
  note: '指定吃 15 秒加攻的队友；默认「自身」表示自动选首个范围内队友（无队友时只给自己）',
}];

/**
 * 华法琳（char_171_bldsk，医疗／医师，5★）。
 *
 * - S1「紧急包扎」：纯治疗技能，不产生输出或团队攻击增益。
 * - S2「不稳定血浆」（`skchr_bldsk_2`）：瞬发（duration=-1），使自身与攻击范围内一名随机友方
 *   获得 15 秒攻击力提升（R4 +45% / R7 +60%，ATK MULTIPLIER → `atkPct`）并每秒流失 3% 最大生命。
 *   通过 `s2Target` 参数可指定队友槽位；未指定或为 `'self'` 时自动选择首个范围内队友。
 * - 天赋「血液样本回收」：范围内敌人被击倒时回复自身与一名随机范围内友方 2 点技力
 *   （X 模组 Stg.2/3 击倒精英或领袖额外 +1/+2）。
 */
export function bldsk({ index, stage, moduleType, effects: e, golden, slotId, paramChoices }: OperatorConfig): OperatorMechanics {
  const atkPct = e.atk ? e.atk * 100 : (golden === false ? 45 : 60);
  const buffDuration = e.duration && e.duration > 0 ? e.duration : 15;
  const selectedSlot = paramChoices?.s2Target;
  const xEliteBonus = moduleType === 'X' && stage >= 2 ? (stage >= 3 ? 2 : 1) : 0;

  return {
    canCast: index === 2,
    instant: index === 2,
    ...(index === 2 ? { params: BLDSK_PARAMS } : {}),
    canAttack: () => false,
    attacksInMode: () => false,
    start(ctx: BattleActions) {
      if (index !== 2 || !ctx.team) return;
      ctx.team.buff(ctx.team.self, 'atkPct', atkPct, buffDuration, 'skill:bldsk.s2');
      let allySlot: string | undefined;
      if (selectedSlot && selectedSlot !== 'self' && selectedSlot !== slotId && selectedSlot !== ctx.team.self) {
        allySlot = selectedSlot;
      } else {
        const others = ctx.team.members().filter((u) => u.slotId !== ctx.team!.self);
        allySlot = (others.find((u) => u.inRange) ?? others[0])?.slotId;
      }
      if (allySlot) {
        ctx.team.buff(allySlot, 'atkPct', atkPct, buffDuration, 'skill:bldsk.s2');
      }
    },
    onEnemyDefeated(ctx: BattleActions) {
      ctx.recover(2 + (ctx.eliteTarget ? xEliteBonus : 0));
    },
    fire() {},
    warnings: () => [
      '华法琳 S2「不稳定血浆」每秒流失 3% 最大生命不计入生存结算；卫戍特质「身前一格开技叠层」按开战层数填写。',
      '天赋「血液样本回收」击倒回技当前仅计入自身，不随机分摊给队友。',
    ],
  };
}
