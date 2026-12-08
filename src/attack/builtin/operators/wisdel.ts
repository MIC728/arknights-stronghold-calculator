import type { BattleActions, OperatorConfig, OperatorMechanics, ParamSpec } from './types.ts';
import { mod, traitMod } from './helpers.ts';

const AFTERSHOCK_SCALE = 0.5;
// 四发间隔 0.10 秒，每发落地后约 0.15 秒出余震。
const OVERLOAD_LANDINGS_BEFORE_SHOCK = [2, 1, 1, 0] as const;

const WISDEL_PARAMS = [{
  key: 'wisdel_targets',
  label: '攻击目标数',
  min: 1,
  max: 3,
  step: 1,
  default: 3,
  skillIndex: 2,
  note: '默认目标贴在一起。过载前按目标数汇总余震，过载后每轮按四连发结算。',
}] as const satisfies readonly [ParamSpec];

export function wisdelParams(_stage: number): readonly [ParamSpec] {
  return WISDEL_PARAMS;
}

export function wisdel({ index, stage, moduleAttributes, effects: e, talents }: OperatorConfig): OperatorMechanics {
  const t = talents ?? {};
  // 主目标和爆炸倍率；X 模组 2/3 级覆盖。
  const mainScale = stage >= 3 ? 1.25 : stage >= 2 ? 1.2 : (t['attack@main_atk_scale'] ?? 1);
  const bombScale = stage >= 3 ? 1.75 : stage >= 2 ? 1.7 : (t['attack@bomb_atk_scale'] ?? 0);
  const bombProb = t['attack@prob'] ?? 0;
  const moduleAspd = moduleAttributes?.attack_speed ?? 0;
  const [targetsParam] = WISDEL_PARAMS;
  const configuredTargets = e[targetsParam.key];
  const groupedTargets = configuredTargets !== undefined && Number.isFinite(configuredTargets)
    ? Math.min(targetsParam.max, Math.max(targetsParam.min, Math.round(configuredTargets)))
    : targetsParam.default;
  const baseAftershocks = stage > 0 ? 2 : 1;
  const preOverloadAftershocks = baseAftershocks * groupedTargets;

  const skillAtkPct = (e.atk ?? 0) * 100;
  const skillInterval = e.base_attack_time ?? 0;
  const s1Append = e.append_atk_scale ?? AFTERSHOCK_SCALE;
  const s2OverloadScale = e['attack@atk_scale_ol'] ?? 0;
  const s3Scale = e['attack@atk_scale_3'] ?? 1;
  const s3Ammo = e['attack@trigger_time'] ?? 0;
  const s3BombProb = e['attack@prob'] ?? bombProb;
  let s2Start = -Infinity;
  let expectedMarkedTargets = 0;
  let observedTarget: number | undefined;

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

  const clusteredPacket = (ctx: BattleActions, target: number, modelId: string, scale: number, weight = 1) => {
    ctx.attack(target, { type: 'physical', scale, tag: 'attack', modelId, expectation: { weight } });
  };

  const clusteredBomb = (ctx: BattleActions, target: number, modelId: string) => {
    const weight = expectedMarkedTargets * bombProb;
    expectedMarkedTargets -= weight;
    if (weight > 0 && bombScale > 0) {
      ctx.attack(target, { type: 'physical', scale: bombScale, tag: 'proc', modelId, expectation: { weight } });
    }
  };

  const fireClusteredS2 = (ctx: BattleActions, target: number, overloaded: boolean) => {
    if (observedTarget !== target) expectedMarkedTargets = 0;
    observedTarget = target;
    if (!overloaded) {
      expectedMarkedTargets = groupedTargets;
      clusteredPacket(ctx, target, 'wisdel.attack', mainScale);
      for (let i = 1; i < groupedTargets; i++) {
        clusteredPacket(ctx, target, 'wisdel.s2.splash', 1);
      }
      for (let i = 0; i < preOverloadAftershocks; i++) {
        const scale = i < baseAftershocks ? mainScale * AFTERSHOCK_SCALE : AFTERSHOCK_SCALE;
        clusteredPacket(ctx, target, 'wisdel.aftershock', scale);
        clusteredBomb(ctx, target, 'wisdel.bomb');
      }
      return;
    }

    const directWeight = 1 / groupedTargets;
    const splashWeight = 1 - directWeight;
    const aftershockScale = s2OverloadScale * AFTERSHOCK_SCALE;
    for (const landings of OVERLOAD_LANDINGS_BEFORE_SHOCK) {
      for (let i = 0; i < landings; i++) {
        expectedMarkedTargets += 1 - expectedMarkedTargets * directWeight;
        clusteredPacket(ctx, target, 'wisdel.s2.overload', s2OverloadScale * mainScale, directWeight);
        clusteredPacket(ctx, target, 'wisdel.s2.overload.splash', s2OverloadScale, splashWeight);
      }
      for (let i = 0; i < baseAftershocks; i++) {
        clusteredPacket(ctx, target, 'wisdel.s2.overload.aftershock', aftershockScale * mainScale, directWeight);
        clusteredPacket(ctx, target, 'wisdel.s2.overload.aftershock', aftershockScale, splashWeight);
        clusteredBomb(ctx, target, 'wisdel.s2.overload.bomb');
      }
    }
  };

  return {
    params: WISDEL_PARAMS,
    canAttack: () => true,
    ...(index === 1 ? { attackSkill: true } : {}),
    ...(index === 3 ? { rounds: s3Ammo, consumeRoundOnAttack: true } : {}),
    traitModifiers: () => moduleAspd ? [traitMod('aspd', moduleAspd, 'module:wisdel')] : [],
    activeModifiers: () => index === 1 ? [] : [mod('atkPct', skillAtkPct), mod('intervalAdd', skillInterval)],
    start(ctx) {
      s2Start = ctx.time;
      expectedMarkedTargets = 0;
      observedTarget = undefined;
    },
    fire(ctx, active) {
      const target = ctx.targets[0];
      if (target === undefined) return;
      if (index === 2 && active && groupedTargets > 1) {
        fireClusteredS2(ctx, target, ctx.time - s2Start >= 12.5);
        return;
      }
      if (index === 3 && active) {
        attack(ctx, target, {
          main: s3Scale, append: s3Scale * AFTERSHOCK_SCALE, count: baseAftershocks, prob: s3BombProb,
          mainId: 'wisdel.s3', appendId: 'wisdel.s3.aftershock', bombId: 'wisdel.s3.bomb',
        });
        return;
      }
      if (index === 2 && active && ctx.time - s2Start < 12.5) {
        attack(ctx, target, {
          main: 1, append: AFTERSHOCK_SCALE, count: baseAftershocks, prob: bombProb,
          mainId: 'wisdel.attack', appendId: 'wisdel.aftershock', bombId: 'wisdel.bomb',
        });
        return;
      }
      if (index === 2 && active && ctx.time - s2Start >= 12.5) {
        const round = {
          main: s2OverloadScale, append: s2OverloadScale * AFTERSHOCK_SCALE,
          count: baseAftershocks, prob: bombProb,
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
      ...(index === 2 && groupedTargets > 1 ? [`S2 按 ${groupedTargets} 个目标贴在一起估算单个敌人受到的伤害和残影爆炸。`] : []),
    ],
  };
}
