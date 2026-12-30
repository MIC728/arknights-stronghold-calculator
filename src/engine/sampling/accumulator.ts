import { DAMAGE_TYPES, zeroByType } from '../../domain/damage.ts';
import type { SamplingReport } from '../../domain/report.ts';
import type { RoundOptions } from '../round-output.ts';

function memberTotals() {
  return { byType: zeroByType(), models: new Map<string, { damage: number; hits: number }>() };
}

export function accumulator(slots: string[]) {
  const totals = new Map(slots.map(slot => [slot, 0]));
  const members = new Map(slots.map(slot => [slot, memberTotals()]));
  const breakdown: RoundOptions['breakdown'] = (slot, model, damage, hits) => {
    const row = members.get(slot)!;
    for (const type of DAMAGE_TYPES) row.byType[type] += damage.byType[type];
    let part = row.models.get(model);
    if (!part) row.models.set(model, part = { hits: 0, damage: 0 });
    part.damage += damage.amount;
    part.hits += hits;
  };
  return { totals, members, breakdown };
}

export interface Path {
  result: ReturnType<typeof accumulator>;
  time: number;
  cleared: boolean;
  ranges: SamplingReport['representativeRanges'];
  damage: number;
  weight: number;
  tape: number[];
}

export function summarize(paths: Path[], duration: number, method: SamplingReport['method'],
  budget: number, effectiveDraws: number) {
  const mass = paths.reduce((s, x) => s + x.weight, 0);
  const mean = (f: (x: Path) => number) => paths.reduce((s, x) => s + f(x) * x.weight, 0) / mass;
  const combatDuration = mean(x => x.time);
  const clearProbability = mean(x => Number(x.cleared));
  const meanClearDuration = clearProbability ? mean(x => x.cleared ? x.time : 0) / clearProbability : null;
  const metrics = (battleDamage: number) => ({
    battleDamage, steadyDps: combatDuration ? battleDamage / combatDuration : 0,
    battleDps: duration ? battleDamage / duration : 0,
  });
  const team = metrics(mean(x => x.damage));
  // Choose the closest clock, then damage. Ties keep the first path.
  let representativeIndex = 0;
  for (let i = 1; i < paths.length; i++) {
    const x = paths[i]!, best = paths[representativeIndex]!;
    const dt = Math.abs(x.time - combatDuration) - Math.abs(best.time - combatDuration);
    if (dt < -1e-8 || (Math.abs(dt) <= 1e-8 &&
      Math.abs(x.damage - team.battleDamage) < Math.abs(best.damage - team.battleDamage))) representativeIndex = i;
  }
  const selected = paths[representativeIndex]!;
  const reports = new Map<string, SamplingReport>();
  for (const slot of selected.result.totals.keys()) {
    const damage = mean(x => x.result.totals.get(slot)!);
    const { byType, models } = memberTotals();
    for (const x of paths) {
      const member = x.result.members.get(slot)!;
      const w = x.weight / mass;
      for (const type of DAMAGE_TYPES) byType[type] += member.byType[type] * w;
      for (const [id, part] of member.models) {
        const row = models.get(id) ?? { damage: 0, hits: 0 };
        row.damage += part.damage * w;
        row.hits += part.hits * w;
        models.set(id, row);
      }
    }
    const byModel = [...models].map(([modelId, row]) => ({ modelId, ...row, share: damage ? row.damage / damage : 0 }));
    reports.set(slot, { method, samples: paths.length, budget, effectiveDraws, representativeIndex,
      representativeCleared: selected.cleared, representativeRanges: selected.ranges,
      combatDuration, clearProbability, meanClearDuration, team,
      member: { ...metrics(damage), byType, byModel, share: team.battleDamage ? damage / team.battleDamage : 0 } });
  }
  return { reports, selected };
}
