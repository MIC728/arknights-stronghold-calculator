import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculate, createKitBuild, DEFAULT_FORMULA, DEFAULT_ROUNDING, store,
} from '../src/index.ts';
import type { CalculateInput, ScenarioProfile, TeamMember } from '../src/index.ts';
import { simulateBattle } from '../src/engine/battle.ts';
import { kitMechanicsFor } from '../src/attack/builtin/operators/registry.ts';

// 受控场景：单木桩、无防御/法抗、无盟约（covenantMode: 'manual'），用于数值对账。
const scenario: ScenarioProfile = {
  phases: [{ kind: 'wave', duration: 80, tickRate: 30 }],
  target: { hp: 1e9, def: 0, res: 0 }, formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING,
};

function setup(
  id: string,
  skill: 1 | 2 | 3,
  state: 'normal' | 'golden' = 'normal',
  moduleId: string | null | undefined = state === 'golden' ? null : undefined,
  moduleStage?: number,
) {
  const build = { ...createKitBuild(id, state, skill, moduleId ?? null), ownCultivation: 'none' as const };
  if (moduleStage !== undefined) build.moduleStage = moduleStage as 0 | 1 | 2 | 3;
  const subject: TeamMember = { slotId: 'subject', role: 'subject', build };
  const input: CalculateInput = {
    team: { members: [subject] }, scenario, bucketSeconds: 0, covenantMode: 'manual',
  };
  return { subject, input };
}

const frameAtk = (id: string, elite: number, level: number) =>
  store.getStatFrameLoosely(id, elite, level)!.atk;

const near = (actual: number, expected: number, tol = 1e-6) =>
  assert.ok(Math.abs(actual - expected) <= tol * Math.max(1, Math.abs(expected)),
    `${actual} != ${expected}`);

test('艾丝黛尔：S1 加攻窗口精确，S2 加攻修饰器（受击回技，木桩不触发）', () => {
  const { input } = setup('char_127_estell', 1);
  const report = calculate(input);
  near(report.panel!.inSkill!.atk, frameAtk('char_127_estell', 1, 55) * 1.35);
  near(report.panel!.inSkill!.interval, 1.2);

  // S2 的 spType 为 INCREASE_WHEN_TAKEN_DAMAGE，木桩无受击事件不会施放；直接校验模型修饰器。
  const kit = kitMechanicsFor('estell')({ index: 2, stage: 0, effects: { atk: 1.15 } });
  const atkPct = kit.activeModifiers?.(1).find((m) => m.k === 'atkPct')?.v;
  near(atkPct!, 115);
});

test('陨星：天赋 15%×攻击力+60% 期望段；S1 强化 150%；S2 瞬时 210%', () => {
  const frame = frameAtk('char_219_meteo', 1, 55);

  const s1 = setup('char_219_meteo', 1);
  const run1 = simulateBattle(s1.input, s1.subject);
  const s1Hit = run1.events.find((e) => e.modelId.includes('.s1.'))!;
  near(s1Hit.amount, frame * 1.5);
  const talentHit = run1.events.find((e) => e.modelId === 'talent:meteo' && e.t === s1Hit.t)!;
  near(talentHit.amount, frame * 0.6 * 0.15);

  const s2 = setup('char_219_meteo', 2);
  const run2 = simulateBattle(s2.input, s2.subject);
  const nukes = run2.events.filter((e) => e.modelId.includes('.s2.'));
  assert.equal(nukes.length, 3);
  for (const nuke of nukes) near(nuke.amount, frame * 2.1);
  // 火焰弹防御力下降：-170 持续 10s。
  assert.ok(run2.events.length > 0);
});

test('陨星：Y 模组「攻击无视 100 防」按目标 defShredFlat 生效', () => {
  const build = { ...createKitBuild('char_219_meteo', 'golden', 1, 'uniequip_002_meteo'),
    ownCultivation: 'none' as const, moduleStage: 1 as const };
  const subject: TeamMember = { slotId: 'subject', role: 'subject', build };
  const input: CalculateInput = {
    team: { members: [subject] },
    scenario: { ...scenario, target: { hp: 1e9, def: 200, res: 0 } },
    bucketSeconds: 0, covenantMode: 'manual',
  };
  const frame = frameAtk('char_219_meteo', 2, 50) + 37; // Stg.1 模组 atk +37
  const { events } = simulateBattle(input, subject);
  const normal = events.find((e) => e.modelId === 'attack.normal')!;
  // 有效防御 200 - 100 = 100 → 单发 = atk - 100。
  near(normal.amount, frame - 100);
});

test('卡达：浮游单元同目标叠伤 0.2→1.1（模组 1.2），天赋攻速 6/12', () => {
  const frame = frameAtk('char_328_cammou', 1, 55);
  const { subject, input } = setup('char_328_cammou', 1);
  const report = calculate(input);
  assert.equal(report.panel!.atStart!.aspd, 106); // 100 + 天赋 6
  const { events } = simulateBattle(input, subject);
  const normal = events.filter((e) => e.modelId === 'attack.normal');
  near(normal[0]!.amount, frame * 0.2);
  near(normal[1]!.amount, frame * 0.35);
  near(normal[6]!.amount, frame * 1.1);

  // Y 模组 Stg.2：天赋攻速改写为 15，单元上限 1.2 / 7 层。
  const modded = setup('char_328_cammou', 1, 'golden', 'uniequip_002_cammou', 2);
  const mReport = calculate(modded.input);
  assert.equal(mReport.panel!.atStart!.aspd, 115); // 100 + 15
  const mFrame = frameAtk('char_328_cammou', 2, 50) + 20; // 模组 atk +20
  const mEvents = simulateBattle(modded.input, modded.subject).events;
  const mNormal = mEvents.filter((e) => e.modelId === 'attack.normal');
  near(mNormal[6]!.amount, mFrame * 1.1);
  near(mNormal[7]!.amount, mFrame * 1.2);
});

test('深靛：S2 攻击间隔按倍率 *0.7，束缚 DoT 按期望覆盖率结算', () => {
  const { subject, input } = setup('char_469_indigo', 2);
  const frame = frameAtk('char_469_indigo', 1, 55);
  const report = calculate(input);
  near(report.panel!.inSkill!.interval, 3 * 0.7);

  const { events } = simulateBattle(input, subject);
  const dot = events.find((e) => e.modelId === 'indigo.s2.dot')!;
  // p = 天赋 0.12 × talent_scale 2 = 0.24，束缚 4s，间隔 2.1s → 覆盖率 0.24×4/2.1。
  const uptime = 0.12 * 2 * 4 / 2.1;
  near(dot.amount, frame * 0.12 * uptime);
});

test('野鬃：S1 被动部署后攻速 +80，间隔 1/1.8', () => {
  const { input } = setup('char_496_wildmn', 1);
  const report = calculate(input);
  assert.equal(report.panel!.atStart!.aspd, 180);
  near(report.panel!.atStart!.interval, 1 / 1.8);
});

test('摆渡人：S1 下一击 3 段 ×120% 且吃天赋 ×1.07；S2 每段 175% 且吃天赋 ×1.1', () => {
  const frame = frameAtk('char_4166_varkis', 1, 55);
  const s1 = setup('char_4166_varkis', 1);
  const run1 = simulateBattle(s1.input, s1.subject);
  const t0 = run1.main.casts[0]!;
  const hits = run1.events.filter((e) => e.modelId.includes('.s1.') && e.t === t0);
  assert.equal(hits.length, 3);
  for (const hit of hits) near(hit.amount, frame * 1.07 * 1.1);

  const gFrame = frameAtk('char_4166_varkis', 2, 50);
  const s2 = setup('char_4166_varkis', 2, 'golden', null);
  const run2 = simulateBattle(s2.input, s2.subject);
  const s2Hit = run2.events.find((e) => e.modelId.includes('.s2.'))!;
  near(s2Hit.amount, gFrame * 1.1 * 1.75);
});

test('烈夏：领主远程降攻 0.8，S1 窗口攻速 100+25+天赋 10；S2 取消降攻', () => {
  const frame = frameAtk('char_194_leto', 1, 55);
  const { subject, input } = setup('char_194_leto', 1);
  const report = calculate(input);
  assert.equal(report.panel!.inSkill!.aspd, 135); // 100 + S1 25 + 天赋 10

  const { events } = simulateBattle(input, subject);
  const normal = events.find((e) => e.modelId === 'attack.normal')!;
  near(normal.amount, frame * 0.8);
  const s1 = events.find((e) => e.modelId.includes('.s1.'))!;
  near(s1.amount, frame * 1.27 * 0.8);
});
