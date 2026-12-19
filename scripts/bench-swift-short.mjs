// Exhaustive short-window reference and 4096 serial shuffled trials via replay.
import { replay } from './swift-replay.mjs';
import { shuffledDraws } from './swift-strata.mjs';
for (const stacks of [40, 60]) {
  for (const duration of [30, 45, 54, 55, 60]) {
    const tree = replay(duration, stacks);
    for (const n of [5, 6, 8, 12, 16, 24, 36]) {
      const estimates = Array.from({ length: 4096 }, (_, i) => tree.map(({ m }) =>
        m.mc(n, undefined, true, shuffledDraws(n, 12345 + Math.imul(i, 0x9e3779b9), true)).dps));
      console.log(JSON.stringify({ stacks, duration, n, truth: tree.map(x => x.truth), estimates }));
    }
  }
}
