import { kitUsesAmmo } from '../data/kits.ts';
import { getOperator } from '../data/store.ts';
import type { CovenantState } from '../domain/build.ts';
import type { Modifier } from '../domain/modifier.ts';
import type { Clock, ScenarioProfile } from '../domain/scenario.ts';
import type { TargetState } from '../domain/target.ts';
import type { TeamMember } from '../domain/team.ts';
import { coversSupportRange } from '../domain/team.ts';
import { additionalCovenantMods, receivesCovenant } from '../resolve/covenant-state.ts';
import { prepareModifiers, fold } from '../resolve/pipeline.ts';
import { clampAttackInterval } from '../time/quantize.ts';
import type { BattleStats } from './attack-driver.ts';
import type { Actor } from './battle-setup.ts';
import { EPS, ready } from './battle-state.ts';
import type { SargonTracker } from './covenant-runtime.ts';

export const sourcesInRange = (giver: TeamMember, receiver: TeamMember) =>
  giver.slotId !== receiver.slotId && coversSupportRange(giver, receiver.slotId);
export const canReceiveInspiration = (recipient: TeamMember) =>
  getOperator(recipient.build.operatorId)?.subProfessionId !== 'bard';

interface StatsContext {
  actors: readonly Actor[];
  activeMembers: readonly TeamMember[];
  actorBySlot: ReadonlyMap<string, Actor>;
  covenants: ReadonlyMap<string, CovenantState>;
  liveBonds: readonly CovenantState[];
  goldenCount: number;
  sargonTracker: SargonTracker;
  scenario: ScenarioProfile;
  clock: Clock;
  activeAt(a: Actor, t: number): boolean;
  active(a: Actor): boolean;
  time(): number;
  stack(id: string): number;
  targets(): readonly number[];
}

export function createStatsReader(ctx: StatsContext) {
  const { actors, activeMembers, actorBySlot, covenants, liveBonds, goldenCount, sargonTracker,
    scenario, clock, activeAt, active, time, stack, targets } = ctx;
  const sargon = covenants.get('sargonShip');
  const teamCovenantMods = additionalCovenantMods(covenants);
  const fieldEquipment = activeMembers.flatMap(member => member.build.equipment);
  const auraFor = (source: Actor, recipient: Actor, at: number): readonly Modifier[] => {
    const { operatorId } = recipient.member.build;
    const profession = getOperator(operatorId)?.profession ?? null;
    const inRange = coversSupportRange(source.member, recipient.member.slotId);
    const ammoSkill = kitUsesAmmo(recipient.loadout.skill.skillId);
    return source.kit.auraModifiers?.({ active: activeAt(source, at), profession, inRange, operatorId, ammoSkill }) ?? [];
  };
  const readers = new Map(actors.map(a => [a, prepareModifiers({
    build: a.member.build, operatorId: a.member.build.operatorId, scenario, goldenCount,
    deployedCount: activeMembers.length, fieldEquipment,
    covenants: liveBonds.filter(state => receivesCovenant(a.member, state)),
  })]));
  const lastFold = new Map<Actor, ReturnType<typeof fold>>();
  return (
    a: Actor,
    target: Pick<TargetState, 'flags'>,
    inspire = true,
    override?: { at: number; inSkill: boolean },
  ): BattleStats => {
    const sampleAt = override?.at ?? time();
    const m = a.member;
    const extra: Modifier[] = [
      ...a.buffs,
      ...teamCovenantMods,
      ...a.customModifiers,
    ];
    for (const { mod, start, end, decay } of a.timedBuffs.values()) {
      if (!ready(sampleAt, start) || ready(sampleAt, end)) continue;
      const value = Math.max(0, mod.v - decay * Math.floor(sampleAt - start + EPS));
      if (value > 0) extra.push({ ...mod, v: value });
    }
    const traitMods = a.kit.traitModifiers?.({
      state: m.build.state,
      at: sampleAt,
      alliesInRange: () => activeMembers.filter((x) => sourcesInRange(m, x) &&
        actorBySlot.get(x.slotId)?.alive !== false).length,
      stacks: (id) => stack(id),
      blocking: a.blocks.length > 0,
      enemyCount: targets().length,
      targetBursting: target.flags.has('elementBurst'),
    });
    if (traitMods?.length) extra.push(...traitMods);
    const receiveInspiration = canReceiveInspiration(m);
    for (const source of actors) {
      if (!source.alive) continue;
      if (source.kit.auraModifiers) extra.push(...auraFor(source, a, sampleAt));
      if (inspire && receiveInspiration && source.inspiration.length && sourcesInRange(source.member, m)) {
        extra.push(...source.inspiration);
      }
    }
    // 魔王不接受其他鼓舞，他发出的鼓舞只在对应技能窗口内存在。
    const ownBuffs = receiveInspiration ? extra : extra.filter((buff) => !buff.group?.startsWith('inspire:'));
    const inSkill = override?.inSkill ?? active(a);
    if (inSkill) ownBuffs.push(...a.kit.activeModifiers?.(a.casts.length) ?? []);
    if (inSkill && a.equipment.skillAspd !== 0) {
      ownBuffs.push({ k: 'aspd', v: a.equipment.skillAspd, src: 'equip:passive' });
    }
    if (sargonTracker.activeStacks > 0 && sargon && receivesCovenant(m, sargon)) {
      ownBuffs.push({ k: 'aspd', v: 12 * sargonTracker.activeStacks, src: 'covenant:sargonShip' });
    }
    // emptyShip 精锐 ×1.4、soloShip 生命 +60%、victoriaShip 装备门控
    // 都已下沉到 collectModifiers，两条路径共用。
    const mods = readers.get(a)!({
      at: sampleAt, extraModifiers: ownBuffs, target,
      equipmentState: { attacks: a.attacks, skillCasts: a.casts.length, inSkill, heals: a.heals },
    });
    // Always evaluate dynamic hooks. Reuse only the arithmetic, never stale provenance.
    const previous = lastFold.get(a);
    const resolved = previous && sameFoldInputs(previous.live, mods)
      ? { ...previous, live: mods } : fold(a.frame, mods, scenario.formula);
    lastFold.set(a, resolved);
    const attackInterval = inSkill ? a.kit.fixedInterval ?? resolved.interval : resolved.interval;
    const interval = clampAttackInterval(attackInterval, clock.tickRateAt(sampleAt));
    return interval === resolved.interval && interval === attackInterval
      ? resolved : { ...resolved, interval, rawAttackInterval: attackInterval };
  };
}

function sameFoldInputs(previous: readonly Modifier[], next: readonly Modifier[]) {
  if (previous.length !== next.length) return false;
  for (let i = 0; i < previous.length; i++) {
    const a = previous[i]!, b = next[i]!;
    if (a.k !== b.k || a.v !== b.v || a.damageType !== b.damageType) return false;
  }
  return true;
}
