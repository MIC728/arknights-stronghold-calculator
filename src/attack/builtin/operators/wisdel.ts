import type { BattleActions, OperatorConfig, OperatorMechanics, ParamSpec } from './types.ts';
import { mod, traitMod } from './helpers.ts';

const AFTERSHOCK_SCALE = 0.5;

/** S2 的统计目标数；主击始终对单，只放大余震/溅射。 */
export function wisdelParams(_stage: number): readonly [ParamSpec] {
  return [{
    key: 'wisdel_targets',
    label: '攻击目标数',
    min: 1,
    max: 3,
    step: 1,
    default: 3,
    skillIndex: 2,
    note: '只放大 S2 的余震/溅射段数；主击始终对单，1–3 目标',
  }];
}

export function wisdel({ index, stage, moduleAttributes, effects: e, talents }: OperatorConfig): OperatorMechanics {
  const t = talents ?? {};
  // 主目标和爆炸倍率；X 模组 2/3 级覆盖。
  const mainScale = stage >= 3 ? 1.25 : stage >= 2 ? 1.2 : (t['attack@main_atk_scale'] ?? 1);
  const bombScale = stage >= 3 ? 1.75 : stage >= 2 ? 1.7 : (t['attack@bomb_atk_scale'] ?? 0);
  const bombProb = t['attack@prob'] ?? 0;
  const moduleAspd = moduleAttributes?.attack_speed ?? 0;
  const params = wisdelParams(stage);
  const [targetsParam] = params;
  const configuredTargets = e[targetsParam.key];
  const targetCount = configuredTargets !== undefined && Number.isFinite(configuredTargets)
    ? Math.min(3, Math.max(1, Math.round(configuredTargets)))
    : 3;
  // 余震段数由职业特性/模组固定，不再作为用户参数。
  const baseAftershocks = stage > 0 ? 2 : 1;

  const skillAtkPct = (e.atk ?? 0) * 100;
  const skillInterval = e.base_attack_time ?? 0;
  const s1Append = e.append_atk_scale ?? AFTERSHOCK_SCALE;
  const s2OverloadScale = e['attack@atk_scale_ol'] ?? 0;
  const s3Scale = e['attack@atk_scale_3'] ?? 1;
  const s3Ammo = e['attack@trigger_time'] ?? 0;
  const s3BombProb = e['attack@prob'] ?? bombProb;
  let s2Start = -Infinity;

  // 主击一次；每段余震独立判定残影爆炸，单独经过减伤和附伤规则。
  const attack = (ctx: BattleActions, target: number, opts: {
    main: number; append: number; count: number; prob: number;
    mainId: string; appendId: string; bombId: string;
  }) => {
    ctx.attack(target, { type: 'physical', scale: opts.main * mainScale, tag: 'attack', modelId: opts.mainId });
    for (let i = 0; i < opts.count; i++) {
      ctx.attack(target, { type: 'physical', scale: opts.append * mainScale, tag: 'attack', modelId: opts.appendId });
      if (opts.prob > 0 && bombScale > 0) {
        ctx.attack(target, { type: 'physical', scale: bombScale, tag: 'proc',
          modelId: opts.bombId, expectation: { weight: opts.prob } });
      }
    }
  };

  return {
    params,
    canAttack: () => true,
    ...(index === 1 ? { attackSkill: true } : {}),
    ...(index === 3 ? { rounds: s3Ammo, consumeRoundOnAttack: true } : {}),
    traitModifiers: () => moduleAspd ? [traitMod('aspd', moduleAspd, 'module:wisdel')] : [],
    activeModifiers: () => index === 1 ? [] : [mod('atkPct', skillAtkPct), mod('intervalAdd', skillInterval)],
    start(ctx) { s2Start = ctx.time; },
    fire(ctx, active) {
      const target = ctx.targets[0];
      if (target === undefined) return;
      if (index === 3 && active) {
        attack(ctx, target, {
          main: s3Scale, append: s3Scale * AFTERSHOCK_SCALE, count: baseAftershocks, prob: s3BombProb,
          mainId: 'wisdel.s3', appendId: 'wisdel.s3.aftershock', bombId: 'wisdel.s3.bomb',
        });
        return;
      }
      if (index === 2 && active && ctx.time - s2Start < 12.5) {
        // 主击只打主目标一次；目标数只放大余震/溅射段数。
        attack(ctx, target, {
          main: 1, append: AFTERSHOCK_SCALE, count: baseAftershocks * targetCount, prob: bombProb,
          mainId: 'wisdel.attack', appendId: 'wisdel.aftershock', bombId: 'wisdel.bomb',
        });
        return;
      }
      if (index === 2 && active && ctx.time - s2Start >= 12.5) {
        // 过载四发主击各一次；每发的余震/溅射按目标数放大。
        const round = {
          main: s2OverloadScale, append: s2OverloadScale * AFTERSHOCK_SCALE,
          count: baseAftershocks * targetCount, prob: bombProb,
          mainId: 'wisdel.s2.overload', appendId: 'wisdel.s2.overload.aftershock', bombId: 'wisdel.s2.overload.bomb',
        };
        for (let i = 0; i < 4; i++) {
          attack(ctx, target, round);
        }
        return;
      }
      if (index === 1 && active) {
        attack(ctx, target, {
          main: 1, append: s1Append, count: baseAftershocks + 2, prob: bombProb,
          mainId: 'wisdel.s1', appendId: 'wisdel.s1.aftershock', bombId: 'wisdel.s1.bomb',
        });
        return;
      }
      attack(ctx, target, {
        main: 1, append: AFTERSHOCK_SCALE, count: baseAftershocks, prob: bombProb,
        mainId: 'wisdel.attack', appendId: 'wisdel.aftershock', bombId: 'wisdel.bomb',
      });
    },
    warnings: () => [
      '维什戴尔 DPS 未计入魂灵之影的法术伤害及其附着的残影。',
      `S2 主击对单；按 ${targetCount} 个目标统计余震/溅射，每目标基础余震 ${baseAftershocks} 段，S1 强化攻击再加 2 段。`,
    ],
  };
}
