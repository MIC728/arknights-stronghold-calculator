import generated from './json/attack-cadence.json' with { type: 'json' };
import { aspdIndex, aspdStarts, clampAspd } from '../timing/aspd-breakpoints.ts';

type Form = readonly [
  baseInterval: number, tableIndex: number, matchesAttackForm: boolean, object?: string, baseQ32?: number,
  alternateTable?: number, primaryIsCombat?: boolean,
];
interface CadenceTable {
  readonly starts: readonly number[];
  readonly frames: readonly number[];
}

const forms = generated.operators as unknown as Readonly<Record<string, Readonly<Partial<Record<number, Form>>>>>;
const tables = generated.tables as unknown as readonly CadenceTable[];

/**
 * A cadence only applies to the recorded form, clock and unrounded interval.
 * Breakpoint starts are exact for any fractional ASPD; the input is clamped to
 * the table range, mirroring the client's CalculateAttackInterval clamp.
 */
export function lookupAttackCadence(operatorId: string, slot: number, tickRate: number, aspd: number, interval: number,
  combat = false) {
  if (tickRate !== generated.tickRate || !Number.isFinite(aspd) || !Number.isFinite(interval)) return;
  const clamped = clampAspd(aspd, generated.minimumAspd, generated.maximumAspd);
  const form = forms[operatorId]?.[slot];
  if (!form?.[2] || Math.abs(interval - form[0] * 100 / clamped) > 1e-8) return;
  const table = tables[form[5] !== undefined && combat !== form[6] ? form[5] : form[1]];
  if (!table) return;
  return table.frames[aspdIndex(aspdStarts(table, table.starts, generated.aspdScale), clamped)];
}
