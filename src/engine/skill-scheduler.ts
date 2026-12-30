import type { BattleActions } from '../attack/builtin/operators/types.ts';
import type { Actions } from './action-context.ts';
import type { Actor } from './battle-setup.ts';
import { EPS, ready } from './battle-state.ts';

interface SkillContext {
  actors: readonly Actor[];
  actions: Actions;
  requestedCasts: Set<Actor>;
  skillStartNotifications: Actor[];
  afterCasts: (() => void)[];
  active(a: Actor): boolean;
  attackReady(a: Actor): boolean;
  finish(a: Actor): void;
  recoverSwift(a: Actor): void;
  targetsInRange(a: Actor): number[];
  skillTriggerReady(a: Actor, current: readonly number[]): boolean;
  notifyTeamSkillStart(a: Actor): void;
  cast(a: Actor, ctx: BattleActions): void;
  beginCast(a: Actor, delegated: boolean): void;
  up(a: Actor, sp: number): void;
  auraCtx(source: Actor, target: Actor): Parameters<NonNullable<Actor['kit']['auraSpInterval']>>[0];
}

export function createSkillScheduler(ctx: SkillContext) {
  const { actors, actions, requestedCasts, skillStartNotifications, afterCasts, active, attackReady, finish,
    recoverSwift, targetsInRange, skillTriggerReady, notifyTeamSkillStart, cast, beginCast, up, auraCtx } = ctx;
  const supportUpdateActors = actors.filter((source) => source.kit.updateSupport);
  const endAfterAttack = new Set<Actor>();
  const frameCasts: { actor: Actor; completing: boolean; delegated?: boolean }[] = [];
  const auraSources = actors.filter(source => source.kit.auraSpPerSecond);
  const periodicSpSources = actors.filter((source) => source.kit.auraSpInterval);
  const periodicSpProgress = new Map<Actor, Map<Actor, number>>();

  function schedule(now: number) {
    endAfterAttack.clear();
    frameCasts.length = 0;
    // 先结束到期窗口、发放同帧支援，再决定谁开技。命中在开技状态就绪后结算。
    for (const a of actors) {
      if (!a.alive) continue;
      const skillEnded = a.since !== Infinity && ready(now, a.end);
      const lastSkillAttack = skillEnded && a.kit.attackOnSkillEndFrame &&
        Math.abs(now - a.end) <= EPS && attackReady(a);
      if (lastSkillAttack) endAfterAttack.add(a);
      else if (skillEnded) finish(a);
      for (let i = a.swiftSkillEnds.length - 1; i >= 0; i--) {
        if (!ready(now, a.swiftSkillEnds[i]!)) continue;
        a.swiftSkillEnds.splice(i, 1);
        recoverSwift(a);
      }
      for (let i = a.buffs.length - 1; i >= 0; i--) {
        if (a.buffs[i]!.window && ready(now, a.buffs[i]!.window!.end)) a.buffs.splice(i, 1);
      }
    }
    for (const a of supportUpdateActors) {
      if (a.alive || a.kit.updateAfterDeath) a.kit.updateSupport!(actions(a, targetsInRange(a)), a.alive && active(a));
    }
    for (const a of actors) {
      if (!a.alive) continue;
      if (ready(now, a.pendingCast)) frameCasts.push({ actor: a, completing: true });
      else if (a.pendingCast === Infinity && a.kit.canCast !== false && !a.kit.attackSkill &&
          (!active(a) && !endAfterAttack.has(a) || a.kit.lingeringEffect) && ready(a.sp, a.cost)) {
        const delegated = requestedCasts.has(a);
        if (delegated || (ready(now, a.nextManualSchemeCast) && skillTriggerReady(a, targetsInRange(a)))) {
          frameCasts.push({ actor: a, completing: false, delegated });
        }
      }
    }
    requestedCasts.clear();
    for (const instant of [false, true]) {
      if (instant) {
        for (const actor of skillStartNotifications) notifyTeamSkillStart(actor);
        skillStartNotifications.length = 0;
      }
      for (const { actor, completing, delegated } of frameCasts) {
        if (Boolean(actor.kit.instant) !== instant || !actor.alive) continue;
        if (completing) {
          actor.pendingCast = Infinity;
          cast(actor, actions(actor));
        } else beginCast(actor, delegated ?? false);
      }
    }
    for (const effect of afterCasts) effect();
    afterCasts.length = 0;
    return endAfterAttack;
  }

  function recover(a: Actor, current: readonly number[], frameStep: number, elapsed: number) {
    const { skill } = a.loadout;
    if (skill.spType === 'INCREASE_WITH_TIME') {
      // 自然回技光环（铃兰「技力光环·辅助」）：同类取最高，多个同源不叠加。
      let auraSp = 0;
      for (const source of auraSources) {
        if (!source.alive) continue;
        const value = source.kit.auraSpPerSecond!(auraCtx(source, a));
        if (value > auraSp) auraSp = value;
      }
      const selfSp = a.kit.spRecoveryPerSecond?.(actions(a, current)) ?? 0;
      up(a, frameStep * (1 + a.equipment.spRegen + auraSp + selfSp));
    }
    // 自定义「每秒回技力」：与 spType 无关，按帧累加；up() 自身处理开局/技能期间不回技。
    if (a.customSpPerSecond > 0) up(a, a.customSpPerSecond * frameStep);
    if (skill.spType === 'INCREASE_WHEN_ATTACK' && periodicSpSources.length > 0) {
      let progress = periodicSpProgress.get(a);
      if (!progress) periodicSpProgress.set(a, progress = new Map());
      for (const source of periodicSpSources) {
        if (!source.alive) continue;
        const interval = source.kit.auraSpInterval!(auraCtx(source, a));
        if (interval <= 0) continue;
        // 周期始终推进，阻回只拦截发放当帧的整点技力。
        const next = (progress.get(source) ?? 0) + elapsed / interval;
        const pulses = Math.floor(next + EPS);
        progress.set(source, next - pulses);
        if (pulses > 0) up(a, pulses);
      }
    }
  }

  return { schedule, recover };
}
