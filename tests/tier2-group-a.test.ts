import assert from 'node:assert/strict';
import test from 'node:test';
import {
  calculate, createKitBuild, DEFAULT_FORMULA, DEFAULT_ROUNDING, getOperatorKit, store,
} from '../src/index.ts';
import type { CalculateInput, OperatorBuild, ScenarioProfile, TeamMember } from '../src/index.ts';
import { simulateBattle } from '../src/engine/battle.ts';
import { kitMechanicsFor } from '../src/attack/builtin/operators/registry.ts';

const scen = (over: Partial<ScenarioProfile> = {}): ScenarioProfile => ({
  phases: [{ kind: 'wave', tickRate: 30, duration: 180 }],
  formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING,
  target: { hp: 1e9, def: 0, res: 0 },
  ...over,
});

function run(id: string, state: 'normal' | 'golden', skill: 1 | 2 | 3,
  build: Partial<OperatorBuild> = {}, over: Partial<ScenarioProfile> = {}) {
  const subject: TeamMember = {
    slotId: 's', role: 'subject',
    build: { ...createKitBuild(id, state, skill), ownCultivation: 'none', ...build },
  };
  const input: CalculateInput = { team: { members: [subject] }, scenario: scen(over), bucketSeconds: 0 };
  return { subject, input, report: calculate(input), sim: simulateBattle(input, subject) };
}

const moduleAtk = (id: string, stage: number) => {
  const kit = getOperatorKit(id)!;
  return kit.modules[kit.defaultModule!]!.stages[stage - 1]!.atk ?? 0;
};

const close = (a: number, b: number, tol = 1e-6) => Math.abs(a - b) < tol;

test('承曦格雷伊：投掷手主击 + 余震，模组追加第三击', () => {
  const id = 'char_1027_greyy2';
  const atk = store.getStatFrameLoosely(id, 2, 55)!.atk + moduleAtk(id, 1);
  const { report, sim } = run(id, 'golden', 1);

  assert.ok(close(report.panel.atStart.atk, atk, 1e-9), `atk=${report.panel.atStart.atk}`);
  assert.ok(close(report.panel.atStart.interval, 2.1, 1e-9));

  const normal = sim.events.filter((e) => e.modelId === 'attack.normal' && e.castIndex === undefined);
  const append = sim.events.filter((e) => e.modelId === 'greyy2.trait.append' && e.castIndex === undefined);
  const third = sim.events.filter((e) => e.modelId === 'greyy2.trait.third' && e.castIndex === undefined);
  assert.ok(normal.length > 0 && append.length > 0 && third.length > 0);
  for (const hit of normal) assert.ok(close(hit.amount, atk));
  for (const hit of append) assert.ok(close(hit.amount, atk * 0.5));
  for (const hit of third) assert.ok(close(hit.amount, atk * 0.5));
});

test('承曦格雷伊：S2 雷电球每跳 110% 攻击力法术伤害', () => {
  const id = 'char_1027_greyy2';
  const atk = store.getStatFrameLoosely(id, 2, 55)!.atk + moduleAtk(id, 1);
  const { sim } = run(id, 'golden', 2);
  const ticks = sim.events.filter((e) => e.modelId === 'greyy2.s2');
  assert.ok(ticks.length > 0);
  for (const hit of ticks) assert.ok(close(hit.amount, atk * 1.1));
});

test('蓝毒：毒 DoT 固定伤害与模组攻速/毒伤改写', () => {
  const id = 'char_129_bluep';
  const atk = store.getStatFrameLoosely(id, 2, 55)!.atk + moduleAtk(id, 1);
  const { report, sim } = run(id, 'golden', 1);

  assert.ok(close(report.panel.atStart.atk, atk, 1e-9));
  assert.equal(report.panel.atStart.aspd, 110);
  assert.ok(close(report.panel.atStart.interval, 100 / 110, 1e-9));

  const poison = sim.events.filter((e) => e.modelId === 'bluep.talent.poison');
  assert.ok(poison.length > 0);
  for (const hit of poison) assert.ok(close(hit.amount, 75));

  const stage2 = run(id, 'golden', 1, { moduleStage: 2 });
  assert.equal(stage2.report.panel.atStart.aspd, 111);
  for (const hit of stage2.sim.events.filter((e) => e.modelId === 'bluep.talent.poison')) {
    assert.ok(close(hit.amount, 85));
  }
});

test('蓝毒：伊比利亚每层攻击力 1%（精锐），模组攻速在 traitModifiers 中', () => {
  const kit = kitMechanicsFor('bluep')({
    index: 1, stage: 1, moduleType: 'Y', effects: { atk_scale: 1.55 },
    talents: { poison_damage: 75, duration: 3.1 }, moduleAttributes: { atk: 20, attack_speed: 2 },
    basicAttack: { damageType: 'physical', attacksWhenInactive: true, attacksWhenActive: true },
    basicSkill: { mode: 'unsupported', attacksWhenInactive: true },
  });
  const ctx = { state: 'golden' as const, at: 0, alliesInRange: () => 0,
    stacks: (id: string) => (id === 'iberiaShip' ? 10 : 0), blocking: false };
  const mods = kit.traitModifiers!(ctx);
  assert.equal(mods.find((m) => m.k === 'atkPct')?.v, 10);
  assert.equal(mods.find((m) => m.k === 'aspd')?.v, 10);

  const normalCtx = { ...ctx, state: 'normal' as const };
  assert.equal(kit.traitModifiers!(normalCtx).find((m) => m.k === 'atkPct')?.v, 5);
});

test('蓝毒：中毒是无来源持续伤害（不触发装备/盟约等命中类效果）', () => {
  const kit = kitMechanicsFor('bluep')({
    index: 1, stage: 1, moduleType: 'Y', effects: { atk_scale: 1.55 },
    talents: { poison_damage: 75, duration: 3.1 }, moduleAttributes: { atk: 20, attack_speed: 2 },
    basicAttack: { damageType: 'physical', attacksWhenInactive: true, attacksWhenActive: true },
    basicSkill: { mode: 'unsupported', attacksWhenInactive: true },
  });
  const strikes: { modelId?: string; unattributed?: boolean; flat?: number }[] = [];
  // fire/update 这条路径只用到 time / targets / attack。
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const ctx: any = {
    time: 0, targets: [0], interval: 0.9,
    attack: (_t: number, s: { modelId?: string; unattributed?: boolean; flat?: number }) => { strikes.push(s); return 1; },
  };
  kit.fire!(ctx, false); // 普攻命中，挂毒
  ctx.time = 1;          // 到第一跳
  kit.update!(ctx, false, 1 / 30);
  const poison = strikes.filter((s) => s.modelId === 'bluep.talent.poison');
  assert.ok(poison.length > 0, '应产生毒跳');
  for (const s of poison) {
    assert.equal(s.unattributed, true, '毒跳必须无来源，避免触发命中类效果');
    assert.equal(s.flat, 75);
  }
});

test('奥斯塔：尖钉流血每秒伤害，S2 倍率翻倍且间隔 +0.5', () => {
  const id = 'char_346_aosta';
  const atk = store.getStatFrameLoosely(id, 2, 55)!.atk + moduleAtk(id, 1);
  const { report, sim } = run(id, 'golden', 2);

  assert.ok(close(report.panel.atStart.atk, atk, 1e-9));
  assert.ok(close(report.panel.atStart.interval, 2.3, 1e-9));
  assert.ok(close(report.panel.inSkill!.atk, atk * 1.5, 1e-9));
  assert.ok(close(report.panel.inSkill!.interval, 2.8, 1e-9));

  const bleed = sim.events.filter((e) => e.modelId === 'aosta.talent.spike');
  assert.ok(bleed.length > 0);
  assert.ok(bleed.some((hit) => close(hit.amount, atk * 1.5 * 0.36)), 'S2 期间流血 = atk×1.5×0.36');
  assert.ok(bleed.some((hit) => hit.castIndex === undefined && close(hit.amount, atk * 0.18)));
});

test('锡人：炼金单元每秒法术伤害并吃凋敝魂灵倍率', () => {
  const id = 'char_4151_tinman';
  const atk = store.getStatFrameLoosely(id, 2, 55)!.atk + moduleAtk(id, 1);
  const { sim } = run(id, 'golden', 1);
  const ticks = sim.events.filter((e) => e.modelId === 'tinman.s1');
  assert.ok(ticks.length > 0);
  for (const hit of ticks) assert.ok(close(hit.amount, atk * 0.6 * 1.2));

  const atk2 = store.getStatFrameLoosely(id, 2, 55)!.atk + moduleAtk(id, 2);
  const stage2 = run(id, 'golden', 1, { moduleStage: 2 });
  for (const hit of stage2.sim.events.filter((e) => e.modelId === 'tinman.s1')) {
    assert.ok(close(hit.amount, atk2 * 0.6 * 1.23));
  }
});

test('锡人：炼金单元存在时模组自然回技 +0.1/s', () => {
  const kit = kitMechanicsFor('tinman')({
    index: 2, stage: 1, moduleType: 'X',
    effects: { projectile_delay_time: 12, atk_scale: 0.8, hp_recovery_per_sec_ratio: 0.2 },
    talents: {},
    basicAttack: { damageType: 'physical', attacksWhenInactive: true, attacksWhenActive: true },
    basicSkill: { mode: 'unsupported', attacksWhenInactive: true },
  });
  assert.equal(kit.spRecoveryPerSecond!({} as never), 0);
  kit.start!({ time: 0, targets: [0] } as never);
  assert.equal(kit.spRecoveryPerSecond!({} as never), 0.1);
});

test('渡桥：S1 自毁 AoE 355% 物理，S2 攻击力 +60% 且继续攻击', () => {
  const id = 'char_4147_mitm';
  const atk = store.getStatFrameLoosely(id, 2, 55)!.atk + moduleAtk(id, 1);
  const s1 = run(id, 'golden', 1);
  const aoe = s1.sim.events.filter((e) => e.modelId === 'mitm.s1');
  assert.ok(aoe.length > 0);
  for (const hit of aoe) assert.ok(close(hit.amount, atk * 3.55));

  const s2 = run(id, 'golden', 2);
  assert.ok(close(s2.report.panel.atStart.interval, 1, 1e-9));
  assert.ok(close(s2.report.panel.inSkill!.atk, atk * 1.6, 1e-9));
  const skillHits = s2.sim.events.filter((e) => e.castIndex !== undefined && close(e.amount, atk * 1.6));
  assert.ok(skillHits.length > 0, 'S2 窗口内应继续普攻');
});

test('波登可：园丁攻击力光环、S2 孢子每秒伤害与模组攻速', () => {
  const id = 'char_258_podego';
  const baseAtk = store.getStatFrameLoosely(id, 2, 55)!.atk + moduleAtk(id, 1);
  const atk = baseAtk * 1.09;
  const { report, sim } = run(id, 'golden', 2);

  assert.ok(close(report.panel.atStart.atk, atk, 1e-9), `atk=${report.panel.atStart.atk}`);
  assert.ok(close(report.panel.atStart.interval, 1.9, 1e-9));
  const ticks = sim.events.filter((e) => e.modelId === 'podego.s2');
  assert.ok(ticks.length > 0);
  for (const hit of ticks) assert.ok(close(hit.amount, atk * 0.6));

  const stage2 = run(id, 'golden', 2, { moduleStage: 2 });
  assert.equal(stage2.report.panel.atStart.aspd, 103);
});

test('波登可：S1 改为治疗时停止攻击，模组自然回技 +0.2/s', () => {
  const kit = kitMechanicsFor('podego')({
    index: 1, stage: 1, moduleType: 'X', effects: { atk: 0.2 }, talents: { atk: 0.09 },
    moduleAttributes: { atk: 25 },
    basicAttack: { damageType: 'arts', attacksWhenInactive: true, attacksWhenActive: true },
    basicSkill: { mode: 'window', atkPct: 20, attacksWhenInactive: true, attacksWhenActive: true },
  });
  assert.equal(kit.canAttack(true), false);
  assert.equal(kit.canAttack(false), true);
  assert.equal(kit.spRecoveryPerSecond!({} as never), 0.2);
  const noModule = kitMechanicsFor('podego')({
    index: 1, stage: 0, effects: { atk: 0.2 }, talents: { atk: 0.09 },
    basicAttack: { damageType: 'arts', attacksWhenInactive: true, attacksWhenActive: true },
    basicSkill: { mode: 'window', atkPct: 20, attacksWhenInactive: true, attacksWhenActive: true },
  });
  assert.equal(noModule.spRecoveryPerSecond!({} as never), 0);
});

test('Miss.Christine：S2 感知灵体每秒 85% 法术，S1 窗口 +20%', () => {
  const id = 'char_4198_christ';
  const atk = store.getStatFrameLoosely(id, 2, 55)!.atk + moduleAtk(id, 1);
  const s2 = run(id, 'golden', 2);
  const ticks = s2.sim.events.filter((e) => e.modelId === 'christ.s2');
  assert.ok(ticks.length > 0);
  for (const hit of ticks) assert.ok(close(hit.amount, atk * 0.85));

  const s1 = run(id, 'golden', 1);
  assert.ok(close(s1.report.panel.inSkill!.atk, atk * 1.2, 1e-9));
});

test('安哲拉：深海直觉攻速与 S2 攻击力 +190%', () => {
  const id = 'char_218_cuttle';
  const atk = store.getStatFrameLoosely(id, 2, 55)!.atk + moduleAtk(id, 1);
  const { report } = run(id, 'golden', 2);

  assert.equal(report.panel.atStart.aspd, 112);
  assert.ok(close(report.panel.atStart.atk, atk, 1e-9));
  assert.ok(close(report.panel.atStart.interval, 2.7 * 100 / 112, 1e-9));
  assert.ok(close(report.panel.inSkill!.atk, atk * 2.9, 1e-9));

  const atk2 = store.getStatFrameLoosely(id, 2, 55)!.atk + moduleAtk(id, 2);
  const stage2 = run(id, 'golden', 2, { moduleStage: 2 });
  assert.equal(stage2.report.panel.atStart.aspd, 117);
  assert.ok(close(stage2.report.panel.inSkill!.atk, atk2 * 2.9, 1e-9));
});
