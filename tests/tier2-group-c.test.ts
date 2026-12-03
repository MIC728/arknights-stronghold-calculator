import test from 'node:test';
import assert from 'node:assert/strict';
import { calculate, createKitBuild, DEFAULT_FORMULA, DEFAULT_ROUNDING, store } from '../src/index.ts';
import type { CalculateInput, ScenarioProfile, TeamMember } from '../src/index.ts';
import { simulateBattle } from '../src/engine/battle.ts';

const scenario: ScenarioProfile = {
  phases: [{ kind: 'wave', duration: 60, tickRate: 30 }],
  target: { hp: 1e9, def: 0, res: 0 }, formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING,
};

function setup(id: string, skill: 1 | 2 | 3, state: 'normal' | 'golden' = 'normal',
  profile: ScenarioProfile = scenario) {
  const subject: TeamMember = {
    slotId: 'subject', role: 'subject',
    build: { ...createKitBuild(id, state, skill), ownCultivation: 'none' },
  };
  const input: CalculateInput = { team: { members: [subject] }, scenario: profile };
  return { subject, input };
}

const near = (a: number, b: number, tol = 1e-9) => assert.ok(Math.abs(a - b) < tol, `${a} != ${b}`);

test('蛇屠箱：纯生存技能，DPS 仅物理普攻', () => {
  const id = 'char_150_snakek';
  const { subject, input } = setup(id, 2);
  const report = calculate(input);
  const { events } = simulateBattle(input, subject);
  const frame = store.getStatFrameLoosely(id, 1, 60)!;

  near(report.panel!.frame.atk, 310);
  near(report.panel!.frame.atk, frame.atk);
  near(report.panel!.atStart.atk, frame.atk);
  assert.equal(report.panel!.atStart.interval, 1.2);
  assert.equal(events[0]!.amount, frame.atk);
  assert.equal(events[0]!.byType.physical, frame.atk);
  assert.ok(report.byModel.every(({ modelId }) => modelId === 'attack.normal'));
  assert.ok(report.warnings.some((w) => w.includes('壳状防御') && w.includes('生存向')));
});

test('砾：快速复活技能全是防御/屏障，DPS 仅物理普攻', () => {
  const id = 'char_237_gravel';
  const { subject, input } = setup(id, 1);
  const report = calculate(input);
  const { events } = simulateBattle(input, subject);
  const frame = store.getStatFrameLoosely(id, 1, 60)!;

  near(report.panel!.frame.atk, frame.atk);
  near(report.panel!.atStart.atk, frame.atk);
  assert.equal(report.panel!.atStart.interval, 0.93);
  assert.equal(events[0]!.amount, frame.atk);
  assert.equal(events[0]!.byType.physical, frame.atk);
  assert.ok(report.byModel.every(({ modelId }) => modelId === 'attack.normal'));
  assert.ok(report.warnings.some((w) => w.includes('生存向')));
  assert.ok(report.warnings.some((w) => w.includes('屏障')));
});

for (const [id, name] of [
  ['char_4139_papyrs', '莎草'],
  ['char_4114_harold', '哈洛德'],
  ['char_4163_rosesa', '瑰盐'],
] as const) {
  test(`${name}：医疗非输出，面板正确且 DPS=0`, () => {
    const frame = store.getStatFrameLoosely(id, 1, 60)!;
    for (const skill of [1, 2] as const) {
      const { subject, input } = setup(id, skill);
      const report = calculate(input);
      const { events } = simulateBattle(input, subject);
      near(report.panel!.frame.atk, frame.atk);
      near(report.panel!.atStart.atk, frame.atk);
      assert.equal(report.panel!.atStart.interval, frame.baseAttackTime);
      assert.equal(report.metrics.battleDamage, 0);
      assert.equal(report.byModel.length, 0);
      assert.equal(events.length, 0);
      assert.ok(report.warnings.some((w) => w.includes('非输出') && w.includes('DPS=0')));
    }
  });
}

test('铸铁：S2 加攻进入法术普攻；Y 模组使阻挡目标额外承受 10% 法术伤害', () => {
  const id = 'char_333_sidero';
  const frame = store.getStatFrameLoosely(id, 1, 60)!;

  const normal = setup(id, 2);
  const rn = calculate(normal.input);
  const bn = simulateBattle(normal.input, normal.subject);
  assert.equal(rn.panel!.frame.atk, frame.atk);
  near(rn.panel!.inSkill!.atk, frame.atk * 1.6);
  const skillNormal = bn.events.find((e) => e.castIndex === 0)!;
  near(skillNormal.amount, frame.atk * 1.6);
  assert.equal(skillNormal.byType.arts, skillNormal.amount);

  const golden = setup(id, 2, 'golden');
  const rg = calculate(golden.input);
  const bg = simulateBattle(golden.input, golden.subject);
  const skillGolden = bg.events.find((e) => e.castIndex === 0)!;
  near(rg.panel!.inSkill!.atk, rg.panel!.frame.atk * 1.8);
  near(skillGolden.amount, rg.panel!.frame.atk * 1.8 * 1.1);
  assert.equal(skillGolden.byType.arts, skillGolden.amount);
  assert.ok(rg.warnings.some((w) => w.includes('击杀') && w.includes('未计入')));
});

test('泡泡：S2 停止攻击，受击反伤按当前防御力 40% 结算', () => {
  const id = 'char_381_bubble';
  const frame = store.getStatFrameLoosely(id, 1, 60)!;

  const plain = setup(id, 2, 'golden');
  const rp = calculate(plain.input);
  const bp = simulateBattle(plain.input, plain.subject);
  near(rp.panel!.frame.atk, 358);
  assert.equal(bp.events.filter((e) => e.modelId === 'bubble.s2.reflect').length, 0);
  assert.ok(rp.warnings.some((w) => w.includes('hit-by')));

  const hitScenario: ScenarioProfile = {
    ...scenario,
    phases: [{ kind: 'wave', duration: 120, tickRate: 30 }],
    battle: { events: [{ at: 60, slotId: 'subject', kind: 'hit-by', target: 0 }] },
  };
  const hit = setup(id, 2, 'golden', hitScenario);
  const rh = calculate(hit.input);
  const { events } = simulateBattle(hit.input, hit.subject);
  const reflect = events.filter((e) => e.modelId === 'bubble.s2.reflect');
  assert.equal(reflect.length, 1);
  near(reflect[0]!.amount, rh.panel!.frame.def * 1.85 * 0.4);
  assert.equal(reflect[0]!.byType.physical, reflect[0]!.amount);
  assert.ok(reflect[0]!.amount > frame.atk);
});
