import generated from './json/attack-cadence.json' with { type: 'json' };

type Form = readonly [baseInterval: number, tableIndex: number, matchesAttackForm: boolean];
const forms = generated.operators as unknown as Readonly<Record<string, Readonly<Partial<Record<number, Form>>>>>;

/** A cadence only applies to the recorded form, clock and unrounded interval. */
export function lookupAttackCadence(operatorId: string, slot: number, tickRate: number, aspd: number, interval: number) {
  if (tickRate !== generated.tickRate || !Number.isInteger(aspd) ||
      aspd < generated.minimumAspd || aspd > generated.maximumAspd || !Number.isFinite(interval)) return;
  const form = forms[operatorId]?.[slot];
  if (!form?.[2] || Math.abs(interval - form[0] * 100 / aspd) > 1e-8) return;
  return generated.tables[form[1]]?.[aspd - generated.minimumAspd];
}
