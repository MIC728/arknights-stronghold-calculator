import { covenantTargetDrafts } from '../resolve/covenant-hooks.ts';
import type { CovenantState } from '../domain/build.ts';
import type { ScenarioProfile } from '../domain/scenario.ts';
import { hpForRatio } from '../domain/scenario.ts';
import type { TargetFlagDraft, TargetModifierDraft, TargetState } from '../domain/target.ts';
import { ALWAYS, targetImmune } from '../domain/target.ts';
import type { steadfastFragility } from '../resolve/covenant-state.ts';
import type { Actor, Enemy } from './battle-setup.ts';
import { isElementReady } from './element-system.ts';
import { activeTargetFlags, buildTargetTimeline } from './target.ts';
import { EPS } from './battle-state.ts';

export function createTargetReader(scenario: ScenarioProfile, actors: readonly Actor[], enemies: readonly Enemy[],
  liveBonds: readonly CovenantState[], goldenCount: number, customTargetModifiers: readonly TargetModifierDraft[],
  steady: ReturnType<typeof steadfastFragility>, activeAt: (actor: Actor, at: number) => boolean, time: () => number) {
  const targetMaxHp = hpForRatio(scenario.target);
  const targetModifierActors = actors.filter((a) => a.kit.targetModifiers);
  const covenantDrafts = covenantTargetDrafts(liveBonds, goldenCount);
  // Drafts are immutable. Replacing even one of them invalidates this target immediately.
  const previous: Array<{ states: TargetModifierDraft[]; flags: TargetFlagDraft[];
    until: number; snapshot: TargetState } | undefined> = [];
  const plain = !targetModifierActors.length && !covenantDrafts.length && !customTargetModifiers.length &&
    !steady.fallback && !steady.byTarget.size && !scenario.target.defenses?.length
    ? buildTargetTimeline(scenario.target, []).at(0) : undefined;
  return (id: number, at = time()) => {
    const enemy = enemies[id];
    if (!enemy) return buildTargetTimeline(scenario.target, []).at(at);
    if (plain && !enemy.modifiers.size && !enemy.flags.size && !enemy.erosionShred &&
        !enemy.arcaneShred && isElementReady(enemy, at, EPS)) return { ...plain, t: at };
    const states: TargetModifierDraft[] = [...enemy.modifiers.values(),
      ...covenantDrafts,
      ...customTargetModifiers,
    ];
    const hpRatio = targetMaxHp > 0 ? enemy.hp / targetMaxHp : 0;
    for (const source of targetModifierActors) {
      if (source.alive) states.push(...source.kit.targetModifiers!({ active: activeAt(source, at), hpRatio, blocked: source.blocks.includes(id) }));
    }
    if (steady.fallback) states.push(steady.fallback);
    states.push(...(steady.byTarget.get(id) ?? []));
    if (enemy.erosionShred) states.push({ k: 'defShredFlat', v: enemy.erosionShred, name: '侵蚀', src: '侵蚀', uptime: ALWAYS });
    if (enemy.arcaneShred) states.push({ k: 'resShredFlat', v: enemy.arcaneShred, name: '奥术', src: '奥术', uptime: ALWAYS });
    const flags = [...enemy.flags.values()];
    if (!isElementReady(enemy, at, EPS)) flags.push({ flag: 'elementBurst', src: '元素爆发', start: at });
    // Defense trackers can change on every hit and must always observe the query.
    const last = previous[id];
    if (last && at >= last.snapshot.t && at < last.until &&
        sameDrafts(states, last.states) && sameDrafts(flags, last.flags)) {
      return { ...last.snapshot, t: at };
    }
    const snapshot = buildTargetTimeline(scenario.target, states, flags, {
      defense: enemy.defense?.at(enemy.defenseHp ?? enemy.hp, at),
    }).at(at);
    if (!scenario.target.defenses?.length && !enemy.defense) {
      let until = Infinity;
      for (const d of [...states, ...flags]) {
        if (d.start !== undefined && d.start > at) until = Math.min(until, d.start);
        if (d.end !== undefined && d.end > at) until = Math.min(until, d.end);
      }
      previous[id] = { states, flags, snapshot, until };
    }
    return snapshot;
  };
}

/** Stat conditions inspect flags only. Never cache mutable enemy state across hits. */
export function createStatTargetReader(scenario: ScenarioProfile, enemies: readonly Enemy[], time: () => number) {
  const base = scenario.target;
  const plain = { flags: activeTargetFlags(base, [], 0) };
  return (id: number) => {
    const enemy = enemies[id];
    if (!enemy) return plain;
    const at = time();
    const burst = !isElementReady(enemy, at, EPS);
    if (!burst && !enemy.flags.size) return plain;
    const flags = activeTargetFlags(base, enemy.flags.values(), at);
    if (burst && !targetImmune(base, 'elementBurst')) flags.add('elementBurst');
    return { flags };
  };
}

function sameDrafts<T>(next: readonly T[], last: readonly T[]) {
  if (next.length !== last.length) return false;
  for (let i = 0; i < next.length; i++) if (next[i] !== last[i]) return false;
  return true;
}
