import { genericKitMechanics } from './generic.ts';
import { egirDeploymentBuff } from './egir.ts';
import type { BattleActions, OperatorConfig, OperatorMechanics } from './types.ts';

/**
 * 深巡（char_4137_udflow，重装／要塞，baseAttackTime 1.2s，普攻物理，block 3）。
 *
 * 证据（character_table / skill_table）：
 * - 天赋「细胞活性抑制剂」：攻击使目标 3 秒内每秒受 80 点法术伤害（`duration 3 / interval 1 / damage 80`；
 *   对「海怪」翻倍为 160，本次按普通 80，海怪加倍忽略并 warning）。
 *   → 每次普攻（`fire`）给目标挂/刷新 DoT，`update` 每整秒结算 `flat:80` 法术伤害，持续 3s。
 * - S1「侵袭破坏应对」：30 秒窗口，攻击力 +39%（R7），防御 +39%（忽略）；kit `window.atkPct=39` 由 generic 处理。
 * - S2「行动能力剥夺」：15 秒窗口，攻击力 +40%、攻速 +30（kit `window` 已处理）；
 *   **攻击变为穿透最多 3 个目标** → 覆盖 `fire`，active 且 index===2 时对 `ctx.targets.slice(0,3)` 逐个结算，
 *   modelId `udflow.s2`；停顿为控制效果，忽略。
 * - X 模组 `uniequip_002_udflow`：固定 `atk+38 / def+30`（frame 自动加，勿重复）。
 *
 * DoT 刷新语义参考 aosta：刷新只延长持续，刷新期间不重置跳点；过期用 `time > end + 1e-8`。
 */
export const udflow = (cfg: OperatorConfig): OperatorMechanics => {
  const base = genericKitMechanics(cfg);
  const { index } = cfg;

  // 天赋固定数值（kit `effects` 为空，硬编码自 character_table.talents：damage 80 / duration 3）。
  const TALENT_FLAT = 80;
  const TALENT_DURATION = 3;
  const S2_MAX_TARGETS = 3;

  const dots = new Map<number, { end: number; next: number }>();

  const applyDot = (ctx: BattleActions, target: number | undefined) => {
    if (target === undefined) return;
    const dot = dots.get(target);
    if (dot && ctx.time <= dot.end + 1e-8) dot.end = ctx.time + TALENT_DURATION;
    else dots.set(target, { end: ctx.time + TALENT_DURATION, next: ctx.time + 1 });
  };

  return {
    ...base,
    battleStart: ctx => egirDeploymentBuff(ctx, cfg.golden, 'aspd'),
    fire(ctx: BattleActions, active: boolean) {
      if (active && index === 2) {
        // S2：穿透最多 3 个目标。
        for (const target of ctx.targets.slice(0, S2_MAX_TARGETS)) {
          ctx.attack(target, { type: 'physical', scale: 1, tag: 'skill', modelId: 'udflow.s2' });
          applyDot(ctx, target);
        }
        return;
      }
      base.fire(ctx, active);
      // 每次普攻对主目标挂/刷新天赋 DoT。
      applyDot(ctx, ctx.targets[0]);
    },
    update(ctx: BattleActions) {
      for (const [target, dot] of dots) {
        while (dot.next <= dot.end + 1e-8 && ctx.time + 1e-8 >= dot.next) {
          ctx.attack(target, { type: 'arts', scale: 0, flat: TALENT_FLAT, tag: 'dot', modelId: 'udflow.talent.dot' });
          dot.next += 1;
        }
        if (ctx.time > dot.end + 1e-8) dots.delete(target);
      }
    },
    warnings: () => [
      ...(base.warnings?.() ?? []),
      `天赋「细胞活性抑制剂」：攻击使目标 3 秒内每秒受 ${TALENT_FLAT} 点法术伤害，按攻击刷新；刷新不重置跳点`,
      '天赋对「海怪」伤害翻倍（160）未建模，统一按普通 80 结算',
      index === 1
        ? 'S1「侵袭破坏应对」为攻击力窗口（R7 +39%），防御加成忽略'
        : index === 2
          ? 'S2「行动能力剥夺」攻击力 +40%、攻速 +30 由窗口处理；穿透最多 3 个目标已建模，停顿为控制效果忽略'
          : '',
      'X 模组固定 atk/def 由框架自动追加',
    ].filter(Boolean),
  };
};
