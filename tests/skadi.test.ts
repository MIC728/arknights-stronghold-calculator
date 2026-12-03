import assert from 'node:assert/strict';
import test from 'node:test';
import { skadi } from '../src/attack/builtin/operators/skadi.ts';
import type { OperatorConfig } from '../src/attack/builtin/operators/types.ts';

const cfg = (over: Partial<OperatorConfig> = {}): OperatorConfig => ({
  index: 1,
  stage: 0,
  golden: true,
  effects: {},
  moduleAttributes: {},
  basicAttack: { damageType: 'physical', attacksWhenInactive: true, attacksWhenActive: true },
  basicSkill: { mode: 'window', atkPct: 34, aspd: 35, attacksWhenInactive: true, attacksWhenActive: true },
  ...over,
});

const traitCtx = (over: Partial<{ at: number; blocking: boolean }> = {}) => ({
  state: 'golden' as const, at: 0, alliesInRange: () => 0, stacks: () => 0, blocking: false, ...over,
});

const atkPctTotal = (mods: readonly { k: string; v: number }[]) =>
  mods.filter((m) => m.k === 'atkPct').reduce((a, m) => a + m.v, 0);

test('skadi: talent 深海掠食者 self atkPct 14', () => {
  for (const index of [1, 2, 3] as const) {
    const kit = skadi(cfg({ index }));
    assert.equal(kit.traitModifiers!(traitCtx()).find((m) => m.k === 'atkPct')?.v, 14, `index=${index}`);
  }
});

test('skadi: S1 window handled by generic (atkPct 34 + aspd 35)', () => {
  const kit = skadi(cfg({ index: 1, basicSkill: { mode: 'window', atkPct: 34, aspd: 35, attacksWhenInactive: true, attacksWhenActive: true } }));
  const mods = kit.activeModifiers!(1);
  assert.equal(mods.find((m) => m.k === 'atkPct')?.v, 34);
  assert.equal(mods.find((m) => m.k === 'aspd')?.v, 35);
});

test('skadi: S2 atkPct +120 within 25s, drops to talent 14 after', () => {
  const kit = skadi(cfg({ index: 2, basicSkill: { mode: 'unsupported', attacksWhenInactive: true } }));
  assert.equal(atkPctTotal(kit.traitModifiers!(traitCtx({ at: 0 }))), 134);
  assert.equal(atkPctTotal(kit.traitModifiers!(traitCtx({ at: 24.9 }))), 134);
  assert.equal(atkPctTotal(kit.traitModifiers!(traitCtx({ at: 25 }))), 14);
  assert.equal(atkPctTotal(skadi(cfg({ index: 1 })).traitModifiers!(traitCtx({ at: 0 }))), 14);
});

test('skadi: S3 canCast and activeModifiers atkPct 100', () => {
  const kit = skadi(cfg({ index: 3, basicSkill: { mode: 'unsupported', attacksWhenInactive: true } }));
  assert.equal(kit.canCast, true);
  assert.equal(kit.activeModifiers!(1).find((m) => m.k === 'atkPct')?.v, 100);
  assert.equal(kit.activeModifiers!(1).filter((m) => m.k === 'atkPct').length, 1);
  const s2 = skadi(cfg({ index: 2, basicSkill: { mode: 'unsupported', attacksWhenInactive: true } }));
  assert.equal(s2.activeModifiers!(1).find((m) => m.k === 'atkPct'), undefined);
});

test('skadi: X module blocked-target damageMult x1.15 (physical)', () => {
  const kit = skadi(cfg({ moduleType: 'X', stage: 1 }));
  const off = kit.traitModifiers!(traitCtx({ blocking: false })).find((m) => m.k === 'damageMult');
  assert.equal(off, undefined);
  const on = kit.traitModifiers!(traitCtx({ blocking: true })).find((m) => m.k === 'damageMult');
  assert.equal(on?.v, 1.15);
  assert.equal(on?.damageType, 'physical');
  assert.equal(
    skadi(cfg({ moduleType: 'Y', stage: 1 })).traitModifiers!(traitCtx({ blocking: true })).find((m) => m.k === 'damageMult'),
    undefined,
  );
});