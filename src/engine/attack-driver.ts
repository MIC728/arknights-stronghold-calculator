import { lookupAttackCadence } from '../data/attack-cadence.ts';
import type { Clock } from '../domain/scenario.ts';
import type { fold } from '../resolve/fold.ts';
import { attackFrameRow, AttackFrameSchedule } from '../timing/attack-frame-schedule.ts';
import type { Actor } from './battle-setup.ts';

export type BattleStats = ReturnType<typeof fold> & { readonly rawAttackInterval?: number };

type Timing = Actor['kit']['frameAttack'];

export function selectFrameProfile(timing: Timing, rate: number) {
  if (timing?.profile.tickRate === rate) return timing.profile;
  if (timing?.alternateProfile?.tickRate === rate) return timing.alternateProfile;
}

export function createAttackCadence(clock: Clock) {
  return (a: Actor, s: BattleStats, at: number, inSkill: boolean, useProfile = true,
    combat = a.blocks.length > 0) => {
    const tickRate = clock.tickRateAt(at);
    const nativeInterval = s.rawAttackInterval ?? s.interval;
    const timing = a.kit.frameAttack;
    const profile = selectFrameProfile(timing, tickRate);
    const row = timing && profile && (useProfile || !timing.emit)
      ? attackFrameRow(profile, timing.form(inSkill), s.aspd, nativeInterval)
      : undefined;
    if (row) return { frames: row[0], tickRate, source: 'profile', emissions: row[4] } as const;
    const tableFrames = !inSkill || a.kit.fixedInterval === undefined
      ? lookupAttackCadence(a.member.build.operatorId, inSkill ? a.loadout.index : 0, tickRate, s.aspd, nativeInterval, combat)
      : undefined;
    if (tableFrames !== undefined) return { frames: tableFrames, tickRate, source: 'table', emissions: undefined } as const;
    const frames = Math.ceil(clock.snapInterval(s.interval, at) * tickRate - 1e-9);
    return { frames, tickRate, source: 'formula', emissions: undefined } as const;
  };
}

// 跨帧率时旧计时器的帧单位失效，保留 nextAttack 的绝对时间门槛。
export function prepareAttackFrame(a: Actor, rate: number, on: boolean,
  readStats: () => BattleStats, ready: boolean) {
  const timing = a.kit.frameAttack;
  const profile = timing?.emit && selectFrameProfile(timing, rate);
  if (a.attackFrames?.profile !== profile) a.attackFrames = undefined;
  const frameStats = profile ? readStats() : undefined;
  const form = timing?.form(on);
  const interval = frameStats?.rawAttackInterval ?? frameStats?.interval;
  const row = profile && frameStats && form !== undefined && interval !== undefined
    ? a.attackFrames ? a.attackFrames.resolveRow(form, frameStats.aspd, interval)
      : attackFrameRow(profile, form, frameStats.aspd, interval)
    : undefined;
  if (profile && row && !a.attackFrames && ready) a.attackFrames = new AttackFrameSchedule(profile);
  return { schedule: a.attackFrames, frameStats, form, row };
}
