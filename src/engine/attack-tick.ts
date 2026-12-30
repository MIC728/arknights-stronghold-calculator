import type { Clock } from '../domain/scenario.ts';
import { MIN_ATTACK_FRAMES } from '../time/quantize.ts';
import type { EmitAttackFrame } from '../timing/attack-frame-schedule.ts';
import type { Actions } from './action-context.ts';
import { prepareAttackFrame, type BattleStats, type createAttackCadence } from './attack-driver.ts';
import type { Actor } from './battle-setup.ts';
import { ready } from './battle-state.ts';

interface AttackContext {
  clock: Clock;
  actions: Actions;
  attackCadence: ReturnType<typeof createAttackCadence>;
  readStats(a: Actor, id: number): BattleStats;
  targetsInRange(a: Actor): number[];
  active(a: Actor): boolean;
  attackReady(a: Actor): boolean;
  skillTriggerReady(a: Actor, current: readonly number[]): boolean;
  recordCast(a: Actor): void;
  spendAmmo(a: Actor, count: number, defer?: boolean): void;
  up(a: Actor, sp: number): void;
  attacking(a: Actor | undefined): void;
  casting(a: Actor | undefined): void;
}

export function createAttackTick(ctx: AttackContext) {
  const { clock, actions, attackCadence, readStats, targetsInRange, active, attackReady,
    skillTriggerReady, recordCast, spendAmmo, up } = ctx;
  const pending: (() => void)[] = [];
  const tick = (a: Actor, now: number, battleFrame: number, tickRate: number, frameStep: number) => {
    const skill = a.loadout.skill;
    // Updates can change mode-dependent targeting or kill a target with a pending hit.
    if (a.kit.update) a.kit.update(actions(a, targetsInRange(a)), active(a), frameStep);
    const on = active(a);
    const current = targetsInRange(a);
    const allowedTargets = a.kit.attackTargets?.(current, a.blocks) ?? current;
    const frameAttack = a.kit.frameAttack;
    const emitFrame = frameAttack?.emit;
    const prepared = emitFrame ? prepareAttackFrame(a, tickRate, on,
      () => readStats(a, allowedTargets[0] ?? 0), attackReady(a)) : undefined;
    const schedule = prepared?.schedule;
    const form = prepared?.form;
    const row = prepared?.row;
    if (schedule && row && form !== undefined) {
      const mountedLate = a.lateModeMount === now;
      schedule.syncMode(battleFrame, form, row, !on ? 'buffTick' : mountedLate ? 'afterCooldown' : 'beforeFsm');
      a.nextAttack = now + Math.max(0, schedule.nextStart - battleFrame) * frameStep;
    }
    // A pending action owns the attack slot until its coroutine finishes.
    // Stable rows already encode Animator LateTick -> next-frame consumption.
    if (schedule?.hasAction && !schedule.due(battleFrame) && row) return current;
    if (!schedule && !attackReady(a)) return current;
    const emit: EmitAttackFrame | undefined = emitFrame && schedule ? (attackForm, segment, start) => {
      ctx.attacking(a);
      emitFrame(actions(a, targetsInRange(a)), attackForm, segment, start);
      ctx.attacking(undefined);
    } : undefined;
    const waiting = schedule?.hasAction;
    const resume = () => {
      if (!a.alive || a.attackFrames !== schedule) return;
      if (waiting && schedule && emit && form !== undefined) schedule.advance(battleFrame, form, emit);
      const canAttack = schedule ? battleFrame >= schedule.nextStart : attackReady(a);
      const remainingTargets = waiting && canAttack ? targetsInRange(a) : undefined;
      const attackTargets = remainingTargets
        ? a.kit.attackTargets?.(remainingTargets, a.blocks) ?? remainingTargets
        : allowedTargets;
      if (a.pendingCast === Infinity && (attackTargets.length || a.kit.canAttackWithoutEnemies?.()) &&
          a.kit.canAttack(on) && canAttack &&
          (!on || !a.kit.deferAmmoFinish || a.ammo > 0)) {
        const ticket = a.kit.attackSkill === true && ready(a.sp, a.cost) &&
          (skill.basic?.mode !== 'nextAttack' || skillTriggerReady(a, current));
        if (ticket) recordCast(a);
        const attackStats = prepared?.frameStats ?? readStats(a, attackTargets[0] ?? 0);
        if (schedule && emit && row && form !== undefined) {
          schedule.start(battleFrame, form, row,
            { targets: attackTargets, castIndex: on || ticket ? a.casts.length - 1 : null }, emit);
          a.nextAttack = now + Math.max(0, schedule.nextStart - battleFrame) * frameStep;
        } else {
          // Finish any queued segments before falling back to a non-profile interval.
          a.attackFrames = undefined;
          const timing = attackCadence(a, attackStats, now, on || ticket, false,
            attackTargets[0] !== undefined && a.blocks.includes(attackTargets[0]));
          if (ticket) ctx.casting(a);
          ctx.attacking(a);
          a.kit.fire(actions(a, attackTargets), on || ticket, timing.emissions);
          ctx.casting(undefined);
          ctx.attacking(undefined);
          a.nextAttack = clock.snapTime(now + timing.frames / timing.tickRate);
        }
        a.attacks += 1;
        a.earliestAttackFrame = battleFrame + MIN_ATTACK_FRAMES;
        // 触发后按专属动作时长或到下一次攻击的间隔结束阻回窗口。
        if (ticket) {
          const recoveryBlock = a.kit.recoveryBlock?.(actions(a, attackTargets));
          a.since = now;
          a.end = recoveryBlock === undefined ? a.nextAttack : clock.snapTime(now + recoveryBlock);
        }
        if (on && a.kit.consumeRoundOnAttack) {
          spendAmmo(a, 1, a.kit.deferAmmoFinish);
        }
        if (!ticket && !on && skill.spType === 'INCREASE_WHEN_ATTACK') up(a, 1);
        const extraSp = a.kit.spOnAttack?.(actions(a, attackTargets), ticket) ?? 0;
        if (extraSp > 0) up(a, extraSp);
      } else if (!attackTargets.length || canAttack) schedule?.idle();
    };
    if (waiting) pending.push(resume);
    else resume();
    return current;
  };
  return {
    tick,
    resume() {
      for (const run of pending) run();
      pending.length = 0;
    },
  };
}
