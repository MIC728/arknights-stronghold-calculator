import assert from 'node:assert/strict';
import test from 'node:test';
import { morphs } from '../src/attack/builtin/operators/morphs.ts';
import type { BattleActions, Strike } from '../src/attack/builtin/operators/types.ts';
import { getOperatorKit, resolveTalents } from '../src/data/kits.ts';
import { getPotential } from '../src/data/store.ts';
import { simulateTeamBattle } from '../src/engine/battle.ts';
import { calculate, createKitBuild, DEFAULT_FORMULA, DEFAULT_ROUNDING, kitVariants, resolveBoss } from '../src/index.ts';
import type { BattleSetup, CalculateInput, OperatorBuild } from '../src/index.ts';

const ID = 'char_4152_morphs';
const MODULE = 'uniequip_002_morphs';
const input = (build: OperatorBuild, battle?: BattleSetup, duration = 42): CalculateInput => ({
  team: { members: [{ slotId: 'morphs', role: 'subject', build: { ...build, ownCultivation: 'none' } }] },
  covenantMode: 'manual',
  scenario: { target: { hp: Infinity, def: 0, res: 0 }, phases: [{ kind: 'wave', duration, tickRate: 30 }],
    formula: DEFAULT_FORMULA, rounding: DEFAULT_ROUNDING, battle },
});
const run = (options: CalculateInput) => simulateTeamBattle(options).members.get('morphs')!;
const near = (actual: number, expected: number) =>
  assert.ok(Math.abs(actual - expected) < 1e-7, `${actual} != ${expected}`);

const boss = (aspd = 100, initialSp = 0, battle?: BattleSetup): CalculateInput => {
  const config = input(createKitBuild(ID, 'golden', 3, null), battle, 41);
  return { ...config, scenario: { ...config.scenario, phases: [{ kind: 'boss', duration: 41, tickRate: 20 }] },
    customBuffs: [
      { id: 'speed', kind: 'aspd', value: aspd - 100, scope: { mode: 'all' } },
      { id: 'initial', kind: 'initialSp', value: initialSp, scope: { mode: 'all' } },
    ],
  };
};
const hitFrames = (result: ReturnType<typeof run>, modelId: string) =>
  result.events.filter((event) => event.modelId === modelId).map(({ t }) => Math.round(t * 20));

test('莫菲丝 S3 在首领战复现原版离线帧表的 506、581、582 攻速断点', () => {
  for (const [speed, first, period] of [[506, 3, 6], [581, 2, 6], [582, 2, 7]] as const) {
    const result = run(boss(speed));
    const start = Math.round(result.main.casts[0]! * 20);
    assert.equal(result.panel.inSkill?.intervalFrames, period);
    assert.deepEqual(hitFrames(result, 'morphs.s3.attack').slice(0, 5),
      Array.from({ length: 5 }, (_, index) => start + first + index * period));
  }
});

test('莫菲丝开关技按组件切断出弹，关技保留已经发射的弹道', () => {
  const start = run(boss(100, 0.4));
  assert.deepEqual(start.main.casts.map((t) => Math.round(t * 20)), [132]);
  // 普攻 F128 起手，原定 F139 出弹。F132 切换后，技能首发是 F143。
  assert.deepEqual(hitFrames(start, 'morphs.attack'), [11, 43, 75, 107, 812]);
  assert.deepEqual(hitFrames(start, 'morphs.s3.attack').slice(0, 2), [143, 175]);

  // 107 攻速时：F133 首扣，F773 关技，F772 的第 22 发可以出手。
  const cutConfig = boss(107, 0.4);
  const cut = run(cutConfig);
  assert.equal(Math.round(cut.main.windows[0]!.end * 20), 773);
  const cutFrames = hitFrames(cut, 'morphs.s3.attack');
  assert.equal(cutFrames.length, 22);
  assert.equal(cutFrames.at(-1), 772);
  assert.equal(hitFrames(cut, 'morphs.attack').at(-1), 801);
  assert.equal(calculate(cutConfig).skillDamage?.byModel.find(({ modelId }) => modelId === 'morphs.s3.attack')?.hits, 22);

  // 两格外的目标不在普攻范围内，F132 待机重入，F133 起手，F771 末发，跨过 F773 在 F775 抵达。
  const distant = boss(102, 0.4, { targetPositions: [{ row: -2, col: 0 }] });
  const flying = run({ ...distant, team: { members: [{ ...distant.team.members[0]!, pos: { row: 0, col: 0 } }] } });
  const late = flying.events.filter(({ modelId }) => modelId === 'morphs.s3.attack').at(-1)!;
  assert.equal(hitFrames(flying, 'morphs.s3.attack')[0], 148);
  assert.equal(Math.round(late.t * 20), 775);
  assert.equal(late.castIndex, 0);
});

test('莫菲丝 S3 的萨尔贡增速与两次退层逐帧对齐原版计时器回放', () => {
  const config = boss();
  const subject = { ...config.team.members[0]!, covenantIds: ['sargonShip'] };
  const team = simulateTeamBattle({
    ...config,
    team: { members: [subject, {
      slotId: 'support', role: 'support', covenantIds: ['sargonShip'],
      build: { ...createKitBuild('char_180_amgoat', 'golden', 3, null),
        skillScheme: { mode: 'auto', rules: [{ skillIndex: 3, trigger: 'time', value: 7.45 }] } },
    }] },
    covenants: [{ id: 'sargonShip', stacks: 0, contributors: 3, active: true }],
    customBuffs: [{ id: 'ready', kind: 'initialSp', value: 90, scope: { mode: 'slots', slotIds: ['support'] } }],
  });
  assert.deepEqual(team.members.get('support')!.main.casts.map((t) => Math.round(t * 20)), [149]);
  const result = team.members.get('morphs')!;
  assert.deepEqual(result.main.casts.map((t) => Math.round(t * 20)), [140]);
  // 相对 F140，F9 加速 112→124，F100 退到 112，F109 退到 100。
  // 下列是用原版 PeriodicTimer 与烘焙动画事件独立回放所得的出弹帧。
  assert.deepEqual(hitFrames(result, 'morphs.s3.attack'),
    [150, 178, 204, 230, 260, 292, 324, 356, 388, 420, 452, 484, 516, 548, 580, 612, 644, 676, 708, 740, 772]);
});

test('莫菲丝普通 Rank 4、精锐 Rank 7 和 X1/2/3 都能用实际配装计算', () => {
  const variants = kitVariants(ID);
  assert.equal(variants.length, 9);
  for (const { build, stage } of variants) {
    for (const moduleStage of stage ? [1, 2, 3] as const : [0] as const) {
      const report = calculate(input({ ...build, moduleStage }));
      assert.ok(!report.warnings.some((line) => line.includes('粗模')));
      assert.ok(report.metrics.battleDamage > 0);
    }
  }
});

test('普通白值、攻击间隔与 DPS 对账，一技能按固定 48 帧阻回并在第 16 帧命中', () => {
  const normal = createKitBuild(ID, 'normal', 3, null);
  const normalInput = input(normal, undefined, 6.4);
  const ordinary = run(normalInput);
  assert.equal(ordinary.panel.atStart.atk, 567);
  assert.equal(ordinary.panel.atStart.aspd, 100);
  assert.equal(ordinary.panel.atStart.interval, 1.6);
  assert.equal(ordinary.events.length, 4);
  near(ordinary.events[0]!.t, 16 / 30);
  near(calculate(normalInput).metrics.battleDps, 567 / 1.6);

  const without = input(createKitBuild(ID, 'golden', 1, null));
  const speedy = { ...without, customBuffs: [{ id: 'fast', kind: 'aspd' as const, value: 100, scope: { mode: 'all' as const } }] };
  for (const scenario of [without, speedy]) {
    const result = run(scenario);
    const hits = result.events.filter((event) => event.modelId === 'morphs.s1');
    assert.deepEqual(result.main.casts.slice(0, 2), [7, 19.6]);
    near(hits[0]!.t, 7 + 16 / 30);
    near(hits[0]!.amount, Math.round(567 + 108 * 59 / 89) * 5);
    assert.equal(hits[0]!.castIndex, 0);
  }
});

test('三技能每次撞击只跳五次，X 各阶段的碰撞伤害和法穿逐跳结算', () => {
  for (const [stage, extraAtk, scale, pen] of [[1, 40, 0.1, 0.8], [2, 50, 0.13, 0.9], [3, 60, 0.15, 1]] as const) {
    const build = { ...createKitBuild(ID, 'golden', 3, MODULE), moduleStage: stage, params: { morphsCollisionTailSeconds: 0 } };
    const options = input(build, { targetCount: 1 }, 41);
    const result = run({ ...options, scenario: { ...options.scenario, target: { ...options.scenario.target, res: 50 } } });
    const atk = (Math.round(567 + 108 * 59 / 89) + extraAtk) * 2.3;
    const hits = result.events.filter((e) => e.modelId === 'morphs.token.collision');
    assert.equal(hits.length, 95);
    hits.slice(0, 5).forEach((hit, i) => near(hit.t, 8 + 16 / 30 + (i + 1) * 0.1));
    near(hits[0]!.amount, atk * 1.15 * scale * (0.5 + 2 * pen / 100));
    near(hits[1]!.amount, atk * 1.15 * scale * (0.5 + 3 * pen / 100));
    near(hits[5]!.t - hits[0]!.t, 1.6);
  }
});

test('正式服潜力加成与 X 模组的天赋升级叠加', () => {
  const base = createKitBuild(ID, 'golden', 3, MODULE);
  const kit = getOperatorKit(ID)!;
  assert.equal(getPotential(ID)?.max, 5);
  near(resolveTalents({ ...base, potential: 2 }, kit, 'golden').spawn_prob!, 0.68);
  assert.equal(resolveTalents({ ...base, potential: 4 }, kit, 'golden')['morphs_t_2[penetrate].max_stack_cnt'], 18);
  for (const [moduleStage, moduleAtk, scale, pen] of [[1, 40, 0.14, 1], [2, 50, 0.17, 1.1], [3, 60, 0.19, 1.2]] as const) {
    const config = input({ ...base, moduleStage, potential: 4 }, undefined, 9);
    const result = run({ ...config, scenario: { ...config.scenario, target: { ...config.scenario.target, res: 50 } } });
    const atk = Math.round(567 + 108 * 59 / 89) + moduleAtk + 27;
    near(result.panel.atStart.atk, atk);
    const hits = result.events.filter(({ modelId }) => modelId === 'morphs.token.collision');
    near(hits[0]!.amount, atk * 2.3 * 1.15 * scale * (0.5 + 2 * pen / 100));
    near(hits[1]!.amount, atk * 2.3 * 1.15 * scale * (0.5 + 3 * pen / 100));
  }
});

test('无受击木桩的碰撞覆盖随攻速增长，充能期不补 DoT', () => {
  const build = { ...createKitBuild(ID, 'golden', 3, MODULE), params: { morphsCollisionTailSeconds: 0 } };
  const baseline = input(build, undefined, 42);
  for (const [aspd, count] of [[0, 95], [100, 198], [220, 318], [300, 316]] as const) {
    const result = run({ ...baseline, customBuffs: [{ id: 'aspd', kind: 'aspd', value: aspd, scope: { mode: 'all' } }] });
    const { start, end } = result.main.windows[0]!;
    const ticks = result.events.filter(({ modelId }) => modelId === 'morphs.token.collision');
    assert.equal(ticks.length, count);
    assert.ok(ticks.every(({ t }) => t >= start && t < end));
    assert.ok(ticks.slice(1).every(({ t }, i) => t - ticks[i]!.t >= 0.1 - 1e-7));
  }
});

test('无坐标时默认延长碰撞覆盖 0.1 秒，有坐标时使用实际到达时间', () => {
  const base = createKitBuild(ID, 'golden', 3, MODULE);
  const compare = (tail?: number, positioned = false) => {
    const config = input({ ...base, ...(tail !== undefined && { params: { morphsCollisionTailSeconds: tail } }) },
      positioned ? { targetPositions: [{ row: -1, col: 0 }] } : undefined, 42);
    const subject = config.team.members[0]!;
    const result = run(positioned ? { ...config, team: { members: [{ ...subject, pos: { row: 0, col: 0 } }] } } : config);
    return result.events.filter((event) => event.modelId === 'morphs.token.collision').map(({ t }) => t);
  };

  const original = compare(0);
  const extended = compare();
  assert.equal(original.length, 95);
  assert.equal(extended.length, 114);
  near(extended[0]!, original[0]!);
  near(extended[5]! - extended[0]!, 0.5);
  assert.ok(extended.every((t) => t < 39));
  assert.deepEqual(compare(0.1), extended);
  const geometric = compare(0, true);
  assert.ok(geometric.length > 0);
  assert.deepEqual(compare(0.5, true), geometric);
});

test('S3 在出弹时选中第一只卡尔顿，活着的单木桩首发也有溅射', () => {
  const base = createKitBuild(ID, 'golden', 3, MODULE);
  const build = { ...base, params: { morphsPrimarySplash: 1 } };
  const config = input(build, undefined, 42);
  const result = run({ ...config, customBuffs: [{ id: 'aspd', kind: 'aspd', value: 60, scope: { mode: 'all' } }],
    scenario: { ...config.scenario, phases: [{ kind: 'boss', duration: 42, tickRate: 20 }] } });
  const primary = result.events.filter(({ modelId }) => modelId === 'morphs.s3.attack');
  const splash = result.events.filter(({ modelId }) => modelId === 'morphs.s3.splash');
  assert.equal(primary.length, 32);
  assert.deepEqual(splash.map(({ t }) => t), primary.map(({ t }) => t));

  const finite = run({ ...config, scenario: { ...config.scenario, target: { ...config.scenario.target, hp: 5000 } } });
  assert.equal(finite.events.filter(({ modelId }) => modelId === 'morphs.s3.attack').length, 1);
  assert.equal(finite.events.filter(({ modelId }) => modelId === 'morphs.s3.splash').length, 0);
});

test('S3 收招取消尚未出弹的一轮攻击', () => {
  const config = input(createKitBuild(ID, 'golden', 3, MODULE), undefined, 42);
  const result = run({ ...config, customBuffs: [{ id: 'aspd', kind: 'aspd', value: 30, scope: { mode: 'all' } }],
    scenario: { ...config.scenario, phases: [{ kind: 'boss', duration: 42, tickRate: 20 }] } });
  const { end } = result.main.windows[0]!;
  const hits = result.events.filter(({ modelId }) => modelId === 'morphs.s3.attack');
  assert.ok(hits.length > 0 && hits.every(({ t }) => t < end));
});

test('二、三技能的充能期普攻及其奥术只计入全场伤害', () => {
  for (const skill of [2, 3] as const) {
    const options = input(createKitBuild(ID, 'golden', skill, null), undefined, 100);
    const subject = { ...options.team.members[0]!, covenantIds: ['victoriaShip', 'arcaneShip'] };
    const config = { ...options, team: { members: [subject] },
      covenants: [{ id: 'arcaneShip', active: true, contributors: 2, stacks: 300 }] };
    const { main, events } = run(config);
    const first = main.windows[0]!;
    const attacks = events.filter(({ modelId }) => modelId === 'morphs.attack');
    const rechargeAttacks = attacks.filter(({ t }) => t >= first.end && t < main.casts[1]!);
    assert.ok(rechargeAttacks.length > 1);
    assert.ok(attacks.every(({ castIndex }) => castIndex === undefined));
    const arcane = events.filter((e) => e.modelId === 'covenant:arcaneShip' && e.castIndex === 0);
    const sources = events.filter((e) => e.castIndex === 0 && e.modelId !== 'covenant:arcaneShip' &&
      e.modelId !== 'morphs.token.attack');
    assert.equal(arcane.length, sources.length);

    const report = calculate(config);
    assert.equal(report.byModel.find(({ modelId }) => modelId === 'morphs.attack')?.hits, attacks.length);
    assert.ok(!report.skillDamage?.byModel.some(({ modelId }) => modelId === 'morphs.attack'));
    assert.equal(report.skillDamage?.byModel.find(({ modelId }) => modelId === 'covenant:arcaneShip')?.hits, arcane.length);
  }
});

test('奥术继承莫菲丝对目标的固定法穿与 X 模倍率，卡尔顿普攻独立结算', () => {
  const build = { ...createKitBuild(ID, 'golden', 3, MODULE), moduleStage: 3 as const, potential: 4 };
  const config = input(build, undefined, 9);
  const { events } = run({ ...config,
    team: { members: [{ ...config.team.members[0]!, covenantIds: ['victoriaShip', 'arcaneShip'] }] },
    covenants: [{ id: 'arcaneShip', active: true, contributors: 2, stacks: 300 }],
    scenario: { ...config.scenario, target: { ...config.scenario.target, res: 50 } },
  });
  const firstCollision = events.find(({ modelId }) => modelId === 'morphs.token.collision')!;
  const arcane = events.filter(({ t, modelId }) => t === firstCollision.t && modelId === 'covenant:arcaneShip');
  assert.equal(arcane.length, 1);
  const atk = (Math.round(567 + 108 * 59 / 89) + 60 + 27) * 2.3;
  near(arcane[0]!.amount, atk * 1.4 * 1.15 * (0.5 + 2 * 1.2 / 100));
  const tokenHits = events.filter(({ modelId }) => modelId === 'morphs.token.attack');
  assert.ok(tokenHits.length > 0);
  assert.ok(tokenHits.every(({ amount }) => amount === 141 * 0.5));
  const additional = events.filter(({ modelId }) => modelId === 'covenant:arcaneShip');
  const roots = events.filter(({ modelId }) => modelId !== 'covenant:arcaneShip' && modelId !== 'morphs.token.attack');
  assert.equal(additional.length, roots.length);
});

test('关闭卡尔顿阻挡后移除普攻和模组倍率，同时保留碰撞', () => {
  const build = { ...createKitBuild(ID, 'golden', 3, MODULE), moduleStage: 3 as const };
  const config = input(build);
  const member = { ...config.team.members[0]!, covenantIds: ['arcaneShip'] };
  const options: CalculateInput = { ...config,
    covenants: [{ id: 'arcaneShip', active: true, contributors: 2, stacks: 500 }],
  };
  const blocked = run({ ...options, team: { members: [member] } });
  const open = run({ ...options, team: { members: [{ ...member,
    build: { ...member.build, params: { ...member.build.params, morphsTokenBlocking: 0 } },
  }] } });

  assert.ok(blocked.events.some(({ modelId }) => modelId === 'morphs.token.attack'));
  assert.ok(open.events.every(({ modelId }) => modelId !== 'morphs.token.attack'));
  const collisionTimes = (battle: typeof open) => battle.events
    .filter(({ modelId }) => modelId === 'morphs.token.collision').map(({ t }) => t);
  assert.ok(collisionTimes(open).length > 0);
  assert.deepEqual(collisionTimes(open), collisionTimes(blocked));
  const arcane = open.events.filter(({ modelId, castIndex }) => modelId === 'covenant:arcaneShip' && castIndex === 0);
  assert.ok(arcane.length > 0);
  for (const hit of arcane) near(hit.amount, open.panel.inSkill!.atk * 2.2);
});

test('双木桩无坐标时，三技能直击敌人的弹道也能击倒卡尔顿并触发碰撞', () => {
  const build = createKitBuild(ID, 'golden', 3, MODULE);
  const { events } = run(input(build, { targetCount: 2 }));
  const direct = events.filter(({ modelId }) => modelId === 'morphs.s3.attack');
  const collision = events.filter(({ modelId }) => modelId === 'morphs.token.collision');
  assert.equal(direct.length, 40);
  assert.equal(collision.length, 90);
  assert.equal(events.some(({ modelId }) => modelId === 'morphs.s3.splash'), false);
});

test('三技能实际转伤可造成碰撞并延续到常规期，真伤不会转移', () => {
  const build = createKitBuild(ID, 'golden', 3, null);
  const endTicks = (damageType: 'arts' | 'true') => run(input(build, { targetCount: 2, events: [
    { at: 38.8, slotId: 'morphs', kind: 'hit-by', target: 0, damageType, damage: 2100 },
  ] }, 41)).events.filter((e) => e.modelId === 'morphs.token.collision' && e.t >= 39);
  assert.ok(endTicks('arts').length > 0);
  assert.equal(endTicks('true').length, 0);
});

test('第二发可给单目标额外一段 105% 溅射，且不改变碰撞次数', () => {
  const build = createKitBuild(ID, 'golden', 3, null);
  const atk = Math.round(567 + 108 * 59 / 89) * 2.3;
  const calculateWith = (params: Record<string, number>, targetCount: number) =>
    run(input({ ...build, params }, { targetCount }, 9));
  const hits = (result: ReturnType<typeof run>, modelId: string) => result.events.filter((e) => e.modelId === modelId);
  for (const targetCount of [1, 2]) {
    const standard = calculateWith({}, targetCount);
    const on = calculateWith({ morphsPrimarySplash: 1 }, targetCount);
    const splash = hits(on, 'morphs.s3.splash');
    assert.equal(splash.length, targetCount);
    for (const event of splash) {
      near(event.t, 8 + 16 / 30);
      near(event.amount, atk * 1.05);
    }
    assert.equal(hits(standard, 'morphs.s3.splash').length, 0);
    assert.equal(hits(on, 'morphs.s3.attack').length, targetCount);
    assert.deepEqual(hits(on, 'morphs.token.collision'), hits(standard, 'morphs.token.collision'));
    assert.deepEqual(calculateWith({ morphsSplashHitsPerVolley: 1 }, targetCount).events, standard.events);
  }

  const positioned = (value: number) => {
    const options = input({ ...build, params: { morphsPrimarySplash: value } }, {
      targetPositions: [{ row: 0, col: 1 }, { row: 1, col: 1 }],
    }, 9);
    const subject = { ...options.team.members[0]!, pos: { row: 0, col: 0 } };
    return run({ ...options, team: { members: [subject] } });
  };
  const geometric = positioned(0);
  assert.equal(hits(geometric, 'morphs.s3.splash').length, 2);
  assert.deepEqual(positioned(1).events, geometric.events);
});

test('卡尔顿使用独立攻击力，一技能通过卡尔顿损失一层获得 15% 成比例倍率', () => {
  const kit = getOperatorKit(ID)!;
  const model = morphs({ index: 1, stage: 0, golden: true, effects: kit.skills[0]![1].effects, talents: kit.talents!.golden });
  const strikes: Strike[] = [];
  let time = 0;
  const state = {
    get time() { return time; }, targets: [0], targetOffset: () => undefined, targetMaxHp: 10000,
    attack: (_target: number, strike: Strike) => { strikes.push(strike); return 1000; },
    snapshotAtk: () => 650, hp: () => 10000,
  } as unknown as BattleActions;
  model.onEnemyDefeated!(state, 0, '', {} as Parameters<NonNullable<typeof model.onEnemyDefeated>>[3]);
  time = 1;
  model.update!(state, false, 1 / 30);
  const token = strikes.find((hit) => hit.modelId === 'morphs.token.attack');
  assert.equal(token?.atkBase, 141);
  model.onSummonHitBy!(state, 0, 10000, 'arts');
  model.start!(state);
  time += 16 / 30;
  model.update!(state, false, 1 / 30);
  assert.equal(strikes.find((hit) => hit.modelId === 'morphs.s1')?.scale, 5.75);
});

test('二技能噩梦满半血阈值才惊醒，持续自然结束时没有爆炸', () => {
  const kit = getOperatorKit(ID)!;
  for (const shouldWake of [true, false]) {
    const model = morphs({ index: 2, stage: 0, golden: true,
      effects: kit.skills[1]![1].effects, talents: kit.talents!.golden });
    const strikes: Strike[] = [];
    let hp = 10000;
    let time = 0;
    const state = {
      get time() { return time; }, targets: [0], targetOffset: () => undefined, targetMaxHp: 10000,
      attackPeriod: 1.6, snapshotAtk: () => 1600, hp: () => hp, splash: () => [0],
      attack: (_id: number, strike: Strike) => { strikes.push(strike); hp -= 1000; return 1000; },
    } as unknown as BattleActions;
    model.cast!(state);
    assert.deepEqual(model.activeModifiers!(1).map(({ k, v }) => [k, v]), [['atkPct', 177], ['aspd', 66]]);
    model.fire(state, true);
    time = 0.5;
    model.update!(state, true, 1 / 30);
    assert.equal(hp, 9000);
    hp = shouldWake ? 4000 : 4100;
    time = 1;
    model.update!(state, true, 1 / 30);
    time = 1 + 1 / 30;
    model.update!(state, true, 1 / 30);
    if (!shouldWake) {
      time = 4.01;
      model.update!(state, true, 1 / 30);
    }
    const wakes = strikes.filter((strike) => strike.modelId === 'morphs.s2.wake');
    assert.equal(wakes.length, shouldWake ? 1 : 0);
    if (shouldWake) assert.equal(wakes[0]!.atkBase! * wakes[0]!.scale, 4800);
  }
});

test('领袖不可阻挡或处于未被阻挡条件时，卡尔顿默认不触发阻挡加成与普攻但保留碰撞', () => {
  const build = { ...createKitBuild(ID, 'golden', 3, MODULE), moduleStage: 3 as const };
  const runBoss = (bossId: string, condition?: boolean, blocking?: number) => {
    const resolved = resolveBoss({ bossId, modeId: 'mode_single_8', ...(condition === undefined ? {} : { condition }) })!;
    const base = input(blocking === undefined ? build : { ...build, params: { ...build.params, morphsTokenBlocking: blocking } });
    return run({ ...base, scenario: { ...base.scenario, target: { ...resolved.target, hp: 1e9 },
      phases: [{ kind: 'boss', duration: 42, tickRate: 20 }] } });
  };

  for (const [bossId, condition] of [['boss_1', undefined], ['boss_13', undefined], ['boss_17', undefined]] as const) {
    const auto = runBoss(bossId, condition);
    const open = runBoss(bossId, condition, 0);
    assert.deepEqual(auto.events, open.events, bossId);
    assert.equal(auto.events.some(({ modelId }) => modelId === 'morphs.token.attack'), false, bossId);
    assert.ok(auto.events.some(({ modelId }) => modelId === 'morphs.token.collision'), bossId);
  }

  for (const [bossId, condition] of [['boss_2', undefined], ['boss_13', false]] as const) {
    const blocked = runBoss(bossId, condition);
    const open = runBoss(bossId, condition, 0);
    assert.ok(blocked.events.some(({ modelId }) => modelId === 'morphs.token.attack'), bossId);
    const sum = (res: typeof blocked) => res.events.reduce((acc, e) => acc + e.amount, 0);
    assert.ok(sum(blocked) > sum(open) * 1.1, bossId);
  }
});

test('卡尔顿需堆叠至目标所需阻挡数后才能阻挡（如占 2 挡的矩兽）', () => {
  const kit = getOperatorKit(ID)!;
  const model = morphs({ index: 1, stage: 3, golden: true, moduleType: 'X',
    effects: kit.skills[0]![1].effects, talents: kit.talents!.golden });
  const strikes: Strike[] = [];
  let time = 0;
  const state = {
    get time() { return time; }, targets: [0], targetOffset: () => undefined, targetMaxHp: 10000, targetBlockCount: 2,
    attack: (_target: number, strike: Strike) => { strikes.push(strike); return 100; },
    snapshotAtk: () => 650, hp: () => 10000,
  } as unknown as BattleActions;
  const probe = { t: 0, type: 'arts' as const, atkScale: 1, isAdditional: false, tags: ['attack' as const], modelId: 'morphs.attack' };
  const kill = () => model.onEnemyDefeated!(state, 0, '', {} as Parameters<NonNullable<typeof model.onEnemyDefeated>>[3]);

  kill();
  time = 1;
  model.update!(state, false, 1 / 30);
  assert.equal(strikes.length, 0);
  assert.equal(model.modifyDamageHit!(0, probe).atkScale, 1);

  for (let i = 0; i < 4; i++) kill();
  time = 2;
  model.update!(state, false, 1 / 30);
  assert.equal(strikes.filter(({ modelId }) => modelId === 'morphs.token.attack').length, 2);
  near(model.modifyDamageHit!(0, probe).atkScale, 1.15);
});
