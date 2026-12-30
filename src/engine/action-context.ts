import type { GridPos, TeamMember } from '../domain/team.ts';
import { coversSupportRange } from '../domain/team.ts';
import { ready } from './battle-state.ts';
import type { BattleActions, TeamActions } from '../attack/builtin/operators/types.ts';
import type { Actor } from './battle-setup.ts';

type ActionFrame = Pick<BattleActions, 'time' | 'frameStep' | 'targets' | 'eliteTarget' | 'vortex' | 'sp'>;
export type ActionMethods = Omit<BattleActions, keyof ActionFrame>;
export type Actions = (actor: Actor, chosen?: readonly number[]) => BattleActions;

export function createActions(actors: readonly Actor[], actionMethods: (actor: Actor) => ActionMethods,
  targets: () => readonly number[], sample: (actor: Actor, targets: readonly number[]) => ActionFrame): Actions {
  // 每个干员共用方法和实时 getter，回调独立持有本次调用的帧与选中目标。
  const methodsByActor = new Map(actors.map((actor) => [actor, actionMethods(actor)]));
  return (a: Actor, chosen: readonly number[] = targets()): BattleActions => {
    const frame = sample(a, chosen);
    const context = Object.create(methodsByActor.get(a)!) as Omit<BattleActions, keyof ActionFrame>;
    return Object.assign(context, frame);
  };
}

export const relativePosition = (source: TeamMember, target?: GridPos) => {
  if (!source.pos || !target) return undefined;
  const [dr, dc] = source.facing ?? [0, 1];
  const row = target.row - source.pos.row;
  const col = target.col - source.pos.col;
  return { row: row * dc - col * dr, col: row * dr + col * dc };
};

export function createTeamActions(actors: readonly Actor[], actorBySlot: ReadonlyMap<string, Actor>,
  requestedCasts: Set<Actor>, active: (a: Actor) => boolean, up: (a: Actor, sp: number) => void,
  time: () => number) {
  return (a: Actor): TeamActions => {
    return {
      self: a.member.slotId,
      alive: a.alive,
      members: () => actors.filter((unit) => unit.alive).map((unit) => {
        const offset = relativePosition(a.member, unit.member.pos);
        return {
          slotId: unit.member.slotId,
          operatorId: unit.member.build.operatorId,
          inRange: coversSupportRange(a.member, unit.member.slotId) &&
            (a.member.alliesInRange !== undefined || !offset || a.kit.targetInRange?.(offset) !== false),
          active: active(unit),
          hasSkill: unit.cost > 0 && unit.skillType !== 'passive',
          skillReady: unit.cost > 0 && unit.skillType !== 'passive' && unit.pendingCast === Infinity &&
            ready(unit.sp, unit.cost) && ready(time(), unit.spBlockedUntil),
          spRatio: unit.maxSp > 0 ? unit.sp / unit.maxSp : 0,
          offset,
        };
      }),
      recover: (slotId, sp) => {
        const unit = actorBySlot.get(slotId);
        if (unit) up(unit, sp);
      },
      tryCast: (slotId) => {
        const unit = actorBySlot.get(slotId);
        if (!unit?.alive || unit.skillType !== 'manual' || unit.cost <= 0 || unit.kit.canCast === false ||
            unit.kit.attackSkill || unit.pendingCast !== Infinity || (active(unit) && !unit.kit.lingeringEffect) ||
            !ready(unit.sp, unit.cost) || !ready(time(), unit.spBlockedUntil)) return;
        requestedCasts.add(unit);
      },
      marked: (slotId, key, own) => {
        const holders = actorBySlot.get(slotId)?.markers.get(key);
        if (!holders) return false;
        if (own) return !ready(time(), holders.get(a) ?? -Infinity);
        for (const end of holders.values()) if (!ready(time(), end)) return true;
        return false;
      },
      mark: (slotId, key, seconds = Infinity) => {
        const unit = actorBySlot.get(slotId);
        if (!unit) return;
        let holders = unit.markers.get(key);
        if (seconds <= 0) {
          holders?.delete(a);
          return;
        }
        if (!holders) unit.markers.set(key, holders = new Map());
        holders.set(a, time() + seconds);
      },
      buff: (slotId, k, v, seconds, src, decay = 0, group) => {
        actorBySlot.get(slotId)?.timedBuffs.set(`${a.member.slotId}:${k}:${src}`,
          { mod: { k, v, src, ...(group ? { group } : {}) }, start: time(), end: time() + seconds, decay });
      },
    };
  };
}
