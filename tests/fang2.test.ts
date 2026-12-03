import assert from 'node:assert/strict';
import test from 'node:test';
import { fang2 } from '../src/attack/builtin/operators/fang2.ts';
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

const traitCtx = (over: Partial<{ at: number; blocking: boolean }> = {}) => ({
  state: 'golden' as const, at: 0, alliesInRange: () => 0, stacks: () => 0, blocking: false, ...over,
});

function fireScales(kit: { fire: (ctx: never, active: boolean) => void }, active: boolean,
  targets: number[] = [0]): Strike[] {
  const strikes: Strike[] = [];
  const ctx = { targets, attack: (_t: number, s: Strike) => { strikes.push(s); return 1; } };
  kit.fire(ctx as never, active);
  return strikes;
}

test('fang2：常态普攻单体 physical scale 1', () => {
  const kit = fang2(cfg());
  const hits = fireScales(kit, false);
  assert.equal(hits.length, 1);
  assert.ok(close(hits[0]!.scale, 1));
  assert.equal(hits[0]!.type, 'physical');
  assert.equal(hits[0]!.tag, 'attack');
  assert.equal(hits[0]!.modelId, 'attack.normal');
});

test('fang2：S1 为 attackSkill + chargeCount 2，激活时对目标结算双段 scale 1.5', () => {
  const kit = fang2(cfg({ index: 1, basicSkill: { mode: 'nextAttack', atkScale: 1.5, damageType: 'physical', chargeCount: 2 } }));
  assert.equal(kit.attackSkill, true);
  assert.equal(kit.chargeCount, 2);

  const s1 = fireScales(kit, true);
  assert.equal(s1.length, 2, 'S1 应两段');
  for (const s of s1) {
    assert.ok(close(s.scale, 1.5), `scale=${s.scale}`);
    assert.equal(s.type, 'physical');
    assert.equal(s.tag, 'skill');
    assert.equal(s.modelId, 'fang2.s1');
  }
});

test('fang2：S2 常驻 traitModifiers atkPct 95，且不可主动施放（PASSIVE）', () => {
  const kit = fang2(cfg({ index: 2 }));
  assert.equal(kit.canCast, false);
  assert.equal(kit.traitModifiers!(traitCtx()).find((m) => m.k === 'atkPct')?.v, 95);
  // 非 S2 时不注入该常驻加成。
  const s1 = fang2(cfg({ index: 1 }));
  assert.equal(s1.traitModifiers!(traitCtx()).find((m) => m.k === 'atkPct'), undefined);
});

test('fang2：S2 对全部目标结算（群攻），单发倍率 1', () => {
  const kit = fang2(cfg({ index: 2 }));
  const hits = fireScales(kit, false, [0, 1]);
  assert.equal(hits.length, 2);
  for (const s of hits) {
    assert.ok(close(s.scale, 1));
    assert.equal(s.modelId, 'attack.normal');
  }
});

test('fang2：X 模组固定攻速注入 traitModifiers aspd', () => {
  const kit = fang2(cfg({ moduleType: 'X', stage: 1, moduleAttributes: { atk: 40, attack_speed: 3 } }));
  const aspd = kit.traitModifiers!(traitCtx()).find((m) => m.k === 'aspd');
  assert.equal(aspd?.v, 3);
  assert.equal(aspd?.src, 'module:fang2');

  const kit3 = fang2(cfg({ moduleType: 'X', stage: 3, moduleAttributes: { atk: 65, attack_speed: 5 } }));
  assert.equal(kit3.traitModifiers!(traitCtx()).find((m) => m.k === 'aspd')?.v, 5);

  // 无模组不注入攻速。
  assert.equal(fang2(cfg()).traitModifiers!(traitCtx()).find((m) => m.k === 'aspd'), undefined);
});