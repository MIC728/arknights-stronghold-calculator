import { aspdIndex, aspdStarts, clampAspd } from './aspd-breakpoints.ts';

/** Next-attack action table: exact ASPD breakpoints over discrete frame rows. */
export interface AttackActionTable {
  readonly tickRate: number;
  readonly minimumAspd: number;
  readonly maximumAspd: number;
  readonly aspdScale: number;
  readonly uniqueRows: readonly (readonly number[])[];
  readonly starts: readonly number[];
}

export function attackActionRow(table: AttackActionTable, aspd: number) {
  if (!Number.isFinite(aspd)) return;
  const clamped = clampAspd(aspd, table.minimumAspd, table.maximumAspd);
  const index = aspdIndex(aspdStarts(table, table.starts, table.aspdScale), clamped);
  return index < 0 ? undefined : table.uniqueRows[index];
}
