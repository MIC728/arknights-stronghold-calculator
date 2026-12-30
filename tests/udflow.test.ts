import assert from 'node:assert/strict';
import test from 'node:test';
import { udflow } from '../src/attack/builtin/operators/udflow.ts';
import type { BattleActions } from '../src/attack/builtin/operators/types.ts';

type Strike = {
  readonly type: string;
  readonly scale: number;
  readonly tag: string;
  readonly flat?: number;
  readonly modelId?: string;
};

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

const cfgS2 = () => udflow({
  index: 2, stage: 1, golden: true, effects: {},
  basicAttack: { damageType: 'physical', attacksWhenInactive: true, attacksWhenActive: true },
  basicSkill: { mode: 'window', atkPct: 40, aspd: 30, attacksWhenInactive: true, attacksWhenActive: true },
});

test('udflow：非激活普攻为物理 attack.normal 并挂天赋 DoT', () => {
  const kit = cfgS2();
  const { ctx, hits } = makeCtx(0, [0]);
  kit.fire(ctx, false);
  const normal = hits.find((h) => h.s.modelId === 'attack.normal');
  assert.ok(normal);
  assert.equal(normal!.s.type, 'physical');
  const dotTs: number[] = [];
  for (let t = 1; t <= 3; t++) {
    const u = makeCtx(t, [0]);
    kit.update!(u.ctx, false, 1);
    const hit = u.hits.find((h) => h.s.modelId === 'udflow.talent.dot');
    assert.ok(hit, `talent dot tick t=${t}`);
    assert.equal(hit!.s.type, 'arts');
    assert.equal(hit!.s.tag, 'dot');
    assert.equal(hit!.s.scale, 0);
    assert.equal(hit!.s.flat, 80);
    dotTs.push(hit!.s.flat!);
  }
  assert.deepEqual(dotTs, [80, 80, 80]);
  // t=4 过期
  const after = makeCtx(4, [0]);
  kit.update!(after.ctx, false, 1);
  assert.equal(after.hits.filter((h) => h.s.modelId === 'udflow.talent.dot').length, 0);
});

test('udflow：刷新延长持续但不重置跳点', () => {
  const kit = cfgS2();
  kit.fire(makeCtx(0, [0]).ctx, false); // end 3
  const t1 = makeCtx(1, [0]); kit.update!(t1.ctx, false, 1);
  assert.equal(t1.hits.filter((h) => h.s.modelId === 'udflow.talent.dot').length, 1);
  kit.fire(makeCtx(2, [0]).ctx, false); // 刷新 end 5
  const t2 = makeCtx(2, [0]); kit.update!(t2.ctx, false, 1);
  assert.equal(t2.hits.filter((h) => h.s.modelId === 'udflow.talent.dot').length, 1, '刷新不额外补跳');
  const t3 = makeCtx(3, [0]); kit.update!(t3.ctx, false, 1);
  assert.equal(t3.hits.filter((h) => h.s.modelId === 'udflow.talent.dot').length, 1);
  const t4 = makeCtx(4, [0]); kit.update!(t4.ctx, false, 1);
  assert.equal(t4.hits.filter((h) => h.s.modelId === 'udflow.talent.dot').length, 1);
  const t5 = makeCtx(5, [0]); kit.update!(t5.ctx, false, 1);
  assert.equal(t5.hits.filter((h) => h.s.modelId === 'udflow.talent.dot').length, 1);
  const t6 = makeCtx(6, [0]); kit.update!(t6.ctx, false, 1);
  assert.equal(t6.hits.filter((h) => h.s.modelId === 'udflow.talent.dot').length, 0);
});

test('udflow S2：穿透最多 3 个目标，modelId=udflow.s2', () => {
  const kit = cfgS2();
  const { ctx, hits } = makeCtx(0, [0, 1, 2, 3]);
  kit.fire(ctx, true);
  const s2 = hits.filter((h) => h.s.modelId === 'udflow.s2');
  assert.equal(s2.length, 3, 'should hit at most 3 targets');
  assert.deepEqual(s2.map((h) => h.target), [0, 1, 2]);
  for (const h of s2) {
    assert.equal(h.s.type, 'physical');
    assert.equal(h.s.tag, 'skill');
    assert.equal(h.s.scale, 1);
  }
});

test('深巡的持续伤害只追踪实际命中的目标，每个目标单独计时', () => {
  const kit = cfgS2();
  const targets = [0, 1, 2, 3];
  kit.fire(makeCtx(0, targets).ctx, false);
  kit.fire(makeCtx(0.5, targets).ctx, true);
  const tick = (at: number) => {
    const { ctx, hits } = makeCtx(at, targets);
    kit.update!(ctx, true, 1);
    return hits.map(h => h.target);
  };
  assert.deepEqual(tick(1), [0]);
  assert.deepEqual(tick(1.5), [1, 2]);
  assert.deepEqual(tick(2), [0]);
});

test('udflow S2：目标不足 3 个时只结算实际数量', () => {
  const kit = cfgS2();
  const { ctx, hits } = makeCtx(0, [0, 1]);
  kit.fire(ctx, true);
  assert.equal(hits.filter((h) => h.s.modelId === 'udflow.s2').length, 2);
});

test('udflow S1 模式：激活普攻走 generic（无 udflow.s2）', () => {
  const kit = udflow({
    index: 1, stage: 1, golden: true, effects: {},
    basicAttack: { damageType: 'physical', attacksWhenInactive: true, attacksWhenActive: true },
    basicSkill: { mode: 'window', atkPct: 39, attacksWhenInactive: true, attacksWhenActive: true },
  });
  const { ctx, hits } = makeCtx(0, [0, 1, 2, 3]);
  kit.fire(ctx, true);
  assert.equal(hits.filter((h) => h.s.modelId === 'udflow.s2').length, 0);
  assert.equal(hits.filter((h) => h.s.tag === 'skill').length, 1, 'S1 单体');
});

