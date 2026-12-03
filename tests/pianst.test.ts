import assert from 'node:assert/strict';
import test from 'node:test';
import { pianst } from '../src/attack/builtin/operators/pianst.ts';
import type { OperatorConfig } from '../src/attack/builtin/operators/types.ts';

const cfg = (over: Partial<OperatorConfig> = {}): OperatorConfig => ({
  index: 1, stage: 0, golden: true, effects: {},
  basicAttack: { damageType: 'physical', attacksWhenInactive: true, attacksWhenActive: true, activeDamageType: 'arts' },
  basicSkill: { mode: 'window', atkPct: 50, attacksWhenInactive: true, attacksWhenActive: true },
  ...over,
});

type S = { type: string; scale: number; tag: string; modelId?: string; additional?: boolean };

function fire(kit: ReturnType<typeof pianst>, active: boolean, targets: number[] = [0]) {
  const hits: S[] = [];
  const ctx = { targets, attack: (_t: number, s: S) => { hits.push(s); return 1; } };
  kit.fire(ctx as never, active);
  return hits;
}

test('pianst: skill attack is arts (activeDamageType), normal attack physical', () => {
  const kit = pianst(cfg());
  const normal = fire(kit, false);
  assert.equal(normal.length, 1);
  assert.equal(normal[0]!.type, 'physical');
  const skill = fire(kit, true);
  assert.equal(skill[0]!.type, 'arts');
  assert.equal(skill[0]!.tag, 'skill');
});

test('pianst S2: skillFinished deals 1.9xATK arts to every target', () => {
  const kit = pianst(cfg({ index: 2, basicSkill: { mode: 'window', attacksWhenInactive: true, attacksWhenActive: true } }));
  const hits: S[] = [];
  const ctx = { targets: [0, 1, 2], attack: (_t: number, s: S) => { hits.push(s); return 1; } };
  kit.skillFinished!(ctx as never);
  assert.equal(hits.length, 3);
  for (const h of hits) {
    assert.equal(h.type, 'arts');
    assert.ok(Math.abs(h.scale - 1.9) < 1e-9);
    assert.equal(h.tag, 'skill');
    assert.equal(h.modelId, 'pianst.s2.explode');
  }
  // S1 does not explode on finish.
  const s1: S[] = [];
  pianst(cfg({ index: 1 })).skillFinished!({ targets: [0], attack: (_t: number, s: S) => { s1.push(s); return 1; } } as never);
  assert.equal(s1.length, 0);
});

test('pianst X module: each attack adds an extra 0.1xATK arts hit', () => {
  const kit = pianst(cfg({ stage: 1, moduleType: 'X' }));
  const normal = fire(kit, false);
  assert.equal(normal.length, 2);
  const extra = normal.find((h) => h.modelId === 'pianst.module.arts')!;
  assert.ok(extra, 'module hit missing');
  assert.equal(extra.type, 'arts');
  assert.ok(Math.abs(extra.scale - 0.1) < 1e-9);
  assert.equal(extra.additional, true);
  const skill = fire(kit, true);
  assert.equal(skill.filter((h) => h.modelId === 'pianst.module.arts').length, 1);
  // No module => no extra hit.
  assert.equal(fire(pianst(cfg()), false).length, 1);
});

test('pianst talent Echo: onHitBy counters 0.8xATK arts', () => {
  const kit = pianst(cfg());
  const hits: S[] = [];
  kit.onHitBy!({ targets: [0], attack: (_t: number, s: S) => { hits.push(s); return 1; } } as never, 0);
  assert.equal(hits.length, 1);
  assert.equal(hits[0]!.type, 'arts');
  assert.ok(Math.abs(hits[0]!.scale - 0.8) < 1e-9);
  assert.equal(hits[0]!.modelId, 'pianst.talent.echo');
});
