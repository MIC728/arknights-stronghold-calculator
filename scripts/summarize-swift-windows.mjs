// node scripts/summarize-swift-windows.mjs _scratch/serial-short.jsonl _scratch/serial-w0.jsonl [...]
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const load = file => readFileSync(file, 'utf8').trim().split(/\r?\n/).map(line => JSON.parse(line));
const short = load(process.argv[2]);
const all = process.argv.slice(3).flatMap(load);
const mean = xs => xs.reduce((a,b) => a+b,0) / xs.length;
const round = x => +x.toFixed(4);
console.log('stacks,seconds,metric,lanes,trials,reference,referenceSEpct,expectPct,maePct,p90Pct,over1pctRate,betterRate,seed12345Pct');
for (const { stacks, windows, totals } of all.filter(x => x.kind === 'expect')) {
  const rows = all.filter(x => x.stacks === stacks);
  const refs = rows.filter(x => x.kind === 'ref');
  assert.equal(new Set(refs.map(x => x.i)).size, 64);
  for (const [j, duration] of windows.entries()) {
    for (const [k, metric] of ['team', 'main'].entries()) {
      const widths = duration <= 90 && rows.some(x => x.n === 36) ? [5, 6, 8, 12, 16, 24, 36] : [5, 6, 8, 12, 16];
      for (const n of widths) {
        const tree = short.find(x => x.stacks === stacks && x.duration === duration && x.n === n);
        assert.equal(Boolean(tree), duration <= 60);
        const r = refs.map(x => x.totals[j][k]);
        const truth = tree ? tree.truth[k] : mean(r);
        const se = tree ? 0 : Math.sqrt(mean(r.map(v => (v-truth)**2)) / (r.length-1));
        const signed = x => 100 * (x / truth - 1);
        const baseline = signed(totals[j][k]);
        const trials = rows.filter(x => x.kind === 'trial' && x.n === n).sort((a,b) => a.i - b.i);
        assert.equal(new Set(trials.map(x => x.i)).size, 48);
        const values = tree ? tree.estimates.map(x => x[k]) : trials.map(x => x.totals[j][k]);
        const errors = values.map(x => Math.abs(signed(x))).sort((a,b) => a-b);
        const p90 = errors[Math.ceil(errors.length * .9)-1];
        console.log([stacks, duration, metric, n, values.length, ...[truth, 100*se/truth, baseline,
          mean(errors), p90, mean(errors.map(e => +(e > 1))),
          mean(errors.map(e => +(e + 1e-8 < Math.abs(baseline)))), signed(values[0])].map(round)].join(','));
      }
    }
  }
}
