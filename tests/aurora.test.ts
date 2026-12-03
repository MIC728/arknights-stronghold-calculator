import assert from 'node:assert/strict';
import test from 'node:test';
import { aurora } from '../src/attack/builtin/operators/aurora.ts';
import type { OperatorConfig } from '../src/attack/builtin/operators/types.ts';

const close = (a: number, b: number, tol = 1e-9) => Math.abs(a - b) < tol;
const atkPct = (mods: readonly { k: string; v: number }[]) => mods.filter((m) => m.k === 'atkPct').reduce((a, m) => a + m.v, 0);
const intervalAdd = (mods: readonly { k: string; v: number }[]) => mods.filter((m) => m.k === 'intervalAdd').reduce((a, m) => a + m.v, 0);

type Strike = { readonly scale: number; readonly type: string; readonly tag: string; readonly modelId?: string };

const cfg = (over: Partial<OperatorConfig> = {}): OperatorConfig => ({
  index: 2, stage: 1, golden: true, moduleType: 'X', effects: {}, moduleAttributes: {},
  basicAttack: { damageType: 'physical', attacksWhenInactive: true, attacksWhenActive: true },
  basicSkill: { mode: 'unsupported', attacksWhenInactive: true },
  ...over,
});

function fire(kit: ReturnType<typeof aurora>, active: boolean): Strike[] {
  const strikes: Strike[] = [];
  const ctx = { targets: [0], attack: (_t: number, s: Strike) => { strikes.push(s); return 1; } };
  kit.fire(ctx as never, active);
  return strikes;
}

test('aurora S1: 不施放（固守家园），普攻照常', () => {
  const kit = aurora(cfg({ index: 1 }));
  assert.equal(kit.canCast, false);
  assert.equal(kit.canAttack(false), true);
  assert.equal(kit.activeModifiers!(1).length, 0);
  const hits = fire(kit, false);
  assert.equal(hits.length, 1);
  assert.equal(hits[0]!.type, 'physical');
  assert.equal(hits[0]!.modelId, 'attack.normal');
});

test('aurora S2: canCast、9 发弹药、每发消耗', () => {
  const kit = aurora(cfg({ index: 2 }));
  assert.equal(kit.canCast, true);
  assert.equal(kit.rounds, 9);
  assert.equal(kit.consumeRoundOnAttack, true);
});

test('aurora S2: atkPct 60 + intervalAdd 0.25', () => {
  const kit = aurora(cfg({ index: 2 }));
  const mods = [...(kit.activeModifiers!(1))];
  assert.ok(close(atkPct(mods), 60), `atkPct=${atkPct(mods)}`);
  assert.ok(close(intervalAdd(mods), 0.25), `intervalAdd=${intervalAdd(mods)}`);
});

test('aurora S2: 技能中攻击为物理、tag skill', () => {
  const kit = aurora(cfg({ index: 2 }));
  const hits = fire(kit, true);
  assert.equal(hits.length, 1);
  assert.equal(hits[0]!.type, 'physical');
  assert.equal(hits[0]!.tag, 'skill');
});
