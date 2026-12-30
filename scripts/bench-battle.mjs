// node scripts/bench-battle.mjs [iterations]
// node --cpu-prof --cpu-prof-dir=_scratch scripts/bench-battle.mjs
import { DEFAULT_FORMULA, DEFAULT_ROUNDING } from '../src/index.ts';
import { members } from './bench-team.mjs';
import * as engine from '../src/engine/battle.ts';
import { calculateTeam } from '../src/engine/evaluate.ts';

const iterations = Number(process.argv[2] ?? 20);
if (!Number.isSafeInteger(iterations) || iterations < 1) throw new Error('Expected a positive iteration count');
console.log(process.version, members.map(m => m.slotId + '.s' + m.build.skillIndex).join(' '));
for (const count of [1, 8]) {
  const input = {
    team: { members: members.slice(0, count) },
    scenario: {
      phases: [{ kind: 'boss', duration: 240, tickRate: 20 }],
      target: { hp: 1e9, def: 700, res: 35 }, formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING,
    },
  };
  const runs = {
    battle: () => engine.simulateTeamBattle(input),
    reports: () => calculateTeam(input),
    totals: engine.prepareDamageRun?.(input),
  };
  for (const [name, run] of Object.entries(runs)) {
    if (!run) continue;
    const times = [];
    for (let i = -5; i < iterations; i++) {
      const start = performance.now();
      run();
      if (i >= 0) times.push(performance.now() - start);
    }
    times.sort((a, b) => a - b);
    const percentile = p => times[Math.ceil(times.length * p) - 1].toFixed(2);
    console.log(count, name, 'p50', percentile(.5), 'p95', percentile(.95), 'ms');
  }
}
