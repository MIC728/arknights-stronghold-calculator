import assert from 'node:assert/strict';
import test from 'node:test';
import { kjera } from '../src/attack/builtin/operators/kjera.ts';
import type { OperatorConfig } from '../src/attack/builtin/operators/types.ts';

type Strike = { scale: number; type: string; tag: string; modelId?: string };

function cfg(over: Partial<OperatorConfig> = {}): OperatorConfig {
  const index = over.index ?? 1;
  return {
    index,
    stage: 0,
    golden: true,
    moduleType: 'Y',
    effects: {},
    talents: {},
    basicAttack: { damageType: 'arts', attacksWhenInactive: true, attacksWhenActive: true },
    basicSkill: index === 1
      ? { mode: 'window', atkPct: 60, attacksWhenInactive: true, attacksWhenActive: true }
      : { mode: 'window', atkPct: 40, attacksWhenInactive: true, attacksWhenActive: true },
    ...over,
  };
}

/** 连续 fire，收集每击 scale（每 hit 单独进出）。 */
function fireScales(kit: { fire: (ctx: never, active: boolean) => void }, active: boolean, n = 1, target = 0, initial: Strike[] = []) {
  const strikes = initial;
  const ctx = { targets: [target], attack: (_t: number, s: Strike) => { strikes.push(s); return 1; } };
  for (let i = 0; i < n; i++) kit.fire(ctx as never, active);
  return strikes;
}

test('耶拉：浮游单元同目标叠层序列 0.2/0.35/…，切换目标重置', () => {
  const mech = kjera(cfg());
  const scales = fireScales(mech, false, 4).map((s) => s.scale);
  assert.deepEqual(scales.map((v) => Number(v.toFixed(4))), [0.2, 0.35, 0.5, 0.65]);
  // 切换目标从 init 重来。
  const after = fireScales(mech, false, 1, 1).map((s) => s.scale);
  assert.deepEqual(after.map((v) => Number(v.toFixed(4))), [0.2]);
  // 再切回原目标也重置。
  const back = fireScales(mech, false, 1, 0).map((s) => s.scale);
  assert.deepEqual(back.map((v) => Number(v.toFixed(4))), [0.2]);
  assert.ok(fireScales(mech, false, 1)[0]!.modelId === 'attack.normal');
});

test('耶拉：无模组上限 1.1 / 6 层，Y 模组 1.2 / 7 层', () => {
  const noModule = kjera(cfg({ stage: 0 }));
  const capBase = fireScales(noModule, false, 10);
  assert.equal(Number(capBase[capBase.length - 1]!.scale.toFixed(4)), 1.1);

  const mod = kjera(cfg({ stage: 1 }));
  const capMod = fireScales(mod, false, 10);
  assert.equal(Number(capMod[capMod.length - 1]!.scale.toFixed(4)), 1.2);
  // 第 8 击起封顶 1.2（0.2 + 0.15×7 = 1.25 → 1.2）。
  const s9 = fireScales(kjera(cfg({ stage: 3 })), false, 9);
  assert.equal(Number(s9[8]!.scale.toFixed(4)), 1.2);
  assert.equal(Number(s9[6]!.scale.toFixed(4)), 1.1); // 第 7 击 0.2+0.15×6=1.1
});

test('耶拉：S2 额外单元按每次攻击多结算 1 段，额外段 modelId=kjera.s2 各自叠层', () => {
  const mech = kjera(cfg({ index: 2 }));
  const strikes = fireScales(mech, true, 1);
  assert.equal(strikes.length, 2);
  assert.deepEqual(strikes.map((s) => s.modelId), ['attack.normal', 'kjera.s2']);
  assert.deepEqual(strikes.map((s) => Number(s.scale.toFixed(4))), [0.2, 0.35]);
  // 下一击继续取 0.5 / 0.65。
  const next = fireScales(mech, true, 1);
  assert.deepEqual(next.map((s) => Number(s.scale.toFixed(4))), [0.5, 0.65]);
  // S1 不产生额外段。
  const s1 = fireScales(kjera(cfg({ index: 1 })), true, 1);
  assert.equal(s1.length, 1);
});

test('耶拉：天赋低眉常驻 atkPct 10', () => {
  const mods = kjera(cfg()).traitModifiers?.({ state: 'normal', at: 0, alliesInRange: () => 0, stacks: () => 0, blocking: false }) ?? [];
  const atk = mods.filter((m) => m.k === 'atkPct');
  assert.equal(atk.length, 1);
  assert.equal(atk[0]!.v, 10);
  assert.equal(atk[0]!.src, 'talent:kjera');
});
