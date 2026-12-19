// node scripts/bench-swift.mjs [groups] [workers] [seed] [groupSize]
// Only Swift is sampled. Each group has a distinct stream independent of worker assignment.
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { prepareDamageRun } from '../src/engine/battle.ts';
import { duration, input, stream } from './swift-fixture.mjs';

const mean = xs => xs.reduce((sum, x) => sum + x, 0) / xs.length;
const variance = xs => {
  const avg = mean(xs);
  return xs.reduce((sum, x) => sum + (x - avg) ** 2, 0) / (xs.length - 1);
};

if (!isMainThread) {
  const { seed, index, count, groups, size } = workerData;
  const run = prepareDamageRun(input);
  const dps = random => [...run(random).values()].reduce((sum, x) => sum + x, 0) / duration;
  for (let i = 0; i < 4; i++) dps(stream('warmup', i, 0, 1));
  parentPort.postMessage(dps());
  await once(parentPort, 'message');
  const results = [];
  for (let i = index; i < groups; i += count) {
    results.push([i, ...Array.from({ length: size }, (_, lane) => dps(stream(seed, i, lane, size)))]);
  }
  parentPort.postMessage(results);
} else {
  const groups = Number(process.argv[2] ?? 64), count = Number(process.argv[3] ?? 4);
  const seed = process.argv[4] ?? 'swift-1';
  const size = Number(process.argv[5] ?? 2);
  if (!Number.isSafeInteger(size) || size < 1) throw new Error('Expected positive group size');
  if (!Number.isSafeInteger(groups) || groups < 2 || !Number.isSafeInteger(count) || count < 1 || count > groups)
    throw new Error('Use at least 2 groups and 1..groups workers');
  const t0 = performance.now();
  const pool = Array.from({ length: count }, (_, index) => new Worker(new URL(import.meta.url), {
    workerData: { seed, index, count, groups, size },
  }));
  try {
    const [[preview]] = await Promise.all(pool.map(w => once(w, 'message')));
    const start = performance.now();
    const results = await Promise.all(pool.map(async w => {
      const pending = once(w, 'message');
      w.postMessage('run');
      return (await pending)[0];
    }));
    const ms = performance.now() - start;
    const rows = results.flat().sort((a, b) => a[0] - b[0]);
    const estimates = rows.map(row => mean(row.slice(1)));
    const marginal = mean(Array.from({ length: size }, (_, lane) => variance(rows.map(r => r[lane + 1]))));
    // Groups are independent. Individual lanes in a group are not.
    const sampled = mean(estimates);
    const relativeSE = v => Math.sqrt(v) / sampled * 100;
    console.log({ groups, size, count, seed, startupMs: start - t0, ms, worldsPerSecond: 1000 * groups * size / ms,
      preview, sampled, groupedSEPercent: relativeSE(variance(estimates) / groups),
      iidSEPercent: relativeSE(marginal / (size * groups)),
      varianceRatio: marginal > 0 ? size * variance(estimates) / marginal : null,
      digest: createHash('sha256').update(JSON.stringify(rows)).digest('hex').slice(0, 16) });
  } finally {
    await Promise.all(pool.map(w => w.terminate()));
  }
}
