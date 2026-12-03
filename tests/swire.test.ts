import assert from 'node:assert/strict';
import test from 'node:test';
import { swire } from '../src/attack/builtin/operators/swire.ts';
import type { OperatorConfig } from '../src/attack/builtin/operators/types.ts';

const close = (a: number, b: number, tol = 1e-9) => Math.abs(a - b) < tol;

type Strike = { readonly scale: number; readonly type: string; readonly tag: string; readonly modelId?: string };

const cfg = (over: Partial<OperatorConfig> = {}): OperatorConfig => ({
  index: 1,
  stage: 0,
  golden: true,
  effects: {},
  moduleAttributes: {},
  basicAttack: { damageType: 'physical', attacksWhenInactive: true, attacksWhenActive: true },
  basicSkill: { mode: 'unsupported', attacksWhenInactive: true },
  ...over,
});

function fireScales(kit: { fire: (ctx: never, active: boolean) => void }, active: boolean): Strike[] {
  const strikes: Strike[] = [];
  const ctx = { targets: [0], attack: (_t: number, s: Strike) => { strikes.push(s); return 1; } };
  kit.fire(ctx as never, active);
  return strikes;
}

const traitCtx = { state: 'golden' as const, at: 0, alliesInRange: () => 0, stacks: () => 0, blocking: false };
const atkPct = (mods: readonly { k: string; v: number }[]) => mods.filter((m) => m.k === 'atkPct').reduce((a, m) => a + m.v, 0);

test('诗怀雅：普攻 scale ×1.2，X 模组 ×1.3', () => {
  const noMod = fireScales(swire(cfg()), false);
  assert.equal(noMod.length, 1);
  assert.ok(close(noMod[0]!.scale, 1.2), `normal=${noMod[0]!.scale}`);
  assert.equal(noMod[0]!.modelId, 'attack.normal');

  const withMod = fireScales(swire(cfg({ stage: 1, moduleType: 'X' })), false);
  assert.ok(close(withMod[0]!.scale, 1.3), `normal=${withMod[0]!.scale}`);
});

test('诗怀雅：天赋常驻 atkPct 10；S1 额外 +10，S2 额外 +17', () => {
  const kit1 = swire(cfg({ index: 1 }));
  assert.equal(atkPct(kit1.traitModifiers!(traitCtx)), 10);
  assert.ok(close(atkPct(kit1.activeModifiers!(1)), 10), 'S1 额外 +10');

  const kit2 = swire(cfg({ index: 2, basicSkill: { mode: 'window', atkPct: 50, attacksWhenInactive: true, attacksWhenActive: true } }));
  // generic 给 50 + 模型额外 17 = 67。
  assert.ok(close(atkPct(kit2.activeModifiers!(1)), 67), `S2 atkPct=${atkPct(kit2.activeModifiers!(1))}`);
});

test('诗怀雅：S1 可施放，S2 技能中普攻仍按教官倍率', () => {
  assert.equal(swire(cfg({ index: 1 })).canCast, true);
  const s2 = swire(cfg({ index: 2, basicSkill: { mode: 'window', atkPct: 50, attacksWhenInactive: true, attacksWhenActive: true } }));
  const active = fireScales(s2, true);
  assert.equal(active.length, 1);
  assert.ok(close(active[0]!.scale, 1.2), `active=${active[0]!.scale}`);
  assert.equal(active[0]!.tag, 'skill');
});
