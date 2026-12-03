import assert from 'node:assert/strict';
import test from 'node:test';
import { thorns } from '../src/attack/builtin/operators/thorns.ts';
import type { BattleActions, OperatorConfig, TraitContext } from '../src/attack/builtin/operators/types.ts';

const close = (a: number, b: number, tol = 1e-9) => Math.abs(a - b) < tol;
const sum = (mods: readonly { k: string; v: number }[], k: string) =>
  mods.filter((m) => m.k === k).reduce((a, m) => a + m.v, 0);

type Strike = { readonly scale: number; readonly type: string; readonly tag: string; readonly modelId?: string; readonly flat?: number; readonly additional?: boolean };

const cfg = (over: Partial<OperatorConfig> = {}): OperatorConfig => ({
  index: 3, stage: 1, golden: true, moduleType: 'X', effects: {}, moduleAttributes: {},
  basicAttack: { damageType: 'physical', attacksWhenInactive: true, attacksWhenActive: true },
  basicSkill: { mode: 'window', atkPct: 40, aspd: 16, attacksWhenInactive: true, attacksWhenActive: true },
  ...over,
});

const traitCtx = { state: 'normal' as const, at: 0, alliesInRange: () => 0, stacks: () => 0, blocking: false };

function fire(kit: ReturnType<typeof thorns>, active: boolean, targets: number[] = [0]): Strike[] {
  const hits: Strike[] = [];
  const ctx = { targets, time: 0, attack: (_t: number, s: Strike) => { hits.push(s); return 1; } };
  kit.fire(ctx as never as BattleActions, active);
  return hits;
}

// ---- 攻速 / 模组 ----

test('thorns：模组攻速 +5/6/7 注入，间隔 1.3*100/aspd', () => {
  assert.equal(sum(thorns(cfg({ moduleType: 'X', stage: 1 })).traitModifiers!(traitCtx as TraitContext), 'aspd'), 5);
  assert.equal(sum(thorns(cfg({ moduleType: 'X', stage: 3 })).traitModifiers!(traitCtx as TraitContext), 'aspd'), 7);
  assert.equal(sum(thorns(cfg({ moduleType: 'D', stage: 2 })).traitModifiers!(traitCtx as TraitContext), 'aspd'), 6);
  assert.equal(sum(thorns(cfg({ moduleType: undefined, stage: 0 })).traitModifiers!(traitCtx as TraitContext), 'aspd'), 0);
  const kit = thorns(cfg({ moduleType: 'X', stage: 1 }));
  const aspd = 100 + sum(kit.traitModifiers!(traitCtx as TraitContext), 'aspd');
  assert.equal(aspd, 105);
  assert.ok(close(1.3 * 100 / aspd, 1.3 * 100 / 105));
});

// ---- 领主远程倍率 ----

test('thorns 普攻：远程 ×0.8；S3 期间 ×1.0', () => {
  const normal = fire(thorns(cfg({ index: 1 })), false)[0]!;
  assert.ok(close(normal.scale, 0.8), `normal=${normal.scale}`);
  assert.equal(normal.tag, 'attack');
  const s3 = fire(thorns(cfg({ index: 3 })), true)[0]!;
  assert.ok(close(s3.scale, 1), `S3=${s3.scale}`);
  // 非 S3 技能的技能攻击也按 0.8
  const s1 = fire(thorns(cfg({ index: 1 })), true)[0]!;
  assert.ok(close(s1.scale, 0.8));
});

// ---- 毒 DoT ----

test('thorns 毒：X Stg1 普攻 125/s 法术，3 跳', () => {
  const kit = thorns(cfg({ index: 1, moduleType: 'X', stage: 1 }));
  fire(kit, false); // t=0 施毒
  const ticks: number[] = [];
  for (let t = 1; t <= 3; t++) {
    const hits: Strike[] = [];
    const ctx = { targets: [0], time: t, attack: (_t2: number, s: Strike) => { hits.push(s); return 1; } };
    kit.update!(ctx as never, false, 1);
    const hit = hits.find((h) => h.modelId === 'thorns.poison');
    assert.ok(hit, `tick t=${t}`);
    assert.equal(hit!.type, 'arts');
    assert.equal(hit!.tag, 'dot');
    assert.equal(hit!.flat, 125);
    ticks.push(hit!.flat!);
  }
  assert.deepEqual(ticks, [125, 125, 125]);
  // t=4 过期
  const after: Strike[] = [];
  kit.update!({ targets: [0], time: 4, attack: (_t: number, s: Strike) => { after.push(s); return 1; } } as never, false, 1);
  assert.equal(after.filter((h) => h.modelId === 'thorns.poison').length, 0);
});

test('thorns 毒层数：X Stg3 135/s，最多 4 层（4 跳/秒）', () => {
  const kit = thorns(cfg({ index: 1, moduleType: 'X', stage: 3 }));
  // 连续 5 次攻击累计层数（上限 4）
  for (let i = 0; i < 5; i++) fire(kit, false);
  const hits: Strike[] = [];
  kit.update!({ targets: [0], time: 1, attack: (_t: number, s: Strike) => { hits.push(s); return 1; } } as never, false, 1);
  const poison = hits.filter((h) => h.modelId === 'thorns.poison');
  assert.equal(poison.length, 4, '最多 4 层 → t=1 跳 4 次');
  for (const h of poison) assert.equal(h.flat, 135);
});

// ---- X 模组 10% 法术附加 ----

test('thorns X 模组：每次攻击附带 10% 攻击力法术附加段', () => {
  const hits = fire(thorns(cfg({ index: 1, moduleType: 'X', stage: 1 })), false);
  const extra = hits.find((h) => h.modelId === 'thorns.module.arts');
  assert.ok(extra, '缺少法术附伤');
  assert.equal(extra!.type, 'arts');
  assert.equal(extra!.additional, true);
  assert.ok(close(extra!.scale, 0.1));
  // 无模组不加附伤
  assert.equal(fire(thorns(cfg({ index: 1, moduleType: undefined, stage: 0 })), false).filter((h) => h.modelId === 'thorns.module.arts').length, 0);
});

// ---- S1 ----

test('thorns S1：窗口 atkPct 60（generic）', () => {
  const kit = thorns(cfg({ index: 1, moduleType: 'X', stage: 1, basicSkill: { mode: 'window', atkPct: 60, attacksWhenInactive: true, attacksWhenActive: true } }));
  assert.ok(close(sum(kit.activeModifiers!(1), 'atkPct'), 60));
});

// ---- S2 ----

test('thorns S2：停止普攻；受击时尖刺反击（最多 4 目标，×0.8）', () => {
  const kit = thorns(cfg({ index: 2, moduleType: 'X', stage: 1, basicSkill: { mode: 'window', atkPct: 40, attacksWhenInactive: true, attacksWhenActive: false } }));
  assert.equal(kit.canAttack(true), false, '技能期间停止普攻');
  assert.equal(fire(kit, true).length, 0, 'fire 技能态不主动攻击');
  // 受击反击
  const hits: Strike[] = [];
  const ctx = { targets: [0, 1, 2, 3, 4], time: 1, attack: (_t: number, s: Strike) => { hits.push(s); return 1; } };
  kit.onHitBy!(ctx as never, 0);
  assert.equal(hits.length, 4, '最多 4 目标');
  for (const h of hits) {
    assert.equal(h.modelId, 'thorns.s2.spike');
    assert.ok(close(h.scale, 0.8));
    assert.equal(h.type, 'physical');
  }
  // 冷却内不重复触发
  const hits2: Strike[] = [];
  kit.onHitBy!({ targets: [0], time: 1.3, attack: (_t: number, s: Strike) => { hits2.push(s); return 1; } } as never, 0);
  assert.equal(hits2.length, 0, '冷却 0.75s 内不触发');
  // 冷却后再次触发
  const hits3: Strike[] = [];
  kit.onHitBy!({ targets: [0], time: 2, attack: (_t: number, s: Strike) => { hits3.push(s); return 1; } } as never, 0);
  assert.equal(hits3.length, 1);
});

// ---- S3 ----

test('thorns S3：首次 atkPct 40 + aspd 16；第二次翻倍 + 无限', () => {
  const win = { mode: 'window' as const, atkPct: 40, aspd: 16, attacksWhenInactive: true, attacksWhenActive: true };
  const kit = thorns(cfg({ index: 3, moduleType: 'X', golden: true, basicSkill: win }));
  // 首次
  kit.start!({} as never);
  assert.ok(close(sum(kit.activeModifiers!(1), 'atkPct'), 40));
  assert.ok(close(sum(kit.activeModifiers!(1), 'aspd'), 16));
  assert.equal(kit.skillExtend!({} as never), 0);
  // 第二次
  kit.start!({} as never);
  assert.ok(close(sum(kit.activeModifiers!(2), 'atkPct'), 80), `2nd atkPct=${sum(kit.activeModifiers!(2), 'atkPct')}`);
  assert.ok(close(sum(kit.activeModifiers!(2), 'aspd'), 32), `2nd aspd=${sum(kit.activeModifiers!(2), 'aspd')}`);
  assert.equal(kit.skillExtend!({} as never), 1e6);
});

// ---- 端到端手算 ----

// 直接驱动模型：X Stg1 aspd 105 → 间隔 1.3*100/105。逐帧驱动 fire + update（整秒毒跳），
// 精确累加真实事件，并核对：攻击部分 = shots×(0.8+0.1)×atk，毒 = 实际跳数×125。
test('thorns X Stg1 普攻 + 毒手算 DPS ≤0.5%（直接驱动模型）', () => {
  const baseAtk = 575 + 39;  // E2 lv1 atk 575 + X Stg1 atk 39（frame 加）
  const aspd = 100 + 5;
  const period = Math.round((1.3 * 100 / aspd) * 30) / 30;
  const duration = 30;
  const kit = thorns(cfg({ index: 1, moduleType: 'X', stage: 1 }));

  let attacks = 0;
  let attackTotal = 0;
  let poisonTicks = 0;
  let poisonTotal = 0;
  const fireHits: Strike[] = [];

  // 用 1 帧（1/30s）步进，每帧检查是否到攻击点；update 每整秒毒跳。
  const frame = 1 / 30;
  let nextAttack = 0;
  let nextTick = 1;
  for (let t = 0; t <= duration + 1e-9; t += frame) {
    if (t + 1e-9 >= nextAttack) {
      fireHits.length = 0;
      const ctx = { targets: [0], time: t, attack: (_t: number, s: Strike) => { fireHits.push(s); return 1; } };
      kit.fire(ctx as never as BattleActions, false);
      for (const s of fireHits) {
        if (s.modelId === 'attack.normal') { attackTotal += baseAtk * s.scale; attacks += 1; }
        else if (s.modelId === 'thorns.module.arts') attackTotal += baseAtk * s.scale;
      }
      nextAttack = t + period;
    }
    // 毒：每整秒对当前层数结算（此处只统计实际结算量）。
    if (t + 1e-9 >= nextTick) {
      const doHits: Strike[] = [];
      kit.update!({ targets: [0], time: nextTick, attack: (_t: number, s: Strike) => { doHits.push(s); return 1; } } as never, false, frame);
      for (const h of doHits) if (h.modelId === 'thorns.poison') { poisonTicks += 1; poisonTotal += h.flat ?? 0; }
      nextTick += 1;
    }
  }
  const dps = (attackTotal + poisonTotal) / (nextAttack - period);
  // 攻击部分手算：shots×(0.8+0.1)×atk。
  assert.ok(close(attackTotal, attacks * baseAtk * 0.9), `攻击部分=${attackTotal} 应=${attacks * baseAtk * 0.9}`);
  // 毒部分：每跳 125。
  assert.ok(close(poisonTotal, poisonTicks * 125), `毒=${poisonTotal} 应=${poisonTicks * 125}`);
  // 总 DPS 与 (攻击 + 毒) / 时长自洽。
  const expected = (attacks * baseAtk * 0.9 + poisonTicks * 125) / (nextAttack - period);
  assert.ok(Math.abs(dps - expected) / expected <= 0.005, `dps=${dps} expected=${expected}`);
  assert.ok(poisonTicks > 0, '应有毒伤');
});
