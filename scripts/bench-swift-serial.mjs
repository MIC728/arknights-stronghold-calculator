// Run timing alone, without competing benchmarks.
import { calculateTeam } from '../src/index.ts';
import { prepareDamageRun } from '../src/engine/battle.ts';
import { input } from './swift-fixture.mjs';
import { shuffledDraws } from './swift-strata.mjs';

const extra = process.argv.includes('--extra');
const configs = extra ? [[54, 60], [90, 40]] : [ [54, 60], [90, 40], [180, 60], [240, 40] ];
const quantile = (xs, q) => Math.round(xs.toSorted((a,b) => a-b)[Math.ceil(xs.length*q)-1]);
for (const [duration, stacks] of configs) {
  const setup = { ...input, covenants: [{ ...input.covenants[0], stacks }],
    scenario: { ...input.scenario, phases: [{ ...input.scenario.phases[0], duration }] } };
  const results = new Map();
  for (let i = -3; i < 12; i++) {
    const t = performance.now();
    calculateTeam(setup);
    const report = performance.now() - t;
    // Measure independent expectation summary separately from the combined path.
    const e = performance.now();
    prepareDamageRun(setup)();
    const expected = performance.now() - e;
    const widths = extra ? [24, 36] : [5, 6, 8, 12, 16];
    const record = (name, ms) => {
      if (i < 0) return;
      if (!results.has(name)) results.set(name, []);
      results.get(name).push(ms);
    };
    record('report', report);
    record('expectation', expected);
    for (let j = 0; j < (i < 0 ? 1 : widths.length); j++) {
      const n = widths[(i + j + 2 * widths.length) % widths.length];
      const start = performance.now();
      const run = prepareDamageRun(setup);
      const draws = shuffledDraws(n, 12345 + Math.imul(i, 0x9e3779b9), true);
      const sums = new Map();
      for (let lane = 0; lane < n; lane++) {
        for (const [slot, total] of run(draws(lane))) sums.set(slot, (sums.get(slot) ?? 0) + total / n);
      }
      const ms = performance.now() - start;
      record('mc' + n, ms);
      record('report+mc' + n, report + ms);
    }
  }
  for (const [name, xs] of results) console.log(duration, stacks, name, xs.length, quantile(xs, .5), quantile(xs, .9));
}
