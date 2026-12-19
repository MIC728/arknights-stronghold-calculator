// Exact control for a fight containing only one Swift roll.
import assert from 'node:assert/strict';
import { prepareRound } from '../src/engine/battle-plan.ts';
import { simulateRound } from '../src/engine/battle-round.ts';
import { prepareDamageRun } from '../src/engine/battle.ts';
import { swiftProbability } from '../src/resolve/covenant-state.ts';
import { input } from './swift-fixture.mjs';

for (const [stacks, seconds] of [[40, 55], [60, 54], [40, 60]]) {
  const member = input.team.members[0];
  const setup = { ...input, team: { members: [member] }, covenants: [{ ...input.covenants[0], stacks }],
    scenario: { ...input.scenario, phases: [{ ...input.scenario.phases[0], duration: seconds }] } };
  const plan = prepareRound(setup);
  const run = prepareDamageRun(setup);
  function trace(u) {
    let id = 0, draws = 0;
    const random = u === undefined ? undefined : () => { draws++; return u; };
    const battle = simulateRound(plan, () => ++id, { random });
    const actor = battle.members.get(member.slotId);
    assert.equal(draws, u === undefined ? 0 : 1);
    assert.equal(battle.combatDuration, seconds);
    const dps = actor.events.reduce((sum, hit) => sum + hit.amount, 0) / seconds;
    assert.ok(Math.abs(run(random).get(member.slotId) / seconds - dps) < 1e-6);
    return { casts: actor.main.casts, dps };
  }
  const preview = trace(), hit = trace(0), miss = trace(.999);
  const p = swiftProbability(stacks);
  const exact = p * hit.dps + (1 - p) * miss.dps;
  console.log({ stacks, seconds, preview, hit, miss, exact, bias: 100 * (preview.dps / exact - 1) });
  // A randomly rotated grid of three has floor(3p) successes plus one Bernoulli draw.
  const q = (3 * p) % 1;
  let mass = [1];
  for (let groups = 1; groups <= 16; groups++) {
    mass = Array.from({ length: groups + 1 }, (_, i) => (mass[i] ?? 0) * (1 - q) + (mass[i - 1] ?? 0) * q);
    if (![1, 2, 4, 8, 16].includes(groups)) continue;
    const n = 3 * groups;
    const errors = mass.map((prob, k) => ({ prob, error: 100 * Math.abs((k - groups * q) * (hit.dps - miss.dps)) / n / exact }))
      .sort((a, b) => a.error - b.error);
    let cumulative = 0;
    console.log({ n, mae: errors.reduce((s, x) => s + x.prob * x.error, 0),
      p90: errors.find(x => (cumulative += x.prob) >= .9).error,
      overOnePercent: errors.filter(x => x.error > 1).reduce((s, x) => s + x.prob, 0) });
  }
  const times = [];
  for (let i = 0; i < 60; i++) {
    const start = performance.now();
    const weighted = (p * run(() => 0).get(member.slotId) + (1 - p) * run(() => .999).get(member.slotId)) / seconds;
    assert.ok(Math.abs(weighted - exact) < 1e-6);
    if (i >= 10) times.push(performance.now() - start);
  }
  console.log({ weightedPairMedianMs: times.sort((a, b) => a - b)[24] });
}
