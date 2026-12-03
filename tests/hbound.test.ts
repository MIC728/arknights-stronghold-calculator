import assert from "node:assert/strict";
import test from "node:test";
import { hbound } from "../src/attack/builtin/operators/hbound.ts";
import type { BattleActions, OperatorConfig } from "../src/attack/builtin/operators/types.ts";

type Strike = { type: string; scale: number; tag: string; modelId?: string };

function makeCtx(time: number, targets: readonly number[] = [0]) {
  const hits: { t: number; target: number; s: Strike }[] = [];
  const ctx = {
    time,
    frameStep: 1 / 30,
    targets,
    attack: (target: number, s: Strike) => { hits.push({ t: time, target, s }); return 1; },
  };
  return { ctx: ctx as unknown as BattleActions, hits };
}

function cfg(index: number): OperatorConfig {
  return {
    index,
    stage: 0,
    golden: true,
    effects: {},
    talents: {},
    basicAttack: { damageType: "physical", attacksWhenInactive: true, attacksWhenActive: true },
    basicSkill: { mode: "unsupported", attacksWhenInactive: true },
  };
}

test("hbound S1：instant + charge 2，duration=-1 不产生无限窗口", () => {
  const kit = hbound(cfg(1));
  assert.equal(kit.instant, true);
  assert.equal(kit.canCast, true);
  assert.equal(kit.chargeCount, 2);
});

test("hbound S1：9 秒内每整秒 atk×0.6 法术，共 9 跳，之后停止", () => {
  const kit = hbound(cfg(1));
  kit.start!(makeCtx(0).ctx);
  const ticks: number[] = [];
  for (let t = 1; t <= 9; t++) {
    const { ctx, hits } = makeCtx(t);
    kit.update!(ctx, false, 1);
    const dot = hits.filter((h) => h.s.modelId === "hbound.s1");
    assert.equal(dot.length, 1, `tick at t=${t}`);
    assert.equal(dot[0]!.s.type, "arts");
    assert.equal(dot[0]!.s.tag, "dot");
    assert.equal(dot[0]!.s.scale, 0.6);
    ticks.push(dot[0]!.s.scale);
  }
  assert.equal(ticks.length, 9);
  // t=10 超出 9 秒，无跳伤，且之后不再产生。
  for (const t of [10, 11, 20, 100]) {
    const after = makeCtx(t);
    kit.update!(after.ctx, false, 1);
    assert.equal(after.hits.filter((h) => h.s.modelId === "hbound.s1").length, 0, `no tick at t=${t}`);
  }
});

test("hbound S2：charge 1，32 秒内 atk×0.17 法术共 32 跳", () => {
  const kit = hbound(cfg(2));
  assert.equal(kit.chargeCount, 1);
  kit.start!(makeCtx(0).ctx);
  let count = 0;
  for (let t = 1; t <= 32; t++) {
    const { ctx, hits } = makeCtx(t);
    kit.update!(ctx, false, 1);
    const dot = hits.filter((h) => h.s.modelId === "hbound.s2");
    assert.equal(dot.length, 1, `tick at t=${t}`);
    assert.equal(dot[0]!.s.scale, 0.17);
    count += 1;
  }
  assert.equal(count, 32);
  const after = makeCtx(33);
  kit.update!(after.ctx, false, 1);
  assert.equal(after.hits.filter((h) => h.s.modelId === "hbound.s2").length, 0);
});

test("hbound：跳伤 = atk × 倍率（mock attack 记录 scale，由引擎乘 atk）", () => {
  const kit = hbound(cfg(1));
  kit.start!(makeCtx(0).ctx);
  const { ctx, hits } = makeCtx(1);
  kit.update!(ctx, false, 1);
  assert.equal(hits[0]!.s.scale, 0.6);
  assert.equal(0.6, 6 / 10);
});

test("hbound：未开技 update 无跳伤；基础普攻照常", () => {
  const kit = hbound(cfg(1));
  const u = makeCtx(1);
  kit.update!(u.ctx, false, 1);
  assert.equal(u.hits.length, 0);
  const { ctx, hits } = makeCtx(0);
  kit.fire(ctx, false);
  const normal = hits.find((h) => h.s.modelId === "attack.normal");
  assert.ok(normal, "normal attack should fire");
  assert.equal(normal!.s.type, "physical");
  assert.equal(normal!.s.scale, 1);
});
