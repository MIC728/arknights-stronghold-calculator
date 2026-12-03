import assert from 'node:assert/strict';
import test from 'node:test';
import { cathy } from '../src/attack/builtin/operators/cathy.ts';
import type { OperatorConfig } from '../src/attack/builtin/operators/types.ts';

const cfg = (over: Partial<OperatorConfig> = {}): OperatorConfig => ({
  index: 1, stage: 0, golden: true, effects: {},
  basicAttack: { damageType: 'physical', attacksWhenInactive: true, attacksWhenActive: true },
  basicSkill: { mode: 'unsupported', attacksWhenInactive: true },
  ...over,
});

const tctx = { state: 'golden' as const, at: 0, alliesInRange: () => 0, stacks: () => 0, blocking: false };

test('cathy S1: +11% atkPct trait modifier for skill 1 only', () => {
  const s1 = cathy(cfg({ index: 1 }));
  const atkPct = s1.traitModifiers!(tctx).find((m) => m.k === 'atkPct');
  assert.equal(atkPct?.v, 11);
  assert.equal(s1.traitModifiers!(tctx).filter((m) => m.k === 'atkPct').length, 1);
  const s2 = cathy(cfg({ index: 2 }));
  assert.equal(s2.traitModifiers!(tctx).find((m) => m.k === 'atkPct'), undefined);
});

test('cathy S2: attacksWhenActive=false handled by generic canAttack', () => {
  const kit = cathy(cfg({ index: 2, basicSkill: { mode: 'window', attacksWhenInactive: true, attacksWhenActive: false } }));
  assert.equal(kit.canAttack(true), false);
  assert.equal(kit.canAttack(false), true);
  // skill 1 (unsupported) still attacks (passive), and skill 2 window suppresses attacks.
  assert.equal(cathy(cfg({ index: 1 })).canAttack(true), true);
});
