// Node-only experiment. No worker or sampling path in the application.
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { once } from 'node:events';
import { prepareDamageRun } from '../src/engine/battle.ts';
import { duration, input, stream } from './swift-fixture.mjs';

const budgets = [3, 6, 12, 24, 48];
const repeats = 32;
const size = 3;
const average = xs => xs.reduce((a, b) => a + b, 0) / xs.length;
const quantile = (xs, q) => xs.toSorted((a, b) => a - b)[Math.ceil(xs.length * q) - 1];
const dps = (run, random) => [...run(random).values()].reduce((a, b) => a + b, 0) / duration;

if (isMainThread && process.argv.includes('--serial')) {
  const start = performance.now(), base = process.memoryUsage.rss();
  const run = prepareDamageRun(input);
  for (let i = 0; i < 6; i++) dps(run, stream('warmup', i, 0, 1));
  console.log({ prepareAndWarmMs: performance.now() - start });
  const times = new Map([1, ...budgets].map(n => [n, []]));
  for (let i = 0; i < 7; i++) {
    const t = performance.now();
    dps(run);
    times.get(1).push(performance.now() - t);
    const begin = performance.now();
    for (let j = 0; j < budgets.at(-1); j++) {
      dps(run, stream('trial-' + i, Math.floor(j / size), j % size, size));
      times.get(j + 1)?.push(performance.now() - begin);
    }
  }
  for (const [n, ms] of times) console.log({ n, medianMs: quantile(ms, .5) });
  console.log({ rssDeltaMiB: (process.memoryUsage.rss() - base) / 2 ** 20 });
} else if (!isMainThread) {
  const run = prepareDamageRun(input);
  for (let i = 0; i < 6; i++) dps(run, stream('warmup', i, 0, 1));
  parentPort.on('message', ({ seed, groups }) => {
    const results = [];
    for (let i = workerData.index; i < groups; i += workerData.count) {
      results.push(average(Array.from({ length: size }, (_, lane) => dps(run, stream(seed, i, lane, size)))));
    }
    parentPort.postMessage(results);
  });
  parentPort.postMessage(dps(run));
} else {
  const count = 4;
  const start = performance.now(), base = process.memoryUsage.rss();
  const pool = Array.from({ length: count }, (_, index) =>
    new Worker(new URL(import.meta.url), { workerData: { index, count } }));
  async function batch(seed, n) {
    const t = performance.now();
    const rows = (await Promise.all(pool.map(async worker => {
      const response = once(worker, 'message');
      worker.postMessage({ seed, groups: n / size });
      return (await response)[0];
    }))).flat();
    return { rows, ms: performance.now() - t };
  }
  try {
    const [[preview]] = await Promise.all(pool.map(w => once(w, 'message')));
    const startup = performance.now() - start;
    const { rows } = await batch('reference', 1536);
    const ref = average(rows);
    const se = Math.sqrt(average(rows.map(x => (x - ref) ** 2)) / (rows.length - 1));
    console.log({ preview, ref, se, startup, rssDeltaMiB: (process.memoryUsage.rss() - base) / 2 ** 20 });
    const results = new Map(budgets.map(n => [n, []]));
    for (let i = 0; i < repeats; i++) {
      for (let j = 0; j < budgets.length; j++) {
        const n = budgets[(i + j) % budgets.length];
        const { rows, ms } = await batch('trial-' + i, n);
        results.get(n).push({ ms, error: 100 * (average(rows) / ref - 1) });
      }
    }
    for (const [n, trials] of results) {
      const times = trials.map(t => t.ms), errors = trials.map(t => Math.abs(t.error));
      console.log({ n, medianMs: quantile(times, .5), p90Ms: quantile(times, .9),
        mae: average(errors), p90: quantile(errors, .9), worse: errors.filter(e => e > Math.abs(100 * (preview / ref - 1))).length });
    }
  } finally {
    await Promise.all(pool.map(w => w.terminate()));
  }
}
