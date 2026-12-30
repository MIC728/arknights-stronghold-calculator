import type { PanelSnapshot } from '../domain/report.ts';
import type { Actor } from './battle-setup.ts';
import type { TimedDamage } from './aggregate.ts';
import type { SettledDamage } from './target.ts';
import type { SkillTrace, TracedBuff } from './panel-snapshot.ts';

export const EPS = 1e-8;
export const ready = (t: number, when: number) => t + EPS >= when;

export interface ActorTrace {
  readonly events: (TimedDamage & SettledDamage & { castIndex?: number })[];
  readonly skillTraces: Map<number, SkillTrace>;
  readonly lastFrameBuffs: TracedBuff[];
  readonly lastFrameDebuffs: TracedBuff[];
  panelStart?: PanelSnapshot;
  panelSkill?: PanelSnapshot;
  panelMid?: number;
}

export function createTraces(actors: readonly Actor[]) {
  return new Map<Actor, ActorTrace>(actors.map((actor) => [actor, {
    events: [], skillTraces: new Map(), lastFrameBuffs: [], lastFrameDebuffs: [],
  }]));
}
