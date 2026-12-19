import s1Timing from '../../../data/json/demetr-s1-timing.json' with { type: 'json' };
import { attackActionRow } from '../../../timing/attack-action-table.ts';
import { mod, traitMod } from './helpers.ts';
import type { BattleActions, OperatorConfig, OperatorMechanics, ParamSpec } from './types.ts';

export const DEMETR_HP_SCALING = 'demetr_hp_scaling';
export const DEMETR_PARAMS: readonly ParamSpec[] = [{
  key: DEMETR_HP_SCALING, label: '按敌人血量增伤', min: 0, max: 1, step: 1, default: 0,
  optionLabels: { 0: '否', 1: '是' },
  note: '开启后，敌人掉血时按天赋提高伤害。叠层减防始终生效。',
}];

export function demetr({ index, stage, moduleType, effects: e, talents: t = {} }: OperatorConfig): OperatorMechanics {
  const moduleOn = moduleType === 'Y' && stage > 0;
  const hpScaling = e[DEMETR_HP_SCALING] === 1;
  const shred = moduleOn && stage >= 3 ? 8 : -(t['attack@def'] ?? 0) * 100;
  const normalCap = t['attack@limited_stack_cnt'] ?? 5;
  const skillCap = t['attack@s2_limited_stack_cnt'] ?? 8;
  const duration = t['attack@def_dec_duration'] ?? 10;
  const maxBonus = (t.max_add_on_scale ?? 0) + (moduleOn && stage >= 2 ? 0.14 : 0);
  const bonusKey = 'attack@demetr_s3[bonus].';
  const stacks = new Map<number, { count: number; expires: number }>();
  let queued: { target: number; at: number; castIndex: number | null }[] = [];
  let targetHp: (id: number) => number = () => 1;
  let maxHp = 1;
  let lockedUntil = 0;

  const hit = (ctx: BattleActions, target: number, powered: boolean, castIndex?: number | null) => {
    if (ctx.hp(target) <= 0) return;
    const tag = powered ? 'skill' : 'attack';
    const scale = powered && index === 1 ? e.atk_scale! : powered && index === 2 ? e['attack@atk_scale']! : 1;
    const dealt = ctx.attack(target, {
      type: 'physical', scale, tag, castIndex, primaryAttack: true,
      modelId: powered ? `demetr.s${index}` : 'attack.normal',
      ...(powered && index === 3 ? {
        expectation: { critical: { probability: e[bonusKey + 'prob']!, multiplier: e[bonusKey + 'prob_atk_scale']! } },
      } : {}),
    });
    if (dealt <= 0 || ctx.hp(target) <= 0) return;
    const previous = stacks.get(target);
    const count = Math.min(powered && index === 2 ? skillCap : normalCap,
      1 + (previous && ctx.time < previous.expires ? previous.count : 0));
    stacks.set(target, { count, expires: ctx.time + duration });
    ctx.debuff(target, 'defShred', shred * count, duration, 'talent:demetr.shred');
    if (powered && index === 2 && count === skillCap) {
      ctx.stop?.(target, Math.min(duration, ctx.windowEnd - ctx.time));
    }
  };

  return {
    attackSkill: index === 1,
    recoveryBlock: (ctx) => index === 1 ? Math.max(0, lockedUntil - ctx.time) : 0,
    activeModifiers: () => index === 2 ? [mod('aspd', e.attack_speed!)] : index === 3
      ? [mod('atkPct', e[bonusKey + 'atk']! * 100), mod('aspd', e[bonusKey + 'attack_speed']!)] : [],
    traitModifiers: () => moduleOn ? [traitMod('aspd', 10, 'module:demetr')] : [],
    battleStart(ctx) { targetHp = ctx.hp; maxHp = ctx.targetMaxHp ?? 1; },
    modifyDamageHit(target, strike) {
      if (!hpScaling || !Number.isFinite(maxHp)) return strike; // 无限血量木桩始终按满血处理。
      const fraction = Math.min(1, Math.max(0, (1 - targetHp(target) / maxHp) / (1 - (t.max_hp_ratio ?? 0.2))));
      return { ...strike, damageScale: (strike.damageScale ?? 1) * (1 + maxBonus * fraction) };
    },
    canAttack: () => true,
    fire(ctx, powered) {
      const target = ctx.targets[0];
      if (target === undefined) return;
      if (index === 1 && powered) {
        const speed = ctx.attackSpeed ?? 100;
        const row = ctx.frameStep === 1 / s1Timing.tickRate
          ? attackActionRow(s1Timing, speed) : undefined;
        const action = 0.78 * 100 / speed;
        const [first, second, end] = row?.map((frame) => frame * ctx.frameStep) ??
          [action * 7 / 24, action * 13 / 24, action];
        const castIndex = ctx.castIndex ?? null;
        queued = [{ target, at: ctx.time + first!, castIndex }, { target, at: ctx.time + second!, castIndex }];
        lockedUntil = ctx.time + end!;
        return;
      }
      for (const id of ctx.targets.slice(0, powered && index === 2 ? e['attack@max_target']! : 1)) hit(ctx, id, powered);
    },
    update(ctx) {
      while (queued[0] && queued[0].at <= ctx.time + 1e-8) {
        const event = queued.shift()!;
        hit(ctx, event.target, true, event.castIndex);
      }
    },
    skillFinished(ctx) {
      if (index !== 2) return;
      for (const [target, record] of stacks) {
        if (record.expires > ctx.time && record.count > normalCap) {
          record.count = normalCap;
          ctx.debuff(target, 'defShred', shred * normalCap, record.expires - ctx.time, 'talent:demetr.shred');
        }
      }
    },
    warnings: () => [
      ...(index === 3 ? [
        '贝洛内 S3 按当前木桩可直接攻击估算，未计入突进、落位和换目标动作；闪避不计入输出。',
        '贝洛内 S3 暴击按期望伤害估算（击杀时间按期望扣血推进，未展开暴击概率分支）。',
      ] : []),
      ...(moduleOn ? ['Y 模组攻速 +10 按贝洛内自身生命值高于 50% 全程生效估算。'] : []),
      ...(index === 1 ? ['S1 在 20 帧整数攻速档按两段动画事件与收招结算，其余帧率按动画比例估算。'] : []),
    ],
  };
}
