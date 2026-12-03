import assert from 'node:assert/strict';
import test from 'node:test';
import {
  activeCovenants, kitVariants, calculate, createKitBuild, DEFAULT_FORMULA, DEFAULT_ROUNDING, estimateUrsusStacks, roundHalfToEven, store,
} from '../src/index.ts';
import type { CalculateInput, ScenarioProfile, TeamMember } from '../src/index.ts';

const ids = {
  eyja: 'char_180_amgoat', enya: 'char_1046_sbell2', m3: 'char_4179_monstr',
  clem: 'char_4231_clemnt', logos: 'char_4133_logos', bard: 'char_4134_cetsyr',
  oxi: 'char_4247_oxi', chen3: 'char_1050_chen3', oblvns: 'char_4182_oblvns',
  wisdel: 'char_1035_wisdel',
} as const;
const scenario: ScenarioProfile = {
  phases: [{ kind: 'wave', tickRate: 30, duration: 85 }],
  formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING, target: { hp: 1e9, def: 350, res: 35 },
};
const member = (slotId: string, operatorId: string, skill: 1 | 2 | 3, role: TeamMember['role'] = 'subject'): TeamMember =>
  ({ slotId, build: createKitBuild(operatorId, 'golden', skill), role });
const run = (members: TeamMember[], over: Partial<CalculateInput> = {}) =>
  calculate({ team: { members }, scenario, bucketSeconds: 0, ...over });

test('十一人三个技能的 90 种模式内配装都通过 calculate 入口', () => {
  const variants = Object.values(ids).flatMap(kitVariants);
  assert.equal(variants.length, 90);
  assert.equal(new Set(variants.map((v) => v.id)).size, variants.length);
  for (const v of variants) {
    const report = run([{ slotId: 'subject', role: 'subject', build: v.build }]);
    assert.ok(Number.isFinite(report.metrics.battleDps), v.id);
    assert.ok(report.battle, v.id);
    assert.equal(v.skill.rank, v.build.state === 'normal' ? 4 : 7);
    assert.equal(store.skillsForOperator(v.build.operatorId).length, 6);
    assert.equal(v.stage === 0, v.build.state === 'normal' || v.build.moduleId === null);
    // 模组固定攻击力只能加一次：面板 frame = 原始关键帧 + 当前模组档 atk
    const raw = store.getStatFrameLoosely(v.build.operatorId, v.build.elite, v.build.level)!;
    assert.equal(report.panel?.frame.atk, raw.atk + (v.attributes?.atk ?? 0), v.id);
  }
});

test('初雪受冻结目标影响的伤害，仍使用快照层数，技能释放时间不变', () => {
  const subject = member('snow', ids.enya, 3);
  const covenants = [{ id: 'kjeragShip', active: true, contributors: 3, stacks: 100 }] as const;
  const bare = run([subject], { covenants });
  const frozen = run([subject], { covenants, scenario: {
    ...scenario, battle: { events: [{ at: 1, kind: 'freeze', target: 0, duration: 80 }] },
  } });
  assert.deepEqual(frozen.battle?.skillCasts, bare.battle?.skillCasts);
  assert.equal(frozen.battle?.covenantStacks.kjeragShip, 100);
  assert.ok(frozen.metrics.battleDamage > bare.metrics.battleDamage);
});

test('盟约自动按户口去重并使用快照层数，手动可覆盖档位和关闭推导', () => {
  const eyja = member('eyja', ids.eyja, 1);
  const enya = member('enya', ids.enya, 1, 'support');
  const logos = member('logos', ids.logos, 1, 'support');
  const bard = member('bard', ids.bard, 1, 'support');
  const snapshot = [{ id: 'arcaneShip', active: false, contributors: 0, stacks: 100 }];
  const two = activeCovenants([eyja, enya, { ...enya, slotId: 'duplicate' }], snapshot, 3, 'auto');
  assert.deepEqual(two.get('arcaneShip'), { id: 'arcaneShip', active: true, contributors: 2, stacks: 100 });
  const three = activeCovenants([eyja, enya, logos, bard], snapshot, 4, 'auto');
  assert.equal(three.get('arcaneShip')?.contributors, 3);
  assert.equal(three.get('kjeragShip')?.active, false);
  const twoKjerag = [{ ...eyja, covenantIds: ['kjeragShip'] }, enya, bard];
  const withHarmony = activeCovenants(twoKjerag, [], 3, 'auto');
  assert.equal(withHarmony.get('kjeragShip')?.active, true);
  assert.equal(withHarmony.get('kjeragShip')?.contributors, 2);
  assert.deepEqual([...activeCovenants([eyja, enya, logos], snapshot, 3, 'manual').values()], snapshot);
  const manual = run([eyja], { covenantMode: 'manual', covenants: [{ ...snapshot[0]!, active: true, contributors: 3 }] });
  const automatic = run([eyja], { covenantMode: 'auto', covenants: snapshot });
  assert.ok(manual.byModel.some((row) => row.modelId === 'covenant:arcaneShip'));
  assert.ok(automatic.byModel.every((row) => row.modelId !== 'covenant:arcaneShip'));
});

test('重复干员的奥术与精准各只计一个户口，绝技按精锐上阵位计数', () => {
  const eyja = member('eyja-1', ids.eyja, 1);
  const copies = [eyja, { ...eyja, slotId: 'eyja-2', role: 'support' }, { ...eyja, slotId: 'eyja-3', role: 'support' }] satisfies TeamMember[];
  const imported = [{ id: 'arcaneShip', active: true, contributors: 3, stacks: 0 }];
  const states = activeCovenants(copies, imported, 3, 'auto');
  assert.deepEqual(states.get('arcaneShip'), { id: 'arcaneShip', active: false, contributors: 1, stacks: 0 });
  assert.deepEqual(states.get('suntShip'), { id: 'suntShip', active: true, contributors: 3, stacks: 0 });

  const hunt = { ...eyja, build: { ...eyja.build, operatorId: 'char_4211_snhunt' } };
  const huntStates = activeCovenants([hunt, { ...hunt, slotId: 'hunt-2' }, { ...hunt, slotId: 'hunt-3' }], [], 3, 'auto');
  assert.deepEqual(huntStates.get('preciShip'), { id: 'preciShip', active: false, contributors: 1, stacks: 0 });

  const report = run(copies, { covenantMode: 'auto', covenants: imported });
  assert.ok(report.byModel.every((row) => row.modelId !== 'covenant:arcaneShip'));
  assert.ok(report.panel?.atStart.modifiers.some((modifier) => modifier.src === 'covenant:suntShip'));
});

test('六人模型接受全队灵巧和由通用干员受击触发的坚守脆弱', () => {
  const subject = member('logos', ids.logos, 1);
  const tank: TeamMember = { slotId: 'tank', role: 'support', build: { ...subject.build, operatorId: 'char_113_cqbw' },
    covenantIds: ['steadShip'], alliesInRange: [] };
  const covenants = [{ id: 'steadShip', stacks: 0, active: true, contributors: 3 }];
  const noFragility = { ...scenario, battle: { steadfastUptime: 0 } };
  const bare = run([subject, tank], { covenants, covenantMode: 'manual', scenario: noFragility });
  const buffed = run([subject, tank], { covenantMode: 'manual', scenario: noFragility, covenants: [
    ...covenants, { id: 'skillfulShip', stacks: 30, active: true, contributors: 2 },
  ] });
  assert.ok(buffed.metrics.battleDamage > bare.metrics.battleDamage);
  const afterHit = run([subject, tank], { covenants, covenantMode: 'manual', scenario: { ...noFragility, battle: {
    steadfastUptime: 0,
    events: [{ kind: 'hit-by', at: 0, slotId: tank.slotId, target: 0 }],
  } } });
  assert.equal(afterHit.target?.fragility.arts, 40);
  assert.ok(afterHit.metrics.battleDamage > bare.metrics.battleDamage);
});

test('吞噬保留基础攻击力收益，盟约层数保持输入快照', () => {
  const clem = { ...member('clem', ids.clem, 1), pos: { row: 0, col: 0 }, facing: [0, 1] as const };
  const victim = { ...member('eyja', ids.eyja, 3, 'support'), pos: { row: 0, col: 1 } };
  const covenants = [{ id: 'egirShip', active: true, contributors: 3, stacks: 120 }] as const;
  const base = run([clem], { covenants });
  const engulf = run([clem, victim], { covenants });
  assert.equal(engulf.battle?.covenantStacks.egirShip, 120);
  assert.ok(engulf.metrics.battleDamage > base.metrics.battleDamage);
});

test('乌萨斯两种击倒数与可变倍率独立，基础快照和其他盟约不变', () => {
  const ursus = { id: 'ursusShip', active: true, contributors: 6, stacks: 120 };
  assert.equal(estimateUrsusStacks(ursus, { kills: 50 }), 200);
  assert.equal(estimateUrsusStacks({ ...ursus, contributors: 3 }, { kills: 100 }), 200);
  assert.equal(estimateUrsusStacks(ursus, { kills: 100, stacksPerKill: 8 }), 800);
  assert.equal(estimateUrsusStacks({ ...ursus, active: false }, { kills: 100, stacksPerKill: 8 }), 0);
  const subject = { ...member('logos', ids.logos, 3), covenantIds: ['ursusShip'] };
  const covenants = [ursus, { id: 'arcaneShip', active: true, contributors: 2, stacks: 100 }];
  const first = run([subject], { covenants, ursusEstimate: { kills: 50, stacksPerKill: 6 } });
  const second = run([subject], { covenants, ursusEstimate: { kills: 100, stacksPerKill: 6 } });
  assert.equal(first.battle?.ursusTemporaryStacks, 300);
  assert.equal(second.battle?.ursusTemporaryStacks, 600);
  assert.ok(second.metrics.battleDamage > first.metrics.battleDamage);
  assert.equal(first.battle?.covenantStacks.ursusShip, 120);
  assert.equal(second.battle?.covenantStacks.arcaneShip, 100);
  assert.equal(ursus.stacks, 120);
});

test('六人联动会读取各自选择的技能和治疗事件', () => {
  const eyja = { ...member('eyja', ids.eyja, 3), pos: { row: 0, col: 0 } };
  const bard = member('bard', ids.bard, 2, 'support');
  const bardS1 = member('bard', ids.bard, 1, 'support');
  const m3 = { ...member('m3', ids.m3, 3, 'support'), summonPos: { row: 0, col: 1 } };
  const pair = run([eyja, bard]);
  const unbuffed = run([eyja, bardS1]);
  assert.ok(pair.metrics.battleDamage > unbuffed.metrics.battleDamage);
  const healed = run([eyja, bard, m3], { scenario: { ...scenario,
    battle: { events: [{ kind: 'heal', at: 20, slotId: 'm3', recipients: ['eyja'] }] },
  } });
  assert.ok(healed.metrics.battleDamage > pair.metrics.battleDamage);
});

test('熔毁由治疗回技开启，只打阻挡目标，未给 block 时默认阻挡当前目标', () => {
  const m3 = member('m3', ids.m3, 3);
  const healEvents = Array.from({ length: 8 }, (_, i) => ({
    kind: 'heal' as const, at: 3 * i, slotId: 'm3', recipients: ['m3'],
  }));
  const withBlock = (targets?: number[]) => run([m3], { scenario: { ...scenario, battle: {
    targetCount: 3,
    events: targets
      ? [...healEvents, { kind: 'block' as const, at: 1, slotId: 'm3', targets }]
      : healEvents,
  } } });
  const blocked = withBlock([0, 1, 2]);
  const single = withBlock([0]);
  const open = withBlock();
  assert.ok(blocked.byType.true > 0);
  // 未提供 block 事件时按最理想情况视为阻挡当前目标（至多 2 个）
  assert.equal(open.metrics.battleDamage, blocked.metrics.battleDamage);
  // 只阻挡 1 个目标时，只打 1 个
  assert.ok(single.metrics.battleDamage < blocked.metrics.battleDamage);
  assert.deepEqual(blocked.battle?.skillCasts, open.battle?.skillCasts);
});

test('克莱门莎 S2 漩涡默认覆盖当前目标，不依赖 vortex 事件', () => {
  const clem = member('clem', ids.clem, 2);
  const report = run([clem]);
  // 漩涡每 1s 造成物理伤害与 200 侵蚀损伤；没有 vortex 事件时也必须计入。
  assert.ok(report.byType.element > 0, '缺少漩涡的侵蚀损伤');
});

test('克莱门莎 S2 有 vortex 事件时只作用于漩涡内目标', () => {
  const clem = member('clem', ids.clem, 2);
  const centered = run([clem], { scenario: { ...scenario,
    battle: { targetCount: 2, targetPositions: [{ row: 0, col: 0 }, { row: 9, col: 9 }],
      events: [{ kind: 'vortex', at: 1, slotId: clem.slotId, targets: [0] }] } } });
  const both = run([clem], { scenario: { ...scenario,
    battle: { targetCount: 2, targetPositions: [{ row: 0, col: 0 }, { row: 9, col: 9 }],
      events: [{ kind: 'vortex', at: 1, slotId: clem.slotId, targets: [0, 1] }] } } });
  assert.ok(both.byType.element > centered.byType.element);
});

test('生死定夺先分别结算普通与暴击的减伤，再计算期望', () => {
  const clem = member('clem', ids.clem, 1);
  const atk = roundHalfToEven(store.getStatFrameLoosely(ids.clem, 2, 60)!.atk * 1.1);
  const report = run([clem], { scenario: {
    ...scenario,
    phases: [{ kind: 'wave', tickRate: 30, duration: 0.1 }],
    target: { ...scenario.target, def: 1.15 * atk },
  } });
  assert.ok(Math.abs(report.byType.physical - atk * (0.75 * 0.05 + 0.25 * 0.2)) < 1e-8);
  assert.equal(report.overall.hits, 1);
});

test('语汇演化按概率分配给多个目标，固定法伤加算随命中概率折算', () => {
  const logos: TeamMember = { slotId: 'logos', role: 'subject', build: createKitBuild(ids.logos, 'normal', 3) };
  const atk = roundHalfToEven(store.getStatFrameLoosely(ids.logos, 2, 1)!.atk * 1.1);
  const input: ScenarioProfile = {
    ...scenario, phases: [{ kind: 'wave', tickRate: 30, duration: 0.1 }],
    battle: { targetCount: 2, seed: 1 },
  };
  const report = run([logos], { scenario: input });
  const main = (atk + 150) * 0.75;
  const proc = 0.2 * ((atk * 0.6 + 150) * 0.75 + atk * 0.6 * 0.65);
  assert.ok(Math.abs(report.byType.arts - (main + proc)) < 1e-8);
  assert.ok(Math.abs(report.overall.hits - 1.4) < 1e-8);
  assert.deepEqual(report, run([logos], { scenario: { ...input, battle: { targetCount: 2, seed: 999 } } }));
});

test('重构体与战术协同按全队处理（不模拟站位）', () => {
  const eyja = { ...member('eyja', ids.eyja, 3), pos: { row: 9, col: 9 } };
  const m3 = { ...member('m3', ids.m3, 2, 'support'), pos: { row: 0, col: 0 } };
  const bard = { ...member('bard', ids.bard, 2, 'support'), pos: { row: 1, col: 0 } };
  // 战术协同已按 100% 覆盖常驻，不再需要 heal 事件才生效。
  const m3Only = run([eyja, m3]);
  const both = run([eyja, m3, bard]);
  // M3 的范围拐按全队处理：即使显式 alliesInRange: [] 也不再排除它（因为我们不模拟站位）。
  const m3Restricted = run([eyja, { ...m3, alliesInRange: [] }]);
  assert.ok(Math.abs(m3Restricted.metrics.battleDamage - m3Only.metrics.battleDamage) < 1e-6,
    'M3 的范围拐不应被 alliesInRange 排除');
  // 魔王（bard）不是 M3，其鼓舞仍按 alliesInRange 控制。
  const bardRestricted = run([eyja, m3, { ...bard, alliesInRange: [] }]);
  assert.ok(both.metrics.battleDamage > bardRestricted.metrics.battleDamage, '魔王鼓舞仍受 alliesInRange 限制');
  assert.ok(both.metrics.battleDamage > m3Only.metrics.battleDamage);
});

test('通用攻击模型也收到首批干员的光环和限时鼓舞', () => {
  const generic: TeamMember = {
    slotId: 'generic', role: 'subject', pos: { row: 7, col: 9 },
    build: { ...createKitBuild(ids.clem, 'golden', 1), operatorId: 'char_4145_ulpia' },
  };
  const m3 = { ...member('m3', ids.m3, 2, 'support'), pos: { row: 0, col: 0 } };
  const bard = member('bard', ids.bard, 2, 'support');
  const baseline = run([generic]);
  const buffed = run([generic, m3, bard]);
  const auraOnly = run([generic, m3]);
  assert.ok(auraOnly.metrics.battleDamage > baseline.metrics.battleDamage);
  assert.ok(buffed.metrics.battleDamage > auraOnly.metrics.battleDamage);
  // 魔王 S3 只给生命上限，通用攻击不应收到旧静态 S2 攻击鼓舞。
  assert.equal(run([generic, m3, member('bard', ids.bard, 3, 'support')]).metrics.battleDamage,
    auraOnly.metrics.battleDamage);
});

test('乱火与迅捷按期望技力安排施法', () => {
  const long: ScenarioProfile = { ...scenario, phases: [{ kind: 'wave', tickRate: 30, duration: 120 }] };
  const eyja = run([member('eyja', ids.eyja, 3)], { scenario: long });
  assert.equal(eyja.battle?.skillCasts[0], 29);
  const bard = run([member('bard', ids.bard, 2)], {
    scenario: long, covenants: [{ id: 'swiftShip', active: true, contributors: 2, stacks: 40 }],
  });
  assert.deepEqual(bard.battle?.skillCasts, [25, 89.9]);
});
