import { mod, traitMod } from './helpers.ts';
import type { BattleActions, OperatorConfig, OperatorMechanics } from './types.ts';

export function etlchi({ index, stage, moduleType, moduleAttributes, effects: e, talents: t = {} }: OperatorConfig): OperatorMechanics {
  const y = moduleType === 'Y' && stage > 0;
  const dotDamage = (t.magic_value ?? 200) + (y && stage >= 2 ? stage === 2 ? 150 : 250 : 0);
  const dotDuration = (t.dot_duration ?? 5) + (y && stage >= 3 ? 1 : 0);
  const dotInterval = t.interval ?? 1;
  const healPerHit = moduleType === 'X' && stage > 0 ? 60 : 50;
  const dots = new Map<number, { next: number; end: number; castIndex: number | null }>();
  const candles = new Map<number, number>();
  let sickleTick = Infinity;
  let sickleCast: number | null = null;
  let nextModuleHeal = Infinity;
  let s1: { at: number; targets: readonly number[]; castIndex: number | null } | undefined;

  const attack = (ctx: BattleActions, target: number, active: boolean, castIndex?: number | null) => {
    const damage = ctx.attack(target, { type: 'physical', scale: active && index === 1 ? e.atk_scale! : 1,
      tag: active ? 'skill' : 'attack', modelId: active ? `etlchi.s${index}` : 'attack.normal',
      castIndex, primaryAttack: true });
    if (damage > 0) ctx.heal(healPerHit);
  };

  const tickSickles = (ctx: BattleActions) => {
    if (index !== 2 || sickleTick > ctx.time + 1e-8) return;
    sickleTick += e.interval!;
    for (const id of ctx.targets) {
      for (let blade = 0; blade < 2; blade++) ctx.attack(id, {
        type: 'physical', scale: e.atk_scale!, tag: 'skill', castIndex: sickleCast, modelId: 'etlchi.s2',
      });
    }
  };

  return {
    attackSkill: index === 1,
    activeModifiers: () => index === 3 ? [mod('atkPct', e.atk! * 100), mod('aspd', e.attack_speed!)] : [],
    traitModifiers: ({ enemyCount }) => y ? [
      traitMod('aspd', (moduleAttributes?.attack_speed ?? 0) + ((enemyCount ?? 1) >= 2 ? 12 : 0), 'module:etlchi'),
    ] : [],
    attacksInMode: (active) => !(index === 2 && active),
    canAttack: (active) => !(index === 2 && active),
    cast(ctx) {
      if (index === 2) {
        sickleTick = ctx.time + e.interval!;
        sickleCast = ctx.castIndex ?? null;
      }
      if (index !== 3) return;
      candles.clear();
      const targets = [...ctx.targets].sort((a, b) => ctx.hp(b) - ctx.hp(a)).slice(0, e['attack@max_target']!);
      for (const target of targets) candles.set(target, ctx.hp(target) * e['attack@max_hp_scale']!);
    },
    fire(ctx, active) {
      if (index === 1 && active) {
        // Skill_1 emits at 0.4 seconds in a 40-frame clip; the extra hit has zero configured delay.
        s1 = { at: ctx.time + 0.3 * ctx.attackPeriod, targets: ctx.targets, castIndex: ctx.castIndex ?? null };
        return;
      }
      for (const target of ctx.targets) {
        attack(ctx, target, active);
        const candle = active && index === 3 ? candles.get(target) ?? 0 : 0;
        if (candle <= 0 || ctx.hp(target) <= 0) continue;
        const transferred = ctx.attack(target, {
          type: 'physical', scale: 1, tag: 'skill', additional: true, primaryAttack: true, returnHpLoss: true,
          damageBounds: { min: ctx.snapshotAtk(target) * 0.35, max: Math.min(candle, ctx.hp(target)) },
          modelId: 'etlchi.s3.candle',
        });
        candles.set(target, Math.max(0, candle - transferred));
      }
    },
    onDamageDealt(ctx, target, hit, _arts, weight, castIndex) {
      if (weight <= 0 || hit.isAdditional || !['attack.normal', 'etlchi.s1', 'etlchi.s2', 'etlchi.s3'].includes(hit.modelId)) return;
      const current = dots.get(target);
      dots.set(target, { next: current?.next ?? ctx.time + dotInterval, end: ctx.time + dotDuration,
        castIndex: castIndex ?? null });
      if (nextModuleHeal === Infinity) nextModuleHeal = ctx.time + 1;
    },
    update(ctx, active) {
      if (s1 && ctx.time + 1e-8 >= s1.at) {
        const { targets, castIndex } = s1;
        s1 = undefined;
        for (const id of targets) {
          attack(ctx, id, true, castIndex);
          attack(ctx, id, true, castIndex);
        }
      }
      if (active) tickSickles(ctx);
      for (const [id, dot] of dots) {
        if (ctx.hp(id) <= 0 || ctx.time > dot.end + 1e-8) { dots.delete(id); continue; }
        if (ctx.time + 1e-8 < dot.next) continue;
        dot.next += dotInterval;
        ctx.attack(id, { type: 'arts', scale: 0, flat: dotDamage, tag: 'dot', additional: true,
          castIndex: dot.castIndex, modelId: 'etlchi.talent.dot' });
      }
      if (!dots.size) nextModuleHeal = Infinity;
      if (y && stage >= 2 && ctx.time + 1e-8 >= nextModuleHeal) {
        nextModuleHeal++;
        ctx.heal(ctx.selfMaxHp * (stage === 2 ? 0.025 : 0.035));
      }
    },
    skillFinished(ctx) { tickSickles(ctx); sickleTick = Infinity; candles.clear(); },
    warnings: () => [
      '隐德来希的攻击和血镰按范围内可命中的木桩结算；天赋偷取生命上限与低血量自救未参与伤害计算。',
      '卫戍特质在休整结束时叠盟约，开战层数由编队输入提供。',
      ...(index === 1 ? ['S1 按首个动画事件的比例估算出手，零延迟追加段按同帧结算，阻回沿用该次攻击间隔。'] : []),
      ...(index === 2 ? ['S2 默认目标同时被两把血镰覆盖。'] : []),
      ...(index === 3 ? ['S3 心烛使用敌人当前生命值和实时防御近似，转移量按心烛剩余生命封顶。'] : []),
    ],
  };
}
