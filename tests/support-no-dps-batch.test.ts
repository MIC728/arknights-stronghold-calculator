import test from 'node:test';
import assert from 'node:assert/strict';
import { calculate, createKitBuild, DEFAULT_FORMULA, DEFAULT_ROUNDING, kitVariants, store } from '../src/index.ts';
import type { CalculateInput, OperatorBuild, ScenarioProfile, TeamMember } from '../src/index.ts';
import { hasKitMechanics } from '../src/attack/builtin/operators/registry.ts';
import { simulateBattle } from '../src/engine/battle.ts';

const makeScenario = (
  duration: number,
  tickRate: 20 | 30 = 30,
  battle?: ScenarioProfile['battle'],
): ScenarioProfile => ({
  phases: [{ kind: tickRate === 20 ? 'boss' : 'wave', duration, tickRate }],
  target: { hp: 1e9, def: 0, res: 0 },
  formula: DEFAULT_FORMULA,
  rounding: DEFAULT_ROUNDING,
  ...(battle ? { battle } : {}),
});

const runBuild = (build: OperatorBuild, scenario: ScenarioProfile) => {
  const subject: TeamMember = {
    slotId: 'subject',
    role: 'subject',
    build: { ...build, ownCultivation: 'none', cultivationTier: 0 },
  };
  const input: CalculateInput = { team: { members: [subject] }, scenario };
  return { report: calculate(input), sim: simulateBattle(input, subject) };
};

const near = (a: number, b: number, tol = 1e-6) =>
  assert.ok(Math.abs(a - b) < tol, `${a} != ${b}`);

const MEDICS = [
  ['char_4222_taraxa', '风絮'],
  ['char_4224_turdus', '乌啾'],
  ['char_179_cgbird', '夜莺'],
  ['char_4042_lumen', '流明'],
  ['char_1016_agoat2', '纯烬艾雅法拉'],
] as const;

const ALL_SEVEN = [
  ...MEDICS,
  ['char_484_robrta', '罗比菈塔'],
  ['char_1031_slent2', '淬羽赫默'],
] as const;

test('7 名无输出/纯生存向医疗与辅助均已注册专属模型且不触发粗模警告', () => {
  for (const [id, name] of ALL_SEVEN) {
    const short = id.split('_').at(-1)!;
    assert.equal(hasKitMechanics(short), true, `${name} (${short}) 应已注册`);
    for (const { build } of kitVariants(id)) {
      for (const tickRate of [20, 30] as const) {
        const { report } = runBuild(build, makeScenario(60, tickRate));
        assert.ok(!report.warnings.some((w) => w.includes('使用粗模')), `${name} 不应出现粗模警告`);
        assert.ok(!report.warnings.some((w) => w.includes('所选技能待建模')), `${name} 不应出现待建模警告`);
        assert.ok(report.warnings.length >= 4, `${name} 应输出完整销账 warnings`);
      }
    }
  }
});

for (const [id, name] of MEDICS) {
  test(`${name}：全配装与 20/30 fps 下面板正确且 DPS 恒为 0`, () => {
    for (const { build, attributes } of kitVariants(id)) {
      const baseFrame = store.getStatFrameLoosely(id, build.elite, build.level)!;
      assert.ok(baseFrame, `${name} 缺少面板`);
      const modAspd = attributes?.attack_speed ?? 0;
      for (const tickRate of [20, 30] as const) {
        const { report, sim } = runBuild(build, makeScenario(60, tickRate));
        const expectedAtk = baseFrame.atk + (attributes?.atk ?? 0);
        near(report.panel!.frame.atk, expectedAtk);
        near(report.panel!.atStart.atk, expectedAtk);
        near(report.panel!.atStart.aspd, 100 + modAspd);
        near(report.panel!.atStart.interval, baseFrame.baseAttackTime / ((100 + modAspd) / 100));
        assert.equal(report.metrics.battleDamage, 0);
        assert.equal(report.byModel.length, 0);
        assert.equal(sim.events.length, 0);
        assert.ok(report.warnings.some((w) => w.includes('非输出') && w.includes('DPS=0')));
      }
    }
  });
}

test('夜莺 Y 模组固定攻速 +5/+6/+7 注入面板，DPS 仍为 0', () => {
  const id = 'char_179_cgbird';
  for (const [stage, bonus] of [[1, 5], [2, 6], [3, 7]] as const) {
    const build: OperatorBuild = {
      ...createKitBuild(id, 'golden', 3, 'uniequip_003_cgbird'),
      moduleStage: stage,
    };
    const { report, sim } = runBuild(build, makeScenario(60, 30));
    near(report.panel!.atStart.aspd, 100 + bonus);
    near(report.panel!.atStart.interval, 2.85 / (1 + bonus / 100));
    assert.equal(report.metrics.battleDamage, 0);
    assert.equal(sim.events.length, 0);
  }
});

test('乌啾/纯烬艾雅法拉潜能 0..5 与长窗技能（S1 无限 / 流明 S3 弹药）均保持 DPS=0', () => {
  for (const [id, bonus] of [['char_4224_turdus', 24], ['char_1016_agoat2', 23]] as const) {
    const baseFrame = store.getStatFrameLoosely(id, 2, 1)!;
    for (const potential of [0, 1, 2, 3, 4, 5] as const) {
      const build: OperatorBuild = { ...createKitBuild(id, 'normal', 1, null), potential };
      const { report } = runBuild(build, makeScenario(30, 30));
      near(report.panel!.frame.atk, baseFrame.atk + (potential >= 3 ? bonus : 0));
      assert.equal(report.metrics.battleDamage, 0);
    }
  }
  // 纯烬艾雅法拉 S1（持续无限）：74/68 SP 后开启，DPS 仍为 0 且 inSkill 面板正确。
  for (const [state, mult] of [['normal', 1.2], ['golden', 1.3]] as const) {
    const { report, sim } = runBuild(createKitBuild('char_1016_agoat2', state, 1, null), makeScenario(120, 30));
    assert.ok(report.battle!.skillCasts.length === 1);
    near(report.panel!.inSkill!.atk, report.panel!.frame.atk * mult);
    assert.equal(report.metrics.battleDamage, 0);
    assert.equal(sim.events.length, 0);
  }
  // 流明 S3（弹药治疗）：长窗保持 DPS=0。
  const lumenRes = runBuild(createKitBuild('char_4042_lumen', 'golden', 3, null), makeScenario(100, 30));
  assert.equal(lumenRes.report.metrics.battleDamage, 0);
  assert.equal(lumenRes.sim.events.length, 0);
});

test('罗比菈塔：S1 窗口物理加攻 +22%/+35%，S2 期间停攻', () => {
  const id = 'char_484_robrta';
  const normalAtk = store.getStatFrameLoosely(id, 2, 1)!.atk;
  const goldenAtk = store.getStatFrameLoosely(id, 2, 60)!.atk;

  // S1 R4: init 10, cost 35 -> cast at 25..55, atk +22%
  const s1n = runBuild(createKitBuild(id, 'normal', 1, null), makeScenario(60, 30));
  near(s1n.report.panel!.frame.atk, normalAtk);
  near(s1n.report.panel!.atStart.interval, 1.5);
  near(s1n.report.panel!.inSkill!.atk, normalAtk * 1.22);
  const s1nNormal = s1n.sim.events.find((e) => e.castIndex === undefined)!;
  const s1nSkill = s1n.sim.events.find((e) => e.castIndex === 0)!;
  near(s1nNormal.byType.physical, normalAtk);
  near(s1nSkill.byType.physical, normalAtk * 1.22);

  // S1 R7 (含 X 模组只加 hp/def 不加 atk): init 15, cost 30 -> cast at 15..45, atk +35%
  const s1g = runBuild(createKitBuild(id, 'golden', 1, 'uniequip_002_robrta'), makeScenario(60, 30));
  near(s1g.report.panel!.frame.atk, goldenAtk);
  near(s1g.report.panel!.inSkill!.atk, goldenAtk * 1.35);
  assert.ok(s1g.sim.events.every((e) => e.byType.physical === e.amount));
  near(s1g.sim.events.find((e) => e.castIndex === 0)!.byType.physical, goldenAtk * 1.35);

  // S2 R4: init 5, cost 40 -> cast at 35..60 停攻
  const s2n = runBuild(createKitBuild(id, 'normal', 2, null), makeScenario(60, 30));
  assert.equal(s2n.report.battle!.skillWindows.length, 1);
  const [win] = s2n.report.battle!.skillWindows;
  near(win!.start, 35);
  near(win!.end, 60);
  assert.equal(s2n.sim.events.filter((e) => e.t >= win!.start - 1e-6 && e.t < win!.end - 1e-6).length, 0);
  assert.ok(s2n.report.byModel.every((m) => m.modelId === 'attack.normal'));
});

test('淬羽赫默：技能期间停攻、Y 模组常态双目标法术普攻、S3 单次作战至多施放 2 次', () => {
  const id = 'char_1031_slent2';

  // S1/S2/S3 均在技能窗口内停攻，所有伤害为法术 attack.normal
  for (const skill of [1, 2, 3] as const) {
    const { report, sim } = runBuild(createKitBuild(id, 'normal', skill, null), makeScenario(120, 30));
    near(report.panel!.atStart.interval, 1.6);
    assert.ok(report.battle!.skillWindows.length >= 1, `S${skill} 应至少施放 1 次`);
    for (const w of report.battle!.skillWindows) {
      const during = sim.events.filter((e) => e.t >= w.start - 1e-6 && e.t < w.end - 1e-6);
      assert.equal(during.length, 0, `S${skill} 窗口 [${w.start}, ${w.end}) 不应攻击`);
    }
    assert.ok(sim.events.every((e) => e.byType.arts === e.amount && e.modelId === 'attack.normal'));
  }

  // 多目标（3 木桩）：无模组 / X 模组打 1 目标，Y 模组打 2 目标（S1 开技前 t < 20s 窗口内精确对比）
  const multi = makeScenario(15, 30, { targetCount: 3 });
  const xRes = runBuild(createKitBuild(id, 'golden', 1, 'uniequip_002_slent2'), multi);
  const yRes = runBuild(createKitBuild(id, 'golden', 1, 'uniequip_003_slent2'), multi);
  assert.ok(xRes.sim.events.length > 0);
  assert.equal(yRes.sim.events.length, xRes.sim.events.length * 2);
  near(yRes.report.metrics.battleDamage, yRes.report.panel!.frame.atk * yRes.sim.events.length);

  // S3 单次作战最多 2 次：300s 连续战斗（R4: init 20, cost 46, dur 60 -> 26..86, 132..192, 第 3 次 238 被拦截）
  const longSingle = runBuild(createKitBuild(id, 'normal', 3, null), makeScenario(300, 30));
  assert.equal(longSingle.report.battle!.skillCasts.length, 2);
  assert.ok(longSingle.sim.events.some((e) => e.t > 240), '第 2 次 S3 结束后应持续常态法术普攻');

  // resetEachPhase: true 时每回合各自重置 2 次上限
  const twoRounds: ScenarioProfile = {
    phases: [
      { kind: 'wave', duration: 300, tickRate: 30 },
      { kind: 'wave', duration: 300, tickRate: 30 },
    ],
    target: { hp: 1e9, def: 0, res: 0 },
    formula: DEFAULT_FORMULA,
    rounding: DEFAULT_ROUNDING,
    battle: { resetEachPhase: true },
  };
  const resetRes = runBuild(createKitBuild(id, 'normal', 3, null), twoRounds);
  assert.equal(resetRes.report.battle!.skillCasts.length, 4);
});
