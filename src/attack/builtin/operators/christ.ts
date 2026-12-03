import { genericKitMechanics } from './generic.ts';
import type { OperatorConfig, OperatorMechanics } from './types.ts';

/**
 * Miss.Christine（char_4198_christ，术师／本源术师）。
 *
 * 证据（B 级表）：
 * - S1「自由用餐礼仪」：25s 窗口攻击力 +15%/+20%，同时攻击 2 名敌人，
 *   攻击附带造成法术伤害 15% 的神经损伤（元素累积）。
 * - S2「狂饮之宴」：停止攻击，释放感知灵体 20s，每秒对周围所有敌人造成攻击力
 *   `atk_scale`（0.75/0.85）的法术伤害；对神经损伤爆发期间目标额外造成
 *   `atk_scale_ep`（0.60/0.75）元素伤害。
 * - 天赋「诱人美馔」：攻击范围内敌人触发麻痹时立即受到攻击力 80%/120% 元素伤害。
 * - 模组：对元素爆发期间敌人伤害提升至 110%；Stg.2/3 攻击麻痹目标攻击力 110%/120%。
 *
 * 引擎只有侵蚀/凋亡两种元素累积，没有「神经损伤/麻痹」通道；因此 S1/S2 的神经损伤、
 * 天赋麻痹元素伤害与模组对元素爆发/麻痹的加成都无法在本引擎内触发，显式写入 warning。
 * 本模型只计 S1 的窗口攻击与 S2 的每秒法术伤害。
 */
export const christ = (cfg: OperatorConfig): OperatorMechanics => {
  const base = genericKitMechanics(cfg);
  const { index, stage, effects: e } = cfg;
  const tickInterval = e.interval ?? 1;
  const tickScale = e.atk_scale ?? 0;
  const spiritDuration = e.projectile_delay_time ?? 0;
  let nextTick = Infinity;
  let spiritEnd = Infinity;

  return {
    ...base,
    start(ctx) {
      base.start?.(ctx);
      if (index !== 2 || spiritDuration <= 0) {
        nextTick = Infinity;
        spiritEnd = Infinity;
        return;
      }
      nextTick = ctx.time + tickInterval;
      spiritEnd = ctx.time + spiritDuration;
    },
    update(ctx) {
      if (index !== 2) return;
      while (nextTick <= spiritEnd + 1e-8 && ctx.time + 1e-8 >= nextTick) {
        for (const target of ctx.targets) {
          ctx.attack(target, { type: 'arts', scale: tickScale, tag: 'dot', modelId: 'christ.s2' });
        }
        nextTick += tickInterval;
      }
      if (ctx.time > spiritEnd + 1e-8) nextTick = Infinity;
    },
    warnings: () => [
      ...(base.warnings?.() ?? []),
      '引擎没有「神经损伤/麻痹」元素通道：S1 的神经损伤累积、S2 对神经损伤爆发目标的额外元素伤害均未建模',
      '天赋「诱人美馔」的麻痹触发元素伤害未建模（需要麻痹状态，单木桩默认不触发）',
      index === 2
        ? 'S2「狂饮之宴」只结算每秒法术伤害；额外元素伤害在单木桩无神经损伤爆发时按 0 处理'
        : 'S1「自由用餐礼仪」同时攻击 2 名敌人在单木桩下等同单体；神经损伤附伤未建模',
      stage > 0
        ? 'X 模组「对元素爆发期间敌人伤害提升至 110%」与「攻击麻痹目标攻击力提升至 110%/120%」未建模（依赖元素爆发/麻痹状态）'
        : '无模组时不启用对元素爆发/麻痹目标的加成',
      '卫戍特质「休整期结束时【维多利亚】【奥术】层数 +3/+6」为盟约叠层，不直接产生伤害',
    ],
  };
};
