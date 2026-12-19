import s1Timing from '../../../data/json/judge-s1-timing.json' with { type: 'json' };
import { attackActionRow } from '../../../timing/attack-action-table.ts';
import { mod, traitMod } from './helpers.ts';
import type { BattleActions, OperatorConfig, OperatorMechanics, ParamSpec } from './types.ts';

export const JUDGE_PARAMS: readonly ParamSpec[] = [{
  key: 'judge_hit_interval', label: '受击间隔（秒）', input: 'number', min: 0, max: 60, step: 0.05, default: 0,
  note: '0 关闭。开启后按此间隔受击并触发反伤或回技；已有场景受击事件时以场景为准。',
}];

export function judge({ index, stage, moduleType, effects: e, talents: t = {}, slotId }: OperatorConfig): OperatorMechanics {
  const x = moduleType === 'X' && stage > 0;
  const y = moduleType === 'Y' && stage > 0;
  const shieldGain = x ? Math.max(0, stage - 1) : 0;
  const bornShield = (t.born_hp_ratio ?? 0.5) + shieldGain * 0.1;
  const killShield = (t.kill_hp_ratio ?? 0.1) + shieldGain * 0.01;
  const reflect = (t.atk_scale ?? 0.5) + (y && stage >= 2 ? stage === 2 ? 0.05 : 0.08 : 0);
  const interval = e.judge_hit_interval && e.judge_hit_interval > 0 ? Math.max(0.05, e.judge_hit_interval) : 0;
  let barrier = 0;
  let inSkill = false;
  let nearAlly = false;
  let nextHit = Infinity;
  let nextPulse = Infinity;
  let pulseCast: number | null = null;
  let swing: { target: number; at: number; castIndex: number | null; charged: boolean } | undefined;
  let lockedUntil = 0;

  const adjacent = (ctx: BattleActions) => ctx.team?.members().some((unit) => {
    if (unit.slotId === slotId) return false;
    return unit.offset ? Math.max(Math.abs(unit.offset.row), Math.abs(unit.offset.col)) <= 1 : unit.inRange;
  }) ?? false;
  const gainBarrier = (ctx: BattleActions, ratio: number) => {
    barrier = Math.min((t.max_hp_ratio ?? 3) * ctx.selfMaxHp, barrier + ratio * ctx.selfMaxHp);
  };
  const receiveHit = (ctx: BattleActions, target: number, damage?: number) => {
    if (index === 3 && !inSkill) ctx.recover(1);
    if (barrier <= 0) return;
    ctx.attack(target, { type: 'arts', scale: reflect, tag: 'proc', normalAttack: true, modelId: 'judge.talent.reflect' });
    barrier = Math.max(0, barrier - (damage ?? 0));
  };
  const pulse = (ctx: BattleActions) => {
    if (index !== 2 || ctx.time + 1e-8 < nextPulse) return;
    nextPulse++;
    for (const target of ctx.targets) {
      ctx.attack(target, { type: 'arts', scale: e.atk_scale!, tag: 'skill', castIndex: pulseCast, modelId: 'judge.s2' });
    }
  };

  return {
    attackSkill: index === 1,
    ...(index === 1 ? { chargeCount: 2, recoveryBlock: (ctx: BattleActions) => Math.max(0, lockedUntil - ctx.time) } : {}),
    activeModifiers: () => index === 3 ? [mod('atkPct', e.atk! * 100), mod('intervalAdd', e.base_attack_time!)] : [],
    traitModifiers: () => y && !nearAlly
      ? [traitMod('atkPct', 8, 'module:judge'), traitMod('defPct', 8, 'module:judge')] : [],
    // 卫戍特质「【叙拉古】【不屈】每 3 层 +1%/+2% 攻击」不在这里实现：
    // kits.stackAttack 已在 resolve/pipeline.ts:185-216 统一结算（divisor 3 / attackPct 1/2），
    // 在此再写一份会双算。tests/indom.test.ts 覆盖 2+1 跨盟约凑整与普通/精锐。
    attacksInMode: (active) => !(index === 2 && active),
    canAttack: (active) => !(index === 2 && active),
    battleStart(ctx) {
      nearAlly = adjacent(ctx);
      gainBarrier(ctx, bornShield);
      if (interval && !ctx.hasIncomingHits?.(['char_4065_judge'])) nextHit = ctx.time + interval;
    },
    start(ctx) {
      inSkill = true;
      if (index === 2) { nextPulse = ctx.time + 0.9; pulseCast = ctx.castIndex ?? null; }
      if (index === 3) gainBarrier(ctx, e.hp_ratio!);
    },
    update(ctx) {
      if (y) nearAlly = adjacent(ctx);
      if (swing && ctx.time + 1e-8 >= swing.at) {
        const { target, charged, castIndex } = swing;
        swing = undefined;
        ctx.attack(target, { type: 'physical',
          scale: charged ? e['judge_s_1_enhance_checker.atk_scale']! : 1, tag: 'skill',
          modelId: 'judge.s1', castIndex, primaryAttack: true });
        ctx.attack(target, { type: 'arts', scale: e.atk_scale_2!, tag: 'skill',
          modelId: 'judge.s1.arts', castIndex });
        if (charged) ctx.stun?.(target, e.stun!);
      }
      if (ctx.time + 1e-8 >= nextHit) {
        nextHit += interval;
        const target = ctx.targets[0];
        if (target !== undefined) receiveHit(ctx, target);
      }
      if (inSkill) pulse(ctx);
    },
    skillFinished(ctx) {
      if (inSkill) pulse(ctx);
      inSkill = false;
      nextPulse = Infinity;
    },
    onHitBy: receiveHit,
    onEnemyDefeated(ctx, _target, sourceSlot) {
      if (sourceSlot === slotId) gainBarrier(ctx, killShield * (index === 2 && inSkill ? 1 + e.shield_scale! : 1));
    },
    fire(ctx, active) {
      const target = ctx.targets[0];
      if (target === undefined) return;
      if (index === 1 && active) {
        const charged = ctx.sp >= ctx.cost - 1e-8;
        // 客户端 ClearCharacterSp 位于蓄力标记判断之后，两种释放均清空余量。
        if (ctx.sp > 0) ctx.recover(-ctx.sp);
        const speed = ctx.attackSpeed ?? 100;
        const row = ctx.frameStep === 1 / s1Timing.tickRate
          ? attackActionRow(s1Timing, speed) : undefined;
        const duration = Math.min(1.6, 160 / speed);
        const hitAt = row ? row[0]! * ctx.frameStep : duration * 11 / 32;
        lockedUntil = ctx.time + (row ? row[1]! * ctx.frameStep : duration);
        swing = { target, at: ctx.time + hitAt, charged, castIndex: ctx.castIndex ?? null };
        return;
      }
      ctx.attack(target, { type: 'physical', scale: 1, tag: active ? 'skill' : 'attack',
        modelId: active ? 'judge.s3' : 'attack.normal' });
    },
    warnings: () => [
      '斥罪按场景受击事件追踪自身屏障；事件未提供伤害量时只触发受击效果。X 模组与 S2 的减伤不参与推算受击伤害。',
      ...(interval ? ['模拟受击按设定间隔触发，未估算敌人每击伤害；同一场景已有受击事件时以场景为准。'] : []),
    ],
  };
}
