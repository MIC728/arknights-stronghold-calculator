import assert from 'node:assert/strict';
import test from 'node:test';
import {
  calculate, createKitBuild, DEFAULT_FORMULA, DEFAULT_ROUNDING, getOperatorKit, kitVariants, store,
} from '../src/index.ts';
import type { CalculateInput, OperatorBuild, ScenarioProfile, TeamMember } from '../src/index.ts';
import { simulateBattle } from '../src/engine/battle.ts';
import { kitMechanicsFor } from '../src/attack/builtin/operators/registry.ts';

const IDS = {
  highmo: 'char_4066_highmo',
  malist: 'char_4054_malist',
  buildr: 'char_488_buildr',
} as const;

const scen = (over: Partial<ScenarioProfile> = {}): ScenarioProfile => ({
  phases: [{ kind: 'wave', tickRate: 30, duration: 180 }],
  formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING,
  target: { hp: 1e9, def: 0, res: 0 },
  ...over,
});

/** 受控木桩：无盟约/装备、ownCultivation=none（不吃自持有 +10%），便于手算。 */
function run(id: string, state: 'normal' | 'golden', skill: 1 | 2 | 3,
  build: Partial<OperatorBuild> = {}, over: Partial<ScenarioProfile> = {}) {
  const subject: TeamMember = {
    slotId: 's', role: 'subject',
    build: { ...createKitBuild(id, state, skill), ownCultivation: 'none', ...build },
  };
  const input: CalculateInput = { team: { members: [subject] }, scenario: scen(over), bucketSeconds: 0 };
  return { subject, input, report: calculate(input), sim: simulateBattle(input, subject) };
}

const moduleStageValues = (id: string, stage: number) => {
  const kit = getOperatorKit(id)!;
  return kit.modules[kit.defaultModule!]!.stages[stage - 1]!;
};
const moduleAtk = (id: string, stage: number) => moduleStageValues(id, stage).atk ?? 0;
const moduleAspd = (id: string, stage: number) => moduleStageValues(id, stage).attack_speed ?? 0;
const close = (a: number, b: number, tol = 1e-6) => Math.abs(a - b) < tol;

type Strike = {
  readonly scale: number;
  readonly type: string;
  readonly tag: string;
  readonly modelId?: string;
  readonly expectation?: { readonly critical?: { readonly probability: number; readonly multiplier: number } };
};

/** 直接驱动 fire，核对浮游单元叠层序列 / 多段 / 暴击期望，不依赖引擎调度。 */
function fireScales(kit: { fire: (ctx: never, active: boolean) => void }, active: boolean) {
  const strikes: Strike[] = [];
  const ctx = { targets: [0], attack: (_t: number, s: Strike) => { strikes.push(s); return 1; } };
  kit.fire(ctx as never, active);
  return strikes;
}

// -------- 全部技能 × 模组变体通过 calculate --------

test('海沫/至简/青枳：2 技能 × 未装/装模组共 6 种配装都通过 calculate', () => {
  for (const id of Object.values(IDS)) {
    const variants = kitVariants(id);
    assert.equal(variants.length, 6, id);
    for (const v of variants) {
      const report = calculate({
        team: { members: [{ slotId: 's', role: 'subject', build: v.build }] },
        scenario: scen(), bucketSeconds: 0,
      });
      assert.ok(Number.isFinite(report.metrics.battleDps), v.id);
      assert.equal(v.skill.rank, v.build.state === 'normal' ? 4 : 7);
    }
  }
});

// -------- 海沫 --------

test('海沫：X 模组固定攻速注入，面板攻击/攻速/间隔可手算', () => {
  const id = IDS.highmo;
  const atk = store.getStatFrameLoosely(id, 2, 60)!.atk + moduleAtk(id, 1);
  const { report } = run(id, 'golden', 1);
  assert.ok(close(report.panel.atStart.atk, atk), `atk=${report.panel.atStart.atk}`);
  assert.equal(report.panel.atStart.aspd, 100 + moduleAspd(id, 1)); // 104
  assert.ok(close(report.panel.atStart.interval, 1.3 * 100 / 104)); // 1.25（未帧对齐）

  assert.equal(run(id, 'golden', 1, { moduleStage: 2 }).report.panel.atStart.aspd, 105);
  assert.equal(run(id, 'golden', 1, { moduleStage: 3 }).report.panel.atStart.aspd, 106);
});

test('海沫：收割者群体普攻 + S1 两连击；4 秒内 3 普攻 + 1 次双段可手算', () => {
  const id = IDS.highmo;
  const atk = store.getStatFrameLoosely(id, 2, 60)!.atk;
  const { sim, report } = run(id, 'golden', 1, {}, { phases: [{ kind: 'wave', tickRate: 30, duration: 4 }] });
  const normal = sim.events.filter((e) => e.modelId === 'attack.normal');
  const s1 = sim.events.filter((e) => e.modelId === 'highmo.s1');
  // 攻击间隔 1.25s → 帧对齐 38/30；t=0,1.267,2.533,3.8 共 4 次出手；第 4 次（3 次普攻攒满 3 SP）为双段。
  assert.equal(normal.length, 3, `normal=${normal.length}`);
  assert.equal(s1.length, 2, `s1=${s1.length}`);
  for (const hit of normal) assert.ok(close(hit.amount, atk), `normal ${hit.amount} != ${atk}`);
  for (const hit of s1) assert.ok(close(hit.amount, atk * 1.35), `s1 ${hit.amount} != ${atk * 1.35}`);
  // 手算总伤 = atk × (3 + 2×1.35) = 5.7 atk
  assert.ok(close(report.metrics.battleDamage, atk * 5.7, 1e-6));
  assert.ok(close(report.metrics.battleDps, atk * 5.7 / 4, 1e-6));
});

test('海沫：S2 攻击力窗口 +50%（R7），普攻倍率不变', () => {
  const id = IDS.highmo;
  const atk = store.getStatFrameLoosely(id, 2, 60)!.atk;
  const { report, sim } = run(id, 'golden', 2);
  assert.ok(report.panel.inSkill, 'S2 应有技能中面板');
  assert.ok(close(report.panel.inSkill!.atk, atk * 1.5), `inSkill atk=${report.panel.inSkill!.atk}`);
  const activeHits = sim.events.filter((e) => e.castIndex !== undefined);
  assert.ok(activeHits.length > 0);
  for (const hit of activeHits) assert.ok(close(hit.amount, atk * 1.5));
});

// -------- 至简 --------

test('至简：Y 模组固定攻击力只加一次，面板可手算', () => {
  const id = IDS.malist;
  const atk = store.getStatFrameLoosely(id, 2, 60)!.atk + moduleAtk(id, 1);
  const { report } = run(id, 'golden', 2);
  assert.ok(close(report.panel.atStart.atk, atk), `atk=${report.panel.atStart.atk}`);
  assert.equal(report.panel.atStart.aspd, 100);
  assert.ok(close(report.panel.atStart.interval, 1.3));
});

test('至简：浮游单元同目标叠层 + 天赋暴击期望，短场景逐发可手算', () => {
  const id = IDS.malist;
  const atk = store.getStatFrameLoosely(id, 2, 60)!.atk + moduleAtk(id, 1);
  // 1.6s 内仅两次普攻（间隔 1.3s），SP 不足以放 S2。
  const { sim, report } = run(id, 'golden', 2, {}, { phases: [{ kind: 'wave', tickRate: 30, duration: 1.6 }] });
  const hits = sim.events.filter((e) => e.modelId === 'attack.normal');
  assert.equal(hits.length, 2);
  const E = 1 + 0.25 * (1.5 - 1); // 暴击期望 1.125（E2 0 潜，25%×150%）
  // 第 0/1 层：0.2、0.35。
  assert.ok(close(hits[0]!.amount, atk * E * 0.2), `hit0=${hits[0]!.amount}`);
  assert.ok(close(hits[1]!.amount, atk * E * 0.35), `hit1=${hits[1]!.amount}`);
  assert.ok(close(report.metrics.battleDamage, atk * E * 0.55, 1e-6));
});

test('至简：S2 两连击、叠层上限与暴击期望；Y 模组 Stg.2/3 改写叠层与天赋', () => {
  const base = {
    index: 2 as const, golden: true, effects: {}, talents: {},
    basicAttack: { damageType: 'arts' as const, attacksWhenInactive: true, attacksWhenActive: true },
    basicSkill: { mode: 'nextAttack' as const, atkScale: 1.6, damageType: 'arts' as const, chargeCount: 3 },
  };
  // 无模组：叠层上限 1.1 / 6，天赋 25%×1.5。
  const noModule = kitMechanicsFor('malist')({ ...base, stage: 0 });
  assert.deepEqual(fireScales(noModule, false).map((s) => s.scale), [0.2]);
  const s2NoModule = fireScales(noModule, true);
  // S2 两连击：每段 = 叠层 × 攻击力倍率 1.6 → 0.35×1.6、0.5×1.6。
  assert.ok(close(s2NoModule[0]!.scale, 0.35 * 1.6) && close(s2NoModule[1]!.scale, 0.5 * 1.6),
    `scales=${s2NoModule.map((s) => s.scale)}`);
  assert.ok(s2NoModule.every((s) => s.modelId === 'malist.s2' && s.tag === 'skill'));
  assert.equal(s2NoModule[0]!.expectation?.critical?.probability, 0.25);
  assert.equal(s2NoModule[0]!.expectation?.critical?.multiplier, 1.5);

  // Stg.3 模组：叠层上限 1.2 / 7，天赋 30%×1.6。
  const mod3 = kitMechanicsFor('malist')({ ...base, stage: 3 });
  let last: Strike[] = [];
  for (let i = 0; i < 10; i++) last = fireScales(mod3, true);
  // 第 10 次 fire 的层数已叠到上限 1.2。
  assert.ok(last.every((s) => s.scale === 1.2 * 1.6), `scales=${last.map((s) => s.scale)}`);
  assert.equal(last[0]!.expectation?.critical?.probability, 0.3);
  assert.equal(last[0]!.expectation?.critical?.multiplier, 1.6);
});

// -------- 青枳 --------

test('青枳：S1 费用技能不改变攻击，3.3 秒内 4 次普攻可手算', () => {
  const id = IDS.buildr;
  const atk = store.getStatFrameLoosely(id, 2, 60)!.atk + moduleAtk(id, 1);
  const { sim, report } = run(id, 'golden', 1, {}, { phases: [{ kind: 'wave', tickRate: 30, duration: 3.3 }] });
  assert.equal(report.panel.atStart.aspd, 100);
  assert.ok(close(report.panel.atStart.interval, 1.05));
  const hits = sim.events.filter((e) => e.modelId === 'attack.normal');
  // 攻击间隔 1.05s → 帧对齐 32/30；t=0,1.067,2.133,3.2 共 4 次。
  assert.equal(hits.length, 4);
  for (const hit of hits) assert.ok(close(hit.amount, atk));
  assert.ok(close(report.metrics.battleDamage, atk * 4, 1e-6));
  assert.ok(close(report.metrics.battleDps, atk * 4 / 3.3, 1e-6));
});

test('青枳：S2 攻击力窗口 +20%（R7），第二次以后窗口延长', () => {
  const id = IDS.buildr;
  const atk = store.getStatFrameLoosely(id, 2, 60)!.atk + moduleAtk(id, 1);
  const { report, sim } = run(id, 'golden', 2, {}, { phases: [{ kind: 'wave', tickRate: 30, duration: 40 }] });
  assert.ok(report.panel.inSkill, 'S2 应有技能中面板');
  assert.ok(close(report.panel.inSkill!.atk, atk * 1.2), `inSkill atk=${report.panel.inSkill!.atk}`);
  const activeHits = sim.events.filter((e) => e.castIndex !== undefined);
  assert.ok(activeHits.length > 0);
  for (const hit of activeHits) assert.ok(close(hit.amount, atk * 1.2));

  const kit = kitMechanicsFor('buildr')({
    index: 2, stage: 1, golden: true, effects: {},
    basicAttack: { damageType: 'physical', attacksWhenInactive: true, attacksWhenActive: true },
    basicSkill: { mode: 'unsupported', attacksWhenInactive: true },
  });
  assert.equal(kit.activeModifiers!(1).find((m) => m.k === 'atkPct')?.v, 20);
  kit.start!({} as never); // 第一次施放
  assert.equal(kit.skillExtend!({} as never), 0);
  kit.start!({} as never); // 第二次施放起应无限持续
  assert.ok(kit.skillExtend!({} as never) > 1000, '第二次施放应把窗口拉长');
});

test('青枳：S2 第二次施放后无限持续，真实引擎不会再有第三次施放', () => {
  const id = IDS.buildr;
  // 第一次施放约 19s（初始 25 + 自然回技到 44），第二次约 78s；此后窗口无限、自然回技受阻，不再施放。
  const { sim } = run(id, 'golden', 2, {}, { phases: [{ kind: 'wave', tickRate: 30, duration: 200 }] });
  assert.equal(sim.main.casts.length, 2, `casts=${sim.main.casts.length}`);
  assert.ok(sim.main.end > 1e5, `end=${sim.main.end}`);
});

test('海沫/至简/青枳：byModel share 合计为 1 且伤害来源可分辨', () => {
  const cases = [[IDS.highmo, 1], [IDS.malist, 2], [IDS.buildr, 2]] as const;
  for (const [id, skill] of cases) {
    const { report } = run(id, 'golden', skill);
    assert.ok(report.byModel.length > 0, id);
    const sum = report.byModel.reduce((a, row) => a + row.share, 0);
    assert.ok(close(sum, 1, 1e-9), `${id} share=${sum}`);
  }
});

test('青枳：X 模组「阻挡时攻击力 +8%」按 blocking 条件触发', () => {
  const kit = kitMechanicsFor('buildr')({
    index: 1, stage: 1, moduleType: 'X', golden: true, effects: {},
    basicAttack: { damageType: 'physical', attacksWhenInactive: true, attacksWhenActive: true },
    basicSkill: { mode: 'unsupported', attacksWhenInactive: true },
  });
  const ctx = (blocking: boolean) => ({
    state: 'golden' as const, at: 0, alliesInRange: () => 0,
    stacks: () => 0, blocking,
  });
  assert.equal(kit.traitModifiers!(ctx(false)).find((m) => m.k === 'atkPct'), undefined);
  assert.equal(kit.traitModifiers!(ctx(true)).find((m) => m.k === 'atkPct')?.v, 8);
});
