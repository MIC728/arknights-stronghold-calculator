// Offline accuracy sweep. Each independent seed runs all lanes serially.
// node scripts/bench-swift-windows.mjs [job index] [job count] > shard.jsonl
import assert from 'node:assert/strict';
import { prepareRound } from '../src/engine/battle-plan.ts';
import { simulateRound } from '../src/engine/battle-round.ts';
import { prepareDamageRun } from '../src/engine/battle.ts';
import { input } from './swift-fixture.mjs';
import { shuffledDraws } from './swift-strata.mjs';

const shard = Number(process.argv[2] ?? 0), count = Number(process.argv[3] ?? 1);
assert(Number.isInteger(count) && Number.isInteger(shard) && shard >= 0 && shard < count);
const windows = [30, 45, 54, 55, 60, 75, 90, 120, 150, 180, 210, 240];
const extra = process.argv.includes('--extra');
const widths = extra ? [24, 36] : [5, 6, 8, 12, 16];
if (extra) windows.splice(windows.indexOf(90)+1);
const subject = input.team.members[0].slotId;
for (const stacks of [40, 60]) {
  const setup = { ...input, scenario: { ...input.scenario, phases: [{ ...input.scenario.phases[0], duration: windows.at(-1) }] }, covenants: [{ ...input.covenants[0], stacks }] };
  const plan = prepareRound(setup);
  function measure(n, seed, validate = false) {
    const draws = shuffledDraws(n, seed, true);
    const totals = windows.map(() => [0, 0]);
    for (let lane = 0; lane < n; lane++) {
      let id = 0;
      const tape = [];
      const draw = draws(lane);
      const random = seed === null ? undefined : validate ? (slot, kind) => {
        const u = draw(slot, kind);
        tape.push([slot, kind, u]);
        return u;
      } : draw;
      const result = simulateRound(plan, () => ++id, { random });
      assert.equal(result.combatDuration, windows.at(-1));
      for (const [slot, { events }] of result.members) {
        let i = 0, sum = 0;
        for (let j = 0; j < windows.length; j++) {
          while (i < events.length && events[i].t < windows[j] - 1e-8) sum += events[i++].amount;
          totals[j][0] += sum / windows[j] / n;
          if (slot === subject) totals[j][1] += sum / windows[j] / n;
        }
        assert.equal(i, events.length);
      }
      if (validate) {
        assert.equal(n, 1);
        for (const [j, duration] of windows.entries()) {
          const run = prepareDamageRun({ ...setup, scenario: { ...setup.scenario,
            phases: [{ ...setup.scenario.phases[0], duration }] } });
          let pos = 0;
          const damage = run(seed === null ? undefined : (slot, kind) => {
            const [s, k, u] = tape[pos++];
            assert.equal(slot, s); assert.equal(kind, k);
            return u;
          });
          const team = [...damage.values()].reduce((a,b) => a+b, 0);
          for (const [k, v] of [team, damage.get(subject)].entries())
            assert(Math.abs(v / duration - totals[j][k]) < 1e-6, JSON.stringify({ stacks, seed, duration, k, v, totals: totals[j] }));
        }
      }
    }
    return totals;
  }
  if (!extra && !shard) {
    for (const seed of [12345, 8888]) measure(1, seed, true);
    console.log(JSON.stringify({ stacks, windows, kind: 'expect', totals: measure(1, null, true) }));
  }
  if (process.argv.includes('--validate')) continue;
  for (const kind of extra ? ['trial'] : ['ref', 'trial']) {
    const repeats = kind === 'ref' ? 64 : 48;
    for (let i = shard; i < repeats; i += count) {
      const seed = kind === 'ref' ? 98271 + 13331 * i : 12345 + Math.imul(i, 0x9e3779b9);
      for (const n of kind === 'ref' ? [16] : widths)
        console.log(JSON.stringify({ stacks, kind, i, n, totals: measure(n, seed) }));
    }
  }
}
