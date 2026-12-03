import assert from 'node:assert/strict';
import test from 'node:test';
import { kichi } from '../src/attack/builtin/operators/kichi.ts';
import type { OperatorConfig } from '../src/attack/builtin/operators/types.ts';

type Strike = { scale: number; type: string; tag: string; modelId?: string };

function cfg(over: Partial<OperatorConfig> = {}): OperatorConfig {
  const index = over.index ?? 1;
  return {
    index,
    stage: 0,
    golden: true,
    moduleType: 'X',
    effects: {},
    talents: {},
    basicAttack: { damageType: 'physical', attacksWhenInactive: true, attacksWhenActive: true },
    basicSkill: index === 1
      ? { mode: 'window', intervalAdd: 0.5, attacksWhenInactive: true, attacksWhenActive: true }
      : { mode: 'window', atkPct: 60, intervalAdd: 0.7, attacksWhenInactive: true, attacksWhenActive: true },
    ...over,
  };
}

function fireOnce(kit: { fire: (ctx: never, active: boolean) => void }, active: boolean) {
  const strikes: Strike[] = [];
  const ctx = { targets: [0], attack: (_t: number, s: Strike) => { strikes.push(s); return 1; } };
  kit.fire(ctx as never, active);
  return strikes;
}

const atkPcts = (mods: readonly { k: string; v: number }[]) =>
  mods.filter((m) => m.k === 'atkPct').map((m) => m.v);

test('吉星：散射手前方一横排 ×1.5；X 模组 stage>0 改 ×1.6', () => {
  assert.equal(fireOnce(kichi(cfg({ stage: 0 })), false)[0]!.scale, 1.5);
  assert.equal(fireOnce(kichi(cfg({ stage: 1, moduleType: 'X' })), false)[0]!.scale, 1.6);
  assert.equal(fireOnce(kichi(cfg({ stage: 3, moduleType: 'X' })), false)[0]!.scale, 1.6);
  // 非 X 模组不触发 1.6。
  assert.equal(fireOnce(kichi(cfg({ stage: 1, moduleType: 'Y' })), false)[0]!.scale, 1.5);
  // 技能中同样 ×1.5/1.6。
  assert.equal(fireOnce(kichi(cfg({ stage: 1, index: 2 })), true)[0]!.scale, 1.6);
});

test('吉星：S1 每次攻击后攻击力 +20%，最多 4 层（0/20/40/60/80）', () => {
  const mech = kichi(cfg({ index: 1 }));
  mech.start?.({} as never);
  assert.deepEqual(atkPcts(mech.activeModifiers!(1)), [0]);
  const seen: number[] = [];
  // stats 在 fire 前取值：先读，再 fire，模拟引擎顺序。
  for (let i = 0; i < 5; i++) {
    seen.push(atkPcts(mech.activeModifiers!(1))[0]!);
    fireOnce(mech, true);
  }
  assert.deepEqual(seen, [0, 20, 40, 60, 80]);
  // 已封顶，继续攻击仍为 80。
  fireOnce(mech, true);
  assert.deepEqual(atkPcts(mech.activeModifiers!(1)), [80]);
});

test('吉星：S1 开技 reset 计数，S2 窗口值（atkPct 60）', () => {
  const mech = kichi(cfg({ index: 1 }));
  mech.start?.({} as never);
  fireOnce(mech, true);
  fireOnce(mech, true);
  assert.deepEqual(atkPcts(mech.activeModifiers!(1)), [40]);
  mech.start?.({} as never);
  assert.deepEqual(atkPcts(mech.activeModifiers!(1)), [0]);

  const s2 = kichi(cfg({ index: 2 }));
  const mods = s2.activeModifiers!(1);
  assert.deepEqual(atkPcts(mods), [60]);
  assert.equal(mods.find((m) => m.k === 'intervalAdd')!.v, 0.7);
});
