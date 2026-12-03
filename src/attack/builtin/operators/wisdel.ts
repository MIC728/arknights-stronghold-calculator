import type { BattleActions, OperatorConfig, OperatorMechanics, ParamSpec } from './types.ts';
import { mod, traitMod } from './helpers.ts';

const AFTERSHOCK_SCALE = 0.5;

/** 每次出手时，单个目标实际吃到的基础余震段数。 */
export function wisdelParams(stage: number): readonly [ParamSpec] {
  const base = stage > 0 ? 2 : 1;
  return [{
    key: 'wisdel_aftershocks',
    label: '单目标基础余震段数',
    min: base,
    max: base * 3,
    step: 1,
    default: base,
    note: '额外余震波若覆盖同一目标，可提高此值。S1 自带的 2 段另计，S2 过载每发按模组决定段数。',
  }];
}

export function wisdel({ index, stage, moduleAttributes, effects: e, talents }: OperatorConfig): OperatorMechanics {
  const t = talents ?? {};
  // 「好礼」的主目标和爆炸倍率由 X 模组 2/3 级覆盖。
  const mainScale = stage >= 3 ? 1.25 : stage >= 2 ? 1.2 : (t['attack@main_atk_scale'] ?? 1);
  const bombScale = stage >= 3 ? 1.75 : stage >= 2 ? 1.7 : (t['attack@bomb_atk_scale'] ?? 0);
  const bombProb = t['attack@prob'] ?? 0;
  const moduleAspd = moduleAttributes?.attack_speed ?? 0;
  const params = wisdelParams(stage);
  const [aftershocks] = params;
  const configured = e[aftershocks.key];
  const aftMax = typeof aftershocks.max === 'number' ? aftershocks.max : 1;
  const aftMin = typeof aftershocks.min === 'number' ? aftershocks.min : 0;
  const aftDefault = typeof aftershocks.default === 'number' ? aftershocks.default : aftMin;
  const baseAftershocks = configured !== undefined && Number.isFinite(configured)
    ? Math.min(aftMax, Math.max(aftMin, Math.round(configured)))
    : aftDefault;

  const skillAtkPct = (e.atk ?? 0) * 100;
  const skillInterval = e.base_attack_time ?? 0;
  const s1Append = e.append_atk_scale ?? AFTERSHOCK_SCALE;
  const s2OverloadScale = e['attack@atk_scale_ol'] ?? 0;
  const s3Scale = e['attack@atk_scale_3'] ?? 1;
  const s3Ammo = e['attack@trigger_time'] ?? 0;
  const s3BombProb = e['attack@prob'] ?? bombProb;
  let s2Start = -Infinity;

  // 只结算首要目标。每段余震独立判定残影爆炸，并单独经过减伤和附伤规则。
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
      if (index === 2 && active && ctx.time - s2Start >= 12.5) {
        // 四发独立索敌，沿用 projectile_chr_wisdel_s2 的余震组件。单目标按每发的模组段数结算。
        const round = {
          main: s2OverloadScale, append: s2OverloadScale * AFTERSHOCK_SCALE,
          count: aftDefault, prob: bombProb,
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
      '维什戴尔的 DPS 未计入魂灵之影的法术伤害及其附着的残影。',
      `按单目标结算，基础余震按 ${baseAftershocks} 段计；S1 强化攻击再加 2 段。`,
    ],
  };
}
