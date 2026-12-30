import assert from 'node:assert/strict';
import test from 'node:test';
import {
  calculateTeam, createKitBuild, DEFAULT_FORMULA, DEFAULT_ROUNDING,
} from '../src/index.ts';
import { kitParamsFor } from '../src/attack/builtin/operators/registry.ts';
import type { ScenarioProfile } from '../src/index.ts';

const scenario: ScenarioProfile = {
  phases: [{ kind: 'boss', tickRate: 20, duration: 60 }],
  formula: DEFAULT_FORMULA,
  rounding: DEFAULT_ROUNDING,
  target: { hp: 1e9, def: 300, res: 30 },
};

test('华法琳 S2 瞬发开技，默认把 15 秒加攻给首个范围内队友（R4 +45% / R7 +60%）', () => {
  const eyja = createKitBuild('char_180_amgoat', 'golden', 3);
  const solo = calculateTeam({
    team: { members: [{ slotId: 'a', role: 'subject', build: eyja }] },
    scenario,
    bucketSeconds: 0,
  });
  const withR4 = calculateTeam({
    team: {
      members: [
        { slotId: 'a', role: 'subject', build: eyja },
        { slotId: 'w', role: 'support', build: createKitBuild('char_171_bldsk', 'normal', 2) },
      ],
    },
    scenario,
    bucketSeconds: 0,
  });
  const withR7 = calculateTeam({
    team: {
      members: [
        { slotId: 'a', role: 'subject', build: eyja },
        { slotId: 'w', role: 'support', build: createKitBuild('char_171_bldsk', 'golden', 2) },
      ],
    },
    scenario,
    bucketSeconds: 0,
  });

  const soloDmg = solo.get('a')!.metrics.battleDamage;
  const r4Dmg = withR4.get('a')!.metrics.battleDamage;
  const r7Dmg = withR7.get('a')!.metrics.battleDamage;
  assert.ok(r4Dmg > soloDmg, `R4 (${r4Dmg}) 应高于无华法琳 (${soloDmg})`);
  assert.ok(r7Dmg > r4Dmg, `R7 (${r7Dmg}) 应高于 R4 (${r4Dmg})`);
});

test('华法琳 S2 可通过 s2Target 参数指定吃拐队友', () => {
  const eyja = createKitBuild('char_180_amgoat', 'golden', 3);
  const buffB = calculateTeam({
    team: {
      members: [
        { slotId: 'a', role: 'subject', build: eyja },
        { slotId: 'b', role: 'subject', build: eyja },
        { slotId: 'w', role: 'support', build: { ...createKitBuild('char_171_bldsk', 'golden', 2), params: { s2Target: 'b' } } },
      ],
    },
    scenario,
    bucketSeconds: 0,
  });
  const buffA = calculateTeam({
    team: {
      members: [
        { slotId: 'a', role: 'subject', build: eyja },
        { slotId: 'b', role: 'subject', build: eyja },
        { slotId: 'w', role: 'support', build: { ...createKitBuild('char_171_bldsk', 'golden', 2), params: { s2Target: 'a' } } },
      ],
    },
    scenario,
    bucketSeconds: 0,
  });

  assert.ok(buffB.get('b')!.metrics.battleDamage > buffB.get('a')!.metrics.battleDamage);
  assert.ok(buffA.get('a')!.metrics.battleDamage > buffA.get('b')!.metrics.battleDamage);
  assert.equal(buffB.get('b')!.metrics.battleDamage, buffA.get('a')!.metrics.battleDamage);
});

test('华法琳 S2 参数声明为 member 下拉且仅在 S2 展示', () => {
  const params = kitParamsFor('bldsk', 1);
  assert.equal(params.length, 1);
  assert.equal(params[0]!.key, 's2Target');
  assert.equal(params[0]!.kind, 'member');
  assert.equal(params[0]!.skillIndex, 2);
});
