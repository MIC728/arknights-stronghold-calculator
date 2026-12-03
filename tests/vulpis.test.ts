import assert from "node:assert/strict";
import test from "node:test";
import { vulpis } from "../src/attack/builtin/operators/vulpis.ts";
import type { BattleActions, OperatorConfig } from "../src/attack/builtin/operators/types.ts";

type Strike = { type: string; scale: number; tag: string; modelId?: string };

function makeCtx(time: number, targets: readonly number[], blocking = false) {
  const hits: { t: number; target: number; s: Strike }[] = [];
  const ctx = {
    time,
    frameStep: 1 / 30,
    targets,
    blocking,
    attack: (target: number, s: Strike) => { hits.push({ t: time, target, s }); return 1; },
  };
  return { ctx: ctx as unknown as BattleActions, hits };
}

function cfg(index: number, over: Partial<OperatorConfig> = {}): OperatorConfig {
  return {
    index,
    stage: 0,
    golden: true,
    effects: {},
    talents: {},
    basicAttack: { damageType: "physical", attacksWhenInactive: true, attacksWhenActive: true },
    basicSkill: index === 3
      ? { mode: "window", atkPct: 80, attacksWhenInactive: true, attacksWhenActive: true }
      : { mode: "unsupported", attacksWhenInactive: true },
    ...over,
  };
}

test("vulpis S1：普攻 1.0 + 额外 2.45 法术段", () => {
  const kit = vulpis(cfg(1));
  assert.equal(kit.attackSkill, true);
  assert.equal(kit.chargeCount, 3);
  const { ctx, hits } = makeCtx(0, [0]);
  kit.fire(ctx, true);
  const normal = hits.find((h) => h.s.modelId === "attack.normal");
  const extra = hits.find((h) => h.s.modelId === "vulpis.s1");
  assert.ok(normal, "should fire normal");
  assert.ok(extra, "should fire s1 extra");
  assert.equal(normal!.s.type, "physical");
  assert.equal(normal!.s.scale, 1);
  assert.equal(extra!.s.type, "arts");
  assert.equal(extra!.s.scale, 2.45);
  assert.equal(extra!.s.tag, "attack");
});

test("vulpis S1：非激活普攻无额外段", () => {
  const kit = vulpis(cfg(1));
  const { ctx, hits } = makeCtx(0, [0]);
  kit.fire(ctx, false);
  assert.ok(hits.find((h) => h.s.modelId === "attack.normal"));
  assert.equal(hits.filter((h) => h.s.modelId === "vulpis.s1").length, 0);
});

test("vulpis S2：instant，最多 6 目标 ×2.45 法术", () => {
  const kit = vulpis(cfg(2));
  assert.equal(kit.instant, true);
  assert.equal(kit.canCast, true);
  assert.equal(kit.chargeCount, 2);
  const { ctx, hits } = makeCtx(0, [0, 1, 2, 3, 4, 5, 6, 7]);
  kit.start!(ctx);
  const s2 = hits.filter((h) => h.s.modelId === "vulpis.s2");
  assert.equal(s2.length, 6);
  for (const h of s2) {
    assert.equal(h.s.type, "arts");
    assert.equal(h.s.scale, 2.45);
    assert.equal(h.s.tag, "skill");
  }
  assert.deepEqual(s2.map((h) => h.target), [0, 1, 2, 3, 4, 5]);
});

test("vulpis 天赋追凶：首次命中不触发，10 秒内额外 0.3 法术，10 秒后不再触发", () => {
  const kit = vulpis(cfg(1));
  // t=0 首次普攻：只记录，无 t1 附伤。
  const first = makeCtx(0, [0]);
  kit.fire(first.ctx, false);
  assert.equal(first.hits.filter((h) => h.s.modelId === "vulpis.t1").length, 0);
  // t=5 第二次普攻：额外 0.3 法术。
  const mid = makeCtx(5, [0]);
  kit.fire(mid.ctx, false);
  const t1 = mid.hits.find((h) => h.s.modelId === "vulpis.t1");
  assert.ok(t1, "should trigger within 10s");
  assert.equal(t1!.s.type, "arts");
  assert.equal(t1!.s.scale, 0.3);
  assert.equal(t1!.s.tag, "attack");
  // t=10 恰好到边界：不再触发。
  const edge = makeCtx(10, [0]);
  kit.fire(edge.ctx, false);
  assert.equal(edge.hits.filter((h) => h.s.modelId === "vulpis.t1").length, 0);
  // t=11 同一目标已过期；不会因为再次命中而「重置」窗口（规则是首次命中后 10s）。
  const late = makeCtx(11, [0]);
  kit.fire(late.ctx, false);
  assert.equal(late.hits.filter((h) => h.s.modelId === "vulpis.t1").length, 0);
});

test("vulpis S3：攻速线性衰减 t=0/5/10 → 170/85/0（窗口外 0）", () => {
  const kit = vulpis(cfg(3));
  kit.start!(makeCtx(0, [0]).ctx);
  const aspd = (at: number) => {
    const mods = kit.traitModifiers!({ at, state: "normal", alliesInRange: () => 0, stacks: () => 0, blocking: false });
    return mods.filter((m) => m.k === "aspd").reduce((a, m) => a + m.v, 0);
  };
  assert.equal(aspd(0), 170);
  assert.equal(aspd(5), 85);
  assert.equal(aspd(10), 0);
  // 窗口结束后清空。
  kit.skillFinished!(makeCtx(10, [0]).ctx);
  assert.equal(aspd(3), 0);
});

test("vulpis S3：同时攻击全体目标（单木桩=单体），普攻 1.0", () => {
  const kit = vulpis(cfg(3));
  const { ctx, hits } = makeCtx(0, [0, 1]);
  kit.fire(ctx, true);
  const normals = hits.filter((h) => h.s.modelId === "attack.normal");
  assert.equal(normals.length, 2);
  assert.deepEqual(normals.map((h) => h.target), [0, 1]);
  assert.equal(normals[0]!.s.scale, 1);
});
