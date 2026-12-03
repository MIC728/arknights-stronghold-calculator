import { genericKitMechanics } from './generic.ts';
import { strike } from './helpers.ts';
import type { BattleActions, OperatorConfig, OperatorMechanics } from './types.ts';

/**
 * 奥斯塔（char_346_aosta，狙击／散射手）。
 *
 * 证据（B 级表）：
 * - 天赋「尖钉」：攻击使未被阻挡的敌人流血，每秒受到奥斯塔攻击力 12%（E1）/18%（E2）
 *   的法术伤害，持续 3 秒。模组 Stg.2 改写为 23%/4s，Stg.3 为 25%/5s。
 * - S2「影钉」：攻击间隔 +0.5s、攻击力 +35%/+50%、`talent_scale = 2`
 *   → 天赋流血倍率翻倍；束缚为控制。
 * - 模组固定 atk（35/44/50）；特性改写把前方一横排攻击倍率提到 160%。
 *
 * 单木桩默认未被阻挡：流血按常驻结算；若目标被其他单位阻挡，应停止跳伤（引擎无目标阻挡查询，写 warning）。
 * 散射手「前方一横排攻击力 150%/160%」属于普攻特性，本轮不重做面板/普攻，写入 warning。
 */
export const aosta = (cfg: OperatorConfig): OperatorMechanics => {
  const base = genericKitMechanics(cfg);
  const { index, stage, effects: e, talents } = cfg;
  const t = talents ?? {};
  const baseScale = stage >= 3 ? 0.25 : stage >= 2 ? 0.23 : t.atk_scale ?? 0;
  const talentMultiplier = index === 2 ? e.talent_scale ?? 1 : 1;
  const bleedDuration = stage >= 3 ? 5 : stage >= 2 ? 4 : t.duration ?? 3;

  let bleedEnd = -Infinity;
  let nextBleed = Infinity;

  const applyBleed = (ctx: BattleActions) => {
    if (baseScale <= 0) return;
    if (ctx.time > bleedEnd) nextBleed = ctx.time + 1;
    bleedEnd = ctx.time + bleedDuration;
  };

  return {
    ...base,
    fire(ctx, active) {
      base.fire(ctx, active);
      applyBleed(ctx);
    },
    update(ctx, active) {
      if (baseScale <= 0) return;
      const scale = baseScale * (index === 2 && active ? talentMultiplier : 1);
      while (nextBleed <= bleedEnd + 1e-8 && ctx.time + 1e-8 >= nextBleed) {
        for (const target of ctx.targets) {
          strike(ctx, target, 'arts', scale, 'dot', false, 0, 'aosta.talent.spike');
        }
        nextBleed += 1;
      }
      if (ctx.time > bleedEnd + 1e-8) nextBleed = Infinity;
    },
    warnings: () => [
      ...(base.warnings?.() ?? []),
      `天赋「尖钉」按每次攻击刷新流血、每 1 秒结算攻击力 × ${baseScale.toFixed(2)} 的法术伤害（持续 ${bleedDuration}s${index === 2 ? '，S2 期间倍率翻倍' : ''}）；刷新期间不重置跳点`,
      '流血只对「未被阻挡」的敌人生效；单木桩默认未被阻挡，若被其他单位阻挡应停止跳伤',
      '散射手特性「对自己前方一横排敌人攻击力提升至 150%（模组 160%）」属于普攻特性，本轮不重做普攻，按 100% 面板结算',
      index === 2
        ? 'S2「影钉」的束缚为控制效果，未计入 DPS；攻击间隔 +0.5s 与攻击力加成已由技能窗口结算'
        : 'S1「迅捷打击」为常规攻击力/攻速窗口',
      '卫戍特质「获得两次免费刷新」为非 DPS',
    ],
  };
};
