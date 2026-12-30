import type { SamplingQuality } from '../../domain/calculate-input.ts';

// Columns correspond to <=60, <=120, <=180 and longer eight-member fights.
// Never feed wall time into this decision: replay must be device independent.
const budgets = {
  low: [6, 5, 3, 3],
  medium: [12, 12, 8, 6],
  high: [24, 24, 16, 12],
} as const;

export function sampleBudget(quality: SamplingQuality, seconds: number, members: number, draws: number, probability: number) {
  const cost = seconds * (0.5 + 0.5 * Math.min(8, members) / 8);
  const tier = cost <= 60 ? 0 : cost <= 120 ? 1 : cost <= 180 ? 2 : 3;
  // Keep at least one exact-tree attempt possible for up to three probe draws.
  const minimum = draws <= 3 ? 2 ** draws : 0;
  const base = budgets[quality][tier];
  // Small grids benefit from aligning the fractional success count (e.g. 41% × 5).
  const costOf = (n: number) => {
    const q = (probability * n) % 1;
    return q * (1 - q) / (n * n);
  };
  const aligned = base === 6 && costOf(5) < costOf(6) ? 5 : base;
  return Math.max(minimum, aligned);
}
