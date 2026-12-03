import assert from 'node:assert/strict';
import test from 'node:test';
import { ethan } from '../src/attack/builtin/operators/ethan.ts';
import type { BattleActions } from '../src/attack/builtin/operators/types.ts';

type Strike = {
  readonly type: string;
  readonly scale: number;
  readonly tag: string;
  readonly flat?: number;
  readonly modelId?: string;
};

/** 构造一个最小 ctx：记录 fire/update 期间的每段命中。 */
function makeCtx(time: number, targets: readonly number[]) {
  const hits: { t: number; target: number; s: Strike }[] = [];
  const ctx = {
    time,
    frameStep: 1 / 30,
    targets,
    attack: (target: number, s: Strike) => { hits.push({ t: time, target, s }); return 1; },
  };
  return { ctx: ctx as unknown as BattleActions, hits };
}

const cfgS1 = () => ethan({
  index: 1, stage: 1, golden: true, effects: {},
  basicAttack: { damageType: 'physical', attacksWhenInactive: true, attacksWhenActive: true },
  basicSkill: { mode: 'unsupported', attacksWhenInactive: true },
});

test('ethan S1：普攻为物理 attack.normal', () => {
  const kit = cfgS1();
  const { ctx, hits } = makeCtx(0, [0]);
  kit.fire(ctx, false);
  const normal = hits.find((h) => h.s.modelId === 'attack.normal');
  assert.ok(normal, 'should fire a normal attack');
  assert.equal(normal!.s.type, 'physical');
  assert.equal(normal!.s.tag, 'attack');
});

test('ethan S1：命中后每整秒 70 法术伤害，持续 4s 共 4 跳', () => {
  const kit = cfgS1();
  // 挂 DoT
  kit.fire(makeCtx(0, [0]).ctx, false);
  const dots: number[] = [];
  for (let t = 1; t <= 4; t++) {
    const { ctx, hits } = makeCtx(t, [0]);
    kit.update!(ctx, false, 1);
    const hit = hits.find((h) => h.s.modelId === 'ethan.s1.poison');
    assert.ok(hit, `tick at t=${t} should exist`);
    assert.equal(hit!.s.type, 'arts');
    assert.equal(hit!.s.tag, 'dot');
    assert.equal(hit!.s.scale, 0);
    assert.equal(hit!.s.flat, 70);
    dots.push(hit!.s.flat!);
  }
  assert.deepEqual(dots, [70, 70, 70, 70]);
  // t=5 过期：无跳伤
  const after = makeCtx(5, [0]);
  kit.update!(after.ctx, false, 1);
  assert.equal(after.hits.filter((h) => h.s.modelId === 'ethan.s1.poison').length, 0);
});

test('ethan S1：刷新延长持续但不重置跳点', () => {
  const kit = cfgS1();
  kit.fire(makeCtx(0, [0]).ctx, false); // 跳点 1,2,3,4；end 4
  // t=1 已有第一跳
  const t1 = makeCtx(1, [0]); kit.update!(t1.ctx, false, 1);
  assert.equal(t1.hits.filter((h) => h.s.modelId === 'ethan.s1.poison').length, 1);
  // t=2 用一次普攻刷新（end 变 6），跳点仍是 1,2,3,4,5,6
  kit.fire(makeCtx(2, [0]).ctx, false);
  const t2 = makeCtx(2, [0]); kit.update!(t2.ctx, false, 1);
  assert.equal(t2.hits.filter((h) => h.s.modelId === 'ethan.s1.poison').length, 1, '刷新不额外补跳');
  // t=3、t=4 继续按原跳点
  const t3 = makeCtx(3, [0]); kit.update!(t3.ctx, false, 1);
  assert.equal(t3.hits.filter((h) => h.s.modelId === 'ethan.s1.poison').length, 1);
  const t4 = makeCtx(4, [0]); kit.update!(t4.ctx, false, 1);
  assert.equal(t4.hits.filter((h) => h.s.modelId === 'ethan.s1.poison').length, 1);
  // t=5、t=6 仍在刷新后的持续内
  const t5 = makeCtx(5, [0]); kit.update!(t5.ctx, false, 1);
  assert.equal(t5.hits.filter((h) => h.s.modelId === 'ethan.s1.poison').length, 1);
  const t6 = makeCtx(6, [0]); kit.update!(t6.ctx, false, 1);
  assert.equal(t6.hits.filter((h) => h.s.modelId === 'ethan.s1.poison').length, 1);
  const t7 = makeCtx(7, [0]); kit.update!(t7.ctx, false, 1);
  assert.equal(t7.hits.filter((h) => h.s.modelId === 'ethan.s1.poison').length, 0, '超过刷新持续应停跳');
});

test('ethan：S2 模式不挂 DoT，普攻正常', () => {
  const kit = ethan({
    index: 2, stage: 1, golden: true, effects: {},
    basicAttack: { damageType: 'physical', attacksWhenInactive: true, attacksWhenActive: true },
    basicSkill: { mode: 'window', atkPct: 50, attacksWhenInactive: true, attacksWhenActive: true },
  });
  const { ctx, hits } = makeCtx(0, [0]);
  kit.fire(ctx, false);
  assert.equal(hits.find((h) => h.s.modelId === 'attack.normal')?.s.type, 'physical');
  // update 不产生 poison
  const u = makeCtx(1, [0]);
  kit.update!(u.ctx, false, 1);
  assert.equal(u.hits.filter((h) => h.s.modelId === 'ethan.s1.poison').length, 0);
});

