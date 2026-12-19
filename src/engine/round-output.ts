import type { Hit } from '../domain/damage.ts';
import type { Actor } from './battle-setup.ts';
import type { ActorTrace } from './battle-state.ts';
import type { TimedDamage } from './aggregate.ts';
import type { SettledDamage } from './target.ts';

export interface RoundOptions {
  /** 迅捷两次二元判定与六炎五选一共用逐路径回放记录。 */
  random?: ((slotId: string, kind: 'own' | 'team' | 'yan') => number) | undefined;
  observe?: (p: number, draws: number) => void;
  breakdown?: (slot: string, model: string, damage: SettledDamage, hits: number) => void;
  totals?: Map<string, number>;
}

export function createDamageRecorder(traces: Map<Actor, ActorTrace>, time: () => number,
  casting: () => Actor | undefined, attacking: () => Actor | undefined, active: (a: Actor) => boolean,
  totals?: Map<string, number>, breakdown?: RoundOptions['breakdown']) {
  if (totals) return (a: Actor, hit: Hit, damage: SettledDamage, weight: number) => {
    const slot = a.member.slotId;
    breakdown?.(slot, hit.modelId, damage, weight * (damage.hitChance ?? 1));
    totals.set(slot, (totals.get(slot) ?? 0) + damage.amount);
    return undefined;
  };
  const recordDamage = (a: Actor, hit: Hit, damage: SettledDamage, weight: number, castIndex?: number | null,
    primaryAttack = false, correlationId?: number, exclusiveRoll?: number) => {
    const entry: TimedDamage & SettledDamage & { castIndex?: number; correlationId?: number } = {
      t: time(), ...damage, modelId: hit.modelId, hitWeight: weight * (damage.hitChance ?? 1),
      ...(correlationId === undefined ? {} : { correlationId }),
      ...(exclusiveRoll === undefined ? {} : { exclusiveRoll }),
      castIndex: castIndex === null ? undefined : castIndex ?? (casting() === a || active(a) ? a.casts.length - 1 : undefined),
      primaryAttack: primaryAttack || attacking() === a && !hit.isAdditional &&
        (hit.tags.includes('attack') || hit.tags.includes('skill')),
    };
    traces.get(a)!.events.push(entry);
    return entry;
  };
  return recordDamage;
}
