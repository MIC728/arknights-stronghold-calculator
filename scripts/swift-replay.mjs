// Build the complete draw tree once. Sampling is by draw depth, not frame.
// Only terminal DPS is observable here, so online and raw are identical.
import assert from 'node:assert/strict';
import { prepareDamageRun } from '../src/engine/battle.ts';
import { swiftProbability } from '../src/resolve/covenant-state.ts';
import { input } from './swift-fixture.mjs';

export function replay(duration = 54, stacks = 60) {
  const p = swiftProbability(stacks);
  const run = prepareDamageRun({ ...input, covenants: [{ ...input.covenants[0], stacks }],
    scenario: { ...input.scenario, phases: [{ ...input.scenario.phases[0], duration }] } });
  const root = {}, subject = input.team.members[0].slotId;
  const means = { team: 0, main: 0 };
  let leaves = 0, depth = 0, mass = 0;
  function visit(prefix, weight) {
    let node = root, i = 0;
    const totals = run((slot, kind) => {
      const key = slot + '/' + kind;
      if (node.key) assert.equal(node.key, key);
      node.key = key;
      const hit = prefix[i++] ?? false;
      node = node[hit] ??= {};
      return hit ? 0 : .999;
    });
    assert(i <= 12 && i >= prefix.length);
    depth = Math.max(depth, i);
    for (let j = prefix.length; j < i; j++) {
      visit([...prefix, true], weight * p);
      prefix.push(false);
      weight *= 1 - p;
    }
    assert(!node.result);
    node.result = { main: totals.get(subject) / duration,
      team: [...totals.values()].reduce((a, b) => a + b, 0) / duration };
    for (const key of Object.keys(means)) means[key] += weight * node.result[key];
    mass += weight;
    leaves++;
  }
  visit([], 1);
  if (duration === 54 && stacks === 60) assert.equal(leaves, 192);
  assert(Math.abs(mass - 1) < 1e-10);
  console.error({ duration, stacks, leaves, depth, means });
  return Object.keys(means).map(key => {
    const end = depth + 1;
    const schedule = w => {
      w.t = w.node.result ? end : w.level;
      w.i = w.node.key;
    };
    const m = {
      p, end, schedule, initial: () => ({ node: root, weight: 1, level: 0 }),
      copy: w => ({ ...w }),
      advance(w, hit) { w.node = w.node[hit]; w.level++; schedule(w); },
      gain: (w, t) => t === end ? w.node.result[key] : 0,
      mc(width, _, shuffle, draws) {
        let dps = 0;
        for (let i = 0; i < width; i++) {
          const draw = draws(i);
          let node = root;
          while (!node.result) node = node[draw(node.key, 'team') < p];
          dps += node.result[key] / width;
        }
        return { dps, frames: width * end };
      },
    };
    return { name: key, m, truth: means[key] };
  });
}
