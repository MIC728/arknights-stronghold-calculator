// node scripts/bench-swift-keyed.mjs [trials] [stacks] [duration] [widths e.g. 5,7]
import { swiftProbability } from '../src/resolve/covenant-state.ts';
import assert from 'node:assert/strict';
import { prepareDamageRun } from '../src/engine/battle.ts';
import { input } from './swift-fixture.mjs';
import { shuffledDraws } from './swift-strata.mjs';

const trials = Number(process.argv[2] ?? 32), stacks = Number(process.argv[3] ?? 40);
const duration = Number(process.argv[4] ?? 240);
const run = prepareDamageRun({ ...input, covenants: [{ ...input.covenants[0], stacks }],
  scenario: { ...input.scenario, phases: [{ ...input.scenario.phases[0], duration }] } });
const mean = xs => xs.reduce((a,b) => a + b, 0) / xs.length;
const quantile = (xs, q) => xs.toSorted((a,b) => a-b)[Math.ceil(xs.length * q) - 1];
const subject = input.team.members[0].slotId;
function batch(n, seed, keyed) {
  const start = performance.now(), draws = shuffledDraws(n, seed, keyed);
  let team = 0, main = 0;
  for (let i = 0; i < n; i++) {
    const totals = run(seed === null ? undefined : draws(i));
    for (const amount of totals.values()) team += amount;
    main += totals.get(subject);
  }
  return { team: team / n / duration, main: main / n / duration, ms: performance.now() - start };
}
// Enumerate short fights by replay. Each prefix is completed with misses,
// then each as-yet-unfixed draw in that suffix is tried as the first hit.
function enumerate() {
  const p = swiftProbability(stacks);
  const subjectValues = new Set();
  let mass = 0, team = 0, main = 0, leaves = 0;
  function visit(prefix, weight) {
    let draws = 0;
    const totals = run(() => prefix[draws++] ?? 1 - Number.EPSILON);
    assert(draws <= 12 && draws >= prefix.length);
    for (let i = prefix.length; i < draws; i++) {
      visit([...prefix, 0], weight * p);
      prefix.push(1 - Number.EPSILON);
      weight *= 1 - p;
    }
    subjectValues.add(totals.get(subject) / duration);
    leaves++;
    mass += weight;
    for (const amount of totals.values()) team += weight * amount;
    main += weight * totals.get(subject);
  }
  visit([], 1);
  assert(Math.abs(1 - mass) < 1e-10);
  console.log({ leaves, subjectValues: [...subjectValues].slice(0, 3), distinct: subjectValues.size, team: team / duration, main: main / duration });
  return { team: team / duration, main: main / duration };
}
function estimate() {
  const ref = Array.from({ length: 32 }, (_, i) => batch(12, 98271 + 13331 * i, true));
  const targets = {};
  for (const name of ['team', 'main']) {
    const values = ref.map(x => x[name]);
    const target = targets[name] = mean(values);
    const se = Math.sqrt(mean(values.map(x => (x - target) ** 2)) / (values.length - 1));
    console.log({ name, stacks, duration, target, se });
  }
  return targets;
}
const targets = duration <= 54 ? enumerate() : estimate();
const widths = (process.argv[5] ?? '3,4,6,8,12').split(',').map(Number);
assert(widths.every(n => Number.isSafeInteger(n) && n > 1));
const configs = [[1, false], ...widths.flatMap(n => [[n, false], [n, true]])];
const data = configs.map(() => []);
for (let i = 0; i < trials; i++) {
  for (let j = 0; j < configs.length; j++) {
    const k = (i + j) % configs.length;
    const [n, keyed] = configs[k];
    data[k].push(batch(n, n === 1 ? null : 12345 + Math.imul(i, 0x9e3779b9), keyed));
  }
}
console.table(data.map((rows, k) => {
  const [n, keyed] = configs[k];
  const out = { n, keyed, ms: Math.round(quantile(rows.map(r => r.ms), .5)) };
  for (const [name, target] of Object.entries(targets)) {
    assert(target > 0);
    const errors = rows.map(r => Math.abs(100 * (r[name] / target - 1)));
    out[name] = +mean(errors).toFixed(3);
    out[name + 'P90'] = +quantile(errors, .9).toFixed(3);
  }
  return out;
}));
