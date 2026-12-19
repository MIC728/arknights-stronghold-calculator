import { createHash } from 'node:crypto';
import { DEFAULT_FORMULA, DEFAULT_ROUNDING } from '../src/index.ts';
import { members } from './bench-team.mjs';

export const duration = 240;
export const input = {
  team: { members }, covenantMode: 'manual',
  covenants: [{ id: 'swiftShip', active: true, contributors: 2, stacks: 40 }],
  scenario: {
    phases: [{ kind: 'boss', duration, tickRate: 20 }],
    target: { hp: 1e9, def: 700, res: 35 }, formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING,
  },
};

export function stream(seed, group, lane, size) {
  let block = 0, offset = 32, bytes;
  return () => {
    if (offset === 32) {
      bytes = createHash('sha256').update([seed, group, block++].join('/')).digest();
      offset = 0;
    }
    const u = (bytes.readUInt32LE(offset) + 0.5) / 2 ** 32;
    offset += 4;
    // Two lanes are antithetic. Larger groups use independently rotated strata per draw.
    if (size === 2) return lane ? 1 - u : u;
    return (u + lane / size) % 1;
  };
}
