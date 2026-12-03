import { genericKitMechanics } from './generic.ts';
import { strike } from './helpers.ts';
import type { OperatorConfig, OperatorMechanics } from './types.ts';

/**
 * 渡桥（char_4147_mitm，先锋／战术家）。
 *
 * 证据（B 级表）：
 * - S1「遥控解体」：瞬时获得部署费用，并使樱桃三号自毁，对周围四格敌人造成
 *   渡桥攻击力 `aoe_damage_scale`（3.20/3.55）的物理伤害。
 * - S2「承压功率」：15s 窗口攻击力 +45%/+60%；樱桃三号停止攻击、阻挡/防御提升。
 * - `battle_equip_table.uniequip_002_mitm`：固定 atk；特性「攻击援军阻挡的敌人时
 *   攻击力提升至 165%」。
 * - 天赋「废品战车」：召唤樱桃三号，被击败后 15~20s 自动刷新。
 *
 * 樱桃三号是独立单位（有自己的 atk/攻击间隔），引擎没有召唤物通道；其持续输出、
 * 刷新时序以及「攻击援军阻挡的敌人 165%」都不在本模型内，写入 warning。
 * S2 的「停止攻击」只作用于樱桃三号，渡桥本人仍按 +atk 窗口正常攻击。
 */
export const mitm = (cfg: OperatorConfig): OperatorMechanics => {
  const base = genericKitMechanics(cfg);
  const { index, effects: e } = cfg;
  const aoeScale = e.aoe_damage_scale ?? 0;

  return {
    ...base,
    ...(index === 1 ? { canCast: true, instant: true } : {}),
    canAttack: (active) => (index === 2 && active ? true : base.canAttack(active)),
    start(ctx) {
      base.start?.(ctx);
      if (index !== 1 || aoeScale <= 0) return;
      const target = ctx.targets[0];
      if (target === undefined) return;
      strike(ctx, target, 'physical', aoeScale, 'skill', false, 0, 'mitm.s1');
    },
    warnings: () => [
      ...(base.warnings?.() ?? []),
      '召唤物「樱桃三号」的独立攻击面板、攻击间隔与被击败后刷新时序未建模；本模型只计渡桥自身普攻与技能伤害',
      index === 2
        ? 'S2 描述中的「停止攻击」只作用于樱桃三号，渡桥本人仍享受 +45%/+60% 攻击力窗口并继续普攻'
        : 'S1「遥控解体」的部署费用获取不计 DPS；自毁 AoE 按单木桩承受全额伤害结算',
      '模组特性「自身攻击援军阻挡的敌人时攻击力提升至 165%」需要敌人被樱桃三号阻挡，单木桩默认不触发，未计入',
      'S2 的樱桃三号阻挡/防御提升与部署费用回复不影响自身 DPS',
      '卫戍特质「休整期结束时使自身及前一格盟约层数 +2/+4」为盟约叠层，不直接产生伤害',
    ],
  };
};
