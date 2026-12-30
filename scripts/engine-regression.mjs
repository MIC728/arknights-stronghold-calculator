import { createHash } from 'node:crypto';
import { DEFAULT_FORMULA, DEFAULT_ROUNDING, emptySkillScheme } from '../src/index.ts';
import { allOperators } from '../src/data/store.ts';
import { getOperatorKit, kitVariants } from '../src/data/kits.ts';
import { prepareDamageRun, simulateBattle } from '../src/engine/battle.ts';

// Stable JSON lines, one per loadout and clock. Compare before/after with git diff --no-index.
const checkTotals = process.argv.includes('--check-totals');
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const wave = { kind: 'wave', duration: 30, tickRate: 30 };
const boss = { kind: 'boss', duration: 30, tickRate: 20 };
for (const { id } of allOperators()) {
  const variants = getOperatorKit(id) ? kitVariants(id) : ['normal', 'golden'].map(state => ({
    build: { operatorId: id, state, level: 60, elite: 2, potential: 0, equipment: [], modules: [],
      skillScheme: emptySkillScheme() },
  }));
  for (const { build } of variants) {
    const subject = { slotId: 'subject', role: 'subject', build };
    for (const phases of [[wave], [boss], [wave, boss]]) {
      const target = phases.length === 1 ? { hp: 1e9, def: 0, res: 0 }
        : { hp: 1e9, def: 700, res: 35, defenses: [{ types: ['physical'], dodge: 0.25 }] };
      const scenario = { phases, target, formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING };
      const input = { team: { members: [subject] }, scenario };
      const { main, panel, events, warnings, support } = simulateBattle(input, subject);
      if (checkTotals) {
        const total = prepareDamageRun(input)().get(subject.slotId);
        const expected = events.reduce((sum, event) => sum + event.amount, 0);
        if (total !== expected) throw new Error(JSON.stringify({ id, build, phases, expected, total }));
      }
      console.log(JSON.stringify({ id, build: hash(build), clock: phases.map(p => p.tickRate),
        panel: hash(panel), casts: main.casts, events: hash(events), support: hash(support), warnings: hash(warnings) }));
    }
  }
}
