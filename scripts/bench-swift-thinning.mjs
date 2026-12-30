// node scripts/bench-swift-thinning.mjs [trials] [seed]
import assert from 'node:assert/strict';
import { cases, model, rng } from './swift-model.mjs';
import { shuffledDraws } from './swift-strata.mjs';

const trials = Number(process.argv[2] ?? 1024), seed = Number(process.argv[3] ?? 12345);
assert(Number.isSafeInteger(trials) && trials >= 100 && Number.isSafeInteger(seed));

// Replay nodes are all random decisions, synthetic nodes can also be starts.
const isRoll = w => w.node ? true : Boolean(w.mask & (1 << w.i));

// Sample the entire live pool without replacement. Common inclusion correction
// cancels in the final ratio, so leave original path weights untouched.
function uniform(pool, width, random) {
  for (let i = pool.length; i > width; i--) pool[Math.floor(random() * i)] = pool[i - 1];
  pool.length = width;
}

// Systematic sampling with inclusion min(1, weight / step). Keep heavy paths
// exactly and compensate each sampled light path by its inclusion probability.
function proportional(pool, width, random) {
  let mass = pool.reduce((sum, w) => sum + w.weight, 0);
  let first = 0;
  for (;;) {
    const step = mass / (width - first);
    let i = first;
    while (i < pool.length && pool[i].weight <= step) i++;
    if (i === pool.length) break;
    mass -= pool[i].weight;
    [pool[first], pool[i]] = [pool[i], pool[first]];
    first++;
  }
  const step = mass / (width - first);
  let target = random() * step, sum = 0, out = first;
  for (let i = first; i < pool.length; i++) {
    const w = pool[i];
    sum += w.weight;
    if (sum > target) {
      w.weight = step;
      pool[out++] = w;
      target += step;
    }
  }
  assert.equal(out, width);
  pool.length = width;
}

function thin(m, width, seed, mode) {
  const random = rng(seed), pool = [m.initial()];
  m.schedule(pool[0]);
  pool[0].past = 0;
  let from = 0, frames = 0, online = 0, cuts = 0;
  for (;;) {
    let t = m.end;
    for (const w of pool) t = Math.min(t, w.t);
    frames += (t - from) * pool.length;
    let mass = 0, square = 0, total = 0, current = 0;
    for (const w of pool) {
      const gain = (m.rate ? m.rate[w.mask] * (t - from) : m.gain(w, t));
      w.past += gain;
      current += w.weight * gain;
      total += w.weight * w.past;
      mass += w.weight;
      square += w.weight ** 2;
    }
    online += current / mass;
    if (t === m.end) {
      if (mode === 'pps') assert(Math.abs(mass - 1) < 1e-10);
      return { dps: mode === 'raw' ? total / mass : online, frames, cuts, ess: mass ** 2 / square };
    }
    from = t;
    // Resolve one roll per world per pass. Simultaneous rolls need another
    // pass with dt=0, so even a simultaneous 8-slot expiry needs <= 2N states.
    const n = pool.length;
    for (let i = 0; i < n; i++) {
      const w = pool[i];
      while (w.t === t && !isRoll(w)) m.advance(w, false);
      if (w.t !== t) continue;
      const hit = m.copy(w);
      hit.weight *= m.p;
      w.weight *= 1 - m.p;
      m.advance(w, false);
      m.advance(hit, true);
      pool.push(hit);
    }
    if (pool.length > width) {
      cuts++;
      if (mode === 'pps') proportional(pool, width, random);
      else uniform(pool, width, random);
    }
  }
}

// Draw N shuffled lanes. Only clone on actual disagreement. Each lane belongs
// to exactly one group; random rows are generated lazily at the first request.
function shared(m, width, seed, mode) {
  const draws = shuffledDraws(width, seed, true);
  const lanes = Array.from({ length: width }, (_, i) => draws(i));
  const initial = m.initial();
  m.schedule(initial);
  let frames = 0, splits = 0, squares = 0;
  function visit(w, from, group, weight) {
    let value = 0;
    for (;;) {
      const t = w.t;
      frames += t - from;
      value += (m.rate ? m.rate[w.mask] * (t - from) : m.gain(w, t)) * weight;
      from = t;
      if (t === m.end) {
        squares += weight ** 2 / group.length;
        return value;
      }
      if (!isRoll(w)) { m.advance(w, false); continue; }
      if (group.length === 1) { m.advance(w, group[0](w.i, 'team') < m.p); continue; }
      const hit = [], miss = [];
      for (const draw of group) (draw(w.i, 'team') < m.p ? hit : miss).push(draw);
      // With >=2 lanes, reserve at least one for each outcome. Allocation
      // only depends on group size, and each child retains exact probability.
      if (mode === 'quota') {
        const k = Math.max(1, Math.min(group.length - 1, Math.round(m.p * group.length)));
        while (hit.length < k) hit.push(miss.pop());
        while (hit.length > k) miss.push(hit.pop());
      }
      if (!hit.length || !miss.length) { m.advance(w, !miss.length); continue; }
      const fraction = (mode === 'quota' || (mode === 'first' && splits === 0)) ? m.p : hit.length / group.length;
      splits++;
      const other = m.copy(w);
      m.advance(w, true);
      m.advance(other, false);
      return value + visit(w, t, hit, weight * fraction) + visit(other, t, miss, weight * (1 - fraction));
    }
  }
  const dps = visit(initial, 0, lanes, 1);
  return { dps, frames, ess: 1 / squares };
}

const methods = ['raw', 'online', 'pps', 'shared', 'first', 'quota', 'mc'];
function bench(name, m, truth, widths) {
  for (const width of widths) {
    let matched = width;
    for (const method of [...methods, 'matched']) {
      const run = i => {
        const s = seed + Math.imul(i, 0x9e3779b9);
        if (method === 'mc' || method === 'matched') {
          const n = method === 'mc' ? width : matched;
          return m.mc(n, undefined, false, shuffledDraws(n, s, true));
        }
        if (method === 'shared' || method === 'first' || method === 'quota') return shared(m, width, s, method);
        return thin(m, width, s, method);
      };
      assert.deepEqual(run(0), run(0));
      let bias = 0, mae = 0, work = 0, ess = 0, cuts = 0;
      const errors = [];
      for (let i = 0; i < trials; i++) {
        const r = run(i);
        const e = 100 * (r.dps / truth - 1);
        assert(Number.isFinite(e) && r.frames <= width * m.end);
        if (r.cuts === 0) assert(Math.abs(e) < 1e-8);
        errors.push(Math.abs(e));
        bias += e; mae += Math.abs(e); work += r.frames / m.end;
        ess += r.ess ?? (method === 'matched' ? matched : width); cuts += r.cuts ?? 0;
      }
      // Give MC at most the mean raw frame budget, rounded down.
      if (method === 'raw') matched = Math.max(1, Math.floor(work / trials + 1e-9));
      errors.sort((a,b) => a - b);
      const avg = x => +(x / trials).toFixed(3);
      const q = p => +errors[Math.ceil(trials * p) - 1].toFixed(3);
      const times = [];
      for (let rep = 0; rep < 5; rep++) {
        const start = performance.now();
        for (let i = 0; i < 64; i++) run(i);
        times.push((performance.now() - start) * 1000 / 64);
      }
      const us = +times.sort((a,b) => a - b)[2].toFixed(2);
      console.log(JSON.stringify({ name, width, method, us, bias: avg(bias), mae: avg(mae), p90: q(.9),
        p99: q(.99), work: avg(work), ess: avg(ess), cuts: avg(cuts) }));
    }
  }
}

if (process.argv.includes('--replay')) {
  const { replay } = await import('./swift-replay.mjs');
  for (const { name, m, truth } of replay()) bench(name, m, truth, [4, 5, 8, 12, 16]);
} else {
  for (const [name, ...args] of cases) {
    const m = model(...args);
    const truth = (args[0] === 8 && !args[3]?.feedback ? m.factored() : m.dfs()).dps;
    bench(name, m, truth, [4, 8, 16]);
  }
}
