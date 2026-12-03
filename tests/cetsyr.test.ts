import assert from 'node:assert/strict';
import test from 'node:test';
import {
  calculate, createKitBuild, DEFAULT_FORMULA, DEFAULT_ROUNDING,
} from '../src/index.ts';
import type { OperatorBuild, ScenarioProfile, TeamMember } from '../src/index.ts';
import { activeCovenants, coreBonds, receivesCovenant } from '../src/resolve/covenant-state.ts';
import { kitMechanicsFor } from '../src/attack/builtin/operators/registry.ts';

const build = (operatorId: string, state: 'normal' | 'golden' = 'golden'): OperatorBuild => ({
  operatorId, state, elite: 2, level: state === 'golden' ? 60 : 1,
  modules: [], potential: 0, equipment: [], skillScheme: { mode: 'auto', rules: [] },
});

const member = (operatorId: string, covenantIds?: readonly string[]): TeamMember => ({
  slotId: operatorId, role: 'support', build: build(operatorId),
  ...(covenantIds ? { covenantIds } : {}),
});

const scenario: ScenarioProfile = {
  phases: [{ kind: 'boss', tickRate: 20, duration: 120 }],
  formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING, target: { hp: 1e9, def: 300, res: 30 },
};

test('魔王吃全部大盟约户口，但不自动吃小盟约；精准要 3 人才对远程生效', () => {
  const cetsyr = member('char_4134_cetsyr');
  const yan = [cetsyr, member('char_455_nothin', ['yanShip']), member('char_325_bison', ['yanShip'])];
  const yanStates = activeCovenants(yan, [], 0, 'auto');
  assert.equal(yanStates.get('yanShip')?.active, true);
  assert.equal(yanStates.get('yanShip')?.contributors, 2);
  assert.equal(receivesCovenant(cetsyr, yanStates.get('yanShip')!), true);
  for (const id of coreBonds) {
    assert.equal(receivesCovenant(cetsyr, { id, active: true, contributors: 3, stacks: 0 }), true, id);
  }

  const two = [cetsyr, member('char_367_swllow', ['preciShip']), member('char_1027_greyy2', ['preciShip'])];
  const twoStates = activeCovenants(two, [], 0, 'auto');
  assert.equal(twoStates.get('preciShip')?.active, true);
  assert.equal(receivesCovenant(cetsyr, twoStates.get('preciShip')!), false, '2 精准只有一档，魔王不吃');

  const threeStates = activeCovenants([...two, member('char_4211_snhunt', ['preciShip'])], [], 0, 'auto');
  assert.equal(receivesCovenant(cetsyr, threeStates.get('preciShip')!), true, '3 精准对全部远程生效');

  assert.equal(receivesCovenant(cetsyr, { id: 'raidShip', active: true, contributors: 2, stacks: 0 }), false);
});

test('魔王 X 模组 +8% 按 100% 覆盖，不依赖 alliesInRange', () => {
  const withModule = kitMechanicsFor('cetsyr')({ index: 2, stage: 3, effects: {} });
  const mods = withModule.traitModifiers!({
    state: 'golden', at: 0, alliesInRange: () => 0, stacks: () => 0, blocking: false,
  });
  assert.deepEqual(mods.map((m) => [m.k, m.v]), [['atkPct', 8]]);

  const withoutModule = kitMechanicsFor('cetsyr')({ index: 2, stage: 0, effects: {} });
  assert.deepEqual(withoutModule.traitModifiers!({
    state: 'golden', at: 0, alliesInRange: () => 0, stacks: () => 0, blocking: false,
  }), []);
});

test('魔王 S3 只加生命上限，精锐切换不改变 DPS；S2 攻击鼓舞才改变', () => {
  const subject: TeamMember = { slotId: 's', role: 'subject', build: build('char_4133_logos', 'normal') };
  const run = (state: 'normal' | 'golden', skill: 2 | 3) => calculate({
    team: { members: [subject, { slotId: 'c', role: 'support', build: createKitBuild('char_4134_cetsyr', state, skill) }] },
    scenario, bucketSeconds: 0,
  });
  const s3n = run('normal', 3).metrics.battleDps;
  const s3g = run('golden', 3).metrics.battleDps;
  assert.ok(Math.abs(s3g - s3n) < 1e-9, `S3 只加生命，DPS 不应变化：${s3n} vs ${s3g}`);
  assert.ok(run('golden', 2).metrics.battleDps > run('normal', 2).metrics.battleDps);
});
