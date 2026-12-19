// node scripts/bench-swift-bfs.mjs [trials] [seed]
// Synthetic reward model. Time is in frames; integrate constant DPS between events.
import { shuffledDraws } from './swift-strata.mjs';
import assert from 'node:assert/strict';
import { cases, model, rng } from './swift-model.mjs';

const trials = Number(process.argv[2] ?? 1024), seed = Number(process.argv[3] ?? 12345);
assert(Number.isSafeInteger(trials) && trials >= 100 && Number.isSafeInteger(seed));
const compareKeys = process.argv.includes('--keys');
const widths = compareKeys ? [3, 4, 6, 8, 12, 16] : [4, 8, 16];
const close = (a, b) => assert(Math.abs(a / b - 1) < 1e-9, [a, b].join(' vs '));
for (const sync of [true, false]) {
  const check = model(3, 110, 60, { sync });
  const truth = check.dfs();
  close(check.factored().dps, truth.dps);
  close(check.bfs(truth.leaves, () => assert.fail()).dps, truth.dps);
}
function timing(run, n) {
  for (let i = 0; i < 10; i++) run(i);
  const times = [];
  for (let j = 0; j < 5; j++) {
    const t = performance.now();
    for (let i = 0; i < n; i++) run(i);
    times.push(1000 * (performance.now() - t) / n);
  }
  return +times.sort((a, b) => a - b)[2].toFixed(2);
}
console.log({ trials, seed, node: process.version });
for (const [name, ...args] of cases) {
  const m = model(...args);
  const exact = args[0] === 8 && !args[3]?.feedback ? m.factored : m.dfs;
  const ref = exact();
  console.log(name, ref, 'us', timing(exact, args[0] === 8 ? 2 : 10));
  const rows = [];
  for (const width of widths) {
    for (const method of compareKeys ? ['global', 'actor'] : ['bfs', 'mc', 'shuffled']) {
      const run = i => {
        const s = seed + Math.imul(i, 0x9e3779b9);
        return compareKeys ? m.mc(width, undefined, false, shuffledDraws(width, s, method === 'actor'))
          : m[method](width, rng(s));
      };
      let bias = 0, mae = 0, square = 0, work = 0, merges = 0;
      const errors = [];
      for (let i = 0; i < trials; i++) {
        const result = run(i);
        const e = 100 * (result.dps / ref.dps - 1);
        errors.push(Math.abs(e));
        bias += e; mae += Math.abs(e); square += e * e;
        work += result.frames / m.end; merges += result.merges ?? 0;
        if (method === 'bfs' && result.merges === 0) close(result.dps, ref.dps);
      }
      errors.sort((a,b) => a - b);
      const avg = sum => +(sum / trials).toFixed(3);
      rows.push({ width, method, bias: avg(bias), mae: avg(mae), p90: +errors[Math.ceil(trials * .9) - 1].toFixed(3),
        rmse: +Math.sqrt(square / trials).toFixed(3), work: avg(work), merges: avg(merges),
        us: timing(run, 100) });
    }
  }
  console.table(rows);
}
