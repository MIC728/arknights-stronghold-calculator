import s1Timing from '../../../data/json/blkkgt-s1-timing.json' with { type: 'json' };
import { traitMod } from './helpers.ts';
import type { BattleActions, OperatorConfig, OperatorMechanics } from './types.ts';

const EPS = 1e-8;
const MODULE = 'module:blkkgt';
const front = (p: { row: number; col: number }) => Math.round(p.row) === 0 && Math.round(p.col) >= 0 && Math.round(p.col) <= 1;

export function blkkgt({ index, stage, moduleType, effects: e, talents: t = {} }: OperatorConfig): OperatorMechanics {
  const x = moduleType === 'X' && stage > 0;
  const y = moduleType === 'Y' && stage > 0;
  const preFright = y && stage >= 2;
  const procScale = (t.atk_scale ?? 1.6) + (x ? 0.05 * (stage - 1) : 0);
  const penetration = (t.def_penetrate ?? 0.25) + (preFright ? stage === 2 ? 0.05 : 0.08 : 0);
  const frightRolls = new Map<number, { end: number; chance: number }[]>();
  const seen = new Set<number>();
  let lockedUntil = -Infinity;
  let canAttack = true;
  let nextSlash = Infinity;
  let slash = 0;
  let finalSlash = Infinity;
  // S1 的两次 OnAttack 来自 Skill_1 动画事件，按客户端事件帧推迟到各自帧结算。
  const s1Queue: { target: number; at: number; castIndex: number | null }[] = [];
  let s1Recovery = 0;

  const hit = (ctx: BattleActions, target: number, scale: number, modelId: string, proc = t.prob ?? 0.1,
    castIndex?: number | null) => {
    if (ctx.hp(target) <= 0) return;
    const immune = ctx.targetImmune?.('disarmed') ?? false;
    const prior = (frightRolls.get(target) ?? []).filter(({ end }) => end > ctx.time + EPS);
    const frightened = immune ? 0 : 1 - prior.reduce((without, { chance }) => without * (1 - chance), 1);
    const skill = modelId !== 'blkkgt.attack';
    for (const [cover, pen] of [[1 - frightened, 0], [frightened, penetration * 100]] as const) {
      // 战栗先判穿防，再掷本次天赋的增伤与战栗。
      for (const [chance, power] of [[1 - proc, 1], [proc, procScale]] as const) {
        const weight = cover * chance;
        if (weight <= EPS) continue;
        ctx.attack(target, { type: 'physical', scale: scale * power, tag: skill ? 'skill' : 'attack', modelId,
          ...(castIndex !== undefined ? { castIndex, primaryAttack: true } : {}),
          expectation: { weight }, ...(pen ? { penPct: { phys: pen } } : {}) });
      }
    }
    if (!immune && proc > 0) prior.push({ end: ctx.time + (t.not_combat ?? 5), chance: proc });
    frightRolls.set(target, prior);
  };

  const skillTargets = (ctx: BattleActions) => (ctx.allTargets?.() ?? ctx.targets).filter((target) => {
    const p = ctx.targetOffset(target);
    if (!p) return true;
    const row = Math.abs(Math.round(p.row));
    const col = Math.round(p.col);
    if (index === 2) return row <= 1 && col >= 0 && col <= 1;
    return index === 1 ? row <= 1 && Math.abs(col) <= 1 : row + Math.abs(col) <= 2;
  }).slice(0, e.max_target);

  return {
    ...(index === 1 ? { attackSkill: true, recoveryBlock: () => s1Recovery } : {}),
    ...(index === 2 ? { instant: true, chargeCount: 2, recoveryBlock: (ctx) => ctx.attackPeriod } : {}),
    traitModifiers: () => [
      ...(y ? [traitMod('ignoreDefFlat', 70, MODULE)] : []),
      ...(preFright ? [traitMod('atkPct', stage === 2 ? 5 : 8, MODULE)] : []),
    ],
    modifyDamageHit: (_, strike) => x && strike.modelId.startsWith('blkkgt.s')
      ? { ...strike, damageScale: (strike.damageScale ?? 1) * 1.1 } : strike,
    canAttack: (active) => canAttack && (index !== 3 || !active),
    canStart: (ctx) => ctx.time + EPS >= lockedUntil && skillTargets(ctx).length > 0,
    start(ctx) {
      if (index !== 2) return;
      lockedUntil = ctx.time + ctx.attackPeriod;
      for (const target of skillTargets(ctx)) {
        const count = ctx.teamBlocksTarget?.(target) ? e['blkkgt_s_2[blocked].trig_cnt']! : e['blkkgt_s_2[not_blocked].trig_cnt']!;
        for (let i = 0; i < count; i++) hit(ctx, target, e.dot_scale!, 'blkkgt.s2', e.prob);
      }
    },
    cast(ctx) {
      if (index !== 3) return;
      slash = 0;
      nextSlash = ctx.time + 8 / 30 + ctx.frameStep;
      finalSlash = ctx.time + 113 / 30;
    },
    skillFinished() { nextSlash = finalSlash = Infinity; },
    update(ctx, active) {
      while (s1Queue[0] && s1Queue[0].at <= ctx.time + EPS) {
        const { target, castIndex } = s1Queue.shift()!;
        hit(ctx, target, e.atk_scale_s1!, 'blkkgt.s1', undefined, castIndex);
      }
      canAttack = ctx.time + EPS >= lockedUntil;
      if (preFright) {
        for (const target of (ctx.allTargets?.() ?? ctx.targets)) {
          const p = ctx.targetOffset(target);
          if (seen.has(target) || p && !front(p) || ctx.targetImmune?.('disarmed')) continue;
          seen.add(target);
          frightRolls.set(target, [{ end: ctx.time + 6, chance: 1 }]);
        }
      }
      if (!active || index !== 3) return;
      if (ctx.time + EPS >= nextSlash) {
        for (const target of skillTargets(ctx)) hit(ctx, target, e.d_atk_scale!, 'blkkgt.s3.slash', e.prob);
        nextSlash = ++slash < 10 ? nextSlash + e.d_hit_interval! : Infinity;
      }
      if (ctx.time + EPS >= finalSlash) {
        for (const target of skillTargets(ctx)) hit(ctx, target, e.e_atk_scale_end!, 'blkkgt.s3.finish');
        finalSlash = Infinity;
      }
    },
    fire(ctx, powered) {
      if (index === 1 && powered) {
        const speed = ctx.attackSpeed ?? 100;
        const row = ctx.frameStep === 1 / s1Timing.tickRate && Number.isInteger(speed) &&
          speed >= s1Timing.minimumAspd && speed <= s1Timing.maximumAspd
          ? s1Timing.rows[speed - s1Timing.minimumAspd] : undefined;
        const offsets = row
          ? row.slice(0, 2).map((frame) => frame * ctx.frameStep)
          : s1Timing.eventSeconds.map((seconds) => seconds * 100 / speed);
        s1Recovery = row ? row[2]! * ctx.frameStep : ctx.attackPeriod;
        const targets = skillTargets(ctx);
        const castIndex = ctx.castIndex ?? null;
        for (const offset of offsets) {
          for (const target of targets) s1Queue.push({ target, at: ctx.time + offset, castIndex });
        }
      } else if (ctx.targets[0] !== undefined) {
        for (let i = 0; i < 2; i++) hit(ctx, ctx.targets[0], 1, 'blkkgt.attack');
      }
    },
    warnings: () => ['锏的战栗以逐目标概率结算。技能范围按木桩坐标近似，牵引位移和无敌仅影响实战站位与生存。盟约层数按开战输入。',
      ...(index === 1 ? ['S1 在 20 帧、100–600 整数攻速下使用命中、收招及下次起手帧表；其余按动画和攻击间隔估算。'] : []),
      ...(index === 2 ? ['二技能每组斩击合并在施法帧。场景事件中被任意友方阻挡的目标吃第三段。'] : [])],
  };
}
