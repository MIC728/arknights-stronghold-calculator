import { kitVariants } from '../src/data/kits.ts';
import { allOperators } from '../src/data/store.ts';

const roster = allOperators();
export const members = ['chen3', 'morphs', 'heyak', 'demetr', 'angel2', 'logos', 'sbell2', 'whitw2'].map((name, i) => {
  const operator = roster.find(o => o.id.endsWith('_' + name));
  const { build } = kitVariants(operator.id).filter(v => name !== 'heyak' || v.index === 2).at(-1);
  return { build, slotId: name, role: i ? 'support' : 'subject' };
});
