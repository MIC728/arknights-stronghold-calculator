import assert from 'node:assert/strict';
import test from 'node:test';
import { alga } from '../src/attack/builtin/operators/alga.ts';
import type { OperatorConfig } from '../src/attack/builtin/operators/types.ts';
import { simulateBattle } from '../src/engine/battle.ts';
import { createKitBuild, DEFAULT_FORMULA, DEFAULT_ROUNDING } from '../src/index.ts';
import type { ScenarioProfile, TeamMember } from '../src/index.ts';

const close = (a: number, b: number, tol = 1e-9) => Math.abs(a - b) < tol;

type Strike = { readonly scale: number; readonly type: string; readonly tag: string; readonly modelId?: string };

const cfg = (over: Partial<OperatorConfig> = {}): OperatorConfig => ({
  index: 1,
  stage: 0,
  golden: true,
  effects: {},
  moduleAttributes: {},
  basicAttack: { damageType: 'physical', attacksWhenInactive: true, attacksWhenActive: true },
  basicSkill: { mode: 'nextAttack', atkScale: 1.45, damageType: 'physical' },
  ...over,
});

function fireScales(kit: { fire: (ctx: never, active: boolean) => void }, active: boolean): Strike[] {
  const strikes: Strike[] = [];
  const ctx = { targets: [0], attack: (_t: number, s: Strike) => { strikes.push(s); return 1; } };
  kit.fire(ctx as never, active);
  return strikes;
}

const traitCtx = { state: 'golden' as const, at: 0, alliesInRange: () => 0, stacks: () => 0, blocking: false };

test('奥尔佳：普攻 scale=1，S1 双段 ×1.45，均乘特性独立乘区 ×1.2', () => {
  const kit = alga(cfg());
  const normal = fireScales(kit, false);
  assert.equal(normal.length, 1);
  assert.ok(close(normal[0]!.scale, 1.2), `normal=${normal[0]!.scale}`);
  assert.equal(normal[0]!.tag, 'attack');
  assert.equal(normal[0]!.modelId, 'attack.normal');

  const s1 = fireScales(kit, true);
  assert.equal(s1.length, 2, 'S1 应有两段');
  for (const s of s1) {
    assert.ok(close(s.scale, 1.45 * 1.2), `s1=${s.scale}`);
    assert.equal(s.tag, 'skill');
    assert.equal(s.modelId, 'alga.s1');
  }
});

test('奥尔佳：X 模组把特性独立乘区改为 ×1.3', () => {
  const kit = alga(cfg({ stage: 1, moduleType: 'X' }));
  assert.ok(close(fireScales(kit, false)[0]!.scale, 1.3));
  for (const s of fireScales(kit, true)) assert.ok(close(s.scale, 1.45 * 1.3), `s1=${s.scale}`);
});

test('奥尔佳：天赋吃满 = atk_up 5% + check_enemy（默认精英在场），X 模组 Stg.2/3 提高 check_enemy', () => {
  const atkPct = (kit: ReturnType<typeof alga>) => kit.traitModifiers!(traitCtx).find((m) => m.k === 'atkPct')?.v;
  assert.equal(atkPct(alga(cfg())), 10); // 5 + 5
  assert.equal(atkPct(alga(cfg({ stage: 1, moduleType: 'X' }))), 10); // Stg.1 不覆盖
  assert.equal(atkPct(alga(cfg({ stage: 2, moduleType: 'X' }))), 13); // 5 + 8
  assert.equal(atkPct(alga(cfg({ stage: 3, moduleType: 'X' }))), 15); // 5 + 10
});

test('奥尔佳：S2 天赋 ×talent_scale（R7 1.7 / R4 1.4）折成额外 atkPct', () => {
  const window = (atkPct: number) => ({ mode: 'window' as const, atkPct, attacksWhenInactive: true, attacksWhenActive: true });
  const sumAtk = (kit: ReturnType<typeof alga>) =>
    kit.activeModifiers!(1).filter((m) => m.k === 'atkPct').reduce((a, m) => a + m.v, 0);

  // 精锐 R7：kit 50 + 天赋 10×1.7=17 → 额外 +7
  const r7 = alga(cfg({ index: 2, golden: true, basicSkill: window(50) }));
  assert.ok(close(sumAtk(r7), 57), `R7 total=${sumAtk(r7)}`);
  // 精锐 R7 + X Stg.2：kit 50 + 天赋缩放差量 13×0.7=9.1 → activeModifiers 合计 59.1；
  // 天赋本体 13% 由 traitModifiers 另计，所以技能中总 atkPct = 13 + 59.1 = 72.1。
  const r7x2 = alga(cfg({ index: 2, stage: 2, moduleType: 'X', golden: true, basicSkill: window(50) }));
  assert.ok(close(sumAtk(r7x2), 50 + 9.1), `R7X2 active=${sumAtk(r7x2)}`);
  const trait = r7x2.traitModifiers!(traitCtx).find((m) => m.k === 'atkPct')?.v ?? 0;
  assert.ok(close(trait + sumAtk(r7x2), 72.1), `R7X2 total=${trait + sumAtk(r7x2)}`);
  // 普通 R4：kit 40 + 天赋 10×1.4=14 → 额外 +4
  const r4 = alga(cfg({ index: 2, golden: false, basicSkill: window(40) }));
  assert.ok(close(sumAtk(r4), 44), `R4 total=${sumAtk(r4)}`);
});

test('奥尔佳 S1 强力击阻回：票窗=一次攻击间隔，30s 内 5 次开技、10 段', () => {
  const scenario: ScenarioProfile = {
    phases: [{ kind: 'wave', tickRate: 30, duration: 30 }],
    formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING, target: { hp: 1e9, def: 0, res: 0 },
  };
  const subject: TeamMember = { slotId: 's', role: 'subject', build: createKitBuild('char_4245_alga', 'golden', 1) };
  const sim = simulateBattle({ team: { members: [subject] }, scenario, bucketSeconds: 0 }, subject);
  const main = sim.main as unknown as { casts: number[]; windows: { start: number; end: number }[] };
  assert.equal(main.casts.length, 5, `casts=${main.casts.length}`);
  assert.equal(sim.events.filter((e) => e.modelId === 'alga.s1').length, 10, '每次开技两段');
  // 基础间隔 1.05s，30fps 下取整 32 帧 = 1.0667s；强力击阻回 = 一次攻击间隔。
  const interval = 32 / 30;
  assert.ok(main.windows.length >= 5);
  for (const w of main.windows) {
    assert.ok(Math.abs((w.end - w.start) - interval) < 1e-6, `阻回窗口=${w.end - w.start}`);
  }
});
