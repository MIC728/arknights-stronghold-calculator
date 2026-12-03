import { genericKitMechanics } from './generic.ts';
import { strike } from './helpers.ts';
import type { BattleActions, OperatorConfig, OperatorMechanics } from './types.ts';

/**
 * 承曦格雷伊（char_1027_greyy2，狙击／投掷手），在 generic 粗模上补 DPS 机制。
 *
 * 证据（B 级表）：
 * - `character_table.trait`：`attack@append_atk_scale = 0.5`，普攻为「主击 100% + 余震 50%」。
 * - `battle_equip_table.uniequip_002_greyy2` 特性改写：
 *   `attack@append_atk_scale = 0.5`、`attack@enable_third_attack = 1`
 *   → 装备模组后为「三次物理伤害（后两次 50%）」，即主击 + 2 段余震。
 *   Stg.2/3 天赋改写追加 `damage_scale 1.10/1.15`（对停顿目标增伤）。
 * - 天赋「窃光链缚」：攻击 25%（E1）/40%（E2）概率造成 2 秒停顿（控制）。
 * - S2「晨曦信标」：投掷雷电球，每 `interval` 秒对周围敌人造成 `atk_scale`
 *   （0.95/1.10）法术伤害，持续 `projectile_delay_time`（8/10s），可充能 `ct=2`。
 *
 * 单木桩下雷电球的多目标/停顿只保留伤害节拍；模组「对停顿目标增伤」需要目标停顿状态，
 * 引擎没有可查询接口，写入 warning。
 */
export const greyy2 = (cfg: OperatorConfig): OperatorMechanics => {
  const base = genericKitMechanics(cfg);
  const { index, stage, effects: e } = cfg;
  const appendScale = 0.5;
  const thirdAttack = stage > 0;
  const ballInterval = e.interval ?? 1.5;
  const ballScale = e.atk_scale ?? 1;
  const ballDuration = e.projectile_delay_time ?? 0;
  const ballCharge = Math.max(1, Math.round(e.ct ?? 1));
  interface Ball { end: number; next: number }
  const balls: Ball[] = [];

  const appendHits = (ctx: BattleActions, active: boolean) => {
    const target = ctx.targets[0];
    if (target === undefined) return;
    const tag = active ? 'skill' : 'attack';
    strike(ctx, target, 'physical', appendScale, tag, false, 0, 'greyy2.trait.append');
    if (thirdAttack) {
      strike(ctx, target, 'physical', appendScale, tag, false, 0, 'greyy2.trait.third');
    }
  };

  return {
    ...base,
    ...(index === 2 ? { canCast: true, instant: true, chargeCount: ballCharge } : {}),
    start(ctx) {
      base.start?.(ctx);
      if (index !== 2 || ballDuration <= 0) return;
      balls.push({ end: ctx.time + ballDuration, next: ctx.time + ballInterval });
    },
    fire(ctx, active) {
      base.fire(ctx, active);
      appendHits(ctx, active);
    },
    update(ctx) {
      if (index !== 2) return;
      for (let i = balls.length - 1; i >= 0; i -= 1) {
        const ball = balls[i]!;
        while (ball.next <= ball.end + 1e-8 && ctx.time + 1e-8 >= ball.next) {
          for (const target of ctx.targets) {
            ctx.attack(target, { type: 'arts', scale: ballScale, tag: 'dot', modelId: 'greyy2.s2' });
          }
          ball.next += ballInterval;
        }
        if (ctx.time > ball.end + 1e-8) balls.splice(i, 1);
      }
    },
    warnings: () => [
      ...(base.warnings?.() ?? []),
      '投掷手特性「主击 + 余震」按单木桩全部命中同一目标结算；小范围溅射的多目标伤害未额外放大',
      thirdAttack
        ? 'X 模组把普攻改为三次物理伤害（主击 + 两次 50% 余震），按单木桩全部命中建模'
        : '无模组时普攻为主击 + 一次 50% 余震',
      '天赋「窃光链缚」的停顿与模组「对停顿目标增伤 10%/15%」不改变本模型伤害（引擎无目标停顿查询）；停顿为控制效果',
      index === 2
        ? 'S2「晨曦信标」雷电球的多目标溅射按单木桩结算；停顿为控制效果，未计入 DPS'
        : 'S1「迅捷打击」为常规攻击力/攻速窗口',
      '卫戍特质「获得精准狙击镜」来自装备，未建模；盟约层数请直接按含该加成的值填写',
    ],
  };
};
