// Shared synthetic event model and exact reference solvers.
import assert from 'node:assert/strict';
import { swiftProbability, SWIFT_TEAM_RECOVERY } from '../src/resolve/covenant-state.ts';

const fps = 20, refund = SWIFT_TEAM_RECOVERY * fps;
export const cases = [
  ['control', 1, 100, 40],
  ['feedback', 3, 160, 60, { feedback: true }],
  ['relay', 8, 55, 60, { feedback: true }],
  ['spread', 8, 240, 40],
  ['sync', 8, 240, 60, { sync: true }],
  ['cap', 8, 240, 60, { cap: true }],
  ['burst', 8, 240, 86, { burst: true }],
];

export function rng(s) {
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let x = Math.imul(s ^ s >>> 15, 1 | s);
    x ^= x + Math.imul(x ^ x >>> 7, 61 | x);
    return ((x ^ x >>> 14) >>> 0) / 4294967296;
  };
}

export function model(count, seconds, stacks, { sync, feedback, cap, burst } = {}) {
  const end = seconds * fps, p = swiftProbability(stacks);
  const framesOf = seconds => seconds.slice(0, count).map(x => fps * (sync ? seconds[0] : x));
  const first = framesOf([13, 7, 10, 4, 18, 12, 6, 15]);
  const length = framesOf([20, 12, 16, 8, 23, 14, 10, 18]);
  const charge = framesOf([28, 25, 33, 23, 35, 27, 22, 32]);
  // Synthetic team outputs indexed by active-skill mask. Last two slots are supports.
  const rate = Array.from({ length: 1 << count }, (_, mask) => {
    let damage = count * 2500;
    for (let i = 0; i < Math.min(count, 6); i++)
      if (mask & (1 << i)) damage += [70000, 50000, 39000, 30000, 25000, 20000][i];
    if (mask & 64) damage *= 1.65;
    if (mask & 128) damage *= 1.45;
    if (cap && damage >= 300000) return 0;
    if (burst && (mask & 199) === 199) damage += 1500000;
    return damage / end;
  });
  const initial = () => ({ times: first.slice(), mask: 0, weight: 1, t: 0, i: 0 });
  function schedule(w) {
    // Resolve deterministic starts before same-frame ends; ties by slot.
    let t = end, i = -1;
    for (let j = 0; j < count; j++) {
      const at = w.times[j];
      if (at < t || (at === t && t < end && (w.mask & (1 << i)) && !(w.mask & (1 << j)))) {
        t = at; i = j;
      }
    }
    w.t = t; w.i = i;
  }
  function advance(w, hit) {
    const { i, t } = w;
    if (w.mask & (1 << i)) {
      if (feedback && hit) {
        for (let j = 0; j < count; j++)
          if (!(w.mask & (1 << j))) w.times[j] = Math.max(t, w.times[j] - 4 * fps);
      }
      w.times[i] = t + charge[i] - (hit ? refund : 0);
    } else w.times[i] = t + length[i];
    w.mask ^= 1 << i;
    schedule(w);
  }
  const copy = w => ({ ...w, times: w.times.slice() });
  function dfs() {
    let frames = 0, leaves = 0;
    function visit(w, from) {
      const t = w.t;
      frames += t - from;
      const value = rate[w.mask] * (t - from);
      if (t === end) { leaves++; return value; }
      if (!(w.mask & (1 << w.i))) {
        advance(w, false);
        return value + visit(w, t);
      }
      const hit = copy(w);
      advance(hit, true);
      advance(w, false);
      return value + p * visit(hit, t) + (1 - p) * visit(w, t);
    }
    const w = initial();
    schedule(w);
    return { dps: visit(w, 0), frames, leaves };
  }
  // For independent clocks only: enumerate each slot's paths and integrate the
  // joint active-mask law. Nonlinear damage is applied BEFORE taking the mean.
  function factored() {
    assert(!feedback);
    const active = first.map((start, i) => {
      const diff = new Float64Array(end + 1);
      function visit(t, weight) {
        if (t >= end) return;
        const stop = Math.min(t + length[i], end);
        diff[t] += weight;
        diff[stop] -= weight;
        visit(stop + charge[i], weight * (1 - p));
        visit(stop + charge[i] - refund, weight * p);
      }
      visit(start, 1);
      for (let t = 1; t < end; t++) diff[t] += diff[t - 1];
      return diff;
    });
    let value = 0;
    const mass = new Float64Array(rate.length);
    for (let t = 0; t < end; t++) {
      mass[0] = 1;
      for (let i = 0; i < count; i++) {
        const q = active[i][t], bit = 1 << i;
        for (let j = 0; j < bit; j++) {
          mass[j + bit] = mass[j] * q;
          mass[j] *= 1 - q;
        }
      }
      for (let j = 0; j < mass.length; j++) value += mass[j] * rate[j];
    }
    return { dps: value };
  }
  function bfs(width, random) {
    const pool = [initial()];
    schedule(pool[0]);
    let from = 0, dps = 0, frames = 0, merges = 0;
    for (;;) {
      let t = end;
      for (const w of pool) t = Math.min(t, w.t);
      frames += (t - from) * pool.length;
      for (const w of pool) dps += w.weight * rate[w.mask] * (t - from);
      if (t === end) {
        assert(Math.abs(pool.reduce((sum, w) => sum + w.weight, 0) - 1) < 1e-10);
        return { dps, frames, merges };
      }
      from = t;
      // All rewards through t are final. A survivor may still owe an event at t.
      for (;;) {
        const w = pool.find(x => x.t === t);
        if (!w) break;
        if (!(w.mask & (1 << w.i))) { advance(w, false); continue; }
        const hit = copy(w);
        hit.weight *= p;
        w.weight *= 1 - p;
        advance(w, false);
        advance(hit, true);
        pool.push(hit);
        if (pool.length <= width) continue;
        let i = 0, j = 1;
        if (pool[i].weight > pool[j].weight) [i, j] = [j, i];
        for (let k = 2; k < pool.length; k++) {
          if (pool[k].weight < pool[i].weight) { j = i; i = k; }
          else if (pool[k].weight < pool[j].weight) j = k;
        }
        const total = pool[i].weight + pool[j].weight;
        if (random() * total < pool[i].weight) pool[j] = pool[i];
        pool[j].weight = total;
        pool.splice(i, 1);
        merges++;
      }
    }
  }
  function mc(width, random, shuffle = false, draws) {
    // Same rotation as bench-swift.mjs, one independent offset per draw index.
    const offsets = [], orders = [];
    let dps = 0;
    for (let lane = 0; lane < width; lane++) {
      const w = initial();
      const draw = draws?.(lane);
      schedule(w);
      let from = 0, index = 0;
      for (;;) {
        const t = w.t;
        dps += rate[w.mask] * (t - from) / width;
        if (t === end) break;
        if (draw && (w.mask & (1 << w.i))) {
          advance(w, draw(w.i, 'team') < p);
        } else if (w.mask & (1 << w.i)) {
          const u = offsets[index++] ??= random();
          let stratum = lane;
          if (shuffle) {
            // Permute independently per decision to break fixed lane correlations.
            if (!orders[index]) {
              const order = [];
              for (let i = 0; i < width; i++) {
                const j = Math.floor(random() * (i + 1));
                order[i] = order[j];
                order[j] = i;
              }
              orders[index] = order;
            }
            stratum = orders[index][lane];
          }
          advance(w, (u + stratum / width) % 1 < p);
        } else advance(w, false);
        from = t;
      }
    }
    return { dps, frames: end * width };
  }
  return { initial, schedule, copy, advance, rate, p, dfs, factored, bfs, mc, shuffled: (n, random) => mc(n, random, true), end };
}
