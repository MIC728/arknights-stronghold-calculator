import assert from 'node:assert/strict';
import test from 'node:test';
import { billro } from '../src/attack/builtin/operators/billro.ts';
import type { OperatorConfig } from '../src/attack/builtin/operators/types.ts';

const close = (a: number, b: number, tol = 1e-9) => Math.abs(a - b) < tol;
const atkPct = (mods: readonly { k: string; v: number }[]) => mods.filter((m) => m.k === 'atkPct').reduce((a, m) => a + m.v, 0);
const intervalAdd = (mods: readonly { k: string; v: number }[]) => mods.filter((m) => m.k === 'intervalAdd').reduce((a, m) => a + m.v, 0);

type Strike = { readonly scale: number; readonly type: string; readonly tag: string; readonly modelId?: string };

const cfg = (over: Partial<OperatorConfig> = {}): OperatorConfig => ({
  index: 1, stage: 1, golden: true, moduleType: 'X', effects: {}, moduleAttributes: {},
  basicAttack: { damageType: 'arts', attacksWhenInactive: false, attacksWhenActive: true },
  basicSkill: { mode: 'window', atkPct: 40, attacksWhenInactive: false, attacksWhenActive: true },
  ...over,
});

function fire(kit: ReturnType<typeof billro>, active: boolean, targets: number[] = [0]): Strike[] {
  const strikes: Strike[] = [];
  const ctx = { targets, attack: (_t: number, s: Strike) => { strikes.push(s); return 1; } };
  kit.fire(ctx as never, active);
  return strikes;
}

test('billro: 特性通常时不攻击、技能期间攻击', () => {
  const kit = billro(cfg());
  assert.equal(kit.canAttack(false), false);
  assert.equal(kit.canAttack(true), true);
});

test('billro: 技能期间群体法术命中全部 targets', () => {
  const kit = billro(cfg());
  // 非技能时不攻击由 canAttack(false)=false 保证，引擎不会调用 fire(ctx,false)。
  assert.equal(kit.canAttack(false), false);
  const hits = fire(kit, true, [0, 1, 2]);
  assert.equal(hits.length, 3);
  for (const h of hits) {
    assert.equal(h.type, 'arts');
    assert.equal(h.tag, 'skill');
    assert.ok(close(h.scale, 1));
    assert.equal(h.modelId, 'attack.normal');
  }
});

test('billro S1: kit window atkPct 40', () => {
  const kit = billro(cfg({ index: 1 }));
  assert.equal(kit.canCast, true);
  assert.ok(close(atkPct(kit.activeModifiers!(1)), 40));
});

test('billro S2: intervalAdd -0.8，无 atkPct', () => {
  const kit = billro(cfg({ index: 2, basicSkill: { mode: 'window', intervalAdd: -0.8, attacksWhenInactive: false, attacksWhenActive: true } }));
  const mods = [...(kit.activeModifiers!(1))];
  assert.ok(close(intervalAdd(mods), -0.8), `intervalAdd=${intervalAdd(mods)}`);
  assert.ok(close(atkPct(mods), 0), `atkPct=${atkPct(mods)}`);
});

test('billro S3: 近似 atkPct 100（线性递增均值）', () => {
  const kit = billro(cfg({ index: 3, basicSkill: { mode: 'window', attacksWhenInactive: false, attacksWhenActive: true } }));
  assert.ok(close(atkPct(kit.activeModifiers!(1)), 100), `atkPct=${atkPct(kit.activeModifiers!(1))}`);
});
