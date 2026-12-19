import type { BattleActions } from '../attack/builtin/operators/types.ts';
import { kitRestartsShorterAttack } from '../data/kits.ts';
import type { Clock, ScenarioProfile } from '../domain/scenario.ts';
import { phaseSpans } from '../time/clock.ts';
import { expiryOffset } from '../timing/buff-expiry.ts';
import { q32FromFloat } from '../timing/attack-timing-math.ts';
import type { Actions } from './action-context.ts';
import type { Actor } from './battle-setup.ts';
import type { ActorTrace } from './battle-state.ts';

// 卫戍方案成功代开后跳过接下来的十次扫描，第十一次才能重试。
const MANUAL_SKILL_RETRY_SECONDS = 2.2;

interface LifecycleContext {
  clock: Clock;
  scenario: ScenarioProfile;
  actions: Actions;
  traces: ReadonlyMap<Actor, ActorTrace>;
  afterCasts: (() => void)[];
  swiftActive: boolean;
  active(actor: Actor): boolean;
  recordCast(actor: Actor, deferNotification?: boolean): void;
  recoverSwift(actor: Actor): void;
  casting(actor: Actor | undefined): void;
  time(): number;
}

export function createSkillLifecycle(context: LifecycleContext) {
  const { clock, actions, traces, afterCasts, swiftActive, active, recordCast, recoverSwift, casting, time } = context;
  const phases = phaseSpans(context.scenario);
  const windowEnd = (a: Actor, mount: number, duration: number) => {
    const timing = a.kit.frameAttack;
    if (timing?.modeBuff === 'afterBuffTick') {
      const phase = phases.find(p => mount >= p.start && mount < p.end);
      if (phase?.kind === 'boss' && phase.tickRate === 20 && timing.profile.tickRate === 20) {
        a.lateModeMount = mount;
        const ticks = expiryOffset(Number(q32FromFloat(duration)), timing.profile.step, 'next');
        const end = mount + ticks / phase.tickRate;
        // A continuous window crossing a rate boundary still uses the legacy clock.
        if (end <= phase.end + 1e-8 || phase === phases.at(-1)) return clock.snapTime(end);
      }
    }
    return clock.snapTime(mount + duration);
  };
  const finish = (a: Actor, complete = true) => {
    const now = time();
    if (a.since === Infinity) return;
    a.windows.push({ start: a.since, end: now, castIndex: a.casts.length - 1, complete });
    a.since = Infinity;
    a.kit.skillFinished?.(actions(a));
    if (complete && !a.kit.lingeringEffect) recoverSwift(a);
  };
  const cast = (a: Actor, ctx: BattleActions) => {
    const now = time();
    const skill = a.loadout.skill;
    if (a.kit.lingeringEffect && active(a)) finish(a);
    recordCast(a, !a.kit.instant);
    casting(a);
    a.kit.start?.(ctx);
    const skillExtend = a.kit.skillExtend?.(ctx) ?? 0;
    const recoveryBlock = a.kit.recoveryBlock?.(ctx) ?? 0;
    if (recoveryBlock > 0) a.spBlockedUntil = Math.max(a.spBlockedUntil, now + recoveryBlock);
    casting(undefined);
    const afterCast = a.kit.afterCast;
    const resetAttack = a.kit.resetAttackOnCast ?? (kitRestartsShorterAttack(skill.skillId) ? 'afterInterval' : undefined);
    if (afterCast || !a.kit.instant && resetAttack === 'afterInterval') {
      afterCasts.push(() => {
        const current = actions(a);
        if (!a.kit.instant && resetAttack === 'afterInterval') {
          a.nextAttack = clock.snapTime(now + current.attackPeriod);
        }
        casting(a);
        afterCast?.(current);
        casting(undefined);
      });
    }
    if (a.kit.instant) {
      if (swiftActive && recoveryBlock > 0) a.swiftSkillEnds.push(now + recoveryBlock);
      else recoverSwift(a);
      return;
    }
    if (a.kit.lingeringEffect && swiftActive) {
      if (recoveryBlock > 0) a.swiftSkillEnds.push(now + recoveryBlock);
      else recoverSwift(a);
    }
    a.since = now;
    a.end = skill.duration > 0 ? windowEnd(a, now, skill.duration + skillExtend) : Infinity;
    a.ammo = a.kit.rounds ?? 0;
    if (resetAttack === true) {
      a.nextAttack = now;
    }
    // 技能释放完成（a.end 已确定）：窗口型鼓舞等由干员自己的 cast 钩子处理。
    a.kit.cast?.(actions(a));
    const trace = traces.get(a);
    if (trace && trace.panelMid === undefined) {
      trace.panelMid = a.end === Infinity ? a.since : (a.since + a.end) / 2;
    }
  };
  const beginCast = (a: Actor, delegated: boolean) => {
    const now = time();
    const ctx = actions(a);
    if (a.kit.canStart?.(ctx) === false) return;
    if (a.skillType === 'manual' && !delegated) a.nextManualSchemeCast = now + MANUAL_SKILL_RETRY_SECONDS;
    if (a.kit.castWindup) a.pendingCast = now + a.kit.castWindup;
    else cast(a, ctx);
  };

  return { finish, cast, beginCast };
}
